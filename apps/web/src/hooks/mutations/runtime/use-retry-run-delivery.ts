import { useMutation, useQueryClient } from "@tanstack/react-query";
import { retryRunDelivery } from "@/fetchers/runtime/retry-run-delivery";
import {
  invalidateTaskExecutionCaches,
  patchRunDeliveryInDetail,
  runDetailQueryKey,
} from "@/hooks/queries/runtime/run-cache";
import type { GetRunDetailResponse } from "@/types/runtime";

export type RetryRunDeliveryVariables = {
  workspaceId: string;
  projectId: string;
  taskId: string;
  runId: string;
};

export function useRetryRunDelivery() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ workspaceId, runId }: RetryRunDeliveryVariables) =>
      retryRunDelivery(workspaceId, runId),
    onSuccess: (response, { workspaceId, projectId, taskId, runId }) => {
      queryClient.setQueryData<GetRunDetailResponse>(
        runDetailQueryKey(workspaceId, runId),
        (prev) => patchRunDeliveryInDetail(prev, response.delivery),
      );
      void invalidateTaskExecutionCaches(queryClient, {
        workspaceId,
        projectId,
        taskId,
        runId,
      });
    },
  });
}

export default useRetryRunDelivery;
