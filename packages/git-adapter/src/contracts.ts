export type GitProvider = "github" | "gitlab" | "gitea";
export type GitCredential = { readonly mode: "pat" | "github_app"; readonly token: string };
export interface GitRepository {
  readonly owner: string;
  readonly name: string;
  readonly normalizedRepoUrl: string;
}
export interface GitTarget {
  readonly repoUrl: string;
  readonly baseBranch: string;
  readonly credential: GitCredential;
}
export interface PushBundleBranch extends GitTarget {
  readonly headBranch: string;
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly bundle: Uint8Array;
  /** Commit the caller's durable intent after validation and immediately before git push. */
  readonly beforeRemotePush?: () => Promise<void>;
}
export interface PullRequestInput extends GitTarget {
  readonly headBranch: string;
  readonly title: string;
  readonly body?: string;
  readonly draft?: boolean;
}
export interface PullRequestResult {
  readonly prNumber: number;
  readonly prUrl: string;
  readonly created: boolean;
}
export interface ControlledGitAdapter {
  readonly provider: GitProvider;
  parseRepoUrl(repoUrl: string): GitRepository;
  verifyAccess(input: GitTarget): Promise<void>;
  resolveBaseCommit(input: GitTarget): Promise<string>;
  pushBundleBranch(input: PushBundleBranch): Promise<{ alreadyPushed: boolean }>;
  findOrCreatePullRequest(input: PullRequestInput): Promise<PullRequestResult>;
}

const messages = {
  INVALID_REPO_URL: "Expected a GitHub repository URL or owner/repo.",
  INVALID_HEAD_BRANCH: "Head branch must be a safe Orbyt delivery branch distinct from the base.",
  INVALID_BASE_BRANCH: "Invalid base branch.",
  INVALID_CREDENTIAL: "Invalid Git credential.",
  UNSUPPORTED_AUTH_MODE: "GitHub App installation authentication is not configured.",
  GIT_KEY_UNAVAILABLE: "A valid Git credential master key is unavailable.",
  GIT_CREDENTIAL_DECRYPT_FAILED: "Git credential authentication failed.",
  GIT_DESTINATION_FORBIDDEN: "Git destination or redirect is not allowed.",
  GIT_VERSION_UNSUPPORTED: "Controlled Git delivery requires Git 2.37 or later.",
  GIT_ACCESS_DENIED: "GitHub push permission or base branch access could not be confirmed.",
  GIT_PROVIDER_FAILED: "GitHub API request failed.",
  INVALID_BUNDLE: "Git bundle does not contain the expected delivery branch and commit.",
  BUNDLE_TOO_LARGE: "Git bundle exceeds the configured size limit.",
  INVALID_COMMIT_RANGE: "Delivery head must be a commit strictly descended from the base commit.",
  GIT_TRANSPORT_FAILED: "Controlled Git transport failed.",
  REMOTE_BRANCH_CONFLICT: "The remote delivery branch already points at another commit.",
} as const;

export class GitAdapterError extends Error {
  readonly code: keyof typeof messages;
  constructor(code: keyof typeof messages) {
    super(messages[code]);
    this.name = "GitAdapterError";
    this.code = code;
  }
}

export function parseGitHubRepoUrl(input: string): GitRepository {
  const match = /^(?:https:\/\/github\.com\/)?([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9_.-]{1,100})(?![\s\S])/i.exec(input);
  const owner = match?.[1]?.toLowerCase();
  const name = match?.[2]?.replace(/\.git$/i, "").toLowerCase();
  if (!owner || !name || name === "." || name === "..") throw new GitAdapterError("INVALID_REPO_URL");
  return { owner, name, normalizedRepoUrl: `https://github.com/${owner}/${name}` };
}

export function assertBaseBranch(branch: string): void {
  if (!branch || branch.startsWith("-") || branch === "HEAD" || /[\s\p{Cc}~^:?*\[\\]|\.\.|@\{/u.test(branch) ||
      branch === "@" || branch.endsWith(".") || branch.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".lock"))) {
    throw new GitAdapterError("INVALID_BASE_BRANCH");
  }
}

export function assertDeliveryBranch(headBranch: string, baseBranch: string): void {
  if (!/^orbyt\/[a-z0-9][a-z0-9._/-]{1,96}$/.test(headBranch) || /\.\.|@\{|[\p{Cc}]/u.test(headBranch) ||
      headBranch.endsWith(".") || headBranch.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".lock")) ||
      headBranch === baseBranch || /^(?:main|master|head)$/i.test(headBranch)) {
    throw new GitAdapterError("INVALID_HEAD_BRANCH");
  }
  assertBaseBranch(baseBranch);
}
