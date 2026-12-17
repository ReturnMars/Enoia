import { satisfies, type PermissionMap } from "../utils/role-permissions";
import { splitRoles } from "../utils/split-roles";
import { ChatError, parseChatMasterKey, type ChatScope } from "./chat-core";
import { and, eq, inArray, or, isNull } from "drizzle-orm";
import db from "../database";
import {
  runtimeNodesTable as nodes,
  type ChatSession,
} from "../database/enoia-schema";
import {
  projectTable as projects,
  taskTable as tasks,
  userTable as users,
  workspaceTable as workspaces,
  workspaceUserTable as members,
} from "../database/schema";
import { projectAccessCondition } from "../project-access/project-access-condition";
import { hasInstanceAdminRole } from "../utils/instance-admin-role";
import { roleHasWorkspacePermission } from "../utils/require-workspace-permission";

export class ChatRouteError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 422 | 502 | 503 | 504,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const forbidden = () =>
  new ChatRouteError(403, "FORBIDDEN", "Access denied.");
export const notFound = () =>
  new ChatRouteError(404, "NOT_FOUND", "Resource not found.");
export const badRequest = () =>
  new ChatRouteError(400, "BAD_REQUEST", "Invalid chat request.");
export type ChatActor = {
  workspaceId: string;
  userId: string;
  keyPermissions?: PermissionMap | null | undefined;
};
export async function chatReadAllowed(
  actor: ChatActor,
  role: string,
  taskRead: boolean,
  database: ChatReader = db,
) {
  const permission: PermissionMap = taskRead
    ? { project: ["read"], task: ["read"] }
    : { project: ["read"] };
  return (
    (!actor.keyPermissions || satisfies(actor.keyPermissions, permission)) &&
    (splitRoles(role).includes("owner") ||
      (await roleHasWorkspacePermission(
        actor.workspaceId,
        role,
        permission,
        database,
      )))
  );
}
export type ChatReader = Pick<typeof db, "select">;

export function loadChatMasterKey() {
  try {
    return parseChatMasterKey(process.env.ENOIA_CHAT_MASTER_KEY);
  } catch (error) {
    if (!(error instanceof ChatError)) throw error;
    throw new ChatRouteError(503, error.code, error.message);
  }
}

export async function assertChatWorkspace(
  actor: ChatActor,
  database: ChatReader = db,
) {
  const [member] = await database
    .select({
      role: members.role,
      instanceRole: users.role,
      workspace: { id: workspaces.id, name: workspaces.name },
      archivedAt: workspaces.archivedAt,
    })
    .from(members)
    .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
    .innerJoin(users, eq(users.id, members.userId))
    .where(
      and(
        eq(members.workspaceId, actor.workspaceId),
        eq(members.userId, actor.userId),
      ),
    );
  if (!member) throw forbidden();
  if (member.archivedAt)
    throw new ChatRouteError(
      403,
      "WORKSPACE_ARCHIVED",
      "Workspace is archived.",
    );
  return member;
}

export async function assertChatTaskPermission(
  actor: ChatActor,
  action: "create" | "update",
  database: ChatReader,
) {
  const member = await assertChatWorkspace(actor, database);
  if (
    !hasInstanceAdminRole(member.instanceRole) &&
    !(await roleHasWorkspacePermission(
      actor.workspaceId,
      member.role,
      { task: [action] },
      database,
    ))
  )
    throw forbidden();
}

export function visibleProjects(actor: ChatActor) {
  return and(
    eq(projects.workspaceId, actor.workspaceId),
    isNull(projects.archivedAt),
    projectAccessCondition(actor.userId, projects.id),
  );
}

export function visibleNodes(actor: ChatActor) {
  return and(
    eq(nodes.workspaceId, actor.workspaceId),
    or(
      inArray(nodes.visibility, ["team", "shared"]),
      eq(nodes.ownerUserId, actor.userId),
    ),
  );
}

export async function assertChatProject(
  actor: ChatActor,
  projectId: string,
  database: ChatReader = db,
) {
  const [project] = await database
    .select({
      id: projects.id,
      visible: projectAccessCondition(actor.userId, projectId),
    })
    .from(projects)
    .where(
      and(
        eq(projects.workspaceId, actor.workspaceId),
        eq(projects.id, projectId),
      ),
    );
  if (!project) throw notFound();
  if (!project.visible) throw forbidden();
}

export async function assertChatScope(
  actor: ChatActor,
  scope: ChatScope,
  database: ChatReader = db,
) {
  const member = await assertChatWorkspace(actor, database);
  if (scope.kind === "global") return member;
  await assertChatProject(actor, scope.projectId, database);
  if (scope.kind === "task") {
    const [task] = await database
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(eq(tasks.id, scope.taskId), eq(tasks.projectId, scope.projectId)),
      );
    if (!task) throw notFound();
  }
  return member;
}

export function scopeOf(session: ChatSession): ChatScope {
  switch (session.scopeKind) {
    case "global":
      return { kind: "global" };
    case "project":
      return { kind: "project", projectId: session.projectId! };
    case "task":
      return {
        kind: "task",
        projectId: session.projectId!,
        taskId: session.taskId!,
      };
  }
}
