import { client } from "@kaneo/libs";
import { HttpError } from "@/lib/http-error";
import type {
  CreateRuntimeRequest,
  CreateRuntimeResponse,
} from "@/types/runtime";

async function createRuntime(
  workspaceId: string,
  payload: CreateRuntimeRequest,
): Promise<CreateRuntimeResponse> {
  const response = await client.enoia.v1.workspaces[":workspaceId"].runtimes.$post(
    {
      param: { workspaceId },
      json: payload,
    },
  );

  if (!response.ok) {
    throw await HttpError.fromResponse(response);
  }

  return (await response.json()) as CreateRuntimeResponse;
}

export default createRuntime;
