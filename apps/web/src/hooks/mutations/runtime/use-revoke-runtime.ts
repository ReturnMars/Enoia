import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ShieldOffIcon } from "lucide-react";
import revokeRuntime from "@/fetchers/runtime/revoke-runtime";
import {
  recordNodeRealtimeSeq,
  runtimesQueryKey,
  upsertRuntimeNode,
} from "@/hooks/queries/runtime/runtime-cache";
import { i18n } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import type { RuntimeNodeSummary } from "@/types/runtime";
import { resolveManageRuntimeErrorMessage } from "./runtime-error";

export function useRevokeRuntime(workspaceId: string) {
  const queryClient = useQueryClient();
  const queryKey = runtimesQueryKey(workspaceId);

  return useMutation({
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey });
    },
    mutationFn: (nodeId: string) => revokeRuntime(workspaceId, nodeId),
    onSuccess: (data) => {
      void queryClient.cancelQueries({ queryKey });
      recordNodeRealtimeSeq(workspaceId, data.node.nodeId);
      queryClient.setQueryData<RuntimeNodeSummary[]>(queryKey, (current) =>
        upsertRuntimeNode(current, data.node),
      );
      toast.success(
        i18n.t("workspace:runtimes.toasts.revoked", {
          name: data.node.name,
          defaultValue: `Revoked token for "${data.node.name}"`,
        }),
        { icon: ShieldOffIcon },
      );
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey });
      toast.error(
        resolveManageRuntimeErrorMessage(
          error,
          "workspace:runtimes.toasts.revokeFailed",
          "Could not revoke runtime token",
        ),
      );
    },
  });
}

export default useRevokeRuntime;
