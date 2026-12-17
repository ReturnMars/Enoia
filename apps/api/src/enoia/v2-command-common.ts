import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  projectTable as projects,
  workspaceTable as workspaces,
  workspaceUserTable as members,
} from "../database/schema";
import { ApiError } from "../errors/api-error";
import { roleHasWorkspacePermission } from "../utils/require-workspace-permission";
import { satisfies, type PermissionMap } from "../utils/role-permissions";
import { splitRoles } from "../utils/split-roles";
import {
  assertProjectActive,
  assertProjectVisible,
  assertWorkspaceActive,
  isWorkspaceManager,
} from "./access";
import type { EnoiaTransaction as Tx } from "./guards";
import type { ActorChain } from "./v2-actor-chain";
export type WriteScope = {
  workspaceId: string;
  userId: string;
  projectId?: string | undefined;
  memberRole: string;
  chain: ActorChain;
};
export function requireManager(role: string) {
  if (!isWorkspaceManager(role)) throw bad(403, "FORBIDDEN");
}
export async function lockCatalogKey(
  tx: Tx,
  workspaceId: string,
  kind: string,
  key: string,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["b1", workspaceId, kind, key])},0))`,
  );
}
export function defineCommand<const K extends string, T>(
  command: K,
  tier: "allow" | "ask" | "draft" | "human_only",
  scope: "project" | "workspace" | "document",
  schema: z.ZodType<T>,
) {
  return {
    tier,
    scope,
    parse(raw: unknown) {
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throw bad(400, "INVALID_PAYLOAD");
      return { command, payload: parsed.data };
    },
  };
}

export const bad = (status: 400 | 403 | 404 | 409 | 410, code: string) =>
  new ApiError(status, { code, message: code });
export function decode<T>(schema: z.ZodType<T>, raw: unknown): T {
  const value = schema.safeParse(raw);
  if (!value.success) throw bad(400, "INVALID_REQUEST");
  return value.data;
}

export const deliveryExecutionPermissions = {
  project: ["read"],
  task: ["read", "update"],
};

export async function rolePermitted(
  tx: Tx,
  workspaceId: string,
  role: string,
  permission: PermissionMap,
  lockDefinitions = false,
) {
  // Only owner is static. The seeded admin definition can be edited.
  return splitRoles(role).includes("owner") ||
    roleHasWorkspacePermission(workspaceId, role, permission, tx, lockDefinitions);
}

export async function authorized(
  tx: Tx,
  userId: string,
  workspaceId: string,
  projectId: string | undefined,
  keyPermissions: PermissionMap | null | undefined,
  permission: PermissionMap,
  readOnly: boolean | "share" | "preview" = false,
) {
  const w = tx
    .select({ archived: workspaces.archivedAt })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  const [workspace] = await (readOnly === "preview" ? w : w.for("share"));
  if (!workspace) throw bad(404, "NOT_FOUND");
  const m = tx
    .select({ role: members.role })
    .from(members)
    .where(
      and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)),
    );
  const [member] = await (readOnly === "preview" ? m : m.for("share"));
  if (!member || (keyPermissions && !satisfies(keyPermissions, permission)))
    throw bad(403, "FORBIDDEN");
  if (projectId)
    await authorizeProject(tx, userId, workspaceId, projectId, readOnly);
  assertWorkspaceActive(workspace.archived);
  if (Object.keys(permission).length)
    await checkRolePermission(
      tx,
      workspaceId,
      member.role,
      permission,
      readOnly === false || readOnly === "share",
    );
  return member.role;
}
export async function checkRolePermission(
  tx: Tx,
  workspaceId: string,
  role: string,
  permission: PermissionMap,
  lockDefinitions = false,
) {
  // A membership lock alone cannot prevent a role edit during ATTEMPT_START.
  if (!(await rolePermitted(tx, workspaceId, role, permission, lockDefinitions)))
    throw bad(403, "FORBIDDEN");
}

export async function authorizeProject(
  tx: Tx,
  userId: string,
  workspaceId: string,
  projectId: string,
  readOnly: boolean | "share" | "preview" = false,
) {
  const query = tx
    .select({ archived: projects.archivedAt })
    .from(projects)
    .where(
      and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)),
    );
  const [project] = await (readOnly === "preview"
    ? query
    : query.for(
        readOnly === "share" ? "share" : readOnly ? "key share" : "update",
      ));
  if (!project) throw bad(404, "NOT_FOUND");
  await assertProjectVisible(userId, projectId, tx);
  assertProjectActive(project.archived);
}
