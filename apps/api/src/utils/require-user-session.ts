import type { Context, Next } from "hono";
import { ApiError } from "../errors/api-error";
import { isMcpDispatch, isNonInteractiveSession } from "../orbyt/workflow-actor";
import { humanSessionRequired } from "./interactive-auth";

/** Sensitive account operations cannot inherit the owner's privileges from an API key. */
export async function requireUserSession(c: Context, next: Next) {
  const session = c.get("session");
  if (isMcpDispatch() || (session && isNonInteractiveSession(session))) {
    throw new ApiError(403, humanSessionRequired);
  }
  if (c.get("apiKey") || !session || !c.get("user")) {
    throw new ApiError(403, {
      message: "A user session is required",
      code: "SESSION_REQUIRED",
    });
  }
  c.header("Cache-Control", "no-store");
  return next();
}
