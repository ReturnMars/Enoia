import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { updateProjectBinding } from "@/fetchers/runtime/update-project-binding";
import { projectBindingQueryKey } from "@/hooks/queries/runtime/run-cache";
import type {
  GetProjectBindingResponse,
  UpdateProjectBindingRequest,
  UpdateProjectBindingResponse,
} from "@/types/runtime";

// Module-level monotonic sequence per `${workspaceId}:${projectId}` prevents
// cross-instance out-of-order responses (e.g. A -> B -> A remounts) from ever
// rolling back a newer save in the shared QueryCache.
const latestBindingSaveSeqByScope = new Map<string, number>();
let nextBindingSaveSeq = 0;

/**
 * Updates a project's Runtime binding WITHOUT routing plaintext `gitAuthToken`
 * through TanStack Query's shared `MutationCache` (`variables` / `data`).
 * Locks cache writes to both the captured `(workspaceId, projectId)` and a
 * per-scope monotonic save sequence number so neither project switches nor
 * A -> B -> A remounts can cause cross-contamination or rollback.
 */
export function useUpdateProjectBinding(
  workspaceId: string,
  projectId: string,
) {
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const scopeGenRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    scopeGenRef.current += 1;
    setIsPending(false);
    setError(null);

    return () => {
      mountedRef.current = false;
      scopeGenRef.current += 1;
    };
  }, [workspaceId, projectId]);

  const reset = useCallback(() => {
    scopeGenRef.current += 1;
    setIsPending(false);
    setError(null);
  }, []);

  const submitUpdate = useCallback(
    async (
      body: UpdateProjectBindingRequest,
    ): Promise<{
      stale: boolean;
      response?: UpdateProjectBindingResponse;
    }> => {
      const targetWorkspaceId = workspaceId;
      const targetProjectId = projectId;
      const scopeKey = `${targetWorkspaceId}:${targetProjectId}`;
      const requestGen = scopeGenRef.current;

      nextBindingSaveSeq += 1;
      const saveSeq = nextBindingSaveSeq;
      latestBindingSaveSeqByScope.set(scopeKey, saveSeq);

      setIsPending(true);
      setError(null);

      try {
        const response = await updateProjectBinding(
          targetWorkspaceId,
          targetProjectId,
          body,
        );

        const targetQueryKey = projectBindingQueryKey(
          targetWorkspaceId,
          targetProjectId,
        );

        if (latestBindingSaveSeqByScope.get(scopeKey) === saveSeq) {
          // Cancel any in-flight GET for this project before committing the
          // authoritative PUT response so a slow GET can never overwrite it.
          await queryClient.cancelQueries({ queryKey: targetQueryKey });
        }

        const isLatestSaveForScope =
          latestBindingSaveSeqByScope.get(scopeKey) === saveSeq;

        if (isLatestSaveForScope) {
          queryClient.setQueryData<GetProjectBindingResponse>(targetQueryKey, {
            binding: response.binding,
          });
        }

        const isStale =
          !mountedRef.current ||
          scopeGenRef.current !== requestGen ||
          !isLatestSaveForScope;
        if (!isStale) {
          setIsPending(false);
        }

        return { stale: isStale, response };
      } catch (err) {
        const isStale =
          !mountedRef.current || scopeGenRef.current !== requestGen;
        if (isStale) {
          return { stale: true };
        }
        const normalized =
          err instanceof Error
            ? err
            : new Error("Could not save project Runtime binding.");
        setIsPending(false);
        setError(normalized);
        throw err;
      }
    },
    [projectId, queryClient, workspaceId],
  );

  return {
    submitUpdate,
    isPending,
    error,
    reset,
  };
}

export default useUpdateProjectBinding;
