import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import {
  hashEventPayload,
  type AttemptEvent,
  type AttemptRefV2,
  type PayloadV2,
} from "@enoia/protocol";
import {
  SchedulerError,
  RuntimeV2Scheduler,
  type AttemptSessionStore,
  type NodeSession,
} from "@enoia/runtime-scheduler";
import { sha256Hex } from "@enoia/workflow-engine";
import db from "../database";
import { runtimeNodesTable as nodes } from "../database/enoia-schema";
import {
  workflowEventsTable as events,
  workflowInstancesTable as instances,
  nodeAttemptsTable as attempts,
  artifactRevisionsTable as revisions,
  contextManifestsTable as manifests,
  attemptPortsTable as ports,
} from "../database/enoia-v2-schema";
import { registerStartBarrier, waitStartBarrier } from "./v2-start-barrier";
import { lockedState, recordEvent, transition } from "./v2-delivery-state";
import { registerAcpRuntime, type Profile } from "./v2-backend-registry";
import {
  recheckQueuedStart,
  dispatchCurrent,
  settleNodeAttempt,
} from "./v2-workflow-runner";
import { bad } from "./v2-command-common";
import {
  assertRuntimeOwner,
  lockRuntimeSession,
  tryAttemptRuntime,
  attemptRuntime,
  sessionEvidence,
} from "./v2-runtime-artifacts";
import {
  backendResult,
  type ExecutionRequest,
  type AcpIsolationProof,
} from "./v2-backend-contract";
import type { EnoiaTransaction as Tx } from "./guards";

const belongs = (nodeId: string) =>
  sql`${attempts.actualBackendSnapshot}->>'runtimeNodeId'=${nodeId}`;
const epochIs = (epoch: number) =>
  sql`coalesce(${attempts.releaseEvidence}->>'sessionEpoch',${attempts.actualBackendSnapshot}->>'sessionEpoch')=${String(epoch)}`;
const evidencePatch = (fields: object) =>
  sql`coalesce(${attempts.releaseEvidence},'{}'::jsonb) || ${JSON.stringify(fields)}::jsonb`;
