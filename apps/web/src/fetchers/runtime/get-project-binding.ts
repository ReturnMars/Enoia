import { client } from "@kaneo/libs";
import type { GetProjectBindingResponse } from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function getProjectBinding(
  workspaceId: string,
  projectId: string,
): Promise<GetProjectBindingResponse> {
  if (!workspaceId || !projectId) {
    return { binding: null };
  }

  const response = await client.enoia.v1.workspaces[":workspaceId"].projects[
    ":projectId"
  ].binding.$get({
    param: { workspaceId, projectId },
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as GetProjectBindingResponse;
}

export default getProjectBinding;
