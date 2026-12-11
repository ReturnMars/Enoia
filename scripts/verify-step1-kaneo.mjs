import { randomBytes, randomUUID } from "node:crypto";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { optionalChatEnv } from "./dev-public.mjs";
import { requireLocalDatabaseUrl } from "./local-db-target.mjs";
import { health, launch, listenCheck, runOnce, runSafely, stopGroup } from "./local-processes.mjs";
import { binary } from "./fixtures/runtime-probe.mjs";

const root = new URL("../", import.meta.url);
const api = "http://127.0.0.1:1337";
const web = "http://127.0.0.1:5173";
const origin = "http://localhost:5173";

class VerificationError extends Error {}

function check(condition, message) {
  if (!condition) throw new VerificationError(message);
}

async function kaneoEnv() {
  const vars = parseEnv(await readFile(new URL(".env", root), "utf8").catch(() => {
    throw new VerificationError("Missing local .env; create it from .env.example");
  }));
  const databaseUrl = requireLocalDatabaseUrl(vars.DATABASE_URL);
  check(vars.AUTH_SECRET?.length >= 32, "AUTH_SECRET must contain at least 32 characters");
  check(vars.KANEO_API_URL === "http://localhost:1337" && vars.KANEO_CLIENT_URL === origin,
    "KANEO_API_URL and KANEO_CLIENT_URL must use the local development origins");
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
    DATABASE_URL: databaseUrl, AUTH_SECRET: vars.AUTH_SECRET, KANEO_API_URL: vars.KANEO_API_URL,
    KANEO_CLIENT_URL: vars.KANEO_CLIENT_URL, KANEO_HOST: "127.0.0.1" };
  return { env, vars };
}

async function expectStatus(response, status, label) {
  if (response.status !== status) {
    await response.body?.cancel();
    throw new VerificationError(`${label}: HTTP ${response.status}, expected ${status}`);
  }
  return response;
}

async function verifyKaneo(signal) {
  const name = `step1-${randomUUID()}`;
  const email = `${name}@example.test`;
  const password = randomBytes(24).toString("hex");
  let session;
  let workspaceId;
  const request = (path, body, headers = {}, useSession = true) => fetch(`${api}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { origin, ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(useSession && session ? { authorization: `Bearer ${session}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  const json = async (path, body) => (await expectStatus(await request(path, body), 200, path)).json();
  try {
    signal.throwIfAborted();
    const registered = await json("/api/auth/sign-up/email", { email, password, name });
    session = registered.token;
    const signedIn = await json("/api/auth/sign-in/email", { email, password });
    check(typeof signedIn.token === "string" && signedIn.user?.id === registered.user?.id,
      "Kaneo sign-in did not return the registered user and a session");
    session = signedIn.token;
    const workspace = await json("/api/auth/organization/create", { name, slug: name });
    workspaceId = workspace.id;
    check(typeof workspaceId === "string", "Workspace ID missing");
    const project = await json("/api/project", { workspaceId, name, icon: "folder", slug: `p${randomBytes(4).toString("hex")}` });
    check(typeof project.id === "string" && project.workspaceId === workspaceId, "Project workspace did not match");
    const columns = await json(`/api/column/${project.id}`);
    check(Array.isArray(columns) && columns.length >= 2 && columns[0].slug !== columns[1].slug, "Board needs two distinct columns");
    const [source, destination] = columns;
    const task = await json(`/api/task/${project.id}`, { title: name, description: "Step 1B probe", priority: "medium", status: source.slug });
    check(typeof task.id === "string" && task.status === source.slug, "Task was not created in the source column");
    const moved = await json("/api/task/reorder", { projectId: project.id,
      expectedTasks: [{ id: task.id, status: source.slug, position: task.position }],
      tasks: [{ id: task.id, status: destination.slug, position: 0 }] });
    check(moved.some(entry => entry.id === task.id && entry.status === destination.slug), "Board reorder did not return the destination column");
    const stored = await json(`/api/task/${task.id}`);
    check(stored.id === task.id && stored.projectId === project.id && stored.status === destination.slug && stored.title === name && stored.position === 0,
      "Task readback did not match the persisted board move");
    console.log("Kaneo HTTP 200: sign-up/sign-in, workspace, project, task, board reorder and task readback");

    const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: {
      protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "enoia-step1", version: "1" },
    } };
    const accept = { accept: "application/json, text/event-stream" };
    const unauthenticated = await expectStatus(await request("/api/mcp", initialize, accept, false), 401, "Unauthenticated MCP");
    check(/^Bearer resource_metadata=/.test(unauthenticated.headers.get("www-authenticate") ?? ""), "MCP OAuth challenge missing");
    await unauthenticated.body?.cancel();
    const mcp = async (body, headers = {}) => {
      const response = await expectStatus(await request("/api/mcp", body, { ...accept, ...headers }), 200, `MCP ${body.method}`);
      const text = await response.text();
      const result = response.headers.get("content-type")?.includes("text/event-stream")
        ? text.split(/\r?\n/).filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6))).find(frame => frame.id === body.id)
        : JSON.parse(text);
      check(result?.jsonrpc === "2.0" && result.id === body.id && result.result && !result.error, `Invalid MCP ${body.method} reply`);
      return result.result;
    };
    const initialized = await mcp(initialize);
    check(initialized.serverInfo?.name === "kaneo-mcp" && initialized.protocolVersion === "2025-03-26", "MCP initialize result did not match Kaneo");
    const protocol = { "mcp-protocol-version": initialized.protocolVersion };
    const notification = await expectStatus(await request("/api/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }, { ...accept, ...protocol }), 202, "MCP initialized notification");
    await notification.body?.cancel();
    const tools = await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, protocol);
    check(Array.isArray(tools.tools) && tools.tools.some(tool => tool.name === "create_task"), "Kaneo MCP tools/list lacks create_task");
    console.log(`MCP HTTP 401/200/202/200: OAuth challenge, initialize, initialized, tools/list (${tools.tools.length} tools)`);
  } finally {
    try {
      if (workspaceId) await json("/api/auth/organization/delete", { organizationId: workspaceId });
    } finally {
      if (session) await json("/api/auth/delete-user", { password });
    }
  }
}

