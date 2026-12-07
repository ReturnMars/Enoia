import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  BotIcon,
  ChevronRightIcon,
  ClipboardCheckIcon,
  ClockIcon,
  CpuIcon,
  FileCode2Icon,
  FileTextIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  GitPullRequestIcon,
  KeyRoundIcon,
  LockIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Settings2Icon,
  ShieldAlertIcon,
  SquareIcon,
  TerminalIcon,
  TestTube2Icon,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SectionHeader } from "@/components/task/sections/section-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getRunEvents } from "@/fetchers/runtime/get-run-events";
import {
  resolveProjectBindingErrorMessage,
  resolveRunExecutionErrorMessage,
} from "@/hooks/mutations/runtime/runtime-error";
import {
  hasUnreleasedRun,
  isActiveRunStatus,
  isReconcileRunStatus,
  mergeRunEvents,
  runDetailQueryKey,
  shouldStreamRun,
  taskRunsQueryKey,
  taskWorkflowStateQueryKey,
} from "@/hooks/queries/runtime/run-cache";
import { useGetProjectBinding } from "@/hooks/queries/runtime/use-get-project-binding";
import { useGetRunDetail } from "@/hooks/queries/runtime/use-get-run-detail";
import { useGetTaskAcceptance } from "@/hooks/queries/runtime/use-get-task-acceptance";
import { useGetTaskRuns } from "@/hooks/queries/runtime/use-get-task-runs";
import { useGetTaskWorkflowState } from "@/hooks/queries/runtime/use-get-task-workflow-state";
import { useRunStream } from "@/hooks/queries/runtime/use-run-stream";
import { useWorkspacePermission } from "@/hooks/use-workspace-permission";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import type {
  GetRunDetailResponse,
  TaskCandidate,
  TaskRun,
  TaskRunEvent,
} from "@/types/runtime";
import { CandidateReviewsSection } from "./candidate-reviews-section";
import { DispatchRunDialog } from "./dispatch-run-dialog";
import { CancelRunDialog, ReleaseRunLockDialog } from "./run-control-dialogs";
import { RunDeliveryCard } from "./run-delivery-card";
import { RunDiffTab } from "./run-diff-tab";
import {
  extractDiffSummary,
  extractTestSummary,
  extractUsageSummary,
  formatCompactNumber,
  formatRelativeTimestamp,
  shortSha,
} from "./run-event-utils";
import { RunLogsTab } from "./run-logs-tab";
import {
  RunRoleBadge,
  RunStatusBadge,
  RunStreamIndicator,
} from "./run-status-badge";
import { RunTestTab } from "./run-test-tab";
import { TaskAcceptanceConsole } from "./task-acceptance-console";

type TaskExecutionPanelProps = {
  workspaceId: string;
  projectId: string;
  taskId: string;
};

type PanelMode = "acceptance" | "runs";
type ExecutionTab = "logs" | "diff" | "test" | "delivery";

const NO_EVENTS: TaskRunEvent[] = [];
const NO_CANDIDATES: TaskCandidate[] = [];

const WAITING_ERROR_REASONS = new Set([
  "REVIEW_PARSE_FAILED",
  "QA_PARSE_FAILED",
  "QA_FAILED",
  "REVIEW_SESSION_NOT_ISOLATED",
  "REWORK_NO_NEW_CANDIDATE",
  "AUTO_REVIEW_P0_LIMIT_EXCEEDED",
  "AUTO_DISPATCH_FAILED",
  "REWORK_DISPATCH_FAILED",
]);

const WAITING_INFO_REASONS = new Set([
  "AUTO_REVIEW_PENDING",
  "AUTO_QA_PENDING",
  "AUTO_REWORK_PENDING",
  "HUMAN_REWORK_PENDING",
  "HUMAN_ACCEPTANCE_REQUIRED",
  "REVIEW_APPROVAL_REQUIRED",
]);

function getWaitingAlertVariant(reason: string): "error" | "warning" | "info" {
  if (WAITING_ERROR_REASONS.has(reason)) return "error";
  if (WAITING_INFO_REASONS.has(reason)) return "info";
  return "warning";
}

function shortSessionId(sessionId: string | null | undefined): string | null {
  if (!sessionId) return null;
  const trimmed = sessionId.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 14) return trimmed;
  return `${trimmed.slice(0, 12)}…`;
}

function withOccurrenceKeys<T>(
  items: readonly T[],
  getBaseKey: (item: T) => string,
): Array<{ key: string; item: T }> {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const base = getBaseKey(item);
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    return { key: seen === 1 ? base : `${base}#${seen}`, item };
  });
}

function formatRunSelectorLabel(run: TaskRun): string {
  const shortId = run.runId.slice(0, 8);
  return `#${shortId} · ${run.role} · f${run.fence}`;
}

