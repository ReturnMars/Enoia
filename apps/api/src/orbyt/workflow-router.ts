import { ApiError } from "../errors/api-error";
import { assertLegacyWriterAllowedByProjectIdTx, legacyWriterModeSql } from "./v2-project-writer";
import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { processExitTimestampSchema, runSnapshotSchema, type TerminalData } from "@orbyt/protocol";
import { SchedulerError, type DispatchRequest, type DispatchResult } from "@orbyt/runtime-scheduler";
import { dispatchStage, eligibleReviewTargets, evaluateAutoReviewOutcome, parseStructuredQaOutput, parseStructuredReviewOutput,
  preset, roleSchema, roleToolConstraints, selectReviewTarget, type WorkflowRole, type WorkflowStage } from "@orbyt/workflow-engine";
import db from "../database";
import { candidateReviewsTable as reviews, projectOrbytBindingsTable as bindings, runtimeNodesTable as nodes,
  taskCandidatesTable as candidates, taskWorkflowStatesTable as states, ticketRunsTable as runs,
  type ProjectOrbytBinding, type TicketRun } from "../database/orbyt-schema";
import { columnTable as columns, projectTable as projects, taskTable as tasks, workspaceTable as workspaces } from "../database/schema";
import { assertExecutionScope, assertProjectVisible, ExecutionError } from "./access";
import type { DeliveryService } from "./delivery-service";
import { workflowAllowsAutomation, type OrbytTransaction } from "./guards";
import { buildDispatchSnapshot } from "./run-dispatch";
import { readProjectWorkflow } from "./workflow-settings";
import { truncateUtf8 } from "./bounded-text";

export type Candidate = typeof candidates.$inferSelect;
type State = typeof states.$inferSelect;
type Reader = Pick<OrbytTransaction, "select">;
type TaskStage = Pick<typeof tasks.$inferSelect, "id" | "columnId" | "projectId">;
type TaskScope = Pick<TicketRun, "taskId" | "workspaceId" | "projectId">;
const pending = { reviewer: "AUTO_REVIEW_PENDING", qa: "AUTO_QA_PENDING", developer: "AUTO_REWORK_PENDING" } as const;
const waiting = [...Object.values(pending), "NO_ELIGIBLE_REVIEWER_NODE", "HETEROGENEOUS_NODE_REQUIRED", "NO_ELIGIBLE_DEVELOPER_NODE"];
const automaticKey = (candidateId: string, role: WorkflowRole) => `${candidateId}:${role}`;
export const humanReworkKey = (decisionId: string) => `human-rejection:${decisionId}`;
export const humanReworkPending = "HUMAN_REWORK_PENDING";
const defaults = { ...preset("fast"), autoReviewOnInReview: false, autoReworkOnReject: false };

export const routingConfig = async (database: Reader, binding: Pick<ProjectOrbytBinding, "workspaceId" | "projectId">) =>
  (await readProjectWorkflow(database, binding.workspaceId, binding.projectId))?.config ?? defaults;

export function stageOf(binding: ProjectOrbytBinding, columnId: string | null): WorkflowStage | null {
  if (columnId === null) return null;
  if (columnId === binding.backlogColumnId) return "backlog";
  if (columnId === binding.readyColumnId) return "ready";
  if (columnId === binding.inProgressColumnId) return "in_progress";
  if (columnId === binding.inReviewColumnId) return "in_review";
  if (columnId === binding.humanAcceptanceColumnId) return "human_acceptance";
  if (columnId === binding.blockedColumnId) return "blocked";
  if (columnId === binding.doneColumnId) return "done";
  return null;
}

export async function currentCandidate(database: Reader, task: TaskStage, workspaceId: string) {
  const [candidate] = await database.select().from(candidates).where(and(eq(candidates.workspaceId, workspaceId),
    eq(candidates.projectId, task.projectId), eq(candidates.taskId, task.id), eq(candidates.isCurrent, true)));
  return candidate ?? null;
}

export function reviewable(candidate: Candidate | null): candidate is Candidate {
  return candidate !== null && !["accepted", "human_rejected", "superseded", "changes_requested", "blocked"].includes(candidate.status);
}

const stateScope = (scope: TaskScope) => and(eq(states.workspaceId, scope.workspaceId), eq(states.projectId, scope.projectId), eq(states.taskId, scope.taskId));
const activeCandidateScope = (scope: TaskScope, candidateId: string) => and(eq(candidates.candidateId, candidateId),
  eq(candidates.workspaceId, scope.workspaceId), eq(candidates.projectId, scope.projectId), eq(candidates.taskId, scope.taskId), eq(candidates.isCurrent, true));

