import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClockIcon,
  TerminalIcon,
  XCircleIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import type { RunTestResultData } from "@/types/runtime";
import { formatDurationMs } from "./run-event-utils";

type RunTestTabProps = {
  testSummary: RunTestResultData | null;
};

export function RunTestTab({ testSummary }: RunTestTabProps) {
  const { t } = useTranslation();

  if (!testSummary) {
    return (
      <div
        data-testid="run-test-empty"
        className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground"
      >
        {t("tasks:execution.test.empty", {
          defaultValue:
            "No self-test execution result was recorded for this run.",
        })}
      </div>
    );
  }

  const durationLabel = formatDurationMs(testSummary.durationMs);
  const isInterrupted = testSummary.exitCode === null;
  const isSuccess = !isInterrupted && testSummary.exitCode === 0;

  return (
    <div className="space-y-3" data-testid="run-test-tab">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <TerminalIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <code className="min-w-0 truncate font-mono text-foreground">
            {testSummary.command}
          </code>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {isInterrupted ? (
            <Badge
              variant="warning"
              size="sm"
              data-testid="test-exit-code-badge"
            >
              <AlertTriangleIcon aria-hidden="true" className="size-3" />
              {t("tasks:execution.test.exitInterrupted", {
                defaultValue: "Interrupted",
              })}
            </Badge>
          ) : isSuccess ? (
            <Badge
              variant="success"
              size="sm"
              data-testid="test-exit-code-badge"
            >
              <CheckCircle2Icon aria-hidden="true" className="size-3" />
              {t("tasks:execution.test.exitCode", {
                code: testSummary.exitCode,
                defaultValue: `exit ${testSummary.exitCode}`,
              })}
            </Badge>
          ) : (
            <Badge variant="error" size="sm" data-testid="test-exit-code-badge">
              <XCircleIcon aria-hidden="true" className="size-3" />
              {t("tasks:execution.test.exitCode", {
                code: testSummary.exitCode,
                defaultValue: `exit ${testSummary.exitCode}`,
              })}
            </Badge>
          )}

          {durationLabel ? (
            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground tabular-nums">
              <ClockIcon aria-hidden="true" className="size-3" />
              {durationLabel}
            </span>
          ) : null}
        </div>
      </div>

      {testSummary.outputTruncated ? (
        <div
          data-testid="test-output-truncated"
          className="flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/8 px-3 py-1.5 text-xs text-warning-foreground"
        >
          <AlertTriangleIcon aria-hidden="true" className="size-3.5 shrink-0" />
          <span>
            {t("tasks:execution.test.outputTruncated", {
              defaultValue:
                "Self-test output exceeded the summary byte limit and was truncated.",
            })}
          </span>
        </div>
      ) : null}

      <div className="overflow-hidden rounded-lg border border-border bg-muted/35 dark:bg-code">
        <pre className="m-0 max-h-72 overflow-y-auto whitespace-pre-wrap break-words px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground/90">
          {testSummary.outputSummary ||
            t("tasks:execution.test.noOutput", {
              defaultValue: "(no command output)",
            })}
        </pre>
      </div>
    </div>
  );
}
