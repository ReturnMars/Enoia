import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  GitCommitHorizontalIcon,
  GitPullRequestIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  XCircleIcon,
} from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
import {
  extractRuntimeErrorInfo,
  resolveRunExecutionErrorMessage,
} from "@/hooks/mutations/runtime/runtime-error";
import {
  useApproveTaskAcceptance,
  useRejectTaskAcceptance,
} from "@/hooks/mutations/runtime/use-acceptance-mutations";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import type {
  AcceptanceCandidate,
  ApproveAcceptanceResponse,
  RejectAcceptanceResponse,
  TaskAcceptanceResponse,
} from "@/types/runtime";
import { shortSha } from "./run-event-utils";

const MAX_COMMENT_LENGTH = 4_000;
const MAX_REASON_RAW_LENGTH = 8_000;

export type AcceptanceReloadResult = {
  isError?: boolean;
  isRefetchError?: boolean;
  error?: unknown;
  data?: TaskAcceptanceResponse;
};

type LockedAcceptanceTarget = {
  workspaceId: string;
  projectId: string;
  taskId: string;
  candidateId: string;
  candidateLabel: string;
  headCommit: string;
  baseCommit: string;
  branchName: string | null;
  prNumber: number | null;
  prUrl: string | null;
  statusRevision: number;
};

function isOptimisticConflict(code: string | undefined): boolean {
  return code === "STALE_STATUS_REVISION" || code === "STALE_CANDIDATE";
}

function snapshotTarget(
  workspaceId: string,
  projectId: string,
  taskId: string,
  candidate: AcceptanceCandidate | null,
  candidateLabel: string,
  statusRevision: number,
): LockedAcceptanceTarget | null {
  if (!candidate) return null;
  return {
    workspaceId,
    projectId,
    taskId,
    candidateId: candidate.candidateId,
    candidateLabel,
    headCommit: candidate.headCommit,
    baseCommit: candidate.baseCommit,
    branchName: candidate.branchName,
    prNumber: candidate.delivery?.prNumber ?? null,
    prUrl: candidate.delivery?.prUrl ?? null,
    statusRevision,
  };
}

function hasTargetDrifted(
  locked: LockedAcceptanceTarget | null,
  live: {
    workspaceId: string;
    projectId: string;
    taskId: string;
    candidate: AcceptanceCandidate | null;
    statusRevision: number;
  },
): boolean {
  if (!locked) return false;
  return (
    live.workspaceId !== locked.workspaceId ||
    live.projectId !== locked.projectId ||
    live.taskId !== locked.taskId ||
    !live.candidate ||
    live.candidate.candidateId !== locked.candidateId ||
    live.statusRevision !== locked.statusRevision
  );
}

type ApproveAcceptanceDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  projectId: string;
  taskId: string;
  candidate: AcceptanceCandidate | null;
  candidateLabel: string;
  statusRevision: number;
  isReloading: boolean;
  onReloadLatest: () => Promise<AcceptanceReloadResult>;
  onApproved: (response: ApproveAcceptanceResponse) => void;
};

