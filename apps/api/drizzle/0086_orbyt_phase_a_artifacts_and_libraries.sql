-- Evidence and pointer FKs check the final graph after multi-level parent cascades.
CREATE TABLE "artifact_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"artifact_id" text NOT NULL,
	"parent_revision_id" text,
	"revision_no" integer NOT NULL,
	"kind" text NOT NULL,
	"schema_id" text,
	"schema_version" text,
	"mime_type" text DEFAULT 'text/markdown' NOT NULL,
	"sha256" text NOT NULL,
	"bytes" bigint NOT NULL,
	"content_text" text,
	"content_ref" text,
	"git_repo_id" text,
	"git_commit_sha" text,
	"git_repo_path" text,
	"git_blob_sha256" text,
	"producer_attempt_id" text,
	"extraction_status" text NOT NULL,
	"extractor_version" text,
	"extracted_text" text,
	"extracted_text_sha256" text,
	"extracted_line_count" integer,
	"extraction_error" text,
	"legacy_candidate_id" text,
	"created_by" text,
	"created_by_snapshot" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "artifact_revisions_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "artifact_revisions_artifact_id_uq" UNIQUE("workspace_id","artifact_id","id"),
	CONSTRAINT "artifact_revisions_revision_no_uq" UNIQUE("workspace_id","artifact_id","revision_no"),
	CONSTRAINT "artifact_revisions_revision_no_check" CHECK ("artifact_revisions"."revision_no" >= 1),
	CONSTRAINT "artifact_revisions_kind_check" CHECK (length(btrim("artifact_revisions"."kind")) > 0),
	CONSTRAINT "artifact_revisions_schema_id_check" CHECK (length(btrim("artifact_revisions"."schema_id")) > 0),
	CONSTRAINT "artifact_revisions_schema_version_check" CHECK (length(btrim("artifact_revisions"."schema_version")) > 0),
	CONSTRAINT "artifact_revisions_mime_type_check" CHECK (length(btrim("artifact_revisions"."mime_type")) > 0),
	CONSTRAINT "artifact_revisions_sha256_check" CHECK ("artifact_revisions"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "artifact_revisions_content_ref_check" CHECK (length(btrim("artifact_revisions"."content_ref")) > 0),
	CONSTRAINT "artifact_revisions_git_blob_sha256_check" CHECK ("artifact_revisions"."git_blob_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "artifact_revisions_extraction_status_check" CHECK ("artifact_revisions"."extraction_status" in ('not_applicable', 'pending', 'succeeded', 'failed')),
	CONSTRAINT "artifact_revisions_extracted_text_sha256_check" CHECK ("artifact_revisions"."extracted_text_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "artifact_revisions_extracted_line_count_check" CHECK ("artifact_revisions"."extracted_line_count" >= 0),
	CONSTRAINT "artifact_revisions_bytes_check" CHECK ("artifact_revisions"."bytes" >= 0),
	CONSTRAINT "artifact_revisions_content_check" CHECK ("artifact_revisions"."content_text" is not null or "artifact_revisions"."content_ref" is not null or "artifact_revisions"."kind" = 'code_candidate')
);

--> statement-breakpoint
CREATE TABLE "artifacts" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text,
	"task_id" text,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"current_revision_id" text,
	"created_by" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "artifacts_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "artifacts_task_id_uq" UNIQUE("workspace_id","project_id","task_id","id"),
	CONSTRAINT "artifacts_key_check" CHECK (length(btrim("artifacts"."key")) > 0),
	CONSTRAINT "artifacts_kind_check" CHECK (length(btrim("artifacts"."kind")) > 0),
	CONSTRAINT "artifacts_scope_check" CHECK ("artifacts"."task_id" is null or "artifacts"."project_id" is not null)
);

--> statement-breakpoint
CREATE TABLE "library_documents" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"artifact_id" text NOT NULL,
	"project_id" text,
	"library_kind" text NOT NULL,
	"authority" text NOT NULL,
	"scope" text NOT NULL,
	"title" text NOT NULL,
	"lifecycle_state" text NOT NULL,
	"verified_at" timestamp,
	"verified_by" text,
	"published_revision_id" text,
	"repo_id" text,
	"target_ref" text,
	"repo_path" text,
	"last_synced_commit_sha" text,
	"mirror_status" text NOT NULL,
	"mirror_error" text,
	"last_synced_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "library_documents_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "library_documents_artifact_uq" UNIQUE("workspace_id","artifact_id"),
	CONSTRAINT "library_documents_document_artifact_uq" UNIQUE("workspace_id","id","artifact_id"),
	CONSTRAINT "library_documents_library_kind_check" CHECK ("library_documents"."library_kind" in ('knowledge', 'standard', 'process')),
	CONSTRAINT "library_documents_authority_check" CHECK ("library_documents"."authority" in ('platform', 'git')),
	CONSTRAINT "library_documents_scope_check" CHECK ("library_documents"."scope" in ('workspace', 'project')),
	CONSTRAINT "library_documents_title_check" CHECK (length(btrim("library_documents"."title")) > 0),
	CONSTRAINT "library_documents_lifecycle_state_check" CHECK ("library_documents"."lifecycle_state" in ('draft', 'in_review', 'published', 'superseded', 'archived')),
	CONSTRAINT "library_documents_repo_id_check" CHECK (length(btrim("library_documents"."repo_id")) > 0),
	CONSTRAINT "library_documents_target_ref_check" CHECK (length(btrim("library_documents"."target_ref")) > 0),
	CONSTRAINT "library_documents_repo_path_check" CHECK (length(btrim("library_documents"."repo_path")) > 0),
	CONSTRAINT "library_documents_mirror_status_check" CHECK ("library_documents"."mirror_status" in ('none', 'synced', 'conflict', 'missing', 'error')),
	CONSTRAINT "library_documents_project_scope_check" CHECK (("library_documents"."scope" = 'project') = ("library_documents"."project_id" is not null)),
	CONSTRAINT "library_documents_git_source_check" CHECK ("library_documents"."authority" <> 'git' or num_nonnulls("library_documents"."repo_id", "library_documents"."target_ref", "library_documents"."repo_path") = 3),
	CONSTRAINT "library_documents_published_check" CHECK ("library_documents"."lifecycle_state" <> 'published' or "library_documents"."published_revision_id" is not null)
);

