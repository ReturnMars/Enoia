import { client } from "@kaneo/libs";
import type {
  TestProjectBindingGitRequest,
  TestProjectBindingGitResponse,
} from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function testProjectBindingGit(
  workspaceId: string,
  projectId: string,
  body: TestProjectBindingGitRequest = {},
): Promise<TestProjectBindingGitResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"].projects[
    ":projectId"
  ].binding["test-git"].$post({
    param: { workspaceId, projectId },
    json: body,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as TestProjectBindingGitResponse;
}

export default testProjectBindingGit;
