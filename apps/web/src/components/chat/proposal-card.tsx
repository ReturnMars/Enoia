import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArrowRightLeftIcon,
  CheckCircle2Icon,
  ClockIcon,
  Columns3Icon,
  ExternalLinkIcon,
  FileCode2Icon,
  FolderKanbanIcon,
  GitBranchIcon,
  ListPlusIcon,
  PlayIcon,
  ServerIcon,
  ShieldCheckIcon,
  WorkflowIcon,
  XCircleIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  extractChatErrorInfo,
  resolveChatErrorMessage,
} from "@/hooks/mutations/chat/chat-error";
import {
  useCancelProposal,
  useConfirmProposal,
} from "@/hooks/mutations/chat/use-proposal-mutations";
import { useChatProposal } from "@/hooks/queries/chat/use-chat-proposals";
import { useGetColumns } from "@/hooks/queries/column/use-get-columns";
import { cn } from "@/lib/cn";
import { formatApprovalGateLabel } from "@/lib/task-workflow-error";
import type {
  ChatScope,
  Proposal,
  ProposalDispatchRole,
  ProposalReceipt,
  ProposalStatus,
} from "@/types/chat";
import {
  APPROVAL_GATE_TRANSITIONS,
  getPresetWorkflowConfig,
  WORKFLOW_ROLES,
} from "@/types/runtime";

type ProposalCardProps = {
  workspaceId: string;
  proposal: Proposal;
  /** Scope of the session that owns this proposal (used to disclose task-scope auto-subtask attachment). */
  sessionScope?: ChatScope;
  /** Optional resolved project name for display alongside projectId. */
  projectName?: string;
};

type InlineAlertState = {
  code?: string;
  message: string;
};

type ColumnRecord = {
  id: string;
  name: string;
  slug: string;
};

const ROLE_BADGE_TONE: Record<
  ProposalDispatchRole,
  "info" | "default" | "warning" | "success"
> = {
  architect: "info",
  developer: "default",
  reviewer: "warning",
  qa: "success",
};

// P0-1: Override Badge's default `whitespace-nowrap shrink-0 h-5 sm:h-4` so long
// column/status/project/task/dependency labels wrap cleanly without clipping,
// including unspaced single-token names via `[overflow-wrap:anywhere]`.
const WRAPPABLE_BADGE_CLASS =
  "h-auto sm:h-auto min-w-0 max-w-full shrink whitespace-normal [overflow-wrap:anywhere] py-0.5 text-left";

function formatRemainingCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function isSameColumnNameAndSlug(column: ColumnRecord): boolean {
  return column.name.trim().toLowerCase() === column.slug.trim().toLowerCase();
}

function formatColumnTooltip(
  column: ColumnRecord,
  columnId: string = column.id,
): string {
  return `${column.name} (${column.slug}) · ${columnId}`;
}

