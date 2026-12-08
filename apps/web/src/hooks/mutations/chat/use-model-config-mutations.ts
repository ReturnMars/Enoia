import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { ChatApiError } from "@/fetchers/chat/chat-http";
import {
  createModelConfig,
  deleteModelConfig,
  patchModelConfig,
  testModelConfig,
} from "@/fetchers/chat/model-configs";
import { chatQueryKeys } from "@/hooks/queries/chat/chat-query-keys";
import type {
  ModelConfig,
  NewModelConfig,
  PatchModelConfig,
  TestModelConfigResponse,
} from "@/types/chat";

type SanitizedCreateVariables = Omit<NewModelConfig, "apiKey"> & {
  secretToken: number;
};

type SanitizedPatchVariables = {
  configId: string;
  patch: Omit<PatchModelConfig, "apiKey">;
  hasApiKey: boolean;
  secretToken?: number;
};

/**
 * Create a model config without ever placing plaintext `apiKey` inside
 * TanStack MutationCache `variables` or `data`.
 * Uses `networkMode: "always"` so offline pauses never queue a plaintext key.
 */
export function useCreateModelConfig(workspaceId: string) {
  const queryClient = useQueryClient();
  const secretsByTokenRef = useRef<Map<number, string>>(new Map());
  const nextTokenRef = useRef(1);

  useEffect(() => {
    const map = secretsByTokenRef.current;
    return () => {
      map.clear();
    };
  }, []);

  const mutation = useMutation<ModelConfig, Error, SanitizedCreateVariables>({
    gcTime: 0,
    networkMode: "always",
    mutationFn: async ({ secretToken, ...sanitizedVariables }) => {
      const apiKey = secretsByTokenRef.current.get(secretToken);
      secretsByTokenRef.current.delete(secretToken);
      if (!apiKey) {
        throw new ChatApiError(
          400,
          "API key must be re-entered before saving.",
          {
            code: "BAD_REQUEST",
          },
        );
      }
      try {
        return await createModelConfig(workspaceId, {
          ...sanitizedVariables,
          apiKey,
        });
      } finally {
        secretsByTokenRef.current.delete(secretToken);
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: chatQueryKeys.modelConfigsRoot(workspaceId),
      });
    },
  });

  const { mutateAsync, reset: resetMutation } = mutation;

  const submitCreate = useCallback(
    (payload: NewModelConfig): Promise<ModelConfig> => {
      const { apiKey, ...sanitized } = payload;
      const secretToken = nextTokenRef.current;
      nextTokenRef.current += 1;
      secretsByTokenRef.current.set(secretToken, apiKey);
      return mutateAsync({ ...sanitized, secretToken }).finally(() => {
        secretsByTokenRef.current.delete(secretToken);
      });
    },
    [mutateAsync],
  );

  const reset = useCallback(() => {
    secretsByTokenRef.current.clear();
    resetMutation();
  }, [resetMutation]);

  return {
    ...mutation,
    reset,
    submitCreate,
  };
}

/**
 * Patch a model config without ever placing plaintext `apiKey` inside
 * TanStack MutationCache `variables` or `data`.
 * Uses `networkMode: "always"` so offline pauses never queue a plaintext key.
 * If `hasApiKey` is true and the ephemeral secret is missing, fails loudly
 * instead of silently stripping `apiKey` and sending a partial PATCH.
 */
export function usePatchModelConfig(workspaceId: string) {
  const queryClient = useQueryClient();
  const secretsByTokenRef = useRef<Map<number, string>>(new Map());
  const nextTokenRef = useRef(1);

  useEffect(() => {
    const map = secretsByTokenRef.current;
    return () => {
      map.clear();
    };
  }, []);

  const mutation = useMutation<ModelConfig, Error, SanitizedPatchVariables>({
    gcTime: 0,
    networkMode: "always",
    mutationFn: async ({ configId, patch, hasApiKey, secretToken }) => {
      const apiKey =
        secretToken !== undefined
          ? secretsByTokenRef.current.get(secretToken)
          : undefined;
      if (secretToken !== undefined) {
        secretsByTokenRef.current.delete(secretToken);
      }

      if (hasApiKey && !apiKey) {
        throw new ChatApiError(
          400,
          "API key must be re-entered before saving.",
          {
            code: "BAD_REQUEST",
          },
        );
      }

      try {
        const body: PatchModelConfig = hasApiKey
          ? { ...patch, apiKey }
          : { ...patch };
        return await patchModelConfig(workspaceId, configId, body);
      } finally {
        if (secretToken !== undefined) {
          secretsByTokenRef.current.delete(secretToken);
        }
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: chatQueryKeys.modelConfigsRoot(workspaceId),
      });
    },
  });

  const { mutateAsync, reset: resetMutation } = mutation;

  const submitPatch = useCallback(
    (configId: string, payload: PatchModelConfig): Promise<ModelConfig> => {
      const { apiKey, ...rest } = payload;
      const hasApiKey = typeof apiKey === "string" && apiKey.length > 0;
      let secretToken: number | undefined;
      if (hasApiKey) {
        secretToken = nextTokenRef.current;
        nextTokenRef.current += 1;
        secretsByTokenRef.current.set(secretToken, apiKey);
      }
      return mutateAsync({
        configId,
        patch: rest,
        hasApiKey,
        secretToken,
      }).finally(() => {
        if (secretToken !== undefined) {
          secretsByTokenRef.current.delete(secretToken);
        }
      });
    },
    [mutateAsync],
  );

  const reset = useCallback(() => {
    secretsByTokenRef.current.clear();
    resetMutation();
  }, [resetMutation]);

  return {
    ...mutation,
    reset,
    submitPatch,
  };
}

export function useDeleteModelConfig(workspaceId: string) {
  const queryClient = useQueryClient();

  return useMutation<{ ok: true }, Error, string>({
    mutationFn: (configId) => deleteModelConfig(workspaceId, configId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: chatQueryKeys.modelConfigsRoot(workspaceId),
      });
    },
  });
}

export function useTestModelConfig(workspaceId: string) {
  return useMutation<TestModelConfigResponse, Error, string>({
    gcTime: 0,
    mutationFn: (configId) => testModelConfig(workspaceId, configId),
  });
}
