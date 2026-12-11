/** Entry → command → guard (all checks share the mutation transaction).
 * REST + MCP create/duplicate/import → createTaskTx / duplicateTask / importTasks → legacy(project).
 * REST + MCP patch/status/fields/reorder/bulk/delete/recurrence → native controller → legacy(locked tasks/projects).
 * moveTask → legacy(source AND destination); create/delete relation → legacy(both endpoints).
 * GitHub import page, issue-opened hooks, Tangled, structured import → legacy(project).
 * Gitea/GitLab imports + linked webhook edits → withIntegrationTask → legacy(integration's locked project).
 * Resume-sync → validate before provider dispatch and before commit → legacy(project).
 * Chat create/confirm, acceptance, project binding/workflow/templates and deleteProject → legacy(project).
 * Manual/chat/automatic dispatch → PgStore.queueRunTx + commitRunStartTransaction → legacy(project).
 * Background waiting-state writes → updateLegacyRouting → legacy(project). Existing run reporting/release
 * remains available during drain; unfinished Git delivery blocks switch until reconciled.
 * Column CRUD/order, field definitions/order, workflow rules, draft assets → legacy(parent project).
 * Comment/activity, time entry, external link, field value, finalized task assets → legacy(locked task).
 * Labels → legacy(all affected tasks, including previous assignment and workspace copies).
 * Task/bulk/project delete → legacy(all relation endpoints); moving a delivery project is forbidden.
 * Delivery webhook → only legacy metadata; existing unresolved Git delivery retry → legacy/draining.
 * Project access revocation always removes access; only legacy projects clear native assignees.
 * V2 commands / dependency confirmations → gateway tx → workspace, parent project, delivery row, epoch.
 * Parent FOR UPDATE excludes legacy KEY SHARE even before delivery_projects has a row.
 */
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { getTableName, and, count, eq, gt, inArray, isNull, isNotNull, or, sql } from "drizzle-orm";
import { V2_STAGES, type V2Stage } from "@enoia/workflow-engine";
import { utcNow } from "../database/utc-now";
import { ApiError } from "../errors/api-error";
import {
  columnTable as columns,
  projectTable as projects,
  taskTable as tasks,
  externalLinkTable as links,
  integrationTable as integrations,
  taskRelationTable as relations,
  workspaceTable as workspaces,
} from "../database/schema";
import {
  chatProposalsTable as proposals,
  projectEnoiaBindingsTable as bindings,
  runDeliveriesTable as deliveries,
  ticketRunsTable as runs,
} from "../database/enoia-schema";
import {
  artifactsTable as artifacts,
  libraryDocumentsTable as documents,
  projectRoleBindingsTable as roleBindings,
  acceptanceDecisionsTable as decisions,
  deliveryProjectsTable as delivery,
  dependencyContractsTable as contracts,
  nodeAttemptsTable as attempts,
  pendingActionsTable as actions,
  workflowInstancesTable as instances,
} from "../database/enoia-v2-schema";
import type { EnoiaTransaction as Tx } from "./guards";

export const writerErrors = [
  "PROJECT_WRITER_DRAINING",
  "PROJECT_MANAGED_BY_V2",
  "PROJECT_NOT_V2",
  "PROJECT_NOT_DRAINING",
  "PROJECT_NOT_LEGACY",
  "WRITER_EPOCH_CONFLICT",
  "RECONCILE_REQUIRED",
  "V2_WRITES_ALREADY_EXIST",
] as const;
function conflict(code: (typeof writerErrors)[number]): never {
  throw new ApiError(409, { code, message: code });
}
const scope = (workspaceId: string, projectId: string) =>
  and(eq(delivery.workspaceId, workspaceId), eq(delivery.projectId, projectId));
