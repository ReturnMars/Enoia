import { and, desc, eq, getTableColumns, inArray, isNull, or, sql } from "drizzle-orm";
import { workflowIdSchema as id, workflowGraphV2Schema } from "@enoia/workflow-engine";
import { Hono, type Context } from "hono";
import type { ApiEnvironment } from "../api-environment";
import db from "../database";
import { projectTable as projects } from "../database/schema";
import {
  artifactsTable as artifacts,
  artifactRevisionsTable as versions,
  rolesTable as roles,
  roleRevisionsTable as roleVersions,
  backendProfilesTable as profiles,
  projectRoleBindingsTable as bindings,
  libraryDocumentsTable as documents,
  libraryPublicationsTable as publications,
  workflowRevisionsTable as workflows,
} from "../database/enoia-v2-schema";
import { projectAccessCondition } from "../project-access/project-access-condition";
import type { EnoiaTransaction as Tx } from "./guards";
import { authorized, bad, decode } from "./v2-command-common";
import type { Principal } from "./v2-command-gateway";
import { listLibrary, type LibraryListQuery } from "./v2-b1-schemas";

async function listRoles(tx: Tx, w: string) {
  const all = await tx.select().from(roles).where(eq(roles.workspaceId, w)).orderBy(roles.key);
  const history = await tx
    .select()
    .from(roleVersions)
    .where(eq(roleVersions.workspaceId, w))
    .orderBy(desc(roleVersions.version));
  return {
    roles: all.map((role) => {
      const revisions = history.filter((v) => v.roleId === role.id);
      return {
        ...role,
        currentRevision: revisions.find((v) => v.id === role.currentRevisionId) ?? null,
        revisions: revisions.map(({ id, version, contentSha256, changeNote, createdAt, publishedBy }) => ({
          id,
          version,
          contentSha256,
          changeNote,
          createdAt,
          publishedBy,
        })),
      };
    }),
  };
}
async function listBackends(tx: Tx, w: string, userId: string) {
  return {
    backends: await tx
      .select({
        ...getTableColumns(profiles),
        endpointPolicy: sql<{
          localOnly?: boolean;
        }>`case when jsonb_typeof(${profiles.endpointPolicy}->'localOnly')='boolean' then jsonb_build_object('localOnly',${profiles.endpointPolicy}->'localOnly') else '{}'::jsonb end`,
      })
      .from(profiles)
      .where(
        and(
          eq(profiles.workspaceId, w),
          or(eq(profiles.billingKind, "workspace"), eq(profiles.ownerUserId, userId)),
        ),
      )
      .orderBy(profiles.profileKey, desc(profiles.version)),
  };
}
async function listBindings(tx: Tx, w: string, projectId: string, userId: string) {
  const rows = await tx
    .select({ binding: bindings, role: roles, profile: profiles })
    .from(bindings)
    .innerJoin(roles, eq(roles.id, bindings.roleId))
    .innerJoin(profiles, eq(profiles.id, bindings.backendProfileId))
    .where(and(eq(bindings.workspaceId, w), eq(bindings.projectId, projectId)))
    .orderBy(roles.key, desc(bindings.version));
  const history = rows.map(({ binding, role, profile }) => {
    const usable = profile.billingKind === "workspace" || profile.ownerUserId === userId;
    return {
      ...binding,
      backendProfileId: usable ? binding.backendProfileId : null,
      effectiveCapabilities:
        usable && binding.isActive && !profile.disabledAt && !role.revokedAt
          ? binding.narrowedCapabilities.filter(
              (c) => role.hardCapabilityCeiling.includes(c) && profile.capabilities.includes(c),
            )
          : [],
    };
  });
  return { active: history.filter((b) => b.isActive), history };
}
function visibleDocument(userId: string) {
  return or(
    isNull(documents.projectId),
    sql`exists(select 1 from ${projects} where ${projects.id}=${documents.projectId} and ${projects.archivedAt} is null and ${projectAccessCondition(userId, documents.projectId)})`,
  );
}
async function libraryList(tx: Tx, w: string, userId: string, q: LibraryListQuery) {
  const rows = await tx
    .select({ document: documents, key: artifacts.key, latestRevisionId: artifacts.currentRevisionId })
    .from(documents)
    .innerJoin(artifacts, eq(artifacts.id, documents.artifactId))
    .where(
      and(
        eq(documents.workspaceId, w),
        visibleDocument(userId),
        q.libraryKind ? eq(documents.libraryKind, q.libraryKind) : undefined,
        q.scope ? eq(documents.scope, q.scope) : undefined,
        q.projectId ? eq(documents.projectId, q.projectId) : undefined,
        q.lifecycleState ? eq(documents.lifecycleState, q.lifecycleState) : undefined,
        q.q
          ? sql`(strpos(lower(${documents.title}),lower(${q.q}))>0 or strpos(lower(${artifacts.key}),lower(${q.q}))>0 or exists(select 1 from ${versions} where ${versions.id} in (${documents.publishedRevisionId},${artifacts.currentRevisionId}) and strpos(lower(${versions.extractedText}),lower(${q.q}))>0))`
          : undefined,
      ),
    )
    .orderBy(documents.title, documents.id);
  return { documents: rows.map(({ document, ...rest }) => ({ ...document, ...rest })) };
}
async function libraryDetail(tx: Tx, w: string, userId: string, id: string) {
  const [row] = await tx
    .select({ document: documents, key: artifacts.key, current: artifacts.currentRevisionId })
    .from(documents)
    .innerJoin(artifacts, eq(artifacts.id, documents.artifactId))
    .where(and(eq(documents.workspaceId, w), eq(documents.id, id), visibleDocument(userId)));
  if (!row) throw bad(404, "DOCUMENT_NOT_FOUND");
  const revisions = await tx
    .select({
      id: versions.id,
      revisionNo: versions.revisionNo,
      parentRevisionId: versions.parentRevisionId,
      mimeType: versions.mimeType,
      schemaId: versions.schemaId,
      schemaVersion: versions.schemaVersion,
      sha256: versions.sha256,
      bytes: sql<string>`${versions.bytes}::text`,
      extractionStatus: versions.extractionStatus,
      extractedLineCount: versions.extractedLineCount,
      createdAt: versions.createdAt,
      createdBy: versions.createdBy,
    })
    .from(versions)
    .where(eq(versions.artifactId, row.document.artifactId))
    .orderBy(desc(versions.revisionNo));
  const pointers = [row.document.publishedRevisionId, row.current].filter((v) => v !== null);
  const bodies = await tx
    .select({ id: versions.id, content: versions.contentText })
    .from(versions)
    .where(inArray(versions.id, pointers));
  const ledger = await tx
    .select()
    .from(publications)
    .where(eq(publications.documentId, id))
    .orderBy(publications.seq);
  return {
    document: { ...row.document, key: row.key },
    revisions,
    currentPublishedRevision: bodies.find((v) => v.id === row.document.publishedRevisionId) ?? null,
    latestRevision: bodies.find((v) => v.id === row.current) ?? null,
    publications: ledger,
  };
}
function workflowScope(w: string, userId: string) {
  return and(
    eq(workflows.workspaceId, w),
    eq(documents.lifecycleState, "published"),
    visibleDocument(userId),
  );
}
async function workflowList(tx: Tx, w: string, userId: string) {
  const { graph, ...columns } = getTableColumns(workflows);
  return {
    workflows: await tx
      .select(columns)
      .from(workflows)
      .innerJoin(documents, eq(documents.id, workflows.libraryDocumentId))
      .where(workflowScope(w, userId))
      .orderBy(workflows.workflowKey, desc(workflows.version)),
  };
}
async function workflowDetail(tx: Tx, w: string, userId: string, id: string) {
  const [workflow] = await tx
    .select(getTableColumns(workflows))
    .from(workflows)
    .innerJoin(documents, eq(documents.id, workflows.libraryDocumentId))
    .where(and(workflowScope(w, userId), eq(workflows.id, id)));
  if (!workflow) throw bad(404, "WORKFLOW_NOT_FOUND");
  return { workflow: { ...workflow, graph: decode(workflowGraphV2Schema, workflow.graph) } };
}
type Wire<T> = T extends Date
  ? string
  : T extends readonly (infer E)[]
    ? Wire<E>[]
    : T extends object
      ? { [K in keyof T]: Wire<T[K]> }
      : T;
