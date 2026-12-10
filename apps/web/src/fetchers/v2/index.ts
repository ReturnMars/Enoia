import type {
  V2ActionDetailDTO,
  V2AskCommandResponse,
  V2BackendKind,
  V2BackendProfile,
  V2BillingKind,
  V2Capability,
  V2CommandExecutedResponse,
  V2DataBoundary,
  V2DecideActionResponse,
  V2DeliveriesDTO,
  V2DeliveryProjectSummary,
  V2DeliveryReportDTO,
  V2Disposition,
  V2InboxDTO,
  V2LibraryDocumentDetail,
  V2LibraryDocumentListItem,
  V2LibraryKind,
  V2LibraryLifecycleState,
  V2LibraryScope,
  V2PendingAction,
  V2ProjectInspectResponse,
  V2ProjectRoleBinding,
  V2Role,
  V2Stage,
  V2WorkflowRevisionDetail,
  V2WorkflowRevisionSummary,
} from "@/types/v2";
import {
  acquirePendingIdempotencySlot,
  clearPendingIdempotencyKey,
  createIdempotencyKey,
  extractV2ErrorCode,
  V2ApiError,
  v2Get,
  v2Post,
} from "./v2-http";

const enc = encodeURIComponent;

export type DeliveriesFilterParams = {
  projectId?: string;
  stage?: V2Stage;
  disposition?: V2Disposition;
  mine?: boolean;
};

export type LibrariesFilterParams = {
  libraryKind?: V2LibraryKind;
  scope?: V2LibraryScope;
  projectId?: string;
  lifecycleState?: V2LibraryLifecycleState;
  q?: string;
};

export function getV2Projects(
  workspaceId: string,
): Promise<{ projects: V2DeliveryProjectSummary[] }> {
  return v2Get<{ projects: V2DeliveryProjectSummary[] }>(
    `/workspaces/${enc(workspaceId)}/projects`,
  );
}

export function getV2Inbox(workspaceId: string): Promise<V2InboxDTO> {
  return v2Get<V2InboxDTO>(`/workspaces/${enc(workspaceId)}/inbox`);
}

export function getV2ActionDetail(
  workspaceId: string,
  actionId: string,
): Promise<V2ActionDetailDTO> {
  return v2Get<V2ActionDetailDTO>(
    `/workspaces/${enc(workspaceId)}/actions/${enc(actionId)}`,
  );
}

export function listV2PendingActions(
  workspaceId: string,
): Promise<{ actions: V2PendingAction[] }> {
  return v2Get<{ actions: V2PendingAction[] }>("/actions", { workspaceId });
}

export function getV2Deliveries(
  workspaceId: string,
  filters?: DeliveriesFilterParams,
): Promise<V2DeliveriesDTO> {
  return v2Get<V2DeliveriesDTO>(`/workspaces/${enc(workspaceId)}/deliveries`, {
    projectId: filters?.projectId,
    stage: filters?.stage,
    disposition: filters?.disposition,
    mine: filters?.mine === undefined ? undefined : filters.mine ? "true" : "false",
  });
}

export function getV2DeliveryReport(
  workspaceId: string,
  taskId: string,
  projectId?: string,
): Promise<V2DeliveryReportDTO> {
  return v2Get<V2DeliveryReportDTO>(
    `/workspaces/${enc(workspaceId)}/tasks/${enc(taskId)}/delivery-report`,
    projectId ? { projectId } : undefined,
  );
}

export function getV2Roles(
  workspaceId: string,
): Promise<{ roles: V2Role[] }> {
  return v2Get<{ roles: V2Role[] }>(`/workspaces/${enc(workspaceId)}/roles`);
}

export function getV2Backends(
  workspaceId: string,
): Promise<{ backends: V2BackendProfile[] }> {
  return v2Get<{ backends: V2BackendProfile[] }>(
    `/workspaces/${enc(workspaceId)}/backends`,
  );
}

