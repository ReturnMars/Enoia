import { and, eq } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import type db from "../../database";
import { columnTable, taskTable } from "../../database/schema";
import type { WorkflowActor } from "@orbyt/workflow-engine";
import { assertWorkflowTransition } from "../../orbyt/guards";
import {
  getValidTaskStatuses,
  VIRTUAL_STATUSES,
} from "../validate-task-fields";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function transitionTaskTx(tx: Transaction, before: typeof taskTable.$inferSelect, changes: Partial<typeof taskTable.$inferInsert>, actor: WorkflowActor) {
  if (changes.status !== undefined)
    changes.columnId = await resolveTaskStatusColumn(tx, before.projectId, changes.status);
  if (
    (changes.status !== undefined && changes.status !== before.status) ||
    (changes.columnId !== undefined && changes.columnId !== before.columnId)
  ) {
    await assertWorkflowTransition(tx, { taskId: before.id, projectId: before.projectId, fromColumnId: before.columnId,
      toColumnId: changes.columnId === undefined ? before.columnId : changes.columnId, toStatus: changes.status, actor });
  }
  const [updated] = await tx.update(taskTable).set(changes).where(eq(taskTable.id, before.id)).returning();
  if (!updated) throw new HTTPException(500, { message: "Failed to update task" });
  return updated;
}

export async function resolveTaskStatusColumn(
  tx: Transaction,
  projectId: string,
  status: string,
): Promise<string | null> {
  const [column] = await tx
    .select({ id: columnTable.id })
    .from(columnTable)
    .where(
      and(eq(columnTable.projectId, projectId), eq(columnTable.slug, status)),
    )
    .limit(1)
    .for("key share");
  if (column) return column.id;
  if (status === VIRTUAL_STATUSES[0] || status === VIRTUAL_STATUSES[1])
    return null;

  const validStatuses = await getValidTaskStatuses(projectId, tx);
  throw new HTTPException(400, {
    message: `Invalid status "${status}". Valid statuses for this project: ${validStatuses.join(", ")}`,
  });
}
