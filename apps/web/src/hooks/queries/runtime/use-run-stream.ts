import { type InfiniteData, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { streamRunEvents } from "@/fetchers/runtime/stream-run-events";
import type {
  GetRunDetailResponse,
  ListTaskRunsResponse,
  RunDeliveryStatus,
  RunStatus,
  RunStreamStatus,
  TaskRunEvent,
} from "@/types/runtime";
import {
  invalidateTaskExecutionCaches,
  isTerminalRunStatus,
  mergeRunDetailResponse,
  mergeRunEvents,
  runDetailQueryKey,
  shouldStreamRun,
  taskAcceptanceQueryKey,
  taskRunsQueryKey,
  taskWorkflowStateQueryKey,
  upsertTaskRunInInfinitePages,
} from "./run-cache";

type UseRunStreamOptions = {
  workspaceId: string;
  projectId: string;
  taskId: string;
  runId: string | undefined;
  initialAfterSeq?: number;
  enabled?: boolean;
};

export function useRunStream({
  workspaceId,
  projectId,
  taskId,
  runId,
  initialAfterSeq = 0,
  enabled = true,
}: UseRunStreamOptions): {
  status: RunStreamStatus;
  error: Error | null;
} {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<RunStreamStatus>("idle");
  const [error, setError] = useState<Error | null>(null);
  const lastStatusRef = useRef<RunStatus | null>(null);
  const lastDeliveryStatusRef = useRef<RunDeliveryStatus | null>(null);
  const initialSeqRef = useRef(initialAfterSeq);
  initialSeqRef.current = initialAfterSeq;

  useEffect(() => {
    if (!enabled || !workspaceId || !runId) {
      setStatus("idle");
      setError(null);
      return;
    }

    const controller = new AbortController();
    const pendingEvents: TaskRunEvent[] = [];
    lastStatusRef.current = null;
    lastDeliveryStatusRef.current = null;
    setError(null);

    const detailKey = runDetailQueryKey(workspaceId, runId);
    const listKey = taskRunsQueryKey(workspaceId, taskId);

    const cachedDetail =
      queryClient.getQueryData<GetRunDetailResponse>(detailKey);
    const cachedLastSeq = cachedDetail?.events.at(-1)?.seq ?? 0;
    const startAfterSeq = Math.max(initialSeqRef.current, cachedLastSeq);

    void streamRunEvents(workspaceId, runId, {
      afterSeq: startAfterSeq,
      signal: controller.signal,
      onStatusChange: (nextStatus) => {
        if (!controller.signal.aborted) {
          setStatus(nextStatus);
        }
      },
      onError: (streamError) => {
        if (!controller.signal.aborted) {
          setError(streamError);
        }
      },
      onEvent: (event) => {
        if (controller.signal.aborted) return;
        setError(null);
        const existing =
          queryClient.getQueryData<GetRunDetailResponse>(detailKey);
        if (!existing) {
          pendingEvents.push(event);
          return;
        }
        const batch =
          pendingEvents.length > 0 ? [...pendingEvents, event] : [event];
        pendingEvents.length = 0;
        queryClient.setQueryData<GetRunDetailResponse>(detailKey, (prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            events: mergeRunEvents(prev.events, batch),
            run: {
              ...prev.run,
              lastAckedSeq: Math.max(prev.run.lastAckedSeq, event.seq),
            },
          };
        });
      },
      onState: ({ run, delivery }) => {
        if (controller.signal.aborted) return;
        setError(null);

        const mergedRun = {
          ...run,
          delivery,
          resultSummary: run.resultSummary
            ? { ...run.resultSummary, delivery }
            : run.resultSummary,
        };

        const flushed = pendingEvents.length > 0 ? pendingEvents.splice(0) : [];

        queryClient.setQueryData<GetRunDetailResponse>(detailKey, (prev) =>
          mergeRunDetailResponse(prev, {
            run: mergedRun,
            delivery,
            events: flushed,
          }),
        );

        if (taskId) {
          queryClient.setQueryData<
            InfiniteData<ListTaskRunsResponse, string | undefined>
          >(listKey, (prev) => upsertTaskRunInInfinitePages(prev, mergedRun));
        }

        const prevStatus = lastStatusRef.current;
        const prevDeliveryStatus = lastDeliveryStatusRef.current;
        lastStatusRef.current = run.status;
        lastDeliveryStatusRef.current = delivery?.status ?? null;

        const stillNeedsStream = shouldStreamRun(mergedRun, delivery);
        const enteredTerminal =
          isTerminalRunStatus(run.status) && prevStatus !== run.status;
        const enteredReconcile =
          (run.status === "interrupted" ||
            run.status === "reconcile_required") &&
          prevStatus !== run.status;
        const deliverySettled =
          delivery !== null &&
          (delivery.status === "pr_created" || delivery.status === "failed") &&
          prevDeliveryStatus !== delivery.status;

        const statusTransitioned =
          prevStatus !== null && prevStatus !== run.status;

        if (
          !stillNeedsStream ||
          enteredTerminal ||
          enteredReconcile ||
          deliverySettled
        ) {
          void invalidateTaskExecutionCaches(queryClient, {
            workspaceId,
            projectId,
            taskId,
          });
        } else if (statusTransitioned && taskId) {
          void queryClient.invalidateQueries({
            queryKey: taskWorkflowStateQueryKey(workspaceId, taskId),
          });
          void queryClient.invalidateQueries({
            queryKey: taskAcceptanceQueryKey(workspaceId, taskId),
          });
        }

        // Once the run no longer requires live streaming, actively abort the
        // connection so the client never holds idle SSE streams or reconnects.
        if (!stillNeedsStream) {
          setStatus("closed");
          controller.abort();
        }
      },
    });

    return () => {
      controller.abort();
    };
  }, [enabled, projectId, queryClient, runId, taskId, workspaceId]);

  return { status, error };
}

export default useRunStream;
