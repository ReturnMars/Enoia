import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PlayCircleIcon } from "lucide-react";
import resumeRuntime from "@/fetchers/runtime/resume-runtime";
import {
  recordNodeRealtimeSeq,
  runtimesQueryKey,
  upsertRuntimeNode,
} from "@/hooks/queries/runtime/runtime-cache";
import { i18n } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import type { RuntimeNodeSummary } from "@/types/runtime";
import { resolveManageRuntimeErrorMessage } from "./runtime-error";

export function useResumeRuntime(workspaceId: string) {
  const queryClient = useQueryClient();
  const queryKey = runtimesQueryKey(workspaceId);

  return useMutation({
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey });
    },
    mutationFn: (nodeId: string) => resumeRuntime(workspaceId, nodeId),
    onSuccess: (data) => {
      void queryClient.cancelQueries({ queryKey });
      recordNodeRealtimeSeq(workspaceId, data.node.nodeId);
      queryClient.setQueryData<RuntimeNodeSummary[]>(queryKey, (current) =>
        upsertRuntimeNode(current, data.node),
      );
      toast.success(
        i18n.t("workspace:runtimes.toasts.resumed", {
          name: data.node.name,
          defaultValue: `Resumed accepting runs on "${data.node.name}"`,
        }),
        { icon: PlayCircleIcon },
      );
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey });
      toast.error(
        resolveManageRuntimeErrorMessage(
          error,
          "workspace:runtimes.toasts.resumeFailed",
          "Could not resume runtime",
        ),
      );
    },
  });
}

export default useResumeRuntime;
