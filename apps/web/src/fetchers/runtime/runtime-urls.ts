import { getApiUrl } from "@/fetchers/get-api-url";

export function getRuntimeStreamUrl(workspaceId: string): string {
  return getApiUrl(
    `/enoia/v1/workspaces/${encodeURIComponent(workspaceId)}/runtimes/stream`,
  );
}

export function getRunStreamUrl(
  workspaceId: string,
  runId: string,
  afterSeq?: number,
): string {
  const base = getApiUrl(
    `/enoia/v1/workspaces/${encodeURIComponent(workspaceId)}/runs/${encodeURIComponent(runId)}/stream`,
  );
  if (afterSeq !== undefined && Number.isInteger(afterSeq) && afterSeq > 0) {
    const separator = base.includes("?") ? "&" : "?";
    return `${base}${separator}afterSeq=${afterSeq}`;
  }
  return base;
}

/**
 * Wraps a value in POSIX single quotes, escaping embedded single quotes as '\''
 * so shell metacharacters ($, `, \, !, spaces, globs) never expand on paste.
 */
export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
}

function isInsecureHttpUrl(rawUrl: string, baseOrigin?: string): boolean {
  try {
    const parsed = baseOrigin ? new URL(rawUrl, baseOrigin) : new URL(rawUrl);
    return parsed.protocol === "http:" && !isLoopbackHostname(parsed.hostname);
  } catch {
    return /^http:/i.test(rawUrl.trim());
  }
}

/**
 * Returns true if either the page URL or resolved API base URL uses plain HTTP
 * on a non-loopback host. Strictly allows HTTPS and loopback HTTP
 * (`localhost`, `127.0.0.1`, `::1`, `[::1]`).
 */
export function isInsecureCrossHostHttp(
  pageUrl?: string,
  apiBaseUrl?: string,
): boolean {
  const resolvedPageUrl =
    pageUrl ??
    (typeof window !== "undefined" && window.location?.href
      ? window.location.href
      : undefined);

  if (resolvedPageUrl && isInsecureHttpUrl(resolvedPageUrl)) {
    return true;
  }

  let baseOrigin = "http://localhost:1337";
  if (resolvedPageUrl) {
    try {
      baseOrigin = new URL(resolvedPageUrl).origin;
    } catch {
      // Keep loopback default if page URL is malformed.
    }
  }

  const resolvedApiUrl = apiBaseUrl ?? getApiUrl("/enoia");
  return isInsecureHttpUrl(resolvedApiUrl, baseOrigin);
}

function resolveRuntimeWsHttpUrl(): string {
  const httpUrl = getApiUrl("/runtime/v1/ws");
  const fallbackOrigin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "https://localhost:1337";

  try {
    return new URL(httpUrl, fallbackOrigin).toString();
  } catch {
    return httpUrl;
  }
}

/**
 * Always returns a TLS `wss://` endpoint matching runtime-daemon's strict requirement.
 */
export function getRuntimeWsEndpoint(): string {
  return resolveRuntimeWsHttpUrl().replace(/^https?:/i, "wss:");
}

export function isControlPlanePlainHttp(): boolean {
  return /^http:/i.test(resolveRuntimeWsHttpUrl());
}
