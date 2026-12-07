import { auth } from "../auth";
import { classifyAuthorizationHeader, isolateBearerCredential } from "./interactive-auth";

export async function getUserSession(headers: Headers) {
  const authorization = classifyAuthorizationHeader(headers);
  if (authorization.kind === "malformed") return null;
  const sessionHeaders = new Headers(headers);
  sessionHeaders.delete("x-api-key");
  if (authorization.kind === "bearer") isolateBearerCredential(sessionHeaders, authorization.token);
  return auth.api.getSession({ headers: sessionHeaders });
}
