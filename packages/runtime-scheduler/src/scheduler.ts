import { randomUUID } from "node:crypto";
import { DEFAULT_HEARTBEAT_INTERVAL_MS, DEFAULT_OFFLINE_TIMEOUT_MS, MAX_PROTOCOL_INTEGER, PROTOCOL_VERSION, hashEventPayload,
  parseRuntimeFrame, serializeRuntimeFrame, type CancelReason, type RuntimeMessage } from "@orbyt/protocol";
import { parseBearerNodeToken, verifyRuntimeNodeToken } from "./tokens.ts";
import { RetiredRunEventError, SchedulerError, type DispatchRequest, type DispatchResult, type RunFence, type RuntimeNodeEvent,
  type RuntimeNodeRecord, type RuntimeSchedulerStore, type RuntimeSocketHandle } from "./types.ts";

export interface RuntimeGatewayOptions {
  clock?: () => Date;
  heartbeatIntervalMs?: number;
  offlineTimeoutMs?: number;
  offerTimeoutMs?: number;
  leaseDurationMs?: number;
  onNodeEvent?: (event: RuntimeNodeEvent) => void;
}

type MessageBody = { [Kind in RuntimeMessage["type"]]: Pick<Extract<RuntimeMessage, { type: Kind }>, "type" | "payload"> }[RuntimeMessage["type"]];
type LiveSession = { epoch: number; socket: RuntimeSocketHandle; reconciled: boolean; aborted: boolean; inbound: Promise<void>; active: Map<string, number> };
type PendingOffer = { session: LiveSession; finish(error?: SchedulerError): void };

function offerPayload({ runId, taskId, role, repoId, agent, timeoutSec }: DispatchRequest["snapshot"]) {
  return { runId, taskId, role, repoId, timeoutSec, ...(agent !== undefined ? { agent } : {}) };
}

export class RuntimeGatewayScheduler {
  readonly #store: RuntimeSchedulerStore;
  readonly #clock: () => Date;
  readonly #heartbeatIntervalMs: number;
  readonly #offlineTimeoutMs: number;
  readonly #offerTimeoutMs: number;
  readonly #leaseDurationMs: number;
  readonly #onNodeEvent: RuntimeGatewayOptions["onNodeEvent"];
  readonly #sessions = new Map<string, LiveSession>();
  readonly #pending = new Map<string, PendingOffer>();
  readonly #lifecycle = new Map<string, Promise<unknown>>();

  constructor(store: RuntimeSchedulerStore, options: RuntimeGatewayOptions = {}) {
    this.#store = store;
    this.#clock = options.clock ?? (() => new Date());
    this.#heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.#offlineTimeoutMs = options.offlineTimeoutMs ?? DEFAULT_OFFLINE_TIMEOUT_MS;
    this.#offerTimeoutMs = options.offerTimeoutMs ?? 10_000;
    this.#leaseDurationMs = options.leaseDurationMs ?? 60_000;
    this.#onNodeEvent = options.onNodeEvent;
    if ([this.#heartbeatIntervalMs, this.#offlineTimeoutMs, this.#offerTimeoutMs, this.#leaseDurationMs]
      .some(value => !Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647)) throw new RangeError("Invalid gateway interval");
  }

  #nodeEvent({ tokenHash: _hash, tokenId: _id, ...node }: RuntimeNodeRecord) {
    try { this.#onNodeEvent?.({ type: "node_updated", node }); }
    catch { process.emitWarning("Runtime node update listener failed"); }
  }

  #serialize(epoch: number, body: MessageBody, traceId: string = randomUUID()) {
    return serializeRuntimeFrame({ v: PROTOCOL_VERSION, sessionEpoch: epoch, messageId: randomUUID(), traceId, ...body });
  }

  async #send(session: LiveSession, body: MessageBody, traceId?: string) {
    await session.socket.send(this.#serialize(session.epoch, body, traceId));
  }

