-- Evidence and pointer FKs check the final graph after multi-level parent cascades.
-- PostgreSQL rejects NUL in text at input. Capability sets are flat and contain
-- neither duplicates nor nulls (count(DISTINCT) ignores null elements).
CREATE FUNCTION enoia_v2_capabilities_valid(caps text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT coalesce(array_ndims(caps), 1) = 1
    AND caps <@ ARRAY['doc_read','doc_write_draft','repo_read','repo_write_worktree',
                     'exec_test','review_structured','platform_cli']::text[]
    AND cardinality(caps) = (SELECT count(DISTINCT capability) FROM unnest(caps) AS capability)
$$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "column_project_id_id_unique" ON "column" USING btree ("project_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "task_project_id_id_unique" ON "task" USING btree ("project_id","id");
--> statement-breakpoint
CREATE TABLE "backend_profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"profile_key" text NOT NULL,
	"version" integer NOT NULL,
	"kind" text NOT NULL,
	"display_name" text NOT NULL,
	"model" text NOT NULL,
	"strength_tags" text[] DEFAULT '{}' NOT NULL,
	"capabilities" text[] NOT NULL,
	"data_boundary" text NOT NULL,
	"billing_kind" text NOT NULL,
	"owner_user_id" text,
	"chat_model_config_id" text,
	"runtime_node_id" text,
	"managed_pool_key" text,
	"endpoint_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"disabled_at" timestamp,
	"disabled_reason" text,
	"created_by" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "backend_profiles_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "backend_profiles_version_uq" UNIQUE("workspace_id","profile_key","version"),
	CONSTRAINT "backend_profiles_profile_key_check" CHECK ("backend_profiles"."profile_key" ~ '^[a-z][a-z0-9_-]{0,63}$'),
	CONSTRAINT "backend_profiles_version_check" CHECK ("backend_profiles"."version" >= 1),
	CONSTRAINT "backend_profiles_kind_check" CHECK ("backend_profiles"."kind" in ('direct_llm_api', 'acp_runtime')),
	CONSTRAINT "backend_profiles_display_name_check" CHECK (length(btrim("backend_profiles"."display_name")) > 0),
	CONSTRAINT "backend_profiles_model_check" CHECK (length(btrim("backend_profiles"."model")) > 0),
	CONSTRAINT "backend_profiles_capabilities_check" CHECK (enoia_v2_capabilities_valid("backend_profiles"."capabilities")),
	CONSTRAINT "backend_profiles_data_boundary_check" CHECK ("backend_profiles"."data_boundary" in ('local_only', 'org_approved_cloud', 'personal_cloud')),
	CONSTRAINT "backend_profiles_billing_kind_check" CHECK ("backend_profiles"."billing_kind" in ('workspace', 'personal')),
	CONSTRAINT "backend_profiles_managed_pool_key_check" CHECK (length(btrim("backend_profiles"."managed_pool_key")) > 0),
	CONSTRAINT "backend_profiles_disabled_reason_check" CHECK (length(btrim("backend_profiles"."disabled_reason")) > 0),
	CONSTRAINT "backend_profiles_billing_owner_check" CHECK (("backend_profiles"."billing_kind" = 'personal' and ("backend_profiles"."owner_user_id" is not null or "backend_profiles"."disabled_at" is not null)) or ("backend_profiles"."billing_kind" = 'workspace' and "backend_profiles"."owner_user_id" is null)),
	CONSTRAINT "backend_profiles_backend_check" CHECK (("backend_profiles"."kind" = 'direct_llm_api' and "backend_profiles"."runtime_node_id" is null and "backend_profiles"."managed_pool_key" is null and ("backend_profiles"."chat_model_config_id" is not null or "backend_profiles"."disabled_at" is not null)) or ("backend_profiles"."kind" = 'acp_runtime' and "backend_profiles"."chat_model_config_id" is null and (num_nonnulls("backend_profiles"."runtime_node_id", "backend_profiles"."managed_pool_key") = 1 or ("backend_profiles"."disabled_at" is not null and num_nonnulls("backend_profiles"."runtime_node_id", "backend_profiles"."managed_pool_key") = 0))))
);

--> statement-breakpoint
CREATE TABLE "delivery_projects" (
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"writer_mode" text DEFAULT 'legacy' NOT NULL,
	"writer_epoch" integer DEFAULT 1 NOT NULL,
	"first_v2_write_at" timestamp,
	"default_workflow_key" text,
	"backlog_column_id" text,
	"ready_column_id" text,
	"in_progress_column_id" text,
	"in_review_column_id" text,
	"waiting_acceptance_column_id" text,
	"done_column_id" text,
	"blocked_column_id" text,
	"cancelled_column_id" text,
	"projection_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "delivery_projects_workspace_id_project_id_pk" PRIMARY KEY("workspace_id","project_id"),
	CONSTRAINT "delivery_projects_writer_mode_check" CHECK ("delivery_projects"."writer_mode" in ('legacy', 'draining', 'v2')),
	CONSTRAINT "delivery_projects_first_write_mode_check" CHECK ("delivery_projects"."first_v2_write_at" is null or "delivery_projects"."writer_mode" = 'v2'),
	CONSTRAINT "delivery_projects_writer_epoch_check" CHECK ("delivery_projects"."writer_epoch" >= 1),
	CONSTRAINT "delivery_projects_default_workflow_key_check" CHECK ("delivery_projects"."default_workflow_key" ~ '^[a-z][a-z0-9_-]{0,63}$')
);

--> statement-breakpoint
CREATE TABLE "project_role_bindings" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"role_id" text NOT NULL,
	"role_revision_id" text NOT NULL,
	"backend_profile_id" text NOT NULL,
	"version" integer NOT NULL,
	"project_instructions_override" text,
	"mounted_document_ids" text[] DEFAULT '{}' NOT NULL,
	"narrowed_capabilities" text[] NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"retired_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "project_role_bindings_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "project_role_bindings_version_uq" UNIQUE("workspace_id","project_id","role_id","version"),
	CONSTRAINT "project_role_bindings_version_check" CHECK ("project_role_bindings"."version" >= 1),
	CONSTRAINT "project_role_bindings_narrowed_capabilities_check" CHECK (enoia_v2_capabilities_valid("project_role_bindings"."narrowed_capabilities")),
	CONSTRAINT "project_role_bindings_retirement_check" CHECK ("project_role_bindings"."is_active" = ("project_role_bindings"."retired_at" is null))
);

