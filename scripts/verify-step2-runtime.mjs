import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseEnv } from "node:util";
import {
  MAX_FRAME_BYTES,
  parseRuntimeFrame,
  serializeRuntimeFrame,
} from "../packages/protocol/dist/index.js";
import {
  EventBufferStore,
  RuntimeDaemonClient,
} from "../packages/runtime-daemon/dist/index.js";
import { RunLedger } from "../packages/runtime-daemon/dist/run-ledger.js";
import {
  LocalDatabaseTargetError,
  requireLocalDatabaseUrl,
} from "./local-db-target.mjs";
import { runSafely } from "./local-processes.mjs";

const apiRequire = createRequire(
  new URL("../apps/api/package.json", import.meta.url),
);
const daemonRequire = createRequire(
  new URL("../packages/runtime-daemon/package.json", import.meta.url),
);
const { getRequestListener } = apiRequire("@hono/node-server");
const { Pool } = apiRequire("pg");
const { Agent, request: requestHttp } = apiRequire("undici");
const WebSocket = daemonRequire("ws");
const runtimePath = "/api/runtime/v1/ws";
const repoId = "step2-repo";
const agentName = "step2-agent";
const startedAt = () => performance.now();
const elapsed = (start) => Math.round(performance.now() - start);

class ProbeError extends Error {}
function check(condition, message) {
  if (!condition) throw new ProbeError(message);
}

function tlsForProbe() {
  const { privateKey: key } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const cert = execFileSync(
    "openssl",
    [
      "req",
      "-new",
      "-x509",
      "-key",
      "/dev/stdin",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1,DNS:remote.example.test",
      "-days",
      "1",
    ],
    { input: key, stdio: ["pipe", "pipe", "ignore"] },
  );
  return { key, cert };
}

function envelope(epoch, type, payload) {
  return serializeRuntimeFrame({
    v: 1,
    sessionEpoch: epoch,
    messageId: randomUUID(),
    traceId: randomUUID(),
    type,
    payload,
  });
}

function fixtureAdapter(directory) {
  const ledger = new RunLedger(join(directory, "ledger"));
  const exitedRuns = new Set();
  let starts = 0;
  let cancels = 0;
  async function inspect(identity) {
    const row = await ledger.read(identity);
    if (row?.state === "running")
      return { status: "running", localExecId: row.codegRunId };
    if (row?.state === "stopped")
      return {
        status: "stopped",
        localExecId: row.codegRunId,
        processTreeExitedAt: row.processTreeExitedAt,
        outcome: row.outcome,
      };
    return { status: "reconcile_required" };
  }
  async function finish(identity, outcome) {
    const row = await ledger.read(identity);
    check(row, "Adapter ledger entry missing");
    exitedRuns.add(identity.runId);
    if (outcome === "reconcile_required")
      await ledger.requireReconciliation(identity.runId);
    else
      await ledger.update({
        ...row,
        state: "stopped",
        outcome,
        processTreeExitedAt: new Date().toISOString(),
      });
    return inspect(identity);
  }
  return {
    ledger,
    get starts() {
      return starts;
    },
    get cancels() {
      return cancels;
    },
    finish,
    adapter: {
      async start(snapshot) {
        starts++;
        const localExecId = `fixture-${snapshot.runId}`;
        check(
          await ledger.claim({
            orbytRunId: snapshot.runId,
            fence: snapshot.fence,
            codegRunId: localExecId,
            serverPid: process.pid,
            sessionPgid: process.pid,
            state: "running",
            processTreeExitedAt: null,
          }),
          "Adapter started twice",
        );
        return { status: "running", localExecId };
      },
      async cancel(identity) {
        cancels++;
        return finish(identity, "cancelled");
      },
      inspect,
      async isProcessTreeExited({ runId }) { return exitedRuns.has(runId); },
      listLedger: () => ledger.list(),
      async readEvents(_identity, after) {
        const data = [
          { kind: "log", data: { text: "fixture output" } },
          { kind: "phase", data: { name: "fixture" } },
        ];
        return {
          events: data.slice(after),
          next: data.length,
          done: false,
          gap: false,
        };
      },
    },
  };
}

