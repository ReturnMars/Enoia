import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { resolveOutboundDestination } from "@enoia/chat-orchestrator";
import { GitAdapterError, type PushBundleBranch } from "./contracts.ts";

export const DEFAULT_MAX_BUNDLE_BYTES = 16 * 1024 * 1024;
const exec = promisify(execFile);
const fullSha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const guard = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./push-guard.ts" : "./push-guard.js", import.meta.url));

type Failure = GitAdapterError["code"];

export async function gitDestination(url: string, timeout: AbortSignal, testEndpoint: boolean) {
  try {
    const allowlist = [process.env.ENOIA_GIT_SSRF_ALLOWLIST, process.env.ENOIA_MODEL_SSRF_ALLOWLIST].filter(Boolean).join(",");
    const target = await resolveOutboundDestination(url, timeout, allowlist, testEndpoint ? "git-test" : "git");
    if (target.url.protocol !== "https:" && !(testEndpoint && ["127.0.0.1", "[::1]"].includes(target.url.hostname))) {
      throw new Error();
    }
    return target;
  } catch {
    throw new GitAdapterError("GIT_DESTINATION_FORBIDDEN");
  }
}

export async function pushBundle(input: PushBundleBranch, token: string, remoteUrl: string, testEndpoint: boolean,
  maxBytes: number) {
  const { baseBranch, headBranch, bundle } = input;
  const headCommit = input.headCommit.toLowerCase();
  const baseCommit = input.baseCommit.toLowerCase();
  if (!fullSha.test(headCommit) || !fullSha.test(baseCommit) || headCommit.length !== baseCommit.length || headCommit === baseCommit) {
    throw new GitAdapterError("INVALID_COMMIT_RANGE");
  }
  if (bundle.byteLength > maxBytes) throw new GitAdapterError("BUNDLE_TOO_LARGE");
  if (!bundle.byteLength) throw new GitAdapterError("INVALID_BUNDLE");

  const directory = await mkdtemp(join(tmpdir(), "enoia-git-"));
  try {
    const repo = join(directory, "delivery.git");
    const bundleFile = join(directory, "delivery.bundle");
    const askpass = join(directory, "askpass");
    const helperDirectory = join(directory, "helpers");
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: directory, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1", GIT_ALLOW_PROTOCOL: "file:http:https" };
    const git = async (args: string[], failure: Failure, localEnv = env, cwd = directory) => {
      try {
        const { stdout } = await exec("git", ["-c", "core.hooksPath=/dev/null", ...args], {
          cwd, env: localEnv, timeout: 90_000, maxBuffer: 1024 * 1024,
        });
        return stdout.trimEnd();
      } catch (error) {
        if (localEnv !== env && error && typeof error === "object" && "stderr" in error &&
            typeof error.stderr === "string" && error.stderr.split("\n").includes("ENOIA_REMOTE_BRANCH_CONFLICT")) {
          throw new GitAdapterError("REMOTE_BRANCH_CONFLICT");
        }
        throw new GitAdapterError(failure);
      }
    };
    const version = /^git version (\d+)\.(\d+)/.exec(await git(["--version"], "GIT_VERSION_UNSUPPORTED"));
    if (!version || Number(version[1]) < 2 || (Number(version[1]) === 2 && Number(version[2]) < 37)) {
      throw new GitAdapterError("GIT_VERSION_UNSUPPORTED");
    }
    await git(["init", "--bare", "--template=", `--object-format=${headCommit.length === 40 ? "sha1" : "sha256"}`, repo], "GIT_TRANSPORT_FAILED");
    await writeFile(bundleFile, bundle, { mode: 0o600, flag: "wx" });
    const headRef = `refs/heads/${headBranch}`;
    if (await git(["bundle", "list-heads", bundleFile], "INVALID_BUNDLE", env, repo) !== `${headCommit} ${headRef}`) {
      throw new GitAdapterError("INVALID_BUNDLE");
    }
    const { url, records } = await gitDestination(remoteUrl, AbortSignal.timeout(5_000), testEndpoint);
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const port = url.port || (url.protocol === "https:" ? "443" : "80");
    const pin = records.map(({ address, family }) => family === 6 ? `[${address}]` : address).join(",");
    await mkdir(helperDirectory, { mode: 0o700 });
    await writeFile(askpass, `#!/bin/sh\ncase "$1" in\n  Username*) printf '%s\\n' x-access-token ;;\n  Password*) printf '%s\\n' "$ENOIA_GIT_REQUEST_TOKEN" ;;\n  *) exit 1 ;;\nesac\n`, { mode: 0o700 });
    const scheme = url.protocol.slice(0, -1);
    const execPath = await git(["--exec-path"], "GIT_TRANSPORT_FAILED");
    const realHelper = join(execPath, `git-remote-${scheme}`);
    await writeFile(join(helperDirectory, `git-remote-${scheme}`),
      `#!/bin/sh\nexec "$ENOIA_NODE" "$ENOIA_PUSH_GUARD" "$@"\n`, { mode: 0o700 });
    await writeFile(join(helperDirectory, "git-http-push"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    const remote = url.href;
    const remoteGit = (args: string[], forPush = false) => git([
      "-c", "credential.helper=", "-c", "http.followRedirects=false", "-c", "http.proxy=",
      "-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=30",
      ...(hostname.includes(":") ? [] : ["-c", `http.curloptResolve=${hostname}:${port}:${pin}`]),
      ...args,
    ], "GIT_TRANSPORT_FAILED", { ...env, GIT_ALLOW_PROTOCOL: scheme, GIT_ASKPASS: askpass,
      ENOIA_GIT_REQUEST_TOKEN: token,
      ...(forPush ? { GIT_EXEC_PATH: helperDirectory, PATH: `${execPath}:${env.PATH ?? "/usr/bin:/bin"}`,
        ENOIA_NODE: process.execPath, ENOIA_PUSH_GUARD: guard, ENOIA_REMOTE_HELPER: realHelper,
        ENOIA_HEAD_REF: headRef, ENOIA_HEAD_COMMIT: headCommit } : {}),
    }, repo);

    await remoteGit(["fetch", "--no-tags", "--no-recurse-submodules", "--", remote, `refs/heads/${baseBranch}`]);
    await git(["merge-base", "--is-ancestor", baseCommit, "FETCH_HEAD"], "INVALID_COMMIT_RANGE", env, repo);
    await git(["bundle", "verify", bundleFile], "INVALID_BUNDLE", env, repo);
    await git(["-c", "fetch.fsckObjects=true", "fetch", "--no-tags", "--", bundleFile, headRef], "INVALID_BUNDLE", env, repo);
    if (await git(["cat-file", "-t", headCommit], "INVALID_COMMIT_RANGE", env, repo) !== "commit") {
      throw new GitAdapterError("INVALID_COMMIT_RANGE");
    }
    await git(["merge-base", "--is-ancestor", baseCommit, headCommit], "INVALID_COMMIT_RANGE", env, repo);

    const remoteHead = () => remoteGit(["ls-remote", "--heads", "--", remote, headRef]);
    const expected = `${headCommit}\t${headRef}`;
    const current = await remoteHead();
    if (current === expected) return { alreadyPushed: true };
    if (current) throw new GitAdapterError("REMOTE_BRANCH_CONFLICT");
    await input.beforeRemotePush?.();
    try {
      const result = await remoteGit(["push", "--porcelain", "--no-verify", "--", remote, `${headCommit}:${headRef}`], true);
      if (result.split("\n").some(line => line.startsWith("=\t"))) return { alreadyPushed: true };
      return { alreadyPushed: false };
    } catch (error) {
      if (error instanceof GitAdapterError && error.code === "REMOTE_BRANCH_CONFLICT") throw error;
      const winner = await remoteHead();
      if (winner === expected) return { alreadyPushed: true };
      if (winner) throw new GitAdapterError("REMOTE_BRANCH_CONFLICT");
      throw error;
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
