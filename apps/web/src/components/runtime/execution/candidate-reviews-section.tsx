import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClipboardCheckIcon,
  GitCommitHorizontalIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  XCircleIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/cn";
import type {
  CandidateReview,
  CandidateReviewVerdict,
  QaCheckItem,
  ReviewP0Finding,
  ReviewP1Finding,
  ReviewP2Finding,
  TaskCandidate,
} from "@/types/runtime";
import { formatRelativeTimestamp, shortSha } from "./run-event-utils";
import { RunRoleBadge } from "./run-status-badge";

type CandidateReviewTarget = Pick<TaskCandidate, "candidateId" | "headCommit">;

type CandidateReviewsSectionProps = {
  reviews: readonly CandidateReview[];
  candidates: readonly CandidateReviewTarget[];
  currentCandidate: CandidateReviewTarget | null;
  hideScopeFilter?: boolean;
  embedded?: boolean;
};

type ReviewScopeFilter = "current" | "all";

const VERDICT_BADGE_VARIANT: Record<
  CandidateReviewVerdict,
  "success" | "error" | "warning" | "secondary"
> = {
  approve: "success",
  pass: "success",
  request_changes: "error",
  fail: "error",
  parse_failed: "error",
  failed: "error",
};

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function asStringField(
  record: Record<string, unknown>,
  key: string,
): string | null {
  const value = record[key];
  return isNonEmptyString(value) ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractP0Findings(
  findings: Record<string, unknown>,
): ReviewP0Finding[] {
  const raw = findings.p0;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is ReviewP0Finding =>
      isRecord(item) &&
      typeof item.location === "string" &&
      typeof item.scenario === "string" &&
      typeof item.impact === "string" &&
      typeof item.evidence === "string",
  );
}

function extractP1Findings(
  findings: Record<string, unknown>,
): ReviewP1Finding[] {
  const raw = findings.p1;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is ReviewP1Finding =>
      isRecord(item) &&
      typeof item.location === "string" &&
      typeof item.impact === "string" &&
      typeof item.evidence === "string",
  );
}

function extractP2Findings(
  findings: Record<string, unknown>,
): ReviewP2Finding[] {
  const raw = findings.p2;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is ReviewP2Finding =>
      isRecord(item) &&
      typeof item.location === "string" &&
      typeof item.note === "string",
  );
}

function extractQaChecks(
  findings: Record<string, unknown>,
  key: "positiveChecks" | "negativeChecks",
): QaCheckItem[] {
  const raw = findings[key];
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is QaCheckItem =>
      isRecord(item) &&
      typeof item.name === "string" &&
      typeof item.passed === "boolean" &&
      typeof item.detail === "string",
  );
}

function extractEvidence(findings: Record<string, unknown>): string[] {
  const raw = findings.evidence;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => isNonEmptyString(item));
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

function shortSessionId(sessionId: string | null | undefined): string {
  if (!sessionId) return "—";
  const trimmed = sessionId.trim();
  if (trimmed.length <= 14) return trimmed;
  return `${trimmed.slice(0, 12)}…`;
}

