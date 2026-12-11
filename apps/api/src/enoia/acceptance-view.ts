import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import db from "../database";
import { candidateAcceptanceDecisionsTable as decisions, candidateReviewsTable as reviews, runDeliveriesTable as deliveries,
  taskCandidatesTable as candidates, taskWorkflowStatesTable as states, ticketRunsTable as runs } from "../database/enoia-schema";
import { acceptable, acceptancePermission, acceptanceScope, candidateSummary, taskReceipt } from "./acceptance-service";
import { blockingTaskIdsFor } from "./guards";
import { emptyWorkflowState, readDispatchOptions, stageOf } from "./workflow-router";

const feedback = z.object({ candidateId: z.string(), decisionId: z.string().optional() });
const promptMetadata = z.object({ untrustedTaskData: z.object({ reworkFeedback: feedback.optional(), rework: feedback.optional() }) });
function reworkLink(prompt: string | null) {
  if (!prompt) return null;
  let decoded: unknown;
  try { decoded = JSON.parse(prompt); }
  catch { return null; }
  const value = promptMetadata.safeParse(decoded);
  if (!value.success) return null;
  const { reworkFeedback, rework } = value.data.untrustedTaskData;
  return reworkFeedback ? { source: "human_rejection" as const, ...reworkFeedback } : rework ? { source: "auto_review" as const, ...rework } : null;
}

const routing = z.object({ routing: z.object({ reworkRequested: z.boolean(), autoDispatchRequested: z.boolean(),
  circuitBreakerReason: z.string().nullable(), status: z.string(), waitingReason: z.string().nullable() }) });

