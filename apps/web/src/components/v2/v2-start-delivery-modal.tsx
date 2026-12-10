import { Link, useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  LockIcon,
  RefreshCwIcon,
  RocketIcon,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { V2ApiError } from "@/fetchers/v2/v2-http";
import { useDecideV2Action, useStartTaskDelivery } from "@/hooks/mutations/v2";
import { useV2ActionDetail, useV2Projects } from "@/hooks/queries/v2";
import { toast } from "@/lib/toast";
import type {
  V2CommandPendingApprovalResponse,
  V2DeliveryProjectSummary,
} from "@/types/v2";
import { V2ActionPreview } from "./v2-action-preview";
import {
  resolveV2CodeLabel,
  resolveV2ErrorMessage,
  shortSha256,
} from "./v2-formatters";

const EMPTY_V2_PROJECTS: readonly V2DeliveryProjectSummary[] = [];

/**
 * Splits newline-delimited acceptance criteria, trims whitespace, drops blank lines,
 * and strips ONLY explicit list prefixes with a delimiter and trailing whitespace
 * (preserving leading numbers/percentages such as "99.9% availability", "0 P0 findings", "2FA enabled").
 */
export function parseAcceptanceCriteriaLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^(?:[-*•]\s+|\d+[.)]\s+)/, "").trim())
    .filter(Boolean);
}

type V2StartDeliveryModalProps = {
  open: boolean;
  workspaceId: string;
  defaultProjectId?: string;
  onClose: () => void;
};

