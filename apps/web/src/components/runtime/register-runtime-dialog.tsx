import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  InfoIcon,
  LaptopIcon,
  LockIcon,
  ServerIcon,
  ShieldAlertIcon,
  TerminalIcon,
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
import {
  getRuntimeWsEndpoint,
  isControlPlanePlainHttp,
  isInsecureCrossHostHttp,
  shellSingleQuote,
} from "@/fetchers/runtime/runtime-urls";
import useCreateRuntime, {
  resolveCreateRuntimeErrorMessage,
} from "@/hooks/mutations/runtime/use-create-runtime";
import { useWorkspacePermission } from "@/hooks/use-workspace-permission";
import { cn } from "@/lib/cn";
import { copyToClipboard } from "@/lib/copy-to-clipboard";
import { toast } from "@/lib/toast";
import type {
  CreateRuntimeResponse,
  RuntimeDeploymentKind,
  RuntimeVisibility,
} from "@/types/runtime";

type RegisterRuntimeDialogProps = {
  workspaceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

const MASKED_TOKEN_DISPLAY = "••••••••••••••••••••••••••••••••••••";

const VISIBILITY_OPTIONS: Array<{
  value: RuntimeVisibility;
  labelKey: string;
  descKey: string;
  adminOnly?: boolean;
}> = [
  {
    value: "personal",
    labelKey: "workspace:runtimes.registerDialog.visibilityPersonal",
    descKey: "workspace:runtimes.registerDialog.visibilityPersonalDesc",
  },
  {
    value: "shared",
    labelKey: "workspace:runtimes.registerDialog.visibilityShared",
    descKey: "workspace:runtimes.registerDialog.visibilitySharedDesc",
  },
  {
    value: "team",
    labelKey: "workspace:runtimes.registerDialog.visibilityTeam",
    descKey: "workspace:runtimes.registerDialog.visibilityTeamDesc",
    adminOnly: true,
  },
];

const DEPLOYMENT_OPTIONS: Array<{
  value: RuntimeDeploymentKind;
  labelKey: string;
  descKey: string;
  adminOnly?: boolean;
}> = [
  {
    value: "local",
    labelKey: "workspace:runtimes.registerDialog.deploymentLocal",
    descKey: "workspace:runtimes.registerDialog.deploymentLocalDesc",
  },
  {
    value: "managed",
    labelKey: "workspace:runtimes.registerDialog.deploymentManaged",
    descKey: "workspace:runtimes.registerDialog.deploymentManagedDesc",
    adminOnly: true,
  },
];

function buildDaemonSnippet(tokenValue: string, wsEndpoint: string): string {
  return [
    `export ORBYT_RUNTIME_NODE_TOKEN=${shellSingleQuote(tokenValue)}`,
    `export ORBYT_RUNTIME_WS_URL=${shellSingleQuote(wsEndpoint)}`,
    "node packages/runtime-daemon/dist/cli.js /path/to/runtime-settings.json",
  ].join("\n");
}

export function RegisterRuntimeDialog({
  workspaceId,
  open,
  onOpenChange,
}: RegisterRuntimeDialogProps) {
  const { t } = useTranslation();
  const { isAdmin } = useWorkspacePermission();

  const isMountedRef = useRef(true);
  const isOpenRef = useRef(open);
  const workspaceIdRef = useRef(workspaceId);
  const dialogSessionIdRef = useRef(0);

  // Ephemeral one-time token state: kept strictly in React memory and wiped on close/unmount/workspace change.
  const [issued, setIssued] = useState<CreateRuntimeResponse | null>(null);
  const [isTokenVisible, setIsTokenVisible] = useState(true);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const { registerRuntime, reset: resetMutation } =
    useCreateRuntime(workspaceId);

  const nameId = useId();
  const nameHintId = useId();
  const nameErrorId = useId();
  const visibilityLabelId = useId();
  const deploymentLabelId = useId();

  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState<RuntimeVisibility>("personal");
  const [deploymentKind, setDeploymentKind] =
    useState<RuntimeDeploymentKind>("local");
  const [nameError, setNameError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const resetDialogState = useCallback(() => {
    setIssued(null);
    setIsTokenVisible(true);
    setCopiedToken(false);
    setCopiedSnippet(false);
    setIsSubmitting(false);
    setName("");
    setVisibility("personal");
    setDeploymentKind("local");
    setNameError(null);
    setSubmitError(null);
    resetMutation();
  }, [resetMutation]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      isOpenRef.current = false;
      dialogSessionIdRef.current += 1;
      resetMutation();
    };
  }, [resetMutation]);

  // Increment session ID on EVERY open/close transition so an in-flight POST
  // started before close can never leak its token into a newly reopened dialog.
  useEffect(() => {
    isOpenRef.current = open;
    dialogSessionIdRef.current += 1;
    if (!open) {
      resetDialogState();
    }
  }, [open, resetDialogState]);

  useEffect(() => {
    workspaceIdRef.current = workspaceId;
    dialogSessionIdRef.current += 1;
    resetDialogState();
  }, [workspaceId, resetDialogState]);

  const handleClose = () => {
    // Advance session ID & mark closed synchronously so any late response is discarded.
    isOpenRef.current = false;
    dialogSessionIdRef.current += 1;
    resetDialogState();
    onOpenChange(false);
  };

  const insecureCrossHostHttp = isInsecureCrossHostHttp();

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (isInsecureCrossHostHttp()) {
      setSubmitError(t("workspace:runtimes.registerDialog.httpsRequiredBody"));
      return;
    }

    const trimmed = name.trim();

    if (trimmed.length === 0) {
      setNameError(t("workspace:runtimes.registerDialog.nameRequired"));
      return;
    }
    if (trimmed.length > 150) {
      setNameError(t("workspace:runtimes.registerDialog.nameTooLong"));
      return;
    }

    setNameError(null);
    setSubmitError(null);

    const requestWorkspaceId = workspaceId;
    const requestSessionId = dialogSessionIdRef.current + 1;
    dialogSessionIdRef.current = requestSessionId;
    setIsSubmitting(true);

    try {
      await registerRuntime(
        {
          name: trimmed,
          visibility,
          deploymentKind,
        },
        (issuedEvent) => {
          if (
            !isMountedRef.current ||
            !isOpenRef.current ||
            workspaceIdRef.current !== issuedEvent.workspaceId ||
            workspaceIdRef.current !== requestWorkspaceId ||
            dialogSessionIdRef.current !== requestSessionId
          ) {
            return;
          }

          setIssued({ node: issuedEvent.node, token: issuedEvent.token });
          setIsTokenVisible(true);
          setCopiedToken(false);
          setCopiedSnippet(false);
        },
      );
    } catch (error) {
      if (
        !isMountedRef.current ||
        !isOpenRef.current ||
        workspaceIdRef.current !== requestWorkspaceId ||
        dialogSessionIdRef.current !== requestSessionId
      ) {
        return;
      }
      setSubmitError(resolveCreateRuntimeErrorMessage(error, t));
    } finally {
      if (
        isMountedRef.current &&
        dialogSessionIdRef.current === requestSessionId
      ) {
        setIsSubmitting(false);
      }
    }
  };

  const wsEndpoint = getRuntimeWsEndpoint();
  const showTlsNotice = isControlPlanePlainHttp();
  const displayedSnippet = issued
    ? buildDaemonSnippet(
        isTokenVisible ? issued.token : MASKED_TOKEN_DISPLAY,
        wsEndpoint,
      )
    : "";

  const handleCopyToken = async () => {
    if (!issued) return;
    if (await copyToClipboard(issued.token)) {
      setCopiedToken(true);
      return;
    }
    toast.error(t("workspace:runtimes.registerDialog.copyError"));
  };

  const handleCopySnippet = async () => {
    if (!issued) return;
    const rawSnippet = buildDaemonSnippet(issued.token, wsEndpoint);
    if (await copyToClipboard(rawSnippet)) {
      setCopiedSnippet(true);
      return;
    }
    toast.error(t("workspace:runtimes.registerDialog.copyError"));
  };

  const selectedAdminOption =
    visibility === "team" || deploymentKind === "managed";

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
        {issued ? (
          <>
            <DialogHeader>
              <DialogTitle>
                {t("workspace:runtimes.registerDialog.tokenTitle")}
              </DialogTitle>
              <DialogDescription>
                {t("workspace:runtimes.registerDialog.tokenDescription", {
                  name: issued.node.name,
                })}
              </DialogDescription>
            </DialogHeader>

            <DialogPanel className="space-y-4">
              <Alert variant="warning">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertTitle>
                  {t("workspace:runtimes.registerDialog.tokenWarningTitle")}
                </AlertTitle>
                <AlertDescription className="text-xs">
                  {t("workspace:runtimes.registerDialog.tokenWarningBody")}
                </AlertDescription>
              </Alert>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs font-medium text-foreground">
                    {t("workspace:runtimes.registerDialog.tokenLabel")}
                  </Label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-pressed={!isTokenVisible}
                    onClick={() => setIsTokenVisible((prev) => !prev)}
                  >
                    {isTokenVisible ? (
                      <>
                        <EyeOffIcon aria-hidden="true" />
                        {t("workspace:runtimes.registerDialog.hideToken")}
                      </>
                    ) : (
                      <>
                        <EyeIcon aria-hidden="true" />
                        {t("workspace:runtimes.registerDialog.showToken")}
                      </>
                    )}
                  </Button>
                </div>

                <div className="flex items-center gap-2 rounded-lg border border-input bg-muted/40 py-2 ps-3 pe-2">
                  <code
                    data-testid="issued-runtime-token"
                    className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-xs text-foreground select-all"
                  >
                    {isTokenVisible ? issued.token : MASKED_TOKEN_DISPLAY}
                  </code>
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    onClick={handleCopyToken}
                  >
                    {copiedToken ? (
                      <>
                        <CheckIcon
                          aria-hidden="true"
                          className="text-success-foreground"
                        />
                        {t("workspace:runtimes.registerDialog.copied")}
                      </>
                    ) : (
                      <>
                        <CopyIcon aria-hidden="true" />
                        {t("workspace:runtimes.registerDialog.copyToken")}
                      </>
                    )}
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <TerminalIcon
                      aria-hidden="true"
                      className="size-3.5 text-muted-foreground"
                    />
                    {t("workspace:runtimes.registerDialog.snippetLabel")}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={handleCopySnippet}
                  >
                    {copiedSnippet ? (
                      <>
                        <CheckIcon
                          aria-hidden="true"
                          className="text-success-foreground"
                        />
                        {t("workspace:runtimes.registerDialog.copied")}
                      </>
                    ) : (
                      <>
                        <CopyIcon aria-hidden="true" />
                        {t("workspace:runtimes.registerDialog.copySnippet")}
                      </>
                    )}
                  </Button>
                </div>

                <pre
                  data-testid="daemon-startup-snippet"
                  className="overflow-x-auto rounded-lg border border-border bg-code p-3 font-mono text-xs leading-relaxed text-code-foreground"
                >
                  <code>{displayedSnippet}</code>
                </pre>

                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {t("workspace:runtimes.registerDialog.shellHistoryNotice")}
                </p>

                {showTlsNotice ? (
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {t("workspace:runtimes.registerDialog.tlsNotice")}
                  </p>
                ) : null}
              </div>
            </DialogPanel>

            <DialogFooter>
              <Button type="button" onClick={handleClose}>
                {t("workspace:runtimes.registerDialog.done")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form className="contents" onSubmit={handleSubmit} noValidate>
            <DialogHeader>
              <DialogTitle>
                {t("workspace:runtimes.registerDialog.title")}
              </DialogTitle>
              <DialogDescription>
                {t("workspace:runtimes.registerDialog.description")}
              </DialogDescription>
            </DialogHeader>

            <DialogPanel className="space-y-5">
              {insecureCrossHostHttp ? (
                <Alert variant="error" data-testid="https-required-alert">
                  <ShieldAlertIcon aria-hidden="true" />
                  <AlertTitle>
                    {t("workspace:runtimes.registerDialog.httpsRequiredTitle")}
                  </AlertTitle>
                  <AlertDescription className="text-xs text-destructive-foreground">
                    {t("workspace:runtimes.registerDialog.httpsRequiredBody")}
                  </AlertDescription>
                </Alert>
              ) : null}

              {submitError && !insecureCrossHostHttp ? (
                <Alert variant="error">
                  <AlertTriangleIcon aria-hidden="true" />
                  <AlertDescription className="text-xs text-destructive-foreground">
                    {submitError}
                  </AlertDescription>
                </Alert>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor={nameId}>
                  {t("workspace:runtimes.registerDialog.nameLabel")}
                </Label>
                <p id={nameHintId} className="text-xs text-muted-foreground">
                  {t("workspace:runtimes.registerDialog.nameHint")}
                </p>
                <Input
                  id={nameId}
                  value={name}
                  autoFocus
                  required
                  maxLength={150}
                  disabled={isSubmitting || insecureCrossHostHttp}
                  aria-invalid={Boolean(nameError)}
                  aria-describedby={
                    nameError ? `${nameHintId} ${nameErrorId}` : nameHintId
                  }
                  placeholder={t(
                    "workspace:runtimes.registerDialog.namePlaceholder",
                  )}
                  onChange={(event) => {
                    setName(event.target.value);
                    if (nameError) setNameError(null);
                  }}
                />
                {nameError ? (
                  <p
                    id={nameErrorId}
                    role="alert"
                    className="text-xs text-destructive-foreground"
                  >
                    {nameError}
                  </p>
                ) : null}
              </div>

              <fieldset className="space-y-2 border-0 p-0">
                <legend
                  id={visibilityLabelId}
                  className="inline-flex items-center gap-2 text-base/4.5 font-medium text-foreground sm:text-sm/4"
                >
                  {t("workspace:runtimes.registerDialog.visibilityLabel")}
                </legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {VISIBILITY_OPTIONS.map((option) => {
                    const selected = visibility === option.value;
                    const optionLabelId = `${visibilityLabelId}-${option.value}-label`;
                    const optionDescId = `${visibilityLabelId}-${option.value}-desc`;
                    return (
                      <label
                        key={option.value}
                        className={cn(
                          "relative flex cursor-pointer flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-64",
                          selected
                            ? "border-primary bg-primary/5"
                            : "border-border bg-background hover:bg-accent/50",
                        )}
                      >
                        <input
                          type="radio"
                          name={visibilityLabelId}
                          value={option.value}
                          checked={selected}
                          disabled={isSubmitting || insecureCrossHostHttp}
                          aria-labelledby={optionLabelId}
                          aria-describedby={optionDescId}
                          onChange={() => {
                            setVisibility(option.value);
                            setSubmitError(null);
                          }}
                          className="sr-only"
                        />
                        <span className="flex w-full items-center justify-between gap-1 text-xs font-semibold text-foreground">
                          <span id={optionLabelId}>{t(option.labelKey)}</span>
                          {option.adminOnly ? (
                            <LockIcon
                              aria-hidden="true"
                              className="size-3 text-muted-foreground"
                            />
                          ) : null}
                        </span>
                        <span
                          id={optionDescId}
                          className="text-[11px] leading-snug text-muted-foreground"
                        >
                          {t(option.descKey)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <fieldset className="space-y-2 border-0 p-0">
                <legend
                  id={deploymentLabelId}
                  className="inline-flex items-center gap-2 text-base/4.5 font-medium text-foreground sm:text-sm/4"
                >
                  {t("workspace:runtimes.registerDialog.deploymentLabel")}
                </legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {DEPLOYMENT_OPTIONS.map((option) => {
                    const selected = deploymentKind === option.value;
                    const Icon =
                      option.value === "managed" ? ServerIcon : LaptopIcon;
                    const optionLabelId = `${deploymentLabelId}-${option.value}-label`;
                    const optionDescId = `${deploymentLabelId}-${option.value}-desc`;
                    return (
                      <label
                        key={option.value}
                        className={cn(
                          "relative flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-left transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-64",
                          selected
                            ? "border-primary bg-primary/5"
                            : "border-border bg-background hover:bg-accent/50",
                        )}
                      >
                        <input
                          type="radio"
                          name={deploymentLabelId}
                          value={option.value}
                          checked={selected}
                          disabled={isSubmitting || insecureCrossHostHttp}
                          aria-labelledby={optionLabelId}
                          aria-describedby={optionDescId}
                          onChange={() => {
                            setDeploymentKind(option.value);
                            setSubmitError(null);
                          }}
                          className="sr-only"
                        />
                        <Icon
                          aria-hidden="true"
                          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                        />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex items-center justify-between gap-1 text-xs font-semibold text-foreground">
                            <span id={optionLabelId}>{t(option.labelKey)}</span>
                            {option.adminOnly ? (
                              <LockIcon
                                aria-hidden="true"
                                className="size-3 text-muted-foreground"
                              />
                            ) : null}
                          </span>
                          <span
                            id={optionDescId}
                            className="text-[11px] leading-snug text-muted-foreground"
                          >
                            {t(option.descKey)}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <div
                className={cn(
                  "flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs",
                  selectedAdminOption && !isAdmin
                    ? "border-warning/30 bg-warning/8 text-warning-foreground"
                    : "border-border bg-muted/40 text-muted-foreground",
                )}
              >
                <InfoIcon
                  aria-hidden="true"
                  className="mt-0.5 size-3.5 shrink-0"
                />
                <span>
                  {t("workspace:runtimes.registerDialog.adminPermissionHint")}
                </span>
              </div>
            </DialogPanel>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={handleClose}>
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                loading={isSubmitting}
                disabled={isSubmitting || insecureCrossHostHttp}
              >
                {isSubmitting
                  ? t("workspace:runtimes.registerDialog.submitting")
                  : t("workspace:runtimes.registerDialog.submit")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogPopup>
    </Dialog>
  );
}