export async function assertCandidateDispatch(tx: OrbytTransaction, binding: ProjectOrbytBinding | null | undefined, task: TaskStage,
  request: DispatchRequest, node: { agents: readonly string[]; repoIds: readonly string[] }) {
  const { snapshot } = request;
  const readOnly = roleToolConstraints(snapshot.role).readOnly;
  if ((!binding || !readOnly) && [snapshot.candidateId, snapshot.candidateCommit, snapshot.candidateBundleSha256,
    snapshot.sourceRunId, snapshot.heterogeneousFallback].some(value => value !== undefined))
    throw new SchedulerError("INVALID_STATE", "Candidate fields require a bound review run");
  if (!binding) return;
  const candidate = readOnly ? await currentCandidate(tx, task, binding.workspaceId) : null;
  if (!dispatchStage(snapshot.role, stageOf(binding, task.columnId), reviewable(candidate)))
    throw new SchedulerError("INVALID_STATE", readOnly ? "A current candidate in In Review is required" : "Task is not ready");
  if (!candidate) return;
  if (!snapshot.agent || !node.agents.includes(snapshot.agent) || !node.repoIds.includes(candidate.repoId))
    throw new SchedulerError("INVALID_STATE", "Node does not support the review agent or candidate repository");
  const fallback = !candidate.sourceAgent || snapshot.agent === candidate.sourceAgent;
  if (fallback && (await routingConfig(tx, binding)).requireHeterogeneousReview) throw new ExecutionError(409, "HETEROGENEOUS_NODE_REQUIRED");
  if (snapshot.candidateId !== candidate.candidateId || snapshot.candidateCommit !== candidate.headCommit || snapshot.baseCommit !== candidate.baseCommit ||
    snapshot.sourceRunId !== candidate.sourceRunId || snapshot.repoId !== candidate.repoId || (snapshot.candidateBundleSha256 ?? null) !== candidate.bundleSha256 ||
    snapshot.heterogeneousFallback !== fallback || snapshot.permissionMode !== "reads" || snapshot.deliveryEnabled || snapshot.testCommand) {
    throw new SchedulerError("INVALID_STATE", "Candidate snapshot is stale or invalid");
  }
}

export async function saveState(tx: OrbytTransaction, scope: TaskScope,
  fields: Partial<Omit<State, "taskId" | "workspaceId" | "projectId" | "updatedAt">>) {
  const updatedAt = new Date();
  const { taskId, workspaceId, projectId } = scope;
  const [state] = await tx.insert(states).values({ taskId, workspaceId, projectId, ...fields, updatedAt }).onConflictDoUpdate({
    target: states.taskId, set: { workspaceId, projectId, ...fields, updatedAt },
  }).returning();
  return state!;
}

async function move(tx: OrbytTransaction, task: TaskStage, destination: string | null) {
  if (!destination || task.columnId === destination) return true;
  const [column] = await tx.select({ slug: columns.slug }).from(columns)
    .where(and(eq(columns.id, destination), eq(columns.projectId, task.projectId))).for("key share");
  if (!column || !await workflowAllowsAutomation(tx, { taskId: task.id, projectId: task.projectId,
    fromColumnId: task.columnId, toColumnId: destination }, "runtime")) return false;
  await tx.update(tasks).set({ columnId: destination, status: column.slug }).where(eq(tasks.id, task.id));
  return true;
}

export function cleanRouteEvidence(run: TicketRun) {
  return run.status === "succeeded" && run.releasedAt !== null && run.releaseReason === null &&
    typeof run.releaseEvidence === "object" && run.releaseEvidence !== null && "source" in run.releaseEvidence && run.releaseEvidence.source === "daemon_event" &&
    "processTreeExitedAt" in run.releaseEvidence && processExitTimestampSchema.safeParse(run.releaseEvidence.processTreeExitedAt).success;
}

