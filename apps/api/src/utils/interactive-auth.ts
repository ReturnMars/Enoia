import { isMcpDispatch, isNonInteractiveSession } from "../enoia/workflow-actor";
import { verifyApiKey } from "./verify-api-key";

export const humanSessionRequired = {
  code: "HUMAN_SESSION_REQUIRED",
  message: "An interactive user session is required.",
};

export function classifyAuthorizationHeader(headers: Headers):
  | { kind: "absent" }
  | { kind: "malformed" }
  | { kind: "bearer"; token: string } {
  const header = headers.get("authorization");
  if (header === null) return { kind: "absent" };
  const token = /^Bearer[ \t]+([\x21-\x7e]+)(?![\s\S])/i.exec(header)?.[1];
  return token ? { kind: "bearer", token } : { kind: "malformed" };
}

export function isolateBearerCredential(headers: Headers, token: string) {
  headers.delete("cookie");
  headers.delete("x-api-key");
  headers.set("authorization", `Bearer ${token}`);
}

function authPath(path: string) {
  return path.replace(/^\/api\/auth(?=\/|$)/, "").replace(/\/+$/, "");
}

export async function deniesInteractiveAuth(
  path: string,
  requestHeaders: HeadersInit | undefined,
  readSession: (headers: Headers) => Promise<{ session: { id: string; token: string; impersonatedBy?: string | null | undefined } } | null>,
) {
  const endpoint = authPath(path);
  const headers = new Headers(requestHeaders);
  const authorization = classifyAuthorizationHeader(headers);
  if (authorization.kind === "malformed") return true;
  if (["/get-session", "/sign-out", "/device/code", "/device/token"].includes(endpoint)) return false;
  if (isMcpDispatch()) return true;
  const bearer = authorization.kind === "bearer" ? authorization.token : null;
  const apiKey = headers.get("x-api-key");
  const keyRestricted = endpoint === "/device" || endpoint.startsWith("/device/") ||
    endpoint === "/api-key" || endpoint.startsWith("/api-key/");
  if (keyRestricted && (apiKey || (bearer && await verifyApiKey(bearer, { consume: false })))) return true;
  if (bearer) isolateBearerCredential(headers, bearer);
  headers.delete("x-api-key");
  if (!headers.has("cookie") && !bearer) return false;
  const authenticated = await readSession(headers);
  if (endpoint === "/admin/stop-impersonating" && authenticated?.session.impersonatedBy && !apiKey)
    return isNonInteractiveSession({ ...authenticated.session, impersonatedBy: null });
  return authenticated ? isNonInteractiveSession(authenticated.session) : bearer !== null;
}
