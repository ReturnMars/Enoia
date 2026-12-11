import { processExitTimestampSchema, terminalDataSchema, type ResumeRun, type TerminalOutcome } from "@enoia/protocol";
import { SchedulerError, type BlockingDependencyCheck, type DispatchRequest, type NodeCapabilities, type NodeSession,
  type RunEventRecord, type RunFence, type RunReleaseEvidence, type RuntimeNodeRecord, type RuntimeSchedulerStore,
  type TicketRunRecord } from "./types.ts";

export interface MemoryTaskRecord {
  taskId: string;
  workspaceId: string;
  projectId: string;
  status: "backlog" | "ready" | "in_progress" | "human_acceptance" | "blocked" | "done";
  blockingTaskIds: readonly string[];
}

export interface MemoryRuntimeStoreOptions {
  nodes?: readonly RuntimeNodeRecord[];
  tasks?: readonly MemoryTaskRecord[];
  runs?: readonly TicketRunRecord[];
  events?: readonly RunEventRecord[];
  authorize: (actorUserId: string, action: "dispatch" | "cancel" | "release", task: Readonly<MemoryTaskRecord>,
    node: Readonly<RuntimeNodeRecord> | null) => boolean;
}

export class InMemoryRuntimeStore implements RuntimeSchedulerStore {
  readonly #nodes = new Map<string, RuntimeNodeRecord>();
  readonly #tasks = new Map<string, MemoryTaskRecord>();
  readonly #runs = new Map<string, TicketRunRecord>();
  readonly #events = new Map<string, Map<number, RunEventRecord>>();
  readonly #authorize: MemoryRuntimeStoreOptions["authorize"];

  constructor(options: MemoryRuntimeStoreOptions) {
    this.#authorize = options.authorize;
    for (const node of options.nodes ?? []) this.#nodes.set(node.nodeId, structuredClone(node));
    for (const task of options.tasks ?? []) this.setTask(task);
    for (const run of options.runs ?? []) this.#runs.set(run.runId, structuredClone(run));
    for (const event of options.events ?? []) this.#runEvents(event.runId).set(event.seq, structuredClone(event));
  }