export async function lockProjectWriterTx(tx: Tx, workspaceId: string, projectId: string, readOnly = false, preview = false) {
  const workspaceQuery = tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId));
  await (preview ? workspaceQuery : workspaceQuery.for("share"));
  const parentQuery = tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)));
  const [parent] = await (preview ? parentQuery : parentQuery.for(readOnly ? "key share" : "update"));
  if (!parent) throw new ApiError(404, { code: "NOT_FOUND", message: "Project not found" });
  const deliveryQuery = tx
    .select()
    .from(delivery)
    .where(scope(workspaceId, projectId));
  const [row] = await (preview ? deliveryQuery : deliveryQuery.for(readOnly ? "share" : "update"));
  return {
    exists: !!row,
    projectId,
    workspaceId,
    row: row ?? null,
    writerMode: row?.writerMode ?? "legacy",
    writerEpoch: row?.writerEpoch ?? 0,
  };
}
export async function readLockedWriterModeTx(tx: Tx, projectId: string, workspaceId?: string) {
  // KEY SHARE allows concurrent number allocation (NO KEY UPDATE) while excluding a cutover.
  const [parent] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), workspaceId !== undefined ? eq(projects.workspaceId, workspaceId) : undefined))
    .for("key share");
  if (!parent) throw new ApiError(404, { code: "NOT_FOUND", message: "Project not found" });
  return readDeliveryModeTx(tx, projectId);
}
// Caller has locked the parent project (which also protects an absent delivery row).
export async function readDeliveryModeTx(tx: Tx, projectId: string) {
  const [row] = await tx
    .select({ mode: delivery.writerMode })
    .from(delivery)
    .where(eq(delivery.projectId, projectId))
    .for("share");
  return row?.mode ?? "legacy";
}
export async function assertLegacyWriterAllowedByProjectIdTx(
  tx: Tx,
  projectId: string,
  workspaceId?: string,
) {
  assertLegacyWriterMode(await readLockedWriterModeTx(tx, projectId, workspaceId));
}
// For a query executed AFTER taking the parent key-share lock in the same tx.
export const legacyWriterModeSql = (projectId: AnyPgColumn) =>
  sql<
    State["writerMode"] | null
  >`(select ${delivery.writerMode} from ${delivery} where ${delivery}.project_id = ${sql.identifier(getTableName(projectId.table))}.${sql.identifier(projectId.name)})`;
export function assertLegacyWriterMode(mode: State["writerMode"] | null | undefined) {
  if (mode === "draining") conflict("PROJECT_WRITER_DRAINING");
  if (mode === "v2") conflict("PROJECT_MANAGED_BY_V2");
}
export const assertLegacyWriterAllowedTx = (tx: Tx, workspaceId: string, projectId: string) =>
  assertLegacyWriterAllowedByProjectIdTx(tx, projectId, workspaceId);
export async function assertLegacyTaskWritersTx(
  tx: Tx,
  ids: string[],
  workspaceId?: string,
  lockedProjects?: ReadonlySet<string>,
) {
  // Recheck after locking all observed projects: a concurrent move may have won before the first parent lock.
  const locations = () =>
    tx
      .select({ id: tasks.id, projectId: tasks.projectId })
      .from(tasks)
      .where(inArray(tasks.id, ids))
      .orderBy(tasks.id);
  const before = await locations();
  for (const id of [...new Set(before.map((t) => t.projectId))].sort()) {
    if (lockedProjects && !lockedProjects.has(id))
      throw new ApiError(409, {
        code: "RELATIONS_CHANGED",
        message: "Connected project changed during deletion",
      });
    await assertLegacyWriterAllowedByProjectIdTx(tx, id, workspaceId);
  }
  const after = await locations().for("update");
  if (
    before.length !== after.length ||
    after.some((t, i) => t.projectId !== before[i]?.projectId || t.id !== before[i]?.id)
  )
    throw new ApiError(409, { code: "TASK_MOVED", message: "Task changed projects" });
  return after;
}
/** Lock every endpoint, then re-read the edge set: a concurrent insert must either
 * be visible on recheck or wait for the FK key lock and lose to the deletion. */