export function getV2ProjectRoleBindings(
  workspaceId: string,
  projectId: string,
): Promise<{ active: V2ProjectRoleBinding[]; history: V2ProjectRoleBinding[] }> {
  return v2Get<{
    active: V2ProjectRoleBinding[];
    history: V2ProjectRoleBinding[];
  }>(
    `/workspaces/${enc(workspaceId)}/projects/${enc(projectId)}/role-bindings`,
  );
}

export function getV2Libraries(
  workspaceId: string,
  filters?: LibrariesFilterParams,
): Promise<{ documents: V2LibraryDocumentListItem[] }> {
  return v2Get<{ documents: V2LibraryDocumentListItem[] }>(
    `/workspaces/${enc(workspaceId)}/libraries`,
    {
      libraryKind: filters?.libraryKind,
      scope: filters?.scope,
      projectId: filters?.projectId,
      lifecycleState: filters?.lifecycleState,
      q: filters?.q?.trim() || undefined,
    },
  );
}

export function getV2LibraryDetail(
  workspaceId: string,
  documentId: string,
): Promise<V2LibraryDocumentDetail> {
  return v2Get<V2LibraryDocumentDetail>(
    `/workspaces/${enc(workspaceId)}/libraries/${enc(documentId)}`,
  );
}

export function getV2Workflows(
  workspaceId: string,
): Promise<{ workflows: V2WorkflowRevisionSummary[] }> {
  return v2Get<{ workflows: V2WorkflowRevisionSummary[] }>(
    `/workspaces/${enc(workspaceId)}/workflows`,
  );
}

export function getV2WorkflowDetail(
  workspaceId: string,
  workflowRevisionId: string,
): Promise<{ workflow: V2WorkflowRevisionDetail }> {
  return v2Get<{ workflow: V2WorkflowRevisionDetail }>(
    `/workspaces/${enc(workspaceId)}/workflows/${enc(workflowRevisionId)}`,
  );
}

export function inspectV2Project(
  workspaceId: string,
  projectId: string,
): Promise<V2ProjectInspectResponse> {
  return v2Post<V2ProjectInspectResponse>("/commands/delivery.project.inspect", {
    workspaceId,
    projectId,
    payload: {},
  });
}

function buildCommandIdempotencyScope(
  commandId: string,
  workspaceId: string,
  projectId: string | undefined,
  payload: unknown,
): string {
  const parts = [commandId, workspaceId, projectId ?? ""];
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const rec = payload as Record<string, unknown>;
    for (const field of [
      "taskId",
      "instanceId",
      "nodeKey",
      "attemptId",
      "documentId",
      "roleId",
      "profileId",
    ]) {
      if (typeof rec[field] === "string" && rec[field]) {
        parts.push(`${field}=${rec[field]}`);
      }
    }
  }
  return parts.join("::");
}

export const TERMINAL_IDEMPOTENCY_CLEAR_CODES = new Set([
  "ACTION_EXPIRED",
  "ACTION_CANCELLED",
  "ACTION_CONFLICT",
  "ACTION_SUPERSEDED",
  "IDEMPOTENCY_CONFLICT",
]);

function isValidAskCommandResponse<TResult>(
  value: unknown,
): value is V2AskCommandResponse<TResult> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec.status === "pending_approval") {
    return typeof rec.actionId === "string" && rec.actionId.length > 0;
  }
  if (rec.status === "confirmed") {
    return Boolean(rec.receipt && typeof rec.receipt === "object");
  }
  return false;
}

export { clearPendingIdempotencyKey };

