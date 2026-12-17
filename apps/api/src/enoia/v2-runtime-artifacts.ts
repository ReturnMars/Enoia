import { and, eq } from "drizzle-orm";
import {
  artifactUploadSchema,
  containsArtifactCredential,
  type NonRepoWorkspace,
} from "@enoia/protocol";
import type { NodeSession } from "@enoia/runtime-scheduler";
import { sha256Hex } from "@enoia/workflow-engine";
import { z } from "zod";
import db from "../database";
import { runtimeNodesTable as nodes } from "../database/enoia-schema";
import {
  nodeAttemptsTable as attempts,
  attemptPortsTable as ports,
  artifactRevisionsTable as revisions,
} from "../database/enoia-v2-schema";
import type { EnoiaTransaction as Tx } from "./guards";
import { waitStartBarrier } from "./v2-start-barrier";
import { assertPrdCapabilities } from "./v2-delivery-plan";
import { appendArtifact, lockedState, type Node } from "./v2-delivery-state";
import { bad, decode } from "./v2-command-common";

export function outputSpecs(node: Node): NonRepoWorkspace["expectedOutputs"] {
  return node.kind === "produce"
    ? node.outputs.map((p, i) => ({
        portKey: p.key,
        artifactKind: p.artifactKind,
        schemaId: p.schemaId,
        schemaVersion: p.schemaVersion,
        filename: `port-${i + 1}.md`,
        maxBytes: 4 * 1024 * 1024,
        required: p.required,
      }))
    : [];
}
const runtimeSnapshot = z.object({
  kind: z.literal("acp_runtime"),
  runtimeNodeId: z.string(),
  sessionEpoch: z.int().positive(),
  agent: z.string(),
  permissionMode: z.enum(["reads", "allow"]),
});
export const sessionEvidence = z.object({
  sessionEpoch: z.int().positive().optional(),
  lastSeq: z.int().nonnegative().default(0),
  lastEventHash: z.string().optional(),
  acpSessionId: z.string().optional(),
  cancelRequested: z.boolean().optional(),
});
export function tryAttemptRuntime(a: typeof attempts.$inferSelect) {
  const parsed = runtimeSnapshot.safeParse(a.actualBackendSnapshot);
  if (!parsed.success) return null;
  const snapshot = parsed.data;
  const evidence = sessionEvidence.parse(a.releaseEvidence ?? {});
  return {
    ...snapshot,
    ...evidence,
    sessionEpoch: evidence.sessionEpoch ?? snapshot.sessionEpoch,
  };
}

export function attemptRuntime(a: typeof attempts.$inferSelect) {
  const runtime = tryAttemptRuntime(a);
  if (!runtime) throw bad(403, "ATTEMPT_AUTHORITY_DENIED");
  return runtime;
}

export async function lockRuntimeSession(
  tx: Tx,
  s: NodeSession,
  workspaceId: string,
  starting = false,
) {
  const [node] = await tx
    .select({ epoch: nodes.sessionEpoch, status: nodes.status })
    .from(nodes)
    .where(and(eq(nodes.nodeId, s.nodeId), eq(nodes.workspaceId, workspaceId)))
    .for("share");
  if (
    !node ||
    node.epoch !== s.sessionEpoch ||
    (starting ? node.status !== "online" : node.status === "revoked")
  )
    throw bad(403, "ATTEMPT_AUTHORITY_DENIED");
}
export function assertRuntimeOwner(
  s: NodeSession,
  a: typeof attempts.$inferSelect,
  fence: number,
) {
  const snap = attemptRuntime(a);
  if (
    snap.runtimeNodeId !== s.nodeId ||
    snap.sessionEpoch !== s.sessionEpoch ||
    a.fence !== fence
  )
    throw bad(403, "ATTEMPT_AUTHORITY_DENIED");
  // An OFFER reserves a fence. Only START authorizes events and uploads.
  if (!a.executionRef) throw bad(409, "ATTEMPT_NOT_ACTIVE");
  return snap;
}
export async function uploadRuntimeArtifact(
  nodeId: string,
  attemptId: string,
  raw: unknown,
  active: (node: string, epoch: number) => boolean,
) {
  const u = decode(artifactUploadSchema, raw),
    s = { nodeId, sessionEpoch: u.sessionEpoch };
  await waitStartBarrier(attemptId, u.fence);
  if (!active(nodeId, u.sessionEpoch))
    throw bad(403, "ATTEMPT_AUTHORITY_DENIED");
  return db.transaction(async (tx) => {
    const [scope] = await tx
      .select()
      .from(attempts)
      .where(eq(attempts.id, attemptId));
    if (!scope) throw bad(404, "ATTEMPT_NOT_FOUND");
    await lockRuntimeSession(tx, s, scope.workspaceId);
    const state = await lockedState(tx, scope, scope.taskId, scope.instanceId);
    const [a] = await tx
      .select()
      .from(attempts)
      .where(eq(attempts.id, attemptId))
      .for("update");
    assertRuntimeOwner(s, a!, u.fence);
    if (
      a!.releasedAt ||
      !["running", "stopping", "reconcile_required"].includes(a!.state)
    )
      throw bad(409, "ATTEMPT_NOT_ACTIVE");
    const node = state.graph.nodes.find((n) => n.key === a!.nodeKey);
    if (
      node?.kind !== "produce" ||
      !a!.grantedCapabilities.includes("doc_write_draft")
    )
      throw bad(403, "READONLY_ATTEMPT");
    assertPrdCapabilities(node, a!.grantedCapabilities);
    const p = outputSpecs(node).find((p) => p.portKey === u.portKey);
    if (!p || p.filename !== u.filename) throw bad(400, "UNDECLARED_OUTPUT");
    if (
      !u.contentText.trim() ||
      u.contentText.includes("\0") ||
      Buffer.byteLength(u.contentText) > p.maxBytes
    )
      throw bad(400, "OUTPUT_INVALID");
    if (sha256Hex(u.contentText) !== u.sha256)
      throw bad(400, "ARTIFACT_SHA256_MISMATCH");
    if (containsArtifactCredential(u.contentText))
      throw bad(400, "ARTIFACT_SECRET_DETECTED");
    const [existing] = await tx
      .select({ v: revisions })
      .from(ports)
      .innerJoin(revisions, eq(ports.artifactRevisionId, revisions.id))
      .where(
        and(
          eq(ports.attemptId, attemptId),
          eq(ports.direction, "out"),
          eq(ports.portKey, p.portKey),
          eq(ports.ordinal, 0),
        ),
      );
    if (existing && existing.v.sha256 !== u.sha256)
      throw bad(409, "ARTIFACT_CONFLICT");
    const v =
      existing?.v ??
      (await appendArtifact(
        tx,
        { workspaceId: a!.workspaceId, projectId: a!.projectId },
        `task/${a!.taskId}/${p.portKey}`,
        p.artifactKind,
        u.contentText,
        {
          taskId: a!.taskId,
          attemptId,
          actorUserId: a!.initiatedBy!,
          schemaId: p.schemaId,
          schemaVersion: String(p.schemaVersion),
          mimeType: u.mimeType,
        },
      ));
    if (!existing)
      await tx.insert(ports).values({
        workspaceId: a!.workspaceId,
        attemptId,
        direction: "out",
        portKey: p.portKey,
        ordinal: 0,
        artifactRevisionId: v.id,
      });
    return {
      artifactId: v.artifactId,
      artifactRevisionId: v.id,
      revisionNo: v.revisionNo,
      portKey: p.portKey,
      sha256: v.sha256,
      bytes: Number(v.bytes),
    };
  });
}
