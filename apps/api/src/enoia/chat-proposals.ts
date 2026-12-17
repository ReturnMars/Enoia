import { verifiedWorkflowApproval, type ActorChain } from "./v2-actor-chain";
import { assertLegacyWriterAllowedTx } from "./v2-project-writer";
import {
  computeTargetFingerprint,
  parseChatToolCall,
  isProposalAction,
  type ChatScope,
  type ProposalAction,
  type ProposalCreator,
  type TaskFingerprintTarget,
} from "./chat-core";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { SchedulerError } from "@enoia/runtime-scheduler";
import { z } from "zod";
import { roleSchema, roleToolConstraints, workflowProposalSchema } from "@enoia/workflow-engine";
import db from "../database";
import {
  chatProposalsTable as proposals,
  chatSessionsTable as sessions,
  type ChatProposal,
} from "../database/enoia-schema";
import {
  columnTable as columns,
  projectTable as projects,
  taskRelationTable as relations,
  taskTable as tasks,
  workspaceTable as workspaces,
} from "../database/schema";
import { lockTaskRelationGraph } from "../task-relation/controllers/create-task-relation";
import {
  assertChatProject,
  assertChatScope,
  assertChatTaskPermission,
  assertChatWorkspace,
  chatReadAllowed,
  badRequest,
  ChatRouteError,
  forbidden,
  notFound,
  scopeOf,
  visibleProjects,
  type ChatActor,
  type ChatReader,
} from "./chat-access";
import {
  createProposedTasks,
  projectBinding,
  queueRunTx,
  readDispatchNode,
  transitionProposedTask,
  validateProposedTransition,
  type Task,
} from "./commands";
import { resolveDispatchBase } from "./run-dispatch";
import { GitAdapterError } from "@enoia/git-adapter";
import type { EnoiaTransaction } from "./guards";
import { defaultStagingColumnId } from "@enoia/workflow-engine";
import type { EnoiaService } from "./service";
import { authorizeWorkflowScope, projectWorkflowFingerprint, saveProjectWorkflow, saveRoleTemplate } from "./workflow-settings";

export const chatId = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => value.trim() === value && !value.includes("\u0000"));
export const chatScopeInput = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("global") }),
  z.strictObject({ kind: z.literal("project"), projectId: chatId }),
  z.strictObject({
    kind: z.literal("task"),
    projectId: chatId,
    taskId: chatId,
  }),
]);
const payloadEnvelope = z.object({
  action: z.object({ name: z.string(), args: z.unknown() }),
  scope: chatScopeInput,
  projectId: chatId,
  callId: chatId,
});
const fingerprintValue = z.string().regex(/^[\da-f]{64}$/);
const proposalProjectId = sql<string>`${proposals.payload}->>'projectId'`;
const nonblank = z
  .string()
  .trim()
  .min(1)
  .max(250)
  .refine((value) => !value.includes("\u0000"));
const description = z
  .string()
  .max(12_000)
  .refine((value) => !value.includes("\u0000"));
const proposalInputs = z.discriminatedUnion("name", [
  z.strictObject({ name: z.literal("propose_update_workflow"), args: workflowProposalSchema }),
  z.strictObject({
    name: z.literal("propose_create_tasks"),
    args: z.strictObject({
      projectId: chatId,
      tasks: z
        .array(
          z.strictObject({
            tempId: chatId,
            title: nonblank,
            description: description.optional(),
            status: chatId.optional(),
            columnId: chatId.optional(),
            priority: chatId.optional(),
            assigneeEmail: z.email().max(255).optional(),
            dependsOnTaskIds: z.array(chatId).max(20).optional(),
            dependsOnTempIds: z.array(chatId).max(20).optional(),
            relationType: z.enum(["blocks", "subtask"]).optional(),
          }),
        )
        .min(1)
        .max(20),
    }),
  }),
  z.strictObject({
    name: z.literal("propose_transition_task"),
    args: z.strictObject({
      taskId: chatId,
      title: nonblank.optional(),
      description: description.optional(),
      priority: chatId.optional(),
      targetStatus: chatId.optional(),
      targetColumnId: chatId.optional(),
    }),
  }),
  z.strictObject({
    name: z.literal("propose_dispatch_run"),
    args: z.strictObject({
      taskId: chatId,
      nodeId: chatId,
      agent: chatId.optional(),
      role: z.enum(["architect", "developer", "reviewer", "qa"]),
      timeoutSec: z.number().int().min(1).max(86_400).optional(),
    }),
  }),
]);