export async function invokeV2Command<TResponse>(
  commandId: string,
  envelope: {
    workspaceId: string;
    projectId?: string;
    idempotencyKey?: string;
    payload: unknown;
  },
): Promise<TResponse> {
  const trackRetry =
    !envelope.idempotencyKey && commandId !== "delivery.project.inspect";
  const slot = trackRetry
    ? acquirePendingIdempotencySlot(
        buildCommandIdempotencyScope(
          commandId,
          envelope.workspaceId,
          envelope.projectId,
          envelope.payload,
        ),
        envelope.payload,
      )
    : undefined;
  const idempotencyKey =
    envelope.idempotencyKey ?? slot?.key ?? createIdempotencyKey();
  try {
    const result = await v2Post<TResponse>(`/commands/${enc(commandId)}`, {
      workspaceId: envelope.workspaceId,
      ...(envelope.projectId ? { projectId: envelope.projectId } : {}),
      idempotencyKey,
      payload: envelope.payload,
    });
    if (slot) {
      clearPendingIdempotencyKey(slot.slotKey, slot.key);
    }
    return result;
  } catch (error) {
    const code = extractV2ErrorCode(error);
    if (slot && code && TERMINAL_IDEMPOTENCY_CLEAR_CODES.has(code)) {
      clearPendingIdempotencyKey(slot.slotKey, slot.key);
    }
    throw error;
  }
}

export function decideV2Action(
  actionId: string,
  decision: "confirm" | "cancel",
): Promise<V2DecideActionResponse> {
  return v2Post<V2DecideActionResponse>(
    `/actions/${enc(actionId)}/${decision}`,
    {},
  );
}

export function bootstrapWorkspaceDelivery(workspaceId: string) {
  return invokeV2Command<
    V2CommandExecutedResponse<{
      seededRoles: { key: string; roleId: string; roleRevisionId: string }[];
      defaultWorkflowRevisionId: string;
    }>
  >("workspace.delivery.bootstrap", {
    workspaceId,
    payload: {},
  });
}

export function createV2Project(
  workspaceId: string,
  payload: {
    name: string;
    slug: string;
    icon?: string;
    defaultWorkflowKey?: string;
  },
) {
  return invokeV2Command<
    V2CommandExecutedResponse<{
      project: { id: string; name: string; slug: string };
      deliveryProject: { projectId: string; writerMode: "v2" };
      defaultWorkflowRevisionId: string;
    }>
  >("delivery.project.create_v2", {
    workspaceId,
    payload: {
      name: payload.name.trim(),
      slug: payload.slug.trim(),
      icon: payload.icon || "folder",
      defaultWorkflowKey: payload.defaultWorkflowKey || "non_repo_prd_v1",
    },
  });
}

export function createWorkspaceRole(
  workspaceId: string,
  payload: {
    key: string;
    displayName: string;
    hardCapabilityCeiling: V2Capability[];
    responsibilities: string;
    ioContract?: Record<string, unknown>;
    instructionsContent: string;
    changeNote?: string;
  },
) {
  return invokeV2Command<
    V2CommandExecutedResponse<{
      roleId: string;
      roleRevisionId: string;
      version: number;
    }>
  >("role.workspace.create", {
    workspaceId,
    payload: {
      key: payload.key.trim(),
      displayName: payload.displayName.trim(),
      hardCapabilityCeiling: payload.hardCapabilityCeiling,
      responsibilities: payload.responsibilities.trim(),
      ioContract: payload.ioContract ?? {},
      instructionsContent: payload.instructionsContent.trim(),
      ...(payload.changeNote?.trim()
        ? { changeNote: payload.changeNote.trim() }
        : {}),
    },
  });
}

export function publishRoleRevision(
  workspaceId: string,
  payload: {
    roleId: string;
    hardCapabilityCeiling?: V2Capability[];
    responsibilities: string;
    ioContract: Record<string, unknown>;
    instructionsContent: string;
    changeNote?: string;
  },
) {
  return invokeV2Command<
    V2CommandExecutedResponse<{
      roleId: string;
      roleRevisionId: string;
      version: number;
    }>
  >("role.revision.publish", {
    workspaceId,
    payload: {
      roleId: payload.roleId,
      ...(payload.hardCapabilityCeiling
        ? { hardCapabilityCeiling: payload.hardCapabilityCeiling }
        : {}),
      responsibilities: payload.responsibilities.trim(),
      ioContract: payload.ioContract,
      instructionsContent: payload.instructionsContent.trim(),
      ...(payload.changeNote?.trim()
        ? { changeNote: payload.changeNote.trim() }
        : {}),
    },
  });
}

