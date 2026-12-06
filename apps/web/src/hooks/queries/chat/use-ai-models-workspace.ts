import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { authClient } from "@/lib/auth-client";

/**
 * Matches backend `apps/api/src/utils/split-roles.ts`:
 * Parses comma-separated composite roles without turning padded owner strings
 * into an ownership grant.
 */
export function splitWorkspaceRoles(role: string | null | undefined): string[] {
  if (typeof role !== "string") return [];
  const names = role
    .split(",")
    .filter((name) => name.trim() !== "owner" || name === "owner")
    .map((name) => name.trim())
    .filter(Boolean);
  return [...new Set(names)];
}

export function isWorkspaceManagerRole(
  role: string | null | undefined,
): boolean {
  return splitWorkspaceRoles(role).some(
    (value) => value === "owner" || value === "admin",
  );
}

export function useAiModelsWorkspace(requestedWorkspaceId?: string) {
  const activeOrgState = authClient.useActiveOrganization();
  const organizationsState = authClient.useListOrganizations();

  const {
    data: activeOrganization,
    isPending: isActiveOrgPending,
    error: activeOrgError,
  } = activeOrgState;
  const {
    data: organizations,
    isPending: isOrganizationsPending,
    error: organizationsError,
  } = organizationsState;

  const normalizedRequested = requestedWorkspaceId?.trim() || undefined;
  const matchedOrg = normalizedRequested
    ? organizations?.find((org) => org.id === normalizedRequested)
    : undefined;

  const workspaceError = normalizedRequested
    ? !matchedOrg
      ? organizationsError
      : null
    : activeOrgError;
  const isWorkspaceError = Boolean(workspaceError);

  // P1-6: Never let a placeholder workspace object mask an organizations query error
  // when `?workspaceId=` is provided and the org list failed to load.
  const workspace = normalizedRequested
    ? (matchedOrg ??
      (organizationsError ? null : { id: normalizedRequested, name: "" }))
    : (activeOrganization ?? null);

  const workspaceId = workspace?.id ?? "";
  const workspaceName = workspace?.name ?? "";

  // Never spin forever when there is genuinely no active organization.
  const isWorkspaceLoading = normalizedRequested
    ? isOrganizationsPending && !matchedOrg
    : isActiveOrgPending;

  const refetchWorkspace = useCallback(() => {
    const activeRefetch = (
      activeOrgState as { refetch?: () => unknown }
    ).refetch;
    const listRefetch = (
      organizationsState as { refetch?: () => unknown }
    ).refetch;
    void activeRefetch?.();
    void listRefetch?.();
  }, [activeOrgState, organizationsState]);

  const roleQuery = useQuery({
    queryKey: ["chat", "workspace-member-role", workspaceId],
    enabled: Boolean(workspaceId),
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } =
        await authClient.organization.getActiveMemberRole({
          query: { organizationId: workspaceId },
        });
      if (error) {
        throw new Error(
          error.message || "Failed to resolve workspace member role",
        );
      }
      return data?.role ?? null;
    },
  });

  const role = roleQuery.data ?? undefined;
  const isAdmin = !roleQuery.isError && isWorkspaceManagerRole(role);

  return {
    workspaceId,
    workspaceName,
    isWorkspaceLoading,
    isWorkspaceError,
    workspaceError,
    refetchWorkspace,
    role,
    isAdmin,
    isCheckingRole: Boolean(workspaceId) && roleQuery.isPending,
    isRoleError: Boolean(workspaceId) && roleQuery.isError,
    roleError: roleQuery.error,
    refetchRole: roleQuery.refetch,
  };
}
