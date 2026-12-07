import { AlertTriangleIcon, ShieldAlertIcon } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { resolveRunExecutionErrorMessage } from "@/hooks/mutations/runtime/runtime-error";
import { useCancelTaskRun } from "@/hooks/mutations/runtime/use-cancel-task-run";
import { useReleaseTaskRun } from "@/hooks/mutations/runtime/use-release-task-run";
import { toast } from "@/lib/toast";
import type { TaskRun } from "@/types/runtime";

export function CancelRunDialog({
  open,
  onOpenChange,
  workspaceId,
  projectId,
  taskId,
  run,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  projectId: string;
  taskId: string;
  run: TaskRun | null;
}) {
  const { t } = useTranslation();
  const cancelMutation = useCancelTaskRun();

  const handleConfirm = async () => {
    if (!run || cancelMutation.isPending) return;
    try {
      await cancelMutation.mutateAsync({
        workspaceId,
        projectId,
        taskId,
        runId: run.runId,
        body: { reason: "user" },
      });
      toast.success(
        t("tasks:execution.toasts.cancelRequested", {
          defaultValue: "Cancellation requested for the active run.",
        }),
      );
      onOpenChange(false);
    } catch (error) {
      toast.error(
        resolveRunExecutionErrorMessage(
          error,
          "tasks:execution.toasts.cancelFailed",
          "Could not cancel run.",
          t,
        ),
      );
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("tasks:execution.cancelDialog.title", {
              defaultValue: "Cancel active run?",
            })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("tasks:execution.cancelDialog.description", {
              defaultValue:
                "The Runtime node will terminate the agent process tree and preserve the worktree without pushing changes to GitHub.",
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={cancelMutation.isPending}
            onClick={() => onOpenChange(false)}
          >
            {t("common:actions.cancel")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            loading={cancelMutation.isPending}
            disabled={cancelMutation.isPending}
            onClick={() => void handleConfirm()}
          >
            {t("tasks:execution.cancelDialog.confirm", {
              defaultValue: "Cancel run",
            })}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

export function ReleaseRunLockDialog({
  open,
  onOpenChange,
  workspaceId,
  projectId,
  taskId,
  run,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  projectId: string;
  taskId: string;
  run: TaskRun | null;
}) {
  const { t } = useTranslation();
  const releaseMutation = useReleaseTaskRun();
  const [confirmedIsolated, setConfirmedIsolated] = useState(false);
  const [reason, setReason] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);

  const checkboxId = useId();
  const reasonId = useId();

  useEffect(() => {
    if (!open) {
      setConfirmedIsolated(false);
      setReason("");
      setSubmitError(null);
    }
  }, [open, run?.runId]);

  const trimmedReason = reason.trim();
  const canSubmit =
    confirmedIsolated && trimmedReason.length > 0 && !releaseMutation.isPending;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!run || !canSubmit) return;

    setSubmitError(null);
    try {
      await releaseMutation.mutateAsync({
        workspaceId,
        projectId,
        taskId,
        runId: run.runId,
        body: {
          reason: trimmedReason,
          confirmedIsolated: true,
        },
      });
      toast.success(
        t("tasks:execution.toasts.lockReleased", {
          defaultValue: "Run execution lock released.",
        }),
      );
      onOpenChange(false);
    } catch (error) {
      setSubmitError(
        resolveRunExecutionErrorMessage(
          error,
          "tasks:execution.toasts.releaseFailed",
          "Could not release run lock.",
          t,
        ),
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="sm:max-w-lg">
        <form className="contents" onSubmit={handleSubmit} noValidate>
          <DialogHeader>
            <DialogTitle>
              {t("tasks:execution.releaseDialog.title", {
                defaultValue: "Verify and release execution lock",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("tasks:execution.releaseDialog.description", {
                defaultValue:
                  "Releasing the task lock allows new runs to be dispatched. Only proceed after confirming the previous process tree on the target node has exited completely.",
              })}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel className="space-y-4">
            <Alert variant="warning">
              <ShieldAlertIcon aria-hidden="true" />
              <AlertDescription className="text-xs">
                {t("tasks:execution.releaseDialog.warning", {
                  defaultValue:
                    "Any staged Git bundle for this run fence will be discarded when the lock is released.",
                })}
              </AlertDescription>
            </Alert>

            {submitError ? (
              <Alert variant="error" data-testid="release-lock-error">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription className="text-xs text-destructive-foreground">
                  {submitError}
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3">
              <Checkbox
                id={checkboxId}
                checked={confirmedIsolated}
                disabled={releaseMutation.isPending}
                onCheckedChange={(checked) =>
                  setConfirmedIsolated(Boolean(checked))
                }
                className="mt-0.5"
              />
              <Label
                htmlFor={checkboxId}
                className="cursor-pointer text-xs leading-relaxed font-normal text-foreground"
              >
                {t("tasks:execution.releaseDialog.confirmCheckbox", {
                  defaultValue:
                    "I have manually verified on the target Runtime node that the agent process tree has completely exited with no lingering processes.",
                })}
              </Label>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={reasonId}>
                {t("tasks:execution.releaseDialog.reasonLabel", {
                  defaultValue: "Verification reason",
                })}
              </Label>
              <Textarea
                id={reasonId}
                rows={3}
                maxLength={1000}
                required
                value={reason}
                disabled={releaseMutation.isPending}
                placeholder={t(
                  "tasks:execution.releaseDialog.reasonPlaceholder",
                  {
                    defaultValue:
                      "e.g. Verified pgid exited cleanly after node restart; safe to re-dispatch.",
                  },
                )}
                onChange={(event) => {
                  setReason(event.target.value);
                  if (submitError) setSubmitError(null);
                }}
              />
            </div>
          </DialogPanel>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={releaseMutation.isPending}
              onClick={() => onOpenChange(false)}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="submit"
              variant="destructive"
              loading={releaseMutation.isPending}
              disabled={!canSubmit}
            >
              {t("tasks:execution.releaseDialog.submit", {
                defaultValue: "Release lock",
              })}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
