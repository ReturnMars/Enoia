import { and, eq, inArray, or, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import db from "../../database";
import {
  projectTable,
  taskRelationTable,
  taskTable,
} from "../../database/schema";
import { publishEvent } from "../../events";
import { findInaccessibleProjectIds } from "../../project-access/find-inaccessible-project-ids";
import type { OrbytTransaction } from "../../orbyt/guards";

type RelationInput = {
  sourceTaskId: string;
  targetTaskId: string;
  relationType: string;
  userId: string;
  workspaceId: string;
};

export async function lockTaskRelationGraph(
  tx: OrbytTransaction,
  workspaceId: string,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`task-relations:${workspaceId}`}, 0))`,
  );
}

export async function createTaskRelationTx(
  tx: OrbytTransaction,
  {
    sourceTaskId,
    targetTaskId,
    relationType,
    userId,
    workspaceId,
  }: RelationInput,
) {
  if (sourceTaskId === targetTaskId) {
    throw new HTTPException(400, {
      message: "Cannot create a relation between a task and itself",
    });
  }

  await lockTaskRelationGraph(tx, workspaceId);
  // Serialize relation creation with project moves before validating either
  // workspace. A move must see this relation or this request must see the move.
  await tx
    .select({ id: projectTable.id })
    .from(projectTable)
    .where(
      inArray(
        projectTable.id,
        tx
          .select({ projectId: taskTable.projectId })
          .from(taskTable)
          .where(inArray(taskTable.id, [sourceTaskId, targetTaskId])),
      ),
    )
    .orderBy(projectTable.id)
    .for("share");
  const [sourceTask] = await tx
    .select({
      id: taskTable.id,
      projectId: taskTable.projectId,
      workspaceId: projectTable.workspaceId,
    })
    .from(taskTable)
    .innerJoin(projectTable, eq(taskTable.projectId, projectTable.id))
    .where(
      and(
        eq(taskTable.id, sourceTaskId),
        eq(projectTable.workspaceId, workspaceId),
      ),
    )
    .limit(1);

  if (!sourceTask) {
    throw new HTTPException(404, { message: "Source task not found" });
  }

  const [targetTask] = await tx
    .select({
      id: taskTable.id,
      projectId: taskTable.projectId,
      workspaceId: projectTable.workspaceId,
    })
    .from(taskTable)
    .innerJoin(projectTable, eq(taskTable.projectId, projectTable.id))
    .where(
      and(
        eq(taskTable.id, targetTaskId),
        eq(projectTable.workspaceId, workspaceId),
      ),
    )
    .limit(1);

  if (!targetTask) {
    throw new HTTPException(404, { message: "Target task not found" });
  }

  if (
    (
      await findInaccessibleProjectIds(
        userId,
        [sourceTask.projectId, targetTask.projectId],
        tx,
      )
    ).length
  )
    throw new HTTPException(403, {
      message: "You don't have access to this project",
    });

  await tx
    .select({ id: taskTable.id })
    .from(taskTable)
    .where(inArray(taskTable.id, [sourceTaskId, targetTaskId]))
    .orderBy(taskTable.id)
    .for("no key update");

  const existing = await tx
    .select({ id: taskRelationTable.id })
    .from(taskRelationTable)
    .where(
      and(
        eq(taskRelationTable.relationType, relationType),
        or(
          and(
            eq(taskRelationTable.sourceTaskId, sourceTaskId),
            eq(taskRelationTable.targetTaskId, targetTaskId),
          ),
          and(
            eq(taskRelationTable.sourceTaskId, targetTaskId),
            eq(taskRelationTable.targetTaskId, sourceTaskId),
          ),
        ),
      ),
    )
    .limit(1);

  if (existing.length > 0) {
    throw new HTTPException(409, {
      message: "This relation already exists",
    });
  }

  if (relationType === "blocks") {
    const cycle = await tx.execute(sql`
        with recursive reachable(id) as (
          select ${targetTaskId}::text
          union
          select relation.target_task_id from task_relation relation
          join reachable on reachable.id = relation.source_task_id
          where relation.relation_type = 'blocks'
        ) select 1 from reachable where id = ${sourceTaskId} limit 1
      `);
    if (cycle.rows.length)
      throw new HTTPException(409, {
        message: "A blocking relation cannot create a cycle",
      });
  }

  const [relation] = await tx
    .insert(taskRelationTable)
    .values({
      sourceTaskId,
      targetTaskId,
      relationType,
    })
    .returning();

  if (!relation) {
    throw new HTTPException(500, {
      message: "Failed to create task relation",
    });
  }

  return { relation, sourceTask };
}

export function publishCreatedRelation(
  { relation, sourceTask }: Awaited<ReturnType<typeof createTaskRelationTx>>,
  userId: string,
) {
  return publishEvent("task-relation.created", {
    ...relation,
    taskId: sourceTask.id,
    projectId: sourceTask.projectId,
    userId,
  });
}

async function createTaskRelation(input: RelationInput) {
  const result = await db.transaction((tx) => createTaskRelationTx(tx, input));
  await publishCreatedRelation(result, input.userId);
  return result.relation;
}

export default createTaskRelation;
