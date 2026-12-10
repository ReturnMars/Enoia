import { Link } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ExternalLinkIcon,
  Link2Icon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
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
import { useSetProjectRoleBinding } from "@/hooks/mutations/v2";
import {
  useV2Backends,
  useV2Libraries,
  useV2ProjectRoleBindings,
  useV2Roles,
} from "@/hooks/queries/v2";
import { toast } from "@/lib/toast";
import type { V2Capability } from "@/types/v2";
import {
  backendKindLabel,
  billingKindLabel,
  capabilityLabel,
  dataBoundaryLabel,
  formatTimestamp,
  libraryKindLabel,
  resolveV2ErrorMessage,
} from "./v2-formatters";

type V2ProjectBindingsPageProps = {
  workspaceId: string;
  projectId: string;
};

export function V2ProjectBindingsPage({
  workspaceId,
  projectId,
}: V2ProjectBindingsPageProps) {
  const { t } = useTranslation();
  const bindingsQuery = useV2ProjectRoleBindings(workspaceId, projectId);
  const rolesQuery = useV2Roles(workspaceId);
  const backendsQuery = useV2Backends(workspaceId);
  const librariesQuery = useV2Libraries(workspaceId);
  const setBindingMutation = useSetProjectRoleBinding(workspaceId, projectId);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [roleId, setRoleId] = useState("");
  const [roleRevisionId, setRoleRevisionId] = useState("");
  const [backendProfileId, setBackendProfileId] = useState("");
  const [narrowedCaps, setNarrowedCaps] = useState<V2Capability[]>([]);
  const [mountedDocIds, setMountedDocIds] = useState<string[]>([]);
  const [instructionsOverride, setInstructionsOverride] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);

  const overrideId = useId();

  const roles = useMemo(
    () => (rolesQuery.data?.roles ?? []).filter((r) => !r.revokedAt),
    [rolesQuery.data?.roles],
  );
  const backends = useMemo(
    () => (backendsQuery.data?.backends ?? []).filter((b) => !b.disabledAt),
    [backendsQuery.data?.backends],
  );
  const mountableDocs = useMemo(
    () =>
      (librariesQuery.data?.documents ?? []).filter(
        (d) =>
          d.lifecycleState !== "archived" &&
          (d.scope === "workspace" || d.projectId === projectId),
      ),
    [librariesQuery.data?.documents, projectId],
  );

  const rolesById = useMemo(
    () => new Map((rolesQuery.data?.roles ?? []).map((r) => [r.id, r])),
    [rolesQuery.data?.roles],
  );
  const backendsById = useMemo(
    () => new Map((backendsQuery.data?.backends ?? []).map((b) => [b.id, b])),
    [backendsQuery.data?.backends],
  );
  const docsById = useMemo(
    () =>
      new Map((librariesQuery.data?.documents ?? []).map((d) => [d.id, d])),
    [librariesQuery.data?.documents],
  );

  const selectedRole = roles.find((r) => r.id === roleId) ?? null;
  const selectedBackend =
    backends.find((b) => b.id === backendProfileId) ?? null;

  const eligibleCapabilities = useMemo<V2Capability[]>(() => {
    if (!selectedRole || !selectedBackend) return [];
    return selectedRole.hardCapabilityCeiling.filter((c) =>
      selectedBackend.capabilities.includes(c),
    );
  }, [selectedRole, selectedBackend]);

  const populateFormForRole = (targetRoleId: string | undefined) => {
    const chosenRole =
      (targetRoleId ? roles.find((r) => r.id === targetRoleId) : roles[0]) ??
      null;
    const existingActive = bindingsQuery.data?.active.find(
      (b) => b.roleId === chosenRole?.id,
    );
    const chosenBackend =
      (existingActive
        ? existingActive.backendProfileId
          ? backends.find((b) => b.id === existingActive.backendProfileId)
          : null
        : backends[0]) ?? null;

    setRoleId(chosenRole?.id ?? "");
    setRoleRevisionId(
      existingActive?.roleRevisionId ?? chosenRole?.currentRevisionId ?? "",
    );
    setBackendProfileId(chosenBackend?.id ?? "");
    const intersection =
      chosenRole && chosenBackend
        ? chosenRole.hardCapabilityCeiling.filter((c) =>
            chosenBackend.capabilities.includes(c),
          )
        : [];
    setNarrowedCaps(
      existingActive
        ? existingActive.narrowedCapabilities.filter((c) =>
            intersection.includes(c),
          )
        : intersection,
    );
    // Load the target role's own mounted docs & override; always reset when unbound.
    setMountedDocIds(
      existingActive ? [...existingActive.mountedDocumentIds] : [],
    );
    setInstructionsOverride(
      existingActive?.projectInstructionsOverride ?? "",
    );
  };

  const isConfigReady =
    bindingsQuery.isSuccess && rolesQuery.isSuccess && backendsQuery.isSuccess;

  const openBindDialog = (prefillRoleId?: string) => {
    if (!isConfigReady) return;
    setDialogError(null);
    populateFormForRole(prefillRoleId);
    setDialogOpen(true);
  };

  const handleRoleChange = (nextRoleId: string) => {
    setDialogError(null);
    populateFormForRole(nextRoleId);
  };

  const handleBackendChange = (nextBackendId: string) => {
    setBackendProfileId(nextBackendId);
    const nextBackend = backends.find((b) => b.id === nextBackendId);
    if (selectedRole && nextBackend) {
      // Strictly narrow to currently checked capabilities supported by the new backend.
      // Never auto-widen capabilities when switching backend profiles.
      setNarrowedCaps((current) =>
        current.filter(
          (c) =>
            selectedRole.hardCapabilityCeiling.includes(c) &&
            nextBackend.capabilities.includes(c),
        ),
      );
    } else {
      setNarrowedCaps([]);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!isConfigReady || !roleId || !roleRevisionId || !backendProfileId) return;
    setDialogError(null);
    try {
      await setBindingMutation.mutateAsync({
        roleId,
        roleRevisionId,
        backendProfileId,
        narrowedCapabilities: narrowedCaps,
        mountedDocumentIds: mountedDocIds,
        projectInstructionsOverride: instructionsOverride.trim() || undefined,
      });
      toast.success(
        t("workspace:v2.bindings.savedToast", {
          defaultValue: "Project role binding saved.",
        }),
      );
      setDialogOpen(false);
    } catch (error) {
      setDialogError(
        resolveV2ErrorMessage(
          error,
          "workspace:v2.bindings.saveFailed",
          "Could not save project role binding.",
          t,
        ),
      );
    }
  };

  const activeBindings = bindingsQuery.data?.active ?? [];

  return (
    <div
      data-testid="v2-project-bindings-page"
      className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8"
    >
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-4">
        <div className="space-y-1">
          <h1 className="text-lg font-semibold text-foreground">
            {t("workspace:v2.bindings.title", {
              defaultValue: "Project role & library bindings",
            })}
          </h1>
          <p className="text-xs text-muted-foreground">
            {t("workspace:v2.bindings.subtitle", {
              defaultValue:
                "Bind workspace roles to backend profiles, narrow capabilities, and mount published knowledge or standard documents.",
            })}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            render={
              <Link
                to="/dashboard/workspace/$workspaceId/governance/roles"
                params={{ workspaceId }}
              />
            }
          >
            {t("workspace:v2.bindings.manageRoles", {
              defaultValue: "Roles",
            })}
            <ExternalLinkIcon aria-hidden="true" className="size-3" />
          </Button>
          <Button
            size="xs"
            variant="outline"
            render={
              <Link
                to="/dashboard/workspace/$workspaceId/governance/backends"
                params={{ workspaceId }}
              />
            }
          >
            {t("workspace:v2.bindings.manageBackends", {
              defaultValue: "Backends",
            })}
            <ExternalLinkIcon aria-hidden="true" className="size-3" />
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="v2-bindings-set-btn"
            disabled={!isConfigReady}
            onClick={() => openBindDialog()}
          >
            <PlusIcon aria-hidden="true" className="size-3.5" />
            {t("workspace:v2.bindings.configureButton", {
              defaultValue: "Configure role binding",
            })}
          </Button>
        </div>
      </header>

      {bindingsQuery.isPending ? (
        <Skeleton className="h-36 w-full" />
      ) : bindingsQuery.isError ? (
        <Alert variant="error" data-testid="v2-bindings-list-error">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              {resolveV2ErrorMessage(
                bindingsQuery.error,
                "workspace:v2.bindings.loadFailed",
                "Could not load project role bindings.",
                t,
              )}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void bindingsQuery.refetch()}
            >
              <RefreshCwIcon aria-hidden="true" className="size-3" />
              {t("common:error.tryAgain")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : activeBindings.length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-border bg-card/40 p-6">
          <p className="text-sm font-medium text-foreground">
            {t("workspace:v2.bindings.emptyTitle", {
              defaultValue: "No active role bindings for this project",
            })}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("workspace:v2.bindings.emptyDescription", {
              defaultValue:
                "Bind product_manager and reviewer roles to available backend profiles before starting a repo-less PRD delivery.",
            })}
          </p>
          <Button
            type="button"
            size="sm"
            disabled={!isConfigReady}
            onClick={() => openBindDialog()}
          >
            <Link2Icon aria-hidden="true" className="size-3.5" />
            {t("workspace:v2.bindings.configureButton", {
              defaultValue: "Configure role binding",
            })}
          </Button>
        </div>
      ) : (
        <ul className="space-y-3">
          {activeBindings.map((binding) => {
            const role = rolesById.get(binding.roleId);
            const backend = binding.backendProfileId
              ? backendsById.get(binding.backendProfileId)
              : null;
            return (
              <li
                key={binding.id}
                data-testid={`v2-binding-card-${role?.key ?? binding.roleId}`}
                className="space-y-2.5 rounded-xl border border-border bg-card p-4 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-foreground">
                        {role?.displayName ?? binding.roleId}
                      </span>
                      {role ? (
                        <Badge variant="outline" size="sm" className="font-mono">
                          {role.key}
                        </Badge>
                      ) : null}
                      <Badge variant="secondary" size="sm" className="font-mono">
                        v{binding.version}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                      {backend ? (
                        <>
                          <Badge variant="info" size="sm">
                            {backendKindLabel(backend.kind, t)}
                          </Badge>
                          <span className="font-mono text-foreground">
                            {backend.displayName} ({backend.model})
                          </span>
                          <Badge variant="outline" size="sm">
                            {dataBoundaryLabel(backend.dataBoundary, t)}
                          </Badge>
                          <Badge variant="secondary" size="sm">
                            {billingKindLabel(backend.billingKind, t)}
                          </Badge>
                        </>
                      ) : (
                        <span>
                          {t("workspace:v2.bindings.privateBackendHidden", {
                            defaultValue: "Private personal backend",
                          })}
                        </span>
                      )}
                    </div>
                  </div>

                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={!isConfigReady}
                    onClick={() => openBindDialog(binding.roleId)}
                  >
                    {t("workspace:v2.bindings.updateButton", {
                      defaultValue: "Update binding",
                    })}
                  </Button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <ShieldCheckIcon
                    aria-hidden="true"
                    className="size-3.5 text-muted-foreground"
                  />
                  <span className="text-muted-foreground">
                    {t("workspace:v2.bindings.effectiveCapsLabel", {
                      defaultValue: "Effective capabilities:",
                    })}
                  </span>
                  {binding.effectiveCapabilities.map((cap) => (
                    <Badge key={cap} variant="outline" size="sm">
                      {capabilityLabel(cap, t)}
                    </Badge>
                  ))}
                </div>

                {binding.mountedDocumentIds.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-muted-foreground">
                      {t("workspace:v2.bindings.mountedDocsLabel", {
                        defaultValue: "Mounted libraries:",
                      })}
                    </span>
                    {binding.mountedDocumentIds.map((docId) => {
                      const doc = docsById.get(docId);
                      return (
                        <Badge key={docId} variant="secondary" size="sm">
                          {doc
                            ? `${libraryKindLabel(doc.libraryKind, t)} · ${doc.title}`
                            : docId}
                        </Badge>
                      );
                    })}
                  </div>
                ) : null}

                <div className="font-mono text-[11px] text-muted-foreground">
                  {formatTimestamp(binding.createdAt)}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* Set Role Binding Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg" data-testid="v2-binding-dialog">
          <DialogHeader>
            <DialogTitle className="text-base">
              {t("workspace:v2.bindings.configureButton", {
                defaultValue: "Configure role binding",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("workspace:v2.bindings.dialogDescription", {
                defaultValue:
                  "Capabilities are strictly narrowed to the intersection of the role ceiling and backend profile.",
              })}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit}>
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
                  <Label className="text-xs">
                    {t("workspace:v2.bindings.roleLabel", {
                      defaultValue: "Role",
                    })}
                  </Label>
                  <Select
                    value={roleId}
                    onValueChange={(v) => handleRoleChange(v ?? "")}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {roles.map((r) => (
                        <SelectItem key={r.id} value={r.id}>
                          {r.displayName} ({r.key})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("workspace:v2.bindings.roleRevisionLabel", {
                      defaultValue: "Role revision",
                    })}
                  </Label>
                  <Select
                    value={roleRevisionId}
                    onValueChange={(v) => setRoleRevisionId(v ?? "")}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(selectedRole?.revisions ?? []).map((rev) => (
                        <SelectItem key={rev.id} value={rev.id}>
                          v{rev.version}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-1">
                <Label className="text-xs">
                  {t("workspace:v2.bindings.backendLabel", {
                    defaultValue: "Backend profile",
                  })}
                </Label>
                <Select
                  value={backendProfileId}
                  onValueChange={(v) => handleBackendChange(v ?? "")}
                >
                  <SelectTrigger size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {backends.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.displayName} · {b.model} (
                        {billingKindLabel(b.billingKind, t)})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <fieldset className="space-y-1.5">
                <legend className="text-xs font-medium">
                  {t("workspace:v2.bindings.narrowedCapsLabel", {
                    defaultValue: "Narrowed capabilities",
                  })}
                </legend>
                <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-border p-2.5">
                  {eligibleCapabilities.length === 0 ? (
                    <span className="col-span-2 text-xs text-muted-foreground">
                      {t("workspace:v2.bindings.noCommonCapabilities", {
                        defaultValue:
                          "No overlapping capabilities between selected role and backend.",
                      })}
                    </span>
                  ) : (
                    eligibleCapabilities.map((cap) => (
                      <div key={cap} className="flex items-center gap-2 text-xs">
                        <Checkbox
                          id={`bind-cap-${cap}`}
                          checked={narrowedCaps.includes(cap)}
                          onCheckedChange={(checked) =>
                            setNarrowedCaps((prev) =>
                              checked === true
                                ? prev.includes(cap)
                                  ? prev
                                  : [...prev, cap]
                                : prev.filter((item) => item !== cap),
                            )
                          }
                        />
                        <Label
                          htmlFor={`bind-cap-${cap}`}
                          className="cursor-pointer text-xs font-normal"
                        >
                          {capabilityLabel(cap, t)}
                        </Label>
                      </div>
                    ))
                  )}
                </div>
              </fieldset>

              {mountableDocs.length > 0 ? (
                <fieldset className="space-y-1.5">
                  <legend className="text-xs font-medium">
                    {t("workspace:v2.bindings.mountedDocsLabel", {
                      defaultValue: "Mounted library documents",
                    })}
                  </legend>
                  <div className="max-h-32 space-y-1 overflow-y-auto rounded-lg border border-border p-2">
                    {mountableDocs.map((doc) => {
                      const isPublished = doc.lifecycleState === "published";
                      const isChecked = mountedDocIds.includes(doc.id);
                      const isDisabled = !isPublished && !isChecked;
                      return (
                        <div
                          key={doc.id}
                          className="flex items-center gap-2 text-xs"
                        >
                          <Checkbox
                            id={`mount-doc-${doc.id}`}
                            data-testid={`v2-bind-doc-${doc.id}`}
                            checked={isChecked}
                            disabled={isDisabled}
                            onCheckedChange={(checked) => {
                              if (checked === true && !isPublished) return;
                              setMountedDocIds((prev) =>
                                checked === true
                                  ? prev.includes(doc.id)
                                    ? prev
                                    : [...prev, doc.id]
                                  : prev.filter((item) => item !== doc.id),
                              );
                            }}
                          />
                          <Label
                            htmlFor={`mount-doc-${doc.id}`}
                            className={`flex min-w-0 flex-1 items-center gap-1.5 truncate text-xs font-normal ${isDisabled ? "cursor-not-allowed text-muted-foreground opacity-70" : "cursor-pointer"}`}
                          >
                            <span className="truncate">
                              [{libraryKindLabel(doc.libraryKind, t)}]{" "}
                              {doc.title}
                            </span>
                            {!isPublished ? (
                              <Badge variant="warning" size="sm">
                                {t(
                                  "workspace:v2.bindings.unpublishedDraftBadge",
                                  {
                                    defaultValue:
                                      "Unpublished draft — cannot dispatch",
                                  },
                                )}
                              </Badge>
                            ) : null}
                          </Label>
                        </div>
                      );
                    })}
                  </div>
                </fieldset>
              ) : null}

              <div className="space-y-1">
                <Label htmlFor={overrideId} className="text-xs">
                  {t("workspace:v2.bindings.instructionsOverrideLabel", {
                    defaultValue: "Project instructions override (optional)",
                  })}
                </Label>
                <Textarea
                  id={overrideId}
                  rows={3}
                  value={instructionsOverride}
                  onChange={(e) => setInstructionsOverride(e.target.value)}
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDialogOpen(false)}
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                size="sm"
                data-testid="v2-bindings-save-btn"
                loading={setBindingMutation.isPending}
                disabled={
                  !isConfigReady ||
                  !roleId ||
                  !roleRevisionId ||
                  !backendProfileId
                }
              >
                {t("workspace:v2.bindings.saveButton", {
                  defaultValue: "Save binding",
                })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
