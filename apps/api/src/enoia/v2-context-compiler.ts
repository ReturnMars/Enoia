import { and, eq, isNull, max } from "drizzle-orm";
import { z } from "zod";
import {
  canonicalizeJson,
  sha256Hex,
  V2_DATA_BOUNDARIES,
  workflowIdSchema as id,
  type DataBoundary,
} from "@enoia/workflow-engine";
import { taskTable as tasks } from "../database/schema";
import { chatSessionsTable as sessions } from "../database/enoia-schema";
import {
  artifactRevisionsTable as revisions,
  artifactsTable as artifacts,
  contextManifestsTable as manifests,
  contextReadsTable as reads,
  libraryDocumentsTable as docs,
  libraryPublicationsTable as pubs,
  nodeAttemptsTable as attempts,
  roleRevisionsTable as versions,
  rolesTable as roles,
} from "../database/enoia-v2-schema";
import type { EnoiaTransaction as Tx } from "./guards";
import { authorized, bad, decode } from "./v2-command-common";
import { activeProfile } from "./v2-backend-directory";
import { metadata, text } from "./v2-b1-schemas";

const boundary = z.enum(V2_DATA_BOUNDARIES),
  hash = z.string().regex(/^[a-f0-9]{64}$/);
const declaration = z.strictObject({
  dataBoundary: boundary.optional(),
  allowedBoundaries: z.array(boundary).optional(),
});
const entry = declaration.extend({ key: id, text });
const ref = declaration.extend({
  artifactRevisionId: id,
  sha256: hash.optional(),
  priority: z.int().optional(),
});
const untrusted = entry.extend({ required: z.boolean().optional() });
const target = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("attempt"), attemptId: id }),
  z.strictObject({
    kind: z.literal("session_turn"),
    sessionId: id,
    turnNo: z.int().positive(),
  }),
]);
const budget = z.strictObject({
  maxTotalTokens: z.int().positive(),
  reservedOutputTokens: z.int().nonnegative().optional(),
});
const contract = z.strictObject({
  workspaceId: id,
  projectId: id.optional(),
  actorUserId: id,
  roleRevisionId: id,
  backendProfileId: id,
  target,
  dataDestination: boundary,
  tokenBudget: budget,
  systemContract: z.array(entry).max(256),
  requiredStandards: z.array(ref).max(256),
  requiredKnowledge: z.array(ref).max(256),
  requiredInputs: z.array(ref).max(256).optional(),
  optionalKnowledge: z.array(ref).max(256),
  untrustedInputs: z.array(untrusted).max(256),
});
export type CompileContextInput = z.input<typeof contract>;
export type ContextEntryInput = z.input<typeof entry>;
export type RevisionRefInput = z.input<typeof ref>;
export type UntrustedEntryInput = z.input<typeof untrusted>;
type Layer =
  | "system_contract"
  | "published_standard"
  | "verified_knowledge_data"
  | "untrusted_task_and_tool_output";
