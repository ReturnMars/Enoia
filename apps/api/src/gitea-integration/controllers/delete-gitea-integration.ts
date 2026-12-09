import { HTTPException } from "hono/http-exception";
import { deleteProjectIntegration } from "../../integration-sync/delete-project-integration";

async function deleteGiteaIntegration(projectId: string, authorizedWorkspaceId: string) {
  const deleted = await deleteProjectIntegration(projectId, "gitea", authorizedWorkspaceId);
  if (!deleted) {
    throw new HTTPException(404, { message: "Gitea integration not found" });
  }

  return { success: true, message: "Gitea integration deleted" };
}

export default deleteGiteaIntegration;
