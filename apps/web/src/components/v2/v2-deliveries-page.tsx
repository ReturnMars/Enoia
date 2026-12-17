import {
  AlertOctagonIcon,
  AlertTriangleIcon,
  PackageCheckIcon,
  PlusIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import useGetProjects from "@/hooks/queries/project/use-get-projects";
import { useV2Deliveries, useV2Projects } from "@/hooks/queries/v2";
import { cn } from "@/lib/cn";
import {
  V2_DISPOSITIONS,
  V2_STAGES,
  type V2DeliverySummary,
  type V2DeliveryProjectSummary,
  type V2Disposition,
  type V2Stage,
} from "@/types/v2";
import { V2DeliveryReportPanel } from "./v2-delivery-report-panel";
import {
  backendKindLabel,
  dispositionBadgeTone,
  dispositionLabel,
  resolveV2ErrorMessage,
  reviewVerdictBadgeTone,
  stageBadgeTone,
  stageLabel,
} from "./v2-formatters";
import { V2StartDeliveryModal } from "./v2-start-delivery-modal";

type V2DeliveriesPageProps = {
  workspaceId: string;
  fixedProjectId?: string;
  initialTaskId?: string;
};

const EMPTY_DELIVERIES: V2DeliverySummary[] = [];
const EMPTY_V2_PROJECTS: V2DeliveryProjectSummary[] = [];

export function V2DeliveriesPage({
  workspaceId,
  fixedProjectId,
  initialTaskId,
}: V2DeliveriesPageProps) {
  const { t } = useTranslation();
  const { data: legacyProjects = [] } = useGetProjects({ workspaceId }, true);
  const v2ProjectsQuery = useV2Projects(workspaceId, {
    enabled: !fixedProjectId,
  });
  const v2Projects = v2ProjectsQuery.data?.projects ?? EMPTY_V2_PROJECTS;
  const projectNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of legacyProjects) {
      map.set(p.id, p.name);
    }
    for (const p of v2Projects) {
      map.set(p.id, p.name);
    }
    return map;
  }, [legacyProjects, v2Projects]);

  const [projectFilter, setProjectFilter] = useState<string>(
    fixedProjectId ?? "all",
  );
  const [stageFilter, setStageFilter] = useState<string>("all");
  const [dispositionFilter, setDispositionFilter] = useState<string>("all");
  const [onlyMine, setOnlyMine] = useState(false);
  const [deepLinkTaskId, setDeepLinkTaskId] = useState<string | null>(
    initialTaskId ?? null,
  );
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(
    initialTaskId ?? null,
  );
  const [startModalOpen, setStartModalOpen] = useState(false);
  const userFilterChangedRef = useRef(false);
  const filterCandidateTaskIdRef = useRef<string | null>(null);

  useEffect(() => {
    userFilterChangedRef.current = false;
    filterCandidateTaskIdRef.current = null;
    setDeepLinkTaskId(initialTaskId ?? null);
    if (fixedProjectId) {
      setProjectFilter(fixedProjectId);
      setSelectedTaskId(initialTaskId ?? null);
    } else if (initialTaskId) {
      setSelectedTaskId(initialTaskId);
    } else {
      setProjectFilter("all");
      setSelectedTaskId(null);
    }
    setStageFilter("all");
    setDispositionFilter("all");
    setOnlyMine(false);
  }, [workspaceId, fixedProjectId, initialTaskId]);

  const applyUserFilterChange = (update: () => void) => {
    setDeepLinkTaskId(null);
    userFilterChangedRef.current = true;
    if (selectedTaskId) {
      filterCandidateTaskIdRef.current = selectedTaskId;
    }
    setSelectedTaskId(null);
    update();
  };

  const queryFilters = useMemo(
    () => ({
      projectId: fixedProjectId
        ? fixedProjectId
        : projectFilter !== "all"
          ? projectFilter
          : undefined,
      stage: stageFilter !== "all" ? (stageFilter as V2Stage) : undefined,
      disposition:
        dispositionFilter !== "all"
          ? (dispositionFilter as V2Disposition)
          : undefined,
      mine: onlyMine ? true : undefined,
    }),
    [fixedProjectId, projectFilter, stageFilter, dispositionFilter, onlyMine],
  );

  const deliveriesQuery = useV2Deliveries(workspaceId, queryFilters);
  const deliveries = deliveriesQuery.data?.deliveries ?? EMPTY_DELIVERIES;

  useEffect(() => {
    if (!deliveriesQuery.isSuccess) return;
    if (userFilterChangedRef.current) {
      const candidate = filterCandidateTaskIdRef.current;
      filterCandidateTaskIdRef.current = null;
      if (candidate && deliveries.some((d) => d.taskId === candidate)) {
        setSelectedTaskId(candidate);
      } else if (
        selectedTaskId &&
        !deliveries.some((d) => d.taskId === selectedTaskId)
      ) {
        setSelectedTaskId(null);
      }
      return;
    }
    if (deliveries.length === 0) {
      if (!deepLinkTaskId && selectedTaskId !== null) {
        setSelectedTaskId(null);
      }
      return;
    }
    if (!selectedTaskId) {
      setSelectedTaskId(deliveries[0]!.taskId);
      return;
    }
    if (!deepLinkTaskId && !deliveries.some((d) => d.taskId === selectedTaskId)) {
      setSelectedTaskId(null);
    }
  }, [deliveriesQuery.isSuccess, deliveries, selectedTaskId, deepLinkTaskId]);

  const effectiveProjectScope =
    fixedProjectId ?? (projectFilter !== "all" ? projectFilter : undefined);

  return (
    <div
      data-testid="v2-deliveries-page"
      className="flex h-full min-h-0 flex-col lg:flex-row"
    >
      {/* Left Pane: Filters & Delivery Queue */}
      <aside className="flex w-full shrink-0 flex-col border-b border-border lg:w-96 lg:border-r lg:border-b-0">
        <div className="space-y-3 border-b border-border p-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-foreground">
              {t("workspace:v2.deliveries.listTitle", {
                defaultValue: "Deliveries",
              })}
            </h2>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                data-testid="v2-deliveries-new-btn"
                onClick={() => setStartModalOpen(true)}
              >
                <PlusIcon aria-hidden="true" className="size-3" />
                {t("workspace:v2.inbox.quickStartDelivery", {
                  defaultValue: "Start delivery",
                })}
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={t("workspace:v2.common.refresh", {
                  defaultValue: "Refresh",
                })}
                disabled={deliveriesQuery.isFetching}
                onClick={() => void deliveriesQuery.refetch()}
              >
                <RefreshCwIcon
                  aria-hidden="true"
                  className={cn(
                    "size-3.5",
                    deliveriesQuery.isFetching && "animate-spin",
                  )}
                />
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {!fixedProjectId ? (
              <Select
                value={projectFilter}
                onValueChange={(v) =>
                  applyUserFilterChange(() => setProjectFilter(v ?? "all"))
                }
              >
                <SelectTrigger
                  size="sm"
                  className="col-span-2"
                  data-testid="v2-deliveries-project-filter"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    {t("workspace:v2.deliveries.allProjects", {
                      defaultValue: "All AI-Native projects",
                    })}
                  </SelectItem>
                  {v2Projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}

            <Select
              value={stageFilter}
              onValueChange={(v) =>
                applyUserFilterChange(() => setStageFilter(v ?? "all"))
              }
            >
              <SelectTrigger size="sm" data-testid="v2-deliveries-stage-filter">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {t("workspace:v2.deliveries.allStages", {
                    defaultValue: "All stages",
                  })}
                </SelectItem>
                {V2_STAGES.map((stage) => (
                  <SelectItem key={stage} value={stage}>
                    {stageLabel(stage, t)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={dispositionFilter}
              onValueChange={(v) =>
                applyUserFilterChange(() => setDispositionFilter(v ?? "all"))
              }
            >
              <SelectTrigger
                size="sm"
                data-testid="v2-deliveries-disposition-filter"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {t("workspace:v2.deliveries.allDispositions", {
                    defaultValue: "All states",
                  })}
                </SelectItem>
                {V2_DISPOSITIONS.map((disp) => (
                  <SelectItem key={disp} value={disp}>
                    {dispositionLabel(disp, t)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-2">
            <Checkbox
              id="deliveries-only-mine"
              checked={onlyMine}
              onCheckedChange={(checked) =>
                applyUserFilterChange(() => setOnlyMine(checked === true))
              }
            />
            <Label
              htmlFor="deliveries-only-mine"
              className="cursor-pointer text-xs text-muted-foreground"
            >
              {t("workspace:v2.deliveries.onlyMine", {
                defaultValue: "Only my deliveries",
              })}
            </Label>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {deliveriesQuery.isPending ? (
            <div className="space-y-2 p-2">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : deliveriesQuery.isError ? (
            <div className="p-2">
              <Alert variant="error" data-testid="v2-deliveries-list-error">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertDescription className="space-y-2 text-xs">
                  <p>
                    {resolveV2ErrorMessage(
                      deliveriesQuery.error,
                      "workspace:v2.deliveries.loadFailed",
                      "Could not load deliveries.",
                      t,
                    )}
                  </p>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void deliveriesQuery.refetch()}
                  >
                    <RefreshCwIcon aria-hidden="true" className="size-3" />
                    {t("common:error.tryAgain")}
                  </Button>
                </AlertDescription>
              </Alert>
            </div>
          ) : deliveries.length === 0 ? (
            <div className="flex flex-col items-start gap-2.5 p-4 text-xs text-muted-foreground">
              <p>
                {t("workspace:v2.deliveries.emptyList", {
                  defaultValue:
                    "No v2 deliveries match these filters yet. Start a repo-less PRD delivery to see real-time progress and provenance.",
                })}
              </p>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setStartModalOpen(true)}
              >
                <PlusIcon aria-hidden="true" className="size-3" />
                {t("workspace:v2.inbox.quickStartDelivery", {
                  defaultValue: "Start delivery",
                })}
              </Button>
            </div>
          ) : (
            <ul className="space-y-1.5">
              {deliveries.map((item) => {
                const selected = selectedTaskId === item.taskId;
                return (
                  <li key={item.taskId}>
                    <button
                      type="button"
                      data-testid={`v2-delivery-row-${item.taskId}`}
                      aria-current={selected ? "true" : undefined}
                      onClick={() => {
                        setDeepLinkTaskId(null);
                        filterCandidateTaskIdRef.current = null;
                        setSelectedTaskId(item.taskId);
                      }}
                      className={cn(
                        "flex w-full flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
                        selected
                          ? "border-foreground/40 bg-accent/55"
                          : "border-transparent hover:border-border hover:bg-accent/25",
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="line-clamp-2 text-xs font-medium text-foreground">
                          {item.title}
                        </span>
                        {item.disposition === "blocked" ? (
                          <AlertOctagonIcon
                            aria-hidden="true"
                            className="mt-0.5 size-3.5 shrink-0 text-destructive-foreground"
                          />
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant={stageBadgeTone(item.stage)} size="sm">
                          {stageLabel(item.stage, t)}
                        </Badge>
                        {item.disposition !== "normal" ? (
                          <Badge
                            variant={dispositionBadgeTone(item.disposition)}
                            size="sm"
                          >
                            {dispositionLabel(item.disposition, t)}
                          </Badge>
                        ) : null}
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
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
                        <span className="truncate">
                          {projectNames.get(item.projectId) ?? item.projectId}
                        </span>
                        {item.latestBackend?.kind ? (
                          <span className="font-mono">
                            {backendKindLabel(item.latestBackend.kind, t)}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>

      {/* Right Pane: Live Delivery Report & Acceptance Console */}
      <div className="min-w-0 flex-1 overflow-y-auto p-4 lg:p-6">
        {selectedTaskId ? (
          <V2DeliveryReportPanel
            workspaceId={workspaceId}
            taskId={selectedTaskId}
            fixedProjectId={effectiveProjectScope}
          />
        ) : (
          <div
            data-testid="v2-deliveries-empty-pane"
            className="flex h-full min-h-64 flex-col items-center justify-center gap-3 text-center"
          >
            <PackageCheckIcon
              aria-hidden="true"
              className="size-8 text-muted-foreground/50"
            />
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                {t("workspace:v2.deliveries.emptyPaneTitle", {
                  defaultValue: "Select a delivery to inspect its report",
                })}
              </p>
              <p className="max-w-sm text-xs text-muted-foreground">
                {t("workspace:v2.deliveries.emptyPaneBody", {
                  defaultValue:
                    "Review server-locked provenance, independent findings, and record immutable acceptance decisions.",
                })}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => setStartModalOpen(true)}
            >
              <PlusIcon aria-hidden="true" className="size-3.5" />
              {t("workspace:v2.inbox.quickStartDelivery", {
                defaultValue: "Start delivery",
              })}
            </Button>
          </div>
        )}
      </div>

      <V2StartDeliveryModal
        open={startModalOpen}
        workspaceId={workspaceId}
        defaultProjectId={fixedProjectId}
        onClose={() => setStartModalOpen(false)}
      />
    </div>
  );
}