  #nodeLifecycle<Result>(nodeId: string, operation: () => Promise<Result>) {
    const result = (this.#lifecycle.get(nodeId) ?? Promise.resolve()).then(operation, operation);
    this.#lifecycle.set(nodeId, result);
    return result.finally(() => { if (this.#lifecycle.get(nodeId) === result) this.#lifecycle.delete(nodeId); });
  }

  #detach(nodeId: string, session: LiveSession, error = new SchedulerError("NODE_OFFLINE")) {
    session.aborted = true;
    if (this.#sessions.get(nodeId) === session) this.#sessions.delete(nodeId);
    for (const pending of this.#pending.values()) if (pending.session === session) pending.finish(error);
  }

  async authenticateHandshake(authHeader: string | null | undefined) {
    const bearer = parseBearerNodeToken(authHeader);
    const node = bearer && await this.#store.findNodeByTokenId(bearer.tokenId);
    if (!bearer || !node || node.status === "revoked" || !await verifyRuntimeNodeToken(bearer.secret, node.tokenHash)) {
      throw new SchedulerError("UNAUTHORIZED");
    }
    return node;
  }

  async attachConnection(nodeId: string, socket: RuntimeSocketHandle): Promise<number> {
    const session = await this.#nodeLifecycle(nodeId, async () => {
      const node = await this.#store.attachSession(nodeId, this.#clock());
      const previous = this.#sessions.get(nodeId);
      if (previous) this.#detach(nodeId, previous, new SchedulerError("CONFLICT_STALE_EPOCH"));
      const session: LiveSession = { socket, epoch: node.sessionEpoch, reconciled: false, aborted: false, inbound: Promise.resolve(), active: new Map() };
      this.#sessions.set(nodeId, session);
      previous?.socket.close(4001, "Session superseded");
      this.#nodeEvent(node);
      return session;
    });
    try {
      if (this.#sessions.get(nodeId) !== session) throw new SchedulerError("CONFLICT_STALE_EPOCH");
      await this.#send(session, { type: "WELCOME", payload: { nodeId, sessionEpoch: session.epoch,
        heartbeatIntervalMs: this.#heartbeatIntervalMs, offlineTimeoutMs: this.#offlineTimeoutMs } });
    } catch (error) {
      this.#detach(nodeId, session);
      throw error;
    }
    return session.epoch;
  }

  detachConnection(nodeId: string, connectionSessionEpoch: number) {
    const session = this.#sessions.get(nodeId);
    if (session?.epoch === connectionSessionEpoch) this.#detach(nodeId, session);
  }

  isSessionActive(nodeId: string, epoch: number) {
    const session = this.#sessions.get(nodeId);
    return session?.epoch === epoch && session.reconciled;
  }

  async handleInboundFrame(nodeId: string, connectionSessionEpoch: number, rawFrame: string | Uint8Array) {
    const session = this.#sessions.get(nodeId);
    if (!session || session.epoch !== connectionSessionEpoch) {
      throw new SchedulerError("CONFLICT_STALE_EPOCH");
    }
    return this.#enqueueInbound(nodeId, session, () => this.#handle(nodeId, session, rawFrame));
  }

  #enqueueInbound(nodeId: string, session: LiveSession, handle: () => Promise<void>) {
    const inbound = session.inbound.then(async () => {
      try { await handle(); }
      catch (error) {
        this.#detach(nodeId, session, error instanceof SchedulerError ? error : undefined);
        throw error;
      }
    });
    session.inbound = inbound.catch(() => undefined);
    return inbound;
  }

  async #handle(nodeId: string, session: LiveSession, rawFrame: string | Uint8Array) {
    if (session.aborted || this.#sessions.get(nodeId) !== session) return;
    const frame = parseRuntimeFrame(rawFrame);
    if (frame.sessionEpoch !== session.epoch) throw new SchedulerError("CONFLICT_STALE_EPOCH");
    const identity = { nodeId, sessionEpoch: session.epoch };
    const now = this.#clock();
    if (frame.type === "HELLO") {
      const node = await this.#store.updateHello(identity, frame.payload, now);
      if (this.#sessions.get(nodeId) === session) this.#nodeEvent(node);
      return;
    }
    if (frame.type === "RESUME") {
      if (session.reconciled) throw new SchedulerError("INVALID_STATE", "Session already reconciled");
      const { active, resolvedRunIds } = await this.#store.reconcileSession(identity, frame.payload.runs, now, this.#lease(now));
      if (session.aborted) return;
      session.active = new Map(active.map(run => [run.runId, run.fence]));
      await this.#send(session, { type: "RESUME_ACK", payload: { resolvedRunIds } }, frame.traceId);
      session.reconciled = true;
      return;
    }
    if (!session.reconciled) throw new SchedulerError("INVALID_STATE", "RESUME required");
    switch (frame.type) {
      case "HEARTBEAT": {
        const previous = await this.#store.getNode(nodeId);
        const active: RunFence[] = [];
        for (const runId of new Set(frame.payload.activeRunIds)) {
          const fence = session.active.get(runId);
          if (fence !== undefined) active.push({ runId, fence });
        }
        const node = await this.#store.updateHeartbeat(identity, active, now, this.#lease(now));
        if (this.#sessions.get(nodeId) === session && (node.activeRunCount !== previous?.activeRunCount
          || node.lastSeenAt?.getTime() !== previous.lastSeenAt?.getTime())) this.#nodeEvent(node);
        return;
      }
      case "RUN_ACCEPT":
      case "RUN_REJECT": {
        const pending = this.#pending.get(frame.payload.runId);
        if (pending?.session === session) pending.finish(frame.type === "RUN_REJECT"
          ? new SchedulerError("OFFER_REJECTED", frame.payload.reasonCode) : undefined);
        return;
      }
      case "RUN_EVENT": {
        const { kind, data, truncated } = frame.payload;
        const result = await this.#store.ingestEventTransaction(identity, { ...frame.payload, createdAt: now,
          payloadHash: hashEventPayload({ kind, data, truncated }) }).catch(error => {
            if (error instanceof RetiredRunEventError && error.runId === frame.payload.runId)
              return { retired: true, ackedSeq: error.ackedSeq };
            throw error;
          });
        if (result && this.#sessions.get(nodeId) === session) {
          if (result.retired) session.active.delete(frame.payload.runId);
          await this.#send(session, { type: "EVENT_ACK", payload: { runId: frame.payload.runId, ackedSeq: result.ackedSeq } }, frame.traceId);
        }
        return;
      }
      default: throw new SchedulerError("INVALID_STATE", "Unexpected inbound frame type");
    }
  }

