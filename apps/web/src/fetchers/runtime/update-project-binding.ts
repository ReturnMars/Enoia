import { client } from "@kaneo/libs";
import type {
  UpdateProjectBindingRequest,
  UpdateProjectBindingResponse,
} from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function updateProjectBinding(
  workspaceId: string,
  projectId: string,
  body: UpdateProjectBindingRequest,
): Promise<UpdateProjectBindingResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"].projects[
    ":projectId"
  ].binding.$put({
    param: { workspaceId, projectId },
    json: body,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as UpdateProjectBindingResponse;
}

export default updateProjectBinding;
