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
  MODEL_OUTPUT_TRUNCATED:
    "Model output exceeded its limit. Split large requests or proposals into smaller batches and try again.",
  MODEL_AUTH_FAILED:
    "The model provider rejected the credential or its permissions.",
  MODEL_RATE_LIMITED: "The model provider rate limit or quota was exceeded.",
  MODEL_PROVIDER_ERROR: "The model provider request failed.",
  MODEL_TIMEOUT: "The model provider request timed out.",
  MODEL_DESTINATION_FORBIDDEN: "The model destination or redirect is not allowed.",
  PERSONAL_MODEL_ERROR: "The personal model failed. No team model was used.",
  TOOL_INPUT_INVALID:
    "The model requested an unknown tool or supplied invalid tool arguments.",
  TOOL_LOOP_LIMIT: "The chat turn reached its tool iteration limit.",
} as const;

export type ChatErrorCode = keyof typeof messages;

export const modelDetailCodes = [
  "upstream_http_error",
  "malformed_sse",
  "tool_call_truncated",
  "network_error",
] as const;
export type ModelDetailCode = (typeof modelDetailCodes)[number];

export interface ModelErrorMetadata {
  readonly httpStatus?: number;
  readonly detailCode?: ModelDetailCode;
}

export class ChatError extends Error {
  readonly code: ChatErrorCode;
  readonly httpStatus?: number;
  readonly detailCode?: ModelDetailCode;

  constructor(code: ChatErrorCode, metadata?: ModelErrorMetadata) {
    super(messages[code]);
    this.name = new.target.name;
    this.code = code;
    const { httpStatus, detailCode } = metadata ?? {};
    if (
      httpStatus !== undefined && Number.isInteger(httpStatus) &&
      httpStatus >= 100 && httpStatus <= 599
    )
      this.httpStatus = httpStatus;
    if (detailCode !== undefined && modelDetailCodes.includes(detailCode))
      this.detailCode = detailCode;
  }
}

export class ModelNotConfiguredError extends ChatError {
  constructor() {
    super("MODEL_NOT_CONFIGURED");
  }
}

export class PersonalModelError extends ChatError {
  readonly reasonCode: ChatErrorCode;

  constructor(reasonCode: ChatErrorCode, metadata?: ModelErrorMetadata) {
    super("PERSONAL_MODEL_ERROR", metadata);
    this.reasonCode = reasonCode;
    this.message = personalModelMessage(reasonCode);
  }
}

export class ModelProviderError extends ChatError {
  constructor(httpStatus?: number, detailCode?: ModelDetailCode) {
    super("MODEL_PROVIDER_ERROR", {
      ...(httpStatus === undefined ? {} : { httpStatus }),
      ...(detailCode === undefined ? {} : { detailCode }),
    });
  }
}

function personalModelMessage(reasonCode: ChatErrorCode) {
  return reasonCode === "MODEL_OUTPUT_TRUNCATED" ||
    reasonCode === "MODEL_AUTH_FAILED" || reasonCode === "MODEL_RATE_LIMITED"
    ? `${messages.PERSONAL_MODEL_ERROR} ${messages[reasonCode]}`
    : messages.PERSONAL_MODEL_ERROR;
}

export function chatErrorPayload(error: ChatError) {
  const metadata = new ChatError(error.code, error);
  return {
    code: error.code,
    message: error instanceof PersonalModelError
      ? personalModelMessage(error.reasonCode)
      : metadata.message,
    ...(error instanceof PersonalModelError ? { reasonCode: error.reasonCode } : {}),
    ...(metadata.httpStatus === undefined ? {} : { httpStatus: metadata.httpStatus }),
    ...(metadata.detailCode === undefined ? {} : { detailCode: metadata.detailCode }),
  };
}

export const MAX_MODEL_RESPONSE_BYTES = 4 * 1024 * 1024;
export const MAX_ASSISTANT_OUTPUT_BYTES = 128 * 1024;

export function countAssistantOutputBytes(bytes: number, text: string): number {
  const total = bytes + Buffer.byteLength(text);
  if (total > MAX_ASSISTANT_OUTPUT_BYTES)
    throw new ChatError("MODEL_OUTPUT_TRUNCATED");
  return total;
}

export function checkChatAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ChatError("CHAT_ABORTED");
}
