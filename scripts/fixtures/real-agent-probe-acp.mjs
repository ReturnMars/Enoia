import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const blocked = /^(?:ORBYT_|KANEO_|DATABASE_URL$|GITHUB_TOKEN$|GH_TOKEN$|CODEG_(?:TOKEN|PORT|DATA_DIR|HOST|AUTH|BRIDGE.*|SUPERVISED|ORBYT_MANAGED|PROXY_AUTH.*|CLI_ENDPOINT_FILE)$)/;
const inherited = () => Object.keys(process.env).some(key => blocked.test(key)) ||
  Object.values(process.env).some(value => value.includes("ghp_probe_synthetic_"));

if (process.argv[2] === "--environment") {
  writeFileSync(process.argv[3], JSON.stringify({ pid: process.pid, inherited: inherited() }), { flag: "wx", mode: 0o600 });
  setInterval(() => {}, 60_000);
} else if (process.argv[2] === "--child") {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 60_000);
  process.send(inherited(), () => process.disconnect());
} else {
  const [marker, target, action, executable, agentHome] = process.argv.slice(2);
  const group = pid => Number((process.platform === "darwin"
    ? execFileSync("/usr/bin/perl", ["-e", "print getpgrp($ARGV[0])", String(pid)], { encoding: "utf8" })
    : execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" })).trim());
  const send = value => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`);
  const agent = executable === "fixture" ? undefined : spawn(executable, [], {
    env: agentHome ? { ...process.env, HOME: agentHome } : process.env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  let promptId;
  let cwd;
  if (agent) {
    agent.on("error", () => process.exit(1));
    agent.on("exit", code => process.exit(code ?? 1));
    agent.stdin.on("error", () => process.exit(1));
    void (async () => {
      for await (const line of createInterface({ input: agent.stdout })) {
        const response = JSON.parse(line);
        if (action !== "hold" || promptId === undefined || response.id !== promptId) process.stdout.write(`${line}\n`);
      }
    })().catch(() => process.exit(1));
  }
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (method === "session/new") cwd = params.cwd;
    if (method === "session/prompt") {
      promptId = id;
      const child = spawn(process.execPath, [import.meta.filename, "--child"], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
      const [childInherited] = await once(child, "message", { signal: AbortSignal.timeout(5000) });
      const pids = [process.pid, child.pid, ...(agent ? [agent.pid] : [])];
      writeFileSync(`${marker}.tmp`, JSON.stringify({ pids, groups: pids.map(group), inherited: inherited() || childInherited }));
      renameSync(`${marker}.tmp`, marker);
      if (!agent) {
        send({ method: "session/update", params: { sessionId: "probe", update: { sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Probe event" } } } });
        if (action !== "hold") {
          writeFileSync(join(cwd, target, "check.txt"), `probe-${target}\n`);
          send({ id, result: { stopReason: "end_turn" } });
        }
        continue;
      }
    }
    if (agent) agent.stdin.write(`${line}\n`);
    else if (id !== undefined) {
      if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (method === "session/new") send({ id, result: { sessionId: "probe" } });
      else send({ id, error: { code: -32601, message: "Unsupported probe method" } });
    }
  }
}
