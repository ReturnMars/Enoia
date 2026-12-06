import { HttpError } from "@/lib/http-error";
import {
  type ApiErrorDetails,
  parseApiErrorBody,
} from "@/lib/parse-api-error-body";

export class RuntimeApiError extends HttpError {
  blockingTaskIds?: string[];

  constructor(
    status: number,
    message: string,
    details: ApiErrorDetails & { blockingTaskIds?: string[] } = {},
  ) {
    super(status, message, details);
    this.name = "RuntimeApiError";
    this.blockingTaskIds = details.blockingTaskIds;
  }

  static override async fromResponse(
    response: Pick<Response, "status" | "text">,
  ): Promise<RuntimeApiError> {
    const text = await response.text().catch(() => "");
    const parsed = parseApiErrorBody(text);
    let blockingTaskIds: string[] | undefined;

    if (text) {
      try {
        const raw: unknown = JSON.parse(text);
        if (
          raw &&
          typeof raw === "object" &&
          !Array.isArray(raw) &&
          "blockingTaskIds" in raw &&
          Array.isArray(
            (raw as { blockingTaskIds: unknown }).blockingTaskIds,
          ) &&
          (raw as { blockingTaskIds: unknown[] }).blockingTaskIds.every(
            (item) => typeof item === "string",
          )
        ) {
          blockingTaskIds = (raw as { blockingTaskIds: string[] })
            .blockingTaskIds;
        }
      } catch {
        // Ignore non-JSON bodies
      }
    }

    const message =
      (parsed ? parsed.message : text).trim() ||
      `Request failed (${response.status})`;

    return new RuntimeApiError(response.status, message, {
      ...parsed,
      ...(blockingTaskIds ? { blockingTaskIds } : {}),
    });
  }
}

/**
 * Validates that an external link (such as a GitHub PR URL) strictly uses
 * `https://` or `http://` before rendering it in an `<a href>`.
 */
export function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Normalizes a GitHub repository URL for client-side comparison against an
 * existing saved binding (matching backend `parseGitHubRepoUrl` semantics).
 */
export function normalizeGitHubRepoUrlForComparison(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const cleanedPath = parsed.pathname
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "");
    if (host === "github.com" || host === "www.github.com") {
      return `https://github.com${cleanedPath}`;
    }
    return `${parsed.protocol}//${host}${cleanedPath}`;
  } catch {
    return trimmed.replace(/\/+$/, "").replace(/\.git$/i, "");
  }
}
