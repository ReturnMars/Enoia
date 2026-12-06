import {
  AlertTriangleIcon,
  FileCode2Icon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
} from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/cn";
import type { RunDiffData } from "@/types/runtime";
import { shortSha } from "./run-event-utils";

type RunDiffTabProps = {
  diff: RunDiffData | null;
};

function getFileStatusStyle(status: string): {
  code: string;
  className: string;
} {
  const normalized = status.trim().toUpperCase();
  if (normalized.startsWith("A")) {
    return {
      code: "A",
      className:
        "border-success/30 bg-success/10 text-success-foreground dark:bg-success/16",
    };
  }
  if (normalized.startsWith("D")) {
    return {
      code: "D",
      className:
        "border-destructive/30 bg-destructive/10 text-destructive-foreground dark:bg-destructive/16",
    };
  }
  if (normalized.startsWith("R")) {
    return {
      code: "R",
      className:
        "border-info/30 bg-info/10 text-info-foreground dark:bg-info/16",
    };
  }
  return {
    code: normalized.slice(0, 1) || "M",
    className:
      "border-warning/30 bg-warning/10 text-warning-foreground dark:bg-warning/16",
  };
}

function classifyDiffLine(
  line: string,
): "add" | "del" | "hunk" | "header" | "context" {
  if (
    line.startsWith("diff --git") ||
    line.startsWith("+++") ||
    line.startsWith("---") ||
    line.startsWith("index ")
  ) {
    return "header";
  }
  if (line.startsWith("@@")) {
    return "hunk";
  }
  if (line.startsWith("+")) {
    return "add";
  }
  if (line.startsWith("-")) {
    return "del";
  }
  return "context";
}

export function RunDiffTab({ diff }: RunDiffTabProps) {
  const { t } = useTranslation();

  const patchLines = useMemo(
    () =>
      diff?.patchSummary
        ? diff.patchSummary.split("\n").map((text, offset) => ({
            lineNumber: offset + 1,
            text,
            kind: classifyDiffLine(text),
          }))
        : [],
    [diff?.patchSummary],
  );

  if (!diff) {
    return (
      <div
        data-testid="run-diff-empty"
        className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground"
      >
        {t("tasks:execution.diff.empty", {
          defaultValue: "No code diff summary has been reported for this run.",
        })}
      </div>
    );
  }

  const baseShort = shortSha(diff.baseCommit);
  const headShort = shortSha(diff.headCommit);

  return (
    <div className="space-y-3" data-testid="run-diff-tab">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <FileCode2Icon
              aria-hidden="true"
              className="size-3.5 text-muted-foreground"
            />
            {t("tasks:execution.diff.filesChanged", {
              count: diff.totalFiles,
              defaultValue: `${diff.totalFiles} file(s) changed`,
            })}
          </span>
          <span className="font-mono font-medium text-success-foreground tabular-nums">
            +{diff.totalAdditions}
          </span>
          <span className="font-mono font-medium text-destructive-foreground tabular-nums">
            -{diff.totalDeletions}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
          {diff.branchName ? (
            <span className="inline-flex max-w-48 items-center gap-1 truncate">
              <GitBranchIcon aria-hidden="true" className="size-3 shrink-0" />
              <span className="truncate">{diff.branchName}</span>
            </span>
          ) : null}
          {baseShort ? (
            <span className="inline-flex items-center gap-1">
              <GitCommitHorizontalIcon
                aria-hidden="true"
                className="size-3 shrink-0"
              />
              <span>
                {baseShort}
                {headShort ? ` → ${headShort}` : ""}
              </span>
            </span>
          ) : null}
        </div>
      </div>

      {diff.filesTruncated || diff.patchTruncated ? (
        <div
          data-testid="diff-truncation-notice"
          className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/30 bg-warning/8 px-3 py-2 text-xs text-warning-foreground"
        >
          <AlertTriangleIcon aria-hidden="true" className="size-3.5 shrink-0" />
          <div className="flex flex-wrap items-center gap-1.5">
            {diff.filesTruncated ? (
              <Badge variant="warning" size="sm">
                {t("tasks:execution.diff.filesTruncated", {
                  defaultValue: "File list truncated",
                })}
              </Badge>
            ) : null}
            {diff.patchTruncated ? (
              <Badge variant="warning" size="sm">
                {t("tasks:execution.diff.patchTruncated", {
                  defaultValue: "Patch preview truncated",
                })}
              </Badge>
            ) : null}
          </div>
        </div>
      ) : null}

      {diff.files.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-border">
          <ul className="divide-y divide-border">
            {diff.files.map((file) => {
              const style = getFileStatusStyle(file.status);
              return (
                <li
                  key={`${file.status}:${file.path}`}
                  className="flex items-center justify-between gap-2 bg-card px-3 py-1.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge
                      variant="outline"
                      size="sm"
                      className={cn(
                        "w-5 justify-center font-mono font-semibold",
                        style.className,
                      )}
                    >
                      {style.code}
                    </Badge>
                    <span className="min-w-0 truncate font-mono text-foreground">
                      {file.path}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
                    <span className="text-success-foreground">
                      +{file.additions}
                    </span>
                    <span className="text-destructive-foreground">
                      -{file.deletions}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {patchLines.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-border bg-muted/35 dark:bg-code">
          <div className="max-h-80 overflow-x-auto overflow-y-auto py-2 font-mono text-xs leading-5">
            {patchLines.map((line) => (
              <div
                key={`diff-line-${line.lineNumber}`}
                data-diff-line={line.kind}
                className={cn(
                  "whitespace-pre px-3",
                  line.kind === "add" &&
                    "bg-success/12 text-success-foreground dark:bg-success/18",
                  line.kind === "del" &&
                    "bg-destructive/12 text-destructive-foreground dark:bg-destructive/18",
                  line.kind === "hunk" &&
                    "bg-info/10 text-info-foreground dark:bg-info/16",
                  line.kind === "header" &&
                    "font-semibold text-muted-foreground",
                  line.kind === "context" && "text-foreground/85",
                )}
              >
                {line.text || " "}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
