import { ModelProviderError } from "../errors.ts";
import {
  HttpModelAdapter,
  ToolCalls,
  malformedSse,
  parseRecord,
  readSse,
  requireRecord,
  streamIndex,
  streamText,
  truncatedToolCall,
  type WaitForModelInput,
} from "./http.ts";
import type {
  ProviderMessage,
  ProviderStreamEvent,
  ProviderStreamRequest,
} from "./types.ts";

type Block =
  | { type: "text"; text: string }
  | {
      type: "tool_use";
      id: string;
      name: string;
      input: Record<string, unknown>;
    }
  | { type: "tool_result"; tool_use_id: string; content: string };

function encodeMessages(messages: readonly ProviderMessage[]) {
  const encoded: { role: "user" | "assistant"; content: Block[] }[] = [];
  for (const message of messages) {
    const role = message.role === "assistant" ? "assistant" : "user";
    const blocks: Block[] = [];
    if (message.role === "tool") {
      blocks.push({
        type: "tool_result",
        tool_use_id: message.toolCallId,
        content: message.content,
      });
    } else {
      if (message.content) blocks.push({ type: "text", text: message.content });
      if (message.role === "assistant") {
        for (const call of message.toolCalls ?? []) {
          blocks.push({
            type: "tool_use",
            id: call.id,
            name: call.name,
            input: parseRecord(call.argumentsJson),
          });
        }
      }
    }
    if (!blocks.length) continue;
    const previous = encoded.at(-1);
    if (previous?.role === role) previous.content.push(...blocks);
    else encoded.push({ role, content: blocks });
  }
  while (encoded[0]?.role === "assistant") encoded.shift();
  return encoded;
}

type OpenBlock =
  | { kind: "text" | "other" }
  | { kind: "tool"; fallbackInput: string; hasDelta: boolean };

export class AnthropicAdapter extends HttpModelAdapter {
  readonly provider = "anthropic";

  protected headers(apiKey: string) {
    return { "x-api-key": apiKey, "anthropic-version": "2023-06-01" };
  }

  protected probePayload(model: string) {
    return {
      model,
      messages: [{ role: "user", content: "ping" }],
      stream: false,
      max_tokens: 1,
    };
  }

  protected validProbe(payload: Record<string, unknown>) {
    return payload.type === "message" && Array.isArray(payload.content);
  }

  protected streamPayload(request: ProviderStreamRequest): object {
    return {
      model: request.model.model,
      max_tokens: request.maxOutputTokens ?? 8192,
      stream: true,
      system: request.systemPrompt,
      messages: encodeMessages(request.messages),
      ...(request.tools.length
        ? {
            tools: request.tools.map(({ name, description, inputSchema }) => ({
              name,
              description,
              input_schema: inputSchema,
            })),
          }
        : {}),
    };
  }

  protected async *parse(
    body: ReadableStream<Uint8Array>,
    waitForInput: WaitForModelInput,
    request: ProviderStreamRequest,
  ): AsyncGenerator<ProviderStreamEvent> {
    const calls = new ToolCalls();
    const open = new Map<number, OpenBlock>();
    const seen = new Set<number>();
    let stopReason: string | undefined;
    for await (const frame of readSse(body, waitForInput)) {
      if (frame.event === "error") throw new ModelProviderError();
      const data = parseRecord(frame.data);
      switch (data.type) {
        case "error":
          throw new ModelProviderError();
        case "content_block_start": {
          const index = streamIndex(data.index);
          if (seen.has(index)) throw malformedSse();
          seen.add(index);
          const block = requireRecord(data.content_block);
          if (block.type === "text") {
            open.set(index, { kind: "text" });
            const text = streamText(block.text);
            if (text) yield { type: "delta", text };
          } else if (block.type === "tool_use") {
            const input = requireRecord(block.input);
            calls.add(index, {
              id: streamText(block.id),
              name: streamText(block.name),
            });
            open.set(index, {
              kind: "tool",
              fallbackInput: JSON.stringify(input),
              hasDelta: false,
            });
          } else {
            open.set(index, { kind: "other" });
          }
          break;
        }
        case "content_block_delta": {
          const index = streamIndex(data.index);
          const block = open.get(index);
          if (!block) throw malformedSse();
          const delta = requireRecord(data.delta);
          if (delta.type === "text_delta") {
            if (block.kind !== "text") throw malformedSse();
            const text = streamText(delta.text);
            if (text) yield { type: "delta", text };
          } else if (delta.type === "input_json_delta") {
            if (block.kind !== "tool") throw malformedSse();
            const json = streamText(delta.partial_json);
            if (json) {
              calls.add(index, { argumentsJson: json });
              block.hasDelta = true;
            }
          }
          break;
        }
        case "content_block_stop": {
          const index = streamIndex(data.index);
          const block = open.get(index);
          if (!block) throw malformedSse();
          if (block.kind === "tool" && !block.hasDelta)
            calls.add(index, { argumentsJson: block.fallbackInput });
          open.delete(index);
          break;
        }
        case "message_start": {
          const usage = data.message == null ? undefined : requireRecord(data.message).usage;
          if (usage != null && requireRecord(usage).input_tokens != null)
            yield { type: "usage", inputTokens: streamIndex(requireRecord(usage).input_tokens) };
          break;
        }
        case "message_delta": {
          if (data.usage != null && requireRecord(data.usage).output_tokens != null)
            yield { type: "usage", outputTokens: streamIndex(requireRecord(data.usage).output_tokens) };
          const delta = requireRecord(data.delta);
          if (delta.stop_reason != null)
            stopReason = streamText(delta.stop_reason);
          break;
        }
        case "message_stop": {
          request.onFinishReason?.(stopReason);
          if (stopReason === "max_tokens") {
            if (calls.size) throw truncatedToolCall();
            yield { type: "output_truncated" };
            return;
          }
          if (open.size) throw malformedSse();
          const completedCalls = calls.complete();
          if (
            stopReason !== undefined &&
            (stopReason === "tool_use") !== (completedCalls.length > 0)
          ) {
            throw malformedSse();
          }
          for (const call of completedCalls) yield { type: "tool_call", call };
          return;
        }
      }
    }
    throw malformedSse();
  }
}
