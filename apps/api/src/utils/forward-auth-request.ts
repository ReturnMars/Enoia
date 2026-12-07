import type { Context } from "hono";
import { auth } from "../auth";
import { withJsonNotFound } from "../errors/not-found-response";
import { withJsonRateLimit } from "../errors/rate-limit-response";
import { apiKeyRejection } from "./api-key-rejection";
import { classifyAuthorizationHeader, deniesInteractiveAuth, humanSessionRequired, isolateBearerCredential } from "./interactive-auth";
import { normalizeCustomOAuthRequest } from "./normalize-custom-oauth-request";
import { apiKeyResponseHeaders } from "./rate-limit-headers";
import { readApiKeyCheck, verifyApiKey } from "./verify-api-key";

export async function forwardAuthRequest(c: Context): Promise<Response> {
  c.header("Cache-Control", "no-store");
  const headers = new Headers(c.req.raw.headers);
  const authorization = classifyAuthorizationHeader(headers);
  if (authorization.kind === "malformed") throw apiKeyRejection(null);
  let bearerKey: string | undefined;
  if (authorization.kind === "bearer") {
    const bearerToken = authorization.token;
    isolateBearerCredential(headers, bearerToken);
    const verified = await verifyApiKey(bearerToken, { consume: false });
    if (verified?.status === "valid") {
      headers.set("x-api-key", bearerToken);
      headers.delete("authorization");
      bearerKey = bearerToken;
    } else if (verified) {
      throw apiKeyRejection(verified);
    } else {
      const session = await auth.api.getSession({ headers, query: { disableRefresh: true } });
      if (!session?.session || !session.user) throw apiKeyRejection(null);
    }
  }
  const denial = await interactiveAuthRejection(c, headers);
  if (denial) return denial;
  const response = await withJsonRateLimit(
    await withJsonNotFound(
      await auth.handler(
        await normalizeCustomOAuthRequest(new Request(c.req.raw, { headers })),
      ),
    ),
  );
  if (bearerKey) {
    c.set(
      "apiKeyHeaders",
      await apiKeyResponseHeaders(
        await readApiKeyCheck(bearerKey),
        response,
        new Date(),
      ),
    );
  }
  return response;
}

export async function interactiveAuthRejection(c: Context, requestHeaders = c.req.raw.headers) {
  if (await deniesInteractiveAuth(c.req.path, requestHeaders, headers =>
    auth.api.getSession({ headers, query: { disableRefresh: true } }))) {
    return c.json(humanSessionRequired, 403);
  }
}
