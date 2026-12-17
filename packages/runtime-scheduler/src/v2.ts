import { randomUUID } from "node:crypto";
import {
  parseRuntimeV2Frame,
  serializeRuntimeV2Frame,
  type RuntimeV2Frame,
  type AttemptStart,
  type AttemptEvent,
  type AttemptRefV2,
  type PayloadV2,
} from "@enoia/protocol";
import {
  SchedulerError,
  type RuntimeSchedulerStore,
  type RuntimeSocketHandle,
  type NodeSession,
  type RuntimeNodeRecord,
} from "./types.ts";

type Hello = PayloadV2<"HELLO_V2">;
type Offer = PayloadV2<"ATTEMPT_OFFER">;
type Resume = PayloadV2<"RESUME_V2">["attempts"];
export interface AttemptSessionStore {
  touch(s: NodeSession, active: string[]): Promise<void>;
  interrupted(s: NodeSession): Promise<void>;
  reconcile(
    s: NodeSession,
    local: Resume,
  ): Promise<{
    resolvedAttempts: PayloadV2<"RESUME_ACK_V2">["resolvedAttempts"];
    unconfirmedStarts: AttemptRefV2[];
  }>;
  ingest(
    s: NodeSession,
    event: AttemptEvent,
  ): Promise<{ ackedSeq: number; cleanupWorkspace?: boolean }>;
}
type Session = NodeSession & {
  socket: RuntimeSocketHandle;
  hello?: Hello;
  resumed: boolean;
  syncing: boolean;
  seen: number;
  seq: number;
  free: number;
  active: Set<string>;
  inbound: Promise<void>;
  timedOutOffers: Set<string>;
  // A delivered START may outlive a rolled-back transaction. Never ACK its
  // events as durable, or let them poison the inbound queue for other jobs.
  unconfirmedStarts: Map<string, number>;
};
type Pending = {
  session: Session;
  fence: number;
  finish: (code?: string) => void;
};
function encode<T extends RuntimeV2Frame["type"]>(
  s: NodeSession,
  type: T,
  payload: PayloadV2<T>,
) {
  return serializeRuntimeV2Frame({
    v: 2,
    type,
    payload,
    sessionEpoch: s.sessionEpoch,
    traceId: randomUUID(),
    messageId: randomUUID(),
  });
}
export function matchRuntimeV2(
  hello: Hello,
  demand: Pick<
    Offer,
    "workspaceMode" | "model" | "dataBoundary" | "capabilities"
  >,
) {
  if (demand.dataBoundary === "local_only")
    return { reason: "DATA_BOUNDARY_DENIED" } as const;
  if (!hello.workspaceModes.includes(demand.workspaceMode))
    return { reason: "WORKSPACE_MODE_UNSUPPORTED" } as const;
  if (hello.quota?.paused) return { reason: "QUOTA_PAUSED" } as const;
  if (hello.disk && hello.disk.availableBytes < hello.disk.minReserveBytes)
    return { reason: "DISK_LOW_PAUSED" } as const;
  if (!demand.capabilities.every((c) => hello.capabilities.includes(c)))
    return { reason: "CAPABILITY_DENIED" } as const;
  const models = hello.models.filter(
    (m) =>
      m.modelId === demand.model &&
      hello.agents.some((a) => a.available && a.agent === m.agent),
  );
  if (!models.length) return { reason: "AGENT_UNAVAILABLE" } as const;
  const selected = models.find((m) => m.dataBoundary === demand.dataBoundary);
  if (!selected || !hello.dataBoundaries.includes(demand.dataBoundary))
    return { reason: "DATA_BOUNDARY_DENIED" } as const;
  return { agent: selected.agent } as const;
}
export class RuntimeV2Scheduler {
  private sessions = new Map<string, Session>();
  private pending = new Map<string, Pending>();
  private detachments = new Set<Promise<void>>();
  private store: Pick<
    RuntimeSchedulerStore,
    "attachSession" | "getNode" | "updateHello"
  >;
  private attempts: AttemptSessionStore;
  private heartbeatMs: number;
  private offlineMs: number;
  constructor(
    store: Pick<
      RuntimeSchedulerStore,
      "attachSession" | "getNode" | "updateHello"
    >,
    attempts: AttemptSessionStore,
    heartbeatMs = 15000,
    offlineMs = 45000,
  ) {
    this.store = store;
    this.attempts = attempts;
    this.heartbeatMs = heartbeatMs;
    this.offlineMs = offlineMs;
  }
  async attachConnection(nodeId: string, socket: RuntimeSocketHandle) {
    const node = await this.store.attachSession(nodeId, new Date());
    const old = this.sessions.get(nodeId);
    if (old && old.sessionEpoch >= node.sessionEpoch)
      throw new SchedulerError("CONFLICT_STALE_EPOCH");
    if (old) {
      this.detachConnection(nodeId, old.sessionEpoch);
      old.socket.close(4001, "Session superseded");
    }
    const s: Session = {
      nodeId,
      sessionEpoch: node.sessionEpoch,
      socket,
      seen: Date.now(),
      seq: 0,
      resumed: false,
      syncing: false,
      free: 0,
      active: new Set(),
      inbound: Promise.resolve(),
      timedOutOffers: new Set(),
      unconfirmedStarts: new Map(),
    };
    this.sessions.set(nodeId, s);
    try {
      await socket.send(
        encode(s, "WELCOME_V2", {
          protocolVersion: 2,
          sessionEpoch: s.sessionEpoch,
          supportedWorkspaceModes: ["non_repo_task"],
          heartbeatIntervalMs: this.heartbeatMs,
          offlineTimeoutMs: this.offlineMs,
        }),
      );
    } catch (e) {
      this.detachConnection(nodeId, s.sessionEpoch);
      throw e;
    }
    return s.sessionEpoch;
  }
  detachConnection(nodeId: string, epoch: number) {
    const s = this.sessions.get(nodeId);
    if (s?.sessionEpoch !== epoch) return;
    this.sessions.delete(nodeId);
    for (const p of this.pending.values())
      if (p.session === s) p.finish("RUNNER_OFFLINE");
    const done = this.attempts
      .interrupted(s)
      .catch(() =>
        console.error("Runtime v2 interruption requires reconciliation"),
      )
      .finally(() => this.detachments.delete(done));
    this.detachments.add(done);
  }
  async close() {
    for (const s of this.sessions.values()) {
      this.detachConnection(s.nodeId, s.sessionEpoch);
      s.socket.close(1001, "Gateway stopped");
    }
    await Promise.all(this.detachments);
  }
  sweep() {
    for (const s of this.sessions.values())
      if (Date.now() - s.seen >= this.offlineMs) {
        this.detachConnection(s.nodeId, s.sessionEpoch);
        s.socket.close(4001, "Heartbeat expired");
      }
  }
  isSessionActive(nodeId: string, epoch: number) {
    const s = this.sessions.get(nodeId);
    return (
      !!s &&
      s.sessionEpoch === epoch &&
      s.resumed &&
      !s.syncing &&
      Date.now() - s.seen < this.offlineMs
    );
  }
  select(
    node: Pick<
      RuntimeNodeRecord,
      "status" | "nodeId" | "sessionEpoch" | "visibility"
    >,
    demand: Pick<Offer, "model" | "dataBoundary" | "capabilities">,
  ) {
    const { nodeId } = node;
    const s = this.sessions.get(nodeId);
    if (
      demand.dataBoundary === "org_approved_cloud" &&
      node?.visibility === "personal"
    )
      return { reason: "DATA_BOUNDARY_DENIED" } as const;
    if (node?.status === "revoked" || node?.status === "draining")
      return {
        reason: node.status === "revoked" ? "NODE_REVOKED" : "DRAINING",
      } as const;
    if (!node || node.status === "offline")
      return { reason: "RUNNER_OFFLINE" } as const;
    if (!s?.hello || !this.isSessionActive(nodeId, node.sessionEpoch))
      return { reason: "RUNNER_V2_UNAVAILABLE" } as const;
    const m = matchRuntimeV2(s.hello, {
      ...demand,
      workspaceMode: "non_repo_task",
    });
    if (m.reason) return m;
    if (Math.min(s.free, s.hello.maxConcurrency - s.active.size) <= 0)
      return { reason: "SLOTS_FULL" } as const;
    return { nodeId, sessionEpoch: s.sessionEpoch, agent: m.agent } as const;
  }
  async dispatch(
    nodeId: string,
    epoch: number,
    offer: Offer,
    start: AttemptStart,
    beforeStart?: (sendStart: () => Promise<void>) => Promise<void>,
  ) {
    const s = this.sessions.get(nodeId),
      node = await this.store.getNode(nodeId),
      selection = node && this.select(node, offer);
    if (
      !s ||
      !selection ||
      selection.reason ||
      selection.sessionEpoch !== epoch ||
      selection.agent !== offer.agent
    )
      throw new SchedulerError(
        "OFFER_REJECTED",
        selection?.reason ?? "CONFLICT_STALE_EPOCH",
      );
    const serialized = encode(s, "ATTEMPT_START", start); // Refuse oversized inputs before offering any work.
    if (s.active.has(start.attemptId) || s.unconfirmedStarts.has(start.attemptId))
      throw new SchedulerError("OFFER_REJECTED", "DUPLICATE_ATTEMPT");
    s.active.add(start.attemptId);
    let accepted = false,
      startSent = false;
    try {
      await new Promise<void>((resolve, reject) => {
        const finish = (code?: string) => {
          clearTimeout(timer);
          this.pending.delete(start.attemptId);
          code ? reject(new SchedulerError("OFFER_REJECTED", code)) : resolve();
        };
        const timer = setTimeout(() => {
          const key = `${epoch}:${start.attemptId}:${start.fence}`;
          s.timedOutOffers.add(key);
          setTimeout(() => s.timedOutOffers.delete(key), 30000).unref();
          finish("OFFER_TIMEOUT");
          void this.cancel(nodeId, epoch, {
            attemptId: start.attemptId,
            fence: start.fence,
          }).catch(() =>
            console.warn("Timed out offer withdrawal undelivered"),
          );
        }, 10000);
        this.pending.set(start.attemptId, {
          session: s,
          fence: start.fence,
          finish,
        });
        Promise.resolve(s.socket.send(encode(s, "ATTEMPT_OFFER", offer))).catch(
          () => finish("RUNNER_OFFLINE"),
        );
      });
      accepted = true;
      const current = await this.store.getNode(nodeId);
      if (
        current?.sessionEpoch !== epoch ||
        current.status !== "online" ||
        (offer.dataBoundary === "org_approved_cloud" &&
          current.visibility === "personal") ||
        !this.isSessionActive(nodeId, epoch)
      )
        throw new SchedulerError("OFFER_REJECTED", "RUNNER_OFFLINE");
      const match = matchRuntimeV2(s.hello!, offer);
      if (match.reason || match.agent !== start.agent)
        throw new SchedulerError(
          "OFFER_REJECTED",
          match.reason ?? "AGENT_UNAVAILABLE",
        );
      const sendStart = async () => {
        if (!this.isSessionActive(nodeId, epoch))
          throw new SchedulerError("OFFER_REJECTED", "RUNNER_OFFLINE");
        startSent = true;
        await s.socket.send(serialized);
      };
      if (beforeStart) await beforeStart(sendStart);
      else await sendStart();
    } catch (e) {
      if (startSent) s.unconfirmedStarts.set(start.attemptId, start.fence);
      if (accepted)
        await this.cancel(nodeId, epoch, {
          attemptId: start.attemptId,
          fence: start.fence,
        }).catch(() => console.warn("Runtime offer withdrawal undelivered"));
      s.active.delete(start.attemptId);
      if (startSent) throw new Error("START_RECONCILE_REQUIRED", { cause: e });
      if (!(e instanceof SchedulerError))
        throw new SchedulerError("OFFER_REJECTED", "START_PREFLIGHT_FAILED");
      throw e;
    }
  }
  async cancel(nodeId: string, epoch: number, ref: AttemptRefV2) {
    const s = this.sessions.get(nodeId);
    if (!s || !this.isSessionActive(nodeId, epoch))
      throw new SchedulerError("NODE_OFFLINE");
    await s.socket.send(
      encode(s, "ATTEMPT_CANCEL", { ...ref, reason: "user" }),
    );
  }
  async handleInboundFrame(
    nodeId: string,
    epoch: number,
    raw: string | Uint8Array,
  ) {
    const s = this.sessions.get(nodeId);
    if (s?.sessionEpoch !== epoch)
      throw new SchedulerError("CONFLICT_STALE_EPOCH");
    s.inbound = s.inbound.then(async () => {
      const frame = parseRuntimeV2Frame(raw),
        node = await this.store.getNode(nodeId);
      if (node?.status === "revoked") throw new SchedulerError("NODE_REVOKED");
      if (
        this.sessions.get(nodeId) !== s ||
        node?.sessionEpoch !== epoch ||
        frame.sessionEpoch !== epoch
      )
        throw new SchedulerError("CONFLICT_STALE_EPOCH");
      if (frame.type === "HELLO_V2" && (!s.hello || s.syncing)) {
        const h = frame.payload;
        await this.store.updateHello(
          s,
          {
            os: h.os,
            arch: h.arch,
            agents: h.agents.filter((a) => a.available).map((a) => a.agent),
            repoIds: [],
            maxConcurrency: h.maxConcurrency,
          },
          new Date(),
        );
        s.hello = h;
        s.free = h.maxConcurrency;
        s.seq = 0;
        s.syncing = false;
        s.seen = Date.now();
        return;
      }
      if (!s.hello || s.syncing) throw new SchedulerError("INVALID_STATE");
      if (frame.type === "RESUME_V2" && !s.resumed) {
        const { resolvedAttempts, unconfirmedStarts } = await this.attempts.reconcile(
          s,
          frame.payload.attempts,
        );
        for (const ref of unconfirmedStarts)
          s.unconfirmedStarts.set(ref.attemptId, ref.fence);
        const resolved = new Set(resolvedAttempts.map((ref) => ref.attemptId));
        s.active = new Set(
          frame.payload.attempts
            .filter((a) => !resolved.has(a.attemptId) && !s.unconfirmedStarts.has(a.attemptId))
            .map((a) => a.attemptId),
        );
        await s.socket.send(encode(s, "RESUME_ACK_V2", { resolvedAttempts }));
        s.resumed = true;
        for (const ref of unconfirmedStarts)
          await this.cancel(nodeId, epoch, ref);
        return;
      }
      if (!s.resumed) throw new SchedulerError("INVALID_STATE");
      switch (frame.type) {
        case "HEARTBEAT_V2": {
          const p = frame.payload;
          if (p.seq !== s.seq + 1) {
            s.syncing = true;
            await s.socket.send(encode(s, "SYNC_REQUIRED", {}));
            return;
          }
          await this.attempts.touch(s, p.activeAttemptIds);
          s.seq = p.seq;
          s.seen = Date.now();
          s.free = p.freeSlots;
          for (const k of ["quota", "disk", "models"] as const)
            if (p[k] !== undefined) Object.assign(s.hello, { [k]: p[k] });
          return;
        }
        case "ATTEMPT_ACCEPT":
        case "ATTEMPT_REJECT": {
          const ref = {
            attemptId: frame.payload.attemptId,
            fence: frame.payload.fence,
          };
          if (s.timedOutOffers.has(`${epoch}:${ref.attemptId}:${ref.fence}`)) {
            if (frame.type === "ATTEMPT_ACCEPT")
              await this.cancel(nodeId, epoch, ref).catch(() =>
                console.warn("Late offer withdrawal undelivered"),
              );
            return;
          }
          const pending = this.pending.get(frame.payload.attemptId);
          if (
            !pending ||
            pending.session !== s ||
            pending.fence !== frame.payload.fence
          )
            throw new SchedulerError("INVALID_STATE");
          pending.finish(
            frame.type === "ATTEMPT_REJECT"
              ? frame.payload.reasonCode
              : undefined,
          );
          return;
        }
        case "ATTEMPT_EVENT": {
          const { attemptId, fence, kind } = frame.payload;
          if (s.unconfirmedStarts.get(attemptId) === fence) return;
          const ack = await this.attempts.ingest(s, frame.payload);
          if (kind === "terminal" && ack.ackedSeq === frame.payload.seq) {
            s.active.delete(attemptId);
            s.free = Math.min(s.hello.maxConcurrency, s.free + 1);
          }
          await s.socket.send(
            encode(s, "ATTEMPT_EVENT_ACK", { attemptId, fence, ...ack }),
          );
          return;
        }
        default:
          throw new SchedulerError("INVALID_STATE");
      }
    });
    return s.inbound;
  }
}
