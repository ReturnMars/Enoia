import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  canonicalizeJson,
  hasDependencyCycle,
  sha256Hex,
  validateWorkflowGraphV2,
  parseWorkflowGraphV2,
  validateParsedWorkflowGraphV2,
  workflowIdSchema as id,
  V2_CAPABILITIES,
  V2_STAGES,
  V2_UNLOCK_ON,
} from "@orbyt/workflow-engine";
import db from "../database";
import {
  userTable as users,
  apikeyTable as keys,
  sessionTable as sessions,
  projectTable as projects,
  taskTable as tasks,
  workspaceTable as workspaces,
  workspaceUserTable as members,
} from "../database/schema";
import {
  artifactsTable as artifacts,
  artifactRevisionsTable as revisions,
  commandOutboxTable as outbox,
  commandReceiptsTable as receipts,
  dependencyContractsTable as contracts,
  pendingActionsTable as actions,
  rolesTable as roles,
  roleRevisionsTable as roleVersions,
} from "../database/orbyt-v2-schema";
import { ApiError } from "../errors/api-error";
import { projectAccessCondition } from "../project-access/project-access-condition";
import { roleHasWorkspacePermission } from "../utils/require-workspace-permission";
import { isBanActive } from "../utils/user-ban";
import { parsePermissions } from "../utils/verify-api-key";
import { satisfies, type PermissionMap } from "../utils/role-permissions";
import {
  assertProjectActive,
  assertProjectVisible,
  assertWorkspaceActive,
  isWorkspaceManager,
} from "./access";
import type { OrbytTransaction as Tx } from "./guards";
import { assertHumanInteractiveChain, type ActorChain } from "./v2-actor-chain";
import {
  abortProjectDrainTx,
  assertV2WriterAllowedTx,
  beginProjectDrainTx,
  enableV2ProjectTx,
  inspectProjectReconcileReadinessTx,
  lockProjectWriterTx,
  markFirstV2WriteTx,
  switchProjectToV2Tx,
} from "./v2-project-writer";

const empty = z.strictObject({});
const epoch = z.int().nonnegative().optional();
const cutover = z.strictObject({ expectedEpoch: epoch });
const projection = cutover.extend({ columns: z.partialRecord(z.enum(V2_STAGES), id).optional() });
const dependency = z
  .strictObject({
    upstreamTaskId: id,
    downstreamTaskId: id,
    outputPort: id,
    unlockOn: z.enum(V2_UNLOCK_ON),
    repoId: id.optional(),
    targetRef: id.optional(),
    expectedEpoch: epoch,
  })
  .refine(
    (p) => p.unlockOn !== "pr_merged" || !!(p.repoId && p.targetRef),
    "Merge contracts require repository and target ref",
  );
