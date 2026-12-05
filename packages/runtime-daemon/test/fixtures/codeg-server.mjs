import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const fixture = fileURLToPath(new URL("../../../../scripts/fixtures/mock-acp-agent.mjs", import.meta.url));
const marker = process.argv[2];

createServer((request, response) => {
  request.resume();
  request.once("end", () => {
    let data = {};
    if (request.url === "/api/cli_run_reserve") data = { runId: "fixture-run" };
    if (request.url === "/api/cli_run_start") {
      const agent = spawn(process.execPath, [fixture, marker], { env: { PATH: process.env.PATH }, stdio: ["pipe", "ignore", "ignore"] });
      agent.stdin.end(`${JSON.stringify({ method: "session/prompt" })}\n`);
      data = { runId: "fixture-run", connectionId: "fixture-connection" };
    }
    if (request.url === "/api/cli_run_get") data = { state: "running" };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(data));
  });
}).listen(Number(process.env.CODEG_PORT), "127.0.0.1");
