import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/cn";
import type { RuntimeNodeStatus, RuntimeStreamState } from "@/types/runtime";

type RuntimeStatusBadgeProps = {
  status: RuntimeNodeStatus;
  className?: string;
};

const STATUS_BADGE_STYLES: Record<RuntimeNodeStatus, string> = {
  online:
    "border-success/25 bg-success/10 text-success-foreground dark:bg-success/16",
  draining:
    "border-warning/25 bg-warning/10 text-warning-foreground dark:bg-warning/16",
  offline: "border-border bg-muted text-muted-foreground",
  revoked:
    "border-destructive/25 bg-destructive/10 text-destructive-foreground dark:bg-destructive/16",
};

const STATUS_DOT_STYLES: Record<RuntimeNodeStatus, string> = {
  online: "bg-success",
  draining: "bg-warning",
  offline: "bg-muted-foreground/55",
  revoked: "bg-destructive",
};

export function RuntimeStatusBadge({
  status,
  className,
}: RuntimeStatusBadgeProps) {
  const { t } = useTranslation();

  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1.5 rounded-full px-2 font-medium",
        STATUS_BADGE_STYLES[status],
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="relative flex size-1.5 shrink-0 items-center justify-center"
      >
        {status === "online" ? (
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-success/65 motion-reduce:animate-none" />
        ) : null}
        <span
          className={cn(
            "relative inline-flex size-1.5 rounded-full",
            STATUS_DOT_STYLES[status],
          )}
        />
      </span>
      <span>{t(`workspace:runtimes.status.${status}`)}</span>
    </Badge>
  );
}

type RuntimeStreamPillProps = {
  state: RuntimeStreamState;
  className?: string;
};

const STREAM_PILL_STYLES: Record<RuntimeStreamState, string> = {
  live: "border-success/25 bg-success/8 text-success-foreground dark:bg-success/14",
  connecting: "border-border bg-muted/70 text-muted-foreground",
  reconnecting:
    "border-warning/25 bg-warning/10 text-warning-foreground dark:bg-warning/16",
};

const STREAM_DOT_STYLES: Record<RuntimeStreamState, string> = {
  live: "bg-success",
  connecting: "bg-muted-foreground/60",
  reconnecting: "bg-warning",
};

export function RuntimeStreamPill({
  state,
  className,
}: RuntimeStreamPillProps) {
  const { t } = useTranslation();
  const statusLabel = t(`workspace:runtimes.stream.${state}`);

  return (
    <span
      role="status"
      aria-live="polite"
      aria-label={t("workspace:runtimes.stream.ariaLabel", {
        status: statusLabel,
      })}
      data-stream-state={state}
      className={cn(
        "inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium",
        STREAM_PILL_STYLES[state],
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="relative flex size-1.5 shrink-0 items-center justify-center"
      >
        {state === "live" ? (
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-success/60 motion-reduce:animate-none" />
        ) : null}
        <span
          className={cn(
            "relative inline-flex size-1.5 rounded-full",
            STREAM_DOT_STYLES[state],
          )}
        />
      </span>
      <span>{statusLabel}</span>
    </span>
  );
}
