import {
  AlertTriangleIcon,
  CpuIcon,
  KeyRoundIcon,
  ShieldAlertIcon,
} from "lucide-react";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  extractChatErrorInfo,
  resolveChatErrorMessage,
} from "@/hooks/mutations/chat/chat-error";
import {
  useCreateModelConfig,
  usePatchModelConfig,
} from "@/hooks/mutations/chat/use-model-config-mutations";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import type { ModelConfig, ModelSource, Provider } from "@/types/chat";

type ModelConfigFormDialogProps = {
  workspaceId: string;
  scope: ModelSource;
  open: boolean;
  editingConfig: ModelConfig | null;
  onOpenChange: (open: boolean) => void;
};

const PROVIDER_DEFAULTS: Record<
  Provider,
  { baseUrl: string; modelPlaceholder: string }
> = {
  openai_compatible: {
    baseUrl: "https://api.openai.com/v1",
    modelPlaceholder: "gpt-4o-mini",
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com",
    modelPlaceholder: "claude-3-7-sonnet-latest",
  },
};

const PRINTABLE_ASCII_NO_SPACE = /^[\x21-\x7e]+$/;

/**
 * Matches backend `apps/api/src/enoia/chat-models.ts:230` (`normalizedBaseUrl`),
 * stripping trailing slashes so `/v1` vs `/v1/` does not falsely require key re-entry.
 */
