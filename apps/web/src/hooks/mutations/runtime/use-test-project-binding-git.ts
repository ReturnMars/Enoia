import { useCallback, useEffect, useRef, useState } from "react";
import { testProjectBindingGit } from "@/fetchers/runtime/test-project-binding-git";
import type {
  TestProjectBindingGitRequest,
  TestProjectBindingGitResponse,
} from "@/types/runtime";

/**
 * Tests GitHub connectivity WITHOUT placing plaintext `gitAuthToken` inside
 * TanStack Query's shared `MutationCache`. Tracks a monotonic request token so
 * form edits or project switches invalidate any in-flight connectivity test.
 */
export function useTestProjectBindingGit(
  workspaceId: string,
  projectId: string,
) {
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const requestGenRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    requestGenRef.current += 1;
    setIsPending(false);
    setError(null);

    return () => {
      mountedRef.current = false;
      requestGenRef.current += 1;
    };
  }, [workspaceId, projectId]);

  const invalidatePending = useCallback(() => {
    requestGenRef.current += 1;
    setIsPending(false);
    setError(null);
  }, []);

  const submitTest = useCallback(
    async (
      body: TestProjectBindingGitRequest = {},
    ): Promise<{
      stale: boolean;
      response?: TestProjectBindingGitResponse;
    }> => {
      const targetWorkspaceId = workspaceId;
      const targetProjectId = projectId;
      requestGenRef.current += 1;
      const requestGen = requestGenRef.current;

      setIsPending(true);
      setError(null);

      try {
        const response = await testProjectBindingGit(
          targetWorkspaceId,
          targetProjectId,
          body,
        );
        const isStale =
          !mountedRef.current || requestGenRef.current !== requestGen;
        if (!isStale) {
          setIsPending(false);
        }
        return { stale: isStale, response };
      } catch (err) {
        const isStale =
          !mountedRef.current || requestGenRef.current !== requestGen;
        if (isStale) {
          return { stale: true };
        }
        const normalized =
          err instanceof Error
            ? err
            : new Error("GitHub connectivity test failed.");
        setIsPending(false);
        setError(normalized);
        throw err;
      }
    },
    [projectId, workspaceId],
  );

  return {
    submitTest,
    isPending,
    error,
    invalidatePending,
    reset: invalidatePending,
  };
}

export default useTestProjectBindingGit;
