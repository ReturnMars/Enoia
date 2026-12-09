import { assertLegacyWriterMode, readDeliveryModeTx } from "./v2-project-writer";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { diffDataSchema, testResultDataSchema } from "@orbyt/protocol";
import { SchedulerError } from "@orbyt/runtime-scheduler";
import { evaluateTaskTransition, preset, workflowIdSchema, type WorkflowConfig } from "@orbyt/workflow-engine";
import { z } from "zod";
import db from "../database";
import { activityTable, columnTable as columns, projectTable as projects, taskTable as tasks, userTable as users,
  workspaceTable as workspaces, workspaceUserTable as members } from "../database/schema";
import { candidateAcceptanceDecisionsTable as decisions, projectOrbytBindingsTable as bindings,
  runDeliveriesTable as deliveries, taskCandidatesTable as candidates, taskWorkflowStatesTable as states,
  ticketRunsTable as runs, type ProjectOrbytBinding } from "../database/orbyt-schema";
import { publishEvent } from "../events";
import { splitRoles } from "../utils/split-roles";
import { assertExecutionScope, assertProjectVisible, ExecutionError } from "./access";
import { blockingTaskIdsFor, WorkflowTransitionError, type OrbytTransaction } from "./guards";
import { resolveDispatchBase } from "./run-dispatch";
import type { OrbytService } from "./service";
import { currentCandidate, humanReworkPending, saveState, type Candidate } from "./workflow-router";
import { readProjectWorkflow } from "./workflow-settings";

const revision = z.int().min(0).max(2147483647);
const comment = z.string().max(4000).refine(value => !value.includes("\0"));
export const approveAcceptanceSchema = z.strictObject({ candidateId: workflowIdSchema, expectedStatusRevision: revision, comment: comment.optional() });
export const rejectAcceptanceSchema = z.strictObject({ candidateId: workflowIdSchema, expectedStatusRevision: revision,
  reason: z.string().max(8000).refine(value => !value.includes("\0")).trim().pipe(z.string().min(1).max(4000)),
  autoDispatchRework: z.boolean().default(true) });

type Command = { kind: "approved"; input: z.output<typeof approveAcceptanceSchema> } | { kind: "rejected"; input: z.output<typeof rejectAcceptanceSchema> };
type Actor = { workspaceId: string; taskId: string; userId: string };
type Task = typeof tasks.$inferSelect;

export async function acceptanceScope(tx: OrbytTransaction, actor: Actor, write: boolean) {
  const { workspaceId, taskId, userId } = actor;
  const [workspace] = await tx.select({ role: members.role }).from(workspaces).leftJoin(members,
    and(eq(members.workspaceId, workspaces.id), eq(members.userId, userId))).where(eq(workspaces.id, workspaceId));
  if (!workspace) throw new SchedulerError("NOT_FOUND");
  if (workspace.role === null) throw new SchedulerError("FORBIDDEN");

  const [location] = await tx.select({ projectId: tasks.projectId }).from(tasks).innerJoin(projects, eq(tasks.projectId, projects.id))
    .where(and(eq(tasks.id, taskId), eq(projects.workspaceId, workspaceId)));
  if (!location) throw new SchedulerError("NOT_FOUND");
  const { projectId } = location;
  await assertProjectVisible(userId, projectId, tx);
  let role = workspace.role;
  if (write) {
    await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).for("share");
    await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId))).for("share");
    assertLegacyWriterMode(await readDeliveryModeTx(tx, projectId));
    const [member] = await tx.select({ role: members.role }).from(members)
      .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, userId))).for("share");
    if (!member) throw new SchedulerError("FORBIDDEN");
    role = member.role;
    await assertProjectVisible(userId, projectId, tx);
  }
  const taskQuery = tx.select().from(tasks).where(and(eq(tasks.id, taskId), eq(tasks.projectId, projectId)));
  const [task] = await (write ? taskQuery.for("update") : taskQuery);
  if (!task) throw new SchedulerError("NOT_FOUND");
  await assertExecutionScope(workspaceId, projectId, tx);
  const bindingQuery = tx.select().from(bindings).where(and(eq(bindings.workspaceId, workspaceId), eq(bindings.projectId, projectId)));
  const [binding] = await (write ? bindingQuery.for("share") : bindingQuery);
  const workflow = await readProjectWorkflow(tx, workspaceId, projectId);
  return { task, binding: binding ?? null, workflow, workspaceRoles: splitRoles(role), scope: { workspaceId, projectId, taskId } };
}

