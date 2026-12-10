import { and, desc, eq, isNull, max } from "drizzle-orm";
import { sha256Hex } from "@orbyt/workflow-engine";
import type { z } from "zod";
import {
  artifactsTable as artifacts,
  artifactRevisionsTable as revisions,
  libraryDocumentsTable as documents,
  libraryPublicationsTable as publications,
  workflowRevisionsTable as workflows,
} from "../database/orbyt-v2-schema";
import type { OrbytTransaction as Tx } from "./guards";
import { bad, lockCatalogKey, type WriteScope } from "./v2-command-common";
import * as schema from "./v2-b1-schemas";
import { validateGraph } from "./v2-workflow-validation";

export function extractedText(contentText: string) {
  const sha256 = sha256Hex(contentText);
  return {
    contentText,
    contentRef: null,
    sha256,
    bytes: BigInt(Buffer.byteLength(contentText, "utf8")),
    extractionStatus: "succeeded" as const,
    extractorVersion: "markdown-utf8-v1",
    extractedText: contentText,
    extractedTextSha256: sha256,
    extractedLineCount: contentText ? contentText.split(/\r\n|\r|\n/).length : 0,
  };
}
async function insertRevision(
  tx: Tx,
  s: WriteScope,
  values: Pick<
    typeof revisions.$inferInsert,
    "artifactId" | "revisionNo" | "kind" | "mimeType" | "schemaId" | "schemaVersion" | "parentRevisionId"
  >,
  content: string,
) {
  const [row] = await tx
    .insert(revisions)
    .values({
      ...values,
      workspaceId: s.workspaceId,
      createdBy: s.userId,
      createdBySnapshot: s.userId,
      ...extractedText(content),
    })
    .returning({ revisionId: revisions.id });
  await tx
    .update(artifacts)
    .set({ currentRevisionId: row!.revisionId })
    .where(eq(artifacts.id, values.artifactId));
  return row!.revisionId;
}
async function sourceInScope(tx: Tx, s: WriteScope, id: string) {
  const [source] = await tx
    .select({ projectId: artifacts.projectId })
    .from(revisions)
    .innerJoin(artifacts, eq(artifacts.id, revisions.artifactId))
    .where(and(eq(revisions.workspaceId, s.workspaceId), eq(revisions.id, id)));
  if (!source || (source.projectId && source.projectId !== s.projectId))
    throw bad(403, "SOURCE_REVISION_DENIED");
}
export async function createLibraryDraft(
  tx: Tx,
  s: WriteScope,
  p: z.infer<typeof schema.createDocument>,
  builtin = false,
) {
  if (!builtin && !s.projectId && p.key === "non_repo_prd_v1") throw bad(409, "BUILTIN_KEY_RESERVED");
  if (p.sourceMemory) await sourceInScope(tx, s, p.sourceMemory.sourceRevisionId);
  const [artifact] = await tx
    .insert(artifacts)
    .values({
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      key: p.key,
      kind: p.libraryKind,
      createdBy: s.userId,
    })
    .onConflictDoNothing()
    .returning();
  if (!artifact) throw bad(409, "ARTIFACT_KEY_EXISTS");
  const revisionId = await insertRevision(
    tx,
    s,
    {
      artifactId: artifact.id,
      revisionNo: 1,
      kind: artifact.kind,
      mimeType: p.mimeType,
      schemaId: p.schemaId,
      schemaVersion: p.schemaVersion?.toString(),
    },
    p.content,
  );
  const [document] = await tx
    .insert(documents)
    .values({
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      artifactId: artifact.id,
      libraryKind: p.libraryKind,
      scope: p.scope,
      title: p.title,
      authority: "platform",
      lifecycleState: "draft",
      mirrorStatus: "none",
      createdBy: s.userId,
    })
    .returning();
  // 0086 has no document metadata column. Keep declarations with the immutable creation event.
  await tx
    .insert(publications)
    .values({
      workspaceId: s.workspaceId,
      documentId: document!.id,
      artifactId: artifact.id,
      revisionId,
      seq: 1,
      toState: "draft",
      actorUserId: s.userId,
      actorSnapshot: { actorChain: s.chain, metadata: p.metadata ?? {} },
      sourceRevisionId: p.sourceMemory?.sourceRevisionId,
    });
  return { documentId: document!.id, artifactId: artifact.id, revisionId };
}
async function editable(tx: Tx, s: WriteScope, id: string) {
  const [doc] = await tx
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.id, id),
        eq(documents.workspaceId, s.workspaceId),
        s.projectId ? eq(documents.projectId, s.projectId) : isNull(documents.projectId),
      ),
    )
    .for("update");
  if (!doc) throw bad(404, "DOCUMENT_NOT_FOUND");
  if (doc.authority !== "platform") throw bad(409, "GIT_MIRROR_READONLY");
  if (doc.lifecycleState === "archived") throw bad(409, "DOCUMENT_ARCHIVED");
  return doc;
}
export async function appendLibraryRevision(tx: Tx, s: WriteScope, p: z.infer<typeof schema.appendRevision>) {
  const doc = await editable(tx, s, p.documentId);
  const [last] = await tx
    .select()
    .from(revisions)
    .where(eq(revisions.artifactId, doc.artifactId))
    .orderBy(desc(revisions.revisionNo))
    .limit(1);
  if (!last) throw bad(409, "REVISION_MISSING");
  const revisionId = await insertRevision(
    tx,
    s,
    {
      artifactId: doc.artifactId,
      revisionNo: last.revisionNo + 1,
      parentRevisionId: last.id,
      kind: last.kind,
      schemaId: last.schemaId,
      schemaVersion: last.schemaVersion,
      mimeType: p.mimeType ?? last.mimeType,
    },
    p.content,
  );
  return { documentId: doc.id, revisionId, changeNote: p.changeNote ?? null };
}
export async function changePublication(
  tx: Tx,
  s: WriteScope,
  p: z.infer<typeof schema.publishDocument> | z.infer<typeof schema.archiveDocument>,
) {
  const doc = await editable(tx, s, p.documentId);
  const publish = "revisionId" in p;
  const [artifact] = await tx.select().from(artifacts).where(eq(artifacts.id, doc.artifactId));
  const revisionId = publish ? p.revisionId : (doc.publishedRevisionId ?? artifact!.currentRevisionId);
  const [rev] = revisionId
    ? await tx
        .select()
        .from(revisions)
        .where(and(eq(revisions.id, revisionId), eq(revisions.artifactId, doc.artifactId)))
    : [];
  if (!rev) throw bad(404, "REVISION_NOT_FOUND");
  let workflowRevisionId: string | null = null;
  let sourceRevisionId: string | null = null;
  if (publish) {
    const [creation] = await tx
      .select({ source: publications.sourceRevisionId })
      .from(publications)
      .where(and(eq(publications.documentId, doc.id), eq(publications.seq, 1)));
    sourceRevisionId = p.sourceRevisionId ?? creation?.source ?? null;
    if (sourceRevisionId) await sourceInScope(tx, s, sourceRevisionId);
    if (doc.libraryKind === "process") {
      let graph: unknown;
      try {
        graph = JSON.parse(rev.contentText ?? "");
      } catch {
        throw bad(400, "INVALID_WORKFLOW_GRAPH");
      }
      const result = await validateGraph(tx, s.workspaceId, { graph });
      if (!result.ok || !result.publishable) throw bad(400, "INVALID_WORKFLOW_GRAPH");
      const workflowKey = schema.key.safeParse(p.workflowKey ?? result.graph.key);
      if (!workflowKey.success || workflowKey.data !== result.graph.key)
        throw bad(400, "WORKFLOW_KEY_MISMATCH");
      const key = workflowKey.data;
      if (key === "non_repo_prd_v1" && (doc.scope !== "workspace" || artifact!.key !== key))
        throw bad(409, "BUILTIN_KEY_RESERVED");
      await lockCatalogKey(tx, s.workspaceId, "workflow", key);
      const [last] = await tx
        .select()
        .from(workflows)
        .where(and(eq(workflows.workspaceId, s.workspaceId), eq(workflows.workflowKey, key)))
        .orderBy(desc(workflows.version))
        .limit(1);
      if (last && last.libraryDocumentId !== doc.id) throw bad(409, "WORKFLOW_KEY_EXISTS");
      const [existing] = await tx
        .select({ id: workflows.id })
        .from(workflows)
        .where(eq(workflows.libraryRevisionId, rev.id));
      if (existing) throw bad(409, "WORKFLOW_REVISION_ALREADY_PUBLISHED");
      const [workflow] = await tx
        .insert(workflows)
        .values({
          workspaceId: s.workspaceId,
          workflowKey: key,
          version: (last?.version ?? 0) + 1,
          libraryDocumentId: doc.id,
          libraryArtifactId: doc.artifactId,
          libraryRevisionId: rev.id,
          schemaVersion: 2,
          graph: result.graph,
          digest: result.digest,
          publishedBy: s.userId,
          publishedBySnapshot: s.userId,
        })
        .returning({ id: workflows.id });
      workflowRevisionId = workflow!.id;
    } else if (p.workflowKey) throw bad(400, "NOT_PROCESS_DOCUMENT");
  }
  const state = publish ? "published" : "archived";
  await tx
    .update(documents)
    .set({
      lifecycleState: state,
      ...(publish ? { publishedRevisionId: rev.id, verifiedAt: new Date(), verifiedBy: s.userId } : {}),
    })
    .where(eq(documents.id, doc.id));
  const [lastEvent] = await tx
    .select({ seq: max(publications.seq) })
    .from(publications)
    .where(eq(publications.documentId, doc.id));
  await tx
    .insert(publications)
    .values({
      workspaceId: s.workspaceId,
      documentId: doc.id,
      artifactId: doc.artifactId,
      revisionId: rev.id,
      seq: (lastEvent?.seq ?? 0) + 1,
      fromState: doc.lifecycleState,
      toState: state,
      actorUserId: s.userId,
      actorSnapshot: s.chain,
      reason: p.reason,
      sourceRevisionId,
    });
  return { documentId: doc.id, revisionId: rev.id, lifecycleState: state, workflowRevisionId };
}
