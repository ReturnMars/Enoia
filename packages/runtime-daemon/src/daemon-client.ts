import { randomUUID } from "node:crypto";
import { arch, platform } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import WebSocket, { type ClientOptions, type RawData } from "ws";
import { DEFAULT_OFFLINE_TIMEOUT_MS, DEFAULT_RECONNECT_MAX_DELAY_MS, MAX_FRAME_BYTES, PROTOCOL_VERSION,
  ProtocolFrameError, limitTerminalDelivery, parseRuntimeFrame, processExitTimestampSchema, serializeRuntimeFrame,
  type CancelReason, type RejectReason, type ResumeRun, type RunEvent, type RunSnapshot, type RuntimeMessage,
  type TerminalDelivery, type TerminalOutcome } from "@enoia/protocol";
import { EventBufferStore } from "./event-buffer.ts";
import { RepositoryResolutionError, resolveRepositoryRootRealpath } from "./repo-whitelist.ts";
import type { CodegAdapter, LocalRunState, RepositoryMapping } from "./runtime-types.ts";
import type { LocalRunIdentity } from "./run-ledger.ts";
import { bundleDigest, collectGitArtifacts, runWorkspaceTest } from "./git-artifacts.ts";
import { MAX_CANDIDATE_BUNDLE_BYTES } from "./worktree.ts";

export type RuntimeWebSocketFactory = (url: URL, options: ClientOptions) => WebSocket;
export type RuntimeDaemonFault = "transport" | "protocol" | "repository" | "adapter" | "persistence" | "artifacts";
export type RuntimeRevokedEvent = { source: "http"; code: 401 } | { source: "websocket"; code: 4003 };
export interface RuntimeDaemonOptions {
  controlPlaneWsUrl: string | URL;
  controlPlaneHttpUrl?: string | URL;
  token: string;
  nodeId?: string;
  agents: readonly string[];
  maxConcurrency: number;
  repositories: ReadonlyMap<string, RepositoryMapping>;
  adapter: CodegAdapter;
  eventBuffer: EventBufferStore;
  websocketFactory?: RuntimeWebSocketFactory;
  clock?: () => Date;
  random?: () => number;
  baseReconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  pollIntervalMs?: number;
  onRevoked?: (event: RuntimeRevokedEvent) => void;
  onFault?: (fault: RuntimeDaemonFault) => void;
}

export function reconnectDelayMs(attempt: number, base = 250, max = DEFAULT_RECONNECT_MAX_DELAY_MS, random = Math.random) {
  const ceiling = Math.min(DEFAULT_RECONNECT_MAX_DELAY_MS, max, base * 2 ** Math.min(52, Math.max(0, attempt)));
  return Math.min(ceiling, Math.floor(ceiling * (0.5 + 0.5 * random())));
}

type Body = { [Kind in RuntimeMessage["type"]]: Pick<Extract<RuntimeMessage, { type: Kind }>, "type" | "payload"> }[RuntimeMessage["type"]];
type Offer = Extract<RuntimeMessage, { type: "RUN_OFFER" }>["payload"];
type Session = {
  socket: WebSocket; epoch: number; ready: boolean; resumed?: boolean; offers: Map<string, Offer>;
  inbound: Promise<void>; heartbeat?: NodeJS.Timeout; welcomeTimer: NodeJS.Timeout;
};
type Run = {
  identity: LocalRunIdentity; deadline: number; cursor: number;
  work: Promise<void>; state: LocalRunState | null; timer?: NodeJS.Timeout; finished: boolean;
  starting?: Promise<void>; adapterInvoked?: boolean;
  finalizing?: boolean;
  snapshot?: RunSnapshot;
};

function rawFrame(raw: RawData): Uint8Array {
  if (!Array.isArray(raw)) return new Uint8Array(raw);
  const size = raw.reduce((bytes, part) => bytes + part.byteLength, 0);
  if (size > MAX_FRAME_BYTES) throw new ProtocolFrameError("FRAME_TOO_LARGE");
  return Buffer.concat(raw, size);
}

const reconcile = { status: "reconcile_required" } as const;