const acceptanceGate = "human_acceptance_to_done";
const fallbackGate = preset("fast").approvalGates.find(gate => gate.transition === acceptanceGate)!;
export function acceptancePermission(config: WorkflowConfig | undefined, userId: string, workspaceRoles: readonly string[], interactive: boolean) {
  const gate = config?.approvalGates.find(item => item.transition === acceptanceGate) ?? fallbackGate;
  const decision = evaluateTaskTransition({ config: { approvalGates: [gate], enforceDependencyLock: false },
    from: "human_acceptance", to: "done", actor: interactive ? { kind: "human", userId, workspaceRoles } : { kind: "ai_mcp" },
    blockingTaskIds: [] });
  return { allowed: decision.allowed, requiredApproverRoles: gate.approverRoles };
}

export function acceptable(kind: Command["kind"], task: Task, binding: ProjectOrbytBinding, candidate: Candidate, config?: WorkflowConfig) {
  if (kind === "approved") return task.columnId === (binding.humanAcceptanceColumnId ?? binding.inReviewColumnId) && task.columnId !== null &&
    (candidate.status === "ready_for_acceptance" || (candidate.status === "pending_review" && !config?.autoReviewOnInReview));
  return task.columnId !== null && (task.columnId === binding.humanAcceptanceColumnId || task.columnId === binding.inReviewColumnId) &&
    !["accepted", "superseded", "human_rejected"].includes(candidate.status);
}

export async function hasUnreleasedRuns(tx: OrbytTransaction, taskId: string) {
  const [active] = await tx.select({ id: runs.runId }).from(runs).where(and(eq(runs.taskId, taskId), isNull(runs.releasedAt))).limit(1);
  return Boolean(active);
}

export function taskReceipt(task: Task) {
  return { id: task.id, status: task.status, columnId: task.columnId, statusRevision: task.statusRevision };
}

const candidateDiff = diffDataSchema.omit({ patchSummary: true }).strip();
const candidateTest = testResultDataSchema.omit({ command: true, outputSummary: true }).strip();
export function candidateSummary(candidate: Candidate, binding: ProjectOrbytBinding | null) {
  const { candidateId, sourceRunId, sourceFence, sourceRole, sourceAgent, sourceSessionId, repoId, baseCommit, headCommit, branchName,
    deliveryId, status, isCurrent, createdAt, updatedAt } = candidate;
  const diff = candidateDiff.safeParse(candidate.diffSummary);
  const test = candidateTest.safeParse(candidate.testSummary);
  return { candidateId, sourceRunId, sourceFence, sourceRole, sourceAgent, sourceSessionId, repoId, baseCommit, headCommit, branchName,
    deliveryId, status, isCurrent, createdAt, updatedAt, repoMismatch: Boolean(binding && repoId !== binding.repoId),
    diffSummary: diff.success ? diff.data : null, testSummary: test.success ? test.data : null };
}

