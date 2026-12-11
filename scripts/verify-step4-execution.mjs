import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { GitAdapterError, GitHubAdapter } from "../packages/git-adapter/dist/index.js";
import { EventBufferStore, ManagedCodegAdapter, RuntimeDaemonClient, resolveRepositoryRootRealpath } from "../packages/runtime-daemon/dist/index.js";
import { parseRuntimeFrame, serializeRuntimeFrame } from "../packages/protocol/dist/index.js";
import { present, runSafely, waitFor } from "./local-processes.mjs";
import { withVerificationDatabase } from "./isolated-verification-db.mjs";

const apiRequire = createRequire(new URL("../apps/api/package.json", import.meta.url));
const daemonRequire = createRequire(new URL("../packages/runtime-daemon/package.json", import.meta.url));
const { getRequestListener } = apiRequire("@hono/node-server");
const { Agent } = apiRequire("undici");
const WebSocket = daemonRequire("ws");
const fixture = fileURLToPath(new URL("./fixtures/step4-execution-acp.mjs", import.meta.url));
const repoUrl = "https://github.com/enoia/step4-fixture";
const prefix = "ghp_step4_fixture_";
const token = `${prefix}${randomBytes(18).toString("hex")}`;
const agentName = "custom:enoia-step4";
const repoId = "step4-repository";
const gitEnv = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-C", cwd, ...args], {
  env: gitEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 12_000,
}).trimEnd();
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const check = (condition, label) => { if (!condition) throw new Error(label); };
const quote = word => `'${word.replaceAll("'", "'\\''")}'`;

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function gitCgi(directory, request, response, url) {
  const child = spawn("git", ["http-backend"], { cwd: directory, env: { ...gitEnv, GIT_PROJECT_ROOT: directory, GIT_HTTP_EXPORT_ALL: "1",
    PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), REQUEST_METHOD: request.method, REMOTE_USER: "fixture",
    CONTENT_TYPE: request.headers["content-type"], CONTENT_LENGTH: request.headers["content-length"], HTTP_GIT_PROTOCOL: request.headers["git-protocol"] },
  stdio: ["pipe", "pipe", "ignore"] });
  const closed = once(child, "close");
  child.stdin.on("error", () => {});
  request.pipe(child.stdin);
  const chunks = [];
  for await (const chunk of child.stdout) chunks.push(chunk);
  await closed;
  const cgi = Buffer.concat(chunks);
  const headerEnd = cgi.indexOf("\r\n\r\n");
  if (headerEnd < 0) { response.writeHead(500).end(); return; }
  let status = 200;
  for (const header of cgi.subarray(0, headerEnd).toString().split("\r\n")) {
    const separator = header.indexOf(": ");
    const [name, value] = [header.slice(0, separator), header.slice(separator + 2)];
    if (name === "Status") status = Number(value.slice(0, 3));
    else response.setHeader(name, value);
  }
  response.writeHead(status).end(cgi.subarray(headerEnd + 4));
}

function mockGitHub(directory, baseCommit) {
  const records = new Map();
  const counters = { requests: 0, prPosts: 0, reused: 0, injected: 0, unauthorized: 0 };
  let failure = "after-create";
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url, "http://127.0.0.1");
      counters.requests++;
      if (url.pathname.startsWith("/remote.git/")) {
        const wanted = `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
        if (request.headers.authorization !== wanted) { if (request.headers.authorization) counters.unauthorized++; response.writeHead(401, { "www-authenticate": 'Basic realm="step4"' }).end(); return; }
        return gitCgi(directory, request, response, url);
      }
      if (request.headers.authorization !== `Bearer ${token}`) { counters.unauthorized++; response.writeHead(403).end(); return; }
      const reply = (status, body) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      switch (url.pathname) {
        case "/repos/enoia/step4-fixture": return reply(200, { permissions: { push: true } });
        case "/repos/enoia/step4-fixture/branches/main": return reply(200, { name: "main", commit: { sha: baseCommit } });
        case "/repos/enoia/step4-fixture/pulls": {
          if (request.method === "GET") {
            const head = url.searchParams.get("head").replace(/^enoia:/, "");
            const previous = records.get(head);
            if (previous) counters.reused++;
            return reply(200, previous ? [previous] : []);
          }
          let body = "";
          for await (const part of request) body += part;
          const pr = JSON.parse(body);
          if (pr.base !== "main" || !pr.draft || !pr.head.startsWith("enoia/")) return reply(400, {});
          counters.prPosts++;
          const record = { number: records.size + 1, html_url: `${repoUrl}/pull/${records.size + 1}` };
          if (pr.head.startsWith("enoia/retry-") && failure) {
            if (failure === "after-create") records.set(pr.head, record);
            failure = null;
            counters.injected++;
            return reply(500, { message: token });
          }
          records.set(pr.head, record);
          return reply(201, record);
        }
        default: {
          const prefix = "/repos/enoia/step4-fixture/branches/";
          if (url.pathname.startsWith(prefix)) {
            const branch = decodeURIComponent(url.pathname.slice(prefix.length));
            const sha = git(join(directory, "remote.git"), "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`);
            if (sha) return reply(200, { name: branch, commit: { sha } });
          }
          return reply(404, {});
        }
      }
    })().catch(() => response.destroy());
  });
  return { server, counters, failBeforePrCreation: () => { failure = "before-create"; } };
}

