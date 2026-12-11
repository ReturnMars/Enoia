import { isDeepStrictEqual } from "node:util";
import { assertNoActiveSyncWrites } from "../../../enoia/guards";
import {
  readDeliveryModeTx,
  assertLegacyWriterMode,
  assertLegacyWriterAllowedByProjectIdTx,
} from "../../../enoia/v2-project-writer";
import { randomUUID } from "node:crypto";
import { parseDeferredIssueEdit, type IssueField } from "../utils/deferred-issue-edit";
import { mergeSyncMetadata } from "../utils/merge-sync-metadata";
import { parseLinkMetadata } from "../utils/parse-link-metadata";
import { outboundStamp, uncertainOutboundIntents, type SyncStamp } from "../utils/sync-echo";
import { and, eq } from "drizzle-orm";
import db from "../../../database";
import { externalLinkTable, integrationTable, projectTable, taskTable } from "../../../database/schema";

import { externalLinkScope } from "./integration-task-scope";

type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

// The default database opens a transaction; existing callers can supply their locked transaction.
function isConnection(database: DbOrTx): database is typeof db {
  return database === db;
}

export type CreateExternalLinkParams = {
  taskId: string;
  integrationId: string;
  resourceType: "issue" | "pull_request" | "branch";
  externalId: string;
  url: string;
  title?: string | null;
  metadata?: Record<string, unknown>;
};

export type UpdateExternalLinkParams = {
  deferredEdit?: {
    fields: IssueField[];
    repairFields?: IssueField[];
    scope: string;
  };
  completeDeferredEdit?: string;
  retireUncertainOutbound?: IssueField;
  retireOutboundIntents?: { field: IssueField; intentIds: string[] };
  outbound?: {
    field: "title" | "description" | "state";
    value: string;
    updatedAt?: string;
    intentId?: string;
    pending?: boolean;
    cancelled?: boolean;
    uncertain?: boolean;
  };
  observedOutbound?: {
    field: "title" | "description" | "state";
    intentId: string;
    updatedAt: string;
  };
  title?: string | null;
  url?: string;
  metadata?: Record<string, unknown>;
};

export function createExternalLink(params: CreateExternalLinkParams, database?: DbOrTx): Promise<{ id: string }>;
export function createExternalLink(params: CreateExternalLinkParams, database: DbOrTx | undefined, expectedIntegrationConfig?: string): Promise<{ id: string } | null>;
export async function createExternalLink(
  params: CreateExternalLinkParams,
  database: DbOrTx = db,
  expectedIntegrationConfig?: string,
): Promise<{ id: string } | null> {
  if (isConnection(database)) {
    return db.transaction((tx) => createExternalLink(params, tx, expectedIntegrationConfig));
  }
  const [integration] = await database
    .select({ projectId: integrationTable.projectId })
    .from(integrationTable)
    .where(eq(integrationTable.id, params.integrationId));
  if (!integration) {
    if (expectedIntegrationConfig !== undefined) return null;
    throw new Error("Integration no longer exists");
  }
  await assertLegacyWriterAllowedByProjectIdTx(database, integration.projectId);
  if (expectedIntegrationConfig !== undefined) {
    const [binding] = await database.select({ id: integrationTable.id }).from(integrationTable)
      .where(and(eq(integrationTable.id, params.integrationId), eq(integrationTable.projectId, integration.projectId),
        eq(integrationTable.config, expectedIntegrationConfig))).for("share");
    if (!binding) return null;
  }
  const [task] = await database
    .select({ id: taskTable.id })
    .from(taskTable)
    .innerJoin(integrationTable, eq(integrationTable.projectId, taskTable.projectId))
    .where(
      and(
        eq(taskTable.id, params.taskId),
        eq(taskTable.projectId, integration.projectId),
        eq(integrationTable.id, params.integrationId),
      ),
    )
    .for("share", { of: taskTable });
  if (!task) throw new Error("Task no longer belongs to the integration project");

  const result = await database
    .insert(externalLinkTable)
    .values({
      taskId: params.taskId,
      integrationId: params.integrationId,
      resourceType: params.resourceType,
      externalId: params.externalId,
      url: params.url,
      title: params.title ?? null,
      metadata: params.metadata ? JSON.stringify(params.metadata) : null,
    })
    .returning({ id: externalLinkTable.id });

  const link = result[0];
  if (!link) {
    throw new Error("Failed to create external link");
  }

  return link;
}

export async function findExternalLink(
  integrationId: string,
  resourceType: string,
  externalId: string,
  database: DbOrTx = db,
) {
  return database.query.externalLinkTable.findFirst({
    where: and(
      eq(externalLinkTable.integrationId, integrationId),
      eq(externalLinkTable.resourceType, resourceType),
      eq(externalLinkTable.externalId, externalId),
      externalLinkScope(),
    ),
  });
}

