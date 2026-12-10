import { ApiError } from "../errors/api-error";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, or, inArray } from "drizzle-orm";
import {
  workflowIdSchema as id,
  canonicalizeJson,
} from "@orbyt/workflow-engine";
import { z } from "zod";
import db from "../database";
import { taskTable as tasks } from "../database/schema";
import {
  workflowInstancesTable as instances,
  nodeAttemptsTable as attempts,
  dependencyContractsTable as deps,
  libraryDocumentsTable as docs,
} from "../database/orbyt-v2-schema";
import { claimTaskNumber } from "../task/controllers/claim-task-numbers";
import { nextTaskPosition } from "../task/controllers/next-task-position";
import type { OrbytTransaction as Tx } from "./guards";
import { bad, defineCommand, type WriteScope } from "./v2-command-common";
import {
  assertV2WriterAllowedTx,
  markFirstV2WriteTx,
} from "./v2-project-writer";
import {
  startInput,
  draftInput,
  switchInput,
  reason,
  acceptanceInput,
  lockedState,
  personalOwnerDenied,
  liveAttempt,
  recordEvent,
  transition,
  blockedDependency,
  appendArtifact,
  columnFor,
  type Scope,
} from "./v2-delivery-state";
import { planStart, planSwitch } from "./v2-delivery-plan";
import { decideAcceptance } from "./v2-acceptance";
import { dispatchCurrent } from "./v2-workflow-runner";
import { executionBackend } from "./v2-backend-registry";
const task = z.strictObject({ taskId: id, instanceId: id.optional() });
const attempt = z.strictObject({ taskId: id, attemptId: id });
export const b2Commands = {
  "task.delivery.draft": defineCommand(
    "task.delivery.draft",
    "draft",
    "project",
    draftInput,
  ),
  "task.delivery.start": defineCommand(
    "task.delivery.start",
    "ask",
    "project",
    startInput,
  ),
  "task.delivery.switch_backend": defineCommand(
    "task.delivery.switch_backend",
    "ask",
    "project",
    switchInput,
  ),
  "task.delivery.resume": defineCommand(
    "task.delivery.resume",
    "human_only",
    "project",
    task,
  ),
  "attempt.cancel": defineCommand(
    "attempt.cancel",
    "human_only",
    "project",
    attempt.extend({ reason: reason.optional() }),
  ),
  "attempt.reconcile_release": defineCommand(
    "attempt.reconcile_release",
    "human_only",
    "project",
    attempt.extend({ reason }),
  ),
  "task.acceptance.approve": defineCommand(
    "task.acceptance.approve",
    "human_only",
    "project",
    acceptanceInput.extend({ reason: reason.optional() }),
  ),
  "task.acceptance.reject": defineCommand(
    "task.acceptance.reject",
    "human_only",
    "project",
    acceptanceInput.extend({
      reason,
      autoDispatchRework: z.boolean().optional(),
    }),
  ),
};
export type B2Request = ReturnType<
  (typeof b2Commands)[keyof typeof b2Commands]["parse"]
