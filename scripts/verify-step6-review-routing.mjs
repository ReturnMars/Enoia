import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { access, mkdir, mkdtemp, realpath, chmod, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GitAdapterError, GitHubAdapter } from "../packages/git-adapter/dist/index.js";
import { parseRuntimeFrame, serializeRuntimeFrame } from "../packages/protocol/dist/index.js";
import { EventBufferStore, ManagedCodegAdapter, RuntimeDaemonClient } from "../packages/runtime-daemon/dist/index.js";
import { preset } from "../packages/workflow-engine/dist/index.js";
import { withVerificationDatabase } from "./isolated-verification-db.mjs";
import { runSafely, waitFor } from "./local-processes.mjs";

const requireApi = createRequire(new URL("../apps/api/package.json", import.meta.url));
const { getRequestListener } = requireApi("@hono/node-server");
const WebSocket = createRequire(new URL("../packages/runtime-daemon/package.json", import.meta.url))("ws");
const binary = fileURLToPath(new URL("../apps/runtime-core/target/debug/codeg-server", import.meta.url));
const fixture = fileURLToPath(new URL("./fixtures/step6-review-acp.mjs", import.meta.url));
const pat = `ghp_step6_fixture_${randomBytes(20).toString("hex")}`;
const gitEnv = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "core.hooksPath=/dev/null", ...args],
  { encoding: "utf8", env: gitEnv, stdio: ["ignore", "pipe", "ignore"] }).trim();
const sha = value => createHash("sha256").update(value).digest("hex");