async function verify(signal, connectionString, pool, timeoutSec, verifyPrevious) {
  const binary = fileURLToPath(new URL("../apps/runtime-core/target/debug/codeg-server", import.meta.url));
  await access(binary);
  const directory = await realpath(await mkdtemp(join(tmpdir(), "enoia-step4-")));
  const initialDirectory = process.cwd();
  const daemons = [];
  const servers = [];
  let api, apiPool, dispatcher, stopNative;
  let stage = "database bootstrap";
  const leaks = [];
  const oldConsole = {};
  for (const key of ["log", "warn", "error", "info"]) {
    oldConsole[key] = console[key];
    console[key] = (...parts) => {
      if (parts.some(part => String(part instanceof Error ? part.stack : typeof part === "object" ? JSON.stringify(part) : part).includes(prefix))) {
        leaks.push(key);
        return;
      }
      oldConsole[key](...parts);
    };
  }
  try {
    const query = async (sql, parameters = []) => (await pool.query(sql, parameters)).rows;
    assert.equal((await query("select count(*)::int as count from drizzle.__drizzle_migrations"))[0].count, 89);
    assert.deepEqual(await query(`select data_type, is_nullable, column_default from information_schema.columns
      where table_schema='public' and table_name='run_deliveries' and column_name='pushed_at'`),
    [{ data_type: "timestamp without time zone", is_nullable: "YES", column_default: null }]);
    const [index] = await query("select pg_get_indexdef('ticket_runs_task_created_idx'::regclass) as definition");
    assert.match(index.definition, /\(task_id, created_at DESC NULLS LAST, run_id DESC NULLS LAST\)$/);
    const [constraint] = await query(`select pg_get_constraintdef(oid) as definition from pg_constraint
      where conrelid='run_deliveries'::regclass and conname='run_deliveries_fence_check'`);
    assert.match(constraint.definition, /fence >= 1/);
    if (verifyPrevious) {
      stage = "isolated Step 2/3 regressions";
      for (const script of ["verify:step2-db", "verify:step2-runtime", "verify:step3-chat"]) {
        execFileSync("pnpm", ["run", script], { cwd: initialDirectory, env: { ...process.env, DATABASE_URL: connectionString },
          stdio: "inherit", timeout: 150_000 });
      }
    }

    stage = "real Git and authenticated HTTP/WSS";
    const repo = join(directory, "repo"), remote = join(directory, "remote.git"), bin = join(directory, "bin");
    const staging = join(directory, "staging");
    await mkdir(repo); await mkdir(bin);
    await symlink(process.execPath, join(bin, "node"));
    await mkdir(join(directory, "allowed"));
    await symlink(repo, join(directory, "allowed", "escape"), "dir");
    const escaped = new Map([[repoId, { root: join(directory, "allowed", "escape"), allowedRoot: join(directory, "allowed") }]]);
    await assert.rejects(resolveRepositoryRootRealpath({ repositories: escaped }, repoId), { code: "REPO_PATH_OUTSIDE_WHITELIST" });
    await assert.rejects(resolveRepositoryRootRealpath({ repositories: new Map([[repoId, { root: repo, allowedRoot: join(directory, "allowed") }]]) }, repoId), { code: "REPO_PATH_OUTSIDE_WHITELIST" });
    git(directory, "init", "--bare", "--template=", "-b", "main", remote);
    git(repo, "init", "--template=", "-b", "main");
    for (const path of ["alpha", "beta", "hold", "review", "cancel", "fail"]) {
      await mkdir(join(repo, path));
      await writeFile(join(repo, path, "check.txt"), "initial\n");
    }
    await writeFile(join(repo, ".gitignore"), "proof.json\nrelease.fixture\n");
    await writeFile(join(repo, "AGENTS.md"), "committed fixture instructions\n");
    git(repo, "add", "-A");
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", "commit", "-m", "fixture base");
    const baseCommit = git(repo, "rev-parse", "HEAD");
    git(repo, "push", remote, "main");
    const mock = mockGitHub(directory, baseCommit);
    servers.push(mock.server);
    const mockOrigin = `http://127.0.0.1:${await listen(mock.server)}`;
    const { privateKey: key } = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
    const cert = execFileSync("openssl", ["req", "-new", "-x509", "-key", "/dev/stdin", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1", "-days", "1"],
      { input: key, stdio: ["pipe", "pipe", "ignore"] });
    const tls = createHttpsServer({ key, cert });
    const loopback = createServer();
    servers.push(tls, loopback);
    const origin = `https://127.0.0.1:${await listen(tls)}`;
    const uploadOrigin = `http://127.0.0.1:${await listen(loopback)}`;
    dispatcher = new Agent({ connect: { ca: cert } });
    Object.assign(process.env, { NODE_ENV: "test", DATABASE_URL: connectionString, AUTH_SECRET: randomBytes(48).toString("hex"), KANEO_API_URL: origin,
      KANEO_CLIENT_URL: origin, CORS_ORIGINS: origin, ENOIA_GIT_MASTER_KEY: randomBytes(32).toString("hex"),
      ENOIA_GIT_SSRF_ALLOWLIST: "", ENOIA_MODEL_SSRF_ALLOWLIST: "", GITHUB_TOKEN: token, GH_TOKEN: token, CODEG_OTHER_FIXTURE: token, GIT_ASKPASS: token, SSH_AUTH_SOCK: token });
    delete process.env.ENOIA_CHAT_MASTER_KEY;
    delete process.env.ENOIA_CHAT_REPO_ROOT;
    delete process.env.ENOIA_CHAT_REPO_ID;
    process.chdir(directory);
    const { createApp } = await import("../apps/api/src/index.ts");
    const { getDatabasePool } = await import("../apps/api/src/database/index.ts");
    const { initializeWebSocketAdapter, shutdownWebSocketAdapter } = await import("../apps/api/src/ws/index.ts");
    apiPool = getDatabasePool();
    const adapter = new GitHubAdapter({ apiBaseUrl: mockOrigin, gitRemoteUrl: `${mockOrigin}/remote.git` });
    let beforePush, afterPush;
    const deliveryCalls = { pushBundleBranch: 0, findOrCreatePullRequest: 0 };
    for (const method of Object.keys(deliveryCalls)) {
      const invoke = adapter[method].bind(adapter);
      adapter[method] = async input => {
        if (input.headBranch.startsWith("enoia/retry-")) {
          const locks = await query(`select delivery_id from run_deliveries as delivery
            join ticket_runs as run using (run_id) join task on task.id=delivery.task_id
            join project_enoia_bindings as binding on binding.project_id=delivery.project_id
            where delivery.head_branch=$1 for update of delivery, run, task, binding nowait`, [input.headBranch]);
          assert.equal(locks.length, 1);
        }
        if (method === "pushBundleBranch" && beforePush) await beforePush(input);
        deliveryCalls[method]++;
        const result = await invoke(input);
        if (method === "pushBundleBranch" && afterPush) await afterPush();
        return result;
      };
    }
    api = createApp({ adapter, directory: staging });
    const listener = getRequestListener(api.app.fetch);
    tls.on("request", listener); loopback.on("request", listener);
    api.injectWebSocket(tls);
    await initializeWebSocketAdapter();
    stopNative = shutdownWebSocketAdapter;
    api.startEnoia();
    const http = async (path, { method, body, headers, user, status = 200, stream = false, node = false, deadline } = {}) => {
      signal.throwIfAborted();
      const result = await fetch(`${node ? uploadOrigin : origin}${path}`, { dispatcher, method: method ?? (body === undefined ? "GET" : "POST"),
        headers: { origin, ...(user && { authorization: `Bearer ${user.token}` }), ...(body === undefined || node ? {} : { "content-type": "application/json" }), ...headers },
        body: node ? body : body === undefined ? undefined : JSON.stringify(body),
        signal: deadline ? AbortSignal.any([signal, AbortSignal.timeout(deadline)]) : stream ? signal : AbortSignal.any([signal, AbortSignal.timeout(18_000)]) });
      if (result.status !== status) {
        const errorBody = await result.json().catch(() => ({}));
        const code = typeof errorBody.code === "string" && /^[A-Z_]+$/.test(errorBody.code) ? ` ${errorBody.code}` : "";
        throw new Error(`${method ?? (body === undefined ? "GET" : "POST")} ${path}: HTTP ${result.status}${code}, expected ${status}`);
      }
      if (stream) {
        assert.equal(result.headers.get("cache-control"), "no-cache, no-transform");
        assert.equal(result.headers.get("x-accel-buffering"), "no");
        return result.body.getReader();
      }
      const raw = await result.text();
      check(!raw.includes(prefix), "Plaintext credential in response");
      return JSON.parse(raw);
    };
    const register = label => http("/api/auth/sign-up/email", { body: { email: `${label}@example.invalid`, name: label, password: randomBytes(24).toString("hex") } });
    const owner = await register("owner"), outsider = await register("outsider");
    const workspace = await http("/api/auth/organization/create", { user: owner, body: { name: "Step Four", slug: "step-four" } });
    const [member, admin] = await Promise.all([register("member"), register("admin")]);
    for (const [account, role] of [[member, "member"], [admin, "admin"]])
      await query("insert into workspace_member (id,workspace_id,user_id,role,joined_at) values ($1,$2,$3,$4,now())",
        [randomUUID(), workspace.id, account.user.id, role]);
    const root = `/api/enoia/v1/workspaces/${workspace.id}`;
    assert.equal((await http(`/api/enoia/v1/workspaces/${randomUUID()}/runtimes`, { user: owner, status: 404 })).code, "NOT_FOUND");
    const createProject = slug => http("/api/project", { user: owner, body: { workspaceId: workspace.id, name: slug, slug, icon: "folder" } });
    const bindingFor = async project => {
      const columns = await http(`/api/column/${project.id}`, { user: owner });
      const by = slug => columns.find(column => column.slug === slug).id;
      const blocked = await http(`/api/column/${project.id}`, { user: owner, body: { name: "Blocked" } });
      return { repoId, repoUrl, baseBranch: "main", readyColumnId: by("to-do"), inProgressColumnId: by("in-progress"),
        inReviewColumnId: by("in-review"), doneColumnId: by("done"), blockedColumnId: blocked.id, gitAuthMode: "pat", gitPrDraft: true };
    };
    const project = await createProject("exec"), retryProject = await createProject("retry");
    const binding = await bindingFor(project), retryBinding = await bindingFor(retryProject);
    const bindPath = (target = project) => `${root}/projects/${target.id}/binding`;
    const writeBinding = (value, status = 200, target = project) => http(bindPath(target), { user: owner, method: "PUT", body: value, status });
    stage = "credential and binding guards";
    const keyValue = process.env.ENOIA_GIT_MASTER_KEY;
    delete process.env.ENOIA_GIT_MASTER_KEY;
    assert.equal((await writeBinding({ ...binding, gitAuthToken: token }, 503)).code, "GIT_KEY_UNAVAILABLE");
    process.env.ENOIA_GIT_MASTER_KEY = keyValue;
    const saved = (await writeBinding({ ...binding, gitAuthToken: token })).binding;
    assert.equal(saved.hasGitCredential, true);
    assert.equal(saved.gitProvider, "github");
    assert.equal(Object.keys(saved).some(key => /cipher|nonce|tag/i.test(key)), false);
    assert.equal((await http(bindPath(), { user: owner })).binding.gitCredentialMask, saved.gitCredentialMask);
    assert.equal((await writeBinding({ ...binding, blockedColumnId: binding.doneColumnId }, 400)).code, "BINDING_COLUMNS_DUPLICATE");
    assert.equal((await writeBinding({ ...binding, blockedColumnId: retryBinding.blockedColumnId }, 400)).code, "BINDING_COLUMNS_INVALID");
    assert.equal((await writeBinding({ ...binding, repoUrl: "enoia/other" }, 400)).code, "GIT_CREDENTIAL_REQUIRED_ON_REPO_CHANGE");
    assert.equal((await writeBinding({ ...binding, gitAuthMode: "github_app" }, 400)).code, "GIT_CREDENTIAL_REQUIRED_ON_AUTH_MODE_CHANGE");
    const cleared = (await writeBinding({ ...binding, gitAuthMode: "github_app", clearGitCredential: true })).binding;
    assert.equal(cleared.gitAuthMode, "github_app");
    assert.equal(cleared.hasGitCredential, false);
    assert.equal(cleared.gitCredentialMask, null);
    assert.equal((await http(`${bindPath()}/test-git`, { user: owner, body: {}, status: 400 })).code, "GIT_CREDENTIAL_REQUIRED");
    await writeBinding({ ...binding, gitAuthToken: token });
    await writeBinding({ ...retryBinding, gitAuthToken: token }, 200, retryProject);
    assert.equal((await http(`${bindPath()}/test-git`, { user: owner, body: {} })).ok, true);
    assert.equal((await http(`${bindPath()}/test-git`, { user: owner, body: { gitAuthToken: token, baseBranch: "missing" }, status: 403 })).code, "GIT_ACCESS_DENIED");
    await http(bindPath(), { user: outsider, status: 403 });
    await http(`${bindPath()}/test-git`, { user: outsider, body: {}, status: 403 });
    assert.notEqual((await query("select git_credential_ciphertext from project_enoia_bindings where project_id=$1", [project.id]))[0].git_credential_ciphertext, token);

    stage = "managed and personal Codeg runtimes";
    const startNode = async (visibility, deploymentKind) => {
      const registered = await http(`${root}/runtimes`, { user: owner, body: { name: visibility, visibility, deploymentKind }, status: 201 });
      const nodeId = registered.node.nodeId;
      const state = join(directory, nodeId);
      const adapter = new ManagedCodegAdapter({ binary, ledgerDirectory: state, groupBoundAgent: agentName, isolateWorktree: true,
        agentPath: `${bin}:${gitEnv.PATH}`, passEnvironment: ["LANG", "GITHUB_TOKEN", "CODEG_OTHER_FIXTURE", "DATABASE_URL", "GIT_ASKPASS"],
        prepare: post => post("acp_save_custom_agent", { params: { registryId: agentName.split(":")[1], name: "Step4 ACP", distributionKind: "npx",
          supportsMcp: false, spec: { npx: { package: "enoia-step4-fixture", cmd: "node", args: [fixture] } } } }) });
      const wire = { epoch: 0, ready: false, faults: [] };
      const client = new RuntimeDaemonClient({ token: registered.token, nodeId, agents: [agentName], maxConcurrency: 1, adapter,
        controlPlaneWsUrl: `${origin.replace("https://", "wss://")}/api/runtime/v1/ws`, controlPlaneHttpUrl: uploadOrigin,
        repositories: new Map([[repoId, { root: repo, allowedRoot: directory }]]), eventBuffer: new EventBufferStore(join(state, "events")),
        onFault: fault => wire.faults.push(fault), websocketFactory: (url, options) => {
          const socket = new WebSocket(url, { ...options, ca: cert });
          socket.on("message", value => {
            const frame = parseRuntimeFrame(value);
            if (frame.type === "WELCOME") wire.epoch = frame.sessionEpoch;
            if (frame.type === "RESUME_ACK") wire.ready = true;
          });
          wire.socket = socket;
          return socket;
        } });
      daemons.push(client);
      client.start();
      await waitFor(`${visibility} reconciled`, () => wire.ready);
      return { adapter, nodeId, state, wire, token: registered.token };
    };
    const [managed, personal] = await Promise.all([startNode("team", "managed"), startNode("personal", "local")]);
    const task = (title, target = project, description = "Untrusted fixture input") => http(`/api/task/${target.id}`, { user: owner, body: { title, description, status: "to-do", priority: "medium" } });
    const dispatch = (item, node, options = {}, { user = owner, status = 201 } = {}) => http(`${root}/runs/dispatch`, { user, status,
      body: { taskId: item.id, nodeId: node.nodeId, role: "developer", ...options } });
    const details = (runId, user = owner, status = 200) => http(`${root}/runs/${runId}`, { user, status });
    const complete = (runId, condition, wait = 25_000) => waitFor("run reaches expected state", async () => {
      const result = await details(runId);
      return condition(result) ? result : null;
    }, wait);
    const dbTaskColumn = async id => (await query("select column_id from task where id=$1", [id]))[0].column_id;
    const proof = (node, side, runId) => waitFor(`ACP proof ${side}`, async () => {
      const folders = await readdir(join(node.state, "worktrees")).catch(() => []);
      for (const folder of folders) {
        const data = await readFile(join(node.state, "worktrees", folder, "worktree", side, "proof.json"), "utf8").catch(() => "");
        if (data) {
          const marker = JSON.parse(data);
          if (!runId || git(marker.cwd, "branch", "--show-current").includes(sha256(runId).slice(0, 24))) return marker;
        }
      }
      return null;
    });
    const command = side => `node ${quote(fixture)} test-env ${side}`;

    stage = "concurrent worktrees, events, successful delivery and SSE replay";
    const [alpha, beta] = await Promise.all([task("alpha", project, "Concurrent fixture"), task("beta", project, "Concurrent fixture")]);
    const alphaRun = await dispatch(alpha, managed, { allowedPathsHint: ["alpha"], testCommand: command("alpha") });
    const noCheckout = await proof(managed, "alpha");
    assert.equal(alphaRun.snapshot.baseCommit, baseCommit);
    assert.equal(noCheckout.hasPinnedAgents, false);
    process.env.ENOIA_CHAT_REPO_ID = repoId;
    process.env.ENOIA_CHAT_REPO_ROOT = repo;
    const betaRun = await dispatch(beta, personal, { allowedPathsHint: ["beta"], testCommand: command("beta") });
    assert.equal(alphaRun.snapshot.timeoutSec, 1200);
    assert.ok(alphaRun.snapshot.skillVersion && alphaRun.snapshot.skillDigest);
    assert.equal(alphaRun.snapshot.promptBundle, undefined);
    const aId = alphaRun.run.runId, bId = betaRun.run.runId;
    const bProof = await proof(personal, "beta");
    assert.ok(bProof.hasRole && noCheckout.hasRole && bProof.hasPinnedAgents);
    assert.notEqual(noCheckout.cwd, bProof.cwd);
    check(!noCheckout.inherited.length && !bProof.inherited.length, `Unexpected Agent environment names: ${[...new Set([...noCheckout.inherited, ...bProof.inherited])].join(", ")}`);
    assert.ok([...noCheckout.pids, ...bProof.pids].every(pid => present(pid)));
    await Promise.all([writeFile(join(noCheckout.cwd, "alpha", "release.fixture"), "ok"), writeFile(join(bProof.cwd, "beta", "release.fixture"), "ok")]);
    const [a, b] = await Promise.all([complete(aId, ({ delivery }) => delivery?.status === "pr_created"), complete(bId, ({ delivery }) => delivery?.status === "pr_created")]);
    for (const [result, side, item] of [[a, "alpha", alpha], [b, "beta", beta]]) {
      const kinds = new Set(result.events.map(event => event.kind));
      for (const kind of ["phase", "log", "diff", "test_result", "usage", "terminal"]) check(kinds.has(kind), `Missing ${kind} event`);
      const summary = result.run.resultSummary;
      assert.deepEqual(summary.diffSummary.files.map(file => file.path), [`${side}/check.txt`]);
      assert.match(summary.testSummary.outputSummary, /clean=true/);
      assert.equal(summary.testSummary.exitCode, 0);
      assert.equal(summary.usage.available, false);
      assert.ok(summary.bundleBytes > 0 && summary.bundleSha256.length === 64);
      assert.ok(result.delivery.headBranch.startsWith("enoia/exec-"));
      assert.equal(git(remote, "rev-parse", result.delivery.headBranch), summary.headCommit);
      assert.equal(git(remote, "log", "-1", "--format=%an", result.delivery.headBranch), "Enoia");
      assert.equal((await query("select count(*)::int as count from external_link where task_id=$1 and resource_type='pull_request' and url=$2", [item.id, result.delivery.prUrl]))[0].count, 1);
      assert.equal(await dbTaskColumn(item.id), binding.inReviewColumnId);
    }
    assert.notEqual(a.delivery.headBranch, b.delivery.headBranch);
    assert.equal(git(repo, "status", "--porcelain"), "");
    assert.equal(git(remote, "rev-parse", "main"), baseCommit);
    const page = await http(`${root}/runs/${aId}/events?afterSeq=1&limit=2`, { user: owner });
    assert.deepEqual(page.events.map(event => event.seq), [2, 3]);
    assert.equal(page.hasMore, true);
    const readSse = async after => {
      const reader = await http(`${root}/runs/${aId}/stream?afterSeq=0`, { user: owner, stream: true,
        headers: { "last-event-id": String(after) } });
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (!buffer.includes("event: run_state")) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
        }
      } finally { await reader.cancel(); }
      check(!buffer.includes(prefix), "Plaintext credential in SSE");
      assert.ok(buffer.includes("event: run_state"));
      return Array.from(buffer.matchAll(/^id: (\d+)$/gm), match => Number(match[1]));
    };
    const firstReplay = await readSse(0);
    assert.deepEqual(firstReplay, a.events.map(event => event.seq));
    assert.deepEqual(await readSse(firstReplay[2]), firstReplay.slice(3));
    assert.equal((await http(`${root}/tasks/${alpha.id}/runs?limit=1`, { user: owner })).runs[0].runId, aId);
    const olderRuns = [randomUUID(), randomUUID()];
    for (const [index, runId] of olderRuns.entries()) {
      await query(`insert into ticket_runs (run_id,workspace_id,project_id,task_id,initiated_by,role,status,snapshot,fence,released_at,created_at)
        select $2,workspace_id,project_id,task_id,initiated_by,role,'succeeded',snapshot || jsonb_build_object('runId',$2::text,'fence',fence + $3::int),
          fence + $3::int,released_at,$4::timestamp from ticket_runs where run_id=$1`, [aId, runId, index + 1, `2000-01-01T00:00:00.00000${index + 1}`]);
    }
    let runCursor = "";
    for (const expected of [aId, olderRuns[1], olderRuns[0]]) {
      const response = await http(`${root}/tasks/${alpha.id}/runs?limit=1${runCursor ? `&cursor=${runCursor}` : ""}`, { user: owner });
      assert.deepEqual(response.runs.map(run => run.runId), [expected]);
      runCursor = response.nextCursor;
    }
    assert.equal(runCursor, null);
    await details(aId, outsider, 403);
    await http(`${root}/runs/${aId}/stream`, { user: outsider, status: 403 });
    await http(`${root}/runs/${aId}/retry-delivery`, { user: outsider, method: "POST", status: 403 });
    stage = "native GitHub webhook preserves Enoia task column and external link";
    const { handlePullRequestOpened } = await import("../apps/api/src/plugins/github/webhooks/pull-request-opened.ts");
    const { handlePullRequestClosed } = await import("../apps/api/src/plugins/github/webhooks/pull-request-closed.ts");
    const { handlePush } = await import("../apps/api/src/plugins/github/webhooks/push.ts");
    await query("insert into integration (id,project_id,type,config) values ($1,$2,'github',$3)", [randomUUID(), project.id,
      JSON.stringify({ installationId: 51, repositoryId: 52, verifiedGithubAccountId: "53", verifiedByUserId: owner.user.id,
        customBranchRegex: "^(?:enoia/)?exec-(\\d+)-" })]);
    for (const eventType of ["pr_opened", "pr_merged", "branch_push"])
      await query("insert into workflow_rule (id,project_id,integration_type,event_type,column_id) values ($1,$2,'github',$3,$4)",
        [randomUUID(), project.id, eventType, binding.doneColumnId]);
    const githubEvent = { installation: { id: 51 }, repository: { id: 52, owner: { login: "enoia" }, name: "step4-fixture" },
      pull_request: { number: a.delivery.prNumber, html_url: a.delivery.prUrl, title: `Exec #${alpha.number ?? 1}`, body: null,
        draft: true, merged: false, user: null, state: "open", head: { ref: a.delivery.headBranch } } };
    await handlePullRequestOpened({ ...githubEvent, action: "opened" });
    await handlePullRequestClosed({ ...githubEvent, action: "closed", pull_request: { ...githubEvent.pull_request, state: "closed", merged: true, merged_at: new Date().toISOString() } });
    const prLinks = await query("select metadata from external_link where task_id=$1 and url=$2", [alpha.id, a.delivery.prUrl]);
    assert.equal(prLinks.length, 1);
    assert.equal(JSON.parse(prLinks[0].metadata).merged, true);
    assert.equal(await dbTaskColumn(alpha.id), binding.inReviewColumnId);
    const pushBranch = branch => handlePush({ ...githubEvent, ref: `refs/heads/${branch}`, repository: { ...githubEvent.repository, html_url: repoUrl } });
    await pushBranch(a.delivery.headBranch);
    assert.equal(await dbTaskColumn(alpha.id), binding.inReviewColumnId);
    assert.equal((await query("select count(*)::int as count from external_link where task_id=$1 and external_id=$2 and resource_type='branch'",
      [alpha.id, a.delivery.headBranch]))[0].count, 1);
    await pushBranch(`exec-${alpha.number}-unmanaged`);
    assert.equal(await dbTaskColumn(alpha.id), binding.inReviewColumnId);

    stage = "PR failure, idempotent retry and human column guard";
    const third = await task("alpha", retryProject);
    const retry = await dispatch(third, managed, { testCommand: command("alpha") }, { user: member });
    const rId = retry.run.runId;
    const failed = await complete(rId, ({ delivery }) => delivery?.status === "failed");
    assert.equal(failed.delivery.errorCode, "GIT_PROVIDER_FAILED");
    assert.ok(Date.parse(failed.delivery.pushedAt));
    assert.equal(git(remote, "rev-parse", `refs/heads/${failed.delivery.headBranch}`), failed.delivery.headCommit);
    await assert.rejects(query("update run_deliveries set fence=0 where delivery_id=$1", [failed.delivery.deliveryId]),
      { code: "23514", constraint: "run_deliveries_fence_check" });
    assert.equal(await dbTaskColumn(third.id), retryBinding.blockedColumnId);
    await rm(join(staging, `${sha256(rId)}-${retry.run.fence}.bundle`));
    const retryRun = (user, status = 200) => http(`${root}/runs/${rId}/retry-delivery`, { user, method: "POST", status });
    const guarded = { ...mock.counters, ...deliveryCalls };
    await writeBinding({ ...retryBinding, baseBranch: "other" }, 200, retryProject);
    assert.equal((await retryRun(owner, 409)).code, "DELIVERY_BINDING_CHANGED");
    await writeBinding(retryBinding, 200, retryProject);
    assert.equal((await retryRun(outsider, 403)).code, "FORBIDDEN");
    assert.equal((await http(`${root}/runs/${aId}/retry-delivery`, { user: member, method: "POST", status: 403 })).code, "FORBIDDEN");
    await query("update workspace_member set role='viewer' where workspace_id=$1 and user_id=$2", [workspace.id, member.user.id]);
    assert.equal((await retryRun(member, 403)).code, "FORBIDDEN");
    await query("update workspace_member set role='member' where workspace_id=$1 and user_id=$2", [workspace.id, member.user.id]);

    stage = "workspace and project archive guards, active SSE disconnect";
    const archivedDispatch = { taskId: third.id, nodeId: managed.nodeId, role: "developer" };
    const scopedStream = `${root}/runs/${rId}/stream?afterSeq=${failed.run.lastAckedSeq}`;
    const verifyArchived = async code => {
      assert.equal((await http(`${root}/runs/dispatch`, { user: owner, body: archivedDispatch, status: 403 })).code, code);
      assert.equal((await writeBinding(retryBinding, 403, retryProject)).code, code);
      assert.equal((await http(`${bindPath(retryProject)}/test-git`, { user: owner, body: {}, status: 403 })).code, code);
      assert.equal((await retryRun(owner, 403)).code, code);
      assert.equal((await http(scopedStream, { user: owner, status: 403 })).code, code);
    };
    delete process.env.ENOIA_CHAT_REPO_ID;
    delete process.env.ENOIA_CHAT_REPO_ROOT;
    await query("update project set archived_at=now() where id=$1", [retryProject.id]);
    await verifyArchived("PROJECT_ARCHIVED");
    await query("update project set archived_at=null where id=$1", [retryProject.id]);
    process.env.ENOIA_CHAT_REPO_ID = repoId;
    process.env.ENOIA_CHAT_REPO_ROOT = repo;
    const activeStream = await http(scopedStream, { user: owner, stream: true, deadline: 19_000 });
    try {
      let message = "";
      const decoder = new TextDecoder();
      while (!message.includes("\n\n")) {
        const { done, value } = await activeStream.read();
        assert.equal(done, false);
        message += decoder.decode(value, { stream: true });
      }
      assert.match(message, /event: run_state/);
      await query("update workspace set archived_at=now() where id=$1", [workspace.id]);
      await verifyArchived("WORKSPACE_ARCHIVED");
      assert.equal((await activeStream.read()).done, true);
    } finally {
      await activeStream.cancel().catch(() => undefined);
      await query("update workspace set archived_at=null where id=$1", [workspace.id]);
    }
    assert.deepEqual({ ...mock.counters, ...deliveryCalls }, guarded);

    stage = "retry without a bundle and concurrent ownership checks";
    await query("update task set column_id=$2, status='done' where id=$1", [third.id, retryBinding.doneColumnId]);
    await query("insert into delivery_projects(workspace_id,project_id,writer_mode,writer_epoch) values($1,$2,'draining',1)",[workspace.id,retryProject.id]);
    const retried = await Promise.all([member, admin, owner].map(user => retryRun(user)));
    assert.equal(retried[0].delivery.status, "pr_created");
    assert.deepEqual(retried[0], retried[1]);
    assert.deepEqual(retried[0], retried[2]);
    assert.equal(retried[0].delivery.pushedAt, failed.delivery.pushedAt);
    assert.equal(retried[0].delivery.errorCode, null);
    assert.equal(mock.counters.injected, 1);
    assert.ok(mock.counters.reused >= 1);
    assert.equal(mock.counters.prPosts, guarded.prPosts);
    assert.equal(deliveryCalls.pushBundleBranch, guarded.pushBundleBranch);
    assert.equal(deliveryCalls.findOrCreatePullRequest, guarded.findOrCreatePullRequest + 1);
    assert.equal(await dbTaskColumn(third.id), retryBinding.doneColumnId);
    assert.equal((await query("select count(*)::int as count from external_link where task_id=$1", [third.id]))[0].count, 1);
    await waitFor("successful uploads are removed while active candidate bundles remain", async () =>
      (await readdir(staging)).every(entry => entry === "candidates") && (await readdir(join(staging, "candidates"))).length === 2);

    await query("update delivery_projects set writer_mode='legacy',writer_epoch=2 where project_id=$1",[retryProject.id]);
    stage = "retry creates a missing PR with no bundle or second push";
    mock.failBeforePrCreation();
    const fourth = await task("beta", retryProject);
    const missingPrRun = (await dispatch(fourth, managed)).run;
    const missingPr = await complete(missingPrRun.runId, ({ delivery }) => delivery?.status === "failed");
    assert.equal(mock.counters.injected, 2);
    assert.equal(missingPr.delivery.errorCode, "GIT_PROVIDER_FAILED");
    await rm(join(staging, `${sha256(missingPrRun.runId)}-${missingPrRun.fence}.bundle`));
    const beforeRetry = { ...deliveryCalls, prPosts: mock.counters.prPosts };
    const recovered = await http(`${root}/runs/${missingPrRun.runId}/retry-delivery`, { user: owner, method: "POST" });
    assert.equal(recovered.delivery.status, "pr_created");
    assert.equal(recovered.delivery.pushedAt, missingPr.delivery.pushedAt);
    assert.equal(git(remote, "rev-parse", `refs/heads/${recovered.delivery.headBranch}`), recovered.delivery.headCommit);
    assert.equal(mock.counters.prPosts, beforeRetry.prPosts + 1);
    assert.equal(deliveryCalls.pushBundleBranch, beforeRetry.pushBundleBranch);

    stage = `hard timeout (${timeoutSec}s), fenced bundle negatives and preserved worktree`;
    const held = await task("hold");
    const began = Date.now();
    const hold = await dispatch(held, personal, { timeoutSec });
    const hId = hold.run.runId;
    const hProof = await proof(personal, "hold");
    const ledger = await personal.adapter.readLedger(hold.run);
    assert.ok(ledger.sessionPgid > 1);
    personal.wire.socket.send(serializeRuntimeFrame({ v: 1, messageId: randomUUID(), traceId: randomUUID(), sessionEpoch: personal.wire.epoch, type: "RUN_EVENT",
      payload: { runId: hId, fence: hold.run.fence, seq: 10_000, kind: "log", data: { message: "out of order fixture" } } }));
    await waitFor("out-of-order event is persisted", async () => (await query("select seq from run_events where run_id=$1 and seq=10000", [hId])).length === 1);
    const gap = await http(`${root}/runs/${hId}/events?afterSeq=9999`, { user: owner });
    assert.deepEqual(gap.events, []);
    assert.ok(gap.lastAckedSeq < 10_000);
    const live = await http(`${root}/runs/${hId}/stream?afterSeq=0`, { user: owner, stream: true });
    const finishLive = (async () => {
      const decoder = new TextDecoder();
      let output = "";
      try {
        while (!output.includes('"status":"timed_out"')) {
          const { value, done } = await live.read();
          if (done) break;
          output += decoder.decode(value, { stream: true });
        }
        assert.ok(output.includes('"status":"timed_out"') && output.includes('"kind":"terminal"'));
      } finally { await live.cancel(); }
    })();
    void finishLive.catch(() => {});
    const fakeBundle = Buffer.from("not a bundle");
    const header = { authorization: `Bearer ${personal.token}`, "content-type": "application/octet-stream", "content-length": String(fakeBundle.byteLength),
      "x-enoia-session-epoch": String(personal.wire.epoch), "x-enoia-run-fence": String(hold.run.fence),
      "x-enoia-head-branch": git(hProof.cwd, "branch", "--show-current"), "x-enoia-head-commit": "f".repeat(40), "x-enoia-bundle-sha256": "0".repeat(64) };
    const upload = (changes, status, bytes = fakeBundle) => http(`/api/runtime/v1/runs/${hId}/bundle`, { node: true, method: "POST", headers: { ...header, ...changes }, body: bytes, status });
    await upload({ authorization: "Bearer invalid" }, 401);
    await upload({ authorization: `Bearer ${managed.token}`, "x-enoia-session-epoch": String(managed.wire.epoch) }, 403);
    assert.equal((await upload({ "x-enoia-session-epoch": String(personal.wire.epoch + 1) }, 409)).code, "CONFLICT_STALE_EPOCH");
    assert.equal((await upload({ "x-enoia-run-fence": String(hold.run.fence + 1) }, 409)).code, "INVALID_STATE");
    assert.equal((await upload({}, 400)).code, "BUNDLE_DIGEST_MISMATCH");
    assert.equal((await upload({ "x-enoia-head-branch": "main" }, 400)).code, "INVALID_HEAD_BRANCH");
    const bundlePath = `/api/runtime/v1/runs/${hId}/bundle`;
    const remoteHttp = await api.app.request(`http://remote.example.invalid${bundlePath}`, { method: "POST", headers: header, body: fakeBundle });
    assert.equal(remoteHttp.status, 403);
    assert.equal((await remoteHttp.json()).code, "HTTPS_REQUIRED");
    const wrongLength = await api.app.request(`http://127.0.0.1${bundlePath}`, { method: "POST", body: fakeBundle,
      headers: { ...header, "content-length": String(fakeBundle.length + 1), "x-enoia-bundle-sha256": sha256(fakeBundle) } });
    assert.equal(wrongLength.status, 400);
    assert.equal((await wrongLength.json()).code, "BUNDLE_LENGTH_MISMATCH");
    const validHeaders = { "x-enoia-bundle-sha256": sha256(fakeBundle) };
    const uploaded = await upload(validHeaders, 201);
    assert.deepEqual(await upload(validHeaders, 201), uploaded);
    const otherBundle = Buffer.alloc(fakeBundle.length, 42);
    assert.equal((await upload({ "x-enoia-bundle-sha256": sha256(otherBundle) }, 409, otherBundle)).code, "CONFLICT_PAYLOAD_MISMATCH");
    const oversized = Buffer.alloc(16 * 1024 * 1024 + 1);
    assert.equal((await upload({ "content-length": String(oversized.length) }, 413, oversized)).code, "BUNDLE_TOO_LARGE");
    assert.equal((await writeBinding({ ...binding, baseBranch: "other" }, 409)).code, "ACTIVE_RUNS_EXIST");
    const finished = await complete(hId, ({ run }) => run.status === "timed_out", (timeoutSec + 15) * 1000);
    await finishLive;
    assert.ok(Date.now() - began >= timeoutSec * 1000 - 600);
    assert.ok(hProof.pids.every(pid => !present(pid)) && !present(-ledger.sessionPgid));
    assert.equal(await personal.adapter.isProcessTreeExited(hold.run), true);
    assert.equal(finished.delivery, null);
    assert.equal(await dbTaskColumn(held.id), binding.blockedColumnId);
    const scene = finished.run.resultSummary;
    assert.equal(git(hProof.cwd, "branch", "--show-current"), scene.branchName);
    assert.deepEqual(scene.diffSummary.files.map(file => file.path), ["hold/check.txt"]);
    assert.equal(git(remote, "for-each-ref", `refs/heads/${scene.branchName}`), "");
    await upload({}, 409);
    await waitFor("terminal without delivery removes the staged bundle", async () => !(await readdir(staging)).includes(`${sha256(hId)}-${hold.run.fence}.bundle`));

    stage = "reviewer and explicit no-delivery completion";
    const reviewing = await task("review");
    assert.equal((await dispatch(reviewing, managed, { role: "reviewer", testCommand: command("review") }, { status: 400 })).code,
      "REVIEWER_TEST_COMMAND_FORBIDDEN");
    assert.equal((await dispatch(reviewing, managed, { role: "reviewer" }, { status: 409 })).code, "INVALID_STATE");
    const unboundProject = await createProject("local-only");
    const localBinding = await bindingFor(unboundProject);
    await writeBinding({ ...localBinding, repoUrl: null, gitAuthMode: null }, 200, unboundProject);
    const localTask = await task("beta", unboundProject);
    const localRun = await dispatch(localTask, managed, { baseCommit, testCommand: "exit 7" });
    const localDone = await complete(localRun.run.runId, ({ run }) => run.status === "succeeded");
    assert.equal(localDone.run.snapshot.deliveryEnabled, false);
    assert.equal(localDone.run.resultSummary.hasCommits, true);
    assert.equal(localDone.run.resultSummary.testSummary.exitCode, 7);
    assert.equal(localDone.delivery, null);
    assert.equal(await dbTaskColumn(localTask.id), localBinding.inReviewColumnId);
    const review = await dispatch(localTask, managed, { role: "reviewer" });
    const done = await complete(review.run.runId, ({ run }) => run.status === "succeeded");
    assert.equal(done.run.snapshot.permissionMode, "reads");
    assert.equal(done.run.snapshot.candidateCommit, localDone.run.resultSummary.headCommit);
    assert.equal(done.run.resultSummary.testSummary, undefined);
    assert.equal(done.delivery, null);
    assert.equal(await dbTaskColumn(localTask.id), localBinding.inReviewColumnId);
    for (const [title, status] of [["cancel", "cancelled"], ["fail", "failed"]]) {
      const item = await task(title);
      const dispatched = await dispatch(item, managed, { baseCommit, timeoutSec: 15 });
      const marker = await proof(managed, title);
      if (title === "cancel") await http(`${root}/runs/${dispatched.run.runId}/cancel`, { user: owner, body: {} });
      const completed = await complete(dispatched.run.runId, ({ run }) => run.status === status);
      assert.equal(completed.delivery, null);
      assert.equal(await dbTaskColumn(item.id), binding.blockedColumnId);
      assert.equal(git(marker.cwd, "branch", "--show-current"), completed.run.resultSummary.branchName);
      assert.equal(git(remote, "for-each-ref", `refs/heads/${completed.run.resultSummary.branchName}`), "");
    }
    stage = "in-flight terminal during drain and failed delivery retry versus switch_v2";
    const cut = (name, status = 200) => http(`/api/enoia/v2/commands/delivery.project.${name}`, { user: owner, status,
      body: { workspaceId: workspace.id, projectId: project.id, idempotencyKey: randomUUID(),
        payload: name === "switch_v2" ? { acknowledgePhaseALegacyTasks: true } : {} } });
    const inFlight = await dispatch(await task("alpha", project, "Concurrent fixture"), managed);
    const runId = inFlight.run.runId;
    const running = await proof(managed, "alpha", runId);
    await cut("begin_drain");
    await writeFile(join(running.cwd, "alpha", "release.fixture"), "ok");
    const staged = await complete(runId, ({ delivery }) => delivery?.status === "pending");
    assert.equal(staged.run.resultSummary.errorCode, undefined);
    await access(join(staging, `${sha256(runId)}-${inFlight.run.fence}.bundle`));
    assert.equal((await cut("inspect")).blockers.pendingLegacyDeliveries, 1);
    assert.equal((await cut("switch_v2", 409)).code, "RECONCILE_REQUIRED");
    const retryStaged = () => http(`${root}/runs/${runId}/retry-delivery`, { user: owner, method: "POST" });
    assert.equal((await retryStaged()).delivery.status, "pr_created");
    await cut("abort_drain");
    beforePush = async () => { throw new GitAdapterError("INVALID_BUNDLE"); };
    const toRetry = await dispatch(await task("beta"), managed);
    const failedPush = await complete(toRetry.run.runId, ({ delivery }) => delivery?.status === "failed");
    assert.equal(failedPush.delivery.pushedAt, null);
    assert.equal(failedPush.delivery.pushAttemptedAt, null);
    beforePush = undefined;
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    afterPush = async () => { entered.resolve(); await resume.promise; throw new GitAdapterError("GIT_TRANSPORT_FAILED"); };
    const retryFailed = () => http(`${root}/runs/${toRetry.run.runId}/retry-delivery`, { user: owner, method: "POST" });
    const pushing = retryFailed();
    try {
      await Promise.race([entered.promise, pushing.then(() => { throw new Error("Retry skipped push"); })]);
      assert.deepEqual(await query("select status,error_code from run_deliveries where run_id=$1", [toRetry.run.runId]), [{ status: "pending", error_code: null }]);
      await cut("begin_drain");
      assert.equal((await cut("switch_v2", 409)).code, "RECONCILE_REQUIRED");
    } finally { resume.resolve(); afterPush = undefined; }
    const uncertain = (await pushing).delivery;
    assert.equal(uncertain.status, "pending");
    assert.equal(uncertain.errorCode, "GIT_TRANSPORT_FAILED");
    assert.equal((await cut("switch_v2", 409)).code, "RECONCILE_REQUIRED");
    assert.ok(Date.parse(uncertain.pushAttemptedAt));
    assert.equal(git(remote, "rev-parse", uncertain.headBranch), uncertain.headCommit);
    await rm(join(staging, `${sha256(toRetry.run.runId)}-${uncertain.fence}.bundle`));
    const resolveBranch = adapter.resolveBaseCommit.bind(adapter);
    adapter.resolveBaseCommit = async () => { throw new GitAdapterError("GIT_PROVIDER_FAILED"); };
    const missingBundle = (await retryFailed()).delivery;
    assert.equal(missingBundle.status, "failed");
    assert.equal(missingBundle.errorCode, "BUNDLE_NOT_STAGED");
    assert.equal(missingBundle.pushAttemptedAt, uncertain.pushAttemptedAt);
    assert.equal((await cut("switch_v2", 409)).code, "RECONCILE_REQUIRED");
    adapter.resolveBaseCommit = resolveBranch;
    const recoveredPush = (await retryFailed()).delivery;
    assert.equal(recoveredPush.status, "pr_created");
    assert.equal(recoveredPush.pushAttemptedAt, null);
    assert.equal((await cut("inspect")).blockers.pendingLegacyDeliveries, 0);
    console.log("PASS drained terminal retains uploaded bundle and retry blocks cutover before remote I/O");
    assert.equal(mock.counters.unauthorized, 0);
    assert.equal(leaks.length, 0);
    console.log(`PASS: Step 4 isolated PostgreSQL (89 migrations), two real Codeg runtimes, controlled Git/PR, SSE, timeout ${timeoutSec}s and security guards`);
  } catch (error) {
    const safe = error instanceof Error && !error.message.includes(prefix) && !error.message.includes(new URL(connectionString).password) ? error.message.split("\n")[0] : "details suppressed";
    const location = error instanceof Error ? /verify-step4-execution\.mjs:(\d+):\d+/.exec(error.stack ?? "")?.[1] : undefined;
    oldConsole.error(`Step 4 verification failed during ${stage}${location ? ` (line ${location})` : ""}: ${safe}`);
    process.exitCode = 1;
  } finally {
    for (const [key, fn] of Object.entries(oldConsole)) console[key] = fn;
    await Promise.allSettled(daemons.map(daemon => daemon.stop()));
    await api?.stopEnoia();
    await stopNative?.();
    await dispatcher?.destroy();
    await Promise.all(servers.map(server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); })));
    await apiPool?.end();
    process.chdir(initialDirectory);
    await rm(directory, { recursive: true, force: true });
  }
}

runSafely(async signal => {
  const { values } = parseArgs({ options: { "timeout-sec": { type: "string", default: "30" }, "verify-previous": { type: "boolean" }, help: { type: "boolean" } } });
  if (values.help) { console.log("pnpm run verify:step4-execution [--timeout-sec 30] [--verify-previous]"); return; }
  const timeoutSec = Number(values["timeout-sec"]);
  check(Number.isInteger(timeoutSec) && timeoutSec >= 3 && timeoutSec <= 120, "--timeout-sec must be between 3 and 120");
  await withVerificationDatabase((url, pool) => verify(signal, url, pool, timeoutSec, values["verify-previous"]));
});
