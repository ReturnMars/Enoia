CREATE TABLE "run_deliveries" (
	"delivery_id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"fence" integer NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"task_id" text NOT NULL,
	"provider" text DEFAULT 'github' NOT NULL,
	"repo_owner" text NOT NULL,
	"repo_name" text NOT NULL,
	"base_branch" text NOT NULL,
	"head_branch" text NOT NULL,
	"base_commit" text NOT NULL,
	"head_commit" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"pushed_at" timestamp,
	"pr_number" integer,
	"pr_url" text,
	"external_link_id" text,
	"error_code" text,
	"error_message" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "run_deliveries_run_fence_unique" UNIQUE("run_id","fence"),
	CONSTRAINT "run_deliveries_fence_check" CHECK ("run_deliveries"."fence" >= 1),
	CONSTRAINT "run_deliveries_provider_check" CHECK ("run_deliveries"."provider" in ('github')),
	CONSTRAINT "run_deliveries_status_check" CHECK ("run_deliveries"."status" in ('pending', 'pushed', 'pr_created', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD COLUMN "git_provider" text;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD COLUMN "git_auth_mode" text;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD COLUMN "git_credential_key_id" text;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD COLUMN "git_credential_nonce" text;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD COLUMN "git_credential_tag" text;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD COLUMN "git_credential_ciphertext" text;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD COLUMN "git_credential_mask" text;--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD COLUMN "git_pr_draft" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "run_deliveries" ADD CONSTRAINT "run_deliveries_run_id_ticket_runs_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ticket_runs"("run_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_deliveries" ADD CONSTRAINT "run_deliveries_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_deliveries" ADD CONSTRAINT "run_deliveries_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_deliveries" ADD CONSTRAINT "run_deliveries_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_deliveries_task_created_idx" ON "run_deliveries" USING btree ("task_id","created_at");--> statement-breakpoint
CREATE INDEX "run_deliveries_workspace_status_idx" ON "run_deliveries" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "ticket_runs_task_created_idx" ON "ticket_runs" USING btree ("task_id","created_at" DESC NULLS LAST,"run_id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD CONSTRAINT "project_enoia_bindings_git_provider_check" CHECK ("project_enoia_bindings"."git_provider" is null or "project_enoia_bindings"."git_provider" in ('github'));--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD CONSTRAINT "project_enoia_bindings_git_auth_mode_check" CHECK ("project_enoia_bindings"."git_auth_mode" is null or "project_enoia_bindings"."git_auth_mode" in ('pat', 'github_app'));--> statement-breakpoint
ALTER TABLE "project_enoia_bindings" ADD CONSTRAINT "project_enoia_bindings_git_credential_check" CHECK (num_nonnulls("project_enoia_bindings"."git_credential_key_id", "project_enoia_bindings"."git_credential_nonce", "project_enoia_bindings"."git_credential_tag", "project_enoia_bindings"."git_credential_ciphertext", "project_enoia_bindings"."git_credential_mask") in (0, 5));
