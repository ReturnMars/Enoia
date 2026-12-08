import { and, asc, eq, inArray, isNull, notInArray, type SQL } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { SchedulerError } from "@orbyt/runtime-scheduler";
import type db from "../database";
import { projectOrbytBindingsTable as bindings, projectWorkflowsTable as workflows, taskCandidatesTable as candidates,
  ticketRunsTable as runs } from "../database/orbyt-schema";
import { columnTable, projectTable, taskRelationTable, taskTable, workspaceTable, workspaceUserTable } from "../database/schema";
import { evaluateTaskTransition, requiresCompletedDependencies, workflowConfigSchema, type WorkflowActor, type WorkflowStage } from "@orbyt/workflow-engine";
import { splitRoles } from "../utils/split-roles";

export type OrbytTransaction = Parameters<
  Parameters<typeof db.transaction>[0]
>[0];

export class BlockedDependencyError extends SchedulerError {
  constructor(readonly blockingTaskIds: string[], readonly responseCode: "DEPENDENCY_BLOCKED" | "CONFLICT_BLOCKED_DEPENDENCY") {
    super("CONFLICT_BLOCKED_DEPENDENCY", "Blocking tasks are not complete");
  }
}

export async function assertDispatchDependencies(tx: OrbytTransaction, taskId: string, projectId: string, hasBinding: boolean) {
  const [row] = await tx.select({ config: workflows.config }).from(workflows).where(eq(workflows.projectId, projectId));
  if (row && !workflowConfigSchema.parse(row.config).enforceDependencyLock) return;
  const blockingTaskIds = await blockingTaskIdsFor(tx, taskId);
  if (blockingTaskIds.length) throw new BlockedDependencyError(blockingTaskIds, hasBinding ? "DEPENDENCY_BLOCKED" : "CONFLICT_BLOCKED_DEPENDENCY");
}

export async function blockingTaskIdsFor(tx: OrbytTransaction, taskId: string) {
  const dependencies = await tx
    .select({
      id: taskTable.id,
      columnId: taskTable.columnId,
      isFinal: columnTable.isFinal,
      doneColumnId: bindings.doneColumnId,
    })
    .from(taskRelationTable)
    .innerJoin(taskTable, eq(taskRelationTable.sourceTaskId, taskTable.id))
    .leftJoin(columnTable, eq(taskTable.columnId, columnTable.id))
    .leftJoin(bindings, eq(taskTable.projectId, bindings.projectId))
    .where(
      and(
        eq(taskRelationTable.targetTaskId, taskId),
        eq(taskRelationTable.relationType, "blocks"),
      ),
    )
    .orderBy(asc(taskTable.id));
  return [
    ...new Set(
      dependencies
        .filter(
          (dependency) =>
            dependency.doneColumnId !== null
              ? dependency.columnId !== dependency.doneColumnId
              : !dependency.isFinal,
        )
        .map((dependency) => dependency.id),
    ),
  ];
}

export async function assertTasksHaveNoUnreleasedRuns(
  tx: OrbytTransaction,
  taskIds: string[],
) {
  if (!taskIds.length) return;
  await assertNoUnreleasedRuns(tx, inArray(runs.taskId, taskIds));
}

export function assertProjectHasNoUnreleasedRuns(tx: OrbytTransaction, projectId: string) {
  return assertNoUnreleasedRuns(tx, eq(runs.projectId, projectId));
}

async function assertNoUnreleasedRuns(tx: OrbytTransaction, scope: SQL) {
  const [run] = await tx.select({ runId: runs.runId }).from(runs)
    .where(and(scope, isNull(runs.releasedAt)))
    .limit(1);
  if (run) throw new HTTPException(409, {
    message: "Cannot delete or move tasks with active or unreleased runtime executions",
  });
}

export const workflowColumns = {
  backlog: bindings.backlogColumnId, ready: bindings.readyColumnId, in_progress: bindings.inProgressColumnId,
  in_review: bindings.inReviewColumnId, human_acceptance: bindings.humanAcceptanceColumnId, done: bindings.doneColumnId,
  blocked: bindings.blockedColumnId,
};

export class WorkflowTransitionError extends HTTPException {
  constructor(status: 403 | 409, readonly code: string, readonly details: { blockingTaskIds?: readonly string[]; gate?: string } = {}) {
    const message = code === "DEPENDENCY_BLOCKED" || code === "CONFLICT_BLOCKED_DEPENDENCY" ? "Blocking tasks are not complete"
      : code === "APPROVAL_REQUIRED" ? "Human workflow approval is required"
      : code === "ACCEPTANCE_COMMAND_REQUIRED" ? "Use the dedicated candidate acceptance command" : "Workflow scope is archived";
    super(status, { message, res: Response.json({ error: code, code, message, ...details }, { status }) });
  }
}

export async function workflowAllowsAutomation(tx: OrbytTransaction, input: Omit<Parameters<typeof assertWorkflowTransition>[1], "actor">,
  kind: "runtime" | "integration") {
  try { await assertWorkflowTransition(tx, { ...input, actor: { kind } }); }
  catch (error) {
    if (error instanceof WorkflowTransitionError) return false;
    throw error;
  }
  return true;
}