--> statement-breakpoint
CREATE TABLE "role_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"role_id" text NOT NULL,
	"version" integer NOT NULL,
	"responsibilities" text NOT NULL,
	"io_contract" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"instructions_content" text NOT NULL,
	"content_sha256" text NOT NULL,
	"change_note" text,
	"legacy_template_revision_id" text,
	"published_by" text,
	"published_by_snapshot" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "role_revisions_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "role_revisions_role_id_uq" UNIQUE("workspace_id","role_id","id"),
	CONSTRAINT "role_revisions_version_uq" UNIQUE("workspace_id","role_id","version"),
	CONSTRAINT "role_revisions_version_check" CHECK ("role_revisions"."version" >= 1),
	CONSTRAINT "role_revisions_responsibilities_check" CHECK (length(btrim("role_revisions"."responsibilities")) > 0),
	CONSTRAINT "role_revisions_instructions_content_check" CHECK (length(btrim("role_revisions"."instructions_content")) > 0),
	CONSTRAINT "role_revisions_content_sha256_check" CHECK ("role_revisions"."content_sha256" ~ '^[0-9a-f]{64}$')
);

--> statement-breakpoint
CREATE TABLE "roles" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"key" text NOT NULL,
	"display_name" text NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"hard_capability_ceiling" text[] NOT NULL,
	"current_revision_id" text,
	"revoked_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "roles_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "roles_key_uq" UNIQUE("workspace_id","key"),
	CONSTRAINT "roles_key_check" CHECK ("roles"."key" ~ '^[a-z][a-z0-9_-]{0,63}$'),
	CONSTRAINT "roles_display_name_check" CHECK (length(btrim("roles"."display_name")) > 0),
	CONSTRAINT "roles_hard_capability_ceiling_check" CHECK (enoia_v2_capabilities_valid("roles"."hard_capability_ceiling"))
);

