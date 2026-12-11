import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { renameSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const controlKeys = ["CODEG_TOKEN", "CODEG_PORT", "CODEG_DATA_DIR", "CODEG_HOST", "CODEG_AUTH", "CODEG_BRIDGE_PORTS",
  "CODEG_BRIDGE_HOST_PATTERN", "CODEG_BRIDGE_PUBLIC_HOST", "CODEG_SUPERVISED", "CODEG_ENOIA_MANAGED",
  "CODEG_PROXY_AUTH_HEADER", "CODEG_PROXY_AUTH_JWKS_URL", "CODEG_PROXY_AUTH_ISSUER", "CODEG_PROXY_AUTH_AUDIENCE"];
const leakedControlKeys = controlKeys.filter(key => Object.hasOwn(process.env, key));
const inheritedDiscovery = Object.hasOwn(process.env, "CODEG_CLI_ENDPOINT_FILE");

if (process.argv[2] === "--descendant") {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 60_000);
  process.send({ leakedControlKeys, inheritedDiscovery }, () => process.disconnect());
} else {
  const processGroup = pid => Number((process.platform === "darwin"
    ? execFileSync("/usr/bin/perl", ["-e", "print getpgrp($ARGV[0])", String(pid)], { encoding: "utf8" })
    : execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" })).trim());
  let descendant;
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method } = JSON.parse(line);
    if (method === "session/prompt") {
      if (descendant) throw new Error("Mock prompt started twice");
      descendant = spawn(process.execPath, [import.meta.filename, "--descendant"], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
      const [childEnv] = await once(descendant, "message", { signal: AbortSignal.timeout(5000) });
      const pgid = processGroup(process.pid);
      const descendantPgid = processGroup(descendant.pid);
      const marker = process.argv[2];
      writeFileSync(`${marker}.tmp`, JSON.stringify({ agentPid: process.pid, grandchildPid: descendant.pid, pgid, descendantPgid,
        agentControlKeys: leakedControlKeys, descendantControlKeys: childEnv.leakedControlKeys,
        agentInheritedDiscovery: inheritedDiscovery, descendantInheritedDiscovery: childEnv.inheritedDiscovery }));
      renameSync(`${marker}.tmp`, marker);
      continue;
    }
    if (id === undefined) continue;
    const result = method === "initialize" ? { protocolVersion: 1, agentCapabilities: {} }
      : method === "session/new" ? { sessionId: "enoia-probe-session" }
      : undefined;
    process.stdout.write(`${JSON.stringify(result === undefined
      ? { jsonrpc: "2.0", id, error: { code: -32601, message: "Unsupported mock method" } }
      : { jsonrpc: "2.0", id, result })}\n`);
  }
}
