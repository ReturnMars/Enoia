import { client } from "@kaneo/libs";
import { isRuntimeNodeSummary } from "@/hooks/queries/runtime/runtime-cache";
import { HttpError } from "@/lib/http-error";
import type { RuntimeNodeSummary } from "@/types/runtime";

async function getRuntimes(workspaceId: string): Promise<RuntimeNodeSummary[]> {
  if (!workspaceId) return [];

  const response = await client.orbyt.workspaces[":workspaceId"].runtimes.$get({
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
    return [];
  }

  return (data as { runtimes: unknown[] }).runtimes.filter(
    isRuntimeNodeSummary,
  );
}

export default getRuntimes;
