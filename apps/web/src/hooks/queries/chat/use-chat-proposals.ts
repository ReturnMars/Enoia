import { useQuery } from "@tanstack/react-query";
import { getProposal, getProposals } from "@/fetchers/chat/proposals";
import { chatQueryKeys } from "./chat-query-keys";

export function useChatProposals(
  workspaceId: string | undefined,
  enabled = true,
) {
  const id = workspaceId ?? "";
  return useQuery({
    queryKey: chatQueryKeys.proposals(id),
    queryFn: () => getProposals(id),
    enabled: Boolean(id) && enabled,
    staleTime: 15_000,
  });
}

export function useChatProposal(
  workspaceId: string | undefined,
  proposalId: string | undefined,
  options?: { enabled?: boolean },
) {
  const wsId = workspaceId ?? "";
  const propId = proposalId ?? "";
  const enabled = options?.enabled ?? true;
  return useQuery({
    queryKey: chatQueryKeys.proposal(wsId, propId),
    queryFn: () => getProposal(wsId, propId),
    enabled: Boolean(wsId && propId) && enabled,
    staleTime: 30_000,
  });
}

export default useChatProposals;