export async function readAcceptance(input: { workspaceId: string; taskId: string; userId: string; interactive: boolean }) {
  return db.transaction(async tx => {
    const { task, binding, workflow, workspaceRoles, scope } = await acceptanceScope(tx, input, false);
    const taskScope = <Table extends typeof decisions | typeof reviews | typeof deliveries | typeof candidates | typeof states | typeof runs>(table: Table) =>
      and(eq(table.workspaceId, scope.workspaceId), eq(table.projectId, scope.projectId), eq(table.taskId, scope.taskId));
    const [state] = await tx.select().from(states).where(taskScope(states));
    const history = await tx.select().from(candidates).where(taskScope(candidates)).orderBy(desc(candidates.createdAt), desc(candidates.candidateId));
    const decisionsHistory = await tx.select().from(decisions).where(taskScope(decisions)).orderBy(desc(decisions.createdAt), desc(decisions.decisionId));
    const reviewHistory = await tx.select().from(reviews).where(taskScope(reviews)).orderBy(desc(reviews.createdAt), desc(reviews.reviewId));
    const deliveryHistory = await tx.select({ deliveryId: deliveries.deliveryId, runId: deliveries.runId, fence: deliveries.fence,
      provider: deliveries.provider, repoOwner: deliveries.repoOwner, repoName: deliveries.repoName, baseBranch: deliveries.baseBranch,
      headBranch: deliveries.headBranch, baseCommit: deliveries.baseCommit, headCommit: deliveries.headCommit, status: deliveries.status,
      prNumber: deliveries.prNumber, prUrl: deliveries.prUrl, pushedAt: deliveries.pushedAt, errorCode: deliveries.errorCode,
      createdAt: deliveries.createdAt, updatedAt: deliveries.updatedAt }).from(deliveries).where(taskScope(deliveries));
    const runRows = await tx.select({ runId: runs.runId, nodeId: runs.nodeId, initiatedBy: runs.initiatedBy, role: runs.role, status: runs.status,
      fence: runs.fence, candidateId: runs.candidateId, resolvedAgent: runs.resolvedAgent, acpSessionId: runs.acpSessionId,
      heterogeneousFallback: runs.heterogeneousFallback, releaseReason: runs.releaseReason, releasedAt: runs.releasedAt, createdAt: runs.createdAt,
      updatedAt: runs.updatedAt, feedbackSource: sql<string | null>`case when ${runs.snapshot}->>'permissionMode' = 'allow' then ${runs.snapshot}->>'promptBundle' end`,
    }).from(runs).where(taskScope(runs));
    const runHistory = runRows.map(({ feedbackSource, ...run }) => ({ ...run, rework: reworkLink(feedbackSource) }));
    const sourceRuns = new Map(runHistory.map(run => [run.runId, run]));
    const deliveryById = new Map(deliveryHistory.map(delivery => [delivery.deliveryId, delivery]));
    const enriched = history.map(candidate => ({ ...candidateSummary(candidate, binding),
      sourceRun: sourceRuns.get(candidate.sourceRunId) ?? null, delivery: candidate.deliveryId ? deliveryById.get(candidate.deliveryId) ?? null : null,
      reviews: reviewHistory.filter(review => review.candidateId === candidate.candidateId),
      decisions: decisionsHistory.filter(decision => decision.candidateId === candidate.candidateId) }));
    const candidate = history.find(item => item.isCurrent) ?? null;
    const workflowState = state ?? emptyWorkflowState(scope);
    const active = runHistory.some(run => run.releasedAt === null);
    const { allowed, requiredApproverRoles } = acceptancePermission(workflow?.config, input.userId, workspaceRoles, input.interactive);
    const commonBlock = !input.interactive ? "HUMAN_SESSION_REQUIRED" : task.status === "archived" ? "TASK_ARCHIVED" : !allowed ? "APPROVAL_REQUIRED"
      : !binding?.doneColumnId ? "PROJECT_NOT_BOUND" : active ? "ACTIVE_RUNS_EXIST" : !candidate ? "STALE_CANDIDATE" : null;
    const canReject = Boolean(!commonBlock && binding?.readyColumnId && candidate && acceptable("rejected", task, binding, candidate));
    const approveStage = Boolean(!commonBlock && binding && candidate && acceptable("approved", task, binding, candidate, workflow?.config));
    const dependencyBlocked = approveStage && (await blockingTaskIdsFor(tx, task.id)).length > 0;
    const permissions = { canApprove: approveStage && !dependencyBlocked, canReject, requiredApproverRoles,
      blockedReason: commonBlock ?? (dependencyBlocked ? "DEPENDENCY_BLOCKED" : !approveStage && !canReject ? "CANDIDATE_NOT_ACCEPTABLE" : null) };
    const options = await readDispatchOptions(tx, scope, input.userId, task, binding, candidate, active, workflow?.config);
    const timeline = [
      ...runHistory.flatMap(run => [
        { kind: "run" as const, at: run.createdAt, id: run.runId, run },
        ...(run.rework ? [{ kind: "rework_run" as const, at: run.createdAt, id: run.runId, runId: run.runId, ...run.rework }] : []),
        ...(run.releasedAt ? [{ kind: "run_released" as const, at: run.releasedAt, id: run.runId, runId: run.runId,
          status: run.status, releaseReason: run.releaseReason }] : []),
      ]),
      ...deliveryHistory.map(delivery => ({ kind: "delivery" as const, at: delivery.updatedAt, id: delivery.deliveryId,
        candidateId: sourceRuns.get(delivery.runId)?.candidateId ?? null, delivery })),
      ...enriched.map(({ reviews: _reviews, decisions: _decisions, sourceRun: _run, delivery: _delivery, ...candidate }) =>
        ({ kind: "candidate" as const, at: candidate.createdAt, id: candidate.candidateId, candidate })),
      ...reviewHistory.flatMap(review => {
        const parsed = routing.safeParse(review.findings);
        const result = parsed.success ? parsed.data.routing : null;
        return [{ kind: "review" as const, at: review.createdAt, id: review.reviewId, review },
          ...(result?.reworkRequested ? [{ kind: "auto_rework_requested" as const, at: review.createdAt, id: review.reviewId,
            candidateId: review.candidateId, reviewId: review.reviewId, autoDispatchRequested: result.autoDispatchRequested }] : []),
          ...(result?.circuitBreakerReason ? [{ kind: "circuit_breaker" as const, at: review.createdAt, id: review.reviewId,
            candidateId: review.candidateId, reviewId: review.reviewId, reason: result.circuitBreakerReason }] : [])];
      }),
      ...decisionsHistory.map(decision => ({ kind: "human_decision" as const, at: decision.createdAt, id: decision.decisionId, decision })),
    ].sort((left, right) => left.at.getTime() - right.at.getTime() || left.id.localeCompare(right.id));
    return { task: { ...taskReceipt(task), title: task.title, stage: binding ? stageOf(binding, task.columnId) : null },
      binding: binding && { repoId: binding.repoId, repoUrl: binding.repoUrl, baseBranch: binding.baseBranch, backlogColumnId: binding.backlogColumnId,
        readyColumnId: binding.readyColumnId, inProgressColumnId: binding.inProgressColumnId, inReviewColumnId: binding.inReviewColumnId,
        humanAcceptanceColumnId: binding.humanAcceptanceColumnId, doneColumnId: binding.doneColumnId, blockedColumnId: binding.blockedColumnId },
      workflow, workflowState, permissions, currentCandidate: enriched.find(item => item.isCurrent) ?? null,
      candidates: enriched, decisions: decisionsHistory, timeline, ...options };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
