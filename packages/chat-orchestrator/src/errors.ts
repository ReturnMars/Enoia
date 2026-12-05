const messages = {
  CHAT_KEY_UNAVAILABLE: "Configure a valid chat master key.",
  CHAT_KEY_DECRYPT_FAILED:
    "The configured model credential could not be decrypted.",
  CHAT_ABORTED: "The chat request was cancelled.",
  CHAT_CONTEXT_BUDGET: "The context budget cannot fit the scope header.",
  CHAT_CONTEXT_INVALID: "The chat context provider returned invalid data.",
  CHAT_SCOPE_UNAVAILABLE:
    "The requested project or task is not visible in this workspace.",
  CHAT_TURN_FAILED: "The chat turn could not be completed.",
  MODEL_NOT_CONFIGURED: "Configure an enabled model for this chat scene.",
  MODEL_PROVIDER_ERROR: "The model provider request failed.",
  MODEL_TIMEOUT: "The model provider request timed out.",
  PERSONAL_MODEL_ERROR: "The personal model failed. No team model was used.",
  TOOL_INPUT_INVALID:
    "The model requested an unknown tool or supplied invalid tool arguments.",
  TOOL_LOOP_LIMIT: "The chat turn reached its tool iteration limit.",
} as const;

export type ChatErrorCode = keyof typeof messages;

export class ChatError extends Error {
  readonly code: ChatErrorCode;

  constructor(code: ChatErrorCode) {
    super(messages[code]);
    this.name = new.target.name;
    this.code = code;
  }
}

export class ModelNotConfiguredError extends ChatError {
  constructor() {
    super("MODEL_NOT_CONFIGURED");
  }
}

export class PersonalModelError extends ChatError {
  readonly reasonCode: ChatErrorCode;

  constructor(reasonCode: ChatErrorCode) {
    super("PERSONAL_MODEL_ERROR");
    this.reasonCode = reasonCode;
  }
}

export class ModelProviderError extends ChatError {
  readonly httpStatus: number | undefined;

  constructor(httpStatus?: number) {
    super("MODEL_PROVIDER_ERROR");
    this.httpStatus = httpStatus;
  }
}

export const MAX_MODEL_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_ASSISTANT_OUTPUT_BYTES = 128 * 1024;

export function countAssistantOutputBytes(bytes: number, text: string): number {
  const total = bytes + Buffer.byteLength(text);
  if (total > MAX_ASSISTANT_OUTPUT_BYTES) throw new ModelProviderError();
  return total;
}

export function checkChatAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ChatError("CHAT_ABORTED");
}
