import { TRACE_HEADER, type TraceId, traceIdSchema } from "@enoia/contracts";
import { createMiddleware } from "hono/factory";
import { v7 } from "uuid";

export type TraceEnvironment = { Variables: { traceId: TraceId } };

export const platformTrace = createMiddleware<TraceEnvironment>(
  async (c, next) => {
    const incoming = traceIdSchema.safeParse(c.req.header(TRACE_HEADER));
    const traceId = incoming.success ? incoming.data : v7();
    c.set("traceId", traceId);
    c.header(TRACE_HEADER, traceId);
    await next();
  },
);

export type Probe = "healthz" | "readyz";

// Serialize an allowlist. Never pass headers, URLs, request bodies or errors
// through a generic object spread, even on a dependency failure.
export function logProbe(probe: Probe, traceId: TraceId, status: 200 | 503) {
  const ok = status === 200;
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level: ok ? "info" : "error",
    traceId,
    module: "platform",
    tenantId: null,
    actorId: null,
    errCode: ok ? null : "DATABASE_UNAVAILABLE",
    probe,
    status,
  });
  if (ok) console.info(line);
  else console.error(line);
}
