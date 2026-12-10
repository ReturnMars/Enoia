import { Link } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClockIcon,
  ExternalLinkIcon,
  LockIcon,
  RefreshCwIcon,
  RocketIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { extractV2ErrorCode, V2ApiError } from "@/fetchers/v2/v2-http";
import { useDecideV2Action } from "@/hooks/mutations/v2";
import { useV2ActionDetail } from "@/hooks/queries/v2";
import { cn } from "@/lib/cn";
import type { V2ActionStatus, V2PendingActionCardData } from "@/types/v2";
import { V2ActionPreview } from "./v2-action-preview";
import {
  actionStatusBadgeTone,
  actionStatusLabel,
  formatTimestamp,
  resolveV2CodeLabel,
  resolveV2ErrorMessage,
} from "./v2-formatters";

type V2StewardActionCardProps = {
  workspaceId: string;
  card: V2PendingActionCardData;
};

export function V2StewardActionCard({
  workspaceId,
  card,
}: V2StewardActionCardProps) {
  const { t } = useTranslation();
  const detailQuery = useV2ActionDetail(workspaceId, card.actionId);
  const decideMutation = useDecideV2Action(workspaceId);

  const [localStatus, setLocalStatus] = useState<V2ActionStatus | string | null>(
    null,
  );
  const [createdTaskId, setCreatedTaskId] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  useEffect(() => {
    setLocalStatus(null);
    setCreatedTaskId(null);
    setInlineError(null);
  }, [card.actionId]);

  const detail = detailQuery.data ?? null;
  const serverAction = detail?.action ?? null;
  const serverReceiptTaskId =
    typeof detail?.receipt?.result?.taskId === "string"
      ? detail.receipt.result.taskId
      : null;

  const effectiveStatus =
    localStatus ?? serverAction?.status ?? card.status ?? "pending";
  const effectiveTaskId = createdTaskId ?? serverReceiptTaskId;
  const effectivePreview =
    serverAction?.previewSummary ?? card.previewSummary ?? {};
  const effectiveExpiresAt = serverAction?.expiresAt ?? card.expiresAt;
  const effectiveCommand = serverAction?.command ?? "task.delivery.start";
  const isExpiredLocally =
    effectiveStatus === "pending" &&
    Number.isFinite(Date.parse(effectiveExpiresAt)) &&
    Date.now() >= Date.parse(effectiveExpiresAt);
  const displayStatus = isExpiredLocally ? "expired" : effectiveStatus;
  const showPendingControls = displayStatus === "pending";

  // Keep both controls disabled read-only until server action detail loads and authorizes each action.
  const canConfirm = Boolean(
    showPendingControls &&
      detail &&
      !detailQuery.isError &&
      detail.canConfirm === true,
  );
  const canCancel = Boolean(
    showPendingControls &&
      detail &&
      !detailQuery.isError &&
      detail.canCancel === true,
  );
  const blockedReason =
    showPendingControls && detail?.blockedReason ? detail.blockedReason : null;

  const handleDecision = async (decision: "confirm" | "cancel") => {
    if (decision === "confirm" && !canConfirm) return;
    if (decision === "cancel" && !canCancel) return;
    setInlineError(null);
    try {
      const response = await decideMutation.mutateAsync({
        actionId: card.actionId,
        decision,
      });
      setLocalStatus(response.action.status);
      if (
        response.status === "confirmed" &&
        typeof response.receipt?.resultRef?.taskId === "string"
      ) {
        setCreatedTaskId(response.receipt.resultRef.taskId);
      }
    } catch (error) {
      const code = extractV2ErrorCode(error);
      if (code === "ACTION_EXPIRED") setLocalStatus("expired");
      else if (code === "ACTION_STALE" || code === "ACTION_CONFLICT") {
        setLocalStatus("conflict");
      }
      if (error instanceof V2ApiError && error.status === 409) {
        void detailQuery.refetch();
      }
      setInlineError(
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

  const isTerminalHidden =
    detailQuery.isError &&
    detailQuery.error instanceof V2ApiError &&
    (detailQuery.error.status === 403 || detailQuery.error.status === 404);

  if (isTerminalHidden) {
    return (
      <div
        data-testid={`v2-steward-action-hidden-${card.actionId}`}
        className="flex items-start gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground"
      >
        <LockIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <div className="min-w-0 space-y-0.5">
          <div className="font-medium text-foreground">
            {t("workspace:v2.stewardCard.actionUnavailableTitle", {
              defaultValue: "Proposal unavailable",
            })}
          </div>
          <p className="text-[11px]">
            {resolveV2ErrorMessage(
              detailQuery.error,
              "workspace:v2.stewardCard.actionUnavailableBody",
              "This pending action no longer exists or you no longer have permission to view it.",
              t,
            )}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid={`v2-steward-action-card-${card.actionId}`}
      data-action-status={displayStatus}
      className={cn(
        "min-w-0 rounded-xl border bg-card text-xs shadow-xs/5",
        displayStatus === "confirmed" && "border-success/40",
        displayStatus === "conflict" && "border-destructive/40",
        displayStatus === "expired" && "border-warning/40",
        displayStatus === "pending" && "border-border",
        displayStatus === "cancelled" && "border-border opacity-80",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-xl border-b border-border bg-muted/35 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
          <RocketIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="truncate">
            {t("workspace:v2.stewardCard.title", {
              defaultValue: "v2 Delivery plan proposal",
            })}
          </span>
        </div>
        <Badge
          variant={actionStatusBadgeTone(displayStatus)}
          size="sm"
          data-testid={`v2-steward-action-status-${card.actionId}`}
        >
          {actionStatusLabel(displayStatus, t)}
        </Badge>
      </div>

      <div className="space-y-2.5 p-3">
        <V2ActionPreview
          command={effectiveCommand}
          projectId={serverAction?.projectId ?? undefined}
          previewSummary={effectivePreview}
          canonicalPayload={serverAction?.canonicalPayload}
        />

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
            <ClockIcon aria-hidden="true" className="size-3" />
            {t("workspace:v2.actions.expiresAtLabel", {
              time: formatTimestamp(effectiveExpiresAt),
              defaultValue: `Expires ${formatTimestamp(effectiveExpiresAt)}`,
            })}
          </span>
          <Link
            to="/dashboard/workspace/$workspaceId/actions/$actionId"
            params={{ workspaceId, actionId: card.actionId }}
            data-testid={`v2-steward-action-detail-link-${card.actionId}`}
            className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
          >
            <span>
              {t("workspace:v2.actions.viewDetail", {
                defaultValue: "Details",
              })}
            </span>
            <ExternalLinkIcon aria-hidden="true" className="size-3" />
          </Link>
        </div>

        {blockedReason ? (
          <Alert
            variant="warning"
            data-testid={`v2-steward-blocked-${card.actionId}`}
            className="px-2.5 py-2 text-xs"
          >
            <AlertTriangleIcon aria-hidden="true" />
            <AlertDescription className="text-xs">
              {resolveV2CodeLabel(blockedReason, t)}
            </AlertDescription>
          </Alert>
        ) : null}

        {detailQuery.isError && showPendingControls ? (
          <Alert
            variant="warning"
            data-testid={`v2-steward-detail-error-${card.actionId}`}
            className="px-2.5 py-2 text-xs"
          >
            <AlertTriangleIcon aria-hidden="true" />
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span>
                {resolveV2ErrorMessage(
                  detailQuery.error,
                  "workspace:v2.actions.loadFailedBody",
                  "Could not verify action permissions.",
                  t,
                )}
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid={`v2-steward-retry-detail-${card.actionId}`}
                onClick={() => void detailQuery.refetch()}
              >
                <RefreshCwIcon aria-hidden="true" className="size-3" />
                {t("common:error.tryAgain")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {inlineError ? (
          <Alert variant="error" className="px-2.5 py-2 text-xs">
            <AlertTriangleIcon aria-hidden="true" />
            <AlertDescription className="text-xs">{inlineError}</AlertDescription>
          </Alert>
        ) : null}

        {effectiveTaskId ? (
          <div
            data-testid={`v2-steward-action-task-link-${card.actionId}`}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/35 bg-success/5 px-2.5 py-2"
          >
            <span className="inline-flex items-center gap-1.5 font-medium text-success-foreground">
              <CheckCircle2Icon aria-hidden="true" className="size-3.5" />
              {t("workspace:v2.stewardCard.deliveryStarted", {
                defaultValue: "Delivery task created",
              })}
            </span>
            <Link
              to="/dashboard/workspace/$workspaceId/deliveries"
              params={{ workspaceId }}
              search={{ taskId: effectiveTaskId }}
              className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
            >
              <span>
                {t("workspace:v2.actions.openDeliveryReport", {
                  defaultValue: "Open delivery report",
                })}
              </span>
              <ExternalLinkIcon aria-hidden="true" className="size-3" />
            </Link>
          </div>
        ) : null}

        {showPendingControls ? (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <Button
              type="button"
              size="xs"
              data-testid={`v2-steward-confirm-${card.actionId}`}
              loading={decideMutation.isPending}
              disabled={!canConfirm || detailQuery.isPending}
              onClick={() => void handleDecision("confirm")}
            >
              <CheckCircle2Icon aria-hidden="true" className="size-3" />
              {t("workspace:v2.actions.confirmExecute", {
                defaultValue: "Confirm & execute",
              })}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid={`v2-steward-cancel-${card.actionId}`}
              disabled={
                !canCancel || detailQuery.isPending || decideMutation.isPending
              }
              onClick={() => void handleDecision("cancel")}
            >
              {t("common:actions.cancel")}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
