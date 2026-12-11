import { client } from "@kaneo/libs";
import { isRuntimeNodeSummary } from "@/hooks/queries/runtime/runtime-cache";
import { HttpError } from "@/lib/http-error";
import type { RuntimeNodeSummary } from "@/types/runtime";

async function getRuntimes(workspaceId: string): Promise<RuntimeNodeSummary[]> {
  if (!workspaceId) return [];

  const response = await client.enoia.v1.workspaces[":workspaceId"].runtimes.$get({
    param: { workspaceId },
  });

  if (!response.ok) {
    throw await HttpError.fromResponse(response);
  }

  const data: unknown = await response.json();
  if (
    typeof data !== "object" ||
    data === null ||
    !("runtimes" in data) ||
    !Array.isArray((data as { runtimes: unknown }).runtimes)
  ) {
    throw new Error(
      "Invalid runtimes response payload: expected { runtimes: RuntimeNodeSummary[] }",
    );
  }

  const rawList = (data as { runtimes: unknown[] }).runtimes;
  const validated: RuntimeNodeSummary[] = [];
  for (const item of rawList) {
    if (!isRuntimeNodeSummary(item)) {
      throw new Error(
        "Invalid runtime node summary entry in runtimes response",
      );
    }
    validated.push(item);
  }

  return validated;
}

export default getRuntimes;
