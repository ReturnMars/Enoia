import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  libraryDocumentsTable as docs,
  workflowRevisionsTable as workflows,
  deliveryProjectsTable as delivery,
} from "../database/enoia-v2-schema";
import { insertProject } from "../project/controllers/insert-project";
import { requireWorkspaceEntitlement } from "../billing/controllers/require-entitlement";
import { columnTable } from "../database/schema";
import {
  checkRolePermission,
  defineCommand,
  bad,
  requireManager,
  lockCatalogKey,
  type WriteScope,
} from "./v2-command-common";
import type { EnoiaTransaction as Tx } from "./guards";
import { satisfies, type PermissionMap } from "../utils/role-permissions";
import {
  assertV2WriterAllowedTx,
  enableV2ProjectTx,
  markFirstV2WriteTx,
  type StageColumns,
} from "./v2-project-writer";
import { createLibraryDraft, appendLibraryRevision, changePublication } from "./v2-library";
import {
  createWorkspaceRole,
  publishRoleRevision,
  revokeWorkspaceRole,
  setProjectBinding,
  seedRoles,
} from "./v2-role-directory";
import { createBackendProfile, disableBackendProfile } from "./v2-backend-directory";
import { defaultPrdWorkflow, defaultWorkflowKey } from "./v2-default-workflow";
import * as schema from "./v2-b1-schemas";