export async function recordCandidate(tx: OrbytTransaction, run: TicketRun, terminal: TerminalData,
  delivery?: { deliveryId: string; candidateId: string; bundle: { sha256: string; bytes: number } | null; recoveringDelivery: boolean }) {
  const snapshot = runSnapshotSchema.parse(run.snapshot);
  const baseCommit = snapshot.baseCommit.toLowerCase();
  const headCommit = terminal.headCommit?.toLowerCase();
  if ((run.role !== "architect" && run.role !== "developer") || snapshot.permissionMode === "deny" || !terminal.hasCommits || !headCommit ||
    !/^[0-9a-f]{40}$/.test(headCommit) || headCommit === baseCommit ||
    Boolean(snapshot.deliveryEnabled) !== Boolean(delivery)) return null;
  const [binding] = await tx.select().from(bindings).where(and(eq(bindings.workspaceId, run.workspaceId), eq(bindings.projectId, run.projectId))).for("share");
  const [task] = await tx.select().from(tasks).where(and(eq(tasks.id, run.taskId), eq(tasks.projectId, run.projectId)));
  if (!binding || !task || binding.repoId !== snapshot.repoId || !binding.inReviewColumnId) return null;
  const startReview = binding.inProgressColumnId !== null && task.columnId === binding.inProgressColumnId;
  const retryInBlocked = delivery?.recoveringDelivery && binding.blockedColumnId !== null && task.columnId === binding.blockedColumnId;
  if (!startReview && !retryInBlocked) return null;
  const [successor] = await tx.select({ id: runs.runId }).from(runs).where(and(eq(runs.taskId, run.taskId), gt(runs.fence, run.fence))).limit(1);
  if (successor) return null;
  if (startReview && !await move(tx, task, binding.inReviewColumnId)) return null;
  const [prior] = await tx.update(candidates).set({ isCurrent: false, status: "superseded" }).where(and(eq(candidates.taskId, task.id),
    eq(candidates.isCurrent, true))).returning({ id: candidates.candidateId });
  const candidateId = delivery?.candidateId ?? randomUUID();
  const retained = delivery?.bundle;
  const bundle = retained && retained.sha256 === terminal.bundleSha256 && retained.bytes === terminal.bundleBytes ? retained : null;
  await tx.insert(candidates).values({ candidateId, workspaceId: run.workspaceId, projectId: run.projectId, taskId: run.taskId,
    sourceRunId: run.runId, sourceFence: run.fence, sourceRole: run.role, sourceAgent: run.resolvedAgent ?? snapshot.agent,
    sourceSessionId: terminal.acpSessionId ?? run.acpSessionId, repoId: snapshot.repoId, baseCommit, headCommit,
    branchName: terminal.branchName, bundleBytes: bundle?.bytes ?? null, bundleSha256: bundle?.sha256 ?? null,
    deliveryId: delivery?.deliveryId, handoffSummary: terminal.finalOutput === undefined ? null : truncateUtf8(terminal.finalOutput, 8192).text,
    diffSummary: terminal.diffSummary, testSummary: terminal.testSummary,
    status: "pending_review" });
  await tx.update(runs).set({ candidateId }).where(eq(runs.runId, run.runId));
  const [state] = await tx.select().from(states).where(eq(states.taskId, task.id));
  const enabled = startReview && (await routingConfig(tx, binding)).autoReviewOnInReview;
  await saveState(tx, run, { currentCandidateId: candidateId, pendingReworkContext: null,
    waitingReason: state?.circuitBreakerTripped ? state.circuitBreakerReason : enabled ? pending.reviewer : null });
  return { supersededId: prior?.id, retainedBundle: Boolean(bundle), startReview };
}

export async function blockUnresolvedRework(tx: OrbytTransaction, run: TicketRun) {
  if (roleToolConstraints(run.role).readOnly) return false;
  const [task] = await tx.select().from(tasks).where(and(eq(tasks.id, run.taskId), eq(tasks.projectId, run.projectId)));
  const [binding] = await tx.select().from(bindings).where(and(eq(bindings.projectId, run.projectId), eq(bindings.workspaceId, run.workspaceId))).for("share");
  if (!task || !binding || !binding.inProgressColumnId || task.columnId !== binding.inProgressColumnId) return false;
  const [state] = await tx.select().from(states).where(stateScope(run));
  const candidate = await currentCandidate(tx, task, run.workspaceId);
  if (state?.pendingReworkContext == null && candidate?.status !== "changes_requested" && candidate?.status !== "blocked" && candidate?.status !== "human_rejected") return false;
  const moved = await move(tx, task, binding.blockedColumnId);
  await saveState(tx, run, { waitingReason: moved ? "REWORK_NO_NEW_CANDIDATE" : "WORKFLOW_TRANSITION_BLOCKED" });
  return true;
}

