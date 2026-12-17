import { assertLegacyWriterAllowedTx } from "./v2-project-writer";
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { SchedulerError } from "@enoia/runtime-scheduler";
import { preset, resolveRoleTemplate, roleSchema, sha256, workflowConfigSchema, workflowFingerprint,
  type WorkflowRole, type roleTemplateUpdateSchema, type workflowUpdateSchema } from "@enoia/workflow-engine";
import type { z } from "zod";
import db from "../database";
import { projectEnoiaBindingsTable as bindings, projectWorkflowsTable as workflows, roleTemplateRevisionsTable as revisions } from "../database/enoia-schema";
import { workspaceTable, workspaceUserTable } from "../database/schema";
import { assertWorkspaceActive, ExecutionError, isWorkspaceManager, workspaceRole } from "./access";
import { checkBindingProject } from "./project-binding";
import { workflowColumns, type EnoiaTransaction } from "./guards";
import { readRunRoleContract } from "./run-snapshot";

type Reader = Pick<typeof db, "select">;
type Actor = { workspaceId: string; userId: string };
type Scope = { workspaceId: string; projectId: string | null };
type WorkflowUpdate = z.output<typeof workflowUpdateSchema>;
type TemplateUpdate = z.output<typeof roleTemplateUpdateSchema>;

function scopeCondition(scope: Scope) {
  return and(eq(revisions.workspaceId, scope.workspaceId), scope.projectId === null ? isNull(revisions.projectId) : eq(revisions.projectId, scope.projectId));
}

export async function authorizeWorkflowScope(actor: Actor, projectId: string | null, database: Reader = db, writeTx?: EnoiaTransaction) {
  const { workspaceId, userId } = actor;
  if (writeTx) {
    const [workspace] = await writeTx.select({ archivedAt: workspaceTable.archivedAt }).from(workspaceTable)
      .where(eq(workspaceTable.id, workspaceId)).for(projectId === null ? "no key update" : "share");
    if (!workspace) throw new SchedulerError("NOT_FOUND");
    assertWorkspaceActive(workspace.archivedAt);
  }
  const role = await workspaceRole(workspaceId, userId, database);
  if (projectId !== null) await checkBindingProject(workspaceId, projectId, userId, role, !!writeTx, writeTx);
  else if (writeTx && !isWorkspaceManager(role)) throw new SchedulerError("FORBIDDEN");
}

export async function readProjectWorkflow(database: Reader, workspaceId: string, projectId: string) {
  const [workflow] = await database.select().from(workflows).where(and(eq(workflows.workspaceId, workspaceId), eq(workflows.projectId, projectId)));
  return workflow ? { ...workflow, config: workflowConfigSchema.parse(workflow.config) } : null;
}

// A bound project without a configured workflow never starts automatic review or rework.
export const defaultRouting = { ...preset("fast"), autoReviewOnInReview: false, autoReworkOnReject: false };
export async function routingConfig(database: Reader, scope: { workspaceId: string; projectId: string }) {
  return (await readProjectWorkflow(database, scope.workspaceId, scope.projectId))?.config ?? defaultRouting;
}

export async function readWorkflowView(database: Reader, workspaceId: string, projectId: string) {
  const workflow = await readProjectWorkflow(database, workspaceId, projectId);
  const [binding] = await database.select(workflowColumns).from(bindings)
    .where(and(eq(bindings.workspaceId, workspaceId), eq(bindings.projectId, projectId)));
  return { workflow, columns: binding ?? null };
}

export async function workflowContext(database: Reader, workspaceId: string, projectId: string) {
  const { workflow, columns } = await readWorkflowView(database, workspaceId, projectId);
  return { projectId, columns, templateKey: workflow?.templateKey ?? null, version: workflow?.version ?? null,
    config: workflow && { ...workflow.config, approvalGates: workflow.config.approvalGates.map(({ approverUserIds, ...gate }) =>
      ({ ...gate, approverUserCount: approverUserIds.length })) } };
}

export async function saveProjectWorkflow(tx: EnoiaTransaction, actor: Actor, projectId: string, input: WorkflowUpdate) {
  await authorizeWorkflowScope(actor, projectId, tx, tx);
  if (projectId !== null) await assertLegacyWriterAllowedTx(tx, actor.workspaceId, projectId);
  await tx.select({ projectId: bindings.projectId }).from(bindings).where(eq(bindings.projectId, projectId)).for("update");
  const previous = await readProjectWorkflow(tx, actor.workspaceId, projectId);
  const currentVersion = previous?.version ?? 0;
  if (input.expectedVersion !== undefined && input.expectedVersion !== currentVersion) {
    throw new ExecutionError(409, "WORKFLOW_VERSION_CONFLICT");
  }
  const config = input.templateKey === "custom" ? input.config : preset(input.templateKey);
  const ids = [...new Set(config.approvalGates.flatMap(gate => gate.approverUserIds))];
  if (ids.length) {
    const members = await tx.select({ id: workspaceUserTable.userId }).from(workspaceUserTable)
      .where(and(eq(workspaceUserTable.workspaceId, actor.workspaceId), inArray(workspaceUserTable.userId, ids)));
    if (new Set(members.map(member => member.id)).size !== ids.length) throw new ExecutionError(400, "WORKFLOW_APPROVER_NOT_MEMBER");
  }
  const values = { templateKey: input.templateKey, version: currentVersion + 1, config, updatedBy: actor.userId, updatedAt: new Date() };
  const [saved] = await tx.insert(workflows).values({ ...values, projectId, workspaceId: actor.workspaceId })
    .onConflictDoUpdate({ target: workflows.projectId, set: values }).returning();
  return saved!;
}

