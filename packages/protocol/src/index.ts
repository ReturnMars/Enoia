import { createHash } from "node:crypto";
import { z } from "zod";
import { diffDataSchema, isSafeRunEventData, terminalDeliveryFields, testResultDataSchema, usageDataSchema } from "./step4-events.ts";

export * from "./step4-events.ts";

export const MAX_FRAME_BYTES = 262_144;
export const MAX_EVENT_DATA_BYTES = MAX_FRAME_BYTES - 4096;
export const MAX_PROTOCOL_INTEGER = 2_147_483_647;
export const PROTOCOL_VERSION = 1;
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
export const DEFAULT_OFFLINE_TIMEOUT_MS = 45_000;
export const DEFAULT_RECONNECT_MAX_DELAY_MS = 5_000;

const id = z.string().min(1).refine(value => value === value.trim(), "Unexpected whitespace in identifier");
const int4 = z.int().max(MAX_PROTOCOL_INTEGER);
const positive = int4.positive();
const nonnegative = int4.nonnegative();
export const runtimeRoleSchema = z.enum(["architect", "developer", "reviewer", "qa"]);
export const permissionModeSchema = z.enum(["deny", "reads", "allow"]);
export const processExitTimestampSchema = z.iso.datetime({ offset: true })
  .refine(value => Number.isFinite(Date.parse(value)));
export const terminalOutcomeSchema = z.enum(["succeeded", "failed", "cancelled", "timed_out", "reconcile_required"]);
export const rejectReasonSchema = z.enum([
  "SLOTS_FULL", "REPO_NOT_MAPPED", "DRAINING", "AGENT_UNAVAILABLE", "RECONCILING", "DUPLICATE_RUN", "INTERNAL_ERROR",
]);
export const cancelReasonSchema = z.enum(["user", "timeout", "revoked", "reconcile"]);
const run = z.strictObject({ runId: id });
const fenced = run.extend({ fence: positive });
const offer = run.extend({ taskId: id, role: runtimeRoleSchema, repoId: id, agent: id.optional(), timeoutSec: positive.max(86_400) });
export const runSnapshotSchema = offer.extend({
  fence: positive, projectId: id, baseCommit: id, promptBundle: z.string().min(1),
  allowedPathsHint: z.array(id), skillVersion: id.optional(),
  templateSource: z.enum(["builtin", "workspace", "project"]).optional(),
  templateVersion: positive.optional(), templateRevisionId: id.nullable().optional(),
  taskKey: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional(), baseBranch: id.optional(),
  skillDigest: z.string().regex(/^(?:sha256:)?[a-f0-9]{64}$/).optional(), permissionMode: permissionModeSchema.optional(),
  testCommand: id.optional(), deliveryEnabled: z.boolean().optional(),
  candidateId: id.optional(), candidateCommit: z.string().regex(/^[0-9a-f]{40}$/i).optional(),
  candidateBundleSha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(), sourceRunId: id.optional(), heterogeneousFallback: z.boolean().optional(),
});
export const resumeRunSchema = fenced.extend({
  localExecId: id.nullable(), lastSeq: nonnegative, processAlive: z.boolean(),
  state: z.enum(["running", "stopped", "reconcile_required"]), processTreeExitedAt: processExitTimestampSchema.nullable(),
});
export const terminalDataSchema = z.looseObject({
  outcome: terminalOutcomeSchema, processTreeExitedAt: processExitTimestampSchema.nullable().optional(),
  ...terminalDeliveryFields,
});
export type TerminalData = z.infer<typeof terminalDataSchema>;

const legacyEventData = z.strictObject({ phase: z.string().optional(), text: z.string().optional() });
const structuredEvents = { diff: diffDataSchema, test_result: testResultDataSchema, usage: usageDataSchema };
type JsonValue = z.infer<ReturnType<typeof z.json>>;
function isJsonValue(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return Array.from(value).every(isJsonValue);
  return isJsonRecord(value);
}

function isJsonRecord(value: unknown): boolean {
  return typeof value === "object" && value !== null && [Object.prototype, null].includes(Object.getPrototypeOf(value))
    && Object.values(value).every(isJsonValue);
}

export const runEventSchema = run.extend({
  fence: nonnegative, seq: positive,
  kind: z.enum(["phase", "log", "diff", "test_result", "usage", "terminal"]),
  data: z.custom<Record<string, JsonValue>>(isJsonRecord), truncated: z.boolean().optional(),
}).superRefine((event, context) => {
  if (event.kind === "terminal" && !terminalDataSchema.safeParse(event.data).success) {
    context.addIssue({ code: "custom", path: ["data"], message: "Invalid terminal outcome or exit timestamp" });
  }
  if (event.kind in structuredEvents && !legacyEventData.safeParse(event.data).success &&
    !structuredEvents[event.kind as keyof typeof structuredEvents].safeParse(event.data).success) {
    context.addIssue({ code: "custom", path: ["data"], message: "Invalid structured event data" });
  }
  if (!isSafeRunEventData(event.data)) {
    context.addIssue({ code: "custom", path: ["data"], message: "Host paths and credentials are not allowed in events" });
  }
  if (Buffer.byteLength(JSON.stringify(event.data), "utf8") > MAX_EVENT_DATA_BYTES) {
    context.addIssue({ code: "custom", path: ["data"], message: "Event data exceeds byte limit" });
  }
});

