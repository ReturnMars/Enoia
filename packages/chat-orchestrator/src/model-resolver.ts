import {
  ChatError,
  ModelNotConfiguredError,
  PersonalModelError,
} from "./errors.ts";

export type ModelProvider = "openai_compatible" | "anthropic";
export type ModelSource = "personal" | "team";

export interface ModelLookup {
  readonly workspaceId: string;
  readonly userId: string;
  readonly scene: string;
}

export interface ModelConfig {
  readonly configId: string;
  readonly provider: ModelProvider;
  readonly model: string;
  readonly baseUrl: string;
}

export interface ResolvedModel extends ModelConfig {
  readonly source: ModelSource;
}

export interface ModelConfigStore {
  findEnabledPersonal(lookup: ModelLookup): Promise<ModelConfig | null>;
  findEnabledTeam(
    lookup: Omit<ModelLookup, "userId">,
  ): Promise<ModelConfig | null>;
}

export async function resolveChatModel(
  store: ModelConfigStore,
  lookup: ModelLookup,
): Promise<ResolvedModel> {
  const personal = await store.findEnabledPersonal(lookup);
  if (personal !== null) return { ...personal, source: "personal" };
  const team = await store.findEnabledTeam({
    workspaceId: lookup.workspaceId,
    scene: lookup.scene,
  });
  if (team !== null) return { ...team, source: "team" };
  throw new ModelNotConfiguredError();
}

export async function executeWithResolvedModel<Result>(
  resolved: ResolvedModel,
  execute: (model: ResolvedModel) => Result | Promise<Result>,
): Promise<Result> {
  try {
    return await execute(resolved);
  } catch (error) {
    throw modelExecutionError(resolved, error);
  }
}

export async function* streamWithResolvedModel<Event>(
  resolved: ResolvedModel,
  execute: (model: ResolvedModel) => AsyncIterable<Event>,
): AsyncGenerator<Event> {
  try {
    yield* execute(resolved);
  } catch (error) {
    throw modelExecutionError(resolved, error);
  }
}

export function modelExecutionError(
  resolved: Pick<ResolvedModel, "source">,
  error: unknown,
): ChatError {
  const failure =
    error instanceof ChatError ? error : new ChatError("MODEL_PROVIDER_ERROR");
  if (
    resolved.source === "personal" &&
    failure.code !== "CHAT_ABORTED" &&
    !(failure instanceof PersonalModelError)
  ) {
    return new PersonalModelError(failure.code, failure);
  }
  return failure;
}
