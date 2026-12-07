import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  ClipboardCheckIcon,
  CpuIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  GitPullRequestIcon,
  HistoryIcon,
  LockOpenIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  UserCheckIcon,
  XCircleIcon,
} from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isSafeHttpUrl } from "@/fetchers/runtime/runtime-http";
import { cn } from "@/lib/cn";
import type {
  AcceptanceCandidate,
  AcceptanceTimelineEntry,
} from "@/types/runtime";
import { formatRelativeTimestamp, shortSha } from "./run-event-utils";
import {
  DeliveryStatusBadge,
  RunRoleBadge,
  RunStatusBadge,
} from "./run-status-badge";

type AcceptanceTimelineProps = {
  timeline: readonly AcceptanceTimelineEntry[];
  candidates: readonly AcceptanceCandidate[];
  onInspectRun: (runId: string) => void;
};

function shortId(value: string | null | undefined): string {
  if (!value) return "—";
  return value.length <= 10 ? value : value.slice(0, 8);
}

function withEntryKeys(
  entries: readonly AcceptanceTimelineEntry[],
): Array<{ key: string; entry: AcceptanceTimelineEntry }> {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const base = `${entry.kind}:${entry.id}:${entry.at}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: count === 1 ? base : `${base}#${count}`, entry };
  });
}

function getMarkerAppearance(entry: AcceptanceTimelineEntry): {
  icon: typeof CpuIcon;
  ringClass: string;
} {
  switch (entry.kind) {
    case "run":
      return {
        icon: CpuIcon,
        ringClass: "border-info/40 bg-info/12 text-info-foreground",
      };
    case "rework_run":
      return {
        icon: RotateCcwIcon,
        ringClass: "border-warning/40 bg-warning/12 text-warning-foreground",
      };
    case "run_released":
      return {
        icon: LockOpenIcon,
        ringClass: "border-border bg-muted text-muted-foreground",
      };
    case "delivery":
      return {
        icon: GitPullRequestIcon,
        ringClass:
          entry.delivery.status === "failed"
            ? "border-destructive/40 bg-destructive/12 text-destructive-foreground"
            : "border-success/40 bg-success/12 text-success-foreground",
      };
    case "candidate":
      return {
        icon: GitCommitHorizontalIcon,
        ringClass: "border-primary/40 bg-primary/10 text-foreground",
      };
    case "review":
      return {
        icon: ClipboardCheckIcon,
        ringClass:
          entry.review.verdict === "approve" || entry.review.verdict === "pass"
            ? "border-success/40 bg-success/12 text-success-foreground"
            : "border-destructive/40 bg-destructive/12 text-destructive-foreground",
      };
    case "auto_rework_requested":
      return {
        icon: RotateCcwIcon,
        ringClass: "border-warning/40 bg-warning/12 text-warning-foreground",
      };
    case "circuit_breaker":
      return {
        icon: ShieldAlertIcon,
        ringClass:
          "border-destructive/50 bg-destructive/15 text-destructive-foreground",
      };
    case "human_decision":
      return {
        icon:
          entry.decision.decision === "approved"
            ? CheckCircle2Icon
            : XCircleIcon,
        ringClass:
          entry.decision.decision === "approved"
            ? "border-success/50 bg-success/15 text-success-foreground"
            : "border-destructive/50 bg-destructive/15 text-destructive-foreground",
      };
  }
}