export function ApproveAcceptanceDialog({
  open,
  onOpenChange,
  workspaceId,
  projectId,
  taskId,
  candidate,
  candidateLabel,
  statusRevision,
  isReloading,
  onReloadLatest,
  onApproved,
}: ApproveAcceptanceDialogProps) {
  const { t } = useTranslation();
  const approveMutation = useApproveTaskAcceptance();
  const [lockedTarget, setLockedTarget] =
    useState<LockedAcceptanceTarget | null>(() =>
      open
        ? snapshotTarget(
            workspaceId,
            projectId,
            taskId,
            candidate,
            candidateLabel,
            statusRevision,
          )
        : null,
    );
  const [comment, setComment] = useState("");
  const [commentError, setCommentError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<{
    code?: string;
    message: string;
  } | null>(null);
  const [reloadError, setReloadError] = useState<string | null>(null);

  const commentId = useId();
  const commentHelpId = useId();
  const commentErrorId = useId();
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const wasOpenRef = useRef(open);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open) {
      setLockedTarget(null);
      setComment("");
      setCommentError(null);
      setSubmitError(null);
      setReloadError(null);
      return;
    }
    if (justOpened) {
      setLockedTarget(
        snapshotTarget(
          workspaceId,
          projectId,
          taskId,
          candidate,
          candidateLabel,
          statusRevision,
        ),
      );
      setComment("");
      setCommentError(null);
      setSubmitError(null);
      setReloadError(null);
    }
  }, [
    open,
    workspaceId,
    projectId,
    taskId,
    candidate,
    candidateLabel,
    statusRevision,
  ]);

  const conflict = isOptimisticConflict(submitError?.code);
  const targetDrifted =
    open &&
    hasTargetDrifted(lockedTarget, {
      workspaceId,
      projectId,
      taskId,
      candidate,
      statusRevision,
    });
  const submitBlocked =
    approveMutation.isPending || !lockedTarget || conflict || targetDrifted;

  const handleReload = async () => {
    setReloadError(null);
    try {
      const result = await onReloadLatest();
      if (
        !result ||
        result.isError ||
        result.isRefetchError ||
        Boolean(result.error) ||
        !result.data
      ) {
        setReloadError(
          resolveRunExecutionErrorMessage(
            result?.error,
            "tasks:execution.acceptance.errors.reloadFailed",
            "Could not reload the latest acceptance state. Try again.",
            t,
          ),
        );
        return;
      }

      setSubmitError(null);
      setReloadError(null);
      const latestCandidateId =
        result.data.currentCandidate?.candidateId ?? null;
      const latestRevision = result.data.task.statusRevision;
      if (
        lockedTarget &&
        (latestCandidateId !== lockedTarget.candidateId ||
          latestRevision !== lockedTarget.statusRevision)
      ) {
        onOpenChange(false);
      }
    } catch (error) {
      setReloadError(
        resolveRunExecutionErrorMessage(
          error,
          "tasks:execution.acceptance.errors.reloadFailed",
          "Could not reload the latest acceptance state. Try again.",
          t,
        ),
      );
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitBlocked || !lockedTarget) return;

    if (comment.includes("\0")) {
      setCommentError(
        t("tasks:execution.acceptance.dialogs.invalidNullChar", {
          defaultValue: "Input cannot contain NUL control characters.",
        }),
      );
      commentRef.current?.focus();
      return;
    }

    if (comment.length > MAX_COMMENT_LENGTH) {
      setCommentError(
        t("tasks:execution.acceptance.dialogs.commentTooLong", {
          max: MAX_COMMENT_LENGTH,
          defaultValue: `Comment must be at most ${MAX_COMMENT_LENGTH} characters.`,
        }),
      );
      commentRef.current?.focus();
      return;
    }

    setCommentError(null);
    setSubmitError(null);
    setReloadError(null);

    const trimmedComment = comment.trim();
    const frozenTarget = lockedTarget;
    const frozenBody = {
      candidateId: frozenTarget.candidateId,
      expectedStatusRevision: frozenTarget.statusRevision,
      ...(trimmedComment ? { comment: trimmedComment } : {}),
    };

    try {
      const response = await approveMutation.mutateAsync({
        workspaceId: frozenTarget.workspaceId,
        projectId: frozenTarget.projectId,
        taskId: frozenTarget.taskId,
        body: frozenBody,
      });

      toast.success(
        t("tasks:execution.acceptance.toasts.approved", {
          defaultValue:
            "Delivery accepted. Task moved to Done (merge the PR manually on GitHub).",
        }),
      );
      onApproved(response);
      onOpenChange(false);
    } catch (error) {
      const info = extractRuntimeErrorInfo(error);
      setSubmitError({
        code: info.code,
        message: resolveRunExecutionErrorMessage(
          error,
          "tasks:execution.acceptance.toasts.approveFailed",
          "Could not approve acceptance.",
          t,
        ),
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        className="sm:max-w-lg"
        data-testid="approve-acceptance-dialog"
      >
        <form className="contents" onSubmit={handleSubmit} noValidate>
          <DialogHeader>
            <DialogTitle>
              {t("tasks:execution.acceptance.approveDialog.title", {
                defaultValue: "Approve delivery acceptance",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("tasks:execution.acceptance.approveDialog.description", {
                defaultValue:
                  "Confirm that the selected candidate satisfies review, QA, and task acceptance criteria.",
              })}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel className="space-y-4">
            {lockedTarget ? (
              <div
                data-testid="approve-target-snapshot"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/35 px-3 py-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2 font-mono">
                  <Badge variant="secondary" size="sm">
                    {lockedTarget.candidateLabel}
                  </Badge>
                  <span
                    className="inline-flex items-center gap-1 text-foreground"
                    title={lockedTarget.headCommit}
                  >
                    <GitCommitHorizontalIcon
                      aria-hidden="true"
                      className="size-3.5 text-muted-foreground"
                    />
                    {shortSha(lockedTarget.headCommit)}
                  </span>
                  {lockedTarget.prNumber != null ? (
                    <Badge variant="outline" size="sm">
                      <GitPullRequestIcon aria-hidden="true" />#
                      {lockedTarget.prNumber}
                    </Badge>
                  ) : null}
                </div>
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {t("tasks:execution.acceptance.revisionLabel", {
                    revision: lockedTarget.statusRevision,
                    defaultValue: `rev #${lockedTarget.statusRevision}`,
                  })}
                </span>
              </div>
            ) : null}

            {targetDrifted ? (
              <Alert
                variant="warning"
                data-testid="acceptance-target-drifted-alert"
              >
                <AlertTriangleIcon aria-hidden="true" />
                <AlertTitle className="text-xs">
                  {t("tasks:execution.acceptance.dialogs.targetDriftedTitle", {
                    defaultValue: "Candidate or task status changed",
                  })}
                </AlertTitle>
                <AlertDescription className="flex flex-col gap-2 text-xs">
                  <span className="text-warning-foreground">
                    {t("tasks:execution.acceptance.dialogs.targetDriftedBody", {
                      defaultValue:
                        "The candidate or task status changed while this dialog was open. Close and inspect the latest candidate before deciding.",
                    })}
                  </span>
                  <div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="acceptance-close-review-latest"
                      onClick={() => onOpenChange(false)}
                    >
                      {t(
                        "tasks:execution.acceptance.actions.closeAndReviewLatest",
                        {
                          defaultValue: "Close & Review Latest",
                        },
                      )}
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            <Alert variant="info" data-testid="approve-manual-merge-notice">
              <GitPullRequestIcon aria-hidden="true" />
              <AlertTitle className="text-xs">
                {t(
                  "tasks:execution.acceptance.approveDialog.manualMergeTitle",
                  {
                    defaultValue: "Task moves to Done — PR is NOT auto-merged",
                  },
                )}
              </AlertTitle>
              <AlertDescription className="text-xs">
                {t("tasks:execution.acceptance.approveDialog.manualMergeBody", {
                  defaultValue:
                    "Approving transitions this task to Done and discards staged bundles only. You must still merge the GitHub Pull Request manually on GitHub.",
                })}
              </AlertDescription>
            </Alert>

            {submitError ? (
              <Alert
                variant={conflict ? "warning" : "error"}
                data-testid={
                  conflict
                    ? "acceptance-conflict-alert"
                    : "approve-acceptance-error"
                }
                data-error-code={submitError.code}
              >
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription className="flex flex-col gap-2 text-xs">
                  <span
                    className={
                      conflict
                        ? "text-warning-foreground"
                        : "text-destructive-foreground"
                    }
                  >
                    {submitError.message}
                  </span>
                  {reloadError ? (
                    <p
                      role="alert"
                      data-testid="acceptance-reload-error"
                      className="text-destructive-foreground"
                    >
                      {reloadError}
                    </p>
                  ) : null}
                  {conflict ? (
                    <div>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid="acceptance-reload-latest-button"
                        disabled={isReloading}
                        onClick={() => void handleReload()}
                      >
                        <RefreshCwIcon
                          aria-hidden="true"
                          className={cn(
                            "size-3",
                            isReloading && "animate-spin",
                          )}
                        />
                        {t("tasks:execution.acceptance.actions.reloadLatest", {
                          defaultValue: "Reload Latest",
                        })}
                      </Button>
                    </div>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={commentId}>
                  {t("tasks:execution.acceptance.approveDialog.commentLabel", {
                    defaultValue: "Acceptance note (optional)",
                  })}
                </Label>
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {comment.length}/{MAX_COMMENT_LENGTH}
                </span>
              </div>
              <Textarea
                ref={commentRef}
                id={commentId}
                name="comment"
                rows={3}
                maxLength={MAX_COMMENT_LENGTH}
                value={comment}
                disabled={approveMutation.isPending}
                aria-invalid={Boolean(commentError)}
                aria-describedby={
                  commentError
                    ? `${commentHelpId} ${commentErrorId}`
                    : commentHelpId
                }
                placeholder={t(
                  "tasks:execution.acceptance.approveDialog.commentPlaceholder",
                  {
                    defaultValue:
                      "Optional audit note recorded in the immutable acceptance log.",
                  },
                )}
                onChange={(event) => {
                  setComment(event.target.value);
                  if (commentError) setCommentError(null);
                  if (submitError && !conflict) setSubmitError(null);
                }}
              />
              <p
                id={commentHelpId}
                className="text-[11px] text-muted-foreground"
              >
                {t("tasks:execution.acceptance.approveDialog.commentHint", {
                  defaultValue:
                    "Stored immutably alongside your name, candidate SHA, and PR reference.",
                })}
              </p>
              {commentError ? (
                <p
                  id={commentErrorId}
                  role="alert"
                  className="text-xs text-destructive-foreground"
                >
                  {commentError}
                </p>
              ) : null}
            </div>
          </DialogPanel>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={approveMutation.isPending}
              onClick={() => onOpenChange(false)}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="submit"
              data-testid="confirm-approve-acceptance-button"
              loading={approveMutation.isPending}
              disabled={submitBlocked}
            >
              <CheckCircle2Icon aria-hidden="true" className="size-3.5" />
              {t("tasks:execution.acceptance.approveDialog.submit", {
                defaultValue: "Approve & Mark Done",
              })}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

type RejectAcceptanceDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  projectId: string;
  taskId: string;
  candidate: AcceptanceCandidate | null;
  candidateLabel: string;
  statusRevision: number;
  isReloading: boolean;
  onReloadLatest: () => Promise<AcceptanceReloadResult>;
  onRejected: (response: RejectAcceptanceResponse) => void;
};

export function RejectAcceptanceDialog({
  open,
  onOpenChange,
  workspaceId,
  projectId,
  taskId,
  candidate,
  candidateLabel,
  statusRevision,
  isReloading,
  onReloadLatest,
  onRejected,
}: RejectAcceptanceDialogProps) {
  const { t } = useTranslation();
  const rejectMutation = useRejectTaskAcceptance();
  const [lockedTarget, setLockedTarget] =
    useState<LockedAcceptanceTarget | null>(() =>
      open
        ? snapshotTarget(
            workspaceId,
            projectId,
            taskId,
            candidate,
            candidateLabel,
            statusRevision,
          )
        : null,
    );
  const [reason, setReason] = useState("");
  const [autoDispatchRework, setAutoDispatchRework] = useState(true);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<{
    code?: string;
    message: string;
  } | null>(null);
  const [reloadError, setReloadError] = useState<string | null>(null);

  const reasonId = useId();
  const reasonHelpId = useId();
  const reasonErrorId = useId();
  const autoDispatchId = useId();
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const wasOpenRef = useRef(open);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open) {
      setLockedTarget(null);
      setReason("");
      setAutoDispatchRework(true);
      setReasonError(null);
      setSubmitError(null);
      setReloadError(null);
      return;
    }
    if (justOpened) {
      setLockedTarget(
        snapshotTarget(
          workspaceId,
          projectId,
          taskId,
          candidate,
          candidateLabel,
          statusRevision,
        ),
      );
      setReason("");
      setAutoDispatchRework(true);
      setReasonError(null);
      setSubmitError(null);
      setReloadError(null);
    }
  }, [
    open,
    workspaceId,
    projectId,
    taskId,
    candidate,
    candidateLabel,
    statusRevision,
  ]);

  const trimmedLength = reason.trim().length;
  const conflict = isOptimisticConflict(submitError?.code);
  const targetDrifted =
    open &&
    hasTargetDrifted(lockedTarget, {
      workspaceId,
      projectId,
      taskId,
      candidate,
      statusRevision,
    });
  const submitBlocked =
    rejectMutation.isPending || !lockedTarget || conflict || targetDrifted;

  const validateReason = (value: string): string | null => {
    if (value.includes("\0")) {
      return t("tasks:execution.acceptance.dialogs.invalidNullChar", {
        defaultValue: "Input cannot contain NUL control characters.",
      });
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return t("tasks:execution.acceptance.rejectDialog.reasonRequired", {
        defaultValue:
          "Enter a non-empty rejection reason so the developer knows what to fix.",
      });
    }
    if (trimmed.length > MAX_COMMENT_LENGTH) {
      return t("tasks:execution.acceptance.rejectDialog.reasonTooLong", {
        max: MAX_COMMENT_LENGTH,
        defaultValue: `Rejection reason must be at most ${MAX_COMMENT_LENGTH} characters after trimming.`,
      });
    }
    return null;
  };

  const handleReload = async () => {
    setReloadError(null);
    try {
      const result = await onReloadLatest();
      if (
        !result ||
        result.isError ||
        result.isRefetchError ||
        Boolean(result.error) ||
        !result.data
      ) {
        setReloadError(
          resolveRunExecutionErrorMessage(
            result?.error,
            "tasks:execution.acceptance.errors.reloadFailed",
            "Could not reload the latest acceptance state. Try again.",
            t,
          ),
        );
        return;
      }

      setSubmitError(null);
      setReloadError(null);
      const latestCandidateId =
        result.data.currentCandidate?.candidateId ?? null;
      const latestRevision = result.data.task.statusRevision;
      if (
        lockedTarget &&
        (latestCandidateId !== lockedTarget.candidateId ||
          latestRevision !== lockedTarget.statusRevision)
      ) {
        onOpenChange(false);
      }
    } catch (error) {
      setReloadError(
        resolveRunExecutionErrorMessage(
          error,
          "tasks:execution.acceptance.errors.reloadFailed",
          "Could not reload the latest acceptance state. Try again.",
          t,
        ),
      );
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitBlocked || !lockedTarget) return;

    const validationError = validateReason(reason);
    if (validationError) {
      setReasonError(validationError);
      reasonRef.current?.focus();
      return;
    }

    setReasonError(null);
    setSubmitError(null);
    setReloadError(null);

    const frozenTarget = lockedTarget;
    const frozenBody = {
      candidateId: frozenTarget.candidateId,
      expectedStatusRevision: frozenTarget.statusRevision,
      reason: reason.trim(),
      autoDispatchRework,
    };

    try {
      const response = await rejectMutation.mutateAsync({
        workspaceId: frozenTarget.workspaceId,
        projectId: frozenTarget.projectId,
        taskId: frozenTarget.taskId,
        body: frozenBody,
      });

      toast.success(
        response.reworkDispatch.status === "dispatched"
          ? t("tasks:execution.acceptance.toasts.rejectedDispatched", {
              defaultValue:
                "Candidate rejected. Task moved to Ready and developer rework run dispatched.",
            })
          : response.reworkDispatch.status === "waiting_for_node"
            ? t("tasks:execution.acceptance.toasts.rejectedWaiting", {
                defaultValue:
                  "Candidate rejected. Task moved to Ready and waiting for an online Runtime node.",
              })
            : t("tasks:execution.acceptance.toasts.rejectedSkipped", {
                defaultValue:
                  "Candidate rejected. Task moved to Ready for manual rework dispatch.",
              }),
      );
      onRejected(response);
      onOpenChange(false);
    } catch (error) {
      const info = extractRuntimeErrorInfo(error);
      setSubmitError({
        code: info.code,
        message: resolveRunExecutionErrorMessage(
          error,
          "tasks:execution.acceptance.toasts.rejectFailed",
          "Could not reject candidate.",
          t,
        ),
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        className="sm:max-w-lg"
        data-testid="reject-acceptance-dialog"
      >
        <form className="contents" onSubmit={handleSubmit} noValidate>
          <DialogHeader>
            <DialogTitle>
              {t("tasks:execution.acceptance.rejectDialog.title", {
                defaultValue: "Reject candidate with reason",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("tasks:execution.acceptance.rejectDialog.description", {
                defaultValue:
                  "Moves the task back to Ready, increments human rejections independently of auto-review P0 counts, and forwards your reason to the next developer run.",
              })}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel className="space-y-4">
            {lockedTarget ? (
              <div
                data-testid="reject-target-snapshot"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/35 px-3 py-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2 font-mono">
                  <Badge variant="secondary" size="sm">
                    {lockedTarget.candidateLabel}
                  </Badge>
                  <span
                    className="inline-flex items-center gap-1 text-foreground"
                    title={lockedTarget.headCommit}
                  >
                    <GitCommitHorizontalIcon
                      aria-hidden="true"
                      className="size-3.5 text-muted-foreground"
                    />
                    {shortSha(lockedTarget.headCommit)}
                  </span>
                </div>
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {t("tasks:execution.acceptance.revisionLabel", {
                    revision: lockedTarget.statusRevision,
                    defaultValue: `rev #${lockedTarget.statusRevision}`,
                  })}
                </span>
              </div>
            ) : null}

            {targetDrifted ? (
              <Alert
                variant="warning"
                data-testid="acceptance-target-drifted-alert"
              >
                <AlertTriangleIcon aria-hidden="true" />
                <AlertTitle className="text-xs">
                  {t("tasks:execution.acceptance.dialogs.targetDriftedTitle", {
                    defaultValue: "Candidate or task status changed",
                  })}
                </AlertTitle>
                <AlertDescription className="flex flex-col gap-2 text-xs">
                  <span className="text-warning-foreground">
                    {t("tasks:execution.acceptance.dialogs.targetDriftedBody", {
                      defaultValue:
                        "The candidate or task status changed while this dialog was open. Close and inspect the latest candidate before deciding.",
                    })}
                  </span>
                  <div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="acceptance-close-review-latest"
                      onClick={() => onOpenChange(false)}
                    >
                      {t(
                        "tasks:execution.acceptance.actions.closeAndReviewLatest",
                        {
                          defaultValue: "Close & Review Latest",
                        },
                      )}
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            {submitError ? (
              <Alert
                variant={conflict ? "warning" : "error"}
                data-testid={
                  conflict
                    ? "acceptance-conflict-alert"
                    : "reject-acceptance-error"
                }
                data-error-code={submitError.code}
              >
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription className="flex flex-col gap-2 text-xs">
                  <span
                    className={
                      conflict
                        ? "text-warning-foreground"
                        : "text-destructive-foreground"
                    }
                  >
                    {submitError.message}
                  </span>
                  {reloadError ? (
                    <p
                      role="alert"
                      data-testid="acceptance-reload-error"
                      className="text-destructive-foreground"
                    >
                      {reloadError}
                    </p>
                  ) : null}
                  {conflict ? (
                    <div>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid="acceptance-reload-latest-button"
                        disabled={isReloading}
                        onClick={() => void handleReload()}
                      >
                        <RefreshCwIcon
                          aria-hidden="true"
                          className={cn(
                            "size-3",
                            isReloading && "animate-spin",
                          )}
                        />
                        {t("tasks:execution.acceptance.actions.reloadLatest", {
                          defaultValue: "Reload Latest",
                        })}
                      </Button>
                    </div>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={reasonId}>
                  {t("tasks:execution.acceptance.rejectDialog.reasonLabel", {
                    defaultValue: "Rejection reason",
                  })}{" "}
                  <span aria-hidden="true" className="text-destructive">
                    *
                  </span>
                </Label>
                <span
                  data-testid="reject-reason-counter"
                  className={cn(
                    "font-mono text-[11px] tabular-nums",
                    trimmedLength > MAX_COMMENT_LENGTH
                      ? "font-medium text-destructive-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {trimmedLength}/{MAX_COMMENT_LENGTH}
                </span>
              </div>
              <Textarea
                ref={reasonRef}
                id={reasonId}
                name="reason"
                rows={4}
                required
                maxLength={MAX_REASON_RAW_LENGTH}
                value={reason}
                disabled={rejectMutation.isPending}
                aria-invalid={Boolean(reasonError)}
                aria-describedby={
                  reasonError
                    ? `${reasonHelpId} ${reasonErrorId}`
                    : reasonHelpId
                }
                placeholder={t(
                  "tasks:execution.acceptance.rejectDialog.reasonPlaceholder",
                  {
                    defaultValue:
                      "Describe concrete defects, missing acceptance criteria, or required behavior changes...",
                  },
                )}
                onBlur={() => {
                  if (reason.length > 0) {
                    setReasonError(validateReason(reason));
                  }
                }}
                onChange={(event) => {
                  const nextValue = event.target.value;
                  setReason(nextValue);
                  if (reasonError && validateReason(nextValue) === null) {
                    setReasonError(null);
                  }
                  if (submitError && !conflict) setSubmitError(null);
                }}
              />
              <p
                id={reasonHelpId}
                className="text-[11px] text-muted-foreground"
              >
                {t("tasks:execution.acceptance.rejectDialog.reasonHint", {
                  defaultValue:
                    "1–4,000 characters required. Passed as untrusted rework feedback to the next developer run.",
                })}
              </p>
              {reasonError ? (
                <p
                  id={reasonErrorId}
                  role="alert"
                  data-testid="reject-reason-error"
                  className="text-xs text-destructive-foreground"
                >
                  {reasonError}
                </p>
              ) : null}
            </div>

            <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3">
              <Checkbox
                id={autoDispatchId}
                checked={autoDispatchRework}
                disabled={rejectMutation.isPending}
                onCheckedChange={(checked) =>
                  setAutoDispatchRework(Boolean(checked))
                }
                className="mt-0.5"
              />
              <div className="space-y-0.5">
                <Label
                  htmlFor={autoDispatchId}
                  className="cursor-pointer text-xs leading-snug font-medium text-foreground"
                >
                  {t(
                    "tasks:execution.acceptance.rejectDialog.autoDispatchLabel",
                    {
                      defaultValue:
                        "Automatically dispatch developer rework run",
                    },
                  )}
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  {t(
                    "tasks:execution.acceptance.rejectDialog.autoDispatchHint",
                    {
                      defaultValue:
                        "Prefers an online node mapped to this repo with the original agent. If none is free, the task stays in Ready.",
                    },
                  )}
                </p>
              </div>
            </div>
          </DialogPanel>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={rejectMutation.isPending}
              onClick={() => onOpenChange(false)}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="submit"
              variant="destructive"
              data-testid="confirm-reject-acceptance-button"
              loading={rejectMutation.isPending}
              disabled={submitBlocked}
            >
              {autoDispatchRework ? (
                <RotateCcwIcon aria-hidden="true" className="size-3.5" />
              ) : (
                <XCircleIcon aria-hidden="true" className="size-3.5" />
              )}
              {t("tasks:execution.acceptance.rejectDialog.submit", {
                defaultValue: "Reject & Request Rework",
              })}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