export function revokeWorkspaceRole(workspaceId: string, roleId: string) {
  return invokeV2Command<
    V2CommandExecutedResponse<{ roleId: string; revoked: true }>
  >("role.workspace.revoke", {
    workspaceId,
    payload: { roleId },
  });
}

export function setProjectRoleBinding(
  workspaceId: string,
  projectId: string,
  payload: {
    roleId: string;
    roleRevisionId: string;
    backendProfileId: string;
    narrowedCapabilities: V2Capability[];
    mountedDocumentIds: string[];
    projectInstructionsOverride?: string;
  },
) {
  return invokeV2Command<
    V2CommandExecutedResponse<{ bindingId: string; version: number }>
  >("project.role_binding.set", {
    workspaceId,
    projectId,
    payload: {
      roleId: payload.roleId,
      roleRevisionId: payload.roleRevisionId,
      backendProfileId: payload.backendProfileId,
      narrowedCapabilities: payload.narrowedCapabilities,
      mountedDocumentIds: payload.mountedDocumentIds,
      ...(payload.projectInstructionsOverride?.trim()
        ? {
            projectInstructionsOverride:
              payload.projectInstructionsOverride.trim(),
          }
        : {}),
    },
  });
}

export function createBackendProfile(
  workspaceId: string,
  payload: {
    profileKey: string;
    kind: V2BackendKind;
    displayName: string;
    chatModelConfigId?: string;
    runtimeNodeId?: string;
    managedPoolKey?: string;
    model: string;
    strengthTags?: string[];
    capabilities: V2Capability[];
    dataBoundary: V2DataBoundary;
    billingKind: V2BillingKind;
    endpointPolicy?: { localOnly?: boolean };
  },
) {
  return invokeV2Command<
    V2CommandExecutedResponse<{ backendProfileId: string; version: number }>
  >("backend.profile.create", {
    workspaceId,
    payload: {
      profileKey: payload.profileKey.trim(),
      kind: payload.kind,
      displayName: payload.displayName.trim(),
      ...(payload.chatModelConfigId
        ? { chatModelConfigId: payload.chatModelConfigId }
        : {}),
      ...(payload.runtimeNodeId
        ? { runtimeNodeId: payload.runtimeNodeId }
        : {}),
      ...(payload.managedPoolKey?.trim()
        ? { managedPoolKey: payload.managedPoolKey.trim() }
        : {}),
      model: payload.model.trim(),
      strengthTags: (payload.strengthTags ?? [])
        .map((t) => t.trim())
        .filter(Boolean),
      capabilities: payload.capabilities,
      dataBoundary: payload.dataBoundary,
      billingKind: payload.billingKind,
      ...(payload.endpointPolicy
        ? { endpointPolicy: payload.endpointPolicy }
        : {}),
    },
  });
}

export function disableBackendProfile(
  workspaceId: string,
  payload: { backendProfileId: string; reason?: string },
) {
  return invokeV2Command<
    V2CommandExecutedResponse<{ backendProfileId: string; disabled: true }>
  >("backend.profile.disable", {
    workspaceId,
    payload: {
      backendProfileId: payload.backendProfileId,
      ...(payload.reason?.trim() ? { reason: payload.reason.trim() } : {}),
    },
  });
}

export function createLibraryDraft(
  workspaceId: string,
  payload: {
    libraryKind: V2LibraryKind;
    scope: V2LibraryScope;
    projectId?: string;
    key: string;
    title: string;
    content: string;
    mimeType?: "text/markdown" | "text/plain" | "application/json";
  },
) {
  const isProject = payload.scope === "project";
  return invokeV2Command<
    V2CommandExecutedResponse<{
      documentId: string;
      artifactId: string;
      revisionId: string;
    }>
  >("library.document.create_draft", {
    workspaceId,
    ...(isProject && payload.projectId ? { projectId: payload.projectId } : {}),
    payload: {
      libraryKind: payload.libraryKind,
      scope: payload.scope,
      ...(isProject && payload.projectId
        ? { projectId: payload.projectId }
        : {}),
      key: payload.key.trim(),
      title: payload.title.trim(),
      content: payload.content,
      mimeType: payload.mimeType ?? "text/markdown",
    },
  });
}

