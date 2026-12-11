import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  CpuIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  PlayIcon,
  RefreshCwIcon,
  ServerIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react";
import {
  type FormEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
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
import {
  extractRuntimeErrorInfo,
  resolveRunExecutionErrorMessage,
} from "@/hooks/mutations/runtime/runtime-error";
import { useDispatchTaskRun } from "@/hooks/mutations/runtime/use-dispatch-task-run";
import { taskAcceptanceQueryKey } from "@/hooks/queries/runtime/run-cache";
import { useGetRuntimes } from "@/hooks/queries/runtime/use-get-runtimes";
import { useGetTaskWorkflowState } from "@/hooks/queries/runtime/use-get-task-workflow-state";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import type {
  EligibleReviewNode,
  ProjectEnoiaBinding,
  RunRole,
  RuntimeNodeSummary,
} from "@/types/runtime";
import { shortSha } from "./run-event-utils";

type DispatchRunDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  projectId: string;
  taskId: string;
  binding: ProjectEnoiaBinding | null;
  backgroundQueryError?: boolean;
  backgroundQueryErrorMessage?: string;
  onDispatched?: (runId: string) => void;
};

const ROLES: readonly RunRole[] = ["developer", "architect", "reviewer", "qa"];

const TIMEOUT_PRESETS = [
  { seconds: 30, labelKey: "30s", fallback: "30s" },
  { seconds: 600, labelKey: "10m", fallback: "10m" },
  { seconds: 1200, labelKey: "20m", fallback: "20m" },
  { seconds: 3600, labelKey: "60m", fallback: "60m" },
] as const;

type ReviewNodeGroup = {
  nodeId: string;
  node: RuntimeNodeSummary | null;
  targets: EligibleReviewNode[];
  hasHeterogeneous: boolean;
};

