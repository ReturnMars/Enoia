CREATE TABLE "project_workflows" (
	"project_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"template_key" text NOT NULL,
	"version" integer NOT NULL,
	"config" jsonb NOT NULL,
	"updated_by" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "project_workflows_template_check" CHECK ("project_workflows"."template_key" in ('standard', 'fast', 'custom')),
	CONSTRAINT "project_workflows_version_check" CHECK ("project_workflows"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "role_template_revisions" (
	"revision_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text,
	"scope" text NOT NULL,
	"role" text NOT NULL,
	"version" integer NOT NULL,
	"override_mode" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"content" text NOT NULL,
	"content_sha256" text NOT NULL,
	"change_note" text,
	"created_by" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "role_template_revisions_scope_check" CHECK (("role_template_revisions"."scope" = 'workspace' and "role_template_revisions"."project_id" is null) or ("role_template_revisions"."scope" = 'project' and "role_template_revisions"."project_id" is not null)),
	CONSTRAINT "role_template_revisions_role_check" CHECK ("role_template_revisions"."role" in ('architect', 'developer', 'reviewer', 'qa')),
	CONSTRAINT "role_template_revisions_version_check" CHECK ("role_template_revisions"."version" >= 1),
	CONSTRAINT "role_template_revisions_mode_check" CHECK (("role_template_revisions"."override_mode" = 'inherit' and "role_template_revisions"."content" = '') or ("role_template_revisions"."override_mode" = 'override' and length("role_template_revisions"."content") between 1 and 24000)),
	CONSTRAINT "role_template_revisions_digest_check" CHECK ("role_template_revisions"."content_sha256" = encode(sha256(convert_to("role_template_revisions"."content", 'UTF8')), 'hex'))
);
--> statement-breakpoint
ALTER TABLE "project_orbyt_bindings" ADD COLUMN "backlog_column_id" text;--> statement-breakpoint
ALTER TABLE "project_orbyt_bindings" ADD COLUMN "human_acceptance_column_id" text;--> statement-breakpoint
ALTER TABLE "project_workflows" ADD CONSTRAINT "project_workflows_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workflows" ADD CONSTRAINT "project_workflows_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_template_revisions" ADD CONSTRAINT "role_template_revisions_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_template_revisions" ADD CONSTRAINT "role_template_revisions_workspace_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "role_template_revisions_workspace_active_unique" ON "role_template_revisions" USING btree ("workspace_id","role") WHERE "role_template_revisions"."project_id" is null and "role_template_revisions"."is_active";--> statement-breakpoint
CREATE UNIQUE INDEX "role_template_revisions_project_active_unique" ON "role_template_revisions" USING btree ("project_id","role") WHERE "role_template_revisions"."project_id" is not null and "role_template_revisions"."is_active";--> statement-breakpoint
CREATE UNIQUE INDEX "role_template_revisions_workspace_version_unique" ON "role_template_revisions" USING btree ("workspace_id","role","version") WHERE "role_template_revisions"."project_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "role_template_revisions_project_version_unique" ON "role_template_revisions" USING btree ("project_id","role","version") WHERE "role_template_revisions"."project_id" is not null;--> statement-breakpoint
ALTER TABLE "project_orbyt_bindings" ADD CONSTRAINT "project_orbyt_bindings_backlog_column_id_column_id_fk" FOREIGN KEY ("backlog_column_id") REFERENCES "public"."column"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_orbyt_bindings" ADD CONSTRAINT "project_orbyt_bindings_human_acceptance_column_id_column_id_fk" FOREIGN KEY ("human_acceptance_column_id") REFERENCES "public"."column"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE FUNCTION "orbyt_protect_role_template_revision"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM workspace WHERE id = OLD.workspace_id) OR
      (OLD.project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM project WHERE id = OLD.project_id))
    ) THEN RETURN OLD; END IF;
  ELSIF OLD.is_active AND NOT NEW.is_active AND
    (to_jsonb(NEW) - 'is_active') = (to_jsonb(OLD) - 'is_active') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Role template revisions are immutable' USING ERRCODE = '23514';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "orbyt_role_template_revision_immutable" BEFORE UPDATE OR DELETE ON "role_template_revisions"
FOR EACH ROW EXECUTE FUNCTION "orbyt_protect_role_template_revision"();--> statement-breakpoint
CREATE FUNCTION "orbyt_validate_role_template_version"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE latest integer;
BEGIN
  SELECT COALESCE(MAX(version), 0) INTO latest FROM role_template_revisions
    WHERE workspace_id = NEW.workspace_id AND project_id IS NOT DISTINCT FROM NEW.project_id AND role = NEW.role;
  IF NEW.version <> latest + 1 OR NOT NEW.is_active THEN
    RAISE EXCEPTION 'Role template revisions must be appended in version order' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "orbyt_role_template_revision_version" BEFORE INSERT ON "role_template_revisions"
FOR EACH ROW EXECUTE FUNCTION "orbyt_validate_role_template_version"();