export async function importedIntegrationStatus(tx: OrbytTransaction, projectId: string, status: string,
  task?: { id: string; columnId: string | null }) {
  const [binding] = await tx.select({ projectId: bindings.projectId }).from(bindings)
    .where(eq(bindings.projectId, projectId)).for("share");
  if (!binding) return { status };
  const [column] = await tx.select({ id: columnTable.id }).from(columnTable)
    .where(and(eq(columnTable.projectId, projectId), eq(columnTable.slug, status))).for("key share");
  if (!column && status !== "planned" && status !== "archived") return null;
  const columnId = column?.id ?? null;
  return await workflowAllowsAutomation(tx, { taskId: task?.id, projectId, fromColumnId: task?.columnId ?? null,
    toColumnId: columnId, toStatus: status }, "integration") ? { status, columnId } : null;
}

function stageFor(mapping: Record<WorkflowStage, string | null>, columnId: string | null): WorkflowStage | null {
  return columnId === null ? null : (Object.keys(mapping) as WorkflowStage[]).find(stage => mapping[stage] === columnId) ?? null;
}

export async function assertWorkflowTransition(tx: OrbytTransaction, input: {
  taskId?: string;
  projectId: string;
  fromColumnId: string | null;
  toColumnId: string | null;
  toStatus?: string;
  actor: WorkflowActor;
}) {
  const { projectId, taskId, fromColumnId, toColumnId, toStatus, actor: requestedActor } = input;
  if (fromColumnId === toColumnId && (fromColumnId === null || toStatus !== "archived")) return;
  const [binding] = await tx.select({ columns: workflowColumns, workspaceId: bindings.workspaceId })
    .from(bindings).where(eq(bindings.projectId, projectId)).for("share");
  if (!binding) return;
  const [row] = await tx.select({ config: workflows.config, projectArchived: projectTable.archivedAt, workspaceArchived: workspaceTable.archivedAt })
    .from(projectTable).innerJoin(workspaceTable, eq(workspaceTable.id, projectTable.workspaceId))
    .leftJoin(workflows, eq(workflows.projectId, projectTable.id)).where(eq(projectTable.id, projectId));
  if (!row) throw new HTTPException(404, { message: "Project not found" });
  if (row.projectArchived || row.workspaceArchived) throw new WorkflowTransitionError(403, row.projectArchived ? "PROJECT_ARCHIVED" : "WORKSPACE_ARCHIVED");
  const from = stageFor(binding.columns, fromColumnId);
  const to = toStatus === "archived" ? null : stageFor(binding.columns, toColumnId);
  const hasBacklogColumn = binding.columns.backlog != null;
  const dependencyLocked = requiresCompletedDependencies(to, hasBacklogColumn);
  const approvalGate = { gate: "human_acceptance_to_done" };
  if (to === "done" && requestedActor.kind !== "human") throw new WorkflowTransitionError(403, "APPROVAL_REQUIRED", approvalGate);
  const reviewExit = from === "in_review" && to !== "in_review" && !(to === "human_acceptance" && requestedActor.kind === "human");
  if (taskId && requestedActor.kind !== "runtime" && (to === "done" || (from === "human_acceptance" && to !== from) || reviewExit)) {
    const [candidate] = await tx.select({ id: candidates.candidateId }).from(candidates)
      .where(and(eq(candidates.taskId, taskId), eq(candidates.isCurrent, true),
        notInArray(candidates.status, ["accepted", "human_rejected", "superseded"]))).limit(1);
    if (candidate) {
      if (requestedActor.kind !== "human") throw new WorkflowTransitionError(403, "APPROVAL_REQUIRED", approvalGate);
      throw new WorkflowTransitionError(409, "ACCEPTANCE_COMMAND_REQUIRED");
    }
  }
  if (!row.config) {
    if (taskId && dependencyLocked) {
      const blockingTaskIds = await blockingTaskIdsFor(tx, taskId);
      if (blockingTaskIds.length) throw new WorkflowTransitionError(409, "CONFLICT_BLOCKED_DEPENDENCY", { blockingTaskIds });
    }
    return;
  }
  const config = workflowConfigSchema.parse(row.config);
  let { actor } = input;
  if (actor.kind === "human" && config.approvalGates.length) {
    const [member] = await tx.select({ role: workspaceUserTable.role }).from(workspaceUserTable)
      .where(and(eq(workspaceUserTable.workspaceId, binding.workspaceId), eq(workspaceUserTable.userId, actor.userId))).for("share");
    actor = member ? { ...actor, workspaceRoles: splitRoles(member.role) } : { kind: "ai_mcp" };
  }
  const transition = { config, from, to, actor, hasBacklogColumn };
  const decision = evaluateTaskTransition({ ...transition, blockingTaskIds: [] });
  if (!decision.allowed) throw new WorkflowTransitionError(403, decision.code, "gate" in decision ? { gate: decision.gate } : {});
  if (taskId && config.enforceDependencyLock && dependencyLocked) {
    const locked = evaluateTaskTransition({ ...transition, blockingTaskIds: await blockingTaskIdsFor(tx, taskId) });
    if (!locked.allowed && "blockingTaskIds" in locked) throw new WorkflowTransitionError(409, locked.code, { blockingTaskIds: locked.blockingTaskIds });
  }
}
