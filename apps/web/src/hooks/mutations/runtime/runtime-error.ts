import { RuntimeApiError } from "@/fetchers/runtime/runtime-http";
import { HttpError } from "@/lib/http-error";
import { i18n } from "@/lib/i18n";

type TranslateFn = (
  key: string,
  options?: Record<string, unknown> & { defaultValue?: string },
) => string;

const defaultTranslate: TranslateFn = (key, options) => i18n.t(key, options);

export function extractRuntimeErrorInfo(error: unknown): {
  status?: number;
  code?: string;
  message: string;
  blockingTaskIds?: string[];
  gate?: string;
} {
  const status = getHttpStatus(error);
  const code = getHttpCode(error);
  const message = error instanceof Error ? error.message.trim() : "";
  const gate =
    error instanceof HttpError
      ? error.gate
      : typeof error === "object" &&
          error !== null &&
          "gate" in error &&
          typeof (error as { gate: unknown }).gate === "string"
        ? (error as { gate: string }).gate
        : undefined;
  const blockingTaskIds =
    error instanceof RuntimeApiError
      ? error.blockingTaskIds
      : error instanceof HttpError
        ? error.blockingTaskIds
        : typeof error === "object" &&
            error !== null &&
            "blockingTaskIds" in error &&
            Array.isArray(
              (error as { blockingTaskIds: unknown }).blockingTaskIds,
            )
          ? ((error as { blockingTaskIds: unknown[] }).blockingTaskIds.filter(
              (id): id is string => typeof id === "string",
            ) as string[])
          : undefined;

  return { status, code, message, blockingTaskIds, gate };
}

function getHttpStatus(error: unknown): number | undefined {
  if (error instanceof HttpError) {
    return error.status;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof (error as { status: unknown }).status === "number"
  ) {
    return (error as { status: number }).status;
  }
  return undefined;
}

function getHttpCode(error: unknown): string | undefined {
  if (error instanceof HttpError) {
    return error.code;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code: unknown }).code === "string"
  ) {
    return (error as { code: string }).code;
  }
  return undefined;
}

function isGenericForbiddenMessage(message: string): boolean {
  return !message || /^(?:error:\s*)?forbidden$/i.test(message);
}

export function resolveCreateRuntimeErrorMessage(
  error: unknown,
  translate: TranslateFn = defaultTranslate,
): string {
  const status = getHttpStatus(error);
  const code = getHttpCode(error);
  const rawMessage = error instanceof Error ? error.message.trim() : "";

  if (code === "HTTPS_REQUIRED") {
    return translate("workspace:runtimes.registerDialog.httpsRequiredBody", {
      defaultValue:
        "HTTPS is required to issue plaintext runtime tokens across hosts. Open Orbyt over HTTPS (or use loopback localhost for local development).",
    });
  }

  if (status === 403) {
    if (isGenericForbiddenMessage(rawMessage)) {
      return translate("workspace:runtimes.registerDialog.forbiddenError", {
        defaultValue:
          "Only workspace admins or owners can register Team visibility or Managed runtimes.",
      });
    }
    return rawMessage;
  }

  return (
    rawMessage ||
    translate("workspace:runtimes.toasts.createFailed", {
      defaultValue: "Could not register runtime",
    })
  );
}

export function resolveManageRuntimeErrorMessage(
  error: unknown,
  fallbackKey: string,
  fallbackDefault: string,
  translate: TranslateFn = defaultTranslate,
): string {
  const status = getHttpStatus(error);
  const rawMessage = error instanceof Error ? error.message.trim() : "";

  if (status === 403) {
    if (isGenericForbiddenMessage(rawMessage)) {
      return translate("workspace:runtimes.toasts.forbiddenManage", {
        defaultValue: "You do not have permission to manage this runtime node.",
      });
    }
    return rawMessage;
  }

  return (
    rawMessage || translate(fallbackKey, { defaultValue: fallbackDefault })
  );
}

