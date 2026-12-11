import { client } from "@kaneo/libs";
import type {
  DispatchTaskRunRequest,
  DispatchTaskRunResponse,
} from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function dispatchTaskRun(
  workspaceId: string,
  body: DispatchTaskRunRequest,
): Promise<DispatchTaskRunResponse> {
  const response = await client.enoia.v1.workspaces[
    ":workspaceId"
  ].runs.dispatch.$post({
    param: { workspaceId },
    json: body,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as DispatchTaskRunResponse;
}

export default dispatchTaskRun;