await runSafely(async (signal) => {
  let stage = "local database validation";
  const marker = `step2-${randomUUID()}`;
  const emails = [
    `${marker}-owner@example.test`,
    `${marker}-member@example.test`,
    `${marker}-viewer@example.test`,
  ];
  const originalDirectory = process.cwd();
  let pool, apiPool, dispatcher, directory, server, httpServer, api;
  let stopNativeRealtime;
  let fixtureWrites = false;
  const clients = new Set();
  const sockets = new Set();
  const streams = new Set();

  const until = async (label, predicate, timeout = 5_000) => {
    const begin = startedAt();
    do {
      signal.throwIfAborted();
      const result = await predicate();
      if (result) return result;
      await delay(40, undefined, { signal });
    } while (elapsed(begin) < timeout);
    throw new ProbeError(`Timed out: ${label}`);
  };

  try {
    const databaseUrl = requireLocalDatabaseUrl(
      process.env.DATABASE_URL ??
        parseEnv(
          await readFile(new URL("../.env", import.meta.url), "utf8").catch(
            () => {
              throw new ProbeError("Local verification environment is missing");
            },
          ),
        ).DATABASE_URL,
      { allowVerificationDatabase: true },
    );
    pool = new Pool({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 3000,
      statement_timeout: 5000,
    });
    const query = async (text, values = []) =>
      (await pool.query(text, values)).rows;
    check(
      (
        await query("select to_regclass('runtime_nodes') is not null as ready")
      )[0].ready,
      "Run the Step 2 migration first",
    );
    check(
      (
        await query(
          "select count(*)::int as count from runtime_nodes where status in ('online','draining')",
        )
      )[0].count === 0,
      "Stop other live runtime sessions before running the isolated offline sweep probe",
    );

    stage = "ephemeral HTTPS API boot";
    directory = await mkdtemp(join(tmpdir(), "orbyt-step2-"));
    process.chdir(directory);
    const { key, cert } = tlsForProbe();
    server = createHttpsServer({ key, cert });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    check(
      ![13000, 14000, 1337].includes(port),
      "Probe was allocated a reserved port",
    );
    const origin = `https://127.0.0.1:${port}`;
    const wssUrl = `wss://127.0.0.1:${port}${runtimePath}`;
    process.env.DATABASE_URL = databaseUrl;
    process.env.AUTH_SECRET = randomBytes(48).toString("hex");
    process.env.KANEO_API_URL = origin;
    process.env.KANEO_CLIENT_URL = origin;
    process.env.TRUSTED_PROXIES = "127.0.0.1";
    delete process.env.ORBYT_HEARTBEAT_INTERVAL_MS;
    delete process.env.ORBYT_OFFLINE_TIMEOUT_MS;
    delete process.env.ORBYT_OFFLINE_SWEEP_INTERVAL_MS;
    const { createApp } = await import("../apps/api/src/index.ts");
    const { getDatabasePool } =
      await import("../apps/api/src/database/index.ts");
    const { initializeWebSocketAdapter, shutdownWebSocketAdapter } =
      await import("../apps/api/src/ws/index.ts");
    const { PgRuntimeSchedulerStore } =
      await import("../apps/api/src/orbyt/pg-store.ts");
    apiPool = getDatabasePool();
    api = createApp();
    await initializeWebSocketAdapter();
    stopNativeRealtime = shutdownWebSocketAdapter;
    api.injectWebSocket(server);
    const requestListener = getRequestListener(api.app.fetch);
    server.on("request", requestListener);
    httpServer = createHttpServer(requestListener);
    httpServer.listen(0, "127.0.0.1");
    await once(httpServer, "listening");
    const loopbackOrigin = `http://127.0.0.1:${httpServer.address().port}`;
    api.startOrbyt();
    dispatcher = new Agent({ connect: { ca: cert } });

    const http = async (
      path,
      { method, body, user, status = 200, stream } = {},
    ) => {
      const response = await fetch(`${origin}${path}`, {
        dispatcher,
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          origin,
          ...(user ? { authorization: `Bearer ${user.token}` } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: stream
          ? signal
          : AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      if (
        status !== null &&
        !(Array.isArray(status)
          ? status.includes(response.status)
          : response.status === status)
      ) {
        await response.body?.cancel();
        throw new ProbeError(
          `Unexpected HTTP ${response.status} (expected ${status}) during ${stage}`,
        );
      }
      if (stream) return response;
      return { status: response.status, body: await response.json() };
    };
    const json = async (path, options) => (await http(path, options)).body;
    const register = async (email, name) =>
      json("/api/auth/sign-up/email", {
        body: { email, name, password: randomBytes(24).toString("hex") },
      });

    stage = "workspace, roles, project and binding fixtures";
    fixtureWrites = true;
    const owner = await register(emails[0], `${marker}-owner`);
    const member = await register(emails[1], `${marker}-member`);
    const viewer = await register(emails[2], `${marker}-viewer`);
    check(
      [owner, member, viewer].every((account) => account.token && account.user?.id),
      "Probe sign-up did not issue three user sessions",
    );
    const workspace = await json("/api/auth/organization/create", {
      user: owner,
      body: { name: marker, slug: marker },
    });
    await query(
      'insert into workspace_member (id,"workspace_id","user_id","role","joined_at") values ($1,$2,$3,$4,now())',
      [randomUUID(), workspace.id, member.user.id, "member"],
    );
    await query(
      'insert into workspace_member (id,"workspace_id","user_id","role","joined_at") values ($1,$2,$3,$4,now())',
      [randomUUID(), workspace.id, viewer.user.id, "viewer"],
    );
    const route = `/api/orbyt/workspaces/${workspace.id}`;
    const project = await json("/api/project", {
      user: owner,
      body: {
        workspaceId: workspace.id,
        name: marker,
        icon: "folder",
        slug: "fixture",
      },
    });
    const columnList = await json(`/api/column/${project.id}`, { user: owner });
    const column = (slug) => columnList.find((entry) => entry.slug === slug);
    const ready = await json(`/api/column/${project.id}`, {
      user: owner,
      body: { name: "Ready" },
    });
    const blocked = await json(`/api/column/${project.id}`, {
      user: owner,
      body: { name: "Blocked" },
    });
    const inProgress = column("in-progress");
    const inReview = column("in-review");
    const done = column("done");
    const bindingPath = `${route}/projects/${project.id}/binding`;
    const binding = {
      repoId,
      readyColumnId: ready.id,
      inProgressColumnId: inProgress.id,
      inReviewColumnId: inReview.id,
      doneColumnId: done.id,
      blockedColumnId: blocked.id,
    };
    check(
      (await json(bindingPath, { user: owner })).binding === null,
      "Unexpected initial binding",
    );
    await json(bindingPath, {
      method: "PUT",
      user: owner,
      body: { ...binding, readyColumnId: randomUUID() },
      status: 400,
    });
    await json(bindingPath, { method: "PUT", user: owner, body: binding });
    const { binding: savedBinding } = await json(bindingPath, { user: member });
    check(
      savedBinding?.readyColumnId === ready.id && !savedBinding.backlogColumnId,
      "Five-column binding readback failed",
    );
    function move(task, status, expected = 200) {
      return json(`/api/task/status/${task.id}`, {
        method: "PUT",
        status: expected,
        user: owner,
        body: { status },
      });
    }
    function task(name, status = ready.slug) {
      return json(`/api/task/${project.id}`, {
        user: owner,
        body: {
          title: name,
          description: "Runtime verification fixture",
          status,
          priority: "medium",
        },
      });
    }
    const snapshotFor = (taskId) => ({
      taskId,
      role: "developer",
      repoId,
      baseCommit: "fixture",
      promptBundle: "probe",
      allowedPathsHint: ["secret=fixture-only"],
      timeoutSec: 180,
      agent: agentName,
    });
    const dispatch = (target, fixture, status = 201, user = owner) =>
      http(`${route}/runs/dispatch`, {
        user,
        status,
        body: { ...snapshotFor(fixture.id), nodeId: target.node.nodeId },
      });
    const getRun = (runId, afterSeq = 0) =>
      json(`${route}/runs/${runId}?afterSeq=${afterSeq}`, { user: owner });
    const list = (user = owner) =>
      json(`${route}/runtimes`, { user }).then((result) => result.runtimes);
    const listNode = async (target) =>
      (await list()).find((row) => row.nodeId === target.node.nodeId);
    const pgRun = async (runId) =>
      (
        await query(
          "select status, fence, released_at, last_acked_seq, release_evidence from ticket_runs where run_id=$1",
          [runId],
        )
      )[0];
    const pgTask = async (taskId) =>
      (
        await query("select status,column_id from task where id=$1", [taskId])
      )[0];
    const node = (
      name,
      visibility,
      deploymentKind,
      user = owner,
      status = 201,
    ) =>
      json(`${route}/runtimes`, {
        user,
        status,
        body: { name, visibility, deploymentKind },
      });
    stage = "runtime registration transport guard";
    const registration = { name: "Transport probe", visibility: "personal", deploymentKind: "local" };
    const registerVia = async (requestOrigin, headers = {}) => {
      const { statusCode, body } = await requestHttp(`${requestOrigin}${route}/runtimes`, {
        dispatcher,
        method: "POST",
        headers: { origin, authorization: `Bearer ${owner.token}`, "content-type": "application/json", ...headers },
        body: JSON.stringify(registration),
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      return { status: statusCode, body: await body.json() };
    };
    for (const headers of [
      { host: "remote.example.test" },
      { host: "localhost", "x-forwarded-for": "192.0.2.10" },
    ]) {
      const { status, body: deniedRegistration } = await registerVia(loopbackOrigin, headers);
      check(
        [400, 403].includes(status) &&
        deniedRegistration.code === "HTTPS_REQUIRED" &&
          deniedRegistration.message === "HTTPS is required to issue runtime node tokens across hosts" &&
          !("token" in deniedRegistration),
        `Cross-host HTTP registration returned ${status} instead of HTTPS_REQUIRED without a token`,
      );
    }
    check((await list()).length === 0, "Insecure registration created a runtime node");
    for (const [requestOrigin, headers] of [
      [loopbackOrigin],
      [loopbackOrigin, { host: "localhost" }],
      [loopbackOrigin, { host: "remote.example.test", "x-forwarded-proto": "https" }],
      [origin, { host: "remote.example.test" }],
    ]) {
      const { status, body: issued } = await registerVia(requestOrigin, headers);
      check(status === 201 && issued.node?.nodeId && issued.token,
        `Allowed transport returned ${status} instead of issuing a runtime token`);
    }
    console.log("Round 2: Cross-host HTTP rejected without creating a node; HTTPS, trusted proxy and loopback issued tokens");

    const managed = await node("Managed", "team", "managed");
    const local = await node("Local", "personal", "local");
    const takeover = await node("Takeover", "shared", "local");
    check(
      !("tokenHash" in managed.node) && !("tokenId" in managed.node),
      "Registration exposed stored credentials",
    );

    const listen = async (user) => {
      const response = await http(`${route}/runtimes/stream`, {
        user,
        stream: true,
      });
      check(
        response.headers.get("content-type")?.includes("text/event-stream"),
        "Runtime stream is not SSE",
      );
      const reader = response.body.getReader();
      streams.add(reader);
      const messages = [];
      let keepalives = 0;
      const read = (async () => {
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { value, done: ended } = await reader.read();
          if (ended) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary;
          while ((boundary = buffer.indexOf("\n\n")) >= 0) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            if (frame.startsWith(": keepalive")) keepalives++;
            const payload = frame
              .split("\n")
              .find((line) => line.startsWith("data: "));
            if (frame.includes("event: runtime_updated") && payload)
              messages.push(JSON.parse(payload.slice(6)));
          }
        }
      })();
      return {
        messages,
        get keepalives() {
          return keepalives;
        },
        read: read.catch(() => undefined),
      };
    };

    const roots = await Promise.all(
      ["allowed", "outside", "managed", "local", "escape"].map(async (name) => {
        const path = join(directory, name);
        await mkdir(path);
        return path;
      }),
    );
    const [allowedRoot, outsideRoot, managedDir, localDir, escapeDir] = roots;
    const escaped = join(allowedRoot, "escape");
    await symlink(outsideRoot, escaped, "dir");

    function trackedSocket(url, options) {
      const socket = new WebSocket(url, { ...options, ca: cert });
      socket.on("error", () => undefined);
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      return socket;
    }
    function daemon(target, storage, controls, repositoryRoot = allowedRoot) {
      const buffer = new EventBufferStore(join(storage, "events"));
      const fixture = fixtureAdapter(storage);
      const client = new RuntimeDaemonClient({
        controlPlaneWsUrl: wssUrl,
        token: target.token,
        nodeId: target.node.nodeId,
        agents: [agentName],
        maxConcurrency: 1,
        repositories: new Map([
          [repoId, { root: repositoryRoot, allowedRoot }],
        ]),
        adapter: fixture.adapter,
        eventBuffer: buffer,
        pollIntervalMs: 60,
        onRevoked(event) {
          controls.revoked = event;
        },
        websocketFactory(url, options) {
          if (controls.blackout)
            throw new Error("Fixture network disconnected");
          const socket = trackedSocket(url, options);
          controls.socket = socket;
          const emit = socket.emit;
          socket.emit = function (name, ...args) {
            if (name === "message" && !args[1]) {
              const frame = parseRuntimeFrame(args[0]);
              if (frame.type === "WELCOME") controls.epoch = frame.sessionEpoch;
              controls.inbound.push(frame);
              if (controls.dropAck && frame.type === "EVENT_ACK") return true;
            }
            return emit.call(this, name, ...args);
          };
          const send = socket.send;
          socket.send = function (data, ...args) {
            if (typeof data === "string") {
              const frame = parseRuntimeFrame(data);
              controls.outbound.push(frame);
              if (frame.type === "RUN_EVENT" && frame.payload.kind === "terminal" &&
                  frame.payload.runId === controls.holdTerminalFor) return;
            }
            return send.call(this, data, ...args);
          };
          return socket;
        },
      });
      clients.add(client);
      return { client, buffer, fixture };
    }
    const isReconciled = (wire) =>
      wire.socket?.readyState === WebSocket.OPEN &&
      wire.inbound.some(
        (frame) => frame.type === "RESUME_ACK" && frame.sessionEpoch === wire.epoch,
      );
    function rawPeer(token) {
      const socket = trackedSocket(wssUrl, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      const frames = [];
      socket.on("message", (raw) => frames.push(parseRuntimeFrame(raw)));
      return {
        socket,
        frames,
        send: (epoch, type, payload) =>
          socket.send(envelope(epoch, type, payload)),
        closed: new Promise((resolve) =>
          socket.once("close", (code, reason) =>
            resolve({ code, reason: reason.toString() }),
          ),
        ),
      };
    }
    const closeReceipt = (closed, timeout = 3000) =>
      Promise.race([closed, delay(timeout, null, { signal, ref: false })]);
    async function denied(token) {
      const socket = trackedSocket(wssUrl, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      const result = await Promise.race([
        new Promise((resolve, reject) => {
          socket.once("open", () =>
            reject(new ProbeError("Unauthorized runtime connection upgraded")),
          );
          socket.once("unexpected-response", (request, response) => {
            let body = "";
            response.on("data", (part) => {
              body += part;
            });
            response.once("end", () => {
              request.destroy();
              resolve({ status: response.statusCode, body });
            });
          });
        }),
        delay(3000, null, { signal, ref: false }),
      ]);
      check(
        result?.status === 401 &&
          JSON.parse(result.body).code === "UNAUTHORIZED",
        "WS rejection must return HTTP 401 JSON",
      );
    }

    stage = "1: simultaneous managed/local WSS and SSE";
    const ownerStream = await listen(owner);
    const memberStream = await listen(member);
    const managedWire = { inbound: [], outbound: [], dropAck: true };
    const localWire = { inbound: [], outbound: [] };
    let managedDaemon = daemon(managed, managedDir, managedWire);
    const localDaemon = daemon(local, localDir, localWire);
    const bothOnline = startedAt();
    managedDaemon.client.start();
    localDaemon.client.start();
    const hasBoth = (rows) =>
      [managed, local].every((target) =>
        rows.some(
          (row) =>
            row.nodeId === target.node.nodeId &&
            row.status === "online" &&
            row.agents.includes(agentName),
        ),
      );
    await until(
      "both runtimes reconciled and visible in REST and SSE",
      async () =>
        isReconciled(managedWire) && isReconciled(localWire) &&
        hasBoth(ownerStream.messages) && hasBoth(await list()),
      3000,
    );
    const onlineMs = elapsed(bothOnline);
    check(onlineMs < 3000, "Runtime online propagation exceeded 3 s");
    check(
      [managedWire, localWire].every((wire) =>
        wire.inbound.some(
          (frame) =>
            frame.type === "WELCOME" &&
            frame.payload.heartbeatIntervalMs === 15_000 &&
            frame.payload.offlineTimeoutMs === 45_000,
        ),
      ),
      "Default timing was not used",
    );
    check(
      !managedWire.socket.extensions && !localWire.socket.extensions,
      "WSS negotiated compression",
    );
    console.log(
      `1. Managed + local online in REST and SSE with agents: ${onlineMs} ms`,
    );

    stage = "2: workspace RBAC";
    const viewerRegistry = await node("Denied viewer", "personal", "local", viewer, 403);
    const viewerTask = await task("Denied viewer dispatch");
    const viewerDispatch = await dispatch(managed, viewerTask, 403, viewer);
    check(
      viewerRegistry.code === "FORBIDDEN" && viewerDispatch.body.code === "FORBIDDEN" &&
        (await query("select run_id from ticket_runs where task_id = $1", [viewerTask.id])).length === 0,
      "Viewer registration/dispatch did not fail closed before creating a run",
    );
    await node("Denied team", "team", "local", member, 403);
    await node("Denied managed", "shared", "managed", member, 403);
    const memberNodes = await list(member);
    check(
      memberNodes.some(
        (row) => row.nodeId === managed.node.nodeId && !row.canManage,
      ) && !memberNodes.some((row) => row.nodeId === local.node.nodeId),
      "Personal runtime not isolated in REST",
    );
    await until("member SSE delivered the team node", () =>
      memberStream.messages.some(
        (row) =>
          row.nodeId === managed.node.nodeId && row.agents.includes(agentName),
      ),
    );
    check(
      !memberStream.messages.some((row) => row.nodeId === local.node.nodeId),
      "Personal runtime not isolated in SSE",
    );
    for (const action of ["drain", "resume", "revoke"]) {
      const forbidden = await json(`${route}/runtimes/${local.node.nodeId}/${action}`, {
        method: "POST",
        user: member,
        status: 403,
      });
      check(forbidden.code === "FORBIDDEN" &&
        forbidden.message === "Only the runtime owner or a workspace admin can manage this runtime",
      "Runtime management denial did not explain who can manage the node");
    }
    await dispatch(
      local,
      await task("Personal dispatch permission"),
      403,
      member,
    );
    console.log(
      "2. Viewer: runtime registration and dispatch forbidden; member visibility and ownership checks enforced",
    );

    stage = "3–4: pre-upgrade auth, takeover and revocation";
    await json(runtimePath, { status: 401 });
    await denied();
    await denied("invalid-fixture-runtime-token");
    const abandoned = trackedSocket(wssUrl, {
      headers: { authorization: `Bearer orb_rt_${randomBytes(16).toString("base64url")}.${randomBytes(32).toString("base64url")}` },
      finishRequest(request, client) {
        request.end(() => client.terminate());
      },
    });
    check((await closeReceipt(new Promise((resolve) => abandoned.once("close", () => resolve(true))))) === true,
      "Abandoned upgrade did not close");
    await denied();
    check((await list(owner)).length > 0, "API stopped responding after an abandoned runtime upgrade");
    const first = rawPeer(takeover.token);
    const firstWelcome = await until("first WELCOME", () =>
      first.frames.find((frame) => frame.type === "WELCOME"),
    );
    first.socket.pause();
    const second = rawPeer(takeover.token);
    const secondWelcome = await until("second WELCOME", () =>
      second.frames.find((frame) => frame.type === "WELCOME"),
    );
    check(
      secondWelcome.sessionEpoch === firstWelcome.sessionEpoch + 1,
      "Takeover did not increment epoch once",
    );
    const hello = {
      os: "fixture",
      arch: "current",
      agents: [agentName],
      maxConcurrency: 1,
      repoIds: [repoId],
    };
    second.send(secondWelcome.sessionEpoch, "HELLO", hello);
    second.send(secondWelcome.sessionEpoch, "RESUME", { runs: [] });
    first.send(firstWelcome.sessionEpoch, "HELLO", { ...hello, arch: "stale" });
    first.socket.resume();
    check(
      (await closeReceipt(first.closed))?.code === 4001,
      "Takeover did not evict old socket",
    );
    await until(
      "fresh capabilities committed",
      async () => (await listNode(takeover))?.platformArch === "current",
    );
    second.send(firstWelcome.sessionEpoch, "HELLO", {
      ...hello,
      arch: "stale",
    });
    check(
      (await closeReceipt(second.closed))?.code === 4001 &&
        (await listNode(takeover)).platformArch === "current",
      "Stale epoch mutated node capabilities",
    );
    const third = rawPeer(takeover.token);
    await until("revocation peer WELCOME", () =>
      third.frames.find((frame) => frame.type === "WELCOME"),
    );
    const revokeStart = startedAt();
    await json(`${route}/runtimes/${takeover.node.nodeId}/revoke`, {
      method: "POST",
      user: owner,
    });
    const revoked = await closeReceipt(third.closed, 5000);
    const revokeMs = elapsed(revokeStart);
    check(
      revoked?.code === 4003 && revokeMs < 5000,
      "Revocation failed to disconnect the live WSS peer promptly",
    );
    await denied(takeover.token);
    console.log(
      `3. Invalid/missing/revoked tokens: HTTP 401 JSON without upgrade; revoke disconnect: ${revokeMs} ms`,
    );
    console.log(
      `4. Session takeover: epoch ${firstWelcome.sessionEpoch} → ${secondWelcome.sessionEpoch}, old/stale frames rejected`,
    );

    stage = "5: shared blocking dependency guard";
    const cancelled = await json(`/api/column/${project.id}`, {
      user: owner,
      body: { name: "Cancelled", isFinal: true },
    });
    check(cancelled.id !== done.id && cancelled.isFinal, "Cancelled must be a second final column");
    const blocker = await task("Blocking task A", column("to-do").slug);
    const dependent = await task("Dependent task B", column("to-do").slug);
    await json("/api/task-relation", {
      user: owner,
      body: {
        sourceTaskId: blocker.id,
        targetTaskId: dependent.id,
        relationType: "blocks",
      },
    });
    await move(dependent, ready.slug);
    check(
      (await pgTask(dependent.id)).column_id === ready.id,
      "Blocked dependent did not move to Ready in five-column mode",
    );
    for (const blockerColumn of [column("to-do"), cancelled]) {
      await move(blocker, blockerColumn.slug);
      check((await pgTask(blocker.id)).column_id === blockerColumn.id, "Blocker is not in the expected column");
      for (const status of [inProgress.slug, inReview.slug, done.slug]) {
        const deniedMove = await move(dependent, status, 409);
        check(
          deniedMove.code === "CONFLICT_BLOCKED_DEPENDENCY" &&
            deniedMove.blockingTaskIds.includes(blocker.id),
          "Status guard did not identify blocker",
        );
      }
      const blockedDispatch = await dispatch(managed, dependent, 409);
      check(
        blockedDispatch.body.code === "DEPENDENCY_BLOCKED" &&
          blockedDispatch.body.blockingTaskIds.includes(blocker.id),
        "Dispatch guard did not identify blocker",
      );
    }
    await move(blocker, done.slug);
    console.log(
      "5. Five-column Ready allows blocked tasks; In Progress, In Review, Done and dispatch return 409 until the blocker reaches Done",
    );

    stage = "6–8: dual claim, stale fence, dropped ACK and replay";
    const attempts = await Promise.all([
      dispatch(managed, dependent, null),
      dispatch(managed, dependent, null),
    ]);
    const successful = attempts.find((result) => result.status === 201)?.body;
    check(
      successful &&
        attempts.find((result) => result.status === 409)?.body.code ===
          "CONFLICT_TASK_LOCKED",
      `Dual claim expected HTTP 201 and HTTP 409 CONFLICT_TASK_LOCKED; got ${JSON.stringify(
        attempts.map(({ status, body }) => ({
          status,
          code: body.code,
          message: body.message,
        })),
      )}`,
    );
    const active = successful.run;
    await until(
      "single adapter start",
      () => managedDaemon.fixture.starts === 1,
    );
    check(
      active.fence >= 1 &&
        active.fence === successful.snapshot.fence &&
        (await pgTask(dependent.id)).column_id === inProgress.id,
      "Run start was not committed with its task column",
    );
    await until(
      "initial events persisted",
      async () => (await pgRun(active.runId)).last_acked_seq === 4,
    );
    const priorSeen = (await listNode(managed)).lastSeenAt;
    const forgedTrace = randomUUID();
    managedWire.socket.send(
      serializeRuntimeFrame({
        v: 1,
        sessionEpoch: managedWire.epoch,
        messageId: randomUUID(),
        traceId: forgedTrace,
        type: "RUN_EVENT",
        payload: {
          runId: active.runId,
          fence: active.fence - 1,
          seq: 5,
          kind: "terminal",
          data: {
            outcome: "succeeded",
            processTreeExitedAt: new Date().toISOString(),
          },
        },
      }),
    );
    managedWire.socket.send(
      envelope(managedWire.epoch, "HEARTBEAT", {
        activeRunIds: [active.runId],
        usedSlots: 1,
        maxConcurrency: 1,
      }),
    );
    await until(
      "heartbeat after stale event processed",
      async () => (await listNode(managed)).lastSeenAt !== priorSeen,
    );
    check(
      (await pgRun(active.runId)).last_acked_seq === 4 &&
        (await pgRun(active.runId)).status === "running" &&
        (await pgTask(dependent.id)).column_id === inProgress.id &&
        !managedWire.inbound.some((frame) => frame.traceId === forgedTrace),
      "Stale fence was not ignored",
    );
    console.log(
      "6. Parallel dispatch: one HTTP 201, one HTTP 409, adapter start() exactly once",
    );
    console.log("7. Older fence: no ACK and no run/task mutation");

    await managedDaemon.fixture.finish(active, "succeeded");
    await until(
      "verified terminal committed without receiving ACK",
      async () => (await pgRun(active.runId)).released_at,
    );
    const beforeReplay = await getRun(active.runId);
    check(
      beforeReplay.events.length === 5 &&
        (await managedDaemon.buffer.getPending(active.runId)).length === 5,
      "Events were not retained on disk with ACKs dropped",
    );
    check(
      (await pgTask(dependent.id)).column_id === inReview.id,
      "Verified terminal did not atomically move task to In Review",
    );
    await managedDaemon.client.stop();
    const priorManagedEpoch = managedWire.epoch;
    managedWire.dropAck = false;
    const replayStart = managedWire.outbound.length;
    managedDaemon = daemon(managed, managedDir, managedWire);
    managedDaemon.client.start();
    await until(
      "restart replay acknowledged from disk",
      async () =>
        managedWire.epoch > priorManagedEpoch &&
        isReconciled(managedWire) &&
        (await managedDaemon.buffer.getPending(active.runId)).length === 0,
    );
    const replay = managedWire.outbound.slice(replayStart);
    const persisted = await getRun(active.runId);
    check(
      replay.some(
        (frame) =>
          frame.type === "RESUME" &&
          frame.payload.runs.some((run) => run.runId === active.runId),
      ) &&
        replay.filter(
          (frame) =>
            frame.type === "RUN_EVENT" && frame.payload.runId === active.runId,
        ).length === 5 &&
        JSON.stringify(persisted.events) ===
          JSON.stringify(beforeReplay.events) &&
        (await getRun(active.runId, 4)).events.length === 1 &&
        managedDaemon.fixture.starts === 0 &&
        (await managedDaemon.fixture.ledger.read(active))?.state === "stopped",
      "Restart replay lost or duplicated an event or execution",
    );
    const conflictTask = await task("Fail-closed event burst");
    const conflictRun = (await dispatch(managed, conflictTask)).body.run;
    const beforeConflict = await until("live run events before conflict", async () => {
      const receipt = await pgRun(conflictRun.runId);
      return receipt.last_acked_seq === 4 ? receipt : undefined;
    });
    const conflictTrace = randomUUID();
    const skippedTrace = randomUUID();
    const conflictEpoch = managedWire.epoch;
    const conflictSocket = managedWire.socket;
    const closedByConflict = new Promise((resolve) =>
      conflictSocket.once("close", (code, reason) =>
        resolve({ code, reason: reason.toString() }),
      ),
    );
    conflictSocket.send(
      serializeRuntimeFrame({
        v: 1,
        sessionEpoch: managedWire.epoch,
        messageId: randomUUID(),
        traceId: conflictTrace,
        type: "RUN_EVENT",
        payload: {
          runId: conflictRun.runId,
          fence: conflictRun.fence,
          seq: 1,
          kind: "log",
          data: { text: "conflict" },
        },
      }),
    );
    conflictSocket.send(serializeRuntimeFrame({
      v: 1,
      sessionEpoch: conflictEpoch,
      messageId: randomUUID(),
      traceId: skippedTrace,
      type: "RUN_EVENT",
      payload: {
        runId: conflictRun.runId,
        fence: conflictRun.fence,
        seq: beforeConflict.last_acked_seq + 1,
        kind: "terminal",
        data: { outcome: "succeeded", processTreeExitedAt: new Date().toISOString() },
      },
    }));
    const conflict = await closeReceipt(closedByConflict);
    const afterConflict = await pgRun(conflictRun.runId);
    check(
      conflict?.code === 1008 &&
        conflict.reason === "CONFLICT_PAYLOAD_MISMATCH" &&
        !managedWire.inbound.some((frame) => [conflictTrace, skippedTrace].includes(frame.traceId)) &&
        afterConflict.status === "running" && afterConflict.released_at === null &&
        afterConflict.last_acked_seq === beforeConflict.last_acked_seq &&
        (await getRun(conflictRun.runId)).events.length === beforeConflict.last_acked_seq &&
        (await pgTask(conflictTask.id)).column_id === inProgress.id,
      "Fatal conflict or the queued terminal mutated or unlocked the run",
    );
    await until("fresh managed session after fatal conflict", () =>
      managedWire.epoch > conflictEpoch && isReconciled(managedWire),
    );
    await json(`${route}/runs/${conflictRun.runId}/cancel`, { method: "POST", user: owner });
    await until("conflict fixture cleaned up", async () => (await pgRun(conflictRun.runId)).released_at);
    console.log(
      "8. Restart replay deduplicated; fatal conflict closed WSS and discarded the following terminal frame",
    );

    stage = "9: real 45 s offline threshold, reconnect and explicit release";
    const offlineTask = await task("Offline active task");
    const localRun = (await dispatch(local, offlineTask)).body.run;
    await until(
      "local adapter run active",
      () => localDaemon.fixture.starts === 1,
    );
    await until(
      "local events persisted",
      async () => (await pgRun(localRun.runId)).last_acked_seq >= 2,
    );
    for (const [action, body] of [
      ["cancel", { reason: "user" }],
      ["release", { reason: "Fixture isolated", confirmedIsolated: true }],
    ]) {
      const forbidden = await json(`${route}/runs/${localRun.runId}/${action}`, { user: viewer, body, status: 403 });
      check(forbidden.code === "FORBIDDEN", `Viewer ${action} did not return FORBIDDEN`);
    }
    check(localDaemon.fixture.cancels === 0 && (await pgRun(localRun.runId)).status === "running",
      "Viewer request affected the active run");
    console.log("Round 2: Viewer cancel and release both returned 403 without affecting the run");

    const destinationProject = await json("/api/project", {
      user: owner,
      body: { workspaceId: workspace.id, name: "Move destination", icon: "folder", slug: "move-dest" },
    });
    const deniedDelete = await json("/api/task/bulk", {
      method: "PATCH", user: owner, status: 409,
      body: { taskIds: [offlineTask.id], operation: "delete" },
    });
    const deniedProjectMove = await json(`/api/task/move/${offlineTask.id}`, {
      method: "PUT", user: owner, status: 409,
      body: { destinationProjectId: destinationProject.id },
    });
    check([deniedDelete, deniedProjectMove].every(({ message }) => message?.includes("active or unreleased runtime executions")) &&
      (await pgTask(offlineTask.id)).column_id === inProgress.id, "The active run did not protect its task from bulk deletion and cross-project moves");
    console.log("Round 2: Active run blocked bulk deletion and cross-project move with 409");
    await json(`/api/task/${offlineTask.id}`, { method: "DELETE", user: owner, status: 409 });
    const [slotCount] = await query(
      `select active_run_count, (select count(*)::integer from ticket_runs
        where node_id = runtime_nodes.node_id and released_at is null and fence > 0) as expected
        from runtime_nodes where node_id = $1`,
      [local.node.nodeId],
    );
    check(slotCount.active_run_count === 1 && slotCount.expected === 1 &&
      (await pgRun(localRun.runId)).released_at === null, "Task deletion changed the lock or slot count");
    const queued = await task("Offline queued task");
    const queuedId = randomUUID();
    await new PgRuntimeSchedulerStore().createQueuedRun({
      nodeId: local.node.nodeId,
      actorUserId: owner.user.id,
      snapshot: {
        ...snapshotFor(queued.id),
        runId: queuedId,
        projectId: project.id,
      },
    });
    const preHeartbeat = (await listNode(local)).lastSeenAt;
    localWire.socket.send(
      envelope(localWire.epoch, "HEARTBEAT", {
        activeRunIds: [localRun.runId],
        usedSlots: 1,
        maxConcurrency: 1,
      }),
    );
    const updated = await until("last heartbeat committed", async () => {
      const latest = await listNode(local);
      return latest.lastSeenAt !== preHeartbeat && latest;
    });
    const lost = startedAt();
    localWire.blackout = true;
    localWire.socket.terminate();
    await until(
      "offline sweep after 45 s",
      async () => (await listNode(local))?.status === "offline",
      53_000,
    );
    const offlineMs = elapsed(lost);
    check(
      offlineMs >= 44_500 &&
        offlineMs < 51_000 &&
        Date.now() - Date.parse(updated.lastSeenAt) >= 45_000,
      `Offline threshold outside expected window: ${offlineMs} ms`,
    );
    const interrupted = await pgRun(localRun.runId);
    check(
      interrupted.status === "interrupted" &&
        interrupted.released_at === null &&
        (await pgRun(queuedId)).status === "queued" &&
        (await pgRun(queuedId)).released_at === null,
      "Offline sweep dropped an active/queued task lock",
    );
    const offlineCancel = await json(`${route}/runs/${localRun.runId}/cancel`, {
      method: "POST",
      user: owner,
      status: 409,
    });
    check(
      offlineCancel.code === "NODE_OFFLINE",
      "Offline cancellation returned success without delivery",
    );
    check(
      (await dispatch(managed, offlineTask, 409)).body.code ===
        "CONFLICT_TASK_LOCKED",
      "Interrupted task allowed double dispatch",
    );
    await localDaemon.fixture.finish(localRun, "reconcile_required");
    await until(
      "unconfirmed terminal buffered while disconnected",
      async () => (await localDaemon.buffer.getRun(localRun.runId))?.terminal,
    );
    const priorLocalEpoch = localWire.epoch;
    const reconnected = startedAt();
    localWire.blackout = false;
    await until(
      "local automatic WSS reconnect and RESUME",
      async () =>
        localWire.epoch > priorLocalEpoch &&
        isReconciled(localWire) &&
        (await listNode(local))?.status === "online" &&
        (await pgRun(localRun.runId)).status === "reconcile_required",
      10_000,
    );
    const reconnectMs = elapsed(reconnected);
    check(
      reconnectMs < 10_000 &&
        (await pgRun(localRun.runId)).released_at === null,
      "Reconnect lost the task lock without exit proof",
    );
    await json(`${route}/runs/${localRun.runId}/release`, {
      user: owner,
      status: 400,
      body: { reason: "not confirmed" },
    });
    await json(`${route}/runs/${localRun.runId}/release`, {
      user: member,
      status: 403,
      body: { reason: "fixture", confirmedIsolated: true },
    });
    const released = await json(`${route}/runs/${localRun.runId}/release`, {
      user: owner,
      body: { reason: "Fixture isolated", confirmedIsolated: true },
    });
    check(
      released.run.releasedAt &&
        released.run.releaseEvidence?.source === "human" &&
        released.run.releaseEvidence.actorUserId === owner.user.id,
      "Manual release did not record human evidence",
    );
    check(
      released.run.snapshot.permissionMode === "deny" &&
        released.run.snapshot.allowedPathsHint[0] === "[REDACTED]" &&
        !Object.hasOwn(released.run.snapshot, "promptBundle") &&
        Object.hasOwn(released.run, "resultSummary") && released.run.delivery === null,
      "Manual release did not return the public Run shape or legacy dispatch did not default to deny",
    );
    check(
      (await listNode(local)).activeRunCount === 0 &&
        ownerStream.keepalives > 0,
      "Manual release or SSE keepalive failed",
    );
    await until("live release ACK cleared daemon latch", async () =>
      localWire.inbound.some(frame => frame.type === "RESUME_ACK" && frame.sessionEpoch === localWire.epoch &&
        frame.payload.resolvedRunIds.includes(localRun.runId)) &&
      (await localDaemon.buffer.getRun(localRun.runId))?.reconciliationResolved,
    );
    const sameSession = localWire.epoch;
    await move(offlineTask, ready.slug);
    const next = (await dispatch(local, offlineTask)).body.run;
    check(
      next.fence === localRun.fence + 1,
      "Successor run did not advance the task fence",
    );
    await until(
      "successor adapter start",
      () => localDaemon.fixture.starts === 2,
    );
    await json(`${route}/runs/${next.runId}/cancel`, {
      method: "POST",
      user: owner,
    });
    await until("verified cancellation releases lock", async () => {
      const state = await pgRun(next.runId);
      return state.status === "cancelled" && state.released_at;
    });
    check(
      (await pgTask(offlineTask.id)).column_id === blocked.id && localWire.epoch === sameSession,
      "Same-session dispatch after manual release or cancellation transition failed",
    );
    console.log(
      `9. Offline after ${(offlineMs / 1000).toFixed(3)} s; reconnect + RESUME ${reconnectMs} ms; deletion blocked, slots correct and same node accepted another run after release`,
    );

    stage = "disconnected successful terminal replay promotion";
    const replayTask = await task("Success while disconnected");
    const replayRun = (await dispatch(local, replayTask)).body.run;
    await until("adapter started before disconnect", () => localDaemon.fixture.ledger.read(replayRun));
    const replayEpoch = localWire.epoch;
    localWire.blackout = true;
    localWire.holdTerminalFor = replayRun.runId;
    const disconnected = once(localWire.socket, "close");
    localWire.socket.terminate();
    await disconnected;
    await localDaemon.fixture.finish(replayRun, "succeeded");
    await until("successful terminal buffered offline", async () =>
      (await localDaemon.buffer.getRun(replayRun.runId))?.terminal?.outcome === "succeeded",
    );
    localWire.blackout = false;
    await until("stopped RESUME acknowledged before terminal replay", () =>
      localWire.epoch > replayEpoch && isReconciled(localWire), 10_000,
    );
    const provisional = await pgRun(replayRun.runId);
    check(provisional.status === "failed" && provisional.release_evidence?.source === "daemon_resume" &&
      (await pgTask(replayTask.id)).column_id === blocked.id, "Stopped RESUME did not provisionally move the task to Blocked");
    const replayed = await until("daemon replayed its buffered successful terminal", () =>
      localWire.outbound.findLast((frame) => frame.sessionEpoch === localWire.epoch && frame.type === "RUN_EVENT" &&
        frame.payload.runId === replayRun.runId && frame.payload.kind === "terminal" &&
        frame.payload.data.outcome === "succeeded" && frame.payload.data.processTreeExitedAt),
    );
    localWire.holdTerminalFor = undefined;
    localWire.socket.send(serializeRuntimeFrame(replayed));
    await until("terminal replay promoted run in PostgreSQL", async () => {
      const run = await pgRun(replayRun.runId);
      return run.status === "succeeded" && run.release_evidence?.source === "daemon_event";
    });
    check((await pgTask(replayTask.id)).column_id === inReview.id, "Promoted task remained outside In Review");
    console.log("Round 2: Offline success replay promoted the PostgreSQL run to succeeded and moved Blocked → In Review");

    stage = "terminal event preserves a manual task move";
    const movedTask = await task("Manual move before terminal");
    const movedRun = (await dispatch(local, movedTask)).body.run;
    await until("adapter started before the manual move", () => localDaemon.fixture.ledger.read(movedRun));
    await move(movedTask, done.slug);
    check((await pgTask(movedTask.id)).column_id === done.id, "Manual move did not set the Done column");
    await localDaemon.fixture.finish(movedRun, "succeeded");
    await until("terminal event settled manually moved task's run", async () => {
      const run = await pgRun(movedRun.runId);
      return run.status === "succeeded" && run.release_evidence?.source === "daemon_event";
    });
    check((await pgTask(movedTask.id)).column_id === done.id, "Terminal event clobbered the manual move to Done");
    console.log("Round 2: Terminal event settled the run without undoing a manual move to Done");

    stage = "10: repository symlink escape and WebSocket frame limits";
    const escape = await node("Escape", "shared", "local");
    const escapeWire = { inbound: [], outbound: [] };
    const escapeDaemon = daemon(escape, escapeDir, escapeWire, escaped);
    escapeDaemon.client.start();
    await until(
      "escape daemon reconciled",
      async () =>
        isReconciled(escapeWire) &&
        (await listNode(escape))?.agents.includes(agentName),
    );
    const escapeResult = await dispatch(
      escape,
      await task("Symlink escape"),
      409,
    );
    check(
      escapeResult.body.code === "OFFER_REJECTED" &&
        escapeResult.body.message === "REPO_NOT_MAPPED" &&
        escapeWire.outbound.some(
          (frame) =>
            frame.type === "RUN_REJECT" &&
            frame.payload.reasonCode === "REPO_NOT_MAPPED",
        ) &&
        escapeDaemon.fixture.starts === 0,
      "Daemon accepted an escaped repository",
    );
    console.log(
      "10. Repository symlink outside allowedRoots: REPO_NOT_MAPPED; no adapter start",
    );

    await escapeDaemon.client.stop();
    for (const [payload, code] of [
      [Buffer.from("binary"), 1003],
      ["?", 1007],
      ["x".repeat(MAX_FRAME_BYTES + 1), 1009],
    ]) {
      const peer = rawPeer(escape.token);
      await until("frame-limit peer WELCOME", () =>
        peer.frames.some((frame) => frame.type === "WELCOME"),
      );
      peer.socket.send(payload);
      const result = await closeReceipt(peer.closed);
      check(result?.code === code, `Invalid frame did not close with ${code}`);
    }
    console.log(
      "Extra: binary, invalid JSON and oversize frames closed with 1003/1007/1009",
    );

    stage = "drain, resume and revocation of an active run";
    const manage = (action) =>
      json(`${route}/runtimes/${managed.node.nodeId}/${action}`, {
        method: "POST",
        user: owner,
      });
    const revocationTask = await task("Revocation retains active lock");
    check(
      (await manage("drain")).node.status === "draining",
      "Drain did not change node status",
    );
    check(
      (await dispatch(managed, revocationTask, 409)).body.code ===
        "NODE_DRAINING",
      "Draining node accepted a dispatch",
    );
    check(
      (await manage("resume")).node.status === "online",
      "Live node did not resume",
    );
    const revokedRun = (await dispatch(managed, revocationTask)).body.run;
    await until(
      "adapter active before node revocation",
      () => managedDaemon.fixture.starts === 2,
    );
    await manage("revoke");
    await until(
      "revoked daemon received RUN_CANCEL and closed",
      () =>
        managedWire.revoked?.code === 4003 &&
        managedWire.inbound.some(
          (frame) =>
            frame.type === "RUN_CANCEL" &&
            frame.payload.runId === revokedRun.runId,
        ),
    );
    const retained = await pgRun(revokedRun.runId);
    check(
      retained.status === "interrupted" && retained.released_at === null,
      "Revocation released an active lock without proof",
    );
    await json(`${route}/runtimes/${managed.node.nodeId}/resume`, {
      method: "POST",
      user: owner,
      status: 409,
    });
    console.log(
      "Extra: drain rejects dispatch; resume restores a live node; revoke sends RUN_CANCEL and retains active lock",
    );
  } catch (error) {
    if (
      error instanceof ProbeError ||
      error instanceof LocalDatabaseTargetError
    )
      throw error;
    throw new ProbeError(
      `Step 2 runtime verification failed during ${stage}; raw details suppressed (${error?.name ?? "unknown"})`,
    );
  } finally {
    const cleanup = [];
    async function clean(operation) {
      try {
        await operation();
      } catch {
        cleanup.push(false);
      }
    }
    await Promise.all(
      [...streams].map((reader) => clean(() => reader.cancel())),
    );
    await Promise.all([...clients].map((client) => clean(() => client.stop())));
    for (const socket of sockets) socket.terminate();
    if (api) await clean(() => api.stopOrbyt());
    if (stopNativeRealtime) await clean(() => stopNativeRealtime());
    if (dispatcher) await clean(() => dispatcher.destroy());
    for (const listener of [server, httpServer])
      if (listener?.listening)
        await clean(
          () =>
            new Promise((resolve, reject) =>
              listener.close((error) => (error ? reject(error) : resolve())),
            ),
        );
    if (apiPool) await clean(() => apiPool.end());
    if (fixtureWrites)
      await clean(async () => {
        const connection = await pool.connect();
        try {
          await connection.query("begin");
          await connection.query("delete from workspace where slug=$1", [
            marker,
          ]);
          await connection.query('delete from "user" where email=any($1)', [
            emails,
          ]);
          const {
            rows: [remaining],
          } = await connection.query(
            'select exists(select 1 from workspace where slug=$1) or exists(select 1 from "user" where email=any($2)) as found',
            [marker, emails],
          );
          check(!remaining.found, "Fixture rows remain after cleanup");
          await connection.query("commit");
        } catch (error) {
          await connection.query("rollback");
          throw error;
        } finally {
          connection.release();
        }
      });
    if (pool) await clean(() => pool.end());
    process.chdir(originalDirectory);
    if (directory)
      await clean(() => rm(directory, { recursive: true, force: true }));
    check(!cleanup.length, "Step 2 cleanup failed; raw details suppressed");
  }
  console.log(
    "PASS: real PostgreSQL + HTTPS/WSS + RuntimeDaemonClient; fixture rows and temporary directories removed",
  );
});
