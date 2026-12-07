CREATE TABLE "candidate_reviews" (
	"review_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"task_id" text NOT NULL,
	"candidate_id" text NOT NULL,
	"run_id" text NOT NULL,
	"role" text NOT NULL,
	"review_round" integer NOT NULL,
	"developer_session_id" text,
	"reviewer_session_id" text,
	"session_isolated" boolean NOT NULL,
	"source_agent" text,
	"reviewer_agent" text,
	"heterogeneous" boolean DEFAULT false NOT NULL,
	"heterogeneous_fallback" boolean DEFAULT false NOT NULL,
	"verdict" text NOT NULL,
	"p0_count" integer NOT NULL,
	"p1_count" integer NOT NULL,
	"p2_count" integer NOT NULL,
	"findings" jsonb NOT NULL,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "candidate_reviews_run_id_unique" UNIQUE("run_id"),
	CONSTRAINT "candidate_reviews_role_check" CHECK ("candidate_reviews"."role" in ('reviewer', 'qa')),
	CONSTRAINT "candidate_reviews_round_check" CHECK ("candidate_reviews"."review_round" >= 1),
	CONSTRAINT "candidate_reviews_verdict_check" CHECK ("candidate_reviews"."verdict" in ('approve', 'request_changes', 'pass', 'fail', 'parse_failed', 'failed')),
	CONSTRAINT "candidate_reviews_counts_check" CHECK ("candidate_reviews"."p0_count" >= 0 and "candidate_reviews"."p1_count" >= 0 and "candidate_reviews"."p2_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "task_candidates" (
	"candidate_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"task_id" text NOT NULL,
	"source_run_id" text NOT NULL,
	"source_fence" integer NOT NULL,
	"source_role" text NOT NULL,
	"source_agent" text,
	"source_session_id" text,
	"repo_id" text NOT NULL,
	"base_commit" text NOT NULL,
	"head_commit" text NOT NULL,
	"branch_name" text,
	"bundle_sha256" text,
	"bundle_bytes" integer,
	"delivery_id" text,
	"handoff_summary" text,
	"diff_summary" jsonb,
	"test_summary" jsonb,
	"status" text NOT NULL,
	"is_current" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "task_candidates_source_unique" UNIQUE("source_run_id","source_fence"),
	CONSTRAINT "task_candidates_fence_check" CHECK ("task_candidates"."source_fence" >= 1),
	CONSTRAINT "task_candidates_role_check" CHECK ("task_candidates"."source_role" in ('architect', 'developer')),
	CONSTRAINT "task_candidates_bundle_pair_check" CHECK (("task_candidates"."bundle_sha256" is null) = ("task_candidates"."bundle_bytes" is null)),
	CONSTRAINT "task_candidates_bundle_bytes_check" CHECK ("task_candidates"."bundle_bytes" between 0 and 16777216),
	CONSTRAINT "task_candidates_status_check" CHECK ("task_candidates"."status" in ('pending_review', 'in_review', 'review_failed', 'changes_requested', 'pending_qa', 'in_qa', 'qa_failed', 'ready_for_acceptance', 'accepted', 'human_rejected', 'superseded', 'blocked'))
);
--> statement-breakpoint
CREATE TABLE "task_workflow_states" (
	"task_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"current_candidate_id" text,
	"auto_review_reject_count" integer DEFAULT 0 NOT NULL,
	"human_reject_count" integer DEFAULT 0 NOT NULL,
	"circuit_breaker_tripped" boolean DEFAULT false NOT NULL,
	"circuit_breaker_reason" text,
	"pending_rework_context" jsonb,
	"last_auto_dispatch_key" text,
	"waiting_reason" text,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "task_workflow_states_counts_check" CHECK ("task_workflow_states"."auto_review_reject_count" >= 0 and "task_workflow_states"."human_reject_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ticket_runs" ADD COLUMN "acp_session_id" text;--> statement-breakpoint
ALTER TABLE "ticket_runs" ADD COLUMN "resolved_agent" text;--> statement-breakpoint
ALTER TABLE "ticket_runs" ADD COLUMN "candidate_id" text;--> statement-breakpoint
ALTER TABLE "ticket_runs" ADD COLUMN "heterogeneous_fallback" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "candidate_reviews" ADD CONSTRAINT "candidate_reviews_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_reviews" ADD CONSTRAINT "candidate_reviews_candidate_id_task_candidates_candidate_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."task_candidates"("candidate_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_reviews" ADD CONSTRAINT "candidate_reviews_run_id_ticket_runs_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ticket_runs"("run_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_reviews" ADD CONSTRAINT "candidate_reviews_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_candidates" ADD CONSTRAINT "task_candidates_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_candidates" ADD CONSTRAINT "task_candidates_source_run_id_ticket_runs_run_id_fk" FOREIGN KEY ("source_run_id") REFERENCES "public"."ticket_runs"("run_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_candidates" ADD CONSTRAINT "task_candidates_delivery_id_run_deliveries_delivery_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."run_deliveries"("delivery_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_candidates" ADD CONSTRAINT "task_candidates_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_workflow_states" ADD CONSTRAINT "task_workflow_states_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_workflow_states" ADD CONSTRAINT "task_workflow_states_current_candidate_id_task_candidates_candidate_id_fk" FOREIGN KEY ("current_candidate_id") REFERENCES "public"."task_candidates"("candidate_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_workflow_states" ADD CONSTRAINT "task_workflow_states_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "candidate_reviews_candidate_idx" ON "candidate_reviews" USING btree ("candidate_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "candidate_reviews_task_idx" ON "candidate_reviews" USING btree ("task_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "task_candidates_current_unique" ON "task_candidates" USING btree ("task_id") WHERE "task_candidates"."is_current" = true;--> statement-breakpoint
CREATE INDEX "task_candidates_history_idx" ON "task_candidates" USING btree ("task_id","created_at" DESC NULLS LAST,"candidate_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "task_workflow_states_project_idx" ON "task_workflow_states" USING btree ("workspace_id","project_id");--> statement-breakpoint
ALTER TABLE "ticket_runs" ADD CONSTRAINT "ticket_runs_candidate_id_task_candidates_candidate_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."task_candidates"("candidate_id") ON DELETE set null ON UPDATE no action;
