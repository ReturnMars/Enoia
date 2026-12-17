import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  ERROR_DEFINITIONS,
  IDEMPOTENCY_HEADER,
  TRACE_HEADER,
  acceptedEnvelopeSchema,
  cursorPaginationSchema,
  errorCodeSchema,
  failureEnvelope,
  failureEnvelopeSchema,
  responseEnvelopeSchema,
  successEnvelope,
  traceIdSchema,
} from "../src/index.ts";

const traceId = "01938b3f-7dba-7ed5-815a-9b86de02a664";
const pageToken = "cursor/+==";

test("uses the v2 headers and accepts only RFC variant UUIDv7 trace IDs", () => {
  assert.equal(TRACE_HEADER, "X-Trace-Id");
  assert.equal(IDEMPOTENCY_HEADER, "Idempotency-Key");
  assert.equal(traceIdSchema.parse(traceId), traceId);
  for (const invalid of [
    "trace-1", traceId.replace("-7ed5-", "-4ed5-"), traceId.replace("-815a-", "-c15a-"),
    "00000000-0000-0000-0000-000000000000",
  ]) {
    assert.equal(traceIdSchema.safeParse(invalid).success, false);
  }
});

test("defaults only omitted page sizes, bounds decimal queries and preserves opaque tokens", () => {
  assert.deepEqual(cursorPaginationSchema.parse({}), { pageSize: 20 });
  for (const pageSize of [1, "1", 100, "100"]) {
    assert.deepEqual(cursorPaginationSchema.parse({ pageSize, pageToken }), { pageSize: Number(pageSize), pageToken });
  }
  for (const pageSize of [0, "0", -1, 1.5, "1.5", "1e2", "0x10", "", " ", true, null, [10], 101, "101"]) {
    assert.equal(cursorPaginationSchema.safeParse({ pageSize }).success, false);
  }
  for (const invalid of [{ page: 2 }, { pageToken: "" }, { pageToken: "  " }, { pageToken: 1 }]) {
    assert.equal(cursorPaginationSchema.safeParse(invalid).success, false);
  }
});

const listResponseSchema = responseEnvelopeSchema(z.array(z.int()));
const success = successEnvelope([1], { traceId, nextPageToken: pageToken });
const failure = failureEnvelope({
  code: "VALIDATION_ERROR", message: "Invalid page size", traceId,
  details: [{ field: "pageSize", reason: "out of range" }],
});

for (const [name, actual, expected] of [
  ["paginated result", success, { ok: true, data: [1], meta: { traceId, nextPageToken: pageToken } }],
  ["empty final page", successEnvelope([], { traceId }), { ok: true, data: [], meta: { traceId } }],
  ["validation failure", failure, {
    ok: false, error: {
      code: "VALIDATION_ERROR", message: "Invalid page size", traceId, retryable: false,
      details: [{ field: "pageSize", reason: "out of range" }],
    },
  }],
  ["retryable failure", failureEnvelope({ code: "QUOTA_EXCEEDED", message: "Quota exhausted", traceId }), {
    ok: false, error: { code: "QUOTA_EXCEEDED", message: "Quota exhausted", traceId, retryable: true },
  }],
] as const) {
  test(`round trips the ${name} through the shared response schema`, () => {
    assert.deepEqual(actual, expected);
    assert.deepEqual(listResponseSchema.parse(JSON.parse(JSON.stringify(actual))), expected);
  });
}

test("rejects invalid payloads, malformed metadata and mixed envelope branches", () => {
  for (const invalid of [
    { ...success, data: ["1"] }, { ...success, meta: {} }, { ...success, meta: { traceId: "trace" } },
    { ...success, meta: { traceId, nextPageToken: "" } }, { ...success, error: failure.error },
    { ...failure, data: [] }, { ...failure, meta: { traceId } }, { ok: true, meta: { traceId } },
  ]) {
    assert.equal(listResponseSchema.safeParse(invalid).success, false);
  }
});

test("validates the 202 accepted operation with an optional resource ID", () => {
  const operation = { operationId: "op-1", status: "accepted" };
  for (const data of [operation, { ...operation, resourceId: "doc-1" }]) {
    const response = successEnvelope(data, { traceId });
    assert.deepEqual(acceptedEnvelopeSchema.parse(response), response);
  }
  for (const data of [
    { status: "accepted" }, { ...operation, operationId: " " }, { ...operation, status: "done" },
    { ...operation, resourceId: "" }, { ...operation, resourceId: 1 },
  ]) {
    assert.equal(acceptedEnvelopeSchema.safeParse(successEnvelope(data, { traceId })).success, false);
  }
});

test("locks the 13 v2 business errors to their HTTP status and retry policy", () => {
  const cases = [
    ["VALIDATION_ERROR", 400, false],
    ["UNAUTHENTICATED", 401, false],
    ["FORBIDDEN", 403, false],
    ["HUMAN_ONLY_REQUIRED", 403, false],
    ["NOT_FOUND", 404, false],
    ["STALE_FENCE", 409, false],
    ["VERSION_CONFLICT", 409, true],
    ["INVALID_STATE_TRANSITION", 409, false],
    ["P0_DEPENDENCY_BLOCKED", 409, false],
    ["SUBITEMS_INCOMPLETE", 409, false],
    ["RELEASE_GATE_NOT_MET", 409, false],
    ["IDEMPOTENCY_CONFLICT", 409, false],
    ["QUOTA_EXCEEDED", 429, true],
  ] as const;
  assert.deepEqual(new Set(errorCodeSchema.options), new Set(cases.map(([code]) => code)));
  for (const [code, httpStatus, retryable] of cases) {
    assert.deepEqual(ERROR_DEFINITIONS[code], { httpStatus, retryable });
    const response = failureEnvelope({ code, message: "Request failed", traceId });
    assert.deepEqual(failureEnvelopeSchema.parse(response), {
      ok: false, error: { code, message: "Request failed", retryable, traceId },
    });
    const mismatch = { ok: false, error: { ...response.error, retryable: !retryable } };
    assert.equal(failureEnvelopeSchema.safeParse(mismatch).success, false);
  }
});

test("rejects malformed errors, unknown codes and non-JSON details", () => {
  const response = failureEnvelope({ code: "NOT_FOUND", message: "No document", traceId });
  for (const change of [
    { code: "UNKNOWN" }, { code: "constructor" }, { message: " " }, { traceId: "trace" },
    { retryable: undefined }, { details: { count: 1n } }, { stack: "internal" },
  ]) {
    assert.equal(failureEnvelopeSchema.safeParse({ ok: false, error: { ...response.error, ...change } }).success, false);
  }
});