export const envelopeSchema = z.strictObject({
  v: z.literal(PROTOCOL_VERSION), messageId: id, traceId: id, sessionEpoch: positive,
});

export const messageSchema = z.discriminatedUnion("type", [
  envelopeSchema.extend({ type: z.literal("WELCOME"), payload: z.strictObject({
    nodeId: id, sessionEpoch: positive, heartbeatIntervalMs: positive, offlineTimeoutMs: positive,
  }) }),
  envelopeSchema.extend({ type: z.literal("HELLO"), payload: z.strictObject({
    os: id, arch: id, agents: z.array(id), maxConcurrency: positive, repoIds: z.array(id),
  }) }),
  envelopeSchema.extend({ type: z.literal("RESUME"), payload: z.strictObject({ runs: z.array(resumeRunSchema) }) }),
  envelopeSchema.extend({ type: z.literal("RESUME_ACK"), payload: z.strictObject({ resolvedRunIds: z.array(id) }) }),
  envelopeSchema.extend({ type: z.literal("HEARTBEAT"), payload: z.strictObject({
    activeRunIds: z.array(id), usedSlots: nonnegative, maxConcurrency: positive,
  }) }),
  envelopeSchema.extend({ type: z.literal("RUN_OFFER"), payload: offer }),
  envelopeSchema.extend({ type: z.literal("RUN_ACCEPT"), payload: run }),
  envelopeSchema.extend({ type: z.literal("RUN_REJECT"), payload: run.extend({
    reasonCode: rejectReasonSchema, detail: z.string().optional(),
  }) }),
  envelopeSchema.extend({ type: z.literal("RUN_START"), payload: fenced.extend({ snapshot: runSnapshotSchema }) }),
  envelopeSchema.extend({ type: z.literal("RUN_CANCEL"), payload: run.extend({
    fence: nonnegative, reason: cancelReasonSchema,
  }) }),
  envelopeSchema.extend({ type: z.literal("RUN_EVENT"), payload: runEventSchema }),
  envelopeSchema.extend({ type: z.literal("EVENT_ACK"), payload: run.extend({ ackedSeq: nonnegative }) }),
]).superRefine((frame, context) => {
  if ((frame.type === "WELCOME" && frame.sessionEpoch !== frame.payload.sessionEpoch)
    || (frame.type === "RUN_START" && (frame.payload.runId !== frame.payload.snapshot.runId
      || frame.payload.fence !== frame.payload.snapshot.fence))) {
    context.addIssue({ code: "custom", path: ["payload"], message: "Inconsistent frame identity" });
  }
});

export type RuntimeMessage = z.infer<typeof messageSchema>;
export type RunSnapshot = Readonly<Omit<z.infer<typeof runSnapshotSchema>, "allowedPathsHint">> & {
  readonly allowedPathsHint: readonly string[];
};
export type RuntimeRole = z.infer<typeof runtimeRoleSchema>;
export type ResumeRun = z.infer<typeof resumeRunSchema>;
export type RunEvent = z.infer<typeof runEventSchema>;
export type TerminalOutcome = z.infer<typeof terminalOutcomeSchema>;
export type CancelReason = z.infer<typeof cancelReasonSchema>;
export type RejectReason = z.infer<typeof rejectReasonSchema>;

export class ProtocolFrameError extends Error {
  readonly code: "FRAME_TOO_LARGE" | "INVALID_JSON" | "INVALID_FRAME";
  constructor(code: ProtocolFrameError["code"]) {
    super(code);
    this.code = code;
    this.name = "ProtocolFrameError";
  }
}

function validateFrame(value: unknown): RuntimeMessage {
  try {
    const result = messageSchema.safeParse(value);
    if (result.success) return result.data;
  } catch {
    throw new ProtocolFrameError("INVALID_FRAME");
  }
  throw new ProtocolFrameError("INVALID_FRAME");
}

export function parseRuntimeFrame(raw: string | Uint8Array, maxFrameBytes = MAX_FRAME_BYTES): RuntimeMessage {
  if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 1) throw new RangeError("Invalid runtime frame byte limit");
  if ((typeof raw === "string" ? Buffer.byteLength(raw, "utf8") : raw.byteLength) > Math.min(MAX_FRAME_BYTES, maxFrameBytes)) {
    throw new ProtocolFrameError("FRAME_TOO_LARGE");
  }
  let value: unknown;
  try {
    value = JSON.parse(typeof raw === "string" ? raw : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw));
  } catch {
    throw new ProtocolFrameError("INVALID_JSON");
  }
  return validateFrame(value);
}

export function serializeRuntimeFrame(message: unknown): string {
  const json = JSON.stringify(validateFrame(message));
  if (Buffer.byteLength(json, "utf8") > MAX_FRAME_BYTES) throw new ProtocolFrameError("FRAME_TOO_LARGE");
  return json;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string"
    || (typeof value === "number" && Number.isFinite(value))) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${Array.from(value, canonicalJson).join(",")}]`;
  if (typeof value !== "object" || value === null
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError("Expected a JSON value");
  }
  const entries = Object.entries(value).filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
}

export function hashEventPayload(payload: unknown): string {
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

export * from "./v2.ts";
