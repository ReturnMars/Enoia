export const localDatabaseTarget = "127.0.0.1:15432/orbyt";

export class LocalDatabaseTargetError extends Error {}

export function requireLocalDatabaseUrl(value, { allowVerificationDatabase = false, verificationOnly = false } = {}) {
  const url = URL.parse(value ?? "");
  const isolated = (allowVerificationDatabase || verificationOnly) && /^\/orbyt_v[456]_[0-9a-f]{16}$/.test(url?.pathname ?? "") && url?.username === url.pathname.slice(1);
  if (
    url?.protocol !== "postgresql:" ||
    url.hostname !== "127.0.0.1" ||
    url.port !== "15432" ||
    (!isolated && (verificationOnly || url.pathname !== "/orbyt")) ||
    url.href.includes("?") ||
    url.href.includes("#")
  ) {
    throw new LocalDatabaseTargetError(
      `DATABASE_URL must point to ${verificationOnly ? "an isolated Orbyt verification database on 127.0.0.1:15432" : localDatabaseTarget} (without URL parameters or fragments)`,
    );
  }
  return url.href;
}
