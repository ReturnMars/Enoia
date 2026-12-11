import type { RunEvent, RunSnapshot, TerminalOutcome } from "@enoia/protocol";
import type { RunLedgerRecord } from "./run-ledger.ts";
import type { RunWorkspace } from "./git-artifacts.ts";

export interface RepositoryMapping {
  readonly root: string;
  readonly allowedRoot: string;
}

export interface RuntimeNodeConfig {
  readonly nodeId: string;
  readonly controlPlaneUrl: URL;
  readonly maxConcurrency: number;
  readonly repositories: ReadonlyMap<string, RepositoryMapping>;
}

export type LocalRunIdentity = Pick<RunSnapshot, "runId" | "fence">;

export type LocalRunState =
  | { readonly status: "running"; readonly localExecId: string }
  | { readonly status: "stopped"; readonly localExecId: string; readonly processTreeExitedAt: string;
      readonly outcome?: Exclude<TerminalOutcome, "reconcile_required">;
      readonly acpSessionId?: string; readonly finalOutput?: string; readonly errorCode?: string;
      readonly workspace?: RunWorkspace }
  | { readonly status: "reconcile_required" };

export type LocalRunEvent = Pick<RunEvent, "kind" | "data" | "truncated">;

export interface CodegAdapter {
  start(snapshot: RunSnapshot, worktree: string, fetchCandidate?: () => Promise<Uint8Array>): Promise<LocalRunState>;
  inspect(identity: LocalRunIdentity): Promise<LocalRunState>;
  isProcessTreeExited?(identity: LocalRunIdentity): Promise<boolean>;
  cancel(identity: LocalRunIdentity): Promise<LocalRunState>;
  listLedger?(): Promise<readonly RunLedgerRecord[]>;
  readEvents?(identity: LocalRunIdentity, after: number): Promise<{
    events: readonly LocalRunEvent[]; next: number; done: boolean; gap: boolean;
  }>;
  readonly artifactEnvironment?: { readonly path: string; readonly env: Record<string, string> };
}

export { ManagedCodegAdapter, type ManagedCodegOptions } from "./codeg-adapter.ts";
export { validateAgentHome } from "./git-artifacts.ts";
export { createRunWorktree } from "./worktree.ts";
export * from "./repo-whitelist.ts";
export * from "./event-buffer.ts";
export * from "./daemon-client.ts";
export type { RunLedgerRecord } from "./run-ledger.ts";

export * from "./v2-client.ts";
export * from "./task-workspace.ts";