const define = defineCommand;
export const phaseBCommands = {
  "workspace.delivery.bootstrap": define(
    "workspace.delivery.bootstrap",
    "human_only",
    "workspace",
    z.strictObject({}),
  ),
  "delivery.project.create_v2": define(
    "delivery.project.create_v2",
    "human_only",
    "workspace",
    schema.createProject,
  ),
  "role.workspace.create": define("role.workspace.create", "human_only", "workspace", schema.createRole),
  "role.revision.publish": define("role.revision.publish", "human_only", "workspace", schema.publishRole),
  "role.workspace.revoke": define("role.workspace.revoke", "human_only", "workspace", schema.revokeRole),
  "project.role_binding.set": define("project.role_binding.set", "human_only", "project", schema.setBinding),
  "backend.profile.create": define("backend.profile.create", "human_only", "workspace", schema.createBackend),
  "backend.profile.disable": define(
    "backend.profile.disable",
    "human_only",
    "workspace",
    schema.disableBackend,
  ),
  "library.document.create_draft": define(
    "library.document.create_draft",
    "draft",
    "document",
    schema.createDocument,
  ),
  "library.document.append_revision": define(
    "library.document.append_revision",
    "draft",
    "document",
    schema.appendRevision,
  ),
  "library.document.publish": define(
    "library.document.publish",
    "human_only",
    "document",
    schema.publishDocument,
  ),
  "library.document.archive": define(
    "library.document.archive",
    "human_only",
    "document",
    schema.archiveDocument,
  ),
};
export type B1Command = keyof typeof phaseBCommands;
export type B1CommandRequest = ReturnType<(typeof phaseBCommands)[B1Command]["parse"]>;
import type { phaseACommands } from "./v2-command-gateway";
type Request = import("./v2-actions").B2Request | B1CommandRequest | ReturnType<(typeof phaseACommands)[keyof typeof phaseACommands]["parse"]>;
export async function resolvePhaseBScope(
  tx: Tx,
  workspaceId: string,
  projectId: string | undefined,
  r: Request,
) {
  if (r.command === "library.document.create_draft") {
    const effective = r.payload.projectId ?? projectId;
    if ((projectId && projectId !== effective) || Boolean(effective) !== (r.payload.scope === "project"))
      throw bad(400, "INVALID_SCOPE");
    return effective;
  }
  if ("documentId" in r.payload) {
    const [doc] = await tx
      .select({ projectId: docs.projectId })
      .from(docs)
      .where(and(eq(docs.id, r.payload.documentId), eq(docs.workspaceId, workspaceId)));
    if (!doc) throw bad(404, "DOCUMENT_NOT_FOUND");
    if (projectId && projectId !== doc.projectId) throw bad(400, "INVALID_SCOPE");
    return doc.projectId ?? undefined;
  }
  return projectId;
}
export async function authorizePhaseB(
  tx: Tx,
  s: WriteScope,
  r: Request,
  permissions: PermissionMap | null | undefined,
) {
  let permission: PermissionMap = {};
  switch (r.command) {
    case "role.workspace.create":
    case "role.revision.publish":
    case "role.workspace.revoke":
    case "workspace.delivery.bootstrap":
      requireManager(s.memberRole);
      break;
    case "backend.profile.create":
      if (r.payload.billingKind === "workspace") requireManager(s.memberRole);
      break;
    case "delivery.project.create_v2":
      permission = { project: ["create"] };
      break;
    case "library.document.publish":
    case "library.document.archive":
      if (!s.projectId) requireManager(s.memberRole);
      else permission = { project: ["update"] };
      break;
    case "project.role_binding.set":
      permission = { project: ["update"] };
      break;
    case "library.document.append_revision":
    case "library.document.create_draft":
      permission = { project: ["update"] };
      if (permissions && !satisfies(permissions, permission)) throw bad(403, "FORBIDDEN");
      break;
  }
  if (Object.keys(permission).length) await checkRolePermission(tx, s.workspaceId, s.memberRole, permission, true);
}
async function currentWorkflow(tx: Tx, workspaceId: string, key: string) {
  const [workflow] = await tx
    .select({ id: workflows.id })
    .from(workflows)
    .innerJoin(
      docs,
      and(
        eq(docs.id, workflows.libraryDocumentId),
        eq(docs.publishedRevisionId, workflows.libraryRevisionId),
      ),
    )
    .where(
      and(
        eq(workflows.workspaceId, workspaceId),
        eq(workflows.workflowKey, key),
        eq(docs.lifecycleState, "published"),
        isNull(docs.projectId),
      ),
    )
    .orderBy(desc(workflows.version))
    .limit(1)
    .for("share", { of: docs });
  return workflow?.id;
}
async function bootstrap(tx: Tx, s: WriteScope) {
  await lockCatalogKey(tx, s.workspaceId, "bootstrap", "seeds");
  const seededRoles = await seedRoles(tx, s);
  let defaultWorkflowRevisionId = await currentWorkflow(tx, s.workspaceId, defaultWorkflowKey);
  if (!defaultWorkflowRevisionId) {
    const [exists] = await tx
      .select({ id: workflows.id })
      .from(workflows)
      .where(and(eq(workflows.workspaceId, s.workspaceId), eq(workflows.workflowKey, defaultWorkflowKey)))
      .limit(1);
    if (exists) throw bad(409, "DEFAULT_WORKFLOW_ARCHIVED");
    const revision = (key: string) => seededRoles.find((r) => r.key === key)!.roleRevisionId;
    const graph = defaultPrdWorkflow(revision("product_manager"), revision("reviewer"));
    const draft = await createLibraryDraft(
      tx,
      s,
      {
        scope: "workspace",
        libraryKind: "process",
        title: "无仓 PRD 交付",
        key: defaultWorkflowKey,
        content: JSON.stringify(graph),
        mimeType: "application/json",
      },
      true,
    );
    const result = await changePublication(tx, s, {
      documentId: draft.documentId,
      revisionId: draft.revisionId,
      reason: "初始化内置无仓 PRD 流程",
    });
    defaultWorkflowRevisionId = result.workflowRevisionId!;
  }
  return { seededRoles, defaultWorkflowRevisionId };
}
async function createProject(tx: Tx, s: WriteScope, p: z.infer<typeof schema.createProject>) {
  await requireWorkspaceEntitlement(s.workspaceId);
  const project = await insertProject(tx, { workspaceId: s.workspaceId, userId: s.userId, ...p });
  if (!project) throw Error("Project insertion returned no row");
  const native = await tx
    .select({ id: columnTable.id, slug: columnTable.slug })
    .from(columnTable)
    .where(eq(columnTable.projectId, project.id));
  const columns: StageColumns = {};
  const equivalent = new Map<string, keyof StageColumns>([
    ["to-do", "backlog"],
    ["in-progress", "in_progress"],
    ["in-review", "in_review"],
    ["done", "done"],
  ]);
  for (const column of native) {
    const stage = equivalent.get(column.slug);
    if (stage) columns[stage] = column.id;
  }
  await enableV2ProjectTx(tx, {
    workspaceId: s.workspaceId,
    projectId: project.id,
    userId: s.userId,
    columns,
  });
  const { seededRoles } = await bootstrap(tx, s);
  const defaultWorkflowRevisionId = await currentWorkflow(tx, s.workspaceId, p.defaultWorkflowKey);
  if (!defaultWorkflowRevisionId) throw bad(409, "PUBLISHED_WORKFLOW_REQUIRED");
  const [deliveryProject] = await tx
    .update(delivery)
    .set({ defaultWorkflowKey: p.defaultWorkflowKey })
    .where(eq(delivery.projectId, project.id))
    .returning();
  return { project, deliveryProject: deliveryProject!, defaultWorkflowRevisionId, seededRoles };
}
export async function executePhaseB(tx: Tx, s: WriteScope, r: B1CommandRequest) {
  if (s.projectId) {
    await assertV2WriterAllowedTx(tx, s.workspaceId, s.projectId);
    await markFirstV2WriteTx(tx, s.workspaceId, s.projectId);
  }
  switch (r.command) {
    case "workspace.delivery.bootstrap":
      return bootstrap(tx, s);
    case "delivery.project.create_v2":
      return createProject(tx, s, r.payload);
    case "role.workspace.create":
      return createWorkspaceRole(tx, s, r.payload);
    case "role.revision.publish":
      return publishRoleRevision(tx, s, r.payload);
    case "role.workspace.revoke":
      return revokeWorkspaceRole(tx, s, r.payload.roleId);
    case "project.role_binding.set":
      return setProjectBinding(tx, s, r.payload);
    case "backend.profile.create":
      return createBackendProfile(tx, s, r.payload);
    case "backend.profile.disable":
      return disableBackendProfile(tx, s, r.payload);
    case "library.document.create_draft":
      return createLibraryDraft(tx, s, r.payload);
    case "library.document.append_revision":
      return appendLibraryRevision(tx, s, r.payload);
    case "library.document.publish":
    case "library.document.archive":
      return changePublication(tx, s, r.payload);
  }
}
