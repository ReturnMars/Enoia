import { client } from "@kaneo/libs";
import type { ListTaskRunsResponse } from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export type GetTaskRunsOptions = {
  limit?: number;
  cursor?: string;
};

export async function getTaskRuns(
  workspaceId: string,
  taskId: string,
  options: GetTaskRunsOptions = {},
): Promise<ListTaskRunsResponse> {
  if (!workspaceId || !taskId) {
    return { runs: [], hasMore: false, nextCursor: null };
  }

  const query: { limit?: number; cursor?: string } = {};
  if (options.limit !== undefined) {
    query.limit = options.limit;
  }
  if (options.cursor) {
    query.cursor = options.cursor;
  }

  const response = await client.enoia.v1.workspaces[":workspaceId"].tasks[
    ":taskId"
  ].runs.$get({
    param: { workspaceId, taskId },
    query,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as ListTaskRunsResponse;
}

export default getTaskRuns;