function payloadOf(row: ChatProposal) {
  const envelope = payloadEnvelope.parse(row.payload);
  const action = parseChatToolCall(
    envelope.action.name,
    JSON.stringify(envelope.action.args),
  );
  if (!isProposalAction(action))
    throw new Error("Stored action is not a proposal");
  return { ...envelope, action };
}

export function proposalSummary(row: ChatProposal) {
  const { action, callId, projectId } = payloadOf(row);
  return {
    ...row,
    payload: action,
    callId,
    projectId,
    targetFingerprint: fingerprintValue.parse(row.targetFingerprint),
  };
}

export async function readSession(
  actor: ChatActor,
  sessionId: string,
  database: ChatReader = db,
  lock = false,
) {
  const query = database
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.sessionId, sessionId),
        eq(sessions.workspaceId, actor.workspaceId),
      ),
    );
  const [row] = await (lock ? query.for("update") : query);
  if (!row) throw notFound();
  if (row.createdBy !== actor.userId) throw forbidden();
  await assertChatScope(actor, scopeOf(row), database);
  return row;
}

async function taskTarget(
  database: ChatReader,
  actor: ChatActor,
  taskId: string,
  lock: boolean,
) {
  if (lock) {
    const [project] = await database
      .select({ id: projects.id })
      .from(projects)
      .innerJoin(tasks, eq(tasks.projectId, projects.id))
      .where(
        and(eq(tasks.id, taskId), eq(projects.workspaceId, actor.workspaceId)),
      )
      .for("share", { of: projects });
    if (!project) throw notFound();
    await assertChatProject(actor, project.id, database);
    const [task] = await database
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.projectId, project.id)))
      .for("no key update");
    if (!task) throw notFound();
    return task;
  }
  const query = database
    .select({ task: tasks, project: projects })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(
      and(eq(tasks.id, taskId), eq(projects.workspaceId, actor.workspaceId)),
    );
  const [row] = await query;
  if (!row) throw notFound();
  await assertChatProject(actor, row.project.id, database);
  return row.task;
}

async function taskFingerprint(
  database: ChatReader,
  task: Task,
  lock: boolean,
): Promise<TaskFingerprintTarget> {
  const query = database
    .select()
    .from(relations)
    .where(
      or(
        eq(relations.sourceTaskId, task.id),
        eq(relations.targetTaskId, task.id),
      ),
    )
    .orderBy(relations.id);
  return {
    kind: "task",
    projectId: task.projectId,
    task,
    relations: await (lock ? query.for("share") : query),
    binding: await projectBinding(database, task.projectId, lock),
  };
}

