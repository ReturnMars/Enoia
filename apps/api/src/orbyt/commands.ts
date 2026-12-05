import type { ProposalAction } from "./chat-core";
import { runSnapshotSchema } from "@orbyt/protocol";
import { SchedulerError } from "@orbyt/runtime-scheduler";
import { and, eq } from "drizzle-orm";
import {
  projectOrbytBindingsTable as bindings,
  runtimeNodesTable as nodes,
  type ProjectOrbytBinding,
  type RuntimeNode,
} from "../database/orbyt-schema";
import {
  columnTable as columns,
  taskTable as tasks,
  userTable as users,
  workspaceUserTable as members,
} from "../database/schema";
import { publishEvent } from "../events";
import {
  createTaskTx,
  publishCreatedTask,
} from "../task/controllers/create-task";
import {
  createTaskRelationTx,
  publishCreatedRelation,
} from "../task-relation/controllers/create-task-relation";
import {
  resolveTaskStatusColumn,
  transitionTaskTx,
} from "../task/controllers/resolve-task-status-column";
import {
  publishTaskMutation,
  recordTaskMutation,
} from "../task/controllers/task-mutation-effects";
import { assertValidPriority } from "../task/validate-task-fields";
import {
  badRequest,
  forbidden,
  notFound,
  type ChatActor,
  type ChatReader,
} from "./chat-access";
import { safeSummary } from "./chat-repository";
import {
  assertTasksHaveNoUnreleasedRuns,
  assertTaskTransitionAllowedByOrbytBinding,
  type OrbytTransaction,
} from "./guards";
import type { OrbytService } from "./service";

export type Task = typeof tasks.$inferSelect;
type TransitionArgs = Extract<
  ProposalAction,
  { name: "propose_transition_task" }
>["args"];
export { createTaskTx, createTaskRelationTx, transitionTaskTx };
const queuedSnapshot = runSnapshotSchema.omit({ fence: true });

export async function readDispatchNode(
  database: ChatReader,
  actor: ChatActor,
  nodeId: string,
  lock = false,
) {
  const query = database
    .select()
    .from(nodes)
    .where(
      and(eq(nodes.nodeId, nodeId), eq(nodes.workspaceId, actor.workspaceId)),
    );
  const [node] = await (lock ? query.for("update") : query);
  if (!node) throw notFound();
  if (node.visibility === "personal" && node.ownerUserId !== actor.userId)
    throw forbidden();
  return node;
}

async function statusFor(
  database: ChatReader,
  projectId: string,
  columnId?: string,
  status?: string,
) {
  if (!columnId) return status;
  const [column] = await database
    .select({ slug: columns.slug })
    .from(columns)
    .where(and(eq(columns.id, columnId), eq(columns.projectId, projectId)))
    .for("share");
  if (!column || (status !== undefined && status !== column.slug))
    throw badRequest();
  return column.slug;
}

export async function createProposedTasks(
  tx: OrbytTransaction,
  actor: ChatActor,
  args: Extract<ProposalAction, { name: "propose_create_tasks" }>["args"],
  parentTaskId?: string,
) {
  const created = new Map<string, Awaited<ReturnType<typeof createTaskTx>>>();
  const edges: Awaited<ReturnType<typeof createTaskRelationTx>>[] = [];
  for (const task of args.tasks) {
    const status =
      (await statusFor(tx, args.projectId, task.columnId, task.status)) ??
      "to-do";
    if (task.priority !== undefined) assertValidPriority(task.priority);
    const assignee =
      task.assigneeEmail === undefined
        ? undefined
        : (
            await tx
              .select({ id: users.id })
              .from(users)
              .innerJoin(
                members,
                and(
                  eq(members.userId, users.id),
                  eq(members.workspaceId, actor.workspaceId),
                ),
              )
              .where(eq(users.email, task.assigneeEmail.toLowerCase()))
          )[0];
    if (task.assigneeEmail !== undefined && !assignee) throw badRequest();
    created.set(
      task.tempId,
      await createTaskTx(tx, {
        projectId: args.projectId,
        currentUserId: actor.userId,
        userId: assignee?.id,
        title: task.title.trim(),
        status,
        description: task.description,
        priority: task.priority,
      }),
    );
  }
  for (const task of args.tasks) {
    const targetTaskId = created.get(task.tempId)!.createdTask.id;
    if (
      parentTaskId &&
      !(
        task.relationType === "subtask" &&
        task.dependsOnTaskIds?.includes(parentTaskId)
      )
    )
      edges.push(
        await createTaskRelationTx(tx, {
          ...actor,
          sourceTaskId: parentTaskId,
          targetTaskId,
          relationType: "subtask",
        }),
      );
    for (const sourceTaskId of [
      ...(task.dependsOnTaskIds ?? []),
      ...(task.dependsOnTempIds ?? []).map(
        (tempId) => created.get(tempId)!.createdTask.id,
      ),
    ]) {
      edges.push(
        await createTaskRelationTx(tx, {
          ...actor,
          sourceTaskId,
          targetTaskId,
          relationType: task.relationType ?? "blocks",
        }),
      );
    }
  }
  for (const { createdTask } of created.values())
    await assertTaskTransitionAllowedByOrbytBinding(
      tx,
      createdTask.id,
      args.projectId,
      createdTask.columnId,
    );
  return {
    receipt: {
      type: "create_tasks" as const,
      taskIds: [...created.values()].map(({ createdTask }) => createdTask.id),
      relationIds: edges.map(({ relation }) => relation.id),
    },
    afterCommit: async () => {
      for (const task of created.values())
        await publishCreatedTask(task, actor.userId);
      for (const edge of edges)
        await publishCreatedRelation(edge, actor.userId);
    },
  };
}

