import { Link } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  BanIcon,
  CpuIcon,
  ExternalLinkIcon,
  PlusIcon,
  RefreshCwIcon,
  ServerIcon,
} from "lucide-react";
import { useContext, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthContext } from "@/components/providers/auth-provider";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  useCreateBackendProfile,
  useDisableBackendProfile,
} from "@/hooks/mutations/v2";
import useModelConfigs from "@/hooks/queries/chat/use-model-configs";
import useGetRuntimes from "@/hooks/queries/runtime/use-get-runtimes";
import { useV2Backends } from "@/hooks/queries/v2";
import { toast } from "@/lib/toast";
import {
  V2_BACKEND_KINDS,
  V2_BILLING_KINDS,
  V2_CAPABILITIES,
  V2_DIRECT_API_CAPABILITIES,
  type V2BackendKind,
  type V2BackendProfile,
  type V2BillingKind,
  type V2Capability,
  type V2DataBoundary,
} from "@/types/v2";

export function getAllowedDataBoundaries(
  kind: V2BackendKind,
  billingKind: V2BillingKind,
): readonly [V2DataBoundary, ...V2DataBoundary[]] {
  if (billingKind === "personal") {
    return ["personal_cloud"];
  }
  if (kind === "acp_runtime") {
    return ["org_approved_cloud", "personal_cloud"];
  }
  return ["org_approved_cloud", "local_only", "personal_cloud"];
}
import {
  backendKindLabel,
  billingKindLabel,
  capabilityLabel,
  dataBoundaryLabel,
  formatTimestamp,
  resolveV2ErrorMessage,
} from "./v2-formatters";

type V2BackendsGovernancePageProps = {
  workspaceId: string;
};

