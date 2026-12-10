import { getApiUrl } from "@/fetchers/get-api-url";
import { handleUnauthorized, HttpError } from "@/lib/http-error";
import { parseApiErrorBody } from "@/lib/parse-api-error-body";

export class V2ApiError extends HttpError {
  constructor(
    status: number,
    message: string,
    details: { code?: string } = {},
  ) {
    super(status, message, details);
    this.name = "V2ApiError";
  }

  static override async fromResponse(
    response: Pick<Response, "status" | "text">,
  ): Promise<V2ApiError> {
    const text = await response.text().catch(() => "");
    const parsed = parseApiErrorBody(text);
    let fallbackCode: string | undefined;
    if (!parsed && text) {
      try {
        const raw = JSON.parse(text) as Record<string, unknown>;
        if (typeof raw?.code === "string") {
          fallbackCode = raw.code;
        }
      } catch {
        // ignore non-JSON body
      }
    }
    const code = parsed?.code ?? fallbackCode;
    const message =
      (parsed?.message || code || text).trim() ||
      `Request failed (${response.status})`;
    return new V2ApiError(response.status, message, { code });
  }
}

export function v2Url(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return getApiUrl(`/orbyt/v2${normalized}`);
}

export function createIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `v2-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

const pendingIdempotencyKeys = new Map<string, string>();

export function buildIdempotencySlotKey(scope: string, payload: unknown): string {
  return `${scope}::${stableStringify(payload)}`;
}

/**
 * Reuses the same idempotencyKey when retrying the identical scope + canonical payload
 * after a transient failed submission. Different payloads under the same scope hold
 * isolated slots so concurrent interleaved requests never overwrite or clear each other.
 */
export function acquirePendingIdempotencyKey(
  scope: string,
  payload: unknown,
): string {
  return acquirePendingIdempotencySlot(scope, payload).key;
}

export function acquirePendingIdempotencySlot(
  scope: string,
  payload: unknown,
): { slotKey: string; key: string } {
  const slotKey = buildIdempotencySlotKey(scope, payload);
  const existing = pendingIdempotencyKeys.get(slotKey);
  if (existing) {
    return { slotKey, key: existing };
  }
  const key = createIdempotencyKey();
  pendingIdempotencyKeys.set(slotKey, key);
  return { slotKey, key };
}

export function clearPendingIdempotencyKey(
  slotKey?: string,
  expectedKey?: string,
): void {
  if (slotKey === undefined) {
    pendingIdempotencyKeys.clear();
    return;
  }
  if (expectedKey !== undefined) {
    if (pendingIdempotencyKeys.get(slotKey) === expectedKey) {
      pendingIdempotencyKeys.delete(slotKey);
    }
    return;
  }
  pendingIdempotencyKeys.delete(slotKey);
}

async function parseResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const error = await V2ApiError.fromResponse(response);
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

export async function v2Get<T>(
  path: string,
  params?: Record<string, string | undefined>,
): Promise<T> {
  const search = new URLSearchParams();
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== "") {
        search.set(key, value);
      }
    }
  }
  const qs = search.toString();
  const url = `${v2Url(path)}${qs ? `?${qs}` : ""}`;
  const response = await fetch(url, {
    method: "GET",
    credentials: "include",
    headers: { Accept: "application/json" },
  });
  return parseResponse<T>(response);
}

export async function v2Post<T>(path: string, body: unknown = {}): Promise<T> {
  const response = await fetch(v2Url(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  return parseResponse<T>(response);
}

export function isV2ErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

export function extractV2ErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}