export function CandidateReviewsSection({
  reviews,
  candidates,
  currentCandidate,
  hideScopeFilter = false,
  embedded = false,
}: CandidateReviewsSectionProps) {
  const { t } = useTranslation();

  const candidateById = useMemo(
    () => new Map(candidates.map((item) => [item.candidateId, item])),
    [candidates],
  );

  const currentCandidateReviews = useMemo(
    () =>
      currentCandidate
        ? reviews.filter(
            (review) => review.candidateId === currentCandidate.candidateId,
          )
        : [],
    [currentCandidate, reviews],
  );

  const hasMultipleCandidates =
    candidates.length > 1 ||
    (currentCandidate !== null &&
      reviews.some(
        (review) => review.candidateId !== currentCandidate.candidateId,
      ));

  const defaultFilter: ReviewScopeFilter =
    currentCandidate && currentCandidateReviews.length > 0 ? "current" : "all";

  const [scopeFilter, setScopeFilter] =
    useState<ReviewScopeFilter>(defaultFilter);

  const currentCandidateId = currentCandidate?.candidateId ?? null;
  const currentCandidateReviewCount = currentCandidateReviews.length;

  useEffect(() => {
    setScopeFilter(
      currentCandidateId !== null && currentCandidateReviewCount > 0
        ? "current"
        : "all",
    );
  }, [currentCandidateId, currentCandidateReviewCount]);

  const visibleReviews =
    !hideScopeFilter && scopeFilter === "current" && currentCandidate
      ? currentCandidateReviews
      : reviews;

  if (reviews.length === 0 && !currentCandidate && !embedded) {
    return null;
  }

  return (
    <section
      data-testid="candidate-reviews-section"
      className={cn(
        "space-y-2.5",
        !embedded && "rounded-xl border border-border bg-card p-3.5",
      )}
    >
      {!embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <ClipboardCheckIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <h3 className="text-xs font-semibold text-foreground">
              {t("tasks:execution.reviews.title", {
                defaultValue: "Review & QA Findings",
              })}
            </h3>
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              ({visibleReviews.length}
              {!hideScopeFilter &&
              scopeFilter === "current" &&
              reviews.length !== visibleReviews.length
                ? `/${reviews.length}`
                : ""}
              )
            </span>
          </div>

          {!hideScopeFilter && hasMultipleCandidates ? (
            <div
              role="group"
              aria-label={t("tasks:execution.reviews.filterGroupLabel", {
                defaultValue: "Filter review history",
              })}
              className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5"
            >
              <button
                type="button"
                data-testid="reviews-filter-current"
                aria-pressed={scopeFilter === "current"}
                onClick={() => setScopeFilter("current")}
                className={cn(
                  "rounded-md px-2 py-1 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  scopeFilter === "current"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("tasks:execution.reviews.filterCurrent", {
                  defaultValue: "Current Candidate",
                })}
              </button>
              <button
                type="button"
                data-testid="reviews-filter-all"
                aria-pressed={scopeFilter === "all"}
                onClick={() => setScopeFilter("all")}
                className={cn(
                  "rounded-md px-2 py-1 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  scopeFilter === "all"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("tasks:execution.reviews.filterAll", {
                  defaultValue: "All History",
                })}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {visibleReviews.length === 0 ? (
        <p
          data-testid="candidate-reviews-empty"
          className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-3 text-xs text-muted-foreground"
        >
          {scopeFilter === "current" && reviews.length > 0
            ? t("tasks:execution.reviews.emptyCurrentCandidate", {
                defaultValue:
                  "No review or QA findings have been recorded for the current candidate yet.",
              })
            : t("tasks:execution.reviews.empty", {
                defaultValue:
                  "No structured review or QA reports have been recorded for this task yet.",
              })}
        </p>
      ) : (
        <div className="space-y-3">
          {visibleReviews.map((review) => {
            const candidate = candidateById.get(review.candidateId) ?? null;
            const findingsRecord = isRecord(review.findings)
              ? review.findings
              : {};
            const summary = asStringField(findingsRecord, "summary");
            const parseError =
              asStringField(findingsRecord, "parseError") ??
              asStringField(findingsRecord, "reason");
            const p0Items = extractP0Findings(findingsRecord);
            const p1Items = extractP1Findings(findingsRecord);
            const p2Items = extractP2Findings(findingsRecord);
            const positiveChecks = extractQaChecks(
              findingsRecord,
              "positiveChecks",
            );
            const negativeChecks = extractQaChecks(
              findingsRecord,
              "negativeChecks",
            );
            const evidenceItems = extractEvidence(findingsRecord);

            const showSeverityPills =
              review.role === "reviewer" ||
              review.p0Count > 0 ||
              review.p1Count > 0 ||
              review.p2Count > 0;

            return (
              <article
                key={review.reviewId}
                data-testid="candidate-review-card"
                data-review-id={review.reviewId}
                data-review-role={review.role}
                data-review-verdict={review.verdict}
                className="space-y-2.5 rounded-lg border border-border bg-muted/15 p-3"
              >
                {/* Header row: Role, Round, Verdict, Severity counts, Timestamp */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <RunRoleBadge role={review.role} />
                    <Badge
                      variant="outline"
                      size="sm"
                      data-testid="review-round-badge"
                      className="font-mono tabular-nums"
                    >
                      {t("tasks:execution.reviews.round", {
                        round: review.reviewRound,
                        defaultValue: `#${review.reviewRound}`,
                      })}
                    </Badge>
                    <Badge
                      variant={VERDICT_BADGE_VARIANT[review.verdict]}
                      size="sm"
                      data-testid="review-verdict-badge"
                      data-verdict={review.verdict}
                    >
                      {t(`tasks:execution.reviews.verdicts.${review.verdict}`, {
                        defaultValue: review.verdict.replace(/_/g, " "),
                      })}
                    </Badge>
                    {candidate?.headCommit ? (
                      <span
                        title={candidate.headCommit}
                        className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                      >
                        <GitCommitHorizontalIcon
                          aria-hidden="true"
                          className="size-3 shrink-0"
                        />
                        {shortSha(candidate.headCommit)}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {showSeverityPills ? (
                      <div
                        data-testid="review-severity-counts"
                        className="flex items-center gap-1 font-mono text-[10px] tabular-nums"
                      >
                        <Badge
                          variant={review.p0Count > 0 ? "error" : "outline"}
                          size="sm"
                        >
                          P0: {review.p0Count}
                        </Badge>
                        <Badge
                          variant={review.p1Count > 0 ? "warning" : "outline"}
                          size="sm"
                        >
                          P1: {review.p1Count}
                        </Badge>
                        <Badge variant="secondary" size="sm">
                          P2: {review.p2Count}
                        </Badge>
                      </div>
                    ) : null}
                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {formatRelativeTimestamp(review.createdAt)}
                    </span>
                  </div>
                </div>

                {/* Audit Proof row: Session Isolation + Heterogeneity */}
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {review.sessionIsolated ? (
                    <Badge
                      variant="success"
                      size="sm"
                      data-testid="review-session-isolation-badge"
                      data-session-isolated="true"
                      title={
                        review.reviewerSessionId && review.developerSessionId
                          ? `${review.reviewerSessionId} !== ${review.developerSessionId}`
                          : undefined
                      }
                    >
                      <ShieldCheckIcon aria-hidden="true" />
                      <span>
                        {t("tasks:execution.reviews.sessionIsolated", {
                          defaultValue: "Isolated Session",
                        })}
                      </span>
                      {review.reviewerSessionId && review.developerSessionId ? (
                        <span className="font-mono opacity-90">
                          ({shortSessionId(review.reviewerSessionId)} ≠{" "}
                          {shortSessionId(review.developerSessionId)})
                        </span>
                      ) : null}
                    </Badge>
                  ) : (
                    <Badge
                      variant="error"
                      size="sm"
                      data-testid="review-session-isolation-badge"
                      data-session-isolated="false"
                      title={
                        review.reviewerSessionId || review.developerSessionId
                          ? `${review.reviewerSessionId ?? "—"} / ${review.developerSessionId ?? "—"}`
                          : undefined
                      }
                    >
                      <ShieldAlertIcon aria-hidden="true" />
                      <span>
                        {t("tasks:execution.reviews.sessionNotIsolated", {
                          defaultValue: "Session Not Isolated",
                        })}
                      </span>
                    </Badge>
                  )}

                  {review.heterogeneous && !review.heterogeneousFallback ? (
                    <Badge
                      variant="info"
                      size="sm"
                      data-testid="review-heterogeneity-badge"
                      data-heterogeneous="true"
                    >
                      <span>
                        {t("tasks:execution.reviews.heterogeneousBadge", {
                          defaultValue: "Heterogeneous",
                        })}
                      </span>
                      {review.reviewerAgent ? (
                        <span className="font-mono opacity-90">
                          ({review.reviewerAgent}
                          {review.sourceAgent
                            ? ` vs ${review.sourceAgent}`
                            : ""}
                          )
                        </span>
                      ) : null}
                    </Badge>
                  ) : review.heterogeneousFallback ? (
                    <Badge
                      variant="warning"
                      size="sm"
                      data-testid="review-heterogeneity-badge"
                      data-heterogeneous="false"
                      data-fallback="true"
                    >
                      <AlertTriangleIcon aria-hidden="true" />
                      <span>
                        {t("tasks:execution.reviews.sameAgentFallbackBadge", {
                          defaultValue: "Same-Agent Fallback",
                        })}
                      </span>
                      {review.reviewerAgent ? (
                        <span className="font-mono opacity-90">
                          ({review.reviewerAgent})
                        </span>
                      ) : null}
                    </Badge>
                  ) : review.reviewerAgent ? (
                    <Badge variant="outline" size="sm" className="font-mono">
                      {review.reviewerAgent}
                    </Badge>
                  ) : null}
                </div>

                {/* Fail-closed alerts */}
                {review.verdict === "parse_failed" ? (
                  <Alert
                    variant="error"
                    data-testid="review-parse-failed-alert"
                  >
                    <AlertTriangleIcon aria-hidden="true" />
                    <AlertTitle className="text-xs">
                      {t("tasks:execution.reviews.parseFailedTitle", {
                        defaultValue:
                          "Structured report validation failed (fail-closed)",
                      })}
                    </AlertTitle>
                    <AlertDescription className="text-xs">
                      <span className="text-destructive-foreground">
                        {t("tasks:execution.reviews.parseFailedBody", {
                          defaultValue:
                            "The agent output did not satisfy the required structured JSON contract. Workflow routing halted instead of advancing.",
                        })}
                      </span>
                      {parseError ? (
                        <code
                          data-testid="review-parse-error-detail"
                          className="block rounded bg-destructive/10 px-2 py-1 font-mono text-[11px] break-words text-destructive-foreground"
                        >
                          {parseError}
                        </code>
                      ) : null}
                    </AlertDescription>
                  </Alert>
                ) : !review.sessionIsolated ? (
                  <Alert
                    variant="error"
                    data-testid="review-session-not-isolated-alert"
                  >
                    <ShieldAlertIcon aria-hidden="true" />
                    <AlertTitle className="text-xs">
                      {t("tasks:execution.reviews.sessionNotIsolatedTitle", {
                        defaultValue:
                          "Review rejected: ACP session was not isolated",
                      })}
                    </AlertTitle>
                    <AlertDescription className="text-xs text-destructive-foreground">
                      {t("tasks:execution.reviews.sessionNotIsolatedBody", {
                        defaultValue:
                          "The review run reused a prior ACP session ID or failed to report a fresh session. Workflow progression halted to enforce write/review separation.",
                      })}
                    </AlertDescription>
                  </Alert>
                ) : review.verdict === "failed" ? (
                  <Alert variant="error" data-testid="review-failed-alert">
                    <AlertTriangleIcon aria-hidden="true" />
                    <AlertDescription className="text-xs text-destructive-foreground">
                      {parseError ??
                        t("tasks:execution.reviews.failedBody", {
                          defaultValue:
                            "This review run failed before producing a valid verdict.",
                        })}
                    </AlertDescription>
                  </Alert>
                ) : null}

                {/* Plain-text summary */}
                {summary ? (
                  <p
                    data-testid="review-summary-text"
                    className="text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground"
                  >
                    {summary}
                  </p>
                ) : null}

                {/* Reviewer structured P0 / P1 / P2 sections */}
                {p0Items.length > 0 ? (
                  <div
                    data-testid="review-p0-section"
                    className="space-y-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-2.5"
                  >
                    <h4 className="text-[11px] font-semibold text-destructive-foreground">
                      {t("tasks:execution.reviews.p0Heading", {
                        count: p0Items.length,
                        defaultValue: `P0 — Must Fix (${p0Items.length})`,
                      })}
                    </h4>
                    <ul className="space-y-2">
                      {withOccurrenceKeys(
                        p0Items,
                        (item) =>
                          `${item.location}:${item.scenario}:${item.impact}:${item.evidence}`,
                      ).map(({ key, item }) => (
                        <li
                          key={key}
                          className="space-y-1 rounded-md border border-destructive/20 bg-background/80 p-2 text-xs"
                        >
                          <p className="font-mono text-[11px] font-semibold break-all text-foreground">
                            {item.location}
                          </p>
                          <p className="break-words text-foreground">
                            <span className="font-medium text-muted-foreground">
                              {t("tasks:execution.reviews.fieldScenario", {
                                defaultValue: "Scenario:",
                              })}{" "}
                            </span>
                            {item.scenario}
                          </p>
                          <p className="break-words text-foreground">
                            <span className="font-medium text-muted-foreground">
                              {t("tasks:execution.reviews.fieldImpact", {
                                defaultValue: "Impact:",
                              })}{" "}
                            </span>
                            {item.impact}
                          </p>
                          <p className="break-words text-muted-foreground">
                            <span className="font-medium">
                              {t("tasks:execution.reviews.fieldEvidence", {
                                defaultValue: "Evidence:",
                              })}{" "}
                            </span>
                            <span className="font-mono text-[11px] text-foreground/90">
                              {item.evidence}
                            </span>
                          </p>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {p1Items.length > 0 ? (
                  <div
                    data-testid="review-p1-section"
                    className="space-y-1.5 rounded-lg border border-warning/30 bg-warning/5 p-2.5"
                  >
                    <h4 className="text-[11px] font-semibold text-warning-foreground">
                      {t("tasks:execution.reviews.p1Heading", {
                        count: p1Items.length,
                        defaultValue: `P1 — Evaluate (${p1Items.length})`,
                      })}
                    </h4>
                    <ul className="space-y-2">
                      {withOccurrenceKeys(
                        p1Items,
                        (item) =>
                          `${item.location}:${item.impact}:${item.evidence}`,
                      ).map(({ key, item }) => (
                        <li
                          key={key}
                          className="space-y-1 rounded-md border border-warning/20 bg-background/80 p-2 text-xs"
                        >
                          <p className="font-mono text-[11px] font-semibold break-all text-foreground">
                            {item.location}
                          </p>
                          <p className="break-words text-foreground">
                            <span className="font-medium text-muted-foreground">
                              {t("tasks:execution.reviews.fieldImpact", {
                                defaultValue: "Impact:",
                              })}{" "}
                            </span>
                            {item.impact}
                          </p>
                          <p className="break-words text-muted-foreground">
                            <span className="font-medium">
                              {t("tasks:execution.reviews.fieldEvidence", {
                                defaultValue: "Evidence:",
                              })}{" "}
                            </span>
                            <span className="font-mono text-[11px] text-foreground/90">
                              {item.evidence}
                            </span>
                          </p>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {p2Items.length > 0 ? (
                  <div
                    data-testid="review-p2-section"
                    className="space-y-1.5 rounded-lg border border-border bg-muted/25 p-2.5"
                  >
                    <h4 className="text-[11px] font-semibold text-muted-foreground">
                      {t("tasks:execution.reviews.p2Heading", {
                        count: p2Items.length,
                        defaultValue: `P2 — Note (${p2Items.length})`,
                      })}
                    </h4>
                    <ul className="space-y-1.5">
                      {withOccurrenceKeys(
                        p2Items,
                        (item) => `${item.location}:${item.note}`,
                      ).map(({ key, item }) => (
                        <li
                          key={key}
                          className="space-y-0.5 rounded-md border border-border/70 bg-background/80 p-2 text-xs"
                        >
                          <p className="font-mono text-[11px] font-medium break-all text-foreground">
                            {item.location}
                          </p>
                          <p className="break-words text-muted-foreground">
                            {item.note}
                          </p>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {/* QA structured Positive Checks, Negative Checks & Evidence */}
                {review.role === "qa" && positiveChecks.length > 0 ? (
                  <div
                    data-testid="qa-positive-checks"
                    className="space-y-1.5 rounded-lg border border-border bg-background/70 p-2.5"
                  >
                    <h4 className="text-[11px] font-semibold text-foreground">
                      {t("tasks:execution.reviews.qaPositiveChecks", {
                        count: positiveChecks.length,
                        defaultValue: `Positive Checks (${positiveChecks.length})`,
                      })}
                    </h4>
                    <ul className="space-y-1.5">
                      {withOccurrenceKeys(
                        positiveChecks,
                        (check) => `pos:${check.name}:${check.detail}`,
                      ).map(({ key, item: check }) => (
                        <li
                          key={key}
                          className="flex items-start gap-2 rounded-md border border-border/70 bg-muted/20 p-2 text-xs"
                        >
                          {check.passed ? (
                            <CheckCircle2Icon
                              aria-hidden="true"
                              className="mt-0.5 size-3.5 shrink-0 text-success"
                            />
                          ) : (
                            <XCircleIcon
                              aria-hidden="true"
                              className="mt-0.5 size-3.5 shrink-0 text-destructive"
                            />
                          )}
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium break-words text-foreground">
                                {check.name}
                              </span>
                              <Badge
                                variant={check.passed ? "success" : "error"}
                                size="sm"
                              >
                                {check.passed
                                  ? t("tasks:execution.reviews.verdicts.pass", {
                                      defaultValue: "Pass",
                                    })
                                  : t("tasks:execution.reviews.verdicts.fail", {
                                      defaultValue: "Fail",
                                    })}
                              </Badge>
                            </div>
                            <p className="break-words text-muted-foreground">
                              {check.detail}
                            </p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {review.role === "qa" && negativeChecks.length > 0 ? (
                  <div
                    data-testid="qa-negative-checks"
                    className="space-y-1.5 rounded-lg border border-border bg-background/70 p-2.5"
                  >
                    <h4 className="text-[11px] font-semibold text-foreground">
                      {t("tasks:execution.reviews.qaNegativeChecks", {
                        count: negativeChecks.length,
                        defaultValue: `Negative Checks (${negativeChecks.length})`,
                      })}
                    </h4>
                    <ul className="space-y-1.5">
                      {withOccurrenceKeys(
                        negativeChecks,
                        (check) => `neg:${check.name}:${check.detail}`,
                      ).map(({ key, item: check }) => (
                        <li
                          key={key}
                          className="flex items-start gap-2 rounded-md border border-border/70 bg-muted/20 p-2 text-xs"
                        >
                          {check.passed ? (
                            <CheckCircle2Icon
                              aria-hidden="true"
                              className="mt-0.5 size-3.5 shrink-0 text-success"
                            />
                          ) : (
                            <XCircleIcon
                              aria-hidden="true"
                              className="mt-0.5 size-3.5 shrink-0 text-destructive"
                            />
                          )}
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium break-words text-foreground">
                                {check.name}
                              </span>
                              <Badge
                                variant={check.passed ? "success" : "error"}
                                size="sm"
                              >
                                {check.passed
                                  ? t("tasks:execution.reviews.verdicts.pass", {
                                      defaultValue: "Pass",
                                    })
                                  : t("tasks:execution.reviews.verdicts.fail", {
                                      defaultValue: "Fail",
                                    })}
                              </Badge>
                            </div>
                            <p className="break-words text-muted-foreground">
                              {check.detail}
                            </p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {review.role === "qa" && evidenceItems.length > 0 ? (
                  <div
                    data-testid="qa-evidence-list"
                    className="space-y-1.5 rounded-lg border border-border bg-background/70 p-2.5"
                  >
                    <h4 className="text-[11px] font-semibold text-foreground">
                      {t("tasks:execution.reviews.qaEvidence", {
                        count: evidenceItems.length,
                        defaultValue: `Evidence (${evidenceItems.length})`,
                      })}
                    </h4>
                    <ul className="space-y-1">
                      {withOccurrenceKeys(
                        evidenceItems,
                        (entry) => `ev:${entry}`,
                      ).map(({ key, item: entry }) => (
                        <li
                          key={key}
                          className="rounded bg-muted/40 px-2 py-1 font-mono text-[11px] whitespace-pre-wrap break-words text-foreground/90"
                        >
                          {entry}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
