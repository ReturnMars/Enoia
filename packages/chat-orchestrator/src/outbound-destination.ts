import { lookup } from "node:dns/promises";
import net, { BlockList, isIP } from "node:net";

export class OutboundDestinationError extends Error {
  constructor() { super("Outbound destination is not allowed."); }
}

function isDisallowedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some(Number.isNaN)) {
    return true;
  }

  const [a, b] = parts as [number, number, number, number];

  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    // 100.64.0.0/10, RFC 6598. Several hosted Kubernetes offerings put pod
    // and service networks in here, where it reaches the same neighbours
    // 10/8 does on a plain VPC.
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

// ::ffff:127.0.0.1 is an IPv4 destination wearing an IPv6 shape, and the URL
// parser rewrites it to the hex form ::ffff:7f00:1, so both must be unwrapped.
function mappedIpv4(ip: string): string | null {
  const dotted = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted?.[1]) return dotted[1];

  const hex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!hex?.[1] || !hex[2]) return null;

  const high = Number.parseInt(hex[1], 16);
  const low = Number.parseInt(hex[2], 16);
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function isDisallowedIpv6(ip: string): boolean {
  // DNS can return expanded/dotted spellings too. Use one canonical spelling
  // before matching prefixes or extracting IPv4 transition destinations.
  let normalized: string;
  try {
    normalized = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  } catch {
    return true;
  }

  const mapped = mappedIpv4(normalized);
  if (mapped) {
    return isDisallowedIpv4(mapped);
  }

  const [head, tail] = normalized.split("::");
  const start = head ? head.split(":") : [];
  const end = tail ? tail.split(":") : [];
  const words = [
    ...start,
    ...Array<string>(8 - start.length - end.length).fill("0"),
    ...end,
  ].map((word) => Number.parseInt(word, 16));
  const ipv4 = (high: number, low: number) =>
    `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
  const embedded = (high: number, low: number) =>
    isDisallowedIpv4(ipv4(high, low));

  // RFC 3056 (6to4), RFC 6052 (NAT64), RFC 4291 (IPv4-compatible),
  // and RFC 4380 (Teredo) can route a global-looking IPv6 address to IPv4.
  if (words[0] === 0x2002) return embedded(words[1]!, words[2]!);
  if (words.slice(0, 6).every((word) => word === 0)) {
    return embedded(words[6]!, words[7]!);
  }
  if (
    words.slice(0, 4).every((word) => word === 0) &&
    words[4] === 0xffff &&
    words[5] === 0
  ) {
    return embedded(words[6]!, words[7]!);
  }
  if (
    words[0] === 0x64 &&
    words[1] === 0xff9b &&
    words.slice(2, 6).every((word) => word === 0)
  ) {
    return embedded(words[6]!, words[7]!);
  }
  if (words[0] === 0x2001 && words[1] === 0) {
    return (
      embedded(words[2]!, words[3]!) ||
      embedded(words[6]! ^ 0xffff, words[7]! ^ 0xffff)
    );
  }

  return (
    normalized === "::" ||
    normalized === "::1" ||
    normalized.startsWith("fe8") ||
    normalized.startsWith("fe9") ||
    normalized.startsWith("fea") ||
    normalized.startsWith("feb") ||
    // RFC 8215 reserves this prefix for network-local translation.
    (words[0] === 0x64 && words[1] === 0xff9b && words[2] === 1) ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd")
  );
}

export function isDisallowedAddress(address: string): boolean {
  // URL.hostname keeps the brackets on IPv6 literals, and net.isIP rejects
  // those, which would let http://[::1] slip past the checks below.
  const bare = address.replace(/^\[|\]$/g, "");

  if (bare === "localhost") {
    return true;
  }

  const version = net.isIP(bare);
  if (version === 4) {
    return isDisallowedIpv4(bare);
  }

  if (version === 6) {
    return isDisallowedIpv6(bare);
  }

  return false;
}

function bare(host: string) {
  return host
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
}

function address(value: string) {
  const host = bare(value);
  if (host.includes("%")) throw new OutboundDestinationError();
  if (isIP(host) !== 6) return host;
  const canonical = bare(new URL(`http://[${host}]`).hostname);
  const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(canonical);
  if (!mapped) return canonical;
  const high = Number.parseInt(mapped[1]!, 16);
  const low = Number.parseInt(mapped[2]!, 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

function allowedDestinations(allowlist: string) {
  const hosts = new Set<string>();
  const ips = new BlockList();
  for (const item of allowlist.split(
    ",",
  )) {
    const entry = item.trim();
    if (!entry) continue;
    const [host, prefix, extra] = entry.split("/");
    const literal = bare(host!);
    const version = isIP(literal);
    if (!version) {
      if (prefix !== undefined || !/^[a-z\d-]+(?:\.[a-z\d-]+)*$/i.test(literal))
        throw new OutboundDestinationError();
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
          throw new OutboundDestinationError();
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

export async function resolveOutboundDestination(baseUrl: string, signal: AbortSignal, allowlist: string,
  mode: "model" | "git" | "git-test" = "model", lookupAddresses = lookupAll) {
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
    throw new OutboundDestinationError();
  }
  signal.throwIfAborted();
  const hostname = bare(url.hostname);
  const literal = isIP(hostname);
  const { hosts, ips } = allowedDestinations(allowlist);
  const records = literal
    ? [{ address: hostname, family: literal }]
    : await new Promise<Awaited<ReturnType<typeof lookupAll>>>(
        (resolve, reject) => {
          const onAbort = () => reject(signal.reason);
          signal.addEventListener("abort", onAbort, { once: true });
          void lookupAddresses(url.hostname)
            .then(resolve, reject)
            .finally(() => {
              signal.removeEventListener("abort", onAbort);
            });
        },
      ).catch(() => {
        if (signal.aborted) throw signal.reason;
        throw new OutboundDestinationError();
      });
  signal.throwIfAborted();
  if (
    !records.length ||
    records.some((record) => {
      const ip = address(record.address);
      if (mode === "git-test" && literal && (hostname === "127.0.0.1" || hostname === "::1")) return false;
      if (mode !== "model" && (isDisallowedAddress(ip) || !publicAddress(ip) && !/^198\.(18|19)\./.test(ip))) return true;
      return (
        !hosts.has(hostname) &&
        !ips.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4") &&
        !publicAddress(ip)
      );
    })
  )
    throw new OutboundDestinationError();
  return { url, records };
}

function lookupAll(hostname: string) {
  return lookup(hostname, { all: true });
}
