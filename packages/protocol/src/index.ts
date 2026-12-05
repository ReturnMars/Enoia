import { z } from "zod";

const id = z.string().min(1).refine((value) => value === value.trim(), "Unexpected whitespace in identifier");
const positiveInteger = z.int().positive();
const nonnegativeInteger = z.int().nonnegative();
const role = z.enum(["architect", "developer", "reviewer", "qa"]);
const run = z.object({ runId: id, fence: positiveInteger });
const start = run.extend({
  repoId: id,
  baseCommit: id,
  role,
  promptBundle: z.string().min(1),
  allowedPathsHint: z.array(id),
  timeoutSec: positiveInteger,
});
const envelope = z.strictObject({
  v: z.literal(1),
  messageId: id,
  traceId: id,
  sessionEpoch: nonnegativeInteger,
});

export const messageSchema = z.discriminatedUnion("type", [
  envelope.extend({ type: z.literal("HELLO"), payload: z.object({
    os: id, arch: id, agents: z.array(id), maxConcurrency: positiveInteger, repoIds: z.array(id),
  }) }),
  envelope.extend({ type: z.literal("RESUME"), payload: z.object({
    runs: z.array(run.extend({ localExecId: id, lastSeq: nonnegativeInteger, processAlive: z.boolean() })),
  }) }),
  envelope.extend({ type: z.literal("HEARTBEAT"), payload: z.object({
    activeRuns: z.array(run), occupiedSlots: nonnegativeInteger,
  }) }),
  envelope.extend({ type: z.literal("WELCOME"), payload: z.object({
    heartbeatIntervalSec: positiveInteger, offlineTimeoutSec: positiveInteger,
  }) }),
  envelope.extend({ type: z.literal("RUN_OFFER"), payload: z.object({ runId: id, repoId: id }) }),
  envelope.extend({ type: z.literal("RUN_ACCEPT"), payload: z.object({ runId: id }) }),
  envelope.extend({ type: z.literal("RUN_REJECT"), payload: z.object({ runId: id, reasonCode: id }) }),
  envelope.extend({ type: z.literal("RUN_START"), payload: start }),
  envelope.extend({ type: z.literal("RUN_CANCEL"), payload: run }),
  envelope.extend({ type: z.literal("RUN_EVENT"), payload: run.extend({
    seq: positiveInteger,
    kind: z.enum(["phase", "log", "diff", "test_result", "usage", "terminal"]),
    data: z.record(z.string(), z.json()),
  }) }),
  envelope.extend({ type: z.literal("EVENT_ACK"), payload: run.extend({ ackedSeq: nonnegativeInteger }) }),
]);

export type RuntimeMessage = z.infer<typeof messageSchema>;
export type RunSnapshot = Readonly<Omit<z.infer<typeof start>, "allowedPathsHint">> & {
  readonly allowedPathsHint: readonly string[];
};
export type RuntimeRole = z.infer<typeof role>;

export function parseRuntimeFrame(frame: string, maxFrameBytes: number): RuntimeMessage {
  if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes <= 0) {
    throw new RangeError("maxFrameBytes must be a positive safe integer");
  }
  if (Buffer.byteLength(frame, "utf8") > maxFrameBytes) {
    throw new RangeError("Runtime frame exceeds byte limit");
  }
  return messageSchema.parse(JSON.parse(frame));
}