async function buildTarget(
  database: ChatReader,
  actor: ChatActor,
  scope: ChatScope,
  action: ProposalAction,
  lock: boolean,
) {
  if (action.name === "propose_update_workflow") {
    const { projectId } = action.args;
    if (scope.kind !== "global" && scope.projectId !== projectId) throw forbidden();
    return { projectId, task: null, fingerprint: await projectWorkflowFingerprint(database, { workspaceId: actor.workspaceId, projectId }) };
  }
  const task =
    action.name === "propose_create_tasks"
      ? null
      : await taskTarget(database, actor, action.args.taskId, lock);
  if (action.name !== "propose_create_tasks" && !task) throw notFound();
  const projectId =
    action.name === "propose_create_tasks"
      ? action.args.projectId
      : task!.projectId;
  if (scope.kind !== "global" && scope.projectId !== projectId)
    throw forbidden();
  if (scope.kind === "task" && task && task.id !== scope.taskId)
    throw forbidden();
  await assertChatProject(actor, projectId, database);
  const columnsQuery = database
    .select()
    .from(columns)
    .where(eq(columns.projectId, projectId))
    .orderBy(columns.id);
  if (action.name === "propose_create_tasks") {
    const project = database
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), visibleProjects(actor)));
    const [row] = await (lock ? project.for("no key update") : project);
    if (!row) throw notFound();
    const dependencies = [
      ...new Set([
        ...action.args.tasks.flatMap((entry) => entry.dependsOnTaskIds ?? []),
        ...(scope.kind === "task" ? [scope.taskId] : []),
      ]),
    ].sort();
    const dependencyTasks = [];
    for (const id of dependencies)
      dependencyTasks.push(
        await taskFingerprint(
          database,
          await taskTarget(database, actor, id, lock),
          lock,
        ),
      );
    const rows = await (lock ? columnsQuery.for("share") : columnsQuery);
    if (
      !lock && action.args.tasks.some(
        ({ columnId }) =>
          columnId && !rows.some((column) => column.id === columnId),
      )
    )
      throw badRequest();
    const binding = await projectBinding(database, projectId, lock);
    return {
      projectId,
      task: null,
      defaultColumnId: defaultStagingColumnId(binding) ?? rows.find(({ slug }) => slug === "to-do")?.id,
      fingerprint: computeTargetFingerprint({
        kind: "project",
        projectId,
        columns: rows,
        binding,
        dependencyTasks,
      }),
    };
  }
  const target = await taskFingerprint(database, task!, lock);
  const fingerprint = computeTargetFingerprint(
    action.name === "propose_transition_task"
      ? {
          ...target,
          columns: await (lock ? columnsQuery.for("share") : columnsQuery),
        }
      : target,
  );
  return { projectId, task, fingerprint };
}

async function assertProposalPermission(
  actor: ChatActor,
  scope: ChatScope,
  action: ProposalAction,
  tx: EnoiaTransaction,
) {
  if (action.name === "propose_update_workflow") {
    await authorizeWorkflowScope(actor, action.args.projectId, tx, tx);
  } else if (action.name === "propose_create_tasks") {
    await assertChatTaskPermission(actor, "create", tx);
    if (
      scope.kind === "task" ||
      action.args.tasks.some(
        ({ dependsOnTaskIds, dependsOnTempIds }) =>
          dependsOnTaskIds?.length || dependsOnTempIds?.length,
      )
    )
      await assertChatTaskPermission(actor, "update", tx);
  } else {
    await assertChatTaskPermission(actor, "update", tx);
  }
}

function validAction(action: ProposalAction) {
  const result = proposalInputs.safeParse(action);
  if (!result.success) throw badRequest();
  if (result.data.name === "propose_create_tasks") {
    const { tasks: requested } = result.data.args;
    const ids = new Set(requested.map(({ tempId }) => tempId));
    if (
      ids.size !== requested.length ||
      requested.some(({ dependsOnTempIds, tempId }) =>
        dependsOnTempIds?.some((id) => id === tempId || !ids.has(id)),
      )
    )
      throw badRequest();
  }
  return result.data;
}

async function applyWorkflowProposal(tx: EnoiaTransaction, actor: ChatActor, args: z.output<typeof workflowProposalSchema>) {
  const workflow = args.workflow && await saveProjectWorkflow(tx, actor, args.projectId, args.workflow);
  const revisions = [];
  for (const role of roleSchema.options) {
    const input = args.roleTemplates?.[role];
    if (!input) continue;
    const { revisionId, version } = await saveRoleTemplate(tx, actor, args.projectId, role, input);
    revisions.push({ role, revisionId, version });
  }
  return { receipt: { type: "update_workflow" as const, projectId: args.projectId, workflowVersion: workflow?.version ?? null,
    roleTemplateRevisions: revisions }, afterCommit: undefined };
}

