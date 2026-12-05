import { and, asc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { SchedulerError } from "@orbyt/runtime-scheduler";
import type db from "../database";
import { projectOrbytBindingsTable as bindings, ticketRunsTable as runs } from "../database/orbyt-schema";
import { columnTable, taskRelationTable, taskTable } from "../database/schema";

export type OrbytTransaction = Parameters<
  Parameters<typeof db.transaction>[0]
>[0];

export class BlockedDependencyError extends SchedulerError {
  constructor(readonly blockingTaskIds: string[]) {
    super("CONFLICT_BLOCKED_DEPENDENCY", "Blocking tasks are not complete");
  }
}

export async function assertTaskDependenciesSatisfied(
  tx: OrbytTransaction,
  taskId: string,
) {
  const dependencies = await tx
    .select({
      id: taskTable.id,
      columnId: taskTable.columnId,
      isFinal: columnTable.isFinal,
      doneColumnId: bindings.doneColumnId,
    })
    .from(taskRelationTable)
    .innerJoin(taskTable, eq(taskRelationTable.sourceTaskId, taskTable.id))
    .leftJoin(columnTable, eq(taskTable.columnId, columnTable.id))
    .leftJoin(bindings, eq(taskTable.projectId, bindings.projectId))
    .where(
      and(
        eq(taskRelationTable.targetTaskId, taskId),
        eq(taskRelationTable.relationType, "blocks"),
      ),
    )
    .orderBy(asc(taskTable.id));
  const blockingTaskIds = [
    ...new Set(
      dependencies
        .filter(
          (dependency) =>
            dependency.doneColumnId !== null
              ? dependency.columnId !== dependency.doneColumnId
              : !dependency.isFinal,
        )
        .map((dependency) => dependency.id),
    ),
  ];
  if (blockingTaskIds.length) throw new BlockedDependencyError(blockingTaskIds);
}

export async function assertTasksHaveNoUnreleasedRuns(
  tx: OrbytTransaction,
  taskIds: string[],
) {
  if (!taskIds.length) return;
  await assertNoUnreleasedRuns(tx, inArray(runs.taskId, taskIds));
}

export function assertProjectHasNoUnreleasedRuns(tx: OrbytTransaction, projectId: string) {
  return assertNoUnreleasedRuns(tx, eq(runs.projectId, projectId));
}

async function assertNoUnreleasedRuns(tx: OrbytTransaction, scope: SQL) {
  const [run] = await tx.select({ runId: runs.runId }).from(runs)
    .where(and(scope, isNull(runs.releasedAt)))
    .limit(1);
  if (run) throw new HTTPException(409, {
    message: "Cannot delete or move tasks with active or unreleased runtime executions",
  });
}

export async function assertTaskTransitionAllowedByOrbytBinding(
  tx: OrbytTransaction,
  taskId: string,
  projectId: string,
  targetColumnId: string | null,
) {
  if (!targetColumnId) return;
  const [binding] = await tx
    .select({
      ready: bindings.readyColumnId,
      running: bindings.inProgressColumnId,
    })
    .from(bindings)
    .where(eq(bindings.projectId, projectId))
    .for("share");
  if (targetColumnId !== binding?.ready && targetColumnId !== binding?.running)
    return;
  try {
    await assertTaskDependenciesSatisfied(tx, taskId);
  } catch (error) {
    if (!(error instanceof BlockedDependencyError)) throw error;
    throw new HTTPException(409, {
      res: Response.json(
        {
          error: error.code,
          code: error.code,
          message: error.detail,
          blockingTaskIds: error.blockingTaskIds,
        },
        { status: 409 },
      ),
    });
  }
}
