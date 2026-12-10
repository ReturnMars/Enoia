import { Link } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useDecideV2Action } from "@/hooks/mutations/v2";
import { useV2ActionDetail } from "@/hooks/queries/v2";
import { toast } from "@/lib/toast";
import { V2ActionPreviewSummary } from "./v2-action-preview";
import {
  actionStatusBadgeTone,
  actionStatusLabel,
  commandLabel,
  formatTimestamp,
  resolveV2CodeLabel,
  resolveV2ErrorMessage,
  shortSha256,
} from "./v2-formatters";

type V2ActionDetailPageProps = {
  workspaceId: string;
  actionId: string;
};

export function V2ActionDetailPage({
  workspaceId,
  actionId,
}: V2ActionDetailPageProps) {
  const { t } = useTranslation();
  const detailQuery = useV2ActionDetail(workspaceId, actionId);
  const decideMutation = useDecideV2Action(workspaceId);

  const handleDecision = async (decision: "confirm" | "cancel") => {
    try {
      await decideMutation.mutateAsync({ actionId, decision });
      toast.success(
        decision === "confirm"
          ? t("workspace:v2.actions.confirmedToast", {
              defaultValue: "Action confirmed and executed.",
            })
          : t("workspace:v2.actions.cancelledToast", {
              defaultValue: "Pending action cancelled.",
            }),
      );
    } catch (error) {
      toast.error(
        resolveV2ErrorMessage(
          error,
          decision === "confirm"
            ? "workspace:v2.actions.confirmFailed"
            : "workspace:v2.actions.cancelFailed",
          decision === "confirm"
            ? "Could not confirm action."
            : "Could not cancel action.",
          t,
        ),
      );
    }
  };

  if (detailQuery.isPending) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-44 w-full" />
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <Alert variant="error" data-testid="v2-action-detail-error">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle className="text-xs">
            {t("workspace:v2.actions.loadFailedTitle", {
              defaultValue: "Could not load action detail",
            })}
          </AlertTitle>
          <AlertDescription className="text-xs">
            {resolveV2ErrorMessage(
              detailQuery.error,
              "workspace:v2.actions.loadFailedBody",
              "This pending action was not found or you do not have access.",
              t,
            )}
          </AlertDescription>
        </Alert>
        <Button
          variant="outline"
          size="sm"
          render={
            <Link
              to="/dashboard/workspace/$workspaceId"
              params={{ workspaceId }}
            />
          }
        >
          <ArrowLeftIcon aria-hidden="true" className="size-3.5" />
          {t("workspace:v2.actions.backToInbox", {
            defaultValue: "Back to decisions",
          })}
        </Button>
      </div>
    );
  }

  const { action, canConfirm, canCancel, blockedReason, receipt } =
    detailQuery.data;
  const resultTaskId =
    typeof receipt?.result?.taskId === "string" ? receipt.result.taskId : null;

  return (
    <div
      data-testid="v2-action-detail-page"
      className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-6 sm:px-6"
    >
      <div>
        <Link
          to="/dashboard/workspace/$workspaceId"
          params={{ workspaceId }}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-3.5" />
          {t("workspace:v2.actions.backToInbox", {
            defaultValue: "Back to decisions",
          })}
        </Link>
      </div>

      <section className="space-y-4 rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold text-foreground">
                {commandLabel(action.command, t)}
              </h1>
              <Badge variant={actionStatusBadgeTone(action.status)} size="sm">
                {actionStatusLabel(action.status, t)}
              </Badge>
            </div>
            <p className="font-mono text-xs text-muted-foreground">
              {action.id} · fingerprint {shortSha256(action.targetFingerprint)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canCancel ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={decideMutation.isPending}
                onClick={() => void handleDecision("cancel")}
              >
                {t("common:actions.cancel")}
              </Button>
            ) : null}
            {canConfirm ? (
              <Button
                type="button"
                size="sm"
                data-testid="v2-action-detail-confirm-btn"
                loading={decideMutation.isPending}
                onClick={() => void handleDecision("confirm")}
              >
                <CheckCircle2Icon aria-hidden="true" className="size-3.5" />
                {t("workspace:v2.actions.confirmExecute", {
                  defaultValue: "Confirm & execute",
                })}
              </Button>
            ) : null}
          </div>
        </div>

        {blockedReason && action.status === "pending" ? (
          <Alert variant="warning">
            <AlertTriangleIcon aria-hidden="true" />
            <AlertDescription className="text-xs">
              {resolveV2CodeLabel(blockedReason, t)}
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="space-y-2">
          <h2 className="text-xs font-semibold text-foreground">
            {t("workspace:v2.actions.planPreviewTitle", {
              defaultValue: "Bounded execution plan",
            })}
          </h2>
          <V2ActionPreviewSummary
            command={action.command}
            projectId={action.projectId}
            previewSummary={action.previewSummary}
            canonicalPayload={action.canonicalPayload}
          />
        </div>

        <dl className="grid grid-cols-1 gap-3 border-t border-border pt-4 text-xs sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">
              {t("workspace:v2.actions.createdAt", { defaultValue: "Created" })}
            </dt>
            <dd className="font-mono text-foreground">
              {formatTimestamp(action.createdAt)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {t("workspace:v2.actions.expiresAt", { defaultValue: "Expires" })}
            </dt>
            <dd className="font-mono text-foreground">
              {formatTimestamp(action.expiresAt)}
            </dd>
          </div>
        </dl>

        {receipt ? (
          <div
            data-testid="v2-action-detail-receipt"
            className="space-y-2 rounded-lg border border-success/35 bg-success/5 p-3.5 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-success-foreground">
                <ShieldCheckIcon aria-hidden="true" className="size-3.5" />
                {t("workspace:v2.actions.receiptTitle", {
                  defaultValue: "Committed execution receipt",
                })}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground">
                {formatTimestamp(receipt.committedAt)}
              </span>
            </div>
            {resultTaskId ? (
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Link
                  to="/dashboard/workspace/$workspaceId/deliveries"
                  params={{ workspaceId }}
                  search={{ taskId: resultTaskId }}
                  className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                >
                  <span>
                    {t("workspace:v2.actions.openDeliveryReport", {
                      defaultValue: "Open delivery report",
                    })}
                  </span>
                  <ExternalLinkIcon aria-hidden="true" className="size-3" />
                </Link>
                {action.projectId ? (
                  <Link
                    to="/dashboard/workspace/$workspaceId/project/$projectId/task/$taskId"
                    params={{
                      workspaceId,
                      projectId: action.projectId,
                      taskId: resultTaskId,
                    }}
                    className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline"
                  >
                    <span>
                      {t("workspace:v2.actions.openTaskPage", {
                        defaultValue: "Open task detail",
                      })}
                    </span>
                    <ExternalLinkIcon aria-hidden="true" className="size-3" />
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
