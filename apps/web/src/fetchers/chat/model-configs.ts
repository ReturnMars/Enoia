import type {
  ModelConfig,
  ModelConfigsResponse,
  NewModelConfig,
  PatchModelConfig,
  TestModelConfigResponse,
} from "@/types/chat";
import { chatFetchJson } from "./chat-http";
import {
  getModelConfigCollectionUrl,
  getModelConfigTestUrl,
  getModelConfigsUrl,
  getModelConfigUrl,
} from "./chat-urls";

export async function getModelConfigs(
  workspaceId: string,
  scene = "default",
): Promise<ModelConfigsResponse> {
  if (!workspaceId) {
    return { configs: [], effective: null };
  }
  return chatFetchJson<ModelConfigsResponse>(
    getModelConfigsUrl(workspaceId, scene),
    { method: "GET" },
  );
}

export async function getModelConfig(
  workspaceId: string,
  configId: string,
): Promise<ModelConfig> {
  const data = await chatFetchJson<{ config: ModelConfig }>(
    getModelConfigUrl(workspaceId, configId),
    { method: "GET" },
  );
  return data.config;
}

export async function createModelConfig(
  workspaceId: string,
  payload: NewModelConfig,
): Promise<ModelConfig> {
  const data = await chatFetchJson<{ config: ModelConfig }>(
    getModelConfigCollectionUrl(workspaceId),
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return data.config;
}

export async function patchModelConfig(
  workspaceId: string,
  configId: string,
  payload: PatchModelConfig,
): Promise<ModelConfig> {
  const data = await chatFetchJson<{ config: ModelConfig }>(
    getModelConfigUrl(workspaceId, configId),
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
  return data.config;
}

export async function deleteModelConfig(
  workspaceId: string,
  configId: string,
): Promise<{ ok: true }> {
  return chatFetchJson<{ ok: true }>(getModelConfigUrl(workspaceId, configId), {
    method: "DELETE",
  });
}

export async function testModelConfig(
  workspaceId: string,
  configId: string,
  signal?: AbortSignal,
): Promise<TestModelConfigResponse> {
  return chatFetchJson<TestModelConfigResponse>(
    getModelConfigTestUrl(workspaceId, configId),
    {
      method: "POST",
      signal,
    },
  );
}
