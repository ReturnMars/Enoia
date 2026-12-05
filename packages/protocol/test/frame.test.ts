import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_EVENT_DATA_BYTES, MAX_FRAME_BYTES, ProtocolFrameError, canonicalJson, hashEventPayload,
  parseRuntimeFrame, serializeRuntimeFrame } from "../src/index.ts";

const envelope = { v: 1, messageId: "message-1", traceId: "trace-1", sessionEpoch: 4 };
const offer = { runId: "run-1", taskId: "task", role: "developer", repoId: "repo", timeoutSec: 60 };
const snapshot = { ...offer, fence: 2, projectId: "project", baseCommit: "abc", promptBundle: "go", allowedPathsHint: [] };
const timestamp = "2026-12-05T00:00:00.000Z";
const event = { ...envelope, type: "RUN_EVENT", payload: { runId: "run-1", fence: 2, seq: 1, kind: "log", data: { text: "日志" } } };
const hello = { os: "darwin", arch: "arm64", agents: ["codex"], maxConcurrency: 1, repoIds: ["repo"] };

for (const [type, payload] of Object.entries({
  WELCOME: { nodeId: "node", sessionEpoch: 4, heartbeatIntervalMs: 15_000, offlineTimeoutMs: 45_000 },
  HELLO: hello, RESUME: { runs: [{ runId: "run-1", fence: 2, localExecId: null, lastSeq: 0, processAlive: false,
    state: "stopped", processTreeExitedAt: timestamp }] },
  RESUME_ACK: { resolvedRunIds: ["run-1"] },
  HEARTBEAT: { activeRunIds: ["run-1"], usedSlots: 1, maxConcurrency: 1 }, RUN_OFFER: offer,
  RUN_ACCEPT: { runId: "run-1" }, RUN_REJECT: { runId: "run-1", reasonCode: "DRAINING" },
  RUN_START: { runId: "run-1", fence: 2, snapshot }, RUN_CANCEL: { runId: "run-1", fence: 0, reason: "user" },
  RUN_EVENT: event.payload, EVENT_ACK: { runId: "run-1", ackedSeq: 0 },
})) test(`round trips strict ${type} frames`, () => {
  const frame = { ...envelope, type, payload };
  assert.deepEqual(parseRuntimeFrame(Buffer.from(serializeRuntimeFrame(frame))), frame);
  assert.throws(() => serializeRuntimeFrame({ ...frame, payload: { ...payload, extra: true } }), { code: "INVALID_FRAME" });
});

test("validates RESUME_ACK identities and bounds both offered and started run timeouts", () => {
  for (const resolvedRunIds of [undefined, "run-1", [""], [123]]) {
    assert.throws(() => parseRuntimeFrame(JSON.stringify({ ...envelope, type: "RESUME_ACK", payload: { resolvedRunIds } })),
      { code: "INVALID_FRAME" });
  }
  for (const timeoutSec of [86_400, 86_401]) {
    for (const frame of [
      { ...envelope, type: "RUN_OFFER", payload: { ...offer, timeoutSec } },
      { ...envelope, type: "RUN_START", payload: { runId: snapshot.runId, fence: snapshot.fence, snapshot: { ...snapshot, timeoutSec } } },
    ]) {
      if (timeoutSec === 86_400) assert.deepEqual(parseRuntimeFrame(serializeRuntimeFrame(frame)), frame);
      else assert.throws(() => serializeRuntimeFrame(frame), { code: "INVALID_FRAME" });
    }
  }
});

test("accepts the int4 limit and rejects larger protocol integers", () => {
  const frames = (value: number) => [
    { ...envelope, sessionEpoch: value, type: "HELLO", payload: hello },
    { ...envelope, type: "HELLO", payload: { ...hello, maxConcurrency: value } },
    { ...envelope, type: "HEARTBEAT", payload: { activeRunIds: [], usedSlots: value, maxConcurrency: 1 } },
    { ...envelope, type: "HEARTBEAT", payload: { activeRunIds: [], usedSlots: 0, maxConcurrency: value } },
    { ...envelope, type: "RESUME", payload: { runs: [{ runId: snapshot.runId, fence: 2, localExecId: null,
      lastSeq: value, processAlive: false, state: "stopped", processTreeExitedAt: timestamp }] } },
    { ...event, payload: { ...event.payload, seq: value } },
    { ...event, payload: { ...event.payload, fence: value } },
    { ...envelope, type: "RUN_START", payload: { runId: snapshot.runId, fence: value, snapshot: { ...snapshot, fence: value } } },
    { ...envelope, type: "EVENT_ACK", payload: { runId: snapshot.runId, ackedSeq: value } },
  ];
  for (const frame of frames(2_147_483_647)) assert.deepEqual(parseRuntimeFrame(serializeRuntimeFrame(frame)), frame);
  for (const frame of frames(2_147_483_648)) {
    assert.throws(() => parseRuntimeFrame(JSON.stringify(frame)), { code: "INVALID_FRAME" });
    assert.throws(() => serializeRuntimeFrame(frame), { code: "INVALID_FRAME" });
  }
});