--> statement-breakpoint
CREATE TABLE "library_publications" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"document_id" text NOT NULL,
	"artifact_id" text NOT NULL,
	"revision_id" text NOT NULL,
	"seq" integer NOT NULL,
	"from_state" text,
	"to_state" text NOT NULL,
	"actor_user_id" text,
	"actor_snapshot" jsonb NOT NULL,
	"reason" text,
	"source_revision_id" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "library_publications_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "library_publications_seq_uq" UNIQUE("workspace_id","document_id","seq"),
	CONSTRAINT "library_publications_seq_check" CHECK ("library_publications"."seq" >= 1),
	CONSTRAINT "library_publications_from_state_check" CHECK ("library_publications"."from_state" in ('draft', 'in_review', 'published', 'superseded', 'archived')),
	CONSTRAINT "library_publications_to_state_check" CHECK ("library_publications"."to_state" in ('draft', 'in_review', 'published', 'superseded', 'archived'))
);

--> statement-breakpoint
ALTER TABLE "artifact_revisions" ADD CONSTRAINT "artifact_revisions_artifact_fk" FOREIGN KEY ("workspace_id","artifact_id") REFERENCES "public"."artifacts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "artifact_revisions" ADD CONSTRAINT "artifact_revisions_parent_revision_fk" FOREIGN KEY ("workspace_id","artifact_id","parent_revision_id") REFERENCES "public"."artifact_revisions"("workspace_id","artifact_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "artifact_revisions" ADD CONSTRAINT "artifact_revisions_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_task_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_current_revision_fk" FOREIGN KEY ("workspace_id","id","current_revision_id") REFERENCES "public"."artifact_revisions"("workspace_id","artifact_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "library_documents" ADD CONSTRAINT "library_documents_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "library_documents" ADD CONSTRAINT "library_documents_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "library_documents" ADD CONSTRAINT "library_documents_artifact_fk" FOREIGN KEY ("workspace_id","artifact_id") REFERENCES "public"."artifacts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "library_documents" ADD CONSTRAINT "library_documents_published_revision_fk" FOREIGN KEY ("workspace_id","artifact_id","published_revision_id") REFERENCES "public"."artifact_revisions"("workspace_id","artifact_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "library_documents" ADD CONSTRAINT "library_documents_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "library_documents" ADD CONSTRAINT "library_documents_verified_by_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "library_publications" ADD CONSTRAINT "library_publications_artifact_fk" FOREIGN KEY ("workspace_id","document_id","artifact_id") REFERENCES "public"."library_documents"("workspace_id","id","artifact_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "library_publications" ADD CONSTRAINT "library_publications_revision_fk" FOREIGN KEY ("workspace_id","artifact_id","revision_id") REFERENCES "public"."artifact_revisions"("workspace_id","artifact_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "library_publications" ADD CONSTRAINT "library_publications_source_revision_fk" FOREIGN KEY ("workspace_id","source_revision_id") REFERENCES "public"."artifact_revisions"("workspace_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "library_publications" ADD CONSTRAINT "library_publications_actor_user_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "artifacts_project_key_idx" ON "artifacts" USING btree ("workspace_id","project_id","key") WHERE "artifacts"."project_id" is not null;
--> statement-breakpoint
CREATE UNIQUE INDEX "artifacts_workspace_key_idx" ON "artifacts" USING btree ("workspace_id","key") WHERE "artifacts"."project_id" is null;
--> statement-breakpoint
CREATE UNIQUE INDEX "library_documents_git_target_idx" ON "library_documents" USING btree ("workspace_id","repo_id","target_ref","repo_path") WHERE "library_documents"."authority" = 'git';
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_artifacts_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "workspace" WHERE "id" = OLD.workspace_id) OR
      (OLD.project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "project" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.project_id)) OR
      (OLD.task_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "task" WHERE "project_id" = OLD.project_id AND "id" = OLD.task_id))
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'artifacts requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.created_by IS DISTINCT FROM OLD.created_by) AND
     (to_jsonb(NEW) - ARRAY['created_by']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['created_by']) AND
     (NEW.created_by IS NOT DISTINCT FROM OLD.created_by OR (NEW.created_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.created_by))) THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['current_revision_id', 'updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['current_revision_id', 'updated_at']) THEN
    RAISE EXCEPTION 'artifacts definition is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER artifacts_guard BEFORE UPDATE OR DELETE ON "artifacts"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_artifacts_guard();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_artifact_revisions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "artifacts" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.artifact_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'artifact_revisions requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.created_by IS DISTINCT FROM OLD.created_by) AND
     (to_jsonb(NEW) - ARRAY['created_by']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['created_by']) AND
     (NEW.created_by IS NOT DISTINCT FROM OLD.created_by OR (NEW.created_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.created_by))) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'artifact_revisions is append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER artifact_revisions_guard BEFORE UPDATE OR DELETE ON "artifact_revisions"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_artifact_revisions_guard();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_library_documents_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.artifact_id IS NOT NULL THEN
    PERFORM 1 FROM "artifacts" WHERE id = NEW.artifact_id AND workspace_id = NEW.workspace_id AND task_id IS NULL AND project_id IS NOT DISTINCT FROM NEW.project_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Library document and artifact must share scope' USING ERRCODE = '23503'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER library_documents_insert BEFORE INSERT ON "library_documents"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_library_documents_insert();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_library_documents_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "workspace" WHERE "id" = OLD.workspace_id) OR
      (OLD.project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "project" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.project_id)) OR
      NOT EXISTS (SELECT 1 FROM "artifacts" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.artifact_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'library_documents requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.verified_by IS DISTINCT FROM OLD.verified_by) AND
     (to_jsonb(NEW) - ARRAY['created_by', 'verified_by']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['created_by', 'verified_by']) AND
     (NEW.created_by IS NOT DISTINCT FROM OLD.created_by OR (NEW.created_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.created_by))) AND
     (NEW.verified_by IS NOT DISTINCT FROM OLD.verified_by OR (NEW.verified_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.verified_by))) THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['title', 'lifecycle_state', 'verified_at', 'verified_by', 'published_revision_id', 'last_synced_commit_sha', 'mirror_status', 'mirror_error', 'last_synced_at', 'updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['title', 'lifecycle_state', 'verified_at', 'verified_by', 'published_revision_id', 'last_synced_commit_sha', 'mirror_status', 'mirror_error', 'last_synced_at', 'updated_at']) THEN
    RAISE EXCEPTION 'library_documents definition is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER library_documents_guard BEFORE UPDATE OR DELETE ON "library_documents"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_library_documents_guard();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_library_publications_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "library_documents" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.document_id AND "artifact_id" = OLD.artifact_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'library_publications requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id) AND
     (to_jsonb(NEW) - ARRAY['actor_user_id']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['actor_user_id']) AND
     (NEW.actor_user_id IS NOT DISTINCT FROM OLD.actor_user_id OR (NEW.actor_user_id IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.actor_user_id))) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'library_publications is append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER library_publications_guard BEFORE UPDATE OR DELETE ON "library_publications"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_library_publications_guard();