>;
export type AfterCommit = () => Promise<void>;
export async function confirmStart(
  tx: Tx,
  s: WriteScope & Scope,
  p: z.infer<typeof startInput>,
  plan: Awaited<ReturnType<typeof planStart>>,
  after: AfterCommit[],
) {
  const project = (
    await assertV2WriterAllowedTx(
      tx,
      s.workspaceId,
      s.projectId,
      plan.writerEpoch,
    )
  ).row!;
  const blocked = plan.dependencies.some((d) => !d.satisfiedRevisionId),
    column = await columnFor(tx, project, blocked ? "backlog" : "ready");
  const [t] = await tx
    .insert(tasks)
    .values({
      projectId: s.projectId,
      title: p.title,
      description: p.description,
      columnId: column.id,
      status: column.slug,
      statusRevision: 1,
      number: await claimTaskNumber(s.projectId, tx),
      position: await nextTaskPosition(tx, s.projectId, column.slug, column.id),
    })
    .returning();
  const [i] = await tx
    .insert(instances)
    .values({
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      taskId: t!.id,
      createdBy: plan.actorUserId,
      workflowRevisionId: plan.workflowRevisionId,
      currentNodeKey: plan.entry,
      stage: "ready",
      disposition: blocked ? "blocked" : "normal",
      dispositionReason: blocked ? "DEPENDENCY_BLOCKED" : null,
      statusRevision: 1,
      reworkCounts: {},
    })
    .returning();
  for (const d of plan.dependencies)
    await tx.insert(deps).values({
      ...d,
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      downstreamTaskId: t!.id,
      createdBy: s.userId,
      status: d.satisfiedRevisionId ? "satisfied" : "active",
      satisfiedAt: d.satisfiedRevisionId ? new Date() : null,
    });
  await recordEvent(
    tx,
    i!,
    "instance.started",
    {
      ...plan,
      turnAuthorizerUserId: s.userId,
      roleBackendOverrides: p.roleBackendOverrides ?? {},
      actorChain: s.chain,
    },
    s.chain,
  );
  const result = { taskId: t!.id, instanceId: i!.id, statusRevision: 1 };
  if (!blocked) after.push(() => dispatchCurrent({ ...s, ...result }));
  return result;
}
export async function confirmSwitch(
  tx: Tx,
  s: WriteScope & Scope,
  p: z.infer<typeof switchInput>,
  plan: Awaited<ReturnType<typeof planSwitch>>,
  after: AfterCommit[],
) {
  const state = await lockedState(tx, s, p.taskId, p.instanceId);
  await recordEvent(
    tx,
    state.instance,
    "backend.switched",
    { ...plan, turnAuthorizerUserId: s.userId },
    s.chain,
  );
  const i = await transition(tx, state, {
    disposition: "normal",
    dispositionReason: null,
    currentNodeKey: p.nodeKey,
  });
  const result = {
    taskId: i.taskId,
    instanceId: i.id,
    statusRevision: i.statusRevision,
  };
  after.push(() => dispatchCurrent({ ...s, ...result }));
  return result;
}
export async function executeDelivery(
  tx: Tx,
  s: WriteScope & Scope,
  r: B2Request,
  after: AfterCommit[],
) {
  await assertV2WriterAllowedTx(tx, s.workspaceId, s.projectId);
  await markFirstV2WriteTx(tx, s.workspaceId, s.projectId);
  switch (r.command) {
    case "task.delivery.draft": {
      const ids = r.payload.referenceDocumentIds ?? [];
      if (ids.length) {
        const rows = await tx
          .select({ id: docs.id })
          .from(docs)
          .where(
            and(
              eq(docs.workspaceId, s.workspaceId),
              or(isNull(docs.projectId), eq(docs.projectId, s.projectId)),
              inArray(docs.id, ids),
            ),
          );
        if (rows.length !== ids.length) throw bad(403, "CONTEXT_SOURCE_DENIED");
      }
      const v = await appendArtifact(
        tx,
        s,
        `plan/${r.payload.key ?? randomUUID()}`,
        "delivery_plan",
        canonicalizeJson(r.payload),
        { actorUserId: s.userId },
      );
      return {
        artifactId: v.artifactId,
        revisionId: v.id,
        revisionNo: v.revisionNo,
        sha256: v.sha256,
      };
    }
    case "task.acceptance.approve":
    case "task.acceptance.reject": {
      const result = await decideAcceptance(
        tx,
        s,
        r.payload,
        r.command === "task.acceptance.approve" ? "approved" : "rejected",
      );
      if (result.dispatch)
        after.push(() => dispatchCurrent({ ...s, ...result }));
      return result;
    }
    case "task.delivery.resume": {
      const state = await lockedState(
        tx,
        s,
        r.payload.taskId,
        r.payload.instanceId,
      );
      if (await liveAttempt(tx, state.task.id))
        throw bad(409, "ACTIVE_ATTEMPT_UNRECONCILED");
      if (await blockedDependency(tx, state.task.id))
        throw bad(409, "DEPENDENCY_BLOCKED");
      if (
        !state.graph.nodes.some(
          (n) =>
            n.kind !== "human_gate" && n.key === state.instance.currentNodeKey,
        )
      )
        throw bad(409, "NODE_NOT_EXECUTABLE");
      if (
        await personalOwnerDenied(
          tx,
          state.instance,
          state.instance.currentNodeKey,
          s.userId,
        )
      )
        throw bad(403, "PERSONAL_BACKEND_DENIED");
      const i = await transition(tx, state, {
        disposition: "normal",
        dispositionReason: null,
      });
      await recordEvent(
        tx,
        i,
        "instance.resumed",
        { turnAuthorizerUserId: s.userId },
        s.chain,
      );
      const result = {
        taskId: i.taskId,
        instanceId: i.id,
        statusRevision: i.statusRevision,
      };
      after.push(() => dispatchCurrent({ ...s, ...result }));
      return result;
    }
    case "attempt.cancel":
    case "attempt.reconcile_release": {
      const state = await lockedState(tx, s, r.payload.taskId);
      const a = await liveAttempt(tx, r.payload.taskId);
      if (!a || a.id !== r.payload.attemptId)
        throw bad(409, "ATTEMPT_NOT_ACTIVE");
      if (r.command === "attempt.reconcile_release") {
        if (a.state !== "reconcile_required" && a.state !== "stopping")
          throw bad(409, "RECONCILIATION_NOT_REQUIRED");
        const evidence = {
          ...z.record(z.string(), z.unknown()).parse(a.releaseEvidence ?? {}),
          humanReconciliation: {
            actorUserId: s.userId,
            reason: r.payload.reason,
            releasedAt: new Date().toISOString(),
          },
        };
        await tx
          .update(attempts)
          .set({
            state: "cancelled",
            releasedAt: new Date(),
            releaseEvidence: evidence,
          })
          .where(eq(attempts.id, a.id));
        await transition(tx, state, {
          ...(z
            .object({ cancelRequested: z.boolean().optional() })
            .parse(a.releaseEvidence ?? {}).cancelRequested
            ? {
                disposition: "cancelled",
                dispositionReason: "CANCELLED",
                closedAt: new Date(),
              }
            : {
                disposition: "blocked",
                dispositionReason: "HUMAN_RECONCILED",
              }),
        });
        await recordEvent(
          tx,
          state.instance,
          "attempt.reconciled",
          evidence,
          s.chain,
          a.id,
        );
      } else {
        await tx
          .update(attempts)
          .set({
            state: "stopping",
            releaseEvidence: {
              ...z
                .record(z.string(), z.unknown())
                .parse(a.releaseEvidence ?? {}),
              cancelRequested: true,
            },
          })
          .where(eq(attempts.id, a.id));
        await transition(tx, state, {
          disposition: "blocked",
          dispositionReason: "CANCEL_RECONCILING",
        });
        await recordEvent(
          tx,
          state.instance,
          "attempt.cancel_requested",
          { reason: r.payload.reason ?? null },
          s.chain,
          a.id,
        );
        after.push(async () => {
          const { kind } = z
            .object({ kind: z.enum(["direct_llm_api", "acp_runtime"]) })
            .parse(a.actualBackendSnapshot);
          const ref = { attemptId: a.id, fence: a.fence };
          let providerAbort:
            | {
                localStreamAbortedAt: string;
                providerTerminationConfirmed: false;
              }
            | undefined;
          let stopped = false,
            stopping = false;
          try {
            const out = await executionBackend(kind).cancel(ref);
            stopping = out === "stopping";
            if (out !== "stopping") providerAbort = out.providerAbort;
            stopped =
              out !== "stopping" &&
              out.attemptId === a.id &&
              out.fence === a.fence &&
              out.status === "cancelled";
          } catch {
            /* Unknown backend termination requires human reconciliation. */
          }
          await db.transaction(async (tx) => {
            // A pre-start withdrawal can already have closed the instance.
            const st = await lockedState(tx, s, a.taskId).catch((e) => {
              if (e instanceof ApiError && e.code === "INSTANCE_CLOSED")
                return null;
              throw e;
            });
            if (!st) return;
            const live = await liveAttempt(tx, a.taskId);
            if (
              live?.id !== a.id ||
              live.fence !== a.fence ||
              live.state !== "stopping"
            )
              return;
            await tx
              .update(attempts)
              .set(
                stopped
                  ? {
                      state: "cancelled",
                      releasedAt: new Date(),
                      releaseEvidence: { kind: "backend_cancelled", ...ref },
                    }
                  : {
                      state: stopping ? "stopping" : "reconcile_required",
                      ...(providerAbort
                        ? {
                            errorCode: "PROVIDER_CANCEL_UNCONFIRMED",
                            releaseEvidence: {
                              ...z
                                .record(z.string(), z.unknown())
                                .parse(live.releaseEvidence ?? {}),
                              ...providerAbort,
                            },
                          }
                        : {}),
                    },
              )
              .where(eq(attempts.id, a.id));
            if (stopped)
              await transition(tx, st, {
                closedAt: new Date(),
                disposition: "cancelled",
                dispositionReason: "CANCELLED",
              });
            await recordEvent(
              tx,
              st.instance,
              stopped ? "attempt.cancelled" : "attempt.reconciling",
              ref,
              s.chain,
              a.id,
            );
          });
        });
      }
      return { attemptId: a.id };
    }
    default:
      throw bad(409, "CONFIRMATION_REQUIRED");
  }
}
