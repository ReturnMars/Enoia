import { replaceEqualDeep, useQuery } from "@tanstack/react-query";
import { getRunDetail } from "@/fetchers/runtime/get-run-detail";
import type { GetRunDetailResponse } from "@/types/runtime";
import { mergeRunDetailResponse, runDetailQueryKey } from "./run-cache";

function isRunDetailResponse(value: unknown): value is GetRunDetailResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "run" in value &&
    "events" in value &&
    Array.isArray((value as { events: unknown }).events)
  );
}

export function useGetRunDetail(
  workspaceId: string,
  runId: string | undefined,
  options?: { enabled?: boolean },
) {
  const isEnabled =
    Boolean(workspaceId) && Boolean(runId) && (options?.enabled ?? true);

  return useQuery({
    queryKey: runDetailQueryKey(workspaceId, runId ?? ""),
    queryFn: () => getRunDetail(workspaceId, runId ?? ""),
    enabled: isEnabled,
    refetchOnMount: "always",
    staleTime: 0,
    // Atomically merges incoming REST detail responses against live SSE cache
    // state right at cache commit time, eliminating any async gap between
    // reading existing cache and writing the fetched response.
    structuralSharing: (oldData, newData) => {
      if (isRunDetailResponse(oldData) && isRunDetailResponse(newData)) {
        return replaceEqualDeep(
          oldData,
          mergeRunDetailResponse(oldData, newData),
        );
      }
      return replaceEqualDeep(oldData, newData);
    },
  });
}

export default useGetRunDetail;
