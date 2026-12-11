import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { evaluateCandidateEvidenceQualification } from "@enoia/workflow-engine";
import {
  reviewEvidenceTable as reviews,
  acceptanceDecisionsTable as decisions,
  dependencyContractsTable as deps,
} from "../database/enoia-v2-schema";
import type { EnoiaTransaction as Tx } from "./guards";
import { bad, type WriteScope } from "./v2-command-common";
import { assertHumanInteractiveChain } from "./v2-actor-chain";
import {
  lockedState,
  personalOwnerDenied,
  liveAttempt,
  transition,
  recordEvent,
  blockedDependency,
  countsSchema,
  type Scope,
  type Node,
} from "./v2-delivery-state";
import { prdNodes } from "./v2-delivery-plan";
import { isWorkspaceManager } from "./access";
import { splitRoles } from "../utils/split-roles";
export function approvalRole(role: string, gate: Node) {
  return (
    isWorkspaceManager(role) ||
    ("humanPolicyId" in gate.owner &&
      gate.owner.humanPolicyId !== "workspace_owner_or_admin" &&
      splitRoles(role).includes(gate.owner.humanPolicyId))
  );
}
export function qualify(
  revision: string | null,
  rows: (typeof reviews.$inferSelect)[],
) {
  return evaluateCandidateEvidenceQualification({
    currentRevisionId: revision ?? "",
    requiredKinds: ["review"],
    reviews: rows,
  });
}
export async function decideAcceptance(
  tx: Tx,
  s: WriteScope & Scope,
  p: {
    taskId: string;
    instanceId?: string | undefined;
    candidateRevisionId: string;
    expectedStatusRevision: number;
    comment?: string | undefined;
    reason?: string | undefined;
    autoDispatchRework?: boolean | undefined;
  },
  decision: "approved" | "rejected",
) {
  assertHumanInteractiveChain(s.chain);
  const state = await lockedState(tx, s, p.taskId, p.instanceId),
    i = state.instance,
    { gate } = prdNodes(state.graph);
  if (!approvalRole(s.memberRole, gate)) throw bad(403, "APPROVAL_REQUIRED");
  if (await liveAttempt(tx, p.taskId)) throw bad(409, "ACTIVE_ATTEMPT_EXISTS");
  if (i.statusRevision !== p.expectedStatusRevision)
    throw bad(409, "STALE_STATUS_REVISION");
  if (i.currentCandidateRevisionId !== p.candidateRevisionId)
    throw bad(409, "STALE_CANDIDATE");
  if (decision === "approved") {
    const evidence = await tx
      .select()
      .from(reviews)
      .where(
        and(
          eq(reviews.taskId, p.taskId),
          eq(reviews.subjectRevisionId, p.candidateRevisionId),
        ),
      );
    if (!qualify(p.candidateRevisionId, evidence).qualified)
      throw bad(409, "REVIEW_EVIDENCE_REQUIRED");
    if (
      i.stage !== "waiting_acceptance" ||
      i.currentNodeKey !== gate.key ||
      i.disposition !== "normal"
    )
      throw bad(409, "NOT_WAITING_ACCEPTANCE");
    if (await blockedDependency(tx, p.taskId))
      throw bad(409, "DEPENDENCY_BLOCKED");
  } else if (!["waiting_acceptance", "in_review"].includes(i.stage))
    throw bad(409, "NOT_IN_REVIEW");
  const [d] = await tx
    .insert(decisions)
    .values({
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      taskId: p.taskId,
      instanceId: i.id,
      candidateArtifactId: i.currentCandidateArtifactId!,
      candidateRevisionId: p.candidateRevisionId,
      decision,
      expectedStatusRevision: p.expectedStatusRevision,
      actorUserId: s.userId,
      actorSnapshot: { ...s.chain, role: s.memberRole },
      reason: p.reason ?? p.comment,
      commandId: randomUUID(),
      fromStage: i.stage,
      toStage: decision === "approved" ? "done" : "ready",
    })
    .returning();
  let updated;
  if (decision === "approved") {
    updated = await transition(tx, state, {
      stage: "done",
      closedAt: new Date(),
    });
    await tx
      .update(deps)
      .set({
        status: "satisfied",
        satisfiedRevisionId: p.candidateRevisionId,
        satisfiedAt: new Date(),
      })
      .where(
        and(
          eq(deps.projectId, s.projectId),
          eq(deps.upstreamTaskId, p.taskId),
          eq(deps.status, "active"),
          eq(deps.unlockOn, "artifact_accepted"),
          inArray(
            deps.outputPort,
            state.graph.edges
              .filter(
                (e) =>
                  e.from.node === gate.key &&
                  e.to.node === "$workflow" &&
                  gate.outputs.some(
                    (p) => p.key === e.from.port && p.artifactKind === "prd",
                  ),
              )
              .map((e) => e.to.port),
          ),
        ),
      );
  } else {
    const counts = countsSchema.parse(i.reworkCounts);
    counts.human = (counts.human ?? 0) + 1;
    const exceeded = counts.human > gate.maxReworkRounds;
    const denied = await personalOwnerDenied(
      tx,
      i,
      gate.reworkTarget!,
      s.userId,
    );
    updated = await transition(tx, state, {
      stage: "ready",
      disposition: denied || exceeded ? "blocked" : "normal",
      dispositionReason: denied
        ? "PERSONAL_BACKEND_OWNER_RESUME_REQUIRED"
        : exceeded
          ? "HUMAN_REWORK_LIMIT_EXCEEDED"
          : null,
      currentNodeKey: gate.reworkTarget!,
      reworkCounts: counts,
    });
  }
  await recordEvent(
    tx,
    i,
    "acceptance." + decision,
    {
      decisionId: d!.id,
      candidateRevisionId: p.candidateRevisionId,
      ...(decision === "rejected"
        ? { turnAuthorizerUserId: s.userId, rejectedRevisionId: p.candidateRevisionId, reason: p.reason }
        : {}),
    },
    s.chain,
  );
  return {
    decisionId: d!.id,
    instanceId: i.id,
    taskId: p.taskId,
    statusRevision: updated.statusRevision,
    dispatch:
      decision === "rejected" &&
      p.autoDispatchRework !== false &&
      updated.disposition === "normal",
  };
}
