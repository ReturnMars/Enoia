import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import {
  containsArtifactCredential,
  artifactReplySchema,
  artifactReceiptSchema,
  type AttemptStart,
  type AttemptTerminal,
  type NonRepoWorkspace,
} from "@orbyt/protocol";
import { hasCode } from "./run-ledger.ts";
const digest = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
export function taskDirectory(
  parent: string,
  attemptId: string,
  fence: number,
) {
  if (!isAbsolute(parent) || resolve(parent) !== parent)
    throw Error("Non-canonical task root");
  return join(parent, digest(JSON.stringify([attemptId, fence])) + ".task");
}
async function checkedDirectory(path: string) {
  if ((await realpath(path)) !== path || !(await lstat(path)).isDirectory())
    throw Error("Unsafe task directory");
}
const leaf = (dir: string, name: string) => {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$/.test(name))
    throw Error("Invalid task filename");
  return join(dir, name);
};
export async function createTaskWorkspace(parent: string, start: AttemptStart) {
  const ws = start.workspace;
  if (ws.mode !== "non_repo_task") throw Error("Unsupported workspace mode");
  const root = taskDirectory(parent, start.attemptId, start.fence);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await checkedDirectory(parent);
  await mkdir(root, { mode: 0o700 });
  const inputs = join(root, "inputs");
  await mkdir(inputs, { mode: 0o700 });
  for (const input of ws.inputFiles) {
    if (digest(input.contentText) !== input.sha256)
      throw Error("Input digest mismatch");
    await writeFile(leaf(inputs, input.filename), input.contentText, {
      mode: 0o444,
      flag: "wx",
    });
  }
  await chmod(inputs, 0o555);
  await writeFile(
    join(root, "manifest.json"),
    JSON.stringify({
      attemptId: start.attemptId,
      fence: start.fence,
      manifestId: start.manifestId,
      manifestDigest: start.manifestDigest,
      permissionMode: start.permissionMode,
      inputFiles: ws.inputFiles.map(({ contentText, ...rest }) => rest),
      expectedOutputs: ws.expectedOutputs,
    }),
    { mode: 0o444, flag: "wx" },
  );
  if (start.permissionMode === "allow")
    await mkdir(join(root, "outputs"), { mode: 0o700 });
  return root;
}
export async function removeTaskWorkspace(root: string) {
  await checkedDirectory(root);
  await checkedDirectory(join(root, "inputs"));
  await chmod(join(root, "inputs"), 0o700);
  await rm(root, { recursive: true });
}
export async function readTaskOutput(
  root: string,
  p: NonRepoWorkspace["expectedOutputs"][number],
) {
  await checkedDirectory(root);
  const dir = join(root, "outputs");
  await checkedDirectory(dir);
  const file = await open(
    leaf(dir, p.filename),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((e) => {
    if (!p.required && hasCode(e, "ENOENT")) return null;
    throw e;
  });
  if (!file) return null;
  try {
    const st = await file.stat();
    if (!st.isFile() || st.nlink !== 1 || st.size === 0 || st.size > p.maxBytes)
      throw Error("Invalid output file");
    const data = Buffer.alloc(st.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(
        data,
        offset,
        data.length - offset,
        null,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== st.size) throw Error("Output size changed");
    const bytes = data.subarray(0, offset),
      contentText = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(bytes);
    if (containsArtifactCredential(contentText)) throw Error("ARTIFACT_SECRET_DETECTED");
    if (!contentText.trim()) throw Error("Empty output");
    return { contentText, sha256: digest(bytes), bytes: offset };
  } finally {
    await file.close();
  }
}
export async function materializeTaskReply(
  root: string,
  ws: NonRepoWorkspace,
  reply: string,
) {
  const match = /^```orbyt-artifact-json\r?\n([^]*?)\r?\n```$/.exec(
    reply.trim(),
  );
  if (!match || /^```/m.test(match[1]!)) throw Error("Invalid artifact fence");
  const { artifacts } = artifactReplySchema.parse(JSON.parse(match[1]!));
  if (
    Object.keys(artifacts).some(
      (k) => !ws.expectedOutputs.some((p) => p.portKey === k),
    )
  )
    throw Error("Undeclared output");
  for (const p of ws.expectedOutputs) {
    const value = artifacts[p.portKey];
    if (value !== undefined && containsArtifactCredential(value)) throw Error("ARTIFACT_SECRET_DETECTED");
    if (value === undefined && !p.required) continue;
    if (
      !value?.trim() ||
      !value.isWellFormed() ||
      value.includes("\0") ||
      Buffer.byteLength(value) > p.maxBytes
    )
      throw Error("Invalid artifact content");
  }
  await checkedDirectory(root);
  const dir = join(root, "outputs");
  await mkdir(dir, { mode: 0o700 });
  for (const p of ws.expectedOutputs) {
    const value = artifacts[p.portKey];
    if (value === undefined) continue;
    const handle = await open(
      leaf(dir, p.filename),
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await handle.writeFile(value, "utf8");
    } finally {
      await handle.close();
    }
  }
}
export async function uploadTaskOutputs(
  root: string,
  start: AttemptStart,
  upload: (body: {
    portKey: string;
    filename: string;
    sha256: string;
    contentText: string;
    mimeType: "text/markdown";
  }) => Promise<unknown>,
) {
  const result: AttemptTerminal["uploadedArtifacts"] = [];

  if (start.workspace.mode !== "non_repo_task")
    throw Error("Unsupported workspace mode");
  for (const p of start.workspace.expectedOutputs) {
    const file = await readTaskOutput(root, p);
    if (!file) continue;
    const r = artifactReceiptSchema.parse(
      await upload({
        portKey: p.portKey,
        filename: p.filename,
        contentText: file.contentText,
        sha256: file.sha256,
        mimeType: "text/markdown",
      }),
    );
    if (
      r.portKey !== p.portKey ||
      r.bytes !== file.bytes ||
      r.sha256 !== file.sha256
    )
      throw Error("Invalid upload receipt");
    result.push({
      portKey: r.portKey,
      artifactRevisionId: r.artifactRevisionId,
      sha256: r.sha256,
      bytes: r.bytes,
    });
  }
  return result;
}