--> statement-breakpoint
ALTER TABLE "backend_profiles" ADD CONSTRAINT "backend_profiles_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backend_profiles" ADD CONSTRAINT "backend_profiles_owner_user_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backend_profiles" ADD CONSTRAINT "backend_profiles_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backend_profiles" ADD CONSTRAINT "backend_profiles_chat_model_config_fk" FOREIGN KEY ("chat_model_config_id") REFERENCES "public"."chat_model_configs"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backend_profiles" ADD CONSTRAINT "backend_profiles_runtime_node_fk" FOREIGN KEY ("runtime_node_id") REFERENCES "public"."runtime_nodes"("node_id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_projects" ADD CONSTRAINT "delivery_projects_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_projects" ADD CONSTRAINT "delivery_projects_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_projects" ADD CONSTRAINT "delivery_projects_backlog_column_fk" FOREIGN KEY ("project_id","backlog_column_id") REFERENCES "public"."column"("project_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "delivery_projects" ADD CONSTRAINT "delivery_projects_ready_column_fk" FOREIGN KEY ("project_id","ready_column_id") REFERENCES "public"."column"("project_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "delivery_projects" ADD CONSTRAINT "delivery_projects_in_progress_column_fk" FOREIGN KEY ("project_id","in_progress_column_id") REFERENCES "public"."column"("project_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "delivery_projects" ADD CONSTRAINT "delivery_projects_in_review_column_fk" FOREIGN KEY ("project_id","in_review_column_id") REFERENCES "public"."column"("project_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "delivery_projects" ADD CONSTRAINT "delivery_projects_waiting_acceptance_column_fk" FOREIGN KEY ("project_id","waiting_acceptance_column_id") REFERENCES "public"."column"("project_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "delivery_projects" ADD CONSTRAINT "delivery_projects_done_column_fk" FOREIGN KEY ("project_id","done_column_id") REFERENCES "public"."column"("project_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "delivery_projects" ADD CONSTRAINT "delivery_projects_blocked_column_fk" FOREIGN KEY ("project_id","blocked_column_id") REFERENCES "public"."column"("project_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "delivery_projects" ADD CONSTRAINT "delivery_projects_cancelled_column_fk" FOREIGN KEY ("project_id","cancelled_column_id") REFERENCES "public"."column"("project_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "project_role_bindings" ADD CONSTRAINT "project_role_bindings_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_role_bindings" ADD CONSTRAINT "project_role_bindings_role_revision_fk" FOREIGN KEY ("workspace_id","role_id","role_revision_id") REFERENCES "public"."role_revisions"("workspace_id","role_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "project_role_bindings" ADD CONSTRAINT "project_role_bindings_backend_profile_fk" FOREIGN KEY ("workspace_id","backend_profile_id") REFERENCES "public"."backend_profiles"("workspace_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "project_role_bindings" ADD CONSTRAINT "project_role_bindings_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "role_revisions" ADD CONSTRAINT "role_revisions_role_fk" FOREIGN KEY ("workspace_id","role_id") REFERENCES "public"."roles"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "role_revisions" ADD CONSTRAINT "role_revisions_published_by_fk" FOREIGN KEY ("published_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_current_revision_fk" FOREIGN KEY ("workspace_id","id","current_revision_id") REFERENCES "public"."role_revisions"("workspace_id","role_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE UNIQUE INDEX "project_role_bindings_active_idx" ON "project_role_bindings" USING btree ("workspace_id","project_id","role_id") WHERE "project_role_bindings"."is_active";
--> statement-breakpoint
CREATE FUNCTION enoia_v2_delivery_projects_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(ARRAY[NEW.backlog_column_id, NEW.ready_column_id,
      NEW.in_progress_column_id, NEW.in_review_column_id, NEW.waiting_acceptance_column_id,
      NEW.done_column_id]) AS stage(column_id) WHERE column_id IS NOT NULL
      GROUP BY column_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Primary stages require distinct columns' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER delivery_projects_insert BEFORE INSERT ON "delivery_projects"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_delivery_projects_insert();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_delivery_projects_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "project" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.project_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'delivery_projects requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.updated_by IS DISTINCT FROM OLD.updated_by) AND
     (to_jsonb(NEW) - ARRAY['updated_by']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['updated_by']) AND
     (NEW.updated_by IS NOT DISTINCT FROM OLD.updated_by OR (NEW.updated_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.updated_by))) THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['first_v2_write_at', 'writer_mode', 'writer_epoch', 'default_workflow_key', 'backlog_column_id', 'ready_column_id', 'in_progress_column_id', 'in_review_column_id', 'waiting_acceptance_column_id', 'done_column_id', 'blocked_column_id', 'cancelled_column_id', 'projection_config', 'updated_by', 'updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['first_v2_write_at', 'writer_mode', 'writer_epoch', 'default_workflow_key', 'backlog_column_id', 'ready_column_id', 'in_progress_column_id', 'in_review_column_id', 'waiting_acceptance_column_id', 'done_column_id', 'blocked_column_id', 'cancelled_column_id', 'projection_config', 'updated_by', 'updated_at']) THEN
    RAISE EXCEPTION 'delivery_projects definition is immutable' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY[NEW.backlog_column_id, NEW.ready_column_id,
      NEW.in_progress_column_id, NEW.in_review_column_id, NEW.waiting_acceptance_column_id,
      NEW.done_column_id]) AS stage(column_id) WHERE column_id IS NOT NULL
      GROUP BY column_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Primary stages require distinct columns' USING ERRCODE = '23514';
  END IF;
  IF NEW.writer_mode IS DISTINCT FROM OLD.writer_mode AND NEW.writer_epoch <= OLD.writer_epoch THEN
    RAISE EXCEPTION 'Writer transition requires a new epoch' USING ERRCODE = '23514';
  END IF;
  IF OLD.first_v2_write_at IS NOT NULL AND NEW.first_v2_write_at IS DISTINCT FROM OLD.first_v2_write_at THEN
    RAISE EXCEPTION 'First v2 write timestamp is immutable' USING ERRCODE = '23514';
  END IF;
  IF (OLD.writer_mode = 'v2' AND NEW.writer_mode <> 'v2') OR
     (OLD.writer_mode = 'draining' AND NEW.writer_mode = 'legacy') THEN
    IF EXISTS (SELECT 1 FROM workflow_instances WHERE workspace_id = OLD.workspace_id AND project_id = OLD.project_id)
       OR EXISTS (SELECT 1 FROM node_attempts WHERE workspace_id = OLD.workspace_id AND project_id = OLD.project_id)
       OR EXISTS (SELECT 1 FROM acceptance_decisions WHERE workspace_id = OLD.workspace_id AND project_id = OLD.project_id)
       OR EXISTS (SELECT 1 FROM artifacts WHERE workspace_id = OLD.workspace_id AND project_id = OLD.project_id)
       OR EXISTS (SELECT 1 FROM library_documents WHERE workspace_id = OLD.workspace_id AND project_id = OLD.project_id)
       OR EXISTS (SELECT 1 FROM project_role_bindings WHERE workspace_id = OLD.workspace_id AND project_id = OLD.project_id)
       OR EXISTS (SELECT 1 FROM pending_actions WHERE workspace_id = OLD.workspace_id AND project_id = OLD.project_id)
       OR EXISTS (SELECT 1 FROM dependency_contracts WHERE workspace_id = OLD.workspace_id AND project_id = OLD.project_id) THEN
      RAISE EXCEPTION 'V2_WRITES_ALREADY_EXIST' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.writer_epoch < OLD.writer_epoch THEN
    RAISE EXCEPTION 'Writer epoch cannot decrease' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER delivery_projects_guard BEFORE UPDATE OR DELETE ON "delivery_projects"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_delivery_projects_guard();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_roles_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "workspace" WHERE "id" = OLD.workspace_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'roles requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.created_by IS DISTINCT FROM OLD.created_by) AND
     (to_jsonb(NEW) - ARRAY['created_by']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['created_by']) AND
     (NEW.created_by IS NOT DISTINCT FROM OLD.created_by OR (NEW.created_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.created_by))) THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['display_name', 'hard_capability_ceiling', 'current_revision_id', 'revoked_at', 'updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['display_name', 'hard_capability_ceiling', 'current_revision_id', 'revoked_at', 'updated_at']) THEN
    RAISE EXCEPTION 'roles definition is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.hard_capability_ceiling IS DISTINCT FROM OLD.hard_capability_ceiling AND EXISTS (
    SELECT 1 FROM project_role_bindings WHERE workspace_id = OLD.workspace_id AND role_id = OLD.id
      AND is_active AND NOT (narrowed_capabilities <@ NEW.hard_capability_ceiling)) THEN
    RAISE EXCEPTION 'Retire incompatible active bindings before narrowing the ceiling' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER roles_guard BEFORE UPDATE OR DELETE ON "roles"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_roles_guard();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_role_revisions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "roles" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.role_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'role_revisions requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.published_by IS DISTINCT FROM OLD.published_by) AND
     (to_jsonb(NEW) - ARRAY['published_by']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['published_by']) AND
     (NEW.published_by IS NOT DISTINCT FROM OLD.published_by OR (NEW.published_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.published_by))) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'role_revisions is append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER role_revisions_guard BEFORE UPDATE OR DELETE ON "role_revisions"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_role_revisions_guard();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_backend_profiles_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.disabled_at IS NULL AND NEW.disabled_reason IS NOT NULL THEN RAISE EXCEPTION 'Active profile cannot have a disabled reason' USING ERRCODE = '23514'; END IF;
  IF (NEW.billing_kind = 'personal') <> (NEW.owner_user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'The profile must have its billing owner at creation' USING ERRCODE = '23514';
  END IF;
  IF (NEW.kind = 'direct_llm_api' AND NEW.chat_model_config_id IS NULL) OR
     (NEW.kind = 'acp_runtime' AND num_nonnulls(NEW.runtime_node_id, NEW.managed_pool_key) <> 1) THEN
    RAISE EXCEPTION 'A profile needs exactly one backend at creation' USING ERRCODE = '23514';
  END IF;
  IF NEW.chat_model_config_id IS NOT NULL THEN
    PERFORM 1 FROM "chat_model_configs" WHERE id = NEW.chat_model_config_id AND workspace_id = NEW.workspace_id AND owner_user_id IS NOT DISTINCT FROM NEW.owner_user_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Model configuration and billing owner must belong to the profile scope' USING ERRCODE = '23503'; END IF;
  END IF;
  IF NEW.runtime_node_id IS NOT NULL THEN
    PERFORM 1 FROM "runtime_nodes" WHERE node_id = NEW.runtime_node_id AND workspace_id = NEW.workspace_id
      AND (visibility <> 'personal' OR (NEW.billing_kind = 'personal' AND owner_user_id = NEW.owner_user_id)) FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Runtime node belongs to a different workspace' USING ERRCODE = '23503'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER backend_profiles_insert BEFORE INSERT ON "backend_profiles"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_backend_profiles_insert();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_backend_profiles_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "workspace" WHERE "id" = OLD.workspace_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'backend_profiles requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.chat_model_config_id IS DISTINCT FROM OLD.chat_model_config_id OR NEW.runtime_node_id IS DISTINCT FROM OLD.runtime_node_id) AND
     (to_jsonb(NEW) - ARRAY['owner_user_id', 'created_by', 'chat_model_config_id', 'runtime_node_id']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['owner_user_id', 'created_by', 'chat_model_config_id', 'runtime_node_id']) AND
     (NEW.owner_user_id IS NOT DISTINCT FROM OLD.owner_user_id OR (NEW.owner_user_id IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.owner_user_id))) AND
     (NEW.created_by IS NOT DISTINCT FROM OLD.created_by OR (NEW.created_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.created_by))) AND
     (NEW.chat_model_config_id IS NOT DISTINCT FROM OLD.chat_model_config_id OR (NEW.chat_model_config_id IS NULL AND NOT EXISTS (SELECT 1 FROM "chat_model_configs" WHERE "id" = OLD.chat_model_config_id))) AND
     (NEW.runtime_node_id IS NOT DISTINCT FROM OLD.runtime_node_id OR (NEW.runtime_node_id IS NULL AND NOT EXISTS (SELECT 1 FROM "runtime_nodes" WHERE "node_id" = OLD.runtime_node_id))) THEN
    IF (NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id OR
        NEW.chat_model_config_id IS DISTINCT FROM OLD.chat_model_config_id OR
        NEW.runtime_node_id IS DISTINCT FROM OLD.runtime_node_id) AND OLD.disabled_at IS NULL THEN
      NEW.disabled_at := now() AT TIME ZONE 'utc';
      NEW.disabled_reason := 'Referenced owner or backend deleted';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['disabled_at', 'disabled_reason']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['disabled_at', 'disabled_reason']) THEN
    RAISE EXCEPTION 'backend_profiles definition is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.disabled_at IS NULL AND NEW.disabled_reason IS NOT NULL THEN RAISE EXCEPTION 'Active profile cannot have a disabled reason' USING ERRCODE = '23514'; END IF;
  IF OLD.disabled_at IS NOT NULL AND ROW(NEW.disabled_at, NEW.disabled_reason) IS DISTINCT FROM ROW(OLD.disabled_at, OLD.disabled_reason) THEN
    RAISE EXCEPTION 'Backend deactivation is permanent' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER backend_profiles_guard BEFORE UPDATE OR DELETE ON "backend_profiles"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_backend_profiles_guard();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_backend_profiles_chat_model_configs_scope() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM backend_profiles WHERE chat_model_config_id = OLD.id) THEN
    RAISE EXCEPTION 'Referenced chat_model_configs scope cannot be reassigned' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER backend_profiles_chat_model_configs_scope BEFORE UPDATE OF workspace_id, owner_user_id ON "chat_model_configs"
