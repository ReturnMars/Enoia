import { createId } from "@paralleldrive/cuid2";
import {
  AnthropicAdapter,
  decryptApiKey,
  encryptApiKey,
  OpenAICompatibleAdapter,
  resolveChatModel,
  type ModelConfigStore,
  type ResolvedModel,
} from "./chat-core";
import { and, eq, isNull, ne, or } from "drizzle-orm";
import { z } from "zod";
import db from "../database";
import {
  chatModelConfigsTable as configs,
  type ChatModelConfig,
} from "../database/enoia-schema";
import { workspaceTable as workspaces } from "../database/schema";
import { isWorkspaceManager } from "./access";
import {
  assertChatWorkspace,
  ChatRouteError,
  forbidden,
  notFound,
  type ChatActor,
  type ChatReader,
} from "./chat-access";
import {
  createGuardedModelFetch,
  ModelDestinationError,
  validateModelBaseUrl,
} from "./chat-outbound";
import type { EnoiaTransaction } from "./guards";

export const sceneInput = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\u0000]+$/);
const configFields = z.strictObject({
  scene: sceneInput,
  provider: z.enum(["openai_compatible", "anthropic"]),
  baseUrl: z
    .string()
    .min(1)
    .max(2048)
    .regex(/^[^\u0000]+$/),
  model: z
    .string()
    .trim()
    .min(1)
    .max(250)
    .regex(/^[^\u0000]+$/),
  enabled: z.boolean(),
  apiKey: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[\x21-\x7e]+$/),
});
export const newConfig = configFields.extend({
  scope: z.enum(["team", "personal"]),
  scene: sceneInput.default("default"),
  enabled: z.boolean().default(true),
});
export const patchConfig = configFields
  .partial()
  .refine((value) => Object.keys(value).length > 0);

export function configSummary({
  id,
  workspaceId,
  ownerUserId,
  scene,
  provider,
  baseUrl,
  model,
  enabled,
  keyMask,
  createdAt,
  updatedAt,
}: ChatModelConfig) {
  return {
    configId: id,
    workspaceId,
    ownerUserId,
    scope: ownerUserId === null ? ("team" as const) : ("personal" as const),
    scene,
    provider,
    baseUrl,
    model,
    enabled,
    keyMask,
    createdAt,
    updatedAt,
  };
}

function inScope(workspaceId: string, ownerUserId: string | null) {
  return and(
    eq(configs.workspaceId, workspaceId),
    ownerUserId === null
      ? isNull(configs.ownerUserId)
      : eq(configs.ownerUserId, ownerUserId),
  );
}

export async function listConfigs(actor: ChatActor, scene: string) {
  const rows = await db
    .select()
    .from(configs)
    .where(
      and(
        eq(configs.workspaceId, actor.workspaceId),
        or(isNull(configs.ownerUserId), eq(configs.ownerUserId, actor.userId)),
      ),
    )
    .orderBy(configs.scene, configs.createdAt, configs.id);
  const enabled = rows.filter((row) => row.enabled && row.scene === scene);
  const effective =
    enabled.find((row) => row.ownerUserId !== null) ?? enabled[0];
  return {
    configs: rows.map(configSummary),
    effective: effective
      ? {
          configId: effective.id,
          source:
            effective.ownerUserId === null
              ? ("team" as const)
              : ("personal" as const),
          scene,
          provider: effective.provider,
          model: effective.model,
        }
      : null,
  };
}

export async function getConfig(
  actor: ChatActor,
  configId: string,
  database: ChatReader = db,
) {
  const [row] = await database
    .select()
    .from(configs)
    .where(
      and(eq(configs.workspaceId, actor.workspaceId), eq(configs.id, configId)),
    );
  if (!row) throw notFound();
  if (row.ownerUserId !== null && row.ownerUserId !== actor.userId)
    throw forbidden();
  return row;
}

