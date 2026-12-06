import type { ConfirmProposalResponse, Proposal } from "@/types/chat";
import { chatFetchJson } from "./chat-http";
import {
  getProposalCancelUrl,
  getProposalConfirmUrl,
  getProposalsUrl,
  getProposalUrl,
} from "./chat-urls";

export async function getProposals(workspaceId: string): Promise<Proposal[]> {
  if (!workspaceId) return [];
  const data = await chatFetchJson<{ proposals: Proposal[] }>(
    getProposalsUrl(workspaceId),
    { method: "GET" },
  );
  return data.proposals;
}

export async function getProposal(
  workspaceId: string,
  proposalId: string,
): Promise<Proposal> {
  const data = await chatFetchJson<{ proposal: Proposal }>(
    getProposalUrl(workspaceId, proposalId),
    { method: "GET" },
  );
  return data.proposal;
}

export async function confirmProposal(
  workspaceId: string,
  proposalId: string,
): Promise<ConfirmProposalResponse> {
  return chatFetchJson<ConfirmProposalResponse>(
    getProposalConfirmUrl(workspaceId, proposalId),
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
}

export async function cancelProposal(
  workspaceId: string,
  proposalId: string,
): Promise<Proposal> {
  const data = await chatFetchJson<{ proposal: Proposal }>(
    getProposalCancelUrl(workspaceId, proposalId),
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
  return data.proposal;
}
