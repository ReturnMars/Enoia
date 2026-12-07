import {
  type InfiniteData,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { cancelProposal, confirmProposal } from "@/fetchers/chat/proposals";
import { chatQueryKeys } from "@/hooks/queries/chat/chat-query-keys";
import { runtimesQueryKey } from "@/hooks/queries/runtime/runtime-cache";
import {
  projectRoleTemplatesQueryKey,
  projectWorkflowQueryKey,
} from "@/hooks/queries/runtime/workflow-cache";
import type {
  ChatMessagesResponse,
  ConfirmProposalResponse,
  Proposal,
  ProposalStatus,
} from "@/types/chat";
import { extractChatErrorInfo } from "./chat-error";

function patchProposalInCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  workspaceId: string,
  proposalId: string,
  updater: (current: Proposal) => Proposal,
) {
  queryClient.setQueryData<Proposal>(
    chatQueryKeys.proposal(workspaceId, proposalId),
    (prev) => (prev ? updater(prev) : prev),
  );

  queryClient.setQueryData<Proposal[]>(
    chatQueryKeys.proposals(workspaceId),
    (prev) => {
      if (!prev) return prev;
      let changed = false;
      const next = prev.map((item) => {
        if (item.proposalId !== proposalId) return item;
        changed = true;
        return updater(item);
      });
      return changed ? next : prev;
    },
  );

  queryClient.setQueriesData<InfiniteData<ChatMessagesResponse, number>>(
    { queryKey: chatQueryKeys.messagesRoot(workspaceId) },
    (prev) => {
      if (!prev || !Array.isArray(prev.pages)) return prev;
      let changed = false;
      const pages = prev.pages.map((page) => {
        let pageChanged = false;
        const messages = page.messages.map((msg) => {
          const hasMatch = msg.proposals.some(
            (item) => item.proposalId === proposalId,
          );
          if (!hasMatch) return msg;
          pageChanged = true;
          changed = true;
          return {
            ...msg,
            proposals: msg.proposals.map((item) =>
              item.proposalId === proposalId ? updater(item) : item,
            ),
          };
        });
        return pageChanged ? { ...page, messages } : page;
      });
      return changed ? { ...prev, pages } : prev;
    },
  );
}

function syncTerminalErrorStatus(
  queryClient: ReturnType<typeof useQueryClient>,
  workspaceId: string,
  proposalId: string,
  error: unknown,
) {
  const info = extractChatErrorInfo(error);
  let nextStatus: ProposalStatus | null = null;
  if (info.code === "PROPOSAL_STALE") {
    nextStatus = "conflict";
  } else if (info.code === "PROPOSAL_EXPIRED") {
    nextStatus = "expired";
  }
  if (nextStatus) {
    patchProposalInCaches(queryClient, workspaceId, proposalId, (current) => ({
      ...current,
      status: nextStatus,
    }));
  }
  if (
    info.code === "PROPOSAL_STALE" ||
    info.code === "PROPOSAL_EXPIRED" ||
    info.code === "PROPOSAL_NOT_PENDING"
  ) {
    void queryClient.invalidateQueries({
      queryKey: chatQueryKeys.proposals(workspaceId),
    });
    void queryClient.invalidateQueries({
      queryKey: chatQueryKeys.messagesRoot(workspaceId),
    });
  }
}

export function useConfirmProposal(workspaceId: string) {
  const queryClient = useQueryClient();

  return useMutation<ConfirmProposalResponse, Error, Proposal>({
    mutationFn: (proposal) => confirmProposal(workspaceId, proposal.proposalId),
    onSuccess: (data) => {
      const { proposal, receipt } = data;
      patchProposalInCaches(
        queryClient,
        workspaceId,
        proposal.proposalId,
        () => proposal,
      );

      // Refresh chat state
      void queryClient.invalidateQueries({
        queryKey: chatQueryKeys.proposals(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: chatQueryKeys.messagesRoot(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: chatQueryKeys.sessions(workspaceId),
      });

      // Refresh board, tasks, project list, task details, relations, and runtimes
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      if (proposal.projectId) {
        void queryClient.invalidateQueries({
          queryKey: ["tasks", proposal.projectId],
        });
        void queryClient.invalidateQueries({
          queryKey: ["task-relations", "project", proposal.projectId],
        });
      }
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      void queryClient.invalidateQueries({ queryKey: ["assigned-tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["task-relations"] });

      if (receipt.type === "create_tasks") {
        for (const taskId of receipt.taskIds) {
          void queryClient.invalidateQueries({ queryKey: ["task", taskId] });
        }
      } else if (receipt.type === "transition_task") {
        void queryClient.invalidateQueries({
          queryKey: ["task", receipt.taskId],
        });
        void queryClient.invalidateQueries({
          queryKey: ["activities", receipt.taskId],
        });
      } else if (receipt.type === "dispatch_run") {
        void queryClient.invalidateQueries({
          queryKey: ["task", receipt.taskId],
        });
        void queryClient.invalidateQueries({
          queryKey: runtimesQueryKey(workspaceId),
        });
      } else if (receipt.type === "update_workflow") {
        void queryClient.invalidateQueries({
          queryKey: projectWorkflowQueryKey(workspaceId, receipt.projectId),
        });
        void queryClient.invalidateQueries({
          queryKey: projectRoleTemplatesQueryKey(
            workspaceId,
            receipt.projectId,
          ),
        });
      }
    },
    onError: (error, proposal) => {
      syncTerminalErrorStatus(
        queryClient,
        workspaceId,
        proposal.proposalId,
        error,
      );
    },
  });
}

export function useCancelProposal(workspaceId: string) {
  const queryClient = useQueryClient();

  return useMutation<Proposal, Error, Proposal>({
    mutationFn: (proposal) => cancelProposal(workspaceId, proposal.proposalId),
    onSuccess: (updatedProposal) => {
      patchProposalInCaches(
        queryClient,
        workspaceId,
        updatedProposal.proposalId,
        () => updatedProposal,
      );
      void queryClient.invalidateQueries({
        queryKey: chatQueryKeys.proposals(workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: chatQueryKeys.messagesRoot(workspaceId),
      });
    },
    onError: (error, proposal) => {
      syncTerminalErrorStatus(
        queryClient,
        workspaceId,
        proposal.proposalId,
        error,
      );
    },
  });
}