type Segment = {
  layer: Layer;
  key: string;
  text: string;
  required: boolean;
  artifactRevisionId?: string;
  priority?: number;
  truncated?: true;
};
export function assertBoundary(
  input: z.infer<typeof declaration>,
  dest: DataBoundary,
) {
  if (
    (input.allowedBoundaries && !input.allowedBoundaries.includes(dest)) ||
    (input.dataBoundary && input.dataBoundary !== dest && dest !== "local_only")
  )
    throw bad(403, "DATA_BOUNDARY_DENIED");
}
/** Conservative UTF-8 byte upper bound, independent of the selected model's tokenizer. */
export function fitContextBudget(
  entries: Segment[],
  tokenBudget: z.infer<typeof budget>,
) {
  const available =
    tokenBudget.maxTotalTokens - (tokenBudget.reservedOutputTokens ?? 0);
  const cost = (s: Segment) => Buffer.byteLength(s.text);
  if (entries.reduce((n, s) => n + (s.required ? cost(s) : 0), 0) > available)
    throw bad(409, "CONTEXT_REQUIRED_BUDGET_EXCEEDED");
  let used = entries.reduce((n, s) => n + cost(s), 0);
  const dropped = new Set<Segment>();
  for (const s of entries
    .filter((v) => !v.required && v.artifactRevisionId)
    .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))) {
    if (used <= available) break;
    dropped.add(s);
    used -= cost(s);
  }
  const retained = entries
    .filter((v) => !dropped.has(v))
    .map((v) => ({ ...v }));
  for (const s of [...retained].reverse()) {
    if (used <= available) break;
    if (s.required || s.artifactRevisionId) continue;
    const size = cost(s),
      limit = Math.max(0, size - (used - available));
    let bytes = 0,
      excerpt = "";
    for (const cp of s.text) {
      const n = Buffer.byteLength(cp);
      if (bytes + n > limit) break;
      excerpt += cp;
      bytes += n;
    }
    s.text = excerpt;
    s.truncated = true;
    used -= size - bytes;
  }
  return { segments: retained, usedTokens: used };
}
async function checkTarget(
  tx: Tx,
  p: Pick<
    CompileContextInput,
    | "workspaceId"
    | "projectId"
    | "actorUserId"
    | "target"
    | "backendProfileId"
    | "roleRevisionId"
    | "dataDestination"
  >,
) {
  await authorized(
    tx,
    p.actorUserId,
    p.workspaceId,
    p.projectId,
    null,
    { project: ["read"] },
    "share",
  );
  const backend = await activeProfile(
    tx,
    p.workspaceId,
    p.backendProfileId,
    p.actorUserId,
  );
  if (backend.dataBoundary !== p.dataDestination)
    throw bad(403, "DATA_BOUNDARY_DENIED");
  const [role] = await tx
    .select({ id: roles.id })
    .from(versions)
    .innerJoin(roles, eq(roles.id, versions.roleId))
    .where(
      and(
        eq(versions.id, p.roleRevisionId),
        eq(roles.workspaceId, p.workspaceId),
        isNull(roles.revokedAt),
      ),
    )
    .for("share", { of: roles });
  if (!role) throw bad(403, "ROLE_REVISION_DENIED");
  if (p.target.kind === "attempt") {
    const [a] = await tx
      .select({
        project: attempts.projectId,
        initiator: attempts.initiatedBy,
        role: attempts.roleRevisionId,
        backend: attempts.backendProfileId,
        boundary: attempts.dataBoundary,
      })
      .from(attempts)
      .where(
        and(
          eq(attempts.id, p.target.attemptId),
          eq(attempts.workspaceId, p.workspaceId),
        ),
      )
      .for("share");
    if (
      !a ||
      a.project !== p.projectId ||
      a.initiator !== p.actorUserId ||
      a.role !== p.roleRevisionId ||
      a.backend !== p.backendProfileId ||
      a.boundary !== p.dataDestination
    )
      throw bad(403, "CONTEXT_TARGET_DENIED");
  } else {
    const [session] = await tx
      .select({
        project: sessions.projectId,
        owner: sessions.createdBy,
        taskId: sessions.taskId,
        scope: sessions.scopeKind,
      })
      .from(sessions)
      .where(
        and(
          eq(sessions.sessionId, p.target.sessionId),
          eq(sessions.workspaceId, p.workspaceId),
        ),
      )
      .for("share");
    if (
      !session ||
      session.owner !== p.actorUserId ||
      session.project !== (p.projectId ?? null)
    )
      throw bad(403, "CONTEXT_TARGET_DENIED");
    if (session.scope === "task") {
      const [task] =
        session.taskId && p.projectId
          ? await tx
              .select({ id: tasks.id })
              .from(tasks)
              .where(
                and(
                  eq(tasks.id, session.taskId),
                  eq(tasks.projectId, p.projectId),
                ),
              )
              .for("share")
          : [];
      if (!task) throw bad(403, "CONTEXT_TARGET_DENIED");
    }
  }
}
export async function loadSource(
  tx: Tx,
  p: Pick<CompileContextInput, "workspaceId" | "projectId" | "dataDestination">,
  r: RevisionRefInput,
  layer: Layer,
  lazy = false,
  preview = false,
) {
  assertBoundary(r, p.dataDestination);
  const [row] = await tx
    .select({ revision: revisions, project: artifacts.projectId })
    .from(revisions)
    .innerJoin(artifacts, eq(artifacts.id, revisions.artifactId))
    .where(
      and(
        eq(revisions.workspaceId, p.workspaceId),
        eq(revisions.id, r.artifactRevisionId),
      ),
    );
  if (!row || (row.project && row.project !== p.projectId))
    throw bad(403, "CONTEXT_SOURCE_DENIED");
  if (row.revision.producerAttemptId) {
    const [producer] = await tx
      .select({ dataBoundary: attempts.dataBoundary })
      .from(attempts)
      .where(eq(attempts.id, row.revision.producerAttemptId));
    if (!producer) throw bad(409, "CONTEXT_PROVENANCE_MISSING");
    assertBoundary(producer, p.dataDestination);
  }
  const docQuery = tx
    .select()
    .from(docs)
    .where(eq(docs.artifactId, row.revision.artifactId));
  const [doc] = await (preview ? docQuery : docQuery.for("share"));
  if (doc) {
    if (
      doc.lifecycleState === "archived" ||
      doc.lifecycleState === "superseded" ||
      (doc.authority === "git" && doc.mirrorStatus !== "synced")
    )
      throw bad(403, "CONTEXT_SOURCE_DENIED");
    if (
      layer !== "untrusted_task_and_tool_output" &&
      (doc.lifecycleState !== "published" ||
        (!lazy && doc.publishedRevisionId !== row.revision.id))
    )
      throw bad(403, "CONTEXT_SOURCE_UNPUBLISHED");
    const [first] = await tx
      .select({ snapshot: pubs.actorSnapshot })
      .from(pubs)
      .where(and(eq(pubs.documentId, doc.id), eq(pubs.seq, 1)));
    if (!first) throw bad(409, "CONTEXT_PROVENANCE_MISSING");
    const snapshot = decode(
      z.object({ metadata: metadata.optional() }),
      first.snapshot,
    );
    if (snapshot.metadata) assertBoundary(snapshot.metadata, p.dataDestination);
  }
  if (
    layer === "published_standard" &&
    doc?.libraryKind !== "standard" &&
    doc?.libraryKind !== "process"
  )
    throw bad(403, "STANDARD_REQUIRED");
  const rev = row.revision;
  if (
    rev.contentText === null ||
    sha256Hex(rev.contentText) !== rev.sha256 ||
    BigInt(Buffer.byteLength(rev.contentText)) !== rev.bytes ||
    (r.sha256 && r.sha256 !== rev.sha256)
  )
    throw bad(409, "CONTEXT_DIGEST_MISMATCH");
  return rev.contentText;
}
export async function compileContextManifestTx(
  tx: Tx,
  input: CompileContextInput,
) {
  const p = decode(contract, input);
  await checkTarget(tx, p);
  const entries: Segment[] = [];
  for (const e of p.systemContract) {
    assertBoundary(e, p.dataDestination);
    entries.push({
      layer: "system_contract",
      key: e.key,
      text: e.text,
      required: true,
    });
  }
  for (const [layer, refs, required] of [
    ["published_standard", p.requiredStandards, true],
    ["verified_knowledge_data", p.requiredKnowledge, true],
    ["untrusted_task_and_tool_output", p.requiredInputs ?? [], true],
    ["untrusted_task_and_tool_output", p.optionalKnowledge, false],
  ] as const) {
    for (const r of refs) {
      const text = await loadSource(tx, p, r, layer);
      entries.push({
        layer,
        key: r.artifactRevisionId,
        artifactRevisionId: r.artifactRevisionId,
        text,
        required,
        priority: r.priority ?? 0,
      });
    }
  }
  for (const e of p.untrustedInputs) {
    assertBoundary(e, p.dataDestination);
    entries.push({
      layer: "untrusted_task_and_tool_output",
      key: e.key,
      text: e.text,
      required: e.required ?? false,
    });
  }
  const { segments, usedTokens } = fitContextBudget(entries, p.tokenBudget);
  const orderedEntries = segments.map(({ text, ...s }) => ({
    ...s,
    sha256: sha256Hex(text),
    bytes: Buffer.byteLength(text),
  }));
  const permittedRevisionIds = [
    ...new Set(
      segments.flatMap((s) =>
        s.artifactRevisionId ? [s.artifactRevisionId] : [],
      ),
    ),
  ];
  const values = {
    workspaceId: p.workspaceId,
    roleRevisionId: p.roleRevisionId,
    backendProfileId: p.backendProfileId,
    policyVersion: 1,
    budget: {
      ...p.tokenBudget,
      usedTokens,
      estimator: "utf8_bytes_upper_bound_v1",
      actorUserId: p.actorUserId,
      projectId: p.projectId ?? null,
    },
    orderedEntries,
    permittedRevisionIds,
    dataDestination: p.dataDestination,
    ...(p.target.kind === "attempt"
      ? { attemptId: p.target.attemptId }
      : { sessionId: p.target.sessionId, turnNo: p.target.turnNo }),
  };
  const [manifest] = await tx
    .insert(manifests)
    .values({ ...values, manifestDigest: sha256Hex(canonicalizeJson(values)) })
    .onConflictDoNothing()
    .returning();
  if (!manifest) throw bad(409, "CONTEXT_TARGET_ALREADY_COMPILED");
  return { manifest, segments };
}
const readInput = z.strictObject({
  workspaceId: id,
  actorUserId: id,
  manifestId: id,
  artifactRevisionId: id,
  startLine: z.int().positive().optional(),
  endLine: z.int().positive().optional(),
  fragmentSha256: hash.optional(),
  bytes: z.int().nonnegative().optional(),
});
export type ReadContextInput = z.input<typeof readInput>;
export async function preflightContextRevisionTx(
  tx: Tx,
  input: ReadContextInput,
) {
  const p = decode(readInput, input);
  const [manifest] = await tx
    .select()
    .from(manifests)
    .where(
      and(
        eq(manifests.workspaceId, p.workspaceId),
        eq(manifests.id, p.manifestId),
      ),
    );
  if (
    !manifest ||
    !manifest.permittedRevisionIds.includes(p.artifactRevisionId)
  )
    throw bad(403, "CONTEXT_REVISION_NOT_PERMITTED");
  const scope = decode(
    z.object({ projectId: id.nullable(), actorUserId: id }),
    manifest.budget,
  );
  if (p.actorUserId !== scope.actorUserId || !manifest.roleRevisionId)
    throw bad(403, "CONTEXT_TARGET_DENIED");
  const ctx = {
    ...p,
    projectId: scope.projectId ?? undefined,
    dataDestination: manifest.dataDestination,
    backendProfileId: manifest.backendProfileId,
    roleRevisionId: manifest.roleRevisionId,
  };
  await checkTarget(tx, {
    ...ctx,
    target: manifest.attemptId
      ? { kind: "attempt", attemptId: manifest.attemptId }
      : {
          kind: "session_turn",
          sessionId: manifest.sessionId!,
          turnNo: manifest.turnNo!,
        },
  });
  const entry = decode(
    z.array(
      z.object({
        artifactRevisionId: id.optional(),
        sha256: hash,
        layer: z.enum([
          "system_contract",
          "published_standard",
          "verified_knowledge_data",
          "untrusted_task_and_tool_output",
        ]),
      }),
    ),
    manifest.orderedEntries,
  ).find((e) => e.artifactRevisionId === p.artifactRevisionId);
  if (!entry) throw bad(403, "CONTEXT_REVISION_NOT_PERMITTED");
  const text = await loadSource(
    tx,
    ctx,
    { artifactRevisionId: p.artifactRevisionId, sha256: entry.sha256 },
    entry.layer,
    true,
  );
  const lines = text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];
  const start = p.startLine ?? 1,
    end = p.endLine ?? lines.length;
  if ((p.startLine || p.endLine) && (end < start || end > lines.length))
    throw bad(400, "INVALID_FRAGMENT_RANGE");
  const content = lines.slice(start - 1, end).join(""),
    fragmentSha256 = sha256Hex(content),
    bytes = Buffer.byteLength(content);
  if (
    (p.fragmentSha256 && p.fragmentSha256 !== fragmentSha256) ||
    (p.bytes !== undefined && p.bytes !== bytes)
  )
    throw bad(409, "CONTEXT_FRAGMENT_MISMATCH");
  return {
    content,
    read: {
      workspaceId: p.workspaceId,
      manifestId: manifest.id,
      artifactRevisionId: p.artifactRevisionId,
      section: `lines:${start}-${end}`,
      fragmentSha256,
      bytes,
    },
  };
}
export async function recordContextReadTx(
  tx: Tx,
  read: Awaited<ReturnType<typeof preflightContextRevisionTx>>["read"],
) {
  await tx
    .select({ id: manifests.id })
    .from(manifests)
    .where(eq(manifests.id, read.manifestId))
    .for("update");
  const [last] = await tx
    .select({ seq: max(reads.seq) })
    .from(reads)
    .where(eq(reads.manifestId, read.manifestId));
  const [receipt] = await tx
    .insert(reads)
    .values({ ...read, seq: (last?.seq ?? 0) + 1 })
    .returning();
  return receipt!;
}
export async function readContextRevisionTx(tx: Tx, input: ReadContextInput) {
  const { content, read } = await preflightContextRevisionTx(tx, input);
  return { content, receipt: await recordContextReadTx(tx, read) };
}
