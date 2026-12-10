import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  appendLibraryRevision,
  approveV2Acceptance,
  archiveLibraryDocument,
  bootstrapWorkspaceDelivery,
  cancelDeliveryAttempt,
  createBackendProfile,
  createLibraryDraft,
  createV2Project,
  createWorkspaceRole,
  decideV2Action,
  disableBackendProfile,
  publishLibraryDocument,
  publishRoleRevision,
  reconcileReleaseAttempt,
  rejectV2Acceptance,
  resumeTaskDelivery,
  revokeWorkspaceRole,
  setProjectRoleBinding,
  startTaskDelivery,
  switchDeliveryBackend,
} from "@/fetchers/v2";
import { v2QueryKeys } from "@/hooks/queries/v2/query-keys";

export function useDecideV2Action(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      actionId,
      decision,
    }: {
      actionId: string;
      decision: "confirm" | "cancel";
    }) => decideV2Action(actionId, decision),
    onSuccess: (data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.inbox(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.action(workspaceId, variables.actionId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.deliveriesPrefix(workspaceId),
      });
      const taskId =
        data.status === "confirmed" &&
        typeof data.receipt?.resultRef?.taskId === "string"
          ? data.receipt.resultRef.taskId
          : undefined;
      if (taskId) {
        void queryClient.invalidateQueries({
          queryKey: v2QueryKeys.deliveryReportPrefix(workspaceId, taskId),
        });
        void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      }
      if (data.action.projectId) {
        void queryClient.invalidateQueries({
          queryKey: ["tasks", data.action.projectId],
        });
      }
    },
  });
}

export function useCreateV2Project(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof createV2Project>[1]) =>
      createV2Project(workspaceId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.projects(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.roles(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.workflows(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.librariesPrefix(workspaceId),
      });
    },
  });
}

export function useBootstrapWorkspaceDelivery(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => bootstrapWorkspaceDelivery(workspaceId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.roles(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.workflows(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.librariesPrefix(workspaceId),
      });
    },
  });
}

export function useCreateWorkspaceRole(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof createWorkspaceRole>[1]) =>
      createWorkspaceRole(workspaceId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.roles(workspaceId),
      });
    },
  });
}

export function usePublishRoleRevision(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof publishRoleRevision>[1]) =>
      publishRoleRevision(workspaceId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.roles(workspaceId),
      });
    },
  });
}

export function useRevokeWorkspaceRole(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (roleId: string) => revokeWorkspaceRole(workspaceId, roleId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.roles(workspaceId),
      });
    },
  });
}

export function useSetProjectRoleBinding(
  workspaceId: string,
  projectId: string,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof setProjectRoleBinding>[2]) =>
      setProjectRoleBinding(workspaceId, projectId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.projectBindings(workspaceId, projectId),
      });
    },
  });
}

export function useCreateBackendProfile(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof createBackendProfile>[1]) =>
      createBackendProfile(workspaceId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.backends(workspaceId),
      });
    },
  });
}

export function useDisableBackendProfile(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof disableBackendProfile>[1]) =>
      disableBackendProfile(workspaceId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.backends(workspaceId),
      });
    },
  });
}

export function useCreateLibraryDraft(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof createLibraryDraft>[1]) =>
      createLibraryDraft(workspaceId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.librariesPrefix(workspaceId),
      });
    },
  });
}

export function useAppendLibraryRevision(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof appendLibraryRevision>[1]) =>
      appendLibraryRevision(workspaceId, payload),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.librariesPrefix(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.libraryDetail(workspaceId, variables.documentId),
      });
    },
  });
}

export function usePublishLibraryDocument(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof publishLibraryDocument>[1]) =>
      publishLibraryDocument(workspaceId, payload),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.librariesPrefix(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.libraryDetail(workspaceId, variables.documentId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.workflows(workspaceId),
      });
    },
  });
}

export function useArchiveLibraryDocument(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof archiveLibraryDocument>[1]) =>
      archiveLibraryDocument(workspaceId, payload),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.librariesPrefix(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.libraryDetail(workspaceId, variables.documentId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.workflows(workspaceId),
      });
    },
  });
}

export function useStartTaskDelivery(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      projectId,
      ...payload
    }: { projectId: string } & Parameters<typeof startTaskDelivery>[2]) =>
      startTaskDelivery(workspaceId, projectId, payload),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.inbox(workspaceId),
      });
      if (data.status === "confirmed") {
        void queryClient.invalidateQueries({
          queryKey: v2QueryKeys.deliveriesPrefix(workspaceId),
        });
        const taskId =
          typeof data.result?.taskId === "string"
            ? data.result.taskId
            : typeof data.receipt?.resultRef?.taskId === "string"
              ? data.receipt.resultRef.taskId
              : null;
        if (taskId) {
          void queryClient.invalidateQueries({
            queryKey: v2QueryKeys.deliveryReportPrefix(workspaceId, taskId),
          });
        }
      }
    },
  });
}

export function useSwitchDeliveryBackend(
  workspaceId: string,
  projectId: string,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof switchDeliveryBackend>[2]) =>
      switchDeliveryBackend(workspaceId, projectId, payload),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.inbox(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.deliveryReportPrefix(workspaceId, variables.taskId),
      });
    },
  });
}

export function useResumeTaskDelivery(workspaceId: string, projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof resumeTaskDelivery>[2]) =>
      resumeTaskDelivery(workspaceId, projectId, payload),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.deliveryReportPrefix(workspaceId, variables.taskId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.deliveriesPrefix(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.inbox(workspaceId),
      });
    },
  });
}

export function useCancelDeliveryAttempt(
  workspaceId: string,
  projectId: string,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof cancelDeliveryAttempt>[2]) =>
      cancelDeliveryAttempt(workspaceId, projectId, payload),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.deliveryReportPrefix(workspaceId, variables.taskId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.deliveriesPrefix(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.inbox(workspaceId),
      });
    },
  });
}

export function useReconcileReleaseAttempt(
  workspaceId: string,
  projectId: string,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof reconcileReleaseAttempt>[2]) =>
      reconcileReleaseAttempt(workspaceId, projectId, payload),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.deliveryReportPrefix(workspaceId, variables.taskId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.deliveriesPrefix(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.inbox(workspaceId),
      });
    },
  });
}

export function useApproveV2Acceptance(workspaceId: string, projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof approveV2Acceptance>[2]) =>
      approveV2Acceptance(workspaceId, projectId, payload),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.deliveryReportPrefix(workspaceId, variables.taskId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.deliveriesPrefix(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.inbox(workspaceId),
      });
      void queryClient.invalidateQueries({ queryKey: ["tasks", projectId] });
      void queryClient.invalidateQueries({
        queryKey: ["task", variables.taskId],
      });
    },
  });
}

export function useRejectV2Acceptance(workspaceId: string, projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Parameters<typeof rejectV2Acceptance>[2]) =>
      rejectV2Acceptance(workspaceId, projectId, payload),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.deliveryReportPrefix(workspaceId, variables.taskId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.deliveriesPrefix(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: v2QueryKeys.inbox(workspaceId),
      });
      void queryClient.invalidateQueries({ queryKey: ["tasks", projectId] });
      void queryClient.invalidateQueries({
        queryKey: ["task", variables.taskId],
      });
    },
  });
}
