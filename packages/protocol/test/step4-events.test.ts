import assert from "node:assert/strict";
import { test } from "node:test";
import { containsArtifactCredential, redactRunEventText, MAX_EVENT_DATA_BYTES, limitDiffData, limitRunLog, limitTerminalDelivery, limitTestResultData, runEventSchema,
  runSnapshotSchema, serializeRuntimeFrame, type DiffData } from "../src/index.ts";

const diff: DiffData = { baseCommit: "a".repeat(40), files: [{ path: "src/example.ts", status: "modified", additions: 3, deletions: 2 }],
  totalFiles: 1, totalAdditions: 3, totalDeletions: 2, patchSummary: "+ordinary update" };
const testResult = { command: "pnpm test", exitCode: 0, passed: true, durationMs: 120, outputSummary: "passed" };
const event = { runId: "run", seq: 1, fence: 1 };

test("v1 accepts both legacy and structured Step 4 payloads", () => {
  for (const [kind, data] of Object.entries({ diff, test_result: testResult, usage: { available: true, inputTokens: 45 },
    terminal: { outcome: "succeeded", hasCommits: true, diffSummary: diff, testSummary: testResult, usage: { available: false } } })) {
    assert.ok(runEventSchema.safeParse({ ...event, kind, data }).success);
    if (kind !== "terminal") for (const legacy of [{ phase: "run" }, { text: "old update" }]) {
      assert.ok(runEventSchema.safeParse({ ...event, kind, data: legacy }).success);
    }
  }
  assert.equal(runEventSchema.safeParse({ ...event, kind: "diff", data: { ...diff, totalFiles: -1 } }).success, false);
  assert.equal(runEventSchema.safeParse({ ...event, kind: "test_result", data: { command: "pnpm test" } }).success, false);
  assert.equal(runEventSchema.safeParse({ ...event, kind: "usage", data: { available: true, cacheReadTokens: -5 } }).success, false);
  assert.equal(runEventSchema.safeParse({ ...event, kind: "terminal", data: { outcome: "failed", bundleSha256: "oops" } }).success, false);
});

test("snapshot fields remain optional and validate Step 4 metadata", () => {
  const snapshot = { ...event, taskId: "task", projectId: "proj", repoId: "repo", role: "reviewer", timeoutSec: 1200,
    baseCommit: "base", promptBundle: "draft", allowedPathsHint: [] };
  const { seq, ...withoutSeq } = snapshot;
  assert.ok(seq && runSnapshotSchema.safeParse(withoutSeq).success);
  assert.ok(runSnapshotSchema.safeParse({ ...withoutSeq, taskKey: "demo-1", baseBranch: "main", permissionMode: "reads",
    skillDigest: "a".repeat(64), testCommand: "pnpm test", deliveryEnabled: false }).success);
  assert.equal(runSnapshotSchema.safeParse({ ...withoutSeq, permissionMode: "write" }).success, false);
});

test("redacts sensitive output and budgets escaped UTF-8 inside terminal frames", () => {
  const unsafe = 'ghp_synthetic_sample /Users/operator/run C:\\Users\\operator\\notes';
  for (const data of [{ text: unsafe }, { detail: { apiKey: "synthetic opaque data" } }, { text: "Authorization: Bearer fixture" }]) {
    assert.equal(runEventSchema.safeParse({ ...event, kind: "log", data }).success, false);
  }
  for (const path of ["/tmp/secret.txt", "../private/file", "C:\\work\\git.txt", "file:///tmp/private", "src/../x"]) {
    assert.equal(runEventSchema.safeParse({ ...event, kind: "diff", data: { ...diff, files: [{ ...diff.files[0], path }] } }).success, false);
  }
  const files = Array.from({ length: 3000 }, (_, index) => ({ path: `src/${index}-${"键".repeat(90)}.ts`, status: "modified", additions: 1, deletions: 0 }));
  const text = `${unsafe} opaque-value ${'你😀"\\\n'.repeat(60_000)}`;
  const limited = limitDiffData({ ...diff, files, totalFiles: files.length, patchSummary: text }, ["opaque-value"]);
  const tested = limitTestResultData({ ...testResult, outputSummary: text });
  const data = { outcome: "succeeded", ...limitTerminalDelivery({ diffSummary: limited, testSummary: tested,
    errorMessage: text, usage: { available: false, reason: text } }) };
  assert.equal(limited.totalFiles, files.length);
  assert.ok(limited.filesTruncated && limited.patchTruncated && tested.outputTruncated && limitRunLog(text).truncated);
  assert.ok(Buffer.byteLength(JSON.stringify(data)) <= MAX_EVENT_DATA_BYTES);
  const serialized = serializeRuntimeFrame({ v: 1, messageId: "message", traceId: "trace", sessionEpoch: 1,
    type: "RUN_EVENT", payload: { ...event, kind: "terminal", data } });
  for (const secret of ["ghp_", "/Users/", "C:\\Users", "opaque-value"]) {
    if (secret !== "opaque-value") assert.equal(serialized.includes(secret), false);
    else assert.equal(limited.patchSummary.includes(secret), false);
  }
  assert.ok(limitRunLog("/tmp/diagnostic").text.startsWith("[PATH]"));
});

test("artifact checks and log redaction detect JSON string credentials without filtering ordinary PRD text", () => {
  for (const field of ["password", "apiKey", "client_secret", "accessToken", "authorization"]) {
    const sample = JSON.stringify({ integration: { [field]: 'fixture"only' } }, null, 2);
    assert.equal(containsArtifactCredential(sample), true, field);
    assert.doesNotMatch(redactRunEventText(sample), /fixture|only/);
  }
  for (const text of ["https://example.invalid/api/team", "/api/orders", '{"field":"password","tokenCount":10}'])
    assert.equal(containsArtifactCredential(text), false);
});
