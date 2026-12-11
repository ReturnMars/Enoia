import { assertLegacyTaskWritersTx } from "../../enoia/v2-project-writer";
import db from "../../database";
import { activityTable } from "../../database/schema";

async function createActivity(
  taskId: string,
  type: string,
  userId: string,
  content: string | null,
  eventData?: Record<string, unknown> | null,
) {
  const [activity] = await db.transaction(async (tx) => {
    await assertLegacyTaskWritersTx(tx, [taskId]);
    return tx
      .insert(activityTable)
      .values({
        taskId,
        type,
        userId,
        content,
        eventData: eventData ?? null,
      })
      .returning();
  });
  return activity;
}

export default createActivity;
