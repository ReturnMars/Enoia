#!/usr/bin/env node
import { runtimeHelloV2Schema } from "@orbyt/protocol";
import { arch, platform } from "node:os";
import { readFile, mkdir, statfs } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import {
  EventBufferStore,
  ManagedCodegAdapter,
  RuntimeV2DaemonClient,
  RuntimeDaemonClient,
  type RepositoryMapping,
} from "./index.ts";
import { object } from "./run-ledger.ts";

async function main() {
  const args = process.argv.slice(2),
    flag = args.indexOf("--protocol");
  let protocol: string | undefined;
  if (flag !== -1) {
    protocol = args[flag + 1];
    if (protocol !== "v2" && protocol !== "v1")
      throw Error("Unsupported protocol");
    args.splice(flag, 2);
  }
  const configPath = args[0] ?? process.env.ORBYT_RUNTIME_SETTINGS_JSON;
  if (
    !configPath ||
    !configPath.endsWith(".json") ||
    basename(configPath).startsWith(".")
  )
    throw new Error("Expected a JSON settings file");
  const raw = object(JSON.parse(await readFile(configPath, "utf8")));
  const text = (field: string, override?: string) => {
    const value = override ?? raw[field];
    if (typeof value !== "string" || !value.trim())
      throw new Error("Invalid runtime settings");
    return value;
  };
  const controlPlaneWsUrl = text(
    "controlPlaneWsUrl",
    process.env.ORBYT_RUNTIME_WS_URL,
  );
  const token = process.env.ORBYT_RUNTIME_NODE_TOKEN;
  const stateDirectory = text(
    "stateDirectory",
    process.env.ORBYT_RUNTIME_STATE_DIRECTORY,
  );
  if (!token || !isAbsolute(stateDirectory))
    throw new Error(
      "Token environment variable and absolute state directory are required",
    );
  const agent = text("agent");
  const agentPath = text("agentPath");
  const homeOverride = process.env.ORBYT_RUNTIME_AGENT_HOME;
  const agentHome =
    homeOverride === undefined && raw.agentHome === undefined
      ? undefined
      : text("agentHome", homeOverride);
  const controlPlaneHttpUrl =
    raw.controlPlaneHttpUrl === undefined
      ? undefined
      : text("controlPlaneHttpUrl");
  const passEnvironment: unknown = raw.passEnvironment ?? [];
  if (
    !Array.isArray(passEnvironment) ||
    !passEnvironment.every((name) => typeof name === "string")
  )
    throw new Error("Invalid environment allowlist");
  const maxConcurrency = raw.maxConcurrency;
  if (
    typeof maxConcurrency !== "number" ||
    !Number.isSafeInteger(maxConcurrency) ||
    maxConcurrency < 1
  )
    throw new Error("Invalid maxConcurrency");
  if (
    protocol === undefined &&
    raw.protocolVersion !== undefined &&
    raw.protocolVersion !== 1 &&
    raw.protocolVersion !== 2
  )
    throw Error("Unsupported protocolVersion");
  const v2 = protocol ? protocol === "v2" : raw.protocolVersion === 2;
  const adapter = new ManagedCodegAdapter({
    binary: text("codegBinary", process.env.ORBYT_CODEG_BINARY),
    stateDirectory,
    ledgerDirectory: join(stateDirectory, v2 ? "v2-codeg" : "codeg"),
    groupBoundAgent: agent,
    agentPath,
    ...(agentHome ? { agentHome } : {}),
    passEnvironment,
    isolateWorktree: true,
  });
  if (v2) {
    const initial = runtimeHelloV2Schema.parse({
      ...object(raw.telemetry),
      os: platform(),
      arch: arch(),
      workspaceModes: ["non_repo_task"],
      maxConcurrency,
    });
    if (
      initial.agents.some((a) => a.agent !== agent) ||
      initial.models.some((m) => m.agent !== agent)
    )
      throw Error("Agent telemetry does not match configured Codeg adapter");
    await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
    const client = new RuntimeV2DaemonClient({
      adapter,
      stateDirectory,
      controlPlaneWsUrl,
      token,
      telemetry: async () => {
        if (!initial.disk) return initial;
        const fs = await statfs(stateDirectory);
        return {
          ...initial,
          disk: {
            availableBytes: fs.bavail * fs.bsize,
            minReserveBytes: initial.disk.minReserveBytes,
          },
        };
      },
    });
    for (const signal of ["SIGTERM", "SIGINT"])
      process.once(
        signal,
        () =>
          void client.stop().catch(() => {
            process.exitCode = 1;
          }),
      );
    client.start();
    return;
  }
  const repositories = new Map<string, RepositoryMapping>();
  for (const [repoId, value] of Object.entries(object(raw.repositories))) {
    const { root, allowedRoot } = object(value);
    if (
      !repoId ||
      repoId.trim() !== repoId ||
      typeof root !== "string" ||
      typeof allowedRoot !== "string" ||
      !isAbsolute(root) ||
      !isAbsolute(allowedRoot)
    )
      throw new Error("Invalid repository mapping");
    repositories.set(repoId, { root, allowedRoot });
  }
  const daemon = new RuntimeDaemonClient({
    controlPlaneWsUrl,
    ...(controlPlaneHttpUrl ? { controlPlaneHttpUrl } : {}),
    token,
    repositories,
    agents: [agent],
    maxConcurrency,
    eventBuffer: new EventBufferStore(join(stateDirectory, "events")),
    adapter,
    onFault: (fault) => {
      console.error(`Runtime daemon: ${fault}`);
    },
    onRevoked: () => {
      console.error("Runtime daemon authorization revoked");
      process.exitCode = 1;
    },
  });
  const stop = () => {
    void daemon.stop().catch(() => {
      console.error("Runtime daemon shutdown failed");
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  daemon.start();
}

main().catch(() => {
  console.error(
    "Runtime daemon startup failed. Check the JSON settings, optional agentHome, and ORBYT_RUNTIME_NODE_TOKEN.",
  );
  process.exitCode = 1;
});
