import { useQuery, useQueryClient } from "@tanstack/react-query";
import getRuntimes from "@/fetchers/runtime/get-runtimes";
import type { RuntimeNodeSummary } from "@/types/runtime";
import {
  mergeAuthoritativeRuntimesList,
  nextRuntimeClock,
  runtimesQueryKey,
} from "./runtime-cache";
import { useRuntimeStream } from "./use-runtime-stream";

const FALLBACK_REFETCH_INTERVAL_MS = 2_500;

export function useGetRuntimes(
  workspaceId: string,
  options?: { enabled?: boolean; enableStream?: boolean },
) {
  const isEnabled = Boolean(workspaceId) && (options?.enabled ?? true);
  const enableStream = options?.enableStream ?? true;
  const queryClient = useQueryClient();

  const streamState = useRuntimeStream(workspaceId, {
    enabled: isEnabled && enableStream,
  });

  const queryKey = runtimesQueryKey(workspaceId);

  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const fetchStartedSeq = nextRuntimeClock();
      const fetched = await getRuntimes(workspaceId);
      const current = queryClient.getQueryData<RuntimeNodeSummary[]>(queryKey);
      return mergeAuthoritativeRuntimesList(
        workspaceId,
        current,
        fetched,
        fetchStartedSeq,
      );
    },
    enabled: isEnabled,
    // When SSE is disconnected/reconnecting, poll every 2.5s (< 3s SLA).
    // When SSE is live, useRuntimeStream drives an unstarvable 15s reconciliation interval.
    refetchInterval:
      streamState === "live" ? false : FALLBACK_REFETCH_INTERVAL_MS,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });

  return {
    ...query,
    streamState,
  };
}

export default useGetRuntimes;
