import { ApiError } from "../errors/api-error";
import { SchedulerError } from "@enoia/runtime-scheduler";
import { ExecutionError } from "./access";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  canonicalizeJson,
  hasDependencyCycle,
  sha256Hex,
  workflowIdSchema as id,
  workflowGraphV2Schema,
  V2_CAPABILITIES,
  V2_STAGES,
  V2_UNLOCK_ON,
} from "@enoia/workflow-engine";
import db from "../database";
import {
  userTable as users,
  apikeyTable as keys,
  sessionTable as sessions,
  taskTable as tasks,
  workspaceTable as workspaces,
  workspaceUserTable as members,
} from "../database/schema";
import {
  backendProfilesTable as profiles,
  artifactsTable as artifacts,
  artifactRevisionsTable as revisions,
  commandOutboxTable as outbox,
  commandReceiptsTable as receipts,
  dependencyContractsTable as contracts,
  pendingActionsTable as actions,
  workflowInstancesTable as instances,
  workflowRevisionsTable as workflows,
} from "../database/enoia-v2-schema";
import {
  authorized,
  authorizeProject,
  bad,
  checkRolePermission,
  rolePermitted,
  deliveryExecutionPermissions,
  decode,
  defineCommand,
} from "./v2-command-common";
export { decode } from "./v2-command-common";
import { validateGraph } from "./v2-workflow-validation";
import {
  phaseBCommands,
  executePhaseB,
  resolvePhaseBScope,
  authorizePhaseB,
} from "./v2-commands";
import { projectAccessCondition } from "../project-access/project-access-condition";
import { isBanActive } from "../utils/user-ban";
import { parsePermissions } from "../utils/verify-api-key";
import { satisfies, type PermissionMap } from "../utils/role-permissions";
import { assertProjectVisible, isWorkspaceManager } from "./access";
import type { EnoiaTransaction as Tx } from "./guards";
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

import {
  b2Commands,
  confirmStart,
  confirmSwitch,
  executeDelivery,
  type AfterCommit,
} from "./v2-actions";
import { approvalRole } from "./v2-acceptance";
import { artifactDependency, dependencyStatus, planStart, planSwitch } from "./v2-delivery-plan";
import { startInput, switchInput, type Scope } from "./v2-delivery-state";
import type { WriteScope } from "./v2-command-common";

