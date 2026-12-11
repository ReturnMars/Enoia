import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const fixture = fileURLToPath(new URL("../../../../scripts/fixtures/mock-acp-agent.mjs", import.meta.url));
const marker = process.argv[2];
const observeEnv = process.argv[3] === "observe-env";
if (observeEnv) {
  const { CODEG_DATA_DIR, HOME, PATH, TMPDIR, XDG_DATA_HOME, XDG_STATE_HOME, XDG_CACHE_HOME } = process.env;
  const forbidden = ["ENOIA_RUNTIME_NODE_TOKEN", "ENOIA_RUNTIME_AGENT_HOME", "CODEG_HOME", "CODEX_HOME", "GITHUB_TOKEN", "SSH_AUTH_SOCK", "GIT_CONFIG_GLOBAL"];
  writeFileSync(join(CODEG_DATA_DIR, "environment.json"), JSON.stringify({ CODEG_DATA_DIR, HOME, PATH, TMPDIR,
    XDG_DATA_HOME, XDG_STATE_HOME, XDG_CACHE_HOME, inherited: forbidden.filter(name => name in process.env) }));
}

createServer((request, response) => {
  let body = "";
  if (observeEnv && request.url === "/api/cli_run_start") {
    request.setEncoding("utf8");
    request.on("data", chunk => { body += chunk; });
  } else request.resume();
  request.once("end", () => {
    let data = {};
    if (request.url === "/api/cli_run_reserve") data = { runId: "fixture-run" };
    if (request.url === "/api/cli_run_start") {
      if (observeEnv) {
        writeFileSync(join(process.env.CODEG_DATA_DIR, "permissions.json"), JSON.stringify(JSON.parse(body).permissions));
      } else {
        const agent = spawn(process.execPath, [fixture, marker], { env: { PATH: process.env.PATH }, stdio: ["pipe", "ignore", "ignore"] });
        agent.stdin.end(`${JSON.stringify({ method: "session/prompt" })}\n`);
      }
      data = { runId: "fixture-run", connectionId: "fixture-connection", ...(observeEnv ? {agent:JSON.parse(body).agent} : {}) };
    }
    if (observeEnv && request.url === "/api/cli_run_events") {
      const text = `prefix${process.env.HOME}/agent`;
      data = { events: [{ seq: 1, type: "message_delta", text }, { seq: 2, type: "plan", entries: [{ content: text }] }],
        next: 2, done: false, gap: false };
    }
    if (request.url === "/api/cli_run_get") data = { state: "running" };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(data));
  });
}).listen(Number(process.env.CODEG_PORT), "127.0.0.1");
