import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import {
  mayUseTaskAllow,
  attemptTerminalSchema,
  parseRuntimeV2Frame,
  serializeRuntimeV2Frame,
  runtimeHelloV2Schema,
  MAX_FRAME_BYTES,
  type RuntimeV2Frame,
  type PayloadV2,
  type AttemptStart,
  type AttemptTerminal,
  type RunEvent,
} from "@enoia/protocol";
import {
  type RuntimeWebSocketFactory,
  reconnectDelayMs,
} from "./daemon-client.ts";
import { EventBufferStore } from "./event-buffer.ts";
import { ManagedCodegAdapter } from "./codeg-adapter.ts";
import type { LocalRunState } from "./runtime-types.ts";
import {
  materializeTaskReply,
  createTaskWorkspace,
  removeTaskWorkspace,
  taskDirectory,
  uploadTaskOutputs,
} from "./task-workspace.ts";

type Hello = PayloadV2<"HELLO_V2">;
export interface RuntimeV2DaemonOptions {
  controlPlaneWsUrl: string;
  token: string;
  stateDirectory: string;
  adapter: ManagedCodegAdapter;
  telemetry: () => Hello | Promise<Hello>;
  websocketFactory?: RuntimeWebSocketFactory;
  pollIntervalMs?: number;
  onFault?: (error: Error) => void;
}
type Job = { fence: number; cancel: boolean; work?: Promise<void> };
type Offer = PayloadV2<"ATTEMPT_OFFER">;
export function rejectV2Offer(
  h: Hello,
  p: Offer,
): PayloadV2<"ATTEMPT_REJECT">["reasonCode"] | undefined {
  if (
    p.workspaceMode !== "non_repo_task" ||
    !h.workspaceModes.includes(p.workspaceMode)
  )
    return "WORKSPACE_MODE_UNSUPPORTED";
  if (h.quota?.paused) return "QUOTA_PAUSED";
  if (h.disk && h.disk.availableBytes < h.disk.minReserveBytes)
    return "DISK_LOW";
  if (!h.agents.some((a) => a.available && a.agent === p.agent))
    return "AGENT_UNAVAILABLE";
  if (
    !h.models.some(
      (m) =>
        m.agent === p.agent &&
        m.modelId === p.model &&
        m.dataBoundary === p.dataBoundary,
    ) ||
    !h.dataBoundaries.includes(p.dataBoundary)
  )
    return "DATA_BOUNDARY_DENIED";
  if (!p.capabilities.every((c) => h.capabilities.includes(c)))
    return "CAPABILITY_DENIED";
}
export class RuntimeV2DaemonClient {
  private url: URL;
  private http: URL;
  private socket?: WebSocket;
  private epoch = 0;
  private ready = false;
  private replayTail: RunEvent[] | undefined;
  private seq = 0;
  private stopped = true;
  private retries = 0;
  private retry: NodeJS.Timeout | undefined;
  private beat: NodeJS.Timeout | undefined;
  private offers = new Map<string, Offer>();
  private jobs = new Map<string, Job>();
  private uncertain = new Set<string>();
  private events: EventBufferStore;
  private root: string;
  private options: RuntimeV2DaemonOptions;
  constructor(options: RuntimeV2DaemonOptions) {
    this.options = options;
    this.url = new URL(options.controlPlaneWsUrl);
    if (
      this.url.username ||
      this.url.password ||
      this.url.search ||
      this.url.hash ||
      !(
        this.url.protocol === "wss:" ||
        (this.url.protocol === "ws:" &&
          ["127.0.0.1", "[::1]"].includes(this.url.hostname))
      )
    )
      throw Error("Unsafe Runtime v2 URL");
    this.url.pathname = "/api/runtime/v2/ws";
    this.http = new URL(this.url);
    this.http.protocol = this.url.protocol === "ws:" ? "http:" : "https:";
    this.events = new EventBufferStore(
      join(options.stateDirectory, "v2-events"),
    );
    this.root = join(options.stateDirectory, "tasks");
  }
  private fault(e: unknown) {
    const error = e instanceof Error ? e : new Error("Runtime v2 failed");
    if (this.options.onFault) this.options.onFault(error);
    else console.error("Runtime v2 operation failed", error.name);
  }
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }
  async stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    clearInterval(this.beat);
    this.socket?.close();
    for (const j of this.jobs.values()) j.cancel = true;
    await Promise.all([...this.jobs.values()].map((j) => j.work));
  }
  private connect() {
    const options = {
      headers: { authorization: `Bearer ${this.options.token}` },
      perMessageDeflate: false,
      maxPayload: MAX_FRAME_BYTES,
      handshakeTimeout: 15000,
    };
    const ws =
      this.options.websocketFactory?.(this.url, options) ??
      new WebSocket(this.url, options);
    this.socket = ws;
    this.ready = false;
    this.epoch = 0;
    this.seq = 0;
    let chain = Promise.resolve();
    ws.on("message", (raw, binary) => {
      chain = chain
        .then(async () => {
          if (this.socket !== ws || ws.readyState !== WebSocket.OPEN) return;
          if (binary) throw Error("Expected text");
          await this.handle(parseRuntimeV2Frame(raw.toString()));
        })
        .catch((e) => {
          this.fault(e);
          ws.close(1008, "Invalid runtime frame");
        });
    });
    ws.on("unexpected-response", (_req, res) => {
      if (res.statusCode === 401) {
        this.stopped = true;
        for (const job of this.jobs.values()) job.cancel = true;
      }
      res.resume();
      ws.terminate();
    });
    ws.on("error", (e) => this.fault(e));
    ws.on("close", (code) => {
      clearInterval(this.beat);
      this.ready = false;
      this.offers.clear();
      this.replayTail = undefined;
      if (code === 4003) {
        this.stopped = true;
        for (const job of this.jobs.values()) job.cancel = true;
      }
      if (!this.stopped && code !== 4003)
        this.retry = setTimeout(
          () => this.connect(),
          reconnectDelayMs(this.retries++),
        );
    });
  }
  private send<T extends RuntimeV2Frame["type"]>(
    type: T,
    payload: PayloadV2<T>,
  ) {
    if (this.socket?.readyState !== WebSocket.OPEN)
      throw Error("Runtime disconnected");
    this.socket.send(
      serializeRuntimeV2Frame({
        v: 2,
        sessionEpoch: this.epoch,
        messageId: randomUUID(),
        traceId: randomUUID(),
        type,
        payload,
      }),
    );
  }
  private async hello() {
    return runtimeHelloV2Schema.parse(await this.options.telemetry());
  }
  private async localAttempts() {
    const rows: PayloadV2<"RESUME_V2">["attempts"] = [];
    for (const id of await this.events.listRunIds()) {
      const buf = await this.events.getRun(id);
      if (
        !buf ||
        buf.reconciliationResolved ||
        (buf.terminal &&
          buf.ackedSeq === buf.lastSeq &&
          buf.terminal.outcome !== "reconcile_required")
      )
        continue;
      const ref = { runId: id, fence: buf.fence },
        entry = await this.options.adapter.readLedger(ref),
        alive = entry
          ? !(await this.options.adapter.isProcessTreeExited(ref))
          : this.jobs.has(id);
      // Upload and terminal buffering are still part of a live local job, even after Codeg exits.
      const exited =
        alive || (this.jobs.has(id) && !buf.terminal)
          ? null
          : (entry?.processTreeExitedAt ?? null);
      rows.push({
        attemptId: id,
        fence: buf.fence,
        localExecId: entry?.codegRunId ?? null,
        ...(entry?.acpSessionId ? { acpSessionId: entry.acpSessionId } : {}),
        lastSeq: buf.lastSeq,
        processAlive: alive,
        state: exited
          ? "stopped"
          : this.jobs.has(id)
            ? "running"
            : "reconcile_required",
        processTreeExitedAt: exited,
      });
      if (!this.jobs.has(id) && !exited) this.uncertain.add(id);
    }
    return rows;
  }
  private async handle(frame: RuntimeV2Frame) {
    if (frame.type === "WELCOME_V2" && !this.epoch) {
      this.epoch = frame.sessionEpoch;
      this.send("HELLO_V2", await this.hello());
      this.send("RESUME_V2", { attempts: await this.localAttempts() });
      this.beat = setInterval(() => {
        if (this.ready) void this.heartbeat().catch((e) => this.fault(e));
      }, frame.payload.heartbeatIntervalMs);
      return;
    }
    if (!this.epoch || frame.sessionEpoch !== this.epoch)
      throw Error("Unexpected session epoch");
    if (frame.type === "RESUME_ACK_V2" && !this.ready) {
      for (const ref of frame.payload.resolvedAttempts) {
        const b = await this.events.getRun(ref.attemptId);
        if (b?.fence !== ref.fence) throw Error("Invalid resolved fence");
        if (
          this.jobs.has(ref.attemptId) ||
          !(await this.options.adapter.isProcessTreeExited({
            runId: ref.attemptId,
            fence: ref.fence,
          }))
        ) {
          this.uncertain.add(ref.attemptId);
          continue;
        }
        await this.events.resolveReconciliation(ref.attemptId, ref.fence);
        this.uncertain.delete(ref.attemptId);
        if (ref.cleanupWorkspace && b.terminal?.outcome === "succeeded")
          await this.cleanup(ref.attemptId, ref.fence);
      }
      this.retries = 0;
      const sent = new Map<string, number>();
      this.replayTail = [];
      for (const id of await this.events.listRunIds()) {
        const b = await this.events.getRun(id);
        if (!b?.reconciliationResolved)
          for (const event of await this.events.getPending(id)) {
            this.replay(event);
            sent.set(id, event.seq);
          }
      }
      for (const event of this.replayTail)
        if (event.seq > (sent.get(event.runId) ?? 0)) this.replay(event);
      this.replayTail = undefined;
      this.ready = true;
      return;
    }
    if (!this.ready) throw Error("Runtime not reconciled");
    switch (frame.type) {
      case "SYNC_REQUIRED":
        this.seq = 0;
        this.send("HELLO_V2", await this.hello());
        return;
      case "ATTEMPT_OFFER": {
        const offer = frame.payload,
          h = await this.hello(),
          ref = { attemptId: offer.attemptId, fence: offer.fence };
        const reason = this.stopped
          ? "DRAINING"
          : this.uncertain.size
            ? "RECONCILING"
            : this.offers.has(ref.attemptId) ||
                this.jobs.has(ref.attemptId) ||
                (await this.events.getRun(ref.attemptId))
              ? "DUPLICATE_ATTEMPT"
              : this.jobs.size + this.offers.size >= h.maxConcurrency
                ? "SLOTS_FULL"
                : rejectV2Offer(h, offer);
        if (reason) this.send("ATTEMPT_REJECT", { ...ref, reasonCode: reason });
        else {
          this.offers.set(ref.attemptId, offer);
          setTimeout(() => {
            if (this.offers.get(ref.attemptId) === offer)
              this.offers.delete(ref.attemptId);
          }, 20000).unref();
          this.send("ATTEMPT_ACCEPT", ref);
        }
        return;
      }
      case "ATTEMPT_START": {
        const start = frame.payload,
          offer = this.offers.get(start.attemptId);
        this.offers.delete(start.attemptId);
        if (
          !offer ||
          offer.fence !== start.fence ||
          offer.agent !== start.agent ||
          offer.model !== start.model ||
          offer.workspaceMode !== start.workspace.mode ||
          start.workspace.mode !== "non_repo_task" ||
          start.artifactUploadPath !==
            `/api/runtime/v2/attempts/${start.attemptId}/artifacts` ||
          (start.permissionMode === "allow" &&
            !mayUseTaskAllow(offer.capabilities)) ||
          start.grantedCapabilities?.some(
            (c) => !offer.capabilities.includes(c),
          ) ||
          !(await this.events.claimRun(start.attemptId, start.fence))
        )
          throw Error("Attempt did not match accepted offer");
        const job: Job = { fence: start.fence, cancel: false };
        this.jobs.set(start.attemptId, job);
        job.work = this.execute(start, job)
          .catch((e) => {
            this.uncertain.add(start.attemptId);
            this.fault(e);
            this.socket?.close(1011, "Execution requires reconciliation");
          })
          .finally(() => this.jobs.delete(start.attemptId));
        return;
      }
      case "ATTEMPT_CANCEL": {
        if (
          this.offers.get(frame.payload.attemptId)?.fence ===
          frame.payload.fence
        )
          this.offers.delete(frame.payload.attemptId);
        const job = this.jobs.get(frame.payload.attemptId);
        if (job?.fence === frame.payload.fence) job.cancel = true;
        return;
      }
      case "ATTEMPT_EVENT_ACK": {
        const a = frame.payload,
          b = await this.events.getRun(a.attemptId);
        if (!b || a.fence !== b.fence) throw Error("Invalid acknowledgement");
        await this.events.acknowledge(a.attemptId, a.ackedSeq);
        if (
          a.cleanupWorkspace &&
          b.terminal?.outcome === "succeeded" &&
          a.ackedSeq === b.lastSeq &&
          b.ackedSeq < a.ackedSeq
        )
          await this.cleanup(a.attemptId, a.fence);
        return;
      }
      default:
        throw Error("Unexpected Runtime v2 message");
    }
  }
  private cleanup(id: string, fence: number) {
    return removeTaskWorkspace(taskDirectory(this.root, id, fence));
  }
  private async heartbeat() {
    const h = await this.hello();
    this.send("HEARTBEAT_V2", {
      seq: ++this.seq,
      sampledAt: new Date().toISOString(),
      activeAttemptIds: [...this.jobs.keys()],
      freeSlots: this.uncertain.size
        ? 0
        : Math.max(0, h.maxConcurrency - this.jobs.size - this.offers.size),
      models: h.models,
      quota: h.quota,
      disk: h.disk,
    });
  }
  private replay(event: RunEvent) {
    const ref = { attemptId: event.runId, fence: event.fence, seq: event.seq };
    if (event.kind === "terminal")
      this.send("ATTEMPT_EVENT", {
        ...ref,
        kind: "terminal",
        data: attemptTerminalSchema.parse(event.data.terminal),
      });
    else if (event.kind === "phase" && typeof event.data.phase === "string")
      this.send("ATTEMPT_EVENT", {
        ...ref,
        kind: "phase",
        data: {
          phase: event.data.phase,
          ...(typeof event.data.acpSessionId === "string"
            ? { acpSessionId: event.data.acpSessionId }
            : {}),
        },
      });
    else if (event.kind === "log" && typeof event.data.text === "string")
      this.send("ATTEMPT_EVENT", {
        ...ref,
        kind: "log",
        data: { text: event.data.text },
      });
    else throw Error("Invalid buffered attempt event");
  }
  private async emit(
    start: AttemptStart,
    kind: "terminal" | "phase" | "log",
    data: object,
  ) {
    const event = await this.events.append(
      start.attemptId,
      start.fence,
      kind,
      data,
    );
    if (this.replayTail) this.replayTail.push(event);
    else if (this.ready && this.socket?.readyState === WebSocket.OPEN)
      this.replay(event);
  }
  private async execute(start: AttemptStart, job: Job) {
    const ref = { runId: start.attemptId, fence: start.fence },
      adapter = this.options.adapter;
    let t: AttemptTerminal = {
      status: "reconcile_required",
      uploadedArtifacts: [],
      exitProof: null,
    };
    let invoked = false;
    try {
      const root = await createTaskWorkspace(this.root, start);
      await this.emit(start, "phase", { phase: "starting" });
      invoked = true;
      let state: LocalRunState = await adapter.startTask(start, root),
        cursor = 0;
      while (state.status === "running") {
        if (job.cancel) {
          state = await adapter.cancel(ref);
          break;
        }
        const batch = await adapter.readEvents(ref, cursor);
        cursor = batch.next;
        for (const e of batch.events) {
          if (e.kind === "phase" && typeof e.data.phase === "string")
            await this.emit(start, "phase", {
              phase: e.data.phase,
              ...(typeof e.data.acpSessionId === "string"
                ? { acpSessionId: e.data.acpSessionId }
                : {}),
            });
          else if (e.kind === "log" && typeof e.data.text === "string")
            await this.emit(start, "log", { text: e.data.text });
        }
        state = await adapter.inspect(ref);
        if (state.status === "running")
          await delay(this.options.pollIntervalMs ?? 100);
      }
      if (state.status === "stopped") {
        t = {
          status: state.outcome ?? "failed",
          exitProof: { processTreeExitedAt: state.processTreeExitedAt },
          resolvedAgent: start.agent,
          acpSessionId: state.acpSessionId,
          uploadedArtifacts: [],
          ...(start.permissionMode === "reads" &&
          start.workspace.mode === "non_repo_task" &&
          !start.workspace.expectedOutputs.length
            ? { finalOutput: state.finalOutput }
            : {}),
        };
        if (
          t.status === "succeeded" &&
          start.permissionMode === "reads" &&
          start.workspace.mode === "non_repo_task" &&
          start.workspace.expectedOutputs.length
        )
          await materializeTaskReply(
            root,
            start.workspace,
            state.finalOutput ?? "",
          );
        if (t.status === "succeeded")
          t.uploadedArtifacts = await uploadTaskOutputs(
            root,
            start,
            async (body) => {
              const deadline = Date.now() + 20000;
              while (
                !this.ready &&
                !this.stopped &&
                !job.cancel &&
                Date.now() < deadline
              )
                await delay(50);
              if (!this.ready || job.cancel)
                throw Error("Upload session unavailable");
              const response = await fetch(
                new URL(start.artifactUploadPath, this.http),
                {
                  method: "POST",
                  redirect: "error",
                  headers: {
                    authorization: `Bearer ${this.options.token}`,
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({
                    ...body,
                    fence: start.fence,
                    sessionEpoch: this.epoch,
                  }),
                  signal: AbortSignal.timeout(15000),
                },
              );
              if (response.status !== 200) {
                await response.body?.cancel();
                throw Error("Artifact upload rejected");
              }
              return response.json();
            },
          );
      }
    } catch (e) {
      this.fault(e);
      if (t.exitProof) {
        t.status = "failed";
        t.errorCode = e instanceof Error && e.message === "ARTIFACT_SECRET_DETECTED" ? "ARTIFACT_SECRET_DETECTED" : "ARTIFACT_UPLOAD_FAILED";
      } else if (!invoked) {
        t = {
          status: "failed",
          errorCode: "TASK_WORKSPACE_FAILED",
          exitProof: { processTreeExitedAt: new Date().toISOString() },
          uploadedArtifacts: [],
        };
      } else {
        const stopped = await adapter.cancel(ref);
        if (stopped.status === "stopped")
          t = {
            status: "failed",
            errorCode: "ACP_EXECUTION_FAILED",
            exitProof: { processTreeExitedAt: stopped.processTreeExitedAt },
            uploadedArtifacts: [],
          };
      }
    }
    if (t.status === "reconcile_required") this.uncertain.add(start.attemptId);
    await this.emit(
      start,
      "terminal",
      JSON.parse(
        JSON.stringify({
          outcome: t.status,
          processTreeExitedAt: t.exitProof?.processTreeExitedAt ?? null,
          terminal: t,
        }),
      ),
    );
  }
}