export const chatProposalCreator: ProposalCreator = {
  async createPending(action, context) {
    context.signal?.throwIfAborted();
    const normalized = validAction(action);
    return db.transaction(async (tx) => {
      const session = await readSession(context, context.sessionId, tx, true);
      const scope = scopeOf(session);
      await assertProposalPermission(context, scope, normalized, tx);
      const target = await buildTarget(tx, context, scope, normalized, false);
      await assertLegacyWriterAllowedTx(tx, context.workspaceId, target.projectId);
      if (normalized.name === "propose_transition_task")
        await validateProposedTransition(tx, target.task!, normalized.args);
      if (normalized.name === "propose_dispatch_run")
        await readDispatchNode(tx, context, normalized.args.nodeId);
      const defaultColumnId = "defaultColumnId" in target ? target.defaultColumnId : undefined;
      const resolvedAction = normalized.name === "propose_create_tasks" && defaultColumnId !== undefined
        ? { ...normalized, args: { ...normalized.args, tasks: normalized.args.tasks.map(task =>
          task.columnId === undefined && task.status === undefined ? { ...task, columnId: defaultColumnId } : task) } }
        : normalized;
      const expiresAt = new Date(Date.now() + 15 * 60_000);
      const [proposal] = await tx
        .insert(proposals)
        .values({
          workspaceId: context.workspaceId,
          createdBy: context.userId,
          sessionId: session.sessionId,
          messageId: context.messageId,
          expiresAt,
          targetFingerprint: target.fingerprint,
          payload: {
            action: resolvedAction,
            scope,
            projectId: target.projectId,
            callId: chatId.parse(context.callId),
          },
        })
        .returning({ proposalId: proposals.proposalId });
      return {
        proposalId: proposal!.proposalId,
        status: "pending",
        expiresAt: expiresAt.toISOString(),
        targetFingerprint: target.fingerprint,
        resolvedAction,
      };
    });
  },
};

async function ownedProposal(
  actor: ChatActor,
  id: string,
  database: ChatReader,
  lock: boolean,
) {
  const query = database
    .select()
    .from(proposals)
    .where(
      and(
        eq(proposals.workspaceId, actor.workspaceId),
        eq(proposals.proposalId, id),
      ),
    );
  const [row] = await (lock ? query.for("update") : query);
  if (!row) throw notFound();
  if (row.createdBy !== actor.userId) throw forbidden();
  return row;
}

export async function getProposal(actor: ChatActor, id: string) {
  const row = await ownedProposal(actor, id, db, false);
  const proposal = proposalSummary(row);
  const { role } = await assertChatWorkspace(actor);
  await assertChatProject(actor, proposal.projectId);
  if (!(await chatReadAllowed(actor, role, proposal.payload.name !== "propose_update_workflow")))
    throw forbidden();
  return proposal;
}

export async function listProposals(actor: ChatActor, messageIds?: string[]) {
  if (messageIds?.length === 0) return [];
  const {role} = await assertChatWorkspace(actor);
  const projectRead = await chatReadAllowed(actor,role,false), taskRead = await chatReadAllowed(actor,role,true);
  const allowedIds = db
    .select({ id: projects.id })
    .from(projects)
    .where(visibleProjects(actor));
  return (
    await db
      .select()
      .from(proposals)
      .where(
        and(
          eq(proposals.workspaceId, actor.workspaceId),
          eq(proposals.createdBy, actor.userId),
          inArray(proposalProjectId, allowedIds),
          messageIds ? inArray(proposals.messageId, messageIds) : undefined,
        ),
      )
      .orderBy(desc(proposals.createdAt), desc(proposals.proposalId))
      .limit(messageIds ? 1000 : 100)
  ).map(proposalSummary).filter(p => p.payload.name === "propose_update_workflow" ? projectRead : taskRead);
}

