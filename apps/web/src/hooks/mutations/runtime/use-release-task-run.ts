import {
  type InfiniteData,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { releaseTaskRun } from "@/fetchers/runtime/release-task-run";
import {
  invalidateTaskExecutionCaches,
  runDetailQueryKey,
  taskRunsQueryKey,
  upsertTaskRunInInfinitePages,
} from "@/hooks/queries/runtime/run-cache";
import type {
  GetRunDetailResponse,
  ListTaskRunsResponse,
  ReleaseTaskRunRequest,
} from "@/types/runtime";

export type ReleaseTaskRunVariables = {
  workspaceId: string;
  projectId: string;
  taskId: string;
  runId: string;
  body: ReleaseTaskRunRequest;
};

export function useReleaseTaskRun() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ workspaceId, runId, body }: ReleaseTaskRunVariables) =>
      releaseTaskRun(workspaceId, runId, body),
    onSuccess: (response, { workspaceId, projectId, taskId }) => {
      queryClient.setQueryData<
        InfiniteData<ListTaskRunsResponse, string | undefined>
      >(taskRunsQueryKey(workspaceId, taskId), (prev) =>
        upsertTaskRunInInfinitePages(prev, response.run),
      );
      queryClient.setQueryData<GetRunDetailResponse>(
        runDetailQueryKey(workspaceId, response.run.runId),
        (prev) =>
          prev
            ? {
                ...prev,
                run: response.run,
                delivery: response.run.delivery,
              }
            : prev,
      );
      void invalidateTaskExecutionCaches(queryClient, {
        workspaceId,
        projectId,
        taskId,
        runId: response.run.runId,
      });
    },
  });
}

export default useReleaseTaskRun;
