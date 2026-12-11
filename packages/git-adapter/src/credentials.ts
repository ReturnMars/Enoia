import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { parseChatMasterKey } from "@enoia/chat-orchestrator";
import { GitAdapterError, parseGitHubRepoUrl } from "./contracts.ts";

export const GIT_KEY_ID = "v1";
export interface GitCredentialBinding {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly normalizedRepoUrl: string;
}
export interface EncryptedGitCredential {
  readonly keyId: typeof GIT_KEY_ID;
  readonly nonce: string;
  readonly tag: string;
  readonly ciphertext: string;
  readonly mask: string;
}

export function resolveGitMasterKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  try {
    return parseChatMasterKey(env.ENOIA_GIT_MASTER_KEY ?? env.ENOIA_CHAT_MASTER_KEY);
  } catch {
    throw new GitAdapterError("GIT_KEY_UNAVAILABLE");
  }
}

function aad(binding: GitCredentialBinding) {
  return Buffer.from(JSON.stringify(["enoia-git-credential-v1", binding.workspaceId, binding.projectId,
    parseGitHubRepoUrl(binding.normalizedRepoUrl).normalizedRepoUrl]));
}

export function maskGitCredential(token: string) {
  return token.length < 10 ? "****" : `****${Array.from(token).slice(-4).join("")}`;
}

export function encryptGitCredential(token: string, binding: GitCredentialBinding, key = resolveGitMasterKey()): EncryptedGitCredential {
  if (key.byteLength !== 32) throw new GitAdapterError("GIT_KEY_UNAVAILABLE");
  if (!token || /[\s\p{Cc}]/u.test(token)) throw new GitAdapterError("INVALID_CREDENTIAL");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  cipher.setAAD(aad(binding));
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return { keyId: GIT_KEY_ID, nonce: nonce.toString("base64"), tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"), mask: maskGitCredential(token) };
}

function decode(value: string, length?: number) {
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length || (length !== undefined && bytes.length !== length) || bytes.toString("base64") !== value) throw new Error();
  return bytes;
}

export function decryptGitCredential(envelope: Omit<EncryptedGitCredential, "keyId"> & { keyId: string },
  binding: GitCredentialBinding, key = resolveGitMasterKey()): string {
  if (key.byteLength !== 32) throw new GitAdapterError("GIT_KEY_UNAVAILABLE");
  try {
    if (envelope.keyId !== GIT_KEY_ID) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", key, decode(envelope.nonce, 12), { authTagLength: 16 });
    decipher.setAAD(aad(binding));
    decipher.setAuthTag(decode(envelope.tag, 16));
    return Buffer.concat([decipher.update(decode(envelope.ciphertext)), decipher.final()]).toString("utf8");
  } catch {
    throw new GitAdapterError("GIT_CREDENTIAL_DECRYPT_FAILED");
  }
}
