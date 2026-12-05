export const localDatabaseTarget = "127.0.0.1:15432/orbyt";

export class LocalDatabaseTargetError extends Error {}

export function requireLocalDatabaseUrl(value) {
  const url = URL.parse(value ?? "");
  if (
    url?.protocol !== "postgresql:" ||
    url.hostname !== "127.0.0.1" ||
    url.port !== "15432" ||
    url.pathname !== "/orbyt" ||
    url.href.includes("?") ||
    url.href.includes("#")
  ) {
    throw new LocalDatabaseTargetError(
      `DATABASE_URL must be supplied in the process environment and point to ${localDatabaseTarget} (without URL parameters or fragments)`,
    );
  }
  return url.href;
}
