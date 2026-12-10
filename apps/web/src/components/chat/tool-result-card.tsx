import { Link } from "@tanstack/react-router";
import {
  AlertOctagonIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FileDiffIcon,
  FolderKanbanIcon,
  ListTodoIcon,
  LockIcon,
  ServerIcon,
  WorkflowIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  dispositionBadgeTone,
  dispositionLabel,
  formatBytes,
  resolveV2CodeLabel,
  reviewVerdictBadgeTone,
  shortSha256,
  stageBadgeTone,
  stageLabel,
} from "@/components/v2/v2-formatters";
import { formatApprovalGateLabel } from "@/lib/task-workflow-error";
import type { RuntimeSlot, ToolResultEvent } from "@/types/chat";
import type { V2Disposition, V2Stage } from "@/types/v2";

type ToolResultCardProps = {
  workspaceId: string;
  event: ToolResultEvent;
};

function runtimeStatusVariant(status: RuntimeSlot["status"]) {
  switch (status) {
    case "online":
      return "success" as const;
    case "draining":
      return "warning" as const;
    case "revoked":
      return "error" as const;
    default:
      return "secondary" as const;
  }
}

function formatLastSeen(iso: string | null, neverLabel: string): string {
  if (!iso) return neverLabel;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function ToolResultCard({ workspaceId, event }: ToolResultCardProps) {
  const { t } = useTranslation();
  const { result } = event;
  const [open, setOpen] = useState(result.name === "get_runtime_status");

  const rawData =
    result.data && typeof result.data === "object" && !Array.isArray(result.data)
      ? (result.data as Record<string, unknown>)
      : null;

  if (rawData?.redacted === true) {
    const reason =
      typeof rawData.reason === "string"
        ? rawData.reason
        : "PROJECT_ACCESS_REVOKED";
    const redactedProjectId =
      typeof rawData.projectId === "string" ? rawData.projectId : null;
    return (
      <div
        data-testid={`tool-result-redacted-${event.callId}`}
        className="flex items-start gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
      >
        <LockIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <div className="min-w-0 space-y-0.5">
          <div className="font-medium text-foreground">
            {t("workspace:v2.stewardCard.redactedTitle", {
              defaultValue: "Tool result hidden",
            })}
          </div>
          <p className="text-[11px]">
            {resolveV2CodeLabel(reason, t) ||
              t("workspace:v2.stewardCard.redactedBody", {
                defaultValue:
                  "You no longer have access to the project referenced by this tool output.",
              })}
            {redactedProjectId ? (
              <span className="ms-1 font-mono opacity-80">
                ({shortSha256(redactedProjectId, 12)})
              </span>
            ) : null}
          </p>
        </div>
      </div>
    );
  }

  if (result.name === "get_runtime_status") {
    const { nodes, nodeCount, onlineNodeCount, freeSlots } = result.data;

    return (
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        data-testid={`tool-result-runtime-${event.callId}`}
        className="overflow-hidden rounded-xl border border-border bg-background/80 text-xs"
      >
        <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent/40">
          <span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
            <ServerIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="truncate">
              {t("workspace:chat.tools.runtimeStatusTitle", {
                defaultValue: "Runtime cluster status",
              })}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
            <Badge
              variant={onlineNodeCount > 0 ? "success" : "secondary"}
              size="sm"
            >
              {t("workspace:chat.tools.onlineSummary", {
                online: onlineNodeCount,
                total: nodeCount,
                defaultValue: `${onlineNodeCount}/${nodeCount} online`,
              })}
            </Badge>
            <Badge variant="outline" size="sm">
              {t("workspace:chat.tools.freeSlotsSummary", {
                count: freeSlots,
                defaultValue: `${freeSlots} free`,
              })}
            </Badge>
            {open ? (
              <ChevronDownIcon aria-hidden="true" className="size-3.5" />
            ) : (
              <ChevronRightIcon aria-hidden="true" className="size-3.5" />
            )}
          </span>
        </CollapsibleTrigger>

        <CollapsibleContent>
          <div className="divide-y divide-border border-t border-border">
            {nodes.length === 0 ? (
              <p className="px-3 py-2.5 text-muted-foreground">
                {t("workspace:chat.tools.noRuntimes", {
                  defaultValue:
                    "No Runtime nodes registered in this workspace.",
                })}
              </p>
            ) : (
              nodes.map((node) => (
                <div
                  key={node.nodeId}
                  data-testid={`tool-runtime-node-${node.nodeId}`}
                  className="space-y-1.5 px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium text-foreground">
                        {node.name}
                      </span>
                      <Badge
                        variant={runtimeStatusVariant(node.status)}
                        size="sm"
                      >
                        {t(`workspace:runtimes.status.${node.status}`, {
                          defaultValue: node.status,
                        })}
                      </Badge>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                      {node.activeRunCount}/{node.maxConcurrency}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <div className="flex flex-wrap items-center gap-1">
                      {node.agents.length > 0 ? (
                        node.agents.map((agent) => (
                          <span
                            key={agent}
                            className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground/85"
                          >
                            {agent}
                          </span>
                        ))
                      ) : (
                        <span>
                          {t("workspace:chat.tools.noAgents", {
                            defaultValue: "No agents",
                          })}
                        </span>
                      )}
                    </div>

                    <span
                      data-testid={`tool-runtime-lastseen-${node.nodeId}`}
                      className="inline-flex items-center gap-1 tabular-nums"
                    >
                      <ClockIcon aria-hidden="true" className="size-3" />
                      <span>
                        {t("workspace:chat.tools.lastSeenLabel", {
                          time: formatLastSeen(
                            node.lastSeenAt,
                            t("workspace:runtimes.node.neverConnected", {
                              defaultValue: "Never seen",
                            }),
                          ),
                          defaultValue: `Last seen: ${formatLastSeen(node.lastSeenAt, "Never seen")}`,
                        })}
                      </span>
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    );
  }

  if (result.name === "query_tasks") {
    const { tasks } = result.data;
    const blockedCount = tasks.filter((item) => item.blocked).length;

    return (
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        data-testid={`tool-result-tasks-${event.callId}`}
        className="overflow-hidden rounded-xl border border-border bg-background/80 text-xs"
      >
        <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent/40">
          <span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
            <ListTodoIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="truncate">
              {t("workspace:chat.tools.queryTasksTitle", {
                count: tasks.length,
                defaultValue: `Queried ${tasks.length} task(s)`,
              })}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {blockedCount > 0 ? (
              <Badge variant="warning" size="sm">
                {t("workspace:chat.tools.blockedCount", {
                  count: blockedCount,
                  defaultValue: `${blockedCount} blocked`,
                })}
              </Badge>
            ) : null}
            {open ? (
              <ChevronDownIcon aria-hidden="true" className="size-3.5" />
            ) : (
              <ChevronRightIcon aria-hidden="true" className="size-3.5" />
            )}
          </span>
        </CollapsibleTrigger>

        <CollapsibleContent>
          <div className="divide-y divide-border border-t border-border">
            {tasks.length === 0 ? (
              <p className="px-3 py-2 text-muted-foreground">
                {t("workspace:chat.tools.noTasks", {
                  defaultValue: "No matching tasks found.",
                })}
              </p>
            ) : (
              tasks.map((task) => (
                <div
                  key={task.id}
                  className="flex items-center justify-between gap-2 px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <Link
                      to="/dashboard/workspace/$workspaceId/project/$projectId/task/$taskId"
                      params={{
                        workspaceId,
                        projectId: task.projectId,
                        taskId: task.id,
                      }}
                      className="block truncate font-medium text-foreground hover:underline"
                    >
                      {task.title}
                    </Link>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span>{task.status}</span>
                      <span>·</span>
                      <span>{task.priority}</span>
                    </div>
                  </div>
                  {task.blocked ? (
                    <Badge
                      variant="error"
                      size="sm"
                      data-testid={`tool-task-blocked-${task.id}`}
                    >
                      <AlertOctagonIcon aria-hidden="true" />
                      {t("workspace:chat.tools.blockedBadge", {
                        defaultValue: "Blocked",
                      })}
                    </Badge>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    );
  }

  if (result.name === "list_projects") {
    const { projects } = result.data;

    return (
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        data-testid={`tool-result-projects-${event.callId}`}
        className="overflow-hidden rounded-xl border border-border bg-background/80 text-xs"
      >
        <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent/40">
          <span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
            <FolderKanbanIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="truncate">
              {t("workspace:chat.tools.listProjectsTitle", {
                count: projects.length,
                defaultValue: `Listed ${projects.length} project(s)`,
              })}
            </span>
          </span>
          {open ? (
            <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0" />
          ) : (
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3.5 shrink-0"
            />
          )}
        </CollapsibleTrigger>

        <CollapsibleContent>
          <div className="divide-y divide-border border-t border-border">
            {projects.length === 0 ? (
              <p className="px-3 py-2 text-muted-foreground">
                {t("workspace:chat.tools.noProjects", {
                  defaultValue: "No projects visible in this workspace.",
                })}
              </p>
            ) : (
              projects.map((project) => (
                <div key={project.id} className="px-3 py-2">
                  <Link
                    to="/dashboard/workspace/$workspaceId/project/$projectId/board"
                    params={{ workspaceId, projectId: project.id }}
                    className="font-medium text-foreground hover:underline"
                  >
                    {project.name}
                  </Link>
                  {project.description ? (
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
                      {project.description}
                    </p>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    );
  }

  if (result.name === "get_project_workflow") {
    const wf = result.data;

    return (
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        data-testid={`tool-result-workflow-${event.callId}`}
        className="overflow-hidden rounded-xl border border-border bg-background/80 text-xs"
      >
        <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent/40">
          <span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
            <WorkflowIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="truncate">
              {t("workspace:chat.tools.projectWorkflowTitle", {
                defaultValue: "Project workflow configuration",
              })}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {wf.templateKey ? (
              <Badge variant="info" size="sm">
                {wf.templateKey}
                {wf.version !== null ? ` · v${wf.version}` : ""}
              </Badge>
            ) : (
              <Badge variant="secondary" size="sm">
                {t("workspace:chat.tools.workflowUnconfigured", {
                  defaultValue: "Not configured",
                })}
              </Badge>
            )}
            {open ? (
              <ChevronDownIcon aria-hidden="true" className="size-3.5" />
            ) : (
              <ChevronRightIcon aria-hidden="true" className="size-3.5" />
            )}
          </span>
        </CollapsibleTrigger>

        <CollapsibleContent>
          <div className="space-y-2 border-t border-border p-3 text-[11px]">
            {wf.config ? (
              <>
                <div className="flex flex-wrap gap-1.5">
                  <Badge variant="outline" size="sm">
                    {wf.config.enforceDependencyLock
                      ? t("workspace:chat.proposal.workflow.dependencyLockOn", {
                          defaultValue: "Dependency lock: On",
                        })
                      : t(
                          "workspace:chat.proposal.workflow.dependencyLockOff",
                          {
                            defaultValue: "Dependency lock: Off",
                          },
                        )}
                  </Badge>
                  <Badge variant="outline" size="sm">
                    {t("workspace:chat.proposal.workflow.maxRejections", {
                      count: wf.config.maxAutoReviewRejections,
                      defaultValue: `Max rejections: ${wf.config.maxAutoReviewRejections}`,
                    })}
                  </Badge>
                </div>
                {wf.config.approvalGates.length > 0 ? (
                  <ul className="space-y-1">
                    {wf.config.approvalGates.map((gate) => (
                      <li
                        key={gate.transition}
                        className="flex flex-wrap items-center justify-between gap-1.5 rounded bg-muted/40 px-2 py-1"
                      >
                        <span className="font-medium text-foreground">
                          {formatApprovalGateLabel(gate.transition, t)}
                        </span>
                        <span className="text-muted-foreground">
                          {gate.approverRoles.join(", ")}
                          {gate.approverUserCount > 0
                            ? ` (+${gate.approverUserCount})`
                            : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : (
              <p className="text-muted-foreground">
                {t("workspace:chat.tools.workflowNotSavedHint", {
                  defaultValue:
                    "No Orbyt workflow rules have been saved for this project yet.",
                })}
              </p>
            )}
            <Link
              to="/dashboard/settings/projects/$projectId/orbyt-workflow"
              params={{ projectId: wf.projectId }}
              className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
            >
              {t("workspace:chat.proposal.receipt.openWorkflowSettings", {
                defaultValue: "Open Orbyt Workflow settings",
              })}
            </Link>
          </div>
        </CollapsibleContent>
      </Collapsible>
    );
  }

  if (result.name === "v2_get_delivery_report" && rawData) {
    const title =
      typeof rawData.title === "string"
        ? rawData.title
        : typeof rawData.taskId === "string"
          ? rawData.taskId
          : t("workspace:v2.stewardCard.tools.deliveryReport", {
              defaultValue: "Delivery report summary",
            });
    const projectName =
      typeof rawData.projectName === "string" ? rawData.projectName : null;
    const taskId = typeof rawData.taskId === "string" ? rawData.taskId : null;
    const stage = typeof rawData.stage === "string" ? (rawData.stage as V2Stage) : null;
    const disposition =
      typeof rawData.disposition === "string"
        ? (rawData.disposition as V2Disposition)
        : null;
    const workflowKey =
      typeof rawData.workflowKey === "string" ? rawData.workflowKey : null;
    const workflowVersion =
      typeof rawData.workflowVersion === "number"
        ? rawData.workflowVersion
        : null;
    const currentNodeKey =
      typeof rawData.currentNodeKey === "string"
        ? rawData.currentNodeKey
        : null;
    const revisionCount =
      typeof rawData.revisionCount === "number" ? rawData.revisionCount : null;
    const candidate =
      rawData.currentCandidate &&
      typeof rawData.currentCandidate === "object" &&
      !Array.isArray(rawData.currentCandidate)
        ? (rawData.currentCandidate as Record<string, unknown>)
        : null;
    const reviewSummary =
      rawData.reviewSummary &&
      typeof rawData.reviewSummary === "object" &&
      !Array.isArray(rawData.reviewSummary)
        ? (rawData.reviewSummary as Record<string, unknown>)
        : null;
    const currentVerdicts = Array.isArray(reviewSummary?.currentVerdicts)
      ? reviewSummary.currentVerdicts.filter(
          (v): v is Record<string, unknown> => Boolean(v && typeof v === "object"),
        )
      : [];
    const acceptance =
      rawData.acceptance &&
      typeof rawData.acceptance === "object" &&
      !Array.isArray(rawData.acceptance)
        ? (rawData.acceptance as Record<string, unknown>)
        : null;

    return (
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        data-testid={`tool-result-v2-report-${event.callId}`}
        className="overflow-hidden rounded-xl border border-border bg-background/80 text-xs"
      >
        <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent/40">
          <span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
            <WorkflowIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="truncate">{title}</span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {stage ? (
              <Badge variant={stageBadgeTone(stage)} size="sm">
                {stageLabel(stage, t)}
              </Badge>
            ) : null}
            {disposition && disposition !== "normal" ? (
              <Badge variant={dispositionBadgeTone(disposition)} size="sm">
                {dispositionLabel(disposition, t)}
              </Badge>
            ) : null}
            {open ? (
              <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0" />
            ) : (
              <ChevronRightIcon
                aria-hidden="true"
                className="size-3.5 shrink-0"
              />
            )}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="space-y-2 border-t border-border p-3 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
              {projectName ? <Badge variant="outline" size="sm">{projectName}</Badge> : null}
              {workflowKey ? (
                <Badge variant="outline" size="sm" className="font-mono">
                  {workflowVersion !== null
                    ? `${workflowKey} v${workflowVersion}`
                    : workflowKey}
                </Badge>
              ) : null}
              {currentNodeKey ? (
                <span className="font-mono">node:{currentNodeKey}</span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5 font-mono">
              {candidate ? (
                <span>
                  v{typeof candidate.revisionNo === "number" ? candidate.revisionNo : "?"}
                  {typeof candidate.sha256 === "string"
                    ? ` · ${shortSha256(candidate.sha256, 12)}`
                    : ""}
                  {typeof candidate.bytes === "number" ||
                  typeof candidate.bytes === "string"
                    ? ` · ${formatBytes(candidate.bytes)}`
                    : ""}
                </span>
              ) : (
                <span className="text-muted-foreground">
                  {t("workspace:v2.stewardCard.reportNoCandidate", {
                    defaultValue: "No candidate revision yet",
                  })}
                </span>
              )}
              {revisionCount !== null ? (
                <span className="text-muted-foreground tabular-nums">
                  {t("workspace:v2.stewardCard.reportRevisionCount", {
                    count: revisionCount,
                    defaultValue: `${revisionCount} rev(s)`,
                  })}
                </span>
              ) : null}
            </div>

            {reviewSummary ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge
                  variant={
                    reviewSummary.qualifiedForAcceptance === true
                      ? "success"
                      : "warning"
                  }
                  size="sm"
                >
                  {reviewSummary.qualifiedForAcceptance === true
                    ? t("workspace:v2.review.qualified", {
                        defaultValue: "Qualified for acceptance",
                      })
                    : resolveV2CodeLabel(
                        typeof reviewSummary.qualificationReason === "string"
                          ? reviewSummary.qualificationReason
                          : "REVIEW_EVIDENCE_REQUIRED",
                        t,
                      )}
                </Badge>
                {currentVerdicts.map((verdict, idx) => (
                  <Badge
                    key={`${idx}-${String(verdict.verdict ?? "")}`}
                    variant={reviewVerdictBadgeTone(
                      String(verdict.verdict ?? ""),
                    )}
                    size="sm"
                    className="font-mono"
                  >
                    {String(verdict.verdict ?? "")} (P0:
                    {Number(verdict.p0Count ?? 0)} / P1:
                    {Number(verdict.p1Count ?? 0)} / P2:
                    {Number(verdict.p2Count ?? 0)})
                  </Badge>
                ))}
              </div>
            ) : null}

            {acceptance ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                <span>
                  {acceptance.canApprove === true
                    ? t("workspace:v2.stewardCard.reportReadyToApprove", {
                        defaultValue: "Ready for human acceptance",
                      })
                    : typeof acceptance.blockedReason === "string"
                      ? resolveV2CodeLabel(acceptance.blockedReason, t)
                      : t("workspace:v2.stewardCard.reportPendingAcceptance", {
                          defaultValue: "Acceptance pending",
                        })}
                  {typeof acceptance.decisionCount === "number"
                    ? ` · ${acceptance.decisionCount}`
                    : ""}
                </span>
                {taskId ? (
                  <Link
                    to="/dashboard/workspace/$workspaceId/deliveries"
                    params={{ workspaceId }}
                    search={{ taskId }}
                    className="font-medium text-foreground hover:underline"
                  >
                    {t("workspace:v2.actions.openDeliveryReport", {
                      defaultValue: "Open delivery report",
                    })}
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>
        </CollapsibleContent>
      </Collapsible>
    );
  }

  if (
    result.name === "v2_get_project_delivery_overview" ||
    result.name === "v2_search_libraries" ||
    result.name === "v2_draft_delivery_plan"
  ) {
    const labelMap: Record<typeof result.name, string> = {
      v2_get_project_delivery_overview: t(
        "workspace:v2.stewardCard.tools.projectOverview",
        { defaultValue: "Project delivery overview" },
      ),
      v2_search_libraries: t("workspace:v2.stewardCard.tools.searchLibraries", {
        defaultValue: "Searched workspace libraries",
      }),
      v2_draft_delivery_plan: t("workspace:v2.stewardCard.tools.draftPlan", {
        defaultValue: "Saved delivery plan draft",
      }),
    };

    return (
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        data-testid={`tool-result-v2-${event.callId}`}
        className="overflow-hidden rounded-xl border border-border bg-background/80 text-xs"
      >
        <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent/40">
          <span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
            <WorkflowIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="truncate">{labelMap[result.name]}</span>
          </span>
          {open ? (
            <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0" />
          ) : (
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3.5 shrink-0"
            />
          )}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="border-t border-border p-3">
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted/50 p-2 font-mono text-[11px] leading-relaxed text-foreground">
              {JSON.stringify(result.data, null, 2)}
            </pre>
          </div>
        </CollapsibleContent>
      </Collapsible>
    );
  }

  if (
    result.name === "v2_propose_start_delivery" &&
    rawData?.status === "confirmed"
  ) {
    const receiptObj =
      rawData.receipt &&
      typeof rawData.receipt === "object" &&
      !Array.isArray(rawData.receipt)
        ? (rawData.receipt as Record<string, unknown>)
        : null;
    const resultObj =
      rawData.result &&
      typeof rawData.result === "object" &&
      !Array.isArray(rawData.result)
        ? (rawData.result as Record<string, unknown>)
        : null;
    const receiptId =
      typeof receiptObj?.id === "string" ? receiptObj.id : null;
    const taskId =
      typeof resultObj?.taskId === "string" ? resultObj.taskId : null;

    return (
      <div
        data-testid={`tool-result-v2-confirmed-${event.callId}`}
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-success/35 bg-success/5 px-3 py-2 text-xs"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-success-foreground">
          <CheckCircle2Icon aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">
            {t("workspace:v2.stewardCard.confirmedReceiptTitle", {
              defaultValue: "Delivery confirmed & queued",
            })}
          </span>
          {receiptId ? (
            <span className="font-mono text-[10px] text-muted-foreground">
              #{shortSha256(receiptId, 10)}
            </span>
          ) : null}
        </span>
        {taskId ? (
          <Link
            to="/dashboard/workspace/$workspaceId/deliveries"
            params={{ workspaceId }}
            search={{ taskId }}
            data-testid={`tool-result-v2-confirmed-link-${event.callId}`}
            className="shrink-0 font-medium text-foreground hover:underline"
          >
            {t("workspace:v2.actions.openDeliveryReport", {
              defaultValue: "Open delivery report",
            })}
          </Link>
        ) : null}
      </div>
    );
  }

  if (result.name !== "get_run_diff_summary") {
    return null;
  }

  // get_run_diff_summary
  const diff = result.data;
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-testid={`tool-result-diff-${event.callId}`}
      className="overflow-hidden rounded-xl border border-border bg-background/80 text-xs"
    >
      <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent/40">
        <span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
          <FileDiffIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="truncate font-mono text-[11px]">{diff.runId}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <Badge variant="outline" size="sm">
            {diff.status}
          </Badge>
          {open ? (
            <ChevronDownIcon aria-hidden="true" className="size-3.5" />
          ) : (
            <ChevronRightIcon aria-hidden="true" className="size-3.5" />
          )}
        </span>
      </CollapsibleTrigger>

      <CollapsibleContent>
        <div className="border-t border-border p-3">
          {diff.diffSummary ? (
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted/50 p-2 font-mono text-[11px] leading-relaxed text-foreground">
              {diff.diffSummary}
            </pre>
          ) : (
            <p className="text-muted-foreground">
              {t("workspace:chat.tools.noDiffSummary", {
                defaultValue: "No diff summary recorded for this run.",
              })}
            </p>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
