import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PauseCircleIcon } from "lucide-react";
import drainRuntime from "@/fetchers/runtime/drain-runtime";
import {
  recordNodeRealtimeSeq,
  runtimesQueryKey,
  upsertRuntimeNode,
} from "@/hooks/queries/runtime/runtime-cache";
import { i18n } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import type { RuntimeNodeSummary } from "@/types/runtime";
import { resolveManageRuntimeErrorMessage } from "./runtime-error";

export function useDrainRuntime(workspaceId: string) {
  const queryClient = useQueryClient();
  const queryKey = runtimesQueryKey(workspaceId);

  return useMutation({
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey });
    },
    mutationFn: (nodeId: string) => drainRuntime(workspaceId, nodeId),
    onSuccess: (data) => {
      void queryClient.cancelQueries({ queryKey });
      recordNodeRealtimeSeq(workspaceId, data.node.nodeId);
      queryClient.setQueryData<RuntimeNodeSummary[]>(queryKey, (current) =>
        upsertRuntimeNode(current, data.node),
      );
      toast.success(
        i18n.t("workspace:runtimes.toasts.drained", {
          name: data.node.name,
          defaultValue: `Paused accepting runs on "${data.node.name}"`,
        }),
        { icon: PauseCircleIcon },
      );
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey });
      toast.error(
        resolveManageRuntimeErrorMessage(
          error,
          "workspace:runtimes.toasts.drainFailed",
          "Could not pause runtime",
        ),
      );
    },
  });
}

export default useDrainRuntime;
