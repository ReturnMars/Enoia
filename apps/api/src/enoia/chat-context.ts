import {
  checkChatAbort,
  summarizeRuntimeSlot,
  type ChatContextProvider,
  type ChatContextRequest,
  type ExecutionPlaneSnapshot,
  type ReadOnlyToolExecutor,
} from "./chat-core";
import { deliveryProjectsTable as delivery } from "../database/enoia-v2-schema";
import { alias } from "drizzle-orm/pg-core";
import { and, desc, eq, exists, ilike, inArray, or, sql } from "drizzle-orm";
import db from "../database";
import {
  projectEnoiaBindingsTable as bindings,
  runtimeNodesTable as nodes,
  ticketRunsTable as runs,
  runEventsTable as events,
} from "../database/enoia-schema";
import {
  activityTable as activity,
  columnTable as columns,
  projectTable as projects,
  taskRelationTable as relations,
  taskTable as tasks,
} from "../database/schema";
import {
  chatReadAllowed,
  assertChatProject,
  assertChatScope,
  forbidden,
  notFound,
  visibleNodes,
  visibleProjects,
} from "./chat-access";
import { repositoryEntries, safeSummary } from "./chat-repository";
import { projectAccessCondition } from "../project-access/project-access-condition";
import { authorizeWorkflowScope, workflowContext } from "./workflow-settings";

const source = alias(tasks, "chat_blocking_task");
const sourceProject = alias(projects, "chat_blocking_project");
const sourceColumn = alias(columns, "chat_blocking_column");
const sourceBinding = alias(bindings, "chat_blocking_binding");

function projectScope(request: ChatContextRequest) {
  return and(
    visibleProjects(request),
    request.scope.kind === "global"
      ? undefined
      : eq(projects.id, request.scope.projectId),
  );
}

function projectRows(request: ChatContextRequest) {
  return db
    .select({
      id: projects.id,
      name: projects.name,
      description: sql<string | null>`left(${projects.description}, 3000)`,
      writerMode: delivery.writerMode,
    })
    .from(projects)
    .leftJoin(delivery, eq(delivery.projectId, projects.id))
    .where(projectScope(request))
    .orderBy(projects.id)
    .limit(100);
}

function taskRows(
  request: ChatContextRequest,
  filter: {
    projectId?: string;
    query?: string;
    status?: string;
    blockedOnly?: boolean;
  } = {},
  includeProjectContext = false,
) {
  const blockedQuery = db
    .select({ id: source.id })
    .from(relations)
    .innerJoin(source, eq(source.id, relations.sourceTaskId))
    .innerJoin(sourceProject, eq(sourceProject.id, source.projectId))
    .leftJoin(sourceColumn, eq(sourceColumn.id, source.columnId))
    .leftJoin(sourceBinding, eq(sourceBinding.projectId, source.projectId))
    .where(
      and(
        eq(relations.targetTaskId, tasks.id),
        eq(relations.relationType, "blocks"),
        eq(sourceProject.workspaceId, request.workspaceId),
        projectAccessCondition(request.userId, sourceProject.id),
        sql`case when ${sourceBinding.doneColumnId} is not null then ${source.columnId} is distinct from ${sourceBinding.doneColumnId} else not coalesce(${sourceColumn.isFinal}, false) end`,
      ),
    );
  const blocked = sql<boolean>`exists (${blockedQuery})`;
  return db
    .select({
      id: tasks.id,
      projectId: tasks.projectId,
      title: tasks.title,
      status: tasks.status,
      columnId: tasks.columnId,
      priority: tasks.priority,
      blocked,
      description: sql<string | null>`left(${tasks.description}, 6000)`,
    })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(
      and(
        projectScope(request),
        request.scope.kind === "task" && !includeProjectContext
          ? eq(tasks.id, request.scope.taskId)
          : undefined,
        filter.projectId ? eq(projects.id, filter.projectId) : undefined,
        filter.query
          ? ilike(tasks.title, `%${filter.query.slice(0, 200)}%`)
          : undefined,
        filter.status ? eq(tasks.status, filter.status) : undefined,
        filter.blockedOnly ? blocked : undefined,
      ),
    )
    .orderBy(
      ...(request.scope.kind === "task" && includeProjectContext
        ? [desc(eq(tasks.id, request.scope.taskId))]
        : []),
      desc(tasks.updatedAt),
      tasks.id,
    )
    .limit(100);
}

async function runtimeRows(request: ChatContextRequest, nodeId?: string) {
  const rows = await db
    .select({
      nodeId: nodes.nodeId,
      name: nodes.name,
      status: nodes.status,
      agents: nodes.agents,
      maxConcurrency: nodes.maxConcurrency,
      activeRunCount: nodes.activeRunCount,
      lastSeenAt: nodes.lastSeenAt,
    })
    .from(nodes)
    .where(
      and(visibleNodes(request), nodeId ? eq(nodes.nodeId, nodeId) : undefined),
    )
    .orderBy(desc(nodes.lastSeenAt), nodes.nodeId)
    .limit(50);
  return rows.map((node) =>
    summarizeRuntimeSlot({
      ...node,
      name: safeSummary(node.name, 160),
      agents: node.agents.slice(0, 20).map((agent) => safeSummary(agent, 100)),
      lastSeenAt: node.lastSeenAt?.toISOString() ?? null,
    }),
  );
}

