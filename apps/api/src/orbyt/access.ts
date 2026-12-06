import { and, eq } from "drizzle-orm";
import { SchedulerError } from "@orbyt/runtime-scheduler";
import db from "../database";
import { projectTable, workspaceTable, workspaceUserTable } from "../database/schema";
import { findInaccessibleProjectIds } from "../project-access/find-inaccessible-project-ids";
import { splitRoles } from "../utils/split-roles";
import { roleHasWorkspacePermission } from "../utils/require-workspace-permission";

export class ExecutionError extends Error {
  constructor(readonly status: 400 | 403 | 409 | 413 | 502 | 503, readonly code: string, message = code) { super(message); }
}

export function assertWorkspaceActive(archivedAt: Date | null) {
  if (archivedAt !== null) throw new ExecutionError(403, "WORKSPACE_ARCHIVED");
}

export function assertProjectActive(archivedAt: Date | null) {
  if (archivedAt !== null) throw new ExecutionError(403, "PROJECT_ARCHIVED");
}

export async function assertExecutionScope(workspaceId: string, projectId: string, database: Pick<typeof db, "select"> = db) {
  const [scope] = await database.select({ workspace: workspaceTable.archivedAt, project: projectTable.archivedAt })
    .from(projectTable).innerJoin(workspaceTable, eq(workspaceTable.id, projectTable.workspaceId))
    .where(and(eq(projectTable.id, projectId), eq(workspaceTable.id, workspaceId)));
  if (!scope) throw new SchedulerError("NOT_FOUND");
  assertWorkspaceActive(scope.workspace);
  assertProjectActive(scope.project);
}

export async function workspaceRole(
  workspaceId: string,
  userId: string,
  database: Pick<typeof db, "select"> = db,
) {
  const [member] = await database
    .select({ role: workspaceUserTable.role, archivedAt: workspaceTable.archivedAt })
    .from(workspaceTable)
    .leftJoin(
      workspaceUserTable,
      and(
        eq(workspaceUserTable.workspaceId, workspaceTable.id),
        eq(workspaceUserTable.userId, userId),
      ),
    )
    .where(eq(workspaceTable.id, workspaceId))
    .limit(1);
  if (!member) throw new SchedulerError("NOT_FOUND");
  if (member.role === null)
    throw new SchedulerError("FORBIDDEN", "Workspace membership required");
  assertWorkspaceActive(member.archivedAt);
  return member.role;
}

export function isWorkspaceManager(role: string) {
  return splitRoles(role).some(
    (value) => value === "owner" || value === "admin",
  );
}

export async function assertProjectVisible(
  userId: string,
  projectId: string,
  database: Pick<typeof db, "select"> = db,
) {
  if ((await findInaccessibleProjectIds(userId, [projectId], database)).length)
    throw new SchedulerError("FORBIDDEN");
}

export async function canUpdateWorkspaceTasks(
  workspaceId: string,
  role: string,
  database?: Pick<typeof db, "select">,
) {
  return isWorkspaceManager(role) ||
    await roleHasWorkspacePermission(workspaceId, role, { task: ["update"] }, database);
}
