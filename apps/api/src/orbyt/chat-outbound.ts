import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import {
  ChatError,
  MAX_MODEL_RESPONSE_BYTES,
  ModelProviderError,
  redactSecrets,
  type HttpFetch,
} from "./chat-core";
import { Agent, fetch, type RequestInit as UndiciInit } from "undici";
import { isDisallowedAddress } from "../utils/assert-public-destination";
import { withoutOutboundTelemetry } from "../utils/sensitive-outbound";

export class ModelDestinationError extends Error {
  readonly code = "MODEL_DESTINATION_FORBIDDEN";
  constructor() {
    super("The model destination or redirect is not allowed.");
  }
}

function bare(host: string) {
  return host
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
}

function address(value: string) {
  const host = bare(value);
  if (host.includes("%")) throw new ModelDestinationError();
  if (isIP(host) !== 6) return host;
  const canonical = bare(new URL(`http://[${host}]`).hostname);
  const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(canonical);
  if (!mapped) return canonical;
  const high = Number.parseInt(mapped[1]!, 16);
  const low = Number.parseInt(mapped[2]!, 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

function allowedDestinations() {
  const hosts = new Set<string>();
  const ips = new BlockList();
  for (const item of (process.env.ORBYT_MODEL_SSRF_ALLOWLIST ?? "").split(
    ",",
  )) {
    const entry = item.trim();
    if (!entry) continue;
    const [host, prefix, extra] = entry.split("/");
    const literal = bare(host!);
    const version = isIP(literal);
    if (!version) {
      if (prefix !== undefined || !/^[a-z\d-]+(?:\.[a-z\d-]+)*$/i.test(literal))
        throw new ModelDestinationError();
      hosts.add(literal);
    } else {
      const ip = address(literal);
      const family = isIP(ip) === 6 ? "ipv6" : "ipv4";
      if (prefix === undefined) ips.addAddress(ip, family);
      else {
        const bits =
          Number(prefix) - (version === 6 && family === "ipv4" ? 96 : 0);
        if (
          extra !== undefined ||
          !/^\d+$/.test(prefix) ||
          bits < 0 ||
          bits > (family === "ipv6" ? 128 : 32)
        )
          throw new ModelDestinationError();
        ips.addSubnet(ip, bits, family);
      }
    }
  }
  return { hosts, ips };
}

function publicAddress(ip: string) {
  if (isDisallowedAddress(ip)) return false;
  if (isIP(ip) === 4) {
    const [first, second, third] = ip.split(".").map(Number);
    return (
      first! < 224 &&
      !(
        first === 192 &&
        ((second === 0 && (third === 0 || third === 2)) ||
          (second === 88 && third === 99))
      ) &&
      !(
        first === 198 &&
        (second === 18 || second === 19 || (second === 51 && third === 100))
      ) &&
      !(first === 203 && second === 0 && third === 113)
    );
  }
  if (isIP(ip) !== 6) return false;
  const firstWord = Number.parseInt(ip.split(":", 1)[0]!, 16);
  return (firstWord & 0xe000) === 0x2000 && !/^2001:db8:/.test(ip);
}

async function destination(baseUrl: string, signal: AbortSignal) {
  let url: URL;
  try {
    if (
      !/^https?:\/\//i.test(baseUrl) ||
      /[\s\\]/.test(baseUrl) ||
      /\[[^\]]*%/.test(baseUrl.split("/", 3)[2] ?? "")
    )
      throw new Error();
    url = new URL(baseUrl);
    if (url.username || url.password || url.hash || url.search)
      throw new Error();
  } catch {
    throw new ModelDestinationError();
  }
  signal.throwIfAborted();
  const hostname = bare(url.hostname);
  const literal = isIP(hostname);
  const { hosts, ips } = allowedDestinations();
  const records = literal
    ? [{ address: hostname, family: literal }]
    : await new Promise<Awaited<ReturnType<typeof lookupAll>>>(
        (resolve, reject) => {
          const onAbort = () => reject(signal.reason);
          signal.addEventListener("abort", onAbort, { once: true });
          void lookupAll(url.hostname)
            .then(resolve, reject)
            .finally(() => {
              signal.removeEventListener("abort", onAbort);
            });
        },
      ).catch(() => {
        if (signal.aborted) throw signal.reason;
        throw new ModelDestinationError();
      });
  signal.throwIfAborted();
  if (
    !records.length ||
    records.some((record) => {
      const ip = address(record.address);
      return (
        !hosts.has(hostname) &&
        !ips.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4") &&
        !publicAddress(ip)
      );
    })
  )
    throw new ModelDestinationError();
  return { url, records };
}

function lookupAll(hostname: string) {
  return lookup(hostname, { all: true });
}

export async function validateModelBaseUrl(baseUrl: string) {
  try {
    await destination(baseUrl, AbortSignal.timeout(5_000));
  } catch {
    throw new ModelDestinationError();
  }
}

export function createGuardedModelFetch(onForbidden?: () => void): HttpFetch {
  return async (baseUrl, init) => {
    let dispatcher: Agent | undefined;
    const signal = AbortSignal.any([init.signal, AbortSignal.timeout(60_000)]);
    const close = () => {
      signal.removeEventListener("abort", close);
      if (dispatcher) void dispatcher.destroy().catch(() => {});
    };
    const headers = new Headers(init.headers);
    const secrets = [
      headers.get("x-api-key") ?? "",
      (headers.get("authorization") ?? "").replace(/^Bearer /i, ""),
    ];
    try {
      const { url, records } = await destination(baseUrl, signal);
      dispatcher = new Agent({
        connect: {
          lookup: (_hostname, options, callback) => {
            const matches = records.filter(
              (record) => !options.family || record.family === options.family,
            );
            const first = matches[0];
            if (!first) callback(new ModelDestinationError(), "", 0);
            else if (options.all) callback(null, matches);
            else callback(null, first.address, first.family);
          },
        },
      });
      signal.addEventListener("abort", close, { once: true });
      const response = await withoutOutboundTelemetry(() =>
        fetch(url, {
          ...(init as UndiciInit),
          dispatcher,
          redirect: "manual",
          signal,
        }),
      );
      if (response.status >= 300 && response.status < 400)
        throw new ModelDestinationError();
      const reader = response.body?.getReader();
      if (!reader || !response.ok) {
        close();
        return { ok: response.ok, status: response.status, body: null };
      }
      const sanitized = () =>
        new Error(redactSecrets("The model provider request failed.", secrets));
      let bytes = 0;
      const cancel = () => {
        void reader.cancel().catch(() => {});
        close();
      };
      return {
        ok: response.ok,
        status: response.status,
        body: new ReadableStream<Uint8Array<ArrayBuffer>>({
          async pull(controller) {
            try {
              const chunk = await reader.read();
              if (!chunk.done) {
                bytes += chunk.value.byteLength;
                if (bytes > MAX_MODEL_RESPONSE_BYTES)
                  throw new ModelProviderError();
                controller.enqueue(new Uint8Array(chunk.value));
              } else {
                controller.close();
                close();
              }
            } catch (error) {
              cancel();
              controller.error(
                error instanceof ModelProviderError
                  ? error
                  : signal.aborted &&
                      signal.reason instanceof DOMException &&
                      signal.reason.name === "TimeoutError"
                    ? new ChatError("MODEL_TIMEOUT")
                    : sanitized(),
              );
            }
          },
          cancel,
        }),
      };
    } catch (error) {
      close();
      if (error instanceof ModelDestinationError) {
        onForbidden?.();
        throw error;
      }
      if (
        signal.aborted &&
        signal.reason instanceof DOMException &&
        signal.reason.name === "TimeoutError"
      )
        throw new ChatError("MODEL_TIMEOUT");
      if (signal.aborted) throw new ChatError("CHAT_ABORTED");
      throw new Error(
        redactSecrets("The model provider request failed.", secrets),
      );
    }
  };
}