export async function findExternalLinkByTaskAndType(
  taskId: string,
  integrationId: string,
  resourceType: string,
) {
  return db.query.externalLinkTable.findFirst({
    where: and(
      eq(externalLinkTable.taskId, taskId),
      eq(externalLinkTable.integrationId, integrationId),
      eq(externalLinkTable.resourceType, resourceType),
      externalLinkScope(),
    ),
  });
}

export async function findExternalLinksByTask(taskId: string) {
  return db.query.externalLinkTable.findMany({
    where: and(eq(externalLinkTable.taskId, taskId), externalLinkScope()),
    with: {
      integration: true,
    },
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type LinkMetadata = Record<string, unknown> & { lastSync?: Record<string, SyncStamp> };

function isDrainSettlement(metadata: Partial<LinkMetadata>, params: UpdateExternalLinkParams) {
  if (params.outbound) {
    const { field, pending, intentId } = params.outbound;
    return (
      pending === false &&
      !!intentId &&
      metadata.lastSync?.[field]?.outbound?.some(
        (entry) => entry.intentId === intentId && (entry.pending || entry.uncertain),
      ) &&
      Object.keys(params).every((key) =>
        ["outbound", "title", "metadata", "retireUncertainOutbound"].includes(key),
      ) &&
      Object.keys(params.metadata ?? {}).every(
        (key) => key === "state" || key === "lastOutboundStateSyncAt",
      )
    );
  }
  if (Object.keys(params).length !== 1) return false;
  if (params.retireOutboundIntents) {
    const { field, intentIds } = params.retireOutboundIntents;
    return (
      intentIds.length > 0 &&
      intentIds.every((id) =>
        metadata.lastSync?.[field]?.outbound?.some(
          (entry) => entry.intentId === id && (entry.pending || entry.uncertain),
        ),
      )
    );
  }
  const patch = params.metadata;
  if (!patch || Object.keys(patch).length !== 1) return false;
  if (patch.syncPendingWrite === false) return metadata.syncPendingWrite === true;
  // A pending map may only lose registrations. Preserve the other outbound metadata.
  if (!isObject(metadata.outbound) || !isObject(patch.outbound)) return false;
  const { pending: before, ...oldFields } = metadata.outbound;
  const { pending: after, ...newFields } = patch.outbound;
  return (
    isObject(before) &&
    isObject(after) &&
    isDeepStrictEqual(oldFields, newFields) &&
    Object.keys(before).length > Object.keys(after).length &&
    Object.entries(after).every(
      ([id, value]) => Object.hasOwn(before, id) && isDeepStrictEqual(before[id], value),
    )
  );
}

export async function updateExternalLink(
  id: string,
  params: UpdateExternalLinkParams,
  database: DbOrTx = db,
  settlingResume = false,
): Promise<boolean> {
  if (isConnection(database))
    return db.transaction((tx) => updateExternalLink(id, params, tx, settlingResume));
  const link = await lockLinkProject(database, id);
  if (!link) return false;
  const metadata = parseLinkMetadata<LinkMetadata>(link.metadata, {
    externalLinkId: id,
    source: "sync_update",
  });
  const resumeStamp =
    settlingResume && metadata.syncPendingWrite === true && params.outbound?.pending !== true;
  if (!(link.mode === "draining" && (resumeStamp || isDrainSettlement(metadata, params)))) {
    assertLegacyWriterMode(link.mode);
  }
  if (
    params.outbound ||
    params.metadata ||
    params.observedOutbound ||
    params.deferredEdit ||
    params.completeDeferredEdit ||
    params.retireOutboundIntents ||
    params.retireUncertainOutbound
  ) {
    const merged = mergeSyncMetadata(metadata, params.metadata ?? {});
    // Ordinary sync metadata cannot resurrect or clear a scheduler job.
    delete merged.deferredIssueEdit;
    if (metadata.deferredIssueEdit) merged.deferredIssueEdit = metadata.deferredIssueEdit;
    const previousJob = parseDeferredIssueEdit(metadata.deferredIssueEdit);
    if (params.completeDeferredEdit === previousJob?.id) delete merged.deferredIssueEdit;
    if (params.deferredEdit) {
      const { fields, repairFields = [], scope } = params.deferredEdit;
      // The last queued direction for each field supersedes its older intent.
      const repairs = [
        ...new Set([
          ...(previousJob?.scope === scope
            ? (previousJob.repairFields ?? []).filter((field) => !fields.includes(field))
            : []),
          ...repairFields,
        ]),
      ];
      merged.deferredIssueEdit = {
        id: randomUUID(),
        scope,
        ...(repairs.length ? { repairFields: repairs } : {}),
        fields: [
          ...new Set([
            ...(previousJob?.scope === scope
              ? previousJob.fields.filter((field) => !repairFields.includes(field))
              : []),
            ...fields,
          ]),
        ],
      };
    }
    if (params.observedOutbound) {
      const { field, intentId, updatedAt } = params.observedOutbound;
      const stamp = merged.lastSync?.[field];
      if (stamp)
        stamp.outbound = stamp.outbound?.map((entry) =>
          entry.intentId === intentId
            ? {
                ...entry,
                observedUpdatedAt:
                  !entry.observedUpdatedAt || updatedAt > entry.observedUpdatedAt
                    ? updatedAt
                    : entry.observedUpdatedAt,
              }
            : entry,
        );
    }
    if (params.retireOutboundIntents) {
      const { field, intentIds } = params.retireOutboundIntents;
      const ids = new Set(intentIds);
      const stamp = merged.lastSync?.[field];
      if (stamp)
        stamp.outbound = stamp.outbound?.map((entry) =>
          entry.intentId && ids.has(entry.intentId)
            ? { ...entry, pending: false, uncertain: false, cancelled: true }
            : entry,
        );
    }
    if (params.retireUncertainOutbound) {
      const stamp = merged.lastSync?.[params.retireUncertainOutbound];
      const settled = new Set(uncertainOutboundIntents(stamp));
      if (stamp)
        stamp.outbound = stamp.outbound?.map((entry) =>
          settled.has(entry)
            ? { ...entry, pending: false, uncertain: false, cancelled: true }
            : entry,
        );
    }
    if (params.outbound) {
      const { field, value, updatedAt, ...intent } = params.outbound;
      merged.lastSync = {
        ...merged.lastSync,
        [field]: outboundStamp(merged.lastSync?.[field], value, updatedAt, intent),
      };
    }
    await database
      .update(externalLinkTable)
      .set({
        ...(params.title !== undefined ? { title: params.title } : {}),
        ...(params.url !== undefined ? { url: params.url } : {}),
        metadata: JSON.stringify(merged),
      })
      .where(eq(externalLinkTable.id, id));
    return true;
  }
  const updateData: Record<string, unknown> = {};

  if (params.title !== undefined) {
    updateData.title = params.title;
  }
  if (params.url !== undefined) {
    updateData.url = params.url;
  }

  if (Object.keys(updateData).length === 0) {
    return false;
  }

  const updated = await database
    .update(externalLinkTable)
    .set(updateData)
    .where(eq(externalLinkTable.id, id))
    .returning({ id: externalLinkTable.id });
  return updated.length > 0;
}

export async function createOrUpdateExternalLink(
  params: CreateExternalLinkParams,
  database: DbOrTx = db,
): Promise<{ id: string; created: boolean }> {
  if (isConnection(database)) return db.transaction((tx) => createOrUpdateExternalLink(params, tx));
  const existing = await findExternalLink(
    params.integrationId,
    params.resourceType,
    params.externalId,
    database,
  );

  if (existing) {
    await updateExternalLink(
      existing.id,
      {
        title: params.title,
        url: params.url,
        metadata: params.metadata,
      },
      database,
    );
    return { id: existing.id, created: false };
  }

  const link = await createExternalLink(params, database);
  return { id: link.id, created: true };
}

export async function deleteExternalLink(id: string) {
  await db.transaction(async (tx) => {
    const link = await lockLinkProject(tx, id);
    if (link) {
      assertLegacyWriterMode(link.mode);
      await assertNoActiveSyncWrites(tx, eq(externalLinkTable.id, id));
      await tx.delete(externalLinkTable).where(eq(externalLinkTable.id, id));
    }
  });
}

export async function getExternalLinksByIntegration(integrationId: string) {
  return db.query.externalLinkTable.findMany({
    where: eq(externalLinkTable.integrationId, integrationId),
  });
}

// Resolve the parent without locking the child. A concurrent move must still match on recheck.
async function lockLinkProject(database: Exclude<DbOrTx, typeof db>, id: string) {
  const [before] = await database
    .select({ taskId: taskTable.id, projectId: taskTable.projectId })
    .from(externalLinkTable)
    .innerJoin(taskTable, eq(taskTable.id, externalLinkTable.taskId))
    .where(eq(externalLinkTable.id, id));
  if (!before) return false;
  const [parent] = await database.select({ id: projectTable.id }).from(projectTable)
    .where(eq(projectTable.id, before.projectId)).for("key share");
  if (!parent) return false;
  const mode = await readDeliveryModeTx(database, parent.id);
  const [task] = await database
    .select({ id: taskTable.id })
    .from(taskTable)
    .where(and(eq(taskTable.id, before.taskId), eq(taskTable.projectId, before.projectId)))
    .for("share");
  if (!task) return false;
  const [link] = await database
    .select({ metadata: externalLinkTable.metadata })
    .from(externalLinkTable)
    .where(and(eq(externalLinkTable.id, id), eq(externalLinkTable.taskId, task.id)))
    .for("update");
  return link && { ...link, mode };
}