await runSafely(async signal => {
  const mode = process.argv[2];
  check([undefined, "--migrate-only", "--dev"].includes(mode), "Unsupported local development mode");
  const fromProcess = mode === "--migrate-only" && process.argv[3] === "--from-process";
  const { env, vars } = fromProcess ? { env: {
    PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
    DATABASE_URL: requireLocalDatabaseUrl(process.env.DATABASE_URL),
  } } : await kaneoEnv();
  const children = new Set();
  let directory;
  let completed = false;
  if (mode !== "--migrate-only") await Promise.all([listenCheck(1337), listenCheck(5173)]);
  try {
    const start = (command, args, options) => {
      const running = launch(command, args, { cwd: root, ...options });
      children.add(running.child);
      return running;
    };
    const migrate = start("pnpm", ["--filter", "@kaneo/api", "run", "db:migrate"], { env });
    const migration = await runOnce(migrate, children, signal);
    check(migration.code === 0, `Drizzle migration failed (exit ${migration.code ?? migration.signal ?? "spawn error"}; raw output suppressed)`);
    console.log("Drizzle migration completed for 127.0.0.1:15432/enoia");
    if (mode === "--migrate-only") return;
    signal.throwIfAborted();
    const runtime = await access(binary).then(() => true, () => false);
    if (!runtime) {
      const build = await runOnce(start("pnpm", ["run", "runtime:build"], { env: {
        PATH: env.PATH, HOME: env.HOME, TMPDIR: env.TMPDIR,
        CARGO_HOME: process.env.CARGO_HOME, RUSTUP_HOME: process.env.RUSTUP_HOME,
      } }), children, signal);
      check(build.code === 0, `Codeg build failed (exit ${build.code ?? build.signal ?? "spawn error"}); run pnpm runtime:build separately`);
    }
    signal.throwIfAborted();
    directory = await mkdtemp(join(tmpdir(), "enoia-kaneo-step1-"));
    const port = await listenCheck(0);
    const token = randomBytes(32).toString("hex");
    const codegUrl = `http://127.0.0.1:${port}/api/health`;
    const apiProcess = start("pnpm", ["--filter", "@kaneo/api", "exec", "tsx", "src/index.ts"], {
      env: mode === "--dev" ? { ...env, ...optionalChatEnv(vars, process.env) } : env,
    });
    const webProcess = start("pnpm", ["--filter", "@kaneo/web", "run", "dev", "--host", "127.0.0.1", "--port", "5173", "--strictPort"], { env: { PATH: env.PATH, HOME: env.HOME, TMPDIR: env.TMPDIR } });
    const codeg = start(binary, [], { cwd: directory, env: {
      HOME: directory, PATH: "/usr/bin:/bin", CODEG_DATA_DIR: join(directory, "data"),
      CODEG_HOST: "127.0.0.1", CODEG_PORT: String(port), CODEG_BRIDGE_PORTS: "off", CODEG_TOKEN: token,
    } });
    await Promise.all([
      health(`${api}/api/health`, {}, apiProcess.child, signal),
      health(web, {}, webProcess.child, signal),
      health(codegUrl, { method: "POST", headers: { authorization: `Bearer ${token}` } }, codeg.child, signal),
    ]);
    const unauthorized = await expectStatus(await fetch(codegUrl, { method: "POST", signal: AbortSignal.timeout(2000) }), 401, "Codeg health without token");
    await unauthorized.body?.cancel();
    console.log(`Health: API/Web 200, Codeg 401 without token / 200 with token (port ${port})`);
    if (mode === "--dev") {
      const done = await Promise.race([apiProcess.exited, webProcess.exited, codeg.exited,
        new Promise(resolve => signal.addEventListener("abort", () => resolve(null), { once: true }))]);
      check(done === null || signal.aborted, "Local service exited unexpectedly");
    } else {
      try { await verifyKaneo(signal); } catch (error) {
        if (error instanceof VerificationError) throw error;
        throw new VerificationError("Kaneo HTTP request or response decoding failed; raw details suppressed");
      }
    }
    completed = true;
  } finally {
    const stopped = await Promise.allSettled([...children].map(child => stopGroup(child)));
    if (directory) await rm(directory, { recursive: true, force: true });
    for (const result of stopped) if (result.status === "rejected") throw result.reason;
    if (children.size && mode !== "--migrate-only") {
      await Promise.all([listenCheck(1337), listenCheck(5173)]);
      if (completed) console.log("Owned process groups and temporary Codeg data removed; API/Web ports free");
    }
  }
});
