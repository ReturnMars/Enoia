import { lookup } from "node:dns/promises";
import { OutboundDestinationError, resolveOutboundDestination } from "@orbyt/chat-orchestrator";
import {
  ChatError,
  MAX_MODEL_RESPONSE_BYTES,
  ModelProviderError,
  redactSecrets,
  type HttpFetch,
} from "./chat-core";
import { Agent, fetch, type RequestInit as UndiciInit } from "undici";
import { withoutOutboundTelemetry } from "../utils/sensitive-outbound";

export class ModelDestinationError extends Error {
  readonly code = "MODEL_DESTINATION_FORBIDDEN";
  constructor() {
    super("The model destination or redirect is not allowed.");
  }
}

async function destination(baseUrl: string, signal: AbortSignal) {
  try {
    return await resolveOutboundDestination(baseUrl, signal, process.env.ORBYT_MODEL_SSRF_ALLOWLIST ?? "", "model",
      hostname => lookup(hostname, { all: true }));
  } catch (error) {
    if (error instanceof OutboundDestinationError) throw new ModelDestinationError();
    throw error;
  }
}

export async function validateModelBaseUrl(baseUrl: string) {
  try {
    await destination(baseUrl, AbortSignal.timeout(5_000));
  } catch {
    throw new ModelDestinationError();
  }
}

export function createGuardedModelFetch(onForbidden?: () => void, dispatch?: {beforeFetch():void; receivedHeaders():void}): HttpFetch {
  return async (baseUrl, init) => {
    let dispatcher: Agent | undefined;
    const { signal } = init;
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
      signal.throwIfAborted();
      dispatch?.beforeFetch();
      const response = await withoutOutboundTelemetry(() =>
        fetch(url, {
          ...(init as UndiciInit),
          dispatcher,
          redirect: "manual",
          signal,
        }),
      );
      dispatch?.receivedHeaders();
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
