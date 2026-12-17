import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, max, sql } from "drizzle-orm";
import { z } from "zod";
import {
  workflowGraphV2Schema,
  workflowIdSchema as id,
  type WorkflowGraphV2,
} from "@enoia/workflow-engine";
import { taskTable as tasks, columnTable as columns } from "../database/schema";
import {
  backendProfilesTable as profiles,
  workflowInstancesTable as instances,
  workflowRevisionsTable as workflows,
  workflowEventsTable as events,
  deliveryProjectsTable as delivery,
  nodeAttemptsTable as attempts,
  artifactsTable as artifacts,
  artifactRevisionsTable as revisions,
} from "../database/enoia-v2-schema";
import { nextTaskPosition } from "../task/controllers/next-task-position";
import { assertV2WriterAllowedTx } from "./v2-project-writer";
import { bad } from "./v2-command-common";
import type { EnoiaTransaction as Tx } from "./guards";
import { extractedText } from "./v2-library";

export type Scope = { workspaceId: string; projectId: string };
export type Instance = typeof instances.$inferSelect;
export type Node = WorkflowGraphV2["nodes"][number];
export const reason = z
  .string()
  .trim()
  .min(1)
  .max(4000)
  .regex(/^[^\0]+$/);
const maxRevisionIds = 128;
export const revisionIds = z
  .array(id)
  .max(maxRevisionIds)
  .refine((ids) => new Set(ids).size === ids.length);
export const planFields = {
  title: id,
  description: reason,
  acceptanceCriteria: z.array(reason).min(1).max(64),
  workflowKey: id.optional(),
};
export const draftInput = z.strictObject({
  ...planFields,
  key: id.optional(),
  referenceDocumentIds: revisionIds.optional(),
  notes: reason.optional(),
});
export function startRevisionIds({
  inputRevisionIds = [],
  draftRevisionId,
}: {
  inputRevisionIds?: string[] | undefined;
  draftRevisionId?: string | undefined;
}) {
  return draftRevisionId && !inputRevisionIds.includes(draftRevisionId)
    ? [...inputRevisionIds, draftRevisionId]
    : inputRevisionIds;
}
export const stewardStartInput = z.strictObject({
  ...planFields,
  workflowRevisionId: id.optional(),
  draftRevisionId: id.optional(),
  inputRevisionIds: revisionIds.optional(),
  roleBackendOverrides: z.record(id, id).optional(),
  dependencies: z
    .array(
      z.strictObject({
        upstreamTaskId: id,
        outputPort: id,
        unlockOn: z.literal("artifact_accepted"),
      }),
    )
    .max(128)
    .optional(),
  estimatedMaxTokens: z.int().min(1).max(1000000).optional(),
}).refine((p) => startRevisionIds(p).length <= maxRevisionIds);
export const startInput = stewardStartInput.safeExtend({ sessionId: id.optional() });
export const switchInput = z.strictObject({
  taskId: id,
  instanceId: id,
  nodeKey: id,
  targetBackendProfileId: id,
  carriedRevisionIds: revisionIds,
  reason,
  sessionId: id.optional(),
});
export const acceptanceInput = z.strictObject({
  taskId: id,
  instanceId: id.optional(),
  expectedStatusRevision: z.int().positive(),
  candidateRevisionId: id,
  comment: reason.optional(),
});
export const countsSchema = z.record(id, z.int().nonnegative());
export const authorization = z.object({
  writerEpoch: z.int().positive(),
  estimatedMaxTokens: z.int().positive(),
  inputRevisionIds: revisionIds,
  acceptanceCriteria: z.array(reason),
  nodes: z.array(
    z.object({
      nodeKey: id,
      profileId: id,
      bindingId: id,
      model: id,
      roleRevisionId: id,
    }),
  ),
  actorUserId: id,
});
export const switchedSchema = switchInput
  .extend({
    actorUserId: id,
    bindingId: id,
    fixedStandardRevisionIds: z.array(id).optional(),
  })
  .strip();
