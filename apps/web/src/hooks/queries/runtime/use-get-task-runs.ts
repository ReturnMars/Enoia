import {
  type InfiniteData,
  replaceEqualDeep,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { getTaskRuns } from "@/fetchers/runtime/get-task-runs";
import type { ListTaskRunsResponse } from "@/types/runtime";
import {
  flattenTaskRunsPages,
  mergeTaskRunsInfiniteData,
  taskRunsQueryKey,
} from "./run-cache";

function isInfiniteTaskRunsData(
  value: unknown,
): value is InfiniteData<ListTaskRunsResponse, string | undefined> {
  return (
    typeof value === "object" &&
    value !== null &&
    "pages" in value &&
    Array.isArray((value as { pages: unknown }).pages) &&
    "pageParams" in value &&
    Array.isArray((value as { pageParams: unknown }).pageParams)
  );
}

export function useGetTaskRuns(
  workspaceId: string,
  taskId: string,
  options?: { enabled?: boolean; limit?: number },
) {
  const isEnabled =
    Boolean(workspaceId) && Boolean(taskId) && (options?.enabled ?? true);
  const limit = options?.limit ?? 25;

  const query = useInfiniteQuery<
    ListTaskRunsResponse,
    Error,
    InfiniteData<ListTaskRunsResponse, string | undefined>,
    ReturnType<typeof taskRunsQueryKey>,
    string | undefined
  >({
    queryKey: taskRunsQueryKey(workspaceId, taskId),
    initialPageParam: undefined,
    queryFn: ({ pageParam }) =>
      getTaskRuns(workspaceId, taskId, {
        limit,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined,
    enabled: isEnabled,
    refetchOnMount: "always",
    staleTime: 0,
    // Preserves fresher SSE run states across page fetches & background refetches.
    structuralSharing: (oldData, newData) => {
      if (isInfiniteTaskRunsData(oldData) && isInfiniteTaskRunsData(newData)) {
        return replaceEqualDeep(
          oldData,
          mergeTaskRunsInfiniteData(oldData, newData),
        );
      }
      return replaceEqualDeep(oldData, newData);
    },
  });

  const runs = useMemo(
    () => flattenTaskRunsPages(query.data?.pages),
    [query.data?.pages],
  );

  return {
    ...query,
    runs,
  };
}

export default useGetTaskRuns;
