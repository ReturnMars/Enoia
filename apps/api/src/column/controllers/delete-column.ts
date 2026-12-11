import { assertLegacyWriterAllowedByProjectIdTx } from "../../enoia/v2-project-writer";
import { publishEvent } from "../../events";
import { eq, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import db from "../../database";
import { columnTable, taskTable } from "../../database/schema";

async function deleteColumn(id: string) {
  const existing = await db.transaction(async (tx) => {
    const location = await tx.query.columnTable.findFirst({
      where: eq(columnTable.id, id),
      columns: { projectId: true },
    });
    if (!location) throw new HTTPException(404, { message: "Not found" });
    await assertLegacyWriterAllowedByProjectIdTx(tx, location.projectId);
    // Lock before checking emptiness so queued deletes see committed inserts.
    const [column] = await tx
      .select()
      .from(columnTable)
      .where(eq(columnTable.id, id))
      .limit(1)
      .for("update");

    if (column && column.projectId !== location.projectId)
      throw new HTTPException(409, { message: "Project changed" });
    if (!column) {
      throw new HTTPException(404, { message: "Column not found" });
    }

    const bound =
      await tx.execute(sql`select 1 from delivery_projects where project_id = ${column.projectId} and ${id} in
      (backlog_column_id,ready_column_id,in_progress_column_id,in_review_column_id,waiting_acceptance_column_id,done_column_id,blocked_column_id,cancelled_column_id)`);
    if (bound.rows.length)
      throw new HTTPException(409, {
        message: "Column is bound to a delivery stage",
      });
    const [taskCount] = await tx
      .select({ count: sql<number>`count(*)` })
      .from(taskTable)
      .where(eq(taskTable.columnId, id));

    if (taskCount && taskCount.count > 0) {
      throw new HTTPException(409, {
        message:
          "Cannot delete column that contains tasks. Move or delete tasks first.",
      });
    }

    await tx.delete(columnTable).where(eq(columnTable.id, id));
    return column;
  });

  await publishEvent("project.updated", { projectId: existing.projectId });

  return existing;
}

export default deleteColumn;