export async function reviewTerminal(tx: OrbytTransaction, run: TicketRun, terminal: TerminalData) {
  if ((run.role !== "reviewer" && run.role !== "qa") || !run.candidateId) return false;
  const [task] = await tx.select().from(tasks).where(and(eq(tasks.id, run.taskId), eq(tasks.projectId, run.projectId)));
  const [binding] = await tx.select().from(bindings).where(eq(bindings.projectId, run.projectId)).for("share");
  if (!task || !binding || task.columnId !== binding.inReviewColumnId) return false;
  const candidate = await currentCandidate(tx, task, run.workspaceId);
  if (!reviewable(candidate) || candidate.candidateId !== run.candidateId) return false;
  const [state] = await tx.select().from(states).where(eq(states.taskId, task.id));
  const [previous] = await tx.select({ round: sql<number>`coalesce(max(${reviews.reviewRound}), 0)` }).from(reviews)
    .where(and(eq(reviews.taskId, run.taskId), eq(reviews.projectId, run.projectId), eq(reviews.role, run.role)));
  const session = terminal.acpSessionId;
  const [priorRun] = session ? await tx.select({ id: runs.runId }).from(runs)
    .where(and(eq(runs.taskId, run.taskId), ne(runs.runId, run.runId), eq(runs.acpSessionId, session))).limit(1) : [];
  const [priorReview] = session && !priorRun ? await tx.select({ id: reviews.reviewId }).from(reviews).where(and(eq(reviews.taskId, run.taskId),
    or(eq(reviews.reviewerSessionId, session), eq(reviews.developerSessionId, session)))).limit(1) : [];
  const isolated = !!session && !!candidate.sourceSessionId && session !== candidate.sourceSessionId && !priorRun && !priorReview;
  const config = await routingConfig(tx, binding);
  const result = run.role === "reviewer" ? parseStructuredReviewOutput(terminal.finalOutput ?? "") : parseStructuredQaOutput(terminal.finalOutput ?? "");
  const counts = "p0" in result ? { p0Count: result.p0.length, p1Count: result.p1.length, p2Count: result.p2.length } : { p0Count: 0, p1Count: 0, p2Count: 0 };
  const [review] = await tx.insert(reviews).values({ workspaceId: run.workspaceId, projectId: run.projectId, taskId: run.taskId,
    candidateId: candidate.candidateId, runId: run.runId, role: run.role, reviewRound: (previous?.round ?? 0) + 1,
    developerSessionId: candidate.sourceSessionId, reviewerSessionId: terminal.acpSessionId, sessionIsolated: isolated,
    sourceAgent: candidate.sourceAgent, reviewerAgent: run.resolvedAgent, heterogeneous: !!candidate.sourceAgent && !!run.resolvedAgent && run.resolvedAgent !== candidate.sourceAgent,
    heterogeneousFallback: run.heterogeneousFallback, verdict: !isolated ? "failed" : result.verdict, findings: isolated ? result : { verdict: "failed" },
    ...(isolated ? counts : { p0Count: 0, p1Count: 0, p2Count: 0 }),
  }).onConflictDoNothing().returning({ id: reviews.reviewId });
  if (!review) return false;
  const count = state?.autoReviewRejectCount ?? 0;
  const acceptance = binding.humanAcceptanceColumnId;
  let status: Candidate["status"];
  let destination: string | null = null;
  let fields: Parameters<typeof saveState>[2] = { waitingReason: null };
  if (run.role === "reviewer" && (result.verdict === "approve" || result.verdict === "request_changes" || result.verdict === "parse_failed")) {
    const outcome = evaluateAutoReviewOutcome({ sessionIsolated: isolated, review: result, autoReviewRejectCount: count, config, hasHumanAcceptance: acceptance !== null });
    fields.autoReviewRejectCount = outcome.count;
    if (outcome.stage === "blocked") {
      destination = binding.blockedColumnId;
      status = outcome.reason === "AUTO_REVIEW_P0_LIMIT_EXCEEDED" ? "blocked" : "review_failed";
      fields.waitingReason = outcome.reason;
      if (status === "blocked") fields = { ...fields, circuitBreakerTripped: true, circuitBreakerReason: outcome.reason, pendingReworkContext: null };
    } else if (outcome.stage === "ready") {
      status = "changes_requested";
      destination = binding.readyColumnId;
      fields.pendingReworkContext = { source: "auto_review", candidateId: candidate.candidateId, summary: outcome.rework.summary, p0: outcome.rework.p0 };
      fields.waitingReason = outcome.nextRole && !state?.circuitBreakerTripped ? pending.developer : null;
    } else if ("nextRole" in outcome) {
      status = "pending_qa";
      fields.waitingReason = state?.circuitBreakerTripped ? state.circuitBreakerReason : pending.qa;
    } else {
      status = "ready_for_acceptance";
      destination = acceptance;
      fields.waitingReason = "HUMAN_ACCEPTANCE_REQUIRED";
    }
  } else if (run.role === "qa") {
    if (!isolated || result.verdict !== "pass") {
      status = "qa_failed";
      destination = binding.blockedColumnId;
      fields.waitingReason = !isolated ? "REVIEW_SESSION_NOT_ISOLATED" : result.verdict === "parse_failed" ? "QA_PARSE_FAILED" : "QA_FAILED";
    } else {
      const [approval] = await tx.select({ verdict: reviews.verdict }).from(reviews).where(and(eq(reviews.candidateId, candidate.candidateId),
        eq(reviews.role, "reviewer"))).orderBy(desc(reviews.reviewRound)).limit(1);
      status = approval?.verdict === "approve" ? "ready_for_acceptance" : "pending_review";
      destination = approval?.verdict === "approve" ? acceptance : null;
      fields.waitingReason = approval?.verdict === "approve" ? "HUMAN_ACCEPTANCE_REQUIRED" : "REVIEW_APPROVAL_REQUIRED";
    }
  } else throw new Error("Unexpected review role or verdict");
  if (!await move(tx, task, destination)) fields.waitingReason = "WORKFLOW_TRANSITION_BLOCKED";
  await tx.update(reviews).set({ findings: { ...(isolated ? result : { verdict: "failed" }), routing: { status,
    waitingReason: fields.waitingReason, reworkRequested: Boolean(fields.pendingReworkContext),
    autoDispatchRequested: fields.waitingReason === pending.developer, circuitBreakerReason: fields.circuitBreakerReason ?? null } } })
    .where(eq(reviews.reviewId, review.id));
  await tx.update(candidates).set({ status }).where(activeCandidateScope(run, candidate.candidateId));
  await saveState(tx, run, fields);
  return true;
}