function activeTemplates(database: Reader, scope: Scope) {
  return database.select().from(revisions).where(and(eq(revisions.workspaceId, scope.workspaceId), eq(revisions.isActive, true),
    scope.projectId === null ? isNull(revisions.projectId) : or(isNull(revisions.projectId), eq(revisions.projectId, scope.projectId))));
}

export async function resolveProjectRoleTemplate(database: Reader, scope: Scope, role: WorkflowRole) {
  const [rows, builtin] = await Promise.all([activeTemplates(database, scope), readRunRoleContract(role)]);
  return resolveRoleTemplate(role, { content: builtin.text }, rows.find(row => row.role === role && row.scope === "workspace"),
    rows.find(row => row.role === role && row.scope === "project"));
}

export async function listRoleTemplates(database: Reader, scope: Scope) {
  const [active, history] = await Promise.all([
    activeTemplates(database, scope),
    database.select({ revisionId: revisions.revisionId, role: revisions.role, version: revisions.version, overrideMode: revisions.overrideMode,
      isActive: revisions.isActive, contentSha256: revisions.contentSha256, changeNote: revisions.changeNote, createdBy: revisions.createdBy,
      createdAt: revisions.createdAt }).from(revisions).where(scopeCondition(scope)).orderBy(desc(revisions.version)),
  ]);
  return Promise.all(roleSchema.options.map(async role => {
    const builtin = await readRunRoleContract(role);
    const workspace = active.find(row => row.role === role && row.scope === "workspace");
    const project = active.find(row => row.role === role && row.scope === "project");
    return { role, active: scope.projectId === null ? workspace ?? null : project ?? null,
      effective: resolveRoleTemplate(role, { content: builtin.text }, workspace, project), history: history.filter(row => row.role === role) };
  }));
}

export async function saveRoleTemplate(tx: EnoiaTransaction, actor: Actor, projectId: string | null, role: WorkflowRole,
  command: TemplateUpdate | { revisionId: string; changeNote?: string | undefined }) {
  await authorizeWorkflowScope(actor, projectId, tx, tx);
  if (projectId !== null) await assertLegacyWriterAllowedTx(tx, actor.workspaceId, projectId);
  const condition = and(scopeCondition({ workspaceId: actor.workspaceId, projectId }), eq(revisions.role, role));
  const [latest] = await tx.select({ version: revisions.version }).from(revisions).where(condition).orderBy(desc(revisions.version)).limit(1);
  const input = "revisionId" in command ? (await tx.select().from(revisions)
    .where(and(condition, eq(revisions.revisionId, command.revisionId))))[0] : command;
  if (!input) throw new SchedulerError("NOT_FOUND");
  const content = input.overrideMode === "override" && "content" in input ? input.content : "";
  await tx.update(revisions).set({ isActive: false }).where(and(condition, eq(revisions.isActive, true)));
  const [saved] = await tx.insert(revisions).values({ workspaceId: actor.workspaceId, projectId,
    scope: projectId === null ? "workspace" : "project", role, version: (latest?.version ?? 0) + 1, content,
    contentSha256: sha256(content), overrideMode: input.overrideMode, changeNote: command.changeNote, createdBy: actor.userId }).returning();
  return saved!;
}

export async function projectWorkflowFingerprint(database: Reader, scope: Scope & { projectId: string }) {
  const { workspaceId, projectId } = scope;
  const workflow = await readProjectWorkflow(database, workspaceId, projectId);
  const [binding] = await database.select({ ...workflowColumns, repoId: bindings.repoId, updatedAt: bindings.updatedAt })
    .from(bindings).where(eq(bindings.projectId, projectId));
  const templates = await activeTemplates(database, scope);
  const builtins = await Promise.all(roleSchema.options.map(readRunRoleContract));
  return workflowFingerprint(workflow && { version: workflow.version, templateKey: workflow.templateKey, config: workflow.config },
    binding && { ...binding, updatedAt: binding.updatedAt.toISOString() },
    { builtins: builtins.map(({ role, skillDigest }) => [role, skillDigest]),
      revisions: templates.map(row => [row.revisionId, row.contentSha256]).sort(([left], [right]) => left!.localeCompare(right!, "en")) });
}
