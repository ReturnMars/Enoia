import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_MAX_BUNDLE_BYTES, GitHubAdapter, assertDeliveryBranch, decryptGitCredential,
  encryptGitCredential, maskGitCredential, parseGitHubRepoUrl, resolveGitMasterKey } from "../src/index.ts";

const token = "ghp_synthetic_git_test_value";
const target = { repoUrl: "Enoia/Probe", baseBranch: "main", credential: { mode: "pat", token } } as const;
const headBranch = "enoia/probe-42";
const headRef = `refs/heads/${headBranch}`;
const env = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", LC_ALL: "C" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=Probe",
  "-c", "user.email=probe@example.invalid", ...args], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

test("Git credential envelope uses random IVs, domain-bound AAD and fail-closed key precedence", () => {
  const key = randomBytes(32);
  const fallback = randomBytes(32);
  const binding = { workspaceId: "workspace-a", projectId: "project-a", normalizedRepoUrl: "https://github.com/enoia/probe" };
  const sealed = encryptGitCredential(token, binding, key);
  assert.equal(sealed.keyId, "v1");
  assert.equal(Buffer.from(sealed.nonce, "base64").length, 12);
  assert.equal(Buffer.from(sealed.tag, "base64").length, 16);
  assert.notEqual(encryptGitCredential(token, binding, key).nonce, sealed.nonce);
  assert.equal(decryptGitCredential(sealed, { ...binding, normalizedRepoUrl: "Enoia/Probe.git" }, key), token);
  assert.equal(sealed.mask, maskGitCredential(token));
  assert.equal(JSON.stringify(sealed).includes(token), false);
  for (const change of [{ workspaceId: "workspace-b" }, { projectId: "project-b" }, { normalizedRepoUrl: "enoia/other" }]) {
    assert.throws(() => decryptGitCredential(sealed, { ...binding, ...change }, key), { code: "GIT_CREDENTIAL_DECRYPT_FAILED" });
  }
  for (const field of ["ciphertext", "nonce", "tag"] as const) {
    const bytes = Buffer.from(sealed[field], "base64");
    bytes[0] = bytes[0]! ^ 1;
    assert.throws(() => decryptGitCredential({ ...sealed, [field]: bytes.toString("base64") }, binding, key), { code: "GIT_CREDENTIAL_DECRYPT_FAILED" });
  }
  assert.deepEqual(resolveGitMasterKey({ ENOIA_GIT_MASTER_KEY: key.toString("hex"), ENOIA_CHAT_MASTER_KEY: fallback.toString("hex") }), key);
  assert.deepEqual(resolveGitMasterKey({ ENOIA_CHAT_MASTER_KEY: fallback.toString("base64url") }), fallback);
  assert.throws(() => resolveGitMasterKey({ ENOIA_GIT_MASTER_KEY: "", ENOIA_CHAT_MASTER_KEY: fallback.toString("hex") }), { code: "GIT_KEY_UNAVAILABLE" });
  assert.throws(() => resolveGitMasterKey({}), { code: "GIT_KEY_UNAVAILABLE" });
});

test("rejects malformed repos, protected or unsafe branches, forced refspecs and oversized bundles before networking", async () => {
  assert.deepEqual(parseGitHubRepoUrl("https://github.com/Enoia/Probe.git"), { owner: "enoia", name: "probe", normalizedRepoUrl: "https://github.com/enoia/probe" });
  for (const invalid of ["http://github.com/enoia/probe", "https://github.com.evil/enoia/probe", "https://user@github.com/enoia/probe", "enoia/..", "enoia/probe?query"]) {
    assert.throws(() => parseGitHubRepoUrl(invalid), { code: "INVALID_REPO_URL" });
  }
  for (const branch of ["main", "master", "HEAD", "+enoia/probe", "enoia/probe..more", "enoia/probe@{", "enoia/probe.lock",
    "enoia/probe/", "enoia/probe.", "enoia/probe\n", "enoia/probe/.hidden", "enoia/probe.lock/x"]) {
    assert.throws(() => assertDeliveryBranch(branch, "main"), { code: "INVALID_HEAD_BRANCH" });
  }
  assert.throws(() => assertDeliveryBranch(headBranch, headBranch), { code: "INVALID_HEAD_BRANCH" });
  const adapter = new GitHubAdapter();
  assert.equal("merge" in adapter || "forcePush" in adapter, false);
  await assert.rejects(adapter.pushBundleBranch({ ...target, headBranch, baseCommit: "a".repeat(40), headCommit: "b".repeat(40),
    bundle: new Uint8Array(DEFAULT_MAX_BUNDLE_BYTES + 1) }), { code: "BUNDLE_TOO_LARGE" });
  await assert.rejects(adapter.pushBundleBranch({ ...target, headBranch, baseCommit: "a".repeat(40), headCommit: "a".repeat(40),
    bundle: new Uint8Array(1) }), { code: "INVALID_COMMIT_RANGE" });
});

