import { createId } from "@paralleldrive/cuid2";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  type PgTableExtraConfigValue,
} from "drizzle-orm/pg-core";
import {
  columnTable,
  projectTable,
  taskRelationTable,
  taskTable,
  userTable,
  workspaceTable,
} from "./schema";
import {
  chatModelConfigsTable,
  chatSessionsTable,
  runtimeNodesTable,
} from "./orbyt-schema";
import { utcNow } from "./utc-now";

export const roleCapabilities = [
  "doc_read",
  "doc_write_draft",
  "repo_read",
  "repo_write_worktree",
  "exec_test",
  "review_structured",
  "platform_cli",
] as const;
export type RoleCapability = (typeof roleCapabilities)[number];

// Metadata only. A role's effective permissions come from its workspace ceiling and binding.
export const builtinRoleSeeds = [
  { key: "architect", displayName: "架构师" },
  { key: "developer", displayName: "开发工程师" },
  { key: "reviewer", displayName: "审阅员" },
  { key: "qa", displayName: "测试工程师" },
  { key: "product_manager", displayName: "产品经理" },
] as const;

// PostgreSQL text rejects NUL during decoding. chr(0) itself raises an error.
// SQL migrations define the row guards and two PostgreSQL FK options Drizzle
// cannot express: deferred NO ACTION checks and SET NULL for a pointer column.

