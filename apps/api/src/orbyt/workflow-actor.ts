import { AsyncLocalStorage } from "node:async_hooks";
import type { Context } from "hono";
import type { WorkflowActor } from "@orbyt/workflow-engine";
import type { BaseVariables } from "../openapi";

const mcpDispatch = new AsyncLocalStorage<true>();
export const mcpSessionPrefix = "orbyt-mcp:";
export const deviceSessionPrefix = "orbyt-device:";
const legacyMcpToken = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export function dispatchMcpRequest(request: Request, dispatch: (request: Request) => Response | Promise<Response>) {
  return mcpDispatch.run(true, dispatch, request);
}

export function isMcpDispatch() {
  return mcpDispatch.getStore() === true;
}

export function isNonInteractiveSession(session: { id: string; token: string; impersonatedBy?: string | null | undefined }) {
  return !!session.impersonatedBy || session.id.startsWith(mcpSessionPrefix) || session.id.startsWith(deviceSessionPrefix) ||
    legacyMcpToken.test(session.id) || legacyMcpToken.test(session.token);
}

export function isWriteRequest(method: string) {
  return !["GET", "HEAD", "OPTIONS"].includes(method);
}

export function workflowRequestActor<Environment extends { Variables: BaseVariables }>(context: Context<Environment>): WorkflowActor {
  const session = context.get("session");
  const userId = context.get("userId");
  if (!session || !userId || session.userId !== userId || context.get("apiKey") || isMcpDispatch() ||
    isNonInteractiveSession(session)) return { kind: "ai_mcp" };
  return { kind: "human", userId };
}
