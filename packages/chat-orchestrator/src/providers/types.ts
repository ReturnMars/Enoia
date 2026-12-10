import type { ModelProvider } from "../model-resolver.ts";
import type { ToolDefinition } from "../tools.ts";

export type HttpFetch = (
  url: string,
  init: RequestInit & { signal: AbortSignal },
) => Promise<Pick<Response, "ok" | "status" | "body">>;

export interface ProviderModel {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}

export interface ProviderToolCall {
  readonly id: string;
  readonly name: string;
  readonly argumentsJson: string;
}

export type ChatHistoryMessage = {
  readonly role: "user" | "assistant";
  readonly content: string;
};

export type ProviderMessage =
  | { readonly role: "user"; readonly content: string }
  | {
      readonly role: "assistant";
      readonly content: string;
      readonly toolCalls?: readonly ProviderToolCall[];
    }
  | {
      readonly role: "tool";
      readonly toolCallId: string;
      readonly content: string;
    };

export interface ProviderRequestOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface ProviderStreamRequest extends ProviderRequestOptions {
  readonly requestUsage?: boolean;
  readonly onFinishReason?: (reason: string | undefined) => void;
  readonly idleTimeoutMs?: number;
  readonly model: ProviderModel;
  readonly systemPrompt: string;
  readonly messages: readonly ProviderMessage[];
  readonly tools: readonly ToolDefinition[];
  readonly maxOutputTokens?: number;
}

export type ProviderStreamEvent =
  | { readonly type: "delta"; readonly text: string }
  | { readonly type: "tool_call"; readonly call: ProviderToolCall }
  | { readonly type: "usage"; inputTokens?: number; outputTokens?: number }
  | { readonly type: "output_truncated" };

export interface ModelAdapter {
  readonly provider: ModelProvider;
  testConnection(
    model: ProviderModel,
    options?: ProviderRequestOptions,
  ): Promise<void>;
  stream(request: ProviderStreamRequest): AsyncIterable<ProviderStreamEvent>;
}
