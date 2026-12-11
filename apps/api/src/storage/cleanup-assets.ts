import { and, eq, inArray, like } from "drizzle-orm";
import db from "../database";
import {
  activityTable,
  assetTable,
  commentTable,
  projectTable,
  taskTable,
} from "../database/schema";
import { readDeliveryModeTx } from "../enoia/v2-project-writer";
import type { EnoiaTransaction } from "../enoia/guards";
import { queueStorageCleanup } from "./cleanup-queue";
import { deleteS3Object } from "./s3";

const ASSET_URL_PATTERN = /\/api\/asset\/([a-z0-9]+)/gi;

export function extractAssetIds(
  content: string | null | undefined,
): Set<string> {
  const ids = new Set<string>();
  if (!content) return ids;

  ASSET_URL_PATTERN.lastIndex = 0;
  for (
    let match = ASSET_URL_PATTERN.exec(content);
    match !== null;
    match = ASSET_URL_PATTERN.exec(content)
  ) {
    if (match[1]) ids.add(match[1]);
  }

  return ids;
}

export function contentReferencesAsset(
  content: string | null | undefined,
  assetId: string,
): boolean {
  return extractAssetIds(content).has(assetId);
}

export interface AssetCleanupScope {
  taskId: string;
}

/**
 * Check whether an asset ID is still referenced in any content belonging to
 * the same task (description, comments, or activity comments).
 */
async function isAssetReferencedElsewhere(
  tx: EnoiaTransaction,
  assetId: string,
  taskId: string,
): Promise<boolean> {
  const pattern = `%/api/asset/${assetId}%`;

  const [taskRef] = await tx
    .select({ description: taskTable.description })
    .from(taskTable)
    .where(and(eq(taskTable.id, taskId), like(taskTable.description, pattern)))
    .limit(1);

  if (contentReferencesAsset(taskRef?.description, assetId)) return true;

  const commentRefs = await tx
    .select({ content: commentTable.content })
    .from(commentTable)
    .where(
      and(eq(commentTable.taskId, taskId), like(commentTable.content, pattern)),
    );

  if (commentRefs.some((ref) => contentReferencesAsset(ref.content, assetId))) {
    return true;
  }

  const activityRefs = await tx
    .select({ content: activityTable.content })
    .from(activityTable)
    .where(
      and(
        eq(activityTable.taskId, taskId),
        like(activityTable.content, pattern),
      ),
    );

  if (
    activityRefs.some((ref) => contentReferencesAsset(ref.content, assetId))
  ) {
    return true;
  }

  return false;
}

export async function deleteOrphanedAssets(
  oldContent: string | null | undefined,
  newContent: string | null | undefined,
  scope: AssetCleanupScope,
): Promise<void> {
  const oldIds = extractAssetIds(oldContent);
  const newIds = extractAssetIds(newContent);

  const removedIds = [...oldIds].filter((id) => !newIds.has(id));
  if (removedIds.length === 0) return;

  await db.transaction(async (tx) => {
    const [location] = await tx
      .select({ projectId: taskTable.projectId })
      .from(taskTable)
      .where(eq(taskTable.id, scope.taskId));
    if (!location) return;
    const [project] = await tx.select({ id: projectTable.id }).from(projectTable)
      .where(eq(projectTable.id, location.projectId)).for("key share");
    if (!project || await readDeliveryModeTx(tx, project.id) !== "legacy") return;
    const [task] = await tx
      .select({ id: taskTable.id })
      .from(taskTable)
      .where(
        and(
          eq(taskTable.id, scope.taskId),
          eq(taskTable.projectId, location.projectId),
        ),
      )
      .for("update");
    if (!task) return;
    const assets = await tx
      .select({ id: assetTable.id })
      .from(assetTable)
      .where(
        and(
          inArray(assetTable.id, removedIds),
          eq(assetTable.taskId, task.id),
          eq(assetTable.projectId, location.projectId),
        ),
      )
      .orderBy(assetTable.id)
      .for("update");
    const orphanIds: string[] = [];
    for (const asset of assets) {
      if (!(await isAssetReferencedElsewhere(tx, asset.id, task.id)))
        orphanIds.push(asset.id);
    }
    if (!orphanIds.length) return;
    const detached = await tx
      .delete(assetTable)
      .where(inArray(assetTable.id, orphanIds))
      .returning({ key: assetTable.objectKey });
    await queueStorageCleanup(
      tx,
      detached.map((asset) => asset.key),
    );
  });
}

export async function getTaskAssetKeys(taskId: string): Promise<string[]> {
  const assets = await db
    .select({ objectKey: assetTable.objectKey })
    .from(assetTable)
    .where(eq(assetTable.taskId, taskId));

  return assets.map((a) => a.objectKey);
}

export async function deleteS3Keys(
  keys: string[],
): Promise<PromiseSettledResult<void>[]> {
  const deleteResults = await Promise.allSettled(
    keys.map((key) => deleteS3Object(key)),
  );

  const failedDeletions = keys
    .map((key, index) => ({ key, result: deleteResults[index] }))
    .filter(
      (
        deletion,
      ): deletion is {
        key: string;
        result: PromiseRejectedResult;
      } => deletion.result?.status === "rejected",
    );

  if (failedDeletions.length > 0) {
    console.error(
      "Failed to delete S3 objects",
      failedDeletions.map(({ key, result }) => ({
        key,
        reason: result.reason,
      })),
    );
  }

  return deleteResults;
}
