import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import type { RunSnapshot } from "@orbyt/protocol";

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

export async function resolveRepositoryRoot(
  config: RuntimeNodeConfig,
  repoId: string,
): Promise<string> {
  const mapping = config.repositories.get(repoId);
  if (!mapping) throw new Error("Repository is not mapped on this node");
  if (!isAbsolute(mapping.root) || !isAbsolute(mapping.allowedRoot)) {
    throw new Error("Repository mappings must use absolute local paths");
  }
  const [root, allowedRoot] = await Promise.all([realpath(mapping.root), realpath(mapping.allowedRoot)]);
  const fromAllowedRoot = relative(allowedRoot, root);
  if (isAbsolute(fromAllowedRoot) || fromAllowedRoot === ".." || fromAllowedRoot.startsWith(`..${sep}`)) {
    throw new Error("Repository resolves outside the local allowlist");
  }
  return root;
}

export type LocalRunIdentity = Pick<RunSnapshot, "runId" | "fence">;

export type LocalRunState =
  | { readonly status: "running"; readonly localExecId: string }
  | { readonly status: "stopped"; readonly localExecId: string; readonly processTreeExitedAt: string }
  | { readonly status: "reconcile_required" };

export interface CodegAdapter {
  start(snapshot: RunSnapshot, worktree: string): Promise<LocalRunState>;
  inspect(identity: LocalRunIdentity): Promise<LocalRunState>;
  cancel(identity: LocalRunIdentity): Promise<LocalRunState>;
}

export { ManagedCodegAdapter, type ManagedCodegOptions } from "./codeg-adapter.ts";
