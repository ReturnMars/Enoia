import { Hono, type Handler } from "hono";
import { getDatabasePool } from "../../database";
import {
  logProbe,
  platformTrace,
  type Probe,
  type TraceEnvironment,
} from "./trace";

const readinessQuery = { text: "SELECT 1", query_timeout: 2_000 };

function probe(name: Probe): Handler<TraceEnvironment> {
  return async (c) => {
    let status: 200 | 503 = 200;
    if (name === "readyz") {
      try {
        await getDatabasePool().query(readinessQuery);
      } catch {
        status = 503;
      }
    }
    logProbe(name, c.get("traceId"), status);
    c.header("Cache-Control", "no-store");
    return c.json({ status: status === 200 ? "ok" : "unavailable" }, status);
  };
}

export const platformRoutes = new Hono<TraceEnvironment>()
  .get("/healthz", platformTrace, probe("healthz"))
  .get("/readyz", platformTrace, probe("readyz"));
