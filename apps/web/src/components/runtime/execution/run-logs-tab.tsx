import {
  AlertTriangleIcon,
  ArrowDownToLineIcon,
  CheckCircle2Icon,
  CircleDotIcon,
  RefreshCwIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import type { TaskRun, TaskRunEvent } from "@/types/runtime";
import {
  extractMergedLogEntries,
  extractPhaseSteps,
  formatLogSeqRange,
  formatRelativeTimestamp,
} from "./run-event-utils";

type RunLogsTabProps = {
  run: TaskRun;
  events: readonly TaskRunEvent[];
  isLoadingMore: boolean;
  onLoadMore?: () => void;
};

export function RunLogsTab({
  run,
  events,
  isLoadingMore,
  onLoadMore,
}: RunLogsTabProps) {
  const { t } = useTranslation();
  const [autoScroll, setAutoScroll] = useState(true);
  const logViewportRef = useRef<HTMLDivElement | null>(null);

  const phases = useMemo(() => extractPhaseSteps(events), [events]);
  const logs = useMemo(() => extractMergedLogEntries(events), [events]);
  const rawLogCount = useMemo(
    () => logs.reduce((sum, entry) => sum + entry.eventCount, 0),
    [logs],
  );
  const hasTruncatedLog = useMemo(
    () => events.some((event) => event.truncated === true),
    [events],
  );
  const lastLoadedSeq = events.at(-1)?.seq ?? 0;
  const hasMoreEvents = run.lastAckedSeq > lastLoadedSeq;

  useEffect(() => {
    if (!autoScroll || !logViewportRef.current) return;
    logViewportRef.current.scrollTop = logViewportRef.current.scrollHeight;
  }, [autoScroll, logs.length, rawLogCount, lastLoadedSeq]);

  return (
    <div className="space-y-3" data-testid="run-logs-tab">
      {phases.length > 0 ? (
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-muted-foreground">
            {t("tasks:execution.logs.phaseTimeline", {
              defaultValue: "Phase timeline",
            })}
          </div>
          <ol className="relative space-y-1.5 border-l border-border pl-3.5">
            {phases.map((step, index) => {
              const isLatest = index === phases.length - 1;
              return (
                <li key={step.seq} className="relative text-xs">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "absolute -left-[18px] top-1 flex size-2.5 items-center justify-center rounded-full border bg-background",
                      isLatest
                        ? "border-info text-info"
                        : "border-success text-success",
                    )}
                  >
                    {isLatest ? (
                      <CircleDotIcon className="size-2" />
                    ) : (
                      <CheckCircle2Icon className="size-2" />
                    )}
                  </span>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="font-mono font-medium text-foreground">
                        {step.phase}
                      </span>
                      {step.title ? (
                        <span className="truncate text-foreground/85">
                          {step.title}
                        </span>
                      ) : null}
                      {step.status ? (
                        <Badge variant="outline" size="sm">
                          {step.status}
                        </Badge>
                      ) : null}
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                      #{step.seq} · {formatRelativeTimestamp(step.createdAt)}
                    </span>
                  </div>
                  {step.message ? (
                    <p className="mt-0.5 break-words text-[11px] text-muted-foreground">
                      {step.message}
                    </p>
                  ) : null}
                  {step.entries && step.entries.length > 0 ? (
                    <ul className="mt-1 space-y-0.5 rounded-md border border-border/70 bg-muted/30 px-2.5 py-1.5">
                      {step.entries.map((entry) => (
                        <li
                          key={`${step.seq}-plan-${entry.order}`}
                          className="flex items-start justify-between gap-2 text-[11px]"
                        >
                          <span className="min-w-0 break-words text-foreground/85">
                            {entry.content ?? "—"}
                          </span>
                          {entry.status ? (
                            <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                              {entry.status}
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}

      <div className="overflow-hidden rounded-lg border border-border bg-muted/35 dark:bg-code">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-3 py-1.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <TerminalIcon
              aria-hidden="true"
              className="size-3.5 text-muted-foreground"
            />
            <span>
              {t("tasks:execution.logs.outputTitle", {
                defaultValue: "Execution log",
              })}
            </span>
            <span
              data-testid="logs-count"
              className="font-mono text-[11px] text-muted-foreground tabular-nums"
            >
              {logs.length < rawLogCount
                ? `(${logs.length} / ${rawLogCount})`
                : `(${rawLogCount})`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {hasTruncatedLog ? (
              <Badge
                variant="warning"
                size="sm"
                data-testid="logs-truncated-badge"
              >
                <AlertTriangleIcon aria-hidden="true" className="size-3" />
                {t("tasks:execution.logs.truncatedNotice", {
                  defaultValue: "Log output truncated",
                })}
              </Badge>
            ) : null}

            {hasMoreEvents && onLoadMore ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={isLoadingMore}
                onClick={onLoadMore}
              >
                <RefreshCwIcon
                  aria-hidden="true"
                  className={cn("size-3", isLoadingMore && "animate-spin")}
                />
                {t("tasks:execution.logs.loadMore", {
                  defaultValue: "Load more events",
                })}
              </Button>
            ) : null}

            <Button
              type="button"
              size="xs"
              variant={autoScroll ? "secondary" : "ghost"}
              aria-pressed={autoScroll}
              onClick={() => setAutoScroll((prev) => !prev)}
            >
              <ArrowDownToLineIcon aria-hidden="true" className="size-3" />
              {t("tasks:execution.logs.autoScroll", {
                defaultValue: "Auto-scroll",
              })}
            </Button>
          </div>
        </div>

        <div
          ref={logViewportRef}
          className="max-h-72 overflow-y-auto px-3 py-2 font-mono text-xs leading-relaxed"
        >
          {logs.length === 0 ? (
            <p className="py-4 text-center font-sans text-xs text-muted-foreground">
              {t("tasks:execution.logs.empty", {
                defaultValue: "Waiting for runtime execution events…",
              })}
            </p>
          ) : (
            <div className="space-y-1.5">
              {logs.map((entry) => (
                <div
                  key={entry.seqStart}
                  data-testid="run-log-entry"
                  data-seq-start={entry.seqStart}
                  data-seq-end={entry.seqEnd}
                  className={cn(
                    "space-y-1 rounded-md px-2 py-1.5",
                    entry.level === "error" &&
                      "bg-destructive/8 text-destructive-foreground",
                    entry.level === "warn" &&
                      "bg-warning/8 text-warning-foreground",
                    entry.eventType === "message_delta" &&
                      entry.level === "info" &&
                      "border border-border/50 bg-background/60",
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span
                        data-testid="run-log-seq"
                        className="shrink-0 select-none text-[11px] text-muted-foreground/80 tabular-nums"
                      >
                        {formatLogSeqRange(entry.seqStart, entry.seqEnd)}
                      </span>
                      {entry.tool ? (
                        <Badge
                          variant="outline"
                          size="sm"
                          className="font-mono"
                        >
                          <WrenchIcon aria-hidden="true" className="size-2.5" />
                          {entry.tool}
                        </Badge>
                      ) : (
                        <Badge
                          variant={
                            entry.level === "error"
                              ? "error"
                              : entry.level === "warn"
                                ? "warning"
                                : "secondary"
                          }
                          size="sm"
                          className="font-mono"
                        >
                          {entry.eventType}
                        </Badge>
                      )}
                      {entry.status ? (
                        <span className="text-[11px] text-muted-foreground">
                          {entry.status}
                        </span>
                      ) : null}
                      {entry.truncated ? (
                        <span
                          data-testid="run-log-entry-truncated"
                          className="text-[10px] text-warning-foreground"
                        >
                          {t("tasks:execution.logs.entryTruncated", {
                            defaultValue: "[truncated]",
                          })}
                        </span>
                      ) : null}
                    </div>
                    <span
                      data-testid="run-log-timestamp"
                      className="shrink-0 text-[10px] text-muted-foreground/70 tabular-nums"
                    >
                      {formatRelativeTimestamp(entry.lastCreatedAt)}
                    </span>
                  </div>
                  <pre className="m-0 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/90">
                    {entry.text}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
