import { client } from "@kaneo/libs";
import type { GetRunDetailResponse } from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export type GetRunDetailOptions = {
  afterSeq?: number;
};

export async function getRunDetail(
  workspaceId: string,
  runId: string,
  options: GetRunDetailOptions = {},
): Promise<GetRunDetailResponse> {
  const query: { afterSeq?: number } = {};
  if (options.afterSeq !== undefined && options.afterSeq > 0) {
    query.afterSeq = options.afterSeq;
  }

  const response = await client.enoia.v1.workspaces[":workspaceId"].runs[
    ":runId"
  ].$get({
    param: { workspaceId, runId },
    query,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as GetRunDetailResponse;
}

export default getRunDetail;
