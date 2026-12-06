import { useInfiniteQuery } from "@tanstack/react-query";
import { getChatMessages } from "@/fetchers/chat/sessions";
import { chatQueryKeys } from "./chat-query-keys";

export function useChatMessages(
  workspaceId: string | undefined,
  sessionId: string | null | undefined,
  options?: { refetchInterval?: number | false },
) {
  const wsId = workspaceId ?? "";
  const sId = sessionId ?? "";

  return useInfiniteQuery({
    queryKey: chatQueryKeys.messages(wsId, sId),
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      getChatMessages(wsId, sId, { cursor: pageParam, limit: 50 }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: Boolean(wsId && sId),
    staleTime: 5_000,
    refetchOnMount: "always",
    refetchInterval: options?.refetchInterval ?? false,
  });
}

export default useChatMessages;
