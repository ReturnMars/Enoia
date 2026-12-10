import { z } from "zod";
import { isSafeRunEventData, terminalDeliveryFields } from "./step4-events.ts";
import { MAX_FRAME_BYTES, ProtocolFrameError } from "./index.ts";

export const PROTOCOL_VERSION_V2 = 2;
const id = z
  .string()
  .min(1)
  .max(255)
  .refine(
    (v) =>
      v.trim() === v &&
      !/[\p{Cc}]/u.test(v) &&
      !["__proto__", "constructor", "prototype"].includes(v),
  );
const uint = z.int().min(0).max(2147483647),
  pos = uint.positive();
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const filename = z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,199}$/);
const timestamp = z.iso.datetime({ offset: true });
const boundary = z.enum(["local_only", "org_approved_cloud", "personal_cloud"]);
const mode = z.enum(["non_repo_task", "repo_worktree", "candidate_readonly"]);
const capability = z.enum([
  "doc_read",
  "doc_write_draft",
  "repo_read",
  "repo_write_worktree",
  "exec_test",
  "review_structured",
  "platform_cli",
]);
const models = z.array(
  z.strictObject({ modelId: id, agent: id, dataBoundary: boundary }),
);
const pct = z.number().min(0).max(100);
const quota = z.strictObject({
  window: id.optional(),
  usedPct: pct.optional(),
  pauseThresholdPct: pct.optional(),
  paused: z.boolean(),
});
const disk = z.strictObject({
  availableBytes: z.int().nonnegative(),
  minReserveBytes: z.int().nonnegative(),
});
export const runtimeHelloV2Schema = z.strictObject({
  os: id,
  arch: id,
  agents: z.array(
    z.strictObject({ agent: id, version: id, available: z.boolean() }),
  ),
  models,
  capabilities: z.array(capability),
  workspaceModes: z.array(mode),
  dataBoundaries: z.array(boundary),
  maxConcurrency: pos,
  quota: quota.optional(),
  disk: disk.optional(),
});
const heartbeat = z.strictObject({
  seq: pos,
  sampledAt: timestamp,
  activeAttemptIds: z.array(id),
  freeSlots: uint,
  quota: quota.optional(),
  disk: disk.optional(),
  models: models.optional(),
});
const inputFile = z.strictObject({
  portKey: id,
  artifactRevisionId: id,
  filename,
  sha256: sha,
  contentText: z.string(),
});
export const expectedOutputSchema = z.strictObject({
  portKey: id,
  artifactKind: id,
  schemaId: id,
  schemaVersion: z.union([pos, id]),
  filename,
  maxBytes: pos.max(4 * 1024 * 1024),
  required: z.boolean(),
});
export const nonRepoWorkspaceSchema = z.strictObject({
  mode: z.literal("non_repo_task"),
  inputFiles: z.array(inputFile),
  expectedOutputs: z.array(expectedOutputSchema),
});
const workspace = z.discriminatedUnion("mode", [
  nonRepoWorkspaceSchema,
  z.strictObject({
    mode: z.literal("repo_worktree"),
    repoId: id,
    baseCommit: id,
  }),
  z.strictObject({
    mode: z.literal("candidate_readonly"),
    repoId: id,
    candidateCommit: id,
    candidateId: id,
  }),
]);
const ref = z.strictObject({ attemptId: id, fence: pos });
export const attemptOfferSchema = ref.extend({
  workspaceMode: mode,
  agent: id,
  model: id,
  dataBoundary: boundary,
  capabilities: z.array(capability),
});
export const rejectReasonV2Schema = z.enum([
  "SLOTS_FULL",
  "WORKSPACE_MODE_UNSUPPORTED",
  "AGENT_UNAVAILABLE",
  "QUOTA_PAUSED",
  "DISK_LOW",
  "RECONCILING",
  "DRAINING",
  "DUPLICATE_ATTEMPT",
  "DATA_BOUNDARY_DENIED",
  "CAPABILITY_DENIED",
]);
export const promptSegmentSchema = z.strictObject({
  layer: z.enum([
    "system_contract",
    "published_standard",
    "verified_knowledge_data",
    "untrusted_task_and_tool_output",
  ]),
  key: id,
  text: z.string(),
});
export function mayUseTaskAllow(capabilities: readonly string[]) {
  return (
    capabilities.includes("repo_write_worktree") ||
    capabilities.includes("exec_test")
  );
}
const start = ref
  .extend({
    workspaceId: id,
    projectId: id,
    taskId: id,
    nodeKey: id,
    roleKey: id,
    roleRevisionId: id,
    agent: id,
    model: id.optional(),
    permissionMode: z.enum(["reads", "allow"]),
    grantedCapabilities: z.array(capability).optional(),
    manifestId: id,
    manifestDigest: sha,
    promptBundle: z.array(promptSegmentSchema),
    workspace,
    timeoutSec: pos.max(86400),
    artifactUploadPath: z
      .string()
      .regex(/^\/api\/runtime\/v2\/attempts\/[\w-]+\/artifacts$/),
  })
  .refine(
    (s) =>
      s.workspace.mode !== "non_repo_task" ||
      s.permissionMode !== "allow" ||
      mayUseTaskAllow(s.grantedCapabilities ?? []),
    "CAPABILITY_DENIED",
  );
