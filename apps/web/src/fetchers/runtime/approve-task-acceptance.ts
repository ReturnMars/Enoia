import { client } from "@kaneo/libs";
import type {
  ApproveAcceptanceRequest,
  ApproveAcceptanceResponse,
} from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function approveTaskAcceptance(
  workspaceId: string,
  taskId: string,
  body: ApproveAcceptanceRequest,
): Promise<ApproveAcceptanceResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"].tasks[
    ":taskId"
  ].acceptance.approve.$post({
    param: { workspaceId, taskId },
    json: body,
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as ApproveAcceptanceResponse;
}

export default approveTaskAcceptance;
