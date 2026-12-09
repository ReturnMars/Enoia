import { HTTPException } from "hono/http-exception";
import { deleteProjectIntegration } from "../../integration-sync/delete-project-integration";
import { publishEvent } from "../../events";

export default async function deleteTangledIntegration(projectId: string, authorizedWorkspaceId: string) {
  const deleted = await deleteProjectIntegration(projectId, "tangled", authorizedWorkspaceId);
  if (!deleted)
    throw new HTTPException(404, { message: "Tangled integration not found" });
  await publishEvent("project.updated", { projectId, linksChanged: true });
  return { success: true as const };
}
