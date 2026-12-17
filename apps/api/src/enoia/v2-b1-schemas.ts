import { z } from "zod";
import {
  workflowIdSchema as id,
  V2_CAPABILITIES,
  V2_DATA_BOUNDARIES,
  V2_BACKEND_KINDS,
} from "@enoia/workflow-engine";
export const key = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
export const text = z
  .string()
  .min(1)
  .max(240_000)
  .refine((v) => !/\p{Surrogate}/u.test(v) && !v.includes("\0"));
const prose = text.refine((v) => !!v.trim());
export const capabilities = z
  .array(z.enum(V2_CAPABILITIES))
  .max(V2_CAPABILITIES.length)
  .refine((v) => new Set(v).size === v.length);
export const metadata = z
  .object({
    dataBoundary: z.enum(V2_DATA_BOUNDARIES).optional(),
    allowedBoundaries: z.array(z.enum(V2_DATA_BOUNDARIES)).optional(),
  })
  .catchall(z.json());
export const createProject = z.strictObject({
  name: id,
  slug: id,
  icon: id.default("folder"),
  defaultWorkflowKey: key.default("non_repo_prd_v1"),
});
const revisionContent = z.strictObject({
  responsibilities: prose,
  ioContract: z.record(z.string(), z.json()),
  instructionsContent: prose,
  changeNote: prose.optional(),
});
export const createRole = revisionContent.extend({
  key,
  displayName: id,
  hardCapabilityCeiling: capabilities,
});
const roleTarget = z.strictObject({ roleId: id, hardCapabilityCeiling: capabilities.optional() });
export const publishRole = z.union([
  roleTarget.extend(revisionContent.shape),
  roleTarget.extend({ draftRevisionId: id, changeNote: prose.optional() }),
]);
export const revokeRole = z.strictObject({ roleId: id });
export const phaseADraft = z.strictObject({ key: id, responsibilities: prose, capabilities });
export const setBinding = z.strictObject({
  roleId: id,
  roleRevisionId: id,
  backendProfileId: id,
  narrowedCapabilities: capabilities,
  mountedDocumentIds: z.array(id).max(256).default([]),
  projectInstructionsOverride: prose.optional(),
});
export const createBackend = z.strictObject({
  profileKey: key,
  kind: z.enum(V2_BACKEND_KINDS),
  displayName: id,
  chatModelConfigId: id.optional(),
  runtimeNodeId: id.optional(),
  managedPoolKey: key.optional(),
  model: id,
  strengthTags: z.array(id).max(32).default([]),
  capabilities,
  dataBoundary: z.enum(V2_DATA_BOUNDARIES),
  billingKind: z.enum(["workspace", "personal"]),
  endpointPolicy: z.strictObject({ localOnly: z.boolean().optional() }).optional(),
});
export const disableBackend = z.strictObject({ backendProfileId: id, reason: prose.optional() });
export const libraryKind = z.enum(["knowledge", "standard", "process"]);
export const libraryScope = z.enum(["workspace", "project"]);
export const listLibrary = z.strictObject({
  libraryKind: libraryKind.optional(),
  scope: libraryScope.optional(),
  projectId: id.optional(),
  lifecycleState: z.enum(["draft", "in_review", "published", "superseded", "archived"]).optional(),
  q: id.optional(),
});
export type LibraryListQuery = z.input<typeof listLibrary>;
const mimeType = z.enum(["text/markdown", "text/plain", "application/json"]);
export const createDocument = z.strictObject({
  libraryKind,
  scope: libraryScope,
  projectId: id.optional(),
  key: id,
  title: id,
  content: text,
  mimeType: mimeType.default("text/markdown"),
  schemaId: id.optional(),
  schemaVersion: z.union([id, z.int().positive()]).optional(),
  metadata: metadata.optional(),
  sourceMemory: z.strictObject({ sourceRevisionId: id }).optional(),
});
export const appendRevision = z.strictObject({
  documentId: id,
  content: text,
  mimeType: mimeType.optional(),
  changeNote: prose.optional(),
});
export const publishDocument = z.strictObject({
  documentId: id,
  revisionId: id,
  reason: prose,
  sourceRevisionId: id.optional(),
  workflowKey: key.optional(),
});
export const archiveDocument = z.strictObject({ documentId: id, reason: prose });
