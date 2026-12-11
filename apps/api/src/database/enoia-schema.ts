import { createId } from "@paralleldrive/cuid2";
import type { ReworkContext, WorkflowConfig, WorkflowRole } from "@enoia/workflow-engine";
import { sql } from "drizzle-orm";
import {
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
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import {
  columnTable,
  projectTable,
  taskTable,
  userTable,
  workspaceTable,
} from "./schema";
import { utcNow } from "./utc-now";

export const runtimeNodesTable = pgTable(
  "runtime_nodes",
  {
    nodeId: text("node_id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaceTable.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    visibility: text("visibility", {
      enum: ["team", "personal", "shared"],
    }).notNull(),
    deploymentKind: text("deployment_kind", { enum: ["managed", "local"] })
      .notNull()
      .default("local"),
    platformOs: text("platform_os"),
    platformArch: text("platform_arch"),
    agents: jsonb("agents").$type<string[]>().notNull().default([]),
    repoIds: jsonb("repo_ids").$type<string[]>().notNull().default([]),
    maxConcurrency: integer("max_concurrency").notNull().default(1),
    activeRunCount: integer("active_run_count").notNull().default(0),
    sessionEpoch: integer("session_epoch").notNull().default(0),
    lastSeenAt: timestamp("last_seen_at", { mode: "date" }),
    status: text("status", {
      enum: ["online", "offline", "draining", "revoked"],
    })
      .notNull()
      .default("offline"),
    tokenId: text("token_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    revokedAt: timestamp("revoked_at", { mode: "date" }),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(utcNow)
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .default(utcNow)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("runtime_nodes_token_id_unique").on(table.tokenId),
    index("runtime_nodes_workspace_last_seen_idx").on(
      table.workspaceId,
      table.lastSeenAt,
    ),
    index("runtime_nodes_workspace_status_idx").on(
      table.workspaceId,
      table.status,
    ),
    check(
      "runtime_nodes_visibility_check",
      sql`${table.visibility} in ('team', 'personal', 'shared')`,
    ),
    check(
      "runtime_nodes_deployment_kind_check",
      sql`${table.deploymentKind} in ('managed', 'local')`,
    ),
    check(
      "runtime_nodes_status_check",
      sql`${table.status} in ('online', 'offline', 'draining', 'revoked')`,
    ),
    check(
      "runtime_nodes_agents_check",
      sql`case when jsonb_typeof(${table.agents}) = 'array' then not jsonb_path_exists(${table.agents}, 'strict $[*] ? (@.type() != "string")') else false end`,
    ),
    check(
      "runtime_nodes_repo_ids_check",
      sql`case when jsonb_typeof(${table.repoIds}) = 'array' then not jsonb_path_exists(${table.repoIds}, 'strict $[*] ? (@.type() != "string")') else false end`,
    ),
    check(
      "runtime_nodes_max_concurrency_check",
      sql`${table.maxConcurrency} >= 1`,
    ),
    check(
      "runtime_nodes_active_run_count_check",
      sql`${table.activeRunCount} >= 0`,
    ),
    check("runtime_nodes_session_epoch_check", sql`${table.sessionEpoch} >= 0`),
  ],
);

export const ticketRunsTable = pgTable(
  "ticket_runs",
  {
    runId: text("run_id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaceTable.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    taskId: text("task_id")
      .notNull()
      .references(() => taskTable.id, { onDelete: "cascade" }),
    nodeId: text("node_id").references(() => runtimeNodesTable.nodeId, {
      onDelete: "set null",
    }),
    initiatedBy: text("initiated_by")
      .notNull()
      .references(() => userTable.id),
    role: text("role", {
      enum: ["architect", "developer", "reviewer", "qa"],
    }).notNull(),
    snapshot: jsonb("snapshot").notNull(),
    status: text("status", {
      enum: [
        "queued",
        "offered",
        "running",
        "interrupted",
        "reconcile_required",
        "succeeded",
        "failed",
        "cancelled",
        "timed_out",
      ],
    })
      .notNull()
      .default("queued"),
    fence: integer("fence").notNull().default(0),
    leaseExpiresAt: timestamp("lease_expires_at", { mode: "date" }),
    releasedAt: timestamp("released_at", { mode: "date" }),
    releaseReason: text("release_reason"),
    releaseEvidence: jsonb("release_evidence"),
    localExecId: text("local_exec_id"),
    acpSessionId: text("acp_session_id"),
    resolvedAgent: text("resolved_agent"),
    candidateId: text("candidate_id").references((): AnyPgColumn => taskCandidatesTable.candidateId, { onDelete: "set null" }),
    heterogeneousFallback: boolean("heterogeneous_fallback").notNull().default(false),
    reportedLastSeq: integer("reported_last_seq"),
    lastAckedSeq: integer("last_acked_seq").notNull().default(0),
    resultSummary: jsonb("result_summary"),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(utcNow)
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .default(utcNow)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "ticket_runs_workspace_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    uniqueIndex("ticket_runs_unreleased_task_unique")
      .on(table.taskId)
      .where(sql`${table.releasedAt} is null`),
    index("ticket_runs_workspace_status_idx").on(
      table.workspaceId,
      table.status,
    ),
    index("ticket_runs_task_created_idx").on(
      table.taskId,
      table.createdAt.desc(),
      table.runId.desc(),
    ),
    index("ticket_runs_unreleased_node_status_idx")
      .on(table.nodeId, table.status)
      .where(sql`${table.releasedAt} is null`),
    check(
      "ticket_runs_role_check",
      sql`${table.role} in ('architect', 'developer', 'reviewer', 'qa')`,
    ),
    check(
      "ticket_runs_status_check",
      sql`${table.status} in ('queued', 'offered', 'running', 'interrupted', 'reconcile_required', 'succeeded', 'failed', 'cancelled', 'timed_out')`,
    ),
    check("ticket_runs_fence_check", sql`${table.fence} >= 0`),
    check("ticket_runs_reported_last_seq_check", sql`${table.reportedLastSeq} >= 0`),
    check("ticket_runs_last_acked_seq_check", sql`${table.lastAckedSeq} >= 0`),
  ],
);

export const runDeliveriesTable = pgTable(
  "run_deliveries",
  {
    deliveryId: text("delivery_id").$defaultFn(createId).primaryKey(),
    runId: text("run_id").notNull()
      .references(() => ticketRunsTable.runId, { onDelete: "cascade" }),
    fence: integer("fence").notNull(),
    workspaceId: text("workspace_id").notNull()
      .references(() => workspaceTable.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    taskId: text("task_id").notNull()
      .references(() => taskTable.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: ["github"] }).notNull().default("github"),
    repoOwner: text("repo_owner").notNull(),
    repoName: text("repo_name").notNull(),
    baseBranch: text("base_branch").notNull(),
    headBranch: text("head_branch").notNull(),
    baseCommit: text("base_commit").notNull(),
    headCommit: text("head_commit").notNull(),
    status: text("status", { enum: ["pending", "pushed", "pr_created", "failed"] })
      .notNull().default("pending"),
    pushAttemptedAt: timestamp("push_attempted_at", { mode: "date" }),
    pushedAt: timestamp("pushed_at", { mode: "date" }),
    prNumber: integer("pr_number"),
    prUrl: text("pr_url"),
    externalLinkId: text("external_link_id"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { mode: "date" }).default(utcNow).notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).default(utcNow)
      .$onUpdate(() => new Date()).notNull(),
  },
  (table) => [
    foreignKey({
      name: "run_deliveries_workspace_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    unique("run_deliveries_run_fence_unique").on(table.runId, table.fence),
    index("run_deliveries_task_created_idx").on(table.taskId, table.createdAt),
    index("run_deliveries_workspace_status_idx").on(table.workspaceId, table.status),
    check("run_deliveries_fence_check", sql`${table.fence} >= 1`),
    check("run_deliveries_provider_check", sql`${table.provider} in ('github')`),
    check("run_deliveries_status_check", sql`${table.status} in ('pending', 'pushed', 'pr_created', 'failed')`),
  ],
);

export const runEventsTable = pgTable(
  "run_events",
  {
    runId: text("run_id")
      .notNull()
      .references(() => ticketRunsTable.runId, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    fence: integer("fence").notNull(),
    kind: text("kind", {
      enum: ["phase", "log", "diff", "test_result", "usage", "terminal"],
    }).notNull(),
    payload: jsonb("payload").notNull(),
    payloadHash: text("payload_hash").notNull(),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(utcNow)
      .notNull(),
  },
  (table) => [
    primaryKey({ name: "run_events_pkey", columns: [table.runId, table.seq] }),
    check("run_events_seq_check", sql`${table.seq} > 0`),
    check("run_events_fence_check", sql`${table.fence} >= 0`),
    check(
      "run_events_kind_check",
      sql`${table.kind} in ('phase', 'log', 'diff', 'test_result', 'usage', 'terminal')`,
    ),
  ],
);

export const chatSessionsTable = pgTable(
  "chat_sessions",
  {
    sessionId: text("session_id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaceTable.id, { onDelete: "cascade" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    scopeKind: text("scope_kind", {
      enum: ["global", "project", "task"],
    }).notNull(),
    projectId: text("project_id"),
    taskId: text("task_id").references(() => taskTable.id, {
      onDelete: "cascade",
    }),
    title: text("title"),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(utcNow)
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .default(utcNow)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "chat_sessions_workspace_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    index("chat_sessions_workspace_creator_updated_idx").on(
      table.workspaceId,
      table.createdBy,
      table.updatedAt,
    ),
    index("chat_sessions_workspace_scope_idx").on(
      table.workspaceId,
      table.scopeKind,
      table.projectId,
      table.taskId,
    ),
    check(
      "chat_sessions_scope_kind_check",
      sql`${table.scopeKind} in ('global', 'project', 'task')`,
    ),
    check(
      "chat_sessions_scope_consistency_check",
      sql`(${table.scopeKind} = 'global' and ${table.projectId} is null and ${table.taskId} is null) or (${table.scopeKind} = 'project' and ${table.projectId} is not null and ${table.taskId} is null) or (${table.scopeKind} = 'task' and ${table.projectId} is not null and ${table.taskId} is not null)`,
    ),
  ],
);

export const chatMessagesTable = pgTable(
  "chat_messages",
  {
    messageId: text("message_id").$defaultFn(createId).primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => chatSessionsTable.sessionId, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    role: text("role", { enum: ["user", "assistant"] }).notNull(),
    clientMessageId: text("client_message_id"),
    content: text("content").notNull(),
    toolResults: jsonb("tool_results"),
    contextTruncation: jsonb("context_truncation"),
    status: text("status", { enum: ["streaming", "completed", "failed"] })
      .notNull()
      .default("completed"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(utcNow)
      .notNull(),
  },
  (table) => [
    unique("chat_messages_session_seq_unique").on(table.sessionId, table.seq),
    uniqueIndex("chat_messages_session_client_message_unique")
      .on(table.sessionId, table.clientMessageId)
      .where(sql`${table.clientMessageId} is not null`),
    check("chat_messages_seq_check", sql`${table.seq} > 0`),
    check(
      "chat_messages_role_check",
      sql`${table.role} in ('user', 'assistant')`,
    ),
    check(
      "chat_messages_status_check",
      sql`${table.status} in ('streaming', 'completed', 'failed')`,
    ),
  ],
);

export const chatProposalsTable = pgTable(
  "chat_proposals",
  {
    proposalId: text("proposal_id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaceTable.id, { onDelete: "cascade" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    payload: jsonb("payload").notNull(),
    targetFingerprint: jsonb("target_fingerprint").notNull(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    status: text("status", {
      enum: ["pending", "executed", "cancelled", "expired", "conflict"],
    })
      .notNull()
      .default("pending"),
    receipt: jsonb("receipt"),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(utcNow)
      .notNull(),
    executedAt: timestamp("executed_at", { mode: "date" }),
    sessionId: text("session_id").references(
      () => chatSessionsTable.sessionId,
      {
        onDelete: "set null",
      },
    ),
    messageId: text("message_id").references(
      () => chatMessagesTable.messageId,
      {
        onDelete: "set null",
      },
    ),
  },
  (table) => [
    index("chat_proposals_pending_expires_idx")
      .on(table.expiresAt)
      .where(sql`${table.status} = 'pending'`),
    index("chat_proposals_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("chat_proposals_session_created_idx")
      .on(table.sessionId, table.createdAt)
      .where(sql`${table.sessionId} is not null`),
    check(
      "chat_proposals_status_check",
      sql`${table.status} in ('pending', 'executed', 'cancelled', 'expired', 'conflict')`,
    ),
  ],
);

export const chatModelConfigsTable = pgTable(
  "chat_model_configs",
  {
    id: text("id").$defaultFn(createId).primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaceTable.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id").references(() => userTable.id, {
      onDelete: "cascade",
    }),
    scene: text("scene").notNull().default("default"),
    provider: text("provider", {
      enum: ["openai_compatible", "anthropic"],
    }).notNull(),
    baseUrl: text("base_url").notNull(),
    model: text("model").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    keyId: text("key_id").notNull(),
    nonce: text("nonce").notNull(),
    tag: text("tag").notNull(),
    ciphertext: text("ciphertext").notNull(),
    keyMask: text("key_mask").notNull(),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(utcNow)
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .default(utcNow)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("chat_model_configs_enabled_team_unique")
      .on(table.workspaceId, table.scene)
      .where(sql`${table.ownerUserId} is null and ${table.enabled} = true`),
    uniqueIndex("chat_model_configs_enabled_personal_unique")
      .on(table.workspaceId, table.ownerUserId, table.scene)
      .where(sql`${table.ownerUserId} is not null and ${table.enabled} = true`),
    check(
      "chat_model_configs_provider_check",
      sql`${table.provider} in ('openai_compatible', 'anthropic')`,
    ),
  ],
);

export const projectEnoiaBindingsTable = pgTable(
  "project_enoia_bindings",
  {
    projectId: text("project_id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaceTable.id, { onDelete: "cascade" }),
    repoId: text("repo_id").notNull(),
    repoUrl: text("repo_url"),
    baseBranch: text("base_branch").notNull().default("main"),
    gitProvider: text("git_provider", { enum: ["github"] }),
    gitAuthMode: text("git_auth_mode", { enum: ["pat", "github_app"] }),
    gitCredentialKeyId: text("git_credential_key_id"),
    gitCredentialNonce: text("git_credential_nonce"),
    gitCredentialTag: text("git_credential_tag"),
    gitCredentialCiphertext: text("git_credential_ciphertext"),
    gitCredentialMask: text("git_credential_mask"),
    gitPrDraft: boolean("git_pr_draft").notNull().default(false),
    backlogColumnId: text("backlog_column_id").references(() => columnTable.id, { onDelete: "restrict" }),
    humanAcceptanceColumnId: text("human_acceptance_column_id").references(() => columnTable.id, { onDelete: "restrict" }),
    readyColumnId: text("ready_column_id")
      .notNull()
      .references(() => columnTable.id, { onDelete: "restrict" }),
    inProgressColumnId: text("in_progress_column_id")
      .notNull()
      .references(() => columnTable.id, { onDelete: "restrict" }),
    inReviewColumnId: text("in_review_column_id")
      .notNull()
      .references(() => columnTable.id, { onDelete: "restrict" }),
    doneColumnId: text("done_column_id")
      .notNull()
      .references(() => columnTable.id, { onDelete: "restrict" }),
    blockedColumnId: text("blocked_column_id").references(
      () => columnTable.id,
      { onDelete: "restrict" },
    ),
    createdAt: timestamp("created_at", { mode: "date" })
      .default(utcNow)
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" })
      .default(utcNow)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "project_enoia_bindings_workspace_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    index("project_enoia_bindings_workspace_repo_idx").on(
      table.workspaceId,
      table.repoId,
    ),
    check("project_enoia_bindings_git_provider_check", sql`${table.gitProvider} is null or ${table.gitProvider} in ('github')`),
    check("project_enoia_bindings_git_auth_mode_check", sql`${table.gitAuthMode} is null or ${table.gitAuthMode} in ('pat', 'github_app')`),
    check("project_enoia_bindings_git_credential_check", sql`num_nonnulls(${table.gitCredentialKeyId}, ${table.gitCredentialNonce}, ${table.gitCredentialTag}, ${table.gitCredentialCiphertext}, ${table.gitCredentialMask}) in (0, 5)`),
  ],
);

export const taskCandidatesTable = pgTable("task_candidates", {
  candidateId: text("candidate_id").primaryKey().$defaultFn(createId),
  workspaceId: text("workspace_id").notNull(), projectId: text("project_id").notNull(),
  taskId: text("task_id").notNull().references(() => taskTable.id, { onDelete: "cascade" }),
  sourceRunId: text("source_run_id").notNull().references(() => ticketRunsTable.runId, { onDelete: "cascade" }),
  sourceFence: integer("source_fence").notNull(), sourceRole: text("source_role").$type<"architect" | "developer">().notNull(),
  sourceAgent: text("source_agent"), sourceSessionId: text("source_session_id"), repoId: text("repo_id").notNull(),
  baseCommit: text("base_commit").notNull(), headCommit: text("head_commit").notNull(), branchName: text("branch_name"),
  bundleSha256: text("bundle_sha256"), bundleBytes: integer("bundle_bytes"),
  deliveryId: text("delivery_id").references(() => runDeliveriesTable.deliveryId, { onDelete: "set null" }),
  handoffSummary: text("handoff_summary"), diffSummary: jsonb("diff_summary"), testSummary: jsonb("test_summary"),
  status: text("status").$type<"pending_review" | "in_review" | "review_failed" | "changes_requested" | "pending_qa" | "in_qa" | "qa_failed" |
    "ready_for_acceptance" | "accepted" | "human_rejected" | "superseded" | "blocked">().notNull(),
  isCurrent: boolean("is_current").notNull().default(true),
  createdAt: timestamp("created_at", { mode: "date" }).default(utcNow).notNull(),
  updatedAt: timestamp("updated_at", { mode: "date" }).default(utcNow).$onUpdate(() => new Date()).notNull(),
}, table => [
  foreignKey({ name: "task_candidates_workspace_project_fk", columns: [table.workspaceId, table.projectId],
    foreignColumns: [projectTable.workspaceId, projectTable.id] }).onDelete("cascade"),
  unique("task_candidates_source_unique").on(table.sourceRunId, table.sourceFence),
  uniqueIndex("task_candidates_current_unique").on(table.taskId).where(sql`${table.isCurrent} = true`),
  index("task_candidates_history_idx").on(table.taskId, table.createdAt.desc(), table.candidateId.desc()),
  check("task_candidates_fence_check", sql`${table.sourceFence} >= 1`),
  check("task_candidates_role_check", sql`${table.sourceRole} in ('architect', 'developer')`),
  check("task_candidates_bundle_pair_check", sql`(${table.bundleSha256} is null) = (${table.bundleBytes} is null)`),
  check("task_candidates_bundle_bytes_check", sql`${table.bundleBytes} between 0 and 16777216`),
  check("task_candidates_status_check", sql`${table.status} in ('pending_review', 'in_review', 'review_failed', 'changes_requested', 'pending_qa', 'in_qa', 'qa_failed', 'ready_for_acceptance', 'accepted', 'human_rejected', 'superseded', 'blocked')`),
]);

export const candidateReviewsTable = pgTable("candidate_reviews", {
  reviewId: text("review_id").primaryKey().$defaultFn(createId), workspaceId: text("workspace_id").notNull(), projectId: text("project_id").notNull(),
  taskId: text("task_id").notNull().references(() => taskTable.id, { onDelete: "cascade" }),
  candidateId: text("candidate_id").notNull().references(() => taskCandidatesTable.candidateId, { onDelete: "cascade" }),
  runId: text("run_id").notNull().unique().references(() => ticketRunsTable.runId, { onDelete: "cascade" }),
  role: text("role").$type<"reviewer" | "qa">().notNull(), reviewRound: integer("review_round").notNull(),
  developerSessionId: text("developer_session_id"), reviewerSessionId: text("reviewer_session_id"), sessionIsolated: boolean("session_isolated").notNull(),
  sourceAgent: text("source_agent"), reviewerAgent: text("reviewer_agent"), heterogeneous: boolean("heterogeneous").notNull().default(false),
  heterogeneousFallback: boolean("heterogeneous_fallback").notNull().default(false),
  verdict: text("verdict").$type<"approve" | "request_changes" | "pass" | "fail" | "parse_failed" | "failed">().notNull(),
  p0Count: integer("p0_count").notNull(), p1Count: integer("p1_count").notNull(), p2Count: integer("p2_count").notNull(),
  findings: jsonb("findings").notNull(), createdAt: timestamp("created_at", { mode: "date" }).default(utcNow).notNull(),
}, table => [
  foreignKey({ name: "candidate_reviews_workspace_project_fk", columns: [table.workspaceId, table.projectId],
    foreignColumns: [projectTable.workspaceId, projectTable.id] }).onDelete("cascade"),
  index("candidate_reviews_candidate_idx").on(table.candidateId, table.createdAt.desc()),
  index("candidate_reviews_task_idx").on(table.taskId, table.createdAt.desc()),
  check("candidate_reviews_role_check", sql`${table.role} in ('reviewer', 'qa')`),
  check("candidate_reviews_round_check", sql`${table.reviewRound} >= 1`),
  check("candidate_reviews_verdict_check", sql`${table.verdict} in ('approve', 'request_changes', 'pass', 'fail', 'parse_failed', 'failed')`),
  check("candidate_reviews_counts_check", sql`${table.p0Count} >= 0 and ${table.p1Count} >= 0 and ${table.p2Count} >= 0`),
]);

export const candidateAcceptanceDecisionsTable = pgTable("candidate_acceptance_decisions", {
  decisionId: text("decision_id").primaryKey().$defaultFn(createId),
  workspaceId: text("workspace_id").notNull().references(() => workspaceTable.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull(),
  taskId: text("task_id").notNull().references(() => taskTable.id, { onDelete: "cascade" }),
  candidateId: text("candidate_id").notNull().references(() => taskCandidatesTable.candidateId, { onDelete: "cascade" }),
  decision: text("decision").$type<"approved" | "rejected">().notNull(),
  actorUserId: text("actor_user_id").references(() => userTable.id, { onDelete: "set null" }),
  actorName: text("actor_name"),
  comment: text("comment"),
  statusRevision: integer("status_revision").notNull(),
  fromColumnId: text("from_column_id").references(() => columnTable.id, { onDelete: "set null" }),
  toColumnId: text("to_column_id").references(() => columnTable.id, { onDelete: "set null" }),
  triggeredRework: boolean("triggered_rework").notNull().default(false),
  prNumber: integer("pr_number"),
  prUrl: text("pr_url"),
  createdAt: timestamp("created_at", { mode: "date" }).default(utcNow).notNull(),
}, table => [
  foreignKey({ name: "candidate_acceptance_decisions_workspace_project_fk", columns: [table.workspaceId, table.projectId],
    foreignColumns: [projectTable.workspaceId, projectTable.id] }).onDelete("cascade"),
  index("candidate_acceptance_decisions_task_idx").on(table.taskId, table.createdAt.desc(), table.decisionId.desc()),
  index("candidate_acceptance_decisions_candidate_idx").on(table.candidateId, table.createdAt.desc()),
  check("candidate_acceptance_decisions_decision_check", sql`${table.decision} in ('approved', 'rejected')`),
  check("candidate_acceptance_decisions_comment_check", sql`${table.decision} = 'approved' or (${table.comment} is not null and length(btrim(${table.comment})) > 0)`),
  check("candidate_acceptance_decisions_revision_check", sql`${table.statusRevision} >= 0`),
]);

export const taskWorkflowStatesTable = pgTable("task_workflow_states", {
  taskId: text("task_id").primaryKey().references(() => taskTable.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").notNull(), projectId: text("project_id").notNull(),
  currentCandidateId: text("current_candidate_id").references(() => taskCandidatesTable.candidateId, { onDelete: "set null" }),
  autoReviewRejectCount: integer("auto_review_reject_count").notNull().default(0), humanRejectCount: integer("human_reject_count").notNull().default(0),
  circuitBreakerTripped: boolean("circuit_breaker_tripped").notNull().default(false), circuitBreakerReason: text("circuit_breaker_reason"),
  pendingReworkContext: jsonb("pending_rework_context").$type<ReworkContext>(), lastAutoDispatchKey: text("last_auto_dispatch_key"), waitingReason: text("waiting_reason"),
  updatedAt: timestamp("updated_at", { mode: "date" }).default(utcNow).$onUpdate(() => new Date()).notNull(),
}, table => [
  foreignKey({ name: "task_workflow_states_workspace_project_fk", columns: [table.workspaceId, table.projectId],
    foreignColumns: [projectTable.workspaceId, projectTable.id] }).onDelete("cascade"),
  index("task_workflow_states_project_idx").on(table.workspaceId, table.projectId),
  check("task_workflow_states_counts_check", sql`${table.autoReviewRejectCount} >= 0 and ${table.humanRejectCount} >= 0`),
]);

export const projectWorkflowsTable = pgTable("project_workflows", {
  projectId: text("project_id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  templateKey: text("template_key").$type<"standard" | "fast" | "custom">().notNull(),
  version: integer("version").notNull(),
  config: jsonb("config").$type<WorkflowConfig>().notNull(),
  updatedBy: text("updated_by").references(() => userTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { mode: "date" }).default(utcNow).notNull(),
  updatedAt: timestamp("updated_at", { mode: "date" }).default(utcNow).notNull(),
}, table => [
  foreignKey({ name: "project_workflows_workspace_project_fk", columns: [table.workspaceId, table.projectId],
    foreignColumns: [projectTable.workspaceId, projectTable.id] }).onDelete("cascade"),
  check("project_workflows_template_check", sql`${table.templateKey} in ('standard', 'fast', 'custom')`),
  check("project_workflows_version_check", sql`${table.version} >= 1`),
]);

export const roleTemplateRevisionsTable = pgTable("role_template_revisions", {
  revisionId: text("revision_id").primaryKey().$defaultFn(createId),
  workspaceId: text("workspace_id").notNull().references(() => workspaceTable.id, { onDelete: "cascade" }),
  projectId: text("project_id"),
  scope: text("scope").$type<"workspace" | "project">().notNull(),
  role: text("role").$type<WorkflowRole>().notNull(),
  version: integer("version").notNull(),
  overrideMode: text("override_mode").$type<"override" | "inherit">().notNull(),
  isActive: boolean("is_active").notNull().default(true),
  content: text("content").notNull(),
  contentSha256: text("content_sha256").notNull(),
  changeNote: text("change_note"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { mode: "date" }).default(utcNow).notNull(),
}, table => [
  foreignKey({ name: "role_template_revisions_workspace_project_fk", columns: [table.workspaceId, table.projectId],
    foreignColumns: [projectTable.workspaceId, projectTable.id] }).onDelete("cascade"),
  check("role_template_revisions_scope_check", sql`(${table.scope} = 'workspace' and ${table.projectId} is null) or (${table.scope} = 'project' and ${table.projectId} is not null)`),
  check("role_template_revisions_role_check", sql`${table.role} in ('architect', 'developer', 'reviewer', 'qa')`),
  check("role_template_revisions_version_check", sql`${table.version} >= 1`),
  check("role_template_revisions_mode_check", sql`(${table.overrideMode} = 'inherit' and ${table.content} = '') or (${table.overrideMode} = 'override' and length(${table.content}) between 1 and 24000)`),
  check("role_template_revisions_digest_check", sql`${table.contentSha256} = encode(sha256(convert_to(${table.content}, 'UTF8')), 'hex')`),
  uniqueIndex("role_template_revisions_workspace_active_unique").on(table.workspaceId, table.role).where(sql`${table.projectId} is null and ${table.isActive}`),
  uniqueIndex("role_template_revisions_project_active_unique").on(table.projectId, table.role).where(sql`${table.projectId} is not null and ${table.isActive}`),
  uniqueIndex("role_template_revisions_workspace_version_unique").on(table.workspaceId, table.role, table.version).where(sql`${table.projectId} is null`),
  uniqueIndex("role_template_revisions_project_version_unique").on(table.projectId, table.role, table.version).where(sql`${table.projectId} is not null`),
]);

export type RuntimeNode = typeof runtimeNodesTable.$inferSelect;
export type NewRuntimeNode = typeof runtimeNodesTable.$inferInsert;
export type TicketRun = typeof ticketRunsTable.$inferSelect;
export type NewTicketRun = typeof ticketRunsTable.$inferInsert;
export type RunDelivery = typeof runDeliveriesTable.$inferSelect;
export type NewRunDelivery = typeof runDeliveriesTable.$inferInsert;
export type RunEvent = typeof runEventsTable.$inferSelect;
export type NewRunEvent = typeof runEventsTable.$inferInsert;
export type ChatSession = typeof chatSessionsTable.$inferSelect;
export type NewChatSession = typeof chatSessionsTable.$inferInsert;
export type ChatMessage = typeof chatMessagesTable.$inferSelect;
export type NewChatMessage = typeof chatMessagesTable.$inferInsert;
export type ChatProposal = typeof chatProposalsTable.$inferSelect;
export type NewChatProposal = typeof chatProposalsTable.$inferInsert;
export type ChatModelConfig = typeof chatModelConfigsTable.$inferSelect;
export type NewChatModelConfig = typeof chatModelConfigsTable.$inferInsert;
export type ProjectEnoiaBinding = typeof projectEnoiaBindingsTable.$inferSelect;
export type NewProjectEnoiaBinding =
  typeof projectEnoiaBindingsTable.$inferInsert;