export function AcceptanceTimeline({
  timeline,
  candidates,
  onInspectRun,
}: AcceptanceTimelineProps) {
  const { t } = useTranslation();

  const candidateRoundLabels = useMemo(() => {
    const map = new Map<string, string>();
    const total = candidates.length;
    candidates.forEach((candidate, index) => {
      map.set(candidate.candidateId, `C${total - index}`);
    });
    return map;
  }, [candidates]);

  const keyedEntries = useMemo(() => withEntryKeys(timeline), [timeline]);

  return (
    <section
      data-testid="acceptance-timeline"
      className="space-y-3 rounded-xl border border-border bg-card p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex items-center gap-2">
          <HistoryIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <h3 className="text-xs font-semibold text-foreground">
            {t("tasks:execution.acceptance.timeline.title", {
              defaultValue: "Full-Lifecycle Traceable Timeline",
            })}
          </h3>
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            ({timeline.length})
          </span>
        </div>
        <span className="text-[11px] text-muted-foreground">
          {t("tasks:execution.acceptance.timeline.orderHint", {
            defaultValue: "Chronological across all rounds",
          })}
        </span>
      </div>

      {keyedEntries.length === 0 ? (
        <p
          data-testid="acceptance-timeline-empty"
          className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-4 text-center text-xs text-muted-foreground"
        >
          {t("tasks:execution.acceptance.timeline.empty", {
            defaultValue:
              "No execution, delivery, review, or acceptance events have been recorded for this task yet.",
          })}
        </p>
      ) : (
        <ol className="relative space-y-2.5 before:absolute before:top-3 before:bottom-3 before:left-3 before:w-px before:bg-border">
          {keyedEntries.map(({ key, entry }) => {
            const { icon: Icon, ringClass } = getMarkerAppearance(entry);
            const roundBadge = (candidateId: string | null | undefined) => {
              if (!candidateId) return null;
              const label =
                candidateRoundLabels.get(candidateId) ?? shortId(candidateId);
              return (
                <Badge
                  variant="outline"
                  size="sm"
                  className="font-mono tabular-nums"
                >
                  {label}
                </Badge>
              );
            };

            return (
              <li
                key={key}
                data-testid="acceptance-timeline-item"
                data-timeline-kind={entry.kind}
                className="relative flex gap-3 pl-8"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute top-1 left-0 flex size-6 items-center justify-center rounded-full border",
                    ringClass,
                  )}
                >
                  <Icon className="size-3" />
                </span>

                <div className="min-w-0 flex-1 space-y-1.5 rounded-lg border border-border/80 bg-muted/20 px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      {entry.kind === "run" ? (
                        <>
                          <span className="font-medium text-foreground">
                            {t("tasks:execution.acceptance.timeline.run", {
                              defaultValue: "Run dispatched",
                            })}
                          </span>
                          <RunRoleBadge role={entry.run.role} />
                          <RunStatusBadge status={entry.run.status} />
                          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                            #{shortId(entry.run.runId)} · f{entry.run.fence}
                          </code>
                          {entry.run.resolvedAgent ? (
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {entry.run.resolvedAgent}
                            </span>
                          ) : null}
                          {entry.run.heterogeneousFallback ? (
                            <Badge variant="warning" size="sm">
                              {t(
                                "tasks:execution.reviews.sameAgentFallbackBadge",
                                {
                                  defaultValue: "Same-Agent Fallback",
                                },
                              )}
                            </Badge>
                          ) : null}
                        </>
                      ) : entry.kind === "rework_run" ? (
                        <>
                          <span className="font-medium text-foreground">
                            {t(
                              "tasks:execution.acceptance.timeline.reworkRun",
                              {
                                defaultValue: "Rework run started",
                              },
                            )}
                          </span>
                          <Badge
                            variant={
                              entry.source === "human_rejection"
                                ? "error"
                                : "warning"
                            }
                            size="sm"
                          >
                            {entry.source === "human_rejection"
                              ? t(
                                  "tasks:execution.acceptance.reworkSource.humanRejection",
                                  {
                                    defaultValue: "Human rejection",
                                  },
                                )
                              : t(
                                  "tasks:execution.acceptance.reworkSource.autoReview",
                                  {
                                    defaultValue: "Auto-review P0",
                                  },
                                )}
                          </Badge>
                          {roundBadge(entry.candidateId)}
                          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                            #{shortId(entry.runId)}
                          </code>
                        </>
                      ) : entry.kind === "run_released" ? (
                        <>
                          <span className="font-medium text-foreground">
                            {t(
                              "tasks:execution.acceptance.timeline.runReleased",
                              {
                                defaultValue: "Run lock released",
                              },
                            )}
                          </span>
                          <RunStatusBadge status={entry.status} />
                          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                            #{shortId(entry.runId)}
                          </code>
                        </>
                      ) : entry.kind === "delivery" ? (
                        <>
                          <span className="font-medium text-foreground">
                            {t("tasks:execution.acceptance.timeline.delivery", {
                              defaultValue: "GitHub delivery",
                            })}
                          </span>
                          <DeliveryStatusBadge status={entry.delivery.status} />
                          {roundBadge(entry.candidateId)}
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {entry.delivery.repoOwner}/{entry.delivery.repoName}
                          </span>
                        </>
                      ) : entry.kind === "candidate" ? (
                        <>
                          <span className="font-medium text-foreground">
                            {t(
                              "tasks:execution.acceptance.timeline.candidate",
                              {
                                defaultValue: "Candidate recorded",
                              },
                            )}
                          </span>
                          {roundBadge(entry.candidate.candidateId)}
                          <Badge variant="outline" size="sm">
                            {t(
                              `tasks:execution.candidateStatus.${entry.candidate.status}`,
                              {
                                defaultValue: entry.candidate.status.replace(
                                  /_/g,
                                  " ",
                                ),
                              },
                            )}
                          </Badge>
                          <code
                            title={entry.candidate.headCommit}
                            className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground"
                          >
                            {shortSha(entry.candidate.headCommit)}
                          </code>
                          {entry.candidate.sourceAgent ? (
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {entry.candidate.sourceAgent}
                            </span>
                          ) : null}
                        </>
                      ) : entry.kind === "review" ? (
                        <>
                          <span className="font-medium text-foreground">
                            {t("tasks:execution.acceptance.timeline.review", {
                              defaultValue: "Independent verification",
                            })}
                          </span>
                          <RunRoleBadge role={entry.review.role} />
                          {roundBadge(entry.review.candidateId)}
                          <Badge
                            variant={
                              entry.review.verdict === "approve" ||
                              entry.review.verdict === "pass"
                                ? "success"
                                : "error"
                            }
                            size="sm"
                          >
                            {t(
                              `tasks:execution.reviews.verdicts.${entry.review.verdict}`,
                              {
                                defaultValue: entry.review.verdict.replace(
                                  /_/g,
                                  " ",
                                ),
                              },
                            )}
                          </Badge>
                          {entry.review.role === "reviewer" ? (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] tabular-nums">
                              <Badge
                                variant={
                                  entry.review.p0Count > 0 ? "error" : "outline"
                                }
                                size="sm"
                              >
                                P0: {entry.review.p0Count}
                              </Badge>
                              <Badge
                                variant={
                                  entry.review.p1Count > 0
                                    ? "warning"
                                    : "outline"
                                }
                                size="sm"
                              >
                                P1: {entry.review.p1Count}
                              </Badge>
                              <Badge variant="secondary" size="sm">
                                P2: {entry.review.p2Count}
                              </Badge>
                            </span>
                          ) : null}
                        </>
                      ) : entry.kind === "auto_rework_requested" ? (
                        <>
                          <span className="font-medium text-warning-foreground">
                            {t(
                              "tasks:execution.acceptance.timeline.autoReworkRequested",
                              {
                                defaultValue: "Automatic P0 rework requested",
                              },
                            )}
                          </span>
                          {roundBadge(entry.candidateId)}
                          {entry.autoDispatchRequested ? (
                            <Badge variant="warning" size="sm">
                              {t(
                                "tasks:execution.acceptance.timeline.autoDispatchQueued",
                                {
                                  defaultValue: "Auto-dispatch queued",
                                },
                              )}
                            </Badge>
                          ) : null}
                        </>
                      ) : entry.kind === "circuit_breaker" ? (
                        <>
                          <span className="font-semibold text-destructive-foreground">
                            {t(
                              "tasks:execution.acceptance.timeline.circuitBreaker",
                              {
                                defaultValue:
                                  "Automatic review circuit breaker tripped",
                              },
                            )}
                          </span>
                          {roundBadge(entry.candidateId)}
                          <code className="rounded bg-destructive/15 px-1.5 py-0.5 font-mono text-[10px] text-destructive-foreground">
                            {entry.reason}
                          </code>
                        </>
                      ) : (
                        <>
                          <span className="font-semibold text-foreground">
                            {t(
                              "tasks:execution.acceptance.timeline.humanDecision",
                              {
                                defaultValue: "Human acceptance decision",
                              },
                            )}
                          </span>
                          <Badge
                            variant={
                              entry.decision.decision === "approved"
                                ? "success"
                                : "error"
                            }
                            size="sm"
                          >
                            {entry.decision.decision === "approved"
                              ? t(
                                  "tasks:execution.acceptance.decision.approved",
                                  {
                                    defaultValue: "Approved",
                                  },
                                )
                              : t(
                                  "tasks:execution.acceptance.decision.rejected",
                                  {
                                    defaultValue: "Rejected",
                                  },
                                )}
                          </Badge>
                          {roundBadge(entry.decision.candidateId)}
                          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                            <UserCheckIcon
                              aria-hidden="true"
                              className="size-3 shrink-0"
                            />
                            <span>
                              {entry.decision.actorName ||
                                t("tasks:execution.acceptance.unknownActor", {
                                  defaultValue: "Workspace member",
                                })}
                            </span>
                          </span>
                        </>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {entry.kind === "run" ||
                      entry.kind === "rework_run" ||
                      entry.kind === "run_released" ||
                      entry.kind === "review" ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          data-testid={`timeline-inspect-run-${
                            entry.kind === "run"
                              ? entry.run.runId
                              : entry.kind === "review"
                                ? entry.review.runId
                                : entry.runId
                          }`}
                          onClick={() =>
                            onInspectRun(
                              entry.kind === "run"
                                ? entry.run.runId
                                : entry.kind === "review"
                                  ? entry.review.runId
                                  : entry.runId,
                            )
                          }
                        >
                          <span>
                            {t(
                              "tasks:execution.acceptance.timeline.inspectRun",
                              {
                                defaultValue: "Inspect run",
                              },
                            )}
                          </span>
                          <ArrowUpRightIcon
                            aria-hidden="true"
                            className="size-3"
                          />
                        </Button>
                      ) : null}
                      <time
                        dateTime={entry.at}
                        className="font-mono text-[10px] text-muted-foreground tabular-nums"
                      >
                        {formatRelativeTimestamp(entry.at)}
                      </time>
                    </div>
                  </div>

                  {/* Detail lines per timeline kind */}
                  {entry.kind === "run_released" && entry.releaseReason ? (
                    <p className="text-[11px] break-words text-muted-foreground">
                      {entry.releaseReason}
                    </p>
                  ) : null}

                  {entry.kind === "delivery" ? (
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <GitBranchIcon
                          aria-hidden="true"
                          className="size-3 shrink-0"
                        />
                        <span>
                          {entry.delivery.baseBranch} ←{" "}
                          {entry.delivery.headBranch}
                        </span>
                      </span>
                      {shortSha(entry.delivery.headCommit) ? (
                        <span title={entry.delivery.headCommit}>
                          ({shortSha(entry.delivery.headCommit)})
                        </span>
                      ) : null}
                      {entry.delivery.prUrl &&
                      isSafeHttpUrl(entry.delivery.prUrl) ? (
                        <a
                          href={entry.delivery.prUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-sans font-medium text-foreground underline underline-offset-2 hover:text-primary"
                        >
                          <span>
                            {entry.delivery.prNumber != null
                              ? `PR #${entry.delivery.prNumber}`
                              : t("tasks:execution.delivery.openPr", {
                                  defaultValue: "Open GitHub PR",
                                })}
                          </span>
                          <ExternalLinkIcon
                            aria-hidden="true"
                            className="size-3"
                          />
                        </a>
                      ) : entry.delivery.prUrl ? (
                        <Badge variant="warning" size="sm">
                          <ShieldAlertIcon aria-hidden="true" />
                          {t("tasks:execution.delivery.unsafePrUrl", {
                            defaultValue: "Blocked invalid PR URL",
                          })}
                        </Badge>
                      ) : null}
                      {entry.delivery.errorCode ? (
                        <Badge variant="error" size="sm">
                          {entry.delivery.errorCode}
                        </Badge>
                      ) : null}
                    </div>
                  ) : null}

                  {entry.kind === "candidate" ? (
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                      {entry.candidate.branchName ? (
                        <span className="inline-flex items-center gap-1">
                          <GitBranchIcon
                            aria-hidden="true"
                            className="size-3 shrink-0"
                          />
                          <span>{entry.candidate.branchName}</span>
                        </span>
                      ) : null}
                      {entry.candidate.diffSummary ? (
                        <span className="inline-flex items-center gap-1.5 tabular-nums">
                          <span>
                            {t("tasks:execution.diff.filesChanged", {
                              count: entry.candidate.diffSummary.totalFiles,
                              defaultValue: `${entry.candidate.diffSummary.totalFiles} file(s) changed`,
                            })}
                          </span>
                          <span className="text-success-foreground">
                            +{entry.candidate.diffSummary.totalAdditions}
                          </span>
                          <span className="text-destructive-foreground">
                            -{entry.candidate.diffSummary.totalDeletions}
                          </span>
                        </span>
                      ) : null}
                      {entry.candidate.testSummary ? (
                        <Badge
                          variant={
                            entry.candidate.testSummary.passed
                              ? "success"
                              : "error"
                          }
                          size="sm"
                        >
                          {entry.candidate.testSummary.passed
                            ? t("tasks:execution.reviews.verdicts.pass", {
                                defaultValue: "Pass",
                              })
                            : t("tasks:execution.reviews.verdicts.fail", {
                                defaultValue: "Fail",
                              })}
                        </Badge>
                      ) : null}
                    </div>
                  ) : null}

                  {entry.kind === "review" ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {entry.review.sessionIsolated ? (
                        <Badge variant="success" size="sm">
                          <ShieldCheckIcon aria-hidden="true" />
                          {t("tasks:execution.reviews.sessionIsolated", {
                            defaultValue: "Isolated Session",
                          })}
                        </Badge>
                      ) : (
                        <Badge variant="error" size="sm">
                          <ShieldAlertIcon aria-hidden="true" />
                          {t("tasks:execution.reviews.sessionNotIsolated", {
                            defaultValue: "Session Not Isolated",
                          })}
                        </Badge>
                      )}
                      {entry.review.heterogeneous &&
                      !entry.review.heterogeneousFallback ? (
                        <Badge variant="info" size="sm">
                          {t("tasks:execution.reviews.heterogeneousBadge", {
                            defaultValue: "Heterogeneous",
                          })}
                          {entry.review.reviewerAgent
                            ? ` (${entry.review.reviewerAgent})`
                            : ""}
                        </Badge>
                      ) : entry.review.heterogeneousFallback ? (
                        <Badge variant="warning" size="sm">
                          <AlertTriangleIcon aria-hidden="true" />
                          {t("tasks:execution.reviews.sameAgentFallbackBadge", {
                            defaultValue: "Same-Agent Fallback",
                          })}
                          {entry.review.reviewerAgent
                            ? ` (${entry.review.reviewerAgent})`
                            : ""}
                        </Badge>
                      ) : entry.review.reviewerAgent ? (
                        <Badge
                          variant="outline"
                          size="sm"
                          className="font-mono"
                        >
                          {entry.review.reviewerAgent}
                        </Badge>
                      ) : null}
                    </div>
                  ) : null}

                  {entry.kind === "human_decision" ? (
                    <div className="space-y-1.5">
                      {entry.decision.comment ? (
                        <p className="whitespace-pre-wrap break-words rounded-md border border-border/70 bg-background/85 px-2.5 py-1.5 text-xs leading-relaxed text-foreground">
                          {entry.decision.comment}
                        </p>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                        {entry.decision.prUrl &&
                        isSafeHttpUrl(entry.decision.prUrl) ? (
                          <a
                            href={entry.decision.prUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2 hover:text-primary"
                          >
                            <GitPullRequestIcon
                              aria-hidden="true"
                              className="size-3"
                            />
                            <span>
                              {entry.decision.prNumber != null
                                ? `PR #${entry.decision.prNumber}`
                                : t("tasks:execution.delivery.openPr", {
                                    defaultValue: "Open GitHub PR",
                                  })}
                            </span>
                            <ExternalLinkIcon
                              aria-hidden="true"
                              className="size-3"
                            />
                          </a>
                        ) : entry.decision.prUrl ? (
                          <Badge variant="warning" size="sm">
                            <ShieldAlertIcon aria-hidden="true" />
                            {t("tasks:execution.delivery.unsafePrUrl", {
                              defaultValue: "Blocked invalid PR URL",
                            })}
                          </Badge>
                        ) : entry.decision.prNumber != null ? (
                          <Badge
                            variant="outline"
                            size="sm"
                            className="font-mono"
                          >
                            PR #{entry.decision.prNumber}
                          </Badge>
                        ) : null}

                        {entry.decision.triggeredRework ? (
                          <Badge variant="warning" size="sm">
                            <RotateCcwIcon aria-hidden="true" />
                            {t(
                              "tasks:execution.acceptance.decision.reworkTriggered",
                              {
                                defaultValue: "Rework auto-dispatch requested",
                              },
                            )}
                          </Badge>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