const draft = z.strictObject({
  key: id,
  responsibilities: z
    .string()
    .trim()
    .min(1)
    .max(16000)
    .refine((s) => !s.includes("\0")),
  capabilities: z.array(z.enum(V2_CAPABILITIES)).max(7),
});
const validate = z.strictObject({
  graph: z.unknown().nonoptional(),
  mode: z.literal("structural_preview").optional(),
});
function defineCommand<const K extends string, T>(
  command: K,
  tier: "allow" | "ask" | "draft" | "human_only",
  scope: "project" | "workspace",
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
export const phaseACommands = {
  "workflow.graph.validate": defineCommand("workflow.graph.validate", "allow", "workspace", validate),
  "delivery.project.inspect": defineCommand("delivery.project.inspect", "allow", "project", empty),
  "delivery.project.enable_v2": defineCommand(
    "delivery.project.enable_v2",
    "human_only",
    "project",
    projection,
  ),
  "delivery.project.begin_drain": defineCommand(
    "delivery.project.begin_drain",
    "human_only",
    "project",
    cutover,
  ),
  "delivery.project.abort_drain": defineCommand(
    "delivery.project.abort_drain",
    "human_only",
    "project",
    cutover,
  ),
  "delivery.project.switch_v2": defineCommand(
    "delivery.project.switch_v2",
    "human_only",
    "project",
    projection.extend({ acknowledgePhaseALegacyTasks: z.literal(true).optional() }),
  ),
  "dependency.contract.create": defineCommand("dependency.contract.create", "ask", "project", dependency),
  "role.definition.draft": defineCommand("role.definition.draft", "draft", "workspace", draft),
};
function registered(commandId: string): commandId is keyof typeof phaseACommands {
  return Object.hasOwn(phaseACommands, commandId);
}
export const commandEnvelope = z.strictObject({
  workspaceId: id,
  projectId: id.optional(),
  idempotencyKey: id.optional(),
  payload: z.unknown().nonoptional(),
});
export type Principal = {
  chain: ActorChain;
  key: string;
  credentialId: string | null;
  keyPermissions?: PermissionMap | null | undefined;
};
const bad = (status: 400 | 403 | 404 | 409 | 410, code: string) =>
  new ApiError(status, { code, message: code });
export function decode<T>(schema: z.ZodType<T>, raw: unknown): T {
  const value = schema.safeParse(raw);
  if (!value.success) throw bad(400, "INVALID_REQUEST");
  return value.data;
}
const hash = (value: unknown) => sha256Hex(canonicalizeJson(value));
const actionScope = (w: string, p: string, k: string) =>
  and(eq(actions.workspaceId, w), eq(actions.requestPrincipalKey, p), eq(actions.idempotencyKey, k));
type Action = typeof actions.$inferSelect;
function pending(a: Action) {
  return {
    status: "pending_approval",
    actionId: a.id,
    reviewUrl: `/inbox/actions/${a.id}`,
    expiresAt: a.expiresAt,
    targetFingerprint: a.targetFingerprint,
    previewSummary: a.previewSummary,
  };
}
async function authorized(
  tx: Tx,
  userId: string,
  workspaceId: string,
  projectId: string | undefined,
  keyPermissions: PermissionMap | null | undefined,
  permission: PermissionMap,
  readOnly = false,
) {
  const [workspace] = await tx
    .select({ archived: workspaces.archivedAt })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for("share");
  if (!workspace) throw bad(404, "NOT_FOUND");
  const [member] = await tx
    .select({ role: members.role })
    .from(members)
    .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)))
    .for("share");
  if (!member || (keyPermissions && !satisfies(keyPermissions, permission))) throw bad(403, "FORBIDDEN");
  if (projectId) {
    const [project] = await tx
      .select({ archived: projects.archivedAt })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
      .for(readOnly ? "key share" : "update");
    if (!project) throw bad(404, "NOT_FOUND");
    await assertProjectVisible(userId, projectId, tx);
    assertProjectActive(project.archived);
  }
  assertWorkspaceActive(workspace.archived);
  await checkRolePermission(tx, workspaceId, member.role, permission);
  return member.role;
}
async function checkRolePermission(tx: Tx, workspaceId: string, role: string, permission: PermissionMap) {
  if (!isWorkspaceManager(role) && !(await roleHasWorkspacePermission(workspaceId, role, permission, tx)))
    throw bad(403, "FORBIDDEN");
}
const committed = <T>(work: (tx: Tx) => Promise<T>) =>
  db.transaction(async (tx) => {
    const result = await work(tx);
    await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
    return result;
  });
