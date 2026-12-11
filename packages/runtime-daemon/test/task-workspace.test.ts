import { ManagedCodegAdapter } from "../src/codeg-adapter.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readdir,
  readFile,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
  stat,
  rename,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import type { AttemptStart, NonRepoWorkspace } from "@enoia/protocol";
import {
  materializeTaskReply,
  createTaskWorkspace,
  readTaskOutput,
  uploadTaskOutputs,
  removeTaskWorkspace,
} from "../src/task-workspace.ts";
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const output = {
  portKey: "prd",
  artifactKind: "prd",
  schemaId: "prd",
  schemaVersion: 1,
  required: true,
  maxBytes: 32,
  filename: "result.md",
};
const ws: NonRepoWorkspace = {
  mode: "non_repo_task",
  inputFiles: [
    {
      portKey: "input",
      artifactRevisionId: "input1",
      filename: "input.md",
      contentText: "资料",
      sha256: hash("资料"),
    },
  ],
  expectedOutputs: [output],
};
const start: AttemptStart = {
  attemptId: "attempt",
  fence: 1,
  workspaceId: "w",
  projectId: "p",
  taskId: "t",
  roleRevisionId: "r",
  nodeKey: "produce",
  roleKey: "pm",
  agent: "fixture",
  permissionMode: "allow",
  timeoutSec: 10,
  artifactUploadPath: "/api/runtime/v2/attempts/attempt/artifacts",
  workspace: ws,
  manifestId: "manifest",
  manifestDigest: hash("manifest"),
  promptBundle: [],
};
test("exclusive private task and output receipt verified over original UTF-8 bytes", async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "b3-workspace-")));
  const root = await createTaskWorkspace(parent, start);
  try {
    assert.equal((await stat(root)).mode & 0o777, 0o700);
    assert.equal(
      (await stat(join(root, "inputs", "input.md"))).mode & 0o777,
      0o444,
    );
    await assert.rejects(createTaskWorkspace(parent, start), {
      code: "EEXIST",
    });
    await writeFile(join(root, "outputs", "result.md"), "新版本");
    const upload =
      (sha256: string) =>
      async (body: { contentText: string; sha256: string }) => {
        assert.equal(body.sha256, hash("新版本"));
        return {
          portKey: "prd",
          sha256,
          bytes: 9,
          artifactId: "art",
          artifactRevisionId: "rev",
          revisionNo: 1,
        };
      };
    await assert.rejects(
      uploadTaskOutputs(root, start, upload(hash("bad"))),
      /receipt/,
    );
    assert.equal(
      (await uploadTaskOutputs(root, start, upload(hash("新版本"))))[0]?.bytes,
      9,
    );
    assert.deepEqual(
      await uploadTaskOutputs(
        root,
        {
          ...start,
          permissionMode: "reads",
          workspace: { ...ws, expectedOutputs: [] },
        },
        async () => assert.fail(),
      ),
      [],
    );
  } finally {
    await removeTaskWorkspace(root);
    await rm(parent, { recursive: true });
  }
});
test("rejects traversal, symlink leaf and symlink output directory", async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "b3-links-")));
  const root = await createTaskWorkspace(parent, start);
  try {
    await assert.rejects(
      readTaskOutput(root, { ...output, filename: "../manifest.json" }),
    );
    await symlink(
      join(root, "inputs", "input.md"),
      join(root, "outputs", output.filename),
    );
    await assert.rejects(readTaskOutput(root, output));
    await rename(join(root, "outputs"), join(root, "saved"));
    await symlink(join(root, "saved"), join(root, "outputs"));
    await assert.rejects(readTaskOutput(root, output));
  } finally {
    await removeTaskWorkspace(root);
    await rm(parent, { recursive: true });
  }
});

test("reads-only document production materializes exactly the declared UTF-8 artifacts", async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "b3-replies-")));
  const job = { ...start, permissionMode: "reads" as const };
  const root = await createTaskWorkspace(parent, job);
  const fence = (v: unknown) =>
    "```enoia-artifact-json\n" + JSON.stringify({ artifacts: v }) + "\n```";
  try {
    for (const reply of [
      "missing",
      fence({}),
      fence({ prd: "a", extra: "b" }),
      fence({ prd: "文".repeat(12) }),
      fence({ prd: "x" }) + "\n" + fence({ prd: "y" }),
      "```enoia-artifact-json\n{\n```",
    ])
      await assert.rejects(materializeTaskReply(root, ws, reply));
    await assert.rejects(materializeTaskReply(root, ws, fence({prd:"sk-abcdefghij"})), /ARTIFACT_SECRET_DETECTED/);
    await materializeTaskReply(root, ws, fence({ prd: "/api/orders" }));
    assert.equal(
      (await stat(join(root, "outputs", output.filename))).mode & 0o777,
      0o600,
    );
    assert.equal((await readTaskOutput(root, output))?.sha256, hash("/api/orders"));
    await assert.rejects(
      materializeTaskReply(root, ws, fence({ prd: "更改" })),
    );
    const adapter = new ManagedCodegAdapter({
      binary: join(root, "unused"),
      ledgerDirectory: parent,
      groupBoundAgent: start.agent,
    });
    assert.throws(
      () =>
        adapter.startTask(
          { ...start, grantedCapabilities: ["doc_read", "doc_write_draft"] },
          root,
        ),
      /CAPABILITY_DENIED/,
    );
    assert.throws(
      () => adapter.startTask({ ...job, agent: "other" }, root),
      /binding/,
    );
  } finally {
    await removeTaskWorkspace(root);
    await rm(parent, { recursive: true });
  }
});

test("produce_prd sends reads in cli_run_start", async () => {
  const parent = await realpath(
    await mkdtemp(join(tmpdir(), "b3-codeg-policy-")),
  );
  const job: AttemptStart = {
    ...start,
    nodeKey: "produce_prd",
    permissionMode: "reads",
    grantedCapabilities: ["doc_read", "doc_write_draft"],
  };
  const root = await createTaskWorkspace(parent, job),
    ledgerDirectory = join(parent, "ledger"),
    binary = join(parent, "fixture");
  const fixture = fileURLToPath(
    new URL("./fixtures/codeg-server.mjs", import.meta.url),
  );
  await writeFile(
    binary,
    `#!/bin/sh\nexec "${process.execPath}" "${fixture}" unused observe-env\n`,
    { mode: 0o700 },
  );
  const adapter = new ManagedCodegAdapter({
    binary,
    ledgerDirectory,
    groupBoundAgent: job.agent,
  });
  try {
    assert.equal((await adapter.startTask(job, root)).status, "running");
    const session = (await readdir(ledgerDirectory)).find((s) =>
      s.startsWith("session-"),
    )!;
    assert.equal(
      JSON.parse(
        await readFile(
          join(ledgerDirectory, session, "permissions.json"),
          "utf8",
        ),
      ),
      "reads",
    );
  } finally {
    await adapter.cancel({ runId: job.attemptId, fence: job.fence });
    await removeTaskWorkspace(root);
    await rm(parent, { recursive: true });
  }
});
