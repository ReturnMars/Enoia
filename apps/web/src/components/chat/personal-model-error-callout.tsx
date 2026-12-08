import { Link } from "@tanstack/react-router";
import { AlertTriangleIcon, RefreshCwIcon, SettingsIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  formatHttpStatusBadge,
  resolveChatErrorCodeMessage,
} from "@/hooks/mutations/chat/chat-error";
import type { ModelDetailCode } from "@/types/chat";

type PersonalModelErrorCalloutProps = {
  workspaceId: string;
  reasonCode?: string;
  httpStatus?: number;
  detailCode?: ModelDetailCode;
  onRetry?: () => void;
  isRetrying?: boolean;
};

export function PersonalModelErrorCallout({
  workspaceId,
  reasonCode,
  httpStatus,
  detailCode,
  onRetry,
  isRetrying = false,
}: PersonalModelErrorCalloutProps) {
  const { t } = useTranslation();

  const httpStatusLabel = formatHttpStatusBadge(httpStatus);
  const reasonText = reasonCode
    ? resolveChatErrorCodeMessage(reasonCode, {
        httpStatus,
        detailCode,
        fallbackKey: "workspace:chat.errors.modelProviderError",
        fallbackDefault:
          "The model service returned an error. Check the Base URL, model name, or provider status.",
        t,
      })
    : null;

  return (
    <Alert
      variant="error"
      data-testid="personal-model-error-callout"
      data-reason-code={reasonCode}
      data-detail-code={detailCode}
      className="border-destructive/40 bg-destructive/6"
    >
      <AlertTriangleIcon aria-hidden="true" />
      <AlertTitle className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-destructive-foreground">
        <span>
          {t("workspace:chat.personalError.title", {
            defaultValue: "Personal model failed — team quota was not used",
          })}
        </span>
        {reasonCode ? (
          <Badge variant="error" size="sm" className="font-mono">
            {reasonCode}
          </Badge>
        ) : null}
        {httpStatusLabel ? (
          <Badge
            variant="outline"
            size="sm"
            data-testid="chat-error-http-status"
            className="border-destructive/30 font-mono text-destructive-foreground tabular-nums"
          >
            {httpStatusLabel}
          </Badge>
        ) : null}
      </AlertTitle>
      <AlertDescription className="space-y-2 text-xs">
        <p className="text-foreground/90">
          {t("workspace:chat.personalError.noFallbackBody", {
            defaultValue:
              "Your enabled personal AI model failed, and Orbyt intentionally did not silently fall back to the workspace team quota.",
          })}
        </p>
        {reasonText ? (
          <p className="text-muted-foreground">{reasonText}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <Button
            size="xs"
            variant="outline"
            render={
              <Link
                to="/dashboard/settings/account/ai-models"
                search={{ workspaceId }}
              />
            }
          >
            <SettingsIcon aria-hidden="true" />
            {t("workspace:chat.personalError.manageLink", {
              defaultValue: "Inspect or disable personal model",
            })}
          </Button>
          {onRetry ? (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={isRetrying}
              onClick={onRetry}
            >
              <RefreshCwIcon aria-hidden="true" />
              {t("workspace:chat.actions.retry", { defaultValue: "Retry" })}
            </Button>
          ) : null}
        </div>
      </AlertDescription>
    </Alert>
  );
}