export async function recordFailedCandidateRun(tx: OrbytTransaction, run: TicketRun, reason: string) {
  if (!run.candidateId || !roleToolConstraints(run.role).readOnly) return;
  const [updated] = await tx.update(candidates).set({ status: run.role === "reviewer" ? "review_failed" : "qa_failed" })
    .where(and(activeCandidateScope(run, run.candidateId), eq(candidates.status, run.role === "reviewer" ? "in_review" : "in_qa")))
    .returning({ id: candidates.candidateId });
  if (updated) await tx.update(states).set({ waitingReason: reason }).where(and(stateScope(run), eq(states.currentCandidateId, updated.id)));
}

function pendingRole(state: State, candidate: Candidate) {
  if (state.circuitBreakerTripped || !state.waitingReason || !waiting.includes(state.waitingReason)) return null;
  if (candidate.status === "pending_review") return "reviewer";
  if (candidate.status === "pending_qa") return "qa";
  if (candidate.status === "changes_requested") return "developer";
  return null;
}

export async function claimAutomaticDispatch(tx: OrbytTransaction, request: DispatchRequest, workspaceId: string) {
  const { autoDispatch, humanRework, snapshot } = request;
  if (humanRework) {
    const scope = { workspaceId, projectId: snapshot.projectId, taskId: snapshot.taskId };
    const [state] = await tx.select().from(states).where(stateScope(scope)).for("update");
    if (snapshot.role !== "developer" || state?.currentCandidateId !== humanRework.candidateId ||
      state.pendingReworkContext?.source !== "human_rejection" || state.pendingReworkContext.decisionId !== humanRework.decisionId ||
      state.pendingReworkContext.rejectedBy !== request.actorUserId || state.waitingReason !== humanReworkPending)
      throw new SchedulerError("INVALID_STATE", "Human rework dispatch is no longer pending");
    await tx.update(states).set({ lastAutoDispatchKey: humanReworkKey(humanRework.decisionId), waitingReason: null }).where(stateScope(scope));
    return;
  }
  if (!autoDispatch) return;
  const scope = { workspaceId, projectId: snapshot.projectId, taskId: snapshot.taskId };
  const [state] = await tx.select().from(states).where(stateScope(scope)).for("update");
  const [candidate] = await tx.select().from(candidates).where(activeCandidateScope(scope, autoDispatch.candidateId));
  const [latest] = await tx.select().from(runs).where(eq(runs.taskId, snapshot.taskId)).orderBy(desc(runs.createdAt), desc(runs.runId)).limit(1);
  if (!state || !candidate || state.currentCandidateId !== candidate.candidateId || state.lastAutoDispatchKey === autoDispatch.key ||
    autoDispatch.key !== automaticKey(candidate.candidateId, snapshot.role) || pendingRole(state, candidate) !== snapshot.role ||
    !latest || latest.runId !== autoDispatch.originRunId || !cleanRouteEvidence(latest)) throw new SchedulerError("INVALID_STATE", "Automatic dispatch is no longer pending");
  const config = await routingConfig(tx, state);
  if ((snapshot.role === "reviewer" && !config.autoReviewOnInReview) || (snapshot.role === "qa" && !config.autoQaAfterReview) ||
    (snapshot.role === "developer" && !config.autoReworkOnReject)) throw new SchedulerError("INVALID_STATE", "Automatic dispatch is disabled");
  await tx.update(states).set({ lastAutoDispatchKey: autoDispatch.key, waitingReason: null }).where(stateScope(scope));
}

