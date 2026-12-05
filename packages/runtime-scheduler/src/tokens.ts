import { randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const options = { N: 16_384, r: 8, p: 1 };
const prefix = "scrypt$16384$8$1$";
const deriveKey = promisify<Buffer, Buffer, number, typeof options, Buffer>(scrypt);

function decode(value: string, size: number) {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length !== Math.ceil(size * 4 / 3)) return null;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === size && bytes.toString("base64url") === value ? bytes : null;
}

export function issueRuntimeNodeToken() {
  const tokenId = randomBytes(16).toString("base64url");
  const secret = randomBytes(32);
  const salt = randomBytes(16);
  const hash = scryptSync(secret, salt, 32, options);
  return { tokenId, tokenHash: `${prefix}${salt.toString("base64url")}$${hash.toString("base64url")}`,
    plaintextToken: `orb_rt_${tokenId}.${secret.toString("base64url")}` };
}

export function parseBearerNodeToken(authHeader: string | null | undefined) {
  const match = /^Bearer orb_rt_([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(authHeader ?? "");
  if (!match || match[0] !== authHeader) return null;
  const [, tokenId, secret] = match;
  return tokenId && secret && decode(tokenId, 16) && decode(secret, 32) ? { tokenId, secret } : null;
}

export async function verifyRuntimeNodeToken(secret: string, tokenHash: string): Promise<boolean> {
  if (!tokenHash.startsWith(prefix)) return false;
  const [saltValue, hashValue, ...extra] = tokenHash.slice(prefix.length).split("$");
  const salt = saltValue && decode(saltValue, 16);
  const hash = hashValue && decode(hashValue, 32);
  const secretBytes = decode(secret, 32);
  if (!salt || !hash || !secretBytes || extra.length !== 0) return false;
  return timingSafeEqual(await deriveKey(secretBytes, salt, 32, options), hash);
}