export function TaskExecutionPanel({
  workspaceId,
  projectId,
  taskId,
}: TaskExecutionPanelProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { canUpdateTasks } = useWorkspacePermission();
  const canDispatch = canUpdateTasks();

  const taskScopeKey = `${workspaceId}:${projectId}:${taskId}`;

  const [isOpen, setIsOpen] = useState(true);
  const [panelMode, setPanelMode] = useState<PanelMode>("runs");
  const [selectedRunId, setSelectedRunId] = useState<string | undefined>(
    undefined,
  );
  const [pinnedHistoricalRunId, setPinnedHistoricalRunId] = useState<
    string | undefined
  >(undefined);
  const [activeTab, setActiveTab] = useState<ExecutionTab>("logs");
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [isLoadingMoreEvents, setIsLoadingMoreEvents] = useState(false);

  const userSelectedModeRef = useRef(false);
  const autoSelectedTaskKeyRef = useRef<string | null>(null);
  const syncedTimelineRunIdsRef = useRef<Set<string>>(new Set());

  const bindingQuery = useGetProjectBinding(workspaceId, projectId);
  const runsQuery = useGetTaskRuns(workspaceId, taskId);
  const workflowStateQuery = useGetTaskWorkflowState(workspaceId, taskId);
  const acceptanceQuery = useGetTaskAcceptance(workspaceId, taskId);

  const binding = bindingQuery.data?.binding ?? null;
  const runs = runsQuery.runs;
  const workflowState = workflowStateQuery.data?.workflowState ?? null;
  const currentCandidate = workflowStateQuery.data?.currentCandidate ?? null;
  const candidates = workflowStateQuery.data?.candidates ?? NO_CANDIDATES;
  const reviews = workflowStateQuery.data?.reviews ?? [];
  const acceptanceData = acceptanceQuery.data ?? null;

  const handoffByCandidateId = useMemo(
    () =>
      new Map(
        candidates.map((candidate) => [
          candidate.candidateId,
          candidate.handoffSummary,
        ]),
      ),
    [candidates],
  );

  useEffect(() => {
    setSelectedRunId(undefined);
    setPinnedHistoricalRunId(undefined);
    setActiveTab("logs");
    setPanelMode("runs");
    userSelectedModeRef.current = false;
    autoSelectedTaskKeyRef.current = null;
    syncedTimelineRunIdsRef.current.clear();
  }, [taskScopeKey]);

  // Auto-select Delivery & Acceptance once per task when review/acceptance or decisions exist
  useEffect(() => {
    if (!acceptanceData || userSelectedModeRef.current) return;
    if (autoSelectedTaskKeyRef.current === taskScopeKey) return;
    autoSelectedTaskKeyRef.current = taskScopeKey;
    const shouldAutoOpenAcceptance =
      (acceptanceData.currentCandidate !== null &&
        (acceptanceData.task.stage === "human_acceptance" ||
          acceptanceData.task.stage === "in_review")) ||
      acceptanceData.decisions.length > 0;
    if (shouldAutoOpenAcceptance) {
      setPanelMode("acceptance");
    }
  }, [acceptanceData, taskScopeKey]);

  // Sync background auto-dispatched runs discovered via acceptance polling
  useEffect(() => {
    if (!acceptanceData || !runsQuery.isSuccess || runsQuery.isFetching) return;
    if (runsQuery.hasNextPage) return;
    const knownRunIds = new Set(runs.map((run) => run.runId));
    const newlyDiscovered: string[] = [];
    for (const entry of acceptanceData.timeline) {
      if (entry.kind !== "run") continue;
      if (
        !knownRunIds.has(entry.run.runId) &&
        !syncedTimelineRunIdsRef.current.has(entry.run.runId)
      ) {
        newlyDiscovered.push(entry.run.runId);
      }
    }
    if (newlyDiscovered.length > 0) {
      for (const runId of newlyDiscovered) {
        syncedTimelineRunIdsRef.current.add(runId);
      }
      void queryClient.invalidateQueries({
        queryKey: taskRunsQueryKey(workspaceId, taskId),
      });
      void queryClient.invalidateQueries({
        queryKey: taskWorkflowStateQueryKey(workspaceId, taskId),
      });
    }
  }, [
    acceptanceData,
    queryClient,
    runs,
    runsQuery.hasNextPage,
    runsQuery.isFetching,
    runsQuery.isSuccess,
    taskId,
    workspaceId,
  ]);

  useEffect(() => {
    if (pinnedHistoricalRunId && selectedRunId === pinnedHistoricalRunId) {
      if (runs.some((run) => run.runId === pinnedHistoricalRunId)) {
        setPinnedHistoricalRunId(undefined);
      }
      return;
    }
    if (runs.length === 0) {
      setSelectedRunId(undefined);
      return;
    }
    const stillExists =
      selectedRunId !== undefined &&
      runs.some((run) => run.runId === selectedRunId);
    if (!stillExists) {
      setSelectedRunId(runs[0]?.runId);
    }
  }, [pinnedHistoricalRunId, runs, selectedRunId]);

  const effectiveRunId = selectedRunId ?? runs[0]?.runId;
  const isHistoricalPinnedRun = Boolean(
    pinnedHistoricalRunId &&
    effectiveRunId === pinnedHistoricalRunId &&
    !runs.some((run) => run.runId === pinnedHistoricalRunId),
  );
  const detailQuery = useGetRunDetail(workspaceId, effectiveRunId);

  const activeRun =
    detailQuery.data?.run ??
    runs.find((run) => run.runId === effectiveRunId) ??
    null;
  const activeDelivery =
    detailQuery.data?.delivery ?? activeRun?.delivery ?? null;
  const events = detailQuery.data?.events ?? NO_EVENTS;

  const needsLiveStream = shouldStreamRun(activeRun, activeDelivery);

  const stream = useRunStream({
    workspaceId,
    projectId,
    taskId,
    runId: effectiveRunId,
    initialAfterSeq: events.at(-1)?.seq ?? 0,
    enabled:
      Boolean(effectiveRunId) && detailQuery.isSuccess && needsLiveStream,
  });

  const unreleasedRunPresent = useMemo(() => hasUnreleasedRun(runs), [runs]);

  const diffSummary = useMemo(
    () => extractDiffSummary(activeRun, events),
    [activeRun, events],
  );
  const testSummary = useMemo(
    () => extractTestSummary(activeRun, events),
    [activeRun, events],
  );
  const usageSummary = useMemo(
    () => extractUsageSummary(activeRun, events),
    [activeRun, events],
  );

  const branchName =
    activeDelivery?.headBranch ??
    activeRun?.resultSummary?.branchName ??
    diffSummary?.branchName ??
    null;
  const headCommit =
    activeDelivery?.headCommit ??
    activeRun?.resultSummary?.headCommit ??
    diffSummary?.headCommit ??
    null;
  const resolvedAgent =
    activeRun?.resolvedAgent ?? activeRun?.snapshot.agent ?? null;
  const effectiveAcpSessionId =
    activeRun?.acpSessionId ?? activeRun?.resultSummary?.acpSessionId ?? null;
  const candidateCommit = activeRun?.snapshot.candidateCommit ?? null;
  const isRunHeterogeneousFallback = Boolean(
    activeRun?.heterogeneousFallback ||
    activeRun?.snapshot.heterogeneousFallback,
  );

  const showWorkflowStrip =
    workflowState !== null &&
    (workflowState.updatedAt !== null ||
      workflowState.autoReviewRejectCount > 0 ||
      workflowState.humanRejectCount > 0 ||
      workflowState.circuitBreakerTripped ||
      workflowState.waitingReason !== null ||
      workflowState.pendingReworkContext !== null ||
      currentCandidate !== null ||
      reviews.length > 0);

  const showWaitingBanner =
    Boolean(workflowState?.waitingReason) &&
    !(
      workflowState?.circuitBreakerTripped &&
      workflowState.waitingReason === workflowState.circuitBreakerReason
    );

  const isBindingUnconfigured =
    !bindingQuery.isLoading && !bindingQuery.isError && binding === null;

  const hasBackgroundQueryError =
    bindingQuery.isError || runsQuery.isError || workflowStateQuery.isError;
  const backgroundQueryErrorMessage = bindingQuery.isError
    ? resolveProjectBindingErrorMessage(
        bindingQuery.error,
        "tasks:execution.errors.bindingLoadFailed",
        "Failed to load Runtime binding for this project.",
        t,
      )
    : runsQuery.isError
      ? resolveRunExecutionErrorMessage(
          runsQuery.error,
          "tasks:execution.errors.runsLoadFailed",
          "Failed to load execution runs for this task.",
          t,
        )
      : workflowStateQuery.isError
        ? resolveRunExecutionErrorMessage(
            workflowStateQuery.error,
            "tasks:execution.workflow.loadFailed",
            "Failed to load workflow state for this task.",
            t,
          )
        : undefined;

  const dispatchDisabled =
    !canDispatch ||
    bindingQuery.isLoading ||
    bindingQuery.isError ||
    runsQuery.isLoading ||
    runsQuery.isError ||
    workflowStateQuery.isError ||
    isBindingUnconfigured ||
    unreleasedRunPresent;

  const showStreamIndicator =
    needsLiveStream ||
    stream.status === "live" ||
    stream.status === "connecting" ||
    stream.status === "reconnecting" ||
    stream.status === "error";

  const showModeSwitcher =
    binding !== null ||
    Boolean(
      acceptanceData &&
      (acceptanceData.currentCandidate !== null ||
        acceptanceData.candidates.length > 0 ||
        acceptanceData.decisions.length > 0 ||
        acceptanceData.timeline.length > 0),
    );

  const handleInspectRun = (runId: string) => {
    userSelectedModeRef.current = true;
    setPanelMode("runs");
    const inLoadedRuns = runs.some((run) => run.runId === runId);
    setPinnedHistoricalRunId(inLoadedRuns ? undefined : runId);
    setSelectedRunId(runId);
    setActiveTab("logs");
  };

  const renderModeContainer = (runsContent: ReactNode) => {
    if (!showModeSwitcher) {
      return runsContent;
    }

    return (
      <Tabs
        value={panelMode}
        onValueChange={(value) => {
          const nextMode = value as PanelMode;
          userSelectedModeRef.current = true;
          setPanelMode(nextMode);
          if (nextMode === "acceptance") {
            void acceptanceQuery.refetch();
          }
        }}
        className="gap-3"
      >
        <div className="overflow-x-auto">
          <TabsList
            data-testid="execution-panel-mode-tabs"
            aria-label={t("tasks:execution.modeTabsLabel", {
              defaultValue: "Execution and acceptance views",
            })}
            className="w-full justify-start sm:w-fit"
          >
            <TabsTrigger
              value="acceptance"
              data-testid="panel-mode-acceptance"
              className="grow-0 text-xs"
            >
              <ClipboardCheckIcon aria-hidden="true" className="size-3.5" />
              <span>
                {t("tasks:execution.modes.acceptance", {
                  defaultValue: "Delivery & Acceptance",
                })}
              </span>
              {acceptanceData?.permissions.canApprove ? (
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-success"
                />
              ) : acceptanceData && acceptanceData.candidates.length > 0 ? (
                <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                  ({acceptanceData.candidates.length})
                </span>
              ) : null}
            </TabsTrigger>
            <TabsTrigger
              value="runs"
              data-testid="panel-mode-runs"
              className="grow-0 text-xs"
            >
              <TerminalIcon aria-hidden="true" className="size-3.5" />
              <span>
                {t("tasks:execution.modes.runs", {
                  defaultValue: "Runs & Live Logs",
                })}
              </span>
              {runs.length > 0 ? (
                <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                  ({runs.length}
                  {runsQuery.hasNextPage ? "+" : ""})
                </span>
              ) : null}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="acceptance" className="space-y-3">
          <TaskAcceptanceConsole
            key={taskScopeKey}
            workspaceId={workspaceId}
            projectId={projectId}
            taskId={taskId}
            acceptanceQuery={acceptanceQuery}
            handoffByCandidateId={handoffByCandidateId}
            canDispatch={canDispatch && !dispatchDisabled}
            onInspectRun={handleInspectRun}
            onOpenDispatch={() => setDispatchOpen(true)}
          />
        </TabsContent>

        <TabsContent value="runs" className="space-y-3">
          {runsContent}
        </TabsContent>
      </Tabs>
    );
  };

  const handleLoadMoreEvents = async () => {
    if (!effectiveRunId || isLoadingMoreEvents) return;
    const afterSeq = events.at(-1)?.seq ?? 0;
    setIsLoadingMoreEvents(true);
    try {
      const page = await getRunEvents(workspaceId, effectiveRunId, {
        afterSeq,
        limit: 100,
      });
      queryClient.setQueryData<GetRunDetailResponse>(
        runDetailQueryKey(workspaceId, effectiveRunId),
        (prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            events: mergeRunEvents(prev.events, page.events),
            run: {
              ...prev.run,
              lastAckedSeq: Math.max(prev.run.lastAckedSeq, page.lastAckedSeq),
            },
          };
        },
      );
    } catch (error) {
      toast.error(
        resolveRunExecutionErrorMessage(
          error,
          "tasks:execution.toasts.loadEventsFailed",
          "Could not load more execution events.",
          t,
        ),
      );
    } finally {
      setIsLoadingMoreEvents(false);
    }
  };

  return (
    <>
      <Collapsible open={isOpen} onOpenChange={setIsOpen}>
        <section
          className="@container/exec flex min-w-0 flex-col gap-2.5"
          data-testid="task-execution-panel"
        >
          <SectionHeader
            title={
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  data-task-action="orbyt-execution"
                  className="flex items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <CpuIcon
                    aria-hidden="true"
                    className="size-3.5 text-muted-foreground"
                  />
                  <span>
                    {t("tasks:execution.title", {
                      defaultValue: "Orbyt Execution & Delivery",
                    })}
                  </span>
                  {!isOpen ? (
                    <ChevronRightIcon
                      aria-hidden="true"
                      className="size-3 text-muted-foreground"
                    />
                  ) : null}
                </button>
              </CollapsibleTrigger>
            }
            meta={
              runs.length > 0 ? (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {runs.length}
                  {runsQuery.hasNextPage ? "+" : ""}
                </span>
              ) : null
            }
            action={
              canDispatch ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={dispatchDisabled}
                  onClick={() => setDispatchOpen(true)}
                >
                  <PlayIcon aria-hidden="true" className="size-3" />
                  <span>
                    {t("tasks:execution.actions.dispatch", {
                      defaultValue: "Dispatch to Runtime",
                    })}
                  </span>
                </Button>
              ) : null
            }
          />

          <CollapsibleContent className="space-y-3">
            {bindingQuery.isError ? (
              <Alert variant="error" data-testid="project-binding-load-error">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertTitle className="text-xs">
                  {t("tasks:execution.errors.bindingLoadTitle", {
                    defaultValue: "Could not load project Runtime binding",
                  })}
                </AlertTitle>
                <AlertDescription className="text-xs">
                  <span className="text-destructive-foreground">
                    {resolveProjectBindingErrorMessage(
                      bindingQuery.error,
                      "tasks:execution.errors.bindingLoadFailed",
                      "Failed to load Runtime binding for this project.",
                      t,
                    )}
                  </span>
                  <div className="pt-1">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={bindingQuery.isFetching}
                      onClick={() => void bindingQuery.refetch()}
                    >
                      <RefreshCwIcon
                        aria-hidden="true"
                        className={cn(
                          "size-3",
                          bindingQuery.isFetching && "animate-spin",
                        )}
                      />
                      {t("tasks:execution.actions.retryLoad", {
                        defaultValue: "Retry",
                      })}
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : isBindingUnconfigured ? (
              <div
                data-testid="project-binding-setup-banner"
                className="flex flex-col gap-2.5 rounded-xl border border-border bg-muted/30 p-3.5 @lg/exec:flex-row @lg/exec:items-center @lg/exec:justify-between"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <Settings2Icon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span>
                      {t("tasks:execution.unboundBanner.title", {
                        defaultValue:
                          "Project Runtime binding is not configured",
                      })}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t("tasks:execution.unboundBanner.description", {
                      defaultValue:
                        "Bind a logical repository ID, workflow columns, and optional GitHub credentials before dispatching runs.",
                    })}
                  </p>
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  className="w-fit shrink-0"
                  render={
                    <Link
                      to="/dashboard/settings/projects/$projectId/runtime"
                      params={{ projectId }}
                    />
                  }
                >
                  {t("tasks:execution.unboundBanner.cta", {
                    defaultValue: "Configure Runtime",
                  })}
                </Button>
              </div>
            ) : null}

            {unreleasedRunPresent ? (
              <div
                data-testid="unreleased-run-lock-notice"
                className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
              >
                <LockIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <span>
                  {t("tasks:execution.lockNotice", {
                    defaultValue:
                      "An unreleased run currently holds this task's execution lock. Wait for completion or release it before dispatching a new run.",
                  })}
                </span>
              </div>
            ) : null}

            {/* Primary Two-Mode View Header: Delivery & Acceptance vs Runs & Live Logs */}
            {renderModeContainer(
              <>
                {/* Workflow state load error */}
                {workflowStateQuery.isError ? (
                  <Alert
                    variant="error"
                    data-testid="workflow-state-load-error"
                  >
                    <AlertTriangleIcon aria-hidden="true" />
                    <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-destructive-foreground">
                        {resolveRunExecutionErrorMessage(
                          workflowStateQuery.error,
                          "tasks:execution.workflow.loadFailed",
                          "Failed to load workflow state for this task.",
                          t,
                        )}
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={workflowStateQuery.isFetching}
                        onClick={() => void workflowStateQuery.refetch()}
                      >
                        <RefreshCwIcon
                          aria-hidden="true"
                          className={cn(
                            "size-3",
                            workflowStateQuery.isFetching && "animate-spin",
                          )}
                        />
                        {t("tasks:execution.actions.retryLoad", {
                          defaultValue: "Retry",
                        })}
                      </Button>
                    </AlertDescription>
                  </Alert>
                ) : null}

                {/* Workflow Routing Counters & Candidate Strip */}
                {showWorkflowStrip && workflowState ? (
                  <div
                    data-testid="workflow-routing-strip"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={
                          workflowState.circuitBreakerTripped
                            ? "error"
                            : workflowState.autoReviewRejectCount > 0
                              ? "warning"
                              : "secondary"
                        }
                        size="sm"
                        data-testid="workflow-auto-reject-count"
                        className="tabular-nums"
                      >
                        {t("tasks:execution.workflow.autoRejectCount", {
                          count: workflowState.autoReviewRejectCount,
                          defaultValue: `Auto-review P0 rejections: ${workflowState.autoReviewRejectCount}`,
                        })}
                      </Badge>
                      <Badge
                        variant={
                          workflowState.humanRejectCount > 0
                            ? "info"
                            : "outline"
                        }
                        size="sm"
                        data-testid="workflow-human-reject-count"
                        className="tabular-nums"
                      >
                        {t("tasks:execution.workflow.humanRejectCount", {
                          count: workflowState.humanRejectCount,
                          defaultValue: `Human rejections: ${workflowState.humanRejectCount}`,
                        })}
                      </Badge>
                    </div>

                    {currentCandidate ? (
                      <div
                        data-testid="workflow-current-candidate-badge"
                        className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground"
                      >
                        <GitCommitHorizontalIcon
                          aria-hidden="true"
                          className="size-3.5 shrink-0"
                        />
                        <span
                          title={currentCandidate.headCommit}
                          className="font-mono text-foreground"
                        >
                          {shortSha(currentCandidate.headCommit)}
                        </span>
                        <Badge variant="outline" size="sm">
                          {t(
                            `tasks:execution.candidateStatus.${currentCandidate.status}`,
                            {
                              defaultValue: currentCandidate.status.replace(
                                /_/g,
                                " ",
                              ),
                            },
                          )}
                        </Badge>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Prominent Destructive Circuit Breaker Alert (distinct from reconcile_required lock) */}
                {workflowState?.circuitBreakerTripped ? (
                  <Alert
                    variant="error"
                    data-testid="workflow-circuit-breaker-alert"
                  >
                    <ShieldAlertIcon aria-hidden="true" />
                    <AlertTitle className="flex flex-wrap items-center gap-2 text-xs">
                      <span>
                        {t("tasks:execution.workflow.circuitBreakerTitle", {
                          defaultValue:
                            "Automatic review circuit breaker tripped",
                        })}
                      </span>
                      {workflowState.circuitBreakerReason ? (
                        <code className="rounded bg-destructive/15 px-1.5 py-0.5 font-mono text-[10px] text-destructive-foreground">
                          {workflowState.circuitBreakerReason}
                        </code>
                      ) : null}
                    </AlertTitle>
                    <AlertDescription className="text-xs">
                      <span className="text-destructive-foreground">
                        {workflowState.circuitBreakerReason
                          ? t(
                              `tasks:execution.workflow.waitingReasons.${workflowState.circuitBreakerReason}`,
                              {
                                defaultValue:
                                  workflowState.circuitBreakerReason,
                              },
                            )
                          : t(
                              "tasks:execution.workflow.circuitBreakerFallback",
                              {
                                defaultValue:
                                  "Automatic P0 review rejection threshold was exceeded.",
                              },
                            )}
                      </span>
                      <span className="text-muted-foreground">
                        {t(
                          "tasks:execution.workflow.circuitBreakerDistinction",
                          {
                            defaultValue:
                              "Automatic rework routing is paused pending manual intervention. This automatic review P0 circuit breaker is separate from crash/disconnection reconcile locks.",
                          },
                        )}
                      </span>
                    </AlertDescription>
                  </Alert>
                ) : null}

                {/* Informative Waiting Status Banner */}
                {showWaitingBanner && workflowState?.waitingReason ? (
                  <Alert
                    variant={getWaitingAlertVariant(
                      workflowState.waitingReason,
                    )}
                    data-testid="workflow-waiting-banner"
                    data-waiting-reason={workflowState.waitingReason}
                  >
                    <ClockIcon aria-hidden="true" />
                    <AlertTitle className="flex flex-wrap items-center gap-2 text-xs">
                      <span>
                        {t("tasks:execution.workflow.waitingTitle", {
                          defaultValue: "Workflow status",
                        })}
                      </span>
                      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                        {workflowState.waitingReason}
                      </code>
                    </AlertTitle>
                    <AlertDescription className="text-xs">
                      {t(
                        `tasks:execution.workflow.waitingReasons.${workflowState.waitingReason}`,
                        {
                          defaultValue: workflowState.waitingReason,
                        },
                      )}
                    </AlertDescription>
                  </Alert>
                ) : null}

                {/* Compact Pending Rework Context Card */}
                {workflowState?.pendingReworkContext ? (
                  <section
                    data-testid="workflow-pending-rework-card"
                    data-rework-source={
                      workflowState.pendingReworkContext.source ?? "auto_review"
                    }
                    className="space-y-2 rounded-xl border border-warning/35 bg-warning/5 p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-semibold text-warning-foreground">
                        <RotateCcwIcon
                          aria-hidden="true"
                          className="size-3.5 shrink-0"
                        />
                        <h3>
                          {workflowState.pendingReworkContext.source ===
                          "human_rejection"
                            ? t("tasks:execution.workflow.humanReworkTitle", {
                                defaultValue: "Human rejection rework context",
                              })
                            : t("tasks:execution.workflow.pendingReworkTitle", {
                                defaultValue: "Pending rework context",
                              })}
                        </h3>
                      </div>
                      {workflowState.pendingReworkContext.source ===
                      "human_rejection" ? (
                        <Badge
                          variant="error"
                          size="sm"
                          data-testid="pending-rework-source-badge"
                        >
                          {t(
                            "tasks:execution.acceptance.reworkSource.humanRejection",
                            {
                              defaultValue: "Human rejection",
                            },
                          )}
                        </Badge>
                      ) : (
                        <Badge
                          variant="error"
                          size="sm"
                          className="tabular-nums"
                        >
                          {t("tasks:execution.workflow.pendingReworkP0Count", {
                            count: workflowState.pendingReworkContext.p0.length,
                            defaultValue: `${workflowState.pendingReworkContext.p0.length} P0 item(s)`,
                          })}
                        </Badge>
                      )}
                    </div>
                    <p className="leading-relaxed whitespace-pre-wrap break-words text-foreground">
                      {workflowState.pendingReworkContext.reason ??
                        workflowState.pendingReworkContext.summary}
                    </p>
                    {workflowState.pendingReworkContext.p0.length > 0 ? (
                      <ul className="space-y-1.5">
                        {withOccurrenceKeys(
                          workflowState.pendingReworkContext.p0,
                          (item) =>
                            `${item.location}:${item.scenario}:${item.impact}:${item.evidence}`,
                        ).map(({ key, item }) => (
                          <li
                            key={key}
                            className="space-y-0.5 rounded-md border border-warning/25 bg-background/85 px-2.5 py-1.5"
                          >
                            <p className="font-mono text-[11px] font-semibold break-all text-foreground">
                              {item.location}
                            </p>
                            <p className="break-words text-foreground">
                              {item.scenario}
                            </p>
                            <p className="break-words text-muted-foreground">
                              {item.impact}
                            </p>
                            {item.evidence ? (
                              <p
                                data-testid="pending-rework-p0-evidence"
                                className="break-words text-muted-foreground"
                              >
                                <span className="font-medium">
                                  {t("tasks:execution.reviews.fieldEvidence", {
                                    defaultValue: "Evidence:",
                                  })}{" "}
                                </span>
                                <span className="font-mono text-[11px] text-foreground/90">
                                  {item.evidence}
                                </span>
                              </p>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </section>
                ) : null}

                {runsQuery.isError && runs.length === 0 ? (
                  <Alert variant="error" data-testid="task-runs-load-error">
                    <AlertTriangleIcon aria-hidden="true" />
                    <AlertTitle className="text-xs">
                      {t("tasks:execution.errors.runsLoadTitle", {
                        defaultValue: "Could not load execution runs",
                      })}
                    </AlertTitle>
                    <AlertDescription className="text-xs">
                      <span className="text-destructive-foreground">
                        {resolveRunExecutionErrorMessage(
                          runsQuery.error,
                          "tasks:execution.errors.runsLoadFailed",
                          "Failed to load execution runs for this task.",
                          t,
                        )}
                      </span>
                      <div className="pt-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={runsQuery.isFetching}
                          onClick={() => void runsQuery.refetch()}
                        >
                          <RefreshCwIcon
                            aria-hidden="true"
                            className={cn(
                              "size-3",
                              runsQuery.isFetching && "animate-spin",
                            )}
                          />
                          {t("tasks:execution.actions.retryLoad", {
                            defaultValue: "Retry",
                          })}
                        </Button>
                      </div>
                    </AlertDescription>
                  </Alert>
                ) : runsQuery.isLoading ||
                  (isHistoricalPinnedRun &&
                    detailQuery.isLoading &&
                    !activeRun) ? (
                  <div className="rounded-xl border border-border bg-muted/20 px-3.5 py-4 text-xs text-muted-foreground">
                    {t("common:empty.loading", { defaultValue: "Loading…" })}
                  </div>
                ) : isHistoricalPinnedRun &&
                  detailQuery.isError &&
                  !activeRun ? (
                  <Alert variant="error" data-testid="run-detail-load-error">
                    <AlertTriangleIcon aria-hidden="true" />
                    <AlertDescription className="flex flex-col gap-2 text-xs">
                      <span className="text-destructive-foreground">
                        {resolveRunExecutionErrorMessage(
                          detailQuery.error,
                          "tasks:execution.errors.runDetailLoadFailed",
                          "Could not load details and events for this run.",
                          t,
                        )}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={detailQuery.isFetching}
                          onClick={() => void detailQuery.refetch()}
                        >
                          <RefreshCwIcon
                            aria-hidden="true"
                            className={cn(
                              "size-3",
                              detailQuery.isFetching && "animate-spin",
                            )}
                          />
                          {t("tasks:execution.actions.retryLoad", {
                            defaultValue: "Retry",
                          })}
                        </Button>
                        {runs.length > 0 ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            onClick={() => {
                              setPinnedHistoricalRunId(undefined);
                              setSelectedRunId(runs[0]?.runId);
                            }}
                          >
                            {t("tasks:execution.actions.backToLatestRun", {
                              defaultValue: "Back to latest run",
                            })}
                          </Button>
                        ) : null}
                      </div>
                    </AlertDescription>
                  </Alert>
                ) : activeRun ? (
                  <div className="space-y-3 rounded-xl border border-border bg-card p-3.5">
                    {/* Run Selector & Overview Header */}
                    <div className="flex flex-col gap-2.5 border-b border-border pb-3 @lg/exec:flex-row @lg/exec:items-center @lg/exec:justify-between">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <Select
                          value={activeRun.runId}
                          onValueChange={(value) => {
                            if (value) {
                              if (value !== pinnedHistoricalRunId) {
                                setPinnedHistoricalRunId(undefined);
                              }
                              setSelectedRunId(value);
                            }
                          }}
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label={t("tasks:execution.selectRunLabel", {
                              defaultValue: "Select execution run",
                            })}
                            className="w-auto min-w-40 max-w-full font-mono text-xs"
                          >
                            <SelectValue>
                              {formatRunSelectorLabel(activeRun)}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {isHistoricalPinnedRun ? (
                              <>
                                <SelectItem
                                  key={activeRun.runId}
                                  value={activeRun.runId}
                                  data-testid="historical-run-select-item"
                                >
                                  <span className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
                                    <span>
                                      {formatRunSelectorLabel(activeRun)} ·{" "}
                                      {t(
                                        `tasks:execution.status.${activeRun.status}`,
                                        {
                                          defaultValue: activeRun.status,
                                        },
                                      )}
                                      {resolvedAgent
                                        ? ` · ${resolvedAgent}`
                                        : ""}
                                    </span>
                                    <Badge variant="outline" size="sm">
                                      {t("tasks:execution.historicalRunBadge", {
                                        defaultValue: "Historical",
                                      })}
                                    </Badge>
                                  </span>
                                </SelectItem>
                                {runs.length > 0 ? <SelectSeparator /> : null}
                              </>
                            ) : null}
                            {runs.map((runItem) => {
                              const itemAgent =
                                runItem.resolvedAgent ?? runItem.snapshot.agent;
                              const itemFallback = Boolean(
                                runItem.heterogeneousFallback ||
                                runItem.snapshot.heterogeneousFallback,
                              );
                              return (
                                <SelectItem
                                  key={runItem.runId}
                                  value={runItem.runId}
                                >
                                  <span className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
                                    <span>
                                      {formatRunSelectorLabel(runItem)} ·{" "}
                                      {t(
                                        `tasks:execution.status.${runItem.status}`,
                                        {
                                          defaultValue: runItem.status,
                                        },
                                      )}
                                      {itemAgent ? ` · ${itemAgent}` : ""}
                                    </span>
                                    {itemFallback ? (
                                      <Badge variant="warning" size="sm">
                                        {t(
                                          "tasks:execution.reviews.sameAgentFallbackBadge",
                                          {
                                            defaultValue: "Same-Agent Fallback",
                                          },
                                        )}
                                      </Badge>
                                    ) : null}
                                  </span>
                                </SelectItem>
                              );
                            })}
                            {runsQuery.hasNextPage ? (
                              <>
                                <SelectSeparator />
                                <div className="space-y-1 p-1">
                                  {runsQuery.isFetchNextPageError ? (
                                    <p
                                      role="alert"
                                      data-testid="load-more-runs-dropdown-error"
                                      className="px-2 py-0.5 text-[11px] text-destructive-foreground"
                                    >
                                      {t(
                                        "tasks:execution.errors.loadMoreRunsFailed",
                                        {
                                          defaultValue:
                                            "Failed to load older runs. Try again.",
                                        },
                                      )}
                                    </p>
                                  ) : null}
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost"
                                    data-testid="load-more-runs-button"
                                    className="w-full justify-center text-xs"
                                    disabled={runsQuery.isFetchingNextPage}
                                    onPointerDown={(event) => {
                                      event.stopPropagation();
                                    }}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      void runsQuery.fetchNextPage();
                                    }}
                                  >
                                    <RefreshCwIcon
                                      aria-hidden="true"
                                      className={cn(
                                        "size-3",
                                        runsQuery.isFetchingNextPage &&
                                          "animate-spin",
                                      )}
                                    />
                                    {runsQuery.isFetchNextPageError
                                      ? t(
                                          "tasks:execution.actions.retryLoadMoreRuns",
                                          {
                                            defaultValue:
                                              "Retry loading older runs",
                                          },
                                        )
                                      : t(
                                          "tasks:execution.actions.loadMoreRuns",
                                          {
                                            defaultValue: "Load older runs",
                                          },
                                        )}
                                  </Button>
                                </div>
                              </>
                            ) : null}
                          </SelectContent>
                        </Select>

                        <RunStatusBadge status={activeRun.status} />
                        <RunRoleBadge role={activeRun.role} />
                        {isHistoricalPinnedRun ? (
                          <Badge
                            variant="outline"
                            size="sm"
                            data-testid="pinned-historical-run-badge"
                          >
                            {t("tasks:execution.historicalRunBadge", {
                              defaultValue: "Historical",
                            })}
                          </Badge>
                        ) : null}
                        {isRunHeterogeneousFallback ? (
                          <Badge
                            variant="warning"
                            size="sm"
                            data-testid="run-heterogeneous-fallback-badge"
                          >
                            <AlertTriangleIcon aria-hidden="true" />
                            {t(
                              "tasks:execution.reviews.sameAgentFallbackBadge",
                              {
                                defaultValue: "Same-Agent Fallback",
                              },
                            )}
                          </Badge>
                        ) : null}
                        {showStreamIndicator ? (
                          <RunStreamIndicator status={stream.status} />
                        ) : null}
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        {isActiveRunStatus(activeRun.status) && canDispatch ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="destructive-outline"
                            onClick={() => setCancelOpen(true)}
                          >
                            <SquareIcon aria-hidden="true" className="size-3" />
                            <span>
                              {t("tasks:execution.actions.cancelRun", {
                                defaultValue: "Cancel run",
                              })}
                            </span>
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    {/* Inline pagination / background refresh error while preserving loaded runs */}
                    {runsQuery.isFetchNextPageError ? (
                      <Alert variant="error" data-testid="load-more-runs-error">
                        <AlertTriangleIcon aria-hidden="true" />
                        <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="text-destructive-foreground">
                            {t("tasks:execution.errors.loadMoreRunsFailed", {
                              defaultValue:
                                "Failed to load older runs. Try again.",
                            })}
                          </span>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={runsQuery.isFetchingNextPage}
                            onClick={() => void runsQuery.fetchNextPage()}
                          >
                            <RefreshCwIcon
                              aria-hidden="true"
                              className={cn(
                                "size-3",
                                runsQuery.isFetchingNextPage && "animate-spin",
                              )}
                            />
                            {t("tasks:execution.actions.retryLoadMoreRuns", {
                              defaultValue: "Retry loading older runs",
                            })}
                          </Button>
                        </AlertDescription>
                      </Alert>
                    ) : runsQuery.isError ? (
                      <Alert
                        variant="error"
                        data-testid="task-runs-refresh-error"
                      >
                        <AlertTriangleIcon aria-hidden="true" />
                        <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="text-destructive-foreground">
                            {resolveRunExecutionErrorMessage(
                              runsQuery.error,
                              "tasks:execution.errors.runsLoadFailed",
                              "Failed to load execution runs for this task.",
                              t,
                            )}
                          </span>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={runsQuery.isFetching}
                            onClick={() => void runsQuery.refetch()}
                          >
                            <RefreshCwIcon
                              aria-hidden="true"
                              className={cn(
                                "size-3",
                                runsQuery.isFetching && "animate-spin",
                              )}
                            />
                            {t("tasks:execution.actions.retryLoad", {
                              defaultValue: "Retry",
                            })}
                          </Button>
                        </AlertDescription>
                      </Alert>
                    ) : null}

                    {/* Run detail fetch error (when no cached detail exists) */}
                    {detailQuery.isError && !detailQuery.data ? (
                      <Alert
                        variant="error"
                        data-testid="run-detail-load-error"
                      >
                        <AlertTriangleIcon aria-hidden="true" />
                        <AlertDescription className="text-xs">
                          <span className="text-destructive-foreground">
                            {resolveRunExecutionErrorMessage(
                              detailQuery.error,
                              "tasks:execution.errors.runDetailLoadFailed",
                              "Could not load details and events for this run.",
                              t,
                            )}
                          </span>
                          <div className="pt-1">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={detailQuery.isFetching}
                              onClick={() => void detailQuery.refetch()}
                            >
                              <RefreshCwIcon
                                aria-hidden="true"
                                className={cn(
                                  "size-3",
                                  detailQuery.isFetching && "animate-spin",
                                )}
                              />
                              {t("tasks:execution.actions.retryLoad", {
                                defaultValue: "Retry",
                              })}
                            </Button>
                          </div>
                        </AlertDescription>
                      </Alert>
                    ) : null}

                    {/* Reconcile / Interrupted Warning Banner */}
                    {isReconcileRunStatus(activeRun.status) ? (
                      <Alert
                        variant="error"
                        data-testid="reconcile-required-banner"
                      >
                        <ShieldAlertIcon aria-hidden="true" />
                        <AlertTitle className="text-xs">
                          {t("tasks:execution.reconcileBanner.title", {
                            defaultValue: "Manual verification required",
                          })}
                        </AlertTitle>
                        <AlertDescription className="text-xs">
                          <span>
                            {t("tasks:execution.reconcileBanner.description", {
                              defaultValue:
                                "This run was interrupted or requires reconciliation. Verify on the target Runtime node that the process tree has fully exited before releasing the execution lock.",
                            })}
                          </span>
                          {canDispatch && activeRun.releasedAt === null ? (
                            <div className="pt-1">
                              <Button
                                type="button"
                                size="xs"
                                variant="destructive"
                                onClick={() => setReleaseOpen(true)}
                              >
                                {t("tasks:execution.actions.releaseLock", {
                                  defaultValue: "Verify & release lock",
                                })}
                              </Button>
                            </div>
                          ) : null}
                        </AlertDescription>
                      </Alert>
                    ) : null}

                    {/* Run Metadata Grid */}
                    <div className="grid grid-cols-1 gap-2 rounded-lg bg-muted/30 px-3 py-2 text-xs @lg/exec:grid-cols-2">
                      <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                        <BotIcon
                          aria-hidden="true"
                          className="size-3.5 shrink-0"
                        />
                        <span className="shrink-0">
                          {t("tasks:execution.meta.agent", {
                            defaultValue: "Agent:",
                          })}
                        </span>
                        <span
                          data-testid="run-resolved-agent"
                          className="truncate font-mono text-foreground"
                        >
                          {resolvedAgent || "—"}
                        </span>
                        <span className="shrink-0 text-muted-foreground/70">
                          (
                          {t("tasks:execution.meta.fence", {
                            fence: activeRun.fence,
                            defaultValue: `fence ${activeRun.fence}`,
                          })}
                          )
                        </span>
                      </div>

                      <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                        <span className="shrink-0">
                          {t("tasks:execution.meta.createdAt", {
                            defaultValue: "Started:",
                          })}
                        </span>
                        <span className="truncate font-mono text-[11px] text-foreground tabular-nums">
                          {formatRelativeTimestamp(activeRun.createdAt)}
                        </span>
                      </div>

                      {effectiveAcpSessionId ? (
                        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                          <KeyRoundIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0"
                          />
                          <span className="shrink-0">
                            {t("tasks:execution.meta.acpSession", {
                              defaultValue: "ACP Session:",
                            })}
                          </span>
                          <code
                            data-testid="run-acp-session-id"
                            title={effectiveAcpSessionId}
                            className="truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground"
                          >
                            {shortSessionId(effectiveAcpSessionId)}
                          </code>
                        </div>
                      ) : null}

                      {shortSha(candidateCommit) ? (
                        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                          <GitCommitHorizontalIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0"
                          />
                          <span className="shrink-0">
                            {t("tasks:execution.meta.candidateCommit", {
                              defaultValue: "Candidate:",
                            })}
                          </span>
                          <code
                            data-testid="run-candidate-commit"
                            title={candidateCommit ?? undefined}
                            className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground"
                          >
                            {shortSha(candidateCommit)}
                          </code>
                        </div>
                      ) : null}

                      {branchName ? (
                        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                          <GitBranchIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0"
                          />
                          <span className="truncate font-mono text-[11px] text-foreground">
                            {branchName}
                          </span>
                        </div>
                      ) : null}

                      {shortSha(headCommit) ? (
                        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                          <GitCommitHorizontalIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0"
                          />
                          <span className="font-mono text-[11px] text-foreground">
                            {shortSha(headCommit)}
                          </span>
                        </div>
                      ) : null}

                      {activeRun.snapshot.templateSource ||
                      typeof activeRun.snapshot.templateVersion === "number" ||
                      activeRun.snapshot.skillVersion ? (
                        <div
                          data-testid="run-template-provenance"
                          className="flex min-w-0 flex-wrap items-center gap-1.5 text-muted-foreground @lg/exec:col-span-2"
                        >
                          <FileTextIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0"
                          />
                          <span className="shrink-0">
                            {t("tasks:execution.meta.template", {
                              defaultValue: "Template:",
                            })}
                          </span>
                          {activeRun.snapshot.templateSource ? (
                            <Badge
                              variant={
                                activeRun.snapshot.templateSource === "project"
                                  ? "success"
                                  : activeRun.snapshot.templateSource ===
                                      "workspace"
                                    ? "info"
                                    : "secondary"
                              }
                              size="sm"
                              data-testid="run-template-source-badge"
                            >
                              {t(
                                `settings:roleTemplates.sources.${activeRun.snapshot.templateSource}`,
                                {
                                  defaultValue:
                                    activeRun.snapshot.templateSource ===
                                    "project"
                                      ? "Project"
                                      : activeRun.snapshot.templateSource ===
                                          "workspace"
                                        ? "Workspace"
                                        : "Built-in",
                                },
                              )}
                            </Badge>
                          ) : null}
                          {typeof activeRun.snapshot.templateVersion ===
                          "number" ? (
                            <span
                              data-testid="run-template-version"
                              className="font-mono text-[11px] text-foreground tabular-nums"
                            >
                              v{activeRun.snapshot.templateVersion}
                            </span>
                          ) : null}
                          {activeRun.snapshot.skillVersion ? (
                            <code
                              data-testid="run-skill-version"
                              className="truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground/85"
                            >
                              {activeRun.snapshot.skillVersion}
                            </code>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {/* Usage Card */}
                    {usageSummary ? (
                      <div
                        data-testid="run-usage-card"
                        className="rounded-lg border border-border/80 bg-muted/20 px-3 py-2 text-xs"
                      >
                        {usageSummary.available ? (
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                            <span className="font-medium text-muted-foreground">
                              {t("tasks:execution.usage.title", {
                                defaultValue: "Token usage",
                              })}
                            </span>
                            {usageSummary.inputTokens !== undefined ? (
                              <span className="font-mono text-[11px] text-foreground tabular-nums">
                                {t("tasks:execution.usage.input", {
                                  count: formatCompactNumber(
                                    usageSummary.inputTokens,
                                  ),
                                  defaultValue: `In: ${formatCompactNumber(usageSummary.inputTokens)}`,
                                })}
                              </span>
                            ) : null}
                            {usageSummary.outputTokens !== undefined ? (
                              <span className="font-mono text-[11px] text-foreground tabular-nums">
                                {t("tasks:execution.usage.output", {
                                  count: formatCompactNumber(
                                    usageSummary.outputTokens,
                                  ),
                                  defaultValue: `Out: ${formatCompactNumber(usageSummary.outputTokens)}`,
                                })}
                              </span>
                            ) : null}
                            {usageSummary.cacheReadTokens !== undefined ? (
                              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                                {t("tasks:execution.usage.cacheRead", {
                                  count: formatCompactNumber(
                                    usageSummary.cacheReadTokens,
                                  ),
                                  defaultValue: `Cache: ${formatCompactNumber(usageSummary.cacheReadTokens)}`,
                                })}
                              </span>
                            ) : null}
                          </div>
                        ) : (
                          <div
                            data-testid="run-usage-unreported"
                            className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground"
                          >
                            <span>
                              {t("tasks:execution.usage.unreported", {
                                defaultValue:
                                  "Runtime did not report token usage",
                              })}
                            </span>
                            {usageSummary.reason ? (
                              <span className="font-mono text-[11px] text-muted-foreground/80">
                                {usageSummary.reason}
                              </span>
                            ) : null}
                          </div>
                        )}
                      </div>
                    ) : null}

                    {/* Terminal Run Error Banner (if run itself failed) */}
                    {activeRun.resultSummary?.errorMessage ? (
                      <Alert variant="error" data-testid="run-terminal-error">
                        <AlertTriangleIcon aria-hidden="true" />
                        <AlertDescription className="text-xs text-destructive-foreground">
                          {activeRun.resultSummary.errorCode
                            ? `${activeRun.resultSummary.errorCode}: `
                            : ""}
                          {activeRun.resultSummary.errorMessage}
                        </AlertDescription>
                      </Alert>
                    ) : null}

                    {/* Structured Detail Tabs (single-row horizontally scrollable) */}
                    <Tabs
                      value={activeTab}
                      onValueChange={(value) =>
                        setActiveTab(value as ExecutionTab)
                      }
                    >
                      <div className="overflow-x-auto border-b border-border">
                        <TabsList
                          variant="underline"
                          className="w-max min-w-full justify-start"
                        >
                          <TabsTrigger value="logs" className="grow-0 text-xs">
                            <TerminalIcon
                              aria-hidden="true"
                              className="size-3.5"
                            />
                            <span>
                              {t("tasks:execution.tabs.logs", {
                                defaultValue: "Progress & Logs",
                              })}
                            </span>
                          </TabsTrigger>
                          <TabsTrigger value="diff" className="grow-0 text-xs">
                            <FileCode2Icon
                              aria-hidden="true"
                              className="size-3.5"
                            />
                            <span>
                              {t("tasks:execution.tabs.diff", {
                                defaultValue: "Changes & Diff",
                              })}
                            </span>
                            {diffSummary ? (
                              <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                                ({diffSummary.totalFiles})
                              </span>
                            ) : null}
                          </TabsTrigger>
                          <TabsTrigger value="test" className="grow-0 text-xs">
                            <TestTube2Icon
                              aria-hidden="true"
                              className="size-3.5"
                            />
                            <span>
                              {t("tasks:execution.tabs.test", {
                                defaultValue: "Self-Test",
                              })}
                            </span>
                            {testSummary ? (
                              <span
                                aria-hidden="true"
                                className={cn(
                                  "size-1.5 rounded-full",
                                  testSummary.exitCode === 0
                                    ? "bg-success"
                                    : testSummary.exitCode === null
                                      ? "bg-warning"
                                      : "bg-destructive",
                                )}
                              />
                            ) : null}
                          </TabsTrigger>
                          <TabsTrigger
                            value="delivery"
                            className="grow-0 text-xs"
                          >
                            <GitPullRequestIcon
                              aria-hidden="true"
                              className="size-3.5"
                            />
                            <span>
                              {t("tasks:execution.tabs.delivery", {
                                defaultValue: "GitHub Delivery",
                              })}
                            </span>
                            {activeDelivery?.prNumber != null ? (
                              <span className="font-mono text-[10px] text-success-foreground">
                                #{activeDelivery.prNumber}
                              </span>
                            ) : null}
                          </TabsTrigger>
                        </TabsList>
                      </div>

                      <TabsContent value="logs" className="pt-2">
                        <RunLogsTab
                          run={activeRun}
                          events={events}
                          isLoadingMore={isLoadingMoreEvents}
                          onLoadMore={() => void handleLoadMoreEvents()}
                        />
                      </TabsContent>

                      <TabsContent value="diff" className="pt-2">
                        <RunDiffTab diff={diffSummary} />
                      </TabsContent>

                      <TabsContent value="test" className="pt-2">
                        <RunTestTab testSummary={testSummary} />
                      </TabsContent>

                      <TabsContent value="delivery" className="pt-2">
                        <RunDeliveryCard
                          workspaceId={workspaceId}
                          projectId={projectId}
                          taskId={taskId}
                          run={activeRun}
                          delivery={activeDelivery}
                        />
                      </TabsContent>
                    </Tabs>
                  </div>
                ) : !isBindingUnconfigured && !bindingQuery.isError ? (
                  <div
                    data-testid="task-runs-empty"
                    className="rounded-xl border border-dashed border-border bg-muted/20 px-4 py-4 text-xs text-muted-foreground"
                  >
                    {t("tasks:execution.empty", {
                      defaultValue:
                        "No Runtime runs yet. Dispatch this task to a connected Runtime node to start coding or review.",
                    })}
                  </div>
                ) : null}

                {/* Structured Review & QA Findings */}
                <CandidateReviewsSection
                  reviews={reviews}
                  candidates={candidates}
                  currentCandidate={currentCandidate}
                />
              </>,
            )}
          </CollapsibleContent>
        </section>
      </Collapsible>

      <DispatchRunDialog
        open={dispatchOpen}
        onOpenChange={setDispatchOpen}
        workspaceId={workspaceId}
        projectId={projectId}
        taskId={taskId}
        binding={binding}
        backgroundQueryError={hasBackgroundQueryError}
        backgroundQueryErrorMessage={backgroundQueryErrorMessage}
        onDispatched={(runId) => {
          userSelectedModeRef.current = true;
          setPinnedHistoricalRunId(undefined);
          setPanelMode("runs");
          setSelectedRunId(runId);
          setActiveTab("logs");
        }}
      />

      <CancelRunDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        workspaceId={workspaceId}
        projectId={projectId}
        taskId={taskId}
        run={activeRun}
      />

      <ReleaseRunLockDialog
        open={releaseOpen}
        onOpenChange={setReleaseOpen}
        workspaceId={workspaceId}
        projectId={projectId}
        taskId={taskId}
        run={activeRun}
      />
    </>
  );
}
