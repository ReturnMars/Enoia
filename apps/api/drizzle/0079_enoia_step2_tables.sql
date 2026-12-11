CREATE TABLE "chat_model_configs" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"owner_user_id" text,
	"scene" text DEFAULT 'default' NOT NULL,
	"provider" text NOT NULL,
	"base_url" text NOT NULL,
	"model" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"key_id" text NOT NULL,
	"nonce" text NOT NULL,
	"tag" text NOT NULL,
	"ciphertext" text NOT NULL,
	"key_mask" text NOT NULL,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "chat_model_configs_provider_check" CHECK ("chat_model_configs"."provider" in ('openai_compatible', 'anthropic'))
);
--> statement-breakpoint
CREATE TABLE "chat_proposals" (
	"proposal_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"created_by" text NOT NULL,
	"payload" jsonb NOT NULL,
	"target_fingerprint" jsonb NOT NULL,
	"expires_at" timestamp NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"receipt" jsonb,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"executed_at" timestamp,
	CONSTRAINT "chat_proposals_status_check" CHECK ("chat_proposals"."status" in ('pending', 'executed', 'cancelled', 'expired', 'conflict'))
);
--> statement-breakpoint
CREATE TABLE "project_enoia_bindings" (
	"project_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"repo_id" text NOT NULL,
	"repo_url" text,
	"base_branch" text DEFAULT 'main' NOT NULL,
	"ready_column_id" text NOT NULL,
	"in_progress_column_id" text NOT NULL,
	"in_review_column_id" text NOT NULL,
	"done_column_id" text NOT NULL,
	"blocked_column_id" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL
);
--> statement-breakpoint
CREATE TABLE "run_events" (
	"run_id" text NOT NULL,
	"seq" integer NOT NULL,
	"fence" integer NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"payload_hash" text NOT NULL,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "run_events_pkey" PRIMARY KEY("run_id","seq"),
	CONSTRAINT "run_events_seq_check" CHECK ("run_events"."seq" > 0),
	CONSTRAINT "run_events_fence_check" CHECK ("run_events"."fence" >= 0),
	CONSTRAINT "run_events_kind_check" CHECK ("run_events"."kind" in ('phase', 'log', 'diff', 'test_result', 'usage', 'terminal'))
);
--> statement-breakpoint
CREATE TABLE "runtime_nodes" (
	"node_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"name" text NOT NULL,
	"visibility" text NOT NULL,
	"deployment_kind" text DEFAULT 'local' NOT NULL,
	"platform_os" text,
	"platform_arch" text,
	"agents" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"repo_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"max_concurrency" integer DEFAULT 1 NOT NULL,
	"active_run_count" integer DEFAULT 0 NOT NULL,
	"session_epoch" integer DEFAULT 0 NOT NULL,
	"last_seen_at" timestamp,
	"status" text DEFAULT 'offline' NOT NULL,
	"token_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "runtime_nodes_visibility_check" CHECK ("runtime_nodes"."visibility" in ('team', 'personal', 'shared')),
	CONSTRAINT "runtime_nodes_deployment_kind_check" CHECK ("runtime_nodes"."deployment_kind" in ('managed', 'local')),
	CONSTRAINT "runtime_nodes_status_check" CHECK ("runtime_nodes"."status" in ('online', 'offline', 'draining', 'revoked')),
	CONSTRAINT "runtime_nodes_agents_check" CHECK (case when jsonb_typeof("runtime_nodes"."agents") = 'array' then not jsonb_path_exists("runtime_nodes"."agents", 'strict $[*] ? (@.type() != "string")') else false end),
	CONSTRAINT "runtime_nodes_repo_ids_check" CHECK (case when jsonb_typeof("runtime_nodes"."repo_ids") = 'array' then not jsonb_path_exists("runtime_nodes"."repo_ids", 'strict $[*] ? (@.type() != "string")') else false end),
	CONSTRAINT "runtime_nodes_max_concurrency_check" CHECK ("runtime_nodes"."max_concurrency" >= 1),
	CONSTRAINT "runtime_nodes_active_run_count_check" CHECK ("runtime_nodes"."active_run_count" >= 0),
	CONSTRAINT "runtime_nodes_session_epoch_check" CHECK ("runtime_nodes"."session_epoch" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ticket_runs" (
	"run_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"task_id" text NOT NULL,
	"node_id" text,
	"initiated_by" text NOT NULL,
	"role" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"fence" integer DEFAULT 0 NOT NULL,
	"lease_expires_at" timestamp,
	"released_at" timestamp,
	"release_reason" text,
	"release_evidence" jsonb,
	"local_exec_id" text,
	"last_acked_seq" integer DEFAULT 0 NOT NULL,
	"result_summary" jsonb,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "ticket_runs_role_check" CHECK ("ticket_runs"."role" in ('architect', 'developer', 'reviewer', 'qa')),
	CONSTRAINT "ticket_runs_status_check" CHECK ("ticket_runs"."status" in ('queued', 'offered', 'running', 'interrupted', 'reconcile_required', 'succeeded', 'failed', 'cancelled', 'timed_out')),
	CONSTRAINT "ticket_runs_fence_check" CHECK ("ticket_runs"."fence" >= 0),
	CONSTRAINT "ticket_runs_last_acked_seq_check" CHECK ("ticket_runs"."last_acked_seq" >= 0)
);
--> statement-breakpoint
ALTER TABLE "chat_model_configs" ADD CONSTRAINT "chat_model_configs_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_model_configs" ADD CONSTRAINT "chat_model_configs_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_proposals" ADD CONSTRAINT "chat_proposals_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_proposals" ADD CONSTRAINT "chat_proposals_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD CONSTRAINT "project_enoia_bindings_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD CONSTRAINT "project_enoia_bindings_ready_column_id_column_id_fk" FOREIGN KEY ("ready_column_id") REFERENCES "public"."column"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD CONSTRAINT "project_enoia_bindings_in_progress_column_id_column_id_fk" FOREIGN KEY ("in_progress_column_id") REFERENCES "public"."column"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD CONSTRAINT "project_enoia_bindings_in_review_column_id_column_id_fk" FOREIGN KEY ("in_review_column_id") REFERENCES "public"."column"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD CONSTRAINT "project_enoia_bindings_done_column_id_column_id_fk" FOREIGN KEY ("done_column_id") REFERENCES "public"."column"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD CONSTRAINT "project_enoia_bindings_blocked_column_id_column_id_fk" FOREIGN KEY ("blocked_column_id") REFERENCES "public"."column"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD CONSTRAINT "project_enoia_bindings_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_events" ADD CONSTRAINT "run_events_run_id_ticket_runs_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ticket_runs"("run_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_nodes" ADD CONSTRAINT "runtime_nodes_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_nodes" ADD CONSTRAINT "runtime_nodes_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_runs" ADD CONSTRAINT "ticket_runs_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_runs" ADD CONSTRAINT "ticket_runs_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_runs" ADD CONSTRAINT "ticket_runs_node_id_runtime_nodes_node_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."runtime_nodes"("node_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_runs" ADD CONSTRAINT "ticket_runs_initiated_by_user_id_fk" FOREIGN KEY ("initiated_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_runs" ADD CONSTRAINT "ticket_runs_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_model_configs_enabled_team_unique" ON "chat_model_configs" USING btree ("workspace_id","scene") WHERE "chat_model_configs"."owner_user_id" is null and "chat_model_configs"."enabled" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_model_configs_enabled_personal_unique" ON "chat_model_configs" USING btree ("workspace_id","owner_user_id","scene") WHERE "chat_model_configs"."owner_user_id" is not null and "chat_model_configs"."enabled" = true;--> statement-breakpoint
CREATE INDEX "chat_proposals_pending_expires_idx" ON "chat_proposals" USING btree ("expires_at") WHERE "chat_proposals"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "chat_proposals_workspace_created_idx" ON "chat_proposals" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "project_enoia_bindings_workspace_repo_idx" ON "project_enoia_bindings" USING btree ("workspace_id","repo_id");--> statement-breakpoint
CREATE UNIQUE INDEX "runtime_nodes_token_id_unique" ON "runtime_nodes" USING btree ("token_id");--> statement-breakpoint
CREATE INDEX "runtime_nodes_workspace_last_seen_idx" ON "runtime_nodes" USING btree ("workspace_id","last_seen_at");--> statement-breakpoint
CREATE INDEX "runtime_nodes_workspace_status_idx" ON "runtime_nodes" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_runs_unreleased_task_unique" ON "ticket_runs" USING btree ("task_id") WHERE "ticket_runs"."released_at" is null;--> statement-breakpoint
CREATE INDEX "ticket_runs_workspace_status_idx" ON "ticket_runs" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "ticket_runs_unreleased_node_status_idx" ON "ticket_runs" USING btree ("node_id","status") WHERE "ticket_runs"."released_at" is null;