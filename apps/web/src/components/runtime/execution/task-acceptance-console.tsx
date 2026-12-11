import type { UseQueryResult } from "@tanstack/react-query";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckCircle2Icon,
  ClipboardCheckIcon,
  ClockIcon,
  ExternalLinkIcon,
  FileCode2Icon,
  FileTextIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  GitPullRequestIcon,
  HistoryIcon,
  KeyRoundIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ScaleIcon,
  ShieldAlertIcon,
  TestTube2Icon,
  UserCheckIcon,
  XCircleIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isSafeHttpUrl } from "@/fetchers/runtime/runtime-http";
import { resolveRunExecutionErrorMessage } from "@/hooks/mutations/runtime/runtime-error";
import { useGetRunDetail } from "@/hooks/queries/runtime/use-get-run-detail";
import { cn } from "@/lib/cn";
import type {
  AcceptanceCandidate,
  AcceptanceDecision,
  ApproveAcceptanceResponse,
  RejectAcceptanceResponse,
  RunDiffData,
  TaskAcceptanceResponse,
} from "@/types/runtime";
import {
  ApproveAcceptanceDialog,
  RejectAcceptanceDialog,
} from "./acceptance-decision-dialogs";
import { AcceptanceTimeline } from "./acceptance-timeline";
import { CandidateReviewsSection } from "./candidate-reviews-section";
import { RunDiffTab } from "./run-diff-tab";
import {
  extractDiffSummary,
  extractTestSummary,
  formatDurationMs,
  formatRelativeTimestamp,
  shortSha,
} from "./run-event-utils";
import { RunRoleBadge, RunStatusBadge } from "./run-status-badge";
import { RunTestTab } from "./run-test-tab";

type EvidenceTab = "diff" | "handoff" | "reviews" | "decisions";

const NO_CANDIDATES: AcceptanceCandidate[] = [];
const NO_DECISIONS: AcceptanceDecision[] = [];

type LastDecisionOutcome =
  | { kind: "approved"; response: ApproveAcceptanceResponse }
  | { kind: "rejected"; response: RejectAcceptanceResponse };

type TaskAcceptanceConsoleProps = {
  workspaceId: string;
  projectId: string;
  taskId: string;
  acceptanceQuery: UseQueryResult<TaskAcceptanceResponse, Error>;
  handoffByCandidateId?: ReadonlyMap<string, string | null>;
  canDispatch?: boolean;
  onInspectRun: (runId: string) => void;
  onOpenDispatch?: () => void;
};

function shortSessionId(sessionId: string | null | undefined): string | null {
  if (!sessionId) return null;
  const trimmed = sessionId.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 14) return trimmed;
  return `${trimmed.slice(0, 12)}…`;
}

function getCandidateStatusBadgeVariant(
  status: AcceptanceCandidate["status"],
): "success" | "error" | "warning" | "info" | "secondary" | "outline" {
  switch (status) {
    case "accepted":
    case "ready_for_acceptance":
      return "success";
    case "human_rejected":
    case "changes_requested":
    case "blocked":
    case "review_failed":
    case "qa_failed":
      return "error";
    case "in_review":
    case "in_qa":
      return "info";
    case "pending_review":
    case "pending_qa":
      return "warning";
    case "superseded":
      return "secondary";
    default:
      return "outline";
  }
}

