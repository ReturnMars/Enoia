import {
  ChatApiError,
  parseModelDetailCode,
  sanitizeHttpStatus,
} from "@/fetchers/chat/chat-http";
import { i18n } from "@/lib/i18n";
import { formatApprovalGateLabel } from "@/lib/task-workflow-error";
import type { ModelDetailCode } from "@/types/chat";

export type ChatErrorInfo = {
  status?: number;
  code?: string;
  reasonCode?: string;
  httpStatus?: number;
  detailCode?: ModelDetailCode;
  gate?: string;
  blockingTaskIds?: string[];
};

export function formatHttpStatusBadge(httpStatus: unknown): string | null {
  const valid = sanitizeHttpStatus(httpStatus);
  return valid !== undefined ? `HTTP ${valid}` : null;
}

type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

const defaultTranslate: TranslateFn = (key, options) => i18n.t(key, options);

export function extractChatErrorInfo(error: unknown): ChatErrorInfo {
  if (error instanceof ChatApiError) {
    return {
      status: error.status,
      code: error.code,
      reasonCode: error.reasonCode,
      httpStatus: sanitizeHttpStatus(error.httpStatus),
      detailCode: parseModelDetailCode(error.detailCode),
      gate: error.gate,
      blockingTaskIds: error.blockingTaskIds,
    };
  }
  if (typeof error === "object" && error !== null) {
    const obj = error as Record<string, unknown>;
    return {
      status: typeof obj.status === "number" ? obj.status : undefined,
      code: typeof obj.code === "string" ? obj.code : undefined,
      reasonCode:
        typeof obj.reasonCode === "string" ? obj.reasonCode : undefined,
      httpStatus: sanitizeHttpStatus(obj.httpStatus),
      detailCode: parseModelDetailCode(obj.detailCode),
      gate: typeof obj.gate === "string" ? obj.gate : undefined,
      blockingTaskIds:
        Array.isArray(obj.blockingTaskIds) &&
        obj.blockingTaskIds.every((item) => typeof item === "string")
          ? obj.blockingTaskIds
          : undefined,
    };
  }
  return {};
}