async function gitCgi(directory: string, request: IncomingMessage, response: ServerResponse, url: URL) {
  const child = spawn("git", ["http-backend"], { cwd: directory, env: { ...env, GIT_PROJECT_ROOT: directory, GIT_HTTP_EXPORT_ALL: "1",
    PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), REQUEST_METHOD: request.method, REMOTE_USER: "probe",
    CONTENT_TYPE: request.headers["content-type"], CONTENT_LENGTH: request.headers["content-length"], HTTP_GIT_PROTOCOL: request.headersDistinct["git-protocol"]?.[0],
  }, stdio: ["pipe", "pipe", "ignore"] });
  const closed = once(child, "close");
  child.stdin.on("error", () => {});
  request.pipe(child.stdin);
  const chunks: Buffer[] = [];
  for await (const chunk of child.stdout) chunks.push(chunk);
  await closed;
  const cgi = Buffer.concat(chunks);
  const headerEnd = cgi.indexOf("\r\n\r\n");
  if (headerEnd === -1) { response.writeHead(500).end(); return; }
  let status = 200;
  for (const header of cgi.subarray(0, headerEnd).toString().split("\r\n")) {
    const separator = header.indexOf(": ");
    const name = header.slice(0, separator);
    const value = header.slice(separator + 2);
    if (name === "Status") status = Number(value.slice(0, 3));
    else response.setHeader(name, value);
  }
  response.writeHead(status).end(cgi.subarray(headerEnd + 4));
}