async function commitAcceptance(service: OrbytService, actor: Actor, command: Command) {
  const committed = await db.transaction(async tx => {
    const { task, binding, workflow, workspaceRoles, scope } = await acceptanceScope(tx, actor, true);
    if (task.status === "archived") throw new ExecutionError(409, "TASK_ARCHIVED");
    if (!acceptancePermission(workflow?.config, actor.userId, workspaceRoles, true).allowed)
      throw new WorkflowTransitionError(403, "APPROVAL_REQUIRED", { gate: acceptanceGate });
    const approved = command.kind === "approved";
    const destination = approved ? binding?.doneColumnId : binding?.readyColumnId;
    if (!binding || !binding.doneColumnId || !destination) throw new ExecutionError(409, "PROJECT_NOT_BOUND");
    if (await hasUnreleasedRuns(tx, task.id)) throw new ExecutionError(409, "ACTIVE_RUNS_EXIST");
    if (task.statusRevision !== command.input.expectedStatusRevision) throw new ExecutionError(409, "STALE_STATUS_REVISION");
    const candidate = await currentCandidate(tx, task, actor.workspaceId);
    if (!candidate?.isCurrent || candidate.candidateId !== command.input.candidateId) throw new ExecutionError(409, "STALE_CANDIDATE");
    if (!acceptable(command.kind, task, binding, candidate, workflow?.config)) throw new ExecutionError(409, "CANDIDATE_NOT_ACCEPTABLE");
    if (approved) {
      const blockingTaskIds = await blockingTaskIdsFor(tx, task.id);
      if (blockingTaskIds.length) throw new WorkflowTransitionError(409, "DEPENDENCY_BLOCKED", { blockingTaskIds });
    }
    const [column] = await tx.select({ slug: columns.slug }).from(columns)
      .where(and(eq(columns.id, destination), eq(columns.projectId, task.projectId))).for("key share");
    if (!column) throw new ExecutionError(409, "PROJECT_NOT_BOUND");
    const [owner] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actor.userId));
    const [delivery] = candidate.deliveryId ? await tx.select({ prNumber: deliveries.prNumber, prUrl: deliveries.prUrl })
      .from(deliveries).where(and(eq(deliveries.deliveryId, candidate.deliveryId), eq(deliveries.runId, candidate.sourceRunId))) : [];
    const [updatedTask] = await tx.update(tasks).set({ status: column.slug, columnId: destination }).where(eq(tasks.id, task.id)).returning();
    const [updatedCandidate] = await tx.update(candidates).set({ status: approved ? "accepted" : "human_rejected" })
      .where(eq(candidates.candidateId, candidate.candidateId)).returning();
    const note = command.kind === "rejected" ? command.input.reason : command.input.comment ?? null;
    const requested = command.kind === "rejected" && command.input.autoDispatchRework;
    const decisionId = randomUUID();
    const [decision] = await tx.insert(decisions).values({ ...scope, decisionId, candidateId: candidate.candidateId, decision: command.kind,
      actorUserId: actor.userId, actorName: owner?.name ?? null, comment: note, statusRevision: updatedTask!.statusRevision,
      fromColumnId: task.columnId, toColumnId: destination, triggeredRework: requested,
      prNumber: delivery?.prNumber ?? null, prUrl: delivery?.prUrl ?? null }).returning();
    const workflowState = await saveState(tx, scope, { currentCandidateId: candidate.candidateId,
      circuitBreakerTripped: false, circuitBreakerReason: null, waitingReason: requested ? humanReworkPending : null,
      pendingReworkContext: command.kind === "rejected" ? { source: "human_rejection", candidateId: candidate.candidateId,
        summary: command.input.reason, reason: command.input.reason, decisionId, rejectedBy: actor.userId, p0: [] } : null });
    const finalState = approved ? workflowState : (await tx.update(states).set({ humanRejectCount: sql`${states.humanRejectCount} + 1` })
      .where(eq(states.taskId, task.id)).returning())[0]!;
    await tx.insert(activityTable).values({ taskId: task.id, userId: actor.userId, type: "status_changed",
      eventData: { oldStatus: task.status, newStatus: column.slug, decisionId } });
    return { task: updatedTask!, candidate: updatedCandidate!, decision: decision!, workflowState: finalState, scope, binding, requested };
  });
  const { task, candidate, decision, scope, binding } = committed;
  service.bus.publishRuns(scope.workspaceId);
  try { await publishEvent("task.updated", { projectId: task.projectId, taskId: task.id, title: task.title, status: task.status, userId: actor.userId }); }
  catch { console.error("Orbyt acceptance task notification failed"); }
  const receipt = { decision, task: taskReceipt(task), candidate: candidateSummary(candidate, binding) };
  return { ...committed, receipt };
}

export async function approveAcceptance(service: OrbytService, actor: Actor, input: z.output<typeof approveAcceptanceSchema>) {
  const { candidate, decision, receipt } = await commitAcceptance(service, actor, { kind: "approved", input });
  await service.delivery.discardCandidate(candidate.candidateId);
  return { ...receipt, prMergeHint: { prNumber: decision.prNumber, prUrl: decision.prUrl, manualMergeRequired: true as const } };
}

export async function rejectAcceptance(service: OrbytService, actor: Actor, input: z.output<typeof rejectAcceptanceSchema>) {
  const committed = await commitAcceptance(service, actor, { kind: "rejected", input });
  const { task, candidate, decision, scope, binding, receipt } = committed;
  const reworkDispatch = committed.requested ? await service.workflow.dispatchHumanRework({ scope, task, binding, candidate,
    actorUserId: actor.userId, decisionId: decision.decisionId, resolveBase: () => resolveDispatchBase(service, binding) }) :
    { status: "skipped" as const, runId: null, waitingReason: null };
  const [currentState] = committed.requested ? await db.select().from(states)
    .where(and(eq(states.workspaceId, scope.workspaceId), eq(states.projectId, scope.projectId), eq(states.taskId, scope.taskId))) : [];
  const workflowState = currentState ?? committed.workflowState;
  return { ...receipt, workflowState, reworkDispatch };
}
