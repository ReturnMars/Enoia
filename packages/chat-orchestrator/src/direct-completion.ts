import { ChatError, countAssistantOutputBytes } from "./errors.ts";
import type { ModelAdapter, ProviderStreamRequest } from "./providers/types.ts";

/** One fresh, tool-free request. Incomplete finish signals cannot qualify a delivery. */
export async function executeDirectModelCompletion(
  adapter: ModelAdapter,
  request: Omit<ProviderStreamRequest, "tools" | "onFinishReason">,
) {
  let text = "",
    bytes = 0,
    finishReason: string | undefined,
    outputTruncated = false;
  const usage: { inputTokens?: number; outputTokens?: number } = {};
  for await (const event of adapter.stream({
    ...request,
    tools: [],
    requestUsage: true,
    onFinishReason: (reason) => {
      finishReason = reason;
    },
  })) {
    switch (event.type) {
      case "delta":
        bytes = countAssistantOutputBytes(bytes, event.text);
        text += event.text;
        break;
      case "usage": {
        if (event.inputTokens !== undefined)
          usage.inputTokens = event.inputTokens;
        if (event.outputTokens !== undefined)
          usage.outputTokens = event.outputTokens;
        break;
      }
      case "output_truncated":
        outputTruncated = true;
        break;
      case "tool_call":
        throw new ChatError("TOOL_INPUT_INVALID");
    }
  }
  return {
    text,
    outputTruncated:
      outputTruncated ||
      !["stop", "end_turn", "stop_sequence"].includes(finishReason ?? ""),
    usage,
    finishReason,
  };
}
