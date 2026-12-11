import { client } from "@kaneo/libs";
import type { GetProjectWorkflowResponse } from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function getProjectWorkflow(
  workspaceId: string,
  projectId: string,
): Promise<GetProjectWorkflowResponse> {
  if (!workspaceId || !projectId) {
    return { workflow: null, columns: null };
  }

  const response = await client.enoia.v1.workspaces[":workspaceId"].projects[
    ":projectId"
  ].workflow.$get({
    param: { workspaceId, projectId },
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as GetProjectWorkflowResponse;
}

export default getProjectWorkflow;