export function resolveChatErrorCodeMessage(
  code: string | undefined,
  options?: {
    reasonCode?: string;
    httpStatus?: number;
    detailCode?: ModelDetailCode;
    gate?: string;
    blockingTaskIds?: string[];
    fallbackKey?: string;
    fallbackDefault?: string;
    t?: TranslateFn;
  },
): string {
  const t = options?.t ?? defaultTranslate;

  switch (code) {
    case "FORBIDDEN":
      return t("workspace:chat.errors.forbidden", {
        defaultValue: "You do not have permission to perform this action.",
      });
    case "HUMAN_SESSION_REQUIRED":
      return t("workspace:chat.errors.humanSessionRequired", {
        defaultValue:
          "An interactive human session is required to confirm this proposal.",
      });
    case "PROJECT_ARCHIVED":
      return t("workspace:chat.errors.projectArchived", {
        defaultValue: "This project is archived and read-only.",
      });
    case "WORKSPACE_ARCHIVED":
      return t("workspace:chat.errors.workspaceArchived", {
        defaultValue: "This workspace is archived and read-only.",
      });
    case "WORKFLOW_VERSION_CONFLICT":
      return t("workspace:chat.errors.workflowVersionConflict", {
        defaultValue:
          "The project workflow changed while this proposal was pending. Ask the assistant to generate an updated proposal.",
      });
    case "WORKFLOW_APPROVER_NOT_MEMBER":
      return t("workspace:chat.errors.workflowApproverNotMember", {
        defaultValue:
          "One or more proposed workflow approvers are not members of this workspace.",
      });
    case "APPROVAL_REQUIRED":
      return t("tasks:workflowErrors.approvalRequired", {
        gate: formatApprovalGateLabel(options?.gate, t),
        defaultValue: `Human approval required for "${formatApprovalGateLabel(options?.gate, t)}". Only a workspace owner, admin, or designated approver can complete this transition.`,
      });
    case "MODEL_NOT_CONFIGURED":
      return t("workspace:chat.errors.modelNotConfigured", {
        defaultValue: "No AI model is configured for this workspace.",
      });
    case "MODEL_OUTPUT_TRUNCATED":
      if (options?.detailCode === "tool_call_truncated") {
        return t("workspace:chat.errors.modelOutputTruncatedToolCall", {
          defaultValue:
            "The model hit its output limit while generating proposal or tool parameters, so the incomplete batch was safely discarded with no changes written. Split large requests into smaller batches (for example, 3–5 tasks at a time) or shorten descriptions.",
        });
      }
      return t("workspace:chat.errors.modelOutputTruncated", {
        defaultValue:
          "The reply reached Enoia's output size limit and stopped. Break the request into smaller parts or ask for a more concise response.",
      });
    case "MODEL_AUTH_FAILED":
      return t("workspace:chat.errors.modelAuthFailed", {
        defaultValue:
          "Model authentication or permission failed. Check the API key, model access permissions, and provider account status.",
      });
    case "MODEL_RATE_LIMITED":
      return t("workspace:chat.errors.modelRateLimited", {
        defaultValue:
          "The model provider rate-limited this request or your quota is exhausted. Wait a moment and retry, or check your provider quota.",
      });
    case "MODEL_DESTINATION_FORBIDDEN":
      return t("workspace:chat.errors.modelDestinationForbidden", {
        defaultValue:
          "Model endpoint URL was rejected by outbound security policy (private/internal networks or blocked redirects are not allowed).",
      });
    case "MODEL_PROVIDER_ERROR":
      if (options?.detailCode === "malformed_sse") {
        return t("workspace:chat.errors.modelProviderMalformedSse", {
          defaultValue:
            "The model gateway returned an invalid streaming payload. Verify the provider protocol and Base URL compatibility, or try again.",
        });
      }
      if (options?.detailCode === "network_error") {
        return t("workspace:chat.errors.modelProviderNetworkError", {
          defaultValue:
            "Unable to reach the model gateway. Check the Base URL, DNS, and network connectivity.",
        });
      }
      return t("workspace:chat.errors.modelProviderError", {
        defaultValue:
          "The model service returned an error. Check the Base URL, model name, or provider status.",
      });
    case "MODEL_TIMEOUT":
      return t("workspace:chat.errors.modelTimeout", {
        defaultValue:
          "The model request timed out while waiting for a response or stream chunk. Retry, or narrow your request.",
      });
    case "CHAT_KEY_UNAVAILABLE":
      return t("workspace:chat.errors.chatKeyUnavailable", {
        defaultValue:
          "Model encryption key is unavailable on the server. Ask an administrator to configure ENOIA_CHAT_MASTER_KEY.",
      });
    case "CHAT_KEY_DECRYPT_FAILED":
      return t("workspace:chat.errors.chatKeyDecryptFailed", {
        defaultValue:
          "Stored API key could not be decrypted. Re-enter and save the API key in Model Settings, or verify the server encryption key.",
      });
    case "PERSONAL_MODEL_ERROR":
      return t("workspace:chat.errors.personalModelError", {
        reason: resolveChatErrorCodeMessage(options?.reasonCode, {
          httpStatus: options?.httpStatus,
          detailCode: options?.detailCode,
          fallbackKey: "workspace:chat.errors.modelProviderError",
          fallbackDefault:
            "The model service returned an error. Check the Base URL, model name, or provider status.",
          t,
        }),
        defaultValue:
          "Your personal model failed and did not fall back to team quota.",
      });
    case "CHAT_ABORTED":
      return t("workspace:chat.errors.chatAborted", {
        defaultValue: "Response generation was stopped.",
      });
    case "CHAT_CONTEXT_BUDGET":
      return t("workspace:chat.errors.chatContextBudget", {
        defaultValue:
          "The conversation exceeded the model context budget. Start a new session or shorten your message.",
      });
    case "CHAT_TURN_FAILED":
      return t("workspace:chat.errors.chatTurnFailed", {
        defaultValue: "The assistant turn failed. Please try again.",
      });
    case "TOOL_INPUT_INVALID":
      return t("workspace:chat.errors.toolInputInvalid", {
        defaultValue: "The assistant produced invalid tool arguments.",
      });
    case "TOOL_LOOP_LIMIT":
      return t("workspace:chat.errors.toolLoopLimit", {
        defaultValue:
          "The assistant reached the tool execution limit for this turn.",
      });
    case "PROPOSAL_STALE":
      return t("workspace:chat.errors.proposalStale", {
        defaultValue:
          "The task or board changed since this proposal was created. Ask the assistant to generate an updated proposal.",
      });
    case "PROPOSAL_EXPIRED":
      return t("workspace:chat.errors.proposalExpired", {
        defaultValue:
          "This proposal has expired. Ask the assistant to generate a new proposal.",
      });
    case "PROPOSAL_NOT_PENDING":
      return t("workspace:chat.errors.proposalNotPending", {
        defaultValue: "This proposal is no longer pending.",
      });
    case "DEPENDENCY_BLOCKED":
    case "CONFLICT_BLOCKED_DEPENDENCY": {
      const count = options?.blockingTaskIds?.length ?? 0;
      if (count > 0) {
        return t("workspace:chat.errors.dependencyBlockedCount", {
          count,
          defaultValue: `Blocked by ${count} incomplete prerequisite task(s).`,
        });
      }
      return t("workspace:chat.errors.dependencyBlocked", {
        defaultValue: "Blocked by incomplete prerequisite tasks.",
      });
    }
    case "CONFLICT_TASK_LOCKED":
      return t("workspace:chat.errors.taskLocked", {
        defaultValue: "This task already has an active Runtime run lock.",
      });
    case "NODE_OFFLINE":
      return t("workspace:chat.errors.nodeOffline", {
        defaultValue: "The target Runtime node is offline.",
      });
    case "NODE_DRAINING":
      return t("workspace:chat.errors.nodeDraining", {
        defaultValue:
          "The target Runtime node is draining and not accepting new runs.",
      });
    case "NODE_REVOKED":
      return t("workspace:chat.errors.nodeRevoked", {
        defaultValue: "The target Runtime node has been revoked.",
      });
    case "OFFER_REJECTED":
      return t("workspace:chat.errors.offerRejected", {
        defaultValue:
          "The Runtime node rejected the run offer (capacity full or unsupported agent).",
      });
    case "OFFER_TIMEOUT":
      return t("workspace:chat.errors.offerTimeout", {
        defaultValue:
          "Timed out waiting for the Runtime node to acknowledge the run.",
      });
    case "INVALID_STATE":
      return t("workspace:chat.errors.invalidState", {
        defaultValue: "The action cannot be applied in the current state.",
      });
    case "BAD_REQUEST":
      return t("workspace:chat.errors.badRequest", {
        defaultValue: "Please check your inputs and try again.",
      });
    default:
      return t(options?.fallbackKey ?? "workspace:chat.errors.generic", {
        defaultValue:
          options?.fallbackDefault ?? "Something went wrong. Please try again.",
      });
  }
}

export function resolveChatErrorMessage(
  error: unknown,
  options?: {
    fallbackKey?: string;
    fallbackDefault?: string;
    t?: TranslateFn;
  },
): string {
  const info = extractChatErrorInfo(error);
  return resolveChatErrorCodeMessage(info.code, {
    reasonCode: info.reasonCode,
    httpStatus: info.httpStatus,
    detailCode: info.detailCode,
    gate: info.gate,
    blockingTaskIds: info.blockingTaskIds,
    fallbackKey: options?.fallbackKey,
    fallbackDefault: options?.fallbackDefault,
    t: options?.t,
  });
}