export async function guardRelationCascadeTx(
  tx: Tx,
  taskIds: string[],
  workspaceId?: string,
  lockedProjects?: ReadonlySet<string>,
) {
  if (!taskIds.length) return [];
  const edges = () =>
    tx
      .select()
      .from(relations)
      .where(or(inArray(relations.sourceTaskId, taskIds), inArray(relations.targetTaskId, taskIds)))
      .orderBy(relations.id);
  const before = await edges();
  await assertLegacyTaskWritersTx(
    tx,
    [...new Set([...taskIds, ...before.flatMap((e) => [e.sourceTaskId, e.targetTaskId])])],
    workspaceId,
    lockedProjects,
  );
  const after = await edges();
  if (
    after.some(
      (e, i) =>
        e.id !== before[i]?.id ||
        e.sourceTaskId !== before[i]?.sourceTaskId ||
        e.targetTaskId !== before[i]?.targetTaskId,
    )
  )
    throw new ApiError(409, { code: "RELATIONS_CHANGED", message: "Task relations changed during deletion" });
  return after;
}
/** Choose the full project lock order before taking the exclusive deletion lock.
 * Recheck the connected set under these locks before deleting any tasks. */
export async function lockProjectCascadeTx(tx: Tx, projectId: string, workspaceId: string) {
  const owned = tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.projectId, projectId));
  const peers = await tx
    .selectDistinct({ id: tasks.projectId })
    .from(relations)
    .innerJoin(tasks, or(eq(tasks.id, relations.sourceTaskId), eq(tasks.id, relations.targetTaskId)))
    .where(or(inArray(relations.sourceTaskId, owned), inArray(relations.targetTaskId, owned)));
  const ids = new Set([projectId, ...peers.map((p) => p.id)]);
  for (const id of [...ids].sort()) {
    const [parent] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.workspaceId, workspaceId)))
      .for(id === projectId ? "update" : "key share");
    if (!parent) throw new ApiError(404, { code: "NOT_FOUND", message: "Project not found" });
  }
  return ids;
}
type State = Awaited<ReturnType<typeof lockProjectWriterTx>>;
function epoch(actual: number, expected?: number) {
  if (expected !== undefined && expected !== actual) conflict("WRITER_EPOCH_CONFLICT");
}
export async function assertV2WriterAllowedTx(
  tx: Tx,
  workspaceId: string,
  projectId: string,
  expectedEpoch?: number, preview = false,
) {
  const state = await lockProjectWriterTx(tx, workspaceId, projectId, false, preview);
  epoch(state.writerEpoch, expectedEpoch);
  if (state.writerMode === "draining") conflict("PROJECT_WRITER_DRAINING");
  if (state.writerMode !== "v2") conflict("PROJECT_NOT_V2");
  return state;
}
/** Caller holds the exclusive project writer lock and has checked v2 mode. */
export async function markFirstV2WriteTx(tx: Tx, workspaceId: string, projectId: string) {
  await tx
    .update(delivery)
    .set({ firstV2WriteAt: sql`coalesce(${delivery.firstV2WriteAt}, ${utcNow})` })
    .where(and(scope(workspaceId, projectId), isNull(delivery.firstV2WriteAt)));
}
export const unresolvedDelivery = or(
  inArray(deliveries.status, ["pending", "pushed"]),
  and(eq(deliveries.status, "failed"), or(isNotNull(deliveries.pushedAt), isNotNull(deliveries.pushAttemptedAt)), isNull(deliveries.prUrl)),
);
// One carrier counts once, even if multiple fields or resume writes are outstanding.
export const unresolvedExternalSyncSql = sql<boolean>`case when ${links.metadata} is json object then (
  ${links.metadata}::jsonb ->> 'syncPendingWrite' = 'true'
  or (jsonb_typeof(${links.metadata}::jsonb #> '{outbound,pending}') = 'object'
    and ${links.metadata}::jsonb #> '{outbound,pending}' <> '{}'::jsonb)
  or ${links.metadata}::jsonb @? '$.lastSync.*.outbound[*] ? (@.pending == true || @.uncertain == true)'
) else false end`;
export async function inspectProjectReconcileReadinessTx(tx: Tx, workspaceId: string, projectId: string) {
  const countFor = async (query: PromiseLike<{ n: number }[]>) => (await query)[0]!.n;
  const blockers = {
    activeIntegrations: await countFor(tx.select({ n: count() }).from(integrations).where(eq(integrations.projectId, projectId))),
    pendingLegacyDeliveries: await countFor(
      tx
        .select({ n: count() })
        .from(deliveries)
        .where(and(eq(deliveries.projectId, projectId), unresolvedDelivery)),
    ),
    pendingSyncWrites: await countFor(
      tx.select({ n: count() }).from(links).innerJoin(tasks, eq(tasks.id, links.taskId))
        .where(and(eq(tasks.projectId, projectId),
          unresolvedExternalSyncSql)),
    ),
    unreleasedTicketRuns: await countFor(
      tx
        .select({ n: count() })
        .from(runs)
        .where(and(eq(runs.projectId, projectId), isNull(runs.releasedAt))),
    ),
    trailingRunEvents: await countFor(
      tx
        .select({ n: count() })
        .from(runs)
        .where(and(eq(runs.projectId, projectId), gt(runs.reportedLastSeq, runs.lastAckedSeq))),
    ),
    unreleasedNodeAttempts: await countFor(
      tx
        .select({ n: count() })
        .from(attempts)
        .where(and(eq(attempts.projectId, projectId), isNull(attempts.releasedAt))),
    ),
    pendingLegacyProposals: await countFor(
      tx
        .select({ n: count() })
        .from(proposals)
        .where(
          and(
            eq(proposals.workspaceId, workspaceId),
            sql`${proposals.payload}->>'projectId' = ${projectId}`,
            eq(proposals.status, "pending"),
            gt(proposals.expiresAt, new Date()),
          ),
        ),
    ),
    pendingV2Actions: await countFor(
      tx
        .select({ n: count() })
        .from(actions)
        .where(
          and(
            eq(actions.projectId, projectId),
            eq(actions.status, "pending"),
            gt(actions.expiresAt, new Date()),
          ),
        ),
    ),
  };
  const [writes] = await tx
    .select({
      found: sql<boolean>`
    exists (select 1 from ${delivery} where ${delivery.projectId} = ${projectId} and ${delivery.firstV2WriteAt} is not null)
    or ${sql.join(
      [instances, attempts, decisions, contracts, artifacts, documents, roleBindings, actions].map(
        (table) => sql`exists (select 1 from ${table} where ${table.projectId} = ${projectId})`,
      ),
      sql` or `,
    )}`,
    })
    .from(projects)
    .where(eq(projects.id, projectId));
  const unmappedLegacyTaskCount = await countFor(
    tx.select({ n: count() }).from(tasks).where(eq(tasks.projectId, projectId)),
  );
  return {
    unmappedLegacyTaskCount,
    ready: Object.values(blockers).every((n) => n === 0),
    blockers,
    hasV2Writes: writes!.found,
  };
}
const stageField = {
  backlog: "backlogColumnId",
  ready: "readyColumnId",
  in_progress: "inProgressColumnId",
  in_review: "inReviewColumnId",
  waiting_acceptance: "waitingAcceptanceColumnId",
  done: "doneColumnId",
} as const;
export type StageColumns = Partial<Record<V2Stage, string>>;
async function projection(tx: Tx, state: State, explicit: StageColumns) {
  const existing = await tx
    .select({ id: columns.id, slug: columns.slug, position: columns.position })
    .from(columns)
    .where(eq(columns.projectId, state.projectId))
    .orderBy(columns.position, columns.id)
    .for("share");
  let position = (existing.at(-1)?.position ?? -1) + 1;
  const used = new Set<string>(),
    fields: Partial<Record<(typeof stageField)[V2Stage], string>> = {};
  for (const stage of V2_STAGES) {
    const field = stageField[stage],
      requested = explicit[stage] ?? state.row?.[field];
    const matches = existing.filter((c) => (requested ? c.id === requested : c.slug === stage));
    if ((requested && !matches.length) || matches.length > 1)
      throw new ApiError(400, {
        code: "INVALID_STAGE_COLUMN",
        message: "Supply an unambiguous column in this project",
      });
    const row =
      matches[0] ??
      (
        await tx
          .insert(columns)
          .values({
            projectId: state.projectId,
            name: stage.replaceAll("_", " "),
            slug: stage,
            position: position++,
            isFinal: stage === "done",
          })
          .returning({ id: columns.id })
      )[0]!;
    if (used.has(row.id))
      throw new ApiError(400, {
        code: "DUPLICATE_STAGE_COLUMN",
        message: "Each stage needs a distinct column",
      });
    fields[field] = row.id;
    used.add(row.id);
  }
  return fields;
}
async function setMode(
  tx: Tx,
  state: State,
  mode: State["writerMode"],
  updatedBy: string,
  fields: Partial<Record<(typeof stageField)[V2Stage], string>> = {},
) {
  const { workspaceId, projectId } = state;
  const values = { ...fields, writerMode: mode, writerEpoch: state.writerEpoch + 1, updatedBy };
  const [saved] = state.exists
    ? await tx.update(delivery).set(values).where(scope(workspaceId, projectId)).returning()
    : await tx
        .insert(delivery)
        .values({ workspaceId, projectId, ...values })
        .returning();
  return saved!;
}
type Cutover = {
  workspaceId: string;
  projectId: string;
  userId: string;
  expectedEpoch?: number | undefined;
  acknowledgePhaseALegacyTasks?: true | undefined;
  columns?: StageColumns | undefined;
};
export async function enableV2ProjectTx(tx: Tx, p: Cutover) {
  const s = await lockProjectWriterTx(tx, p.workspaceId, p.projectId);
  epoch(s.writerEpoch, p.expectedEpoch);
  if (s.writerMode !== "legacy") conflict("PROJECT_NOT_LEGACY");
  if (
    (await tx.select({ id: runs.runId }).from(runs).where(eq(runs.projectId, p.projectId)).limit(1)).length ||
    (
      await tx
        .select({ id: bindings.projectId })
        .from(bindings)
        .where(eq(bindings.projectId, p.projectId))
        .limit(1)
    ).length ||
    (await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.projectId, p.projectId)).limit(1)).length ||
    !(await inspectProjectReconcileReadinessTx(tx, p.workspaceId, p.projectId)).ready
  )
    conflict("RECONCILE_REQUIRED");
  return setMode(tx, s, "v2", p.userId, await projection(tx, s, p.columns ?? {}));
}
export async function beginProjectDrainTx(tx: Tx, p: Cutover) {
  const s = await lockProjectWriterTx(tx, p.workspaceId, p.projectId);
  epoch(s.writerEpoch, p.expectedEpoch);
  if (s.writerMode !== "legacy") conflict("PROJECT_NOT_LEGACY");
  if (!s.exists)
    await tx
      .insert(delivery)
      .values({ workspaceId: p.workspaceId, projectId: p.projectId, updatedBy: p.userId });
  return setMode(tx, { ...s, exists: true, writerEpoch: s.writerEpoch || 1 }, "draining", p.userId);
}
export async function abortProjectDrainTx(tx: Tx, p: Cutover) {
  const s = await lockProjectWriterTx(tx, p.workspaceId, p.projectId);
  epoch(s.writerEpoch, p.expectedEpoch);
  const readiness = await inspectProjectReconcileReadinessTx(tx, p.workspaceId, p.projectId);
  if (readiness.hasV2Writes || readiness.blockers.pendingV2Actions > 0) conflict("V2_WRITES_ALREADY_EXIST");
  if (s.writerMode === "legacy") conflict("PROJECT_NOT_DRAINING");
  return setMode(tx, s, "legacy", p.userId);
}
export async function switchProjectToV2Tx(tx: Tx, p: Cutover) {
  const s = await lockProjectWriterTx(tx, p.workspaceId, p.projectId);
  epoch(s.writerEpoch, p.expectedEpoch);
  if (s.writerMode !== "draining") conflict("PROJECT_NOT_DRAINING");
  const readiness = await inspectProjectReconcileReadinessTx(tx, p.workspaceId, p.projectId);
  if (!readiness.ready || (readiness.unmappedLegacyTaskCount > 0 && !p.acknowledgePhaseALegacyTasks))
    conflict("RECONCILE_REQUIRED");
  return setMode(tx, s, "v2", p.userId, await projection(tx, s, p.columns ?? {}));
}
