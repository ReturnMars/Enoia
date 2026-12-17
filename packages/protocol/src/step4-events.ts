import { z } from "zod";

const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i);
const uint = z.int().nonnegative();
const credential = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)|\b(?:gh[pousr]_[\w-]+|github_pat_[\w-]+|orb_rt_[\w-]+\.[\w-]+|sk-[\w-]{8,}|eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+|(?:bearer|basic)[ \t]+[\w.+/=~-]+)|"(?:[\w.-]*(?:token|api[_-]?key|password|secret|private[_-]?key)|authorization)"\s*:\s*"(?:[^"\\]|\\.)+"|\b(?:[\w.-]*(?:token|api[_-]?key|password|secret)|authorization)[ \t]*[:=][ \t]*(?:(?:bearer|basic)[ \t]+)?(?:"[^"]*"|'[^']*'|[^\s,;]+)|\bhttps?:\/\/[^\s/@]+@/gi;
const absolutePath = /(?:\bfile:\/\/[^\s"'<>]+|\\\\[^\s"'<>]+|\b[a-z]:[\\/][^\s"'<>]*|(?<![\w./:\\-])\/+[^\s"'<>/][^\s"'<>]*)/gi;
const sensitiveKey = /^(?:.*(?:api[_-]?key|token|password|secret|private[_-]?key|authorization))$/i;

// Artifact text preserves ordinary URLs and paths; only credential patterns are forbidden.
const artifactCredential = new RegExp(credential.source, "i");
export function containsArtifactCredential(text: string) { return artifactCredential.test(text); }

export function redactRunEventText(text: string, knownSecrets: readonly string[] = []): string {
  for (const secret of [...knownSecrets].sort((left, right) => right.length - left.length)) {
    if (secret) text = text.replaceAll(secret, "[REDACTED]");
  }
  return text.replace(credential, "[REDACTED]").replace(absolutePath, "[PATH]");
}

export function isSafeRunEventData(value: unknown): boolean {
  if (typeof value === "string") return redactRunEventText(value) === value;
  if (Array.isArray(value)) return value.every(isSafeRunEventData);
  return !value || typeof value !== "object" || Object.entries(value).every(([key, item]) =>
    !sensitiveKey.test(key) && redactRunEventText(key) === key && isSafeRunEventData(item));
}

const safeText = z.string().refine(text => redactRunEventText(text) === text, "Unsafe event text");
const nonempty = safeText.refine(text => text.trim().length > 0);
const relativePath = nonempty.refine(path => !/^[a-z]:|[\\\p{Cc}]/iu.test(path) &&
  path.split("/").every(part => part && part !== "." && part !== ".."), "Expected a repository-relative path");

export const diffDataSchema = z.strictObject({
  baseCommit: sha,
  headCommit: sha.optional(),
  branchName: nonempty.max(255).optional(),
  files: z.array(z.strictObject({ path: relativePath, status: nonempty.max(32), additions: uint, deletions: uint })),
  totalFiles: uint,
  totalAdditions: uint,
  totalDeletions: uint,
  patchSummary: safeText,
  patchTruncated: z.boolean().optional(),
  filesTruncated: z.boolean().optional(),
});
export const testResultDataSchema = z.strictObject({
  command: nonempty,
  exitCode: z.int().nullable(),
  passed: z.boolean(),
  durationMs: uint.optional(),
  outputSummary: safeText,
  outputTruncated: z.boolean().optional(),
});
export const usageDataSchema = z.strictObject({
  available: z.boolean(), reason: safeText.optional(),
  inputTokens: uint.optional(), outputTokens: uint.optional(),
  cacheReadTokens: uint.optional(), cacheWriteTokens: uint.optional(),
  contextUsed: uint.optional(), contextSize: uint.optional(),
});
export const terminalDeliveryFields = {
  branchName: nonempty.max(255).optional(), headCommit: sha.optional(), hasCommits: z.boolean().optional(),
  bundleSha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(), bundleBytes: uint.optional(),
  diffSummary: diffDataSchema.optional(), testSummary: testResultDataSchema.optional(), usage: usageDataSchema.optional(),
  errorCode: nonempty.max(128).optional(), errorMessage: safeText.optional(),
  acpSessionId: nonempty.max(255).refine(value => !/[\p{Cc}\s]/u.test(value)).optional(),
  finalOutput: safeText.refine(value => Buffer.byteLength(value) <= 48 * 1024 && !value.includes("\0")).optional(),
};

export type DiffData = z.infer<typeof diffDataSchema>;
export type TestResultData = z.infer<typeof testResultDataSchema>;
export type UsageData = z.infer<typeof usageDataSchema>;
export type TerminalDelivery = z.infer<z.ZodObject<typeof terminalDeliveryFields>>;

function bytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value));
}