const actor = (initiatorUserId: string | null) => ({
  initiatorUserId,
  delegateType: "engine",
  delegateId: "runtime-v2",
  delegationId: null,
  approverUserId: null,
});
async function selectRuntime(scheduler: RuntimeV2Scheduler, tx: Tx, p: Profile) {
  const candidates = await tx
    .select({
      nodeId: nodes.nodeId,
      visibility: nodes.visibility,
      status: nodes.status,
      sessionEpoch: nodes.sessionEpoch,
    })
    .from(nodes)
    .where(
      and(
        eq(nodes.workspaceId, p.workspaceId),
        p.runtimeNodeId
          ? eq(nodes.nodeId, p.runtimeNodeId)
          : and(
              eq(nodes.deploymentKind, "managed"),
              ne(nodes.visibility, "personal"),
              eq(nodes.name, p.managedPoolKey!),
            ),
      ),
    )
    .orderBy(nodes.nodeId);
  let reason: ReturnType<RuntimeV2Scheduler["select"]>["reason"] = "RUNNER_OFFLINE";
  for (const node of candidates) {
    const result = scheduler.select(node, p);
    if (!result.reason) return result;
    reason = result.reason;
  }
  return { reason };
}
export async function verifyIsolation(
  tx: Tx,
  ref: AttemptRefV2,
  proof: AcpIsolationProof,
  subject: string,
) {
  const [a] = await tx
    .select()
    .from(attempts)
    .where(eq(attempts.id, ref.attemptId));
  if (!a || a.fence !== ref.fence) return false;
  const snap = attemptRuntime(a);
  const [source] = await tx
    .select({
      id: attempts.id,
      snapshot: attempts.actualBackendSnapshot,
      evidence: attempts.releaseEvidence,
    })
    .from(revisions)
    .innerJoin(attempts, eq(revisions.producerAttemptId, attempts.id))
    .where(and(eq(revisions.id, subject), eq(attempts.taskId, a.taskId)));
  if (!source) return false;
  const producer = z
    .object({
      kind: z.enum(["direct_llm_api", "acp_runtime"]),
      acpSessionId: z.string().min(1).optional(),
    })
    .parse(source.snapshot);
  proof.producerSessionId =
    sessionEvidence.parse(source.evidence ?? {}).acpSessionId ?? null;
  if (producer.kind === "acp_runtime" && !proof.producerSessionId) {
    const [observed] = await tx
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.attemptId, source.id),
          eq(events.type, "attempt.session_observed"),
        ),
      );
    if (!observed) return false;
    proof.producerSessionId = z
      .object({ acpSessionId: z.string().min(1) })
      .parse(observed.payload).acpSessionId;
  }
  const [prior] = await tx
    .select({ id: attempts.id })
    .from(attempts)
    .where(
      and(
        eq(attempts.workspaceId, a.workspaceId),
        ne(attempts.id, a.id),
        sql`(${attempts.releaseEvidence}->>'acpSessionId'=${proof.acpSessionId} OR exists (select 1 from ${events} where ${events.attemptId}=${attempts.id} and ${events.type}='attempt.session_observed' and ${events.payload}->>'acpSessionId'=${proof.acpSessionId}) OR
         (${attempts.actualBackendSnapshot}->>'kind'='acp_runtime' and ${attempts.grantedCapabilities} @> array['doc_write_draft']::text[] and (${attempts.executionRef} is not null or ${attempts.state} in ('succeeded','reconcile_required','stopping','running') or ${attempts.releaseEvidence} ? 'humanReconciliation' or ${attempts.releaseEvidence} ? 'exitProof') and nullif(${attempts.releaseEvidence}->>'acpSessionId','') is null and not exists (select 1 from ${events} where ${events.attemptId}=${attempts.id} and ${events.type}='attempt.session_observed' and nullif(${events.payload}->>'acpSessionId','') is not null)))`,
      ),
    )
    .limit(1);
  return (
    !!proof.acpSessionId.trim() &&
    !prior &&
    proof.acpSessionId === snap.acpSessionId &&
    proof.nodeId === snap.runtimeNodeId &&
    proof.resolvedAgent === snap.agent &&
    snap.permissionMode === "reads"
  );
}
async function observeSession(
  tx: Tx,
  a: typeof attempts.$inferSelect,
  acpSessionId: string,
) {
  const key = `attempt.session_observed:${a.id}:${a.fence}`;
  const [instance] = await tx
    .select()
    .from(instances)
    .where(eq(instances.id, a.instanceId))
    .for("update");
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([a.workspaceId, acpSessionId])},0))`,
  );
  const [prior] = await tx
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.instanceId, a.instanceId), eq(events.eventKey, key)));
  if (
    prior &&
    z.object({ acpSessionId: z.string() }).parse(prior.payload).acpSessionId !==
      acpSessionId
  )
    throw bad(409, "ACP_SESSION_CONFLICT");
  if (!prior)
    await recordEvent(
      tx,
      instance!,
      "attempt.session_observed",
      { acpSessionId, fence: a.fence },
      actor(a.initiatedBy),
      a.id,
      key,
    );
}
async function ingest(s: NodeSession, event: AttemptEvent) {
  await waitStartBarrier(event.attemptId, event.fence);
  const [a] = await db
    .select()
    .from(attempts)
    .where(eq(attempts.id, event.attemptId));
  if (!a) throw bad(404, "ATTEMPT_NOT_FOUND");
  const result = await db.transaction(async (tx) => {
    await lockRuntimeSession(tx, s, a.workspaceId);
    // Serialize with both allocation and human decisions, including the event ACK watermark.
    const [row] = await tx
      .select({ releasedAt: attempts.releasedAt })
      .from(attempts)
      .where(eq(attempts.id, a.id));
    if (!row) throw bad(404, "ATTEMPT_NOT_FOUND");
    const state = row.releasedAt
      ? null
      : await lockedState(tx, a, a.taskId, a.instanceId);
    const [current] = await tx
      .select()
      .from(attempts)
      .where(eq(attempts.id, a.id))
      .for("update");
    const snap = assertRuntimeOwner(s, current!, event.fence);
    const hash = hashEventPayload(event);
    if (event.seq <= snap.lastSeq) {
      if (event.seq === snap.lastSeq && hash !== snap.lastEventHash)
        throw bad(409, "EVENT_CONFLICT");
      return {
        seq: snap.lastSeq,
        cleanupWorkspace: current!.state === "succeeded",
      };
    }
    if (!state || current!.releasedAt || event.seq !== snap.lastSeq + 1)
      throw bad(409, "ATTEMPT_EVENT_SEQUENCE");
    const t = event.kind === "terminal" ? event.data : undefined;
    const observed =
      t?.acpSessionId ??
      (event.kind === "phase" ? event.data.acpSessionId : undefined);
    if (observed) await observeSession(tx, current!, observed);
    await tx
      .update(attempts)
      .set({
        releaseEvidence: evidencePatch({
          ackedSeq: event.seq,
          lastSeq: event.seq,
          lastEventHash: hash,
          ...(observed ? { acpSessionId: observed } : {}),
        }),
      })
      .where(eq(attempts.id, a.id));
    if (!t) {
      await recordEvent(
        tx,
        state.instance,
        "attempt." + event.kind,
        event.data,
        actor(a.initiatedBy),
        a.id,
      );
      return { seq: event.seq };
    }
    const [manifest] = await tx
      .select()
      .from(manifests)
      .where(eq(manifests.attemptId, a.id));
    const r = {
      workspaceId: a.workspaceId,
      projectId: a.projectId,
      taskId: a.taskId,
      nodeKey: a.nodeKey,
      roleRevisionId: a.roleRevisionId,
      profileRevisionId: a.backendProfileId,
      actorUserId: a.initiatedBy!,
      attemptId: a.id,
      fence: a.fence,
      manifestId: manifest!.id,
      manifestDigest: manifest!.manifestDigest,
    };
    const out = backendResult(r, t.status, t.errorCode);
    out.exitProof = t.exitProof;
    out.usage = t.usage
      ? Object.fromEntries(
          Object.entries(t.usage).filter(([, v]) => v !== undefined),
        )
      : {};
    if (t.status === "succeeded") {
      const fail = (code: string) => {
        out.status = "failed";
        out.errorCode = code;
      };
      const node = state.graph.nodes.find((n) => n.key === a.nodeKey);
      if (!t.acpSessionId || t.resolvedAgent !== snap.agent)
        fail("ACP_SESSION_UNCONFIRMED");
      else if (node?.kind === "review") {
        const port = node.outputs[0];
        if (
          snap.permissionMode !== "reads" ||
          t.uploadedArtifacts.length ||
          !t.finalOutput ||
          !port
        )
          fail("REVIEW_OUTPUT_INVALID");
        else {
          out.document = {
            portKey: port.key,
            text: t.finalOutput,
            sha256: sha256Hex(t.finalOutput),
            truncated: false,
          };
          out.isolationProof = {
            mode: "acp_runtime",
            acpSessionId: t.acpSessionId,
            producerSessionId: null,
            sessionIsolated: false,
            nodeId: s.nodeId,
            resolvedAgent: snap.agent,
            manifestId: r.manifestId,
            manifestDigest: r.manifestDigest,
            readOnlyCapabilities: true,
          };
        }
      } else {
        const saved = await tx
          .select({
            portKey: ports.portKey,
            artifactRevisionId: revisions.id,
            sha256: revisions.sha256,
            bytes: revisions.bytes,
          })
          .from(ports)
          .innerJoin(revisions, eq(ports.artifactRevisionId, revisions.id))
          .where(and(eq(ports.attemptId, a.id), eq(ports.direction, "out")));
        if (
          saved.length !== t.uploadedArtifacts.length ||
          !saved.every((p) =>
            t.uploadedArtifacts.some(
              (u) =>
                u.portKey === p.portKey &&
                u.artifactRevisionId === p.artifactRevisionId &&
                u.sha256 === p.sha256 &&
                BigInt(u.bytes) === p.bytes,
            ),
          )
        )
          fail("ARTIFACT_RECEIPT_INVALID");
        else
          out.outputs = Object.fromEntries(
            saved.map((p) => [
              p.portKey,
              [{ artifactRevisionId: p.artifactRevisionId, sha256: p.sha256 }],
            ]),
          );
      }
    }
    const next = await settleNodeAttempt(r, out, tx);
    const [settled] = await tx
      .select({ state: attempts.state })
      .from(attempts)
      .where(eq(attempts.id, a.id));
    return {
      seq: event.seq,
      next,
      cleanupWorkspace: settled!.state === "succeeded",
    };
  });
  const next = result.next;
  if (next)
    setImmediate(
      () =>
        void dispatchCurrent(next).catch(() =>
          console.error("Runtime v2 successor dispatch failed"),
        ),
    );
  return {
    ackedSeq: result.seq,
    ...(result.cleanupWorkspace === undefined
      ? {}
      : { cleanupWorkspace: result.cleanupWorkspace }),
  };
}
async function interruptAttempts(s: NodeSession, older = false) {
  const rows = await db
    .select()
    .from(attempts)
    .where(
      and(
        belongs(s.nodeId),
        older
          ? sql`coalesce(${attempts.releaseEvidence}->>'sessionEpoch',${attempts.actualBackendSnapshot}->>'sessionEpoch')::int < ${s.sessionEpoch}`
          : epochIs(s.sessionEpoch),
        isNull(attempts.releasedAt),
        inArray(attempts.state, ["running", "stopping", "queued"]),
      ),
    );
  for (const a of rows)
    await db
      .transaction(async (tx) => {
        const changed = await tx
          .update(attempts)
          .set({
            state: "reconcile_required",
            releaseEvidence: sql`coalesce(${attempts.releaseEvidence},'{}'::jsonb) || jsonb_build_object('cancelRequested',${attempts.state}='stopping' or coalesce((${attempts.releaseEvidence}->>'cancelRequested')::boolean,false))`,
          })
          .where(
            and(
              eq(attempts.id, a.id),
              inArray(attempts.state, ["queued", "running", "stopping"]),
              isNull(attempts.releasedAt),
              epochIs(attemptRuntime(a).sessionEpoch),
            ),
          )
          .returning({ id: attempts.id });
        return changed.length > 0;
      })
      .then(async (changed) => {
        if (changed)
          await db.transaction(async (tx) => {
            const state = await lockedState(tx, a, a.taskId, a.instanceId);
            const [live] = await tx
              .select({ id: attempts.id })
              .from(attempts)
              .where(
                and(
                  eq(attempts.id, a.id),
                  eq(attempts.state, "reconcile_required"),
                  isNull(attempts.releasedAt),
                ),
              );
            if (!live) return;
            await transition(tx, state, {
              disposition: "blocked",
              dispositionReason: "RUNNER_DISCONNECTED",
            });
            await recordEvent(
              tx,
              state.instance,
              "attempt.interrupted",
              { nodeId: s.nodeId },
              actor(a.initiatedBy),
              a.id,
            );
          });
      })
      .catch(() =>
        console.warn("Runtime interruption projection failed", a.id),
      );
}
export const attemptStore: AttemptSessionStore = {
  ingest,
  async touch(s, active) {
    await db.transaction(async (tx) => {
      const changed = await tx
        .update(nodes)
        .set({ lastSeenAt: new Date(), activeRunCount: active.length })
        .where(
          and(
            eq(nodes.nodeId, s.nodeId),
            eq(nodes.sessionEpoch, s.sessionEpoch),
            ne(nodes.status, "revoked"),
          ),
        )
        .returning({ id: nodes.nodeId });
      if (!changed.length) throw bad(403, "ATTEMPT_AUTHORITY_DENIED");
      if (active.length)
        await tx
          .update(attempts)
          .set({ leaseExpiresAt: new Date(Date.now() + 45000) })
          .where(
            and(
              belongs(s.nodeId),
              epochIs(s.sessionEpoch),
              isNull(attempts.releasedAt),
              inArray(attempts.id, active),
            ),
          );
    });
  },
  async interrupted(s) {
    await db
      .update(nodes)
      .set({ status: "offline" })
      .where(
        and(
          eq(nodes.nodeId, s.nodeId),
          eq(nodes.sessionEpoch, s.sessionEpoch),
          eq(nodes.status, "online"),
        ),
      );
    await interruptAttempts(s);
  },
  async reconcile(s, local) {
    await interruptAttempts(s, true);
    const resolved: PayloadV2<"RESUME_ACK_V2">["resolvedAttempts"] = [];
    const unconfirmedStarts: AttemptRefV2[] = [];
    for (const item of local)
      try {
        const [a] = await db
          .select()
          .from(attempts)
          .where(
            and(
              eq(attempts.id, item.attemptId),
              eq(attempts.fence, item.fence),
              belongs(s.nodeId),
            ),
          );
        if (!a) continue;
        if (a.releasedAt && (!item.acpSessionId || !a.executionRef)) {
          resolved.push({
            attemptId: a.id,
            fence: a.fence,
            cleanupWorkspace: a.state === "succeeded",
          });
          continue;
        }
        if (!a.executionRef) {
          // The offer or a lost START commit is still under reconciliation.
          // Only a human release can resolve it. Preserve the daemon's ledger.
          unconfirmedStarts.push({ attemptId: a.id, fence: a.fence });
          continue;
        }
        await db.transaction(async (tx) => {
          const node = await tx
            .select({ epoch: nodes.sessionEpoch })
            .from(nodes)
            .where(
              and(
                eq(nodes.nodeId, s.nodeId),
                eq(nodes.sessionEpoch, s.sessionEpoch),
              ),
            )
            .for("share");
          if (!node.length) throw bad(409, "STALE_EPOCH");
          if (item.acpSessionId) await observeSession(tx, a, item.acpSessionId);
          if (!a.releasedAt)
            await tx
              .update(attempts)
              .set({
                releaseEvidence: evidencePatch({
                  sessionEpoch: s.sessionEpoch,
                  ...(item.acpSessionId
                    ? { acpSessionId: item.acpSessionId }
                    : {}),
                }),
              })
              .where(and(eq(attempts.id, a.id), isNull(attempts.releasedAt)));
        });
        if (a.releasedAt) {
          resolved.push({
            attemptId: a.id,
            fence: a.fence,
            cleanupWorkspace: a.state === "succeeded",
          });
          continue;
        }
        // A daemon may have exited between writing its ledger and buffering a terminal event.
        if (
          item.state === "stopped" &&
          !item.processAlive &&
          item.processTreeExitedAt &&
          item.lastSeq === attemptRuntime(a).lastSeq
        ) {
          await ingest(s, {
            attemptId: a.id,
            fence: a.fence,
            seq: item.lastSeq + 1,
            kind: "terminal",
            data: {
              status: "failed",
              exitProof: { processTreeExitedAt: item.processTreeExitedAt },
              errorCode: "RECONCILED_EXIT",
              uploadedArtifacts: [],
            },
          });
          resolved.push({
            attemptId: a.id,
            fence: a.fence,
            cleanupWorkspace: false,
          });
        }
      } catch {
        console.warn("Runtime attempt reconciliation failed", item.attemptId);
      }
    return { resolvedAttempts: resolved, unconfirmedStarts };
  },
};
export function installAcpRuntime(gateway: RuntimeV2Scheduler) {
  registerAcpRuntime(
    {
      kind: "acp_runtime",
      select: (tx, profile) => selectRuntime(gateway, tx, profile),
      verifyIsolation,
      async start(r: ExecutionRequest) {
        const rt = r.runtime;
        if (!rt) throw bad(409, "RUNNER_V2_UNAVAILABLE");
        let afterCommit: (() => void) | undefined;
        try {
          await gateway.dispatch(
            rt.nodeId,
            rt.sessionEpoch,
            {
              attemptId: r.attemptId,
              fence: r.fence,
              workspaceMode: "non_repo_task",
              model: rt.start.model!,
              agent: rt.start.agent,
              capabilities: r.granted,
              dataBoundary: r.dataBoundary,
            },
            rt.start,
            async (sendStart) => {
              try {
                const reads = await recheckQueuedStart(r, async () => {
                  afterCommit = registerStartBarrier(r.attemptId, r.fence);
                  await sendStart();
                });
                if (!reads) throw bad(409, "ATTEMPT_NOT_ACTIVE");
              } catch (e) {
                if (
                  e instanceof Error &&
                  "code" in e &&
                  typeof e.code === "string"
                )
                  throw new SchedulerError("OFFER_REJECTED", e.code);
                throw e;
              }
            },
          );
        } catch (e) {
          afterCommit?.();
          throw e;
        }
        return {
          executionRef: r.attemptId,
          ...(afterCommit ? { afterCommit } : {}),
        };
      },
      async inspect(ref) {
        const [a] = await db
          .select()
          .from(attempts)
          .where(
            and(eq(attempts.id, ref.attemptId), eq(attempts.fence, ref.fence)),
          );
        if (!a || !a.releasedAt) {
          if (a?.state === "running") {
            const snap = attemptRuntime(a);
            if (gateway.isSessionActive(snap.runtimeNodeId, snap.sessionEpoch))
              return "running";
          }
          return backendResult(ref, "reconcile_required");
        }
        const result = backendResult(
          ref,
          z
            .enum(["succeeded", "failed", "cancelled", "timed_out"])
            .parse(a.state),
        );
        const rows = await db
          .select({
            portKey: ports.portKey,
            artifactRevisionId: revisions.id,
            sha256: revisions.sha256,
          })
          .from(ports)
          .innerJoin(revisions, eq(revisions.id, ports.artifactRevisionId))
          .where(and(eq(ports.attemptId, a.id), eq(ports.direction, "out")))
          .orderBy(ports.portKey, ports.ordinal);
        for (const { portKey, ...revision } of rows)
          (result.outputs[portKey] ??= []).push(revision);
        if (a.errorCode) result.errorCode = a.errorCode;
        const usage = z
          .object({
            inputTokens: z.int().nonnegative(),
            outputTokens: z.int().nonnegative(),
          })
          .partial()
          .parse(a.usage ?? {});
        if (usage.inputTokens !== undefined)
          result.usage.inputTokens = usage.inputTokens;
        if (usage.outputTokens !== undefined)
          result.usage.outputTokens = usage.outputTokens;
        const evidence = z
          .object({
            exitProof: z
              .object({ processTreeExitedAt: z.iso.datetime({ offset: true }) })
              .optional(),
          })
          .parse(a.releaseEvidence);
        if (evidence.exitProof) result.exitProof = evidence.exitProof;
        return result;
      },
      async cancel(ref) {
        const [a] = await db
          .select()
          .from(attempts)
          .where(
            and(
              eq(attempts.id, ref.attemptId),
              eq(attempts.fence, ref.fence),
              isNull(attempts.releasedAt),
            ),
          );
        const snap = a && tryAttemptRuntime(a);
        if (!snap || !gateway.isSessionActive(snap.runtimeNodeId, snap.sessionEpoch))
          return backendResult(ref, "reconcile_required");
        await gateway.cancel(snap.runtimeNodeId, snap.sessionEpoch, ref);
        return "stopping";
      },
    },
  );
}
