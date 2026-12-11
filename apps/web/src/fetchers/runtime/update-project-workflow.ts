import { client } from "@kaneo/libs";
import type {
  UpdateProjectWorkflowRequest,
  UpdateProjectWorkflowResponse,
} from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function updateProjectWorkflow(
  workspaceId: string,
  projectId: string,
  body: UpdateProjectWorkflowRequest,
): Promise<UpdateProjectWorkflowResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"].projects[
    ":projectId"
  ].workflow.$put({
    param: { workspaceId, projectId },
    json: body,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as UpdateProjectWorkflowResponse;
}

export default updateProjectWorkflow;
