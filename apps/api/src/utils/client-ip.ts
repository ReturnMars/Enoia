import { BlockList, isIP } from "node:net";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { MiddlewareHandler } from "hono";

const CLIENT_IP_HEADER = "x-kaneo-client-ip";
const DEFAULT_TRUSTED_PROXIES = "127.0.0.0/8,::1/128";
const MAX_FORWARDED_HEADER_LENGTH = 8192;
const MAX_FORWARDED_HOPS = 64;

export function createTrustedProxyMatcher(
  config = process.env.TRUSTED_PROXIES,
) {
  const trusted = new BlockList();
  const raw = config?.trim() || DEFAULT_TRUSTED_PROXIES;
  for (const entry of raw === "none" ? [] : raw.split(",")) {
    const parts = entry.trim().split("/");
    const [address = "", prefix] = parts;
    const family = isIP(address);
    const bits = family === 4 ? 32 : 128;
    if (
      !family ||
      parts.length > 2 ||
      (prefix !== undefined && (!/^\d+$/.test(prefix) || Number(prefix) > bits))
    ) {
      throw new Error(
        "TRUSTED_PROXIES must contain valid IP addresses or CIDR ranges, or 'none'",
      );
    }
    if (prefix === undefined)
      trusted.addAddress(address, family === 4 ? "ipv4" : "ipv6");
    else
      trusted.addSubnet(
        address,
        Number(prefix),
        family === 4 ? "ipv4" : "ipv6",
      );
  }
  return (address: string) =>
    trusted.check(address, isIP(address) === 4 ? "ipv4" : "ipv6");
}

function resolveForwardedFor(
  peer: string,
  forwarded: string,
  isTrusted: (address: string) => boolean,
  validateAllHops = false,
): { address: string; hops: string[] } | null {
  if (forwarded.length > MAX_FORWARDED_HEADER_LENGTH) return null;
  const hops = forwarded.split(",");
  if (hops.length > MAX_FORWARDED_HOPS) return null;
  const validatedHops: string[] = [];
  let current = peer;
  for (const hop of hops.reverse()) {
    const trusted = isTrusted(current);
    if (!trusted && !validateAllHops) break;
    const candidate = validateAllHops
      ? hop.replace(/^[ \t]+|[ \t]+$/g, "")
      : hop.trim();
    if (!isIP(candidate) || (validateAllHops && candidate.includes("%")))
      return null;
    validatedHops.push(candidate);
    if (trusted) current = candidate;
  }
  return { address: current, hops: validatedHops.reverse() };
}

export function inspectForwardedFor(
  peer: string | undefined,
  forwarded: string | undefined,
  isTrusted: (address: string) => boolean,
):
  | { status: "absent" | "invalid" }
  | { status: "resolved"; address: string; hops: string[] } {
  if (forwarded === undefined) return { status: "absent" };
  if (!peer || !isIP(peer) || !isTrusted(peer)) return { status: "invalid" };
  const resolved = resolveForwardedFor(peer, forwarded, isTrusted, true);
  return resolved ? { status: "resolved", ...resolved } : { status: "invalid" };
}

function parseForwardedNode(value: string) {
  const match =
    /^(?:\[([a-f\d:.]+)\]|([a-z\d._-]+))(?::(\d{1,5}|_[a-z\d._-]+))?$/i.exec(
      value,
    );
  if (!match) return;
  const [, ipv6, name, port] = match;
  if (port && !port.startsWith("_") && Number(port) > 65535) return;
  if (ipv6) return isIP(ipv6) === 6 ? ipv6 : undefined;
  if (name && (isIP(name) === 4 || /^(?:unknown|_[a-z\d._-]+)$/i.test(name)))
    return name;
}

function isForwardedHost(value: string) {
  const match =
    /^(?:\[([a-f\d:.]+)\]|(?:[a-z\d._~!$&'()*+,;=-]|%[a-f\d]{2})+)(?::(\d+))?$/i.exec(
      value,
    );
  return (
    !!match &&
    (!match[1] || isIP(match[1]) === 6) &&
    (match[2] === undefined || Number(match[2]) <= 65535)
  );
}

export function parseForwarded(header: string): Map<string, string>[] | null {
  if (header.length > MAX_FORWARDED_HEADER_LENGTH) return null;
  const pair =
    /[ \t]*([!#$%&'*+.^_`|~\w-]+)=(?:([!#$%&'*+.^_`|~\w-]+)|"((?:[\t !\x23-\x5b\x5d-\x7e\x80-\xff]|\\[\t \x21-\x7e\x80-\xff])*)")[ \t]*/y;
  let hop = new Map<string, string>();
  const hops = [hop];
  for (;;) {
    const match = pair.exec(header);
    if (!match) return null;
    const name = match[1]!.toLowerCase();
    let value = match[2] ?? match[3]!.replace(/\\(.)/g, "$1");
    if (hop.has(name)) return null;
    if (name === "for" || name === "by") {
      const node = parseForwardedNode(value);
      if (!node) return null;
      value = node;
    }
    if (name === "host" && !isForwardedHost(value)) return null;
    if (name === "proto" && !/^[a-z][a-z\d+.-]*$/i.test(value)) return null;
    hop.set(name, value);

    if (pair.lastIndex === header.length) return hops;
    const separator = header[pair.lastIndex++];
    if (separator === ",") {
      if (hops.length === MAX_FORWARDED_HOPS) return null;
      hop = new Map();
      hops.push(hop);
    } else if (separator !== ";") {
      return null;
    }
  }
}

export function createClientIpResolver(config?: string) {
  const isTrusted = createTrustedProxyMatcher(config);
  return (
    peer: string | undefined,
    forwarded: string | undefined,
  ): string | null => {
    if (!peer || !isIP(peer)) return null;
    if (!isTrusted(peer) || !forwarded) return peer;
    return resolveForwardedFor(peer, forwarded, isTrusted)?.address ?? peer;
  };
}

export function clientIpMiddleware(config?: string): MiddlewareHandler {
  const resolve = createClientIpResolver(config);
  return async (c, next) => {
    let peer: string | undefined;
    // app.request() and non-Node adapters have no socket. Do not trust headers
    // in that case: Better Auth uses its shared fallback rate-limit bucket.
    try {
      peer = getConnInfo(c).remote.address;
    } catch {
      /* no transport peer */
    }
    const ip = resolve(peer, c.req.header("x-forwarded-for"));
    const headers = new Headers(c.req.raw.headers);
    headers.delete(CLIENT_IP_HEADER);
    if (ip) headers.set(CLIENT_IP_HEADER, ip);
    c.req.raw = new Request(c.req.raw, { headers });
    await next();
  };
}

/** The client address resolved by `clientIpMiddleware`, if any. */
export function readClientIp(headers: Headers | undefined) {
  return headers?.get(CLIENT_IP_HEADER) || null;
}
