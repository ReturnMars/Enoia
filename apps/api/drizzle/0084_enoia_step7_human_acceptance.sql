CREATE TABLE "candidate_acceptance_decisions" (
	"decision_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"task_id" text NOT NULL,
	"candidate_id" text NOT NULL,
	"decision" text NOT NULL,
	"actor_user_id" text,
	"actor_name" text,
	"comment" text,
	"status_revision" integer NOT NULL,
	"from_column_id" text,
	"to_column_id" text,
	"triggered_rework" boolean DEFAULT false NOT NULL,
	"pr_number" integer,
	"pr_url" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "candidate_acceptance_decisions_decision_check" CHECK ("candidate_acceptance_decisions"."decision" in ('approved', 'rejected')),
	CONSTRAINT "candidate_acceptance_decisions_comment_check" CHECK ("candidate_acceptance_decisions"."decision" = 'approved' or ("candidate_acceptance_decisions"."comment" is not null and length(btrim("candidate_acceptance_decisions"."comment")) > 0)),
	CONSTRAINT "candidate_acceptance_decisions_revision_check" CHECK ("candidate_acceptance_decisions"."status_revision" >= 0)
);
--> statement-breakpoint
ALTER TABLE "candidate_acceptance_decisions" ADD CONSTRAINT "candidate_acceptance_decisions_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_acceptance_decisions" ADD CONSTRAINT "candidate_acceptance_decisions_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_acceptance_decisions" ADD CONSTRAINT "candidate_acceptance_decisions_candidate_id_task_candidates_candidate_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."task_candidates"("candidate_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_acceptance_decisions" ADD CONSTRAINT "candidate_acceptance_decisions_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_acceptance_decisions" ADD CONSTRAINT "candidate_acceptance_decisions_from_column_id_column_id_fk" FOREIGN KEY ("from_column_id") REFERENCES "public"."column"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_acceptance_decisions" ADD CONSTRAINT "candidate_acceptance_decisions_to_column_id_column_id_fk" FOREIGN KEY ("to_column_id") REFERENCES "public"."column"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_acceptance_decisions" ADD CONSTRAINT "candidate_acceptance_decisions_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "candidate_acceptance_decisions_task_idx" ON "candidate_acceptance_decisions" USING btree ("task_id","created_at" DESC NULLS LAST,"decision_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "candidate_acceptance_decisions_candidate_idx" ON "candidate_acceptance_decisions" USING btree ("candidate_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE FUNCTION "enoia_protect_candidate_acceptance_decision"() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN
      IF NOT EXISTS (SELECT 1 FROM workspace WHERE id = OLD.workspace_id) OR
         NOT EXISTS (SELECT 1 FROM project WHERE workspace_id = OLD.workspace_id AND id = OLD.project_id) OR
         NOT EXISTS (SELECT 1 FROM task WHERE id = OLD.task_id) OR
         NOT EXISTS (SELECT 1 FROM task_candidates WHERE candidate_id = OLD.candidate_id)
      THEN RETURN OLD; END IF;
    ELSIF (to_jsonb(NEW) - ARRAY['actor_user_id', 'from_column_id', 'to_column_id']) =
          (to_jsonb(OLD) - ARRAY['actor_user_id', 'from_column_id', 'to_column_id']) AND
          (NEW.actor_user_id IS NOT DISTINCT FROM OLD.actor_user_id OR
            (NEW.actor_user_id IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE id = OLD.actor_user_id))) AND
          (NEW.from_column_id IS NOT DISTINCT FROM OLD.from_column_id OR
            (NEW.from_column_id IS NULL AND NOT EXISTS (SELECT 1 FROM "column" WHERE id = OLD.from_column_id))) AND
          (NEW.to_column_id IS NOT DISTINCT FROM OLD.to_column_id OR
            (NEW.to_column_id IS NULL AND NOT EXISTS (SELECT 1 FROM "column" WHERE id = OLD.to_column_id)))
    THEN RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'Candidate acceptance decisions are immutable' USING ERRCODE = '23514';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "enoia_candidate_acceptance_decision_immutable" BEFORE UPDATE OR DELETE ON "candidate_acceptance_decisions"
FOR EACH ROW EXECUTE FUNCTION "enoia_protect_candidate_acceptance_decision"();
