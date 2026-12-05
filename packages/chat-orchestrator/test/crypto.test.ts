import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import {
  decryptApiKey,
  encryptApiKey,
  maskApiKey,
  parseChatMasterKey,
  redactSecrets,
} from "../src/index.ts";

const masterKey = randomBytes(32);
const plaintextApiKey = "sk-test-credential-1234";
const identity = {
  workspaceId: "workspace",
  ownerUserId: "user",
  recordId: "config",
};

test("accepts canonical hex, standard Base64 and URL-safe Base64 with or without padding", () => {
  const key = Buffer.from(
    Array.from({ length: 32 }, (_, index) => 255 - index),
  );
  for (const encoded of [
    key.toString("hex").toUpperCase(),
    key.toString("base64"),
    key.toString("base64").slice(0, -1),
    key.toString("base64url"),
    `${key.toString("base64url").slice(0, 43)}=`,
  ]) {
    assert.deepEqual(parseChatMasterKey(encoded), key);
  }
});

test("rejects missing, weak, malformed or wrong-length master keys without echoing them", () => {
  const invalid = [
    undefined,
    "",
    "invalid-private-sample",
    "00".repeat(32),
    "deadbeef".repeat(8),
    "f0".repeat(31),
    "x".repeat(43),
    `${masterKey.toString("base64")}!`,
    Buffer.alloc(16, 1).toString("base64"),
  ];
  for (const key of invalid) {
    assert.throws(() => parseChatMasterKey(key), {
      code: "CHAT_KEY_UNAVAILABLE",
      message: "Configure a valid chat master key.",
    });
  }
  assert.throws(
    () =>
      encryptApiKey({
        ...identity,
        masterKey: Buffer.alloc(31),
        plaintextApiKey,
      }),
    { code: "CHAT_KEY_UNAVAILABLE" },
  );
});

test("round trips UTF-8 with a random 96-bit nonce and exact 128-bit authentication tag", () => {
  const plaintext = `${plaintextApiKey}🔒`;
  const first = encryptApiKey({
    ...identity,
    masterKey,
    plaintextApiKey: plaintext,
  });
  const second = encryptApiKey({
    ...identity,
    masterKey,
    plaintextApiKey: plaintext,
  });
  assert.equal(first.keyId, "v1");
  assert.notEqual(first.nonce, second.nonce);
  assert.notEqual(first.ciphertext, second.ciphertext);
  assert.equal(Buffer.from(first.nonce, "base64").length, 12);
  assert.equal(Buffer.from(first.tag, "base64").length, 16);
  assert.equal(decryptApiKey({ ...identity, masterKey, ...first }), plaintext);
});

test("rejects tampered AAD, ciphertext, nonce, tag, wrong master key and unsupported key versions", () => {
  const encrypted = encryptApiKey({ ...identity, masterKey, plaintextApiKey });
  function flip(value: string): string {
    const bytes = Buffer.from(value, "base64");
    bytes[0] = (bytes[0] ?? 0) ^ 1;
    return bytes.toString("base64");
  }
  for (const overrides of [
    { workspaceId: "elsewhere" },
    { ownerUserId: "other-user" },
    { ownerUserId: null },
    { recordId: "clone" },
    { ciphertext: flip(encrypted.ciphertext) },
    { tag: flip(encrypted.tag) },
    { nonce: flip(encrypted.nonce) },
    { nonce: Buffer.alloc(11).toString("base64") },
    { tag: Buffer.alloc(15).toString("base64") },
    { ciphertext: encrypted.ciphertext + "!" },
    { keyId: "v2" },
    { masterKey: randomBytes(32) },
  ]) {
    assert.throws(
      () =>
        decryptApiKey({ ...identity, masterKey, ...encrypted, ...overrides }),
      {
        code: "CHAT_KEY_DECRYPT_FAILED",
        message: "The configured model credential could not be decrypted.",
      },
    );
  }
});

test("binds distinct tuple boundaries and distinguishes team from a user named team", () => {
  const encrypted = encryptApiKey({
    workspaceId: "a:b",
    ownerUserId: "c",
    recordId: "d",
    masterKey,
    plaintextApiKey,
  });
  assert.throws(
    () =>
      decryptApiKey({
        workspaceId: "a",
        ownerUserId: "b:c",
        recordId: "d",
        masterKey,
        ...encrypted,
      }),
    { code: "CHAT_KEY_DECRYPT_FAILED" },
  );
  const team = encryptApiKey({
    ...identity,
    ownerUserId: null,
    masterKey,
    plaintextApiKey,
  });
  assert.equal(
    decryptApiKey({
      workspaceId: identity.workspaceId,
      recordId: identity.recordId,
      masterKey,
      ...team,
    }),
    plaintextApiKey,
  );
  assert.throws(
    () =>
      decryptApiKey({ ...identity, ownerUserId: "team", masterKey, ...team }),
    { code: "CHAT_KEY_DECRYPT_FAILED" },
  );
});

test("masks short keys completely and redacts literal, overlapping and repeated matches", () => {
  assert.equal(maskApiKey(plaintextApiKey), "sk-****1234");
  assert.equal(maskApiKey("tiny"), "****");
  assert.equal(maskApiKey("🔒🔒🔒🔒🔒"), "****");
  assert.equal(maskApiKey("arbitrary-key"), "****-key");
  assert.equal(
    redactSecrets(
      `bad: ${plaintextApiKey}; regex a.*b; repeat ${plaintextApiKey}`,
      ["sk-test", "a.*b", "", plaintextApiKey],
    ),
    "bad: [REDACTED]; regex [REDACTED]; repeat [REDACTED]",
  );
  assert.equal(redactSecrets("intact", []), "intact");
});
