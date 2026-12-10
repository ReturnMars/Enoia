import { Link } from "@tanstack/react-router";
import {
  AlertOctagonIcon,
  AlertTriangleIcon,
  BotIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClipboardCheckIcon,
  ClockIcon,
  FolderPlusIcon,
  RefreshCwIcon,
  RocketIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { HomeProjects } from "@/components/home/home-projects";
import CreateProjectModal from "@/components/shared/modals/create-project-modal";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { useDecideV2Action } from "@/hooks/mutations/v2";
import useGetProjects from "@/hooks/queries/project/use-get-projects";
import { useV2Inbox } from "@/hooks/queries/v2";
import { useWorkspacePermission } from "@/hooks/use-workspace-permission";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import { V2ActionPreviewSummary } from "./v2-action-preview";
import { openOrbytChatDock } from "./v2-chat-trigger";
import {
  actionStatusBadgeTone,
  actionStatusLabel,
  backendKindLabel,
  commandLabel,
  formatTimestamp,
  resolveV2CodeLabel,
  resolveV2ErrorMessage,
  reviewVerdictBadgeTone,
  shortSha256,
  stageBadgeTone,
  stageLabel,
} from "./v2-formatters";
import { V2StartDeliveryModal } from "./v2-start-delivery-modal";

type V2DecisionsInboxPageProps = {
  workspaceId: string;
};

export function V2DecisionsInboxPage({
  workspaceId,
}: V2DecisionsInboxPageProps) {
  const { t } = useTranslation();
  const inboxQuery = useV2Inbox(workspaceId);
  const decideMutation = useDecideV2Action(workspaceId);
  const { data: projects = [] } = useGetProjects({ workspaceId }, true);
  const { canCreateProjects } = useWorkspacePermission();

  const [isStartDeliveryOpen, setIsStartDeliveryOpen] = useState(false);
  const [isCreateProjectOpen, setIsCreateProjectOpen] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  const projectNames = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const inbox = inboxQuery.data;

  const handleDecision = async (
    actionId: string,
    decision: "confirm" | "cancel",
  ) => {
    setBusyActionId(actionId);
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
    } finally {
      setBusyActionId(null);
    }
  };

  return (
    <div
      data-testid="v2-decisions-inbox-page"
      className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-4 py-6 sm:px-6 sm:py-8 lg:px-8"
    >
      {/* Top Overview Bar */}
      <header className="space-y-4 border-b border-border pb-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              {t("workspace:v2.inbox.title", {
                defaultValue: "Waiting for your decision",
              })}
            </h1>
            <p className="text-sm text-muted-foreground">
              {t("workspace:v2.inbox.subtitle", {
                defaultValue:
                  "Approve bounded plans, accept verified deliveries, and resolve blocked runs from one queue.",
              })}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              data-testid="v2-inbox-start-delivery-btn"
              onClick={() => setIsStartDeliveryOpen(true)}
            >
              <RocketIcon aria-hidden="true" className="size-3.5" />
              {t("workspace:v2.inbox.quickStartDelivery", {
                defaultValue: "Start delivery",
              })}
            </Button>
            {canCreateProjects() ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="v2-inbox-create-project-btn"
                onClick={() => setIsCreateProjectOpen(true)}
              >
                <FolderPlusIcon aria-hidden="true" className="size-3.5" />
                {t("workspace:v2.inbox.quickCreateProject", {
                  defaultValue: "New project",
                })}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="v2-inbox-ask-steward-btn"
              onClick={() => openOrbytChatDock()}
            >
              <BotIcon aria-hidden="true" className="size-3.5" />
              {t("workspace:v2.inbox.quickAskSteward", {
                defaultValue: "Ask Steward",
              })}
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={t("workspace:v2.common.refresh", {
                defaultValue: "Refresh",
              })}
              disabled={inboxQuery.isFetching}
              onClick={() => void inboxQuery.refetch()}
            >
              <RefreshCwIcon
                aria-hidden="true"
                className={cn(
                  "size-3.5",
                  inboxQuery.isFetching && "animate-spin",
                )}
              />
            </Button>
          </div>
        </div>

        {/* Scannable Counter Strip */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div
            data-testid="v2-inbox-count-pending"
            className="flex items-center justify-between rounded-lg border border-border bg-card px-4 py-3"
          >
            <div className="space-y-0.5">
              <p className="text-xs text-muted-foreground">
                {t("workspace:v2.inbox.counts.pendingActions", {
                  defaultValue: "Pending proposals",
                })}
              </p>
              <p className="text-xl font-semibold text-foreground tabular-nums">
                {inbox?.counts.pendingActions ?? 0}
              </p>
            </div>
            <ClockIcon aria-hidden="true" className="size-4 text-info-foreground" />
          </div>

          <div
            data-testid="v2-inbox-count-acceptance"
            className="flex items-center justify-between rounded-lg border border-border bg-card px-4 py-3"
          >
            <div className="space-y-0.5">
              <p className="text-xs text-muted-foreground">
                {t("workspace:v2.inbox.counts.waitingAcceptance", {
                  defaultValue: "Awaiting acceptance",
                })}
              </p>
              <p className="text-xl font-semibold text-foreground tabular-nums">
                {inbox?.counts.waitingAcceptance ?? 0}
              </p>
            </div>
            <ClipboardCheckIcon
              aria-hidden="true"
              className="size-4 text-warning-foreground"
            />
          </div>

          <div
            data-testid="v2-inbox-count-blocked"
            className="flex items-center justify-between rounded-lg border border-border bg-card px-4 py-3"
          >
            <div className="space-y-0.5">
              <p className="text-xs text-muted-foreground">
                {t("workspace:v2.inbox.counts.blockedAlerts", {
                  defaultValue: "Blocked & offline alerts",
                })}
              </p>
              <p className="text-xl font-semibold text-foreground tabular-nums">
                {inbox?.counts.blocked ?? 0}
              </p>
            </div>
            <AlertOctagonIcon
              aria-hidden="true"
              className="size-4 text-destructive-foreground"
            />
          </div>
        </div>
      </header>

      {inboxQuery.isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : inboxQuery.isError ? (
        <Alert variant="error">
          <ShieldAlertIcon aria-hidden="true" />
          <AlertTitle className="text-xs">
            {t("workspace:v2.inbox.loadErrorTitle", {
              defaultValue: "Could not load decisions queue",
            })}
          </AlertTitle>
          <AlertDescription className="space-y-2 text-xs">
            <p>
              {resolveV2ErrorMessage(
                inboxQuery.error,
                "workspace:v2.inbox.loadErrorBody",
                "Failed to load pending actions and deliveries.",
                t,
              )}
            </p>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void inboxQuery.refetch()}
            >
              {t("common:error.tryAgain")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <>
          {/* Section 1: Pending Actions */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">
                {t("workspace:v2.inbox.sections.pendingActions", {
                  defaultValue: "Pending proposals",
                })}
              </h2>
              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                {inbox?.pendingActions.length ?? 0}
              </span>
            </div>

            {!inbox?.pendingActions.length ? (
              <div className="rounded-lg border border-dashed border-border bg-card/40 px-4 py-5 text-xs text-muted-foreground">
                {t("workspace:v2.inbox.emptyPendingActions", {
                  defaultValue:
                    "No proposals awaiting confirmation. Start a new repo-less PRD delivery or ask Steward to draft one.",
                })}
              </div>
            ) : (
              <ul className="space-y-2.5">
                {inbox.pendingActions.map((action) => {
                  const projectName = action.projectId
                    ? projectNames.get(action.projectId) ?? action.projectId
                    : null;
                  const isRowBusy = busyActionId === action.id;

                  return (
                    <li
                      key={action.id}
                      data-testid={`v2-inbox-pending-action-${action.id}`}
                      className="space-y-2.5 rounded-xl border border-border bg-card p-3.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-medium text-foreground">
                              {commandLabel(action.command, t)}
                            </span>
                            {projectName ? (
                              <Badge variant="outline" size="sm">
                                {projectName}
                              </Badge>
                            ) : null}
                            <Badge
                              variant={actionStatusBadgeTone(action.status)}
                              size="sm"
                            >
                              {actionStatusLabel(action.status, t)}
                            </Badge>
                          </div>
                          <p className="font-mono text-[11px] text-muted-foreground">
                            {t("workspace:v2.actions.expiresAtLabel", {
                              time: formatTimestamp(action.expiresAt),
                              defaultValue: `Expires ${formatTimestamp(action.expiresAt)}`,
                            })}
                          </p>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          {action.canConfirm ? (
                            <Button
                              type="button"
                              size="xs"
                              data-testid={`v2-inbox-confirm-${action.id}`}
                              loading={isRowBusy}
                              disabled={busyActionId !== null && !isRowBusy}
                              onClick={() =>
                                void handleDecision(action.id, "confirm")
                              }
                            >
                              <CheckCircle2Icon
                                aria-hidden="true"
                                className="size-3"
                              />
                              {t("workspace:v2.actions.confirmExecute", {
                                defaultValue: "Confirm & execute",
                              })}
                            </Button>
                          ) : null}
                          {action.canCancel ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              data-testid={`v2-inbox-cancel-${action.id}`}
                              disabled={busyActionId !== null}
                              onClick={() =>
                                void handleDecision(action.id, "cancel")
                              }
                            >
                              {t("common:actions.cancel")}
                            </Button>
                          ) : null}
                          <Button
                            size="xs"
                            variant="ghost"
                            render={
                              <Link
                                to="/dashboard/workspace/$workspaceId/actions/$actionId"
                                params={{ workspaceId, actionId: action.id }}
                              />
                            }
                          >
                            {t("workspace:v2.actions.viewDetail", {
                              defaultValue: "Details",
                            })}
                          </Button>
                        </div>
                      </div>

                      {action.status === "pending" && action.blockedReason ? (
                        <Alert
                          variant="warning"
                          data-testid={`v2-inbox-blocked-reason-${action.id}`}
                          className="px-2.5 py-1.5 text-xs"
                        >
                          <AlertTriangleIcon aria-hidden="true" />
                          <AlertDescription className="text-xs">
                            {resolveV2CodeLabel(action.blockedReason, t)}
                          </AlertDescription>
                        </Alert>
                      ) : null}

                      <V2ActionPreviewSummary
                        command={action.command}
                        projectId={action.projectId}
                        projectName={projectName}
                        previewSummary={action.previewSummary}
                        canonicalPayload={action.canonicalPayload}
                      />
                    </li>
                  );
                })}
              </ul>
            )}

            {/* Collapsible Recent Actions */}
            {inbox && inbox.recentActions.length > 0 ? (
              <Collapsible
                open={recentOpen}
                onOpenChange={setRecentOpen}
                className="rounded-lg border border-border bg-muted/20"
              >
                <CollapsibleTrigger
                  data-testid="v2-inbox-recent-toggle"
                  className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  <span>
                    {t("workspace:v2.inbox.recentActionsToggle", {
                      count: inbox.recentActions.length,
                      defaultValue: `Recent action history (${inbox.recentActions.length})`,
                    })}
                  </span>
                  {recentOpen ? (
                    <ChevronDownIcon aria-hidden="true" className="size-3.5" />
                  ) : (
                    <ChevronRightIcon aria-hidden="true" className="size-3.5" />
                  )}
                </CollapsibleTrigger>
                <CollapsibleContent className="divide-y divide-border border-t border-border">
                  {inbox.recentActions.map((action) => (
                    <div
                      key={action.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
                    >
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <Badge
                          variant={actionStatusBadgeTone(action.status)}
                          size="sm"
                        >
                          {actionStatusLabel(action.status, t)}
                        </Badge>
                        <span className="font-medium text-foreground">
                          {commandLabel(action.command, t)}
                        </span>
                        {action.projectId ? (
                          <span className="text-muted-foreground">
                            {projectNames.get(action.projectId) ??
                              action.projectId}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {formatTimestamp(action.decidedAt ?? action.createdAt)}
                        </span>
                        <Link
                          to="/dashboard/workspace/$workspaceId/actions/$actionId"
                          params={{ workspaceId, actionId: action.id }}
                          className="font-medium text-foreground hover:underline"
                        >
                          {t("workspace:v2.actions.viewDetail", {
                            defaultValue: "Details",
                          })}
                        </Link>
                      </div>
                    </div>
                  ))}
                </CollapsibleContent>
              </Collapsible>
            ) : null}
          </section>

          {/* Section 2: Deliveries Waiting for Acceptance */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">
                {t("workspace:v2.inbox.sections.waitingAcceptance", {
                  defaultValue: "Deliveries awaiting my acceptance",
                })}
              </h2>
              <Link
                to="/dashboard/workspace/$workspaceId/deliveries"
                params={{ workspaceId }}
                className="text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                {t("workspace:v2.inbox.viewAllDeliveries", {
                  defaultValue: "All deliveries",
                })}
              </Link>
            </div>

            {!inbox?.waitingAcceptance.length ? (
              <div className="rounded-lg border border-dashed border-border bg-card/40 px-4 py-5 text-xs text-muted-foreground">
                {t("workspace:v2.inbox.emptyWaitingAcceptance", {
                  defaultValue: "No deliveries currently waiting for acceptance.",
                })}
              </div>
            ) : (
              <ul className="space-y-2">
                {inbox.waitingAcceptance.map((item) => (
                  <li key={item.taskId}>
                    <Link
                      to="/dashboard/workspace/$workspaceId/deliveries"
                      params={{ workspaceId }}
                      search={{ taskId: item.taskId }}
                      data-testid={`v2-inbox-acceptance-${item.taskId}`}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 transition-colors hover:bg-accent/40"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-sm text-foreground">
                            {item.title}
                          </span>
                          <Badge variant="outline" size="sm">
                            {projectNames.get(item.projectId) ?? item.projectId}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                          {item.currentCandidateRevisionId ? (
                            <span>
                              rev:{" "}
                              {shortSha256(item.currentCandidateRevisionId, 10)}
                            </span>
                          ) : null}
                          {item.latestBackend?.kind ? (
                            <span>
                              {backendKindLabel(item.latestBackend.kind, t)}
                              {item.latestBackend.model
                                ? ` · ${item.latestBackend.model}`
                                : ""}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {item.latestReview ? (
                          <Badge
                            variant={reviewVerdictBadgeTone(item.latestReview)}
                            size="sm"
                          >
                            {t(
                              `workspace:v2.review.verdicts.${item.latestReview}`,
                              { defaultValue: item.latestReview },
                            )}
                          </Badge>
                        ) : null}
                        <Badge variant={stageBadgeTone(item.stage)} size="sm">
                          {stageLabel(item.stage, t)}
                        </Badge>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Section 3: Blocked & Offline Alerts */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">
                {t("workspace:v2.inbox.sections.blockedAlerts", {
                  defaultValue: "Blocked & offline alerts",
                })}
              </h2>
              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                {inbox?.blockedAlerts.length ?? 0}
              </span>
            </div>

            {!inbox?.blockedAlerts.length ? (
              <div className="rounded-lg border border-dashed border-border bg-card/40 px-4 py-5 text-xs text-muted-foreground">
                {t("workspace:v2.inbox.emptyBlockedAlerts", {
                  defaultValue: "No blocked runs or offline backend alerts.",
                })}
              </div>
            ) : (
              <ul className="space-y-2">
                {inbox.blockedAlerts.map((item) => (
                  <li key={item.taskId}>
                    <Link
                      to="/dashboard/workspace/$workspaceId/deliveries"
                      params={{ workspaceId }}
                      search={{ taskId: item.taskId }}
                      data-testid={`v2-inbox-blocked-${item.taskId}`}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/35 bg-destructive/5 px-4 py-3 transition-colors hover:bg-destructive/10"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <AlertOctagonIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-destructive-foreground"
                          />
                          <span className="font-medium text-sm text-foreground">
                            {item.title}
                          </span>
                          <Badge variant="outline" size="sm">
                            {projectNames.get(item.projectId) ?? item.projectId}
                          </Badge>
                        </div>
                        {item.dispositionReason ? (
                          <p className="text-xs text-destructive-foreground">
                            {resolveV2CodeLabel(item.dispositionReason, t)}
                          </p>
                        ) : null}
                      </div>
                      <Badge variant="error" size="sm">
                        {t("workspace:v2.inbox.resolveBlockedCta", {
                          defaultValue: "Open delivery console",
                        })}
                      </Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {/* Section 4: Preserved Compact Projects Entry */}
      <div className="border-t border-border pt-6">
        <HomeProjects
          workspaceId={workspaceId}
          onCreateProject={
            canCreateProjects() ? () => setIsCreateProjectOpen(true) : undefined
          }
        />
      </div>

      <V2StartDeliveryModal
        open={isStartDeliveryOpen}
        workspaceId={workspaceId}
        onClose={() => setIsStartDeliveryOpen(false)}
      />

      <CreateProjectModal
        open={isCreateProjectOpen}
        onClose={() => setIsCreateProjectOpen(false)}
      />
    </div>
  );
}