export async function recordCandidateStart(tx: OrbytTransaction, run: TicketRun) {
  if (run.role === "developer") {
    await tx.update(states).set({ waitingReason: null }).where(and(stateScope(run),
      sql`${states.pendingReworkContext}->>'source' = 'human_rejection'`, sql`${states.waitingReason} is not null`));
    return;
  }
  if (!run.candidateId || !roleToolConstraints(run.role).readOnly) return;
  const [candidate] = await tx.update(candidates).set({ status: run.role === "reviewer" ? "in_review" : "in_qa" })
    .where(activeCandidateScope(run, run.candidateId)).returning({ id: candidates.candidateId });
  if (candidate) await tx.update(states).set({ waitingReason: null }).where(and(stateScope(run), eq(states.currentCandidateId, candidate.id),
    eq(states.circuitBreakerTripped, false)));
}

async function workspaceNodes(database: Reader, workspaceId: string, userId: string) {
  return database.select({ nodeId: nodes.nodeId, status: nodes.status, repoIds: nodes.repoIds, agents: nodes.agents,
    maxConcurrency: nodes.maxConcurrency, activeRunCount: nodes.activeRunCount }).from(nodes).where(and(eq(nodes.workspaceId, workspaceId),
    or(ne(nodes.visibility, "personal"), eq(nodes.ownerUserId, userId))));
}

export function emptyWorkflowState(scope: TaskScope) {
  return { ...scope, currentCandidateId: null, autoReviewRejectCount: 0, humanRejectCount: 0, circuitBreakerTripped: false,
    circuitBreakerReason: null, pendingReworkContext: null, lastAutoDispatchKey: null, waitingReason: null, updatedAt: null };
}

export async function readDispatchOptions(database: Reader, scope: TaskScope, userId: string, task: TaskStage & { status: string },
  binding: ProjectOrbytBinding | null, candidate: Candidate | null, hasActiveRuns: boolean, config = defaults) {
  const stage = binding ? stageOf(binding, task.columnId) : null;
  const repoMismatch = Boolean(binding && candidate && candidate.repoId !== binding.repoId);
  const canReview = !repoMismatch && reviewable(candidate);
  const availableDispatchRoles = hasActiveRuns || task.status === "archived" ? [] :
    roleSchema.options.filter(role => dispatchStage(role, stage, canReview));
  const eligibleReviewNodes = canReview && availableDispatchRoles.includes("reviewer") ?
    eligibleReviewTargets(await workspaceNodes(database, scope.workspaceId, userId), candidate.repoId, candidate.sourceAgent)
      .filter(node => node.heterogeneous || !config.requireHeterogeneousReview) : [];
  return { repoMismatch, availableDispatchRoles, eligibleReviewNodes };
}

