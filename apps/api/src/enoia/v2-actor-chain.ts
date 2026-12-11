import type { Context } from "hono";
import type { BaseVariables } from "../openapi";
import { ApiError } from "../errors/api-error";
import { deviceSessionPrefix, workflowRequestActor } from "./workflow-actor";
export interface ActorChain {
  initiatorUserId: string | null;
  delegateType: "none" | "steward" | "domain_role" | "engine" | "integration";
  delegateId: string | null;
  delegationId: string | null;
  approverUserId: string | null;
  sessionAuthKind:
    | "impersonated"
    | "human_interactive"
    | "mcp_oauth"
    | "api_key"
    | "device_session"
    | "delegated_cli"
    | "runtime_node"
    | "verified_integration";
}
export function verifiedActorChain<E extends { Variables: BaseVariables }>(c: Context<E>): ActorChain {
  const userId = c.get("userId"),
    key = c.get("apiKey"),
    session = c.get("session");
  if (!userId || (key ? key.userId !== userId : !session || session.userId !== userId))
    throw new ApiError(401, { code: "UNAUTHORIZED", message: "Verified credentials required" });
  return {
    initiatorUserId: userId,
    delegateType: "none",
    delegateId: null,
    delegationId: null,
    approverUserId: null,
    sessionAuthKind: key
      ? "api_key"
      : session?.impersonatedBy
        ? "impersonated"
        : workflowRequestActor(c).kind === "human"
          ? "human_interactive"
          : session?.id.startsWith(deviceSessionPrefix)
            ? "device_session"
            : "mcp_oauth",
  };
}
export const isHumanInteractiveChain = (chain: ActorChain) =>
  chain.sessionAuthKind === "human_interactive" &&
  chain.delegateType === "none" &&
  !!chain.initiatorUserId &&
  !chain.delegationId &&
  !chain.delegateId;
export function assertHumanInteractiveChain(
  chain: ActorChain,
): asserts chain is ActorChain & { initiatorUserId: string; sessionAuthKind: "human_interactive" } {
  if (!isHumanInteractiveChain(chain))
    throw new ApiError(403, {
      code: "HUMAN_SESSION_REQUIRED",
      message: "An interactive user session is required",
    });
}
export function verifiedWorkflowApproval(chain: ActorChain, userId: string) {
  assertHumanInteractiveChain(chain);
  if (chain.initiatorUserId !== userId)
    throw new ApiError(403, { code: "FORBIDDEN", message: "Approval principal mismatch" });
  return { kind: "human", userId: chain.initiatorUserId } as const;
}