export function normalizeBaseUrlForComparison(raw: string): string {
  const trimmed = raw.trim();
  try {
    return new URL(trimmed).href.replace(/\/+$/, "");
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

export function ModelConfigFormDialog({
  workspaceId,
  scope,
  open,
  editingConfig,
  onOpenChange,
}: ModelConfigFormDialogProps) {
  const { t } = useTranslation();
  const isEditing = Boolean(editingConfig);

  const { submitCreate, reset: resetCreate } =
    useCreateModelConfig(workspaceId);
  const { submitPatch, reset: resetPatch } = usePatchModelConfig(workspaceId);

  const [provider, setProvider] = useState<Provider>("openai_compatible");
  const [baseUrl, setBaseUrl] = useState(
    PROVIDER_DEFAULTS.openai_compatible.baseUrl,
  );
  const [model, setModel] = useState("");
  const [scene, setScene] = useState("default");
  const [enabled, setEnabled] = useState(true);
  const [baseUrlTouched, setBaseUrlTouched] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<{
    baseUrl?: string;
    model?: string;
    scene?: string;
    apiKey?: string;
  }>({});
  const [submitError, setSubmitError] = useState<{
    code?: string;
    message: string;
  } | null>(null);

  // Uncontrolled password input ref: plaintext apiKey NEVER enters React state
  // or DOM `value` attributes (`outerHTML` / `getAttribute("value")`).
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);

  // Monotonic dialog instance counter guards stale in-flight save callbacks
  // so Config A's late settlement can never close or mutate Config B's form.
  const dialogGenRef = useRef(0);

  const providerLegendId = useId();
  const baseUrlId = useId();
  const modelId = useId();
  const sceneId = useId();
  const apiKeyId = useId();
  const enabledId = useId();

  const endpointChangedOnEdit = Boolean(
    isEditing &&
    editingConfig &&
    (provider !== editingConfig.provider ||
      normalizeBaseUrlForComparison(baseUrl) !==
        normalizeBaseUrlForComparison(editingConfig.baseUrl)),
  );
  const isApiKeyRequired = !isEditing || endpointChangedOnEdit;

  const clearApiKeyInput = useCallback(() => {
    if (apiKeyInputRef.current) {
      apiKeyInputRef.current.value = "";
    }
  }, []);

  const hydrateFromTarget = useCallback(
    (target: ModelConfig | null) => {
      if (target) {
        setProvider(target.provider);
        setBaseUrl(target.baseUrl);
        setModel(target.model);
        setScene(target.scene);
        setEnabled(target.enabled);
        setBaseUrlTouched(true);
      } else {
        setProvider("openai_compatible");
        setBaseUrl(PROVIDER_DEFAULTS.openai_compatible.baseUrl);
        setModel("");
        setScene("default");
        setEnabled(true);
        setBaseUrlTouched(false);
      }
      clearApiKeyInput();
      setIsSubmitting(false);
      setFieldErrors({});
      setSubmitError(null);
      resetCreate();
      resetPatch();
    },
    [clearApiKeyInput, resetCreate, resetPatch],
  );

  useEffect(() => {
    dialogGenRef.current += 1;
    if (open) {
      hydrateFromTarget(editingConfig);
    } else {
      clearApiKeyInput();
      setIsSubmitting(false);
      setFieldErrors({});
      setSubmitError(null);
      resetCreate();
      resetPatch();
    }
  }, [
    open,
    editingConfig,
    workspaceId,
    hydrateFromTarget,
    clearApiKeyInput,
    resetCreate,
    resetPatch,
  ]);

  useEffect(() => {
    return () => {
      dialogGenRef.current += 1;
      clearApiKeyInput();
      resetCreate();
      resetPatch();
    };
  }, [clearApiKeyInput, resetCreate, resetPatch]);

  const handleClose = () => {
    dialogGenRef.current += 1;
    clearApiKeyInput();
    setIsSubmitting(false);
    setFieldErrors({});
    setSubmitError(null);
    onOpenChange(false);
  };

  const handleProviderChange = (nextProvider: Provider) => {
    setProvider(nextProvider);
    if (
      !baseUrlTouched ||
      baseUrl.trim() === "" ||
      baseUrl.trim() === PROVIDER_DEFAULTS.openai_compatible.baseUrl ||
      baseUrl.trim() === PROVIDER_DEFAULTS.anthropic.baseUrl
    ) {
      setBaseUrl(PROVIDER_DEFAULTS[nextProvider].baseUrl);
    }
    setSubmitError(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;

    const trimmedBaseUrl = baseUrl.trim();
    const trimmedModel = model.trim();
    const trimmedScene = scene.trim() || "default";
    const rawKey = apiKeyInputRef.current?.value ?? "";
    const trimmedKey = rawKey.trim();

    const nextErrors: typeof fieldErrors = {};
    if (!trimmedBaseUrl) {
      nextErrors.baseUrl = t("settings:aiModels.form.baseUrlRequired", {
        defaultValue: "Enter a Base URL.",
      });
    } else {
      try {
        const parsed = new URL(trimmedBaseUrl);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          nextErrors.baseUrl = t("settings:aiModels.form.baseUrlInvalid", {
            defaultValue: "Base URL must start with https:// or http://.",
          });
        }
      } catch {
        nextErrors.baseUrl = t("settings:aiModels.form.baseUrlInvalid", {
          defaultValue: "Base URL must be a valid URL.",
        });
      }
    }

    if (!trimmedModel) {
      nextErrors.model = t("settings:aiModels.form.modelRequired", {
        defaultValue: "Enter a model name.",
      });
    }

    if (trimmedScene.length > 100) {
      nextErrors.scene = t("settings:aiModels.form.sceneTooLong", {
        defaultValue: "Scene name must be 100 characters or fewer.",
      });
    }

    if (isApiKeyRequired && !trimmedKey) {
      nextErrors.apiKey = endpointChangedOnEdit
        ? t("settings:aiModels.form.apiKeyEndpointChangeRequired", {
            defaultValue:
              "Re-enter the API key when changing provider or Base URL so the stored key is never sent to a different endpoint.",
          })
        : t("settings:aiModels.form.apiKeyRequired", {
            defaultValue: "Enter an API key.",
          });
    } else if (trimmedKey && !PRINTABLE_ASCII_NO_SPACE.test(trimmedKey)) {
      nextErrors.apiKey = t("settings:aiModels.form.apiKeyInvalid", {
        defaultValue:
          "API key must contain printable ASCII characters without spaces.",
      });
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    setSubmitError(null);

    const requestGen = dialogGenRef.current;
    setIsSubmitting(true);

    // Clear the DOM password field synchronously before awaiting network I/O
    const ephemeralApiKey = trimmedKey;
    clearApiKeyInput();

    try {
      if (isEditing && editingConfig) {
        const patch: {
          scene?: string;
          provider?: Provider;
          baseUrl?: string;
          model?: string;
          enabled?: boolean;
          apiKey?: string;
        } = {};

        if (trimmedScene !== editingConfig.scene) patch.scene = trimmedScene;
        if (provider !== editingConfig.provider) patch.provider = provider;
        if (trimmedBaseUrl !== editingConfig.baseUrl)
          patch.baseUrl = trimmedBaseUrl;
        if (trimmedModel !== editingConfig.model) patch.model = trimmedModel;
        if (enabled !== editingConfig.enabled) patch.enabled = enabled;
        if (ephemeralApiKey.length > 0) patch.apiKey = ephemeralApiKey;

        if (Object.keys(patch).length === 0) {
          handleClose();
          return;
        }

        await submitPatch(editingConfig.configId, patch);
        if (dialogGenRef.current !== requestGen) return;

        toast.success(
          t("settings:aiModels.toasts.updated", {
            model: trimmedModel,
            defaultValue: `Updated model "${trimmedModel}"`,
          }),
        );
      } else {
        await submitCreate({
          scope,
          scene: trimmedScene,
          provider,
          baseUrl: trimmedBaseUrl,
          model: trimmedModel,
          apiKey: ephemeralApiKey,
          enabled,
        });
        if (dialogGenRef.current !== requestGen) return;

        toast.success(
          t("settings:aiModels.toasts.created", {
            model: trimmedModel,
            defaultValue: `Saved model "${trimmedModel}"`,
          }),
        );
      }
      handleClose();
    } catch (error) {
      if (dialogGenRef.current !== requestGen) return;
      setIsSubmitting(false);
      const info = extractChatErrorInfo(error);
      setSubmitError({
        code: info.code,
        message: resolveChatErrorMessage(error, {
          fallbackKey: "settings:aiModels.toasts.saveFailed",
          fallbackDefault: "Could not save model configuration.",
          t,
        }),
      });
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          handleClose();
        }
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <form className="contents" onSubmit={handleSubmit} noValidate>
          <DialogHeader>
            <DialogTitle>
              {isEditing
                ? t("settings:aiModels.form.editTitle", {
                    defaultValue: "Edit AI model",
                  })
                : scope === "team"
                  ? t("settings:aiModels.form.createTeamTitle", {
                      defaultValue: "Add workspace AI model",
                    })
                  : t("settings:aiModels.form.createPersonalTitle", {
                      defaultValue: "Add personal AI model",
                    })}
            </DialogTitle>
            <DialogDescription>
              {scope === "team"
                ? t("settings:aiModels.form.teamDescription", {
                    defaultValue:
                      "API keys are encrypted at rest with AES-256-GCM and never returned in plaintext.",
                  })
                : t("settings:aiModels.form.personalDescription", {
                    defaultValue:
                      "Your encrypted personal key overrides the workspace default for this workspace.",
                  })}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel className="space-y-4">
            {submitError ? (
              <Alert
                variant="error"
                data-testid="model-form-error"
                data-error-code={submitError.code}
              >
                {submitError.code === "CHAT_KEY_UNAVAILABLE" ? (
                  <ShieldAlertIcon aria-hidden="true" />
                ) : (
                  <AlertTriangleIcon aria-hidden="true" />
                )}
                {submitError.code === "CHAT_KEY_UNAVAILABLE" ? (
                  <AlertTitle>
                    {t("settings:aiModels.errors.masterKeyTitle", {
                      defaultValue: "Encryption key unavailable",
                    })}
                  </AlertTitle>
                ) : null}
                <AlertDescription className="text-xs text-destructive-foreground">
                  {submitError.message}
                </AlertDescription>
              </Alert>
            ) : null}

            <fieldset className="space-y-2 border-0 p-0">
              <legend
                id={providerLegendId}
                className="text-sm font-medium text-foreground"
              >
                {t("settings:aiModels.form.providerLabel", {
                  defaultValue: "Provider protocol",
                })}
              </legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {(["openai_compatible", "anthropic"] as const).map((option) => {
                  const selected = provider === option;
                  return (
                    <label
                      key={option}
                      className={cn(
                        "relative flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-left transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-64",
                        selected
                          ? "border-primary bg-primary/5"
                          : "border-border bg-background hover:bg-accent/50",
                      )}
                    >
                      <input
                        type="radio"
                        name={providerLegendId}
                        value={option}
                        checked={selected}
                        disabled={isSubmitting}
                        onChange={() => handleProviderChange(option)}
                        className="sr-only"
                      />
                      <CpuIcon
                        aria-hidden="true"
                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                      />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="text-xs font-semibold text-foreground">
                          {option === "openai_compatible"
                            ? t(
                                "settings:aiModels.providers.openaiCompatible",
                                {
                                  defaultValue: "OpenAI-Compatible",
                                },
                              )
                            : t("settings:aiModels.providers.anthropic", {
                                defaultValue: "Anthropic Native",
                              })}
                        </span>
                        <span className="text-[11px] leading-snug text-muted-foreground">
                          {option === "openai_compatible"
                            ? t(
                                "settings:aiModels.providers.openaiCompatibleHint",
                                {
                                  defaultValue:
                                    "OpenAI, OpenRouter, DeepSeek, Groq, vLLM",
                                },
                              )
                            : t("settings:aiModels.providers.anthropicHint", {
                                defaultValue: "Claude Messages API",
                              })}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <div className="space-y-1.5">
              <Label htmlFor={baseUrlId}>
                {t("settings:aiModels.form.baseUrlLabel", {
                  defaultValue: "Base URL",
                })}
              </Label>
              <Input
                id={baseUrlId}
                type="url"
                value={baseUrl}
                disabled={isSubmitting}
                aria-invalid={Boolean(fieldErrors.baseUrl)}
                placeholder={PROVIDER_DEFAULTS[provider].baseUrl}
                onChange={(event) => {
                  setBaseUrlTouched(true);
                  setBaseUrl(event.target.value);
                  if (fieldErrors.baseUrl) {
                    setFieldErrors((prev) => ({ ...prev, baseUrl: undefined }));
                  }
                }}
              />
              {fieldErrors.baseUrl ? (
                <p role="alert" className="text-xs text-destructive-foreground">
                  {fieldErrors.baseUrl}
                </p>
              ) : null}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor={modelId}>
                  {t("settings:aiModels.form.modelLabel", {
                    defaultValue: "Model name",
                  })}
                </Label>
                <Input
                  id={modelId}
                  value={model}
                  disabled={isSubmitting}
                  aria-invalid={Boolean(fieldErrors.model)}
                  placeholder={PROVIDER_DEFAULTS[provider].modelPlaceholder}
                  onChange={(event) => {
                    setModel(event.target.value);
                    if (fieldErrors.model) {
                      setFieldErrors((prev) => ({ ...prev, model: undefined }));
                    }
                  }}
                />
                {fieldErrors.model ? (
                  <p
                    role="alert"
                    className="text-xs text-destructive-foreground"
                  >
                    {fieldErrors.model}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={sceneId}>
                  {t("settings:aiModels.form.sceneLabel", {
                    defaultValue: "Scene",
                  })}
                </Label>
                <Input
                  id={sceneId}
                  value={scene}
                  disabled={isSubmitting}
                  maxLength={100}
                  aria-invalid={Boolean(fieldErrors.scene)}
                  placeholder="default"
                  onChange={(event) => {
                    setScene(event.target.value);
                    if (fieldErrors.scene) {
                      setFieldErrors((prev) => ({ ...prev, scene: undefined }));
                    }
                  }}
                />
                {fieldErrors.scene ? (
                  <p
                    role="alert"
                    className="text-xs text-destructive-foreground"
                  >
                    {fieldErrors.scene}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={apiKeyId}>
                  {t("settings:aiModels.form.apiKeyLabel", {
                    defaultValue: "API Key",
                  })}
                </Label>
                {isEditing && editingConfig ? (
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
                    <KeyRoundIcon aria-hidden="true" className="size-3" />
                    {editingConfig.keyMask}
                  </span>
                ) : null}
              </div>
              <Input
                key={`${editingConfig?.configId ?? "new"}-${open ? "open" : "closed"}`}
                nativeInput
                ref={apiKeyInputRef}
                id={apiKeyId}
                type="password"
                autoComplete="off"
                spellCheck={false}
                defaultValue=""
                required={isApiKeyRequired}
                disabled={isSubmitting}
                aria-invalid={Boolean(fieldErrors.apiKey)}
                placeholder={
                  endpointChangedOnEdit
                    ? t(
                        "settings:aiModels.form.apiKeyEndpointChangePlaceholder",
                        {
                          defaultValue:
                            "Required when changing provider or Base URL",
                        },
                      )
                    : isEditing
                      ? t("settings:aiModels.form.apiKeyEditPlaceholder", {
                          defaultValue: "Leave blank to keep stored key",
                        })
                      : t("settings:aiModels.form.apiKeyCreatePlaceholder", {
                          defaultValue: "sk-...",
                        })
                }
                onChange={() => {
                  if (fieldErrors.apiKey) {
                    setFieldErrors((prev) => ({ ...prev, apiKey: undefined }));
                  }
                }}
              />
              {endpointChangedOnEdit ? (
                <div
                  data-testid="endpoint-change-key-notice"
                  className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/8 px-2.5 py-2 text-[11px] text-warning-foreground"
                >
                  <ShieldAlertIcon
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 shrink-0"
                  />
                  <span>
                    {t("settings:aiModels.form.apiKeyEndpointChangeHint", {
                      defaultValue:
                        "Changing provider or Base URL requires re-entering the API key so the stored key is never sent to a different endpoint.",
                    })}
                  </span>
                </div>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  {isEditing
                    ? t("settings:aiModels.form.apiKeyEditHint", {
                        defaultValue:
                          "Leave empty to keep the currently encrypted key unchanged.",
                      })
                    : t("settings:aiModels.form.apiKeyCreateHint", {
                        defaultValue:
                          "Stored encrypted on the server. Never exposed in responses or browser storage.",
                      })}
                </p>
              )}
              {fieldErrors.apiKey ? (
                <p role="alert" className="text-xs text-destructive-foreground">
                  {fieldErrors.apiKey}
                </p>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-muted/30 px-3.5 py-2.5">
              <div className="space-y-0.5">
                <Label htmlFor={enabledId} className="text-xs font-medium">
                  {t("settings:aiModels.form.enabledLabel", {
                    defaultValue: "Enable for this scene",
                  })}
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  {t("settings:aiModels.form.enabledHint", {
                    defaultValue:
                      "Enabling activates this config and disables other configs in the same scope and scene.",
                  })}
                </p>
              </div>
              <Switch
                id={enabledId}
                checked={enabled}
                disabled={isSubmitting}
                onCheckedChange={(checked) => setEnabled(Boolean(checked))}
              />
            </div>
          </DialogPanel>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={handleClose}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="submit"
              loading={isSubmitting}
              disabled={isSubmitting}
            >
              {isEditing
                ? t("settings:aiModels.form.saveChanges", {
                    defaultValue: "Save changes",
                  })
                : t("settings:aiModels.form.saveModel", {
                    defaultValue: "Save model",
                  })}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