function stale() {
  return new ChatRouteError(
    409,
    "PROPOSAL_STALE",
    "The proposal target changed. Create a new proposal.",
  );
}
function expired() {
  return new ChatRouteError(
    410,
    "PROPOSAL_EXPIRED",
    "The proposal has expired.",
  );
}
function notPending() {
  return new ChatRouteError(
    409,
    "PROPOSAL_NOT_PENDING",
    "The proposal is not pending.",
  );
}

async function lockWorkspace(tx: EnoiaTransaction, actor: ChatActor) {
  await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, actor.workspaceId))
    .for("share");
  await assertChatWorkspace(actor, tx);
}

async function setStatus(
  tx: EnoiaTransaction,
  id: string,
  status: ChatProposal["status"],
) {
  const [row] = await tx
    .update(proposals)
    .set({ status })
    .where(eq(proposals.proposalId, id))
    .returning();
  return row!;
}

async function prepareDispatchRevision(service: EnoiaService, actor: ChatActor, row: ChatProposal) {
  if (row.status !== "pending" || row.expiresAt.getTime() <= Date.now())
    return null;
  const { action, projectId } = payloadOf(row);
  if (action.name !== "propose_dispatch_run") return null;
  await assertChatTaskPermission(actor, "update", db);
  await assertChatProject(actor, projectId);
  const binding = await projectBinding(db, projectId, false);
  if (!binding) return null;
  const { repoId, repoUrl, baseBranch, updatedAt } = binding;
  const revision = roleToolConstraints(action.args.role).readOnly ? { baseCommit: undefined } : await resolveDispatchBase(service, binding).then(
    (baseCommit) => ({ baseCommit }),
    (error: unknown) => ({ error }),
  );
  return { repoId, repoUrl, baseBranch, updatedAt, revision };
}