async function proposedTransitionChanges(
  tx: OrbytTransaction,
  before: Task,
  args: TransitionArgs,
) {
  if (args.priority !== undefined) assertValidPriority(args.priority);
  return {
    status: await statusFor(
      tx,
      before.projectId,
      args.targetColumnId,
      args.targetStatus,
    ),
    title: args.title?.trim(),
    description: args.description,
    priority: args.priority,
  };
}

export async function validateProposedTransition(
  tx: OrbytTransaction,
  before: Task,
  args: TransitionArgs,
) {
  const { status } = await proposedTransitionChanges(tx, before, args);
  if (status !== undefined)
    await resolveTaskStatusColumn(tx, before.projectId, status);
}

export async function transitionProposedTask(
  tx: OrbytTransaction,
  actor: ChatActor,
  before: Task,
  args: TransitionArgs,
) {
  const changes = await proposedTransitionChanges(tx, before, args);
  if (
    changes.status !== undefined &&
    (changes.status !== before.status ||
      (await resolveTaskStatusColumn(tx, before.projectId, changes.status)) !==
        before.columnId)
  ) {
    await assertTasksHaveNoUnreleasedRuns(tx, [before.id]);
  }
  const after = await transitionTaskTx(tx, before, changes);
  await recordTaskMutation(tx, before, changes, actor.userId);
  return {
    receipt: {
      type: "transition_task" as const,
      taskId: after.id,
      status: after.status,
      columnId: after.columnId,
      statusRevision: after.statusRevision,
    },
    afterCommit: async () => {
      await publishTaskMutation(before, after, actor.userId, {
        workspaceId: actor.workspaceId,
      });
      await publishEvent("task.updated", {
        taskId: after.id,
        projectId: after.projectId,
        title: after.title,
        status: after.status,
        userId: actor.userId,
      });
    },
  };
}

export async function queueRunTx(
  service: OrbytService,
  tx: OrbytTransaction,
  actor: ChatActor,
  runId: string,
  task: Task,
  node: RuntimeNode,
  binding: ProjectOrbytBinding,
  baseCommit: string,
  args: Extract<ProposalAction, { name: "propose_dispatch_run" }>["args"],
) {
  if (node.status !== "online")
    throw new SchedulerError(
      node.status === "revoked"
        ? "NODE_REVOKED"
        : node.status === "draining"
          ? "NODE_DRAINING"
          : "NODE_OFFLINE",
    );
  if (!node.repoIds.includes(binding.repoId))
    throw new SchedulerError(
      "INVALID_STATE",
      "Runtime does not advertise the bound repository",
    );
  const agent = args.agent ?? [...node.agents].sort()[0];
  if (!agent || !node.agents.includes(agent))
    throw new SchedulerError(
      "INVALID_STATE",
      "Runtime does not advertise the requested agent",
    );
  const snapshot = queuedSnapshot.parse({
    runId,
    projectId: task.projectId,
    taskId: task.id,
    repoId: binding.repoId,
    baseCommit,
    role: args.role,
    timeoutSec: args.timeoutSec ?? 1800,
    agent,
    allowedPathsHint: [],
    promptBundle: JSON.stringify({
      title: safeSummary(task.title, 250),
      description: safeSummary(task.description ?? "", 12_000),
    }),
  });
  const request = {
    nodeId: node.nodeId,
    actorUserId: actor.userId,
    snapshot,
  };
  service.scheduler.validateDispatch(request);
  const run = await service.store.queueRunTx(tx, request);
  return {
    receipt: {
      type: "dispatch_run" as const,
      runId: run.runId,
      taskId: run.taskId,
      nodeId: node.nodeId,
      status: "queued" as const,
    },
    afterCommit: async () => {
      service.bus.publish(actor.workspaceId, node.nodeId);
      try {
        await offerQueuedRun(service, run.runId);
      } finally {
        service.bus.publish(actor.workspaceId, node.nodeId);
      }
    },
  };
}

export async function offerQueuedRun(service: OrbytService, runId: string) {
  let request;
  try {
    request = await service.store.getQueuedDispatchRequest(runId);
  } catch (error) {
    await service.store.releaseUnstartedRun(
      runId,
      error instanceof SchedulerError ? error.code : "start_not_committed",
      new Date(),
    );
    throw error;
  }
  return service.scheduler.offerQueuedRun(request);
}

export async function projectBinding(
  database: ChatReader,
  projectId: string,
  lock: boolean,
) {
  const query = database
    .select()
    .from(bindings)
    .where(eq(bindings.projectId, projectId));
  const [binding] = await (lock ? query.for("share") : query);
  return binding ?? null;
}
