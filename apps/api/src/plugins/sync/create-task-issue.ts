import { and, eq } from "drizzle-orm";
import db from "../../database";
import { externalLinkTable, taskTable } from "../../database/schema";
import type { PluginContext, TaskCreatedEvent } from "../types";
import { withIntegrationTask } from "../github/services/integration-task-scope";
import { createExternalLink, type CreateExternalLinkParams } from "../github/services/link-manager";
import { sameConfig } from "./same-config";
import { canSyncTask } from "./eligibility";
import { isIssueInitializationPending } from "./initialize-task-issue";
import { withSyncLease } from "./lease";

// The creation lease spans both transactions. Row locks only cover admission.
export async function dispatchIssueCreation<T>(
  taskId: string,
  context: PluginContext,
  type: string,
  send: () => Promise<T>,
) {
  const config = JSON.stringify(context.config);
  let expectedIntegrationConfig = config;
  const dispatch = await withIntegrationTask(
    taskId,
    { id: context.integrationId, projectId: context.projectId },
    async (tx) => {
      if (!(await canSyncTask(taskId, context.integrationId, tx, config))) return;
      const linked = await tx.query.externalLinkTable.findFirst({
        columns: { id: true },
        where: and(
          eq(externalLinkTable.taskId, taskId),
          eq(externalLinkTable.integrationId, context.integrationId),
          eq(externalLinkTable.resourceType, "issue"),
        ),
      });
      if (linked) return;
      // Attach the rejection handler immediately, even if the provider fails before COMMIT.
      return {
        request: send().then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        ),
      };
    },
    { type, validate: (binding) => {
      if (!sameConfig(binding.config, config)) return false;
      // Preserve the exact admitted representation, including legacy JSON formatting.
      expectedIntegrationConfig = binding.config;
      return true;
    } },
  );
  if (!dispatch) return;
  const result = await dispatch.request;
  if ("error" in result) throw result.error;
  return {
    issue: result.value,
    createLink: (params: Omit<CreateExternalLinkParams, "taskId" | "integrationId">) =>
      createExternalLink({ ...params, taskId, integrationId: context.integrationId }, undefined, expectedIntegrationConfig),
  };
}

export async function withTaskSyncCreation(
  event: TaskCreatedEvent,
  context: PluginContext,
  create: (current: TaskCreatedEvent) => Promise<void>,
) {
  await withSyncLease(
    `sync-create:${context.integrationId}:${event.taskId}`,
    () => createWithLease(event, context, create),
  );
}
async function createWithLease(
  event: TaskCreatedEvent,
  context: PluginContext,
  create: (current: TaskCreatedEvent) => Promise<void>,
) {
  if (
    !(await canSyncTask(
      event.taskId,
      context.integrationId,
      undefined,
      JSON.stringify(context.config),
    ))
  )
    return;
  const link = await db.query.externalLinkTable.findFirst({
    where: and(
      eq(externalLinkTable.taskId, event.taskId),
      eq(externalLinkTable.integrationId, context.integrationId),
      eq(externalLinkTable.resourceType, "issue"),
    ),
  });
  if (link && !isIssueInitializationPending(link)) return;
  const task = await db.query.taskTable.findFirst({
    where: and(
      eq(taskTable.id, event.taskId),
      eq(taskTable.projectId, context.projectId),
    ),
  });
  if (!task || task.number === null) return;
  await create({
    taskId: task.id,
    projectId: task.projectId,
    userId: task.userId ?? "",
    title: task.title,
    description: task.description,
    priority: task.priority,
    status: task.status,
    number: task.number,
  });
  await canSyncTask(task.id, context.integrationId);
}
