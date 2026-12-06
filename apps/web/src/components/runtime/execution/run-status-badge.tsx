import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/cn";
import type {
  RunDeliveryStatus,
  RunRole,
  RunStatus,
  RunStreamStatus,
} from "@/types/runtime";

const RUN_STATUS_STYLES: Record<RunStatus, string> = {
  queued: "border-border bg-muted text-muted-foreground",
  offered: "border-info/25 bg-info/10 text-info-foreground dark:bg-info/16",
  running: "border-info/30 bg-info/12 text-info-foreground dark:bg-info/18",
  interrupted:
    "border-warning/30 bg-warning/10 text-warning-foreground dark:bg-warning/16",
  reconcile_required:
    "border-destructive/30 bg-destructive/10 text-destructive-foreground dark:bg-destructive/16",
  succeeded:
    "border-success/25 bg-success/10 text-success-foreground dark:bg-success/16",
  failed:
    "border-destructive/25 bg-destructive/10 text-destructive-foreground dark:bg-destructive/16",
  cancelled: "border-border bg-muted text-muted-foreground",
  timed_out:
    "border-warning/30 bg-warning/10 text-warning-foreground dark:bg-warning/16",
};

const RUN_STATUS_DOT_STYLES: Record<RunStatus, string> = {
  queued: "bg-muted-foreground/60",
  offered: "bg-info",
  running: "bg-info",
  interrupted: "bg-warning",
  reconcile_required: "bg-destructive",
  succeeded: "bg-success",
  failed: "bg-destructive",
  cancelled: "bg-muted-foreground/60",
  timed_out: "bg-warning",
};

export function RunStatusBadge({
  status,
  className,
}: {
  status: RunStatus;
  className?: string;
}) {
  const { t } = useTranslation();

  return (
    <Badge
      variant="outline"
      data-run-status={status}
      className={cn(
        "gap-1.5 rounded-full px-2 font-medium",
        RUN_STATUS_STYLES[status],
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="relative flex size-1.5 shrink-0 items-center justify-center"
      >
        {status === "running" ? (
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-info/70 motion-reduce:animate-none" />
        ) : null}
        <span
          className={cn(
            "relative inline-flex size-1.5 rounded-full",
            RUN_STATUS_DOT_STYLES[status],
          )}
        />
      </span>
      <span>
        {t(`tasks:execution.status.${status}`, {
          defaultValue: status.replace(/_/g, " "),
        })}
      </span>
    </Badge>
  );
}

const DELIVERY_STATUS_STYLES: Record<RunDeliveryStatus, string> = {
  pending: "border-border bg-muted text-muted-foreground",
  pushed: "border-info/25 bg-info/10 text-info-foreground dark:bg-info/16",
  pr_created:
    "border-success/25 bg-success/10 text-success-foreground dark:bg-success/16",
  failed:
    "border-destructive/25 bg-destructive/10 text-destructive-foreground dark:bg-destructive/16",
};

export function DeliveryStatusBadge({
  status,
  className,
}: {
  status: RunDeliveryStatus;
  className?: string;
}) {
  const { t } = useTranslation();

  return (
    <Badge
      variant="outline"
      data-delivery-status={status}
      className={cn(
        "rounded-full px-2 font-medium",
        DELIVERY_STATUS_STYLES[status],
        className,
      )}
    >
      {t(`tasks:execution.delivery.status.${status}`, {
        defaultValue: status.replace(/_/g, " "),
      })}
    </Badge>
  );
}

export function RunRoleBadge({
  role,
  className,
}: {
  role: RunRole;
  className?: string;
}) {
  const { t } = useTranslation();

  return (
    <Badge
      variant="secondary"
      className={cn("rounded-sm px-1.5 font-medium", className)}
    >
      {t(`tasks:execution.roles.${role}`, { defaultValue: role })}
    </Badge>
  );
}

const STREAM_INDICATOR_STYLES: Record<RunStreamStatus, string> = {
  idle: "border-border bg-muted/60 text-muted-foreground",
  connecting: "border-border bg-muted/60 text-muted-foreground",
  live: "border-success/25 bg-success/8 text-success-foreground dark:bg-success/14",
  reconnecting:
    "border-warning/25 bg-warning/10 text-warning-foreground dark:bg-warning/16",
  closed: "border-border bg-muted/60 text-muted-foreground",
  error:
    "border-destructive/25 bg-destructive/10 text-destructive-foreground dark:bg-destructive/16",
};

const STREAM_DOT_STYLES: Record<RunStreamStatus, string> = {
  idle: "bg-muted-foreground/50",
  connecting: "bg-muted-foreground/60",
  live: "bg-success",
  reconnecting: "bg-warning",
  closed: "bg-muted-foreground/50",
  error: "bg-destructive",
};

export function RunStreamIndicator({
  status,
  className,
}: {
  status: RunStreamStatus;
  className?: string;
}) {
  const { t } = useTranslation();
  const label = t(`tasks:execution.stream.${status}`, {
    defaultValue: status,
  });

  return (
    <span
      role="status"
      aria-live="polite"
      data-run-stream-status={status}
      className={cn(
        "inline-flex h-5.5 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium",
        STREAM_INDICATOR_STYLES[status],
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="relative flex size-1.5 shrink-0 items-center justify-center"
      >
        {status === "live" ? (
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-success/60 motion-reduce:animate-none" />
        ) : null}
        <span
          className={cn(
            "relative inline-flex size-1.5 rounded-full",
            STREAM_DOT_STYLES[status],
          )}
        />
      </span>
      <span>{label}</span>
    </span>
  );
}
