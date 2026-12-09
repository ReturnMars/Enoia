import { assertLegacyWriterAllowedByProjectIdTx } from "../../orbyt/v2-project-writer";
import type db from "../../database";
import { activityTable, taskTable } from "../../database/schema";
import { chunk } from "./chunk";
import type { PlannedImportTask } from "./plan-import-tasks";
import { assertWorkflowTransition } from "../../orbyt/guards";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function writeImportTasks(
  tx: Transaction,
  projectId: string,
  importedBy: string,
  tasks: readonly PlannedImportTask[],
) {
  await assertLegacyWriterAllowedByProjectIdTx(tx, projectId);
  for (const batch of chunk(tasks)) {
    for (const task of batch) await assertWorkflowTransition(tx, { projectId, fromColumnId: null, toColumnId: task.columnId,
      actor: { kind: "integration" } });
    await tx.insert(taskTable).values(
      batch.map((task) => ({
        id: task.id,
        projectId,
        number: task.number,
        title: task.title,
        description: task.description,
        status: task.status,
        columnId: task.columnId,
        position: task.position,
        priority: task.priority,
        startDate: task.startDate,
        dueDate: task.dueDate,
        createdAt: task.createdAt,
        userId: task.userId,
      })),
    );

    await tx.insert(activityTable).values(
      batch.map((task) => ({
        taskId: task.id,
        type: "created",
        userId: importedBy,
        content: null,
        eventData: {},
        createdAt: task.createdAt,
      })),
    );
  }
}