FOR EACH ROW WHEN (OLD.workspace_id IS DISTINCT FROM NEW.workspace_id OR OLD.owner_user_id IS DISTINCT FROM NEW.owner_user_id) EXECUTE FUNCTION enoia_v2_backend_profiles_chat_model_configs_scope();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_backend_profiles_runtime_nodes_scope() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM backend_profiles WHERE runtime_node_id = OLD.node_id) THEN
    RAISE EXCEPTION 'Referenced runtime_nodes scope cannot be reassigned' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER backend_profiles_runtime_nodes_scope BEFORE UPDATE OF workspace_id, visibility, owner_user_id ON "runtime_nodes"
FOR EACH ROW WHEN (ROW(OLD.workspace_id, OLD.visibility, OLD.owner_user_id) IS DISTINCT FROM ROW(NEW.workspace_id, NEW.visibility, NEW.owner_user_id)) EXECUTE FUNCTION enoia_v2_backend_profiles_runtime_nodes_scope();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_project_role_bindings_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE ceiling text[];
BEGIN
  -- FOR SHARE serializes validation with a concurrent ceiling reduction.
  SELECT hard_capability_ceiling INTO ceiling FROM roles
    WHERE workspace_id = NEW.workspace_id AND id = NEW.role_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Role does not exist in this workspace' USING ERRCODE = '23503'; END IF;
  IF NOT (NEW.narrowed_capabilities <@ ceiling) THEN
    RAISE EXCEPTION 'Binding exceeds the workspace role ceiling' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER project_role_bindings_insert BEFORE INSERT ON "project_role_bindings"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_project_role_bindings_insert();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_project_role_bindings_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "project" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.project_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'project_role_bindings requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.created_by IS DISTINCT FROM OLD.created_by) AND
     (to_jsonb(NEW) - ARRAY['created_by']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['created_by']) AND
     (NEW.created_by IS NOT DISTINCT FROM OLD.created_by OR (NEW.created_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.created_by))) THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['is_active', 'retired_at']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['is_active', 'retired_at']) THEN
    RAISE EXCEPTION 'project_role_bindings definition is immutable' USING ERRCODE = '23514';
  END IF;
  IF NOT OLD.is_active OR NEW.is_active THEN
    RAISE EXCEPTION 'Binding revisions can only be retired once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER project_role_bindings_guard BEFORE UPDATE OR DELETE ON "project_role_bindings"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_project_role_bindings_guard();
