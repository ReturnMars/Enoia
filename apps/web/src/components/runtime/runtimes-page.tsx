import {
  AlertCircleIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ServerIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import useDrainRuntime from "@/hooks/mutations/runtime/use-drain-runtime";
import useResumeRuntime from "@/hooks/mutations/runtime/use-resume-runtime";
import useRevokeRuntime from "@/hooks/mutations/runtime/use-revoke-runtime";
import useGetRuntimes from "@/hooks/queries/runtime/use-get-runtimes";
import { cn } from "@/lib/cn";
import type { RuntimeNodeSummary } from "@/types/runtime";
import { RegisterRuntimeDialog } from "./register-runtime-dialog";
import { RevokeRuntimeDialog } from "./revoke-runtime-dialog";
import {
  computeRuntimeOverviewStats,
  filterRuntimeNodes,
  type RuntimeStatusFilter,
} from "./runtime-filters";
import { RuntimeNodeCard } from "./runtime-node-card";
import { RuntimeOverviewCards } from "./runtime-overview-cards";
import { RuntimeStreamPill } from "./runtime-status-badge";

type RuntimesPageProps = {
  workspaceId: string;
};

type NodePendingActionKind = "drain" | "resume" | "revoke";

const EMPTY_RUNTIMES: RuntimeNodeSummary[] = [];

const STATUS_FILTERS: RuntimeStatusFilter[] = [
  "all",
  "online",
  "draining",
  "offline",
  "revoked",
];

function RuntimesLoadingSkeleton() {
  return (
    <div
      aria-busy="true"
      data-testid="runtimes-loading-skeleton"
      className="flex flex-col gap-6"
    >
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            className="flex flex-col gap-3 rounded-xl border bg-card px-4 py-3.5"
          >
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-7 w-16" />
            <Skeleton className="h-3 w-32" />
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-3">
        {[0, 1, 2].map((idx) => (
          <div
            key={idx}
            className="flex flex-col gap-3.5 rounded-xl border bg-card p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <Skeleton className="size-9 rounded-lg" />
                <div className="space-y-2">
                  <Skeleton className="h-4 w-44" />
                  <Skeleton className="h-3 w-72 max-w-full" />
                </div>
              </div>
              <div className="flex gap-2">
                <Skeleton className="h-7 w-24 rounded-md" />
                <Skeleton className="h-7 w-24 rounded-md" />
              </div>
            </div>
            <div className="border-t border-border/60 pt-3.5">
              <Skeleton className="h-2 w-full rounded-full" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function RuntimesPage({ workspaceId }: RuntimesPageProps) {
  const { t } = useTranslation();
  const {
    data: runtimes = EMPTY_RUNTIMES,
    dataUpdatedAt,
    isLoading,
    isError,
    refetch,
    streamState,
  } = useGetRuntimes(workspaceId);

  const drainMutation = useDrainRuntime(workspaceId);
  const resumeMutation = useResumeRuntime(workspaceId);
  const revokeMutation = useRevokeRuntime(workspaceId);

  const [statusFilter, setStatusFilter] = useState<RuntimeStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [isRegisterOpen, setIsRegisterOpen] = useState(false);
  const [nodeToRevoke, setNodeToRevoke] = useState<RuntimeNodeSummary | null>(
    null,
  );
  const [pendingByNodeId, setPendingByNodeId] = useState<
    Record<string, NodePendingActionKind>
  >({});
  const [now, setNow] = useState(() => new Date());

  const workspaceIdRef = useRef(workspaceId);

  // Reset all view state when switching workspaces (defense-in-depth alongside route key).
  useEffect(() => {
    workspaceIdRef.current = workspaceId;
    setStatusFilter("all");
    setSearchQuery("");
    setIsRegisterOpen(false);
    setNodeToRevoke(null);
    setPendingByNodeId({});
  }, [workspaceId]);

  // Advance reference clock when fresh runtime heartbeats arrive so new
  // SSE timestamps never race ahead of the local tick.
  useEffect(() => {
    if (dataUpdatedAt > 0) {
      setNow(new Date());
    }
  }, [dataUpdatedAt]);

  // Refresh relative "lastSeenAt" labels every 5s while the page is mounted.
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, 5_000);
    return () => clearInterval(timer);
  }, []);

  const stats = useMemo(
    () => computeRuntimeOverviewStats(runtimes),
    [runtimes],
  );

  const filteredRuntimes = useMemo(
    () => filterRuntimeNodes(runtimes, statusFilter, searchQuery),
    [runtimes, searchQuery, statusFilter],
  );

  const statusCounts: Record<RuntimeStatusFilter, number> = {
    all: stats.total,
    online: stats.online,
    draining: stats.draining,
    offline: stats.offline,
    revoked: stats.revoked,
  };

  const setNodePending = (nodeId: string, kind: NodePendingActionKind) => {
    setPendingByNodeId((prev) => ({ ...prev, [nodeId]: kind }));
  };

  const clearNodePending = (nodeId: string, requestWorkspaceId: string) => {
    if (workspaceIdRef.current !== requestWorkspaceId) return;
    setPendingByNodeId((prev) => {
      if (!(nodeId in prev)) return prev;
      const next = { ...prev };
      delete next[nodeId];
      return next;
    });
  };

  const handleDrain = async (node: RuntimeNodeSummary) => {
    const requestWorkspaceId = workspaceId;
    setNodePending(node.nodeId, "drain");
    try {
      await drainMutation.mutateAsync(node.nodeId);
    } catch {
      // Handled via mutation onError toast & cache reconciliation.
    } finally {
      clearNodePending(node.nodeId, requestWorkspaceId);
    }
  };

  const handleResume = async (node: RuntimeNodeSummary) => {
    const requestWorkspaceId = workspaceId;
    setNodePending(node.nodeId, "resume");
    try {
      await resumeMutation.mutateAsync(node.nodeId);
    } catch {
      // Handled via mutation onError toast & cache reconciliation.
    } finally {
      clearNodePending(node.nodeId, requestWorkspaceId);
    }
  };

  const handleConfirmRevoke = async (node: RuntimeNodeSummary) => {
    const requestWorkspaceId = workspaceId;
    setNodePending(node.nodeId, "revoke");
    try {
      await revokeMutation.mutateAsync(node.nodeId);
      if (workspaceIdRef.current === requestWorkspaceId) {
        setNodeToRevoke((current) =>
          current?.nodeId === node.nodeId ? null : current,
        );
      }
    } catch {
      // Handled via mutation onError toast & cache reconciliation.
    } finally {
      clearNodePending(node.nodeId, requestWorkspaceId);
    }
  };

  const hasActiveFilters = statusFilter !== "all" || searchQuery.trim() !== "";

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8 lg:px-10">
        <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                {t("workspace:runtimes.pageTitle")}
              </h1>
              <RuntimeStreamPill state={streamState} />
            </div>
            <p className="max-w-2xl text-sm text-muted-foreground">
              {t("workspace:runtimes.description")}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => setIsRegisterOpen(true)}
            >
              <PlusIcon aria-hidden="true" />
              {t("workspace:runtimes.registerCta")}
            </Button>
          </div>
        </header>

        {isLoading ? (
          <RuntimesLoadingSkeleton />
        ) : isError ? (
          <div
            role="alert"
            className="flex flex-col items-center justify-center gap-4 rounded-2xl border bg-card px-6 py-12 text-center"
          >
            <span
              aria-hidden="true"
              className="flex size-10 items-center justify-center rounded-xl border border-destructive/25 bg-destructive/10 text-destructive-foreground"
            >
              <AlertCircleIcon className="size-5" />
            </span>
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-foreground">
                {t("workspace:runtimes.error.title")}
              </h2>
              <p className="max-w-md text-sm text-muted-foreground">
                {t("workspace:runtimes.error.description")}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => refetch()}
            >
              <RefreshCwIcon aria-hidden="true" />
              {t("workspace:runtimes.actions.retry")}
            </Button>
          </div>
        ) : (
          <>
            <RuntimeOverviewCards stats={stats} />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                role="group"
                aria-label={t("workspace:runtimes.filters.statusTablistLabel")}
                className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg bg-muted p-0.5"
              >
                {STATUS_FILTERS.map((statusKey) => {
                  const isActive = statusFilter === statusKey;
                  return (
                    <button
                      key={statusKey}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => setStatusFilter(statusKey)}
                      className={cn(
                        "inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring sm:h-7.5",
                        isActive
                          ? "bg-background text-foreground shadow-sm/5 dark:bg-input"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <span>
                        {t(`workspace:runtimes.filters.${statusKey}`)}
                      </span>
                      <span className="rounded-sm bg-muted/80 px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground tabular-nums dark:bg-background/40">
                        {statusCounts[statusKey]}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="w-full min-w-56 flex-1 sm:max-w-xs">
                <InputGroup>
                  <InputGroupAddon align="inline-start">
                    <SearchIcon
                      aria-hidden="true"
                      className="size-4 text-muted-foreground"
                    />
                  </InputGroupAddon>
                  <InputGroupInput
                    type="search"
                    value={searchQuery}
                    aria-label={t("workspace:runtimes.filters.searchLabel")}
                    placeholder={t(
                      "workspace:runtimes.filters.searchPlaceholder",
                    )}
                    onChange={(event) => setSearchQuery(event.target.value)}
                  />
                  {searchQuery ? (
                    <InputGroupAddon align="inline-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t("workspace:runtimes.filters.clearSearch")}
                        onClick={() => setSearchQuery("")}
                      >
                        <XIcon aria-hidden="true" />
                      </Button>
                    </InputGroupAddon>
                  ) : null}
                </InputGroup>
              </div>
            </div>

            {runtimes.length === 0 ? (
              <Empty className="rounded-2xl border bg-card">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <ServerIcon aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyTitle>{t("workspace:runtimes.empty.title")}</EmptyTitle>
                  <EmptyDescription>
                    {t("workspace:runtimes.empty.description")}
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setIsRegisterOpen(true)}
                  >
                    <PlusIcon aria-hidden="true" />
                    {t("workspace:runtimes.registerCta")}
                  </Button>
                </EmptyContent>
              </Empty>
            ) : filteredRuntimes.length === 0 ? (
              <Empty className="rounded-2xl border bg-card">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SearchIcon aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyTitle>
                    {t("workspace:runtimes.empty.filteredTitle")}
                  </EmptyTitle>
                  <EmptyDescription>
                    {t("workspace:runtimes.empty.filteredDescription")}
                  </EmptyDescription>
                </EmptyHeader>
                {hasActiveFilters ? (
                  <EmptyContent>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setStatusFilter("all");
                        setSearchQuery("");
                      }}
                    >
                      {t("workspace:runtimes.filters.clearFilters")}
                    </Button>
                  </EmptyContent>
                ) : null}
              </Empty>
            ) : (
              <ul className="flex flex-col gap-3">
                {filteredRuntimes.map((node) => {
                  const nodePending = pendingByNodeId[node.nodeId];
                  return (
                    <RuntimeNodeCard
                      key={node.nodeId}
                      node={node}
                      now={now}
                      isDraining={nodePending === "drain"}
                      isResuming={nodePending === "resume"}
                      isRevoking={nodePending === "revoke"}
                      onDrain={handleDrain}
                      onResume={handleResume}
                      onRequestRevoke={setNodeToRevoke}
                    />
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>

      <RegisterRuntimeDialog
        workspaceId={workspaceId}
        open={isRegisterOpen}
        onOpenChange={setIsRegisterOpen}
      />

      <RevokeRuntimeDialog
        node={nodeToRevoke}
        isPending={
          Boolean(nodeToRevoke) &&
          pendingByNodeId[nodeToRevoke?.nodeId ?? ""] === "revoke"
        }
        onClose={() => setNodeToRevoke(null)}
        onConfirm={handleConfirmRevoke}
      />
    </div>
  );
}

export default RuntimesPage;
