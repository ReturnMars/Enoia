import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { ManagedCodegAdapter, validateAgentHome } from "../src/index.ts";
import { collectGitArtifacts, isolatedGit, runWorkspaceTest } from "../src/git-artifacts.ts";

const path = "/usr/bin:/bin";
const snapshot = { runId: "agent-home-run", fence: 1, timeoutSec: 30, role: "developer" as const, agent: "codex",
  taskId: "task", projectId: "project", repoId: "repo", baseCommit: "base", allowedPathsHint: [], promptBundle: "test" };
const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

async function scratch(context: TestContext) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "orbyt-agent-home-")));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("agentHome rejects the real and effective host home, their ancestors, and symlink aliases", async context => {
  const directory = await scratch(context);
  const host = userInfo().homedir;
  const alias = join(directory, "home-alias");
  await symlink(host, alias);
  for (const home of [homedir(), host, dirname(host), "/", alias]) {
    assert.throws(() => validateAgentHome(home), /host home or its ancestor/);
  }
});

test("agentHome rejects host sensitive directories and their descendants through symlinks", async context => {
  const directory = await scratch(context);
  const host = join(directory, "host");
  const dedicated = join(host, ".local", "share", "orbyt", "agent-home");
  const external = join(directory, "external-aws");
  const alias = join(directory, "alias");
  await mkdir(dedicated, { recursive: true });
  await mkdir(join(external, "nested"), { recursive: true });
  await symlink(external, join(host, ".aws"));
  for (const name of [".ssh", ".gnupg", ".config"]) await mkdir(join(host, name, "nested"), { recursive: true });
  await symlink(join(host, ".config", "nested"), alias);
  const linkedDedicated = join(host, ".config", "linked-dedicated");
  await symlink(dedicated, linkedDedicated);
  const previousHome = process.env.HOME;
  try {
    process.env.HOME = host;
    for (const name of [".ssh", ".aws", ".gnupg", ".config"]) {
      const sensitive = join(host, name);
      for (const candidate of [sensitive, join(sensitive, "nested")]) {
        assert.throws(() => validateAgentHome(candidate), /host sensitive directory/);
      }
    }
    for (const candidate of [alias, external, join(external, "nested"), linkedDedicated]) {
      assert.throws(() => validateAgentHome(candidate), /host sensitive directory/);
    }
    assert.equal(validateAgentHome(dedicated), dedicated);
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  }
});

test("agentHome does not treat an empty or relative HOME as the working directory", async context => {
  const directory = await scratch(context);
  const module = new URL("../src/git-artifacts.ts", import.meta.url);
  execFileSync(process.execPath, ["--input-type=module", "--eval", `
    import assert from "node:assert/strict";
    import { homedir } from "node:os";
    import { validateAgentHome } from ${JSON.stringify(module.href)};
    for (const value of ["", "."]) {
      process.env.HOME = value;
      assert.equal(homedir(), value);
      assert.equal(validateAgentHome(process.cwd()), process.cwd());
    }
  `], { cwd: directory, env: { PATH: path }, timeout: 3000 });
});

test("agentHome requires an existing absolute directory and canonicalizes a valid symlink", async context => {
  const directory = await scratch(context);
  const alias = join(directory, "alias");
  const home = join(directory, "dedicated home");
  await mkdir(home);
  await symlink(home, alias);
  const file = join(directory, "file");
  await writeFile(file, "fixture");
  for (const invalid of ["", "relative", file, join(directory, "missing")]) {
    assert.throws(() => validateAgentHome(invalid), /agentHome/);
  }
  assert.equal(validateAgentHome(alias), home);
});

test("agentHome rejects existing and missing runtime state paths that overlap in either direction", async context => {
  const directory = await scratch(context);
  const state = join(directory, "state");
  const home = join(state, "home");
  const alias = join(directory, "alias");
  await mkdir(home, { recursive: true });
  await symlink(state, alias);
  for (const protectedPath of [state, home, join(alias, "home", "missing", "ledger")]) {
    assert.throws(() => validateAgentHome(home, [protectedPath]), /overlap/);
  }
  const sibling = join(directory, "state-agent");
  await mkdir(sibling);
  assert.equal(validateAgentHome(sibling, [state, join(state, "missing-ledger")]), sibling);
});