test("rejects invalid UTF-8 and oversized raw input before parsing", () => {
  assert.throws(() => parseRuntimeFrame(Buffer.from([255])), { code: "INVALID_JSON" });
  assert.throws(() => parseRuntimeFrame("{"), { code: "INVALID_JSON" });
  assert.throws(() => parseRuntimeFrame("字".repeat(MAX_FRAME_BYTES / 3 + 1)), { code: "FRAME_TOO_LARGE" });
  const json = serializeRuntimeFrame(event);
  assert.deepEqual(parseRuntimeFrame(json.padEnd(MAX_FRAME_BYTES - (Buffer.byteLength(json) - json.length))), event);
  assert.throws(() => parseRuntimeFrame(json, json.length), { code: "FRAME_TOO_LARGE" });
  assert.throws(() => serializeRuntimeFrame({ ...event, traceId: "x".repeat(MAX_FRAME_BYTES) }), { code: "FRAME_TOO_LARGE" });
});

test("rejects spoofed HELLO fields, wrong version and inconsistent identities", () => {
  for (const key of ["ownerUserId", "visibility", "hostPaths"]) {
    assert.throws(() => serializeRuntimeFrame({ ...envelope, type: "HELLO", payload: { ...hello, [key]: "spoof" } }), ProtocolFrameError);
  }
  for (const value of [{ ...event, v: 2 }, { ...event, type: "unknown" }, { ...event, extra: 1 },
    { ...event, payload: { ...event.payload, seq: 0 } },
    { ...envelope, type: "RUN_START", payload: { runId: "run-1", fence: 3, snapshot } }]) {
    assert.throws(() => serializeRuntimeFrame(value), { code: "INVALID_FRAME" });
  }
});

test("bounds terminal data and validates exit proof", () => {
  const terminal = (data: unknown) => ({ ...event, payload: { ...event.payload, kind: "terminal", data } });
  for (const data of [{ outcome: "succeeded", processTreeExitedAt: timestamp }, { outcome: "cancelled", processTreeExitedAt: null },
    { outcome: "reconcile_required" }]) assert.deepEqual(parseRuntimeFrame(serializeRuntimeFrame(terminal(data))), terminal(data));
  for (const data of [{}, { outcome: "done" }, { outcome: "failed", processTreeExitedAt: "2026-02-30T00:00:00Z" }]) {
    assert.throws(() => serializeRuntimeFrame(terminal(data)), { code: "INVALID_FRAME" });
  }
  assert.throws(() => serializeRuntimeFrame({ ...event, payload: { ...event.payload,
    data: { text: "字".repeat(MAX_EVENT_DATA_BYTES / 3) } } }), { code: "INVALID_FRAME" });
});

test("canonical hash sorts nested and numeric-looking keys and keeps array order", () => {
  assert.equal(canonicalJson({ z: { 2: 0, 10: 1 }, a: ["x", null], omitted: undefined }), '{"a":["x",null],"z":{"10":1,"2":0}}');
  assert.match(hashEventPayload({ a: 1 }), /^[a-f0-9]{64}$/);
  assert.equal(hashEventPayload({ data: { b: 2, a: 1 }, kind: "log", truncated: undefined }),
    hashEventPayload({ kind: "log", data: { a: 1, b: 2 } }));
  assert.notEqual(hashEventPayload([1, 2]), hashEventPayload([2, 1]));
});

test("structured JSON preserves all literal keys for conflict detection", () => {
  const data = JSON.parse('{"nested":{"__proto__":{"key":true},"constructor":1}}');
  const frame = { ...event, payload: { ...event.payload, data } };
  assert.deepEqual(parseRuntimeFrame(serializeRuntimeFrame(frame)), frame);
  assert.notEqual(hashEventPayload(data), hashEventPayload({ nested: { constructor: 1 } }));
  assert.throws(() => serializeRuntimeFrame({ ...frame, payload: { ...frame.payload, data: [] } }), { code: "INVALID_FRAME" });
});
