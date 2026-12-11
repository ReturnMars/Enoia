import { withLockedTask } from "./with-locked-task";
import { publishEvent } from "../../events";
import { publishTaskMutation } from "./task-mutation-effects";
import { transitionTaskTx } from "./resolve-task-status-column";
import type { WorkflowActor } from "@enoia/workflow-engine";

async function updateTaskStatus({
  id,
  status,
  currentUserId,
  actor,
}: {
  id: string;
  status: string;
  currentUserId: string;
  actor: WorkflowActor;
}) {
  const {
    before: existingTask,
    after: updatedTask,
    workspaceId,
  } = await withLockedTask(id, (tx, existingTask) => transitionTaskTx(tx, existingTask, { status }, actor));

  await publishTaskMutation(existingTask, updatedTask, currentUserId, {
    workspaceId,
    fields: ["status"],
  });

  if (
    existingTask.status === updatedTask.status &&
    existingTask.columnId !== updatedTask.columnId
  )
    await publishEvent("task.updated", {
      taskId: updatedTask.id,
      projectId: updatedTask.projectId,
      userId: currentUserId,
    });

  return updatedTask;
}

export default updateTaskStatus;
