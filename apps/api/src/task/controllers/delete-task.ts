import { guardRelationCascadeTx } from "../../orbyt/v2-project-writer";
import { eq } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import db from "../../database";
import {
  assetTable,
  taskTable,
} from "../../database/schema";
import { publishEvent } from "../../events";
import { assertTasksCanBeRemoved } from "../../orbyt/guards";
import { queueStorageCleanup } from "../../storage/cleanup-queue";
import getTask from "./get-task";

async function deleteTask(taskId: string, currentUserId: string) {
  const task = await getTask(taskId);
  const workspaceId = "workspaceId" in task ? task.workspaceId : undefined;

  const { deletedTask, relations } = await db.transaction(async (tx) => {
    const relations = await guardRelationCascadeTx(tx, [taskId]);
    const [locked] = await tx
      .select({ id: taskTable.id, projectId: taskTable.projectId })
      .from(taskTable)
      .where(eq(taskTable.id, taskId))
      .for("update");
    if (!locked) throw new HTTPException(404, { message: "Task not found" });
    if (locked.projectId !== task.projectId)
      throw new HTTPException(409, {
        message: "Task changed projects; retry the operation",
      });
    await assertTasksCanBeRemoved(tx, [taskId]);
    const assets = await tx
      .select({ objectKey: assetTable.objectKey })
      .from(assetTable)
      .where(eq(assetTable.taskId, taskId));
    await queueStorageCleanup(
      tx,
      assets.map((asset) => asset.objectKey),
    );
    const [deleted] = await tx
      .delete(taskTable)
      .where(eq(taskTable.id, taskId))
      .returning();
    return {deletedTask: deleted, relations};
  });

  if (!deletedTask) {
    throw new HTTPException(404, {
      message: "Task not found",
    });
  }

  await publishEvent("task.deleted", {
    taskId: task.id,
    projectId: task.projectId,
    workspaceId,
    userId: currentUserId,
    title: task.title,
  });

  for (const relation of relations) {
    await publishEvent("task-relation.deleted", {
      projectId: task.projectId,
      userId: currentUserId,
      taskId: taskId,
      sourceTaskId: relation.sourceTaskId,
      targetTaskId: relation.targetTaskId,
    });
  }

  return task;
}

export default deleteTask;
