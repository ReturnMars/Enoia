export const localDatabaseTarget = "127.0.0.1:15432/orbyt";

export class LocalDatabaseTargetError extends Error {}

export function requireLocalDatabaseUrl(value, { allowVerificationDatabase = false } = {}) {
  const url = URL.parse(value ?? "");
  const isolated = allowVerificationDatabase && /^\/orbyt_v4_[0-9a-f]{16}$/.test(url?.pathname ?? "") && url?.username === url.pathname.slice(1);
  if (
    url?.protocol !== "postgresql:" ||
    url.hostname !== "127.0.0.1" ||
    url.port !== "15432" ||
    (url.pathname !== "/orbyt" && !isolated) ||
    url.href.includes("?") ||
    url.href.includes("#")
  ) {
    throw new LocalDatabaseTargetError(
      `DATABASE_URL must be supplied in the process environment and point to ${localDatabaseTarget} (without URL parameters or fragments)`,
    );
  }
  return url.href;
}