export function V2StartDeliveryModal({
  open,
  workspaceId,
  defaultProjectId,
  onClose,
}: V2StartDeliveryModalProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const projectFieldId = useId();
  const titleFieldId = useId();
  const descFieldId = useId();
  const criteriaFieldId = useId();

  const v2ProjectsQuery = useV2Projects(workspaceId, {
    enabled: open && !defaultProjectId,
  });
  const projects = v2ProjectsQuery.data?.projects ?? EMPTY_V2_PROJECTS;
  const startMutation = useStartTaskDelivery(workspaceId);
  const decideMutation = useDecideV2Action(workspaceId);

  const [projectId, setProjectId] = useState(defaultProjectId ?? "");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [criteriaText, setCriteriaText] = useState("");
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
  const prevScopeRef = useRef(`${workspaceId}::${defaultProjectId ?? ""}`);
  const sessionTokenRef = useRef(0);

  // Invalidate any in-flight async handlers on unmount.
  useEffect(() => {
    return () => {
      sessionTokenRef.current += 1;
    };
  }, []);

  // Reset form ONLY on open transition (false -> true) or workspace/defaultProjectId switch while open.
  useEffect(() => {
    const scopeKey = `${workspaceId}::${defaultProjectId ?? ""}`;
    const opening = open && !wasOpenRef.current;
    const closing = !open && wasOpenRef.current;
    const targetChangedWhileOpen =
      open && wasOpenRef.current && prevScopeRef.current !== scopeKey;

    if (closing) {
      sessionTokenRef.current += 1;
    } else if (opening || targetChangedWhileOpen) {
      sessionTokenRef.current += 1;
      setProjectId(defaultProjectId ?? "");
      setTitle("");
      setDescription("");
      setCriteriaText("");
      setErrorMessage(null);
      setPendingAction(null);
      setConfirmedReceipt(null);
    }

    wasOpenRef.current = open;
    prevScopeRef.current = scopeKey;
  }, [open, workspaceId, defaultProjectId]);

  // Separately fill the first available active v2 project when none is selected yet.
  // Never clears user edits or an already-generated pendingAction on background refetches.
  useEffect(() => {
    if (!open || defaultProjectId || pendingAction) return;
    if (projects.length === 0) return;
    setProjectId((current) =>
      current && projects.some((p) => p.id === current)
        ? current
        : (projects[0]?.id ?? ""),
    );
  }, [open, defaultProjectId, pendingAction, projects]);

  const parsedCriteria = useMemo(
    () => parseAcceptanceCriteriaLines(criteriaText),
    [criteriaText],
  );

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (
      !projectId ||
      !title.trim() ||
      !description.trim() ||
      parsedCriteria.length === 0
    ) {
      return;
    }
    const token = sessionTokenRef.current;
    setErrorMessage(null);
    try {
      const response = await startMutation.mutateAsync({
        projectId,
        title: title.trim(),
        description: description.trim(),
        acceptanceCriteria: parsedCriteria,
      });
      if (token !== sessionTokenRef.current) return;
      if (response.status !== "pending_approval") {
        const taskId =
          typeof response.result?.taskId === "string"
            ? response.result.taskId
            : typeof response.receipt?.resultRef?.taskId === "string"
              ? response.receipt.resultRef.taskId
              : undefined;
        setPendingAction(null);
        setConfirmedReceipt({ receiptId: response.receipt.id, taskId });
        toast.success(
          t("workspace:v2.startDelivery.confirmedToast", {
            defaultValue: "Delivery confirmed and dispatched.",
          }),
        );
        return;
      }
      setConfirmedReceipt(null);
      setPendingAction(response);
      toast.success(
        t("workspace:v2.startDelivery.proposedToast", {
          defaultValue: "Delivery plan proposed. Confirm to start execution.",
        }),
      );
    } catch (error) {
      if (token !== sessionTokenRef.current) return;
      setErrorMessage(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.startDelivery.submitFailed",
          "Could not start delivery plan.",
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

  const handleConfirm = async () => {
    if (!pendingAction || !canConfirmPending) return;
    const token = sessionTokenRef.current;
    const activeWorkspaceId = workspaceId;
    setErrorMessage(null);
    try {
      const result = await decideMutation.mutateAsync({
        actionId: pendingAction.actionId,
        decision: "confirm",
      });
      if (token !== sessionTokenRef.current) return;
      toast.success(
        t("workspace:v2.startDelivery.confirmedToast", {
          defaultValue: "Delivery confirmed and dispatched.",
        }),
      );
      const createdTaskId =
        result.status === "confirmed" &&
        typeof result.receipt?.resultRef?.taskId === "string"
          ? result.receipt.resultRef.taskId
          : undefined;
      sessionTokenRef.current += 1;
      onClose();
      if (createdTaskId) {
        void navigate({
          to: "/dashboard/workspace/$workspaceId/deliveries",
          params: { workspaceId: activeWorkspaceId },
          search: { taskId: createdTaskId },
        });
      }
    } catch (error) {
      if (token !== sessionTokenRef.current) return;
      if (error instanceof V2ApiError && error.status === 409) {
        void pendingDetailQuery.refetch();
      }
      setErrorMessage(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.actions.confirmFailed",
          "Could not confirm delivery start.",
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
      await decideMutation.mutateAsync({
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
      <DialogContent className="max-w-xl" data-testid="v2-start-delivery-modal">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <RocketIcon
              aria-hidden="true"
              className="size-4 text-muted-foreground"
            />
            <span>
              {t("workspace:v2.startDelivery.title", {
                defaultValue: "Start repo-less PRD delivery",
              })}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t("workspace:v2.startDelivery.description", {
              defaultValue:
                "Define the goal and acceptance criteria. Orbyt generates a bounded delivery plan for your confirmation before dispatching.",
            })}
          </DialogDescription>
        </DialogHeader>

        {confirmedReceipt ? (
          <>
            <DialogPanel className="space-y-3">
              <Alert variant="success" data-testid="v2-start-delivery-confirmed">
                <CheckCircle2Icon aria-hidden="true" />
                <AlertTitle className="text-xs">
                  {t("workspace:v2.startDelivery.confirmedTitle", {
                    defaultValue: "Delivery confirmed and dispatched",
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
                      data-testid="v2-start-delivery-confirmed-link"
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
                  data-testid="v2-start-delivery-pending-hidden"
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
                  <Alert variant="info" data-testid="v2-start-delivery-pending">
                    <CheckCircle2Icon aria-hidden="true" />
                    <AlertTitle className="text-xs">
                      {t("workspace:v2.startDelivery.pendingTitle", {
                        defaultValue: "Delivery plan ready for confirmation",
                      })}
                    </AlertTitle>
                    <AlertDescription className="space-y-2 text-xs">
                      <p>
                        {t("workspace:v2.startDelivery.pendingBody", {
                          defaultValue:
                            "Confirm to create the delivery task and dispatch the produce → independent review → human gate workflow.",
                        })}
                      </p>
                    </AlertDescription>
                  </Alert>

                  <div className="rounded-lg border border-border bg-muted/20 p-3">
                    <V2ActionPreview
                      command="task.delivery.start"
                      projectId={
                        pendingDetail?.action.projectId ?? projectId ?? undefined
                      }
                      projectName={
                        projects.find((p) => p.id === projectId)?.name ?? null
                      }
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
                      data-testid="v2-start-delivery-blocked-reason"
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
            <DialogFooter className="flex flex-wrap items-center justify-between gap-2">
              {!isPendingHidden ? (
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
                  <ExternalLinkIcon aria-hidden="true" className="size-3" />
                </Link>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onClose}
                >
                  {t("common:actions.close")}
                </Button>
                {!isPendingHidden &&
                (pendingDetailQuery.isPending || canCancelPending) ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="v2-start-delivery-cancel-action-btn"
                    disabled={
                      pendingDetailQuery.isPending ||
                      !canCancelPending ||
                      decideMutation.isPending
                    }
                    onClick={() => void handleCancelPending()}
                  >
                    {t("common:actions.cancel")}
                  </Button>
                ) : null}
                {!isPendingHidden &&
                (pendingDetailQuery.isPending || canConfirmPending) ? (
                  <Button
                    type="button"
                    size="sm"
                    data-testid="v2-start-delivery-confirm-btn"
                    loading={decideMutation.isPending}
                    disabled={
                      pendingDetailQuery.isPending || !canConfirmPending
                    }
                    onClick={() => void handleConfirm()}
                  >
                    {t("workspace:v2.actions.confirmExecute", {
                      defaultValue: "Confirm & execute",
                    })}
                  </Button>
                ) : null}
              </div>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={handleSubmit}>
            <DialogPanel className="space-y-4">
              {errorMessage ? (
                <Alert variant="error">
                  <AlertTriangleIcon aria-hidden="true" />
                  <AlertDescription className="text-xs">
                    {errorMessage}
                  </AlertDescription>
                </Alert>
              ) : null}

              {!defaultProjectId ? (
                <div className="space-y-1.5">
                  <Label
                    htmlFor={projectFieldId}
                    className="text-xs font-medium"
                  >
                    {t("workspace:v2.startDelivery.projectLabel", {
                      defaultValue: "Target v2 project",
                    })}
                  </Label>
                  {v2ProjectsQuery.isError ? (
                    <Alert
                      variant="error"
                      data-testid="v2-start-delivery-projects-error"
                    >
                      <AlertTriangleIcon aria-hidden="true" />
                      <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span>
                          {resolveV2ErrorMessage(
                            v2ProjectsQuery.error,
                            "workspace:v2.startDelivery.projectsLoadFailed",
                            "Could not load AI-Native delivery projects.",
                            t,
                          )}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => void v2ProjectsQuery.refetch()}
                        >
                          <RefreshCwIcon
                            aria-hidden="true"
                            className="size-3"
                          />
                          {t("common:error.tryAgain")}
                        </Button>
                      </AlertDescription>
                    </Alert>
                  ) : !v2ProjectsQuery.isPending && projects.length === 0 ? (
                    <p
                      data-testid="v2-start-delivery-no-v2-projects"
                      className="rounded-lg border border-dashed border-border bg-muted/25 p-2.5 text-xs text-muted-foreground"
                    >
                      {t("workspace:v2.startDelivery.noV2Projects", {
                        defaultValue:
                          "No active AI-Native (v2) delivery projects found. Create a repo-less AI-Native project first.",
                      })}
                    </p>
                  ) : (
                    <Select
                      value={projectId}
                      onValueChange={(value) => setProjectId(value ?? "")}
                    >
                      <SelectTrigger
                        id={projectFieldId}
                        data-testid="v2-start-delivery-project-select"
                      >
                        <SelectValue
                          placeholder={t(
                            "workspace:v2.startDelivery.projectPlaceholder",
                            { defaultValue: "Select a v2 project" },
                          )}
                        />
                      </SelectTrigger>
                      <SelectContent>
                        {projects.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor={titleFieldId} className="text-xs font-medium">
                  {t("workspace:v2.startDelivery.titleLabel", {
                    defaultValue: "Delivery title",
                  })}
                </Label>
                <Input
                  id={titleFieldId}
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("workspace:v2.startDelivery.titlePlaceholder", {
                    defaultValue: "e.g. Self-serve workspace onboarding PRD",
                  })}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={descFieldId} className="text-xs font-medium">
                  {t("workspace:v2.startDelivery.descriptionLabel", {
                    defaultValue: "Goal & context",
                  })}
                </Label>
                <Textarea
                  id={descFieldId}
                  rows={3}
                  required
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t(
                    "workspace:v2.startDelivery.descriptionPlaceholder",
                    {
                      defaultValue:
                        "Summarize user scope, constraints, and expected deliverables...",
                    },
                  )}
                />
              </div>

              <div className="space-y-1.5">
                <Label
                  htmlFor={criteriaFieldId}
                  className="text-xs font-medium"
                >
                  {t("workspace:v2.startDelivery.criteriaLabel", {
                    defaultValue: "Acceptance criteria (one per line)",
                  })}
                </Label>
                <Textarea
                  id={criteriaFieldId}
                  rows={4}
                  required
                  value={criteriaText}
                  onChange={(e) => setCriteriaText(e.target.value)}
                  placeholder={t(
                    "workspace:v2.startDelivery.criteriaPlaceholder",
                    {
                      defaultValue:
                        "Defines target persona and success metrics\nIncludes security and error states\nLists out-of-scope boundaries",
                    },
                  )}
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onClose}
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                size="sm"
                data-testid="v2-start-delivery-submit-btn"
                loading={startMutation.isPending}
                disabled={
                  !projectId ||
                  !title.trim() ||
                  !description.trim() ||
                  parsedCriteria.length === 0
                }
              >
                {t("workspace:v2.startDelivery.submitButton", {
                  defaultValue: "Generate plan",
                })}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
