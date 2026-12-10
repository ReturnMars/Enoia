import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  RefreshCwIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Textarea } from "@/components/ui/textarea";
import { extractV2ErrorCode } from "@/fetchers/v2/v2-http";
import {
  useApproveV2Acceptance,
  useRejectV2Acceptance,
} from "@/hooks/mutations/v2";
import { toast } from "@/lib/toast";
import { resolveV2ErrorMessage, shortSha256 } from "./v2-formatters";

export type FrozenAcceptanceSnapshot = {
  taskId: string;
  instanceId: string;
  candidateRevisionId: string;
  candidateRevisionNo: number;
  candidateSha256: string;
  expectedStatusRevision: number;
};

const DRIFT_CODES = new Set([
  "STALE_CANDIDATE",
  "STALE_STATUS_REVISION",
  "REVIEW_EVIDENCE_REQUIRED",
]);

type V2AcceptanceDialogProps = {
  open: boolean;
  mode: "approve" | "reject";
  workspaceId: string;
  projectId: string;
  snapshot: FrozenAcceptanceSnapshot | null;
  onClose: () => void;
  onRefreshReport: () => Promise<unknown>;
};

export function V2AcceptanceDialog({
  open,
  mode,
  workspaceId,
  projectId,
  snapshot,
  onClose,
  onRefreshReport,
}: V2AcceptanceDialogProps) {
  const { t } = useTranslation();
  const fieldId = useId();
  const autoDispatchId = useId();
  const approveMutation = useApproveV2Acceptance(workspaceId, projectId);
  const rejectMutation = useRejectV2Acceptance(workspaceId, projectId);

  const [reason, setReason] = useState("");
  const [autoDispatchRework, setAutoDispatchRework] = useState(true);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const sessionTokenRef = useRef(0);

  // Invalidate any in-flight async handlers on unmount.
  useEffect(() => {
    return () => {
      sessionTokenRef.current += 1;
    };
  }, []);

  // Reset form state and bump generation token whenever dialog opens/closes or target changes.
  useEffect(() => {
    sessionTokenRef.current += 1;
    if (open) {
      setReason("");
      setAutoDispatchRework(true);
      setErrorCode(null);
      setErrorMessage(null);
      setRefreshing(false);
    }
  }, [
    open,
    mode,
    workspaceId,
    projectId,
    snapshot?.taskId,
    snapshot?.instanceId,
    snapshot?.candidateRevisionId,
    snapshot?.expectedStatusRevision,
  ]);

  const isApprove = mode === "approve";
  const isBusy = approveMutation.isPending || rejectMutation.isPending;
  const isDriftError = Boolean(errorCode && DRIFT_CODES.has(errorCode));

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!snapshot) return;
    if (!isApprove && !reason.trim()) return;

    const token = sessionTokenRef.current;
    setErrorCode(null);
    setErrorMessage(null);
    try {
      if (isApprove) {
        await approveMutation.mutateAsync({
          taskId: snapshot.taskId,
          instanceId: snapshot.instanceId,
          candidateRevisionId: snapshot.candidateRevisionId,
          expectedStatusRevision: snapshot.expectedStatusRevision,
          comment: reason.trim() || undefined,
        });
        if (token !== sessionTokenRef.current) return;
        toast.success(
          t("workspace:v2.acceptance.approveSuccess", {
            defaultValue: "Delivery accepted and marked done.",
          }),
        );
      } else {
        await rejectMutation.mutateAsync({
          taskId: snapshot.taskId,
          instanceId: snapshot.instanceId,
          candidateRevisionId: snapshot.candidateRevisionId,
          expectedStatusRevision: snapshot.expectedStatusRevision,
          reason: reason.trim(),
          autoDispatchRework,
        });
        if (token !== sessionTokenRef.current) return;
        toast.success(
          t("workspace:v2.acceptance.rejectSuccess", {
            defaultValue: "Delivery rejected and returned for rework.",
          }),
        );
      }
      sessionTokenRef.current += 1;
      onClose();
    } catch (error) {
      if (token !== sessionTokenRef.current) return;
      const code = extractV2ErrorCode(error) ?? null;
      setErrorCode(code);
      setErrorMessage(
        resolveV2ErrorMessage(
          error,
          isApprove
            ? "workspace:v2.acceptance.approveFailed"
            : "workspace:v2.acceptance.rejectFailed",
          isApprove
            ? "Could not approve delivery."
            : "Could not reject delivery.",
          t,
        ),
      );
    }
  };

  const handleRefreshAndClose = async () => {
    const token = sessionTokenRef.current;
    setRefreshing(true);
    try {
      await onRefreshReport();
      if (token !== sessionTokenRef.current) return;
      sessionTokenRef.current += 1;
      onClose();
    } finally {
      if (token === sessionTokenRef.current) {
        setRefreshing(false);
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="max-w-lg"
        data-testid={`v2-acceptance-dialog-${mode}`}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            {isApprove ? (
              <CheckCircle2Icon
                aria-hidden="true"
                className="size-4 text-success-foreground"
              />
            ) : (
              <RotateCcwIcon
                aria-hidden="true"
                className="size-4 text-warning-foreground"
              />
            )}
            <span>
              {isApprove
                ? t("workspace:v2.acceptance.approveTitle", {
                    defaultValue: "Approve delivery acceptance",
                  })
                : t("workspace:v2.acceptance.rejectTitle", {
                    defaultValue: "Reject and request rework",
                  })}
            </span>
          </DialogTitle>
          <DialogDescription>
            {isApprove
              ? t("workspace:v2.acceptance.approveDescription", {
                  defaultValue:
                    "This records an immutable acceptance decision locked to the candidate revision below.",
                })
              : t("workspace:v2.acceptance.rejectDescription", {
                  defaultValue:
                    "Provide specific feedback explaining what needs to change on this candidate revision.",
                })}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit}>
          <DialogPanel className="space-y-4">
            {snapshot ? (
              <div
                data-testid="v2-acceptance-frozen-snapshot"
                className="rounded-lg border border-border bg-muted/35 p-3 text-xs"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    {t("workspace:v2.acceptance.lockedVersionTitle", {
                      defaultValue: "Locked decision target",
                    })}
                  </span>
                  <Badge variant="outline" size="sm" className="font-mono">
                    v{snapshot.candidateRevisionNo} · rev#
                    {snapshot.expectedStatusRevision}
                  </Badge>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted-foreground">
                  <span>
                    revisionId: {shortSha256(snapshot.candidateRevisionId, 16)}
                  </span>
                  <span>sha256: {shortSha256(snapshot.candidateSha256)}</span>
                </div>
              </div>
            ) : null}

            {errorMessage ? (
              <Alert
                variant="error"
                data-testid="v2-acceptance-error-alert"
                data-error-code={errorCode ?? undefined}
              >
                <AlertTriangleIcon aria-hidden="true" />
                <AlertTitle className="text-xs">
                  {isDriftError
                    ? t("workspace:v2.acceptance.driftTitle", {
                        defaultValue: "Delivery state changed while reviewing",
                      })
                    : t("workspace:v2.acceptance.errorTitle", {
                        defaultValue: "Acceptance decision rejected",
                      })}
                </AlertTitle>
                <AlertDescription className="space-y-2 text-xs">
                  <p>{errorMessage}</p>
                  {isDriftError ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="v2-acceptance-refresh-btn"
                      loading={refreshing}
                      onClick={() => void handleRefreshAndClose()}
                    >
                      <RefreshCwIcon aria-hidden="true" className="size-3" />
                      {t("workspace:v2.acceptance.refreshLatest", {
                        defaultValue: "Refresh latest report",
                      })}
                    </Button>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor={fieldId} className="text-xs font-medium">
                {isApprove
                  ? t("workspace:v2.acceptance.commentLabel", {
                      defaultValue: "Acceptance note (optional)",
                    })
                  : t("workspace:v2.acceptance.reasonLabel", {
                      defaultValue: "Rework reason (required)",
                    })}
              </Label>
              <Textarea
                id={fieldId}
                rows={4}
                required={!isApprove}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={
                  isApprove
                    ? t("workspace:v2.acceptance.commentPlaceholder", {
                        defaultValue:
                          "Optional note recorded with this immutable approval...",
                      })
                    : t("workspace:v2.acceptance.reasonPlaceholder", {
                        defaultValue:
                          "Describe the exact gaps or acceptance criteria that failed...",
                      })
                }
              />
            </div>

            {!isApprove ? (
              <div className="flex items-center gap-2">
                <Checkbox
                  id={autoDispatchId}
                  checked={autoDispatchRework}
                  onCheckedChange={(checked) =>
                    setAutoDispatchRework(checked === true)
                  }
                />
                <Label
                  htmlFor={autoDispatchId}
                  className="cursor-pointer text-xs text-foreground"
                >
                  {t("workspace:v2.acceptance.autoDispatchRework", {
                    defaultValue:
                      "Automatically dispatch the rework attempt after rejecting",
                  })}
                </Label>
              </div>
            ) : null}
          </DialogPanel>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={isBusy}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="submit"
              size="sm"
              variant={isApprove ? "default" : "destructive"}
              data-testid={`v2-acceptance-submit-${mode}`}
              loading={isBusy}
              disabled={!snapshot || (!isApprove && !reason.trim())}
            >
              {isApprove
                ? t("workspace:v2.acceptance.confirmApprove", {
                    defaultValue: "Confirm approval",
                  })
                : t("workspace:v2.acceptance.confirmReject", {
                    defaultValue: "Confirm rejection",
                  })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