export const deliveryProjectsTable = pgTable(
  "delivery_projects",
  {
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    writerMode: text("writer_mode", { enum: ["legacy", "draining", "v2"] })
      .notNull()
      .default("legacy"),
    writerEpoch: integer("writer_epoch").notNull().default(1),
    firstV2WriteAt: timestamp("first_v2_write_at"),
    defaultWorkflowKey: text("default_workflow_key"),
    backlogColumnId: text("backlog_column_id"),
    readyColumnId: text("ready_column_id"),
    inProgressColumnId: text("in_progress_column_id"),
    inReviewColumnId: text("in_review_column_id"),
    waitingAcceptanceColumnId: text("waiting_acceptance_column_id"),
    doneColumnId: text("done_column_id"),
    blockedColumnId: text("blocked_column_id"),
    cancelledColumnId: text("cancelled_column_id"),
    projectionConfig: jsonb("projection_config").notNull().default({}),
    updatedBy: text("updated_by"),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .notNull()
      .default(utcNow)
      .$onUpdate(() => new Date()),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ columns: [t.workspaceId, t.projectId] }),
    foreignKey({
      name: "delivery_projects_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "delivery_projects_updated_by_fk",
      columns: [t.updatedBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    foreignKey({
      name: "delivery_projects_backlog_column_fk",
      columns: [t.projectId, t.backlogColumnId],
      foreignColumns: [columnTable.projectId, columnTable.id],
    }).onDelete("no action"),
    foreignKey({
      name: "delivery_projects_ready_column_fk",
      columns: [t.projectId, t.readyColumnId],
      foreignColumns: [columnTable.projectId, columnTable.id],
    }).onDelete("no action"),
    foreignKey({
      name: "delivery_projects_in_progress_column_fk",
      columns: [t.projectId, t.inProgressColumnId],
      foreignColumns: [columnTable.projectId, columnTable.id],
    }).onDelete("no action"),
    foreignKey({
      name: "delivery_projects_in_review_column_fk",
      columns: [t.projectId, t.inReviewColumnId],
      foreignColumns: [columnTable.projectId, columnTable.id],
    }).onDelete("no action"),
    foreignKey({
      name: "delivery_projects_waiting_acceptance_column_fk",
      columns: [t.projectId, t.waitingAcceptanceColumnId],
      foreignColumns: [columnTable.projectId, columnTable.id],
    }).onDelete("no action"),
    foreignKey({
      name: "delivery_projects_done_column_fk",
      columns: [t.projectId, t.doneColumnId],
      foreignColumns: [columnTable.projectId, columnTable.id],
    }).onDelete("no action"),
    foreignKey({
      name: "delivery_projects_blocked_column_fk",
      columns: [t.projectId, t.blockedColumnId],
      foreignColumns: [columnTable.projectId, columnTable.id],
    }).onDelete("no action"),
    foreignKey({
      name: "delivery_projects_cancelled_column_fk",
      columns: [t.projectId, t.cancelledColumnId],
      foreignColumns: [columnTable.projectId, columnTable.id],
    }).onDelete("no action"),
    check(
      "delivery_projects_writer_mode_check",
      sql`${t.writerMode} in ('legacy', 'draining', 'v2')`,
    ),
    check("delivery_projects_first_write_mode_check", sql`${t.firstV2WriteAt} is null or ${t.writerMode} = 'v2'`),
    check("delivery_projects_writer_epoch_check", sql`${t.writerEpoch} >= 1`),
    check(
      "delivery_projects_default_workflow_key_check",
      sql`${t.defaultWorkflowKey} ~ '^[a-z][a-z0-9_-]{0,63}$'`,
    ),
  ],
);

export const rolesTable = pgTable(
  "roles",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    key: text("key").notNull(),
    displayName: text("display_name").notNull(),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    hardCapabilityCeiling: text("hard_capability_ceiling")
      .array()
      .$type<RoleCapability[]>()
      .notNull(),
    currentRevisionId: text("current_revision_id"),
    revokedAt: timestamp("revoked_at", { mode: "date" }),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .notNull()
      .default(utcNow)
      .$onUpdate(() => new Date()),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("roles_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "roles_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [workspaceTable.id],
    }).onDelete("cascade"),
    unique("roles_key_uq").on(t.workspaceId, t.key),
    foreignKey({
      name: "roles_created_by_fk",
      columns: [t.createdBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    foreignKey({
      name: "roles_current_revision_fk",
      columns: [t.workspaceId, t.id, t.currentRevisionId],
      foreignColumns: [
        roleRevisionsTable.workspaceId,
        roleRevisionsTable.roleId,
        roleRevisionsTable.id,
      ],
    }).onDelete("no action"),
    check("roles_key_check", sql`${t.key} ~ '^[a-z][a-z0-9_-]{0,63}$'`),
    check("roles_display_name_check", sql`length(btrim(${t.displayName})) > 0`),
    check(
      "roles_hard_capability_ceiling_check",
      sql`orbyt_v2_capabilities_valid(${t.hardCapabilityCeiling})`,
    ),
  ],
);

export const roleRevisionsTable = pgTable(
  "role_revisions",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    roleId: text("role_id").notNull(),
    version: integer("version").notNull(),
    responsibilities: text("responsibilities").notNull(),
    ioContract: jsonb("io_contract").notNull().default({}),
    instructionsContent: text("instructions_content").notNull(),
    contentSha256: text("content_sha256").notNull(),
    changeNote: text("change_note"),
    legacyTemplateRevisionId: text("legacy_template_revision_id"),
    publishedBy: text("published_by"),
    publishedBySnapshot: text("published_by_snapshot"),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("role_revisions_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "role_revisions_role_fk",
      columns: [t.workspaceId, t.roleId],
      foreignColumns: [rolesTable.workspaceId, rolesTable.id],
    }).onDelete("cascade"),
    unique("role_revisions_role_id_uq").on(t.workspaceId, t.roleId, t.id),
    unique("role_revisions_version_uq").on(t.workspaceId, t.roleId, t.version),
    foreignKey({
      name: "role_revisions_published_by_fk",
      columns: [t.publishedBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    check("role_revisions_version_check", sql`${t.version} >= 1`),
    check(
      "role_revisions_responsibilities_check",
      sql`length(btrim(${t.responsibilities})) > 0`,
    ),
    check(
      "role_revisions_instructions_content_check",
      sql`length(btrim(${t.instructionsContent})) > 0`,
    ),
    check(
      "role_revisions_content_sha256_check",
      sql`${t.contentSha256} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const backendProfilesTable = pgTable(
  "backend_profiles",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    profileKey: text("profile_key").notNull(),
    version: integer("version").notNull(),
    kind: text("kind", { enum: ["direct_llm_api", "acp_runtime"] }).notNull(),
    displayName: text("display_name").notNull(),
    model: text("model").notNull(),
    strengthTags: text("strength_tags").array().notNull().default([]),
    capabilities: text("capabilities")
      .array()
      .$type<RoleCapability[]>()
      .notNull(),
    dataBoundary: text("data_boundary", {
      enum: ["local_only", "org_approved_cloud", "personal_cloud"],
    }).notNull(),
    billingKind: text("billing_kind", {
      enum: ["workspace", "personal"],
    }).notNull(),
    ownerUserId: text("owner_user_id"),
    chatModelConfigId: text("chat_model_config_id"),
    runtimeNodeId: text("runtime_node_id"),
    managedPoolKey: text("managed_pool_key"),
    endpointPolicy: jsonb("endpoint_policy").notNull().default({}),
    disabledAt: timestamp("disabled_at", { mode: "date" }),
    disabledReason: text("disabled_reason"),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("backend_profiles_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "backend_profiles_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [workspaceTable.id],
    }).onDelete("cascade"),
    unique("backend_profiles_version_uq").on(
      t.workspaceId,
      t.profileKey,
      t.version,
    ),
    foreignKey({
      name: "backend_profiles_owner_user_fk",
      columns: [t.ownerUserId],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    foreignKey({
      name: "backend_profiles_created_by_fk",
      columns: [t.createdBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    foreignKey({
      name: "backend_profiles_chat_model_config_fk",
      columns: [t.chatModelConfigId],
      foreignColumns: [chatModelConfigsTable.id],
    }).onDelete("set null"),
    foreignKey({
      name: "backend_profiles_runtime_node_fk",
      columns: [t.runtimeNodeId],
      foreignColumns: [runtimeNodesTable.nodeId],
    }).onDelete("set null"),
    check(
      "backend_profiles_profile_key_check",
      sql`${t.profileKey} ~ '^[a-z][a-z0-9_-]{0,63}$'`,
    ),
    check("backend_profiles_version_check", sql`${t.version} >= 1`),
    check(
      "backend_profiles_kind_check",
      sql`${t.kind} in ('direct_llm_api', 'acp_runtime')`,
    ),
    check(
      "backend_profiles_display_name_check",
      sql`length(btrim(${t.displayName})) > 0`,
    ),
    check("backend_profiles_model_check", sql`length(btrim(${t.model})) > 0`),
    check(
      "backend_profiles_capabilities_check",
      sql`orbyt_v2_capabilities_valid(${t.capabilities})`,
    ),
    check(
      "backend_profiles_data_boundary_check",
      sql`${t.dataBoundary} in ('local_only', 'org_approved_cloud', 'personal_cloud')`,
    ),
    check(
      "backend_profiles_billing_kind_check",
      sql`${t.billingKind} in ('workspace', 'personal')`,
    ),
    check(
      "backend_profiles_managed_pool_key_check",
      sql`length(btrim(${t.managedPoolKey})) > 0`,
    ),
    check(
      "backend_profiles_disabled_reason_check",
      sql`length(btrim(${t.disabledReason})) > 0`,
    ),
    check(
      "backend_profiles_billing_owner_check",
      sql`(${t.billingKind} = 'personal' and (${t.ownerUserId} is not null or ${t.disabledAt} is not null)) or (${t.billingKind} = 'workspace' and ${t.ownerUserId} is null)`,
    ),
    check(
      "backend_profiles_backend_check",
      sql`(${t.kind} = 'direct_llm_api' and ${t.runtimeNodeId} is null and ${t.managedPoolKey} is null and (${t.chatModelConfigId} is not null or ${t.disabledAt} is not null)) or (${t.kind} = 'acp_runtime' and ${t.chatModelConfigId} is null and (num_nonnulls(${t.runtimeNodeId}, ${t.managedPoolKey}) = 1 or (${t.disabledAt} is not null and num_nonnulls(${t.runtimeNodeId}, ${t.managedPoolKey}) = 0)))`,
    ),
  ],
);

export const projectRoleBindingsTable = pgTable(
  "project_role_bindings",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    roleId: text("role_id").notNull(),
    roleRevisionId: text("role_revision_id").notNull(),
    backendProfileId: text("backend_profile_id").notNull(),
    version: integer("version").notNull(),
    projectInstructionsOverride: text("project_instructions_override"),
    mountedDocumentIds: text("mounted_document_ids")
      .array()
      .notNull()
      .default([]),
    narrowedCapabilities: text("narrowed_capabilities")
      .array()
      .$type<RoleCapability[]>()
      .notNull(),
    isActive: boolean("is_active").notNull().default(true),
    retiredAt: timestamp("retired_at", { mode: "date" }),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("project_role_bindings_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "project_role_bindings_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "project_role_bindings_role_revision_fk",
      columns: [t.workspaceId, t.roleId, t.roleRevisionId],
      foreignColumns: [
        roleRevisionsTable.workspaceId,
        roleRevisionsTable.roleId,
        roleRevisionsTable.id,
      ],
    }).onDelete("no action"),
    foreignKey({
      name: "project_role_bindings_backend_profile_fk",
      columns: [t.workspaceId, t.backendProfileId],
      foreignColumns: [
        backendProfilesTable.workspaceId,
        backendProfilesTable.id,
      ],
    }).onDelete("no action"),
    unique("project_role_bindings_version_uq").on(
      t.workspaceId,
      t.projectId,
      t.roleId,
      t.version,
    ),
    uniqueIndex("project_role_bindings_active_idx")
      .on(t.workspaceId, t.projectId, t.roleId)
      .where(sql`${t.isActive}`),
    foreignKey({
      name: "project_role_bindings_created_by_fk",
      columns: [t.createdBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    check("project_role_bindings_version_check", sql`${t.version} >= 1`),
    check(
      "project_role_bindings_narrowed_capabilities_check",
      sql`orbyt_v2_capabilities_valid(${t.narrowedCapabilities})`,
    ),
    check(
      "project_role_bindings_retirement_check",
      sql`${t.isActive} = (${t.retiredAt} is null)`,
    ),
  ],
);

export const artifactsTable = pgTable(
  "artifacts",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id"),
    taskId: text("task_id"),
    key: text("key").notNull(),
    kind: text("kind").notNull(),
    currentRevisionId: text("current_revision_id"),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .notNull()
      .default(utcNow)
      .$onUpdate(() => new Date()),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("artifacts_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "artifacts_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [workspaceTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "artifacts_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "artifacts_task_fk",
      columns: [t.projectId, t.taskId],
      foreignColumns: [taskTable.projectId, taskTable.id],
    }).onDelete("cascade"),
    unique("artifacts_task_id_uq").on(
      t.workspaceId,
      t.projectId,
      t.taskId,
      t.id,
    ),
    uniqueIndex("artifacts_project_key_idx")
      .on(t.workspaceId, t.projectId, t.key)
      .where(sql`${t.projectId} is not null`),
    uniqueIndex("artifacts_workspace_key_idx")
      .on(t.workspaceId, t.key)
      .where(sql`${t.projectId} is null`),
    foreignKey({
      name: "artifacts_created_by_fk",
      columns: [t.createdBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    foreignKey({
      name: "artifacts_current_revision_fk",
      columns: [t.workspaceId, t.id, t.currentRevisionId],
      foreignColumns: [
        artifactRevisionsTable.workspaceId,
        artifactRevisionsTable.artifactId,
        artifactRevisionsTable.id,
      ],
    }).onDelete("no action"),
    check("artifacts_key_check", sql`length(btrim(${t.key})) > 0`),
    check("artifacts_kind_check", sql`length(btrim(${t.kind})) > 0`),
    check(
      "artifacts_scope_check",
      sql`${t.taskId} is null or ${t.projectId} is not null`,
    ),
  ],
);

export const artifactRevisionsTable = pgTable(
  "artifact_revisions",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    artifactId: text("artifact_id").notNull(),
    parentRevisionId: text("parent_revision_id"),
    revisionNo: integer("revision_no").notNull(),
    kind: text("kind").notNull(),
    schemaId: text("schema_id"),
    schemaVersion: text("schema_version"),
    mimeType: text("mime_type").notNull().default("text/markdown"),
    sha256: text("sha256").notNull(),
    bytes: bigint("bytes", { mode: "bigint" }).notNull(),
    contentText: text("content_text"),
    contentRef: text("content_ref"),
    gitRepoId: text("git_repo_id"),
    gitCommitSha: text("git_commit_sha"),
    gitRepoPath: text("git_repo_path"),
    gitBlobSha256: text("git_blob_sha256"),
    producerAttemptId: text("producer_attempt_id"),
    extractionStatus: text("extraction_status", {
      enum: ["not_applicable", "pending", "succeeded", "failed"],
    }).notNull(),
    extractorVersion: text("extractor_version"),
    extractedText: text("extracted_text"),
    extractedTextSha256: text("extracted_text_sha256"),
    extractedLineCount: integer("extracted_line_count"),
    extractionError: text("extraction_error"),
    legacyCandidateId: text("legacy_candidate_id"),
    createdBy: text("created_by"),
    createdBySnapshot: text("created_by_snapshot"),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("artifact_revisions_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "artifact_revisions_artifact_fk",
      columns: [t.workspaceId, t.artifactId],
      foreignColumns: [artifactsTable.workspaceId, artifactsTable.id],
    }).onDelete("cascade"),
    unique("artifact_revisions_artifact_id_uq").on(
      t.workspaceId,
      t.artifactId,
      t.id,
    ),
    unique("artifact_revisions_revision_no_uq").on(
      t.workspaceId,
      t.artifactId,
      t.revisionNo,
    ),
    foreignKey({
      name: "artifact_revisions_parent_revision_fk",
      columns: [t.workspaceId, t.artifactId, t.parentRevisionId],
      foreignColumns: [
        artifactRevisionsTable.workspaceId,
        artifactRevisionsTable.artifactId,
        artifactRevisionsTable.id,
      ],
    }).onDelete("no action"),
    foreignKey({
      name: "artifact_revisions_producer_attempt_fk",
      columns: [t.workspaceId, t.producerAttemptId],
      foreignColumns: [nodeAttemptsTable.workspaceId, nodeAttemptsTable.id],
    }).onDelete("set null"),
    foreignKey({
      name: "artifact_revisions_created_by_fk",
      columns: [t.createdBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    check("artifact_revisions_revision_no_check", sql`${t.revisionNo} >= 1`),
    check("artifact_revisions_kind_check", sql`length(btrim(${t.kind})) > 0`),
    check(
      "artifact_revisions_schema_id_check",
      sql`length(btrim(${t.schemaId})) > 0`,
    ),
    check(
      "artifact_revisions_schema_version_check",
      sql`length(btrim(${t.schemaVersion})) > 0`,
    ),
    check(
      "artifact_revisions_mime_type_check",
      sql`length(btrim(${t.mimeType})) > 0`,
    ),
    check(
      "artifact_revisions_sha256_check",
      sql`${t.sha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "artifact_revisions_content_ref_check",
      sql`length(btrim(${t.contentRef})) > 0`,
    ),
    check(
      "artifact_revisions_git_blob_sha256_check",
      sql`${t.gitBlobSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "artifact_revisions_extraction_status_check",
      sql`${t.extractionStatus} in ('not_applicable', 'pending', 'succeeded', 'failed')`,
    ),
    check(
      "artifact_revisions_extracted_text_sha256_check",
      sql`${t.extractedTextSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "artifact_revisions_extracted_line_count_check",
      sql`${t.extractedLineCount} >= 0`,
    ),
    check("artifact_revisions_bytes_check", sql`${t.bytes} >= 0`),
    check(
      "artifact_revisions_content_check",
      sql`${t.contentText} is not null or ${t.contentRef} is not null or ${t.kind} = 'code_candidate'`,
    ),
  ],
);

export const libraryDocumentsTable = pgTable(
  "library_documents",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    artifactId: text("artifact_id").notNull(),
    projectId: text("project_id"),
    libraryKind: text("library_kind", {
      enum: ["knowledge", "standard", "process"],
    }).notNull(),
    authority: text("authority", { enum: ["platform", "git"] }).notNull(),
    scope: text("scope", { enum: ["workspace", "project"] }).notNull(),
    title: text("title").notNull(),
    lifecycleState: text("lifecycle_state", {
      enum: ["draft", "in_review", "published", "superseded", "archived"],
    }).notNull(),
    verifiedAt: timestamp("verified_at", { mode: "date" }),
    verifiedBy: text("verified_by"),
    publishedRevisionId: text("published_revision_id"),
    repoId: text("repo_id"),
    targetRef: text("target_ref"),
    repoPath: text("repo_path"),
    lastSyncedCommitSha: text("last_synced_commit_sha"),
    mirrorStatus: text("mirror_status", {
      enum: ["none", "synced", "conflict", "missing", "error"],
    }).notNull(),
    mirrorError: text("mirror_error"),
    lastSyncedAt: timestamp("last_synced_at", { mode: "date" }),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .notNull()
      .default(utcNow)
      .$onUpdate(() => new Date()),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("library_documents_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "library_documents_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [workspaceTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "library_documents_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "library_documents_artifact_fk",
      columns: [t.workspaceId, t.artifactId],
      foreignColumns: [artifactsTable.workspaceId, artifactsTable.id],
    }).onDelete("cascade"),
    unique("library_documents_artifact_uq").on(t.workspaceId, t.artifactId),
    unique("library_documents_document_artifact_uq").on(
      t.workspaceId,
      t.id,
      t.artifactId,
    ),
    foreignKey({
      name: "library_documents_published_revision_fk",
      columns: [t.workspaceId, t.artifactId, t.publishedRevisionId],
      foreignColumns: [
        artifactRevisionsTable.workspaceId,
        artifactRevisionsTable.artifactId,
        artifactRevisionsTable.id,
      ],
    }).onDelete("no action"),
    foreignKey({
      name: "library_documents_created_by_fk",
      columns: [t.createdBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    foreignKey({
      name: "library_documents_verified_by_fk",
      columns: [t.verifiedBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    uniqueIndex("library_documents_git_target_idx")
      .on(t.workspaceId, t.repoId, t.targetRef, t.repoPath)
      .where(sql`${t.authority} = 'git'`),
    check(
      "library_documents_library_kind_check",
      sql`${t.libraryKind} in ('knowledge', 'standard', 'process')`,
    ),
    check(
      "library_documents_authority_check",
      sql`${t.authority} in ('platform', 'git')`,
    ),
    check(
      "library_documents_scope_check",
      sql`${t.scope} in ('workspace', 'project')`,
    ),
    check("library_documents_title_check", sql`length(btrim(${t.title})) > 0`),
    check(
      "library_documents_lifecycle_state_check",
      sql`${t.lifecycleState} in ('draft', 'in_review', 'published', 'superseded', 'archived')`,
    ),
    check(
      "library_documents_repo_id_check",
      sql`length(btrim(${t.repoId})) > 0`,
    ),
    check(
      "library_documents_target_ref_check",
      sql`length(btrim(${t.targetRef})) > 0`,
    ),
    check(
      "library_documents_repo_path_check",
      sql`length(btrim(${t.repoPath})) > 0`,
    ),
    check(
      "library_documents_mirror_status_check",
      sql`${t.mirrorStatus} in ('none', 'synced', 'conflict', 'missing', 'error')`,
    ),
    check(
      "library_documents_project_scope_check",
      sql`(${t.scope} = 'project') = (${t.projectId} is not null)`,
    ),
    check(
      "library_documents_git_source_check",
      sql`${t.authority} <> 'git' or num_nonnulls(${t.repoId}, ${t.targetRef}, ${t.repoPath}) = 3`,
    ),
    check(
      "library_documents_published_check",
      sql`${t.lifecycleState} <> 'published' or ${t.publishedRevisionId} is not null`,
    ),
  ],
);

export const libraryPublicationsTable = pgTable(
  "library_publications",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    documentId: text("document_id").notNull(),
    artifactId: text("artifact_id").notNull(),
    revisionId: text("revision_id").notNull(),
    seq: integer("seq").notNull(),
    fromState: text("from_state", {
      enum: ["draft", "in_review", "published", "superseded", "archived"],
    }),
    toState: text("to_state", {
      enum: ["draft", "in_review", "published", "superseded", "archived"],
    }).notNull(),
    actorUserId: text("actor_user_id"),
    actorSnapshot: jsonb("actor_snapshot").notNull(),
    reason: text("reason"),
    sourceRevisionId: text("source_revision_id"),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("library_publications_workspace_id_uq").on(t.workspaceId, t.id),
    unique("library_publications_seq_uq").on(
      t.workspaceId,
      t.documentId,
      t.seq,
    ),
    foreignKey({
      name: "library_publications_artifact_fk",
      columns: [t.workspaceId, t.documentId, t.artifactId],
      foreignColumns: [
        libraryDocumentsTable.workspaceId,
        libraryDocumentsTable.id,
        libraryDocumentsTable.artifactId,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "library_publications_revision_fk",
      columns: [t.workspaceId, t.artifactId, t.revisionId],
      foreignColumns: [
        artifactRevisionsTable.workspaceId,
        artifactRevisionsTable.artifactId,
        artifactRevisionsTable.id,
      ],
    }).onDelete("no action"),
    foreignKey({
      name: "library_publications_source_revision_fk",
      columns: [t.workspaceId, t.sourceRevisionId],
      foreignColumns: [
        artifactRevisionsTable.workspaceId,
        artifactRevisionsTable.id,
      ],
    }).onDelete("no action"),
    foreignKey({
      name: "library_publications_actor_user_fk",
      columns: [t.actorUserId],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    check("library_publications_seq_check", sql`${t.seq} >= 1`),
    check(
      "library_publications_from_state_check",
      sql`${t.fromState} in ('draft', 'in_review', 'published', 'superseded', 'archived')`,
    ),
    check(
      "library_publications_to_state_check",
      sql`${t.toState} in ('draft', 'in_review', 'published', 'superseded', 'archived')`,
    ),
  ],
);

export const workflowRevisionsTable = pgTable(
  "workflow_revisions",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    workflowKey: text("workflow_key").notNull(),
    version: integer("version").notNull(),
    libraryDocumentId: text("library_document_id").notNull(),
    libraryArtifactId: text("library_artifact_id").notNull(),
    libraryRevisionId: text("library_revision_id").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    graph: jsonb("graph").notNull(),
    digest: text("digest").notNull(),
    publishedBy: text("published_by"),
    publishedBySnapshot: text("published_by_snapshot").notNull(),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("workflow_revisions_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "workflow_revisions_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [workspaceTable.id],
    }).onDelete("cascade"),
    unique("workflow_revisions_version_uq").on(
      t.workspaceId,
      t.workflowKey,
      t.version,
    ),
    unique("workflow_revisions_library_revision_uq").on(
      t.workspaceId,
      t.libraryRevisionId,
    ),
    foreignKey({
      name: "workflow_revisions_library_artifact_fk",
      columns: [t.workspaceId, t.libraryDocumentId, t.libraryArtifactId],
      foreignColumns: [
        libraryDocumentsTable.workspaceId,
        libraryDocumentsTable.id,
        libraryDocumentsTable.artifactId,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "workflow_revisions_library_revision_fk",
      columns: [t.workspaceId, t.libraryArtifactId, t.libraryRevisionId],
      foreignColumns: [
        artifactRevisionsTable.workspaceId,
        artifactRevisionsTable.artifactId,
        artifactRevisionsTable.id,
      ],
    }).onDelete("no action"),
    foreignKey({
      name: "workflow_revisions_published_by_fk",
      columns: [t.publishedBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    check(
      "workflow_revisions_workflow_key_check",
      sql`${t.workflowKey} ~ '^[a-z][a-z0-9_-]{0,63}$'`,
    ),
    check("workflow_revisions_version_check", sql`${t.version} >= 1`),
    check(
      "workflow_revisions_digest_check",
      sql`${t.digest} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "workflow_revisions_published_by_snapshot_check",
      sql`length(btrim(${t.publishedBySnapshot})) > 0`,
    ),
    check(
      "workflow_revisions_schema_version_check",
      sql`${t.schemaVersion} = 2`,
    ),
  ],
);

export const workflowInstancesTable = pgTable(
  "workflow_instances",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    taskId: text("task_id").notNull(),
    workflowRevisionId: text("workflow_revision_id").notNull(),
    currentNodeKey: text("current_node_key"),
    stage: text("stage", {
      enum: [
        "backlog",
        "ready",
        "in_progress",
        "in_review",
        "waiting_acceptance",
        "done",
      ],
    }).notNull(),
    disposition: text("disposition", {
      enum: ["normal", "blocked", "cancelled"],
    }).notNull(),
    dispositionReason: text("disposition_reason"),
    statusRevision: integer("status_revision").notNull().default(0),
    currentCandidateArtifactId: text("current_candidate_artifact_id"),
    currentCandidateRevisionId: text("current_candidate_revision_id"),
    reworkCounts: jsonb("rework_counts").notNull().default({}),
    closedAt: timestamp("closed_at", { mode: "date" }),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .notNull()
      .default(utcNow)
      .$onUpdate(() => new Date()),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("workflow_instances_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "workflow_instances_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "workflow_instances_task_fk",
      columns: [t.projectId, t.taskId],
      foreignColumns: [taskTable.projectId, taskTable.id],
    }).onDelete("cascade"),
    unique("workflow_instances_task_id_uq").on(
      t.workspaceId,
      t.projectId,
      t.taskId,
      t.id,
    ),
    foreignKey({
      name: "workflow_instances_workflow_revision_fk",
      columns: [t.workspaceId, t.workflowRevisionId],
      foreignColumns: [
        workflowRevisionsTable.workspaceId,
        workflowRevisionsTable.id,
      ],
    }).onDelete("no action"),
    uniqueIndex("workflow_instances_open_idx")
      .on(t.workspaceId, t.projectId, t.taskId)
      .where(sql`${t.closedAt} is null`),
    foreignKey({
      name: "workflow_instances_task_artifact_fk",
      columns: [
        t.workspaceId,
        t.projectId,
        t.taskId,
        t.currentCandidateArtifactId,
      ],
      foreignColumns: [
        artifactsTable.workspaceId,
        artifactsTable.projectId,
        artifactsTable.taskId,
        artifactsTable.id,
      ],
    }).onDelete("no action"),
    foreignKey({
      name: "workflow_instances_current_candidate_revision_fk",
      columns: [
        t.workspaceId,
        t.currentCandidateArtifactId,
        t.currentCandidateRevisionId,
      ],
      foreignColumns: [
        artifactRevisionsTable.workspaceId,
        artifactRevisionsTable.artifactId,
        artifactRevisionsTable.id,
      ],
    }).onDelete("no action"),
    foreignKey({
      name: "workflow_instances_created_by_fk",
      columns: [t.createdBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    check(
      "workflow_instances_current_node_key_check",
      sql`length(btrim(${t.currentNodeKey})) > 0`,
    ),
    check(
      "workflow_instances_stage_check",
      sql`${t.stage} in ('backlog', 'ready', 'in_progress', 'in_review', 'waiting_acceptance', 'done')`,
    ),
    check(
      "workflow_instances_disposition_check",
      sql`${t.disposition} in ('normal', 'blocked', 'cancelled')`,
    ),
    check(
      "workflow_instances_status_revision_check",
      sql`${t.statusRevision} >= 0`,
    ),
    check(
      "workflow_instances_candidate_pair_check",
      sql`(${t.currentCandidateArtifactId} is null) = (${t.currentCandidateRevisionId} is null)`,
    ),
  ],
);

export const nodeAttemptsTable = pgTable(
  "node_attempts",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    taskId: text("task_id").notNull(),
    instanceId: text("instance_id").notNull(),
    roleRevisionId: text("role_revision_id").notNull(),
    backendProfileId: text("backend_profile_id").notNull(),
    nodeKey: text("node_key").notNull(),
    attemptNo: integer("attempt_no").notNull(),
    fence: integer("fence").notNull(),
    state: text("state", {
      enum: [
        "queued",
        "running",
        "stopping",
        "reconcile_required",
        "succeeded",
        "failed",
        "cancelled",
        "timed_out",
      ],
    }).notNull(),
    actualBackendSnapshot: jsonb("actual_backend_snapshot").notNull(),
    billingOwner: jsonb("billing_owner").notNull(),
    grantedCapabilities: text("granted_capabilities")
      .array()
      .$type<RoleCapability[]>()
      .notNull(),
    dataBoundary: text("data_boundary", {
      enum: ["local_only", "org_approved_cloud", "personal_cloud"],
    }).notNull(),
    executionRef: text("execution_ref"),
    leaseExpiresAt: timestamp("lease_expires_at", { mode: "date" }),
    releasedAt: timestamp("released_at", { mode: "date" }),
    releaseEvidence: jsonb("release_evidence"),
    usage: jsonb("usage"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    initiatedBy: text("initiated_by"),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .notNull()
      .default(utcNow)
      .$onUpdate(() => new Date()),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("node_attempts_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "node_attempts_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "node_attempts_task_fk",
      columns: [t.projectId, t.taskId],
      foreignColumns: [taskTable.projectId, taskTable.id],
    }).onDelete("cascade"),
    unique("node_attempts_task_id_uq").on(
      t.workspaceId,
      t.projectId,
      t.taskId,
      t.id,
    ),
    foreignKey({
      name: "node_attempts_instance_fk",
      columns: [t.workspaceId, t.projectId, t.taskId, t.instanceId],
      foreignColumns: [
        workflowInstancesTable.workspaceId,
        workflowInstancesTable.projectId,
        workflowInstancesTable.taskId,
        workflowInstancesTable.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "node_attempts_role_revision_fk",
      columns: [t.workspaceId, t.roleRevisionId],
      foreignColumns: [roleRevisionsTable.workspaceId, roleRevisionsTable.id],
    }).onDelete("no action"),
    foreignKey({
      name: "node_attempts_backend_profile_fk",
      columns: [t.workspaceId, t.backendProfileId],
      foreignColumns: [
        backendProfilesTable.workspaceId,
        backendProfilesTable.id,
      ],
    }).onDelete("no action"),
    unique("node_attempts_attempt_no_uq").on(
      t.workspaceId,
      t.instanceId,
      t.nodeKey,
      t.attemptNo,
    ),
    unique("node_attempts_instance_id_uq").on(
      t.workspaceId,
      t.instanceId,
      t.id,
    ),
    uniqueIndex("node_attempts_unreleased_idx")
      .on(t.workspaceId, t.projectId, t.taskId)
      .where(sql`${t.releasedAt} is null`),
    foreignKey({
      name: "node_attempts_initiated_by_fk",
      columns: [t.initiatedBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    check("node_attempts_node_key_check", sql`length(btrim(${t.nodeKey})) > 0`),
    check("node_attempts_attempt_no_check", sql`${t.attemptNo} >= 1`),
    check("node_attempts_fence_check", sql`${t.fence} >= 1`),
    check(
      "node_attempts_state_check",
      sql`${t.state} in ('queued', 'running', 'stopping', 'reconcile_required', 'succeeded', 'failed', 'cancelled', 'timed_out')`,
    ),
    check(
      "node_attempts_granted_capabilities_check",
      sql`orbyt_v2_capabilities_valid(${t.grantedCapabilities})`,
    ),
    check(
      "node_attempts_data_boundary_check",
      sql`${t.dataBoundary} in ('local_only', 'org_approved_cloud', 'personal_cloud')`,
    ),
    check(
      "node_attempts_release_check",
      sql`(${t.state} in ('queued', 'running', 'stopping', 'reconcile_required')) = (${t.releasedAt} is null)`,
    ),
  ],
);

export const attemptPortsTable = pgTable(
  "attempt_ports",
  {
    workspaceId: text("workspace_id").notNull(),
    attemptId: text("attempt_id").notNull(),
    direction: text("direction", { enum: ["in", "out"] }).notNull(),
    portKey: text("port_key").notNull(),
    ordinal: integer("ordinal").notNull(),
    artifactRevisionId: text("artifact_revision_id").notNull(),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({
      columns: [t.workspaceId, t.attemptId, t.direction, t.portKey, t.ordinal],
    }),
    foreignKey({
      name: "attempt_ports_attempt_fk",
      columns: [t.workspaceId, t.attemptId],
      foreignColumns: [nodeAttemptsTable.workspaceId, nodeAttemptsTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "attempt_ports_artifact_revision_fk",
      columns: [t.workspaceId, t.artifactRevisionId],
      foreignColumns: [
        artifactRevisionsTable.workspaceId,
        artifactRevisionsTable.id,
      ],
    }).onDelete("no action"),
    check(
      "attempt_ports_direction_check",
      sql`${t.direction} in ('in', 'out')`,
    ),
    check("attempt_ports_port_key_check", sql`length(btrim(${t.portKey})) > 0`),
    check("attempt_ports_ordinal_check", sql`${t.ordinal} >= 0`),
  ],
);

export const contextManifestsTable = pgTable(
  "context_manifests",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    roleRevisionId: text("role_revision_id"),
    backendProfileId: text("backend_profile_id").notNull(),
    attemptId: text("attempt_id"),
    sessionId: text("session_id"),
    turnNo: integer("turn_no"),
    manifestDigest: text("manifest_digest").notNull(),
    policyVersion: integer("policy_version").notNull(),
    budget: jsonb("budget").notNull(),
    orderedEntries: jsonb("ordered_entries").notNull(),
    permittedRevisionIds: text("permitted_revision_ids")
      .array()
      .notNull()
      .default([]),
    dataDestination: text("data_destination", {
      enum: ["local_only", "org_approved_cloud", "personal_cloud"],
    }).notNull(),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("context_manifests_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "context_manifests_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [workspaceTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "context_manifests_role_revision_fk",
      columns: [t.workspaceId, t.roleRevisionId],
      foreignColumns: [roleRevisionsTable.workspaceId, roleRevisionsTable.id],
    }).onDelete("no action"),
    foreignKey({
      name: "context_manifests_backend_profile_fk",
      columns: [t.workspaceId, t.backendProfileId],
      foreignColumns: [
        backendProfilesTable.workspaceId,
        backendProfilesTable.id,
      ],
    }).onDelete("no action"),
    foreignKey({
      name: "context_manifests_attempt_fk",
      columns: [t.workspaceId, t.attemptId],
      foreignColumns: [nodeAttemptsTable.workspaceId, nodeAttemptsTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "context_manifests_session_fk",
      columns: [t.sessionId],
      foreignColumns: [chatSessionsTable.sessionId],
    }).onDelete("cascade"),
    uniqueIndex("context_manifests_attempt_idx")
      .on(t.workspaceId, t.attemptId)
      .where(sql`${t.attemptId} is not null`),
    uniqueIndex("context_manifests_turn_idx")
      .on(t.workspaceId, t.sessionId, t.turnNo)
      .where(sql`${t.sessionId} is not null`),
    check("context_manifests_turn_no_check", sql`${t.turnNo} >= 1`),
    check(
      "context_manifests_manifest_digest_check",
      sql`${t.manifestDigest} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "context_manifests_policy_version_check",
      sql`${t.policyVersion} >= 1`,
    ),
    check(
      "context_manifests_data_destination_check",
      sql`${t.dataDestination} in ('local_only', 'org_approved_cloud', 'personal_cloud')`,
    ),
    check(
      "context_manifests_owner_check",
      sql`num_nonnulls(${t.attemptId}, ${t.sessionId}) = 1 and (${t.sessionId} is null) = (${t.turnNo} is null)`,
    ),
  ],
);

export const contextReadsTable = pgTable(
  "context_reads",
  {
    workspaceId: text("workspace_id").notNull(),
    manifestId: text("manifest_id").notNull(),
    seq: integer("seq").notNull(),
    artifactRevisionId: text("artifact_revision_id").notNull(),
    section: text("section"),
    fragmentSha256: text("fragment_sha256").notNull(),
    bytes: integer("bytes").notNull(),
    deliveredAt: timestamp("delivered_at", { mode: "date" })
      .notNull()
      .default(utcNow),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ columns: [t.workspaceId, t.manifestId, t.seq] }),
    foreignKey({
      name: "context_reads_manifest_fk",
      columns: [t.workspaceId, t.manifestId],
      foreignColumns: [
        contextManifestsTable.workspaceId,
        contextManifestsTable.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "context_reads_artifact_revision_fk",
      columns: [t.workspaceId, t.artifactRevisionId],
      foreignColumns: [
        artifactRevisionsTable.workspaceId,
        artifactRevisionsTable.id,
      ],
    }).onDelete("no action"),
    check("context_reads_seq_check", sql`${t.seq} >= 1`),
    check(
      "context_reads_fragment_sha256_check",
      sql`${t.fragmentSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check("context_reads_bytes_check", sql`${t.bytes} >= 0`),
  ],
);

export const workflowEventsTable = pgTable(
  "workflow_events",
  {
    workspaceId: text("workspace_id").notNull(),
    instanceId: text("instance_id").notNull(),
    seq: integer("seq").notNull(),
    eventKey: text("event_key").notNull(),
    attemptId: text("attempt_id"),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    actorChain: jsonb("actor_chain").notNull(),
    occurredAt: timestamp("occurred_at", { mode: "date" })
      .notNull()
      .default(utcNow),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ columns: [t.workspaceId, t.instanceId, t.seq] }),
    unique("workflow_events_event_key_uq").on(
      t.workspaceId,
      t.instanceId,
      t.eventKey,
    ),
    foreignKey({
      name: "workflow_events_instance_fk",
      columns: [t.workspaceId, t.instanceId],
      foreignColumns: [
        workflowInstancesTable.workspaceId,
        workflowInstancesTable.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "workflow_events_attempt_fk",
      columns: [t.workspaceId, t.instanceId, t.attemptId],
      foreignColumns: [
        nodeAttemptsTable.workspaceId,
        nodeAttemptsTable.instanceId,
        nodeAttemptsTable.id,
      ],
    }).onDelete("set null"),
    check("workflow_events_seq_check", sql`${t.seq} >= 1`),
    check(
      "workflow_events_event_key_check",
      sql`length(btrim(${t.eventKey})) > 0`,
    ),
    check("workflow_events_type_check", sql`length(btrim(${t.type})) > 0`),
  ],
);

export const reviewEvidenceTable = pgTable(
  "review_evidence",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    taskId: text("task_id").notNull(),
    attemptId: text("attempt_id").notNull(),
    subjectArtifactId: text("subject_artifact_id").notNull(),
    subjectRevisionId: text("subject_revision_id").notNull(),
    kind: text("kind", { enum: ["review", "qa"] }).notNull(),
    verdict: text("verdict", {
      enum: [
        "approve",
        "request_changes",
        "pass",
        "fail",
        "parse_failed",
        "failed",
      ],
    }).notNull(),
    p0Count: integer("p0_count").notNull().default(0),
    p1Count: integer("p1_count").notNull().default(0),
    p2Count: integer("p2_count").notNull().default(0),
    findings: jsonb("findings").notNull(),
    isolationProof: jsonb("isolation_proof").notNull(),
    evidenceRefs: jsonb("evidence_refs").notNull().default([]),
    isIndependent: boolean("is_independent").notNull(),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("review_evidence_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "review_evidence_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "review_evidence_task_fk",
      columns: [t.projectId, t.taskId],
      foreignColumns: [taskTable.projectId, taskTable.id],
    }).onDelete("cascade"),
    unique("review_evidence_task_id_uq").on(
      t.workspaceId,
      t.projectId,
      t.taskId,
      t.id,
    ),
    foreignKey({
      name: "review_evidence_attempt_fk",
      columns: [t.workspaceId, t.projectId, t.taskId, t.attemptId],
      foreignColumns: [
        nodeAttemptsTable.workspaceId,
        nodeAttemptsTable.projectId,
        nodeAttemptsTable.taskId,
        nodeAttemptsTable.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "review_evidence_task_artifact_fk",
      columns: [t.workspaceId, t.projectId, t.taskId, t.subjectArtifactId],
      foreignColumns: [
        artifactsTable.workspaceId,
        artifactsTable.projectId,
        artifactsTable.taskId,
        artifactsTable.id,
      ],
    }).onDelete("no action"),
    foreignKey({
      name: "review_evidence_subject_revision_fk",
      columns: [t.workspaceId, t.subjectArtifactId, t.subjectRevisionId],
      foreignColumns: [
        artifactRevisionsTable.workspaceId,
        artifactRevisionsTable.artifactId,
        artifactRevisionsTable.id,
      ],
    }).onDelete("no action"),
    unique("review_evidence_subject_uq").on(
      t.workspaceId,
      t.attemptId,
      t.kind,
      t.subjectRevisionId,
    ),
    check("review_evidence_kind_check", sql`${t.kind} in ('review', 'qa')`),
    check(
      "review_evidence_verdict_check",
      sql`((${t.kind} = 'review' and ${t.verdict} in ('approve', 'request_changes', 'parse_failed', 'failed')) or (${t.kind} = 'qa' and ${t.verdict} in ('pass', 'fail', 'parse_failed', 'failed')))`,
    ),
    check("review_evidence_p0_count_check", sql`${t.p0Count} >= 0`),
    check("review_evidence_p1_count_check", sql`${t.p1Count} >= 0`),
    check("review_evidence_p2_count_check", sql`${t.p2Count} >= 0`),
    check(
      "review_evidence_approval_check",
      sql`${t.verdict} not in ('approve', 'pass') or (${t.isIndependent} and ${t.p0Count} = 0)`,
    ),
  ],
);

export const acceptanceDecisionsTable = pgTable(
  "acceptance_decisions",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    taskId: text("task_id").notNull(),
    instanceId: text("instance_id").notNull(),
    candidateArtifactId: text("candidate_artifact_id").notNull(),
    candidateRevisionId: text("candidate_revision_id").notNull(),
    decision: text("decision", { enum: ["approved", "rejected"] }).notNull(),
    expectedStatusRevision: integer("expected_status_revision").notNull(),
    actorUserId: text("actor_user_id"),
    actorSnapshot: jsonb("actor_snapshot").notNull(),
    reason: text("reason"),
    commandId: text("command_id").notNull(),
    fromStage: text("from_stage", {
      enum: [
        "backlog",
        "ready",
        "in_progress",
        "in_review",
        "waiting_acceptance",
        "done",
      ],
    }).notNull(),
    toStage: text("to_stage", {
      enum: [
        "backlog",
        "ready",
        "in_progress",
        "in_review",
        "waiting_acceptance",
        "done",
      ],
    }).notNull(),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("acceptance_decisions_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "acceptance_decisions_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "acceptance_decisions_task_fk",
      columns: [t.projectId, t.taskId],
      foreignColumns: [taskTable.projectId, taskTable.id],
    }).onDelete("cascade"),
    unique("acceptance_decisions_task_id_uq").on(
      t.workspaceId,
      t.projectId,
      t.taskId,
      t.id,
    ),
    foreignKey({
      name: "acceptance_decisions_instance_fk",
      columns: [t.workspaceId, t.projectId, t.taskId, t.instanceId],
      foreignColumns: [
        workflowInstancesTable.workspaceId,
        workflowInstancesTable.projectId,
        workflowInstancesTable.taskId,
        workflowInstancesTable.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "acceptance_decisions_task_artifact_fk",
      columns: [t.workspaceId, t.projectId, t.taskId, t.candidateArtifactId],
      foreignColumns: [
        artifactsTable.workspaceId,
        artifactsTable.projectId,
        artifactsTable.taskId,
        artifactsTable.id,
      ],
    }).onDelete("no action"),
    foreignKey({
      name: "acceptance_decisions_candidate_revision_fk",
      columns: [t.workspaceId, t.candidateArtifactId, t.candidateRevisionId],
      foreignColumns: [
        artifactRevisionsTable.workspaceId,
        artifactRevisionsTable.artifactId,
        artifactRevisionsTable.id,
      ],
    }).onDelete("no action"),
    foreignKey({
      name: "acceptance_decisions_actor_user_fk",
      columns: [t.actorUserId],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    unique("acceptance_decisions_command_uq").on(t.workspaceId, t.commandId),
    unique("acceptance_decisions_status_revision_uq").on(
      t.workspaceId,
      t.instanceId,
      t.expectedStatusRevision,
    ),
    check(
      "acceptance_decisions_decision_check",
      sql`${t.decision} in ('approved', 'rejected')`,
    ),
    check(
      "acceptance_decisions_expected_status_revision_check",
      sql`${t.expectedStatusRevision} >= 0`,
    ),
    check(
      "acceptance_decisions_command_id_check",
      sql`length(btrim(${t.commandId})) > 0`,
    ),
    check(
      "acceptance_decisions_from_stage_check",
      sql`${t.fromStage} in ('backlog', 'ready', 'in_progress', 'in_review', 'waiting_acceptance', 'done')`,
    ),
    check(
      "acceptance_decisions_to_stage_check",
      sql`${t.toStage} in ('backlog', 'ready', 'in_progress', 'in_review', 'waiting_acceptance', 'done')`,
    ),
    check(
      "acceptance_decisions_reason_check",
      sql`${t.decision} = 'approved' or (${t.reason} is not null and length(btrim(${t.reason})) > 0)`,
    ),
  ],
);

export const pendingActionsTable = pgTable(
  "pending_actions",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id"),
    sessionId: text("session_id"),
    initiatorUserId: text("initiator_user_id"),
    initiatorAuthKind: text("initiator_auth_kind"),
    initiatorCredentialId: text("initiator_credential_id"),
    requestPrincipalKey: text("request_principal_key").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    command: text("command").notNull(),
    policyTier: text("policy_tier", { enum: ["ask"] }).notNull(),
    policyVersion: integer("policy_version").notNull(),
    canonicalPayload: jsonb("canonical_payload").notNull(),
    payloadHash: text("payload_hash").notNull(),
    targetFingerprint: text("target_fingerprint").notNull(),
    previewSummary: jsonb("preview_summary").notNull().default({}),
    status: text("status", {
      enum: [
        "pending",
        "confirmed",
        "cancelled",
        "expired",
        "conflict",
        "superseded",
      ],
    }).notNull(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { mode: "date" }),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    resolutionNote: text("resolution_note"),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .notNull()
      .default(utcNow)
      .$onUpdate(() => new Date()),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("pending_actions_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "pending_actions_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [workspaceTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "pending_actions_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "pending_actions_session_fk",
      columns: [t.sessionId],
      foreignColumns: [chatSessionsTable.sessionId],
    }).onDelete("set null"),
    foreignKey({
      name: "pending_actions_initiator_user_fk",
      columns: [t.initiatorUserId],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    foreignKey({
      name: "pending_actions_decided_by_fk",
      columns: [t.decidedBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    unique("pending_actions_idempotency_uq").on(
      t.workspaceId,
      t.requestPrincipalKey,
      t.idempotencyKey,
    ),
    index("pending_actions_pending_idx")
      .on(t.workspaceId, t.expiresAt)
      .where(sql`${t.status} = 'pending'`),
    check(
      "pending_actions_request_principal_key_check",
      sql`length(btrim(${t.requestPrincipalKey})) > 0`,
    ),
    check(
      "pending_actions_idempotency_key_check",
      sql`length(btrim(${t.idempotencyKey})) > 0`,
    ),
    check(
      "pending_actions_command_check",
      sql`length(btrim(${t.command})) > 0`,
    ),
    check("pending_actions_initiator_auth_kind_check", sql`${t.initiatorAuthKind} in ('human_interactive', 'api_key', 'device_session', 'mcp_oauth', 'impersonated')`),
    check("pending_actions_policy_tier_check", sql`${t.policyTier} in ('ask')`),
    check("pending_actions_policy_version_check", sql`${t.policyVersion} >= 1`),
    check(
      "pending_actions_payload_hash_check",
      sql`${t.payloadHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "pending_actions_target_fingerprint_check",
      sql`length(btrim(${t.targetFingerprint})) > 0`,
    ),
    check(
      "pending_actions_status_check",
      sql`${t.status} in ('pending', 'confirmed', 'cancelled', 'expired', 'conflict', 'superseded')`,
    ),
  ],
);

export const commandReceiptsTable = pgTable(
  "command_receipts",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    pendingActionId: text("pending_action_id"),
    command: text("command").notNull(),
    principalKey: text("principal_key").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    actorChain: jsonb("actor_chain").notNull(),
    resultRef: jsonb("result_ref").notNull(),
    committedAt: timestamp("committed_at", { mode: "date" })
      .notNull()
      .default(utcNow),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("command_receipts_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "command_receipts_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [workspaceTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "command_receipts_pending_action_fk",
      columns: [t.workspaceId, t.pendingActionId],
      foreignColumns: [pendingActionsTable.workspaceId, pendingActionsTable.id],
    }).onDelete("set null"),
    unique("command_receipts_idempotency_uq").on(
      t.workspaceId,
      t.principalKey,
      t.idempotencyKey,
    ),
    uniqueIndex("command_receipts_pending_action_idx")
      .on(t.workspaceId, t.pendingActionId)
      .where(sql`${t.pendingActionId} is not null`),
    check(
      "command_receipts_command_check",
      sql`length(btrim(${t.command})) > 0`,
    ),
    check(
      "command_receipts_principal_key_check",
      sql`length(btrim(${t.principalKey})) > 0`,
    ),
    check(
      "command_receipts_idempotency_key_check",
      sql`length(btrim(${t.idempotencyKey})) > 0`,
    ),
    check(
      "command_receipts_request_hash_check",
      sql`${t.requestHash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const commandOutboxTable = pgTable(
  "command_outbox",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    receiptId: text("receipt_id").notNull(),
    effectKey: text("effect_key").notNull(),
    kind: text("kind").notNull(),
    payloadRef: jsonb("payload_ref").notNull(),
    state: text("state", {
      enum: [
        "pending",
        "dispatched",
        "reconcile_required",
        "succeeded",
        "failed",
      ],
    }).notNull(),
    leaseUntil: timestamp("lease_until", { mode: "date" }),
    providerRef: text("provider_ref"),
    errorCode: text("error_code"),
    attemptCount: integer("attempt_count").notNull().default(0),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .notNull()
      .default(utcNow)
      .$onUpdate(() => new Date()),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("command_outbox_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "command_outbox_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [workspaceTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "command_outbox_receipt_fk",
      columns: [t.workspaceId, t.receiptId],
      foreignColumns: [
        commandReceiptsTable.workspaceId,
        commandReceiptsTable.id,
      ],
    }).onDelete("cascade"),
    unique("command_outbox_effect_uq").on(
      t.workspaceId,
      t.receiptId,
      t.effectKey,
    ),
    index("command_outbox_dispatch_idx")
      .on(t.workspaceId, t.state, t.leaseUntil)
      .where(
        sql`${t.state} in ('pending', 'dispatched', 'reconcile_required')`,
      ),
    check(
      "command_outbox_effect_key_check",
      sql`length(btrim(${t.effectKey})) > 0`,
    ),
    check("command_outbox_kind_check", sql`length(btrim(${t.kind})) > 0`),
    check(
      "command_outbox_state_check",
      sql`${t.state} in ('pending', 'dispatched', 'reconcile_required', 'succeeded', 'failed')`,
    ),
    check("command_outbox_attempt_count_check", sql`${t.attemptCount} >= 0`),
  ],
);

export const dependencyContractsTable = pgTable(
  "dependency_contracts",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    upstreamTaskId: text("upstream_task_id").notNull(),
    downstreamTaskId: text("downstream_task_id").notNull(),
    outputPort: text("output_port").notNull(),
    unlockOn: text("unlock_on", {
      enum: ["artifact_accepted", "pr_merged"],
    }).notNull(),
    repoId: text("repo_id"),
    targetRef: text("target_ref"),
    legacyRelationId: text("legacy_relation_id"),
    status: text("status", {
      enum: ["active", "satisfied", "superseded", "cancelled"],
    }).notNull(),
    satisfiedRevisionId: text("satisfied_revision_id"),
    satisfiedAt: timestamp("satisfied_at", { mode: "date" }),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { mode: "date" })
      .notNull()
      .default(utcNow),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .notNull()
      .default(utcNow)
      .$onUpdate(() => new Date()),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("dependency_contracts_workspace_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "dependency_contracts_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "dependency_contracts_upstream_task_fk",
      columns: [t.projectId, t.upstreamTaskId],
      foreignColumns: [taskTable.projectId, taskTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "dependency_contracts_downstream_task_fk",
      columns: [t.projectId, t.downstreamTaskId],
      foreignColumns: [taskTable.projectId, taskTable.id],
    }).onDelete("cascade"),
    uniqueIndex("dependency_contracts_edge_uq").on(
      t.workspaceId,
      t.projectId,
      t.upstreamTaskId,
      t.downstreamTaskId,
      t.outputPort,
      t.unlockOn,
    ).where(sql`${t.status} in ('active', 'satisfied')`),
    foreignKey({
      name: "dependency_contracts_satisfied_revision_fk",
      columns: [t.workspaceId, t.satisfiedRevisionId],
      foreignColumns: [
        artifactRevisionsTable.workspaceId,
        artifactRevisionsTable.id,
      ],
    }).onDelete("no action"),
    foreignKey({
      name: "dependency_contracts_legacy_relation_fk",
      columns: [t.legacyRelationId],
      foreignColumns: [taskRelationTable.id],
    }).onDelete("set null"),
    foreignKey({
      name: "dependency_contracts_created_by_fk",
      columns: [t.createdBy],
      foreignColumns: [userTable.id],
    }).onDelete("set null"),
    check(
      "dependency_contracts_output_port_check",
      sql`length(btrim(${t.outputPort})) > 0`,
    ),
    check(
      "dependency_contracts_unlock_on_check",
      sql`${t.unlockOn} in ('artifact_accepted', 'pr_merged')`,
    ),
    check(
      "dependency_contracts_repo_id_check",
      sql`length(btrim(${t.repoId})) > 0`,
    ),
    check(
      "dependency_contracts_target_ref_check",
      sql`length(btrim(${t.targetRef})) > 0`,
    ),
    check(
      "dependency_contracts_status_check",
      sql`${t.status} in ('active', 'satisfied', 'superseded', 'cancelled')`,
    ),
    check(
      "dependency_contracts_tasks_check",
      sql`${t.upstreamTaskId} <> ${t.downstreamTaskId}`,
    ),
    check(
      "dependency_contracts_merge_target_check",
      sql`${t.unlockOn} <> 'pr_merged' or (${t.repoId} is not null and ${t.targetRef} is not null)`,
    ),
    check(
      "dependency_contracts_satisfaction_check",
      sql`(${t.status} = 'satisfied') = (${t.satisfiedAt} is not null) and (${t.status} = 'satisfied') = (${t.satisfiedRevisionId} is not null)`,
    ),
  ],
);