export function ProposalCard({
  workspaceId,
  proposal,
  sessionScope,
  projectName: projectNameProp,
}: ProposalCardProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const confirmMutation = useConfirmProposal(workspaceId);
  const cancelMutation = useCancelProposal(workspaceId);

  const [localStatusOverride, setLocalStatusOverride] =
    useState<ProposalStatus | null>(null);
  const [localReceipt, setLocalReceipt] = useState<ProposalReceipt | null>(
    proposal.receipt,
  );
  const [localProjectId, setLocalProjectId] = useState<string>(
    proposal.projectId,
  );
  const [inlineAlert, setInlineAlert] = useState<InlineAlertState | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setLocalStatusOverride(null);
    setLocalReceipt(proposal.receipt);
    setLocalProjectId(proposal.projectId);
    setInlineAlert(null);
  }, [
    proposal.proposalId,
    proposal.status,
    proposal.receipt,
    proposal.projectId,
  ]);

  const expiresAtMs = useMemo(() => {
    const parsed = Date.parse(proposal.expiresAt);
    return Number.isFinite(parsed) ? parsed : 0;
  }, [proposal.expiresAt]);

  const baseStatus = localStatusOverride ?? proposal.status;
  const remainingMs = Math.max(0, expiresAtMs - nowMs);
  const isLocallyExpired =
    baseStatus === "pending" && expiresAtMs > 0 && nowMs >= expiresAtMs;
  const effectiveStatus: ProposalStatus = isLocallyExpired
    ? "expired"
    : baseStatus;
  const effectiveReceipt = localReceipt ?? proposal.receipt;

  useEffect(() => {
    if (effectiveStatus !== "pending") return;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [effectiveStatus]);

  const action = proposal.payload;
  const baseProjectId =
    localProjectId ||
    proposal.projectId ||
    (action.name === "propose_create_tasks" ||
    action.name === "propose_update_workflow"
      ? action.args.projectId
      : "");

  // P0-2(a): Live SSE proposal events (e.g. Global-scope transition/dispatch) omit projectId.
  // Hydrate full proposal via GET /proposals/:proposalId when projectId is missing.
  const shouldHydrateProposal =
    !baseProjectId && Boolean(workspaceId && proposal.proposalId);
  const hydratedProposalQuery = useChatProposal(
    workspaceId,
    proposal.proposalId,
    { enabled: shouldHydrateProposal },
  );
  const projectId =
    baseProjectId || hydratedProposalQuery.data?.projectId || "";

  // P0-2(a)+(b): Query project columns for BOTH propose_create_tasks and
  // propose_transition_task (whether targetColumnId OR targetStatus is specified).
  const actionNeedsColumns =
    action.name === "propose_create_tasks" ||
    (action.name === "propose_transition_task" &&
      (action.args.targetStatus !== undefined ||
        action.args.targetColumnId !== undefined));
  const columnsQuery = useGetColumns(
    actionNeedsColumns && projectId ? projectId : "",
  );

  const isHydratingProposal =
    shouldHydrateProposal && hydratedProposalQuery.isPending;
  const isHydrationUnresolved =
    shouldHydrateProposal && !isHydratingProposal && !projectId;
  const isColumnsLoading =
    actionNeedsColumns &&
    (isHydratingProposal || (Boolean(projectId) && columnsQuery.isPending));
  const areColumnsCleanlySettled = Boolean(
    actionNeedsColumns &&
    projectId &&
    !isHydratingProposal &&
    !columnsQuery.isPending &&
    !columnsQuery.isFetching &&
    !columnsQuery.isError &&
    columnsQuery.isSuccess,
  );

  const normalizedColumns = useMemo(() => {
    const result: ColumnRecord[] = [];
    const list = columnsQuery.data;
    if (Array.isArray(list)) {
      for (const col of list) {
        if (
          col &&
          typeof col.id === "string" &&
          typeof col.name === "string" &&
          typeof col.slug === "string"
        ) {
          result.push({ id: col.id, name: col.name, slug: col.slug });
        }
      }
    }
    return result;
  }, [columnsQuery.data]);

  const columnsById = useMemo(() => {
    const map = new Map<string, ColumnRecord>();
    for (const col of normalizedColumns) {
      if (!map.has(col.id)) {
        map.set(col.id, col);
      }
    }
    return map;
  }, [normalizedColumns]);

  const { columnsBySlug, duplicateSlugs } = useMemo(() => {
    const map = new Map<string, ColumnRecord>();
    const duplicates = new Set<string>();
    for (const col of normalizedColumns) {
      if (map.has(col.slug)) {
        duplicates.add(col.slug);
      } else {
        map.set(col.slug, col);
      }
    }
    return { columnsBySlug: map, duplicateSlugs: duplicates };
  }, [normalizedColumns]);

  const isBusy = confirmMutation.isPending || cancelMutation.isPending;

  const handleConfirm = async () => {
    setInlineAlert(null);
    try {
      const response = await confirmMutation.mutateAsync(proposal);
      setLocalStatusOverride(response.proposal.status);
      setLocalReceipt(response.receipt);
      if (response.proposal.projectId) {
        setLocalProjectId(response.proposal.projectId);
      }
    } catch (error) {
      const info = extractChatErrorInfo(error);
      const message = resolveChatErrorMessage(error, {
        fallbackKey: "workspace:chat.proposal.confirmFailed",
        fallbackDefault: "Could not confirm proposal.",
        t,
      });

      if (info.code === "PROPOSAL_STALE") {
        setLocalStatusOverride("conflict");
        setInlineAlert({ code: info.code, message });
      } else if (info.code === "PROPOSAL_EXPIRED") {
        setLocalStatusOverride("expired");
        setInlineAlert({ code: info.code, message });
      } else {
        setInlineAlert({
          code: info.code,
          message,
        });
      }
    }
  };

  const handleCancel = async () => {
    setInlineAlert(null);
    try {
      const updated = await cancelMutation.mutateAsync(proposal);
      setLocalStatusOverride(updated.status);
    } catch (error) {
      const info = extractChatErrorInfo(error);
      const message = resolveChatErrorMessage(error, {
        fallbackKey: "workspace:chat.proposal.cancelFailed",
        fallbackDefault: "Could not cancel proposal.",
        t,
      });
      if (info.code === "PROPOSAL_EXPIRED") {
        setLocalStatusOverride("expired");
      } else if (info.code === "PROPOSAL_STALE") {
        setLocalStatusOverride("conflict");
      }
      setInlineAlert({ code: info.code, message });
    }
  };

  const resolvedProjectName = useMemo(() => {
    if (projectNameProp) return projectNameProp;
    if (!projectId) return undefined;
    const cachedProjects = queryClient.getQueryData<
      Array<{ id: string; name: string }>
    >(["projects", workspaceId]);
    const match = Array.isArray(cachedProjects)
      ? cachedProjects.find((p) => p.id === projectId)
      : undefined;
    if (match?.name) return match.name;
    const singleCached = queryClient.getQueryData<{ id: string; name: string }>(
      ["projects", workspaceId, projectId],
    );
    return singleCached?.name;
  }, [projectNameProp, projectId, queryClient, workspaceId]);

  const workspaceMemberLabels = useMemo(() => {
    const map = new Map<string, string>();
    const cached = queryClient.getQueryData<
      | {
          members?: Array<{
            userId?: string;
            user?: { name?: string | null; email?: string | null } | null;
          }>;
        }
      | Array<{
          userId?: string;
          user?: { name?: string | null; email?: string | null } | null;
        }>
    >(["active-workspace-users", workspaceId]);
    const list = Array.isArray(cached) ? cached : (cached?.members ?? []);
    for (const member of list) {
      if (!member?.userId) continue;
      const label = member.user?.name?.trim() || member.user?.email?.trim();
      if (label) {
        map.set(member.userId, label);
      }
    }
    return map;
  }, [queryClient, workspaceId]);

  const headerMeta = (() => {
    switch (action.name) {
      case "propose_create_tasks":
        return {
          icon: ListPlusIcon,
          title: t("workspace:chat.proposal.types.createTasks", {
            count: action.args.tasks.length,
            defaultValue: `Create ${action.args.tasks.length} task(s)`,
          }),
        };
      case "propose_transition_task":
        return {
          icon: ArrowRightLeftIcon,
          title: t("workspace:chat.proposal.types.transitionTask", {
            defaultValue: "Update / transition task",
          }),
        };
      case "propose_dispatch_run":
        return {
          icon: PlayIcon,
          title: t("workspace:chat.proposal.types.dispatchRun", {
            defaultValue: "Dispatch Runtime run",
          }),
        };
      case "propose_update_workflow":
        return {
          icon: WorkflowIcon,
          title: t("workspace:chat.proposal.types.updateWorkflow", {
            defaultValue: "Update workflow & role templates",
          }),
        };
    }
  })();

  const HeaderIcon = headerMeta.icon;

  const statusBadge = (() => {
    switch (effectiveStatus) {
      case "pending":
        return (
          <Badge
            variant="info"
            size="sm"
            className={WRAPPABLE_BADGE_CLASS}
            data-testid={`proposal-status-${proposal.proposalId}`}
          >
            <ClockIcon aria-hidden="true" />
            <span className="tabular-nums">
              {t("workspace:chat.proposal.status.pendingCountdown", {
                time: formatRemainingCountdown(remainingMs),
                defaultValue: `Pending · ${formatRemainingCountdown(remainingMs)}`,
              })}
            </span>
          </Badge>
        );
      case "executed":
        return (
          <Badge
            variant="success"
            size="sm"
            className={WRAPPABLE_BADGE_CLASS}
            data-testid={`proposal-status-${proposal.proposalId}`}
          >
            <CheckCircle2Icon aria-hidden="true" />
            {t("workspace:chat.proposal.status.executed", {
              defaultValue: "Executed",
            })}
          </Badge>
        );
      case "cancelled":
        return (
          <Badge
            variant="secondary"
            size="sm"
            className={WRAPPABLE_BADGE_CLASS}
            data-testid={`proposal-status-${proposal.proposalId}`}
          >
            <XCircleIcon aria-hidden="true" />
            {t("workspace:chat.proposal.status.cancelled", {
              defaultValue: "Cancelled",
            })}
          </Badge>
        );
      case "expired":
        return (
          <Badge
            variant="warning"
            size="sm"
            className={WRAPPABLE_BADGE_CLASS}
            data-testid={`proposal-status-${proposal.proposalId}`}
          >
            <ClockIcon aria-hidden="true" />
            {t("workspace:chat.proposal.status.expired", {
              defaultValue: "Expired",
            })}
          </Badge>
        );
      case "conflict":
        return (
          <Badge
            variant="error"
            size="sm"
            className={WRAPPABLE_BADGE_CLASS}
            data-testid={`proposal-status-${proposal.proposalId}`}
          >
            <AlertTriangleIcon aria-hidden="true" />
            {t("workspace:chat.proposal.status.conflict", {
              defaultValue: "Outdated",
            })}
          </Badge>
        );
    }
  })();

  const tempIdTitleMap = useMemo(() => {
    if (action.name !== "propose_create_tasks")
      return new Map<string, string>();
    return new Map(action.args.tasks.map((task) => [task.tempId, task.title]));
  }, [action]);

  const parentTaskIdForAutoSubtask =
    action.name === "propose_create_tasks" && sessionScope?.kind === "task"
      ? sessionScope.taskId
      : null;

  const resolvedTransitionColumn =
    action.name === "propose_transition_task"
      ? action.args.targetColumnId !== undefined
        ? columnsById.get(action.args.targetColumnId)
        : action.args.targetStatus !== undefined
          ? columnsBySlug.get(action.args.targetStatus)
          : undefined
      : undefined;

  const isTransitionSlugAmbiguous = Boolean(
    action.name === "propose_transition_task" &&
    ((resolvedTransitionColumn &&
      duplicateSlugs.has(resolvedTransitionColumn.slug)) ||
      (action.args.targetStatus !== undefined &&
        duplicateSlugs.has(action.args.targetStatus))),
  );
  const isTransitionStatusMatched = Boolean(
    action.name === "propose_transition_task" &&
    areColumnsCleanlySettled &&
    !isTransitionSlugAmbiguous &&
    resolvedTransitionColumn &&
    action.args.targetStatus !== undefined &&
    action.args.targetStatus === resolvedTransitionColumn.slug,
  );
  const isTransitionStatusMismatched = Boolean(
    action.name === "propose_transition_task" &&
    !isColumnsLoading &&
    resolvedTransitionColumn &&
    action.args.targetStatus !== undefined &&
    action.args.targetStatus !== resolvedTransitionColumn.slug,
  );
  const forceShowTransitionColumnSlug = Boolean(
    isTransitionStatusMismatched ||
    isTransitionSlugAmbiguous ||
    !areColumnsCleanlySettled,
  );

  const formatResolvedColumnBadge = (
    column: ColumnRecord,
    options?: { forceShowSlug?: boolean },
  ): string => {
    if (!options?.forceShowSlug && isSameColumnNameAndSlug(column)) {
      return t("workspace:chat.proposal.fields.columnResolvedNameOnly", {
        columnName: column.name,
        defaultValue: `Column: ${column.name}`,
      });
    }
    return t("workspace:chat.proposal.fields.columnResolved", {
      columnName: column.name,
      slug: column.slug,
      defaultValue: `Column: ${column.name} (${column.slug})`,
    });
  };

  return (
    <div
      data-testid={`proposal-card-${proposal.proposalId}`}
      data-proposal-status={effectiveStatus}
      className={cn(
        "min-w-0 rounded-xl border bg-card text-xs shadow-xs/5",
        effectiveStatus === "executed" && "border-success/35",
        effectiveStatus === "conflict" && "border-destructive/35",
        effectiveStatus === "expired" && "border-warning/35",
        effectiveStatus === "pending" && "border-border",
        effectiveStatus === "cancelled" && "border-border opacity-80",
      )}
    >
      {/* Header */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-t-xl border-b border-border bg-muted/35 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
          <HeaderIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 break-words">{headerMeta.title}</span>
        </div>
        {statusBadge}
      </div>

      {/* Action Payload */}
      <div className="min-w-0 space-y-2.5 p-3">
        {action.name === "propose_create_tasks" ? (
          <div className="min-w-0 space-y-2">
            {/* Target project disclosure (always shown, including in Global scope) */}
            <div
              data-testid={`proposal-target-project-${proposal.proposalId}`}
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-muted/25 px-2.5 py-1.5 text-[11px]"
            >
              <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
                <FolderKanbanIcon
                  aria-hidden="true"
                  className="size-3.5 shrink-0"
                />
                <span>
                  {t("workspace:chat.proposal.fields.targetProject", {
                    defaultValue: "Target project",
                  })}
                </span>
              </span>
              <span className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
                {resolvedProjectName ? (
                  <Link
                    to="/dashboard/workspace/$workspaceId/project/$projectId/board"
                    params={{ workspaceId, projectId }}
                    className="min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere] font-medium text-foreground hover:underline"
                  >
                    {resolvedProjectName}
                  </Link>
                ) : null}
                <Badge
                  variant="outline"
                  size="sm"
                  className={cn(WRAPPABLE_BADGE_CLASS, "font-mono text-[10px]")}
                  render={
                    <Link
                      to="/dashboard/workspace/$workspaceId/project/$projectId/board"
                      params={{ workspaceId, projectId }}
                    />
                  }
                >
                  {projectId}
                </Badge>
              </span>
            </div>

            {/* Task-scope auto-subtask disclosure */}
            {parentTaskIdForAutoSubtask ? (
              <div
                data-testid={`proposal-auto-subtask-notice-${proposal.proposalId}`}
                className="flex min-w-0 items-start gap-1.5 rounded-lg border border-info/30 bg-info/6 px-2.5 py-1.5 text-[11px] text-info-foreground"
              >
                <GitBranchIcon
                  aria-hidden="true"
                  className="mt-0.5 size-3.5 shrink-0"
                />
                <span className="min-w-0 break-words">
                  {t("workspace:chat.proposal.relations.autoSubtaskNotice", {
                    taskId: parentTaskIdForAutoSubtask,
                    defaultValue: `Created tasks will automatically be attached as subtasks of ${parentTaskIdForAutoSubtask}.`,
                  })}
                </span>
              </div>
            ) : null}

            <ol className="min-w-0 space-y-2">
              {action.args.tasks.map((task, idx) => {
                const depEdges: string[] = [
                  ...(task.dependsOnTempIds ?? []).map(
                    (tempId) => tempIdTitleMap.get(tempId) ?? tempId,
                  ),
                  ...(task.dependsOnTaskIds ?? []),
                ];
                const resolvedColumn = task.columnId
                  ? columnsById.get(task.columnId)
                  : task.status
                    ? columnsBySlug.get(task.status)
                    : columnsBySlug.get("to-do");

                const hasNeitherPlacement = !task.status && !task.columnId;
                const hasColumnOnly = Boolean(task.columnId && !task.status);
                const hasStatusOnly = Boolean(task.status && !task.columnId);
                const isColumnResolved = Boolean(
                  !isColumnsLoading && resolvedColumn,
                );
                const isSlugAmbiguous = Boolean(
                  (resolvedColumn && duplicateSlugs.has(resolvedColumn.slug)) ||
                  (task.status && duplicateSlugs.has(task.status)),
                );
                const canDeduplicateColumnOnly = Boolean(
                  areColumnsCleanlySettled &&
                  isColumnResolved &&
                  resolvedColumn &&
                  !isSlugAmbiguous,
                );
                const isStatusMatched = Boolean(
                  areColumnsCleanlySettled &&
                  isColumnResolved &&
                  resolvedColumn &&
                  !isSlugAmbiguous &&
                  task.status === resolvedColumn.slug,
                );
                const isStatusMismatched = Boolean(
                  isColumnResolved &&
                  resolvedColumn &&
                  task.status &&
                  task.status !== resolvedColumn.slug,
                );
                const forceShowColumnSlug = Boolean(
                  isStatusMismatched ||
                  isSlugAmbiguous ||
                  !areColumnsCleanlySettled,
                );

                return (
                  <li
                    key={task.tempId}
                    className="min-w-0 space-y-1.5 rounded-lg border border-border/80 bg-background/80 p-2.5"
                  >
                    <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                      <span
                        data-testid={`proposal-task-title-${task.tempId}`}
                        className="min-w-0 flex-1 whitespace-pre-wrap break-words font-medium text-foreground"
                      >
                        {idx + 1}. {task.title}
                      </span>
                      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
                        {task.priority ? (
                          <Badge
                            variant="outline"
                            size="sm"
                            className={WRAPPABLE_BADGE_CLASS}
                          >
                            {task.priority}
                          </Badge>
                        ) : null}

                        {/* P0-1 & P0-2: Always disclose effective status AND column placement with wrappable badges */}
                        {hasNeitherPlacement ? (
                          <>
                            <Badge
                              variant="secondary"
                              size="sm"
                              className={WRAPPABLE_BADGE_CLASS}
                              data-testid={`proposal-task-placement-${task.tempId}`}
                            >
                              {resolvedColumn
                                ? t(
                                    "workspace:chat.proposal.fields.defaultStatusWithColumn",
                                    {
                                      status: "to-do",
                                      columnName: resolvedColumn.name,
                                      defaultValue: `Status: to-do (${resolvedColumn.name}, default)`,
                                    },
                                  )
                                : t(
                                    "workspace:chat.proposal.fields.defaultStatus",
                                    {
                                      status: "to-do",
                                      defaultValue: "Status: to-do (default)",
                                    },
                                  )}
                            </Badge>
                            {!resolvedColumn ? (
                              <Badge
                                variant={
                                  isColumnsLoading ? "outline" : "warning"
                                }
                                size="sm"
                                className={WRAPPABLE_BADGE_CLASS}
                                data-testid={`proposal-task-column-status-${task.tempId}`}
                              >
                                {isColumnsLoading
                                  ? t(
                                      "workspace:chat.proposal.fields.targetColumnResolving",
                                      {
                                        defaultValue:
                                          "Target column: resolving…",
                                      },
                                    )
                                  : t(
                                      "workspace:chat.proposal.fields.targetColumnUnresolvedByStatus",
                                      {
                                        defaultValue:
                                          "Target column: unresolved — will resolve by status on confirm",
                                      },
                                    )}
                              </Badge>
                            ) : null}
                          </>
                        ) : hasColumnOnly ? (
                          <>
                            {isColumnResolved && resolvedColumn ? (
                              <Badge
                                variant={
                                  canDeduplicateColumnOnly
                                    ? "secondary"
                                    : "outline"
                                }
                                size="sm"
                                className={WRAPPABLE_BADGE_CLASS}
                                title={formatColumnTooltip(
                                  resolvedColumn,
                                  task.columnId,
                                )}
                                data-testid={`proposal-task-column-status-${task.tempId}`}
                              >
                                <Columns3Icon aria-hidden="true" />
                                {formatResolvedColumnBadge(resolvedColumn, {
                                  forceShowSlug: !canDeduplicateColumnOnly,
                                })}
                              </Badge>
                            ) : null}
                            {!canDeduplicateColumnOnly ? (
                              <Badge
                                variant={
                                  !isColumnsLoading && !isColumnResolved
                                    ? "warning"
                                    : "outline"
                                }
                                size="sm"
                                className={cn(
                                  WRAPPABLE_BADGE_CLASS,
                                  "font-mono",
                                )}
                                data-testid={`proposal-task-column-${task.tempId}`}
                              >
                                <Columns3Icon aria-hidden="true" />
                                {!isColumnsLoading && !isColumnResolved
                                  ? t(
                                      "workspace:chat.proposal.fields.columnIdUnavailable",
                                      {
                                        columnId: task.columnId,
                                        defaultValue: `Column ID: ${task.columnId} (column name unavailable)`,
                                      },
                                    )
                                  : t(
                                      "workspace:chat.proposal.fields.columnShort",
                                      {
                                        columnId: task.columnId,
                                        defaultValue: `col:${task.columnId}`,
                                      },
                                    )}
                              </Badge>
                            ) : null}
                            {isColumnsLoading ? (
                              <Badge
                                variant="outline"
                                size="sm"
                                className={WRAPPABLE_BADGE_CLASS}
                                data-testid={`proposal-task-placement-${task.tempId}`}
                              >
                                {t(
                                  "workspace:chat.proposal.fields.targetColumnResolving",
                                  {
                                    defaultValue: "Target column: resolving…",
                                  },
                                )}
                              </Badge>
                            ) : null}
                          </>
                        ) : hasStatusOnly ? (
                          <>
                            {!isStatusMatched ? (
                              <Badge
                                variant="secondary"
                                size="sm"
                                className={WRAPPABLE_BADGE_CLASS}
                                data-testid={`proposal-task-placement-${task.tempId}`}
                              >
                                {t(
                                  "workspace:chat.proposal.fields.statusValue",
                                  {
                                    status: task.status,
                                    defaultValue: `Status: ${task.status}`,
                                  },
                                )}
                              </Badge>
                            ) : null}
                            <Badge
                              variant={
                                isStatusMatched
                                  ? "secondary"
                                  : isColumnResolved || isColumnsLoading
                                    ? "outline"
                                    : "warning"
                              }
                              size="sm"
                              className={WRAPPABLE_BADGE_CLASS}
                              title={
                                isColumnResolved && resolvedColumn
                                  ? formatColumnTooltip(resolvedColumn)
                                  : undefined
                              }
                              data-testid={`proposal-task-column-status-${task.tempId}`}
                            >
                              {isColumnResolved && resolvedColumn ? (
                                <>
                                  <Columns3Icon aria-hidden="true" />
                                  {formatResolvedColumnBadge(resolvedColumn, {
                                    forceShowSlug: forceShowColumnSlug,
                                  })}
                                </>
                              ) : isColumnsLoading ? (
                                t(
                                  "workspace:chat.proposal.fields.targetColumnResolving",
                                  {
                                    defaultValue: "Target column: resolving…",
                                  },
                                )
                              ) : (
                                t(
                                  "workspace:chat.proposal.fields.targetColumnUnresolvedByStatus",
                                  {
                                    defaultValue:
                                      "Target column: unresolved — will resolve by status on confirm",
                                  },
                                )
                              )}
                            </Badge>
                            {isStatusMismatched ? (
                              <Badge
                                variant="warning"
                                size="sm"
                                className={WRAPPABLE_BADGE_CLASS}
                                data-testid={`proposal-task-column-mismatch-${task.tempId}`}
                              >
                                <AlertTriangleIcon aria-hidden="true" />
                                {t(
                                  "workspace:chat.proposal.fields.statusColumnMismatch",
                                  {
                                    defaultValue: "Status/column mismatch",
                                  },
                                )}
                              </Badge>
                            ) : null}
                          </>
                        ) : (
                          <>
                            {!isStatusMatched && task.status ? (
                              <Badge
                                variant="secondary"
                                size="sm"
                                className={WRAPPABLE_BADGE_CLASS}
                                data-testid={`proposal-task-placement-${task.tempId}`}
                              >
                                {t(
                                  "workspace:chat.proposal.fields.statusValue",
                                  {
                                    status: task.status,
                                    defaultValue: `Status: ${task.status}`,
                                  },
                                )}
                              </Badge>
                            ) : null}
                            {(isColumnResolved && resolvedColumn) ||
                            isColumnsLoading ? (
                              <Badge
                                variant={
                                  isStatusMatched ? "secondary" : "outline"
                                }
                                size="sm"
                                className={WRAPPABLE_BADGE_CLASS}
                                title={
                                  isColumnResolved && resolvedColumn
                                    ? formatColumnTooltip(
                                        resolvedColumn,
                                        task.columnId,
                                      )
                                    : undefined
                                }
                                data-testid={`proposal-task-column-status-${task.tempId}`}
                              >
                                {isColumnResolved && resolvedColumn ? (
                                  <>
                                    <Columns3Icon aria-hidden="true" />
                                    {formatResolvedColumnBadge(resolvedColumn, {
                                      forceShowSlug: forceShowColumnSlug,
                                    })}
                                  </>
                                ) : (
                                  t(
                                    "workspace:chat.proposal.fields.targetColumnResolving",
                                    {
                                      defaultValue: "Target column: resolving…",
                                    },
                                  )
                                )}
                              </Badge>
                            ) : null}
                            {!isStatusMatched && task.columnId ? (
                              <Badge
                                variant={
                                  !isColumnsLoading && !isColumnResolved
                                    ? "warning"
                                    : "outline"
                                }
                                size="sm"
                                className={cn(
                                  WRAPPABLE_BADGE_CLASS,
                                  "font-mono",
                                )}
                                data-testid={`proposal-task-column-${task.tempId}`}
                              >
                                <Columns3Icon aria-hidden="true" />
                                {!isColumnsLoading && !isColumnResolved
                                  ? t(
                                      "workspace:chat.proposal.fields.columnIdUnavailable",
                                      {
                                        columnId: task.columnId,
                                        defaultValue: `Column ID: ${task.columnId} (column name unavailable)`,
                                      },
                                    )
                                  : t(
                                      "workspace:chat.proposal.fields.columnShort",
                                      {
                                        columnId: task.columnId,
                                        defaultValue: `col:${task.columnId}`,
                                      },
                                    )}
                              </Badge>
                            ) : null}
                            {isStatusMismatched ? (
                              <Badge
                                variant="warning"
                                size="sm"
                                className={WRAPPABLE_BADGE_CLASS}
                                data-testid={`proposal-task-column-mismatch-${task.tempId}`}
                              >
                                <AlertTriangleIcon aria-hidden="true" />
                                {t(
                                  "workspace:chat.proposal.fields.statusColumnMismatch",
                                  {
                                    defaultValue: "Status/column mismatch",
                                  },
                                )}
                              </Badge>
                            ) : null}
                          </>
                        )}
                      </div>
                    </div>

                    {/* P0-1: Render FULL write description inside a scrollable wrapped box (never line-clamped!) */}
                    {task.description ? (
                      <div
                        data-testid={`proposal-task-description-${task.tempId}`}
                        className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-2 text-[11px] leading-relaxed text-foreground/90"
                      >
                        {task.description}
                      </div>
                    ) : null}

                    {task.assigneeEmail || depEdges.length > 0 ? (
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                        {task.assigneeEmail ? (
                          <Badge
                            variant="secondary"
                            size="sm"
                            className={WRAPPABLE_BADGE_CLASS}
                          >
                            {task.assigneeEmail}
                          </Badge>
                        ) : null}
                        {depEdges.length > 0 ? (
                          <Badge
                            variant="outline"
                            size="sm"
                            className={cn(
                              WRAPPABLE_BADGE_CLASS,
                              "bg-muted/70 text-foreground/85",
                            )}
                          >
                            <GitBranchIcon
                              aria-hidden="true"
                              className="size-3 shrink-0 text-muted-foreground"
                            />
                            <span>
                              {task.relationType === "subtask"
                                ? t(
                                    "workspace:chat.proposal.relations.subtaskOf",
                                    {
                                      defaultValue: "Subtask of",
                                    },
                                  )
                                : t(
                                    "workspace:chat.proposal.relations.blockedBy",
                                    {
                                      defaultValue: "Blocked by",
                                    },
                                  )}
                              :
                            </span>
                            <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere] font-medium">
                              {depEdges.join(", ")}
                            </span>
                          </Badge>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          </div>
        ) : action.name === "propose_transition_task" ? (
          <dl className="min-w-0 space-y-1.5 rounded-lg border border-border/80 bg-background/80 p-2.5">
            {projectId || isHydratingProposal || isHydrationUnresolved ? (
              <div
                data-testid={`proposal-target-project-${proposal.proposalId}`}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2"
              >
                <dt className="text-muted-foreground">
                  {t("workspace:chat.proposal.fields.targetProject", {
                    defaultValue: "Target project",
                  })}
                </dt>
                <dd className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
                  {projectId ? (
                    <>
                      {resolvedProjectName ? (
                        <Link
                          to="/dashboard/workspace/$workspaceId/project/$projectId/board"
                          params={{ workspaceId, projectId }}
                          className="min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere] font-medium text-foreground hover:underline"
                        >
                          {resolvedProjectName}
                        </Link>
                      ) : null}
                      <Badge
                        variant="outline"
                        size="sm"
                        className={cn(
                          WRAPPABLE_BADGE_CLASS,
                          "font-mono text-[10px]",
                        )}
                        render={
                          <Link
                            to="/dashboard/workspace/$workspaceId/project/$projectId/board"
                            params={{ workspaceId, projectId }}
                          />
                        }
                      >
                        {projectId}
                      </Badge>
                    </>
                  ) : isHydratingProposal ? (
                    <Badge
                      variant="outline"
                      size="sm"
                      className={WRAPPABLE_BADGE_CLASS}
                    >
                      {t(
                        "workspace:chat.proposal.fields.targetProjectResolving",
                        {
                          defaultValue: "Resolving project…",
                        },
                      )}
                    </Badge>
                  ) : (
                    <Badge
                      variant="warning"
                      size="sm"
                      className={WRAPPABLE_BADGE_CLASS}
                    >
                      {t(
                        "workspace:chat.proposal.fields.targetProjectUnavailable",
                        {
                          defaultValue:
                            "Target project: unavailable (verified on confirm)",
                        },
                      )}
                    </Badge>
                  )}
                </dd>
              </div>
            ) : null}
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <dt className="text-muted-foreground">
                {t("workspace:chat.proposal.fields.task", {
                  defaultValue: "Task",
                })}
              </dt>
              <dd className="min-w-0 max-w-full font-mono text-[11px] text-foreground">
                {projectId ? (
                  <Badge
                    variant="outline"
                    size="sm"
                    className={cn(WRAPPABLE_BADGE_CLASS, "font-mono")}
                    render={
                      <Link
                        to="/dashboard/workspace/$workspaceId/project/$projectId/task/$taskId"
                        params={{
                          workspaceId,
                          projectId,
                          taskId: action.args.taskId,
                        }}
                      />
                    }
                  >
                    {action.args.taskId}
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    size="sm"
                    className={cn(WRAPPABLE_BADGE_CLASS, "font-mono")}
                  >
                    {action.args.taskId}
                  </Badge>
                )}
              </dd>
            </div>
            {action.args.targetStatus !== undefined &&
            !isTransitionStatusMatched ? (
              <div
                data-testid={`proposal-transition-status-${proposal.proposalId}`}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2"
              >
                <dt className="text-muted-foreground">
                  {t("workspace:chat.proposal.fields.targetStatus", {
                    defaultValue: "Target status",
                  })}
                </dt>
                <dd className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
                  <Badge
                    variant="outline"
                    size="sm"
                    className={WRAPPABLE_BADGE_CLASS}
                  >
                    {action.args.targetStatus}
                  </Badge>
                </dd>
              </div>
            ) : null}
            {action.args.targetColumnId !== undefined ||
            action.args.targetStatus !== undefined ? (
              <div
                data-testid={`proposal-transition-column-${proposal.proposalId}`}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2"
              >
                <dt className="text-muted-foreground">
                  {t("workspace:chat.proposal.fields.targetColumn", {
                    defaultValue: "Target column",
                  })}
                </dt>
                <dd className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 text-[11px] text-foreground">
                  {isColumnsLoading ? (
                    <>
                      <Badge
                        variant="outline"
                        size="sm"
                        className={WRAPPABLE_BADGE_CLASS}
                      >
                        {t(
                          "workspace:chat.proposal.fields.targetColumnResolving",
                          {
                            defaultValue: "Target column: resolving…",
                          },
                        )}
                      </Badge>
                      {action.args.targetColumnId !== undefined ? (
                        <Badge
                          variant="outline"
                          size="sm"
                          className={cn(WRAPPABLE_BADGE_CLASS, "font-mono")}
                        >
                          {action.args.targetColumnId}
                        </Badge>
                      ) : null}
                    </>
                  ) : resolvedTransitionColumn ? (
                    <>
                      <Badge
                        variant="secondary"
                        size="sm"
                        className={WRAPPABLE_BADGE_CLASS}
                        title={formatColumnTooltip(
                          resolvedTransitionColumn,
                          action.args.targetColumnId ??
                            resolvedTransitionColumn.id,
                        )}
                      >
                        <Columns3Icon aria-hidden="true" />
                        {formatResolvedColumnBadge(resolvedTransitionColumn, {
                          forceShowSlug: forceShowTransitionColumnSlug,
                        })}
                      </Badge>
                      {action.args.targetColumnId !== undefined ? (
                        <Badge
                          variant="outline"
                          size="sm"
                          className={cn(WRAPPABLE_BADGE_CLASS, "font-mono")}
                        >
                          {action.args.targetColumnId}
                        </Badge>
                      ) : null}
                      {isTransitionStatusMismatched ? (
                        <Badge
                          variant="warning"
                          size="sm"
                          className={WRAPPABLE_BADGE_CLASS}
                          data-testid={`proposal-transition-column-mismatch-${proposal.proposalId}`}
                        >
                          <AlertTriangleIcon aria-hidden="true" />
                          {t(
                            "workspace:chat.proposal.fields.statusColumnMismatch",
                            {
                              defaultValue: "Status/column mismatch",
                            },
                          )}
                        </Badge>
                      ) : null}
                    </>
                  ) : action.args.targetColumnId !== undefined ? (
                    <Badge
                      variant="warning"
                      size="sm"
                      className={cn(WRAPPABLE_BADGE_CLASS, "font-mono")}
                    >
                      {t("workspace:chat.proposal.fields.columnIdUnavailable", {
                        columnId: action.args.targetColumnId,
                        defaultValue: `Column ID: ${action.args.targetColumnId} (column name unavailable)`,
                      })}
                    </Badge>
                  ) : (
                    <Badge
                      variant="warning"
                      size="sm"
                      className={WRAPPABLE_BADGE_CLASS}
                    >
                      {t(
                        "workspace:chat.proposal.fields.targetColumnUnresolvedByStatus",
                        {
                          defaultValue:
                            "Target column: unresolved — will resolve by status on confirm",
                        },
                      )}
                    </Badge>
                  )}
                </dd>
              </div>
            ) : null}
            {action.args.title !== undefined ? (
              <div className="min-w-0 space-y-0.5 pt-0.5">
                <dt className="text-muted-foreground">
                  {t("workspace:chat.proposal.fields.title", {
                    defaultValue: "Title",
                  })}
                </dt>
                <dd
                  data-testid={`proposal-transition-title-${proposal.proposalId}`}
                  className="whitespace-pre-wrap break-words font-medium text-foreground"
                >
                  {action.args.title}
                </dd>
              </div>
            ) : null}
            {action.args.priority !== undefined ? (
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <dt className="text-muted-foreground">
                  {t("workspace:chat.proposal.fields.priority", {
                    defaultValue: "Priority",
                  })}
                </dt>
                <dd className="flex min-w-0 max-w-full flex-wrap items-center">
                  <Badge
                    variant="outline"
                    size="sm"
                    className={WRAPPABLE_BADGE_CLASS}
                  >
                    {action.args.priority}
                  </Badge>
                </dd>
              </div>
            ) : null}
            {action.args.description !== undefined ? (
              <div
                data-testid={`proposal-transition-description-${proposal.proposalId}`}
                className="min-w-0 space-y-0.5 pt-1"
              >
                <dt className="text-muted-foreground">
                  {t("workspace:chat.proposal.fields.description", {
                    defaultValue: "Description",
                  })}
                </dt>
                {action.args.description === "" ? (
                  <dd className="flex min-w-0 max-w-full flex-wrap items-center">
                    <Badge
                      variant="warning"
                      size="sm"
                      className={WRAPPABLE_BADGE_CLASS}
                    >
                      {t("workspace:chat.proposal.fields.clearDescription", {
                        defaultValue: "Clear description",
                      })}
                    </Badge>
                  </dd>
                ) : (
                  <dd className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-2 text-[11px] leading-relaxed text-foreground/90">
                    {action.args.description}
                  </dd>
                )}
              </div>
            ) : null}
          </dl>
        ) : action.name === "propose_update_workflow" ? (
          <div
            data-testid={`proposal-workflow-preview-${proposal.proposalId}`}
            className="min-w-0 space-y-2"
          >
            {/* Target project disclosure */}
            <div
              data-testid={`proposal-target-project-${proposal.proposalId}`}
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-muted/25 px-2.5 py-1.5 text-[11px]"
            >
              <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
                <FolderKanbanIcon
                  aria-hidden="true"
                  className="size-3.5 shrink-0"
                />
                <span>
                  {t("workspace:chat.proposal.fields.targetProject", {
                    defaultValue: "Target project",
                  })}
                </span>
              </span>
              <span className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
                {resolvedProjectName ? (
                  <Link
                    to="/dashboard/settings/projects/$projectId/orbyt-workflow"
                    params={{ projectId: action.args.projectId }}
                    className="min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere] font-medium text-foreground hover:underline"
                  >
                    {resolvedProjectName}
                  </Link>
                ) : null}
                <Badge
                  variant="outline"
                  size="sm"
                  className={cn(WRAPPABLE_BADGE_CLASS, "font-mono text-[10px]")}
                  render={
                    <Link
                      to="/dashboard/settings/projects/$projectId/orbyt-workflow"
                      params={{ projectId: action.args.projectId }}
                    />
                  }
                >
                  {action.args.projectId}
                </Badge>
              </span>
            </div>

            {/* Workflow Preset & Rules Changes */}
            {action.args.workflow ? (
              (() => {
                const wf = action.args.workflow;
                const effectiveConfig =
                  wf.templateKey === "custom"
                    ? wf.config
                    : getPresetWorkflowConfig(wf.templateKey);
                return (
                  <div
                    data-testid={`proposal-workflow-rules-${proposal.proposalId}`}
                    className="min-w-0 space-y-2 rounded-lg border border-border/80 bg-background/80 p-2.5"
                  >
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                        <ShieldCheckIcon
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                        <span>
                          {t("workspace:chat.proposal.workflow.rulesHeading", {
                            defaultValue: "Workflow configuration",
                          })}
                        </span>
                      </span>
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge
                          variant="info"
                          size="sm"
                          className={WRAPPABLE_BADGE_CLASS}
                        >
                          {t(
                            `settings:orbytWorkflow.presets.${wf.templateKey}.title`,
                            { defaultValue: wf.templateKey },
                          )}
                        </Badge>
                        {typeof wf.expectedVersion === "number" ? (
                          <Badge
                            variant="outline"
                            size="sm"
                            className={cn(WRAPPABLE_BADGE_CLASS, "font-mono")}
                          >
                            {wf.expectedVersion === 0
                              ? t(
                                  "workspace:chat.proposal.workflow.initialVersion",
                                  { defaultValue: "Initial" },
                                )
                              : `v${wf.expectedVersion}`}
                          </Badge>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5 text-[11px]">
                      <Badge
                        variant={
                          effectiveConfig.enforceDependencyLock
                            ? "secondary"
                            : "outline"
                        }
                        size="sm"
                        className={WRAPPABLE_BADGE_CLASS}
                      >
                        {effectiveConfig.enforceDependencyLock
                          ? t(
                              "workspace:chat.proposal.workflow.dependencyLockOn",
                              { defaultValue: "Dependency lock: On" },
                            )
                          : t(
                              "workspace:chat.proposal.workflow.dependencyLockOff",
                              { defaultValue: "Dependency lock: Off" },
                            )}
                      </Badge>
                      <Badge
                        variant="outline"
                        size="sm"
                        className={WRAPPABLE_BADGE_CLASS}
                      >
                        {effectiveConfig.autoReviewOnInReview
                          ? t("workspace:chat.proposal.workflow.autoReviewOn", {
                              defaultValue: "Auto Review: On",
                            })
                          : t(
                              "workspace:chat.proposal.workflow.autoReviewOff",
                              {
                                defaultValue: "Auto Review: Off",
                              },
                            )}
                      </Badge>
                      <Badge
                        variant="outline"
                        size="sm"
                        className={WRAPPABLE_BADGE_CLASS}
                      >
                        {effectiveConfig.autoQaAfterReview
                          ? t("workspace:chat.proposal.workflow.autoQaOn", {
                              defaultValue: "Auto QA: On",
                            })
                          : t("workspace:chat.proposal.workflow.autoQaOff", {
                              defaultValue: "Auto QA: Off",
                            })}
                      </Badge>
                      <Badge
                        variant="outline"
                        size="sm"
                        className={WRAPPABLE_BADGE_CLASS}
                      >
                        {effectiveConfig.autoReworkOnReject
                          ? t("workspace:chat.proposal.workflow.autoReworkOn", {
                              defaultValue: "Auto Rework: On",
                            })
                          : t(
                              "workspace:chat.proposal.workflow.autoReworkOff",
                              {
                                defaultValue: "Auto Rework: Off",
                              },
                            )}
                      </Badge>
                      <Badge
                        variant="outline"
                        size="sm"
                        className={cn(WRAPPABLE_BADGE_CLASS, "tabular-nums")}
                      >
                        {t("workspace:chat.proposal.workflow.maxRejections", {
                          count: effectiveConfig.maxAutoReviewRejections,
                          defaultValue: `Max rejections: ${effectiveConfig.maxAutoReviewRejections}`,
                        })}
                      </Badge>
                      <Badge
                        variant={
                          effectiveConfig.requireHeterogeneousReview
                            ? "warning"
                            : "outline"
                        }
                        size="sm"
                        className={WRAPPABLE_BADGE_CLASS}
                      >
                        {effectiveConfig.requireHeterogeneousReview
                          ? t(
                              "workspace:chat.proposal.workflow.heterogeneousStrict",
                              {
                                defaultValue: "Heterogeneous review: Strict",
                              },
                            )
                          : t(
                              "workspace:chat.proposal.workflow.heterogeneousOptional",
                              {
                                defaultValue:
                                  "Heterogeneous review: Allow downgrade",
                              },
                            )}
                      </Badge>
                    </div>

                    {/* Approval Gates Summary (ALWAYS disclose both canonical gates, Enabled vs Disabled, and every explicit approverUserId) */}
                    <div className="space-y-1.5 border-t border-border/60 pt-2">
                      <div className="text-[11px] font-medium text-muted-foreground">
                        {t(
                          "workspace:chat.proposal.workflow.approvalGatesLabel",
                          {
                            defaultValue: "Human approval gates",
                          },
                        )}
                      </div>
                      <ul className="space-y-1.5">
                        {APPROVAL_GATE_TRANSITIONS.map((transition) => {
                          const gate = effectiveConfig.approvalGates.find(
                            (item) => item.transition === transition,
                          );
                          const isEnabled = Boolean(gate);

                          return (
                            <li
                              key={transition}
                              data-testid={`proposal-workflow-gate-${transition}`}
                              data-gate-enabled={isEnabled ? "true" : "false"}
                              className={cn(
                                "min-w-0 space-y-1 rounded border px-2 py-1.5 text-[11px]",
                                isEnabled
                                  ? "border-border/70 bg-muted/35"
                                  : "border-warning/40 bg-warning/8",
                              )}
                            >
                              <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                                <span className="font-medium text-foreground">
                                  {formatApprovalGateLabel(transition, t)}
                                </span>
                                <Badge
                                  variant={isEnabled ? "success" : "warning"}
                                  size="sm"
                                  className={WRAPPABLE_BADGE_CLASS}
                                  data-testid={`proposal-workflow-gate-status-${transition}`}
                                >
                                  {isEnabled
                                    ? t(
                                        "workspace:chat.proposal.workflow.gateEnabled",
                                        { defaultValue: "Enabled" },
                                      )
                                    : t(
                                        "workspace:chat.proposal.workflow.gateDisabled",
                                        { defaultValue: "Disabled" },
                                      )}
                                </Badge>
                              </div>

                              {gate ? (
                                <div
                                  data-testid={`proposal-workflow-gate-approvers-${transition}`}
                                  className="flex min-w-0 flex-wrap items-center gap-1 text-muted-foreground"
                                >
                                  {gate.approverRoles.map((role) => (
                                    <Badge
                                      key={`role-${role}`}
                                      variant="outline"
                                      size="sm"
                                      className={WRAPPABLE_BADGE_CLASS}
                                    >
                                      {role}
                                    </Badge>
                                  ))}
                                  {gate.approverUserIds.map((userId) => {
                                    const memberLabel =
                                      workspaceMemberLabels.get(userId);
                                    return (
                                      <Badge
                                        key={`user-${userId}`}
                                        variant="secondary"
                                        size="sm"
                                        className={cn(
                                          WRAPPABLE_BADGE_CLASS,
                                          "font-mono text-[10px]",
                                        )}
                                        data-testid={`proposal-workflow-gate-user-${transition}-${userId}`}
                                      >
                                        {memberLabel
                                          ? `${memberLabel} (${userId})`
                                          : userId}
                                      </Badge>
                                    );
                                  })}
                                </div>
                              ) : (
                                <p className="text-[11px] text-warning-foreground">
                                  {t(
                                    "workspace:chat.proposal.workflow.gateDisabledWarning",
                                    {
                                      defaultValue:
                                        "Approval gate will be disabled — transitions will not require human sign-off.",
                                    },
                                  )}
                                </p>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  </div>
                );
              })()
            ) : (
              <div
                data-testid={`proposal-workflow-rules-unchanged-${proposal.proposalId}`}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-muted/20 px-2.5 py-1.5 text-[11px] text-muted-foreground"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <ShieldCheckIcon
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                  <span>
                    {t("workspace:chat.proposal.workflow.rulesUnchanged", {
                      defaultValue: "Workflow rules & approval gates unchanged",
                    })}
                  </span>
                </span>
                <Badge
                  variant="outline"
                  size="sm"
                  className={WRAPPABLE_BADGE_CLASS}
                >
                  {t("workspace:chat.proposal.workflow.unchangedBadge", {
                    defaultValue: "Unchanged",
                  })}
                </Badge>
              </div>
            )}

            {/* Role Templates Changes */}
            {action.args.roleTemplates &&
            Object.keys(action.args.roleTemplates).length > 0 ? (
              <div
                data-testid={`proposal-workflow-templates-${proposal.proposalId}`}
                className="min-w-0 space-y-2 rounded-lg border border-border/80 bg-background/80 p-2.5"
              >
                <div className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <FileCode2Icon
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                  <span>
                    {t("workspace:chat.proposal.workflow.templatesHeading", {
                      defaultValue: "Role template changes",
                    })}
                  </span>
                </div>

                <ul className="space-y-2">
                  {WORKFLOW_ROLES.map((role) => {
                    const change = action.args.roleTemplates?.[role];
                    if (!change) return null;

                    return (
                      <li
                        key={role}
                        data-testid={`proposal-role-change-${role}`}
                        className="min-w-0 space-y-1.5 rounded-lg border border-border/70 bg-muted/20 p-2"
                      >
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                          <Badge
                            variant={ROLE_BADGE_TONE[role]}
                            size="sm"
                            className={WRAPPABLE_BADGE_CLASS}
                          >
                            {role}
                          </Badge>
                          <Badge
                            variant={
                              change.overrideMode === "override"
                                ? "info"
                                : "secondary"
                            }
                            size="sm"
                            className={WRAPPABLE_BADGE_CLASS}
                          >
                            {change.overrideMode === "override"
                              ? t(
                                  "workspace:chat.proposal.workflow.modeOverride",
                                  { defaultValue: "Project override" },
                                )
                              : t(
                                  "workspace:chat.proposal.workflow.modeInherit",
                                  { defaultValue: "Reset to inherit" },
                                )}
                          </Badge>
                        </div>

                        {change.changeNote ? (
                          <p className="break-words text-[11px] text-muted-foreground">
                            {t("workspace:chat.proposal.workflow.changeNote", {
                              note: change.changeNote,
                              defaultValue: `Note: ${change.changeNote}`,
                            })}
                          </p>
                        ) : null}

                        {/* P0-1: Always render the FULL proposed role template content in a scrollable container (never truncated before confirm) */}
                        {change.overrideMode === "override" ? (
                          <pre
                            data-testid={`proposal-role-content-${role}`}
                            className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded bg-muted/50 p-2 font-mono text-[11px] leading-relaxed text-foreground/90"
                          >
                            {change.content}
                          </pre>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </div>
        ) : (
          <dl className="min-w-0 space-y-1.5 rounded-lg border border-border/80 bg-background/80 p-2.5">
            {projectId || isHydratingProposal || isHydrationUnresolved ? (
              <div
                data-testid={`proposal-target-project-${proposal.proposalId}`}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2"
              >
                <dt className="text-muted-foreground">
                  {t("workspace:chat.proposal.fields.targetProject", {
                    defaultValue: "Target project",
                  })}
                </dt>
                <dd className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
                  {projectId ? (
                    <>
                      {resolvedProjectName ? (
                        <Link
                          to="/dashboard/workspace/$workspaceId/project/$projectId/board"
                          params={{ workspaceId, projectId }}
                          className="min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere] font-medium text-foreground hover:underline"
                        >
                          {resolvedProjectName}
                        </Link>
                      ) : null}
                      <Badge
                        variant="outline"
                        size="sm"
                        className={cn(
                          WRAPPABLE_BADGE_CLASS,
                          "font-mono text-[10px]",
                        )}
                        render={
                          <Link
                            to="/dashboard/workspace/$workspaceId/project/$projectId/board"
                            params={{ workspaceId, projectId }}
                          />
                        }
                      >
                        {projectId}
                      </Badge>
                    </>
                  ) : isHydratingProposal ? (
                    <Badge
                      variant="outline"
                      size="sm"
                      className={WRAPPABLE_BADGE_CLASS}
                    >
                      {t(
                        "workspace:chat.proposal.fields.targetProjectResolving",
                        {
                          defaultValue: "Resolving project…",
                        },
                      )}
                    </Badge>
                  ) : (
                    <Badge
                      variant="warning"
                      size="sm"
                      className={WRAPPABLE_BADGE_CLASS}
                    >
                      {t(
                        "workspace:chat.proposal.fields.targetProjectUnavailable",
                        {
                          defaultValue:
                            "Target project: unavailable (verified on confirm)",
                        },
                      )}
                    </Badge>
                  )}
                </dd>
              </div>
            ) : null}
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <dt className="text-muted-foreground">
                {t("workspace:chat.proposal.fields.task", {
                  defaultValue: "Task",
                })}
              </dt>
              <dd className="min-w-0 max-w-full font-mono text-[11px] text-foreground">
                {projectId ? (
                  <Badge
                    variant="outline"
                    size="sm"
                    className={cn(WRAPPABLE_BADGE_CLASS, "font-mono")}
                    render={
                      <Link
                        to="/dashboard/workspace/$workspaceId/project/$projectId/task/$taskId"
                        params={{
                          workspaceId,
                          projectId,
                          taskId: action.args.taskId,
                        }}
                      />
                    }
                  >
                    {action.args.taskId}
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    size="sm"
                    className={cn(WRAPPABLE_BADGE_CLASS, "font-mono")}
                  >
                    {action.args.taskId}
                  </Badge>
                )}
              </dd>
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <dt className="text-muted-foreground">
                {t("workspace:chat.proposal.fields.runtimeNode", {
                  defaultValue: "Runtime node",
                })}
              </dt>
              <dd className="inline-flex min-w-0 max-w-full items-center gap-1 break-words font-mono text-[11px] text-foreground">
                <ServerIcon
                  aria-hidden="true"
                  className="size-3 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 break-words">
                  {action.args.nodeId}
                </span>
              </dd>
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <dt className="text-muted-foreground">
                {t("workspace:chat.proposal.fields.role", {
                  defaultValue: "Role",
                })}
              </dt>
              <dd className="flex min-w-0 max-w-full flex-wrap items-center">
                <Badge
                  variant={ROLE_BADGE_TONE[action.args.role]}
                  size="sm"
                  className={WRAPPABLE_BADGE_CLASS}
                >
                  {action.args.role}
                </Badge>
              </dd>
            </div>
            {action.args.agent ? (
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <dt className="text-muted-foreground">
                  {t("workspace:chat.proposal.fields.agent", {
                    defaultValue: "Agent",
                  })}
                </dt>
                <dd className="min-w-0 max-w-full break-words font-mono text-[11px] text-foreground">
                  {action.args.agent}
                </dd>
              </div>
            ) : null}
            {typeof action.args.timeoutSec === "number" ? (
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <dt className="text-muted-foreground">
                  {t("workspace:chat.proposal.fields.timeout", {
                    defaultValue: "Timeout",
                  })}
                </dt>
                <dd className="tabular-nums text-foreground">
                  {action.args.timeoutSec}s
                </dd>
              </div>
            ) : null}
          </dl>
        )}

        {/* Conflict / Expired Guidance */}
        {effectiveStatus === "conflict" && !inlineAlert ? (
          <Alert variant="warning" className="px-2.5 py-2 text-[11px]">
            <AlertTriangleIcon aria-hidden="true" />
            <AlertDescription>
              {t("workspace:chat.errors.proposalStale", {
                defaultValue:
                  "The task or board changed since this proposal was created. Ask the assistant to generate an updated proposal.",
              })}
            </AlertDescription>
          </Alert>
        ) : null}

        {effectiveStatus === "expired" && !inlineAlert ? (
          <Alert variant="warning" className="px-2.5 py-2 text-[11px]">
            <ClockIcon aria-hidden="true" />
            <AlertDescription>
              {t("workspace:chat.errors.proposalExpired", {
                defaultValue:
                  "This proposal has expired. Ask the assistant to generate a new proposal.",
              })}
            </AlertDescription>
          </Alert>
        ) : null}

        {/* Inline Mutation Alert */}
        {inlineAlert ? (
          <Alert
            variant={
              inlineAlert.code === "PROPOSAL_EXPIRED" ? "warning" : "error"
            }
            data-testid={`proposal-error-${proposal.proposalId}`}
            data-error-code={inlineAlert.code}
            className="px-2.5 py-2 text-[11px]"
          >
            <AlertCircleIcon aria-hidden="true" />
            <AlertDescription className="text-foreground/90">
              {inlineAlert.message}
            </AlertDescription>
          </Alert>
        ) : null}

        {/* Executed Receipt */}
        {effectiveStatus === "executed" && effectiveReceipt ? (
          <div
            data-testid={`proposal-receipt-${proposal.proposalId}`}
            className="space-y-2 rounded-lg border border-success/30 bg-success/6 p-2.5"
          >
            {effectiveReceipt.type === "create_tasks" ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 text-success-foreground">
                  <span className="font-medium">
                    {t("workspace:chat.proposal.receipt.createdTasks", {
                      count: effectiveReceipt.taskIds.length,
                      defaultValue: `Created ${effectiveReceipt.taskIds.length} task(s)`,
                    })}
                  </span>
                  {effectiveReceipt.relationIds.length > 0 ? (
                    <Badge
                      variant="outline"
                      size="sm"
                      className={WRAPPABLE_BADGE_CLASS}
                    >
                      {t("workspace:chat.proposal.receipt.relationsLinked", {
                        count: effectiveReceipt.relationIds.length,
                        defaultValue: `${effectiveReceipt.relationIds.length} dependency link(s)`,
                      })}
                    </Badge>
                  ) : null}
                </div>
                <div className="flex min-w-0 flex-wrap gap-1.5">
                  {effectiveReceipt.taskIds.map((taskId) =>
                    projectId ? (
                      <Link
                        key={taskId}
                        to="/dashboard/workspace/$workspaceId/project/$projectId/task/$taskId"
                        params={{ workspaceId, projectId, taskId }}
                        className="inline-flex max-w-full items-center gap-1 break-words rounded-md border border-success/30 bg-background px-2 py-0.5 font-mono text-[11px] text-foreground hover:bg-accent"
                      >
                        <span className="min-w-0 break-words">{taskId}</span>
                        <ExternalLinkIcon
                          aria-hidden="true"
                          className="size-3 shrink-0 opacity-70"
                        />
                      </Link>
                    ) : (
                      <span
                        key={taskId}
                        className="max-w-full break-words rounded-md border border-success/30 bg-background px-2 py-0.5 font-mono text-[11px]"
                      >
                        {taskId}
                      </span>
                    ),
                  )}
                </div>
              </>
            ) : effectiveReceipt.type === "transition_task" ? (
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge
                    variant="success"
                    size="sm"
                    className={WRAPPABLE_BADGE_CLASS}
                  >
                    {effectiveReceipt.status}
                  </Badge>
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    rev #{effectiveReceipt.statusRevision}
                  </span>
                </div>
                {projectId ? (
                  <Link
                    to="/dashboard/workspace/$workspaceId/project/$projectId/task/$taskId"
                    params={{
                      workspaceId,
                      projectId,
                      taskId: effectiveReceipt.taskId,
                    }}
                    className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                  >
                    <span>
                      {t("workspace:chat.proposal.receipt.openTask", {
                        defaultValue: "Open task",
                      })}
                    </span>
                    <ExternalLinkIcon aria-hidden="true" className="size-3" />
                  </Link>
                ) : null}
              </div>
            ) : effectiveReceipt.type === "update_workflow" ? (
              <div className="min-w-0 space-y-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  {effectiveReceipt.workflowVersion !== null ? (
                    <Badge
                      variant="success"
                      size="sm"
                      className={cn(WRAPPABLE_BADGE_CLASS, "font-mono")}
                      data-testid={`proposal-workflow-version-${proposal.proposalId}`}
                    >
                      {t("workspace:chat.proposal.receipt.workflowVersion", {
                        version: effectiveReceipt.workflowVersion,
                        defaultValue: `Workflow v${effectiveReceipt.workflowVersion}`,
                      })}
                    </Badge>
                  ) : null}
                  {effectiveReceipt.roleTemplateRevisions.map((rev) => (
                    <Badge
                      key={`${rev.role}-${rev.revisionId}`}
                      variant="outline"
                      size="sm"
                      className={cn(WRAPPABLE_BADGE_CLASS, "font-mono")}
                      data-testid={`proposal-role-revision-${rev.role}`}
                    >
                      {rev.role} v{rev.version}
                    </Badge>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px]">
                  <Link
                    to="/dashboard/settings/projects/$projectId/orbyt-workflow"
                    params={{ projectId: effectiveReceipt.projectId }}
                    data-testid={`proposal-workflow-settings-link-${proposal.proposalId}`}
                    className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                  >
                    <WorkflowIcon aria-hidden="true" className="size-3" />
                    <span>
                      {t(
                        "workspace:chat.proposal.receipt.openWorkflowSettings",
                        { defaultValue: "Open Orbyt Workflow settings" },
                      )}
                    </span>
                    <ExternalLinkIcon aria-hidden="true" className="size-3" />
                  </Link>
                </div>
              </div>
            ) : (
              <div className="min-w-0 space-y-1.5">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Badge
                      variant="success"
                      size="sm"
                      className={WRAPPABLE_BADGE_CLASS}
                      data-testid={`proposal-dispatch-queued-${proposal.proposalId}`}
                    >
                      {t("workspace:chat.proposal.receipt.queuedBadge", {
                        defaultValue: "Queued",
                      })}
                    </Badge>
                    <span className="min-w-0 break-words font-mono text-[11px] text-foreground">
                      {effectiveReceipt.runId}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px]">
                  {projectId ? (
                    <Link
                      to="/dashboard/workspace/$workspaceId/project/$projectId/task/$taskId"
                      params={{
                        workspaceId,
                        projectId,
                        taskId: effectiveReceipt.taskId,
                      }}
                      className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                    >
                      <span>
                        {t("workspace:chat.proposal.receipt.openTask", {
                          defaultValue: "Open task",
                        })}
                      </span>
                      <ExternalLinkIcon aria-hidden="true" className="size-3" />
                    </Link>
                  ) : null}
                  <Link
                    to="/dashboard/workspace/$workspaceId/runtimes"
                    params={{ workspaceId }}
                    className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                  >
                    <ServerIcon aria-hidden="true" className="size-3" />
                    <span>
                      {t("workspace:chat.proposal.receipt.openRuntimes", {
                        defaultValue: "View Runtimes",
                      })}
                    </span>
                  </Link>
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>

      {/* Pending Action Bar */}
      {effectiveStatus === "pending" ? (
        <div className="flex flex-wrap items-center justify-end gap-2 rounded-b-xl border-t border-border bg-muted/20 px-3 py-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            loading={cancelMutation.isPending}
            disabled={isBusy}
            onClick={handleCancel}
          >
            {t("workspace:chat.proposal.actions.cancel", {
              defaultValue: "Cancel",
            })}
          </Button>
          <Button
            type="button"
            size="xs"
            loading={confirmMutation.isPending}
            disabled={isBusy || isHydratingProposal || isColumnsLoading}
            onClick={handleConfirm}
          >
            {t("workspace:chat.proposal.actions.confirm", {
              defaultValue: "Confirm & apply",
            })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
