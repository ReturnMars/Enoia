import { Agent, fetch, type RequestInit } from "undici";
import { z } from "zod";
import { DEFAULT_MAX_BUNDLE_BYTES, gitDestination, pushBundle } from "./bundle.ts";
import { assertBaseBranch, assertDeliveryBranch, GitAdapterError, parseGitHubRepoUrl,
  type ControlledGitAdapter, type GitCredential, type GitRepository, type GitTarget,
  type PullRequestInput, type PushBundleBranch } from "./contracts.ts";

export interface GitHubAdapterOptions {
  readonly maxBundleBytes?: number;
  readonly apiBaseUrl?: string;
  readonly gitRemoteUrl?: string | ((repo: GitRepository) => string);
  readonly resolveInstallationToken?: (credential: GitCredential, repo: GitRepository) => Promise<string>;
  readonly withoutTelemetry?: <Result>(action: () => Result) => Result;
}

const repositoryData = z.object({ permissions: z.object({ push: z.literal(true) }) });
const branchData = z.object({ name: z.string(), commit: z.object({ sha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i) }).optional() });
const pull = z.object({ number: z.int().positive(), html_url: z.string() });
const pulls = z.array(pull);
const maxResponseBytes = 4 * 1024 * 1024;

export class GitHubAdapter implements ControlledGitAdapter {
  readonly provider = "github";
  readonly #options: GitHubAdapterOptions;
  readonly #maxBundleBytes: number;

  constructor(options: GitHubAdapterOptions = {}) {
    this.#options = options;
    this.#maxBundleBytes = options.maxBundleBytes ?? DEFAULT_MAX_BUNDLE_BYTES;
    if (!Number.isSafeInteger(this.#maxBundleBytes) || this.#maxBundleBytes < 1) throw new RangeError("Invalid Git bundle limit");
  }

  parseRepoUrl = parseGitHubRepoUrl;

  async #token(credential: GitCredential, repo: GitRepository) {
    let token = credential.token;
    if (credential.mode === "github_app") {
      if (!this.#options.resolveInstallationToken) throw new GitAdapterError("UNSUPPORTED_AUTH_MODE");
      try { token = await this.#options.resolveInstallationToken(credential, repo); }
      catch { throw new GitAdapterError("INVALID_CREDENTIAL"); }
    } else if (credential.mode !== "pat") throw new GitAdapterError("UNSUPPORTED_AUTH_MODE");
    if (typeof token !== "string" || !/^[\x21-\x7e]{1,4096}$/.test(token)) throw new GitAdapterError("INVALID_CREDENTIAL");
    return token;
  }

  async #request(path: string, token: string, query?: URLSearchParams, body?: object) {
    const signal = AbortSignal.timeout(30_000);
    const { url, records } = await gitDestination(this.#options.apiBaseUrl ?? "https://api.github.com", signal, this.#options.apiBaseUrl !== undefined);
    url.pathname = `${url.pathname.replace(/\/$/, "")}${path}`;
    if (query) url.search = query.toString();
    const dispatcher = new Agent({ connect: { lookup: (_host, options, callback) => {
      const matches = records.filter(record => !options.family || options.family === record.family);
      const first = matches[0];
      if (!first) callback(new Error("No pinned Git destination."), "", 0);
      else if (options.all) callback(null, matches);
      else callback(null, first.address, first.family);
    } } });
    try {
      const init: RequestInit = { dispatcher, signal, redirect: "manual", method: body ? "POST" : "GET", headers: {
        accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "user-agent": "Orbyt-Controlled-Git",
        ...(body ? { "content-type": "application/json" } : {}),
      } };
      if (body) init.body = JSON.stringify(body);
      const request = () => fetch(url, init);
      const response = await (this.#options.withoutTelemetry ? this.#options.withoutTelemetry(request) : request());
      if (response.status >= 300 && response.status < 400) throw new GitAdapterError("GIT_DESTINATION_FORBIDDEN");
      if (!response.ok) return { status: response.status, data: undefined };
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body ?? []) {
        size += chunk.byteLength;
        if (size > maxResponseBytes) throw new GitAdapterError("GIT_PROVIDER_FAILED");
        chunks.push(chunk);
      }
      const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      return { status: response.status, data };
    } catch (error) {
      if (error instanceof GitAdapterError) throw error;
      throw new GitAdapterError("GIT_PROVIDER_FAILED");
    } finally {
      await dispatcher.destroy();
    }
  }

  async #readBranch(input: GitTarget) {
    assertBaseBranch(input.baseBranch);
    const repo = this.parseRepoUrl(input.repoUrl);
    const token = await this.#token(input.credential, repo);
    const path = `/repos/${repo.owner}/${repo.name}`;
    const access = await this.#request(path, token);
    if (!repositoryData.safeParse(access.data).success) throw new GitAdapterError("GIT_ACCESS_DENIED");
    const branch = branchData.safeParse((await this.#request(`${path}/branches/${encodeURIComponent(input.baseBranch)}`, token)).data);
    if (!branch.success || branch.data.name !== input.baseBranch) throw new GitAdapterError("GIT_ACCESS_DENIED");
    return branch.data;
  }

  async verifyAccess(input: GitTarget) { await this.#readBranch(input); }

  async resolveBaseCommit(input: GitTarget) {
    const branch = await this.#readBranch(input);
    if (!branch.commit) throw new GitAdapterError("GIT_PROVIDER_FAILED");
    return branch.commit.sha.toLowerCase();
  }

  async pushBundleBranch(input: PushBundleBranch) {
    assertDeliveryBranch(input.headBranch, input.baseBranch);
    const repo = this.parseRepoUrl(input.repoUrl);
    const override = this.#options.gitRemoteUrl;
    const remote = (typeof override === "function" ? override(repo) : override) ?? `${repo.normalizedRepoUrl}.git`;
    return pushBundle(input, await this.#token(input.credential, repo), remote, this.#options.gitRemoteUrl !== undefined, this.#maxBundleBytes);
  }

  async findOrCreatePullRequest(input: PullRequestInput) {
    assertDeliveryBranch(input.headBranch, input.baseBranch);
    const repo = this.parseRepoUrl(input.repoUrl);
    const token = await this.#token(input.credential, repo);
    const path = `/repos/${repo.owner}/${repo.name}/pulls`;
    const query = new URLSearchParams({ state: "open", head: `${repo.owner}:${input.headBranch}`, base: input.baseBranch });
    const find = async () => {
      const listed = pulls.safeParse((await this.#request(path, token, query)).data);
      if (!listed.success) throw new GitAdapterError("GIT_PROVIDER_FAILED");
      return listed.data[0];
    };
    const result = (record: z.infer<typeof pull>, created: boolean) => {
      const prUrl = `${repo.normalizedRepoUrl}/pull/${record.number}`;
      if (record.html_url.toLowerCase() !== prUrl) throw new GitAdapterError("GIT_PROVIDER_FAILED");
      return { prNumber: record.number, prUrl, created };
    };
    const existing = await find();
    if (existing) return result(existing, false);
    const response = await this.#request(path, token, undefined, { title: input.title, body: input.body,
      head: input.headBranch, base: input.baseBranch, draft: input.draft ?? false });
    const created = pull.safeParse(response.data);
    if (response.status === 201 && created.success) return result(created.data, true);
    if (response.status === 422) {
      const concurrent = await find();
      if (concurrent) return result(concurrent, false);
    }
    throw new GitAdapterError("GIT_PROVIDER_FAILED");
  }
}
