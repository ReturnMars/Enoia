CREATE TABLE "chat_messages" (
	"message_id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"seq" integer NOT NULL,
	"role" text NOT NULL,
	"client_message_id" text,
	"content" text NOT NULL,
	"tool_results" jsonb,
	"context_truncation" jsonb,
	"status" text DEFAULT 'completed' NOT NULL,
	"error_code" text,
	"error_message" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "chat_messages_session_seq_unique" UNIQUE("session_id","seq"),
	CONSTRAINT "chat_messages_seq_check" CHECK ("chat_messages"."seq" > 0),
	CONSTRAINT "chat_messages_role_check" CHECK ("chat_messages"."role" in ('user', 'assistant')),
	CONSTRAINT "chat_messages_status_check" CHECK ("chat_messages"."status" in ('streaming', 'completed', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "chat_sessions" (
	"session_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"created_by" text NOT NULL,
	"scope_kind" text NOT NULL,
	"project_id" text,
	"task_id" text,
	"title" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "chat_sessions_scope_kind_check" CHECK ("chat_sessions"."scope_kind" in ('global', 'project', 'task')),
	CONSTRAINT "chat_sessions_scope_consistency_check" CHECK (("chat_sessions"."scope_kind" = 'global' and "chat_sessions"."project_id" is null and "chat_sessions"."task_id" is null) or ("chat_sessions"."scope_kind" = 'project' and "chat_sessions"."project_id" is not null and "chat_sessions"."task_id" is null) or ("chat_sessions"."scope_kind" = 'task' and "chat_sessions"."project_id" is not null and "chat_sessions"."task_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "chat_proposals" ADD COLUMN "session_id" text;--> statement-breakpoint
ALTER TABLE "chat_proposals" ADD COLUMN "message_id" text;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_session_id_chat_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."chat_sessions"("session_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_messages_session_client_message_unique" ON "chat_messages" USING btree ("session_id","client_message_id") WHERE "chat_messages"."client_message_id" is not null;--> statement-breakpoint
CREATE INDEX "chat_sessions_workspace_creator_updated_idx" ON "chat_sessions" USING btree ("workspace_id","created_by","updated_at");--> statement-breakpoint
CREATE INDEX "chat_sessions_workspace_scope_idx" ON "chat_sessions" USING btree ("workspace_id","scope_kind","project_id","task_id");--> statement-breakpoint
ALTER TABLE "chat_proposals" ADD CONSTRAINT "chat_proposals_session_id_chat_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."chat_sessions"("session_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_proposals" ADD CONSTRAINT "chat_proposals_message_id_chat_messages_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."chat_messages"("message_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_proposals_session_created_idx" ON "chat_proposals" USING btree ("session_id","created_at") WHERE "chat_proposals"."session_id" is not null;