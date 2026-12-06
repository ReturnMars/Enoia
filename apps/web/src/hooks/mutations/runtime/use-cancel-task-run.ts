import { useMutation, useQueryClient } from "@tanstack/react-query";
import { cancelTaskRun } from "@/fetchers/runtime/cancel-task-run";
import { invalidateTaskExecutionCaches } from "@/hooks/queries/runtime/run-cache";
import type { CancelTaskRunRequest } from "@/types/runtime";

export function useCancelTaskRun(
  workspaceId: string,
  projectId: string,
  taskId: string,
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      runId,
      body = {},
    }: {
      runId: string;
      body?: CancelTaskRunRequest;
    }) => cancelTaskRun(workspaceId, runId, body),
    onSuccess: (_data, variables) => {
      void invalidateTaskExecutionCaches(queryClient, {
        workspaceId,
        projectId,
        taskId,
        runId: variables.runId,
      });
    },
  });
}

export default useCancelTaskRun;