export function TaskAcceptanceConsole({
  workspaceId,
  projectId,
  taskId,
  acceptanceQuery,
  handoffByCandidateId,
  canDispatch = false,
  onInspectRun,
  onOpenDispatch,
}: TaskAcceptanceConsoleProps) {
  const { t } = useTranslation();

  const acceptance = acceptanceQuery.data ?? null;
  const candidates = acceptance?.candidates ?? NO_CANDIDATES;
  const currentCandidate = acceptance?.currentCandidate ?? null;
  const allDecisions = acceptance?.decisions ?? NO_DECISIONS;

  const [selectedCandidateId, setSelectedCandidateId] = useState<string>("");
  const [evidenceTab, setEvidenceTab] = useState<EvidenceTab>("diff");
  const [decisionScope, setDecisionScope] = useState<"selected" | "all">(
    "selected",
  );
  const [approveOpen, setApproveOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [lastOutcome, setLastOutcome] = useState<LastDecisionOutcome | null>(
    null,
  );

  // Build chronological C1..Cn round labels (backend returns newest-first)
  const candidateRoundLabels = useMemo(() => {
    const map = new Map<string, string>();
    const total = candidates.length;
    candidates.forEach((item, index) => {
      map.set(item.candidateId, `C${total - index}`);
    });
    return map;
  }, [candidates]);

  // Synchronize selectedCandidateId to currentCandidate when initial data loads or changes
  useEffect(() => {
    if (candidates.length === 0) {
      setSelectedCandidateId("");
      return;
    }
    const stillExists =
      selectedCandidateId !== "" &&
      candidates.some((item) => item.candidateId === selectedCandidateId);
    if (!stillExists) {
      setSelectedCandidateId(
        currentCandidate?.candidateId ?? candidates[0]?.candidateId ?? "",
      );
    }
  }, [candidates, currentCandidate?.candidateId, selectedCandidateId]);

  const selectedCandidate =
    candidates.find((item) => item.candidateId === selectedCandidateId) ??
    currentCandidate ??
    candidates[0] ??
    null;

  const isViewingHistorical = Boolean(
    selectedCandidate &&
    currentCandidate &&
    selectedCandidate.candidateId !== currentCandidate.candidateId,
  );

  const selectedCandidateDecisions = selectedCandidate?.decisions ?? [];

  useEffect(() => {
    setDecisionScope(
      selectedCandidateDecisions.length > 0 || allDecisions.length === 0
        ? "selected"
        : "all",
    );
  }, [
    selectedCandidate?.candidateId,
    selectedCandidateDecisions.length,
    allDecisions.length,
  ]);

  const sourceRunId =
    selectedCandidate?.sourceRun?.runId ??
    selectedCandidate?.sourceRunId ??
    undefined;

  const sourceRunDetailQuery = useGetRunDetail(workspaceId, sourceRunId, {
    enabled: Boolean(workspaceId) && Boolean(sourceRunId),
  });

  const resolvedDiff = useMemo<RunDiffData | null>(() => {
    const detailDiff = sourceRunDetailQuery.data
      ? extractDiffSummary(
          sourceRunDetailQuery.data.run,
          sourceRunDetailQuery.data.events,
        )
      : null;
    if (detailDiff) return detailDiff;
    if (selectedCandidate?.diffSummary) {
      return {
        ...selectedCandidate.diffSummary,
        patchSummary: "",
      };
    }
    return null;
  }, [selectedCandidate?.diffSummary, sourceRunDetailQuery.data]);

  const resolvedTestReport = useMemo(
    () =>
      sourceRunDetailQuery.data
        ? extractTestSummary(
            sourceRunDetailQuery.data.run,
            sourceRunDetailQuery.data.events,
          )
        : null,
    [sourceRunDetailQuery.data],
  );

  if (acceptanceQuery.isLoading && !acceptance) {
    return (
      <div
        data-testid="acceptance-console-loading"
        className="rounded-xl border border-border bg-muted/20 px-4 py-6 text-xs text-muted-foreground"
      >
        {t("common:empty.loading", { defaultValue: "Loading…" })}
      </div>
    );
  }

  if (acceptanceQuery.isError && !acceptance) {
    return (
      <Alert variant="error" data-testid="acceptance-load-error">
        <AlertTriangleIcon aria-hidden="true" />
        <AlertTitle className="text-xs">
          {t("tasks:execution.acceptance.errors.loadTitle", {
            defaultValue: "Could not load delivery acceptance console",
          })}
        </AlertTitle>
        <AlertDescription className="text-xs">
          <span className="text-destructive-foreground">
            {resolveRunExecutionErrorMessage(
              acceptanceQuery.error,
              "tasks:execution.acceptance.errors.loadFailed",
              "Failed to load delivery acceptance details for this task.",
              t,
            )}
          </span>
          <div className="pt-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={acceptanceQuery.isFetching}
              onClick={() => void acceptanceQuery.refetch()}
            >
              <RefreshCwIcon
                aria-hidden="true"
                className={cn(
                  "size-3",
                  acceptanceQuery.isFetching && "animate-spin",
                )}
              />
              {t("tasks:execution.actions.retryLoad", {
                defaultValue: "Retry",
              })}
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  }

  if (!acceptance) {
    return null;
  }

  const { permissions, workflowState, task } = acceptance;
  const currentRoundLabel = currentCandidate
    ? (candidateRoundLabels.get(currentCandidate.candidateId) ?? "C1")
    : "";
  const selectedRoundLabel = selectedCandidate
    ? (candidateRoundLabels.get(selectedCandidate.candidateId) ?? "C1")
    : "";

  const delivery = selectedCandidate?.delivery ?? null;
  const hasPrUrl = Boolean(delivery?.prUrl);
  const prUrlSafe = isSafeHttpUrl(delivery?.prUrl);
  const showRepoMismatch = Boolean(
    acceptance.repoMismatch || selectedCandidate?.repoMismatch,
  );

  const visibleDecisions: readonly AcceptanceDecision[] =
    decisionScope === "selected" && selectedCandidate
      ? selectedCandidateDecisions
      : allDecisions;

  const hasMultipleDecisionScopes =
    candidates.length > 1 && allDecisions.length > 0;

  const formatBlockedReason = (reason: string): string => {
    switch (reason) {
      case "APPROVAL_REQUIRED": {
        const roles = permissions.requiredApproverRoles.join(" / ");
        return t(
          "tasks:execution.acceptance.blockedReasons.APPROVAL_REQUIRED",
          {
            roles: roles || "owner / admin",
            defaultValue: `Only authorized approvers (${roles || "owner / admin"} or designated approver) can approve or reject delivery.`,
          },
        );
      }
      case "ACTIVE_RUNS_EXIST":
        return t(
          "tasks:execution.acceptance.blockedReasons.ACTIVE_RUNS_EXIST",
          {
            defaultValue:
              "Wait for active or unreleased runs to finish (or release their lock) before recording an acceptance decision.",
          },
        );
      case "DEPENDENCY_BLOCKED":
        return t(
          "tasks:execution.acceptance.blockedReasons.DEPENDENCY_BLOCKED",
          {
            defaultValue:
              "Approval is blocked by incomplete prerequisite tasks. Complete upstream blockers before marking Done.",
          },
        );
      case "CANDIDATE_NOT_ACCEPTABLE":
        return t(
          "tasks:execution.acceptance.blockedReasons.CANDIDATE_NOT_ACCEPTABLE",
          {
            defaultValue:
              "The current candidate is not in an acceptable stage or status for approval or rejection.",
          },
        );
      case "TASK_ARCHIVED":
        return t("tasks:execution.acceptance.blockedReasons.TASK_ARCHIVED", {
          defaultValue:
            "This task is archived and read-only; acceptance decisions are disabled.",
        });
      case "PROJECT_NOT_BOUND":
        return t(
          "tasks:execution.acceptance.blockedReasons.PROJECT_NOT_BOUND",
          {
            defaultValue:
              "Configure the project Runtime binding and required workflow columns before recording acceptance decisions.",
          },
        );
      case "STALE_CANDIDATE":
        return t("tasks:execution.acceptance.blockedReasons.STALE_CANDIDATE", {
          defaultValue:
            "No active delivery candidate is currently available for acceptance.",
        });
      case "HUMAN_SESSION_REQUIRED":
        return t(
          "tasks:execution.acceptance.blockedReasons.HUMAN_SESSION_REQUIRED",
          {
            defaultValue:
              "An interactive human session is required to approve or reject delivery.",
          },
        );
      default:
        return reason;
    }
  };

  const sourceRunSnapshot = sourceRunDetailQuery.data?.run.snapshot ?? null;
  const selectedHandoffSummary = selectedCandidate
    ? (handoffByCandidateId?.get(selectedCandidate.candidateId) ?? null)
    : null;
  const effectiveSourceAgent =
    selectedCandidate?.sourceRun?.resolvedAgent ??
    selectedCandidate?.sourceAgent ??
    sourceRunSnapshot?.agent ??
    null;
  const effectiveSourceSessionId =
    selectedCandidate?.sourceRun?.acpSessionId ??
    selectedCandidate?.sourceSessionId ??
    null;

  return (
    <div data-testid="task-acceptance-console" className="space-y-3">
      {/* Post-decision feedback banner (Approve) */}
      {lastOutcome?.kind === "approved" ? (
        <Alert variant="success" data-testid="acceptance-approved-banner">
          <CheckCircle2Icon aria-hidden="true" />
          <AlertTitle className="text-xs">
            {t("tasks:execution.acceptance.approvedBanner.title", {
              defaultValue:
                "Delivery approved — task transitioned to Done (manual PR merge required)",
            })}
          </AlertTitle>
          <AlertDescription className="flex flex-col gap-2 text-xs">
            <span>
              {t("tasks:execution.acceptance.approvedBanner.body", {
                defaultValue:
                  "Enoia never auto-merges pull requests. Open the PR on GitHub when you are ready to merge.",
              })}
            </span>
            {lastOutcome.response.prMergeHint.prUrl &&
            isSafeHttpUrl(lastOutcome.response.prMergeHint.prUrl) ? (
              <div>
                <Button
                  size="xs"
                  variant="default"
                  data-testid="acceptance-approved-open-pr"
                  render={
                    <a
                      href={lastOutcome.response.prMergeHint.prUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    />
                  }
                >
                  <GitPullRequestIcon aria-hidden="true" className="size-3.5" />
                  <span>
                    {lastOutcome.response.prMergeHint.prNumber != null
                      ? t(
                          "tasks:execution.acceptance.approvedBanner.openPrWithNumber",
                          {
                            number: lastOutcome.response.prMergeHint.prNumber,
                            defaultValue: `Open PR #${lastOutcome.response.prMergeHint.prNumber} on GitHub to Merge`,
                          },
                        )
                      : t("tasks:execution.acceptance.approvedBanner.openPr", {
                          defaultValue: "Open PR on GitHub to Merge",
                        })}
                  </span>
                  <ExternalLinkIcon aria-hidden="true" className="size-3" />
                </Button>
              </div>
            ) : lastOutcome.response.prMergeHint.prUrl ? (
              <Badge variant="warning" size="sm">
                <ShieldAlertIcon aria-hidden="true" />
                {t("tasks:execution.delivery.unsafePrUrl", {
                  defaultValue: "Blocked invalid PR URL",
                })}
              </Badge>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Post-decision feedback banner (Reject) */}
      {lastOutcome?.kind === "rejected" ? (
        <Alert
          variant={
            lastOutcome.response.reworkDispatch.status === "waiting_for_node"
              ? "warning"
              : "info"
          }
          data-testid="acceptance-rejected-banner"
          data-rework-status={lastOutcome.response.reworkDispatch.status}
        >
          <RotateCcwIcon aria-hidden="true" />
          <AlertTitle className="text-xs">
            {lastOutcome.response.reworkDispatch.status === "dispatched"
              ? t("tasks:execution.acceptance.rejectedBanner.dispatchedTitle", {
                  defaultValue:
                    "Candidate rejected — developer rework run dispatched",
                })
              : lastOutcome.response.reworkDispatch.status ===
                  "waiting_for_node"
                ? t("tasks:execution.acceptance.rejectedBanner.waitingTitle", {
                    defaultValue:
                      "Candidate rejected — task moved to Ready awaiting an online node",
                  })
                : t("tasks:execution.acceptance.rejectedBanner.skippedTitle", {
                    defaultValue:
                      "Candidate rejected — task moved to Ready for manual rework",
                  })}
          </AlertTitle>
          <AlertDescription className="flex flex-col gap-2 text-xs">
            <span>
              {lastOutcome.response.reworkDispatch.status === "dispatched"
                ? t(
                    "tasks:execution.acceptance.rejectedBanner.dispatchedBody",
                    {
                      defaultValue:
                        "Your rejection reason has been attached as rework feedback to the newly dispatched developer run.",
                    },
                  )
                : lastOutcome.response.reworkDispatch.status ===
                    "waiting_for_node"
                  ? t(
                      `tasks:execution.workflow.waitingReasons.${lastOutcome.response.reworkDispatch.waitingReason ?? "NO_ELIGIBLE_REWORK_NODE"}`,
                      {
                        defaultValue:
                          "No online Runtime node with free capacity and the bound repository was immediately available. You can dispatch manually once a node is online.",
                      },
                    )
                  : t("tasks:execution.acceptance.rejectedBanner.skippedBody", {
                      defaultValue:
                        "Automatic rework dispatch was unchecked. Dispatch a developer run from Ready when you are ready.",
                    })}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {lastOutcome.response.reworkDispatch.status === "dispatched" &&
              lastOutcome.response.reworkDispatch.runId ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-testid="acceptance-inspect-rework-run"
                  onClick={() =>
                    onInspectRun(lastOutcome.response.reworkDispatch.runId!)
                  }
                >
                  <span>
                    {t("tasks:execution.acceptance.rejectedBanner.inspectRun", {
                      defaultValue: "View rework run in Runs & Live Logs",
                    })}
                  </span>
                  <ArrowUpRightIcon aria-hidden="true" className="size-3" />
                </Button>
              ) : null}
              {lastOutcome.response.reworkDispatch.status !== "dispatched" &&
              canDispatch &&
              onOpenDispatch ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={onOpenDispatch}
                >
                  <PlayIcon aria-hidden="true" className="size-3" />
                  {t("tasks:execution.actions.dispatch", {
                    defaultValue: "Dispatch to Runtime",
                  })}
                </Button>
              ) : null}
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Candidate Header & Primary Decision Bar */}
      {selectedCandidate ? (
        <div
          data-testid="acceptance-decision-bar"
          className="space-y-3 rounded-xl border border-border bg-card p-3.5"
        >
          {/* Top row: Candidate selector, status, PR button, counters */}
          <div className="flex flex-col gap-2.5 border-b border-border pb-3 @lg/exec:flex-row @lg/exec:items-start @lg/exec:justify-between">
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                {candidates.length > 1 ? (
                  <Select
                    value={selectedCandidate.candidateId}
                    onValueChange={(value) => {
                      if (value) setSelectedCandidateId(value);
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      data-testid="acceptance-candidate-select"
                      aria-label={t(
                        "tasks:execution.acceptance.selectCandidateLabel",
                        {
                          defaultValue: "Select delivery candidate round",
                        },
                      )}
                      className="w-auto min-w-44 max-w-full font-mono text-xs"
                    >
                      <SelectValue>
                        {selectedRoundLabel} ·{" "}
                        {shortSha(selectedCandidate.headCommit)}
                        {selectedCandidate.isCurrent
                          ? ` (${t("tasks:execution.acceptance.currentBadge", {
                              defaultValue: "Current",
                            })})`
                          : ` (${t("tasks:execution.acceptance.readOnlyBadge", {
                              defaultValue: "Read-only",
                            })})`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {candidates.map((item) => {
                        const round =
                          candidateRoundLabels.get(item.candidateId) ?? "C?";
                        return (
                          <SelectItem
                            key={item.candidateId}
                            value={item.candidateId}
                          >
                            <span className="flex items-center gap-1.5 font-mono text-xs">
                              <span>
                                {round} · {shortSha(item.headCommit)}
                              </span>
                              <Badge
                                variant={item.isCurrent ? "info" : "secondary"}
                                size="sm"
                              >
                                {item.isCurrent
                                  ? t(
                                      "tasks:execution.acceptance.currentBadge",
                                      { defaultValue: "Current" },
                                    )
                                  : t(
                                      `tasks:execution.candidateStatus.${item.status}`,
                                      {
                                        defaultValue: item.status.replace(
                                          /_/g,
                                          " ",
                                        ),
                                      },
                                    )}
                              </Badge>
                            </span>
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                ) : (
                  <Badge
                    variant="secondary"
                    size="sm"
                    data-testid="acceptance-candidate-round-badge"
                    className="font-mono tabular-nums"
                  >
                    {selectedRoundLabel}
                  </Badge>
                )}

                <Badge
                  variant={getCandidateStatusBadgeVariant(
                    selectedCandidate.status,
                  )}
                  size="sm"
                  data-testid="acceptance-candidate-status-badge"
                >
                  {t(
                    `tasks:execution.candidateStatus.${selectedCandidate.status}`,
                    {
                      defaultValue: selectedCandidate.status.replace(/_/g, " "),
                    },
                  )}
                </Badge>

                {isViewingHistorical ? (
                  <Badge
                    variant="outline"
                    size="sm"
                    data-testid="acceptance-historical-readonly-badge"
                  >
                    <HistoryIcon aria-hidden="true" />
                    {t("tasks:execution.acceptance.historicalReadOnly", {
                      defaultValue: "Historical · Read-only",
                    })}
                  </Badge>
                ) : null}

                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {t("tasks:execution.acceptance.revisionLabel", {
                    revision: task.statusRevision,
                    defaultValue: `rev #${task.statusRevision}`,
                  })}
                </span>
              </div>

              {/* Commit, branch & counters line */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 font-mono text-[11px] text-muted-foreground">
                <span
                  data-testid="acceptance-commit-range"
                  title={`${selectedCandidate.baseCommit} -> ${selectedCandidate.headCommit}`}
                  className="inline-flex items-center gap-1 text-foreground"
                >
                  <GitCommitHorizontalIcon
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                  <span>
                    {shortSha(selectedCandidate.baseCommit)} →{" "}
                    {shortSha(selectedCandidate.headCommit)}
                  </span>
                </span>
                {selectedCandidate.branchName ? (
                  <span
                    data-testid="acceptance-branch-name"
                    className="inline-flex max-w-64 items-center gap-1 truncate"
                  >
                    <GitBranchIcon
                      aria-hidden="true"
                      className="size-3 shrink-0"
                    />
                    <span className="truncate">
                      {selectedCandidate.branchName}
                    </span>
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <Badge
                  variant={
                    workflowState.circuitBreakerTripped
                      ? "error"
                      : workflowState.autoReviewRejectCount > 0
                        ? "warning"
                        : "secondary"
                  }
                  size="sm"
                  data-testid="acceptance-auto-reject-count"
                  className="tabular-nums"
                >
                  {t("tasks:execution.workflow.autoRejectCount", {
                    count: workflowState.autoReviewRejectCount,
                    defaultValue: `Auto-review P0 rejections: ${workflowState.autoReviewRejectCount}`,
                  })}
                </Badge>
                <Badge
                  variant={
                    workflowState.humanRejectCount > 0 ? "info" : "outline"
                  }
                  size="sm"
                  data-testid="acceptance-human-reject-count"
                  className="tabular-nums"
                >
                  {t("tasks:execution.workflow.humanRejectCount", {
                    count: workflowState.humanRejectCount,
                    defaultValue: `Human rejections: ${workflowState.humanRejectCount}`,
                  })}
                </Badge>
              </div>
            </div>

            {/* Right-aligned PR link + Primary Decision Actions */}
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {hasPrUrl && prUrlSafe && delivery?.prUrl ? (
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="acceptance-open-pr-button"
                  render={
                    <a
                      href={delivery.prUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    />
                  }
                >
                  <GitPullRequestIcon aria-hidden="true" className="size-3.5" />
                  <span>
                    {delivery.prNumber != null
                      ? t(
                          "tasks:execution.acceptance.actions.openPrWithNumber",
                          {
                            number: delivery.prNumber,
                            defaultValue: `Open PR #${delivery.prNumber}`,
                          },
                        )
                      : t("tasks:execution.delivery.openPr", {
                          defaultValue: "Open GitHub PR",
                        })}
                  </span>
                  <ExternalLinkIcon aria-hidden="true" className="size-3" />
                </Button>
              ) : hasPrUrl && !prUrlSafe ? (
                <Badge
                  variant="warning"
                  data-testid="acceptance-unsafe-pr-url-warning"
                >
                  <ShieldAlertIcon aria-hidden="true" />
                  {t("tasks:execution.delivery.unsafePrUrl", {
                    defaultValue: "Blocked invalid PR URL",
                  })}
                </Badge>
              ) : null}

              <Button
                type="button"
                size="sm"
                variant="destructive-outline"
                data-testid="acceptance-reject-button"
                disabled={!currentCandidate || !permissions.canReject}
                onClick={() => setRejectOpen(true)}
              >
                <XCircleIcon aria-hidden="true" className="size-3.5" />
                <span>
                  {t("tasks:execution.acceptance.actions.reject", {
                    defaultValue: "Reject with Reason",
                  })}
                </span>
              </Button>

              <Button
                type="button"
                size="sm"
                variant="default"
                data-testid="acceptance-approve-button"
                disabled={!currentCandidate || !permissions.canApprove}
                onClick={() => setApproveOpen(true)}
              >
                <CheckCircle2Icon aria-hidden="true" className="size-3.5" />
                <span>
                  {t("tasks:execution.acceptance.actions.approve", {
                    defaultValue: "Approve Acceptance",
                  })}
                </span>
              </Button>
            </div>
          </div>

          {/* Historical round reminder */}
          {isViewingHistorical && currentCandidate ? (
            <div
              data-testid="acceptance-historical-banner"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/35 px-3 py-2 text-xs text-muted-foreground"
            >
              <span>
                {t("tasks:execution.acceptance.historicalBannerText", {
                  selected: selectedRoundLabel,
                  current: currentRoundLabel,
                  defaultValue: `Viewing historical candidate ${selectedRoundLabel} (read-only). Approval and rejection decisions apply to current candidate ${currentRoundLabel}.`,
                })}
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="acceptance-switch-to-current"
                onClick={() =>
                  setSelectedCandidateId(currentCandidate.candidateId)
                }
              >
                {t("tasks:execution.acceptance.actions.switchToCurrent", {
                  current: currentRoundLabel,
                  defaultValue: `Jump to ${currentRoundLabel}`,
                })}
              </Button>
            </div>
          ) : null}

          {/* Repository mismatch warning */}
          {showRepoMismatch ? (
            <Alert
              variant="warning"
              data-testid="acceptance-repo-mismatch-alert"
            >
              <AlertTriangleIcon aria-hidden="true" />
              <AlertTitle className="text-xs">
                {t("tasks:execution.acceptance.repoMismatchTitle", {
                  defaultValue: "Project repository binding changed",
                })}
              </AlertTitle>
              <AlertDescription className="text-xs">
                {t("tasks:execution.acceptance.repoMismatchBody", {
                  candidateRepo: selectedCandidate.repoId,
                  bindingRepo: acceptance.binding?.repoId ?? "—",
                  defaultValue: `This candidate was generated from repository "${selectedCandidate.repoId}", which no longer matches the current project binding "${acceptance.binding?.repoId ?? "—"}". Reviewer/QA dispatch is blocked until a new candidate is built on the rebound repository.`,
                })}
              </AlertDescription>
            </Alert>
          ) : null}

          {/* Permission / state blocked callout */}
          {permissions.blockedReason ? (
            <Alert
              variant={
                permissions.blockedReason === "DEPENDENCY_BLOCKED" ||
                permissions.blockedReason === "APPROVAL_REQUIRED"
                  ? "warning"
                  : "default"
              }
              data-testid="acceptance-blocked-reason"
              data-blocked-reason={permissions.blockedReason}
            >
              <ShieldAlertIcon aria-hidden="true" />
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>{formatBlockedReason(permissions.blockedReason)}</span>
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                  {permissions.blockedReason}
                </code>
              </AlertDescription>
            </Alert>
          ) : null}

          {/* Workflow circuit breaker / waiting alerts in acceptance view */}
          {workflowState.circuitBreakerTripped ? (
            <Alert
              variant="error"
              data-testid="acceptance-circuit-breaker-alert"
            >
              <ShieldAlertIcon aria-hidden="true" />
              <AlertTitle className="flex flex-wrap items-center gap-2 text-xs">
                <span>
                  {t("tasks:execution.workflow.circuitBreakerTitle", {
                    defaultValue: "Automatic review circuit breaker tripped",
                  })}
                </span>
                {workflowState.circuitBreakerReason ? (
                  <code className="rounded bg-destructive/15 px-1.5 py-0.5 font-mono text-[10px] text-destructive-foreground">
                    {workflowState.circuitBreakerReason}
                  </code>
                ) : null}
              </AlertTitle>
              <AlertDescription className="text-xs text-destructive-foreground">
                {workflowState.circuitBreakerReason
                  ? t(
                      `tasks:execution.workflow.waitingReasons.${workflowState.circuitBreakerReason}`,
                      { defaultValue: workflowState.circuitBreakerReason },
                    )
                  : t("tasks:execution.workflow.circuitBreakerFallback", {
                      defaultValue:
                        "Automatic P0 review rejection threshold was exceeded.",
                    })}
              </AlertDescription>
            </Alert>
          ) : workflowState.waitingReason &&
            workflowState.waitingReason !== "HUMAN_ACCEPTANCE_REQUIRED" ? (
            <Alert
              variant="info"
              data-testid="acceptance-waiting-banner"
              data-waiting-reason={workflowState.waitingReason}
            >
              <ClockIcon aria-hidden="true" />
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>
                  {t(
                    `tasks:execution.workflow.waitingReasons.${workflowState.waitingReason}`,
                    { defaultValue: workflowState.waitingReason },
                  )}
                </span>
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                  {workflowState.waitingReason}
                </code>
              </AlertDescription>
            </Alert>
          ) : null}

          {/* Candidate Evidence Sub-Tabs (anchored to selectedCandidate) */}
          <Tabs
            value={evidenceTab}
            onValueChange={(value) => setEvidenceTab(value as EvidenceTab)}
          >
            <div className="overflow-x-auto border-b border-border">
              <TabsList
                variant="underline"
                aria-label={t("tasks:execution.acceptance.evidenceTabsLabel", {
                  defaultValue: "Candidate delivery evidence",
                })}
                className="w-max min-w-full justify-start"
              >
                <TabsTrigger
                  value="diff"
                  data-testid="acceptance-tab-diff"
                  className="grow-0 text-xs"
                >
                  <FileCode2Icon aria-hidden="true" className="size-3.5" />
                  <span>
                    {t("tasks:execution.acceptance.tabs.diff", {
                      defaultValue: "Diff & Changed Files",
                    })}
                  </span>
                  {resolvedDiff ? (
                    <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                      ({resolvedDiff.totalFiles})
                    </span>
                  ) : null}
                </TabsTrigger>

                <TabsTrigger
                  value="handoff"
                  data-testid="acceptance-tab-handoff"
                  className="grow-0 text-xs"
                >
                  <TestTube2Icon aria-hidden="true" className="size-3.5" />
                  <span>
                    {t("tasks:execution.acceptance.tabs.handoff", {
                      defaultValue: "Handoff & Test Report",
                    })}
                  </span>
                  {selectedCandidate.testSummary ? (
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-1.5 rounded-full",
                        selectedCandidate.testSummary.passed
                          ? "bg-success"
                          : "bg-destructive",
                      )}
                    />
                  ) : null}
                </TabsTrigger>

                <TabsTrigger
                  value="reviews"
                  data-testid="acceptance-tab-reviews"
                  className="grow-0 text-xs"
                >
                  <ClipboardCheckIcon aria-hidden="true" className="size-3.5" />
                  <span>
                    {t("tasks:execution.acceptance.tabs.reviews", {
                      defaultValue: "Reviews & QA",
                    })}
                  </span>
                  <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                    ({selectedCandidate.reviews.length})
                  </span>
                </TabsTrigger>

                <TabsTrigger
                  value="decisions"
                  data-testid="acceptance-tab-decisions"
                  className="grow-0 text-xs"
                >
                  <ScaleIcon aria-hidden="true" className="size-3.5" />
                  <span>
                    {t("tasks:execution.acceptance.tabs.decisions", {
                      defaultValue: "Human Decisions",
                    })}
                  </span>
                  <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                    ({allDecisions.length})
                  </span>
                </TabsTrigger>
              </TabsList>
            </div>

            {/* Sub-tab 1: Diff & Changed Files */}
            <TabsContent value="diff" className="space-y-2.5 pt-2.5">
              {sourceRunDetailQuery.isLoading &&
              selectedCandidate.diffSummary ? (
                <p className="text-[11px] text-muted-foreground">
                  {t("tasks:execution.acceptance.diff.loadingFullPatch", {
                    defaultValue: "Loading full unified patch from source run…",
                  })}
                </p>
              ) : sourceRunDetailQuery.isError ? (
                <Alert
                  variant="warning"
                  data-testid="acceptance-source-run-error"
                >
                  <AlertTriangleIcon aria-hidden="true" />
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>
                      {t(
                        "tasks:execution.acceptance.diff.sourceRunUnavailable",
                        {
                          defaultValue:
                            "Full unified patch could not be loaded from the source run. Showing candidate file statistics.",
                        },
                      )}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={sourceRunDetailQuery.isFetching}
                      onClick={() => void sourceRunDetailQuery.refetch()}
                    >
                      <RefreshCwIcon
                        aria-hidden="true"
                        className={cn(
                          "size-3",
                          sourceRunDetailQuery.isFetching && "animate-spin",
                        )}
                      />
                      {t("tasks:execution.actions.retryLoad", {
                        defaultValue: "Retry",
                      })}
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : null}

              <RunDiffTab diff={resolvedDiff} />
            </TabsContent>

            {/* Sub-tab 2: Handoff & Test Report */}
            <TabsContent value="handoff" className="space-y-3 pt-2.5">
              <div
                data-testid="acceptance-source-run-meta"
                className="space-y-2.5 rounded-lg border border-border bg-muted/25 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-foreground">
                      {t("tasks:execution.acceptance.handoff.sourceRunTitle", {
                        defaultValue: "Source Run Provenance",
                      })}
                    </span>
                    <RunRoleBadge role={selectedCandidate.sourceRole} />
                    {selectedCandidate.sourceRun ? (
                      <RunStatusBadge
                        status={selectedCandidate.sourceRun.status}
                      />
                    ) : null}
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                      #{selectedCandidate.sourceRunId.slice(0, 8)} · f
                      {selectedCandidate.sourceFence}
                    </code>
                  </div>

                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-testid="acceptance-inspect-source-run"
                    onClick={() => onInspectRun(selectedCandidate.sourceRunId)}
                  >
                    <span>
                      {t("tasks:execution.acceptance.timeline.inspectRun", {
                        defaultValue: "Inspect run",
                      })}
                    </span>
                    <ArrowUpRightIcon aria-hidden="true" className="size-3" />
                  </Button>
                </div>

                <div className="grid grid-cols-1 gap-2 @lg/exec:grid-cols-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                    <BotIcon aria-hidden="true" className="size-3.5 shrink-0" />
                    <span className="shrink-0">
                      {t("tasks:execution.meta.agent", {
                        defaultValue: "Agent:",
                      })}
                    </span>
                    <span className="truncate font-mono text-foreground">
                      {effectiveSourceAgent || "—"}
                    </span>
                  </div>

                  <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                    <ClockIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0"
                    />
                    <span className="shrink-0">
                      {t("tasks:execution.acceptance.handoff.recordedAt", {
                        defaultValue: "Recorded:",
                      })}
                    </span>
                    <span className="truncate font-mono text-[11px] text-foreground tabular-nums">
                      {formatRelativeTimestamp(selectedCandidate.createdAt)}
                    </span>
                  </div>

                  {effectiveSourceSessionId ? (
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
                        title={effectiveSourceSessionId}
                        className="truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground"
                      >
                        {shortSessionId(effectiveSourceSessionId)}
                      </code>
                    </div>
                  ) : null}

                  {selectedCandidate.sourceRun?.rework ? (
                    <div
                      data-testid="acceptance-rework-provenance"
                      className="flex min-w-0 flex-wrap items-center gap-1.5 text-muted-foreground"
                    >
                      <RotateCcwIcon
                        aria-hidden="true"
                        className="size-3.5 shrink-0"
                      />
                      <span className="shrink-0">
                        {t("tasks:execution.acceptance.handoff.reworkLabel", {
                          defaultValue: "Rework of:",
                        })}
                      </span>
                      <Badge
                        variant={
                          selectedCandidate.sourceRun.rework.source ===
                          "human_rejection"
                            ? "error"
                            : "warning"
                        }
                        size="sm"
                      >
                        {selectedCandidate.sourceRun.rework.source ===
                        "human_rejection"
                          ? t(
                              "tasks:execution.acceptance.reworkSource.humanRejection",
                              { defaultValue: "Human rejection" },
                            )
                          : t(
                              "tasks:execution.acceptance.reworkSource.autoReview",
                              { defaultValue: "Auto-review P0" },
                            )}
                      </Badge>
                      <span className="font-mono text-[11px] text-foreground">
                        {candidateRoundLabels.get(
                          selectedCandidate.sourceRun.rework.candidateId,
                        ) ??
                          selectedCandidate.sourceRun.rework.candidateId.slice(
                            0,
                            8,
                          )}
                      </span>
                    </div>
                  ) : null}

                  {sourceRunSnapshot?.templateSource ||
                  typeof sourceRunSnapshot?.templateVersion === "number" ||
                  sourceRunSnapshot?.skillVersion ? (
                    <div
                      data-testid="acceptance-template-provenance"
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
                      {sourceRunSnapshot.templateSource ? (
                        <Badge
                          variant={
                            sourceRunSnapshot.templateSource === "project"
                              ? "success"
                              : sourceRunSnapshot.templateSource === "workspace"
                                ? "info"
                                : "secondary"
                          }
                          size="sm"
                        >
                          {t(
                            `settings:roleTemplates.sources.${sourceRunSnapshot.templateSource}`,
                            {
                              defaultValue: sourceRunSnapshot.templateSource,
                            },
                          )}
                        </Badge>
                      ) : null}
                      {typeof sourceRunSnapshot.templateVersion === "number" ? (
                        <span className="font-mono text-[11px] text-foreground tabular-nums">
                          v{sourceRunSnapshot.templateVersion}
                        </span>
                      ) : null}
                      {sourceRunSnapshot.skillVersion ? (
                        <code className="truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground/85">
                          {sourceRunSnapshot.skillVersion}
                        </code>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {selectedHandoffSummary ? (
                  <div
                    data-testid="acceptance-handoff-summary"
                    className="space-y-1 border-t border-border/70 pt-2"
                  >
                    <p className="text-[11px] font-medium text-muted-foreground">
                      {t("tasks:execution.acceptance.handoff.summaryLabel", {
                        defaultValue: "Developer Handoff Summary",
                      })}
                    </p>
                    <p className="max-h-48 overflow-y-auto rounded-md border border-border/70 bg-background/80 px-2.5 py-2 text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                      {selectedHandoffSummary}
                    </p>
                  </div>
                ) : null}
              </div>

              {resolvedTestReport ? (
                <RunTestTab testSummary={resolvedTestReport} />
              ) : selectedCandidate.testSummary ? (
                <div
                  data-testid="acceptance-test-summary-fallback"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <TestTube2Icon
                      aria-hidden="true"
                      className="size-3.5 text-muted-foreground"
                    />
                    <span className="font-medium text-foreground">
                      {t(
                        "tasks:execution.acceptance.handoff.testSummaryLabel",
                        {
                          defaultValue: "Candidate Self-Test Summary",
                        },
                      )}
                    </span>
                    <Badge
                      variant={
                        selectedCandidate.testSummary.passed
                          ? "success"
                          : "error"
                      }
                      size="sm"
                    >
                      {selectedCandidate.testSummary.exitCode === null
                        ? t("tasks:execution.test.exitInterrupted", {
                            defaultValue: "Interrupted",
                          })
                        : t("tasks:execution.test.exitCode", {
                            code: selectedCandidate.testSummary.exitCode,
                            defaultValue: `exit ${selectedCandidate.testSummary.exitCode}`,
                          })}
                    </Badge>
                  </div>
                  {formatDurationMs(
                    selectedCandidate.testSummary.durationMs,
                  ) ? (
                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {formatDurationMs(
                        selectedCandidate.testSummary.durationMs,
                      )}
                    </span>
                  ) : null}
                </div>
              ) : (
                <RunTestTab testSummary={null} />
              )}
            </TabsContent>

            {/* Sub-tab 3: Reviews & QA (scoped to selected candidate) */}
            <TabsContent value="reviews" className="pt-2.5">
              <CandidateReviewsSection
                reviews={selectedCandidate.reviews}
                candidates={[selectedCandidate]}
                currentCandidate={selectedCandidate}
                hideScopeFilter
                embedded
              />
            </TabsContent>

            {/* Sub-tab 4: Human Decisions */}
            <TabsContent value="decisions" className="space-y-2.5 pt-2.5">
              {hasMultipleDecisionScopes ? (
                <div className="flex items-center justify-end">
                  <div
                    role="group"
                    aria-label={t(
                      "tasks:execution.acceptance.decisions.filterLabel",
                      {
                        defaultValue: "Filter acceptance decisions",
                      },
                    )}
                    className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5"
                  >
                    <button
                      type="button"
                      data-testid="decisions-filter-selected"
                      aria-pressed={decisionScope === "selected"}
                      onClick={() => setDecisionScope("selected")}
                      className={cn(
                        "rounded-md px-2 py-1 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        decisionScope === "selected"
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {t(
                        "tasks:execution.acceptance.decisions.selectedCandidate",
                        {
                          round: selectedRoundLabel,
                          count: selectedCandidateDecisions.length,
                          defaultValue: `${selectedRoundLabel} (${selectedCandidateDecisions.length})`,
                        },
                      )}
                    </button>
                    <button
                      type="button"
                      data-testid="decisions-filter-all"
                      aria-pressed={decisionScope === "all"}
                      onClick={() => setDecisionScope("all")}
                      className={cn(
                        "rounded-md px-2 py-1 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        decisionScope === "all"
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {t("tasks:execution.acceptance.decisions.allHistory", {
                        count: allDecisions.length,
                        defaultValue: `All Rounds (${allDecisions.length})`,
                      })}
                    </button>
                  </div>
                </div>
              ) : null}

              {visibleDecisions.length === 0 ? (
                <p
                  data-testid="acceptance-decisions-empty"
                  className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-5 text-center text-xs text-muted-foreground"
                >
                  {t("tasks:execution.acceptance.decisions.empty", {
                    defaultValue:
                      "No human acceptance decisions have been recorded yet.",
                  })}
                </p>
              ) : (
                <ul
                  data-testid="acceptance-decisions-list"
                  className="space-y-2.5"
                >
                  {visibleDecisions.map((decision) => {
                    const decisionRound =
                      candidateRoundLabels.get(decision.candidateId) ??
                      decision.candidateId.slice(0, 8);
                    const hasDecisionPr = Boolean(decision.prUrl);
                    const decisionPrSafe = isSafeHttpUrl(decision.prUrl);

                    return (
                      <li
                        key={decision.decisionId}
                        data-testid="acceptance-decision-card"
                        data-decision-kind={decision.decision}
                        className="space-y-2 rounded-lg border border-border bg-muted/15 p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                              variant={
                                decision.decision === "approved"
                                  ? "success"
                                  : "error"
                              }
                              size="sm"
                            >
                              {decision.decision === "approved" ? (
                                <CheckCircle2Icon aria-hidden="true" />
                              ) : (
                                <XCircleIcon aria-hidden="true" />
                              )}
                              {decision.decision === "approved"
                                ? t(
                                    "tasks:execution.acceptance.decision.approved",
                                    { defaultValue: "Approved" },
                                  )
                                : t(
                                    "tasks:execution.acceptance.decision.rejected",
                                    { defaultValue: "Rejected" },
                                  )}
                            </Badge>
                            <Badge
                              variant="outline"
                              size="sm"
                              className="font-mono tabular-nums"
                            >
                              {decisionRound}
                            </Badge>
                            <span className="inline-flex items-center gap-1 font-medium text-foreground">
                              <UserCheckIcon
                                aria-hidden="true"
                                className="size-3.5 text-muted-foreground"
                              />
                              <span>
                                {decision.actorName ||
                                  t("tasks:execution.acceptance.unknownActor", {
                                    defaultValue: "Workspace member",
                                  })}
                              </span>
                            </span>
                          </div>

                          <div className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground tabular-nums">
                            <span>
                              {t("tasks:execution.acceptance.revisionLabel", {
                                revision: decision.statusRevision,
                                defaultValue: `rev #${decision.statusRevision}`,
                              })}
                            </span>
                            <time dateTime={decision.createdAt}>
                              {formatRelativeTimestamp(decision.createdAt)}
                            </time>
                          </div>
                        </div>

                        {decision.comment ? (
                          <p
                            data-testid="acceptance-decision-comment"
                            className="whitespace-pre-wrap break-words rounded-md border border-border/70 bg-background/80 px-2.5 py-2 leading-relaxed text-foreground"
                          >
                            {decision.comment}
                          </p>
                        ) : (
                          <p className="text-[11px] italic text-muted-foreground">
                            {t(
                              "tasks:execution.acceptance.decisions.noComment",
                              {
                                defaultValue: "No note attached.",
                              },
                            )}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center gap-1.5">
                          {hasDecisionPr && decisionPrSafe && decision.prUrl ? (
                            <a
                              href={decision.prUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent"
                            >
                              <GitPullRequestIcon
                                aria-hidden="true"
                                className="size-3"
                              />
                              <span>
                                {decision.prNumber != null
                                  ? `PR #${decision.prNumber}`
                                  : t("tasks:execution.delivery.openPr", {
                                      defaultValue: "Open GitHub PR",
                                    })}
                              </span>
                              <ExternalLinkIcon
                                aria-hidden="true"
                                className="size-3"
                              />
                            </a>
                          ) : hasDecisionPr && !decisionPrSafe ? (
                            <Badge variant="warning" size="sm">
                              <ShieldAlertIcon aria-hidden="true" />
                              {t("tasks:execution.delivery.unsafePrUrl", {
                                defaultValue: "Blocked invalid PR URL",
                              })}
                            </Badge>
                          ) : decision.prNumber != null ? (
                            <Badge
                              variant="outline"
                              size="sm"
                              className="font-mono"
                            >
                              PR #{decision.prNumber}
                            </Badge>
                          ) : null}

                          {decision.triggeredRework ? (
                            <Badge variant="warning" size="sm">
                              <RotateCcwIcon aria-hidden="true" />
                              {t(
                                "tasks:execution.acceptance.decision.reworkTriggered",
                                {
                                  defaultValue:
                                    "Rework auto-dispatch requested",
                                },
                              )}
                            </Badge>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </TabsContent>
          </Tabs>
        </div>
      ) : (
        <div
          data-testid="acceptance-no-candidate-empty"
          className="flex flex-col gap-2.5 rounded-xl border border-dashed border-border bg-muted/20 p-4 text-xs @lg/exec:flex-row @lg/exec:items-center @lg/exec:justify-between"
        >
          <div className="space-y-1">
            <p className="font-medium text-foreground">
              {t("tasks:execution.acceptance.emptyTitle", {
                defaultValue: "No delivery candidate recorded yet",
              })}
            </p>
            <p className="text-muted-foreground">
              {t("tasks:execution.acceptance.emptyDescription", {
                defaultValue:
                  "Dispatch a Developer or Architect run to produce a candidate commit and PR, then review the Diff, QA report, and acceptance controls here.",
              })}
            </p>
          </div>
          {canDispatch && onOpenDispatch ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="w-fit shrink-0"
              onClick={onOpenDispatch}
            >
              <PlayIcon aria-hidden="true" className="size-3" />
              {t("tasks:execution.actions.dispatch", {
                defaultValue: "Dispatch to Runtime",
              })}
            </Button>
          ) : null}
        </div>
      )}

      {/* Full-Lifecycle Traceable Timeline */}
      <AcceptanceTimeline
        timeline={acceptance.timeline}
        candidates={candidates}
        onInspectRun={onInspectRun}
      />

      {/* Decision Dialogs (always bound to currentCandidate) */}
      <ApproveAcceptanceDialog
        open={approveOpen}
        onOpenChange={setApproveOpen}
        workspaceId={workspaceId}
        projectId={projectId}
        taskId={taskId}
        candidate={currentCandidate}
        candidateLabel={currentRoundLabel || "C1"}
        statusRevision={task.statusRevision}
        isReloading={acceptanceQuery.isFetching}
        onReloadLatest={() => acceptanceQuery.refetch()}
        onApproved={(response) =>
          setLastOutcome({ kind: "approved", response })
        }
      />

      <RejectAcceptanceDialog
        open={rejectOpen}
        onOpenChange={setRejectOpen}
        workspaceId={workspaceId}
        projectId={projectId}
        taskId={taskId}
        candidate={currentCandidate}
        candidateLabel={currentRoundLabel || "C1"}
        statusRevision={task.statusRevision}
        isReloading={acceptanceQuery.isFetching}
        onReloadLatest={() => acceptanceQuery.refetch()}
        onRejected={(response) =>
          setLastOutcome({ kind: "rejected", response })
        }
      />
    </div>
  );
}
