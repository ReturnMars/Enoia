import { assertLegacyWriterAllowedByProjectIdTx } from "../../enoia/v2-project-writer";
import { extractAssetIds } from "../../storage/cleanup-assets";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import db from "../../database";
import {
  assetTable,
  columnTable,
  customFieldDefinitionTable,
  customFieldValueTable,
  taskTable,
  userTable,
} from "../../database/schema";
import {
  findNewHiddenPicks,
  isChoiceType,
  readHiddenOptions,
  readOptions,
} from "../../custom-field/choice-options";
import { publishEvent } from "../../events";
import {
  assertAssignableUser,
  getProjectWorkspaceId,
} from "../../utils/assert-assignable-user";
import type { TaskRecurrence } from "../recurrence/schema";
import {
  assertValidTaskStatus,
  isCustomFieldValueEmpty,
  validateCustomFieldValue,
} from "../validate-task-fields";
import { claimTaskNumber } from "./claim-task-numbers";
import { nextTaskPosition } from "./next-task-position";
import { assertWorkflowTransition, type EnoiaTransaction } from "../../enoia/guards";
import type { WorkflowActor } from "@enoia/workflow-engine";

type CustomFieldInput = {
  fieldId: string;
  value: string;
};

function deduplicateCustomFields(
  customFields?: CustomFieldInput[],
): CustomFieldInput[] | undefined {
  if (!customFields) {
    return undefined;
  }

  const fieldsById = new Map<string, CustomFieldInput>();

  for (const customField of customFields) {
    fieldsById.set(customField.fieldId, customField);
  }

  return Array.from(fieldsById.values());
}

type CreateTaskInput = {
  projectId: string;
  currentUserId: string;
  actor: WorkflowActor;
  userId?: string;
  title: string;
  status: string;
  startDate?: Date;
  dueDate?: Date;
  description?: string;
  priority?: string;
  recurrence?: TaskRecurrence;
  customFields?: CustomFieldInput[];
  draftAssetIds?: string[];
};

