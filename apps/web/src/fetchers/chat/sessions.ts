import type {
  ChatMessagesResponse,
  ChatScope,
  ChatSession,
} from "@/types/chat";
import { chatFetchJson } from "./chat-http";
import {
  getChatMessagesUrl,
  getChatSessionsUrl,
  getChatSessionUrl,
} from "./chat-urls";

export async function getChatSessions(
  workspaceId: string,
): Promise<ChatSession[]> {
  if (!workspaceId) return [];
  const data = await chatFetchJson<{ sessions: ChatSession[] }>(
    getChatSessionsUrl(workspaceId),
    { method: "GET" },
  );
  return data.sessions;
}

export async function createChatSession(
  workspaceId: string,
  payload: { scope: ChatScope; title?: string },
): Promise<ChatSession> {
  const data = await chatFetchJson<{ session: ChatSession }>(
    getChatSessionsUrl(workspaceId),
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return data.session;
}

export async function deleteChatSession(
  workspaceId: string,
  sessionId: string,
): Promise<{ ok: true }> {
  return chatFetchJson<{ ok: true }>(
    getChatSessionUrl(workspaceId, sessionId),
    { method: "DELETE" },
  );
}

export async function getChatMessages(
  workspaceId: string,
  sessionId: string,
  options?: { cursor?: number; limit?: number },
): Promise<ChatMessagesResponse> {
  if (!workspaceId || !sessionId) {
    return { messages: [], nextCursor: null };
  }
  return chatFetchJson<ChatMessagesResponse>(
    getChatMessagesUrl(workspaceId, sessionId, {
      cursor: options?.cursor ?? 0,
      limit: options?.limit ?? 50,
    }),
    { method: "GET" },
  );
}
