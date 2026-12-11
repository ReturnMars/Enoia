import { client } from "@kaneo/libs";
import type { RetryRunDeliveryResponse } from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function retryRunDelivery(
  workspaceId: string,
  runId: string,
): Promise<RetryRunDeliveryResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"].runs[":runId"][
    "retry-delivery"
  ].$post({
    param: { workspaceId, runId },
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as RetryRunDeliveryResponse;
}

export default retryRunDelivery;
