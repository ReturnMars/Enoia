import { getApiUrl } from "@/fetchers/get-api-url";

function chatBase(workspaceId: string): string {
  return getApiUrl(`/enoia/v1/workspaces/${encodeURIComponent(workspaceId)}/chat`);
}

export function getModelConfigsUrl(
  workspaceId: string,
  scene = "default",
): string {
  const params = new URLSearchParams({ scene });
  return `${chatBase(workspaceId)}/model-configs?${params.toString()}`;
}

export function getModelConfigCollectionUrl(workspaceId: string): string {
  return `${chatBase(workspaceId)}/model-configs`;
}

export function getModelConfigUrl(
  workspaceId: string,
  configId: string,
): string {
  return `${chatBase(workspaceId)}/model-configs/${encodeURIComponent(configId)}`;
}

export function getModelConfigTestUrl(
  workspaceId: string,
  configId: string,
): string {
  return `${getModelConfigUrl(workspaceId, configId)}/test`;
}

export function getChatSessionsUrl(workspaceId: string): string {
  return `${chatBase(workspaceId)}/sessions`;
}

export function getChatSessionUrl(
  workspaceId: string,
  sessionId: string,
): string {
  return `${chatBase(workspaceId)}/sessions/${encodeURIComponent(sessionId)}`;
}

export function getChatMessagesUrl(
  workspaceId: string,
  sessionId: string,
  options?: { cursor?: number; limit?: number },
): string {
  const base = `${getChatSessionUrl(workspaceId, sessionId)}/messages`;
  if (!options) return base;
  const params = new URLSearchParams();
  if (typeof options.cursor === "number") {
    params.set("cursor", String(options.cursor));
  }
  if (typeof options.limit === "number") {
    params.set("limit", String(options.limit));
  }
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

export function getProposalsUrl(workspaceId: string): string {
  return `${chatBase(workspaceId)}/proposals`;
}

export function getProposalUrl(
  workspaceId: string,
  proposalId: string,
): string {
  return `${chatBase(workspaceId)}/proposals/${encodeURIComponent(proposalId)}`;
}

export function getProposalConfirmUrl(
  workspaceId: string,
  proposalId: string,
): string {
  return `${getProposalUrl(workspaceId, proposalId)}/confirm`;
}

export function getProposalCancelUrl(
  workspaceId: string,
  proposalId: string,
): string {
  return `${getProposalUrl(workspaceId, proposalId)}/cancel`;
}
