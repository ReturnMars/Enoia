import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { GithubIcon } from "@/components/icons/github-icon";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isSafeHttpUrl } from "@/fetchers/runtime/runtime-http";
import { resolveRunExecutionErrorMessage } from "@/hooks/mutations/runtime/runtime-error";
import { useRetryRunDelivery } from "@/hooks/mutations/runtime/use-retry-run-delivery";
import { toast } from "@/lib/toast";
import type { RunDelivery, TaskRun } from "@/types/runtime";
import { formatRelativeTimestamp, shortSha } from "./run-event-utils";
import { DeliveryStatusBadge } from "./run-status-badge";

type RunDeliveryCardProps = {
  workspaceId: string;
  projectId: string;
  taskId: string;
  run: TaskRun;
  delivery: RunDelivery | null;
};

export function RunDeliveryCard({
  workspaceId,
  projectId,
  taskId,
  run,
  delivery,
}: RunDeliveryCardProps) {
  const { t } = useTranslation();
  const retryMutation = useRetryRunDelivery();

  if (!delivery) {
    return (
      <div
        data-testid="run-delivery-empty"
        className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground"
      >
        {run.role === "reviewer" || run.role === "qa"
          ? t("tasks:execution.delivery.readOnlyNoDelivery", {
              defaultValue:
                "Read-only reviewer and QA runs do not push branches or open pull requests.",
            })
          : run.resultSummary?.hasCommits === false
            ? t("tasks:execution.delivery.noCommits", {
                defaultValue:
                  "This run completed without new commits, so no GitHub branch or PR was created.",
              })
            : t("tasks:execution.delivery.empty", {
                defaultValue:
                  "No GitHub delivery has been staged for this run yet.",
              })}
      </div>
    );
  }

  const canRetry =
    run.status === "succeeded" &&
    (delivery.status === "pending" ||
      delivery.status === "pushed" ||
      delivery.status === "failed");

  const hasPrUrl = Boolean(delivery.prUrl);
  const prUrlIsSafe = isSafeHttpUrl(delivery.prUrl);

  const handleRetry = async () => {
    if (!canRetry || retryMutation.isPending) return;
    try {
      const result = await retryMutation.mutateAsync({
        workspaceId,
        projectId,
        taskId,
        runId: run.runId,
      });
      if (result.delivery.status === "pr_created") {
        toast.success(
          t("tasks:execution.toasts.deliverySucceeded", {
            defaultValue: "GitHub pull request created.",
          }),
        );
      } else if (result.delivery.status === "failed") {
        toast.error(
          result.delivery.errorMessage ||
            t("tasks:execution.toasts.deliveryRetryStillFailed", {
              defaultValue: "GitHub delivery retry failed.",
            }),
        );
      } else {
        toast.success(
          t("tasks:execution.toasts.deliveryRetried", {
            defaultValue: "GitHub delivery status updated.",
          }),
        );
      }
    } catch (error) {
      toast.error(
        resolveRunExecutionErrorMessage(
          error,
          "tasks:execution.toasts.deliveryRetryFailed",
          "Could not retry GitHub delivery.",
          t,
        ),
      );
    }
  };

  return (
    <div
      data-testid="run-delivery-card"
      className="space-y-3 rounded-lg border border-border bg-card p-3.5"
    >
      <div className="flex flex-col gap-3 @lg/exec:flex-row @lg/exec:items-start @lg/exec:justify-between">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <GithubIcon
              aria-hidden="true"
              className="size-4 shrink-0 text-foreground"
            />
            <span className="truncate font-mono text-xs font-semibold text-foreground">
              {delivery.repoOwner}/{delivery.repoName}
            </span>
            <DeliveryStatusBadge status={delivery.status} />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            <GitBranchIcon aria-hidden="true" className="size-3 shrink-0" />
            <span className="rounded bg-muted px-1.5 py-0.5 text-foreground">
              {delivery.baseBranch}
            </span>
            <ArrowLeftIcon aria-hidden="true" className="size-3 shrink-0" />
            <span className="max-w-full truncate rounded bg-muted px-1.5 py-0.5 text-foreground">
              {delivery.headBranch}
            </span>
            {shortSha(delivery.headCommit) ? (
              <span className="text-muted-foreground/80">
                ({shortSha(delivery.headCommit)})
              </span>
            ) : null}
          </div>

          {delivery.pushedAt ? (
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <CheckCircle2Icon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-success"
              />
              <span>
                {t("tasks:execution.delivery.pushedAt", {
                  time: formatRelativeTimestamp(delivery.pushedAt),
                  defaultValue: `Branch pushed at ${formatRelativeTimestamp(delivery.pushedAt)}`,
                })}
              </span>
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {hasPrUrl && prUrlIsSafe && delivery.prUrl ? (
            <Button
              size="sm"
              variant="default"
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
                  ? t("tasks:execution.delivery.openPrWithNumber", {
                      number: delivery.prNumber,
                      defaultValue: `GitHub PR #${delivery.prNumber}`,
                    })
                  : t("tasks:execution.delivery.openPr", {
                      defaultValue: "Open GitHub PR",
                    })}
              </span>
              <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
            </Button>
          ) : hasPrUrl && !prUrlIsSafe ? (
            <Badge variant="warning" data-testid="unsafe-pr-url-warning">
              <ShieldAlertIcon aria-hidden="true" className="size-3" />
              {t("tasks:execution.delivery.unsafePrUrl", {
                defaultValue: "Blocked invalid PR URL",
              })}
            </Badge>
          ) : null}

          {canRetry ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={retryMutation.isPending}
              disabled={retryMutation.isPending}
              onClick={() => void handleRetry()}
            >
              <RefreshCwIcon aria-hidden="true" className="size-3.5" />
              {t("tasks:execution.delivery.retryButton", {
                defaultValue: "Retry GitHub delivery",
              })}
            </Button>
          ) : null}
        </div>
      </div>

      {delivery.status === "failed" &&
      (delivery.errorCode || delivery.errorMessage) ? (
        <Alert variant="error" data-testid="delivery-error-alert">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle className="text-xs">
            {delivery.errorCode
              ? t("tasks:execution.delivery.failedTitleWithCode", {
                  code: delivery.errorCode,
                  defaultValue: `GitHub delivery failed (${delivery.errorCode})`,
                })
              : t("tasks:execution.delivery.failedTitle", {
                  defaultValue: "GitHub delivery failed",
                })}
          </AlertTitle>
          {delivery.errorMessage ? (
            <AlertDescription className="text-xs text-destructive-foreground">
              {delivery.errorMessage}
            </AlertDescription>
          ) : null}
        </Alert>
      ) : null}
    </div>
  );
}