export class RuntimeDaemonClient {
  readonly #options: RuntimeDaemonOptions;
  readonly #url: URL;
  readonly #httpUrl: URL;
  readonly #base: number;
  readonly #max: number;
  readonly #pollInterval: number;
  readonly #clock: () => Date;
  readonly #runs = new Map<string, Run>();
  readonly #uncertain = new Set<string>();
  #session: Session | undefined;
  #retry: NodeJS.Timeout | undefined;
  #attempt = 0;
  #started = false;
  #draining = false;
  #stopping: Promise<void> | undefined;

  constructor(options: RuntimeDaemonOptions) {
    let url: URL;
    try { url = new URL(options.controlPlaneWsUrl); } catch { throw new Error("Invalid control plane WSS URL"); }
    if (url.protocol !== "wss:" || url.username || url.password || url.search || url.hash) {
      throw new Error("Control plane requires a WSS URL without credentials, query or fragment");
    }
    if (!/^[A-Za-z0-9_.-]+$/.test(options.token) || !Number.isSafeInteger(options.maxConcurrency) || options.maxConcurrency < 1) {
      throw new Error("Invalid runtime token or concurrency");
    }
    this.#options = options;
    this.#url = url;
    const http = options.controlPlaneHttpUrl === undefined ? new URL("/", url.href.replace(/^wss:/, "https:")) : new URL(options.controlPlaneHttpUrl);
    if (!(http.protocol === "https:" || (http.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(http.hostname))) ||
      http.username || http.password || http.search || http.hash) throw new Error("Unsafe control plane HTTP URL");
    this.#httpUrl = http;
    this.#base = options.baseReconnectDelayMs ?? 250;
    this.#max = options.maxReconnectDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS;
    this.#pollInterval = options.pollIntervalMs ?? 250;
    this.#clock = options.clock ?? (() => new Date());
    if ([this.#base, this.#max, this.#pollInterval].some(value => !Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647)
      || this.#max > DEFAULT_RECONNECT_MAX_DELAY_MS) throw new RangeError("Invalid daemon interval");
  }

  #fault(fault: RuntimeDaemonFault) {
    try { this.#options.onFault?.(fault); } catch { process.emitWarning("Runtime daemon fault listener failed"); }
  }

  setDraining(draining: boolean) { this.#draining = draining; }

  start() {
    if (this.#started || this.#stopping) return;
    this.#started = true;
    this.#connect();
  }

  #scheduleReconnect() {
    if (this.#stopping || this.#retry) return;
    this.#retry = setTimeout(() => { this.#retry = undefined; this.#connect(); },
      reconnectDelayMs(this.#attempt++, this.#base, this.#max, this.#options.random));
  }

  #connect() {
    let socket: WebSocket;
    try {
      const factory = this.#options.websocketFactory ?? ((url, options) => new WebSocket(url, options));
      socket = factory(new URL(this.#url), { headers: { Authorization: `Bearer ${this.#options.token}` },
        maxPayload: MAX_FRAME_BYTES, followRedirects: false, perMessageDeflate: false, handshakeTimeout: DEFAULT_OFFLINE_TIMEOUT_MS });
    } catch { this.#fault("transport"); this.#scheduleReconnect(); return; }
    const session: Session = { socket, epoch: 0, ready: false, offers: new Map(), inbound: Promise.resolve(),
      welcomeTimer: setTimeout(() => socket.terminate(), DEFAULT_OFFLINE_TIMEOUT_MS) };
    this.#session = session;
    socket.on("unexpected-response", (request, response) => {
      response.destroy();
      request.destroy();
      if (this.#session === session && response.statusCode === 401) this.#revoked({ source: "http", code: 401 });
      else socket.terminate();
    });
    socket.on("error", () => { if (!this.#stopping) this.#fault("transport"); });
    socket.on("close", code => {
      clearTimeout(session.welcomeTimer);
      clearInterval(session.heartbeat);
      if (this.#session !== session) return;
      this.#session = undefined;
      if (code === 4003) this.#revoked({ source: "websocket", code: 4003 });
      else this.#scheduleReconnect();
    });
    socket.on("message", (raw, binary) => {
      session.inbound = session.inbound.then(async () => {
        if (this.#session !== session || this.#stopping) return;
        if (binary) throw new ProtocolFrameError("INVALID_FRAME");
        await this.#handle(session, parseRuntimeFrame(rawFrame(raw)));
      }).catch(error => {
        this.#fault(error instanceof ProtocolFrameError ? "protocol" : "persistence");
        socket.terminate();
      });
    });
  }

  #revoked(event: RuntimeRevokedEvent) {
    if (this.#stopping) return;
    void this.#shutdown("revoked").catch(() => this.#fault("persistence"));
    try { this.#options.onRevoked?.(event); } catch { process.emitWarning("Runtime daemon revocation listener failed"); }
  }

  #send(session: Session, body: Body) {
    if (this.#session !== session || session.socket.readyState !== WebSocket.OPEN) return;
    const frame = serializeRuntimeFrame({ v: PROTOCOL_VERSION, sessionEpoch: session.epoch,
      messageId: randomUUID(), traceId: randomUUID(), ...body });
    session.socket.send(frame, error => {
      if (error && !this.#stopping) { this.#fault("transport"); session.socket.terminate(); }
    });
  }

  #stream(event: RunEvent) {
    const session = this.#session;
    if (session?.ready) this.#send(session, { type: "RUN_EVENT", payload: event });
  }

  async #welcome(session: Session, payload: Extract<RuntimeMessage, { type: "WELCOME" }>["payload"]) {
    if (session.epoch || (this.#options.nodeId && payload.nodeId !== this.#options.nodeId)) throw new ProtocolFrameError("INVALID_FRAME");
    session.epoch = payload.sessionEpoch;
    this.#send(session, { type: "HELLO", payload: { os: platform(), arch: arch(), agents: [...this.#options.agents],
      maxConcurrency: this.#options.maxConcurrency, repoIds: [...this.#options.repositories.keys()] } });
    await Promise.all([...this.#runs.values()].map(run => run.starting));
    if (this.#session !== session) return;
    const ledger = new Map((await this.#options.adapter.listLedger?.() ?? []).map(record => [record.enoiaRunId, record]));
    const runIds = new Set([...(await this.#options.eventBuffer.listRunIds()), ...ledger.keys(), ...this.#runs.keys()]);
    const reports: ResumeRun[] = [];
    for (const runId of runIds) {
      const buffered = await this.#options.eventBuffer.getRun(runId);
      const entry = ledger.get(runId);
      const active = this.#runs.get(runId);
      if (buffered?.reconciliationResolved) continue;
      const fence = buffered?.fence ?? entry?.fence ?? active?.identity.fence;
      if (fence === undefined) continue;
      if (buffered?.terminal && buffered.ackedSeq === buffered.lastSeq && buffered.terminal.outcome !== "reconcile_required") continue;
      let state = active?.state ?? reconcile;
      if (active?.finalizing && state.status === "stopped" && state.localExecId) state = { status: "running", localExecId: state.localExecId };
      if (buffered?.terminal) {
        const { outcome, processTreeExitedAt } = buffered.terminal;
        state = outcome !== "reconcile_required" && processTreeExitedAt
          ? { status: "stopped", localExecId: entry?.codegRunId ?? "", processTreeExitedAt, outcome } : reconcile;
      } else if (!active && entry && entry.fence === fence) {
        state = await this.#options.adapter.inspect({ runId, fence }).catch(() => { this.#fault("adapter"); return reconcile; });
        if (state.status === "running") this.#track({ runId, fence }, Infinity, state);
        else if (state.status === "stopped" && processExitTimestampSchema.safeParse(state.processTreeExitedAt).success) {
          const missingArtifacts = state.outcome === "succeeded" && !!this.#options.adapter.artifactEnvironment;
          await this.#options.eventBuffer.append(runId, fence, "terminal", {
            outcome: missingArtifacts ? "failed" : state.outcome ?? "failed", processTreeExitedAt: state.processTreeExitedAt,
            ...(missingArtifacts ? { errorCode: "ARTIFACT_COLLECTION_INTERRUPTED" } : {}),
          });
        }
      }
      const processTreeExitedAt = state.status === "stopped" && processExitTimestampSchema.safeParse(state.processTreeExitedAt).success
        ? state.processTreeExitedAt : null;
      const status = state.status === "running" ? "running" : processTreeExitedAt ? "stopped" : "reconcile_required";
      if (status === "reconcile_required" && !active) this.#uncertain.add(runId);
      reports.push({ runId, fence, lastSeq: await this.#options.eventBuffer.getLastSeq(runId), processAlive: status === "running", state: status,
        localExecId: state.status === "reconcile_required" ? entry?.codegRunId ?? null : state.localExecId || null, processTreeExitedAt });
    }
    this.#send(session, { type: "RESUME", payload: { runs: reports } });
    session.ready = true;
    for (const report of reports) {
      for (const event of await this.#options.eventBuffer.getPending(report.runId)) this.#send(session, { type: "RUN_EVENT", payload: event });
    }
    if (this.#session !== session) return;
    clearTimeout(session.welcomeTimer);
    this.#attempt = 0;
    session.heartbeat = setInterval(() => this.#heartbeat(session), Math.min(payload.heartbeatIntervalMs, 2_147_483_647));
  }

  #heartbeat(session: Session) {
    try {
      const activeRunIds = [...this.#runs.keys()];
      this.#send(session, { type: "HEARTBEAT", payload: { activeRunIds, usedSlots: activeRunIds.length + session.offers.size,
        maxConcurrency: this.#options.maxConcurrency } });
    } catch { this.#fault("protocol"); session.socket.terminate(); }
  }

  async #resolveReconciliation(runIds: readonly string[]) {
    const { adapter, eventBuffer } = this.#options;
    for (const runId of runIds) {
      if (!this.#uncertain.has(runId) || this.#runs.has(runId)) continue;
      const buffered = await eventBuffer.getRun(runId);
      const entry = (await adapter.listLedger?.())?.find(record => record.enoiaRunId === runId);
      const fence = buffered?.fence ?? entry?.fence;
      if (fence === undefined || (entry && entry.fence !== fence)) continue;
      const identity = { runId, fence };
      const exited = await (async () => {
        const state = await adapter.inspect(identity);
        if (state.status === "running") return false;
        return (state.status === "stopped" && processExitTimestampSchema.safeParse(state.processTreeExitedAt).success)
          || (await adapter.isProcessTreeExited?.(identity)) === true;
      })().catch(() => { this.#fault("adapter"); return false; });
      if (!exited || this.#runs.has(runId)) continue;
      await eventBuffer.resolveReconciliation(runId, fence);
      this.#uncertain.delete(runId);
    }
  }

  async #offer(session: Session, offer: Offer) {
    let reasonCode: RejectReason | undefined;
    let detail: string | undefined;
    if (this.#draining) reasonCode = "DRAINING";
    else if (session.offers.has(offer.runId) || this.#runs.has(offer.runId) || await this.#options.eventBuffer.getRun(offer.runId)) reasonCode = "DUPLICATE_RUN";
    else if (this.#uncertain.size) reasonCode = "RECONCILING";
    else if (this.#runs.size + session.offers.size >= this.#options.maxConcurrency) reasonCode = "SLOTS_FULL";
    else if (!this.#options.agents.length || (offer.agent && !this.#options.agents.includes(offer.agent))) reasonCode = "AGENT_UNAVAILABLE";
    else {
      try { await resolveRepositoryRootRealpath(this.#options, offer.repoId); }
      catch (error) {
        reasonCode = error instanceof RepositoryResolutionError ? "REPO_NOT_MAPPED" : "INTERNAL_ERROR";
        if (error instanceof RepositoryResolutionError) detail = error.code;
        this.#fault("repository");
      }
    }
    if (reasonCode) this.#send(session, { type: "RUN_REJECT", payload: { runId: offer.runId, reasonCode, ...(detail ? { detail } : {}) } });
    else if (this.#session === session) {
      session.offers.set(offer.runId, offer);
      this.#send(session, { type: "RUN_ACCEPT", payload: { runId: offer.runId } });
    }
  }

  async #handle(session: Session, frame: RuntimeMessage) {
    if (frame.type === "WELCOME") return this.#welcome(session, frame.payload);
    if (frame.sessionEpoch !== session.epoch || !session.ready) throw new ProtocolFrameError("INVALID_FRAME");
    switch (frame.type) {
      case "RESUME_ACK":
        session.resumed = true;
        return this.#resolveReconciliation(frame.payload.resolvedRunIds);
      case "RUN_OFFER": return this.#offer(session, frame.payload);
      case "RUN_START": return this.#startRun(session, frame.payload.snapshot);
      case "RUN_CANCEL": {
        const { runId, fence, reason } = frame.payload;
        const run = this.#runs.get(runId);
        if (fence === 0) session.offers.delete(runId);
        if (run?.identity.fence === fence) this.#cancel(run, reason);
        else if (fence > 0 && !run) {
          const buffered = await this.#options.eventBuffer.getRun(runId);
          if (buffered?.terminal || (buffered && buffered.fence !== fence)) return;
          if (!buffered) {
            const entry = (await this.#options.adapter.listLedger?.())?.find(record => record.enoiaRunId === runId);
            if ((entry && entry.fence !== fence) || !await this.#options.eventBuffer.claimRun(runId, fence)) return;
          }
          this.#cancel(this.#track({ runId, fence }, Infinity, null), reason);
        }
        return;
      }
      case "EVENT_ACK": return this.#options.eventBuffer.acknowledge(frame.payload.runId, frame.payload.ackedSeq);
      default: throw new ProtocolFrameError("INVALID_FRAME");
    }
  }

  async #startRun(session: Session, snapshot: RunSnapshot) {
    const { runId, fence, repoId } = snapshot;
    if (this.#runs.has(runId)) return;
    const offer = session.offers.get(runId);
    session.offers.delete(runId);
    const run = this.#track({ runId, fence }, snapshot.timeoutSec * 1000, null);
    run.snapshot = snapshot;
    run.adapterInvoked = false;
    const failBeforeStart = (errorCode?: string) => this.#settle(run, {
      status: "stopped", localExecId: "", outcome: "failed", processTreeExitedAt: this.#clock().toISOString(),
      ...(errorCode ? { errorCode } : {}),
    });
    run.starting = this.#queue(run, async () => {
      const ledger = (await this.#options.adapter.listLedger?.())?.find(record => record.enoiaRunId === runId);
      if (ledger) { this.#forget(run); return; }
      if (!await this.#options.eventBuffer.claimRun(runId, fence)) { this.#forget(run); return; }
      if (!offer || this.#session !== session || this.#draining || this.#uncertain.size || this.#stopping || offer.repoId !== repoId || offer.agent !== snapshot.agent
        || offer.taskId !== snapshot.taskId || offer.role !== snapshot.role || offer.timeoutSec !== snapshot.timeoutSec) {
        return failBeforeStart();
      }
      let root: string;
      try { root = await resolveRepositoryRootRealpath(this.#options, repoId); }
      catch { this.#fault("repository"); return failBeforeStart(snapshot.candidateCommit ? "COMMIT_NOT_AVAILABLE" : undefined); }
      this.#stream(await this.#options.eventBuffer.append(runId, fence, "phase", { phase: "starting" }));
      if (this.#session !== session || this.#stopping) return failBeforeStart();
      run.adapterInvoked = true;
      run.state = await this.#callAdapter(() => this.#options.adapter.start(snapshot, root,
        snapshot.candidateBundleSha256 ? () => this.#fetchCandidate(snapshot, session) : undefined));
      if (run.state.status !== "running") await this.#settle(run, run.state);
      else {
        this.#stream(await this.#options.eventBuffer.append(runId, fence, "phase", { phase: "running" }));
        this.#poll(run);
      }
    }).finally(() => { delete run.starting; });
  }

  async #fetchCandidate(snapshot: RunSnapshot, session: Session) {
    if (this.#session !== session) throw new Error("Candidate session is no longer active");
    const digest = snapshot.candidateBundleSha256?.toLowerCase();
    if (!digest) throw new Error("Candidate bundle digest is required");
    const url = new URL(`/api/runtime/v1/runs/${encodeURIComponent(snapshot.runId)}/candidate-bundle`, this.#httpUrl);
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000), headers: {
      authorization: `Bearer ${this.#options.token}`, "x-enoia-session-epoch": String(session.epoch),
      "x-enoia-run-fence": String(snapshot.fence), "x-enoia-bundle-sha256": digest,
    } });
    if (!response.ok || !response.body || response.headers.get("x-enoia-bundle-sha256")?.toLowerCase() !== digest ||
      Number(response.headers.get("content-length")) > MAX_CANDIDATE_BUNDLE_BYTES) {
      await response.body?.cancel();
      throw new Error("Candidate bundle download rejected");
    }
    let total = 0;
    const parts: Uint8Array[] = [];
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(parts, total);
        total += value.byteLength;
        if (total > MAX_CANDIDATE_BUNDLE_BYTES) throw new Error("Candidate bundle exceeds size limit");
        parts.push(value);
      }
    } finally { await reader.cancel(); }
  }

  #track(identity: LocalRunIdentity, timeoutMs: number, state: LocalRunState | null) {
    const startedAt = this.#clock().getTime();
    const run: Run = { identity, deadline: startedAt + timeoutMs, state, cursor: 0, work: Promise.resolve(), finished: false };
    this.#runs.set(identity.runId, run);
    if (state?.status === "running") this.#poll(run);
    return run;
  }

  #queue(run: Run, action: () => Promise<void>) {
    run.work = run.work.then(async () => { if (!run.finished) await action(); }).catch(async () => {
      this.#fault("persistence");
      if (run.adapterInvoked !== false) {
        if (run.state?.status === "running" || run.state === null) await this.#callAdapter(() => this.#options.adapter.cancel(run.identity));
        this.#uncertain.add(run.identity.runId);
      }
      this.#forget(run);
      this.#session?.socket.terminate();
    });
    return run.work;
  }

  async #callAdapter(action: () => Promise<LocalRunState>) {
    try { return await action(); } catch { this.#fault("adapter"); return reconcile; }
  }

  #poll(run: Run) {
    run.timer = setTimeout(() => this.#queue(run, async () => {
      if (this.#clock().getTime() >= run.deadline) return this.#cancelNow(run, "timeout");
      const { adapter, eventBuffer } = this.#options;
      const { runId, fence } = run.identity;
      if (adapter.readEvents) {
        let batch: Awaited<ReturnType<NonNullable<CodegAdapter["readEvents"]>>> | undefined;
        try { batch = await adapter.readEvents(run.identity, run.cursor); } catch { this.#fault("adapter"); }
        if (batch) {
          if (batch.gap) this.#stream(await eventBuffer.append(runId, fence, "log", { message: "Codeg event stream gap" }, true));
          for (const event of batch.events) {
            if (event.kind === "terminal") continue;
            try {
              this.#stream(await eventBuffer.append(runId, fence, event.kind, event.data, event.truncated));
            } catch (error) {
              if (!(error instanceof ProtocolFrameError) && !(error instanceof Error && error.name === "ZodError")) throw error;
              this.#stream(await eventBuffer.append(runId, fence, "log", { message: "Codeg event exceeds frame limit or is invalid" }, true));
            }
          }
          run.cursor = batch.next;
        }
      }
      run.state = await this.#callAdapter(() => adapter.inspect(run.identity));
      if (run.state.status === "running") this.#poll(run);
      else await this.#settle(run, run.state);
    }), this.#pollInterval);
  }

  #cancel(run: Run, reason: CancelReason) { return this.#queue(run, () => this.#cancelNow(run, reason)); }

  async #cancelNow(run: Run, reason: CancelReason) {
    const state = await this.#callAdapter(() => this.#options.adapter.cancel(run.identity));
    await this.#settle(run, state, reason === "timeout" ? "timed_out" : "cancelled");
  }

  async #settle(run: Run, state: LocalRunState, requestedOutcome?: TerminalOutcome) {
    const { runId, fence } = run.identity;
    const proof = state.status === "stopped" && processExitTimestampSchema.safeParse(state.processTreeExitedAt).success
      ? state.processTreeExitedAt : null;
    const outcome = proof && state.status === "stopped"
      ? state.outcome === "timed_out" ? state.outcome : requestedOutcome ?? state.outcome ?? "failed"
      : "reconcile_required";
    run.state = proof ? state : reconcile;
    run.finalizing = true;
    if (!proof) this.#uncertain.add(runId);
    let delivery: TerminalDelivery = {};
    if (proof && state.status === "stopped" && state.workspace && run.snapshot && !run.snapshot.candidateCommit && this.#options.adapter.artifactEnvironment) {
      delivery = await this.#artifacts(run.snapshot, state.workspace, outcome);
    }
    if (proof && state.status === "stopped") delivery = limitTerminalDelivery({ ...delivery,
      acpSessionId: state.acpSessionId, finalOutput: state.finalOutput, errorCode: state.errorCode ?? delivery.errorCode }, [this.#options.token]);
    this.#stream(await this.#options.eventBuffer.append(runId, fence, "terminal", { outcome, processTreeExitedAt: proof, ...delivery }));
    this.#forget(run);
  }

  async #artifacts(snapshot: RunSnapshot, workspace: NonNullable<Extract<LocalRunState, { status: "stopped" }>["workspace"]>, outcome: TerminalOutcome) {
    const { runId, fence } = snapshot;
    const { adapter, token, eventBuffer } = this.#options;
    const delivery: TerminalDelivery = { branchName: workspace.branchName };
    if (!await adapter.isProcessTreeExited?.(snapshot)) return delivery;
    const { path, env } = adapter.artifactEnvironment!;
    try {
      const artifacts = await collectGitArtifacts(workspace, snapshot, outcome, path);
      const diff = limitTerminalDelivery({ diffSummary: artifacts.diffSummary }, [token]).diffSummary!;
      Object.assign(delivery, { headCommit: artifacts.headCommit, hasCommits: artifacts.hasCommits, diffSummary: diff });
      this.#stream(await eventBuffer.append(runId, fence, "diff", diff, Boolean(diff.patchTruncated || diff.filesTruncated)));
      if (snapshot.role !== "reviewer" && snapshot.testCommand && outcome === "succeeded") {
        try {
          const result = await runWorkspaceTest(workspace, snapshot.testCommand, path, env, snapshot.timeoutSec);
          const test = limitTerminalDelivery({ testSummary: result }, [token]).testSummary!;
          delivery.testSummary = test;
          this.#stream(await eventBuffer.append(runId, fence, "test_result", test, test.outputTruncated));
        } catch { delivery.errorCode = "TEST_EXECUTION_FAILED"; }
      }
      if (artifacts.bundle) {
        const { bundle, headCommit, branchName } = artifacts;
        const sha = bundleDigest(bundle);
        try {
          const signal = AbortSignal.timeout(30_000);
          const url = new URL(`/api/runtime/v1/runs/${encodeURIComponent(runId)}/bundle`, this.#httpUrl);
          const body = new Uint8Array(bundle);
          for (;;) {
            signal.throwIfAborted();
            const session = this.#session;
            if (session?.resumed) {
              const response = await fetch(url, { method: "POST", redirect: "error", signal,
                headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream", "content-length": String(body.byteLength),
                  "X-Enoia-Session-Epoch": String(session.epoch), "X-Enoia-Run-Fence": String(fence), "X-Enoia-Head-Branch": branchName,
                  "X-Enoia-Head-Commit": headCommit, "X-Enoia-Bundle-Sha256": sha }, body }).catch(() => null);
              await response?.body?.cancel();
              if (response?.ok) break;
              if (this.#session === session) throw new Error("Bundle upload rejected");
            }
            await wait(250, undefined, { signal });
          }
          Object.assign(delivery, { bundleSha256: sha, bundleBytes: bundle.byteLength });
        } catch { delivery.errorCode = "BUNDLE_UPLOAD_FAILED"; }
      } else if (artifacts.bundleError) delivery.errorCode = "BUNDLE_CREATE_FAILED";
    } catch {
      this.#fault("artifacts");
      delivery.errorCode = "ARTIFACT_COLLECTION_FAILED";
    }
    delivery.usage = { available: false, reason: "runtime_core_unreported" };
    this.#stream(await eventBuffer.append(runId, fence, "usage", delivery.usage));
    return limitTerminalDelivery(delivery, [token]);
  }

  #forget(run: Run) {
    run.finished = true;
    clearTimeout(run.timer);
    this.#runs.delete(run.identity.runId);
  }

  stop() { return this.#shutdown("user"); }

  #shutdown(reason: CancelReason) {
    this.#stopping ??= Promise.resolve().then(async () => {
      clearTimeout(this.#retry);
      const session = this.#session;
      if (session) {
        session.offers.clear();
        clearTimeout(session.welcomeTimer);
        clearInterval(session.heartbeat);
        await session.inbound;
      }
      await Promise.all([...this.#runs.values()].map(run => this.#cancel(run, reason)));
      if (session?.socket.readyState === WebSocket.OPEN) session.socket.close(1000, "Daemon stopped");
      else session?.socket.terminate();
    });
    return this.#stopping;
  }
}