export async function verifyReviewRouting(signal, databaseUrl, pool, acceptanceScenario) {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "enoia-step6-")));
  const original = process.cwd();
  const server = createServer();
  const daemons = [];
  const downloads = [];
  let api, apiPool, shutdownWs;
  const query = async (sql, values = []) => (await pool.query(sql, values)).rows;
  try {
    assert.equal((await query("select count(*)::int as count from drizzle.__drizzle_migrations"))[0].count, 89);
    const repoA = join(scratch, "repo-a"), repoB = join(scratch, "repo-b"), bin = join(scratch, "bin");
    await mkdir(bin); await mkdir(repoA);
    await symlink(process.execPath, join(bin, "node"));
    await writeFile(join(bin, "npx"), `#!/bin/sh\nexec "${process.execPath}" "${fixture}"\n`, { mode: 0o700 });
    await chmod(join(bin, "npx"), 0o700);
    git(repoA, "init", "--template=", "-b", "main");
    await writeFile(join(repoA, "candidate.txt"), "baseline\n");
    git(repoA, "add", "candidate.txt");
    git(repoA, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "Base");
    git(scratch, "clone", "--no-local", "--template=", repoA, repoB);
    git(repoB, "remote", "remove", "origin");
    const baseCommit = git(repoA, "rev-parse", "HEAD");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    Object.assign(process.env, { NODE_ENV: "test", DATABASE_URL: databaseUrl, AUTH_SECRET: randomBytes(48).toString("hex"),
      KANEO_API_URL: origin, KANEO_INTERNAL_API_URL: origin, KANEO_CLIENT_URL: origin, CORS_ORIGINS: origin,
      ENOIA_GIT_MASTER_KEY: randomBytes(32).toString("hex"), ENOIA_OFFLINE_SWEEP_INTERVAL_MS: "200" });
    delete process.env.ENOIA_CHAT_REPO_ID;
    delete process.env.ENOIA_CHAT_REPO_ROOT;
    process.chdir(scratch);
    const { createApp } = await import("../apps/api/src/index.ts");
    const { getDatabasePool } = await import("../apps/api/src/database/index.ts");
    const { PgRuntimeSchedulerStore } = await import("../apps/api/src/enoia/pg-store.ts");
    const { initializeWebSocketAdapter, shutdownWebSocketAdapter } = await import("../apps/api/src/ws/index.ts");
    apiPool = getDatabasePool();
    const pushed = new Map();
    const pulls = new Map();
    let failNextPush = false;
    let failNextPr = false;
    const terminalEdits = new Map();
    const heldTerminals = new Map();
    const staging = join(scratch, "staging");
    const github = new GitHubAdapter({ apiBaseUrl: origin });
    const githubRequests = [];
    api = createApp({ directory: staging, adapter: {
      async resolveBaseCommit() { return baseCommit; },
      async pushBundleBranch(input) {
        assert.equal(input.credential.token, pat);
        if (failNextPush) {
          failNextPush = false;
          // Determinate pre-push refusal. A lost remote response is covered in Step 4.
          throw new GitAdapterError("GIT_ACCESS_DENIED");
        }
        const path = join(scratch, `${randomUUID()}.bundle`);
        try {
          await writeFile(path, input.bundle, { mode: 0o600 });
          git(repoA, "bundle", "verify", path);
          assert.equal(git(repoA, "bundle", "list-heads", path).split(" ")[0], input.headCommit);
          assert.equal(git(repoA, "rev-parse", "main"), baseCommit);
          if (pushed.size === 0) assert.throws(() => git(repoB, "cat-file", "-e", `${input.headCommit}^{commit}`));
          await input.beforeRemotePush();
          pushed.set(input.headBranch, input.headCommit);
        } finally { await rm(path, { force: true }); }
      },
      async findOrCreatePullRequest(input) {
        assert.equal(input.credential.token, pat);
        assert.ok(pushed.has(input.headBranch));
        if (acceptanceScenario) return github.findOrCreatePullRequest(input);
        if (failNextPr) {
          failNextPr = false;
          throw new Error("Fixture pull request temporarily unavailable");
        }
        if (!pulls.has(input.headBranch)) pulls.set(input.headBranch, pulls.size + 1);
        const prNumber = pulls.get(input.headBranch);
        return { prNumber, prUrl: `${input.repoUrl}/pull/${prNumber}` };
      },
    } });
    const listener = getRequestListener(api.app.fetch);
    server.on("request", (request, response) => {
      if (acceptanceScenario && request.url?.startsWith("/repos/")) {
        const url = new URL(request.url, origin);
        githubRequests.push({ method: request.method, path: url.pathname });
        if (request.headers.authorization !== `Bearer ${pat}` || url.pathname !== "/repos/enoia/step6-fixture/pulls") {
          response.writeHead(403).end();
          return;
        }
        const record = number => ({ number, html_url: `https://github.com/enoia/step6-fixture/pull/${number}` });
        if (request.method === "GET") {
          const number = pulls.get(url.searchParams.get("head")?.split(":")[1]);
          response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(number ? [record(number)] : []));
        } else if (request.method === "POST") {
          const chunks = [];
          request.on("data", chunk => chunks.push(chunk));
          request.on("end", () => {
            const { head } = JSON.parse(Buffer.concat(chunks));
            if (!pushed.has(head)) return response.writeHead(409).end();
            const number = pulls.get(head) ?? pulls.size + 1;
            pulls.set(head, number);
            response.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify(record(number)));
          });
        } else response.writeHead(405).end();
        return;
      }
      if (request.url?.endsWith("/candidate-bundle")) {
        assert.ok(!JSON.stringify(request.headers).includes(pat));
        response.on("finish", () => downloads.push({ url: request.url, status: response.statusCode }));
      }
      listener(request, response);
    });
    api.injectWebSocket(server);
    await initializeWebSocketAdapter(); shutdownWs = shutdownWebSocketAdapter;
    api.startEnoia();
    let owner;
    const http = async (path, { body, method = body === undefined ? "GET" : "POST", status = 200, auth = owner?.token, headers = {}, binary = false } = {}) => {
      const response = await fetch(`${origin}${path}`, { method, headers: { origin,
        ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
      assert.ok([status].flat().includes(response.status), `${method} ${path}: expected ${status}, got ${response.status}`);
      if (binary) return { bytes: Buffer.from(await response.arrayBuffer()), digest: response.headers.get("x-enoia-bundle-sha256") };
      const raw = await response.text();
      assert.ok(!raw.includes(pat));
      return raw ? JSON.parse(raw) : null;
    };
    const register = name => http("/api/auth/sign-up/email", { auth: null, body: { email: `${name}@example.invalid`, name, password: randomBytes(20).toString("hex") } });
    owner = await register("review-owner");
    const outsider = await register("review-outsider");
    const workspace = await http("/api/auth/organization/create", { body: { name: "Review routing", slug: "review-routing" } });
    const restricted = await register("review-restricted");
    await query("insert into workspace_member (id,workspace_id,user_id,role,joined_at) values ($1,$2,$3,'member',now())",
      [randomUUID(), workspace.id, restricted.user.id]);
    await query("insert into workspace_member_access (id,workspace_id,user_id,project_access) values ($1,$2,$3,'selected')",
      [randomUUID(), workspace.id, restricted.user.id]);
    const root = `/api/enoia/v1/workspaces/${workspace.id}`;
    const startNode = async (name, repo, { auth, visibility = "team" } = {}) => {
      const registryId = `step6-${name}`;
      const agent = `custom:${registryId}`;
      const registered = await http(`${root}/runtimes`, { auth, status: 201, body: { name, visibility, deploymentKind: "local" } });
      const nodeId = registered.node.nodeId;
      const wire = { starts: [], frameBytes: new Map(), epoch: 0 };
      const adapter = new ManagedCodegAdapter({ binary, ledgerDirectory: join(scratch, nodeId), groupBoundAgent: agent, isolateWorktree: true,
        agentPath: `${bin}:${gitEnv.PATH}`, prepare: post => post("acp_save_custom_agent", { params: { registryId, name, distributionKind: "npx",
          supportsMcp: false, spec: { npx: { package: "enoia-step6-fixture", cmd: "node", args: [fixture] } } } }) });
      const client = new RuntimeDaemonClient({ token: registered.token, nodeId, agents: [agent], maxConcurrency: 1, adapter, pollIntervalMs: 75,
        controlPlaneWsUrl: `wss://127.0.0.1:${server.address().port}/api/runtime/v1/ws`, controlPlaneHttpUrl: origin,
        repositories: new Map([["review-repo", { root: repo, allowedRoot: scratch }]]), eventBuffer: new EventBufferStore(join(scratch, nodeId, "events")),
        websocketFactory: (_url, options) => {
          const socket = new WebSocket(`${origin.replace(/^http/, "ws")}/api/runtime/v1/ws`, options);
          const send = socket.send.bind(socket);
          socket.send = (value, ...args) => {
            if (typeof value !== "string") return send(value, ...args);
            const frame = parseRuntimeFrame(value);
            if (frame.type === "RUN_EVENT" && frame.payload.kind === "terminal") {
              if (heldTerminals.has(frame.payload.runId)) {
                heldTerminals.set(frame.payload.runId, frame);
                return;
              }
              const snapshot = wire.starts.find(item => item.runId === frame.payload.runId);
              const edit = snapshot && terminalEdits.get(`${snapshot.taskId}:${snapshot.role}`);
              if (edit) value = serializeRuntimeFrame({ ...frame, payload: { ...frame.payload, data: edit(frame.payload.data) } });
            }
            return send(value, ...args);
          };
          wire.socket = socket;
          socket.on("message", value => {
            const frame = parseRuntimeFrame(value);
            if (frame.type === "WELCOME") wire.epoch = frame.sessionEpoch;
            if (frame.type === "RESUME_ACK") wire.ready = true;
            if (frame.type === "RUN_START") {
              assert.ok(!JSON.stringify(frame.payload).includes(pat));
              wire.starts.push(frame.payload.snapshot);
              wire.frameBytes.set(frame.payload.runId, value.byteLength);
            }
          });
          return socket;
        },
      });
      daemons.push(client); client.start();
      await waitFor(`${name} RESUME_ACK`, () => wire.ready);
      return { nodeId, token: registered.token, wire, agent, adapter };
    };
    const nodeA = await startNode("codex", repoA), nodeB = await startNode("claude_code", repoB);
    const project = async (name, options = {}, delivery = true) => {
      const item = await http("/api/project", { body: { workspaceId: workspace.id, name, slug: name, icon: "folder" } });
      const columns = await http(`/api/column/${item.id}`);
      const by = slug => columns.find(column => column.slug === slug).id;
      const blocked = await http(`/api/column/${item.id}`, { body: { name: "Blocked" } });
      const acceptance = await http(`/api/column/${item.id}`, { body: { name: "Human Acceptance" } });
      const binding = { repoId: "review-repo", baseBranch: "main", readyColumnId: by("to-do"), inProgressColumnId: by("in-progress"),
        inReviewColumnId: by("in-review"), doneColumnId: by("done"), blockedColumnId: blocked.id, humanAcceptanceColumnId: acceptance.id };
      await http(`${root}/projects/${item.id}/binding`, { method: "PUT", body: { ...binding,
        ...(delivery ? { repoUrl: "https://github.com/enoia/step6-fixture", gitAuthMode: "pat", gitAuthToken: pat } : {}) } });
      await http(`${root}/projects/${item.id}/workflow`, { method: "PUT", body: { templateKey: "custom", config: { ...preset("fast"), ...options } } });
      return { ...item, ...binding };
    };
    const task = (project, title) => http(`/api/task/${project.id}`, { body: { title, description: "Isolated review fixture", status: "to-do", priority: "medium" } });
    const workflow = (task, options) => http(`${root}/tasks/${task.id}/workflow-state`, options);
    const column = async task => (await query("select column_id from task where id=$1", [task.id]))[0].column_id;
    const taskRuns = async task => (await http(`${root}/tasks/${task.id}/runs`)).runs;
    const dispatch = (task, node, role = "developer", status = 201) => http(`${root}/runs/dispatch`, { status,
      body: { taskId: task.id, nodeId: node.nodeId, role, agent: node.agent, baseCommit, timeoutSec: 30 } });
    const until = (label, item, predicate) => waitFor(label, async () => { const result = await workflow(item); return predicate(result) ? result : null; }, 45_000);
    const acceptance = (item, project) => waitFor("Human Acceptance", async () => await column(item) === project.humanAcceptanceColumnId, 45_000);
    const getBundle = (run, token, headers, status, binary = false) => http(`/api/runtime/v1/runs/${run.runId}/candidate-bundle`,
      { auth: token, status, binary, headers });
    const stagedPath = id => join(staging, "candidates", `${id}.bundle`);
    const acceptanceView = (item, options) => http(`${root}/tasks/${item.id}/acceptance`, options);
    const decide = async (item, action, extra = {}) => {
      const view = await acceptanceView(item);
      return http(`${root}/tasks/${item.id}/acceptance/${action}`, { body: { candidateId: view.currentCandidate.candidateId,
        expectedStatusRevision: view.task.statusRevision, ...extra } });
    };
    if (acceptanceScenario) return await acceptanceScenario({ query, http, owner, outsider, restricted, workspace, root, origin,
      nodeA, nodeB, project, task, dispatch, until, workflow, acceptance, acceptanceView, stagedPath, githubRequests, pulls, pushed, pat, baseCommit,
      taskRuns, column, scratch, startPersonalNode: (name, auth) => startNode(name, repoA, { auth, visibility: "personal" }) });

    const fast = await project("fast");
    const heterogeneous = await task(fast, "heterogeneous");
    const source = await dispatch(heterogeneous, nodeA);
    const offered = await waitFor("heterogeneous reviewer started", () => nodeB.wire.starts.find(snapshot => snapshot.taskId === heterogeneous.id && snapshot.role === "reviewer"), 35_000)
      .catch(async error => {
        const state = await workflow(heterogeneous);
        const statuses = (await taskRuns(heterogeneous)).map(run => ({ role: run.role, status: run.status, delivery: run.delivery?.status,
          deliveryError: run.delivery?.errorCode, errorCode: run.resultSummary?.errorCode, hasCommits: run.resultSummary?.hasCommits }));
        throw new Error(`${error.message}; ${JSON.stringify({ statuses, waitingReason: state.workflowState.waitingReason, candidate: state.currentCandidate?.status })}`);
      });
    const active = await workflow(heterogeneous);
    const candidate = active.currentCandidate;
    assert.equal(await column(heterogeneous), fast.inReviewColumnId);
    assert.equal(candidate.sourceRunId, source.run.runId);
    assert.ok(candidate.deliveryId && candidate.bundleSha256 && candidate.sourceSessionId);
    assert.equal((await http(`${root}/runs/${source.run.runId}`)).delivery.status, "pr_created");
    assert.equal(offered.permissionMode, "reads");
    assert.equal(offered.testCommand, undefined);
    assert.equal(offered.deliveryEnabled, false);
    assert.equal(offered.heterogeneousFallback, false);
    assert.equal(offered.baseCommit, candidate.baseCommit);
    const headers = { "x-enoia-run-fence": String(offered.fence), "x-enoia-bundle-sha256": candidate.bundleSha256, "x-enoia-session-epoch": String(nodeB.wire.epoch) };
    await getBundle(offered, null, headers, 401);
    await getBundle(offered, nodeA.token, headers, 403);
    await getBundle(offered, nodeB.token, { ...headers, "x-enoia-run-fence": String(offered.fence + 1) }, 409);
    await getBundle(offered, nodeB.token, { ...headers, "x-enoia-session-epoch": String(nodeB.wire.epoch + 1) }, 409);
    await getBundle(offered, nodeB.token, { ...headers, "x-enoia-bundle-sha256": "a".repeat(64) }, 409);
    await getBundle(source.run, nodeA.token, { ...headers, "x-enoia-run-fence": String(source.run.fence) }, 403);
    const bundle = await getBundle(offered, nodeB.token, headers, 200, true);
    assert.equal(bundle.digest, candidate.bundleSha256);
    assert.equal(sha(bundle.bytes), bundle.digest);
    await waitFor("daemon imported missing commit", () => {
      try { return git(repoB, "cat-file", "-t", candidate.headCommit) === "commit"; } catch { return false; }
    });
    assert.ok(downloads.filter(item => item.status === 200 && item.url.includes(offered.runId)).length >= 2);
    await assert.rejects(query("update task_candidates set bundle_bytes=null where candidate_id=$1", [candidate.candidateId]),
      { code: "23514", constraint: "task_candidates_bundle_pair_check" });
    await assert.rejects(query("update task_candidates set bundle_bytes=16777217 where candidate_id=$1", [candidate.candidateId]),
      { code: "23514", constraint: "task_candidates_bundle_bytes_check" });
    await query("update ticket_runs set snapshot=jsonb_set(snapshot,'{role}',to_jsonb('qa'::text)) where run_id=$1", [offered.runId]);
    try { await getBundle(offered, nodeB.token, headers, 409); }
    finally { await query("update ticket_runs set snapshot=jsonb_set(snapshot,'{role}',to_jsonb('reviewer'::text)) where run_id=$1", [offered.runId]); }
    await query("update project set archived_at=now() where id=$1", [fast.id]);
    try {
      assert.equal((await getBundle(offered, nodeB.token, headers, 403)).code, "PROJECT_ARCHIVED");
      assert.equal((await workflow(heterogeneous, { auth: restricted.token, status: 403 })).code, "FORBIDDEN");
      assert.equal((await workflow(heterogeneous, { status: 403 })).code, "PROJECT_ARCHIVED");
    } finally { await query("update project set archived_at=null where id=$1", [fast.id]); }

    const otherWorkspace = await http("/api/auth/organization/create", { auth: outsider.token, body: { name: "Other tenant", slug: "other-tenant" } });
    const otherRoot = `/api/enoia/v1/workspaces/${otherWorkspace.id}`;
    const otherProject = await http("/api/project", { auth: outsider.token, body: { workspaceId: otherWorkspace.id, name: "Unbound", slug: "unbound", icon: "folder" } });
    const otherTask = await http(`/api/task/${otherProject.id}`, { auth: outsider.token,
      body: { title: "Legacy payload validation", description: "Synthetic", status: "to-do", priority: "medium" } });
    const otherNode = await http(`${otherRoot}/runtimes`, { auth: outsider.token, status: 201,
      body: { name: "Other tenant", visibility: "team", deploymentKind: "local" } });
    const legacy = { taskId: otherTask.id, nodeId: otherNode.node.nodeId, role: "developer", repoId: "review-repo",
      baseCommit, promptBundle: "Legacy fixture", allowedPathsHint: [], timeoutSec: 30 };
    for (const [field, value] of Object.entries({ candidateId: candidate.candidateId, candidateCommit: candidate.headCommit,
      candidateBundleSha256: candidate.bundleSha256, sourceRunId: candidate.sourceRunId, heterogeneousFallback: false })) {
      await http(`${otherRoot}/runs/dispatch`, { auth: outsider.token, status: 400, body: { ...legacy, [field]: value } });
    }
    await http(`${otherRoot}/runs/dispatch`, { auth: outsider.token, status: 400, body: { ...legacy, candidateId: randomUUID() } });
    const { nodeId: otherNodeId, ...legacySnapshot } = legacy;
    const store = new PgRuntimeSchedulerStore();
    for (const role of ["developer", "architect", "reviewer", "qa"]) {
      await assert.rejects(store.createQueuedRun({ nodeId: otherNodeId, actorUserId: outsider.user.id,
        snapshot: { ...legacySnapshot, role, projectId: otherProject.id, runId: randomUUID(), candidateId: candidate.candidateId } }),
      { code: "INVALID_STATE", detail: "Candidate fields require a bound review run" });
    }
    assert.equal((await query("select count(*)::int as count from ticket_runs where task_id=$1", [otherTask.id]))[0].count, 0);
    assert.equal((await workflow(heterogeneous)).currentCandidate.status, "in_review");
    await writeFile(join(scratch, "release-heterogeneous"), "ok");
    await acceptance(heterogeneous, fast);
    const { reviews: [review] } = await workflow(heterogeneous);
    assert.equal(review.verdict, "approve"); assert.equal(review.sessionIsolated, true);
    assert.notEqual(review.reviewerSessionId, candidate.sourceSessionId);
    assert.equal(review.heterogeneous, true); assert.equal(review.heterogeneousFallback, false);
    await assert.rejects(query("update candidate_reviews set task_id=$1 where review_id=$2", [randomUUID(), review.reviewId]),
      { code: "23503", constraint: "candidate_reviews_task_id_task_id_fk" });
    assert.equal((await taskRuns(heterogeneous)).length, 2);
    assert.equal((await taskRuns(heterogeneous)).find(run => run.role === "reviewer").acpSessionId, review.reviewerSessionId);
    await workflow(heterogeneous, { auth: outsider.token, status: 403 });
    assert.equal((await http(`/api/task/status/${heterogeneous.id}`, { method: "PUT", body: { status: "done" }, status: 409 })).code, "ACCEPTANCE_COMMAND_REQUIRED");
    await decide(heterogeneous, "approve");
    await until("human acceptance recorded", heterogeneous, state => state.currentCandidate.status === "accepted");
    await waitFor("accepted bundle removed", () => access(stagedPath(candidate.candidateId)).then(() => false, error => error.code === "ENOENT"));
    console.log("PASS heterogeneous real Codeg, cross-node verified bundle, download RBAC/fence/epoch, Fast acceptance and human-only Done");

    await http(`${root}/runtimes/${nodeB.nodeId}/drain`, { method: "POST" });
    const fallback = await task(fast, "fallback");
    await dispatch(fallback, nodeA);
    await acceptance(fallback, fast);
    const [downgrade] = (await workflow(fallback)).reviews;
    assert.equal(downgrade.sessionIsolated, true); assert.equal(downgrade.heterogeneousFallback, true); assert.equal(downgrade.heterogeneous, false);
    const strictProject = await project("strict", { requireHeterogeneousReview: true });
    const strict = await task(strictProject, "strict");
    await dispatch(strict, nodeA);
    await until("strict node wait", strict, state => state.workflowState.waitingReason === "HETEROGENEOUS_NODE_REQUIRED");
    assert.equal((await dispatch(strict, nodeA, "reviewer", 409)).code, "HETEROGENEOUS_NODE_REQUIRED");
    assert.equal((await taskRuns(strict)).length, 1);
    console.log("PASS explicit single-model fallback and strict manual 409");

    for (const title of ["missing", "malformed", "contradiction"]) {
      const item = await task(fast, title);
      await dispatch(item, nodeA);
      const result = await until(`${title} review rejected`, item, state => state.workflowState.waitingReason === "REVIEW_PARSE_FAILED");
      assert.equal(result.reviews[0].verdict, "parse_failed");
      assert.equal(await column(item), fast.blockedColumnId);
      assert.equal((await taskRuns(item)).length, 2);
    }
    const collision = await task(fast, "session-collision");
    const marker = join(scratch, "force-session-collision");
    await writeFile(marker, "fixture");
    try {
      await dispatch(collision, nodeA);
      const result = await until("reused ACP session rejected", collision, state => state.workflowState.waitingReason === "REVIEW_SESSION_NOT_ISOLATED");
      assert.equal(result.reviews[0].verdict, "failed");
      assert.equal(result.reviews[0].sessionIsolated, false);
      assert.equal(result.reviews[0].reviewerSessionId, result.currentCandidate.sourceSessionId);
      assert.equal(await column(collision), fast.blockedColumnId);
      assert.equal((await taskRuns(collision)).length, 2);
    } finally { await rm(marker, { force: true }); }
    const rework = await task(fast, "p0");
    await dispatch(rework, nodeA);
    const stopped = await until("third P0 trips breaker", rework, state => state.workflowState.circuitBreakerTripped);
    assert.equal(stopped.workflowState.autoReviewRejectCount, 3); assert.equal(stopped.workflowState.humanRejectCount, 0);
    assert.equal(stopped.workflowState.circuitBreakerReason, "AUTO_REVIEW_P0_LIMIT_EXCEEDED");
    assert.equal(await column(rework), fast.blockedColumnId);
    assert.equal(stopped.candidates.length, 3);
    for (const entry of stopped.candidates.slice(1)) assert.equal(entry.status, "superseded");
    for (const entry of stopped.candidates.slice(1)) await assert.rejects(access(stagedPath(entry.candidateId)), { code: "ENOENT" });
    assert.deepEqual(stopped.reviews.map(entry => entry.reviewRound), [3, 2, 1]);
    assert.ok(stopped.reviews.every(entry => entry.p0Count === 1 && entry.verdict === "request_changes"));
    await delay(600);
    assert.equal((await taskRuns(rework)).length, 6);
    const reworkTimeline = (await acceptanceView(rework)).timeline;
    assert.equal(reworkTimeline.filter(event => event.kind === "auto_rework_requested").length, 2);
    assert.equal(reworkTimeline.filter(event => event.kind === "rework_run" && event.source === "auto_review").length, 2);
    assert.equal(reworkTimeline.find(event => event.kind === "circuit_breaker")?.reason, "AUTO_REVIEW_P0_LIMIT_EXCEEDED");
    console.log("PASS fail-closed output and ACP session collision, two automatic reworks, third P0 stops dispatch, superseded bundles cleaned");

    const standard = await project("standard", { autoQaAfterReview: true });
    const qa = await task(standard, "standard");
    await dispatch(qa, nodeA);
    await acceptance(qa, standard);
    assert.deepEqual((await workflow(qa)).reviews.map(item => [item.role, item.verdict]), [["qa", "pass"], ["reviewer", "approve"]]);
    assert.equal((await taskRuns(qa)).length, 3);
    const manualProject = await project("manual", { autoReviewOnInReview: false });
    const manual = await task(manualProject, "manual");
    await dispatch(manual, nodeA);
    const manualCandidate = (await until("manual candidate", manual, state => state.currentCandidate?.status === "pending_review")).currentCandidate;
    const largeDiff = { baseCommit, totalFiles: 216, totalAdditions: 216, totalDeletions: 0,
      patchSummary: "🧪\"\\\n".repeat(7200), files: Array.from({ length: 216 }, (_, index) => ({
        path: `src/${index}-${"界".repeat(80)}.ts`, status: "modified", additions: 1, deletions: 0 })) };
    const largeTest = { command: "fixture", passed: true, exitCode: 0, outputSummary: "界\"\n".repeat(7500) };
    assert.ok(Buffer.byteLength(JSON.stringify({ largeDiff, largeTest })) > 150 * 1024);
    await query("update task_candidates set diff_summary=$1, test_summary=$2, handoff_summary=$3 where candidate_id=$4",
      [JSON.stringify(largeDiff), JSON.stringify(largeTest), "🧪".repeat(2048), manualCandidate.candidateId]);
    const manuallyStarted = await dispatch(manual, nodeA, "reviewer");
    assert.equal(await column(manual), manualProject.inReviewColumnId);
    assert.equal(manuallyStarted.snapshot.candidateCommit, (await workflow(manual)).currentCandidate.headCommit);
    assert.ok(!("promptBundle" in manuallyStarted.snapshot) && !("testCommand" in manuallyStarted.snapshot));
    const largeFrame = await waitFor("bounded candidate RUN_START", () => nodeA.wire.starts.find(item => item.runId === manuallyStarted.run.runId));
    const hint = JSON.parse(largeFrame.promptBundle).untrustedTaskData.candidate;
    assert.ok(nodeA.wire.frameBytes.get(manuallyStarted.run.runId) < 64 * 1024);
    assert.ok(Buffer.byteLength(JSON.stringify(hint)) <= 24 * 1024);
    assert.ok(hint.handoffTruncated && hint.diffSummary.filesTruncated && hint.diffSummary.patchTruncated && hint.testSummary.outputTruncated);
    await writeFile(join(scratch, "release-manual"), "ok");
    await acceptance(manual, manualProject);
    console.log("PASS Standard QA pipeline and manual reviewer stays In Review");

    await http(`${root}/runtimes/${nodeB.nodeId}/resume`, { method: "POST" });
    await acceptance(strict, strictProject);

    const retry = await task(manualProject, "retry-without-bundle");
    failNextPr = true;
    const retryRun = (await dispatch(retry, nodeA)).run;
    const failedPr = await waitFor("PR failed after push", async () => {
      const run = await http(`${root}/runs/${retryRun.runId}`);
      return run.delivery?.status === "failed" && run.delivery.pushedAt ? run.delivery : null;
    });
    const staged = join(staging, `${sha(retryRun.runId)}-${retryRun.fence}.bundle`);
    await access(staged);
    await rm(staged);
    assert.equal(await column(retry), manualProject.blockedColumnId);
    const { delivery: recovered } = await http(`${root}/runs/${retryRun.runId}/retry-delivery`, { method: "POST" });
    assert.equal(recovered.status, "pr_created");
    assert.equal(recovered.pushedAt, failedPr.pushedAt);
    assert.equal((await http(`${root}/runs/${retryRun.runId}`)).delivery.status, "pr_created");
    const { currentCandidate: recoveredCandidate } = await workflow(retry);
    assert.equal(recoveredCandidate.deliveryId, recovered.deliveryId);
    assert.equal(recoveredCandidate.bundleSha256, null);
    assert.equal(recoveredCandidate.bundleBytes, null);
    assert.equal(await column(retry), manualProject.blockedColumnId);
    assert.equal((await taskRuns(retry)).length, 1);

    const pushRetry = await task(manualProject, "retry-after-push-failure");
    failNextPush = true;
    const { run: pushRun } = await dispatch(pushRetry, nodeA);
    const failedPush = await waitFor("initial push failed", async () => {
      const { delivery } = await http(`${root}/runs/${pushRun.runId}`);
      return delivery?.status === "failed" ? delivery : null;
    });
    assert.equal(failedPush.errorCode, "GIT_ACCESS_DENIED");
    assert.equal(failedPush.pushedAt, null);
    assert.equal(await column(pushRetry), manualProject.blockedColumnId);
    assert.equal((await workflow(pushRetry)).currentCandidate, null);
    const pushStaged = join(staging, `${sha(pushRun.runId)}-${pushRun.fence}.bundle`);
    await access(pushStaged);
    const { delivery: retriedPush } = await http(`${root}/runs/${pushRun.runId}/retry-delivery`, { method: "POST" });
    assert.equal(retriedPush.status, "pr_created");
    assert.ok(retriedPush.pushedAt);
    const pushCandidate = (await workflow(pushRetry)).currentCandidate;
    assert.equal(pushCandidate.deliveryId, retriedPush.deliveryId);
    assert.equal(pushCandidate.sourceRunId, pushRun.runId);
    assert.equal(pushCandidate.status, "pending_review");
    const retainedPushBundle = await readFile(stagedPath(pushCandidate.candidateId));
    assert.equal(pushCandidate.bundleSha256, sha(retainedPushBundle));
    assert.equal(pushCandidate.bundleBytes, retainedPushBundle.length);
    await assert.rejects(access(pushStaged), { code: "ENOENT" });
    await http(`${root}/runs/${pushRun.runId}/retry-delivery`, { method: "POST" });
    assert.deepEqual((await workflow(pushRetry)).candidates.map(item => item.candidateId), [pushCandidate.candidateId]);
    assert.equal(await column(pushRetry), manualProject.blockedColumnId);
    assert.equal((await taskRuns(pushRetry)).length, 1);
    console.log("PASS retry after initial push failure creates exactly one candidate and keeps its verified bundle without rerouting");

    const zeroRework = await task(fast, "zero-commit-rework");
    await dispatch(zeroRework, nodeA);
    const zeroResult = await until("zero-commit rework blocked", zeroRework, state => state.workflowState.waitingReason === "REWORK_NO_NEW_CANDIDATE");
    assert.equal(zeroResult.currentCandidate.status, "changes_requested");
    assert.ok(zeroResult.workflowState.pendingReworkContext);
    assert.equal(zeroResult.workflowState.autoReviewRejectCount, 1);
    assert.equal((await taskRuns(zeroRework)).length, 3);
    assert.equal(await column(zeroRework), fast.blockedColumnId);
    await query("update task set column_id=$1,status='in-review' where id=$2", [fast.inReviewColumnId, zeroRework.id]);
    const rejected = await workflow(zeroRework);
    assert.deepEqual(rejected.availableDispatchRoles, []);
    assert.deepEqual(rejected.eligibleReviewNodes, []);
    await dispatch(zeroRework, nodeA, "reviewer", 409);
    await dispatch(zeroRework, nodeA, "qa", 409);

    const noDelivery = await project("no-delivery", { autoReviewOnInReview: false, autoReworkOnReject: false }, false);
    const artifactError = await task(manualProject, "artifact-error");
    terminalEdits.set(`${artifactError.id}:developer`, data => ({ ...data, errorCode: "BUNDLE_UPLOAD_FAILED" }));
    await dispatch(artifactError, nodeA);
    await waitFor("succeeded terminal with artifact error moves to Blocked", async () => await column(artifactError) === manualProject.blockedColumnId);
    const [artifactRun] = await taskRuns(artifactError);
    assert.equal(artifactRun.status, "succeeded");
    assert.ok(artifactRun.releasedAt);
    assert.equal(artifactRun.resultSummary.errorCode, "BUNDLE_UPLOAD_FAILED");
    assert.equal((await workflow(artifactError)).currentCandidate, null);

    const sameSha = await task(noDelivery, "same-sha");
    terminalEdits.set(`${sameSha.id}:developer`, data => ({ ...data, hasCommits: true, headCommit: baseCommit.toUpperCase() }));
    await dispatch(sameSha, nodeA);
    await waitFor("uppercase base SHA cannot become a candidate", async () => await column(sameSha) === noDelivery.blockedColumnId);
    assert.equal((await workflow(sameSha)).currentCandidate, null);

    const readerError = await task(noDelivery, "reader-error");
    terminalEdits.set(`${readerError.id}:reviewer`, data => ({ ...data, errorCode: "FIXTURE_REVIEW_ERROR" }));
    await dispatch(readerError, nodeA);
    await until("reader error candidate ready", readerError, state => state.currentCandidate?.status === "pending_review");
    await dispatch(readerError, nodeA, "reviewer");
    const readerFailed = await until("reader error exits active review", readerError, state => state.workflowState.waitingReason === "FIXTURE_REVIEW_ERROR");
    assert.equal(readerFailed.currentCandidate.status, "review_failed");
    assert.equal(readerFailed.reviews.length, 0);
    assert.equal(await column(readerError), noDelivery.inReviewColumnId);

    const reject = await task(noDelivery, "human-rejected-rework");
    await dispatch(reject, nodeA);
    await until("human rejection candidate ready", reject, state => state.currentCandidate?.status === "pending_review");
    await dispatch(reject, nodeA, "reviewer");
    await acceptance(reject, noDelivery);
    await decide(reject, "reject", { reason: "Missing fixture regression fix", autoDispatchRework: false });
    assert.equal((await workflow(reject)).currentCandidate.status, "human_rejected");
    await writeFile(join(scratch, "skip-human-rework-changes"), "ok");
    const { run: humanReworkRun } = await dispatch(reject, nodeA);
    const finishedRework = await waitFor("human-rejected rework releases lock", async () => {
      const { run: item } = await http(`${root}/runs/${humanReworkRun.runId}`);
      return item.releasedAt ? item : null;
    });
    assert.equal(finishedRework.status, "succeeded", finishedRework.resultSummary?.errorCode);
    assert.equal(finishedRework.resultSummary.hasCommits, false);
    const rejectedRework = await workflow(reject);
    assert.equal(rejectedRework.workflowState.waitingReason, "REWORK_NO_NEW_CANDIDATE");
    assert.equal(await column(reject), noDelivery.blockedColumnId);
    assert.equal(rejectedRework.currentCandidate.status, "human_rejected");
    assert.equal(rejectedRework.workflowState.humanRejectCount, 1);
    assert.equal(rejectedRework.workflowState.autoReviewRejectCount, 0);

    for (const releaseSource of ["daemon_resume", "human"]) {
      const item = await task(noDelivery, `review-lock-${releaseSource}`);
      await dispatch(item, nodeA);
      await until("lock fixture candidate ready", item, state => state.currentCandidate?.status === "pending_review");
      const { run } = await dispatch(item, nodeA, "reviewer");
      heldTerminals.set(run.runId, null);
      const frame = await waitFor("real Codeg reviewer stopped, terminal held", () => heldTerminals.get(run.runId));
      const { processTreeExitedAt, acpSessionId } = frame.payload.data;
      assert.ok(processTreeExitedAt && acpSessionId);
      assert.equal((await workflow(item)).currentCandidate.status, "in_review");
      const session = { nodeId: nodeA.nodeId, sessionEpoch: nodeA.wire.epoch };
      const now = new Date();
      if (releaseSource === "daemon_resume") {
        await store.reconcileSession(session, [{ runId: run.runId, fence: run.fence, localExecId: null,
          lastSeq: frame.payload.seq, state: "stopped", processAlive: false, processTreeExitedAt }], now, now);
      } else {
        await store.reconcileSession(session, [], now, now);
        const locked = (await taskRuns(item)).find(entry => entry.runId === run.runId);
        assert.equal(locked.status, "reconcile_required");
        assert.equal(locked.releasedAt, null);
        assert.equal((await workflow(item)).currentCandidate.status, "in_review");
        await http(`${root}/runs/${run.runId}/release`, { body: { reason: "Fixture process tree confirmed stopped", confirmedIsolated: true } });
      }
      const released = await workflow(item);
      assert.equal(released.currentCandidate.status, "review_failed");
      assert.equal(released.workflowState.waitingReason, releaseSource === "daemon_resume" ? "RUN_RECONCILED" : "RUN_LOCK_RELEASED");
      heldTerminals.delete(run.runId);
      nodeA.wire.socket.send(serializeRuntimeFrame(frame));
      const replayed = await waitFor("late reviewer terminal acknowledged", async () => {
        const entry = (await taskRuns(item)).find(entry => entry.runId === run.runId);
        return entry.lastAckedSeq >= frame.payload.seq ? entry : null;
      });
      assert.ok(replayed.releasedAt);
      assert.equal(replayed.acpSessionId, releaseSource === "daemon_resume" ? acpSessionId : null);
      const afterReplay = await workflow(item);
      assert.equal(afterReplay.currentCandidate.status, "review_failed");
      assert.equal(afterReplay.reviews.length, 0);
      assert.equal(afterReplay.workflowState.autoReviewRejectCount, 0);
      assert.equal((await taskRuns(item)).length, 2);
      assert.equal(await column(item), noDelivery.inReviewColumnId);
    }
    console.log("PASS human-rejected zero-commit rework and interrupted reviewer release without stage routing");

    const reused = await task(noDelivery, "historical-session");
    await dispatch(reused, nodeA);
    const beforeReuse = await until("historical session first candidate", reused, state => state.currentCandidate?.status === "pending_review");
    await dispatch(reused, nodeA, "reviewer");
    await until("first historical session rejected for P0", reused, state => state.currentCandidate?.status === "changes_requested");
    await dispatch(reused, nodeA);
    await until("historical session second candidate", reused, state => state.currentCandidate?.status === "pending_review" &&
      state.currentCandidate.candidateId !== beforeReuse.currentCandidate.candidateId);
    terminalEdits.set(`${reused.id}:reviewer`, data => ({ ...data, acpSessionId: beforeReuse.currentCandidate.sourceSessionId }));
    await dispatch(reused, nodeA, "reviewer");
    const reusedResult = await until("prior candidate's ACP session rejected", reused, state => state.workflowState.waitingReason === "REVIEW_SESSION_NOT_ISOLATED");
    assert.notEqual(reusedResult.currentCandidate.sourceSessionId, beforeReuse.currentCandidate.sourceSessionId);
    assert.equal(reusedResult.reviews[0].sessionIsolated, false);
    console.log("PASS Round 1 candidate injection, archive/RBAC, missing bundle retry, no-op rework, failed terminals, frame budget and task-wide session isolation");
    const missing = await task(noDelivery, "no-bundle");
    await dispatch(missing, nodeA);
    await until("non-delivery candidate", missing, state => state.currentCandidate?.status === "pending_review");
    await dispatch(missing, nodeB, "reviewer");
    await waitFor("commit unavailable releases normally", async () => {
      const run = (await taskRuns(missing)).find(item => item.role === "reviewer");
      return run?.status === "failed" && run.releasedAt && run.resultSummary.errorCode === "COMMIT_NOT_AVAILABLE";
    });
    const crash = await task(fast, "crash");
    const crashRun = await dispatch(crash, nodeA);
    const ledger = await waitFor("Codeg process started", async () => (await nodeA.adapter.listLedger()).find(
      item => item.enoiaRunId === crashRun.run.runId && item.state === "running"));
    nodeA.wire.socket.terminate();
    process.kill(ledger.serverPid, "SIGKILL");
    await waitFor("crashed run requires reconciliation", async () => (await taskRuns(crash))[0]?.status === "reconcile_required", 25_000);
    assert.equal((await taskRuns(crash))[0].releasedAt, null);
    assert.equal((await taskRuns(crash)).length, 1);
    assert.equal((await workflow(crash)).workflowState.autoReviewRejectCount, 0);
    assert.equal((await workflow(crash)).currentCandidate, null);
    assert.equal((await dispatch(crash, nodeB, "developer", 409)).code, "CONFLICT_TASK_LOCKED");
    console.log("PASS candidate preflight failure releases cleanly; disconnect/crash retains reconcile_required lock without workflow retry");
  } finally {
    await Promise.allSettled(daemons.map(client => client.stop()));
    await api?.stopEnoia(); await shutdownWs?.();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await apiPool?.end();
    process.chdir(original);
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function withReviewRoutingFixture(signal, acceptanceScenario) {
  await access(binary);
  await withVerificationDatabase((url, pool) => verifyReviewRouting(signal, url, pool, acceptanceScenario));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) runSafely(withReviewRoutingFixture);
