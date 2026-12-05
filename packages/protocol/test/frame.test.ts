import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRuntimeFrame } from "../src/index.ts";

const event = {
  v: 1, type: "RUN_EVENT", messageId: "message-1", traceId: "trace-1", sessionEpoch: 4,
  payload: { runId: "run-1", fence: 2, seq: 1, kind: "log", data: { text: "日志" } },
};

test("parses a versioned event and enforces UTF-8 byte limit", () => {
  const frame = JSON.stringify(event);
  assert.deepEqual(parseRuntimeFrame(frame, Buffer.byteLength(frame)), event);
  assert.throws(() => parseRuntimeFrame(frame, frame.length), RangeError);
});

test("rejects invalid JSON, version, type and payload", () => {
  assert.throws(() => parseRuntimeFrame("{", 1000), SyntaxError);
  for (const invalid of [
    { ...event, v: 2 },
    { ...event, type: "UNSUPPORTED" },
    { ...event, payload: { ...event.payload, seq: 0 } },
    { ...event, payload: { runId: "run-1" } },
  ]) {
    assert.throws(() => parseRuntimeFrame(JSON.stringify(invalid), 1000));
  }
});
