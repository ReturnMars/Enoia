import { useQuery } from "@tanstack/react-query";
import {
  type DeliveriesFilterParams,
  getV2ActionDetail,
  getV2Backends,
  getV2Deliveries,
  getV2DeliveryReport,
  getV2Inbox,
  getV2Libraries,
  getV2LibraryDetail,
  getV2ProjectRoleBindings,
  getV2Projects,
  getV2Roles,
  getV2WorkflowDetail,
  getV2Workflows,
  inspectV2Project,
  type LibrariesFilterParams,
} from "@/fetchers/v2";
import { isV2ErrorCode, V2ApiError } from "@/fetchers/v2/v2-http";
import { v2QueryKeys } from "./query-keys";

export function useV2Projects(
  workspaceId: string | undefined,
  options?: { enabled?: boolean },
) {
  const id = workspaceId ?? "";
  return useQuery({
    queryKey: v2QueryKeys.projects(id),
    queryFn: () => getV2Projects(id),
    enabled: Boolean(id) && (options?.enabled ?? true),
    staleTime: 10_000,
  });
}

export function useV2Inbox(
  workspaceId: string | undefined,
  options?: { enabled?: boolean; refetchInterval?: number | false },
) {
  const id = workspaceId ?? "";
  return useQuery({
    queryKey: v2QueryKeys.inbox(id),
    queryFn: () => getV2Inbox(id),
    enabled: Boolean(id) && (options?.enabled ?? true),
    staleTime: 10_000,
    refetchInterval: options?.refetchInterval ?? 15_000,
  });
}

export function useV2ActionDetail(
  workspaceId: string | undefined,
  actionId: string | undefined,
  options?: { enabled?: boolean },
) {
  const wId = workspaceId ?? "";
  const aId = actionId ?? "";
  return useQuery({
    queryKey: v2QueryKeys.action(wId, aId),
    queryFn: () => getV2ActionDetail(wId, aId),
    enabled: Boolean(wId && aId) && (options?.enabled ?? true),
    retry: (count, error) => {
      if (
        error instanceof V2ApiError &&
        (error.status === 403 || error.status === 404)
      ) {
        return false;
      }
      return count < 2;
    },
  });
}

export function useV2Deliveries(
  workspaceId: string | undefined,
  filters?: DeliveriesFilterParams,
  options?: { enabled?: boolean; refetchInterval?: number | false },
) {
  const id = workspaceId ?? "";
  return useQuery({
    queryKey: v2QueryKeys.deliveries(id, filters),
    queryFn: () => getV2Deliveries(id, filters),
    enabled: Boolean(id) && (options?.enabled ?? true),
    staleTime: 5_000,
    refetchInterval: options?.refetchInterval ?? 10_000,
  });
}

export function useV2DeliveryReport(
  workspaceId: string | undefined,
  taskId: string | undefined,
  options?: {
    enabled?: boolean;
    projectId?: string;
    refetchInterval?: number | false;
  },
) {
  const wId = workspaceId ?? "";
  const tId = taskId ?? "";
  const pId = options?.projectId;
  return useQuery({
    queryKey: v2QueryKeys.deliveryReport(wId, tId, pId),
    queryFn: () => getV2DeliveryReport(wId, tId, pId),
    enabled: Boolean(wId && tId) && (options?.enabled ?? true),
    retry: (count, error) => {
      if (
        isV2ErrorCode(error, "DELIVERY_NOT_FOUND") ||
        (error instanceof V2ApiError &&
          (error.status === 403 || error.status === 404))
      ) {
        return false;
      }
      return count < 2;
    },
    refetchInterval: (query) => {
      if (options?.refetchInterval !== undefined) {
        return options.refetchInterval;
      }
      const err = query.state.error;
      if (err instanceof V2ApiError && (err.status === 403 || err.status === 404)) {
        return false;
      }
      const data = query.state.data;
      if (!data) return false;
      const hasLiveAttempt =
        Array.isArray(data.attempts) &&
        data.attempts.some((a) => !a.releasedAt);
      const isInFlight =
        hasLiveAttempt ||
        (data.task.disposition === "normal" &&
          (data.task.stage === "in_progress" ||
            data.task.stage === "in_review" ||
            data.task.stage === "ready"));
      return isInFlight ? 4_000 : false;
    },
  });
}

