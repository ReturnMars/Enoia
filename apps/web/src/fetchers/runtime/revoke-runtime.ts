import { client } from "@kaneo/libs";
import { HttpError } from "@/lib/http-error";
import type { RuntimeNodeResponse } from "@/types/runtime";

async function revokeRuntime(
  workspaceId: string,
  nodeId: string,
): Promise<RuntimeNodeResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"].runtimes[
    ":nodeId"
  ].revoke.$post({
    param: { workspaceId, nodeId },
  });

  if (!response.ok) {
    throw await HttpError.fromResponse(response);
  }

  return (await response.json()) as RuntimeNodeResponse;
}

export default revokeRuntime;
