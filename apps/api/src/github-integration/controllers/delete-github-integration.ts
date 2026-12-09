import { HTTPException } from "hono/http-exception";
import { deleteProjectIntegration } from "../../integration-sync/delete-project-integration";

async function deleteGithubIntegration(projectId: string, authorizedWorkspaceId: string) {
  const deleted = await deleteProjectIntegration(projectId, "github", authorizedWorkspaceId);
  if (!deleted) {
    throw new HTTPException(404, { message: "GitHub integration not found" });
  }

  return { success: true, message: "GitHub integration deleted" };
}

export default deleteGithubIntegration;