export function nodeAuthorization(
  history: (typeof events.$inferSelect)[],
  nodeKey: string | null,
) {
  const plan = authorization.parse(
    history.find((e) => e.type === "instance.started")?.payload,
  );
  const chosen = plan.nodes.find((n) => n.nodeKey === nodeKey);
  if (!chosen) throw bad(409, "NODE_NOT_EXECUTABLE");
  const switchEvent = history
    .filter((e) => e.type === "backend.switched")
    .reverse()
    .find((e) => switchedSchema.parse(e.payload).nodeKey === nodeKey);
  const switched = switchEvent && switchedSchema.parse(switchEvent.payload);
  const turn = [...history]
    .reverse()
    .find((e) =>
      [
        "instance.started",
        "backend.switched",
        "instance.resumed",
        "delivery.resumed",
        "acceptance.rejected",
      ].includes(e.type),
    );
  const explicit = z
    .object({ turnAuthorizerUserId: id.optional() })
    .parse(turn?.payload).turnAuthorizerUserId;
  const legacyActor = z
    .object({ approverUserId: id.nullish(), initiatorUserId: id.nullish() })
    .parse(turn?.actorChain);
  return {
    plan,
    chosen,
    switched,
    profileId: switched?.targetBackendProfileId ?? chosen.profileId,
    switchSeq: switchEvent?.seq,
    userId:
      explicit ??
      legacyActor.approverUserId ??
      legacyActor.initiatorUserId ??
      plan.actorUserId,
  };
}
export async function nodeHistory(tx: Tx, instanceId: string) {
  return tx
    .select()
    .from(events)
    .where(eq(events.instanceId, instanceId))
    .orderBy(events.seq);
}
export async function personalOwnerDenied(
  tx: Tx,
  i: Instance,
  nodeKey: string | null,
  userId: string,
  history?: Awaited<ReturnType<typeof nodeHistory>>,
) {
  const { profileId } = nodeAuthorization(
    history ?? (await nodeHistory(tx, i.id)),
    nodeKey,
  );
  const [p] = await tx
    .select({ billingKind: profiles.billingKind, owner: profiles.ownerUserId })
    .from(profiles)
    .where(
      and(eq(profiles.workspaceId, i.workspaceId), eq(profiles.id, profileId)),
    );
  if (!p) throw bad(409, "BACKEND_UNAVAILABLE");
  return p.billingKind === "personal" && p.owner !== userId;
}
export async function lockedState(
  tx: Tx,
  s: Scope,
  taskId: string,
  instanceId?: string,
  preview = false,
) {
  const writer = await assertV2WriterAllowedTx(
    tx,
    s.workspaceId,
    s.projectId,
    undefined,
    preview,
  );
  const taskQuery = tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.projectId, s.projectId)));
  const [task] = await (preview ? taskQuery : taskQuery.for("update"));
  if (!task) throw bad(404, "TASK_NOT_FOUND");
  if (task.status === "archived") throw bad(409, "TASK_ARCHIVED");
  const instanceQuery = tx
    .select()
    .from(instances)
    .where(
      and(
        eq(instances.taskId, taskId),
        eq(instances.projectId, s.projectId),
        eq(instances.workspaceId, s.workspaceId),
        instanceId ? eq(instances.id, instanceId) : undefined,
      ),
    );
  const [instance] = await (preview
    ? instanceQuery
    : instanceQuery.for("update"));
  if (!instance) throw bad(404, "INSTANCE_NOT_FOUND");
  if (instance.closedAt || instance.disposition === "cancelled")
    throw bad(409, "INSTANCE_CLOSED");
  const [workflow] = await tx
    .select()
    .from(workflows)
    .where(eq(workflows.id, instance.workflowRevisionId));
  const graph = workflowGraphV2Schema.parse(workflow!.graph);
  return { task, instance, graph, project: writer.row! };
}
export async function liveAttempt(tx: Tx, taskId: string, preview = false) {
  const query = tx
    .select()
    .from(attempts)
    .where(and(eq(attempts.taskId, taskId), isNull(attempts.releasedAt)));
  const [a] = await (preview ? query : query.for("update"));
  return a;
}
export async function recordEvent(
  tx: Tx,
  i: Instance,
  type: string,
  payload: unknown,
  actorChain: unknown,
  attemptId?: string,
  eventKey: string = randomUUID(),
) {
  const [row] = await tx
    .select({ seq: max(events.seq) })
    .from(events)
    .where(eq(events.instanceId, i.id));
  await tx.insert(events).values({
    workspaceId: i.workspaceId,
    instanceId: i.id,
    seq: (row?.seq ?? 0) + 1,
    eventKey,
    type,
    payload,
    actorChain,
    attemptId,
  });
}
export async function columnFor(
  tx: Tx,
  p: typeof delivery.$inferSelect,
  stage: Instance["stage"],
) {
  const key = (
    {
      ready: "readyColumnId",
      backlog: "backlogColumnId",
      in_progress: "inProgressColumnId",
      in_review: "inReviewColumnId",
      waiting_acceptance: "waitingAcceptanceColumnId",
      done: "doneColumnId",
    } as const
  )[stage];
  const [column] = await tx
    .select({ id: columns.id, slug: columns.slug })
    .from(columns)
    .where(
      and(eq(columns.projectId, p.projectId), eq(columns.id, p[key] ?? "")),
    );
  if (!column) throw bad(409, "PROJECTION_COLUMN_MISSING");
  return column;
}
export async function transition(
  tx: Tx,
  state: Awaited<ReturnType<typeof lockedState>>,
  patch: Partial<
    Pick<
      Instance,
      | "currentNodeKey"
      | "stage"
      | "disposition"
      | "dispositionReason"
      | "reworkCounts"
      | "currentCandidateRevisionId"
      | "currentCandidateArtifactId"
      | "closedAt"
    >
  >,
) {
  const [instance] = await tx
    .update(instances)
    .set({ ...patch, statusRevision: sql`${instances.statusRevision}+1` })
    .where(eq(instances.id, state.instance.id))
    .returning();
  const column = await columnFor(
    tx,
    state.project,
    instance!.dispositionReason === "DEPENDENCY_BLOCKED"
      ? "backlog"
      : instance!.stage,
  );
  await tx
    .update(tasks)
    .set({
      statusRevision: instance!.statusRevision,
      columnId: column.id,
      status: column.slug,
      ...(state.task.columnId !== column.id
        ? {
            position: await nextTaskPosition(
              tx,
              state.project.projectId,
              column.slug,
              column.id,
            ),
          }
        : {}),
    })
    .where(eq(tasks.id, state.task.id));
  return instance!;
}
export async function appendArtifact(
  tx: Tx,
  s: Scope,
  key: string,
  kind: string,
  text: string,
  extra: {
    taskId?: string;
    actorUserId: string;
    attemptId?: string;
    mimeType?: string;
    schemaId?: string;
    schemaVersion?: string;
  },
) {
  if (!text.trim() || text.includes("\0")) throw bad(409, "OUTPUT_INVALID");
  let [a] = await tx
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.projectId, s.projectId), eq(artifacts.key, key)))
    .for("update");
  if (!a)
    [a] = await tx
      .insert(artifacts)
      .values({
        ...s,
        key,
        kind,
        taskId: extra.taskId,
        createdBy: extra.actorUserId,
      })
      .returning();
  if (!a || a.kind !== kind || a.taskId !== (extra.taskId ?? null))
    throw bad(409, "ARTIFACT_SCOPE_CONFLICT");
  const [last] = await tx
    .select({ no: revisions.revisionNo })
    .from(revisions)
    .where(eq(revisions.artifactId, a.id))
    .orderBy(desc(revisions.revisionNo))
    .limit(1);
  const [r] = await tx
    .insert(revisions)
    .values({
      workspaceId: s.workspaceId,
      artifactId: a.id,
      revisionNo: (last?.no ?? 0) + 1,
      parentRevisionId: a.currentRevisionId,
      kind,
      createdBy: extra.actorUserId,
      producerAttemptId: extra.attemptId,
      mimeType: extra.mimeType,
      schemaId: extra.schemaId,
      schemaVersion: extra.schemaVersion,
      ...extractedText(text),
    })
    .returning();
  await tx
    .update(artifacts)
    .set({ currentRevisionId: r!.id })
    .where(eq(artifacts.id, a.id));
  return r!;
}