export function appendLibraryRevision(
  workspaceId: string,
  payload: {
    documentId: string;
    content: string;
    mimeType?: "text/markdown" | "text/plain" | "application/json";
    changeNote?: string;
  },
) {
  return invokeV2Command<
    V2CommandExecutedResponse<{
      documentId: string;
      revisionId: string;
      changeNote: string | null;
    }>
  >("library.document.append_revision", {
    workspaceId,
    payload: {
      documentId: payload.documentId,
      content: payload.content,
      ...(payload.mimeType ? { mimeType: payload.mimeType } : {}),
      ...(payload.changeNote?.trim()
        ? { changeNote: payload.changeNote.trim() }
        : {}),
    },
  });
}

export function publishLibraryDocument(
  workspaceId: string,
  payload: {
    documentId: string;
    revisionId: string;
    reason: string;
    sourceRevisionId?: string;
    workflowKey?: string;
  },
) {
  return invokeV2Command<
    V2CommandExecutedResponse<{
      documentId: string;
      revisionId: string;
      lifecycleState: "published";
      workflowRevisionId: string | null;
    }>
  >("library.document.publish", {
    workspaceId,
    payload: {
      documentId: payload.documentId,
      revisionId: payload.revisionId,
      reason: payload.reason.trim(),
      ...(payload.sourceRevisionId?.trim()
        ? { sourceRevisionId: payload.sourceRevisionId.trim() }
        : {}),
      ...(payload.workflowKey?.trim()
        ? { workflowKey: payload.workflowKey.trim() }
        : {}),
    },
  });
}

export function archiveLibraryDocument(
  workspaceId: string,
  payload: { documentId: string; reason: string },
) {
  return invokeV2Command<
    V2CommandExecutedResponse<{
      documentId: string;
      revisionId: string;
      lifecycleState: "archived";
    }>
  >("library.document.archive", {
    workspaceId,
    payload: {
      documentId: payload.documentId,
      reason: payload.reason.trim(),
    },
  });
}

export async function startTaskDelivery(
  workspaceId: string,
  projectId: string,
  payload: {
    title: string;
    description: string;
    acceptanceCriteria: string[];
    workflowKey?: string;
    workflowRevisionId?: string;
    inputRevisionIds?: string[];
    estimatedMaxTokens?: number;
  },
): Promise<
  V2AskCommandResponse<{
    taskId?: string;
    instanceId?: string;
    [key: string]: unknown;
  }>
> {
  const response = await invokeV2Command<unknown>("task.delivery.start", {
    workspaceId,
    projectId,
    payload: {
      title: payload.title.trim(),
      description: payload.description.trim(),
      acceptanceCriteria: payload.acceptanceCriteria
        .map((c) => c.trim())
        .filter(Boolean),
      ...(payload.workflowKey?.trim()
        ? { workflowKey: payload.workflowKey.trim() }
        : {}),
      ...(payload.workflowRevisionId
        ? { workflowRevisionId: payload.workflowRevisionId }
        : {}),
      ...(payload.inputRevisionIds?.length
        ? { inputRevisionIds: payload.inputRevisionIds }
        : {}),
      ...(payload.estimatedMaxTokens
        ? { estimatedMaxTokens: payload.estimatedMaxTokens }
        : {}),
    },
  });
  if (
    !isValidAskCommandResponse<{
      taskId?: string;
      instanceId?: string;
      [key: string]: unknown;
    }>(response)
  ) {
    throw new V2ApiError(502, "Unexpected command response format", {
      code: "INVALID_RESPONSE",
    });
  }
  return response;
}

