import { and, desc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { canonicalizeJson, sha256Hex, type Capability } from "@enoia/workflow-engine";
import type { z } from "zod";
import {
  rolesTable as roles,
  roleRevisionsTable as versions,
  projectRoleBindingsTable as bindings,
  libraryDocumentsTable as docs,
  artifactRevisionsTable as revisions,
  artifactsTable as artifacts,
  builtinRoleSeeds,
} from "../database/enoia-v2-schema";
import type { EnoiaTransaction as Tx } from "./guards";
import { bad, decode, type WriteScope } from "./v2-command-common";
import { activeProfile } from "./v2-backend-directory";
import * as schema from "./v2-b1-schemas";

const seedCeilings = {
  architect: ["doc_read", "doc_write_draft", "repo_read"],
  developer: ["doc_read", "doc_write_draft", "repo_read", "repo_write_worktree", "exec_test"],
  reviewer: ["doc_read", "review_structured", "repo_read"],
  qa: ["doc_read", "review_structured", "repo_read", "exec_test"],
  product_manager: ["doc_read", "doc_write_draft"],
} satisfies Record<(typeof builtinRoleSeeds)[number]["key"], Capability[]>;
export function assertSubset(
  narrowed: Capability[],
  ceiling: Capability[],
  code = "CAPABILITY_CEILING_EXCEEDED",
) {
  if (narrowed.some((c) => !ceiling.includes(c))) throw bad(400, code);
}
type Definition = Pick<
  z.infer<typeof schema.createRole>,
  "responsibilities" | "ioContract" | "instructionsContent" | "changeNote"
>;
async function insertVersion(
  tx: Tx,
  s: WriteScope,
  roleId: string,
  version: number,
  p: Definition,
  ceiling: Capability[],
) {
  const { responsibilities, ioContract, instructionsContent } = p;
  const [row] = await tx
    .insert(versions)
    .values({
      workspaceId: s.workspaceId,
      roleId,
      version,
      responsibilities,
      ioContract,
      instructionsContent,
      changeNote: p.changeNote,
      publishedBy: s.userId,
      publishedBySnapshot: s.userId,
      contentSha256: sha256Hex(canonicalizeJson({ responsibilities, ioContract, instructionsContent })),
    })
    .returning({ roleRevisionId: versions.id });
  await tx
    .update(roles)
    .set({ currentRevisionId: row!.roleRevisionId, hardCapabilityCeiling: ceiling })
    .where(eq(roles.id, roleId));
  return { roleId, ...row!, version };
}
export async function createWorkspaceRole(
  tx: Tx,
  s: WriteScope,
  p: z.infer<typeof schema.createRole>,
  builtin = false,
) {
  if (!builtin && (p.key === "product_designer" || builtinRoleSeeds.some((seed) => seed.key === p.key)))
    throw bad(409, "BUILTIN_KEY_RESERVED");
  const [role] = await tx
    .insert(roles)
    .values({
      workspaceId: s.workspaceId,
      key: p.key,
      displayName: p.displayName,
      hardCapabilityCeiling: p.hardCapabilityCeiling,
      isBuiltin: builtin,
      createdBy: s.userId,
    })
    .onConflictDoNothing()
    .returning({ id: roles.id });
  if (!role) throw bad(409, "ROLE_KEY_EXISTS");
  return insertVersion(tx, s, role.id, 1, p, p.hardCapabilityCeiling);
}
export async function seedRoles(tx: Tx, s: WriteScope) {
  const seededRoles = [];
  for (const seed of builtinRoleSeeds) {
    const [role] = await tx
      .select()
      .from(roles)
      .where(and(eq(roles.workspaceId, s.workspaceId), eq(roles.key, seed.key)))
      .for("share");
    if (role) {
      if (!role.isBuiltin || !role.currentRevisionId || role.revokedAt)
        throw bad(409, "BUILTIN_ROLE_CONFLICT");
      seededRoles.push({ key: seed.key, roleId: role.id, roleRevisionId: role.currentRevisionId });
    } else {
      const definition = {
        ...seed,
        hardCapabilityCeiling: seedCeilings[seed.key],
        responsibilities: `承担${seed.displayName}岗位职责`,
        ioContract: {},
        instructionsContent: `按工作流节点的输入输出契约完成${seed.displayName}职责。`,
      };
      seededRoles.push({ key: seed.key, ...(await createWorkspaceRole(tx, s, definition, true)) });
    }
  }
  return seededRoles;
}
async function lockRole(tx: Tx, s: WriteScope, id: string) {
  const [role] = await tx
    .select()
    .from(roles)
    .where(and(eq(roles.id, id), eq(roles.workspaceId, s.workspaceId), isNull(roles.revokedAt)))
    .for("update");
  if (!role) throw bad(404, "ROLE_NOT_FOUND");
  return role;
}
export async function publishRoleRevision(tx: Tx, s: WriteScope, p: z.infer<typeof schema.publishRole>) {
  const role = await lockRole(tx, s, p.roleId);
  let definition: Definition,
    ceiling = p.hardCapabilityCeiling ?? role.hardCapabilityCeiling;
  if ("draftRevisionId" in p) {
    const [draft] = await tx
      .select({ text: revisions.contentText })
      .from(revisions)
      .innerJoin(artifacts, eq(artifacts.id, revisions.artifactId))
      .where(
        and(
          eq(revisions.id, p.draftRevisionId),
          eq(revisions.workspaceId, s.workspaceId),
          eq(revisions.kind, "role_definition_draft"),
          isNull(artifacts.projectId),
        ),
      );
    if (!draft?.text) throw bad(404, "ROLE_DRAFT_NOT_FOUND");
    const data = decode(schema.phaseADraft, JSON.parse(draft.text));
    if (data.key !== role.key) throw bad(400, "DRAFT_ROLE_MISMATCH");
    const [current] = await tx.select().from(versions).where(eq(versions.id, role.currentRevisionId!));
    definition = {
      responsibilities: data.responsibilities,
      instructionsContent: current!.instructionsContent,
      ioContract: decode(schema.createRole.shape.ioContract, current!.ioContract),
      changeNote: p.changeNote,
    };
    ceiling = p.hardCapabilityCeiling ?? data.capabilities;
  } else definition = p;
  const active = await tx
    .select({ caps: bindings.narrowedCapabilities })
    .from(bindings)
    .where(and(eq(bindings.roleId, role.id), eq(bindings.isActive, true)));
  if (active.some((b) => b.caps.some((c) => !ceiling.includes(c))))
    throw bad(409, "ACTIVE_BINDING_INCOMPATIBLE");
  const [last] = await tx
    .select({ version: versions.version })
    .from(versions)
    .where(eq(versions.roleId, role.id))
    .orderBy(desc(versions.version))
    .limit(1);
  return insertVersion(tx, s, role.id, (last?.version ?? 0) + 1, definition, ceiling);
}
export async function revokeWorkspaceRole(tx: Tx, s: WriteScope, id: string) {
  const role = await lockRole(tx, s, id);
  if (role.isBuiltin) throw bad(409, "BUILTIN_ROLE");
  const [active] = await tx
    .select({ id: bindings.id })
    .from(bindings)
    .where(and(eq(bindings.roleId, id), eq(bindings.isActive, true)))
    .limit(1);
  if (active) throw bad(409, "ROLE_IN_USE");
  await tx.update(roles).set({ revokedAt: new Date() }).where(eq(roles.id, id));
  return { roleId: id, revoked: true };
}
export async function setProjectBinding(tx: Tx, s: WriteScope, p: z.infer<typeof schema.setBinding>) {
  const role = await lockRole(tx, s, p.roleId);
  assertSubset(p.narrowedCapabilities, role.hardCapabilityCeiling);
  const [revision] = await tx
    .select({ id: versions.id })
    .from(versions)
    .where(and(eq(versions.roleId, role.id), eq(versions.id, p.roleRevisionId)));
  if (!revision) throw bad(400, "ROLE_REVISION_MISMATCH");
  const backend = await activeProfile(tx, s.workspaceId, p.backendProfileId, s.userId);
  assertSubset(p.narrowedCapabilities, backend.capabilities, "BACKEND_CAPABILITY_CONFLICT");
  const ids = [...new Set(p.mountedDocumentIds)];
  if (ids.length) {
    const mounted = await tx
      .select({ id: docs.id })
      .from(docs)
      .where(
        and(
          inArray(docs.id, ids),
          eq(docs.workspaceId, s.workspaceId),
          ne(docs.lifecycleState, "archived"),
          or(isNull(docs.projectId), eq(docs.projectId, s.projectId!)),
        ),
      )
      .orderBy(docs.id)
      .for("share");
    if (mounted.length !== ids.length) throw bad(403, "MOUNTED_DOCUMENT_DENIED");
  }
  const scope = and(eq(bindings.roleId, role.id), eq(bindings.projectId, s.projectId!));
  const [last] = await tx
    .select({ version: bindings.version })
    .from(bindings)
    .where(scope)
    .orderBy(desc(bindings.version))
    .limit(1);
  await tx
    .update(bindings)
    .set({ isActive: false, retiredAt: new Date() })
    .where(and(scope, eq(bindings.isActive, true)));
  const [row] = await tx
    .insert(bindings)
    .values({
      ...p,
      workspaceId: s.workspaceId,
      projectId: s.projectId!,
      version: (last?.version ?? 0) + 1,
      createdBy: s.userId,
    })
    .returning({ bindingId: bindings.id, version: bindings.version });
  return row!;
}
