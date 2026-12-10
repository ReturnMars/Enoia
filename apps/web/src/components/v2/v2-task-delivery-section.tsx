import { AlertTriangleIcon, RefreshCwIcon } from "lucide-react";
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { TaskExecutionPanel } from "@/components/runtime/execution/task-execution-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { V2ApiError } from "@/fetchers/v2/v2-http";
import { useV2DeliveryReport } from "@/hooks/queries/v2";
import { resolveV2ErrorMessage } from "./v2-formatters";

const LazyV2DeliveryReportPanel = lazy(() =>
  import("./v2-delivery-report-panel").then((mod) => ({
    default: mod.V2DeliveryReportPanel,
  })),
);

type V2TaskDeliverySectionProps = {
  workspaceId: string;
  projectId: string;
  taskId: string;
};

/**
 * Checks whether a task has a v2 delivery report; renders `<V2DeliveryReportPanel />`
 * on 200 OK and seamlessly falls back to legacy `<TaskExecutionPanel />` strictly on
 * 404 `DELIVERY_NOT_FOUND`.
 */
export function V2TaskDeliverySection({
  workspaceId,
  projectId,
  taskId,
}: V2TaskDeliverySectionProps) {
  const { t } = useTranslation();
  const reportQuery = useV2DeliveryReport(workspaceId, taskId, {
    projectId: projectId || undefined,
  });

  // Strictly fall back to legacy TaskExecutionPanel ONLY on 404 DELIVERY_NOT_FOUND.
  const isLegacyNotFound =
    reportQuery.isError &&
    reportQuery.error instanceof V2ApiError &&
    reportQuery.error.status === 404 &&
    reportQuery.error.code === "DELIVERY_NOT_FOUND";

  if (isLegacyNotFound) {
    return (
      <TaskExecutionPanel
        workspaceId={workspaceId}
        projectId={projectId}
        taskId={taskId}
      />
    );
  }

  // On background 403/404 (other than DELIVERY_NOT_FOUND), discard stale cached report.
  const isTerminalError =
    reportQuery.isError &&
    reportQuery.error instanceof V2ApiError &&
    (reportQuery.error.status === 403 || reportQuery.error.status === 404);

  if (isTerminalError) {
    return (
      <Alert variant="error" data-testid="v2-task-delivery-load-error">
        <AlertTriangleIcon aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>
            {resolveV2ErrorMessage(
              reportQuery.error,
              "workspace:v2.report.loadFailedBody",
              "Could not load delivery report.",
              t,
            )}
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void reportQuery.refetch()}
          >
            <RefreshCwIcon aria-hidden="true" className="size-3" />
            {t("common:error.tryAgain")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (reportQuery.data) {
    return (
      <Suspense
        fallback={
          <div className="space-y-2 rounded-xl border border-border bg-card p-3.5">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-16 w-full" />
          </div>
        }
      >
        <LazyV2DeliveryReportPanel
          workspaceId={workspaceId}
          taskId={taskId}
          fixedProjectId={projectId || undefined}
          compact
        />
      </Suspense>
    );
  }

  if (reportQuery.isPending) {
    return (
      <div
        data-testid="v2-task-delivery-checking"
        className="space-y-2 rounded-xl border border-border bg-card p-3.5"
      >
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  return (
    <Alert variant="error" data-testid="v2-task-delivery-load-error">
      <AlertTriangleIcon aria-hidden="true" />
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span>
          {resolveV2ErrorMessage(
            reportQuery.error,
            "workspace:v2.report.loadFailedBody",
            "Could not load delivery report.",
            t,
          )}
        </span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => void reportQuery.refetch()}
        >
          <RefreshCwIcon aria-hidden="true" className="size-3" />
          {t("common:error.tryAgain")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