  setTask(task: MemoryTaskRecord) { this.#tasks.set(task.taskId, structuredClone(task)); }
  getTask(taskId: string) { return structuredClone(this.#tasks.get(taskId)); }
  getRun(runId: string) { return structuredClone(this.#runs.get(runId)); }
  getEvents(runId: string) { return structuredClone([...this.#runEvents(runId).values()].sort((left, right) => left.seq - right.seq)); }

  #node(nodeId: string) {
    const node = this.#nodes.get(nodeId);
    if (!node) throw new SchedulerError("NOT_FOUND");
    return node;
  }

  #session({ nodeId, sessionEpoch }: NodeSession) {
    const node = this.#node(nodeId);
    if (node.sessionEpoch !== sessionEpoch) throw new SchedulerError("CONFLICT_STALE_EPOCH");
    if (node.status === "revoked") throw new SchedulerError("NODE_REVOKED");
    if (node.status === "offline") throw new SchedulerError("NODE_OFFLINE");
    return node;
  }

  #run(runId: string) {
    const run = this.#runs.get(runId);
    if (!run) throw new SchedulerError("NOT_FOUND");
    return run;
  }

  #runEvents(runId: string) {
    const existing = this.#events.get(runId);
    if (existing) return existing;
    const events = new Map<number, RunEventRecord>();
    this.#events.set(runId, events);
    return events;
  }

  #authorized(taskId: string, actorUserId: string, action: "dispatch" | "cancel" | "release", node: RuntimeNodeRecord | null) {
    const task = this.#tasks.get(taskId);
    if (!task) throw new SchedulerError("NOT_FOUND");
    if (!this.#authorize(actorUserId, action, structuredClone(task), structuredClone(node))) throw new SchedulerError("FORBIDDEN");
    return task;
  }

  #blockingDependencies(task: MemoryTaskRecord): BlockingDependencyCheck {
    const blockingTaskIds = task.blockingTaskIds.filter(taskId => this.#tasks.get(taskId)?.status !== "done");
    return blockingTaskIds.length ? { blocked: true, blockingTaskIds } : { blocked: false };
  }

  #dispatchable(request: DispatchRequest) {
    const node = this.#node(request.nodeId);
    const task = this.#authorized(request.snapshot.taskId, request.actorUserId, "dispatch", node);
    if (task.workspaceId !== node.workspaceId || request.snapshot.projectId !== task.projectId) throw new SchedulerError("FORBIDDEN");
    if (node.status === "revoked") throw new SchedulerError("NODE_REVOKED");
    if (node.status === "draining") throw new SchedulerError("NODE_DRAINING");
    if (node.status !== "online") throw new SchedulerError("NODE_OFFLINE");
    const blocking = this.#blockingDependencies(task);
    if (blocking.blocked) throw new SchedulerError("CONFLICT_BLOCKED_DEPENDENCY", blocking.blockingTaskIds.join(", "));
    if (task.status !== "ready") throw new SchedulerError("INVALID_STATE", "Task is not Ready");
    return { node, task };
  }

  async findNodeByTokenId(tokenId: string) {
    return structuredClone([...this.#nodes.values()].find(node => node.tokenId === tokenId) ?? null);
  }

  async getNode(nodeId: string) { return structuredClone(this.#nodes.get(nodeId) ?? null); }

  async attachSession(nodeId: string, now: Date) {
    const node = this.#node(nodeId);
    if (node.status === "revoked") throw new SchedulerError("NODE_REVOKED");
    node.sessionEpoch += 1;
    node.lastSeenAt = new Date(now);
    if (node.status === "offline") node.status = "online";
    return structuredClone(node);
  }

  async updateHello(session: NodeSession, capabilities: NodeCapabilities, now: Date) {
    const node = this.#session(session);
    const { os, arch, agents, repoIds, maxConcurrency } = capabilities;
    Object.assign(node, { platformOs: os, platformArch: arch, agents: [...agents], repoIds: [...repoIds], maxConcurrency, lastSeenAt: new Date(now) });
    return structuredClone(node);
  }

  #settle(run: TicketRunRecord, outcome: TerminalOutcome, evidence: RunReleaseEvidence | null, now: Date) {
    run.status = evidence ? outcome : "reconcile_required";
    run.leaseExpiresAt = null;
    if (evidence) {
      run.releasedAt = new Date(now);
      run.releaseEvidence = evidence;
    }
    const task = this.#tasks.get(run.taskId);
    if (evidence && task?.status === "in_progress") {
      task.status = run.status === "succeeded" ? "human_acceptance" : "blocked";
    }
  }

  #syncSlots(node: RuntimeNodeRecord) {
    node.activeRunCount = [...this.#runs.values()].filter(run =>
      run.nodeId === node.nodeId && run.fence > 0 && run.releasedAt === null).length;
  }

  async reconcileSession(session: NodeSession, reports: readonly ResumeRun[], now: Date, leaseExpiresAt: Date) {
    const node = this.#session(session);
    const indexed = new Map<string, ResumeRun>();
    for (const report of reports) {
      if (indexed.has(report.runId)) throw new SchedulerError("INVALID_STATE", "Duplicate RESUME identity");
      indexed.set(report.runId, report);
    }
    const active: RunFence[] = [];
    for (const run of this.#runs.values()) {
      if (run.nodeId !== session.nodeId || run.releasedAt !== null || run.fence < 1
        || !["running", "interrupted", "reconcile_required"].includes(run.status)) continue;
      const reported = indexed.get(run.runId);
      const report = reported?.fence === run.fence ? reported : undefined;
      if (report?.state === "stopped" && !report.processAlive && report.processTreeExitedAt
        && processExitTimestampSchema.safeParse(report.processTreeExitedAt).success) {
        run.localExecId = report.localExecId;
        this.#settle(run, "failed", { source: "daemon_resume", processTreeExitedAt: report.processTreeExitedAt }, now);
      } else if (report?.state === "running" && report.processAlive && report.processTreeExitedAt === null) {
        run.status = "running";
        run.localExecId = report.localExecId;
        run.leaseExpiresAt = new Date(leaseExpiresAt);
        active.push({ runId: run.runId, fence: run.fence });
      } else {
        run.status = "reconcile_required";
        run.leaseExpiresAt = null;
      }
    }
    node.lastSeenAt = new Date(now);
    this.#syncSlots(node);
    const resolvedRunIds = [...indexed.keys()].filter(runId => {
      const run = this.#runs.get(runId);
      return run?.nodeId === node.nodeId && run.releasedAt !== null;
    });
    return { active, resolvedRunIds };
  }

  async updateHeartbeat(session: NodeSession, active: readonly RunFence[], now: Date, leaseExpiresAt: Date) {
    const node = this.#session(session);
    node.lastSeenAt = new Date(now);
    for (const { runId, fence } of active) {
      const run = this.#runs.get(runId);
      if (run?.nodeId === node.nodeId && run.fence === fence && run.status === "running" && run.releasedAt === null) {
        run.leaseExpiresAt = new Date(leaseExpiresAt);
      }
    }
    this.#syncSlots(node);
    return structuredClone(node);
  }

  async ingestEventTransaction(session: NodeSession, event: RunEventRecord) {
    const node = this.#session(session);
    const run = this.#run(event.runId);
    if (run.nodeId !== session.nodeId) throw new SchedulerError("FORBIDDEN");
    if (event.fence < run.fence) return null;
    if (event.fence > run.fence || run.fence === 0) throw new SchedulerError("INVALID_STATE", "Unissued run fence");
    const receipt = () => ({ ackedSeq: run.lastAckedSeq, retired: run.releasedAt !== null || run.status === "reconcile_required" });
    const events = this.#runEvents(run.runId);
    const existing = events.get(event.seq);
    if (existing) {
      if (existing.payloadHash !== event.payloadHash) throw new SchedulerError("CONFLICT_PAYLOAD_MISMATCH");
      this.#syncSlots(node);
      return receipt();
    }
    events.set(event.seq, structuredClone(event));
    let next = events.get(run.lastAckedSeq + 1);
    while (next) {
      run.lastAckedSeq = next.seq;
      if (next.kind === "terminal") {
        const { outcome, processTreeExitedAt } = terminalDataSchema.parse(next.data);
        const proof = outcome !== "reconcile_required" && processTreeExitedAt;
        if (run.releasedAt === null) {
          this.#settle(run, outcome, proof ? { source: "daemon_event", processTreeExitedAt: proof } : null, event.createdAt);
        } else if (run.releaseEvidence?.source === "daemon_resume" && proof) {
          const task = this.#tasks.get(run.taskId);
          const hasSuccessor = [...this.#runs.values()].some(other => other.taskId === run.taskId && other.fence > run.fence);
          run.status = outcome;
          run.releaseEvidence = { source: "daemon_event", processTreeExitedAt: proof };
          if (!hasSuccessor && (task?.status === "in_progress" || task?.status === "blocked")) {
            task.status = outcome === "succeeded" ? "human_acceptance" : "blocked";
          }
        }
      }
      next = events.get(run.lastAckedSeq + 1);
    }
    this.#syncSlots(node);
    return receipt();
  }

  async sweepOffline(cutoff: Date) {
    const offline: RuntimeNodeRecord[] = [];
    for (const node of this.#nodes.values()) {
      if ((node.status !== "online" && node.status !== "draining") || !node.lastSeenAt || node.lastSeenAt > cutoff) continue;
      node.status = "offline";
      for (const run of this.#runs.values()) {
        if (run.nodeId === node.nodeId && run.releasedAt === null && (run.status === "running" || run.status === "offered")) {
          run.status = "interrupted";
        }
      }
      offline.push(structuredClone(node));
    }
    return offline;
  }

  async createQueuedRun(request: DispatchRequest) {
    const { snapshot } = request;
    if ([...this.#runs.values()].some(run => run.taskId === snapshot.taskId && run.releasedAt === null)) {
      this.#authorized(snapshot.taskId, request.actorUserId, "dispatch", this.#node(request.nodeId));
      throw new SchedulerError("CONFLICT_TASK_LOCKED");
    }
    const { node, task } = this.#dispatchable(request);
    if (this.#runs.has(snapshot.runId)) throw new SchedulerError("INVALID_STATE", "Run ID already used");
    const now = new Date();
    const run: TicketRunRecord = { runId: snapshot.runId, taskId: task.taskId, projectId: task.projectId, workspaceId: task.workspaceId,
      nodeId: node.nodeId, initiatedBy: request.actorUserId, role: snapshot.role, snapshot: structuredClone(snapshot),
      status: "queued", fence: 0, leaseExpiresAt: null, releasedAt: null, releaseReason: null, releaseEvidence: null,
      localExecId: null, lastAckedSeq: 0, resultSummary: null, createdAt: now, updatedAt: now };
    this.#runs.set(run.runId, run);
    return structuredClone(run);
  }

  async releaseUnstartedRun(runId: string, reason: string, now: Date) {
    const run = this.#run(runId);
    if (run.status !== "queued" || run.fence !== 0 || run.releasedAt !== null) return;
    run.status = "cancelled";
    run.releasedAt = new Date(now);
    run.releaseReason = reason;
    run.releaseEvidence = { source: "not_started" };
  }

  async commitRunStartTransaction(request: DispatchRequest, session: NodeSession, leaseExpiresAt: Date) {
    const run = this.#run(request.snapshot.runId);
    if (session.nodeId !== request.nodeId || run.nodeId !== request.nodeId || run.initiatedBy !== request.actorUserId
      || run.status !== "queued" || run.fence !== 0 || run.releasedAt !== null) throw new SchedulerError("INVALID_STATE");
    this.#session(session);
    const { node, task } = this.#dispatchable({ ...request, snapshot: run.snapshot });
    const runs = [...this.#runs.values()];
    this.#syncSlots(node);
    if (node.activeRunCount >= node.maxConcurrency) throw new SchedulerError("INVALID_STATE", "Node concurrency exhausted");
    run.fence = 1 + runs.reduce((fence, other) => other.taskId === run.taskId ? Math.max(fence, other.fence) : fence, 0);
    run.status = "running";
    run.leaseExpiresAt = new Date(leaseExpiresAt);
    task.status = "in_progress";
    this.#syncSlots(node);
    return { run: structuredClone(run), snapshot: structuredClone({ ...run.snapshot, fence: run.fence }) };
  }

  async interruptRun({ runId, fence }: RunFence) {
    const run = this.#run(runId);
    if (run.fence === fence && run.releasedAt === null && run.status === "running") run.status = "interrupted";
  }

  async getRunForCancellation(runId: string, actorUserId: string) {
    const run = this.#run(runId);
    this.#authorized(run.taskId, actorUserId, "cancel", run.nodeId ? this.#nodes.get(run.nodeId) ?? null : null);
    return structuredClone(run);
  }

  async setNodeStatus(nodeId: string, status: RuntimeNodeRecord["status"], _now: Date) {
    const node = this.#node(nodeId);
    if (node.status === "revoked") throw new SchedulerError("NODE_REVOKED");
    node.status = status;
    return structuredClone(node);
  }

  async revokeNodeTransaction(nodeId: string, now: Date) {
    const node = this.#node(nodeId);
    node.status = "revoked";
    node.revokedAt ??= new Date(now);
    const activeRuns: RunFence[] = [];
    for (const run of this.#runs.values()) {
      if (run.nodeId !== nodeId || run.fence === 0 || run.releasedAt !== null) continue;
      activeRuns.push({ runId: run.runId, fence: run.fence });
      if (run.status === "running" || run.status === "offered") run.status = "interrupted";
    }
    return { node: structuredClone(node), activeRuns };
  }

  async releaseRunLock(runId: string, actorUserId: string, reason: string, now: Date) {
    const run = this.#run(runId);
    const node = run.nodeId ? this.#nodes.get(run.nodeId) : undefined;
    this.#authorized(run.taskId, actorUserId, "release", node ?? null);
    if (!reason.trim()) throw new SchedulerError("INVALID_STATE", "Release reason required");
    if (run.releasedAt !== null || (run.status !== "interrupted" && run.status !== "reconcile_required")) {
      throw new SchedulerError("INVALID_STATE", "Only unreleased interrupted runs can be released");
    }
    run.releasedAt = new Date(now);
    run.leaseExpiresAt = null;
    run.releaseReason = reason;
    run.releaseEvidence = { source: "human", actorUserId, reason };
    if (node) this.#syncSlots(node);
    return structuredClone(run);
  }
}