export function V2BackendsGovernancePage({
  workspaceId,
}: V2BackendsGovernancePageProps) {
  const { t } = useTranslation();
  const backendsQuery = useV2Backends(workspaceId);
  const modelConfigsQuery = useModelConfigs(workspaceId, "default");
  const runtimesQuery = useGetRuntimes(workspaceId, { enableStream: false });

  const createMutation = useCreateBackendProfile(workspaceId);
  const disableMutation = useDisableBackendProfile(workspaceId);

  const [createOpen, setCreateOpen] = useState(false);
  const [disableTarget, setDisableTarget] = useState<V2BackendProfile | null>(
    null,
  );
  const [disableReason, setDisableReason] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);

  // Create form state
  const [profileKey, setProfileKey] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [kind, setKind] = useState<V2BackendKind>("direct_llm_api");
  const [billingKind, setBillingKind] = useState<V2BillingKind>("workspace");
  const [dataBoundary, setDataBoundary] =
    useState<V2DataBoundary>("org_approved_cloud");
  const [localOnlyPolicy, setLocalOnlyPolicy] = useState(false);
  const [chatModelConfigId, setChatModelConfigId] = useState("");
  const [runtimeNodeId, setRuntimeNodeId] = useState("");
  const [managedPoolKey, setManagedPoolKey] = useState("");
  const [model, setModel] = useState("");
  const [capabilities, setCapabilities] = useState<V2Capability[]>([
    ...V2_DIRECT_API_CAPABILITIES,
  ]);
  const [strengthTagsInput, setStrengthTagsInput] = useState("");

  const profileKeyId = useId();
  const displayNameId = useId();
  const modelId = useId();
  const poolKeyId = useId();
  const tagsId = useId();
  const localOnlyId = useId();
  const disableReasonId = useId();

  const { user: currentUser } = useContext(AuthContext);
  const currentUserId = currentUser?.id ?? null;
  const backends = backendsQuery.data?.backends ?? [];
  const allModelConfigs = modelConfigsQuery.data?.configs ?? [];
  const allRuntimes = runtimesQuery.data ?? [];

  const matchingModelConfigs = useMemo(() => {
    const expectedScope = billingKind === "workspace" ? "team" : "personal";
    return allModelConfigs.filter(
      (cfg) => cfg.enabled && cfg.scope === expectedScope,
    );
  }, [allModelConfigs, billingKind]);

  const matchingRuntimes = useMemo(
    () =>
      allRuntimes.filter((node) =>
        billingKind === "personal"
          ? node.visibility === "personal" &&
            Boolean(currentUserId) &&
            node.ownerUserId === currentUserId
          : node.visibility !== "personal",
      ),
    [allRuntimes, billingKind, currentUserId],
  );
  const isPersonalAcp = kind === "acp_runtime" && billingKind === "personal";
  const allowedDataBoundaries = useMemo(
    () => getAllowedDataBoundaries(kind, billingKind),
    [kind, billingKind],
  );

  const allowedCapabilities =
    kind === "direct_llm_api" ? V2_DIRECT_API_CAPABILITIES : V2_CAPABILITIES;

  const openCreate = () => {
    setDialogError(null);
    setProfileKey("");
    setDisplayName("");
    setKind("direct_llm_api");
    setBillingKind("workspace");
    setDataBoundary("org_approved_cloud");
    setLocalOnlyPolicy(false);
    setChatModelConfigId("");
    setRuntimeNodeId("");
    setManagedPoolKey("");
    setModel("");
    setCapabilities([...V2_DIRECT_API_CAPABILITIES]);
    setStrengthTagsInput("");
    setCreateOpen(true);
  };

  const syncBoundaryFor = (
    nextKind: V2BackendKind,
    nextBilling: V2BillingKind,
  ) => {
    const allowed = getAllowedDataBoundaries(nextKind, nextBilling);
    // A personal profile's only destination isn't an explicit workspace choice.
    const next =
      nextBilling === billingKind && allowed.includes(dataBoundary)
        ? dataBoundary
        : allowed[0];
    setDataBoundary(next);
    if (next !== "local_only") setLocalOnlyPolicy(false);
  };

  const handleKindChange = (nextKind: V2BackendKind) => {
    setKind(nextKind);
    setChatModelConfigId("");
    setRuntimeNodeId("");
    setManagedPoolKey("");
    syncBoundaryFor(nextKind, billingKind);
    if (nextKind === "direct_llm_api") {
      setCapabilities((prev) =>
        prev.filter((c) => V2_DIRECT_API_CAPABILITIES.includes(c)),
      );
    }
  };

  const toggleCapability = (cap: V2Capability, checked: boolean) => {
    setCapabilities((prev) =>
      checked
        ? prev.includes(cap)
          ? prev
          : [...prev, cap]
        : prev.filter((item) => item !== cap),
    );
  };

  const handleCreateSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setDialogError(null);
    try {
      await createMutation.mutateAsync({
        profileKey,
        kind,
        displayName,
        ...(kind === "direct_llm_api"
          ? { chatModelConfigId }
          : isPersonalAcp
            ? { runtimeNodeId }
            : runtimeNodeId
              ? { runtimeNodeId }
              : { managedPoolKey: managedPoolKey.trim() }),
        model,
        strengthTags: strengthTagsInput
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        capabilities,
        dataBoundary,
        billingKind,
        ...(dataBoundary === "local_only"
          ? { endpointPolicy: { localOnly: localOnlyPolicy } }
          : {}),
      });
      toast.success(
        t("workspace:v2.backends.createdToast", {
          defaultValue: "Backend profile created.",
        }),
      );
      setCreateOpen(false);
    } catch (error) {
      setDialogError(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.backends.createFailed",
          "Could not create backend profile.",
          t,
        ),
      );
    }
  };

  const handleDisableSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!disableTarget) return;
    setDialogError(null);
    try {
      await disableMutation.mutateAsync({
        backendProfileId: disableTarget.id,
        reason: disableReason || undefined,
      });
      toast.success(
        t("workspace:v2.backends.disabledToast", {
          defaultValue: "Backend profile disabled.",
        }),
      );
      setDisableTarget(null);
      setDisableReason("");
    } catch (error) {
      setDialogError(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.backends.disableFailed",
          "Could not disable backend profile.",
          t,
        ),
      );
    }
  };

  const hasValidBoundaryPolicy =
    allowedDataBoundaries.includes(dataBoundary) &&
    (dataBoundary !== "local_only" || localOnlyPolicy);

  const hasValidLocator =
    hasValidBoundaryPolicy &&
    (kind === "direct_llm_api"
      ? Boolean(chatModelConfigId)
      : isPersonalAcp
        ? Boolean(runtimeNodeId) && !managedPoolKey.trim()
        : Boolean(runtimeNodeId) !== Boolean(managedPoolKey.trim()));

  return (
    <div
      data-testid="v2-backends-governance-page"
      className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8"
    >
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            {t("workspace:v2.backends.title", {
              defaultValue: "Backends & models",
            })}
          </h1>
          <p className="text-xs text-muted-foreground">
            {t("workspace:v2.backends.subtitle", {
              defaultValue:
                "Register Direct LLM API or ACP Runtime execution profiles with explicit billing ownership and data boundaries.",
            })}
          </p>
        </div>

        <Button
          type="button"
          size="sm"
          data-testid="v2-backends-create-btn"
          onClick={openCreate}
        >
          <PlusIcon aria-hidden="true" className="size-3.5" />
          {t("workspace:v2.backends.createButton", {
            defaultValue: "New backend profile",
          })}
        </Button>
      </header>

      {/* Shortcut Links to Model Settings & Runtimes */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Button
          size="xs"
          variant="outline"
          render={<Link to="/dashboard/settings/workspace/ai-models" />}
        >
          <CpuIcon aria-hidden="true" className="size-3" />
          {t("workspace:v2.backends.linkWorkspaceModels", {
            defaultValue: "Workspace AI Models",
          })}
          <ExternalLinkIcon aria-hidden="true" className="size-3" />
        </Button>
        <Button
          size="xs"
          variant="outline"
          render={<Link to="/dashboard/settings/account/ai-models" />}
        >
          <CpuIcon aria-hidden="true" className="size-3" />
          {t("workspace:v2.backends.linkPersonalModels", {
            defaultValue: "Personal AI Models",
          })}
          <ExternalLinkIcon aria-hidden="true" className="size-3" />
        </Button>
        <Button
          size="xs"
          variant="outline"
          render={
            <Link
              to="/dashboard/workspace/$workspaceId/runtimes"
              params={{ workspaceId }}
            />
          }
        >
          <ServerIcon aria-hidden="true" className="size-3" />
          {t("workspace:v2.backends.linkRuntimes", {
            defaultValue: "Runtimes",
          })}
          <ExternalLinkIcon aria-hidden="true" className="size-3" />
        </Button>
      </div>

      {backendsQuery.isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : backendsQuery.isError ? (
        <Alert variant="error" data-testid="v2-backends-list-error">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              {resolveV2ErrorMessage(
                backendsQuery.error,
                "workspace:v2.backends.loadFailed",
                "Could not load backend profiles.",
                t,
              )}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void backendsQuery.refetch()}
            >
              <RefreshCwIcon aria-hidden="true" className="size-3" />
              {t("common:error.tryAgain")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : backends.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card/40 p-6 text-xs text-muted-foreground">
          {t("workspace:v2.backends.emptyList", {
            defaultValue:
              "No backend profiles configured yet. Configure an AI model or Runtime node first, then create a backend profile here.",
          })}
        </div>
      ) : (
        <ul className="space-y-3">
          {backends.map((profile) => {
            const isDisabled = Boolean(profile.disabledAt);
            return (
              <li
                key={profile.id}
                data-testid={`v2-backend-card-${profile.profileKey}-v${profile.version}`}
                className="space-y-2.5 rounded-xl border border-border bg-card p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-foreground">
                        {profile.displayName}
                      </span>
                      <Badge variant="outline" size="sm" className="font-mono">
                        {profile.profileKey} v{profile.version}
                      </Badge>
                      <Badge variant="info" size="sm">
                        {backendKindLabel(profile.kind, t)}
                      </Badge>
                      <Badge variant="secondary" size="sm">
                        {billingKindLabel(profile.billingKind, t)}
                      </Badge>
                      <Badge variant="outline" size="sm">
                        {dataBoundaryLabel(profile.dataBoundary, t)}
                      </Badge>
                      {isDisabled ? (
                        <Badge variant="error" size="sm">
                          {t("workspace:v2.backends.disabledBadge", {
                            defaultValue: "Disabled",
                          })}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-muted-foreground">
                      <span>model: {profile.model}</span>
                      {profile.runtimeNodeId ? (
                        <span>node: {profile.runtimeNodeId}</span>
                      ) : null}
                      {profile.managedPoolKey ? (
                        <span>pool: {profile.managedPoolKey}</span>
                      ) : null}
                      <span>{formatTimestamp(profile.createdAt)}</span>
                    </div>
                  </div>

                  {!isDisabled ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid={`v2-backend-disable-${profile.id}`}
                      onClick={() => {
                        setDialogError(null);
                        setDisableReason("");
                        setDisableTarget(profile);
                      }}
                    >
                      <BanIcon aria-hidden="true" className="size-3" />
                      {t("workspace:v2.backends.disableButton", {
                        defaultValue: "Disable",
                      })}
                    </Button>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {profile.capabilities.map((cap) => (
                    <Badge key={cap} variant="outline" size="sm">
                      {capabilityLabel(cap, t)}
                    </Badge>
                  ))}
                </div>

                {profile.strengthTags.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-muted-foreground">
                      {t("workspace:v2.backends.strengthTagsHint", {
                        defaultValue: "Strength tags (ranking hint only):",
                      })}
                    </span>
                    {profile.strengthTags.map((tag) => (
                      <Badge key={tag} variant="secondary" size="sm">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                ) : null}

                {profile.disabledReason ? (
                  <p className="text-xs text-destructive-foreground">
                    {profile.disabledReason}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {/* Create Backend Profile Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent
          className="max-w-lg"
          data-testid="v2-backend-create-dialog"
        >
          <DialogHeader>
            <DialogTitle className="text-base">
              {t("workspace:v2.backends.createButton", {
                defaultValue: "New backend profile",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("workspace:v2.backends.createDescription", {
                defaultValue:
                  "Bind an existing model config or Runtime node to a versioned execution profile.",
              })}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateSubmit}>
            <DialogPanel className="space-y-3">
              {dialogError ? (
                <Alert variant="error">
                  <AlertDescription className="text-xs">
                    {dialogError}
                  </AlertDescription>
                </Alert>
              ) : null}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor={profileKeyId} className="text-xs">
                    {t("workspace:v2.backends.profileKeyLabel", {
                      defaultValue: "Profile key",
                    })}
                  </Label>
                  <Input
                    id={profileKeyId}
                    required
                    value={profileKey}
                    onChange={(e) => setProfileKey(e.target.value)}
                    placeholder="team_prd_llm"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={displayNameId} className="text-xs">
                    {t("workspace:v2.backends.displayNameLabel", {
                      defaultValue: "Display name",
                    })}
                  </Label>
                  <Input
                    id={displayNameId}
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Team PRD Writer"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("workspace:v2.backends.kindLabel", {
                      defaultValue: "Backend kind",
                    })}
                  </Label>
                  <Select
                    value={kind}
                    onValueChange={(v) =>
                      handleKindChange((v as V2BackendKind) ?? "direct_llm_api")
                    }
                  >
                    <SelectTrigger size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {V2_BACKEND_KINDS.map((k) => (
                        <SelectItem key={k} value={k}>
                          {backendKindLabel(k, t)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("workspace:v2.backends.billingLabel", {
                      defaultValue: "Billing",
                    })}
                  </Label>
                  <Select
                    value={billingKind}
                    onValueChange={(v) => {
                      const nextBilling = (v as V2BillingKind) ?? "workspace";
                      setBillingKind(nextBilling);
                      setChatModelConfigId("");
                      setRuntimeNodeId("");
                      setManagedPoolKey("");
                      setModel("");
                      syncBoundaryFor(kind, nextBilling);
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      data-testid="v2-backend-billing-select"
                    >
                      <SelectValue>
                        {billingKindLabel(billingKind, t)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {V2_BILLING_KINDS.map((b) => (
                        <SelectItem key={b} value={b}>
                          {billingKindLabel(b, t)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("workspace:v2.backends.boundaryLabel", {
                      defaultValue: "Data boundary",
                    })}
                  </Label>
                  <Select
                    value={dataBoundary}
                    onValueChange={(v) => {
                      const nextBoundary =
                        (v as V2DataBoundary) ?? "org_approved_cloud";
                      setDataBoundary(nextBoundary);
                      if (nextBoundary !== "local_only") {
                        setLocalOnlyPolicy(false);
                      }
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      data-testid="v2-backend-boundary-select"
                    >
                      <SelectValue>
                        {dataBoundaryLabel(dataBoundary, t)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {allowedDataBoundaries.map((db) => (
                        <SelectItem key={db} value={db}>
                          {dataBoundaryLabel(db, t)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {kind === "direct_llm_api" ? (
                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("workspace:v2.backends.modelConfigLabel", {
                      defaultValue: "AI model config",
                    })}
                  </Label>
                  <Select
                    value={chatModelConfigId}
                    onValueChange={(v) => {
                      const next = v ?? "";
                      setChatModelConfigId(next);
                      const chosen = matchingModelConfigs.find(
                        (c) => c.configId === next,
                      );
                      if (chosen) setModel(chosen.model);
                    }}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue
                        placeholder={t(
                          "workspace:v2.backends.modelConfigPlaceholder",
                          { defaultValue: "Select configured model" },
                        )}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {matchingModelConfigs.map((cfg) => (
                        <SelectItem key={cfg.configId} value={cfg.configId}>
                          {cfg.model} ({cfg.provider})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : isPersonalAcp ? (
                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("workspace:v2.backends.personalRuntimeNodeLabel", {
                      defaultValue: "Personal runtime node",
                    })}
                  </Label>
                  <Select
                    value={runtimeNodeId}
                    onValueChange={(v) => {
                      setRuntimeNodeId(v ?? "");
                      setManagedPoolKey("");
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      data-testid="v2-backend-runtime-select"
                    >
                      <SelectValue
                        placeholder={t(
                          "workspace:v2.backends.personalRuntimePlaceholder",
                          { defaultValue: "Select one of your personal nodes" },
                        )}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {matchingRuntimes.map((node) => (
                        <SelectItem key={node.nodeId} value={node.nodeId}>
                          {node.name} ({node.status})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-[11px] text-muted-foreground">
                    {t("workspace:v2.backends.personalManagedPoolDisabled", {
                      defaultValue:
                        "Personal ACP profiles must bind directly to one of your own personal Runtime nodes; managed pools are only available for workspace-billed profiles.",
                    })}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">
                      {t("workspace:v2.backends.runtimeNodeLabel", {
                        defaultValue: "Runtime node",
                      })}
                    </Label>
                    <Select
                      value={runtimeNodeId || "none"}
                      onValueChange={(v) => {
                        const next = v === "none" ? "" : (v ?? "");
                        setRuntimeNodeId(next);
                        if (next) setManagedPoolKey("");
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        data-testid="v2-backend-runtime-select"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">
                          {t("workspace:v2.backends.useManagedPool", {
                            defaultValue: "None (use managed pool)",
                          })}
                        </SelectItem>
                        {matchingRuntimes.map((node) => (
                          <SelectItem key={node.nodeId} value={node.nodeId}>
                            {node.name} ({node.status})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={poolKeyId} className="text-xs">
                      {t("workspace:v2.backends.managedPoolLabel", {
                        defaultValue: "Managed pool key",
                      })}
                    </Label>
                    <Input
                      id={poolKeyId}
                      data-testid="v2-backend-managed-pool-input"
                      disabled={Boolean(runtimeNodeId)}
                      value={managedPoolKey}
                      onChange={(e) => setManagedPoolKey(e.target.value)}
                      placeholder="default_pool"
                    />
                  </div>
                </div>
              )}

              <div className="space-y-1">
                <Label htmlFor={modelId} className="text-xs">
                  {t("workspace:v2.backends.modelLabel", {
                    defaultValue: "Model identifier",
                  })}
                </Label>
                <Input
                  id={modelId}
                  required
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="claude-sonnet-4"
                />
              </div>

              {dataBoundary === "local_only" ? (
                <div className="space-y-1.5 rounded-lg border border-border bg-muted/25 p-2.5">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id={localOnlyId}
                      data-testid="v2-backend-local-only-checkbox"
                      checked={localOnlyPolicy}
                      onCheckedChange={(checked) =>
                        setLocalOnlyPolicy(checked === true)
                      }
                    />
                    <Label
                      htmlFor={localOnlyId}
                      className="cursor-pointer text-xs font-normal"
                    >
                      {t("workspace:v2.backends.localOnlyConfirm", {
                        defaultValue:
                          "Enforce local-only private IP endpoint policy",
                      })}
                    </Label>
                  </div>
                  <p className="ps-6 text-[11px] text-muted-foreground">
                    {t("workspace:v2.backends.localOnlyEnvHint", {
                      defaultValue:
                        "Required for local-only Direct API profiles. Ensure the endpoint is allowlisted in server env ENOIA_LOCAL_ONLY_MODEL_ENDPOINTS.",
                    })}
                  </p>
                </div>
              ) : null}

              <fieldset className="space-y-1.5">
                <legend className="text-xs font-medium">
                  {t("workspace:v2.backends.capabilitiesLabel", {
                    defaultValue: "Verified capabilities",
                  })}
                </legend>
                <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-border p-2.5">
                  {allowedCapabilities.map((cap) => (
                    <div key={cap} className="flex items-center gap-2 text-xs">
                      <Checkbox
                        id={`backend-cap-${cap}`}
                        checked={capabilities.includes(cap)}
                        onCheckedChange={(checked) =>
                          toggleCapability(cap, checked === true)
                        }
                      />
                      <Label
                        htmlFor={`backend-cap-${cap}`}
                        className="cursor-pointer text-xs font-normal"
                      >
                        {capabilityLabel(cap, t)}
                      </Label>
                    </div>
                  ))}
                </div>
              </fieldset>

              <div className="space-y-1">
                <Label htmlFor={tagsId} className="text-xs">
                  {t("workspace:v2.backends.strengthTagsLabel", {
                    defaultValue:
                      "Strength tags (comma-separated, ranking hint only)",
                  })}
                </Label>
                <Input
                  id={tagsId}
                  value={strengthTagsInput}
                  onChange={(e) => setStrengthTagsInput(e.target.value)}
                  placeholder="prd, long_context"
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCreateOpen(false)}
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                size="sm"
                loading={createMutation.isPending}
                disabled={
                  !profileKey.trim() ||
                  !displayName.trim() ||
                  !model.trim() ||
                  !hasValidLocator
                }
              >
                {t("workspace:v2.backends.createSubmit", {
                  defaultValue: "Create profile",
                })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Disable Backend Dialog */}
      <Dialog
        open={Boolean(disableTarget)}
        onOpenChange={(next) => !next && setDisableTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">
              {t("workspace:v2.backends.disableTitle", {
                name: disableTarget?.displayName ?? "",
                defaultValue: `Disable ${disableTarget?.displayName ?? ""}`,
              })}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleDisableSubmit}>
            <DialogPanel className="space-y-3">
              {dialogError ? (
                <Alert variant="error">
                  <AlertDescription className="text-xs">
                    {dialogError}
                  </AlertDescription>
                </Alert>
              ) : null}
              <div className="space-y-1">
                <Label htmlFor={disableReasonId} className="text-xs">
                  {t("workspace:v2.backends.disableReasonLabel", {
                    defaultValue: "Reason (optional)",
                  })}
                </Label>
                <Textarea
                  id={disableReasonId}
                  rows={3}
                  value={disableReason}
                  onChange={(e) => setDisableReason(e.target.value)}
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDisableTarget(null)}
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                size="sm"
                variant="destructive"
                loading={disableMutation.isPending}
              >
                {t("workspace:v2.backends.disableButton", {
                  defaultValue: "Disable",
                })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
