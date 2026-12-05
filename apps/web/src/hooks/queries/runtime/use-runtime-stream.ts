import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { getRuntimeStreamUrl } from "@/fetchers/runtime/runtime-urls";
import type { RuntimeNodeSummary, RuntimeStreamState } from "@/types/runtime";
import {
  isRuntimeNodeSummary,
  recordNodeRealtimeSeq,
  runtimesQueryKey,
  upsertRuntimeNode,
} from "./runtime-cache";

const RECONNECT_DELAY_MS = 3_000;
export const LIVE_RECONCILE_INTERVAL_MS = 15_000;

export function useRuntimeStream(
  workspaceId: string,
  options?: { enabled?: boolean },
): RuntimeStreamState {
  const enabled = Boolean(workspaceId) && (options?.enabled ?? true);
  const queryClient = useQueryClient();
  const [streamState, setStreamState] = useState<RuntimeStreamState>(() =>
    typeof EventSource === "undefined" ? "reconnecting" : "connecting",
  );

  useEffect(() => {
    if (!enabled) {
      return;
    }

    if (typeof EventSource === "undefined") {
      setStreamState("reconnecting");
      return;
    }

    let disposed = false;
    let source: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    const queryKey = runtimesQueryKey(workspaceId);

    const clearReconnectTimer = () => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const connect = () => {
      if (disposed) return;

      clearReconnectTimer();
      const nextSource = new EventSource(getRuntimeStreamUrl(workspaceId), {
        withCredentials: true,
      });
      source = nextSource;

      const handleOpen = () => {
        if (disposed || source !== nextSource) return;
        setStreamState("live");

        // Reconcile on open/reconnect without duplicating an already in-flight GET.
        // If a GET is already in-flight on top of existing cached data, let it
        // finish cleanly; if no GET is currently in-flight, invalidate immediately.
        const existingQuery = queryClient.getQueryCache().find({ queryKey });
        const isAlreadyFetching =
          existingQuery?.state.fetchStatus === "fetching";
        const hasCachedData = existingQuery?.state.data !== undefined;

        if (isAlreadyFetching && hasCachedData) {
          return;
        }

        if (isAlreadyFetching) {
          void existingQuery.promise?.then(
            () => {
              if (disposed || source !== nextSource) return;
              void queryClient
                .invalidateQueries({
                  queryKey,
                  refetchType: "active",
                })
                .catch(() => {});
            },
            () => {
              // Swallow CancelledError or query errors cleanly so no unhandled rejection occurs.
            },
          );
          return;
        }

        void queryClient
          .invalidateQueries({
            queryKey,
            refetchType: "active",
          })
          .catch(() => {});
      };

      const handleRuntimeUpdated = (event: Event) => {
        if (disposed || source !== nextSource) return;
        const messageEvent = event as MessageEvent<string>;
        if (typeof messageEvent.data !== "string") return;

        try {
          const parsed: unknown = JSON.parse(messageEvent.data);
          if (
            !isRuntimeNodeSummary(parsed) ||
            parsed.workspaceId !== workspaceId
          ) {
            return;
          }
          setStreamState("live");
          recordNodeRealtimeSeq(workspaceId, parsed.nodeId);
          queryClient.setQueryData<RuntimeNodeSummary[]>(queryKey, (previous) =>
            upsertRuntimeNode(previous, parsed),
          );
        } catch {
          // Ignore malformed SSE frames without disrupting the stream.
        }
      };

      const handleError = () => {
        if (disposed || source !== nextSource) return;
        setStreamState("reconnecting");

        if (nextSource.readyState === EventSource.CLOSED) {
          nextSource.close();
          source = null;
          reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
        }
      };

      nextSource.addEventListener("open", handleOpen);
      nextSource.addEventListener("runtime_updated", handleRuntimeUpdated);
      nextSource.addEventListener("error", handleError);
    };

    setStreamState("connecting");
    connect();

    return () => {
      disposed = true;
      clearReconnectTimer();
      source?.close();
      source = null;
    };
  }, [enabled, queryClient, workspaceId]);

  // Periodic reconciliation while SSE is live, independent of setQueryData
  // timestamps so continuous SSE traffic never starves list reconciliation.
  useEffect(() => {
    if (!enabled || streamState !== "live") {
      return;
    }

    const queryKey = runtimesQueryKey(workspaceId);
    const intervalId = setInterval(() => {
      void queryClient
        .invalidateQueries({
          queryKey,
          refetchType: "active",
        })
        .catch(() => {});
    }, LIVE_RECONCILE_INTERVAL_MS);

    return () => {
      clearInterval(intervalId);
    };
  }, [enabled, queryClient, streamState, workspaceId]);

  return streamState;
}

export default useRuntimeStream;
