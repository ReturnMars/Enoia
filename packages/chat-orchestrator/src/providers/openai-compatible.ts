import { ModelProviderError } from "../errors.ts";
import {
  HttpModelAdapter,
  ToolCalls,
  isRecord,
  parseRecord,
  readSse,
  requireRecord,
  streamIndex,
  streamText,
} from "./http.ts";
import type {
  ProviderMessage,
  ProviderStreamEvent,
  ProviderStreamRequest,
} from "./types.ts";

function encodeMessage(message: ProviderMessage): object {
  if (message.role === "tool") {
    return {
      role: "tool",
      tool_call_id: message.toolCallId,
      content: message.content,
    };
  }
  if (message.role === "assistant" && message.toolCalls?.length) {
    return {
      role: "assistant",
      content: message.content || null,
      tool_calls: message.toolCalls.map(({ id, name, argumentsJson }) => ({
        id,
        type: "function",
        function: { name, arguments: argumentsJson },
      })),
    };
  }
  return { role: message.role, content: message.content };
}

export class OpenAICompatibleAdapter extends HttpModelAdapter {
  readonly provider = "openai_compatible";

  protected headers(apiKey: string) {
    return { authorization: `Bearer ${apiKey}` };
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
    return (
      !payload.error &&
      Array.isArray(payload.choices) &&
      payload.choices.some(
        (choice: unknown) => isRecord(choice) && isRecord(choice.message),
      )
    );
  }

  protected streamPayload(request: ProviderStreamRequest): object {
    return {
      model: request.model.model,
      max_tokens: request.maxOutputTokens ?? 2048,
      stream: true,
      messages: [
        { role: "system", content: request.systemPrompt },
        ...request.messages.map(encodeMessage),
      ],
      ...(request.tools.length
        ? {
            tools: request.tools.map(({ name, description, inputSchema }) => ({
              type: "function",
              function: { name, description, parameters: inputSchema },
            })),
          }
        : {}),
    };
  }

  protected async *parse(
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
  ): AsyncGenerator<ProviderStreamEvent> {
    const calls = new ToolCalls();
    let sawChoice = false;
    let finishReason: string | undefined;
    let done = false;
    for await (const frame of readSse(body, signal)) {
      if (frame.event === "error") throw new ModelProviderError();
      if (frame.data === "[DONE]") {
        done = true;
        break;
      }
      const chunk = parseRecord(frame.data);
      if (
        !chunk.error &&
        finishReason !== undefined &&
        chunk.choices == null &&
        isRecord(chunk.usage)
      )
        continue;
      if (
        chunk.error ||
        !Array.isArray(chunk.choices) ||
        chunk.choices.length > 1
      )
        throw new ModelProviderError();
      if (!chunk.choices.length) continue;
      sawChoice = true;
      const choice = requireRecord(chunk.choices[0]);
      const delta = choice.delta == null ? {} : requireRecord(choice.delta);
      if (finishReason !== undefined) {
        if (
          (delta.content == null || delta.content === "") &&
          (delta.tool_calls == null ||
            (Array.isArray(delta.tool_calls) && !delta.tool_calls.length))
        )
          continue;
        throw new ModelProviderError();
      }
      if (
        typeof choice.finish_reason === "string" &&
        choice.finish_reason.length > 0
      )
        finishReason = choice.finish_reason;
      if (choice.delta == null && finishReason === undefined)
        throw new ModelProviderError();
      if (delta.content != null) {
        const text = streamText(delta.content);
        if (text) yield { type: "delta", text };
      }
      if (delta.tool_calls != null) {
        if (!Array.isArray(delta.tool_calls)) throw new ModelProviderError();
        for (const partial of delta.tool_calls) {
          const call = requireRecord(partial);
          if (call.type != null && call.type !== "function")
            throw new ModelProviderError();
          const fn = call.function == null ? {} : requireRecord(call.function);
          calls.add(streamIndex(call.index), {
            ...(call.id == null ? {} : { id: streamText(call.id) }),
            ...(fn.name == null ? {} : { name: streamText(fn.name) }),
            ...(fn.arguments == null
              ? {}
              : { argumentsJson: streamText(fn.arguments) }),
          });
        }
      }
    }
    if (!sawChoice || (!done && finishReason === undefined))
      throw new ModelProviderError();
    const completedCalls = calls.complete();
    if (
      (finishReason === "tool_calls" && !completedCalls.length) ||
      (completedCalls.length &&
        finishReason !== undefined &&
        finishReason !== "tool_calls" &&
        finishReason !== "stop")
    ) {
      throw new ModelProviderError();
    }
    for (const call of completedCalls) yield { type: "tool_call", call };
  }
}
