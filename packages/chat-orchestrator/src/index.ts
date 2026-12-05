export type ChatScope =
  | { readonly kind: "global" }
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "task"; readonly projectId: string; readonly taskId: string };

export interface ChatContextRequest {
  readonly workspaceId: string;
  readonly userId: string;
  readonly scope: ChatScope;
}

export interface ChatContextAssembler<ControlPlane, Runtime, Repository> {
  assemble(request: ChatContextRequest): Promise<{
    readonly controlPlane: ControlPlane;
    readonly runtime: Runtime;
    readonly repository: Repository;
  }>;
}

export type ChatProposal = Readonly<{
  proposalId: string;
  userId: string;
  expiresAt: string;
  targetVersion: string;
}> & (
  | { readonly state: "awaiting_confirmation" | "expired" | "stale" }
  | { readonly state: "executed"; readonly receiptId: string }
);

export type ModelProvider = "openai-compatible" | "anthropic";

export interface ModelLookup {
  readonly workspaceId: string;
  readonly userId: string;
  readonly scene: string;
}

export interface ResolvedModel {
  readonly configId: string;
  readonly scope: "personal" | "workspace";
  readonly provider: ModelProvider;
  readonly model: string;
}

export interface ModelConfigStore {
  findEnabledPersonal(lookup: ModelLookup): Promise<ResolvedModel | null>;
  findEnabledWorkspace(lookup: Omit<ModelLookup, "userId">): Promise<ResolvedModel | null>;
}

export async function resolveChatModel(store: ModelConfigStore, lookup: ModelLookup): Promise<ResolvedModel> {
  const personal = await store.findEnabledPersonal(lookup);
  if (personal !== null) return personal;
  const workspace = await store.findEnabledWorkspace({ workspaceId: lookup.workspaceId, scene: lookup.scene });
  if (workspace !== null) return workspace;
  throw new Error("No enabled chat model; configure a model for this scene");
}