export function useV2Roles(
  workspaceId: string | undefined,
  options?: { enabled?: boolean },
) {
  const id = workspaceId ?? "";
  return useQuery({
    queryKey: v2QueryKeys.roles(id),
    queryFn: () => getV2Roles(id),
    enabled: Boolean(id) && (options?.enabled ?? true),
    staleTime: 15_000,
  });
}

export function useV2Backends(
  workspaceId: string | undefined,
  options?: { enabled?: boolean },
) {
  const id = workspaceId ?? "";
  return useQuery({
    queryKey: v2QueryKeys.backends(id),
    queryFn: () => getV2Backends(id),
    enabled: Boolean(id) && (options?.enabled ?? true),
    staleTime: 15_000,
  });
}

export function useV2ProjectRoleBindings(
  workspaceId: string | undefined,
  projectId: string | undefined,
  options?: { enabled?: boolean },
) {
  const wId = workspaceId ?? "";
  const pId = projectId ?? "";
  return useQuery({
    queryKey: v2QueryKeys.projectBindings(wId, pId),
    queryFn: () => getV2ProjectRoleBindings(wId, pId),
    enabled: Boolean(wId && pId) && (options?.enabled ?? true),
    staleTime: 15_000,
  });
}

export function useV2ProjectInspect(
  workspaceId: string | undefined,
  projectId: string | undefined,
  options?: { enabled?: boolean },
) {
  const wId = workspaceId ?? "";
  const pId = projectId ?? "";
  return useQuery({
    queryKey: v2QueryKeys.projectInspect(wId, pId),
    queryFn: () => inspectV2Project(wId, pId),
    enabled: Boolean(wId && pId) && (options?.enabled ?? true),
    staleTime: 30_000,
    retry: false,
  });
}

export function useV2Libraries(
  workspaceId: string | undefined,
  filters?: LibrariesFilterParams,
  options?: { enabled?: boolean },
) {
  const id = workspaceId ?? "";
  return useQuery({
    queryKey: v2QueryKeys.libraries(id, filters),
    queryFn: () => getV2Libraries(id, filters),
    enabled: Boolean(id) && (options?.enabled ?? true),
    staleTime: 10_000,
  });
}

export function useV2LibraryDetail(
  workspaceId: string | undefined,
  documentId: string | undefined,
  options?: { enabled?: boolean },
) {
  const wId = workspaceId ?? "";
  const dId = documentId ?? "";
  return useQuery({
    queryKey: v2QueryKeys.libraryDetail(wId, dId),
    queryFn: () => getV2LibraryDetail(wId, dId),
    enabled: Boolean(wId && dId) && (options?.enabled ?? true),
    retry: (count, error) => {
      if (
        error instanceof V2ApiError &&
        (error.status === 403 || error.status === 404)
      ) {
        return false;
      }
      return count < 2;
    },
  });
}

export function useV2Workflows(
  workspaceId: string | undefined,
  options?: { enabled?: boolean },
) {
  const id = workspaceId ?? "";
  return useQuery({
    queryKey: v2QueryKeys.workflows(id),
    queryFn: () => getV2Workflows(id),
    enabled: Boolean(id) && (options?.enabled ?? true),
    staleTime: 15_000,
  });
}

export function useV2WorkflowDetail(
  workspaceId: string | undefined,
  workflowRevisionId: string | undefined,
  options?: { enabled?: boolean },
) {
  const wId = workspaceId ?? "";
  const wfId = workflowRevisionId ?? "";
  return useQuery({
    queryKey: v2QueryKeys.workflowDetail(wId, wfId),
    queryFn: () => getV2WorkflowDetail(wId, wfId),
    enabled: Boolean(wId && wfId) && (options?.enabled ?? true),
  });
}

export { v2QueryKeys };
