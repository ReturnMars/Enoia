import type { RunSnapshot } from "@orbyt/protocol";

export * from "./types.ts";
export * from "./tokens.ts";
export * from "./scheduler.ts";
export * from "./memory-store.ts";

export type ReleaseEvidence =
  | { readonly kind: "process_tree_exited"; readonly localExecId: string }
  | { readonly kind: "human_confirmed_isolation"; readonly userId: string };

interface LeaseIdentity {
  readonly runId: string;
  readonly taskId: string;
  readonly nodeId: string;
  readonly fence: number;
  readonly expiresAt: string;
}

export type RunLease = LeaseIdentity & (
  | { readonly status: "active" | "interrupted"; readonly releasedAt: null }
  | { readonly status: "released"; readonly releasedAt: string; readonly evidence: ReleaseEvidence }
);

export function holdsTaskLock(lease: RunLease): boolean {
  return lease.releasedAt === null;
}

export interface RuntimeScheduler {
  offer(runId: string, repoId: string, nodeId: string): Promise<void>;
  start(snapshot: RunSnapshot, lease: Extract<RunLease, { releasedAt: null }>): Promise<void>;
  cancel(runId: string, fence: number): Promise<void>;
}

export * from "./v2.ts";