async function runRows(
  request: ChatContextRequest,
  runId?: string,
): Promise<ExecutionPlaneSnapshot["runs"]> {
  const rows = await db
    .select({ runId: runs.runId, taskId: runs.taskId, status: runs.status })
    .from(runs)
    .innerJoin(
      tasks,
      and(eq(tasks.id, runs.taskId), eq(tasks.projectId, runs.projectId)),
    )
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(
      and(
        eq(runs.workspaceId, request.workspaceId),
        projectScope(request),
        request.scope.kind === "task"
          ? eq(tasks.id, request.scope.taskId)
          : undefined,
        or(
          sql`${runs.nodeId} is null`,
          exists(
            db
              .select({ id: nodes.nodeId })
              .from(nodes)
              .where(and(eq(nodes.nodeId, runs.nodeId), visibleNodes(request))),
          ),
        ),
        runId ? eq(runs.runId, runId) : undefined,
      ),
    )
    .orderBy(desc(runs.createdAt), runs.runId)
    .limit(30);
  if (!rows.length) return [];
  const activity = await db
    .select({
      runId: events.runId,
      kind: events.kind,
      count: sql<number>`count(*)::int`,
      bytes: sql<string>`sum(octet_length(${events.payload}::text))`,
    })
    .from(events)
    .where(
      and(
        inArray(
          events.runId,
          rows.map((row) => row.runId),
        ),
        inArray(events.kind, ["diff", "log"]),
      ),
    )
    .groupBy(events.runId, events.kind);
  return rows.map((row) => {
    const diff = activity.find(
      (entry) => entry.runId === row.runId && entry.kind === "diff",
    );
    const log = activity.find(
      (entry) => entry.runId === row.runId && entry.kind === "log",
    );
    return {
      ...row,
      diffSummary: diff
        ? `${diff.count} diff events (${diff.bytes} bytes); raw diffs omitted.`
        : null,
      logSummary: log
        ? `${log.count} log events (${log.bytes} bytes); raw logs omitted.`
        : null,
    };
  });
}

function cleanProject<
  Project extends { name: string; description: string | null },
>(row: Project) {
  return {
    ...row,
    name: safeSummary(row.name, 200),
    description:
      row.description === null ? null : safeSummary(row.description, 3000),
  };
}