export function resolveRunExecutionErrorMessage(
  error: unknown,
  fallbackKey: string,
  fallbackDefault: string,
  translate: TranslateFn = defaultTranslate,
): string {
  const { status, code, message, blockingTaskIds } =
    extractRuntimeErrorInfo(error);

  switch (code) {
    case "CONFLICT_BLOCKED_DEPENDENCY":
    case "DEPENDENCY_BLOCKED": {
      const count = blockingTaskIds?.length ?? 0;
      return count > 0
        ? translate("tasks:execution.errors.blockedDependencyWithCount", {
            count,
            ids: blockingTaskIds?.join(", ") ?? "",
            defaultValue: `Cannot dispatch: blocked by ${count} incomplete upstream task(s) (${blockingTaskIds?.join(", ")}).`,
          })
        : translate("tasks:execution.errors.blockedDependency", {
            defaultValue:
              "Cannot dispatch: this task is blocked by an incomplete dependency.",
          });
    }
    case "CONFLICT_TASK_LOCKED":
      return translate("tasks:execution.errors.taskLocked", {
        defaultValue:
          "This task already has an unreleased run holding its execution lock.",
      });
    case "NODE_OFFLINE":
      return translate("tasks:execution.errors.nodeOffline", {
        defaultValue: "The selected runtime node is currently offline.",
      });
    case "NODE_DRAINING":
      return translate("tasks:execution.errors.nodeDraining", {
        defaultValue:
          "The selected runtime node is draining and cannot accept new runs.",
      });
    case "NODE_REVOKED":
      return translate("tasks:execution.errors.nodeRevoked", {
        defaultValue: "The selected runtime node has been revoked.",
      });
    case "OFFER_REJECTED":
      return translate("tasks:execution.errors.offerRejected", {
        defaultValue:
          "The runtime node rejected the run offer (slots full, repository not mapped, or agent unavailable).",
      });
    case "OFFER_TIMEOUT":
      return translate("tasks:execution.errors.offerTimeout", {
        defaultValue:
          "Timed out waiting for the runtime node to accept the run offer.",
      });
    case "WORKSPACE_ARCHIVED":
      return translate("tasks:execution.errors.workspaceArchived", {
        defaultValue:
          "This workspace is archived and cannot execute or modify runs.",
      });
    case "PROJECT_ARCHIVED":
      return translate("tasks:execution.errors.projectArchived", {
        defaultValue:
          "This project is archived and cannot dispatch runs or modify delivery.",
      });
    case "REVIEWER_TEST_COMMAND_FORBIDDEN":
      return translate("tasks:execution.errors.reviewerTestCommandForbidden", {
        defaultValue:
          "Read-only reviewer runs are not permitted to execute test commands.",
      });
    case "DELIVERY_BINDING_CHANGED":
      return translate("tasks:execution.errors.deliveryBindingChanged", {
        defaultValue:
          "Project repository binding changed after this run completed, so GitHub delivery cannot be retried.",
      });
    case "BUNDLE_NOT_STAGED":
      return translate("tasks:execution.errors.bundleNotStaged", {
        defaultValue:
          "The staged Git bundle is no longer available on the control plane.",
      });
    case "GIT_KEY_UNAVAILABLE":
      return translate("settings:projectRuntime.errors.gitKeyUnavailable", {
        defaultValue:
          "Control-plane Git credential encryption key is not configured.",
      });
    case "GIT_ACCESS_DENIED":
      return translate("settings:projectRuntime.errors.gitAccessDenied", {
        defaultValue:
          "GitHub rejected the credential. Verify Contents and Pull requests read/write permissions on this repository.",
      });
    case "GIT_PROVIDER_FAILED":
    case "GIT_DESTINATION_FORBIDDEN":
    case "GIT_CREDENTIAL_DECRYPT_FAILED":
      return translate("tasks:execution.errors.gitProviderFailed", {
        defaultValue:
          "GitHub delivery failed due to a repository or credential error.",
      });
    case "HETEROGENEOUS_NODE_REQUIRED":
      return translate("tasks:execution.errors.heterogeneousNodeRequired", {
        defaultValue:
          "Strict heterogeneous review is enabled. Select an online Runtime node with a different agent than the candidate author.",
      });
    case "COMMIT_NOT_AVAILABLE":
      return translate("tasks:execution.errors.commitNotAvailable", {
        defaultValue:
          "The candidate commit or bundle is not available on the selected Runtime node.",
      });
    case "AUTO_REVIEW_P0_LIMIT_EXCEEDED":
      return translate("tasks:execution.errors.autoReviewP0LimitExceeded", {
        defaultValue:
          "The automatic review P0 rejection circuit breaker has tripped. Inspect the review findings and intervene manually before continuing.",
      });
    case "HUMAN_SESSION_REQUIRED":
      return translate("settings:projectRuntime.errors.humanSessionRequired", {
        defaultValue:
          "An interactive human session is required to modify Orbyt settings.",
      });
    case "APPROVAL_REQUIRED":
      return translate("tasks:execution.errors.approvalRequired", {
        defaultValue:
          "Human approval permission is required for this decision. Only a workspace owner, admin, or designated approver can complete it.",
      });
    case "ACTIVE_RUNS_EXIST":
      return translate("tasks:execution.errors.activeRunsExist", {
        defaultValue:
          "An active or unreleased run still exists on this task. Wait for completion or release its lock first.",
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
    case "INVALID_STATE":
      if (message && !/^invalid_state$/i.test(message)) {
        return message;
      }
      return translate("tasks:execution.errors.invalidState", {
        defaultValue:
          "The task or run is not in a valid state for this action (verify the workflow stage, project binding, and current candidate).",
      });
    default:
      break;
  }

  if (status === 403 && isGenericForbiddenMessage(message)) {
    return translate("tasks:execution.errors.forbidden", {
      defaultValue: "You do not have permission to perform this action.",
    });
  }

  return message || translate(fallbackKey, { defaultValue: fallbackDefault });
}

export function resolveProjectBindingErrorMessage(
  error: unknown,
  fallbackKey: string,
  fallbackDefault: string,
  translate: TranslateFn = defaultTranslate,
): string {
  const { status, code, message } = extractRuntimeErrorInfo(error);

  switch (code) {
    case "ACTIVE_RUNS_EXIST":
      return translate("settings:projectRuntime.errors.activeRunsExist", {
        defaultValue:
          "Cannot modify repository, branch, or active workflow columns while unreleased runs exist in this project.",
      });
    case "BINDING_COLUMNS_DUPLICATE":
      return translate("settings:projectRuntime.errors.columnsDuplicate", {
        defaultValue: "All mapped workflow stages must use distinct columns.",
      });
    case "BINDING_COLUMNS_INVALID":
      return translate("settings:projectRuntime.errors.columnsInvalid", {
        defaultValue:
          "One or more selected columns no longer belong to this project.",
      });
    case "GIT_REPOSITORY_REQUIRED":
      return translate("settings:projectRuntime.errors.repositoryRequired", {
        defaultValue:
          "Enter a GitHub repository URL before saving or testing GitHub credentials.",
      });
    case "GIT_CREDENTIAL_REQUIRED":
      return translate("settings:projectRuntime.errors.credentialRequired", {
        defaultValue:
          "Enter a GitHub PAT or save a credential first to test connectivity.",
      });
    case "GIT_CREDENTIAL_REQUIRED_ON_REPO_CHANGE":
      return translate(
        "settings:projectRuntime.errors.credentialRequiredOnRepoChange",
        {
          defaultValue:
            "Changing the GitHub repository URL requires entering a new PAT or clearing the saved credential.",
        },
      );
    case "GIT_CREDENTIAL_REQUIRED_ON_AUTH_MODE_CHANGE":
      return translate(
        "settings:projectRuntime.errors.credentialRequiredOnAuthModeChange",
        {
          defaultValue:
            "Changing the authentication mode requires entering a new credential or clearing the saved credential.",
        },
      );
    case "GIT_KEY_UNAVAILABLE":
      return translate("settings:projectRuntime.errors.gitKeyUnavailable", {
        defaultValue:
          "Control-plane Git credential encryption key is not configured.",
      });
    case "GIT_ACCESS_DENIED":
      return translate("settings:projectRuntime.errors.gitAccessDenied", {
        defaultValue:
          "GitHub rejected the credential. Verify Contents and Pull requests read/write permissions on this repository.",
      });
    case "UNSUPPORTED_AUTH_MODE":
      return translate("settings:projectRuntime.errors.unsupportedAuthMode", {
        defaultValue:
          "Only GitHub Fine-grained PAT is supported in this version; GitHub App is reserved for a future release.",
      });
    case "PROJECT_ARCHIVED":
      return translate("settings:projectRuntime.errors.projectArchived", {
        defaultValue:
          "This project is archived and its Runtime binding cannot be modified.",
      });
    case "WORKSPACE_ARCHIVED":
      return translate("tasks:execution.errors.workspaceArchived", {
        defaultValue:
          "This workspace is archived and cannot execute or modify runs.",
      });
    case "HUMAN_SESSION_REQUIRED":
      return translate("settings:projectRuntime.errors.humanSessionRequired", {
        defaultValue:
          "An interactive human session is required to modify Orbyt settings.",
      });
    default:
      break;
  }

  if (status === 403 && isGenericForbiddenMessage(message)) {
    return translate("settings:projectRuntime.errors.forbidden", {
      defaultValue:
        "You need project management permission to update Runtime settings.",
    });
  }

  return message || translate(fallbackKey, { defaultValue: fallbackDefault });
}

export function resolveWorkflowSettingsErrorMessage(
  error: unknown,
  fallbackKey: string,
  fallbackDefault: string,
  translate: TranslateFn = defaultTranslate,
): string {
  const { status, code, message } = extractRuntimeErrorInfo(error);

  switch (code) {
    case "WORKFLOW_VERSION_CONFLICT":
      return translate("settings:orbytWorkflow.errors.versionConflict", {
        defaultValue:
          "This workflow was updated by another session. Reload the latest configuration before saving again.",
      });
    case "WORKFLOW_APPROVER_NOT_MEMBER":
      return translate("settings:orbytWorkflow.errors.approverNotMember", {
        defaultValue:
          "One or more selected approvers are not members of this workspace.",
      });
    case "HUMAN_SESSION_REQUIRED":
      return translate("settings:projectRuntime.errors.humanSessionRequired", {
        defaultValue:
          "An interactive human session is required to modify Orbyt settings.",
      });
    case "PROJECT_ARCHIVED":
      return translate("settings:orbytWorkflow.errors.projectArchived", {
        defaultValue:
          "This project is archived and its workflow or role templates cannot be modified.",
      });
    case "WORKSPACE_ARCHIVED":
      return translate("settings:orbytWorkflow.errors.workspaceArchived", {
        defaultValue:
          "This workspace is archived and its workflow or role templates cannot be modified.",
      });
    case "NOT_FOUND":
      return translate("settings:orbytWorkflow.errors.notFound", {
        defaultValue:
          "The requested workflow resource or template revision could not be found.",
      });
    default:
      break;
  }

  if (status === 403 && isGenericForbiddenMessage(message)) {
    return translate("settings:orbytWorkflow.errors.forbidden", {
      defaultValue:
        "You do not have permission to update workflow or role template settings.",
    });
  }

  return message || translate(fallbackKey, { defaultValue: fallbackDefault });
}