function parseAllowedPathsHint(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function isReadOnlyRole(role: RunRole): boolean {
  return role === "reviewer" || role === "qa";
}

function pickDefaultRole(availableRoles: readonly RunRole[]): RunRole {
  return (
    ROLES.find((candidateRole) => availableRoles.includes(candidateRole)) ??
    availableRoles[0] ??
    "developer"
  );
}

function formatNodeOptionLabel(node: RuntimeNodeSummary): string {
  const platform =
    node.platformOs && node.platformArch
      ? `${node.platformOs}/${node.platformArch}`
      : node.platformOs || "—";
  const freeSlots = Math.max(0, node.maxConcurrency - node.activeRunCount);
  return `${node.name} (${platform} · ${freeSlots}/${node.maxConcurrency})`;
}

export function DispatchRunDialog({
  open,
  onOpenChange,
  workspaceId,
  projectId,
  taskId,
  binding,
  backgroundQueryError = false,
  backgroundQueryErrorMessage,
  onDispatched,
}: DispatchRunDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const runtimesQuery = useGetRuntimes(workspaceId, {
    enabled: open && Boolean(workspaceId),
    enableStream: false,
  });
  const workflowStateQuery = useGetTaskWorkflowState(workspaceId, taskId, {
    enabled: open && Boolean(workspaceId) && Boolean(taskId),
  });
  const dispatchMutation = useDispatchTaskRun();

  const onlineNodes = useMemo(
    () => (runtimesQuery.data ?? []).filter((node) => node.status === "online"),
    [runtimesQuery.data],
  );

  const workflowData = workflowStateQuery.data;
  const availableDispatchRoles = useMemo(
    () => workflowData?.availableDispatchRoles ?? [],
    [workflowData?.availableDispatchRoles],
  );
  const eligibleReviewNodes = useMemo(
    () => workflowData?.eligibleReviewNodes ?? [],
    [workflowData?.eligibleReviewNodes],
  );
  const currentCandidate = workflowData?.currentCandidate ?? null;
  const workflowState = workflowData?.workflowState ?? null;
  const repoMismatch = Boolean(
    workflowData?.repoMismatch || currentCandidate?.repoMismatch,
  );

  const [nodeId, setNodeId] = useState("");
  const [role, setRole] = useState<RunRole>("developer");
  const [agent, setAgent] = useState("");
  const [allowedPathsText, setAllowedPathsText] = useState("");
  const [testCommand, setTestCommand] = useState("");
  const [timeoutSecText, setTimeoutSecText] = useState("1200");
  const [submitError, setSubmitError] = useState<{
    code?: string;
    message: string;
  } | null>(null);
  const [reloadCandidateError, setReloadCandidateError] = useState<
    string | null
  >(null);
  const [timeoutError, setTimeoutError] = useState<string | null>(null);

  const nodeSelectId = useId();
  const roleLegendId = useId();
  const agentSelectId = useId();
  const pathsId = useId();
  const testCommandId = useId();
  const timeoutId = useId();

  const reviewMode = isReadOnlyRole(role);

  const reviewNodeGroups = useMemo<ReviewNodeGroup[]>(() => {
    const onlineById = new Map(onlineNodes.map((node) => [node.nodeId, node]));
    const groups = new Map<string, ReviewNodeGroup>();

    for (const target of eligibleReviewNodes) {
      const existing = groups.get(target.nodeId);
      if (existing) {
        existing.targets.push(target);
        if (target.heterogeneous) {
          existing.hasHeterogeneous = true;
        }
      } else {
        groups.set(target.nodeId, {
          nodeId: target.nodeId,
          node: onlineById.get(target.nodeId) ?? null,
          targets: [target],
          hasHeterogeneous: target.heterogeneous,
        });
      }
    }

    return Array.from(groups.values()).sort(
      (left, right) =>
        Number(right.hasHeterogeneous) - Number(left.hasHeterogeneous) ||
        left.nodeId.localeCompare(right.nodeId),
    );
  }, [eligibleReviewNodes, onlineNodes]);

  const reviewNodeGroupById = useMemo(
    () => new Map(reviewNodeGroups.map((group) => [group.nodeId, group])),
    [reviewNodeGroups],
  );

  const selectableNodeOptions = useMemo(() => {
    if (reviewMode) {
      return reviewNodeGroups.map((group) => ({
        nodeId: group.nodeId,
        node: group.node,
        reviewGroup: group,
      }));
    }
    return onlineNodes.map((node) => ({
      nodeId: node.nodeId,
      node,
      reviewGroup: null as ReviewNodeGroup | null,
    }));
  }, [onlineNodes, reviewMode, reviewNodeGroups]);

  const selectedNodeOption = useMemo(
    () =>
      selectableNodeOptions.find((option) => option.nodeId === nodeId) ?? null,
    [nodeId, selectableNodeOptions],
  );

  const selectedNode = selectedNodeOption?.node ?? null;
  const selectedReviewGroup = selectedNodeOption?.reviewGroup ?? null;

  const reviewAgentTargets = useMemo(() => {
    if (!reviewMode || !selectedReviewGroup) return [];
    return [...selectedReviewGroup.targets].sort(
      (left, right) =>
        Number(right.heterogeneous) - Number(left.heterogeneous) ||
        left.agent.localeCompare(right.agent),
    );
  }, [reviewMode, selectedReviewGroup]);

  const availableAgents = useMemo(() => {
    if (reviewMode) {
      return reviewAgentTargets.map((target) => target.agent);
    }
    return [...(selectedNode?.agents ?? [])].sort();
  }, [reviewAgentTargets, reviewMode, selectedNode]);

  const selectedReviewTarget = useMemo(
    () =>
      reviewMode
        ? (reviewAgentTargets.find((target) => target.agent === agent) ?? null)
        : null,
    [agent, reviewAgentTargets, reviewMode],
  );

  const availableDispatchRolesRef = useRef(availableDispatchRoles);
  availableDispatchRolesRef.current = availableDispatchRoles;
  const userSelectedNodeRef = useRef(false);
  const userSelectedAgentRef = useRef(false);

  // Reset form state when opening or switching tasks
  useEffect(() => {
    if (!open) {
      setNodeId("");
      setAgent("");
      setSubmitError(null);
      setReloadCandidateError(null);
      setTimeoutError(null);
      return;
    }
    userSelectedNodeRef.current = false;
    userSelectedAgentRef.current = false;
    setNodeId("");
    setAgent("");
    const currentAvailableRoles = availableDispatchRolesRef.current;
    setRole(
      currentAvailableRoles.length > 0
        ? pickDefaultRole(currentAvailableRoles)
        : "developer",
    );
    setAllowedPathsText("");
    setTestCommand("");
    setTimeoutSecText("1200");
    setSubmitError(null);
    setReloadCandidateError(null);
    setTimeoutError(null);
  }, [open, taskId]);

  // Reset auto-selection preference when crossing between write and review modes
  useEffect(() => {
    if (!open) return;
    userSelectedNodeRef.current = false;
    userSelectedAgentRef.current = false;
  }, [open, reviewMode]);

  // Synchronize default/selected role with availableDispatchRoles
  useEffect(() => {
    if (!open || !workflowData) return;
    if (availableDispatchRoles.length === 0) return;
    if (!availableDispatchRoles.includes(role)) {
      const nextRole = pickDefaultRole(availableDispatchRoles);
      setRole(nextRole);
      if (isReadOnlyRole(nextRole)) {
        setTestCommand("");
      }
    }
  }, [availableDispatchRoles, open, role, workflowData]);

  // Synchronize selected node with eligible nodes (prioritizing heterogeneous in review mode)
  useEffect(() => {
    if (!open) return;
    if (selectableNodeOptions.length === 0) {
      setNodeId("");
      return;
    }
    const stillValid = selectableNodeOptions.some(
      (option) => option.nodeId === nodeId,
    );
    if (!stillValid || !userSelectedNodeRef.current) {
      if (reviewMode) {
        const preferredNodeId = selectableNodeOptions[0]?.nodeId ?? "";
        if (preferredNodeId !== nodeId) {
          setNodeId(preferredNodeId);
        }
      } else if (!stillValid) {
        const repoMatched = binding?.repoId
          ? selectableNodeOptions.find((option) =>
              option.node?.repoIds.includes(binding.repoId),
            )
          : undefined;
        setNodeId((repoMatched ?? selectableNodeOptions[0])?.nodeId ?? "");
      }
    }
  }, [binding?.repoId, nodeId, open, reviewMode, selectableNodeOptions]);

  // Synchronize selected agent with available agents on the selected node
  useEffect(() => {
    if (!selectedNodeOption) {
      setAgent("");
      return;
    }
    if (availableAgents.length === 0) {
      setAgent("");
      return;
    }
    if (
      !availableAgents.includes(agent) ||
      (reviewMode && !userSelectedAgentRef.current)
    ) {
      const preferredAgent = availableAgents[0] ?? "";
      if (preferredAgent !== agent) {
        setAgent(preferredAgent);
      }
    }
  }, [agent, availableAgents, reviewMode, selectedNodeOption]);

  const handleRoleChange = (nextRole: RunRole) => {
    if (!availableDispatchRoles.includes(nextRole)) return;
    setRole(nextRole);
    if (submitError?.code !== "STALE_CANDIDATE") {
      setSubmitError(null);
    }
    if (isReadOnlyRole(nextRole)) {
      setTestCommand("");
    }
  };

  const hasWorkflowStateError = workflowStateQuery.isError;
  const effectiveBackgroundError =
    backgroundQueryError || hasWorkflowStateError;
  const effectiveBackgroundErrorMessage = backgroundQueryError
    ? backgroundQueryErrorMessage
    : hasWorkflowStateError
      ? resolveRunExecutionErrorMessage(
          workflowStateQuery.error,
          "tasks:execution.workflow.loadFailed",
          "Failed to load task workflow state.",
          t,
        )
      : undefined;

  const noRolesAvailable =
    workflowStateQuery.isSuccess && availableDispatchRoles.length === 0;
  const isCurrentRoleAllowed = availableDispatchRoles.includes(role);

  const onlineRepoNodes = useMemo(
    () =>
      onlineNodes.filter(
        (node) =>
          node.activeRunCount < node.maxConcurrency &&
          node.agents.length > 0 &&
          (!currentCandidate?.repoId ||
            node.repoIds.includes(currentCandidate.repoId)),
      ),
    [currentCandidate?.repoId, onlineNodes],
  );

  const reviewStrictModeBlocked =
    reviewMode &&
    workflowStateQuery.isSuccess &&
    eligibleReviewNodes.length === 0 &&
    (workflowState?.waitingReason === "HETEROGENEOUS_NODE_REQUIRED" ||
      (onlineRepoNodes.length > 0 && Boolean(currentCandidate?.sourceAgent)));

  const reviewNoEligibleNodes =
    reviewMode &&
    workflowStateQuery.isSuccess &&
    eligibleReviewNodes.length === 0;

  const staleCandidateConflict = submitError?.code === "STALE_CANDIDATE";

  const handleReloadLatestCandidate = async () => {
    setReloadCandidateError(null);
    try {
      const [workflowResult] = await Promise.all([
        workflowStateQuery.refetch(),
        queryClient.invalidateQueries({
          queryKey: taskAcceptanceQueryKey(workspaceId, taskId),
        }),
      ]);
      if (
        workflowResult.isError ||
        workflowResult.isRefetchError ||
        Boolean(workflowResult.error) ||
        !workflowResult.data
      ) {
        setReloadCandidateError(
          resolveRunExecutionErrorMessage(
            workflowResult.error,
            "tasks:execution.workflow.loadFailed",
            "Failed to reload the latest candidate state. Try again.",
            t,
          ),
        );
        return;
      }
      setSubmitError(null);
      setReloadCandidateError(null);
    } catch (error) {
      setReloadCandidateError(
        resolveRunExecutionErrorMessage(
          error,
          "tasks:execution.workflow.loadFailed",
          "Failed to reload the latest candidate state. Try again.",
          t,
        ),
      );
    }
  };

  const submitDisabled =
    dispatchMutation.isPending ||
    workflowStateQuery.isLoading ||
    effectiveBackgroundError ||
    noRolesAvailable ||
    !isCurrentRoleAllowed ||
    selectableNodeOptions.length === 0 ||
    reviewNoEligibleNodes ||
    staleCandidateConflict;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitDisabled) return;

    if (!nodeId) {
      setSubmitError({
        message: t("tasks:execution.dispatch.nodeRequired", {
          defaultValue: "Select an online Runtime node to dispatch this task.",
        }),
      });
      return;
    }

    const parsedTimeout = Number(timeoutSecText.trim());
    if (
      !Number.isInteger(parsedTimeout) ||
      parsedTimeout < 1 ||
      parsedTimeout > 86_400
    ) {
      setTimeoutError(
        t("tasks:execution.dispatch.timeoutInvalid", {
          defaultValue:
            "Timeout must be an integer between 1 and 86,400 seconds.",
        }),
      );
      return;
    }

    setTimeoutError(null);
    setSubmitError(null);

    const parsedPaths = parseAllowedPathsHint(allowedPathsText);
    const trimmedTestCommand = reviewMode ? "" : testCommand.trim();
    const frozenWorkspaceId = workspaceId;
    const frozenProjectId = projectId;
    const frozenTaskId = taskId;

    try {
      const response = await dispatchMutation.mutateAsync({
        workspaceId: frozenWorkspaceId,
        projectId: frozenProjectId,
        taskId: frozenTaskId,
        payload: {
          taskId: frozenTaskId,
          nodeId,
          role,
          ...(agent.trim() ? { agent: agent.trim() } : {}),
          ...(parsedPaths.length > 0 ? { allowedPathsHint: parsedPaths } : {}),
          ...(trimmedTestCommand ? { testCommand: trimmedTestCommand } : {}),
          ...(reviewMode && currentCandidate
            ? { expectedCandidateId: currentCandidate.candidateId }
            : {}),
          timeoutSec: parsedTimeout,
        },
      });

      toast.success(
        t("tasks:execution.toasts.dispatched", {
          defaultValue: "Run dispatched to Runtime.",
        }),
      );
      onDispatched?.(response.run.runId);
      onOpenChange(false);
    } catch (error) {
      const info = extractRuntimeErrorInfo(error);
      setSubmitError({
        code: info.code,
        message: resolveRunExecutionErrorMessage(
          error,
          "tasks:execution.toasts.dispatchFailed",
          "Could not dispatch run.",
          t,
        ),
      });
      if (info.code === "STALE_CANDIDATE") {
        void workflowStateQuery.refetch();
        void queryClient.invalidateQueries({
          queryKey: taskAcceptanceQueryKey(frozenWorkspaceId, frozenTaskId),
        });
      }
    }
  };

  const repoNotMappedWarning =
    !reviewMode &&
    selectedNode &&
    binding?.repoId &&
    selectedNode.repoIds.length > 0 &&
    !selectedNode.repoIds.includes(binding.repoId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="sm:max-w-lg">
        <form className="contents" onSubmit={handleSubmit} noValidate>
          <DialogHeader>
            <DialogTitle>
              {t("tasks:execution.dispatch.title", {
                defaultValue: "Dispatch task to Runtime",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("tasks:execution.dispatch.description", {
                defaultValue:
                  "Run a coding or review agent in an isolated Runtime worktree linked to this project.",
              })}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel className="space-y-4">
            {effectiveBackgroundError ? (
              <Alert variant="error" data-testid="dispatch-background-error">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription className="text-xs text-destructive-foreground">
                  {effectiveBackgroundErrorMessage ||
                    t("tasks:execution.dispatch.backgroundError", {
                      defaultValue:
                        "Project Runtime binding or execution history failed to refresh. Retry loading before dispatching.",
                    })}
                </AlertDescription>
              </Alert>
            ) : null}

            {submitError ? (
              <Alert
                variant={staleCandidateConflict ? "warning" : "error"}
                data-testid="dispatch-run-error"
                data-error-code={submitError.code}
              >
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription className="flex flex-col gap-2 text-xs">
                  <span
                    className={
                      staleCandidateConflict
                        ? "text-warning-foreground"
                        : "text-destructive-foreground"
                    }
                  >
                    {submitError.message}
                  </span>
                  {reloadCandidateError ? (
                    <p
                      role="alert"
                      data-testid="dispatch-reload-candidate-error"
                      className="text-destructive-foreground"
                    >
                      {reloadCandidateError}
                    </p>
                  ) : null}
                  {staleCandidateConflict ? (
                    <div>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid="dispatch-reload-candidate-button"
                        disabled={workflowStateQuery.isFetching}
                        onClick={() => void handleReloadLatestCandidate()}
                      >
                        <RefreshCwIcon
                          aria-hidden="true"
                          className={cn(
                            "size-3",
                            workflowStateQuery.isFetching && "animate-spin",
                          )}
                        />
                        {t("tasks:execution.dispatch.reloadLatestCandidate", {
                          defaultValue: "Reload Latest Candidate",
                        })}
                      </Button>
                    </div>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}

            {repoMismatch ? (
              <Alert
                variant="warning"
                data-testid="dispatch-repo-mismatch-alert"
              >
                <AlertTriangleIcon aria-hidden="true" />
                <AlertTitle className="text-xs">
                  {t("tasks:execution.acceptance.repoMismatchTitle", {
                    defaultValue: "Project repository binding changed",
                  })}
                </AlertTitle>
                <AlertDescription className="text-xs">
                  {t("tasks:execution.dispatch.repoMismatchBody", {
                    candidateRepo: currentCandidate?.repoId ?? "—",
                    bindingRepo: binding?.repoId ?? "—",
                    defaultValue: `The current candidate belongs to repository "${currentCandidate?.repoId ?? "—"}", which differs from the bound repository "${binding?.repoId ?? "—"}". Reviewer/QA dispatch is disabled until a new candidate is built on the rebound repository.`,
                  })}
                </AlertDescription>
              </Alert>
            ) : null}

            {noRolesAvailable ? (
              <Alert
                variant="warning"
                data-testid="dispatch-no-available-roles-alert"
              >
                <ShieldAlertIcon aria-hidden="true" />
                <AlertTitle className="text-xs">
                  {t("tasks:execution.dispatch.noAvailableRolesTitle", {
                    defaultValue: "No dispatch roles available for this stage",
                  })}
                </AlertTitle>
                <AlertDescription className="text-xs">
                  {t("tasks:execution.dispatch.noAvailableRolesBody", {
                    defaultValue:
                      "Move the task to Ready for Developer/Architect runs, or to In Review with a reviewable candidate for Reviewer/QA runs.",
                  })}
                </AlertDescription>
              </Alert>
            ) : null}

            {/* Role selection placed first so multi-stage candidate/node filtering is obvious */}
            <fieldset className="space-y-2 border-0 p-0">
              <legend
                id={roleLegendId}
                className="text-sm font-medium text-foreground"
              >
                {t("tasks:execution.dispatch.roleLabel", {
                  defaultValue: "Execution role",
                })}
              </legend>
              <div className="grid grid-cols-2 gap-2">
                {ROLES.map((option) => {
                  const available = availableDispatchRoles.includes(option);
                  const selected = available && role === option;
                  const disabled =
                    dispatchMutation.isPending ||
                    workflowStateQuery.isLoading ||
                    !available;
                  const disabledReason = isReadOnlyRole(option)
                    ? t("tasks:execution.dispatch.roleRequiresInReview", {
                        defaultValue:
                          "Requires In Review with a reviewable candidate",
                      })
                    : t("tasks:execution.dispatch.roleRequiresReady", {
                        defaultValue: "Requires Ready stage",
                      });
                  return (
                    <label
                      key={option}
                      data-testid={`dispatch-role-option-${option}`}
                      data-role-available={available ? "true" : "false"}
                      className={cn(
                        "relative flex items-start gap-2 rounded-lg border p-2.5 text-left transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                        disabled
                          ? "cursor-not-allowed border-border/60 bg-muted/30 opacity-60"
                          : selected
                            ? "cursor-pointer border-primary bg-primary/5"
                            : "cursor-pointer border-border bg-background hover:bg-accent/50",
                      )}
                    >
                      <input
                        type="radio"
                        name={roleLegendId}
                        value={option}
                        checked={selected}
                        disabled={disabled}
                        onChange={() => handleRoleChange(option)}
                        className="sr-only"
                      />
                      <CpuIcon
                        aria-hidden="true"
                        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                      />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="text-xs font-semibold text-foreground">
                          {t(`tasks:execution.roles.${option}`, {
                            defaultValue: option,
                          })}
                        </span>
                        <span className="text-[11px] leading-snug text-muted-foreground">
                          {!available && workflowStateQuery.isSuccess
                            ? disabledReason
                            : t(`tasks:execution.roleHints.${option}`, {
                                defaultValue: isReadOnlyRole(option)
                                  ? "Read-only verification"
                                  : "Workspace read & write",
                              })}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {/* Target Candidate Summary for Reviewer / QA */}
            {reviewMode && currentCandidate ? (
              <div
                data-testid="dispatch-target-candidate"
                className="space-y-1.5 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    {t("tasks:execution.dispatch.targetCandidateTitle", {
                      defaultValue: "Target candidate commit",
                    })}
                  </span>
                  <Badge variant="secondary" size="sm">
                    {t(
                      `tasks:execution.candidateStatus.${currentCandidate.status}`,
                      {
                        defaultValue: currentCandidate.status.replace(
                          /_/g,
                          " ",
                        ),
                      },
                    )}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
                  <span
                    className="inline-flex items-center gap-1 text-foreground"
                    title={currentCandidate.headCommit}
                    data-testid="dispatch-candidate-head-commit"
                  >
                    <GitCommitHorizontalIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    {shortSha(currentCandidate.headCommit)}
                  </span>
                  <span
                    title={currentCandidate.baseCommit}
                    data-testid="dispatch-candidate-base-commit"
                  >
                    {t("tasks:execution.dispatch.candidateBaseCommit", {
                      sha: shortSha(currentCandidate.baseCommit) ?? "—",
                      defaultValue: `base ${shortSha(currentCandidate.baseCommit) ?? "—"}`,
                    })}
                  </span>
                  {currentCandidate.branchName ? (
                    <span
                      className="inline-flex max-w-full items-center gap-1 truncate"
                      data-testid="dispatch-candidate-branch"
                    >
                      <GitBranchIcon
                        aria-hidden="true"
                        className="size-3 shrink-0"
                      />
                      <span className="truncate">
                        {currentCandidate.branchName}
                      </span>
                    </span>
                  ) : null}
                </div>
                {currentCandidate.sourceAgent ? (
                  <p className="text-[11px] text-muted-foreground">
                    {t("tasks:execution.dispatch.candidateSourceAgent", {
                      agent: currentCandidate.sourceAgent,
                      defaultValue: `Authored by agent: ${currentCandidate.sourceAgent}`,
                    })}
                  </p>
                ) : null}
              </div>
            ) : null}

            {/* Runtime node selection */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={nodeSelectId}>
                  {t("tasks:execution.dispatch.nodeLabel", {
                    defaultValue: "Runtime node",
                  })}
                </Label>
                <div className="flex items-center gap-1.5">
                  {reviewMode && selectedReviewGroup ? (
                    selectedReviewGroup.hasHeterogeneous ? (
                      <Badge
                        variant="success"
                        size="sm"
                        data-testid="dispatch-selected-node-heterogeneous-badge"
                      >
                        <ShieldCheckIcon aria-hidden="true" />
                        {t("tasks:execution.reviews.heterogeneousBadge", {
                          defaultValue: "Heterogeneous",
                        })}
                      </Badge>
                    ) : (
                      <Badge
                        variant="warning"
                        size="sm"
                        data-testid="dispatch-selected-node-fallback-badge"
                      >
                        <AlertTriangleIcon aria-hidden="true" />
                        {t("tasks:execution.reviews.sameAgentFallbackBadge", {
                          defaultValue: "Same-Agent Fallback",
                        })}
                      </Badge>
                    )
                  ) : null}
                  {binding?.repoId ? (
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {binding.repoId}
                    </span>
                  ) : null}
                </div>
              </div>

              {reviewNoEligibleNodes ? (
                <Alert
                  variant={reviewStrictModeBlocked ? "error" : "warning"}
                  data-testid="dispatch-no-eligible-review-nodes-alert"
                >
                  <ShieldAlertIcon aria-hidden="true" />
                  <AlertTitle className="text-xs">
                    {reviewStrictModeBlocked
                      ? t("tasks:execution.dispatch.strictHeterogeneousTitle", {
                          defaultValue: "Heterogeneous review node required",
                        })
                      : t("tasks:execution.dispatch.noEligibleReviewTitle", {
                          defaultValue: "No eligible review nodes available",
                        })}
                  </AlertTitle>
                  <AlertDescription className="text-xs">
                    <span>
                      {reviewStrictModeBlocked
                        ? t(
                            "tasks:execution.dispatch.strictHeterogeneousBody",
                            {
                              agent: currentCandidate?.sourceAgent ?? "unknown",
                              defaultValue: `Strict heterogeneous review is enabled for this project. Dispatch is blocked until an online node with free capacity and a different agent than "${currentCandidate?.sourceAgent ?? "unknown"}" is available.`,
                            },
                          )
                        : t("tasks:execution.dispatch.noEligibleReviewBody", {
                            defaultValue:
                              "No online Runtime node currently has free slots and the candidate repository mapped for review.",
                          })}
                    </span>
                    <Link
                      to="/dashboard/workspace/$workspaceId/runtimes"
                      params={{ workspaceId }}
                      className="w-fit font-medium text-foreground underline underline-offset-2"
                    >
                      {t("tasks:execution.dispatch.manageRuntimesLink", {
                        defaultValue: "Open Runtime Nodes",
                      })}
                    </Link>
                  </AlertDescription>
                </Alert>
              ) : selectableNodeOptions.length === 0 ? (
                <Alert variant="warning" data-testid="no-online-runtimes-alert">
                  <ServerIcon aria-hidden="true" />
                  <AlertTitle>
                    {t("tasks:execution.dispatch.noOnlineNodesTitle", {
                      defaultValue: "No online Runtime nodes available",
                    })}
                  </AlertTitle>
                  <AlertDescription className="text-xs">
                    <span>
                      {t("tasks:execution.dispatch.noOnlineNodesBody", {
                        defaultValue:
                          "Connect an online, non-draining Runtime node before dispatching.",
                      })}
                    </span>
                    <Link
                      to="/dashboard/workspace/$workspaceId/runtimes"
                      params={{ workspaceId }}
                      className="w-fit font-medium text-foreground underline underline-offset-2"
                    >
                      {t("tasks:execution.dispatch.manageRuntimesLink", {
                        defaultValue: "Open Runtime Nodes",
                      })}
                    </Link>
                  </AlertDescription>
                </Alert>
              ) : (
                <>
                  <Select
                    value={nodeId}
                    onValueChange={(value) => {
                      if (value) {
                        userSelectedNodeRef.current = true;
                        userSelectedAgentRef.current = false;
                        setNodeId(value);
                      }
                      if (submitError?.code !== "STALE_CANDIDATE") {
                        setSubmitError(null);
                      }
                    }}
                    disabled={dispatchMutation.isPending}
                  >
                    <SelectTrigger
                      id={nodeSelectId}
                      aria-label={t("tasks:execution.dispatch.nodeLabel", {
                        defaultValue: "Runtime node",
                      })}
                    >
                      <SelectValue
                        placeholder={t(
                          "tasks:execution.dispatch.nodePlaceholder",
                          { defaultValue: "Select an online Runtime node" },
                        )}
                      >
                        {selectedNode
                          ? formatNodeOptionLabel(selectedNode)
                          : selectedNodeOption?.nodeId}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {selectableNodeOptions.map((option) => {
                        const node = option.node;
                        const group = reviewNodeGroupById.get(option.nodeId);
                        const freeSlots = node
                          ? Math.max(
                              0,
                              node.maxConcurrency - node.activeRunCount,
                            )
                          : null;
                        const platform =
                          node?.platformOs && node?.platformArch
                            ? `${node.platformOs}/${node.platformArch}`
                            : node?.platformOs || "—";
                        const agentsLabel =
                          reviewMode && group
                            ? group.targets.map((item) => item.agent).join(", ")
                            : (node?.agents.join(", ") ?? "");

                        return (
                          <SelectItem key={option.nodeId} value={option.nodeId}>
                            <div className="flex flex-col gap-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-foreground">
                                  {node?.name ?? option.nodeId}
                                </span>
                                {reviewMode && group ? (
                                  group.hasHeterogeneous ? (
                                    <Badge variant="success" size="sm">
                                      {t(
                                        "tasks:execution.reviews.heterogeneousBadge",
                                        { defaultValue: "Heterogeneous" },
                                      )}
                                    </Badge>
                                  ) : (
                                    <Badge variant="warning" size="sm">
                                      {t(
                                        "tasks:execution.reviews.sameAgentFallbackBadge",
                                        { defaultValue: "Same-Agent Fallback" },
                                      )}
                                    </Badge>
                                  )
                                ) : null}
                              </div>
                              <span className="text-[11px] text-muted-foreground">
                                {node
                                  ? `${platform} · ${t(
                                      "tasks:execution.dispatch.freeSlots",
                                      {
                                        free: freeSlots ?? 0,
                                        max: node.maxConcurrency,
                                        defaultValue: `${freeSlots ?? 0}/${node.maxConcurrency} slots free`,
                                      },
                                    )}`
                                  : option.nodeId}
                                {agentsLabel ? ` · ${agentsLabel}` : ""}
                              </span>
                            </div>
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                  {repoNotMappedWarning ? (
                    <p className="text-[11px] text-warning-foreground">
                      {t("tasks:execution.dispatch.repoNotMappedHint", {
                        repoId: binding.repoId,
                        defaultValue: `This node does not currently advertise repoId "${binding.repoId}" in its local allowlist.`,
                      })}
                    </p>
                  ) : null}
                </>
              )}
            </div>

            {/* Agent selector */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={agentSelectId}>
                  {t("tasks:execution.dispatch.agentLabel", {
                    defaultValue: "Coding agent",
                  })}
                </Label>
                {reviewMode && selectedReviewTarget ? (
                  selectedReviewTarget.heterogeneous ? (
                    <Badge
                      variant="success"
                      size="sm"
                      data-testid="dispatch-agent-heterogeneous-badge"
                    >
                      {t("tasks:execution.reviews.heterogeneousBadge", {
                        defaultValue: "Heterogeneous",
                      })}
                    </Badge>
                  ) : (
                    <Badge
                      variant="warning"
                      size="sm"
                      data-testid="dispatch-agent-fallback-badge"
                    >
                      {t("tasks:execution.reviews.sameAgentFallbackBadge", {
                        defaultValue: "Same-Agent Fallback",
                      })}
                    </Badge>
                  )
                ) : null}
              </div>

              {availableAgents.length > 0 ? (
                <Select
                  value={agent}
                  onValueChange={(value) => {
                    if (value) {
                      userSelectedAgentRef.current = true;
                      setAgent(value);
                    }
                  }}
                  disabled={dispatchMutation.isPending || !selectedNodeOption}
                >
                  <SelectTrigger
                    id={agentSelectId}
                    aria-label={t("tasks:execution.dispatch.agentLabel", {
                      defaultValue: "Coding agent",
                    })}
                  >
                    <SelectValue
                      placeholder={t(
                        "tasks:execution.dispatch.agentPlaceholder",
                        { defaultValue: "Select agent" },
                      )}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {reviewMode
                      ? reviewAgentTargets.map((target) => (
                          <SelectItem key={target.agent} value={target.agent}>
                            <span className="flex items-center gap-2">
                              <span>{target.agent}</span>
                              <Badge
                                variant={
                                  target.heterogeneous ? "success" : "warning"
                                }
                                size="sm"
                              >
                                {target.heterogeneous
                                  ? t(
                                      "tasks:execution.reviews.heterogeneousBadge",
                                      { defaultValue: "Heterogeneous" },
                                    )
                                  : t(
                                      "tasks:execution.reviews.sameAgentFallbackBadge",
                                      { defaultValue: "Same-Agent Fallback" },
                                    )}
                              </Badge>
                            </span>
                          </SelectItem>
                        ))
                      : availableAgents.map((item) => (
                          <SelectItem key={item} value={item}>
                            {item}
                          </SelectItem>
                        ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id={agentSelectId}
                  value={agent}
                  disabled={dispatchMutation.isPending || !selectedNodeOption}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={t(
                    "tasks:execution.dispatch.agentFallbackPlaceholder",
                    { defaultValue: "Use node default agent" },
                  )}
                  onChange={(event) => setAgent(event.target.value)}
                />
              )}
              {reviewMode && selectedReviewTarget?.heterogeneousFallback ? (
                <p
                  data-testid="dispatch-fallback-agent-hint"
                  className="text-[11px] text-warning-foreground"
                >
                  {t("tasks:execution.dispatch.sameAgentFallbackHint", {
                    defaultValue:
                      "This target uses the same agent as the candidate author (or an unknown author agent) and will be recorded as a same-agent fallback.",
                  })}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={pathsId}>
                {t("tasks:execution.dispatch.allowedPathsLabel", {
                  defaultValue: "Relative path hints (optional)",
                })}
              </Label>
              <Textarea
                id={pathsId}
                rows={2}
                value={allowedPathsText}
                disabled={dispatchMutation.isPending}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={t(
                  "tasks:execution.dispatch.allowedPathsPlaceholder",
                  { defaultValue: "apps/web/src, packages/protocol" },
                )}
                onChange={(event) => setAllowedPathsText(event.target.value)}
              />
              <p className="text-[11px] text-muted-foreground">
                {t("tasks:execution.dispatch.allowedPathsHint", {
                  defaultValue:
                    "Comma or newline separated repository-relative paths. Never enter host absolute paths.",
                })}
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={testCommandId}>
                  {t("tasks:execution.dispatch.testCommandLabel", {
                    defaultValue: "Self-test command (optional)",
                  })}
                </Label>
                {reviewMode ? (
                  <Badge variant="warning" size="sm">
                    {role === "qa"
                      ? t("tasks:execution.dispatch.qaReadOnlyBadge", {
                          defaultValue: "Disabled for QA Candidate",
                        })
                      : t("tasks:execution.dispatch.readOnlyBadge", {
                          defaultValue: "Disabled for Reviewer",
                        })}
                  </Badge>
                ) : null}
              </div>
              <Input
                id={testCommandId}
                value={reviewMode ? "" : testCommand}
                disabled={dispatchMutation.isPending || reviewMode}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                className="font-mono text-xs"
                placeholder={
                  reviewMode
                    ? t("tasks:execution.dispatch.reviewerNoTestPlaceholder", {
                        defaultValue: "Unavailable in read-only review mode",
                      })
                    : t("tasks:execution.dispatch.testCommandPlaceholder", {
                        defaultValue: "pnpm run test:ts",
                      })
                }
                onChange={(event) => setTestCommand(event.target.value)}
              />
              {reviewMode ? (
                <div
                  data-testid="reviewer-test-command-notice"
                  className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/8 px-2.5 py-2 text-[11px] text-warning-foreground"
                >
                  <ShieldAlertIcon
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 shrink-0"
                  />
                  <span>
                    {role === "qa"
                      ? t("tasks:execution.dispatch.qaNoTestHint", {
                          defaultValue:
                            "Candidate QA runs execute in read-only mode without a custom self-test command.",
                        })
                      : t("tasks:execution.dispatch.reviewerNoTestHint", {
                          defaultValue:
                            "Read-only reviewer runs cannot execute self-test commands.",
                        })}
                  </span>
                </div>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  {t("tasks:execution.dispatch.testCommandHint", {
                    defaultValue:
                      "Runs after the agent exits (up to 120s) and captures exit code and sanitized output.",
                  })}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor={timeoutId}>
                  {t("tasks:execution.dispatch.timeoutLabel", {
                    defaultValue: "Hard timeout (seconds)",
                  })}
                </Label>
                <div className="flex items-center gap-1">
                  {TIMEOUT_PRESETS.map((preset) => {
                    const active =
                      timeoutSecText.trim() === String(preset.seconds);
                    return (
                      <Button
                        key={preset.seconds}
                        type="button"
                        size="xs"
                        variant={active ? "secondary" : "ghost"}
                        disabled={dispatchMutation.isPending}
                        onClick={() => {
                          setTimeoutSecText(String(preset.seconds));
                          setTimeoutError(null);
                        }}
                      >
                        {t(
                          `tasks:execution.dispatch.timeoutPresets.${preset.labelKey}`,
                          { defaultValue: preset.fallback },
                        )}
                      </Button>
                    );
                  })}
                </div>
              </div>
              <Input
                id={timeoutId}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={timeoutSecText}
                disabled={dispatchMutation.isPending}
                aria-invalid={Boolean(timeoutError)}
                className="font-mono text-xs"
                onChange={(event) => {
                  setTimeoutSecText(event.target.value);
                  if (timeoutError) setTimeoutError(null);
                }}
              />
              {timeoutError ? (
                <p role="alert" className="text-xs text-destructive-foreground">
                  {timeoutError}
                </p>
              ) : null}
            </div>
          </DialogPanel>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={dispatchMutation.isPending}
              onClick={() => onOpenChange(false)}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="submit"
              loading={dispatchMutation.isPending}
              disabled={submitDisabled}
            >
              <PlayIcon aria-hidden="true" className="size-3.5" />
              {t("tasks:execution.dispatch.submit", {
                defaultValue: "Dispatch Run",
              })}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