function jsonValue(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

function boundedText(input: string, limit: number, secrets: readonly string[]) {
  const safe = redactRunEventText(input, secrets);
  if (bytes(safe) <= limit) return { text: safe, truncated: false };
  const points = Array.from(safe);
  let low = 0;
  let high = points.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (bytes(points.slice(0, middle).join("")) <= limit) low = middle;
    else high = middle - 1;
  }
  return { text: points.slice(0, low).join(""), truncated: true };
}

export function limitFinalOutput(input: string, secrets: readonly string[] = []) {
  return boundedText(input.replaceAll("\0", ""), 48 * 1024, secrets).text;
}

export function limitDiffData(input: DiffData, secrets: readonly string[] = []): DiffData {
  const patch = boundedText(input.patchSummary, 48 * 1024, secrets);
  const files: DiffData["files"] = [];
  let remaining = 72 * 1024;
  for (const file of input.files) {
    if (redactRunEventText(file.path, secrets) !== file.path || !relativePath.safeParse(file.path).success) continue;
    const safe = { ...file, status: redactRunEventText(file.status, secrets) };
    remaining -= bytes(safe) + 1;
    if (remaining < 0) break;
    files.push(safe);
  }
  return diffDataSchema.parse(jsonValue({ ...input, branchName: input.branchName && redactRunEventText(input.branchName, secrets),
    files, patchSummary: patch.text, patchTruncated: input.patchTruncated || patch.truncated,
    filesTruncated: input.filesTruncated || files.length < input.files.length }));
}

export function limitTestResultData(input: TestResultData, secrets: readonly string[] = []): TestResultData {
  const command = boundedText(input.command, 4 * 1024, secrets);
  const output = boundedText(input.outputSummary, 48 * 1024, secrets);
  return testResultDataSchema.parse(jsonValue({ ...input, command: command.text, outputSummary: output.text,
    outputTruncated: input.outputTruncated || output.truncated || command.truncated }));
}

export function limitUsageData(input: UsageData, secrets: readonly string[] = []): UsageData {
  return usageDataSchema.parse(jsonValue({ ...input, reason: input.reason === undefined ? undefined : boundedText(input.reason, 4096, secrets).text }));
}

export function limitTerminalDelivery(input: TerminalDelivery, secrets: readonly string[] = []): TerminalDelivery {
  return z.strictObject(terminalDeliveryFields).parse(jsonValue({ ...input,
    branchName: input.branchName && redactRunEventText(input.branchName, secrets),
    errorCode: input.errorCode && redactRunEventText(input.errorCode, secrets),
    errorMessage: input.errorMessage === undefined ? undefined : boundedText(input.errorMessage, 4096, secrets).text,
    acpSessionId: input.acpSessionId && redactRunEventText(input.acpSessionId, secrets) === input.acpSessionId ? input.acpSessionId : undefined,
    finalOutput: input.finalOutput === undefined ? undefined : limitFinalOutput(input.finalOutput, secrets),
    diffSummary: input.diffSummary && limitDiffData(input.diffSummary, secrets),
    testSummary: input.testSummary && limitTestResultData(input.testSummary, secrets),
    usage: input.usage && limitUsageData(input.usage, secrets),
  }));
}

export function limitRunLog(text: string, secrets: readonly string[] = []) {
  return boundedText(text, 240 * 1024, secrets);
}
