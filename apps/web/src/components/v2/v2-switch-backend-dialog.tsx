import { Link } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ArrowRightLeftIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  LockIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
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
import { V2ApiError } from "@/fetchers/v2/v2-http";
import {
  useDecideV2Action,
  useSwitchDeliveryBackend,
} from "@/hooks/mutations/v2";
import { useV2ActionDetail } from "@/hooks/queries/v2";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import type {
  V2ArtifactRevisionItem,
  V2AvailableBackendForSwitch,
  V2CommandPendingApprovalResponse,
} from "@/types/v2";
import { V2ActionPreview } from "./v2-action-preview";
import {
  backendKindLabel,
  billingKindLabel,
  dataBoundaryLabel,
  resolveV2CodeLabel,
  resolveV2ErrorMessage,
  shortSha256,
} from "./v2-formatters";

type V2SwitchBackendDialogProps = {
  open: boolean;
  workspaceId: string;
  projectId: string;
  taskId: string;
  instanceId: string;
  nodeKey: string;
  nodeKind?: string;
  revisions: V2ArtifactRevisionItem[];
  availableBackends: V2AvailableBackendForSwitch[];
  onClose: () => void;
};

export function V2SwitchBackendDialog({
  open,
  workspaceId,
  projectId,
  taskId,
  instanceId,
  nodeKey,
  nodeKind,
  revisions,
  availableBackends,
  onClose,
}: V2SwitchBackendDialogProps) {
  const { t } = useTranslation();
  const reasonId = useId();
  const switchMutation = useSwitchDeliveryBackend(workspaceId, projectId);
  const decideActionMutation = useDecideV2Action(workspaceId);

  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  // ADR 0009 A4: carried revisions ALWAYS default to empty [] (nothing selected).
  const [carriedRevisionIds, setCarriedRevisionIds] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pendingAction, setPendingAction] =
    useState<V2CommandPendingApprovalResponse | null>(null);
  const [confirmedReceipt, setConfirmedReceipt] = useState<{
    receiptId: string;
    taskId?: string;
  } | null>(null);

  const pendingDetailQuery = useV2ActionDetail(
    workspaceId,
    pendingAction?.actionId,
    { enabled: open && Boolean(pendingAction?.actionId) },
  );

  const wasOpenRef = useRef(false);
  const prevTargetKeyRef = useRef(
    `${workspaceId}::${taskId}::${instanceId}::${nodeKey}`,
  );
  const sessionTokenRef = useRef(0);

  // Invalidate any in-flight async handlers on unmount.
  useEffect(() => {
    return () => {
      sessionTokenRef.current += 1;
    };
  }, []);

  // Reset form and pendingAction ONLY when opening (false -> true) or switching workspace/target node.
  // Background polling of availableBackends must NOT wipe user edits or pending confirmation.
  useEffect(() => {
    const targetKey = `${workspaceId}::${taskId}::${instanceId}::${nodeKey}`;
    const opening = open && !wasOpenRef.current;
    const closing = !open && wasOpenRef.current;
    const targetChangedWhileOpen =
      open && wasOpenRef.current && prevTargetKeyRef.current !== targetKey;

    if (closing) {
      sessionTokenRef.current += 1;
    } else if (opening || targetChangedWhileOpen) {
      sessionTokenRef.current += 1;
      setSelectedProfileId("");
      setCarriedRevisionIds([]);
      setReason("");
      setErrorMessage(null);
      setPendingAction(null);
      setConfirmedReceipt(null);
    }

    wasOpenRef.current = open;
    prevTargetKeyRef.current = targetKey;
  }, [open, workspaceId, taskId, instanceId, nodeKey]);

  // Independently initialize default backend selection when unset (or removed from options).
  useEffect(() => {
    if (!open || pendingAction) return;
    if (availableBackends.length === 0) return;
    setSelectedProfileId((current) => {
      if (current && availableBackends.some((b) => b.profileId === current)) {
        return current;
      }
      const firstOnline =
        availableBackends.find((b) => b.online) ?? availableBackends[0];
      return firstOnline?.profileId ?? "";
    });
  }, [open, pendingAction, availableBackends]);

  const toggleRevision = (revisionId: string, checked: boolean) => {
    setCarriedRevisionIds((prev) =>
      checked
        ? prev.includes(revisionId)
          ? prev
          : [...prev, revisionId]
        : prev.filter((id) => id !== revisionId),
    );
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedProfileId || !reason.trim()) return;
    const token = sessionTokenRef.current;
    setErrorMessage(null);
    try {
      const response = await switchMutation.mutateAsync({
        taskId,
        instanceId,
        nodeKey,
        targetBackendProfileId: selectedProfileId,
        carriedRevisionIds,
        reason: reason.trim(),
      });
      if (token !== sessionTokenRef.current) return;
      if (response.status !== "pending_approval") {
        const resultTaskId =
          typeof response.result?.taskId === "string"
            ? response.result.taskId
            : typeof response.receipt?.resultRef?.taskId === "string"
              ? response.receipt.resultRef.taskId
              : taskId;
        setPendingAction(null);
        setConfirmedReceipt({
          receiptId: response.receipt.id,
          taskId: resultTaskId,
        });
        toast.success(
          t("workspace:v2.switchBackend.confirmedToast", {
            defaultValue: "Backend switched and execution resumed.",
          }),
        );
        return;
      }
      setConfirmedReceipt(null);
      setPendingAction(response);
      toast.success(
        t("workspace:v2.switchBackend.proposedToast", {
          defaultValue: "Backend switch proposal created. Confirm to execute.",
        }),
      );
    } catch (error) {
      if (token !== sessionTokenRef.current) return;
      setErrorMessage(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.switchBackend.submitFailed",
          "Could not propose backend switch.",
          t,
        ),
      );
    }
  };

  const pendingDetail = pendingDetailQuery.data ?? null;
  const isPendingHidden =
    pendingDetailQuery.isError &&
    pendingDetailQuery.error instanceof V2ApiError &&
    (pendingDetailQuery.error.status === 403 ||
      pendingDetailQuery.error.status === 404);
  const canConfirmPending = Boolean(
    pendingAction &&
      pendingDetail &&
      !pendingDetailQuery.isError &&
      pendingDetail.canConfirm === true,
  );
  const canCancelPending = Boolean(
    pendingAction &&
      pendingDetail &&
      !pendingDetailQuery.isError &&
      pendingDetail.canCancel === true,
  );
  const pendingBlockedReason =
    pendingDetail && !pendingDetail.canConfirm
      ? pendingDetail.blockedReason
      : null;

  const handleConfirmPending = async () => {
    if (!pendingAction || !canConfirmPending) return;
    const token = sessionTokenRef.current;
    setErrorMessage(null);
    try {
      await decideActionMutation.mutateAsync({
        actionId: pendingAction.actionId,
        decision: "confirm",
      });
      if (token !== sessionTokenRef.current) return;
      toast.success(
        t("workspace:v2.switchBackend.confirmedToast", {
          defaultValue: "Backend switched and execution resumed.",
        }),
      );
      sessionTokenRef.current += 1;
      onClose();
    } catch (error) {
      if (token !== sessionTokenRef.current) return;
      if (error instanceof V2ApiError && error.status === 409) {
        void pendingDetailQuery.refetch();
      }
      setErrorMessage(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.actions.confirmFailed",
          "Could not confirm action.",
          t,
        ),
      );
    }
  };

  const handleCancelPending = async () => {
    if (!pendingAction || !canCancelPending) return;
    const token = sessionTokenRef.current;
    setErrorMessage(null);
    try {
      await decideActionMutation.mutateAsync({
        actionId: pendingAction.actionId,
        decision: "cancel",
      });
      if (token !== sessionTokenRef.current) return;
      toast.success(
        t("workspace:v2.actions.cancelledToast", {
          defaultValue: "Pending action cancelled.",
        }),
      );
      sessionTokenRef.current += 1;
      onClose();
    } catch (error) {
      if (token !== sessionTokenRef.current) return;
      if (error instanceof V2ApiError && error.status === 409) {
        void pendingDetailQuery.refetch();
      }
      setErrorMessage(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.actions.cancelFailed",
          "Could not cancel action.",
          t,
        ),
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="max-w-xl"
        data-testid="v2-switch-backend-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <ArrowRightLeftIcon
              aria-hidden="true"
              className="size-4 text-muted-foreground"
            />
            <span>
              {t("workspace:v2.switchBackend.title", {
                defaultValue: "Manually switch execution backend",
              })}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t("workspace:v2.switchBackend.description", {
              nodeKey,
              defaultValue: `Choose a new backend profile for node "${nodeKey}". Switching requires explicit confirmation.`,
            })}
          </DialogDescription>
        </DialogHeader>

        {confirmedReceipt ? (
          <>
            <DialogPanel className="space-y-3">
              <Alert variant="success" data-testid="v2-switch-backend-confirmed">
                <CheckCircle2Icon aria-hidden="true" />
                <AlertTitle className="text-xs">
                  {t("workspace:v2.switchBackend.confirmedToast", {
                    defaultValue: "Backend switched and execution resumed.",
                  })}
                </AlertTitle>
                <AlertDescription className="space-y-2 text-xs">
                  <p className="font-mono text-[11px] text-muted-foreground">
                    receipt #{shortSha256(confirmedReceipt.receiptId, 12)}
                  </p>
                  {confirmedReceipt.taskId ? (
                    <Link
                      to="/dashboard/workspace/$workspaceId/deliveries"
                      params={{ workspaceId }}
                      search={{ taskId: confirmedReceipt.taskId }}
                      data-testid="v2-switch-backend-confirmed-link"
                      onClick={onClose}
                      className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                    >
                      <span>
                        {t("workspace:v2.actions.openDeliveryReport", {
                          defaultValue: "Open delivery report",
                        })}
                      </span>
                      <ExternalLinkIcon aria-hidden="true" className="size-3" />
                    </Link>
                  ) : null}
                </AlertDescription>
              </Alert>
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onClose}
              >
                {t("common:actions.close")}
              </Button>
            </DialogFooter>
          </>
        ) : pendingAction ? (
          <>
            <DialogPanel className="space-y-3">
              {isPendingHidden ? (
                <Alert
                  variant="error"
                  data-testid="v2-switch-pending-hidden"
                >
                  <LockIcon aria-hidden="true" />
                  <AlertTitle className="text-xs">
                    {t("workspace:v2.stewardCard.actionUnavailableTitle", {
                      defaultValue: "Proposal unavailable",
                    })}
                  </AlertTitle>
                  <AlertDescription className="text-xs">
                    {resolveV2ErrorMessage(
                      pendingDetailQuery.error,
                      "workspace:v2.stewardCard.actionUnavailableBody",
                      "This pending action no longer exists or you no longer have permission to view it.",
                      t,
                    )}
                  </AlertDescription>
                </Alert>
              ) : (
                <>
                  <Alert variant="info" data-testid="v2-switch-pending-card">
                    <CheckCircle2Icon aria-hidden="true" />
                    <AlertTitle className="text-xs">
                      {t("workspace:v2.switchBackend.pendingTitle", {
                        defaultValue: "Pending approval action created",
                      })}
                    </AlertTitle>
                    <AlertDescription className="space-y-2 text-xs">
                      <p>
                        {t("workspace:v2.switchBackend.pendingHint", {
                          actionId: pendingAction.actionId,
                          defaultValue:
                            "Confirm now to switch the backend and dispatch the next attempt, or inspect the full action detail.",
                        })}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {pendingDetailQuery.isPending || canConfirmPending ? (
                          <Button
                            type="button"
                            size="xs"
                            data-testid="v2-switch-confirm-action"
                            loading={decideActionMutation.isPending}
                            disabled={
                              pendingDetailQuery.isPending || !canConfirmPending
                            }
                            onClick={() => void handleConfirmPending()}
                          >
                            {t("workspace:v2.actions.confirmExecute", {
                              defaultValue: "Confirm & execute",
                            })}
                          </Button>
                        ) : null}
                        {pendingDetailQuery.isPending || canCancelPending ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            data-testid="v2-switch-cancel-action"
                            disabled={
                              pendingDetailQuery.isPending ||
                              !canCancelPending ||
                              decideActionMutation.isPending
                            }
                            onClick={() => void handleCancelPending()}
                          >
                            {t("common:actions.cancel")}
                          </Button>
                        ) : null}
                        <Link
                          to="/dashboard/workspace/$workspaceId/actions/$actionId"
                          params={{
                            workspaceId,
                            actionId: pendingAction.actionId,
                          }}
                          onClick={onClose}
                          className="inline-flex items-center gap-1 text-xs font-medium text-foreground hover:underline"
                        >
                          <span>
                            {t("workspace:v2.actions.viewDetail", {
                              defaultValue: "Open action detail",
                            })}
                          </span>
                          <ExternalLinkIcon
                            aria-hidden="true"
                            className="size-3"
                          />
                        </Link>
                      </div>
                    </AlertDescription>
                  </Alert>

                  <div className="rounded-lg border border-border bg-muted/20 p-3">
                    <V2ActionPreview
                      command="task.delivery.switch_backend"
                      projectId={pendingDetail?.action.projectId ?? projectId}
                      previewSummary={
                        pendingDetail?.action.previewSummary ??
                        pendingAction.previewSummary
                      }
                      canonicalPayload={
                        pendingDetail?.action.canonicalPayload ??
                        pendingAction.action?.canonicalPayload
                      }
                    />
                  </div>

                  {pendingBlockedReason ? (
                    <Alert
                      variant="warning"
                      data-testid="v2-switch-blocked-reason"
                    >
                      <AlertTriangleIcon aria-hidden="true" />
                      <AlertDescription className="text-xs">
                        {resolveV2CodeLabel(pendingBlockedReason, t)}
                      </AlertDescription>
                    </Alert>
                  ) : null}

                  {pendingDetailQuery.isError ? (
                    <Alert variant="warning">
                      <AlertTriangleIcon aria-hidden="true" />
                      <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span>
                          {resolveV2ErrorMessage(
                            pendingDetailQuery.error,
                            "workspace:v2.actions.loadFailedBody",
                            "Could not verify action permissions.",
                            t,
                          )}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => void pendingDetailQuery.refetch()}
                        >
                          <RefreshCwIcon aria-hidden="true" className="size-3" />
                          {t("common:error.tryAgain")}
                        </Button>
                      </AlertDescription>
                    </Alert>
                  ) : null}
                </>
              )}

              {errorMessage ? (
                <Alert variant="error">
                  <AlertTriangleIcon aria-hidden="true" />
                  <AlertDescription className="text-xs">
                    {errorMessage}
                  </AlertDescription>
                </Alert>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onClose}
              >
                {t("common:actions.close")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={handleSubmit}>
            <DialogPanel className="space-y-4">
              <Alert
                variant="warning"
                data-testid="v2-switch-carry-warning"
              >
                <ShieldAlertIcon aria-hidden="true" />
                <AlertTitle className="text-xs">
                  {t("workspace:v2.switchBackend.carryWarningTitle", {
                    defaultValue: "Strict context handoff isolation",
                  })}
                </AlertTitle>
                <AlertDescription className="text-xs">
                  {t("workspace:v2.switchBackend.carryWarningBody", {
                    defaultValue:
                      "Mounted knowledge, project instruction overrides, prior rework feedback, chat history, shell output, project memory, and prior session caches are excluded. Only server-locked required standards (plus mounted process docs) and explicitly checked artifact revisions are passed to the new backend.",
                  })}
                </AlertDescription>
              </Alert>

              {errorMessage ? (
                <Alert variant="error">
                  <AlertTriangleIcon aria-hidden="true" />
                  <AlertDescription className="text-xs">
                    {errorMessage}
                  </AlertDescription>
                </Alert>
              ) : null}

              <fieldset className="space-y-2">
                <legend className="text-xs font-medium text-foreground">
                  {t("workspace:v2.switchBackend.selectBackendLabel", {
                    defaultValue: "Target backend profile",
                  })}
                </legend>
                {availableBackends.length === 0 ? (
                  <p className="rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
                    {t("workspace:v2.switchBackend.noBackends", {
                      defaultValue:
                        "No active backend profiles are available for your account in this workspace.",
                    })}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {availableBackends.map((backend) => {
                      const selected = selectedProfileId === backend.profileId;
                      return (
                        <label
                          key={backend.profileId}
                          data-testid={`v2-switch-backend-option-${backend.profileId}`}
                          className={cn(
                            "flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-xs transition-colors",
                            selected
                              ? "border-foreground/50 bg-accent/40"
                              : "border-border bg-card hover:bg-accent/20",
                          )}
                        >
                          <input
                            type="radio"
                            name="targetBackendProfileId"
                            value={backend.profileId}
                            checked={selected}
                            onChange={() =>
                              setSelectedProfileId(backend.profileId)
                            }
                            className="mt-0.5"
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono font-medium text-foreground">
                                {backend.model}
                              </span>
                              <Badge
                                variant={backend.online ? "success" : "error"}
                                size="sm"
                              >
                                {backend.online
                                  ? t("workspace:v2.switchBackend.online", {
                                      defaultValue: "Online",
                                    })
                                  : t("workspace:v2.switchBackend.offline", {
                                      defaultValue: "Offline",
                                    })}
                              </Badge>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant="outline" size="sm">
                                {backendKindLabel(backend.kind, t)}
                              </Badge>
                              <Badge variant="secondary" size="sm">
                                {dataBoundaryLabel(backend.dataBoundary, t)}
                              </Badge>
                              <Badge variant="secondary" size="sm">
                                {billingKindLabel(backend.billingKind, t)}
                              </Badge>
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </fieldset>

              <fieldset className="space-y-2">
                <legend className="text-xs font-medium text-foreground">
                  {t("workspace:v2.switchBackend.carriedRevisionsLabel", {
                    defaultValue:
                      "Artifact revisions to carry (none selected by default)",
                  })}
                </legend>
                {nodeKind === "review" ? (
                  <p className="text-[11px] text-muted-foreground">
                    {t("workspace:v2.switchBackend.reviewCarryHint", {
                      defaultValue:
                        "Review nodes require explicitly selecting the current candidate revision to inspect.",
                    })}
                  </p>
                ) : null}
                {revisions.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t("workspace:v2.switchBackend.noRevisions", {
                      defaultValue: "No candidate artifact revisions exist yet.",
                    })}
                  </p>
                ) : (
                  <div className="max-h-36 space-y-1.5 overflow-y-auto rounded-lg border border-border p-2">
                    {revisions.map((rev) => {
                      const isChecked = carriedRevisionIds.includes(
                        rev.revisionId,
                      );
                      const checkId = `carry-rev-${rev.revisionId}`;
                      return (
                        <div
                          key={rev.revisionId}
                          className="flex items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-muted/40"
                        >
                          <Checkbox
                            id={checkId}
                            data-testid={`v2-carry-revision-${rev.revisionId}`}
                            checked={isChecked}
                            onCheckedChange={(checked) =>
                              toggleRevision(rev.revisionId, checked === true)
                            }
                          />
                          <Label
                            htmlFor={checkId}
                            className="flex flex-1 cursor-pointer items-center justify-between gap-2 font-mono text-[11px]"
                          >
                            <span>v{rev.revisionNo}</span>
                            <span className="text-muted-foreground">
                              {shortSha256(rev.sha256)}
                            </span>
                          </Label>
                        </div>
                      );
                    })}
                  </div>
                )}
              </fieldset>

              <div className="space-y-1.5">
                <Label htmlFor={reasonId} className="text-xs font-medium">
                  {t("workspace:v2.switchBackend.reasonLabel", {
                    defaultValue: "Reason for switching (required)",
                  })}
                </Label>
                <Textarea
                  id={reasonId}
                  rows={3}
                  required
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={t("workspace:v2.switchBackend.reasonPlaceholder", {
                    defaultValue:
                      "e.g. Runner offline or quota paused; switching to approved team API profile...",
                  })}
                />
              </div>
            </DialogPanel>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onClose}
                disabled={switchMutation.isPending}
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                size="sm"
                data-testid="v2-switch-backend-submit"
                loading={switchMutation.isPending}
                disabled={!selectedProfileId || !reason.trim()}
              >
                {t("workspace:v2.switchBackend.submitButton", {
                  defaultValue: "Create switch proposal",
                })}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
