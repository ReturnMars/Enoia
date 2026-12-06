export const chatQueryKeys = {
  all: (workspaceId: string) => ["chat", workspaceId] as const,
  modelConfigs: (workspaceId: string, scene = "default") =>
    ["chat", workspaceId, "model-configs", scene] as const,
  modelConfigsRoot: (workspaceId: string) =>
    ["chat", workspaceId, "model-configs"] as const,
  sessions: (workspaceId: string) => ["chat", workspaceId, "sessions"] as const,
  messages: (workspaceId: string, sessionId: string) =>
    ["chat", workspaceId, "messages", sessionId] as const,
  messagesRoot: (workspaceId: string) =>
    ["chat", workspaceId, "messages"] as const,
  proposals: (workspaceId: string) =>
    ["chat", workspaceId, "proposals"] as const,
  proposal: (workspaceId: string, proposalId: string) =>
    ["chat", workspaceId, "proposal", proposalId] as const,
};