export type DirectoryResponses = { [K in keyof Queries]: Wire<Awaited<ReturnType<Queries[K]>>> };
type Queries = {
  roles: typeof listRoles;
  backends: typeof listBackends;
  roleBindings: typeof listBindings;
  libraries: typeof libraryList;
  library: typeof libraryDetail;
  workflows: typeof workflowList;
  workflow: typeof workflowDetail;
};
type WorkspacePath = { workspaceId: string };
export type DirectoryRequests = {
  roles: WorkspacePath;
  backends: WorkspacePath;
  workflows: WorkspacePath;
  roleBindings: WorkspacePath & { projectId: string };
  libraries: WorkspacePath & { query?: LibraryListQuery };
  library: WorkspacePath & { documentId: string };
  workflow: WorkspacePath & { workflowRevisionId: string };
};
export function directoryRoutes(principal: (c: Context<ApiEnvironment>) => Principal) {
  async function read<T>(
    c: Context<ApiEnvironment>,
    fn: (tx: Tx, w: string, u: string) => Promise<T>,
    projectId?: string,
  ) {
    const p = principal(c),
      w = decode(id, c.req.param("workspaceId")),
      u = p.chain.initiatorUserId!;
    return db.transaction(
      async (tx) => {
        await authorized(tx, u, w, projectId, p.keyPermissions, { project: ["read"] }, true);
        return fn(tx, w, u);
      },
      { isolationLevel: "repeatable read" },
    );
  }
  return new Hono<ApiEnvironment>()
    .get("/roles", async (c) => c.json(await read(c, listRoles)))
    .get("/backends", async (c) => c.json(await read(c, listBackends)))
    .get("/projects/:projectId/role-bindings", async (c) => {
      const projectId = decode(id, c.req.param("projectId"));
      return c.json(await read(c, (tx, w, u) => listBindings(tx, w, projectId, u), projectId));
    })
    .get("/libraries", async (c) =>
      c.json(await read(c, (tx, w, u) => libraryList(tx, w, u, decode(listLibrary, c.req.query())))),
    )
    .get("/libraries/:documentId", async (c) =>
      c.json(await read(c, (tx, w, u) => libraryDetail(tx, w, u, decode(id, c.req.param("documentId"))))),
    )
    .get("/workflows", async (c) => c.json(await read(c, workflowList)))
    .get("/workflows/:workflowRevisionId", async (c) =>
      c.json(
        await read(c, (tx, w, u) => workflowDetail(tx, w, u, decode(id, c.req.param("workflowRevisionId")))),
      ),
    );
}