async function saveReceipt(tx: Tx, values: typeof receipts.$inferInsert) {
  const [receipt] = await tx.insert(receipts).values(values).returning();
  await tx.insert(outbox).values({
    workspaceId: values.workspaceId,
    receiptId: receipt!.id,
    effectKey: "committed",
    kind: "command.committed",
    state: "pending",
    payloadRef: { receiptId: receipt!.id },
  });
  return receipt!;
}
async function dependencyTarget(
  tx: Tx,
  projectId: string,
  p: z.infer<typeof dependency>,
  writer: { writerMode: string; writerEpoch: number },
) {
  const taskRows = await tx
    .select({
      id: tasks.id,
      title: tasks.title,
      statusRevision: tasks.statusRevision,
      version: sql<string>`xmin::text`,
    })
    .from(tasks)
    .where(and(eq(tasks.projectId, projectId), inArray(tasks.id, [p.upstreamTaskId, p.downstreamTaskId])))
    .orderBy(tasks.id)
    .for("share");
  return {
    found: taskRows.length === 2,
    fingerprint: hash({
      projectId,
      ...p,
      writerMode: writer.writerMode,
      writerEpoch: writer.writerEpoch,
      tasks: taskRows,
    }),
  };
}
async function saveRoleDraft(tx: Tx, workspaceId: string, userId: string, p: z.infer<typeof draft>) {
  const contentText = canonicalizeJson(p),
    kind = "role_definition_draft";
  const [artifact] = await tx
    .insert(artifacts)
    .values({ workspaceId, key: `draft/${p.key}/${randomUUID()}`, kind, createdBy: userId })
    .returning({ id: artifacts.id });
  const [revision] = await tx
    .insert(revisions)
    .values({
      workspaceId,
      artifactId: artifact!.id,
      revisionNo: 1,
      kind,
      mimeType: "application/json",
      sha256: sha256Hex(contentText),
      bytes: BigInt(Buffer.byteLength(contentText)),
      contentText,
      createdBy: userId,
      extractionStatus: "not_applicable",
    })
    .returning({ id: revisions.id });
  await tx.update(artifacts).set({ currentRevisionId: revision!.id }).where(eq(artifacts.id, artifact!.id));
  return { artifactId: artifact!.id, revisionId: revision!.id };
}
async function validateGraph(tx: Tx, workspaceId: string, p: z.infer<typeof validate>) {
  if (p.mode === "structural_preview")
    return { ...validateWorkflowGraphV2(p.graph), validationMode: "structural_only", publishable: false };
  const parsed = parseWorkflowGraphV2(p.graph);
  if (!parsed.ok) return parsed;
  const referenced = [
    ...new Set(
      parsed.graph.nodes.flatMap((n) => ("roleRevisionId" in n.owner ? [n.owner.roleRevisionId] : [])),
    ),
  ];
  const rows = !referenced.length ? [] : await tx
    .select({ id: roleVersions.id, key: roles.key, capabilities: roles.hardCapabilityCeiling })
    .from(roleVersions)
    .innerJoin(roles, and(eq(roles.id, roleVersions.roleId), eq(roles.workspaceId, roleVersions.workspaceId)))
    .where(
      and(
        eq(roleVersions.workspaceId, workspaceId),
        isNull(roles.revokedAt),
        inArray(roleVersions.id, referenced),
      ),
    );
  return validateParsedWorkflowGraphV2(parsed.graph, {
    roleCeilings: Object.fromEntries(rows.map((r) => [r.id, r.capabilities])),
    roleKeysByRevision: Object.fromEntries(rows.map((r) => [r.id, r.key])),
  });
}
export async function invokePhaseACommand(command: string, raw: unknown, principal: Principal) {
  if (!registered(command)) throw bad(404, "COMMAND_NOT_FOUND");
  const spec = phaseACommands[command];
  if (spec.tier === "human_only") assertHumanInteractiveChain(principal.chain);
  const { workspaceId, projectId, idempotencyKey, payload } = decode(commandEnvelope, raw);
  if ((spec.scope === "project") !== Boolean(projectId)) throw bad(400, "INVALID_SCOPE");
  if (spec.tier !== "allow" && !idempotencyKey) throw bad(400, "IDEMPOTENCY_KEY_REQUIRED");
  const request = spec.parse(payload);
  const userId = principal.chain.initiatorUserId!;
  const permission: PermissionMap =
    spec.tier === "allow"
      ? { project: ["read"] }
      : spec.tier === "ask"
        ? { task: ["update"] }
        : { project: ["update"] };
  const response = await committed(async (tx) => {
    await authorized(
      tx,
      userId,
      workspaceId,
      projectId,
      principal.keyPermissions,
      permission,
      spec.tier === "allow",
    );
    if (request.command === "workflow.graph.validate")
      return { http: 200 as const, body: await validateGraph(tx, workspaceId, request.payload) };
    if (request.command === "delivery.project.inspect")
      return {
        http: 200 as const,
        body: {
          ...(await lockProjectWriterTx(tx, workspaceId, projectId!, true)),
          ...(await inspectProjectReconcileReadinessTx(tx, workspaceId, projectId!)),
        },
      };
    const requestHash = hash({
        command,
        workspaceId,
        projectId: projectId ?? null,
        payload: request.payload,
      }),
      k = idempotencyKey!;
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${canonicalizeJson([workspaceId, principal.key, k])},0))`,
    );
    const [oldReceipt] = await tx
      .select()
      .from(receipts)
      .where(
        and(
          eq(receipts.workspaceId, workspaceId),
          eq(receipts.principalKey, principal.key),
          eq(receipts.idempotencyKey, k),
        ),
      );
    const [oldAction] = await tx
      .select()
      .from(actions)
      .where(actionScope(workspaceId, principal.key, k));
    if (
      (oldAction && oldAction.payloadHash !== requestHash) ||
      (oldReceipt && oldReceipt.requestHash !== requestHash)
    )
      throw bad(409, "IDEMPOTENCY_CONFLICT");
    if (oldReceipt)
      return {
        http: 200 as const,
        body: {
          status: oldAction ? "confirmed" : "executed",
          receipt: oldReceipt,
          result: oldReceipt.resultRef,
        },
      };
    if (oldAction) {
      if (oldAction.status !== "pending")
        throw bad(oldAction.status === "expired" ? 410 : 409, `ACTION_${oldAction.status.toUpperCase()}`);
      if (oldAction.expiresAt.getTime() <= Date.now()) {
        await tx
          .update(actions)
          .set({ status: "expired", decidedAt: new Date() })
          .where(eq(actions.id, oldAction.id));
        return { error: bad(410, "ACTION_EXPIRED") };
      }
      return { http: 202 as const, body: pending(oldAction) };
    }
    if (request.command === "dependency.contract.create") {
      const p = request.payload;
      const writer = await assertV2WriterAllowedTx(tx, workspaceId, projectId!, p.expectedEpoch);
      if (p.upstreamTaskId === p.downstreamTaskId) throw bad(409, "DEPENDENCY_CYCLE");
      const target = await dependencyTarget(tx, projectId!, p, writer);
      if (!target.found) throw bad(404, "NOT_FOUND");
      await markFirstV2WriteTx(tx, workspaceId, projectId!);
      const [a] = await tx
        .insert(actions)
        .values({
          workspaceId,
          projectId,
          initiatorUserId: userId,
          initiatorAuthKind: principal.chain.sessionAuthKind,
          initiatorCredentialId: principal.credentialId,
          command,
          policyTier: "ask",
          policyVersion: 1,
          canonicalPayload: p,
          previewSummary: { command, ...p },
          targetFingerprint: target.fingerprint,
          payloadHash: requestHash,
          status: "pending",
          requestPrincipalKey: principal.key,
          idempotencyKey: k,
          expiresAt: new Date(Date.now() + 900000),
        })
        .returning();
      return { http: 202 as const, body: pending(a!) };
    }
    const args = { workspaceId, projectId: projectId!, userId };
    let result;
    switch (request.command) {
      case "delivery.project.enable_v2":
        result = await enableV2ProjectTx(tx, { ...args, ...request.payload });
        break;
      case "delivery.project.begin_drain":
        result = await beginProjectDrainTx(tx, { ...args, ...request.payload });
        break;
      case "delivery.project.abort_drain":
        result = await abortProjectDrainTx(tx, { ...args, ...request.payload });
        break;
      case "delivery.project.switch_v2":
        result = await switchProjectToV2Tx(tx, { ...args, ...request.payload });
        break;
      case "role.definition.draft":
        result = await saveRoleDraft(tx, workspaceId, userId, request.payload);
        break;
    }
    const receipt = await saveReceipt(tx, {
      workspaceId,
      command,
      principalKey: principal.key,
      idempotencyKey: k,
      requestHash,
      actorChain: principal.chain,
      resultRef: result,
    });
    return { http: 200 as const, body: { status: "executed", receipt, result } };
  });
  if (response.error) throw response.error;
  return response;
}

export async function decidePhaseAAction(
  actionId: string,
  principal: Principal,
  decision: "confirm" | "cancel",
) {
  assertHumanInteractiveChain(principal.chain);
  const userId = principal.chain.initiatorUserId;
  const result = await committed(async (tx) => {
    const [scope] = await tx
      .select({ workspaceId: actions.workspaceId, projectId: actions.projectId, initiatorUserId: actions.initiatorUserId,
        credentialId: actions.initiatorCredentialId, authKind: actions.initiatorAuthKind })
      .from(actions)
      .innerJoin(members, and(eq(members.workspaceId, actions.workspaceId), eq(members.userId, userId)))
      .where(eq(actions.id, actionId));
    if (!scope?.projectId) throw bad(404, "NOT_FOUND");
    const { workspaceId, projectId } = scope;
    // Discover the impersonator without a credential lock. Recheck it under that lock below.
    const [observed] = scope.authKind !== "api_key" && scope.credentialId && scope.initiatorUserId
      ? await tx.select({ admin: sessions.impersonatedBy }).from(sessions)
          .where(and(eq(sessions.id, scope.credentialId), eq(sessions.userId, scope.initiatorUserId))) : [];
    await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).for("share");
    const participants = [...new Set([userId, ...(scope.initiatorUserId ? [scope.initiatorUserId] : [])])];
    const userIds = [...new Set([...participants, ...(observed?.admin ? [observed.admin] : [])])];
    const lockedUsers = await tx.select({ id: users.id, banned: users.banned, banExpires: users.banExpires })
      .from(users).where(inArray(users.id, userIds)).orderBy(users.id).for("share");
    const membership = await tx.select({ userId: members.userId, role: members.role }).from(members)
      .where(and(eq(members.workspaceId, workspaceId), inArray(members.userId, participants)))
      .orderBy(members.userId).for("share");
    if (!membership.some(m => m.userId === userId)) throw bad(403, "FORBIDDEN");
    const role = await authorized(tx, userId, workspaceId, projectId, principal.keyPermissions,
      decision === "confirm" ? { project: ["update"] } : { project: ["read"] });
    const writer = await lockProjectWriterTx(tx, workspaceId, projectId);
    const [a] = await tx.select().from(actions).where(eq(actions.id, actionId)).for("update");
    if (!a || a.command !== "dependency.contract.create" || a.policyVersion !== 1)
      throw bad(409, "UNSUPPORTED_ACTION");
    if (a.workspaceId !== workspaceId || a.projectId !== projectId || a.initiatorUserId !== scope.initiatorUserId)
      throw bad(409, "ACTION_STALE");
    if (decision === "cancel" && a.initiatorUserId !== userId && !isWorkspaceManager(role))
      throw bad(403, "FORBIDDEN");
    if (decision === "confirm" && a.status === "confirmed") {
      const [receipt] = await tx.select().from(receipts).where(eq(receipts.pendingActionId, a.id));
      if (!receipt) throw new Error("Confirmed action has no receipt");
      return { body: { status: "confirmed", action: a, receipt } };
    }
    if (a.status !== "pending")
      throw bad(a.status === "expired" ? 410 : 409, `ACTION_${a.status.toUpperCase()}`);
    const finish = async (status: Action["status"]) =>
      (
        await tx
          .update(actions)
          .set({ status, decidedBy: userId, decidedAt: new Date() })
          .where(eq(actions.id, a.id))
          .returning()
      )[0]!;
    if (a.expiresAt.getTime() <= Date.now()) {
      await finish("expired");
      return { error: bad(410, "ACTION_EXPIRED") };
    }
    if (decision === "cancel") return { body: { status: "cancelled", action: await finish("cancelled") } };
    const p = decode(dependency, a.canonicalPayload);
    const target = await dependencyTarget(tx, projectId!, p, writer);
    if (!target.found || target.fingerprint !== a.targetFingerprint || writer.writerMode !== "v2") {
      await finish("conflict");
      return { error: bad(409, "ACTION_STALE") };
    }
    const credentialId = a.initiatorCredentialId;
    const revoked = () => bad(403, "INITIATOR_CREDENTIAL_REVOKED");
    if (!credentialId || !a.initiatorUserId) throw revoked();
    const sessionScope = and(eq(sessions.id, credentialId), eq(sessions.userId, a.initiatorUserId));
    if (lockedUsers.length !== userIds.length || lockedUsers.some(isBanActive)) throw revoked();
    const initiator = membership.find(m => m.userId === a.initiatorUserId);
    if (!initiator) throw bad(403, "FORBIDDEN");
    let permissions: PermissionMap | null = null;
    if (a.initiatorAuthKind === "api_key") {
      const [key] = await tx
        .select({ enabled: keys.enabled, expiresAt: keys.expiresAt, permissions: keys.permissions })
        .from(keys)
        .where(
          and(
            eq(keys.id, credentialId),
            sql`coalesce(${keys.referenceId}, ${keys.userId}) = ${a.initiatorUserId}`,
          ),
        )
        .for("share");
      if (!key?.enabled || (key.expiresAt && key.expiresAt <= new Date())) throw revoked();
      permissions = parsePermissions(key.permissions);
    } else {
      const [session] = await tx
        .select({ expiresAt: sessions.expiresAt, admin: sessions.impersonatedBy })
        .from(sessions)
        .where(sessionScope)
        .for("share");
      if (!session || session.admin !== observed?.admin || (a.initiatorAuthKind === "impersonated") !== Boolean(session.admin) || session.expiresAt <= new Date()) throw revoked();
    }
    const permission = { task: ["update"] };
    if (permissions && !satisfies(permissions, permission)) throw bad(403, "FORBIDDEN");
    await assertProjectVisible(a.initiatorUserId, projectId, tx);
    await checkRolePermission(tx, workspaceId, initiator.role, permission);
    const edges = await tx
      .select()
      .from(contracts)
      .where(and(eq(contracts.projectId, projectId!), inArray(contracts.status, ["active", "satisfied"])));
    if (hasDependencyCycle(edges, p)) throw bad(409, "DEPENDENCY_CYCLE");
    const duplicate = await tx
      .select({ id: contracts.id })
      .from(contracts)
      .where(
        and(
          eq(contracts.projectId, projectId!),
          eq(contracts.upstreamTaskId, p.upstreamTaskId),
          eq(contracts.downstreamTaskId, p.downstreamTaskId),
          inArray(contracts.status, ["active", "satisfied"]),
          eq(contracts.outputPort, p.outputPort),
          eq(contracts.unlockOn, p.unlockOn),
        ),
      )
      .limit(1);
    if (duplicate.length) throw bad(409, "DEPENDENCY_EXISTS");
    await markFirstV2WriteTx(tx, workspaceId, projectId);
    const [contract] = await tx
      .insert(contracts)
      .values({
        workspaceId,
        projectId: projectId!,
        upstreamTaskId: p.upstreamTaskId,
        downstreamTaskId: p.downstreamTaskId,
        outputPort: p.outputPort,
        unlockOn: p.unlockOn,
        repoId: p.repoId,
        targetRef: p.targetRef,
        status: "active",
        createdBy: userId,
      })
      .returning({ id: contracts.id });
    const action = await finish("confirmed");
    const sessionAuthKind = decode(
      z.enum(["human_interactive", "api_key", "device_session", "mcp_oauth", "impersonated"]),
      a.initiatorAuthKind,
    );
    const receipt = await saveReceipt(tx, {
      workspaceId,
      command: a.command,
      pendingActionId: a.id,
      principalKey: a.requestPrincipalKey,
      idempotencyKey: a.idempotencyKey,
      requestHash: a.payloadHash,
      actorChain: {
        ...principal.chain,
        sessionAuthKind,
        initiatorUserId: a.initiatorUserId,
        approverUserId: userId,
      },
      resultRef: { contractId: contract!.id },
    });
    return { body: { status: "confirmed", action, receipt } };
  });
  if (result.error) throw result.error;
  return result.body;
}
export async function listPhaseAActions(workspaceId: string, principal: Principal) {
  const userId = principal.chain.initiatorUserId!;
  return db.transaction(async (tx) => {
    await authorized(tx, userId, workspaceId, undefined, principal.keyPermissions, { project: ["read"] });
    return tx
      .select()
      .from(actions)
      .where(
        and(
          eq(actions.workspaceId, workspaceId),
          eq(actions.status, "pending"),
          or(isNull(actions.projectId), projectAccessCondition(userId, actions.projectId)),
        ),
      )
      .orderBy(actions.createdAt, actions.id);
  });
}
