import {
  AlertTriangleIcon,
  ArrowRightLeftIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FileTextIcon,
  GitCompareIcon,
  HistoryIcon,
  LayersIcon,
  LockIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  SquareIcon,
  UnlockIcon,
  XCircleIcon,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Markdown from "react-markdown";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { V2ApiError } from "@/fetchers/v2/v2-http";
import {
  useCancelDeliveryAttempt,
  useReconcileReleaseAttempt,
  useResumeTaskDelivery,
} from "@/hooks/mutations/v2";
import { useV2DeliveryReport } from "@/hooks/queries/v2";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import type {
  V2DeliveryReportDTO,
  V2NodeAttempt,
  V2ReviewEvidence,
  V2ReviewFinding,
} from "@/types/v2";
import {
  type FrozenAcceptanceSnapshot,
  V2AcceptanceDialog,
} from "./v2-acceptance-dialogs";
import {
  attemptStateBadgeTone,
  backendKindLabel,
  billingKindLabel,
  computeLineDiff,
  dataBoundaryLabel,
  dispositionBadgeTone,
  dispositionLabel,
  formatBytes,
  formatReportedTokenUsage,
  formatTimestamp,
  getBillingKindFromOwner,
  libraryKindLabel,
  resolveV2CodeLabel,
  resolveV2ErrorMessage,
  reviewVerdictBadgeTone,
  shortSha256,
  stageBadgeTone,
  stageLabel,
  V2_SAFE_MARKDOWN_COMPONENTS,
} from "./v2-formatters";
import { V2SwitchBackendDialog } from "./v2-switch-backend-dialog";
import { V2WorkflowGraphStrip } from "./v2-workflow-graph-strip";

type V2DeliveryReportPanelProps = {
  workspaceId: string;
  taskId: string;
  /** When set (e.g. inside a project-scoped page), scopes the query and blocks cross-project display. */
  fixedProjectId?: string;
  /** Optional preloaded report (primarily for controlled layouts or tests). */
  initialReport?: V2DeliveryReportDTO;
  compact?: boolean;
};

type ReportTab = "report" | "revisions" | "runtime" | "timeline";

function ReviewCard({
  review,
  historical = false,
}: {
  review: V2ReviewEvidence;
  historical?: boolean;
}) {
  const { t } = useTranslation();
  const proof = review.isolationProof ?? {};
  const isDirectApi = proof.mode === "direct_llm_api";
  const isAcp = proof.mode === "acp_runtime";
  const p0 = Array.isArray(review.findings?.p0) ? review.findings.p0 : [];
  const p1 = Array.isArray(review.findings?.p1) ? review.findings.p1 : [];
  const p2 = Array.isArray(review.findings?.p2) ? review.findings.p2 : [];

  const renderFindingList = (
    items: V2ReviewFinding[],
    severity: "P0" | "P1" | "P2",
  ) => {
    if (items.length === 0) return null;
    return (
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-foreground">
          {severity} ({items.length})
        </div>
        <ul className="space-y-1.5">
          {items.map((item, idx) => (
            <li
              key={`${severity}-${idx}`}
              className="rounded-md border border-border/80 bg-background/70 p-2 text-xs"
            >
              {item.location ? (
                <div className="font-mono text-[11px] text-muted-foreground">
                  {item.location}
                </div>
              ) : null}
              {item.scenario ? (
                <p className="mt-0.5 text-foreground">{item.scenario}</p>
              ) : null}
              {item.impact ? (
                <p className="mt-0.5 text-foreground/90">{item.impact}</p>
              ) : null}
              {item.note ? (
                <p className="mt-0.5 text-foreground/90">{item.note}</p>
              ) : null}
              {item.evidence ? (
                <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                  {item.evidence}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    );
  };

  return (
    <div
      data-testid={
        historical
          ? `v2-historical-review-${review.id}`
          : `v2-current-review-${review.id}`
      }
      className={cn(
        "space-y-2.5 rounded-lg border p-3 text-xs",
        historical
          ? "border-border/70 bg-muted/20 opacity-85"
          : "border-border bg-card",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={reviewVerdictBadgeTone(review.verdict)} size="sm">
            {t(`workspace:v2.review.verdicts.${review.verdict}`, {
              defaultValue: review.verdict,
            })}
          </Badge>
          {historical ? (
            <Badge variant="warning" size="sm">
              {t("workspace:v2.review.supersededBadge", {
                defaultValue: "Disqualified (prior revision)",
              })}
            </Badge>
          ) : null}
          {review.isIndependent ? (
            <Badge
              variant="info"
              size="sm"
              data-testid={`v2-isolation-proof-${review.id}`}
            >
              <ShieldCheckIcon aria-hidden="true" />
              {isDirectApi
                ? t("workspace:v2.review.isolationDirectApi", {
                    defaultValue: "Direct API fresh request chain",
                  })
                : isAcp
                  ? t("workspace:v2.review.isolationAcpSession", {
                      sessionId: shortSha256(
                        String(proof.acpSessionId ?? proof.requestId ?? ""),
                        12,
                      ),
                      defaultValue: `ACP isolated session ${shortSha256(String(proof.acpSessionId ?? proof.requestId ?? ""), 12)}`,
                    })
                  : t("workspace:v2.review.independentVerified", {
                      defaultValue: "Independent review verified",
                    })}
            </Badge>
          ) : (
            <Badge variant="error" size="sm">
              {t("workspace:v2.review.notIndependent", {
                defaultValue: "Not isolated",
              })}
            </Badge>
          )}
          {isAcp &&
          (proof.nodeId ||
            proof.resolvedAgent ||
            proof.producerSessionId ||
            proof.sessionIsolated !== undefined) ? (
            <span className="font-mono text-[10px] text-muted-foreground">
              {[
                proof.nodeId ? `node:${shortSha256(proof.nodeId, 10)}` : null,
                proof.resolvedAgent ? proof.resolvedAgent : null,
                proof.producerSessionId
                  ? `producer:${shortSha256(proof.producerSessionId, 8)}`
                  : null,
                proof.sessionIsolated === true ? "session-isolated" : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
          <span
            className={cn(
              review.p0Count > 0
                ? "font-semibold text-destructive-foreground"
                : "text-muted-foreground",
            )}
          >
            P0:{review.p0Count}
          </span>
          <span className="text-muted-foreground">P1:{review.p1Count}</span>
          <span className="text-muted-foreground">P2:{review.p2Count}</span>
          <span className="text-muted-foreground">
            · {formatTimestamp(review.createdAt)}
          </span>
        </div>
      </div>

      {review.findings?.summary ? (
        <p className="text-foreground/90 leading-relaxed">
          {review.findings.summary}
        </p>
      ) : null}

      <div className="space-y-2">
        {renderFindingList(p0, "P0")}
        {renderFindingList(p1, "P1")}
        {renderFindingList(p2, "P2")}
      </div>

      <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-border/60 pt-2 font-mono text-[11px] text-muted-foreground">
        <span>subject: {shortSha256(review.subjectRevisionId, 12)}</span>
        {proof.manifestDigest ? (
          <span>manifest: {shortSha256(String(proof.manifestDigest), 12)}</span>
        ) : null}
        {proof.model ? <span>model: {String(proof.model)}</span> : null}
      </div>
    </div>
  );
}

export function V2DeliveryReportPanel({
  workspaceId,
  taskId,
  fixedProjectId,
  initialReport,
  compact = false,
}: V2DeliveryReportPanelProps) {
  const { t } = useTranslation();
  const reconcileReasonId = useId();
  const reportQuery = useV2DeliveryReport(workspaceId, taskId, {
    enabled: !initialReport,
    projectId: fixedProjectId,
  });
  const isTerminalAccessError =
    !initialReport &&
    reportQuery.isError &&
    reportQuery.error instanceof V2ApiError &&
    (reportQuery.error.status === 403 || reportQuery.error.status === 404);
  const report = isTerminalAccessError
    ? null
    : (initialReport ?? reportQuery.data ?? null);

  const [activeTab, setActiveTab] = useState<ReportTab>("report");
  const [selectedRevisionId, setSelectedRevisionId] = useState<string | null>(
    null,
  );
  const [historicalReviewsOpen, setHistoricalReviewsOpen] = useState(false);

  const [acceptanceModal, setAcceptanceModal] = useState<{
    open: boolean;
    mode: "approve" | "reject";
    snapshot: FrozenAcceptanceSnapshot | null;
  }>({ open: false, mode: "approve", snapshot: null });
  const [switchModalOpen, setSwitchModalOpen] = useState(false);
  const [reconcileAttempt, setReconcileAttempt] =
    useState<V2NodeAttempt | null>(null);
  const [reconcileReason, setReconcileReason] = useState("");

  const projectId = report?.project.id ?? "";
  const resumeMutation = useResumeTaskDelivery(workspaceId, projectId);
  const cancelAttemptMutation = useCancelDeliveryAttempt(
    workspaceId,
    projectId,
  );
  const reconcileMutation = useReconcileReleaseAttempt(workspaceId, projectId);

  useEffect(() => {
    setActiveTab("report");
    setSelectedRevisionId(null);
    setHistoricalReviewsOpen(false);
    setSwitchModalOpen(false);
    setReconcileAttempt(null);
    setAcceptanceModal({ open: false, mode: "approve", snapshot: null });
  }, [taskId]);

  const displayedRevision = useMemo(() => {
    if (!report) return null;
    if (selectedRevisionId) {
      return (
        report.revisions.find((r) => r.revisionId === selectedRevisionId) ??
        report.currentCandidate ??
        report.revisions[0] ??
        null
      );
    }
    return report.currentCandidate ?? report.revisions[0] ?? null;
  }, [report, selectedRevisionId]);

  if (!initialReport && !isTerminalAccessError && reportQuery.isPending) {
    return (
      <div
        data-testid="v2-delivery-report-loading"
        className="space-y-3 rounded-xl border border-border bg-card p-4"
      >
        <Skeleton className="h-5 w-1/3" />
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (!report) {
    return (
      <Alert variant="error" data-testid="v2-delivery-report-error">
        <AlertTriangleIcon aria-hidden="true" />
        <AlertTitle className="text-xs">
          {isTerminalAccessError &&
          reportQuery.error instanceof V2ApiError &&
          reportQuery.error.status === 403
            ? t("workspace:v2.report.accessDeniedTitle", {
                defaultValue: "Access denied",
              })
            : isTerminalAccessError
              ? t("workspace:v2.report.notFoundTitle", {
                  defaultValue: "Delivery not found",
                })
              : t("workspace:v2.report.loadFailedTitle", {
                  defaultValue: "Could not load delivery report",
                })}
        </AlertTitle>
        <AlertDescription className="space-y-2 text-xs">
          <p>
            {resolveV2ErrorMessage(
              reportQuery.error,
              "workspace:v2.report.loadFailedBody",
              "Failed to load the delivery report for this task.",
              t,
            )}
          </p>
          {!initialReport ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void reportQuery.refetch()}
            >
              <RefreshCwIcon aria-hidden="true" className="size-3" />
              {t("common:error.tryAgain")}
            </Button>
          ) : null}
        </AlertDescription>
      </Alert>
    );
  }

  if (fixedProjectId && report.project.id !== fixedProjectId) {
    return (
      <Alert variant="error" data-testid="v2-delivery-report-project-mismatch">
        <AlertTriangleIcon aria-hidden="true" />
        <AlertTitle className="text-xs">
          {t("workspace:v2.report.notFoundTitle", {
            defaultValue: "Delivery not found",
          })}
        </AlertTitle>
        <AlertDescription className="text-xs">
          {t("workspace:v2.report.projectMismatchBody", {
            defaultValue:
              "This delivery task does not belong to the selected project and cannot be reviewed here.",
          })}
        </AlertDescription>
      </Alert>
    );
  }

  const {
    project,
    task,
    workflow,
    acceptanceCriteria,
    currentCandidate,
    revisions,
    diffFromPrevious,
    provenance,
    review,
    acceptance,
    attempts,
    availableBackendsForSwitch,
    dependencies,
    timeline,
  } = report;

  const hasUnreleasedAttempt = attempts.some((a) => !a.releasedAt);
  const currentNode = workflow.graphNodes.find(
    (n) => n.key === workflow.currentNodeKey,
  );
  const isCurrentNodeExecutable = Boolean(
    currentNode &&
      currentNode.kind !== "human_gate" &&
      !workflow.closedAt &&
      task.disposition !== "cancelled",
  );
  const canSwitchBackend = !hasUnreleasedAttempt && isCurrentNodeExecutable;
  const canResume = Boolean(acceptance.canResume);
  const resumeBlockedReason =
    !canResume && acceptance.resumeBlockedReason
      ? acceptance.resumeBlockedReason
      : null;

  const previousRevision = displayedRevision
    ? (revisions
        .filter((r) => r.revisionNo < displayedRevision.revisionNo)
        .sort((a, b) => b.revisionNo - a.revisionNo)[0] ?? null)
    : null;
  const activeRevisionDiff = displayedRevision
    ? displayedRevision.revisionId === currentCandidate?.revisionId
      ? diffFromPrevious
      : previousRevision?.contentText != null &&
          displayedRevision.contentText != null
        ? computeLineDiff(
            previousRevision.contentText,
            displayedRevision.contentText,
          )
        : null
    : null;

  const billingKind =
    getBillingKindFromOwner(provenance.billingOwner) ??
    provenance.actualBackendSnapshot?.billingKind ??
    null;
  const notReportedLabel = t("workspace:v2.provenance.usageNotReported", {
    defaultValue: "Not reported",
  });
  const reportedUsage = formatReportedTokenUsage(
    provenance.usage,
    notReportedLabel,
  );

  const openAcceptanceModal = (mode: "approve" | "reject") => {
    if (!currentCandidate) return;
    // Immediately freeze candidateRevisionId & expectedStatusRevision at dialog open time.
    setAcceptanceModal({
      open: true,
      mode,
      snapshot: {
        taskId: task.id,
        instanceId: workflow.instanceId,
        candidateRevisionId: currentCandidate.revisionId,
        candidateRevisionNo: currentCandidate.revisionNo,
        candidateSha256: currentCandidate.sha256,
        expectedStatusRevision: task.statusRevision,
      },
    });
  };

  const handleResume = async () => {
    try {
      await resumeMutation.mutateAsync({
        taskId: task.id,
        instanceId: workflow.instanceId,
      });
      toast.success(
        t("workspace:v2.runtime.resumedToast", {
          defaultValue: "Delivery resumed and queued for dispatch.",
        }),
      );
    } catch (error) {
      toast.error(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.runtime.resumeFailed",
          "Could not resume delivery.",
          t,
        ),
      );
    }
  };

  const handleCancelAttempt = async (attemptId: string) => {
    try {
      await cancelAttemptMutation.mutateAsync({
        taskId: task.id,
        attemptId,
      });
      toast.success(
        t("workspace:v2.runtime.cancelAttemptToast", {
          defaultValue: "Cancellation requested for active attempt.",
        }),
      );
    } catch (error) {
      toast.error(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.runtime.cancelAttemptFailed",
          "Could not cancel attempt.",
          t,
        ),
      );
    }
  };

  const handleReconcileSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!reconcileAttempt || !reconcileReason.trim()) return;
    try {
      await reconcileMutation.mutateAsync({
        taskId: task.id,
        attemptId: reconcileAttempt.id,
        reason: reconcileReason.trim(),
      });
      toast.success(
        t("workspace:v2.runtime.reconcileSuccessToast", {
          defaultValue: "Attempt lock released after human reconciliation.",
        }),
      );
      setReconcileAttempt(null);
      setReconcileReason("");
    } catch (error) {
      toast.error(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.runtime.reconcileFailed",
          "Could not release attempt lock.",
          t,
        ),
      );
    }
  };

  return (
    <section
      data-testid="v2-delivery-report-panel"
      className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-4"
    >
      {/* 1. Delivery Header & Pinned Workflow Strip */}
      <div className="space-y-3 border-b border-border pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {!project.hasRepoBinding ? (
                <Badge variant="secondary" size="sm">
                  {t("workspace:v2.report.repoLessProject", {
                    defaultValue: "Repo-less delivery",
                  })}
                </Badge>
              ) : null}
              <Badge variant={stageBadgeTone(task.stage)} size="sm">
                {stageLabel(task.stage, t)}
              </Badge>
              {task.disposition !== "normal" ? (
                <Badge
                  variant={dispositionBadgeTone(task.disposition)}
                  size="sm"
                  data-testid="v2-report-disposition-badge"
                >
                  {dispositionLabel(task.disposition, t)}
                  {task.dispositionReason
                    ? ` · ${resolveV2CodeLabel(task.dispositionReason, t)}`
                    : ""}
                </Badge>
              ) : null}
              <Badge variant="outline" size="sm" className="font-mono">
                {workflow.workflowKey} v{workflow.workflowVersion}
              </Badge>
            </div>
            <h2 className="text-base font-semibold tracking-tight text-foreground">
              {task.title}
            </h2>
            {task.description ? (
              <p className="max-w-[72ch] text-xs leading-relaxed text-muted-foreground">
                {task.description}
              </p>
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {canSwitchBackend ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="v2-open-switch-backend-btn"
                onClick={() => setSwitchModalOpen(true)}
              >
                <ArrowRightLeftIcon aria-hidden="true" className="size-3" />
                {t("workspace:v2.switchBackend.triggerButton", {
                  defaultValue: "Switch backend",
                })}
              </Button>
            ) : null}
            {canResume ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="v2-resume-delivery-btn"
                loading={resumeMutation.isPending}
                onClick={() => void handleResume()}
              >
                <PlayIcon aria-hidden="true" className="size-3" />
                {t("workspace:v2.runtime.resumeButton", {
                  defaultValue: "Resume / dispatch",
                })}
              </Button>
            ) : resumeBlockedReason ? (
              <Badge
                variant="secondary"
                size="sm"
                data-testid="v2-resume-blocked-reason"
              >
                {resolveV2CodeLabel(resumeBlockedReason, t)}
              </Badge>
            ) : null}
            {!initialReport ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                aria-label={t("workspace:v2.common.refresh", {
                  defaultValue: "Refresh",
                })}
                disabled={reportQuery.isFetching}
                onClick={() => void reportQuery.refetch()}
              >
                <RefreshCwIcon
                  aria-hidden="true"
                  className={cn(
                    "size-3.5",
                    reportQuery.isFetching && "animate-spin",
                  )}
                />
              </Button>
            ) : null}
          </div>
        </div>

        <V2WorkflowGraphStrip
          nodes={workflow.graphNodes}
          edges={workflow.graphEdges}
          attempts={attempts}
          currentNodeKey={workflow.currentNodeKey}
          closedAt={workflow.closedAt}
          disposition={task.disposition}
          reworkCounts={workflow.reworkCounts}
          compact={compact}
        />
      </div>

      {/* 2. Server-Locked Provenance Evidence Card */}
      <div
        data-testid="v2-provenance-evidence-card"
        className="space-y-3 rounded-lg border border-border bg-muted/30 p-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <LockIcon
              aria-hidden="true"
              className="size-3.5 text-muted-foreground"
            />
            <span>
              {t("workspace:v2.provenance.title", {
                defaultValue: "Server-locked provenance evidence",
              })}
            </span>
          </div>
          <Badge variant="outline" size="sm">
            <ShieldCheckIcon aria-hidden="true" />
            {t("workspace:v2.provenance.serverLockedBadge", {
              defaultValue: "Server-locked",
            })}
          </Badge>
        </div>

        <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 text-xs sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-0.5">
            <dt className="text-[11px] text-muted-foreground">
              {t("workspace:v2.provenance.candidateRevision", {
                defaultValue: "Candidate revision",
              })}
            </dt>
            <dd
              data-testid="v2-provenance-candidate"
              className="font-mono text-foreground tabular-nums"
            >
              {currentCandidate ? (
                <>
                  v{currentCandidate.revisionNo} ·{" "}
                  {shortSha256(currentCandidate.sha256)} ·{" "}
                  {formatBytes(currentCandidate.bytes)}
                </>
              ) : (
                t("workspace:v2.provenance.noCandidate", {
                  defaultValue: "Not produced yet",
                })
              )}
            </dd>
          </div>

          <div className="space-y-0.5">
            <dt className="text-[11px] text-muted-foreground">
              {t("workspace:v2.provenance.actualBackend", {
                defaultValue: "Actual execution backend",
              })}
            </dt>
            <dd className="text-foreground">
              {provenance.actualBackendSnapshot?.kind ? (
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">
                    {backendKindLabel(provenance.actualBackendSnapshot.kind, t)}
                  </span>
                  {provenance.actualBackendSnapshot.model ? (
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {provenance.actualBackendSnapshot.model}
                    </span>
                  ) : null}
                  {provenance.actualBackendSnapshot.runtimeNodeId ? (
                    <span className="font-mono text-[11px] text-muted-foreground">
                      @{provenance.actualBackendSnapshot.runtimeNodeId}
                    </span>
                  ) : null}
                </span>
              ) : (
                "—"
              )}
            </dd>
          </div>

          <div className="space-y-0.5">
            <dt className="text-[11px] text-muted-foreground">
              {t("workspace:v2.provenance.billingAndBoundary", {
                defaultValue: "Billing & data boundary",
              })}
            </dt>
            <dd className="flex flex-wrap items-center gap-1.5">
              {billingKind ? (
                <Badge variant="secondary" size="sm">
                  {billingKindLabel(billingKind, t)}
                </Badge>
              ) : (
                <span>—</span>
              )}
              {provenance.dataBoundary ? (
                <Badge variant="outline" size="sm">
                  {dataBoundaryLabel(provenance.dataBoundary, t)}
                </Badge>
              ) : null}
            </dd>
          </div>

          <div className="space-y-0.5">
            <dt className="text-[11px] text-muted-foreground">
              {t("workspace:v2.provenance.usageAndReads", {
                defaultValue: "Tokens & context reads",
              })}
            </dt>
            <dd className="space-y-0.5 font-mono text-[11px] text-foreground tabular-nums">
              <div data-testid="v2-provenance-usage">
                {reportedUsage ??
                  t("workspace:v2.provenance.usageNotReported", {
                    defaultValue: "Not reported",
                  })}
              </div>
              <div className="text-muted-foreground">
                {t("workspace:v2.provenance.contextReadsCount", {
                  count: provenance.contextReads.length,
                  defaultValue: `${provenance.contextReads.length} context read(s)`,
                })}
              </div>
            </dd>
          </div>
        </dl>

        {provenance.libraryVersions.length > 0 ? (
          <div className="border-t border-border/70 pt-2.5">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <BookOpenIcon aria-hidden="true" className="size-3" />
              <span>
                {t("workspace:v2.provenance.libraryRefs", {
                  defaultValue: "Referenced library documents",
                })}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {provenance.libraryVersions.map((lib) => (
                <Badge
                  key={lib.revisionId}
                  variant="outline"
                  size="sm"
                  className="font-normal"
                >
                  <span>{libraryKindLabel(lib.libraryKind, t)}</span>
                  <span className="font-medium text-foreground">
                    {lib.title}
                  </span>
                  <span className="font-mono text-muted-foreground">
                    v{lib.revisionNo} · {shortSha256(lib.sha256, 8)}
                  </span>
                </Badge>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {/* 3. Immutable Acceptance Action Bar */}
      <div
        data-testid="v2-acceptance-action-bar"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background/70 px-3.5 py-2.5"
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="text-xs font-medium text-foreground">
            {t("workspace:v2.acceptance.barTitle", {
              defaultValue: "Human acceptance gate",
            })}
          </div>
          {acceptance.blockedReason ? (
            <p
              data-testid="v2-acceptance-blocked-reason"
              className="text-xs text-muted-foreground"
            >
              {resolveV2CodeLabel(acceptance.blockedReason, t)}
            </p>
          ) : (
            <p className="text-xs text-success-foreground">
              {t("workspace:v2.acceptance.readyPrompt", {
                defaultValue:
                  "Independent review passed for the current candidate revision. Ready for your decision.",
              })}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="v2-reject-acceptance-btn"
            disabled={!acceptance.canReject || !currentCandidate}
            onClick={() => openAcceptanceModal("reject")}
          >
            <RotateCcwIcon aria-hidden="true" className="size-3.5" />
            {t("workspace:v2.acceptance.rejectButton", {
              defaultValue: "Reject & rework",
            })}
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="v2-approve-acceptance-btn"
            disabled={!acceptance.canApprove || !currentCandidate}
            onClick={() => openAcceptanceModal("approve")}
          >
            <CheckCircle2Icon aria-hidden="true" className="size-3.5" />
            {t("workspace:v2.acceptance.approveButton", {
              defaultValue: "Approve acceptance",
            })}
          </Button>
        </div>
      </div>

      {/* 4. Four Structured Tabs */}
      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as ReportTab)}
        className="gap-3"
      >
        <div className="overflow-x-auto">
          <TabsList
            aria-label={t("workspace:v2.report.tabsLabel", {
              defaultValue: "Delivery report sections",
            })}
            className="w-fit flex-nowrap"
          >
            <TabsTrigger
              value="report"
              data-testid="v2-tab-report"
              className="flex-none text-xs"
            >
              <FileTextIcon aria-hidden="true" className="size-3.5" />
              {t("workspace:v2.report.tabs.report", {
                defaultValue: "Delivery Report",
              })}
            </TabsTrigger>
            <TabsTrigger
              value="revisions"
              data-testid="v2-tab-revisions"
              className="flex-none text-xs"
            >
              <GitCompareIcon aria-hidden="true" className="size-3.5" />
              {t("workspace:v2.report.tabs.revisions", {
                defaultValue: "Revisions & Diff",
              })}
              <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                ({revisions.length})
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="runtime"
              data-testid="v2-tab-runtime"
              className="flex-none text-xs"
            >
              <LayersIcon aria-hidden="true" className="size-3.5" />
              {t("workspace:v2.report.tabs.runtime", {
                defaultValue: "Runs, Context & Dependencies",
              })}
              <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                ({attempts.length})
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="timeline"
              data-testid="v2-tab-timeline"
              className="flex-none text-xs"
            >
              <HistoryIcon aria-hidden="true" className="size-3.5" />
              {t("workspace:v2.report.tabs.timeline", {
                defaultValue: "Timeline",
              })}
            </TabsTrigger>
          </TabsList>
        </div>

        {/* Tab 1: Delivery Report (Default First Screen) */}
        <TabsContent value="report" className="space-y-4">
          {acceptanceCriteria.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-foreground">
                {t("workspace:v2.report.acceptanceCriteriaTitle", {
                  defaultValue: "Acceptance criteria",
                })}
              </h3>
              <ul className="space-y-1.5 rounded-lg border border-border bg-background/60 p-3 text-xs">
                {acceptanceCriteria.map((criterion, index) => (
                  <li key={`${index}-${criterion}`} className="flex gap-2">
                    <span className="font-mono text-muted-foreground tabular-nums">
                      {index + 1}.
                    </span>
                    <span className="text-foreground">{criterion}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-foreground">
                {t("workspace:v2.report.prdDocumentTitle", {
                  defaultValue: "Delivered PRD document",
                })}
              </h3>
              {currentCandidate ? (
                <span className="font-mono text-[11px] text-muted-foreground">
                  v{currentCandidate.revisionNo} ·{" "}
                  {shortSha256(currentCandidate.sha256)}
                </span>
              ) : null}
            </div>
            {currentCandidate?.contentText ? (
              <article
                data-testid="v2-prd-markdown"
                className={cn(
                  "max-w-[76ch] rounded-lg border border-border bg-background p-4 text-sm leading-relaxed text-foreground",
                  "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_h1]:mb-3 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:mt-4 [&_h3]:mb-1.5 [&_h3]:text-sm [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:ps-5 [&_p+p]:mt-2.5 [&_pre]:my-2.5 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted/70 [&_pre]:p-3 [&_ul]:list-disc [&_ul]:ps-5",
                )}
              >
                <Markdown components={V2_SAFE_MARKDOWN_COMPONENTS}>
                  {currentCandidate.contentText}
                </Markdown>
              </article>
            ) : (
              <div className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
                {t("workspace:v2.report.noPrdYet", {
                  defaultValue:
                    "No PRD candidate artifact has been produced for this delivery yet.",
                })}
              </div>
            )}
          </div>

          {/* Passed / Failed / Unverified Matrix */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-foreground">
                {t("workspace:v2.review.sectionTitle", {
                  defaultValue: "Verification & independent review",
                })}
              </h3>
              <Badge
                variant={review.qualifiedForAcceptance ? "success" : "warning"}
                size="sm"
                data-testid="v2-review-qualification-badge"
              >
                {review.qualifiedForAcceptance
                  ? t("workspace:v2.review.qualified", {
                      defaultValue: "Qualified for acceptance",
                    })
                  : resolveV2CodeLabel(review.qualificationReason, t)}
              </Badge>
            </div>

            {/* Unverified items explicitly locked from server */}
            {review.unverifiedItems.length > 0 ? (
              <div
                data-testid="v2-unverified-items"
                className="space-y-1.5 rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs"
              >
                <div className="font-medium text-warning-foreground">
                  {t("workspace:v2.review.unverifiedTitle", {
                    defaultValue: "Unverified items (server-declared)",
                  })}
                </div>
                <ul className="list-disc space-y-0.5 ps-4 text-foreground/90">
                  {review.unverifiedItems.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* Current revision reviews */}
            {review.currentRevisionReviews.length > 0 ? (
              <div className="space-y-2">
                {review.currentRevisionReviews.map((item) => (
                  <ReviewCard key={item.id} review={item} />
                ))}
              </div>
            ) : (
              <p className="rounded-lg border border-border bg-muted/20 p-3 text-xs text-muted-foreground">
                {t("workspace:v2.review.noCurrentReviews", {
                  defaultValue:
                    "No independent review evidence recorded for the current revision yet.",
                })}
              </p>
            )}

            {/* Historical disqualified reviews */}
            {review.historicalReviews.length > 0 ? (
              <Collapsible
                open={historicalReviewsOpen}
                onOpenChange={setHistoricalReviewsOpen}
                data-testid="v2-historical-reviews-section"
                className="rounded-lg border border-border bg-muted/20"
              >
                <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground">
                  <span>
                    {t("workspace:v2.review.historicalToggle", {
                      count: review.historicalReviews.length,
                      defaultValue: `Historical superseded reviews (${review.historicalReviews.length} — disqualified by revision change)`,
                    })}
                  </span>
                  {historicalReviewsOpen ? (
                    <ChevronDownIcon aria-hidden="true" className="size-3.5" />
                  ) : (
                    <ChevronRightIcon aria-hidden="true" className="size-3.5" />
                  )}
                </CollapsibleTrigger>
                <CollapsibleContent className="space-y-2 border-t border-border p-3">
                  {review.historicalReviews.map((item) => (
                    <ReviewCard key={item.id} review={item} historical />
                  ))}
                </CollapsibleContent>
              </Collapsible>
            ) : null}
          </div>

          {/* Immutable Human Decisions */}
          {acceptance.decisions.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-foreground">
                {t("workspace:v2.acceptance.historyTitle", {
                  defaultValue: "Immutable human decisions",
                })}
              </h3>
              <ul className="space-y-2">
                {acceptance.decisions.map((decision) => (
                  <li
                    key={decision.id}
                    className="rounded-lg border border-border bg-background/70 p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Badge
                          variant={
                            decision.decision === "approved"
                              ? "success"
                              : "warning"
                          }
                          size="sm"
                        >
                          {decision.decision === "approved"
                            ? t("workspace:v2.acceptance.approvedBadge", {
                                defaultValue: "Approved",
                              })
                            : t("workspace:v2.acceptance.rejectedBadge", {
                                defaultValue: "Rejected",
                              })}
                        </Badge>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {decision.fromStage} → {decision.toStage} · rev#
                          {decision.expectedStatusRevision}
                        </span>
                      </div>
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {formatTimestamp(decision.createdAt)}
                      </span>
                    </div>
                    {decision.reason ? (
                      <p className="mt-1.5 text-foreground/90">
                        {decision.reason}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </TabsContent>

        {/* Tab 2: Revisions & Line Diff */}
        <TabsContent value="revisions" className="space-y-4">
          {revisions.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("workspace:v2.revisions.empty", {
                defaultValue: "No artifact revisions recorded yet.",
              })}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5">
                {revisions.map((rev) => {
                  const selected =
                    displayedRevision?.revisionId === rev.revisionId;
                  const isCurrent =
                    currentCandidate?.revisionId === rev.revisionId;
                  return (
                    <Button
                      key={rev.revisionId}
                      type="button"
                      size="xs"
                      variant={selected ? "default" : "outline"}
                      onClick={() => setSelectedRevisionId(rev.revisionId)}
                    >
                      <span className="font-mono">v{rev.revisionNo}</span>
                      {isCurrent ? (
                        <span className="text-[10px] opacity-80">
                          (
                          {t("workspace:v2.revisions.currentTag", {
                            defaultValue: "current",
                          })}
                          )
                        </span>
                      ) : null}
                    </Button>
                  );
                })}
              </div>

              {displayedRevision && previousRevision && activeRevisionDiff ? (
                <div
                  data-testid="v2-revision-diff"
                  className="space-y-1.5 rounded-lg border border-border bg-background p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-foreground">
                      {t("workspace:v2.revisions.diffRangeTitle", {
                        fromVersion: previousRevision.revisionNo,
                        toVersion: displayedRevision.revisionNo,
                        startLine: activeRevisionDiff.startLine,
                        defaultValue: `Diff v${previousRevision.revisionNo} → v${displayedRevision.revisionNo} (from line ${activeRevisionDiff.startLine})`,
                      })}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums">
                      <span className="text-destructive-foreground">
                        -{activeRevisionDiff.removed.length}
                      </span>{" "}
                      <span className="text-success-foreground">
                        +{activeRevisionDiff.added.length}
                      </span>
                    </span>
                  </div>
                  <pre className="max-h-72 overflow-auto rounded-md bg-muted/40 p-2.5 font-mono text-[11px] leading-relaxed">
                    {activeRevisionDiff.removed.map((line, i) => (
                      <div
                        key={`rem-${i}`}
                        className="bg-destructive/10 px-1 text-destructive-foreground"
                      >
                        - {line}
                      </div>
                    ))}
                    {activeRevisionDiff.added.map((line, i) => (
                      <div
                        key={`add-${i}`}
                        className="bg-success/10 px-1 text-success-foreground"
                      >
                        + {line}
                      </div>
                    ))}
                  </pre>
                </div>
              ) : displayedRevision ? (
                <p
                  data-testid="v2-revision-diff-unavailable"
                  className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground"
                >
                  {!previousRevision
                    ? t("workspace:v2.revisions.initialNoDiff", {
                        version: displayedRevision.revisionNo,
                        defaultValue: `v${displayedRevision.revisionNo} is the initial revision; there is no earlier revision to compare.`,
                      })
                    : t("workspace:v2.revisions.diffUnavailableMissingText", {
                        fromVersion: previousRevision.revisionNo,
                        toVersion: displayedRevision.revisionNo,
                        defaultValue: `Diff v${previousRevision.revisionNo} → v${displayedRevision.revisionNo} is unavailable because text content is missing for one or both revisions.`,
                      })}
                </p>
              ) : null}

              {displayedRevision ? (
                <div className="space-y-2 rounded-lg border border-border bg-background p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-muted-foreground">
                    <span>
                      v{displayedRevision.revisionNo} ·{" "}
                      {shortSha256(displayedRevision.sha256, 16)} ·{" "}
                      {formatBytes(displayedRevision.bytes)}
                    </span>
                    <span>{formatTimestamp(displayedRevision.createdAt)}</span>
                  </div>
                  <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-muted/30 p-3 font-mono text-xs leading-relaxed text-foreground">
                    {displayedRevision.contentText ?? ""}
                  </pre>
                </div>
              ) : null}
            </>
          )}
        </TabsContent>

        {/* Tab 3: Runs, Context Manifest & Dependencies */}
        <TabsContent value="runtime" className="space-y-4">
          {/* Attempts */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-foreground">
              {t("workspace:v2.runtime.attemptsTitle", {
                defaultValue: "Node execution attempts",
              })}
            </h3>
            {attempts.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("workspace:v2.runtime.noAttempts", {
                  defaultValue: "No attempts dispatched yet.",
                })}
              </p>
            ) : (
              <ul className="space-y-2">
                {attempts.map((attempt) => {
                  const isLive = !attempt.releasedAt;
                  const canCancel =
                    isLive &&
                    (attempt.state === "queued" || attempt.state === "running");
                  return (
                    <li
                      key={attempt.id}
                      data-testid={`v2-attempt-${attempt.id}`}
                      className="space-y-2 rounded-lg border border-border bg-background/70 p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-medium text-foreground">
                            {attempt.nodeKey} #{attempt.attemptNo}
                          </span>
                          <Badge variant="outline" size="sm" className="font-mono">
                            fence {attempt.fence}
                          </Badge>
                          <Badge
                            variant={attemptStateBadgeTone(attempt.state)}
                            size="sm"
                          >
                            {attempt.state}
                          </Badge>
                          {isLive ? (
                            <Badge variant="warning" size="sm">
                              <LockIcon aria-hidden="true" />
                              {t("workspace:v2.runtime.liveLock", {
                                defaultValue: "Lock held",
                              })}
                            </Badge>
                          ) : null}
                          {attempt.reconcileRequired ? (
                            <Badge variant="error" size="sm">
                              {t("workspace:v2.runtime.reconcileRequired", {
                                defaultValue: "Reconciliation required",
                              })}
                            </Badge>
                          ) : null}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {canCancel ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              data-testid={`v2-cancel-attempt-${attempt.id}`}
                              loading={cancelAttemptMutation.isPending}
                              onClick={() => void handleCancelAttempt(attempt.id)}
                            >
                              <SquareIcon aria-hidden="true" className="size-3" />
                              {t("workspace:v2.runtime.cancelAttempt", {
                                defaultValue: "Cancel attempt",
                              })}
                            </Button>
                          ) : null}
                          {attempt.reconcileRequired ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="destructive"
                              data-testid={`v2-reconcile-attempt-${attempt.id}`}
                              onClick={() => {
                                setReconcileAttempt(attempt);
                                setReconcileReason("");
                              }}
                            >
                              <UnlockIcon aria-hidden="true" className="size-3" />
                              {t("workspace:v2.runtime.reconcileButton", {
                                defaultValue: "Verify & release lock",
                              })}
                            </Button>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted-foreground">
                        {attempt.actualBackendSnapshot?.kind ? (
                          <span>
                            {backendKindLabel(
                              attempt.actualBackendSnapshot.kind,
                              t,
                            )}
                            {attempt.actualBackendSnapshot.model
                              ? ` · ${attempt.actualBackendSnapshot.model}`
                              : ""}
                          </span>
                        ) : null}
                        <span>{dataBoundaryLabel(attempt.dataBoundary, t)}</span>
                        <span>{formatTimestamp(attempt.createdAt)}</span>
                      </div>

                      {attempt.errorCode || attempt.errorMessage ? (
                        <div className="rounded bg-destructive/8 px-2 py-1 font-mono text-[11px] text-destructive-foreground">
                          {attempt.errorCode ?? ""}
                          {attempt.errorMessage ? ` — ${attempt.errorMessage}` : ""}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Context Manifest 4 Trust Layers */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-foreground">
              {t("workspace:v2.runtime.contextManifestTitle", {
                defaultValue: "Context manifest & trust layers",
              })}
            </h3>
            {provenance.contextManifest ? (
              <div className="space-y-2 rounded-lg border border-border bg-background/70 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-muted-foreground">
                  <span className="flex flex-wrap items-center gap-2">
                    <span>
                      digest:{" "}
                      {shortSha256(provenance.contextManifest.manifestDigest)}
                    </span>
                    {(() => {
                      const budget = provenance.contextManifest.budget;
                      const hasUsed = typeof budget?.usedTokens === "number";
                      const hasMax =
                        typeof budget?.maxTotalTokens === "number";
                      const hasReserved =
                        typeof budget?.reservedOutputTokens === "number";
                      if (!hasUsed && !hasMax && !hasReserved) return null;
                      const usedStr = hasUsed
                        ? budget.usedTokens!.toLocaleString()
                        : "—";
                      const maxStr = hasMax
                        ? budget.maxTotalTokens!.toLocaleString()
                        : "—";
                      const estimatorStr =
                        typeof budget?.estimator === "string"
                          ? budget.estimator
                          : "estimate";
                      return (
                        <span data-testid="v2-manifest-budget-estimate">
                          {hasReserved
                            ? t(
                                "workspace:v2.runtime.manifestBudgetEstimateWithReserve",
                                {
                                  used: usedStr,
                                  max: maxStr,
                                  reserved:
                                    budget.reservedOutputTokens!.toLocaleString(),
                                  estimator: estimatorStr,
                                  defaultValue: `est. ${usedStr}/${maxStr} tok · reserve ${budget.reservedOutputTokens!.toLocaleString()} (${estimatorStr})`,
                                },
                              )
                            : t("workspace:v2.runtime.manifestBudgetEstimate", {
                                used: usedStr,
                                max: maxStr,
                                estimator: estimatorStr,
                                defaultValue: `est. ${usedStr}/${maxStr} tok (${estimatorStr})`,
                              })}
                        </span>
                      );
                    })()}
                  </span>
                  <span>
                    {dataBoundaryLabel(
                      provenance.contextManifest.dataDestination,
                      t,
                    )}
                  </span>
                </div>
                {Array.isArray(provenance.contextManifest.orderedEntries) &&
                provenance.contextManifest.orderedEntries.length > 0 ? (
                  <ul className="divide-y divide-border rounded-md border border-border">
                    {provenance.contextManifest.orderedEntries.map(
                      (entry, idx) => (
                        <li
                          key={`${entry.key ?? idx}-${entry.artifactRevisionId ?? idx}`}
                          className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            {entry.layer ? (
                              <Badge variant="secondary" size="sm">
                                {entry.layer}
                              </Badge>
                            ) : null}
                            <span className="font-mono text-foreground">
                              {entry.key ??
                                shortSha256(entry.artifactRevisionId, 12)}
                            </span>
                            {entry.truncated ? (
                              <Badge variant="warning" size="sm">
                                {t("workspace:v2.runtime.entryTruncated", {
                                  defaultValue: "Truncated",
                                })}
                              </Badge>
                            ) : null}
                          </div>
                          <span className="font-mono text-muted-foreground tabular-nums">
                            {entry.bytes !== undefined
                              ? formatBytes(entry.bytes)
                              : "—"}
                            {entry.sha256
                              ? ` · ${shortSha256(entry.sha256, 8)}`
                              : ""}
                            {entry.omittedReason
                              ? ` · omitted (${entry.omittedReason})`
                              : ""}
                          </span>
                        </li>
                      ),
                    )}
                  </ul>
                ) : null}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("workspace:v2.runtime.noManifest", {
                  defaultValue: "No context manifest compiled yet.",
                })}
              </p>
            )}
          </div>

          {/* Context Reads */}
          {provenance.contextReads.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-foreground">
                {t("workspace:v2.runtime.contextReadsTitle", {
                  defaultValue: "Verified context reads",
                })}
              </h3>
              <ul className="divide-y divide-border rounded-lg border border-border bg-background/70 text-[11px]">
                {provenance.contextReads.map((read) => (
                  <li
                    key={`${read.manifestId}-${read.seq}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 font-mono"
                  >
                    <span>
                      #{read.seq} · {shortSha256(read.artifactRevisionId, 12)}
                      {read.section ? ` (${read.section})` : ""}
                    </span>
                    <span className="text-muted-foreground tabular-nums">
                      {formatBytes(read.bytes)} ·{" "}
                      {shortSha256(read.fragmentSha256, 8)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Dependencies */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-foreground">
              {t("workspace:v2.runtime.dependenciesTitle", {
                defaultValue: "Upstream & downstream dependency contracts",
              })}
            </h3>
            {dependencies.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("workspace:v2.runtime.noDependencies", {
                  defaultValue: "No dependency contracts attached.",
                })}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {dependencies.map((dep) => {
                  const isUpstream = dep.downstreamTaskId === task.id;
                  return (
                    <li
                      key={dep.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background/70 px-3 py-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                        <Badge variant="outline" size="sm">
                          {isUpstream
                            ? t("workspace:v2.runtime.upstream", {
                                defaultValue: "Upstream",
                              })
                            : t("workspace:v2.runtime.downstream", {
                                defaultValue: "Downstream",
                              })}
                        </Badge>
                        <span>
                          {isUpstream
                            ? dep.upstreamTaskId
                            : dep.downstreamTaskId}
                        </span>
                        <span className="text-muted-foreground">
                          port:{dep.outputPort} · {dep.unlockOn}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Badge
                          variant={
                            dep.status === "satisfied" ? "success" : "warning"
                          }
                          size="sm"
                        >
                          {dep.status}
                        </Badge>
                        {dep.satisfiedRevisionId ? (
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {shortSha256(dep.satisfiedRevisionId, 10)}
                          </span>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </TabsContent>

        {/* Tab 4: Chronological Timeline */}
        <TabsContent value="timeline" className="space-y-2">
          {timeline.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("workspace:v2.timeline.empty", {
                defaultValue: "No timeline events recorded yet.",
              })}
            </p>
          ) : (
            <ol className="space-y-2 border-l border-border pl-4">
              {timeline.map((item, idx) => (
                <li
                  key={`${item.type}-${item.at}-${idx}`}
                  className="relative space-y-0.5 text-xs"
                >
                  <span
                    aria-hidden="true"
                    className="absolute -left-[21px] top-1.5 size-2 rounded-full border border-border bg-background"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-medium text-foreground">
                      {item.type}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground tabular-nums">
                      <ClockIcon aria-hidden="true" className="size-3" />
                      {formatTimestamp(item.at)}
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </TabsContent>
      </Tabs>

      {/* Drift-proof Acceptance Dialog */}
      <V2AcceptanceDialog
        open={acceptanceModal.open}
        mode={acceptanceModal.mode}
        workspaceId={workspaceId}
        projectId={projectId}
        snapshot={acceptanceModal.snapshot}
        onClose={() =>
          setAcceptanceModal((prev) => ({ ...prev, open: false }))
        }
        onRefreshReport={() => reportQuery.refetch()}
      />

      {/* Manual Switch Backend Dialog */}
      {workflow.currentNodeKey ? (
        <V2SwitchBackendDialog
          open={switchModalOpen}
          workspaceId={workspaceId}
          projectId={projectId}
          taskId={task.id}
          instanceId={workflow.instanceId}
          nodeKey={workflow.currentNodeKey}
          nodeKind={currentNode?.kind}
          revisions={revisions}
          availableBackends={availableBackendsForSwitch}
          onClose={() => setSwitchModalOpen(false)}
        />
      ) : null}

      {/* Reconcile Release Lock Dialog */}
      <Dialog
        open={Boolean(reconcileAttempt)}
        onOpenChange={(next) => !next && setReconcileAttempt(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <XCircleIcon
                aria-hidden="true"
                className="size-4 text-destructive-foreground"
              />
              {t("workspace:v2.runtime.reconcileDialogTitle", {
                defaultValue: "Verify and release attempt lock",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("workspace:v2.runtime.reconcileDialogDescription", {
                defaultValue:
                  "Confirm you have verified the remote process has stopped. Releasing the lock allows resuming or switching backends.",
              })}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleReconcileSubmit}>
            <DialogPanel className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor={reconcileReasonId} className="text-xs font-medium">
                  {t("workspace:v2.runtime.reconcileReasonLabel", {
                    defaultValue: "Verification note (required)",
                  })}
                </Label>
                <Textarea
                  id={reconcileReasonId}
                  rows={3}
                  required
                  value={reconcileReason}
                  onChange={(e) => setReconcileReason(e.target.value)}
                  placeholder={t(
                    "workspace:v2.runtime.reconcileReasonPlaceholder",
                    {
                      defaultValue:
                        "Confirmed remote execution terminated cleanly...",
                    },
                  )}
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setReconcileAttempt(null)}
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                size="sm"
                variant="destructive"
                loading={reconcileMutation.isPending}
                disabled={!reconcileReason.trim()}
              >
                {t("workspace:v2.runtime.reconcileConfirm", {
                  defaultValue: "Release lock",
                })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
