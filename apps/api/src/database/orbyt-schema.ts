import { createId } from "@paralleldrive/cuid2";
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
  uniqueIndex,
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
    check("ticket_runs_last_acked_seq_check", sql`${table.lastAckedSeq} >= 0`),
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
  },
  (table) => [
    index("chat_proposals_pending_expires_idx")
      .on(table.expiresAt)
      .where(sql`${table.status} = 'pending'`),
    index("chat_proposals_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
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

export const projectOrbytBindingsTable = pgTable(
  "project_orbyt_bindings",
  {
    projectId: text("project_id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaceTable.id, { onDelete: "cascade" }),
    repoId: text("repo_id").notNull(),
    repoUrl: text("repo_url"),
    baseBranch: text("base_branch").notNull().default("main"),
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
      name: "project_orbyt_bindings_workspace_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projectTable.workspaceId, projectTable.id],
    }).onDelete("cascade"),
    index("project_orbyt_bindings_workspace_repo_idx").on(
      table.workspaceId,
      table.repoId,
    ),
  ],
);

export type RuntimeNode = typeof runtimeNodesTable.$inferSelect;
export type NewRuntimeNode = typeof runtimeNodesTable.$inferInsert;
export type TicketRun = typeof ticketRunsTable.$inferSelect;
export type NewTicketRun = typeof ticketRunsTable.$inferInsert;
export type RunEvent = typeof runEventsTable.$inferSelect;
export type NewRunEvent = typeof runEventsTable.$inferInsert;
export type ChatProposal = typeof chatProposalsTable.$inferSelect;
export type NewChatProposal = typeof chatProposalsTable.$inferInsert;
export type ChatModelConfig = typeof chatModelConfigsTable.$inferSelect;
export type NewChatModelConfig = typeof chatModelConfigsTable.$inferInsert;
export type ProjectOrbytBinding = typeof projectOrbytBindingsTable.$inferSelect;
export type NewProjectOrbytBinding =
  typeof projectOrbytBindingsTable.$inferInsert;
