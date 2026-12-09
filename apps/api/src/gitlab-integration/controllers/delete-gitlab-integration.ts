import { HTTPException } from "hono/http-exception";
import { deleteProjectIntegration } from "../../integration-sync/delete-project-integration";

async function deleteGitlabIntegration(projectId: string, authorizedWorkspaceId: string) {
  const deleted = await deleteProjectIntegration(projectId, "gitlab", authorizedWorkspaceId);
  if (!deleted) {
    throw new HTTPException(404, { message: "GitLab integration not found" });
  }

  return { success: true, message: "GitLab integration deleted" };
}

export default deleteGitlabIntegration;