export async function switchDeliveryBackend(
  workspaceId: string,
  projectId: string,
  payload: {
    taskId: string;
    instanceId: string;
    nodeKey: string;
    targetBackendProfileId: string;
    carriedRevisionIds: string[];
    reason: string;
  },
): Promise<V2AskCommandResponse<{ taskId?: string; [key: string]: unknown }>> {
  const response = await invokeV2Command<unknown>(
    "task.delivery.switch_backend",
    {
      workspaceId,
      projectId,
      payload: {
        taskId: payload.taskId,
        instanceId: payload.instanceId,
        nodeKey: payload.nodeKey,
        targetBackendProfileId: payload.targetBackendProfileId,
        carriedRevisionIds: payload.carriedRevisionIds,
        reason: payload.reason.trim(),
      },
    },
  );
  if (
    !isValidAskCommandResponse<{ taskId?: string; [key: string]: unknown }>(
      response,
    )
  ) {
    throw new V2ApiError(502, "Unexpected command response format", {
      code: "INVALID_RESPONSE",
    });
  }
  return response;
}

export function resumeTaskDelivery(
  workspaceId: string,
  projectId: string,
  payload: { taskId: string; instanceId?: string },
) {
  return invokeV2Command<
    V2CommandExecutedResponse<{
      taskId: string;
      instanceId: string;
      statusRevision: number;
    }>
  >("task.delivery.resume", {
    workspaceId,
    projectId,
    payload,
  });
}

export function cancelDeliveryAttempt(
  workspaceId: string,
  projectId: string,
  payload: { taskId: string; attemptId: string; reason?: string },
) {
  return invokeV2Command<V2CommandExecutedResponse<{ attemptId: string }>>(
    "attempt.cancel",
    {
      workspaceId,
      projectId,
      payload: {
        taskId: payload.taskId,
        attemptId: payload.attemptId,
        ...(payload.reason?.trim() ? { reason: payload.reason.trim() } : {}),
      },
    },
  );
}

export function reconcileReleaseAttempt(
  workspaceId: string,
  projectId: string,
  payload: { taskId: string; attemptId: string; reason: string },
) {
  return invokeV2Command<V2CommandExecutedResponse<{ attemptId: string }>>(
    "attempt.reconcile_release",
    {
      workspaceId,
      projectId,
      payload: {
        taskId: payload.taskId,
        attemptId: payload.attemptId,
        reason: payload.reason.trim(),
      },
    },
  );
}

export function approveV2Acceptance(
  workspaceId: string,
  projectId: string,
  payload: {
    taskId: string;
    instanceId?: string;
    expectedStatusRevision: number;
    candidateRevisionId: string;
    comment?: string;
  },
) {
  return invokeV2Command<
    V2CommandExecutedResponse<{
      decisionId: string;
      instanceId: string;
      taskId: string;
      statusRevision: number;
      dispatch: boolean;
    }>
  >("task.acceptance.approve", {
    workspaceId,
    projectId,
    payload: {
      taskId: payload.taskId,
      ...(payload.instanceId ? { instanceId: payload.instanceId } : {}),
      expectedStatusRevision: payload.expectedStatusRevision,
      candidateRevisionId: payload.candidateRevisionId,
      ...(payload.comment?.trim() ? { comment: payload.comment.trim() } : {}),
    },
  });
}

export function rejectV2Acceptance(
  workspaceId: string,
  projectId: string,
  payload: {
    taskId: string;
    instanceId?: string;
    expectedStatusRevision: number;
    candidateRevisionId: string;
    reason: string;
    autoDispatchRework?: boolean;
  },
) {
  return invokeV2Command<
    V2CommandExecutedResponse<{
      decisionId: string;
      instanceId: string;
      taskId: string;
      statusRevision: number;
      dispatch: boolean;
    }>
  >("task.acceptance.reject", {
    workspaceId,
    projectId,
    payload: {
      taskId: payload.taskId,
      ...(payload.instanceId ? { instanceId: payload.instanceId } : {}),
      expectedStatusRevision: payload.expectedStatusRevision,
      candidateRevisionId: payload.candidateRevisionId,
      reason: payload.reason.trim(),
      ...(payload.autoDispatchRework !== undefined
        ? { autoDispatchRework: payload.autoDispatchRework }
        : {}),
    },
  });
}
