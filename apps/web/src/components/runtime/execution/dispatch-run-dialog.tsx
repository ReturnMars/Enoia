import { Link } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  CpuIcon,
  PlayIcon,
  ServerIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { type FormEvent, useEffect, useId, useMemo, useState } from "react";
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
import { useGetRuntimes } from "@/hooks/queries/runtime/use-get-runtimes";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import type {
  ProjectOrbytBinding,
  RunRole,
  RuntimeNodeSummary,
} from "@/types/runtime";

type DispatchRunDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  projectId: string;
  taskId: string;
  binding: ProjectOrbytBinding | null;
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

function parseAllowedPathsHint(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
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
  const runtimesQuery = useGetRuntimes(workspaceId, {
    enabled: open && Boolean(workspaceId),
    enableStream: false,
  });
  const dispatchMutation = useDispatchTaskRun(workspaceId, projectId, taskId);

  const eligibleNodes = useMemo(
    () => (runtimesQuery.data ?? []).filter((node) => node.status === "online"),
    [runtimesQuery.data],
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
  const [timeoutError, setTimeoutError] = useState<string | null>(null);

  const nodeSelectId = useId();
  const roleLegendId = useId();
  const agentSelectId = useId();
  const pathsId = useId();
  const testCommandId = useId();
  const timeoutId = useId();

  const selectedNode = useMemo(
    () => eligibleNodes.find((node) => node.nodeId === nodeId) ?? null,
    [eligibleNodes, nodeId],
  );

  const availableAgents = useMemo(
    () => [...(selectedNode?.agents ?? [])].sort(),
    [selectedNode],
  );

  useEffect(() => {
    if (!open) {
      setSubmitError(null);
      setTimeoutError(null);
      return;
    }
    setRole("developer");
    setAllowedPathsText("");
    setTestCommand("");
    setTimeoutSecText("1200");
    setSubmitError(null);
    setTimeoutError(null);
  }, [open, taskId]);

  useEffect(() => {
    if (!open) return;
    if (eligibleNodes.length === 0) {
      setNodeId("");
      return;
    }
    const stillValid = eligibleNodes.some((node) => node.nodeId === nodeId);
    if (!stillValid) {
      const repoMatched = binding?.repoId
        ? eligibleNodes.find((node) => node.repoIds.includes(binding.repoId))
        : undefined;
      setNodeId((repoMatched ?? eligibleNodes[0])?.nodeId ?? "");
    }
  }, [binding?.repoId, eligibleNodes, nodeId, open]);

  useEffect(() => {
    if (!selectedNode) {
      setAgent("");
      return;
    }
    if (availableAgents.length === 0) {
      setAgent("");
      return;
    }
    if (!availableAgents.includes(agent)) {
      setAgent(availableAgents[0] ?? "");
    }
  }, [agent, availableAgents, selectedNode]);

  const handleRoleChange = (nextRole: RunRole) => {
    setRole(nextRole);
    setSubmitError(null);
    if (nextRole === "reviewer") {
      setTestCommand("");
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (dispatchMutation.isPending || backgroundQueryError) return;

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
    const trimmedTestCommand = role === "reviewer" ? "" : testCommand.trim();

    try {
      const response = await dispatchMutation.mutateAsync({
        taskId,
        nodeId,
        role,
        ...(agent.trim() ? { agent: agent.trim() } : {}),
        ...(parsedPaths.length > 0 ? { allowedPathsHint: parsedPaths } : {}),
        ...(trimmedTestCommand ? { testCommand: trimmedTestCommand } : {}),
        timeoutSec: parsedTimeout,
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
    }
  };

  const isReviewer = role === "reviewer";
  const repoNotMappedWarning =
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
            {backgroundQueryError ? (
              <Alert variant="error" data-testid="dispatch-background-error">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription className="text-xs text-destructive-foreground">
                  {backgroundQueryErrorMessage ||
                    t("tasks:execution.dispatch.backgroundError", {
                      defaultValue:
                        "Project Runtime binding or execution history failed to refresh. Retry loading before dispatching.",
                    })}
                </AlertDescription>
              </Alert>
            ) : null}

            {submitError ? (
              <Alert
                variant="error"
                data-testid="dispatch-run-error"
                data-error-code={submitError.code}
              >
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription className="text-xs text-destructive-foreground">
                  {submitError.message}
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={nodeSelectId}>
                  {t("tasks:execution.dispatch.nodeLabel", {
                    defaultValue: "Runtime node",
                  })}
                </Label>
                {binding?.repoId ? (
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {binding.repoId}
                  </span>
                ) : null}
              </div>

              {eligibleNodes.length === 0 ? (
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
                      if (value) setNodeId(value);
                      setSubmitError(null);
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
                          : undefined}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {eligibleNodes.map((node) => {
                        const freeSlots = Math.max(
                          0,
                          node.maxConcurrency - node.activeRunCount,
                        );
                        const platform =
                          node.platformOs && node.platformArch
                            ? `${node.platformOs}/${node.platformArch}`
                            : node.platformOs || "—";
                        return (
                          <SelectItem key={node.nodeId} value={node.nodeId}>
                            <div className="flex flex-col gap-0.5">
                              <span className="font-medium text-foreground">
                                {node.name}
                              </span>
                              <span className="text-[11px] text-muted-foreground">
                                {platform} ·{" "}
                                {t("tasks:execution.dispatch.freeSlots", {
                                  free: freeSlots,
                                  max: node.maxConcurrency,
                                  defaultValue: `${freeSlots}/${node.maxConcurrency} slots free`,
                                })}
                                {node.agents.length > 0
                                  ? ` · ${node.agents.join(", ")}`
                                  : ""}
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
                  const selected = role === option;
                  return (
                    <label
                      key={option}
                      className={cn(
                        "relative flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-left transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-64",
                        selected
                          ? "border-primary bg-primary/5"
                          : "border-border bg-background hover:bg-accent/50",
                      )}
                    >
                      <input
                        type="radio"
                        name={roleLegendId}
                        value={option}
                        checked={selected}
                        disabled={dispatchMutation.isPending}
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
                          {t(`tasks:execution.roleHints.${option}`, {
                            defaultValue:
                              option === "reviewer"
                                ? "Read-only code review"
                                : "Workspace read & write",
                          })}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <div className="space-y-1.5">
              <Label htmlFor={agentSelectId}>
                {t("tasks:execution.dispatch.agentLabel", {
                  defaultValue: "Coding agent",
                })}
              </Label>
              {availableAgents.length > 0 ? (
                <Select
                  value={agent}
                  onValueChange={(value) => {
                    if (value) setAgent(value);
                  }}
                  disabled={dispatchMutation.isPending || !selectedNode}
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
                    {availableAgents.map((item) => (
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
                  disabled={dispatchMutation.isPending || !selectedNode}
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
                {isReviewer ? (
                  <Badge variant="warning" size="sm">
                    {t("tasks:execution.dispatch.readOnlyBadge", {
                      defaultValue: "Disabled for Reviewer",
                    })}
                  </Badge>
                ) : null}
              </div>
              <Input
                id={testCommandId}
                value={isReviewer ? "" : testCommand}
                disabled={dispatchMutation.isPending || isReviewer}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                className="font-mono text-xs"
                placeholder={
                  isReviewer
                    ? t("tasks:execution.dispatch.reviewerNoTestPlaceholder", {
                        defaultValue: "Unavailable in read-only reviewer mode",
                      })
                    : t("tasks:execution.dispatch.testCommandPlaceholder", {
                        defaultValue: "pnpm run test:ts",
                      })
                }
                onChange={(event) => setTestCommand(event.target.value)}
              />
              {isReviewer ? (
                <div
                  data-testid="reviewer-test-command-notice"
                  className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/8 px-2.5 py-2 text-[11px] text-warning-foreground"
                >
                  <ShieldAlertIcon
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 shrink-0"
                  />
                  <span>
                    {t("tasks:execution.dispatch.reviewerNoTestHint", {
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
              disabled={
                dispatchMutation.isPending ||
                eligibleNodes.length === 0 ||
                backgroundQueryError
              }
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
