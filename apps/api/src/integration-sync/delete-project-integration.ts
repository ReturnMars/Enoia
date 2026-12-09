import { and, eq, inArray } from "drizzle-orm";
import db from "../database";
import { externalLinkTable, integrationTable, projectTable, taskTable } from "../database/schema";
import { ApiError } from "../errors/api-error";
import { assertNoActiveSyncWrites } from "../orbyt/guards";
import { readDeliveryModeTx, assertLegacyWriterMode } from "../orbyt/v2-project-writer";

export function deleteProjectIntegration(
  projectId: string,
  type: string,
  authorizedWorkspaceId: string,
) {
  return db.transaction(async (tx) => {
    // Exclude new links as well as registrations on existing carriers before the cascade.
    const [project] = await tx
      .select({ id: projectTable.id })
      .from(projectTable)
      .where(
        and(eq(projectTable.id, projectId), eq(projectTable.workspaceId, authorizedWorkspaceId)),
      )
      .for("update");
    if (!project) throw new ApiError(404, { code: "NOT_FOUND", message: "Project not found" });
    assertLegacyWriterMode(await readDeliveryModeTx(tx, projectId));
    const scope = inArray(
      externalLinkTable.integrationId,
      tx
        .select({ id: integrationTable.id })
        .from(integrationTable)
        .where(and(eq(integrationTable.projectId, projectId), eq(integrationTable.type, type))),
    );
    await tx
      .select({ id: taskTable.id })
      .from(taskTable)
      .where(
        inArray(
          taskTable.id,
          tx.select({ id: externalLinkTable.taskId }).from(externalLinkTable).where(scope),
        ),
      )
      .orderBy(taskTable.id)
      .for("update");
    await assertNoActiveSyncWrites(tx, scope);
    const [deleted] = await tx
      .delete(integrationTable)
      .where(and(eq(integrationTable.projectId, projectId), eq(integrationTable.type, type)))
      .returning({ id: integrationTable.id });
    return deleted;
  });
}
