import {
  BotIcon,
  FolderGit2Icon,
  LaptopIcon,
  PauseIcon,
  PlayIcon,
  ServerIcon,
  ShieldOffIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Progress,
  ProgressIndicator,
  ProgressTrack,
} from "@/components/ui/progress";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/format";
import type { RuntimeNodeSummary } from "@/types/runtime";
import {
  formatRuntimeLastSeen,
  formatRuntimePlatform,
} from "./runtime-filters";
import { RuntimeStatusBadge } from "./runtime-status-badge";

type RuntimeNodeCardProps = {
  node: RuntimeNodeSummary;
  now: Date;
  isDraining: boolean;
  isResuming: boolean;
  isRevoking: boolean;
  onDrain: (node: RuntimeNodeSummary) => void;
  onResume: (node: RuntimeNodeSummary) => void;
  onRequestRevoke: (node: RuntimeNodeSummary) => void;
};

export function RuntimeNodeCard({
  node,
  now,
  isDraining,
  isResuming,
  isRevoking,
  onDrain,
  onResume,
  onRequestRevoke,
}: RuntimeNodeCardProps) {
  const { t, i18n } = useTranslation();

  const canShowActions = node.canManage && node.status !== "revoked";
  const isBusy = isDraining || isResuming || isRevoking;
  const platformLabel = formatRuntimePlatform(
    node.platformOs,
    node.platformArch,
  );
  const slotPercent =
    node.maxConcurrency > 0
      ? Math.min(
          100,
          Math.round((node.activeRunCount / node.maxConcurrency) * 100),
        )
      : 0;

  const progressTone =
    node.status === "revoked" || node.status === "offline"
      ? "bg-muted-foreground/40"
      : node.status === "draining"
        ? "bg-warning"
        : node.maxConcurrency > 0 && node.activeRunCount >= node.maxConcurrency
          ? "bg-destructive"
          : slotPercent >= 80
            ? "bg-warning"
            : "bg-success";

  const HostIcon = node.deploymentKind === "managed" ? ServerIcon : LaptopIcon;

  return (
    <li
      data-testid={`runtime-node-${node.nodeId}`}
      className={cn(
        "rounded-xl border bg-card p-4 transition-colors",
        node.status === "revoked"
          ? "border-border/70 bg-muted/25"
          : "hover:border-foreground/15",
      )}
    >
      <div className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <div
              aria-hidden="true"
              className={cn(
                "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border",
                node.status === "online"
                  ? "border-success/20 bg-success/8 text-success-foreground"
                  : node.status === "draining"
                    ? "border-warning/25 bg-warning/10 text-warning-foreground"
                    : node.status === "revoked"
                      ? "border-destructive/20 bg-destructive/8 text-destructive-foreground"
                      : "border-border bg-muted/60 text-muted-foreground",
              )}
            >
              <HostIcon className="size-4" />
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-foreground">
                  {node.name}
                </h2>
                <RuntimeStatusBadge status={node.status} />
                <Badge variant="outline" size="sm">
                  {t(`workspace:runtimes.deployment.${node.deploymentKind}`)}
                </Badge>
                <Badge variant="secondary" size="sm">
                  {t(`workspace:runtimes.visibility.${node.visibility}`)}
                </Badge>
              </div>

              <dl className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
                <div className="flex items-center gap-1.5">
                  <dt className="text-muted-foreground">
                    {t("workspace:runtimes.node.owner")}
                  </dt>
                  <dd className="font-medium text-foreground">
                    {node.ownerName}
                  </dd>
                </div>

                <div className="flex items-center gap-1.5">
                  <dt className="text-muted-foreground">
                    {t("workspace:runtimes.node.platform")}
                  </dt>
                  <dd
                    className={cn(
                      platformLabel
                        ? "font-mono text-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    {platformLabel ??
                      t("workspace:runtimes.node.awaitingConnection")}
                  </dd>
                </div>

                <div className="flex items-center gap-1.5">
                  <dt className="sr-only">Epoch</dt>
                  <dd className="font-mono text-muted-foreground tabular-nums">
                    {t("workspace:runtimes.node.epoch", {
                      epoch: node.sessionEpoch,
                    })}
                  </dd>
                </div>

                <div className="flex items-center gap-1.5">
                  <dt className="text-muted-foreground">
                    {t("workspace:runtimes.node.lastSeen")}
                  </dt>
                  <dd className="text-muted-foreground tabular-nums">
                    {node.lastSeenAt ? (
                      <time
                        dateTime={node.lastSeenAt}
                        title={formatDateTime(node.lastSeenAt, i18n.language)}
                      >
                        {formatRuntimeLastSeen(
                          node.lastSeenAt,
                          i18n.language,
                          now,
                        )}
                      </time>
                    ) : (
                      t("workspace:runtimes.node.neverConnected")
                    )}
                  </dd>
                </div>
              </dl>
            </div>
          </div>

          {canShowActions ? (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {node.status === "online" ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  loading={isDraining}
                  disabled={isBusy}
                  onClick={() => onDrain(node)}
                >
                  <PauseIcon aria-hidden="true" />
                  {t("workspace:runtimes.actions.pauseAccepting")}
                  <span className="sr-only"> ({node.name})</span>
                </Button>
              ) : null}

              {node.status === "draining" ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  loading={isResuming}
                  disabled={isBusy}
                  onClick={() => onResume(node)}
                >
                  <PlayIcon aria-hidden="true" />
                  {t("workspace:runtimes.actions.resumeAccepting")}
                  <span className="sr-only"> ({node.name})</span>
                </Button>
              ) : null}

              <Button
                type="button"
                variant="destructive-outline"
                size="xs"
                loading={isRevoking}
                disabled={isBusy}
                onClick={() => onRequestRevoke(node)}
              >
                <ShieldOffIcon aria-hidden="true" />
                {t("workspace:runtimes.actions.revokeToken")}
                <span className="sr-only"> ({node.name})</span>
              </Button>
            </div>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-3.5 border-t border-border/70 pt-3.5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <div className="flex flex-col justify-center gap-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-muted-foreground">
                {t("workspace:runtimes.node.concurrency")}
              </span>
              <span className="font-mono font-medium text-foreground tabular-nums">
                {t("workspace:runtimes.node.slotsCount", {
                  active: node.activeRunCount,
                  max: node.maxConcurrency,
                })}
              </span>
            </div>
            <Progress
              value={slotPercent}
              aria-label={t(
                "workspace:runtimes.node.concurrencyProgressLabel",
                {
                  name: node.name,
                  active: node.activeRunCount,
                  max: node.maxConcurrency,
                },
              )}
            >
              <ProgressTrack className="h-2">
                <ProgressIndicator className={progressTone} />
              </ProgressTrack>
            </Progress>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-6 sm:gap-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                <BotIcon aria-hidden="true" className="size-3.5" />
                {t("workspace:runtimes.node.agents")}
              </span>
              {node.agents.length > 0 ? (
                node.agents.map((agent) => (
                  <span
                    key={agent}
                    className="inline-flex items-center rounded-md border border-border/80 bg-muted/50 px-1.5 py-0.5 font-mono text-[11px] text-foreground"
                  >
                    {agent}
                  </span>
                ))
              ) : (
                <span className="text-xs text-muted-foreground">
                  {t("workspace:runtimes.node.noAgents")}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                <FolderGit2Icon aria-hidden="true" className="size-3.5" />
                {t("workspace:runtimes.node.repositories")}
              </span>
              {node.repoIds.length > 0 ? (
                node.repoIds.map((repoId) => (
                  <span
                    key={repoId}
                    className="inline-flex items-center rounded-md border border-border/70 bg-background px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
                  >
                    {repoId}
                  </span>
                ))
              ) : (
                <span className="text-xs text-muted-foreground">
                  {t("workspace:runtimes.node.noRepositories")}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}