  #lease(now = this.#clock()) { return new Date(now.getTime() + this.#leaseDurationMs); }

  async sweepOfflineNodes() {
    const nodes = await this.#store.sweepOffline(new Date(this.#clock().getTime() - this.#offlineTimeoutMs));
    for (const node of nodes) await this.#nodeLifecycle(node.nodeId, async () => {
      const latest = await this.#store.getNode(node.nodeId);
      if (latest?.status !== "offline" || latest.sessionEpoch !== node.sessionEpoch) return;
      const session = this.#sessions.get(node.nodeId);
      if (session?.epoch === node.sessionEpoch) {
        this.#detach(node.nodeId, session);
        session.socket.close(4000, "Heartbeat timeout");
      }
      this.#nodeEvent(node);
    });
    return nodes;
  }

  #offer(session: LiveSession, traceId: string, payload: Extract<RuntimeMessage, { type: "RUN_OFFER" }>["payload"]) {
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: SchedulerError) => {
        clearTimeout(timer);
        if (this.#pending.get(payload.runId) === pending) this.#pending.delete(payload.runId);
        if (error) reject(error); else resolve();
      };
      const pending = { session, finish };
      const timer = setTimeout(() => finish(new SchedulerError("OFFER_TIMEOUT")), this.#offerTimeoutMs);
      this.#pending.set(payload.runId, pending);
      void this.#send(session, { type: "RUN_OFFER", payload }, traceId)
        .catch(() => finish(new SchedulerError("NODE_OFFLINE", "Offer send failed")));
    });
  }

  async dispatchRun(request: DispatchRequest): Promise<DispatchResult> {
    request = structuredClone(request);
    const traceId = randomUUID();
    this.#validateDispatch(request, traceId);
    await this.#store.createQueuedRun(request);
    return this.#offerQueuedRun(request, traceId);
  }

  async offerQueuedRun(request: DispatchRequest): Promise<DispatchResult> {
    const traceId = randomUUID();
    try {
      this.#validateDispatch(request, traceId);
    } catch (error) {
      await this.#releaseUnstarted(request.snapshot.runId, error);
      throw error;
    }
    return this.#offerQueuedRun(request, traceId);
  }

  validateDispatch(request: DispatchRequest): void {
    this.#validateDispatch(request, randomUUID());
  }

  #validateDispatch({ snapshot }: DispatchRequest, traceId: string) {
    const { runId } = snapshot;
    const fence = MAX_PROTOCOL_INTEGER;
    this.#serialize(fence, { type: "RUN_OFFER", payload: offerPayload(snapshot) }, traceId);
    this.#serialize(fence, { type: "RUN_START", payload: { runId, fence, snapshot: { ...snapshot, fence, allowedPathsHint: [...snapshot.allowedPathsHint] } } }, traceId);
  }

  #releaseUnstarted(runId: string, error: unknown) {
    return this.#store.releaseUnstartedRun(runId, error instanceof SchedulerError ? error.code : "start_not_committed", this.#clock());
  }

  async #offerQueuedRun(request: DispatchRequest, traceId: string): Promise<DispatchResult> {
    const { nodeId, snapshot } = request;
    const { runId } = snapshot;
    const session = this.#sessions.get(nodeId);
    let accepted = false;
    let result: DispatchResult;
    try {
      if (!session?.reconciled) throw new SchedulerError("NODE_OFFLINE", "No reconciled session");
      const node = await this.#store.getNode(nodeId);
      if (node?.status === "revoked") throw new SchedulerError("NODE_REVOKED");
      if (node?.status === "draining") throw new SchedulerError("NODE_DRAINING");
      if (node?.status !== "online" || this.#sessions.get(nodeId) !== session) throw new SchedulerError("NODE_OFFLINE");
      await this.#offer(session, traceId, offerPayload(snapshot));
      accepted = true;
      if (this.#sessions.get(nodeId) !== session) throw new SchedulerError("CONFLICT_STALE_EPOCH");
      result = await this.#store.commitRunStartTransaction(request, { nodeId, sessionEpoch: session.epoch }, this.#lease());
    } catch (error) {
      await this.#releaseUnstarted(runId, error);
      if (session?.reconciled && this.#sessions.get(nodeId) === session
        && (accepted || !(error instanceof SchedulerError && error.code === "OFFER_REJECTED"))) {
        void this.#send(session, { type: "RUN_CANCEL", payload: { runId, fence: 0, reason: "reconcile" } }, traceId).catch(() => {
          this.#detach(nodeId, session);
          session.socket.close(4000, "Transport write failed");
        });
      }
      throw error;
    }
    try {
      if (this.#sessions.get(nodeId) !== session) throw new SchedulerError("CONFLICT_STALE_EPOCH");
      session.active.set(runId, result.run.fence);
      await this.#send(session, { type: "RUN_START", payload: { runId, fence: result.run.fence,
        snapshot: { ...result.snapshot, allowedPathsHint: [...result.snapshot.allowedPathsHint] } } }, traceId);
    } catch {
      await this.#store.interruptRun(result.run);
      if (this.#sessions.get(nodeId) === session) {
        this.#detach(nodeId, session);
        session.socket.close(4000, "Transport write failed");
      }
      throw new SchedulerError("NODE_OFFLINE", "RUN_START delivery unconfirmed; lock retained");
    }
    return result;
  }

  async cancelRun(runId: string, actorUserId: string, reason: CancelReason = "user") {
    let run = await this.#store.getRunForCancellation(runId, actorUserId);
    if (run.releasedAt !== null) return;
    if (run.fence === 0) {
      this.#pending.get(runId)?.finish(new SchedulerError("OFFER_REJECTED", "Cancelled"));
      await this.#store.releaseUnstartedRun(runId, reason, this.#clock());
      run = await this.#store.getRunForCancellation(runId, actorUserId);
    }
    if (!run.nodeId) return;
    const session = this.#sessions.get(run.nodeId);
    if (run.fence > 0 && run.releasedAt !== null) return;
    if (run.fence > 0) await this.#store.markCancellationRequested?.(run);
    if (!session?.reconciled) {
      if (run.fence > 0) throw new SchedulerError("NODE_OFFLINE", "RUN_CANCEL not delivered; lock retained");
      return;
    }
    try {
      await this.#send(session, { type: "RUN_CANCEL", payload: { runId, fence: run.fence, reason } });
    } catch {
      if (run.fence > 0) throw new SchedulerError("NODE_OFFLINE", "RUN_CANCEL delivery unconfirmed; lock retained");
    }
  }

  drainNode(nodeId: string) { return this.#setNode(nodeId, () => "draining"); }
  resumeNode(nodeId: string) { return this.#setNode(nodeId, () => this.#sessions.has(nodeId) ? "online" : "offline"); }

  #setNode(nodeId: string, status: () => RuntimeNodeRecord["status"]) {
    return this.#nodeLifecycle(nodeId, async () => {
      const node = await this.#store.setNodeStatus(nodeId, status(), this.#clock());
      if (node.status === "draining") {
        const session = this.#sessions.get(nodeId);
        for (const pending of this.#pending.values()) if (pending.session === session) pending.finish(new SchedulerError("NODE_DRAINING"));
      }
      this.#nodeEvent(node);
      return node;
    });
  }

  revokeNode(nodeId: string) {
    return this.#nodeLifecycle(nodeId, async () => {
      const { node, activeRuns } = await this.#store.revokeNodeTransaction(nodeId, this.#clock());
      const session = this.#sessions.get(nodeId);
      if (session) {
        this.#detach(nodeId, session, new SchedulerError("NODE_REVOKED"));
        for (const run of activeRuns) void this.#send(session, { type: "RUN_CANCEL", payload: { ...run, reason: "revoked" } })
          .catch(() => process.emitWarning("Runtime revocation cancellation delivery failed"));
        session.socket.close(4003, "Token revoked");
      }
      this.#nodeEvent(node);
      return node;
    });
  }

  async releaseRunLock(runId: string, actorUserId: string, reason: string) {
    const run = await this.#store.releaseRunLock(runId, actorUserId, reason, this.#clock());
    const { nodeId } = run;
    const session = nodeId ? this.#sessions.get(nodeId) : undefined;
    if (nodeId && session) {
      await this.#enqueueInbound(nodeId, session, async () => {
        if (session.aborted || !session.reconciled) return;
        session.active.delete(runId);
        await this.#send(session, { type: "RESUME_ACK", payload: { resolvedRunIds: [runId] } });
      }).catch(() => session.socket.close(4000, "Transport write failed"));
    }
    return run;
  }
}