export const chatContext: ChatContextProvider = {
  async loadControlPlane(request, signal) {
    checkChatAbort(signal);
    const { workspace, role } = await assertChatScope(request, request.scope);
    if (!(await chatReadAllowed(request, role, false)))
      return {
        scopedReadFiltered: true,
        workspace: { ...workspace, name: safeSummary(workspace.name, 200) },
        workflow: null,
        projects: [],
        columns: [],
        tasks: [],
        relations: [],
        projectBindings: [],
        recentTaskComments: [],
      };
    const taskRead = await chatReadAllowed(request, role, true);
    const [projectList, taskList, columnList, projectBindings] =
      await Promise.all([
        projectRows(request),
        taskRead ? taskRows(request, {}, true) : [],
        db
          .select({
            id: columns.id,
            projectId: columns.projectId,
            name: columns.name,
            slug: columns.slug,
            position: columns.position,
            isFinal: columns.isFinal,
          })
          .from(columns)
          .innerJoin(projects, eq(projects.id, columns.projectId))
          .where(projectScope(request))
          .orderBy(columns.projectId, columns.position, columns.id)
          .limit(250),
        db
          .select({
            projectId: bindings.projectId,
            repoId: bindings.repoId,
            baseBranch: bindings.baseBranch,
            readyColumnId: bindings.readyColumnId,
            backlogColumnId: bindings.backlogColumnId,
            inProgressColumnId: bindings.inProgressColumnId,
            inReviewColumnId: bindings.inReviewColumnId,
            humanAcceptanceColumnId: bindings.humanAcceptanceColumnId,
            doneColumnId: bindings.doneColumnId,
            blockedColumnId: bindings.blockedColumnId,
          })
          .from(bindings)
          .innerJoin(projects, eq(projects.id, bindings.projectId))
          .where(projectScope(request))
          .orderBy(bindings.projectId)
          .limit(100),
      ]);
    const taskIds = taskList.map((row) => row.id);
    const visibleTaskIds = db
      .select({ id: tasks.id })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(visibleProjects(request));
    const [edges, comments] = await Promise.all(
      taskIds.length
        ? [
            db
              .select({
                sourceTaskId: relations.sourceTaskId,
                targetTaskId: relations.targetTaskId,
                relationType: relations.relationType,
              })
              .from(relations)
              .where(
                and(
                  or(
                    inArray(relations.sourceTaskId, taskIds),
                    inArray(relations.targetTaskId, taskIds),
                  ),
                  inArray(relations.sourceTaskId, visibleTaskIds),
                  inArray(relations.targetTaskId, visibleTaskIds),
                ),
              )
              .orderBy(relations.id)
              .limit(250),
            db
              .select({
                taskId: activity.taskId,
                content: sql<string | null>`left(${activity.content}, 12000)`,
                createdAt: activity.createdAt,
              })
              .from(activity)
              .where(
                and(
                  eq(activity.type, "comment"),
                  request.scope.kind === "task"
                    ? eq(activity.taskId, request.scope.taskId)
                    : and(
                        inArray(activity.taskId, taskIds),
                        inArray(activity.taskId, visibleTaskIds),
                      ),
                ),
              )
              .orderBy(desc(activity.createdAt), activity.id)
              .limit(30),
          ]
        : [[], []],
    );
    return {
      scopedReadFiltered: !taskRead && request.scope.kind === "task",
      workspace: { ...workspace, name: safeSummary(workspace.name, 200) },
      workflow:
        request.scope.kind === "global"
          ? null
          : await visibleWorkflowContext(request, request.scope.projectId),
      projects: projectList.map(cleanProject),
      columns: columnList.map((row) => ({
        ...row,
        name: safeSummary(row.name, 200),
        slug: safeSummary(row.slug, 200),
      })),
      tasks: taskList.map((row) => ({
        ...row,
        title: safeSummary(row.title, 250),
        description:
          row.description === null ? null : safeSummary(row.description, 6000),
      })),
      relations: edges.map((edge) => ({
        ...edge,
        relationType: safeSummary(edge.relationType, 60),
      })),
      projectBindings: projectBindings.map((row) => ({
        ...row,
        repoId: safeSummary(row.repoId, 250),
        baseBranch: safeSummary(row.baseBranch, 250),
      })),
      recentTaskComments: comments.map((row) => ({
        taskId: row.taskId,
        summary: safeSummary(row.content ?? "", 12000),
        createdAt: row.createdAt.toISOString(),
      })),
    };
  },
  async loadExecutionPlane(request, signal) {
    checkChatAbort(signal);
    const { role } = await assertChatScope(request, request.scope);
    const [nodes, runs] = await Promise.all([
      runtimeRows(request),
      (await chatReadAllowed(request, role, true)) ? runRows(request) : [],
    ]);
    return { nodes, runs };
  },
  async loadRepositoryIndex(request, signal) {
    checkChatAbort(signal);
    const { role } = await assertChatScope(request, request.scope);
    if (!(await chatReadAllowed(request, role, false))) return { entries: [] };
    const repoId = process.env.ENOIA_CHAT_REPO_ID;
    if (!repoId) return { entries: [] };
    const [binding] = await db
      .select({ repoId: bindings.repoId, projectId: bindings.projectId })
      .from(bindings)
      .innerJoin(projects, eq(projects.id, bindings.projectId))
      .where(and(projectScope(request), eq(bindings.repoId, repoId)))
      .orderBy(bindings.projectId)
      .limit(1);
    if (!binding) return { entries: [] };
    return {
      sourceProjectId: binding.projectId,
      entries: await repositoryEntries(binding.repoId, signal),
    };
  },
};

export const chatReadOnlyTools: ReadOnlyToolExecutor = {
  async get_project_workflow({ projectId }, request) {
    checkChatAbort(request.signal);
    const { role } = await assertChatScope(request, request.scope);
    if (!(await chatReadAllowed(request, role, false))) throw forbidden();
    if (
      request.scope.kind !== "global" &&
      request.scope.projectId !== projectId
    )
      throw forbidden();
    return visibleWorkflowContext(request, projectId);
  },
  async list_projects(_args, request) {
    checkChatAbort(request.signal);
    const { role } = await assertChatScope(request, request.scope);
    if (!(await chatReadAllowed(request, role, false))) throw forbidden();
    return (await projectRows(request)).map(cleanProject);
  },
  async query_tasks(args, request) {
    checkChatAbort(request.signal);
    const { role } = await assertChatScope(request, request.scope);
    if (!(await chatReadAllowed(request, role, true))) throw forbidden();
    if (args.projectId) {
      await assertChatProject(request, args.projectId);
      if (
        request.scope.kind !== "global" &&
        request.scope.projectId !== args.projectId
      )
        throw forbidden();
    }
    return (await taskRows(request, args)).map(
      ({ id, projectId, title, status, columnId, priority, blocked }) => ({
        id,
        projectId,
        title: safeSummary(title, 250),
        status: safeSummary(status, 200),
        columnId,
        priority,
        blocked,
      }),
    );
  },
  async get_runtime_status({ nodeId }, request) {
    checkChatAbort(request.signal);
    await assertChatScope(request, request.scope);
    return runtimeRows(request, nodeId);
  },
  async get_run_diff_summary({ runId }, request) {
    checkChatAbort(request.signal);
    const { role } = await assertChatScope(request, request.scope);
    if (!(await chatReadAllowed(request, role, true))) throw forbidden();
    const [run] = await runRows(request, runId);
    if (!run) throw notFound();
    return run;
  },
};
async function visibleWorkflowContext(
  request: ChatContextRequest,
  projectId: string,
) {
  await authorizeWorkflowScope(request, projectId);
  return workflowContext(db, request.workspaceId, projectId);
}