test("verified thin bundle to real Git, no overwrites (including a racing branch), idempotent push and draft PR", async () => {
  const directory = await mkdtemp(join(tmpdir(), "enoia-git-integration-"));
  const remote = join(directory, "remote.git");
  const work = join(directory, "work");
  let race = false;
  let requestFailures = false;
  let branchExists = true;
  let permission = true;
  let redirect = false;
  let redirectsFollowed = 0;
  let posts = 0;
  let authorized = true;
  let baseCommit = "";
  let verifyPrQuery = false;
  const pr = { number: 42, html_url: "https://github.com/enoia/probe/pull/42" };
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "", "http://127.0.0.1");
      if (url.pathname === "/sink") { redirectsFollowed++; response.end(); return; }
      if (redirect) { response.writeHead(302, { location: "/sink" }).end(); return; }
      if (url.pathname.startsWith("/remote.git/")) {
        if (!request.headers.authorization) { response.writeHead(401, { "www-authenticate": 'Basic realm="probe"' }).end(); return; }
        authorized &&= request.headers.authorization === `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
        if (race && url.searchParams.get("service") === "git-receive-pack") {
          race = false;
          git(remote, "update-ref", headRef, baseCommit);
        }
        if (requestFailures) { response.writeHead(500).end(token); return; }
        await gitCgi(directory, request, response, url);
        return;
      }
      authorized &&= request.headers.authorization === `Bearer ${token}`;
      if (requestFailures) { response.writeHead(403).end(token); return; }
      response.setHeader("content-type", "application/json");
      if (url.pathname.endsWith("/branches/main")) { response.writeHead(branchExists ? 200 : 404).end(JSON.stringify({ name: "main" })); return; }
      if (url.pathname.endsWith("/pulls")) {
        if (request.method === "POST") {
          let body = "";
          for await (const chunk of request) body += chunk;
          const json = JSON.parse(body);
          if (json.head !== headBranch || json.base !== "main" || json.draft !== true) { response.writeHead(400).end(); return; }
          posts++;
          response.writeHead(201).end(JSON.stringify(pr));
        } else {
          verifyPrQuery = url.searchParams.get("state") === "open" && url.searchParams.get("head") === `enoia:${headBranch}` && url.searchParams.get("base") === "main";
          response.end(JSON.stringify(posts ? [pr] : []));
        }
        return;
      }
      response.end(JSON.stringify({ permissions: { push: permission } }));
    })().catch(() => response.writeHead(500).end());
  });
  try {
    git(directory, "init", "--bare", "--template=", remote);
    git(directory, "init", "--template=", "-b", "main", work);
    git(work, "commit", "--allow-empty", "-m", "base");
    baseCommit = git(work, "rev-parse", "HEAD");
    git(work, "push", remote, "main");
    git(work, "checkout", "-b", headBranch);
    await writeFile(join(work, "work.txt"), "delivery\n");
    git(work, "add", "work.txt");
    git(work, "commit", "-m", "delivery");
    const headCommit = git(work, "rev-parse", "HEAD");
    const bundlePath = join(directory, "delivery.bundle");
    git(work, "bundle", "create", bundlePath, `${baseCommit}..${headRef}`);
    const bundle = await readFile(bundlePath);
    const verifyPath = join(directory, "multiple.bundle");
    git(work, "bundle", "create", verifyPath, "--all");
    const multi = await readFile(verifyPath);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const apiBaseUrl = `http://127.0.0.1:${address.port}`;
    const adapter = new GitHubAdapter({ apiBaseUrl, gitRemoteUrl: () => `${apiBaseUrl}/remote.git` });
    let attempts = 0;
    const input = { ...target, baseCommit, headCommit, headBranch, bundle, beforeRemotePush: async () => { attempts++; } };
    await adapter.verifyAccess(target);
    permission = false;
    await assert.rejects(adapter.verifyAccess(target), { code: "GIT_ACCESS_DENIED" });
    permission = true;
    branchExists = false;
    await assert.rejects(adapter.verifyAccess(target), { code: "GIT_ACCESS_DENIED" });
    branchExists = true;
    await assert.rejects(adapter.pushBundleBranch({ ...input, bundle: multi }), { code: "INVALID_BUNDLE" });
    const sibling = git(work, "commit-tree", `${baseCommit}^{tree}`, "-m", "unrelated root");
    git(work, "update-ref", headRef, sibling);
    const unrelatedPath = join(directory, "unrelated.bundle");
    git(work, "bundle", "create", unrelatedPath, headRef);
    await assert.rejects(adapter.pushBundleBranch({ ...input, headCommit: sibling, bundle: await readFile(unrelatedPath) }), { code: "INVALID_COMMIT_RANGE" });
    assert.equal(attempts, 0);
    race = true;
    await assert.rejects(adapter.pushBundleBranch(input), { code: "REMOTE_BRANCH_CONFLICT" });
    assert.equal(git(remote, "rev-parse", headRef), baseCommit);
    await assert.rejects(adapter.pushBundleBranch(input), { code: "REMOTE_BRANCH_CONFLICT" });
    git(remote, "update-ref", "-d", headRef);
    assert.deepEqual(await adapter.pushBundleBranch(input), { alreadyPushed: false });
    const attemptsAfterPush = attempts;
    assert.ok(attemptsAfterPush > 0);
    assert.deepEqual(await adapter.pushBundleBranch(input), { alreadyPushed: true });
    assert.equal(attempts, attemptsAfterPush);
    assert.equal(git(remote, "rev-parse", "main"), baseCommit);
    assert.equal(git(remote, "rev-parse", headRef), headCommit);
    const pull = { ...target, headBranch, title: "Safe delivery", body: "Summary", draft: true };
    assert.deepEqual(await adapter.findOrCreatePullRequest(pull), { prNumber: 42, prUrl: pr.html_url, created: true });
    assert.deepEqual(await adapter.findOrCreatePullRequest(pull), { prNumber: 42, prUrl: pr.html_url, created: false });
    assert.ok(verifyPrQuery && authorized);
    assert.equal(posts, 1);
    requestFailures = true;
    for (const operation of [() => adapter.verifyAccess(target), () => adapter.pushBundleBranch(input)]) {
      await assert.rejects(operation(), (error: Error) => !`${error.stack} ${JSON.stringify(error)}`.includes(token));
    }
    requestFailures = false;
    redirect = true;
    await assert.rejects(adapter.verifyAccess(target), { code: "GIT_DESTINATION_FORBIDDEN" });
    await assert.rejects(adapter.pushBundleBranch(input), { code: "GIT_TRANSPORT_FAILED" });
    assert.equal(redirectsFollowed, 0);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects SSRF destinations without sending a token and reserves the GitHub App token provider", async () => {
  for (const apiBaseUrl of ["https://10.2.3.4", "https://169.254.169.254", "https://[::ffff:127.0.0.1]", "https://192.168.0.1", "https://localhost"]) {
    await assert.rejects(new GitHubAdapter({ apiBaseUrl }).verifyAccess(target), { code: "GIT_DESTINATION_FORBIDDEN" });
  }
  await assert.rejects(new GitHubAdapter().verifyAccess({ ...target, credential: { mode: "github_app", token } }), { code: "UNSUPPORTED_AUTH_MODE" });
});
