import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import type { RuntimeNodeConfig } from "./runtime-types.ts";
import { hasCode } from "./run-ledger.ts";

export class RepositoryResolutionError extends Error {
  readonly code: "REPO_NOT_MAPPED" | "REPO_PATH_OUTSIDE_WHITELIST";
  constructor(code: RepositoryResolutionError["code"], message: string) {
    super(message);
    this.code = code;
    this.name = "RepositoryResolutionError";
  }
}

export async function resolveRepositoryRootRealpath(config: Pick<RuntimeNodeConfig, "repositories">, repoId: string) {
  const mapping = config.repositories.get(repoId);
  if (!mapping) throw new RepositoryResolutionError("REPO_NOT_MAPPED", "Repository is not mapped on this node");
  if (!isAbsolute(mapping.root) || !isAbsolute(mapping.allowedRoot)) {
    throw new RepositoryResolutionError("REPO_PATH_OUTSIDE_WHITELIST", "Repository mappings must use absolute local paths");
  }
  try {
    const [root, allowedRoot] = await Promise.all([realpath(mapping.root), realpath(mapping.allowedRoot)]);
    const fromAllowedRoot = relative(allowedRoot, root);
    if (isAbsolute(fromAllowedRoot) || fromAllowedRoot === ".." || fromAllowedRoot.startsWith(`..${sep}`)) {
      throw new RepositoryResolutionError("REPO_PATH_OUTSIDE_WHITELIST", "Repository resolves outside the local allowlist");
    }
    if (!(await stat(root)).isDirectory() || !(await stat(allowedRoot)).isDirectory()) {
      throw new RepositoryResolutionError("REPO_NOT_MAPPED", "Repository mapping must point to a directory");
    }
    return root;
  } catch (error) {
    if (hasCode(error, "ENOENT") || hasCode(error, "ENOTDIR")) {
      throw new RepositoryResolutionError("REPO_NOT_MAPPED", "Repository directory not found");
    }
    throw error;
  }
}

export const resolveRepositoryRoot = resolveRepositoryRootRealpath;