export async function readTaskWorkflow(workspaceId: string, taskId: string, userId: string) {
  return db.transaction(async tx => {
    const [task] = await tx.select({ id: tasks.id, projectId: tasks.projectId, columnId: tasks.columnId, status: tasks.status }).from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId)).where(and(eq(tasks.id, taskId), eq(projects.workspaceId, workspaceId)));
    if (!task) throw new SchedulerError("NOT_FOUND");
    await assertProjectVisible(userId, task.projectId, tx);
    await assertExecutionScope(workspaceId, task.projectId, tx);
    const [binding] = await tx.select().from(bindings).where(eq(bindings.projectId, task.projectId));
    const [state] = await tx.select().from(states).where(and(eq(states.taskId, taskId), eq(states.projectId, task.projectId)));
    const scope = { workspaceId, projectId: task.projectId, taskId };
    const history = await tx.select().from(candidates).where(and(eq(candidates.taskId, taskId), eq(candidates.workspaceId, workspaceId),
      eq(candidates.projectId, task.projectId))).orderBy(desc(candidates.createdAt), desc(candidates.candidateId));
    const findings = await tx.select().from(reviews).where(and(eq(reviews.taskId, taskId), eq(reviews.workspaceId, workspaceId),
      eq(reviews.projectId, task.projectId))).orderBy(desc(reviews.createdAt), desc(reviews.reviewId));
    const candidate = history.find(item => item.isCurrent) ?? null;
    const [lock] = await tx.select({ id: runs.runId }).from(runs).where(and(eq(runs.taskId, taskId), isNull(runs.releasedAt))).limit(1);
    const config = binding ? await routingConfig(tx, binding) : defaults;
    const options = await readDispatchOptions(tx, scope, userId, task, binding ?? null, candidate, Boolean(lock), config);
    return { workflowState: state ?? emptyWorkflowState(scope), currentCandidate: candidate && { ...candidate, repoMismatch: options.repoMismatch },
      candidates: history, reviews: findings, ...options };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

function updateLegacyRouting<T>(projectId: string, update: (tx: OrbytTransaction) => Promise<T>) {
  return db.transaction(async tx => {
    await assertLegacyWriterAllowedByProjectIdTx(tx, projectId);
    return update(tx);
  });
}

export class WorkflowRouter {
  readonly #active = new Map<string, Promise<void>>();

  constructor(private readonly dispatch: (request: DispatchRequest) => Promise<DispatchResult>, private readonly delivery: DeliveryService,
    private readonly notify: (workspaceId: string) => void) {}

  async dispatchHumanRework(input: { scope: TaskScope; task: typeof tasks.$inferSelect; binding: ProjectOrbytBinding;
    candidate: Candidate; actorUserId: string; decisionId: string; resolveBase: () => Promise<string> }) {
    const { scope, task, binding, candidate, actorUserId, decisionId, resolveBase } = input;
    const nodes = await workspaceNodes(db, scope.workspaceId, actorUserId);
    const target = eligibleReviewTargets(nodes, binding.repoId, null)
      .sort((left, right) => Number(right.agent === candidate.sourceAgent) - Number(left.agent === candidate.sourceAgent))[0];
    let waitingReason = "NO_ELIGIBLE_REWORK_NODE";
    if (target) {
      const runId = randomUUID();
      try {
        const snapshot = await buildDispatchSnapshot(db, binding, task, { role: "developer", runId, agent: target.agent,
          baseCommit: candidate.repoId === binding.repoId ? candidate.baseCommit : await resolveBase(), testCommand: undefined });
        const { run } = await this.dispatch({ snapshot, actorUserId, nodeId: target.nodeId, bindingRevision: binding.updatedAt.getTime(),
          humanRework: { candidateId: candidate.candidateId, decisionId } });
        return { status: "dispatched" as const, runId: run.runId, waitingReason: null };
      } catch (error) {
        const [assigned] = await db.select({ runId: runs.runId }).from(runs).where(and(eq(runs.runId, runId), gt(runs.fence, 0)));
        if (assigned) return { status: "dispatched" as const, runId: assigned.runId, waitingReason: null };
        if (!(error instanceof SchedulerError && ["NODE_OFFLINE", "NODE_DRAINING", "NODE_REVOKED", "OFFER_REJECTED", "OFFER_TIMEOUT"].includes(error.code))) {
          waitingReason = error instanceof ExecutionError || error instanceof SchedulerError ? error.code : "REWORK_DISPATCH_FAILED";
          console.error("Orbyt human rework dispatch failed", waitingReason);
        }
      }
    }
    try {
      await updateLegacyRouting(scope.projectId, tx => tx.update(states).set({ waitingReason }).where(and(stateScope(scope), eq(states.currentCandidateId, candidate.candidateId),
      sql`${states.pendingReworkContext}->>'decisionId' = ${decisionId}`, or(eq(states.waitingReason, humanReworkPending),
        and(eq(states.lastAutoDispatchKey, humanReworkKey(decisionId)), isNull(states.waitingReason))),
      sql`not exists (select 1 from ${runs} where ${runs.taskId} = ${scope.taskId} and ${runs.releasedAt} is null)`)));
    } catch (error) {
      if (!(error instanceof ApiError && ["PROJECT_MANAGED_BY_V2", "PROJECT_WRITER_DRAINING"].includes(error.code))) throw error;
      waitingReason = error.code;
    }
    this.notify(scope.workspaceId);
    return { status: "waiting_for_node" as const, runId: null, waitingReason };
  }

  trigger(taskId: string) {
    const prior = this.#active.get(taskId);
    const job = (prior ?? Promise.resolve()).then(() => this.#route(taskId)).catch(() => console.error("Orbyt workflow routing failed"))
      .finally(() => { if (this.#active.get(taskId) === job) this.#active.delete(taskId); });
    this.#active.set(taskId, job);
  }

  async sweep() {
    const work = await db.select({ taskId: states.taskId }).from(states)
      .innerJoin(tasks, and(eq(tasks.id, states.taskId), eq(tasks.projectId, states.projectId)))
      .innerJoin(projects, and(eq(projects.id, states.projectId), eq(projects.workspaceId, states.workspaceId)))
      .innerJoin(workspaces, eq(workspaces.id, states.workspaceId))
      .where(and(eq(states.circuitBreakerTripped, false), isNull(projects.archivedAt), isNull(workspaces.archivedAt),
        ne(tasks.status, "archived"), inArray(states.waitingReason, waiting), sql`coalesce(${legacyWriterModeSql(states.projectId)}, 'legacy') = 'legacy'`)).orderBy(states.updatedAt).limit(100);
    for (const { taskId } of work) if (!this.#active.has(taskId)) this.trigger(taskId);
    await this.delivery.cleanupCandidateBundles();
  }

  async stop() { await Promise.all(this.#active.values()); }

  async #route(taskId: string) {
    const [row] = await db.select({ state: states, candidate: candidates, task: tasks, binding: bindings }).from(states)
      .innerJoin(candidates, and(eq(candidates.candidateId, states.currentCandidateId), eq(candidates.isCurrent, true)))
      .innerJoin(tasks, and(eq(tasks.id, states.taskId), eq(tasks.projectId, states.projectId)))
      .innerJoin(bindings, eq(bindings.projectId, states.projectId)).innerJoin(projects, eq(projects.id, states.projectId))
      .innerJoin(workspaces, eq(workspaces.id, states.workspaceId)).where(and(eq(states.taskId, taskId),
        ne(tasks.status, "archived"), isNull(projects.archivedAt), isNull(workspaces.archivedAt), sql`coalesce(${legacyWriterModeSql(states.projectId)}, 'legacy') = 'legacy'`));
    if (!row) return;
    const { state, candidate, task, binding } = row;
    const role = pendingRole(state, candidate);
    if (!role || !dispatchStage(role, stageOf(binding, task.columnId), true)) return;
    const key = automaticKey(candidate.candidateId, role);
    if (key === state.lastAutoDispatchKey) return;
    const [origin] = await db.select().from(runs).where(eq(runs.taskId, taskId)).orderBy(desc(runs.createdAt), desc(runs.runId)).limit(1);
    if (!origin || !cleanRouteEvidence(origin) || (role === "reviewer" ? origin.runId !== candidate.sourceRunId :
      origin.role !== "reviewer" || origin.candidateId !== candidate.candidateId)) return;
    const config = await routingConfig(db, binding);
    if (!(role === "reviewer" ? config.autoReviewOnInReview : role === "qa" ? config.autoQaAfterReview : config.autoReworkOnReject)) return;
    const availableNodes = await workspaceNodes(db, state.workspaceId, origin.initiatedBy);
    const target = role === "developer" ? eligibleReviewTargets(availableNodes, candidate.repoId, null)
      .sort((left, right) => Number(right.agent === candidate.sourceAgent) - Number(left.agent === candidate.sourceAgent))[0] :
      selectReviewTarget({ availableNodes, repoId: candidate.repoId, candidateSourceAgent: candidate.sourceAgent,
        requireHeterogeneousReview: config.requireHeterogeneousReview });
    const wait = async (reason: string) => {
      if (state.waitingReason === reason) return;
      const changed = await updateLegacyRouting(state.projectId, tx => tx.update(states).set({ waitingReason: reason }).where(and(eq(states.taskId, taskId),
        eq(states.currentCandidateId, candidate.candidateId), eq(states.waitingReason, state.waitingReason!))).returning({ id: states.taskId }));
      if (changed.length) this.notify(state.workspaceId);
    };
    if (!target || "waitingReason" in target) return wait(target?.waitingReason ?? "NO_ELIGIBLE_DEVELOPER_NODE");
    try {
      const snapshot = await buildDispatchSnapshot(db, binding, task, { role, runId: randomUUID(), agent: target.agent,
        baseCommit: candidate.baseCommit, testCommand: undefined });
      await this.dispatch({ snapshot, actorUserId: origin.initiatedBy, nodeId: target.nodeId, bindingRevision: binding.updatedAt.getTime(),
        autoDispatch: { candidateId: candidate.candidateId, originRunId: origin.runId, key } });
    } catch (error) {
      const code = error instanceof SchedulerError || error instanceof ExecutionError ? error.code : "AUTO_DISPATCH_FAILED";
      await wait(code === "HETEROGENEOUS_NODE_REQUIRED" ? code : "AUTO_DISPATCH_FAILED");
      await updateLegacyRouting(state.projectId, tx => tx.update(states).set({ waitingReason: code }).where(and(eq(states.taskId, taskId), eq(states.currentCandidateId, candidate.candidateId),
        eq(states.lastAutoDispatchKey, key), isNull(states.waitingReason))));
    }
    this.notify(state.workspaceId);
  }
}