const empty = z.strictObject({});
const epoch = z.int().nonnegative().optional();
const cutover = z.strictObject({ expectedEpoch: epoch });
const projection = cutover.extend({
  columns: z.partialRecord(z.enum(V2_STAGES), id).optional(),
});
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
  capabilities: z.array(z.enum(V2_CAPABILITIES)).max(V2_CAPABILITIES.length),
});
const validate = z.strictObject({
  graph: z.unknown().nonoptional(),
  mode: z.literal("structural_preview").optional(),
});
export const phaseACommands = {
  "workflow.graph.validate": defineCommand(
    "workflow.graph.validate",
    "allow",
    "workspace",
    validate,
  ),
  "delivery.project.inspect": defineCommand(
    "delivery.project.inspect",
    "allow",
    "project",
    empty,
  ),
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
    projection.extend({
      acknowledgePhaseALegacyTasks: z.literal(true).optional(),
    }),
  ),
  "dependency.contract.create": defineCommand(
    "dependency.contract.create",
    "ask",
    "project",
    dependency,
  ),
  "role.definition.draft": defineCommand(
    "role.definition.draft",
    "draft",
    "workspace",
    draft,
  ),
};
export const deliveryCommands = {
  ...phaseACommands,
  ...phaseBCommands,
  ...b2Commands,
};
function registered(
  commandId: string,
): commandId is keyof typeof deliveryCommands {
  return Object.hasOwn(deliveryCommands, commandId);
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
const hash = (value: unknown) => sha256Hex(canonicalizeJson(value));
const actionScope = (w: string, p: string, k: string) =>
  and(
    eq(actions.workspaceId, w),
    eq(actions.requestPrincipalKey, p),
    eq(actions.idempotencyKey, k),
  );
type Action = typeof actions.$inferSelect;
export async function foreignPersonalProfiles(
  tx: Tx,
  workspaceId: string,
  viewer: string,
) {
  const rows = await tx
    .select({ id: profiles.id })
    .from(profiles)
    .where(
      and(
        eq(profiles.workspaceId, workspaceId),
        eq(profiles.billingKind, "personal"),
        sql`${profiles.ownerUserId} is distinct from ${viewer}`,
      ),
    );
  return new Set(rows.map((p) => p.id));
}
export function publicAction(
  { initiatorCredentialId, requestPrincipalKey, ...action }: Action,
  viewerUserId: string,
  foreignPersonalProfileIds: ReadonlySet<string>,
) {
  const privateIds = new Set(foreignPersonalProfileIds);
  const foreign = (id: unknown) => typeof id === "string" && privateIds.has(id);
  const summary = z
    .record(z.string(), z.unknown())
    .parse(action.previewSummary);
  function projectBackend(raw: unknown) {
    const b = z.record(z.string(), z.unknown()).parse(raw);
    if (
      foreign(b.profileId) ||
      foreign(b.backendProfileId) ||
      foreign(b.targetBackendProfileId) ||
      (b.billingKind === "personal" &&
        (b.ownerUserId ?? b.billingOwner ?? action.initiatorUserId) !==
          viewerUserId)
    ) {
      for (const id of [
        b.profileId,
        b.backendProfileId,
        b.targetBackendProfileId,
      ])
        if (typeof id === "string") privateIds.add(id);
      return {
        kind: b.kind,
        dataBoundary: b.dataBoundary,
        billingKind: "personal",
      };
    }
    return b;
  }
  if (Array.isArray(summary.nodes))
    summary.nodes = summary.nodes.map(projectBackend);
  if (summary.targetBackend)
    summary.targetBackend = projectBackend(summary.targetBackend);
  if (
    foreign(summary.profileId) ||
    foreign(summary.backendProfileId) ||
    foreign(summary.targetBackendProfileId) ||
    (summary.billingKind === "personal" &&
      (summary.ownerUserId ??
        summary.billingOwner ??
        action.initiatorUserId) !== viewerUserId)
  ) {
    if (typeof summary.targetBackendProfileId === "string")
      privateIds.add(summary.targetBackendProfileId);
    for (const k of [
      "profileId",
      "backendProfileId",
      "targetBackendProfileId",
      "displayName",
      "model",
      "billingOwner",
      "ownerUserId",
    ])
      delete summary[k];
  }
  const payload = z
    .record(z.string(), z.unknown())
    .parse(action.canonicalPayload);
  if (foreign(payload.targetBackendProfileId))
    delete payload.targetBackendProfileId;
  if (payload.roleBackendOverrides)
    payload.roleBackendOverrides = Object.fromEntries(
      Object.entries(
        z.record(z.string(), z.string()).parse(payload.roleBackendOverrides),
      ).map(([k, v]) => [k, foreign(v) ? "[REDACTED_PERSONAL_BACKEND]" : v]),
    );
  return { ...action, previewSummary: summary, canonicalPayload: payload };
}
export function publicReceipt({
  id,
  command,
  pendingActionId,
  resultRef,
  actorChain,
  committedAt,
}: typeof receipts.$inferSelect) {
  return { id, command, pendingActionId, resultRef, actorChain, committedAt };
}
export const needsTaskRead = (command: string) => isAskCommand(command);
export async function mayReadTasks(
  tx: Tx,
  workspaceId: string,
  role: string,
  permissions: Principal["keyPermissions"],
) {
  const required = { project: ["read"], task: ["read"] };
  return (
    (!permissions || satisfies(permissions, required)) &&
    (await rolePermitted(tx, workspaceId, role, required))
  );
}
function pending(a: ReturnType<typeof publicAction>) {
  return {
    ...(a.command === "dependency.contract.create" ? {} : { action: a }),
    status: "pending_approval",
    actionId: a.id,
    reviewUrl: `/inbox/actions/${a.id}`,
    expiresAt: a.expiresAt,
    targetFingerprint: a.targetFingerprint,
    previewSummary: a.previewSummary,
  };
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
  preview = false,
) {
  const taskQuery = tx
    .select({
      id: tasks.id,
      title: tasks.title,
      statusRevision: tasks.statusRevision,
      version: sql<string>`xmin::text`,
    })
    .from(tasks)
    .where(
      and(
        eq(tasks.projectId, projectId),
        inArray(tasks.id, [p.upstreamTaskId, p.downstreamTaskId]),
      ),
    )
    .orderBy(tasks.id);
  const taskRows = await (preview ? taskQuery : taskQuery.for("share"));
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
type Prepared = {
  found: boolean;
  fingerprint: string;
  preview: object;
  execute: (
    approver: WriteScope & Scope,
    after: AfterCommit[],
  ) => Promise<object>;
};
type Prepare = (
  tx: Tx,
  s: WriteScope & Scope,
  raw: unknown,
  checkSession?: boolean,
  preview?: boolean,
) => Promise<Prepared>;
const askRegistry = {
  "dependency.contract.create": async (
    tx,
    s,
    raw,
    _checkSession = true,
    preview = false,
  ) => {
    const p = decode(dependency, raw),
      { workspaceId, projectId } = s;
    const writer = await assertV2WriterAllowedTx(
      tx,
      workspaceId,
      projectId,
      p.expectedEpoch,
      preview,
    );
    if (p.upstreamTaskId === p.downstreamTaskId)
      throw bad(409, "DEPENDENCY_CYCLE");
    const target = await dependencyTarget(tx, projectId, p, writer, preview);
    const upstream = target.found && p.unlockOn === "artifact_accepted"
      ? await artifactDependency(tx, s, p)
      : undefined;
    return {
      ...target,
      preview: { command: "dependency.contract.create", ...p },
      execute: async ({ userId }) => {
        const edges = await tx
          .select()
          .from(contracts)
          .where(
            and(
              eq(contracts.projectId, projectId!),
              inArray(contracts.status, ["active", "satisfied"]),
            ),
          );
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
            ...dependencyStatus(upstream?.satisfiedRevisionId ?? null),
            createdBy: userId,
          })
          .returning({ id: contracts.id });
        return { contractId: contract!.id };
      },
    };
  },
  "task.delivery.start": async (
    tx,
    s,
    raw,
    checkSession = true,
    preview = false,
  ) => {
    const p = decode(startInput, raw),
      plan = await planStart(
        tx,
        s,
        checkSession ? p : { ...p, sessionId: undefined },
        preview,
      );
    return {
      found: true,
      fingerprint: hash(plan),
      preview: plan,
      execute: (approver, after) => confirmStart(tx, approver, p, plan, after),
    };
  },
  "task.delivery.switch_backend": async (
    tx,
    s,
    raw,
    checkSession = true,
    preview = false,
  ) => {
    const p = decode(switchInput, raw),
      plan = await planSwitch(
        tx,
        s,
        checkSession ? p : { ...p, sessionId: undefined },
        preview,
      );
    return {
      found: true,
      fingerprint: hash(plan),
      preview: plan,
      execute: (approver, after) => confirmSwitch(tx, approver, p, plan, after),
    };
  },
} satisfies Record<string, Prepare>;
function isAskCommand(id: string): id is keyof typeof askRegistry {
  return Object.hasOwn(askRegistry, id);
}
function initiatorPermission(command: keyof typeof deliveryCommands): PermissionMap {
  if (command === "task.delivery.resume") return deliveryExecutionPermissions;
  if (isAskCommand(command))
    return command === "dependency.contract.create"
      ? { task: ["update"] }
      : deliveryExecutionPermissions;
  if (Object.hasOwn(phaseBCommands, command) || command.startsWith("task.acceptance."))
    return {};
  if (command === "attempt.reconcile_release") return { project: ["update"] };
  if (Object.hasOwn(b2Commands, command)) return { task: ["update"] };
  return { project: [deliveryCommands[command].tier === "allow" ? "read" : "update"] };
}
async function saveRoleDraft(
  tx: Tx,
  workspaceId: string,
  userId: string,
  p: z.infer<typeof draft>,
) {
  const contentText = canonicalizeJson(p),
    kind = "role_definition_draft";
  const [artifact] = await tx
    .insert(artifacts)
    .values({
      workspaceId,
      key: `draft/${p.key}/${randomUUID()}`,
      kind,
      createdBy: userId,
    })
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
  await tx
    .update(artifacts)
    .set({ currentRevisionId: revision!.id })
    .where(eq(artifacts.id, artifact!.id));
  return { artifactId: artifact!.id, revisionId: revision!.id };
}
export async function invokePhaseACommand(
  command: string,
  raw: unknown,
  principal: Principal,
) {
  if (!registered(command)) throw bad(404, "COMMAND_NOT_FOUND");
  const spec = deliveryCommands[command];
  if (spec.tier === "human_only") assertHumanInteractiveChain(principal.chain);
  const { workspaceId, projectId, idempotencyKey, payload } = decode(
    commandEnvelope,
    raw,
  );
  if (
    spec.scope !== "document" &&
    (spec.scope === "project") !== Boolean(projectId)
  )
    throw bad(400, "INVALID_SCOPE");
  if (spec.tier !== "allow" && !idempotencyKey)
    throw bad(400, "IDEMPOTENCY_KEY_REQUIRED");
  const request = spec.parse(payload);
  const userId = principal.chain.initiatorUserId!;
  const isB = Object.hasOwn(phaseBCommands, command);
  const after: AfterCommit[] = [];
  const response = await committed(async (tx) => {
    const memberRole = await authorized(
      tx,
      userId,
      workspaceId,
      spec.scope === "document" ? undefined : projectId,
      principal.keyPermissions,
      initiatorPermission(command),
      spec.tier === "allow",
    );
    const effectiveProject =
      spec.scope === "document"
        ? await resolvePhaseBScope(tx, workspaceId, projectId, request)
        : projectId;
    if (spec.scope === "document" && effectiveProject)
      await authorizeProject(tx, userId, workspaceId, effectiveProject);
    const scope = {
      workspaceId,
      userId,
      projectId: effectiveProject,
      memberRole,
      chain: principal.chain,
    };
    if (isB)
      await authorizePhaseB(tx, scope, request, principal.keyPermissions);
    if (request.command === "workflow.graph.validate")
      return {
        http: 200 as const,
        body: await validateGraph(tx, workspaceId, request.payload),
      };
    if (request.command === "delivery.project.inspect")
      return {
        http: 200 as const,
        body: {
          ...(await lockProjectWriterTx(tx, workspaceId, projectId!, true)),
          ...(await inspectProjectReconcileReadinessTx(
            tx,
            workspaceId,
            projectId!,
          )),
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
    if (
      oldReceipt &&
      request.command.startsWith("task.acceptance.") &&
      projectId &&
      "taskId" in request.payload
    ) {
      const [row] = await tx
        .select({ graph: workflows.graph })
        .from(instances)
        .innerJoin(workflows, eq(instances.workflowRevisionId, workflows.id))
        .where(
          and(
            eq(instances.projectId, projectId),
            eq(instances.taskId, request.payload.taskId),
          ),
        );
      const gate =
        row &&
        workflowGraphV2Schema
          .parse(row.graph)
          .nodes.find((n) => n.kind === "human_gate");
      if (!gate || !approvalRole(memberRole, gate))
        throw bad(403, "APPROVAL_REQUIRED");
    }
    if (oldReceipt) {
      if (request.command === "delivery.project.create_v2") {
        const { project } = decode(
          z.object({ project: z.object({ id }) }),
          oldReceipt.resultRef,
        );
        await authorizeProject(tx, userId, workspaceId, project.id, true);
      }
      return {
        http: 200 as const,
        body: {
          status: oldAction ? "confirmed" : "executed",
          receipt: publicReceipt(oldReceipt),
          result: oldReceipt.resultRef,
        },
      };
    }
    if (oldAction) {
      if (oldAction.status !== "pending")
        throw bad(
          oldAction.status === "expired" ? 410 : 409,
          `ACTION_${oldAction.status.toUpperCase()}`,
        );
      if (oldAction.expiresAt.getTime() <= Date.now()) {
        await tx
          .update(actions)
          .set({ status: "expired", decidedAt: new Date() })
          .where(eq(actions.id, oldAction.id));
        return { error: bad(410, "ACTION_EXPIRED") };
      }
      return {
        http: 202 as const,
        body: pending(
          publicAction(
            oldAction,
            userId,
            await foreignPersonalProfiles(tx, workspaceId, userId),
          ),
        ),
      };
    }
    if (
      request.command === "dependency.contract.create" ||
      request.command === "task.delivery.start" ||
      request.command === "task.delivery.switch_backend"
    ) {
      const p = request.payload;
      const target = await askRegistry[request.command](
        tx,
        { ...scope, projectId: projectId! },
        p,
      );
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
          sessionId: "sessionId" in p ? p.sessionId : undefined,
          previewSummary: {
            ...target.preview,
            ...(request.command === "dependency.contract.create"
              ? {}
              : { actorChain: scope.chain }),
          },
          targetFingerprint: target.fingerprint,
          payloadHash: requestHash,
          status: "pending",
          requestPrincipalKey: principal.key,
          idempotencyKey: k,
          expiresAt: new Date(Date.now() + 900000),
        })
        .returning();
      return {
        http: 202 as const,
        body: pending(
          publicAction(
            a!,
            userId,
            await foreignPersonalProfiles(tx, workspaceId, userId),
          ),
        ),
      };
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
      case "task.delivery.draft":
      case "task.delivery.resume":
      case "attempt.cancel":
      case "attempt.reconcile_release":
      case "task.acceptance.approve":
      case "task.acceptance.reject":
        result = await executeDelivery(
          tx,
          { ...scope, projectId: projectId! },
          request,
          after,
        );
        break;
      default:
        result = await executePhaseB(tx, scope, request);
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
    return {
      http: 200 as const,
      body: { status: "executed", receipt: publicReceipt(receipt), result },
    };
  });
  if (response.error) throw response.error;
  for (const effect of after)
    await effect().catch(() =>
      console.warn("Enoia post-commit delivery callback failed"),
    );
  return response;
}

export async function decidePhaseAAction(
  actionId: string,
  principal: Principal,
  decision: "confirm" | "cancel",
) {
  const after: AfterCommit[] = [];
  const result = await committed((tx) =>
    prepareDecisionTx(tx, actionId, principal, decision, after),
  );
  if (result.error) throw result.error;
  for (const effect of after)
    await effect().catch(() =>
      console.warn("Enoia post-commit delivery callback failed"),
    );
  return result.body;
}
async function prepareDecisionTx(
  tx: Tx,
  actionId: string,
  principal: Principal,
  decision: "confirm" | "cancel",
  after: AfterCommit[],
  preview = false,
) {
  assertHumanInteractiveChain(principal.chain);
  const userId = principal.chain.initiatorUserId;
  const [scope] = await tx
    .select({
      workspaceId: actions.workspaceId,
      projectId: actions.projectId,
      initiatorUserId: actions.initiatorUserId,
      credentialId: actions.initiatorCredentialId,
      authKind: actions.initiatorAuthKind,
    })
    .from(actions)
    .innerJoin(
      members,
      and(
        eq(members.workspaceId, actions.workspaceId),
        eq(members.userId, userId),
      ),
    )
    .where(eq(actions.id, actionId));
  if (!scope?.projectId) throw bad(404, "NOT_FOUND");
  const { workspaceId, projectId } = scope;
  // Discover the impersonator without a credential lock. Recheck it under that lock below.
  const [observed] =
    scope.authKind !== "api_key" && scope.credentialId && scope.initiatorUserId
      ? await tx
          .select({ admin: sessions.impersonatedBy })
          .from(sessions)
          .where(
            and(
              eq(sessions.id, scope.credentialId),
              eq(sessions.userId, scope.initiatorUserId),
            ),
          )
      : [];
  const workspaceQuery = tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  await (preview ? workspaceQuery : workspaceQuery.for("share"));
  const participants = [
    ...new Set([
      userId,
      ...(scope.initiatorUserId ? [scope.initiatorUserId] : []),
    ]),
  ];
  const userIds = [
    ...new Set([...participants, ...(observed?.admin ? [observed.admin] : [])]),
  ];
  const userQuery = tx
    .select({
      id: users.id,
      banned: users.banned,
      banExpires: users.banExpires,
    })
    .from(users)
    .where(inArray(users.id, userIds))
    .orderBy(users.id);
  const lockedUsers = await (preview ? userQuery : userQuery.for("share"));
  const memberQuery = tx
    .select({ userId: members.userId, role: members.role })
    .from(members)
    .where(
      and(
        eq(members.workspaceId, workspaceId),
        inArray(members.userId, participants),
      ),
    )
    .orderBy(members.userId);
  const membership = await (preview ? memberQuery : memberQuery.for("share"));
  if (!membership.some((m) => m.userId === userId)) throw bad(403, "FORBIDDEN");
  const role = await authorized(
    tx,
    userId,
    workspaceId,
    projectId,
    principal.keyPermissions,
    decision === "confirm" ? { project: ["update"] } : { project: ["read"] },
    preview ? "preview" : false,
  );
  const writer = await lockProjectWriterTx(
    tx,
    workspaceId,
    projectId,
    false,
    preview,
  );
  const query = tx.select().from(actions).where(eq(actions.id, actionId));
  const [a] = await (preview ? query : query.for("update"));
  if (!a || !isAskCommand(a.command) || a.policyVersion !== 1)
    throw bad(409, "UNSUPPORTED_ACTION");
  if (
    decision === "confirm" &&
    a.command !== "dependency.contract.create" &&
    !isWorkspaceManager(role)
  )
    throw bad(403, "APPROVAL_REQUIRED");
  if (
    a.workspaceId !== workspaceId ||
    a.projectId !== projectId ||
    a.initiatorUserId !== scope.initiatorUserId
  )
    throw bad(409, "ACTION_STALE");
  if (
    decision === "cancel" &&
    a.initiatorUserId !== userId &&
    !isWorkspaceManager(role)
  )
    throw bad(403, "FORBIDDEN");
  if (
    needsTaskRead(a.command) &&
    !(await mayReadTasks(tx, workspaceId, role, principal.keyPermissions))
  )
    throw bad(403, "FORBIDDEN");
  const foreign = await foreignPersonalProfiles(tx, workspaceId, userId);
  if (decision === "confirm" && a.status === "confirmed") {
    const [receipt] = await tx
      .select()
      .from(receipts)
      .where(eq(receipts.pendingActionId, a.id));
    if (!receipt) throw new Error("Confirmed action has no receipt");
    return {
      body: {
        status: "confirmed",
        action: publicAction(a, userId, foreign),
        receipt: publicReceipt(receipt),
      },
    };
  }
  if (a.status !== "pending")
    throw bad(
      a.status === "expired" ? 410 : 409,
      `ACTION_${a.status.toUpperCase()}`,
    );
  const finish = async (status: Action["status"]) =>
    (
      await tx
        .update(actions)
        .set({ status, decidedBy: userId, decidedAt: new Date() })
        .where(eq(actions.id, a.id))
        .returning()
    )[0]!;
  if (a.expiresAt.getTime() <= Date.now()) {
    if (!preview) await finish("expired");
    return { error: bad(410, "ACTION_EXPIRED") };
  }
  if (decision === "cancel") {
    const cancelled = await finish("cancelled");
    return {
      body: {
        status: "cancelled",
        action: publicAction(cancelled, userId, foreign),
      },
    };
  }
  // The confirmer authorizes the execution turn, independently of the requester.
  if (a.command !== "dependency.contract.create")
    await checkRolePermission(tx, workspaceId, role, deliveryExecutionPermissions, !preview);
  const credentialId = a.initiatorCredentialId;
  const revoked = () => bad(403, "INITIATOR_CREDENTIAL_REVOKED");
  if (!credentialId || !a.initiatorUserId) throw revoked();
  const sessionScope = and(
    eq(sessions.id, credentialId),
    eq(sessions.userId, a.initiatorUserId),
  );
  if (lockedUsers.length !== userIds.length || lockedUsers.some(isBanActive))
    throw revoked();
  const initiator = membership.find((m) => m.userId === a.initiatorUserId);
  if (!initiator) throw bad(403, "FORBIDDEN");
  let permissions: PermissionMap | null = null;
  if (a.initiatorAuthKind === "api_key") {
    const keyQuery = tx
      .select({
        enabled: keys.enabled,
        expiresAt: keys.expiresAt,
        permissions: keys.permissions,
      })
      .from(keys)
      .where(
        and(
          eq(keys.id, credentialId),
          sql`coalesce(${keys.referenceId}, ${keys.userId}) = ${a.initiatorUserId}`,
        ),
      );
    const [key] = await (preview ? keyQuery : keyQuery.for("share"));
    if (!key?.enabled || (key.expiresAt && key.expiresAt <= new Date()))
      throw revoked();
    permissions = parsePermissions(key.permissions);
  } else {
    const sessionQuery = tx
      .select({ expiresAt: sessions.expiresAt, admin: sessions.impersonatedBy })
      .from(sessions)
      .where(sessionScope);
    const [session] = await (preview
      ? sessionQuery
      : sessionQuery.for("share"));
    if (
      !session ||
      session.admin !== observed?.admin ||
      (a.initiatorAuthKind === "impersonated") !== Boolean(session.admin) ||
      session.expiresAt <= new Date()
    )
      throw revoked();
  }
  const permission = initiatorPermission(a.command);
  if (permissions && !satisfies(permissions, permission))
    throw bad(403, "FORBIDDEN");
  await assertProjectVisible(a.initiatorUserId, projectId, tx);
  await checkRolePermission(tx, workspaceId, initiator.role, permission, !preview);
  const sessionAuthKind = decode(
    z.enum([
      "human_interactive",
      "api_key",
      "device_session",
      "mcp_oauth",
      "impersonated",
    ]),
    a.initiatorAuthKind,
  );
  const delegated = z
    .object({
      actorChain: z.object({
        delegateType: z.literal("steward"),
        delegateId: id,
      }),
    })
    .safeParse(a.previewSummary);
  const chain: ActorChain = {
    ...principal.chain,
    sessionAuthKind,
    initiatorUserId: a.initiatorUserId,
    approverUserId: userId,
    ...(delegated.success ? delegated.data.actorChain : {}),
  };
  const requester = {
    workspaceId,
    projectId,
    userId: a.initiatorUserId,
    memberRole: initiator.role,
    chain,
  };
  if (writer.writerMode !== "v2") {
    if (!preview) await finish("conflict");
    return { error: bad(409, "ACTION_STALE") };
  }
  const target = await askRegistry[a.command](
    tx,
    requester,
    a.canonicalPayload,
    true,
    preview,
  );
  if (!target.found || target.fingerprint !== a.targetFingerprint) {
    if (!preview) await finish("conflict");
    return { error: bad(409, "ACTION_STALE") };
  }
  if (a.command !== "dependency.contract.create" && userId !== requester.userId)
    await askRegistry[a.command](
      tx,
      { ...requester, userId },
      a.canonicalPayload,
      false,
      preview,
    );
  if (preview) return { body: { status: "confirmable" } };
  await markFirstV2WriteTx(tx, workspaceId, projectId);
  const resultRef = await target.execute(
    { ...requester, userId, memberRole: role },
    after,
  );
  const action = await finish("confirmed");
  const receipt = await saveReceipt(tx, {
    workspaceId,
    command: a.command,
    pendingActionId: a.id,
    principalKey: a.requestPrincipalKey,
    idempotencyKey: a.idempotencyKey,
    requestHash: a.payloadHash,
    actorChain: chain,
    resultRef,
  });
  return {
    body: {
      status: "confirmed",
      action: publicAction(action, userId, foreign),
      receipt: publicReceipt(receipt),
    },
  };
}
/** Uses the confirmation checks on one transaction snapshot, without consuming an action. */
export async function confirmationBlockedReason(
  tx: Tx,
  actionId: string,
  principal: Principal,
) {
  try {
    const result = await prepareDecisionTx(
      tx,
      actionId,
      principal,
      "confirm",
      [],
      true,
    );
    return result.error?.code ?? null;
  } catch (e) {
    if (
      e instanceof ApiError ||
      e instanceof SchedulerError ||
      e instanceof ExecutionError
    )
      return e.code;
    throw e;
  }
}
export async function listPhaseAActions(
  workspaceId: string,
  principal: Principal,
) {
  const userId = principal.chain.initiatorUserId!;
  return db.transaction(async (tx) => {
    const role = await authorized(
      tx,
      userId,
      workspaceId,
      undefined,
      principal.keyPermissions,
      { project: ["read"] },
      true,
    );
    const taskRead = await mayReadTasks(
      tx,
      workspaceId,
      role,
      principal.keyPermissions,
    );
    const foreign = await foreignPersonalProfiles(tx, workspaceId, userId);
    return tx
      .select()
      .from(actions)
      .where(
        and(
          eq(actions.workspaceId, workspaceId),
          eq(actions.status, "pending"),
          or(
            isNull(actions.projectId),
            projectAccessCondition(userId, actions.projectId),
          ),
        ),
      )
      .orderBy(actions.createdAt, actions.id)
      .then((rows) =>
        rows
          .filter((a) => taskRead || !needsTaskRead(a.command))
          .map((a) => publicAction(a, userId, foreign)),
      );
  });
}
