import { handleUnauthorized } from "@/lib/http-error";
import { MODEL_DETAIL_CODES, type ModelDetailCode } from "@/types/chat";

const MODEL_DETAIL_CODE_SET = new Set<string>(MODEL_DETAIL_CODES);

export function sanitizeHttpStatus(value: unknown): number | undefined {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 100 &&
    value <= 599
  ) {
    return value;
  }
  return undefined;
}

export function parseModelDetailCode(
  value: unknown,
): ModelDetailCode | undefined {
  return typeof value === "string" && MODEL_DETAIL_CODE_SET.has(value)
    ? (value as ModelDetailCode)
    : undefined;
}

export class ChatApiError extends Error {
  status: number;
  code?: string;
  reasonCode?: string;
  httpStatus?: number;
  detailCode?: ModelDetailCode;
  gate?: string;
  blockingTaskIds?: string[];

  constructor(
    status: number,
    message: string,
    options?: {
      code?: string;
      reasonCode?: string;
      httpStatus?: number;
      detailCode?: ModelDetailCode;
      gate?: string;
      blockingTaskIds?: string[];
    },
  ) {
    super(message);
    this.name = "ChatApiError";
    this.status = status;
    this.code = options?.code;
    this.reasonCode = options?.reasonCode;
    this.httpStatus = sanitizeHttpStatus(options?.httpStatus);
    this.detailCode = parseModelDetailCode(options?.detailCode);
    this.gate = options?.gate;
    this.blockingTaskIds = options?.blockingTaskIds;
  }

  static async fromResponse(response: Response): Promise<ChatApiError> {
    const rawText = await response.text().catch(() => "");
    let code: string | undefined;
    let reasonCode: string | undefined;
    let httpStatus: number | undefined;
    let detailCode: ModelDetailCode | undefined;
    let gate: string | undefined;
    let blockingTaskIds: string[] | undefined;
    let message = rawText.trim() || `Request failed (${response.status})`;

    if (rawText) {
      try {
        const parsed: unknown = JSON.parse(rawText);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const body = parsed as Record<string, unknown>;
          if (typeof body.code === "string") code = body.code;
          if (typeof body.reasonCode === "string") reasonCode = body.reasonCode;
          httpStatus = sanitizeHttpStatus(body.httpStatus);
          detailCode = parseModelDetailCode(body.detailCode);
          if (typeof body.gate === "string") gate = body.gate;
          if (typeof body.message === "string" && body.message.trim()) {
            message = body.message;
          } else if (typeof body.error === "string" && body.error.trim()) {
            message = body.error;
          }
          if (
            Array.isArray(body.blockingTaskIds) &&
            body.blockingTaskIds.every((item) => typeof item === "string")
          ) {
            blockingTaskIds = body.blockingTaskIds;
          }
        }
      } catch {
        // Keep plain text fallback
      }
    }

    return new ChatApiError(response.status, message, {
      code,
      reasonCode,
      httpStatus,
      detailCode,
      gate,
      blockingTaskIds,
    });
  }
}

export async function chatFetchJson<T>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  const response = await fetch(url, {
    ...init,
    credentials: "include",
    headers,
  });

  if (!response.ok) {
    const error = await ChatApiError.fromResponse(response);
    if (
      error.status === 401 &&
      (!error.code || error.code === "UNAUTHORIZED")
    ) {
      handleUnauthorized();
    }
    throw error;
  }

  return (await response.json()) as T;
}
