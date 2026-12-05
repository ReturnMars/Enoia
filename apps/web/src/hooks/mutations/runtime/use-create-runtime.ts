import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2Icon } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import createRuntime from "@/fetchers/runtime/create-runtime";
import {
  recordNodeRealtimeSeq,
  runtimesQueryKey,
  upsertRuntimeNode,
} from "@/hooks/queries/runtime/runtime-cache";
import { i18n } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import type {
  CreateRuntimeRequest,
  RuntimeNodeResponse,
  RuntimeNodeSummary,
} from "@/types/runtime";
import { resolveCreateRuntimeErrorMessage } from "./runtime-error";

export { resolveCreateRuntimeErrorMessage };

export type IssuedRuntimeTokenEvent = {
  node: RuntimeNodeSummary;
  token: string;
  workspaceId: string;
};

export type TokenIssuedCallback = (event: IssuedRuntimeTokenEvent) => void;

export type RegisterRuntimeCallOptions = {
  onTokenIssued?: TokenIssuedCallback;
  /**
   * Optional predicate evaluated when the request fails; returning false
   * suppresses the global error toast for stale/abandoned dialog sessions.
   */
  isSessionCurrent?: () => boolean;
};

export type UseCreateRuntimeOptions = {
  onTokenIssued?: TokenIssuedCallback;
};

export function useCreateRuntime(
  workspaceId: string,
  options?: UseCreateRuntimeOptions,
) {
  const queryClient = useQueryClient();
  const onTokenIssuedRef = useRef(options?.onTokenIssued);
  const pendingCallsRef = useRef<Array<RegisterRuntimeCallOptions | undefined>>(
    [],
  );

  useEffect(() => {
    onTokenIssuedRef.current = options?.onTokenIssued;
  }, [options?.onTokenIssued]);

  const mutation = useMutation<
    RuntimeNodeResponse,
    Error,
    CreateRuntimeRequest
  >({
    gcTime: 0,
    onMutate: async () => {
      await queryClient.cancelQueries({
        queryKey: runtimesQueryKey(workspaceId),
      });
    },
    mutationFn: async (payload: CreateRuntimeRequest) => {
      const requestWorkspaceId = workspaceId;
      const callOptions = pendingCallsRef.current.shift();

      try {
        const result = await createRuntime(requestWorkspaceId, payload);

        // Hand the one-time plaintext token directly to the ephemeral UI callback
        // and NEVER return it from mutationFn so TanStack MutationCache never retains it.
        const callback = callOptions?.onTokenIssued ?? onTokenIssuedRef.current;
        callback?.({
          node: result.node,
          token: result.token,
          workspaceId: requestWorkspaceId,
        });

        return { node: result.node };
      } catch (error) {
        const shouldNotify = callOptions?.isSessionCurrent
          ? callOptions.isSessionCurrent()
          : true;
        if (shouldNotify) {
          toast.error(resolveCreateRuntimeErrorMessage(error));
        }
        throw error;
      }
    },
    onSuccess: (data) => {
      const targetWorkspaceId = data.node.workspaceId || workspaceId;
      const queryKey = runtimesQueryKey(targetWorkspaceId);
      void queryClient.cancelQueries({ queryKey });
      recordNodeRealtimeSeq(targetWorkspaceId, data.node.nodeId);
      queryClient.setQueryData<RuntimeNodeSummary[]>(queryKey, (previous) =>
        upsertRuntimeNode(previous, data.node),
      );
      toast.success(
        i18n.t("workspace:runtimes.toasts.created", {
          name: data.node.name,
          defaultValue: `Registered runtime "${data.node.name}"`,
        }),
        { icon: CheckCircle2Icon },
      );
    },
  });

  const registerRuntime = useCallback(
    (
      payload: CreateRuntimeRequest,
      callOptions?: TokenIssuedCallback | RegisterRuntimeCallOptions,
    ): Promise<RuntimeNodeResponse> => {
      const normalized: RegisterRuntimeCallOptions | undefined =
        typeof callOptions === "function"
          ? { onTokenIssued: callOptions }
          : callOptions;
      pendingCallsRef.current.push(normalized);
      return mutation.mutateAsync(payload);
    },
    [mutation],
  );

  return {
    ...mutation,
    registerRuntime,
  };
}

export default useCreateRuntime;
