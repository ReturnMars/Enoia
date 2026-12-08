import {
  ActivityIcon,
  AlertCircleIcon,
  CheckCircle2Icon,
  CpuIcon,
  KeyRoundIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { formatHttpStatusBadge } from "@/hooks/mutations/chat/chat-error";
import { cn } from "@/lib/cn";
import type { ModelConfig, ModelDetailCode } from "@/types/chat";

export type ModelConfigTestState =
  | { status: "idle" }
  | { status: "testing" }
  | { status: "success"; latencyMs: number }
  | {
      status: "error";
      code?: string;
      httpStatus?: number;
      detailCode?: ModelDetailCode;
      message: string;
    };

type ModelConfigRowProps = {
  config: ModelConfig;
  isEffective: boolean;
  canManage: boolean;
  isToggling: boolean;
  testState: ModelConfigTestState;
  onToggleEnabled: (config: ModelConfig, nextEnabled: boolean) => void;
  onTest: (config: ModelConfig) => void;
  onEdit: (config: ModelConfig) => void;
  onRequestDelete: (config: ModelConfig) => void;
};

export function ModelConfigRow({
  config,
  isEffective,
  canManage,
  isToggling,
  testState,
  onToggleEnabled,
  onTest,
  onEdit,
  onRequestDelete,
}: ModelConfigRowProps) {
  const { t } = useTranslation();

  const providerLabel =
    config.provider === "anthropic"
      ? t("settings:aiModels.providers.anthropic", {
          defaultValue: "Anthropic Native",
        })
      : t("settings:aiModels.providers.openaiCompatible", {
          defaultValue: "OpenAI-Compatible",
        });

  const testHttpStatusLabel =
    testState.status === "error"
      ? formatHttpStatusBadge(testState.httpStatus)
      : null;

  return (
    <div
      data-testid={`model-config-${config.configId}`}
      className="flex flex-col gap-3 px-4 py-3.5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div
            aria-hidden="true"
            className={cn(
              "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border",
              isEffective
                ? "border-success/30 bg-success/8 text-success-foreground"
                : "border-border bg-muted/40 text-muted-foreground",
            )}
          >
            <CpuIcon className="size-4" />
          </div>

          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-sm font-medium text-foreground">
                {config.model}
              </span>
              <Badge variant="outline" size="sm">
                {providerLabel}
              </Badge>
              <Badge variant="secondary" size="sm">
                {config.scene}
              </Badge>
              {isEffective ? (
                <Badge
                  variant="success"
                  size="sm"
                  data-testid={`model-effective-badge-${config.configId}`}
                >
                  {t("settings:aiModels.badges.effective", {
                    defaultValue: "Active",
                  })}
                </Badge>
              ) : !config.enabled ? (
                <Badge variant="secondary" size="sm">
                  {t("settings:aiModels.badges.disabled", {
                    defaultValue: "Disabled",
                  })}
                </Badge>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="truncate font-mono text-[11px]">
                {config.baseUrl}
              </span>
              <span
                data-testid={`model-key-mask-${config.configId}`}
                className="inline-flex items-center gap-1 rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] text-foreground/80"
              >
                <KeyRoundIcon
                  aria-hidden="true"
                  className="size-3 opacity-70"
                />
                {config.keyMask}
              </span>
            </div>
          </div>
        </div>

        {canManage ? (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              loading={testState.status === "testing"}
              disabled={testState.status === "testing"}
              onClick={() => onTest(config)}
            >
              <ActivityIcon aria-hidden="true" />
              {t("settings:aiModels.actions.test", {
                defaultValue: "Test",
              })}
            </Button>

            <div className="flex items-center px-1">
              <Switch
                checked={config.enabled}
                disabled={isToggling}
                aria-label={t("settings:aiModels.actions.toggleEnabledAria", {
                  model: config.model,
                  defaultValue: `Toggle ${config.model}`,
                })}
                onCheckedChange={(checked) =>
                  onToggleEnabled(config, Boolean(checked))
                }
              />
            </div>

            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t("settings:aiModels.actions.editAria", {
                model: config.model,
                defaultValue: `Edit ${config.model}`,
              })}
              onClick={() => onEdit(config)}
            >
              <PencilIcon aria-hidden="true" />
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t("settings:aiModels.actions.deleteAria", {
                model: config.model,
                defaultValue: `Delete ${config.model}`,
              })}
              onClick={() => onRequestDelete(config)}
            >
              <Trash2Icon
                aria-hidden="true"
                className="text-destructive-foreground"
              />
            </Button>
          </div>
        ) : null}
      </div>

      {testState.status === "success" ? (
        <div
          role="status"
          data-testid={`model-test-success-${config.configId}`}
          className="flex items-center gap-2 rounded-lg border border-success/25 bg-success/6 px-3 py-1.5 text-xs text-success-foreground"
        >
          <CheckCircle2Icon aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="tabular-nums">
            {t("settings:aiModels.testResult.success", {
              latencyMs: testState.latencyMs,
              defaultValue: `Connection succeeded (${testState.latencyMs} ms)`,
            })}
          </span>
        </div>
      ) : null}

      {testState.status === "error" ? (
        <div
          role="alert"
          data-testid={`model-test-error-${config.configId}`}
          data-error-code={testState.code}
          data-detail-code={testState.detailCode}
          className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/6 px-3 py-2 text-xs text-destructive-foreground"
        >
          <AlertCircleIcon
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0"
          />
          <div className="min-w-0 flex-1 space-y-1">
            {testState.code || testHttpStatusLabel ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {testState.code ? (
                  <Badge variant="error" size="sm" className="font-mono">
                    {testState.code}
                  </Badge>
                ) : null}
                {testHttpStatusLabel ? (
                  <Badge
                    variant="outline"
                    size="sm"
                    data-testid={`model-test-http-status-${config.configId}`}
                    className="border-destructive/30 font-mono text-destructive-foreground tabular-nums"
                  >
                    {testHttpStatusLabel}
                  </Badge>
                ) : null}
              </div>
            ) : null}
            <p className="text-foreground/90">{testState.message}</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