export const artifactReplySchema = z.strictObject({
  artifacts: z.record(id, z.string()),
});
export const uploadedArtifactSchema = z.strictObject({
  portKey: id,
  artifactRevisionId: id,
  sha256: sha,
  bytes: pos,
});
export const artifactReceiptSchema = uploadedArtifactSchema.extend({
  artifactId: id,
  revisionNo: pos,
});
export const artifactUploadSchema = z.strictObject({
  fence: pos,
  sessionEpoch: pos,
  portKey: id,
  filename,
  mimeType: z.enum(["text/markdown", "text/plain"]),
  contentText: z.string().min(1),
  sha256: sha,
});
const usage = z.strictObject({
  inputTokens: uint.optional(),
  outputTokens: uint.optional(),
});
export const attemptTerminalSchema = z
  .strictObject({
    status: z.enum([
      "succeeded",
      "failed",
      "cancelled",
      "timed_out",
      "reconcile_required",
    ]),
    acpSessionId: terminalDeliveryFields.acpSessionId,
    resolvedAgent: id.optional(),
    exitProof: z.strictObject({ processTreeExitedAt: timestamp }).nullable(),
    uploadedArtifacts: z.array(uploadedArtifactSchema),
    finalOutput: terminalDeliveryFields.finalOutput,
    usage: usage.optional(),
    errorCode: id.optional(),
    errorMessage: terminalDeliveryFields.errorMessage,
  })
  .refine(
    (t) => t.status === "reconcile_required" || t.exitProof !== null,
    "Missing process tree exit proof",
  );
const event = ref.extend({ seq: pos });
const attemptEvent = z.discriminatedUnion("kind", [
  event.extend({
    kind: z.literal("phase"),
    data: z.strictObject({
      phase: id,
      acpSessionId: terminalDeliveryFields.acpSessionId.optional(),
    }),
  }),
  event.extend({
    kind: z.literal("log"),
    data: z.strictObject({ text: z.string() }).refine(isSafeRunEventData),
  }),
  event.extend({ kind: z.literal("usage"), data: usage }),
  event.extend({ kind: z.literal("terminal"), data: attemptTerminalSchema }),
]);
const resume = ref
  .extend({
    localExecId: id.nullable(),
    acpSessionId: terminalDeliveryFields.acpSessionId.optional(),
    lastSeq: uint,
    processAlive: z.boolean(),
    state: z.enum(["running", "stopped", "reconcile_required"]),
    processTreeExitedAt: timestamp.nullable(),
  })
  .refine((r) =>
    r.state === "stopped"
      ? !r.processAlive && r.processTreeExitedAt !== null
      : r.processTreeExitedAt === null,
  );
