import { client } from "@kaneo/libs";
import type { GetRunEventsResponse } from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export type GetRunEventsOptions = {
  afterSeq?: number;
  limit?: number;
};

export async function getRunEvents(
  workspaceId: string,
  runId: string,
  options: GetRunEventsOptions = {},
): Promise<GetRunEventsResponse> {
  const query: { afterSeq?: number; limit?: number } = {};
  if (options.afterSeq !== undefined && options.afterSeq > 0) {
    query.afterSeq = options.afterSeq;
  }
  if (options.limit !== undefined) {
    query.limit = options.limit;
  }

  const response = await client.enoia.v1.workspaces[":workspaceId"].runs[
    ":runId"
  ].events.$get({
    param: { workspaceId, runId },
    query,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as GetRunEventsResponse;
}

export default getRunEvents;
