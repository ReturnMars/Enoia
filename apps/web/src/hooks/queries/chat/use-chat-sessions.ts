import { useQuery } from "@tanstack/react-query";
import { getChatSessions } from "@/fetchers/chat/sessions";
import { chatQueryKeys } from "./chat-query-keys";

export function useChatSessions(
  workspaceId: string | undefined,
  enabled = true,
) {
  const id = workspaceId ?? "";
  return useQuery({
    queryKey: chatQueryKeys.sessions(id),
    queryFn: () => getChatSessions(id),
    enabled: Boolean(id) && enabled,
    staleTime: 15_000,
  });
}

export default useChatSessions;