export async function confirmProposal(
  service: EnoiaService,
  actor: ChatActor,
  id: string,
  approval: ActorChain,
) {
  verifiedWorkflowApproval(approval, actor.userId);
  const observed = await ownedProposal(actor, id, db, false);
  if (observed.status === "pending" && observed.expiresAt.getTime() > Date.now()) {
    const { projectId } = payloadOf(observed);
    await assertChatProject(actor, projectId);
    await db.transaction(tx => assertLegacyWriterAllowedTx(tx, actor.workspaceId, projectId));
  }
  const preparation = await prepareDispatchRevision(service, actor, observed);
  const result = await db.transaction(async (tx) => {
    await lockWorkspace(tx, actor);
    const row = await ownedProposal(actor, id, tx, true);
    const { action, scope, projectId } = payloadOf(row);
    const status =
      action.name === "propose_dispatch_run" ? (202 as const) : (200 as const);
    if (action.name === "propose_update_workflow") await assertProposalPermission(actor, scope, action, tx);
    if (row.status !== "pending" || row.expiresAt.getTime() <= Date.now()) {
      await assertChatProject(actor, projectId, tx);
    }
    if (row.status === "cancelled") return { error: notPending() };
    if (row.status === "conflict") return { error: stale() };
    if (
      row.status === "expired" ||
      (row.status === "pending" && row.expiresAt.getTime() <= Date.now())
    ) {
      if (row.status !== "expired") await setStatus(tx, id, "expired");
      return { error: expired() };
    }
    if (row.status === "executed")
      return {
        body: { proposal: proposalSummary(row), receipt: row.receipt },
        status,
      };
    if (action.name !== "propose_update_workflow") await assertProposalPermission(actor, scope, action, tx);
    await assertChatProject(actor, projectId, tx);
    await assertLegacyWriterAllowedTx(tx, actor.workspaceId, projectId);
    if (action.name === "propose_create_tasks")
      await lockTaskRelationGraph(tx, actor.workspaceId);
    const node =
      action.name === "propose_dispatch_run"
        ? await readDispatchNode(tx, actor, action.args.nodeId, true)
        : null;
    let target: Awaited<ReturnType<typeof buildTarget>>;
    try {
      await assertChatScope(actor, scope, tx);
      target = await buildTarget(tx, actor, scope, action, true);
    } catch (error) {
      if (
        !(error instanceof ChatRouteError) ||
        ![400, 404].includes(error.status)
      )
        throw error;
      await setStatus(tx, id, "conflict");
      return { error: stale() };
    }
    if (
      target.projectId !== projectId ||
      target.fingerprint !== row.targetFingerprint
    ) {
      await setStatus(tx, id, "conflict");
      return { error: stale() };
    }
    if (row.expiresAt.getTime() <= Date.now()) {
      await setStatus(tx, id, "expired");
      return { error: expired() };
    }
    let dispatch;
    if (action.name === "propose_dispatch_run") {
      const binding = await projectBinding(tx, projectId, true);
      if (!binding)
        throw new SchedulerError(
          "INVALID_STATE",
          "Project repository binding required",
        );
      if (
        preparation?.repoId !== binding.repoId ||
        preparation.baseBranch !== binding.baseBranch || preparation.repoUrl !== binding.repoUrl ||
        preparation.updatedAt.getTime() !== binding.updatedAt.getTime()
      ) {
        await setStatus(tx, id, "conflict");
        return { error: stale() };
      }
      if ("error" in preparation.revision) {
        const error = preparation.revision.error;
        if (error instanceof GitAdapterError) {
          const status = error.code === "GIT_KEY_UNAVAILABLE" ? 503 : error.code === "GIT_ACCESS_DENIED" ? 403 : 502;
          throw new ChatRouteError(status, error.code, error.message);
        }
        throw error;
      }
      dispatch = { binding, baseCommit: preparation.revision.baseCommit };
    }
    const command =
      action.name === "propose_create_tasks"
        ? await createProposedTasks(
            tx,
            actor,
            action.args,
            approval,
            scope.kind === "task" ? scope.taskId : undefined,
          )
        : action.name === "propose_transition_task"
          ? await transitionProposedTask(tx, actor, target.task!, action.args, approval)
          : action.name === "propose_update_workflow"
            ? await applyWorkflowProposal(tx, actor, action.args)
            : await queueRunTx(
              service,
              tx,
              actor,
              id,
              target.task!,
              node!,
              dispatch!.binding,
              dispatch!.baseCommit,
              action.args,
            );
    const [executed] = await tx
      .update(proposals)
      .set({
        status: "executed",
        receipt: command.receipt,
        executedAt: new Date(),
      })
      .where(eq(proposals.proposalId, id))
      .returning();
    return {
      body: {
        proposal: proposalSummary(executed!),
        receipt: executed!.receipt,
      },
      status,
      afterCommit: command.afterCommit,
    };
  });
  if (result.error) throw result.error;
  if (result.afterCommit)
    void result.afterCommit().catch(() => {
      console.error("Chat proposal post-commit notification failed");
    });
  return result;
}

export async function cancelProposal(actor: ChatActor, id: string) {
  const result = await db.transaction(async (tx) => {
    await lockWorkspace(tx, actor);
    const row = await ownedProposal(actor, id, tx, true);
    const { projectId } = payloadOf(row);
    await assertChatProject(actor, projectId, tx);
    if (
      row.status === "expired" ||
      (row.status === "pending" && row.expiresAt.getTime() <= Date.now())
    ) {
      if (row.status !== "expired") await setStatus(tx, id, "expired");
      return { error: expired() };
    }
    if (row.status === "conflict") return { error: stale() };
    if (row.status === "executed") return { error: notPending() };
    return {
      proposal: proposalSummary(
        row.status === "cancelled" ? row : await setStatus(tx, id, "cancelled"),
      ),
    };
  });
  if (result.error) throw result.error;
  return { proposal: result.proposal };
}
