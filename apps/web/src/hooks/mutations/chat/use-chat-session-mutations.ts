import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  createChatSession,
  deleteChatSession,
} from "@/fetchers/chat/sessions";
import { chatQueryKeys } from "@/hooks/queries/chat/chat-query-keys";
import type { ChatScope, ChatSession } from "@/types/chat";

export function useCreateChatSession(workspaceId: string) {
  const queryClient = useQueryClient();

  return useMutation<
    ChatSession,
    Error,
    { scope: ChatScope; title?: string }
  >({
    mutationFn: (payload) => createChatSession(workspaceId, payload),
    onSuccess: (created) => {
      queryClient.setQueryData<ChatSession[]>(
        chatQueryKeys.sessions(workspaceId),
        (prev) => {
          const list = prev ?? [];
          if (list.some((item) => item.sessionId === created.sessionId)) {
            return list;
          }
          return [created, ...list];
        },
      );
      void queryClient.invalidateQueries({
        queryKey: chatQueryKeys.sessions(workspaceId),
      });
    },
  });
}

export function useDeleteChatSession(workspaceId: string) {
  const queryClient = useQueryClient();

  return useMutation<{ ok: true }, Error, string>({
    mutationFn: (sessionId) => deleteChatSession(workspaceId, sessionId),
    onSuccess: (_data, sessionId) => {
      queryClient.setQueryData<ChatSession[]>(
        chatQueryKeys.sessions(workspaceId),
        (prev) => (prev ?? []).filter((item) => item.sessionId !== sessionId),
      );
      queryClient.removeQueries({
        queryKey: chatQueryKeys.messages(workspaceId, sessionId),
      });
      void queryClient.invalidateQueries({
        queryKey: chatQueryKeys.sessions(workspaceId),
      });
    },
  });
}
