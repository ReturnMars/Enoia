#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { EventBufferStore, ManagedCodegAdapter, RuntimeDaemonClient, type RepositoryMapping } from "./index.ts";
import { object } from "./run-ledger.ts";

async function main() {
  const configPath = process.argv[2] ?? process.env.ORBYT_RUNTIME_SETTINGS_JSON;
  if (!configPath || !configPath.endsWith(".json") || basename(configPath).startsWith(".")) throw new Error("Expected a JSON settings file");
  const raw = object(JSON.parse(await readFile(configPath, "utf8")));
  const text = (field: string, override?: string) => {
    const value = override ?? raw[field];
    if (typeof value !== "string" || !value.trim()) throw new Error("Invalid runtime settings");
    return value;
  };
  const controlPlaneWsUrl = text("controlPlaneWsUrl", process.env.ORBYT_RUNTIME_WS_URL);
  const token = process.env.ORBYT_RUNTIME_NODE_TOKEN;
  const stateDirectory = text("stateDirectory", process.env.ORBYT_RUNTIME_STATE_DIRECTORY);
  if (!token || !isAbsolute(stateDirectory)) throw new Error("Token environment variable and absolute state directory are required");
  const agent = text("agent");
  const agentPath = text("agentPath");
  const controlPlaneHttpUrl = raw.controlPlaneHttpUrl === undefined ? undefined : text("controlPlaneHttpUrl");
  const passEnvironment: unknown = raw.passEnvironment ?? [];
  if (!Array.isArray(passEnvironment) || !passEnvironment.every(name => typeof name === "string")) throw new Error("Invalid environment allowlist");
  const maxConcurrency = raw.maxConcurrency;
  if (typeof maxConcurrency !== "number" || !Number.isSafeInteger(maxConcurrency) || maxConcurrency < 1) throw new Error("Invalid maxConcurrency");
  const repositories = new Map<string, RepositoryMapping>();
  for (const [repoId, value] of Object.entries(object(raw.repositories))) {
    const { root, allowedRoot } = object(value);
    if (!repoId || repoId.trim() !== repoId || typeof root !== "string" || typeof allowedRoot !== "string"
      || !isAbsolute(root) || !isAbsolute(allowedRoot)) throw new Error("Invalid repository mapping");
    repositories.set(repoId, { root, allowedRoot });
  }
  const daemon = new RuntimeDaemonClient({ controlPlaneWsUrl, ...(controlPlaneHttpUrl ? { controlPlaneHttpUrl } : {}), token, repositories, agents: [agent], maxConcurrency,
    eventBuffer: new EventBufferStore(join(stateDirectory, "events")),
    adapter: new ManagedCodegAdapter({ binary: text("codegBinary", process.env.ORBYT_CODEG_BINARY),
      ledgerDirectory: join(stateDirectory, "codeg"), groupBoundAgent: agent, agentPath, passEnvironment, isolateWorktree: true }),
    onFault: fault => { console.error(`Runtime daemon: ${fault}`); },
    onRevoked: () => { console.error("Runtime daemon authorization revoked"); process.exitCode = 1; },
  });
  const stop = () => { void daemon.stop().catch(() => { console.error("Runtime daemon shutdown failed"); process.exitCode = 1; }); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  daemon.start();
}

main().catch(() => {
  console.error("Runtime daemon startup failed. Provide a JSON settings file and ORBYT_RUNTIME_NODE_TOKEN.");
  process.exitCode = 1;
});
