import { useMutation, useQueryClient } from "@tanstack/react-query";
import { cancelTaskRun } from "@/fetchers/runtime/cancel-task-run";
import { invalidateTaskExecutionCaches } from "@/hooks/queries/runtime/run-cache";
import type { CancelTaskRunRequest } from "@/types/runtime";

export type CancelTaskRunVariables = {
  workspaceId: string;
  projectId: string;
  taskId: string;
  runId: string;
  body?: CancelTaskRunRequest;
};

export function useCancelTaskRun() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ workspaceId, runId, body = {} }: CancelTaskRunVariables) =>
      cancelTaskRun(workspaceId, runId, body),
    onSuccess: (_data, { workspaceId, projectId, taskId, runId }) => {
      void invalidateTaskExecutionCaches(queryClient, {
        workspaceId,
        projectId,
        taskId,
        runId,
      });
    },
  });
}

export default useCancelTaskRun;