test("agentHome rejects credential entries, including dangling links and a symlinked .config", async context => {
  const directory = await scratch(context);
  await mkdir(join(directory, ".config"));
  for (const path of [".ssh", ".gitconfig", ".git-credentials", ".netrc", ".aws", ".gnupg", ".config/gh", ".config/git"]) {
    const entry = join(directory, path);
    await symlink(join(directory, "absent-target"), entry);
    assert.throws(() => validateAgentHome(directory), /prohibited credential/);
    await rm(entry);
    await mkdir(entry);
    assert.throws(() => validateAgentHome(directory), /prohibited credential/);
    await rm(entry, { recursive: true });
  }
  await rm(join(directory, ".config"), { recursive: true });
  await symlink(join(directory, "absent-target"), join(directory, ".config"));
  assert.throws(() => validateAgentHome(directory), /prohibited credential/);
});

test("managed Codeg validates agentHome at startup and again before claiming a Run", async context => {
  const directory = await scratch(context);
  const stateDirectory = join(directory, "state");
  const options = { binary: join(directory, "unused"), ledgerDirectory: join(stateDirectory, "ledger"), stateDirectory,
    groupBoundAgent: "codex", agentPath: path };
  const overlapping = join(stateDirectory, "home");
  await mkdir(overlapping, { recursive: true });
  assert.throws(() => new ManagedCodegAdapter({ ...options, agentHome: overlapping }), /overlap/);
  const home = join(directory, "home");
  await mkdir(home);
  const adapter = new ManagedCodegAdapter({ ...options, agentHome: home });
  await mkdir(join(home, ".ssh"));
  await assert.rejects(adapter.start(snapshot, directory), /prohibited credential/);
  assert.deepEqual(await readdir(stateDirectory), ["home"]);
});

test("CLI fails closed for an empty agentHome override, without printing settings", async context => {
  const directory = await scratch(context);
  const config = join(directory, "settings.json");
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  await writeFile(config, JSON.stringify({ controlPlaneWsUrl: "wss://127.0.0.1:1", stateDirectory: join(directory, "state"),
    agent: "codex", agentPath: path, agentHome: directory, codegBinary: join(directory, "unused"), maxConcurrency: 1, repositories: {} }));
  assert.throws(() => execFileSync(process.execPath, [cli, config], { env: { PATH: path, ORBYT_RUNTIME_NODE_TOKEN: "fixture-only",
    ORBYT_RUNTIME_AGENT_HOME: "" }, stdio: ["ignore", "pipe", "pipe"], timeout: 3000, encoding: "utf8" }), {
    status: 1, stdout: "", stderr: /^Runtime daemon startup failed\.[^\n]*agentHome[^\n]*\n$/,
  });
});