async function assertConfigWrite(
  actor: ChatActor,
  ownerUserId: string | null,
  database: ChatReader = db,
) {
  const { role } = await assertChatWorkspace(actor, database);
  if (ownerUserId === null && !isWorkspaceManager(role)) throw forbidden();
}

async function lockConfigWrites(tx: EnoiaTransaction, actor: ChatActor) {
  await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, actor.workspaceId))
    .for("no key update");
}

async function disableOthers(
  tx: EnoiaTransaction,
  workspaceId: string,
  ownerUserId: string | null,
  scene: string,
  id: string,
) {
  await tx
    .update(configs)
    .set({ enabled: false })
    .where(
      and(
        inScope(workspaceId, ownerUserId),
        eq(configs.scene, scene),
        eq(configs.enabled, true),
        ne(configs.id, id),
      ),
    );
}

export async function createConfig(
  actor: ChatActor,
  input: z.output<typeof newConfig>,
  masterKey: Uint8Array,
) {
  const { scope, apiKey, ...fields } = input;
  const ownerUserId = scope === "team" ? null : actor.userId;
  await assertConfigWrite(actor, ownerUserId);
  await validateModelBaseUrl(fields.baseUrl);
  const id = createId();
  const encrypted = encryptApiKey({
    masterKey,
    workspaceId: actor.workspaceId,
    ownerUserId,
    recordId: id,
    plaintextApiKey: apiKey,
  });
  return db.transaction(async (tx) => {
    await lockConfigWrites(tx, actor);
    await assertConfigWrite(actor, ownerUserId, tx);
    if (fields.enabled)
      await disableOthers(tx, actor.workspaceId, ownerUserId, fields.scene, id);
    const [row] = await tx
      .insert(configs)
      .values({
        id,
        workspaceId: actor.workspaceId,
        ownerUserId,
        ...fields,
        ...encrypted,
      })
      .returning();
    return configSummary(row!);
  });
}

function normalizedBaseUrl(baseUrl: string) {
  return URL.parse(baseUrl)?.href.replace(/\/+$/, "") ?? baseUrl;
}

function requireReplacementKey(
  row: ChatModelConfig,
  { apiKey, baseUrl, provider }: z.output<typeof patchConfig>,
) {
  if (
    apiKey === undefined &&
    ((provider !== undefined && provider !== row.provider) ||
      (baseUrl !== undefined &&
        normalizedBaseUrl(baseUrl) !== normalizedBaseUrl(row.baseUrl)))
  ) {
    throw new ChatRouteError(
      400,
      "BAD_REQUEST",
      "API key must be provided when changing provider or baseUrl",
    );
  }
}

export async function updateConfig(
  actor: ChatActor,
  id: string,
  input: z.output<typeof patchConfig>,
  masterKey: Uint8Array,
) {
  const current = await getConfig(actor, id);
  await assertConfigWrite(actor, current.ownerUserId);
  requireReplacementKey(current, input);
  const { apiKey, ...fields } = input;
  if (fields.baseUrl !== undefined) await validateModelBaseUrl(fields.baseUrl);
  return db.transaction(async (tx) => {
    await lockConfigWrites(tx, actor);
    const row = await getConfig(actor, id, tx);
    await assertConfigWrite(actor, row.ownerUserId, tx);
    requireReplacementKey(row, input);
    if (fields.enabled ?? row.enabled)
      await disableOthers(
        tx,
        actor.workspaceId,
        row.ownerUserId,
        fields.scene ?? row.scene,
        id,
      );
    const encrypted =
      apiKey === undefined
        ? {}
        : encryptApiKey({
            masterKey,
            workspaceId: actor.workspaceId,
            ownerUserId: row.ownerUserId,
            recordId: id,
            plaintextApiKey: apiKey,
          });
    const [saved] = await tx
      .update(configs)
      .set({ ...fields, ...encrypted })
      .where(eq(configs.id, id))
      .returning();
    return configSummary(saved!);
  });
}