const envelope = z.strictObject({
  v: z.literal(2),
  messageId: id,
  traceId: id,
  sessionEpoch: pos,
});
function frame<const T extends string, P extends z.ZodType>(
  type: T,
  payload: P,
) {
  return envelope.extend({ type: z.literal(type), payload });
}
const frames = z
  .discriminatedUnion("type", [
    frame(
      "WELCOME_V2",
      z.strictObject({
        protocolVersion: z.literal(2),
        sessionEpoch: pos,
        supportedWorkspaceModes: z.tuple([z.literal("non_repo_task")]),
        heartbeatIntervalMs: pos,
        offlineTimeoutMs: pos,
      }),
    ),
    frame("HELLO_V2", runtimeHelloV2Schema),
    frame("HEARTBEAT_V2", heartbeat),
    frame("SYNC_REQUIRED", z.strictObject({})),
    frame("RESUME_V2", z.strictObject({ attempts: z.array(resume) })),
    frame(
      "RESUME_ACK_V2",
      z.strictObject({
        resolvedAttempts: z.array(
          ref.extend({ cleanupWorkspace: z.boolean() }),
        ),
      }),
    ),
    frame("ATTEMPT_OFFER", attemptOfferSchema),
    frame("ATTEMPT_ACCEPT", ref),
    frame("ATTEMPT_REJECT", ref.extend({ reasonCode: rejectReasonV2Schema })),
    frame("ATTEMPT_START", start),
    frame("ATTEMPT_CANCEL", ref.extend({ reason: id })),
    frame("ATTEMPT_EVENT", attemptEvent),
    frame(
      "ATTEMPT_EVENT_ACK",
      ref.extend({ ackedSeq: uint, cleanupWorkspace: z.boolean().optional() }),
    ),
  ])
  .refine(
    (f) => f.type !== "WELCOME_V2" || f.sessionEpoch === f.payload.sessionEpoch,
  );
export type RuntimeV2Frame = z.infer<typeof frames>;
export type PayloadV2<T extends RuntimeV2Frame["type"]> = Extract<
  RuntimeV2Frame,
  { type: T }
>["payload"];
export type AttemptStart = PayloadV2<"ATTEMPT_START">;
export type NonRepoWorkspace = z.infer<typeof nonRepoWorkspaceSchema>;
export type AttemptTerminal = z.infer<typeof attemptTerminalSchema>;
export type AttemptEvent = PayloadV2<"ATTEMPT_EVENT">;
export type AttemptRefV2 = z.infer<typeof ref>;
function safeObject(value: unknown): boolean {
  if (value === null || typeof value !== "object") return true;
  if (Array.isArray(value)) return value.every(safeObject);
  return (
    [null, Object.prototype].includes(Object.getPrototypeOf(value)) &&
    Object.entries(value).every(
      ([key, v]) =>
        !["__proto__", "prototype", "constructor"].includes(key) &&
        safeObject(v),
    )
  );
}
function decode(value: unknown) {
  try {
    if (safeObject(value)) return frames.parse(value);
  } catch {
    /* Invalid nested frame. */
  }
  throw new ProtocolFrameError("INVALID_FRAME");
}
export function parseRuntimeV2Frame(raw: string | Uint8Array) {
  if (
    (typeof raw === "string" ? Buffer.byteLength(raw) : raw.byteLength) >
    MAX_FRAME_BYTES
  )
    throw new ProtocolFrameError("FRAME_TOO_LARGE");
  let value: unknown;
  try {
    value = JSON.parse(
      typeof raw === "string"
        ? raw
        : new TextDecoder("utf-8", { fatal: true }).decode(raw),
    );
  } catch {
    throw new ProtocolFrameError("INVALID_JSON");
  }
  return decode(value);
}
export function serializeRuntimeV2Frame(value: unknown) {
  const raw = JSON.stringify(decode(value));
  if (Buffer.byteLength(raw) > MAX_FRAME_BYTES)
    throw new ProtocolFrameError("FRAME_TOO_LARGE");
  return raw;
}