test("managed Codeg shares only the configured HOME and redacts it while Runs keep independent session directories", async context => {
  const directory = await scratch(context);
  const ledgerDirectory = join(directory, "ledger");
  const home = join(directory, "dedicated home");
  const alias = join(directory, "alias");
  await mkdir(home);
  await symlink(home, alias);
  const binary = join(directory, "codeg-server");
  const fixture = fileURLToPath(new URL("./fixtures/codeg-server.mjs", import.meta.url));
  await writeFile(binary, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture)} ignored observe-env\n`, { mode: 0o700 });
  const options = { binary, ledgerDirectory, groupBoundAgent: "codex", agentPath: path,
    passEnvironment: ["HOME", "CODEG_HOME", "CODEX_HOME", "GITHUB_TOKEN", "SSH_AUTH_SOCK", "ORBYT_RUNTIME_NODE_TOKEN", "GIT_CONFIG_GLOBAL"] };
  const second = { ...snapshot, runId: "second", role: "qa" as const };
  const legacy = { ...snapshot, runId: "legacy", role: "reviewer" as const };
  try {
    process.env.CODEG_HOME = join(directory, "inherited-codeg");
    process.env.CODEX_HOME = join(directory, "inherited-codex");
    process.env.GITHUB_TOKEN = "fixture-only";
    const adapter = new ManagedCodegAdapter({ ...options, agentHome: alias });
    const fallback = new ManagedCodegAdapter(options);
    try {
      const runs = await Promise.all([adapter.start(snapshot, directory), adapter.start(second, directory), fallback.start(legacy, directory)]);
      assert.deepEqual(runs.map(run => run.status), ["running", "running", "running"]);
      const sessions = (await readdir(ledgerDirectory)).filter(name => name.startsWith("session-"));
      assert.equal(sessions.length, 3);
      const permissions = [];
      let shared = 0;
      for (const name of sessions) {
        const session = join(ledgerDirectory, name);
        const env = JSON.parse(await readFile(join(session, "environment.json"), "utf8"));
        permissions.push(JSON.parse(await readFile(join(session, "permissions.json"), "utf8")));
        if (env.HOME === home) shared++;
        else assert.equal(env.HOME, join(session, "home"));
        assert.deepEqual(env, { HOME: env.HOME, CODEG_DATA_DIR: session, TMPDIR: session, PATH: path, XDG_DATA_HOME: join(session, "xdg-data"),
          XDG_STATE_HOME: join(session, "xdg-state"), XDG_CACHE_HOME: join(session, "xdg-cache"), inherited: [] });
        for (const key of ["XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) assert.ok((await stat(env[key])).isDirectory());
      }
      assert.equal(shared, 2);
      assert.deepEqual(permissions.sort(), ["allow", "reads", "reads"]);
      const batch = await adapter.readEvents(snapshot);
      assert.equal(batch.events[0]?.data.text, "prefix[REDACTED][PATH]");
      assert.deepEqual(batch.events[1]?.data.entries, [{ content: "prefix[REDACTED][PATH]" }]);
      assert.deepEqual(adapter.artifactEnvironment, { path, env: {} });
    } finally {
      await Promise.all([adapter.cancel(snapshot), adapter.cancel(second), fallback.cancel(legacy)]);
    }
  } finally {
    delete process.env.CODEG_HOME;
    delete process.env.CODEX_HOME;
    delete process.env.GITHUB_TOKEN;
  }
});

test("Git artifacts and workspace tests never inherit the Agent HOME or credential configuration", async context => {
  const directory = await scratch(context);
  const home = join(directory, "agent home");
  const root = join(directory, "worktree");
  const bin = join(directory, "bin");
  await Promise.all([home, root, bin].map(path => mkdir(path)));
  const git = isolatedGit(root, path);
  await git(["init", "--template=", "-b", "main"]);
  await git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "base"]);
  const baseCommit = (await git(["rev-parse", "HEAD"])).stdout.trim();
  const leakedText = `prefix${home}/agent`;
  await writeFile(join(root, "test.txt"), leakedText);
  await writeFile(join(bin, "git"), `#!/bin/sh\ntest -z "\${HOME+x}\${GITHUB_TOKEN+x}\${SSH_AUTH_SOCK+x}" &&
test "$GIT_CONFIG_GLOBAL" = /dev/null && test "$GIT_ALLOW_PROTOCOL" = '' || exit 91
case " $* " in *' -c credential.helper= '*) ;; *) exit 92;; esac\nexec /usr/bin/git "$@"\n`, { mode: 0o700 });
  const workspace = { root, directory, branchName: "main", redactPaths: [home] };
  for (const [role, permissionMode] of [["qa", "reads"], ["qa", "allow"], ["qa", undefined],
    ["reviewer", "allow"], ["developer", "deny"], ["developer", "reads"]] as const) {
    const readOnly = await collectGitArtifacts(workspace, { ...snapshot, baseCommit, role, permissionMode }, "succeeded", `${bin}:${path}`);
    assert.equal(readOnly.hasCommits, false, `${role}/${permissionMode}`);
    assert.equal(readOnly.headCommit, baseCommit);
    assert.equal(readOnly.bundle, undefined);
  }
  const artifacts = await collectGitArtifacts(workspace, { ...snapshot, baseCommit }, "succeeded", `${bin}:${path}`);
  assert.equal(artifacts.diffSummary.totalFiles, 1);
  assert.match(artifacts.diffSummary.patchSummary, /prefix\[REDACTED\]/);
  assert.ok(!artifacts.diffSummary.patchSummary.includes(home));
  const result = await runWorkspaceTest(workspace, `test "$HOME" != ${quote(home)} && test -d "$HOME" &&
test -z "\${GITHUB_TOKEN+x}\${SSH_AUTH_SOCK+x}\${XDG_CONFIG_HOME+x}" && test "$GIT_CONFIG_GLOBAL" = /dev/null &&
test "$GIT_CONFIG_KEY_1" = credential.helper && test "\${GIT_CONFIG_VALUE_1-unset}" = '' && printf '%s' ${quote(leakedText)}`,
  path, { HOME: home, GIT_CONFIG_GLOBAL: "/fixture/gitconfig", GITHUB_TOKEN: "fixture-only", SSH_AUTH_SOCK: "/fixture/socket",
    XDG_CONFIG_HOME: home }, 5);
  assert.equal(result.passed, true);
  assert.equal(result.outputSummary, "prefix[REDACTED][PATH]");
});
