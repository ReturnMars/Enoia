import { client } from "@kaneo/libs";
import type {
  CancelTaskRunRequest,
  CancelTaskRunResponse,
} from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function cancelTaskRun(
  workspaceId: string,
  runId: string,
  body: CancelTaskRunRequest = {},
): Promise<CancelTaskRunResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"].runs[
    ":runId"
  ].cancel.$post({
    param: { workspaceId, runId },
    json: body,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as CancelTaskRunResponse;
}

export default cancelTaskRun;
