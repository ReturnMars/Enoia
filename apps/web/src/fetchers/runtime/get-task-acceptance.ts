import { client } from "@kaneo/libs";
import type { TaskAcceptanceResponse } from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function getTaskAcceptance(
  workspaceId: string,
  taskId: string,
): Promise<TaskAcceptanceResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"].tasks[
    ":taskId"
  ].acceptance.$get({
    param: { workspaceId, taskId },
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as TaskAcceptanceResponse;
}

export default getTaskAcceptance;
