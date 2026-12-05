import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ChatError } from "./errors.ts";

export const CHAT_KEY_ID = "v1";

export interface ApiKeyBinding {
  workspaceId: string;
  ownerUserId?: string | null;
  recordId: string;
}

export interface EncryptedApiKey {
  keyId: string;
  nonce: string;
  tag: string;
  ciphertext: string;
  keyMask: string;
}

function decodeBase64(value: string, encoding: "base64" | "base64url"): Buffer {
  const bytes = Buffer.from(value, encoding);
  const canonical = bytes.toString(encoding);
  if (value !== canonical && value !== canonical.replace(/=+$/, "")) {
    throw new Error("Non-canonical binary encoding.");
  }
  return bytes;
}

function requireMasterKey(masterKey: Uint8Array): void {
  if (
    masterKey.byteLength !== 32 ||
    [1, 2, 4, 8, 16].some((period) =>
      masterKey.every((byte, index) => byte === masterKey[index % period]),
    )
  ) {
    throw new ChatError("CHAT_KEY_UNAVAILABLE");
  }
}

export function parseChatMasterKey(value: string | undefined): Buffer {
  try {
    const key = value?.trim() ?? "";
    const bytes = /^[\da-f]{64}$/i.test(key)
      ? Buffer.from(key, "hex")
      : decodeBase64(key.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (/[+/]/.test(key) && /[-_]/.test(key))
      throw new Error("Mixed Base64 alphabets.");
    requireMasterKey(bytes);
    return bytes;
  } catch {
    throw new ChatError("CHAT_KEY_UNAVAILABLE");
  }
}

function associatedData({
  workspaceId,
  ownerUserId,
  recordId,
}: ApiKeyBinding): Buffer {
  const owner = ownerUserId == null ? ["team"] : ["personal", ownerUserId];
  return Buffer.from(JSON.stringify([workspaceId, owner, recordId]), "utf8");
}

export function maskApiKey(plaintextApiKey: string): string {
  const characters = Array.from(plaintextApiKey);
  if (characters.length < 10) return "****";
  const prefix = plaintextApiKey.startsWith("sk-") ? "sk-" : "";
  return `${prefix}****${characters.slice(-4).join("")}`;
}

export function redactSecrets(
  text: string,
  secrets: readonly string[],
): string {
  const patterns = [...new Set(secrets)]
    .filter(Boolean)
    .sort((left, right) => right.length - left.length);
  if (patterns.length === 0) return text;
  return text.replace(
    new RegExp(
      patterns
        .map((secret) => secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("|"),
      "g",
    ),
    "[REDACTED]",
  );
}

export function encryptApiKey(
  input: ApiKeyBinding & {
    masterKey: Uint8Array;
    keyId?: typeof CHAT_KEY_ID;
    plaintextApiKey: string;
  },
): EncryptedApiKey {
  const { masterKey, keyId = CHAT_KEY_ID, plaintextApiKey } = input;
  requireMasterKey(masterKey);
  if (keyId !== CHAT_KEY_ID) throw new ChatError("CHAT_KEY_UNAVAILABLE");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey, nonce, {
    authTagLength: 16,
  });
  cipher.setAAD(associatedData(input));
  const ciphertext = Buffer.concat([
    cipher.update(plaintextApiKey, "utf8"),
    cipher.final(),
  ]);
  return {
    keyId,
    nonce: nonce.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    keyMask: maskApiKey(plaintextApiKey),
  };
}

export function decryptApiKey(
  input: ApiKeyBinding &
    Omit<EncryptedApiKey, "keyMask"> & {
      masterKey: Uint8Array;
    },
): string {
  requireMasterKey(input.masterKey);
  try {
    const nonce = decodeBase64(input.nonce, "base64");
    const tag = decodeBase64(input.tag, "base64");
    if (
      input.keyId !== CHAT_KEY_ID ||
      nonce.length !== 12 ||
      tag.length !== 16
    ) {
      throw new ChatError("CHAT_KEY_DECRYPT_FAILED");
    }
    const decipher = createDecipheriv("aes-256-gcm", input.masterKey, nonce, {
      authTagLength: 16,
    });
    decipher.setAAD(associatedData(input));
    decipher.setAuthTag(tag);
    const ciphertext = decodeBase64(input.ciphertext, "base64");
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new ChatError("CHAT_KEY_DECRYPT_FAILED");
  }
}
