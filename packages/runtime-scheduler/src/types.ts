import type { ResumeRun, RunEvent, RunSnapshot, RuntimeMessage, TerminalOutcome } from "@enoia/protocol";

export interface RuntimeNodeRecord {
  nodeId: string;
  workspaceId: string;
  ownerUserId: string;
  visibility: "team" | "personal" | "shared";
  platformOs: string | null;
  platformArch: string | null;
  agents: readonly string[];
  repoIds: readonly string[];
  maxConcurrency: number;
  activeRunCount: number;
  sessionEpoch: number;
  lastSeenAt: Date | null;
  status: "online" | "offline" | "draining" | "revoked";
  tokenId: string;
  tokenHash: string;
  revokedAt: Date | null;
}

export type RunReleaseEvidence =
  | { source: "daemon_resume" | "daemon_event"; processTreeExitedAt: string }
  | { source: "human"; actorUserId: string; reason: string }
  | { source: "not_started" };

export interface TicketRunRecord {
  runId: string;
  workspaceId: string;
  projectId: string;
  taskId: string;
  nodeId: string | null;
  initiatedBy: string;
  role: RunSnapshot["role"];
  snapshot: Omit<RunSnapshot, "fence"> & { fence?: RunSnapshot["fence"] };
  status: "queued" | "offered" | "running" | "interrupted" | TerminalOutcome;
  fence: number;
  leaseExpiresAt: Date | null;
  releasedAt: Date | null;
  releaseReason: string | null;
  releaseEvidence: RunReleaseEvidence | null;
  localExecId: string | null;
  acpSessionId?: string | null;
  resolvedAgent?: string | null;
  candidateId?: string | null;
  heterogeneousFallback?: boolean;
  lastAckedSeq: number;
  resultSummary: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export type RunEventRecord = RunEvent & { payloadHash: string; createdAt: Date };
export interface DispatchRequest {
  nodeId: string;
  actorUserId: string;
  snapshot: Omit<RunSnapshot, "fence">;
  bindingRevision?: number;
  expectedCandidateId?: string;
  autoDispatch?: { candidateId: string; originRunId: string; key: string };
  humanRework?: { candidateId: string; decisionId: string };
}
export interface DispatchResult { run: TicketRunRecord; snapshot: RunSnapshot }
export type BlockingDependencyCheck = { blocked: false } | { blocked: true; blockingTaskIds: readonly string[] };
export interface RuntimeSocketHandle {
  send(frame: string): void | Promise<void>;
  close(code: number, reason: string): void;
}

export type SchedulerErrorCode = "PROJECT_MANAGED_BY_V2" | "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT_TASK_LOCKED"
  | "CONFLICT_BLOCKED_DEPENDENCY" | "CONFLICT_STALE_EPOCH" | "CONFLICT_PAYLOAD_MISMATCH" | "NODE_OFFLINE"
  | "NODE_DRAINING" | "NODE_REVOKED" | "OFFER_REJECTED" | "OFFER_TIMEOUT" | "INVALID_STATE";

export class SchedulerError extends Error {
  readonly code: SchedulerErrorCode;
  readonly detail: string | undefined;
  constructor(code: SchedulerErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
    this.detail = detail;
    this.name = "SchedulerError";
  }
}

/** A retired writer can acknowledge only the durable prefix of this run. */
export class RetiredRunEventError extends SchedulerError {
  readonly runId: string;
  readonly ackedSeq: number;
  constructor(runId: string, ackedSeq: number) {
    super("PROJECT_MANAGED_BY_V2");
    this.runId = runId;
    this.ackedSeq = ackedSeq;
  }
}

export type NodeSession = { nodeId: string; sessionEpoch: number };
export type NodeCapabilities = Extract<RuntimeMessage, { type: "HELLO" }>["payload"];
export type RuntimeNodeEvent = {
  type: "node_updated";
  node: Omit<RuntimeNodeRecord, "tokenHash" | "tokenId">;
};

export interface RuntimeSchedulerStore {
  findNodeByTokenId(tokenId: string): Promise<RuntimeNodeRecord | null>;
  getNode(nodeId: string): Promise<RuntimeNodeRecord | null>;
  attachSession(nodeId: string, now: Date): Promise<RuntimeNodeRecord>;
  updateHello(session: NodeSession, capabilities: NodeCapabilities, now: Date): Promise<RuntimeNodeRecord>;
  reconcileSession(session: NodeSession, runs: readonly ResumeRun[], now: Date, leaseExpiresAt: Date): Promise<{
    active: readonly RunFence[]; resolvedRunIds: string[];
  }>;
  updateHeartbeat(session: NodeSession, active: readonly RunFence[], now: Date, leaseExpiresAt: Date): Promise<RuntimeNodeRecord>;
  ingestEventTransaction(session: NodeSession, event: RunEventRecord): Promise<{ ackedSeq: number; retired: boolean } | null>;
  sweepOffline(cutoff: Date): Promise<readonly RuntimeNodeRecord[]>;
  createQueuedRun(request: DispatchRequest): Promise<TicketRunRecord>;
  releaseUnstartedRun(runId: string, reason: string, now: Date): Promise<void>;
  commitRunStartTransaction(request: DispatchRequest, session: NodeSession, leaseExpiresAt: Date): Promise<DispatchResult>;
  interruptRun(run: RunFence): Promise<void>;
  getRunForCancellation(runId: string, actorUserId: string): Promise<TicketRunRecord>;
  markCancellationRequested?(run: RunFence): Promise<void>;
  setNodeStatus(nodeId: string, status: RuntimeNodeRecord["status"], now: Date): Promise<RuntimeNodeRecord>;
  revokeNodeTransaction(nodeId: string, now: Date): Promise<{ node: RuntimeNodeRecord; activeRuns: readonly RunFence[] }>;
  releaseRunLock(runId: string, actorUserId: string, reason: string, now: Date): Promise<TicketRunRecord>;
}

export type RunFence = Pick<TicketRunRecord, "runId" | "fence">;
