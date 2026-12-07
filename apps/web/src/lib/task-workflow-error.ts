import i18n from "i18next";
import { HttpError } from "@/lib/http-error";

type TranslateFn = (
  key: string,
  options?: Record<string, unknown> & { defaultValue?: string },
) => string;

const defaultTranslate: TranslateFn = (key, options) => i18n.t(key, options);

export type TaskWorkflowErrorInfo = {
  status?: number;
  code?: string;
  gate?: string;
  blockingTaskIds?: string[];
  message: string;
};

export function extractTaskWorkflowErrorInfo(
  error: unknown,
): TaskWorkflowErrorInfo {
  const message = error instanceof Error ? error.message.trim() : "";

  if (error instanceof HttpError) {
    return {
      status: error.status,
      code: error.code,
      gate: error.gate,
      blockingTaskIds: error.blockingTaskIds,
      message,
    };
  }

  if (typeof error === "object" && error !== null) {
    const obj = error as Record<string, unknown>;
    return {
      status: typeof obj.status === "number" ? obj.status : undefined,
      code: typeof obj.code === "string" ? obj.code : undefined,
      gate: typeof obj.gate === "string" ? obj.gate : undefined,
      blockingTaskIds:
        Array.isArray(obj.blockingTaskIds) &&
        obj.blockingTaskIds.every((item) => typeof item === "string")
          ? obj.blockingTaskIds
          : undefined,
      message,
    };
  }

  return { message };
}

export function formatApprovalGateLabel(
  gate: string | undefined,
  translate: TranslateFn = defaultTranslate,
): string {
  switch (gate) {
    case "backlog_to_ready":
      return translate("tasks:workflowErrors.gates.backlogToReady", {
        defaultValue: "Backlog → Ready",
      });
    case "human_acceptance_to_done":
      return translate("tasks:workflowErrors.gates.humanAcceptanceToDone", {
        defaultValue: "Human Acceptance → Done",
      });
    default:
      return gate
        ? gate
        : translate("tasks:workflowErrors.gates.generic", {
            defaultValue: "protected workflow transition",
          });
  }
}

export function resolveKnownTaskWorkflowErrorMessage(
  error: unknown,
  translate: TranslateFn = defaultTranslate,
): string | null {
  const { code, gate, blockingTaskIds } = extractTaskWorkflowErrorInfo(error);

  switch (code) {
    case "APPROVAL_REQUIRED": {
      const gateLabel = formatApprovalGateLabel(gate, translate);
      return translate("tasks:workflowErrors.approvalRequired", {
        gate: gateLabel,
        defaultValue: `Human approval required for "${gateLabel}". Only a workspace owner, admin, or designated approver can complete this transition.`,
      });
    }
    case "DEPENDENCY_BLOCKED":
    case "CONFLICT_BLOCKED_DEPENDENCY": {
      const ids = blockingTaskIds ?? [];
      if (ids.length > 0) {
        const preview =
          ids.length > 3 ? `${ids.slice(0, 3).join(", ")}…` : ids.join(", ");
        return translate("tasks:workflowErrors.dependencyBlockedWithCount", {
          count: ids.length,
          ids: preview,
          defaultValue: `Blocked by ${ids.length} incomplete prerequisite task(s) (${preview}). Complete them before advancing this task.`,
        });
      }
      return translate("tasks:workflowErrors.dependencyBlocked", {
        defaultValue:
          "Blocked by incomplete prerequisite tasks. Complete blocking tasks before advancing this task.",
      });
    }
    case "PROJECT_ARCHIVED":
      return translate("tasks:workflowErrors.projectArchived", {
        defaultValue:
          "This project is archived and its tasks cannot be modified.",
      });
    case "WORKSPACE_ARCHIVED":
      return translate("tasks:workflowErrors.workspaceArchived", {
        defaultValue:
          "This workspace is archived and its tasks cannot be modified.",
      });
    case "HUMAN_SESSION_REQUIRED":
      return translate("tasks:workflowErrors.humanSessionRequired", {
        defaultValue:
          "An interactive human session is required for this workflow action.",
      });
    case "ACCEPTANCE_COMMAND_REQUIRED":
      return translate("tasks:workflowErrors.acceptanceCommandRequired", {
        defaultValue:
          "This task has an active delivery candidate. Use the Delivery Acceptance Console to approve or reject it instead of dragging or changing status directly.",
      });
    case "STALE_STATUS_REVISION":
      return translate("tasks:workflowErrors.staleStatusRevision", {
        defaultValue:
          "The task status changed in another session. Reload the latest acceptance state before submitting your decision.",
      });
    case "STALE_CANDIDATE":
      return translate("tasks:workflowErrors.staleCandidate", {
        defaultValue:
          "A newer delivery candidate has superseded the one you viewed. Reload to inspect the latest candidate.",
      });
    case "CANDIDATE_NOT_ACCEPTABLE":
      return translate("tasks:workflowErrors.candidateNotAcceptable", {
        defaultValue:
          "The current candidate is not in an acceptable stage or status for this decision.",
      });
    case "TASK_ARCHIVED":
      return translate("tasks:workflowErrors.taskArchived", {
        defaultValue:
          "This task is archived and cannot accept new approval or rejection decisions.",
      });
    case "PROJECT_NOT_BOUND":
      return translate("tasks:workflowErrors.projectNotBound", {
        defaultValue:
          "This project is missing required Runtime repository or workflow column bindings.",
      });
    default:
      return null;
  }
}

export function resolveTaskWorkflowErrorMessage(
  error: unknown,
  fallbackMessage: string,
  translate: TranslateFn = defaultTranslate,
  options?: { preferFallbackForUnknown?: boolean },
): string {
  const known = resolveKnownTaskWorkflowErrorMessage(error, translate);
  if (known) return known;

  if (options?.preferFallbackForUnknown) {
    return fallbackMessage;
  }

  return error instanceof Error && error.message.trim()
    ? error.message
    : fallbackMessage;
}
