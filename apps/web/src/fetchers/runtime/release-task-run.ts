import { client } from "@kaneo/libs";
import type {
  ReleaseTaskRunRequest,
  ReleaseTaskRunResponse,
} from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function releaseTaskRun(
  workspaceId: string,
  runId: string,
  body: ReleaseTaskRunRequest,
): Promise<ReleaseTaskRunResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"].runs[
    ":runId"
  ].release.$post({
    param: { workspaceId, runId },
    json: body,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as ReleaseTaskRunResponse;
}

export default releaseTaskRun;
