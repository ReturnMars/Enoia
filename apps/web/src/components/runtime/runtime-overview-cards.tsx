import { useTranslation } from "react-i18next";
import {
  Progress,
  ProgressIndicator,
  ProgressTrack,
} from "@/components/ui/progress";
import { cn } from "@/lib/cn";
import type { RuntimeOverviewStats } from "./runtime-filters";

type RuntimeOverviewCardsProps = {
  stats: RuntimeOverviewStats;
};

export function RuntimeOverviewCards({ stats }: RuntimeOverviewCardsProps) {
  const { t, i18n } = useTranslation();

  const offlineAndRevoked = stats.offline + stats.revoked;

  return (
    <div
      className="grid grid-cols-2 gap-3 lg:grid-cols-4"
      data-testid="runtime-kpi-grid"
    >
      <div className="flex flex-col justify-between rounded-xl border bg-card px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("workspace:runtimes.kpi.onlineNodes")}
          </span>
          <span
            aria-hidden="true"
            className={cn(
              "size-2 rounded-full",
              stats.online > 0 ? "bg-success" : "bg-muted-foreground/35",
            )}
          />
        </div>
        <div className="mt-2.5">
          <p className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
            {stats.online.toLocaleString(i18n.language)}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
            {t("workspace:runtimes.kpi.onlineSubtext", {
              total: stats.total.toLocaleString(i18n.language),
            })}
          </p>
        </div>
      </div>

      <div className="flex flex-col justify-between rounded-xl border bg-card px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("workspace:runtimes.kpi.concurrencySlots")}
          </span>
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            {stats.utilizationPercent}%
          </span>
        </div>
        <div className="mt-2.5">
          <p className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
            {stats.activeRuns.toLocaleString(i18n.language)}
            <span className="text-base font-normal text-muted-foreground">
              {" "}
              / {stats.totalConcurrency.toLocaleString(i18n.language)}
            </span>
          </p>
          <Progress
            value={stats.utilizationPercent}
            aria-label={t("workspace:runtimes.kpi.concurrencySlots")}
            className="mt-2"
          >
            <ProgressTrack className="h-1.5">
              <ProgressIndicator
                className={cn(
                  stats.totalConcurrency === 0
                    ? "bg-muted-foreground/35"
                    : stats.utilizationPercent >= 90
                      ? "bg-destructive"
                      : stats.utilizationPercent >= 75
                        ? "bg-warning"
                        : "bg-success",
                )}
              />
            </ProgressTrack>
          </Progress>
        </div>
      </div>

      <div className="flex flex-col justify-between rounded-xl border bg-card px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("workspace:runtimes.kpi.drainingNodes")}
          </span>
          <span
            aria-hidden="true"
            className={cn(
              "size-2 rounded-full",
              stats.draining > 0 ? "bg-warning" : "bg-muted-foreground/35",
            )}
          />
        </div>
        <div className="mt-2.5">
          <p className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
            {stats.draining.toLocaleString(i18n.language)}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t("workspace:runtimes.kpi.drainingSubtext")}
          </p>
        </div>
      </div>

      <div className="flex flex-col justify-between rounded-xl border bg-card px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("workspace:runtimes.kpi.offlineRevoked")}
          </span>
          <span
            aria-hidden="true"
            className={cn(
              "size-2 rounded-full",
              stats.revoked > 0
                ? "bg-destructive/80"
                : offlineAndRevoked > 0
                  ? "bg-muted-foreground/60"
                  : "bg-muted-foreground/30",
            )}
          />
        </div>
        <div className="mt-2.5">
          <p className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
            {offlineAndRevoked.toLocaleString(i18n.language)}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
            {t("workspace:runtimes.kpi.offlineRevokedSubtext", {
              offline: stats.offline.toLocaleString(i18n.language),
              revoked: stats.revoked.toLocaleString(i18n.language),
            })}
          </p>
        </div>
      </div>
    </div>
  );
}
