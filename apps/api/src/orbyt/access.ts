import { and, eq } from "drizzle-orm";
import { SchedulerError } from "@orbyt/runtime-scheduler";
import db from "../database";
import { workspaceUserTable } from "../database/schema";
import { findInaccessibleProjectIds } from "../project-access/find-inaccessible-project-ids";
import { splitRoles } from "../utils/split-roles";
import { roleHasWorkspacePermission } from "../utils/require-workspace-permission";

export async function workspaceRole(
  workspaceId: string,
  userId: string,
  database: Pick<typeof db, "select"> = db,
) {
  const [member] = await database
    .select({ role: workspaceUserTable.role })
    .from(workspaceUserTable)
    .where(
      and(
        eq(workspaceUserTable.workspaceId, workspaceId),
        eq(workspaceUserTable.userId, userId),
      ),
    )
    .limit(1);
  if (!member)
    throw new SchedulerError("FORBIDDEN", "Workspace membership required");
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
