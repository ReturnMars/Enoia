import { client } from "@kaneo/libs";
import type {
  RejectAcceptanceRequest,
  RejectAcceptanceResponse,
} from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function rejectTaskAcceptance(
  workspaceId: string,
  taskId: string,
  body: RejectAcceptanceRequest,
): Promise<RejectAcceptanceResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"].tasks[
    ":taskId"
  ].acceptance.reject.$post({
    param: { workspaceId, taskId },
    json: {
      candidateId: body.candidateId,
      expectedStatusRevision: body.expectedStatusRevision,
      reason: body.reason,
      autoDispatchRework: body.autoDispatchRework ?? true,
    },
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as RejectAcceptanceResponse;
}

export default rejectTaskAcceptance;