export async function createTaskTx(
  tx: EnoiaTransaction,
  {
    projectId,
    currentUserId,
    actor,
    userId,
    title,
    status,
    startDate,
    dueDate,
    description,
    priority,
    recurrence,
    customFields,
    draftAssetIds,
  }: CreateTaskInput,
) {
  await assertLegacyWriterAllowedByProjectIdTx(tx, projectId);
  const resolvedStatus = status || "to-do";
  const resolvedPriority = priority || "no-priority";
  const normalizedCustomFields = deduplicateCustomFields(customFields);

  const normalizedUserId = userId?.trim() || undefined;

  await assertValidTaskStatus(resolvedStatus, projectId, tx);

  const allFields = await tx
    .select()
    .from(customFieldDefinitionTable)
    .where(eq(customFieldDefinitionTable.projectId, projectId));

  for (const input of normalizedCustomFields ?? []) {
    const field = allFields.find((candidate) => candidate.id === input.fieldId);
    if (!field || !isChoiceType(field.type)) continue;
    const hidden = readHiddenOptions(
      field.hiddenOptions,
      readOptions(field.options),
    );
    if (findNewHiddenPicks(input.value, null, field.type, hidden).length > 0) {
      throw new HTTPException(400, {
        message: `Custom field "${field.name}" has a hidden option selected.`,
      });
    }
  }

  const mergedCustomFields: CustomFieldInput[] = normalizedCustomFields ?? [];
  const providedFieldIds = new Set(mergedCustomFields.map((f) => f.fieldId));

  for (const field of allFields) {
    if (
      !providedFieldIds.has(field.id) &&
      field.required &&
      field.defaultValue != null &&
      !isCustomFieldValueEmpty(
        field.defaultValue,
        field.type as
          | "number"
          | "boolean"
          | "date"
          | "dropdown"
          | "multiselect",
      )
    ) {
      mergedCustomFields.push({
        fieldId: field.id,
        value: field.defaultValue,
      });
    }
  }

  const valuesById = new Map(
    mergedCustomFields.map(({ fieldId, value }) => [fieldId, value]),
  );
  for (const { fieldId } of mergedCustomFields) {
    if (!allFields.some((field) => field.id === fieldId))
      throw new HTTPException(400, {
        message: `Field "${fieldId}" does not belong to this project.`,
      });
  }
  for (const field of allFields) {
    const value = valuesById.get(field.id);
    const type = field.type as Parameters<typeof validateCustomFieldValue>[1];
    if (value === undefined || isCustomFieldValueEmpty(value, type)) {
      if (field.required)
        throw new HTTPException(400, {
          message: `Custom field "${field.name}" is required to create a task.`,
        });
      continue;
    }
    const error = validateCustomFieldValue(
      value,
      type,
      field.name,
      field.options,
    );
    if (error) throw new HTTPException(400, { message: error });
  }

  let assignee: { name: string } | undefined;

  if (normalizedUserId) {
    await assertAssignableUser(
      normalizedUserId,
      await getProjectWorkspaceId(projectId, tx),
      projectId,
      tx,
    );

    [assignee] = await tx
      .select({ name: userTable.name })
      .from(userTable)
      .where(eq(userTable.id, normalizedUserId));
  }

  const column = await tx.query.columnTable.findFirst({
    where: and(
      eq(columnTable.projectId, projectId),
      eq(columnTable.slug, resolvedStatus),
    ),
  });
  // A rule would never fire on a task that starts out completed.
  if (recurrence && column?.isFinal)
    throw new HTTPException(400, {
      message: "Create the task in an open column to make it repeat",
    });

  const taskNumber = await claimTaskNumber(projectId, tx);
  await assertWorkflowTransition(tx, { projectId, fromColumnId: null, toColumnId: column?.id ?? null, actor });
  const workspaceId = await getProjectWorkspaceId(projectId, tx);
  const nextPosition = await nextTaskPosition(
    tx,
    projectId,
    resolvedStatus,
    column?.id ?? null,
  );

  const [task] = await tx
    .insert(taskTable)
    .values({
      projectId,
      userId: normalizedUserId ?? null,
      title: title || "",
      status: resolvedStatus,
      columnId: column?.id ?? null,
      startDate: startDate || null,
      dueDate: dueDate || null,
      description: description || "",
      priority: resolvedPriority,
      recurrence: recurrence ?? null,
      number: taskNumber,
      position: nextPosition,
    })
    .returning();

  if (task && draftAssetIds?.length) {
    const referenced = extractAssetIds(description);
    const ids = [...new Set(draftAssetIds)].filter((id) => referenced.has(id));
    if (ids.length) {
      const claimed = await tx
        .update(assetTable)
        .set({
          taskId: task.id,
          surface: "description",
          workspaceId,
        })
        .where(
          and(
            inArray(assetTable.id, ids),
            eq(assetTable.projectId, projectId),
            eq(assetTable.createdBy, currentUserId),
            eq(assetTable.surface, "draft"),
            isNull(assetTable.taskId),
          ),
        )
        .returning({ id: assetTable.id });
      if (claimed.length !== ids.length)
        throw new HTTPException(400, {
          message:
            "Some staged uploads are unavailable or belong to another owner/project",
        });
    }
  }

  if (task && mergedCustomFields.length) {
    await tx.insert(customFieldValueTable).values(
      mergedCustomFields.map(({ fieldId, value }) => ({
        taskId: task.id,
        fieldId,
        value: value.trim(),
      })),
    );
  }

  if (!task) {
    throw new HTTPException(500, {
      message: "Failed to create task",
    });
  }
  return { createdTask: task, workspaceId, assignee };
}

export function publishCreatedTask(
  { createdTask, workspaceId }: Awaited<ReturnType<typeof createTaskTx>>,
  currentUserId: string,
) {
  return publishEvent("task.created", {
    ...createdTask,
    workspaceId,
    taskId: createdTask.id,
    userId: createdTask.userId ?? "",
    currentUserId,
    type: "created",
    content: null,
  });
}

async function createTask(input: CreateTaskInput) {
  const result = await db.transaction((tx) => createTaskTx(tx, input));
  const { createdTask, assignee } = result;
  await publishCreatedTask(result, input.currentUserId);

  return {
    ...createdTask,
    assigneeName: assignee?.name,
  };
}

export default createTask;
