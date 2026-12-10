import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseRuntimeFrame,
  parseRuntimeV2Frame,
  serializeRuntimeV2Frame,
  nonRepoWorkspaceSchema,
  attemptTerminalSchema,
} from "../src/index.ts";
const envelope = { v: 2, messageId: "m", traceId: "t", sessionEpoch: 1 };
const hello = {
  ...envelope,
  type: "HELLO_V2",
  payload: {
    os: "linux",
    arch: "x64",
    agents: [],
    models: [],
    dataBoundaries: [],
    workspaceModes: ["non_repo_task"],
    capabilities: [],
    maxConcurrency: 1,
    quota: { paused: false },
  },
};
test("v2 strict frames preserve unknown quota and reject v1, pollution, unknown fields and int4 overflow", () => {
  const raw = serializeRuntimeV2Frame(hello);
  assert.deepEqual(parseRuntimeV2Frame(raw), hello);
  assert.throws(() => parseRuntimeFrame(raw));
  for (const invalid of [
    raw.replace('"paused"', '"__proto__":{},"paused"'),
    raw.replace('"paused"', '"constructor":{},"paused"'),
    raw.replace('"v":2', '"v":1'),
    raw.replace('"paused"', '"extra":true,"paused"'),
    raw.replace('"maxConcurrency":1', '"maxConcurrency":2147483648'),
  ])
    assert.throws(() => parseRuntimeV2Frame(invalid), {
      code: "INVALID_FRAME",
    });
  assert.throws(() => parseRuntimeV2Frame(Uint8Array.of(255)), {
    code: "INVALID_JSON",
  });
  assert.throws(() => parseRuntimeV2Frame("字".repeat(90000)), {
    code: "FRAME_TOO_LARGE",
  });
  assert.throws(
    () =>
      serializeRuntimeV2Frame({
        ...envelope,
        type: "ATTEMPT_EVENT",
        payload: {
          attemptId: "a",
          seq: 1,
          fence: 1,
          kind: "log",
          data: { text: "字".repeat(90000) },
        },
      }),
    { code: "FRAME_TOO_LARGE" },
  );
  const ws = { mode: "non_repo_task", inputFiles: [], expectedOutputs: [] };
  assert.ok(nonRepoWorkspaceSchema.safeParse(ws).success);
  assert.ok(
    !nonRepoWorkspaceSchema.safeParse({ ...ws, baseCommit: "x" }).success,
  );
  assert.ok(
    !attemptTerminalSchema.safeParse({
      status: "cancelled",
      uploadedArtifacts: [],
      exitProof: null,
    }).success,
  );
});
