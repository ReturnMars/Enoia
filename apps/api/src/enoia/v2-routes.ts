import { Hono, type Context } from "hono";
import { z } from "zod";
import { workflowIdSchema } from "@enoia/workflow-engine";
import type { ApiEnvironment } from "../api-environment";
import { ApiError } from "../errors/api-error";
import { assertHumanInteractiveChain, verifiedActorChain } from "./v2-actor-chain";
import {
  decidePhaseAAction,
  decode,
  invokePhaseACommand,
  listPhaseAActions,
  deliveryCommands,
} from "./v2-command-gateway";

import { directoryRoutes } from "./v2-queries";
import {deliveryReadRoutes} from "./v2-delivery-report";

export function principal<E extends {Variables:ApiEnvironment["Variables"]}>(c: Context<E>) {
  const chain = verifiedActorChain(c),
    apiKey = c.get("apiKey");
  return {
    chain,
    key: `${chain.sessionAuthKind}:${apiKey?.id ?? (chain.sessionAuthKind === "human_interactive" ? chain.initiatorUserId : c.get("session")?.id)}`,
    credentialId: apiKey?.id ?? c.get("session")?.id ?? null,
    keyPermissions: apiKey?.permissions,
  };
}
async function jsonBody(c: Context<ApiEnvironment>) {
  if (c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    throw new ApiError(415, { code: "JSON_REQUIRED", message: "Expected application/json" });
  const limit = 256 * 1024;
  const tooLarge = () => new ApiError(413, { code: "BODY_TOO_LARGE", message: "Body exceeds 256 KiB" });
  if (Number(c.req.header("content-length")) > limit) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const reader = c.req.raw.body?.getReader();
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) {
          void reader.cancel();
          throw tooLarge();
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  try {
    return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
  } catch {
    throw new ApiError(400, { code: "INVALID_JSON", message: "Malformed JSON" });
  }
}
export const v2Routes = new Hono<ApiEnvironment>()
  .use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (c.req.method === "POST") {
      const origin = c.req.header("origin");
      const allowed = [
        new URL(c.req.url).origin,
        process.env.KANEO_CLIENT_URL,
        process.env.KANEO_API_URL,
        ...(process.env.CORS_ORIGINS ?? "").split(","),
      ]
        .map((v) => v?.trim())
        .filter((v): v is string => !!v)
        .flatMap((value) => {
          try {
            const url = new URL(value);
            return url.protocol === "http:" || url.protocol === "https:" ? [url.origin] : [];
          } catch {
            return [];
          }
        });
      if (origin !== undefined && !allowed.includes(origin))
        throw new ApiError(403, { code: "ORIGIN_DENIED", message: "Origin is not allowed" });
      if (!origin && c.req.header("sec-fetch-site") === "cross-site")
        throw new ApiError(403, { code: "ORIGIN_DENIED", message: "Cross-site write denied" });
    }
    await next();
  })
  .route("/workspaces/:workspaceId", directoryRoutes(principal))
  .route("/workspaces/:workspaceId", deliveryReadRoutes(principal))
  .post("/commands/:commandId", async (c) => {
    const p = principal(c),
      command = c.req.param("commandId");
    if (Object.entries(deliveryCommands).some(([k, v]) => k === command && v.tier === "human_only"))
      assertHumanInteractiveChain(p.chain);
    const result = await invokePhaseACommand(command, await jsonBody(c), p);
    return c.json(result.body, result.http);
  })
  .get("/actions", async (c) =>
    c.json({
      actions: await listPhaseAActions(decode(workflowIdSchema, c.req.query("workspaceId")), principal(c)),
    }),
  )
  .post("/actions/:actionId/:decision", async (c) => {
    const p = principal(c);
    assertHumanInteractiveChain(p.chain);
    // Require JSON even for an empty command body: cross-site form POSTs cannot authorize actions.
    decode(z.strictObject({}), await jsonBody(c));
    return c.json(
      await decidePhaseAAction(
        decode(workflowIdSchema, c.req.param("actionId")),
        p,
        decode(z.enum(["confirm", "cancel"]), c.req.param("decision")),
      ),
    );
  });
