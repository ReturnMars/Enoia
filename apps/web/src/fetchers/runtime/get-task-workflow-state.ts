import { client } from "@kaneo/libs";
import type { TaskWorkflowStateResponse } from "@/types/runtime";
import { RuntimeApiError } from "./runtime-http";

export async function getTaskWorkflowState(
  workspaceId: string,
  taskId: string,
): Promise<TaskWorkflowStateResponse> {
  if (!workspaceId || !taskId) {
    return {
      workflowState: {
        workspaceId,
        projectId: "",
        taskId,
        currentCandidateId: null,
        autoReviewRejectCount: 0,
        humanRejectCount: 0,
        circuitBreakerTripped: false,
        circuitBreakerReason: null,
        pendingReworkContext: null,
        lastAutoDispatchKey: null,
        waitingReason: null,
        updatedAt: null,
      },
      currentCandidate: null,
      candidates: [],
      reviews: [],
      availableDispatchRoles: [],
      eligibleReviewNodes: [],
    };
  }

  const response = await client.enoia.v1.workspaces[":workspaceId"].tasks[
    ":taskId"
  ]["workflow-state"].$get({
    param: { workspaceId, taskId },
  });

  if (!response.ok) {
    throw await RuntimeApiError.fromResponse(response);
  }

  return (await response.json()) as TaskWorkflowStateResponse;
}

export default getTaskWorkflowState;