export async function deleteConfig(actor: ChatActor, id: string) {
  await db.transaction(async (tx) => {
    await lockConfigWrites(tx, actor);
    const row = await getConfig(actor, id, tx);
    await assertConfigWrite(actor, row.ownerUserId, tx);
    await tx.delete(configs).where(eq(configs.id, id));
  });
}

function decrypt(row: ChatModelConfig, masterKey: Uint8Array) {
  const { keyId, nonce, tag, ciphertext, workspaceId, ownerUserId, id } = row;
  return decryptApiKey({
    keyId,
    nonce,
    tag,
    ciphertext,
    workspaceId,
    ownerUserId,
    recordId: id,
    masterKey,
  });
}

export function modelAdapters(dispatch?: Parameters<typeof createGuardedModelFetch>[1]) {
  let forbidden = false;
  const fetch = createGuardedModelFetch(() => {
    forbidden = true;
  }, dispatch);
  return {
    destinationForbidden: () => forbidden,
    adapters: {
      openai_compatible: new OpenAICompatibleAdapter(fetch),
      anthropic: new AnthropicAdapter(fetch),
    },
  };
}

export async function testConfig(
  actor: ChatActor,
  id: string,
  masterKey: Uint8Array,
  signal: AbortSignal,
) {
  const row = await getConfig(actor, id);
  await assertConfigWrite(actor, row.ownerUserId);
  const { adapters, destinationForbidden } = modelAdapters();
  const apiKey = decrypt(row, masterKey);
  const begin = performance.now();
  const { baseUrl, model, provider } = row;
  try {
    await adapters[provider].testConnection(
      { baseUrl, model, apiKey },
      { signal },
    );
  } catch (error) {
    if (destinationForbidden()) throw new ModelDestinationError();
    throw error;
  }
  return {
    ok: true as const,
    latencyMs: Math.round(performance.now() - begin),
    provider,
    model,
  };
}

export async function turnModels(
  actor: ChatActor,
  scene: string,
  masterKey: Uint8Array,
  database: ChatReader,
) {
  let selected: ChatModelConfig | undefined;
  async function find(owner: string | null) {
    const [row] = await database
      .select()
      .from(configs)
      .where(
        and(
          inScope(actor.workspaceId, owner),
          eq(configs.scene, scene),
          eq(configs.enabled, true),
        ),
      );
    if (!row) return null;
    selected = row;
    return {
      configId: row.id,
      provider: row.provider,
      model: row.model,
      baseUrl: row.baseUrl,
    };
  }
  const modelStore: ModelConfigStore = {
    findEnabledPersonal: () => find(actor.userId),
    findEnabledTeam: () => find(null),
  };
  const chosen = await resolveChatModel(modelStore, { ...actor, scene });
  return {
    chosen,
    modelStore: {
      findEnabledPersonal: async () =>
        chosen.source === "personal" ? chosen : null,
      findEnabledTeam: async () => (chosen.source === "team" ? chosen : null),
    } satisfies ModelConfigStore,
    getApiKey: (model: ResolvedModel) => {
      if (selected?.id !== model.configId) throw notFound();
      return decrypt(selected, masterKey);
    },
  };
}

/** Exact profile selection for a workflow. No scene lookup or billing fallback. */
export async function exactDeliveryModel(actor: ChatActor, profile: {chatModelConfigId:string|null;ownerUserId:string|null;model:string}, tx:EnoiaTransaction) {
  await assertChatWorkspace(actor,tx);
  if (!profile.chatModelConfigId) throw notFound();
  const row = await getConfig(actor,profile.chatModelConfigId,tx);
  if (!row.enabled || row.ownerUserId!==profile.ownerUserId || row.model!==profile.model) throw forbidden();
  const {loadChatMasterKey} = await import('./chat-access');
  return { provider:row.provider, model:{model:row.model,baseUrl:row.baseUrl,apiKey:decrypt(row,loadChatMasterKey())} };
}
