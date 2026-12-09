-- Evidence and pointer FKs check the final graph after multi-level parent cascades.
CREATE TABLE "acceptance_decisions" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"task_id" text NOT NULL,
	"instance_id" text NOT NULL,
	"candidate_artifact_id" text NOT NULL,
	"candidate_revision_id" text NOT NULL,
	"decision" text NOT NULL,
	"expected_status_revision" integer NOT NULL,
	"actor_user_id" text,
	"actor_snapshot" jsonb NOT NULL,
	"reason" text,
	"command_id" text NOT NULL,
	"from_stage" text NOT NULL,
	"to_stage" text NOT NULL,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "acceptance_decisions_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "acceptance_decisions_task_id_uq" UNIQUE("workspace_id","project_id","task_id","id"),
	CONSTRAINT "acceptance_decisions_command_uq" UNIQUE("workspace_id","command_id"),
	CONSTRAINT "acceptance_decisions_status_revision_uq" UNIQUE("workspace_id","instance_id","expected_status_revision"),
	CONSTRAINT "acceptance_decisions_decision_check" CHECK ("acceptance_decisions"."decision" in ('approved', 'rejected')),
	CONSTRAINT "acceptance_decisions_expected_status_revision_check" CHECK ("acceptance_decisions"."expected_status_revision" >= 0),
	CONSTRAINT "acceptance_decisions_command_id_check" CHECK (length(btrim("acceptance_decisions"."command_id")) > 0),
	CONSTRAINT "acceptance_decisions_from_stage_check" CHECK ("acceptance_decisions"."from_stage" in ('backlog', 'ready', 'in_progress', 'in_review', 'waiting_acceptance', 'done')),
	CONSTRAINT "acceptance_decisions_to_stage_check" CHECK ("acceptance_decisions"."to_stage" in ('backlog', 'ready', 'in_progress', 'in_review', 'waiting_acceptance', 'done')),
	CONSTRAINT "acceptance_decisions_reason_check" CHECK ("acceptance_decisions"."decision" = 'approved' or ("acceptance_decisions"."reason" is not null and length(btrim("acceptance_decisions"."reason")) > 0))
);

--> statement-breakpoint
CREATE TABLE "attempt_ports" (
	"workspace_id" text NOT NULL,
	"attempt_id" text NOT NULL,
	"direction" text NOT NULL,
	"port_key" text NOT NULL,
	"ordinal" integer NOT NULL,
	"artifact_revision_id" text NOT NULL,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "attempt_ports_workspace_id_attempt_id_direction_port_key_ordinal_pk" PRIMARY KEY("workspace_id","attempt_id","direction","port_key","ordinal"),
	CONSTRAINT "attempt_ports_direction_check" CHECK ("attempt_ports"."direction" in ('in', 'out')),
	CONSTRAINT "attempt_ports_port_key_check" CHECK (length(btrim("attempt_ports"."port_key")) > 0),
	CONSTRAINT "attempt_ports_ordinal_check" CHECK ("attempt_ports"."ordinal" >= 0)
);

--> statement-breakpoint
CREATE TABLE "context_manifests" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"role_revision_id" text,
	"backend_profile_id" text NOT NULL,
	"attempt_id" text,
	"session_id" text,
	"turn_no" integer,
	"manifest_digest" text NOT NULL,
	"policy_version" integer NOT NULL,
	"budget" jsonb NOT NULL,
	"ordered_entries" jsonb NOT NULL,
	"permitted_revision_ids" text[] DEFAULT '{}' NOT NULL,
	"data_destination" text NOT NULL,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "context_manifests_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "context_manifests_turn_no_check" CHECK ("context_manifests"."turn_no" >= 1),
	CONSTRAINT "context_manifests_manifest_digest_check" CHECK ("context_manifests"."manifest_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "context_manifests_policy_version_check" CHECK ("context_manifests"."policy_version" >= 1),
	CONSTRAINT "context_manifests_data_destination_check" CHECK ("context_manifests"."data_destination" in ('local_only', 'org_approved_cloud', 'personal_cloud')),
	CONSTRAINT "context_manifests_owner_check" CHECK (num_nonnulls("context_manifests"."attempt_id", "context_manifests"."session_id") = 1 and ("context_manifests"."session_id" is null) = ("context_manifests"."turn_no" is null))
);

--> statement-breakpoint
CREATE TABLE "context_reads" (
	"workspace_id" text NOT NULL,
	"manifest_id" text NOT NULL,
	"seq" integer NOT NULL,
	"artifact_revision_id" text NOT NULL,
	"section" text,
	"fragment_sha256" text NOT NULL,
	"bytes" integer NOT NULL,
	"delivered_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "context_reads_workspace_id_manifest_id_seq_pk" PRIMARY KEY("workspace_id","manifest_id","seq"),
	CONSTRAINT "context_reads_seq_check" CHECK ("context_reads"."seq" >= 1),
	CONSTRAINT "context_reads_fragment_sha256_check" CHECK ("context_reads"."fragment_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "context_reads_bytes_check" CHECK ("context_reads"."bytes" >= 0)
);

--> statement-breakpoint
CREATE TABLE "node_attempts" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"task_id" text NOT NULL,
	"instance_id" text NOT NULL,
	"role_revision_id" text NOT NULL,
	"backend_profile_id" text NOT NULL,
	"node_key" text NOT NULL,
	"attempt_no" integer NOT NULL,
	"fence" integer NOT NULL,
	"state" text NOT NULL,
	"actual_backend_snapshot" jsonb NOT NULL,
	"billing_owner" jsonb NOT NULL,
	"granted_capabilities" text[] NOT NULL,
	"data_boundary" text NOT NULL,
	"execution_ref" text,
	"lease_expires_at" timestamp,
	"released_at" timestamp,
	"release_evidence" jsonb,
	"usage" jsonb,
	"error_code" text,
	"error_message" text,
	"initiated_by" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "node_attempts_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "node_attempts_task_id_uq" UNIQUE("workspace_id","project_id","task_id","id"),
	CONSTRAINT "node_attempts_attempt_no_uq" UNIQUE("workspace_id","instance_id","node_key","attempt_no"),
	CONSTRAINT "node_attempts_instance_id_uq" UNIQUE("workspace_id","instance_id","id"),
	CONSTRAINT "node_attempts_node_key_check" CHECK (length(btrim("node_attempts"."node_key")) > 0),
	CONSTRAINT "node_attempts_attempt_no_check" CHECK ("node_attempts"."attempt_no" >= 1),
	CONSTRAINT "node_attempts_fence_check" CHECK ("node_attempts"."fence" >= 1),
	CONSTRAINT "node_attempts_state_check" CHECK ("node_attempts"."state" in ('queued', 'running', 'stopping', 'reconcile_required', 'succeeded', 'failed', 'cancelled', 'timed_out')),
	CONSTRAINT "node_attempts_granted_capabilities_check" CHECK (orbyt_v2_capabilities_valid("node_attempts"."granted_capabilities")),
	CONSTRAINT "node_attempts_data_boundary_check" CHECK ("node_attempts"."data_boundary" in ('local_only', 'org_approved_cloud', 'personal_cloud')),
	CONSTRAINT "node_attempts_release_check" CHECK (("node_attempts"."state" in ('queued', 'running', 'stopping', 'reconcile_required')) = ("node_attempts"."released_at" is null))
);

--> statement-breakpoint
CREATE TABLE "review_evidence" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"task_id" text NOT NULL,
	"attempt_id" text NOT NULL,
	"subject_artifact_id" text NOT NULL,
	"subject_revision_id" text NOT NULL,
	"kind" text NOT NULL,
	"verdict" text NOT NULL,
	"p0_count" integer DEFAULT 0 NOT NULL,
	"p1_count" integer DEFAULT 0 NOT NULL,
	"p2_count" integer DEFAULT 0 NOT NULL,
	"findings" jsonb NOT NULL,
	"isolation_proof" jsonb NOT NULL,
	"evidence_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_independent" boolean NOT NULL,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "review_evidence_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "review_evidence_task_id_uq" UNIQUE("workspace_id","project_id","task_id","id"),
	CONSTRAINT "review_evidence_subject_uq" UNIQUE("workspace_id","attempt_id","kind","subject_revision_id"),
	CONSTRAINT "review_evidence_kind_check" CHECK ("review_evidence"."kind" in ('review', 'qa')),
	CONSTRAINT "review_evidence_verdict_check" CHECK ((("review_evidence"."kind" = 'review' and "review_evidence"."verdict" in ('approve', 'request_changes', 'parse_failed', 'failed')) or ("review_evidence"."kind" = 'qa' and "review_evidence"."verdict" in ('pass', 'fail', 'parse_failed', 'failed')))),
	CONSTRAINT "review_evidence_p0_count_check" CHECK ("review_evidence"."p0_count" >= 0),
	CONSTRAINT "review_evidence_p1_count_check" CHECK ("review_evidence"."p1_count" >= 0),
	CONSTRAINT "review_evidence_p2_count_check" CHECK ("review_evidence"."p2_count" >= 0),
	CONSTRAINT "review_evidence_approval_check" CHECK ("review_evidence"."verdict" not in ('approve', 'pass') or ("review_evidence"."is_independent" and "review_evidence"."p0_count" = 0))
);

--> statement-breakpoint
CREATE TABLE "workflow_events" (
	"workspace_id" text NOT NULL,
	"instance_id" text NOT NULL,
	"seq" integer NOT NULL,
	"event_key" text NOT NULL,
	"attempt_id" text,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"actor_chain" jsonb NOT NULL,
	"occurred_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "workflow_events_workspace_id_instance_id_seq_pk" PRIMARY KEY("workspace_id","instance_id","seq"),
	CONSTRAINT "workflow_events_event_key_uq" UNIQUE("workspace_id","instance_id","event_key"),
	CONSTRAINT "workflow_events_seq_check" CHECK ("workflow_events"."seq" >= 1),
	CONSTRAINT "workflow_events_event_key_check" CHECK (length(btrim("workflow_events"."event_key")) > 0),
	CONSTRAINT "workflow_events_type_check" CHECK (length(btrim("workflow_events"."type")) > 0)
);

--> statement-breakpoint
CREATE TABLE "workflow_instances" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"task_id" text NOT NULL,
	"workflow_revision_id" text NOT NULL,
	"current_node_key" text,
	"stage" text NOT NULL,
	"disposition" text NOT NULL,
	"disposition_reason" text,
	"status_revision" integer DEFAULT 0 NOT NULL,
	"current_candidate_artifact_id" text,
	"current_candidate_revision_id" text,
	"rework_counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"closed_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "workflow_instances_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "workflow_instances_task_id_uq" UNIQUE("workspace_id","project_id","task_id","id"),
	CONSTRAINT "workflow_instances_current_node_key_check" CHECK (length(btrim("workflow_instances"."current_node_key")) > 0),
	CONSTRAINT "workflow_instances_stage_check" CHECK ("workflow_instances"."stage" in ('backlog', 'ready', 'in_progress', 'in_review', 'waiting_acceptance', 'done')),
	CONSTRAINT "workflow_instances_disposition_check" CHECK ("workflow_instances"."disposition" in ('normal', 'blocked', 'cancelled')),
	CONSTRAINT "workflow_instances_status_revision_check" CHECK ("workflow_instances"."status_revision" >= 0),
	CONSTRAINT "workflow_instances_candidate_pair_check" CHECK (("workflow_instances"."current_candidate_artifact_id" is null) = ("workflow_instances"."current_candidate_revision_id" is null))
);

--> statement-breakpoint
CREATE TABLE "workflow_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"workflow_key" text NOT NULL,
	"version" integer NOT NULL,
	"library_document_id" text NOT NULL,
	"library_artifact_id" text NOT NULL,
	"library_revision_id" text NOT NULL,
	"schema_version" integer NOT NULL,
	"graph" jsonb NOT NULL,
	"digest" text NOT NULL,
	"published_by" text,
	"published_by_snapshot" text NOT NULL,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "workflow_revisions_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "workflow_revisions_version_uq" UNIQUE("workspace_id","workflow_key","version"),
	CONSTRAINT "workflow_revisions_library_revision_uq" UNIQUE("workspace_id","library_revision_id"),
	CONSTRAINT "workflow_revisions_workflow_key_check" CHECK ("workflow_revisions"."workflow_key" ~ '^[a-z][a-z0-9_-]{0,63}$'),
	CONSTRAINT "workflow_revisions_version_check" CHECK ("workflow_revisions"."version" >= 1),
	CONSTRAINT "workflow_revisions_digest_check" CHECK ("workflow_revisions"."digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "workflow_revisions_published_by_snapshot_check" CHECK (length(btrim("workflow_revisions"."published_by_snapshot")) > 0),
	CONSTRAINT "workflow_revisions_schema_version_check" CHECK ("workflow_revisions"."schema_version" = 2)
);

--> statement-breakpoint
ALTER TABLE "acceptance_decisions" ADD CONSTRAINT "acceptance_decisions_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "acceptance_decisions" ADD CONSTRAINT "acceptance_decisions_task_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "acceptance_decisions" ADD CONSTRAINT "acceptance_decisions_instance_fk" FOREIGN KEY ("workspace_id","project_id","task_id","instance_id") REFERENCES "public"."workflow_instances"("workspace_id","project_id","task_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "acceptance_decisions" ADD CONSTRAINT "acceptance_decisions_task_artifact_fk" FOREIGN KEY ("workspace_id","project_id","task_id","candidate_artifact_id") REFERENCES "public"."artifacts"("workspace_id","project_id","task_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "acceptance_decisions" ADD CONSTRAINT "acceptance_decisions_candidate_revision_fk" FOREIGN KEY ("workspace_id","candidate_artifact_id","candidate_revision_id") REFERENCES "public"."artifact_revisions"("workspace_id","artifact_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "acceptance_decisions" ADD CONSTRAINT "acceptance_decisions_actor_user_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "attempt_ports" ADD CONSTRAINT "attempt_ports_attempt_fk" FOREIGN KEY ("workspace_id","attempt_id") REFERENCES "public"."node_attempts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "attempt_ports" ADD CONSTRAINT "attempt_ports_artifact_revision_fk" FOREIGN KEY ("workspace_id","artifact_revision_id") REFERENCES "public"."artifact_revisions"("workspace_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "context_manifests" ADD CONSTRAINT "context_manifests_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "context_manifests" ADD CONSTRAINT "context_manifests_role_revision_fk" FOREIGN KEY ("workspace_id","role_revision_id") REFERENCES "public"."role_revisions"("workspace_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "context_manifests" ADD CONSTRAINT "context_manifests_backend_profile_fk" FOREIGN KEY ("workspace_id","backend_profile_id") REFERENCES "public"."backend_profiles"("workspace_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "context_manifests" ADD CONSTRAINT "context_manifests_attempt_fk" FOREIGN KEY ("workspace_id","attempt_id") REFERENCES "public"."node_attempts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "context_manifests" ADD CONSTRAINT "context_manifests_session_fk" FOREIGN KEY ("session_id") REFERENCES "public"."chat_sessions"("session_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "context_reads" ADD CONSTRAINT "context_reads_manifest_fk" FOREIGN KEY ("workspace_id","manifest_id") REFERENCES "public"."context_manifests"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "context_reads" ADD CONSTRAINT "context_reads_artifact_revision_fk" FOREIGN KEY ("workspace_id","artifact_revision_id") REFERENCES "public"."artifact_revisions"("workspace_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "node_attempts" ADD CONSTRAINT "node_attempts_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "node_attempts" ADD CONSTRAINT "node_attempts_task_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "node_attempts" ADD CONSTRAINT "node_attempts_instance_fk" FOREIGN KEY ("workspace_id","project_id","task_id","instance_id") REFERENCES "public"."workflow_instances"("workspace_id","project_id","task_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "node_attempts" ADD CONSTRAINT "node_attempts_role_revision_fk" FOREIGN KEY ("workspace_id","role_revision_id") REFERENCES "public"."role_revisions"("workspace_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "node_attempts" ADD CONSTRAINT "node_attempts_backend_profile_fk" FOREIGN KEY ("workspace_id","backend_profile_id") REFERENCES "public"."backend_profiles"("workspace_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "node_attempts" ADD CONSTRAINT "node_attempts_initiated_by_fk" FOREIGN KEY ("initiated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_evidence" ADD CONSTRAINT "review_evidence_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_evidence" ADD CONSTRAINT "review_evidence_task_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_evidence" ADD CONSTRAINT "review_evidence_attempt_fk" FOREIGN KEY ("workspace_id","project_id","task_id","attempt_id") REFERENCES "public"."node_attempts"("workspace_id","project_id","task_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_evidence" ADD CONSTRAINT "review_evidence_task_artifact_fk" FOREIGN KEY ("workspace_id","project_id","task_id","subject_artifact_id") REFERENCES "public"."artifacts"("workspace_id","project_id","task_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "review_evidence" ADD CONSTRAINT "review_evidence_subject_revision_fk" FOREIGN KEY ("workspace_id","subject_artifact_id","subject_revision_id") REFERENCES "public"."artifact_revisions"("workspace_id","artifact_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "workflow_events" ADD CONSTRAINT "workflow_events_instance_fk" FOREIGN KEY ("workspace_id","instance_id") REFERENCES "public"."workflow_instances"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workflow_events" ADD CONSTRAINT "workflow_events_attempt_fk" FOREIGN KEY ("workspace_id","instance_id","attempt_id") REFERENCES "public"."node_attempts"("workspace_id","instance_id","id") ON DELETE set null ("attempt_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workflow_instances" ADD CONSTRAINT "workflow_instances_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workflow_instances" ADD CONSTRAINT "workflow_instances_task_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workflow_instances" ADD CONSTRAINT "workflow_instances_workflow_revision_fk" FOREIGN KEY ("workspace_id","workflow_revision_id") REFERENCES "public"."workflow_revisions"("workspace_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "workflow_instances" ADD CONSTRAINT "workflow_instances_task_artifact_fk" FOREIGN KEY ("workspace_id","project_id","task_id","current_candidate_artifact_id") REFERENCES "public"."artifacts"("workspace_id","project_id","task_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "workflow_instances" ADD CONSTRAINT "workflow_instances_current_candidate_revision_fk" FOREIGN KEY ("workspace_id","current_candidate_artifact_id","current_candidate_revision_id") REFERENCES "public"."artifact_revisions"("workspace_id","artifact_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "workflow_instances" ADD CONSTRAINT "workflow_instances_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workflow_revisions" ADD CONSTRAINT "workflow_revisions_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workflow_revisions" ADD CONSTRAINT "workflow_revisions_library_artifact_fk" FOREIGN KEY ("workspace_id","library_document_id","library_artifact_id") REFERENCES "public"."library_documents"("workspace_id","id","artifact_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workflow_revisions" ADD CONSTRAINT "workflow_revisions_library_revision_fk" FOREIGN KEY ("workspace_id","library_artifact_id","library_revision_id") REFERENCES "public"."artifact_revisions"("workspace_id","artifact_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "workflow_revisions" ADD CONSTRAINT "workflow_revisions_published_by_fk" FOREIGN KEY ("published_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "context_manifests_attempt_idx" ON "context_manifests" USING btree ("workspace_id","attempt_id") WHERE "context_manifests"."attempt_id" is not null;
--> statement-breakpoint
CREATE UNIQUE INDEX "context_manifests_turn_idx" ON "context_manifests" USING btree ("workspace_id","session_id","turn_no") WHERE "context_manifests"."session_id" is not null;
--> statement-breakpoint
CREATE UNIQUE INDEX "node_attempts_unreleased_idx" ON "node_attempts" USING btree ("workspace_id","project_id","task_id") WHERE "node_attempts"."released_at" is null;
--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_instances_open_idx" ON "workflow_instances" USING btree ("workspace_id","project_id","task_id") WHERE "workflow_instances"."closed_at" is null;
--> statement-breakpoint
ALTER TABLE "artifact_revisions" ADD CONSTRAINT "artifact_revisions_producer_attempt_fk" FOREIGN KEY ("workspace_id","producer_attempt_id") REFERENCES "public"."node_attempts"("workspace_id","id") ON DELETE set null ("producer_attempt_id") ON UPDATE no action;
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_workflow_revisions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "workspace" WHERE "id" = OLD.workspace_id) OR
      NOT EXISTS (SELECT 1 FROM "library_documents" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.library_document_id AND "artifact_id" = OLD.library_artifact_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'workflow_revisions requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.published_by IS DISTINCT FROM OLD.published_by) AND
     (to_jsonb(NEW) - ARRAY['published_by']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['published_by']) AND
     (NEW.published_by IS NOT DISTINCT FROM OLD.published_by OR (NEW.published_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.published_by))) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'workflow_revisions is append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER workflow_revisions_guard BEFORE UPDATE OR DELETE ON "workflow_revisions"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_workflow_revisions_guard();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_workflow_instance_scope() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM workflow_revisions r JOIN library_documents d ON d.workspace_id = r.workspace_id AND d.id = r.library_document_id
    WHERE r.id = NEW.workflow_revision_id AND r.workspace_id = NEW.workspace_id
      AND d.library_kind = 'process' AND (d.scope = 'workspace' OR d.project_id = NEW.project_id) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Workflow revision outside project scope' USING ERRCODE = '23503'; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER workflow_instance_scope BEFORE INSERT OR UPDATE OF workflow_revision_id, workspace_id, project_id ON workflow_instances
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_workflow_instance_scope();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_workflow_instances_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "project" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.project_id) OR
      NOT EXISTS (SELECT 1 FROM "task" WHERE "project_id" = OLD.project_id AND "id" = OLD.task_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'workflow_instances requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.created_by IS DISTINCT FROM OLD.created_by) AND
     (to_jsonb(NEW) - ARRAY['created_by']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['created_by']) AND
     (NEW.created_by IS NOT DISTINCT FROM OLD.created_by OR (NEW.created_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.created_by))) THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['current_node_key', 'stage', 'disposition', 'disposition_reason', 'status_revision', 'current_candidate_artifact_id', 'current_candidate_revision_id', 'rework_counts', 'closed_at', 'updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['current_node_key', 'stage', 'disposition', 'disposition_reason', 'status_revision', 'current_candidate_artifact_id', 'current_candidate_revision_id', 'rework_counts', 'closed_at', 'updated_at']) THEN
    RAISE EXCEPTION 'workflow_instances definition is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Closed workflow instances are immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.status_revision < OLD.status_revision THEN
    RAISE EXCEPTION 'Status revision cannot decrease' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER workflow_instances_guard BEFORE UPDATE OR DELETE ON "workflow_instances"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_workflow_instances_guard();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_node_attempts_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "project" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.project_id) OR
      NOT EXISTS (SELECT 1 FROM "task" WHERE "project_id" = OLD.project_id AND "id" = OLD.task_id) OR
      NOT EXISTS (SELECT 1 FROM "workflow_instances" WHERE "workspace_id" = OLD.workspace_id AND "project_id" = OLD.project_id AND "task_id" = OLD.task_id AND "id" = OLD.instance_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'node_attempts requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.initiated_by IS DISTINCT FROM OLD.initiated_by) AND
     (to_jsonb(NEW) - ARRAY['initiated_by']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['initiated_by']) AND
     (NEW.initiated_by IS NOT DISTINCT FROM OLD.initiated_by OR (NEW.initiated_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.initiated_by))) THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['state', 'execution_ref', 'lease_expires_at', 'released_at', 'release_evidence', 'usage', 'error_code', 'error_message', 'updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['state', 'execution_ref', 'lease_expires_at', 'released_at', 'release_evidence', 'usage', 'error_code', 'error_message', 'updated_at']) THEN
    RAISE EXCEPTION 'node_attempts definition is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.released_at IS NOT NULL AND
     ((OLD.usage IS NOT NULL AND NEW.usage IS DISTINCT FROM OLD.usage) OR
     ROW(NEW.state, NEW.released_at, NEW.release_evidence, NEW.error_code, NEW.error_message, NEW.execution_ref, NEW.lease_expires_at) IS DISTINCT FROM
     ROW(OLD.state, OLD.released_at, OLD.release_evidence, OLD.error_code, OLD.error_message, OLD.execution_ref, OLD.lease_expires_at)) THEN
    RAISE EXCEPTION 'An attempt release and its evidence are final' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER node_attempts_guard BEFORE UPDATE OR DELETE ON "node_attempts"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_node_attempts_guard();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_attempt_ports_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "node_attempts" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.attempt_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'attempt_ports requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  RAISE EXCEPTION 'attempt_ports is append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER attempt_ports_guard BEFORE UPDATE OR DELETE ON "attempt_ports"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_attempt_ports_guard();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_context_manifests_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.session_id IS NOT NULL THEN
    PERFORM 1 FROM "chat_sessions" WHERE session_id = NEW.session_id AND workspace_id = NEW.workspace_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Session belongs to a different workspace' USING ERRCODE = '23503'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER context_manifests_insert BEFORE INSERT ON "context_manifests"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_context_manifests_insert();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_context_manifests_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "workspace" WHERE "id" = OLD.workspace_id) OR
      (OLD.attempt_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "node_attempts" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.attempt_id)) OR
      (OLD.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "chat_sessions" WHERE "session_id" = OLD.session_id))
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'context_manifests requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  RAISE EXCEPTION 'context_manifests is append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER context_manifests_guard BEFORE UPDATE OR DELETE ON "context_manifests"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_context_manifests_guard();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_context_manifests_chat_sessions_scope() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM context_manifests WHERE session_id = OLD.session_id) THEN
    RAISE EXCEPTION 'Referenced chat_sessions scope cannot be reassigned' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER context_manifests_chat_sessions_scope BEFORE UPDATE OF workspace_id ON "chat_sessions"
FOR EACH ROW WHEN (OLD.workspace_id IS DISTINCT FROM NEW.workspace_id) EXECUTE FUNCTION orbyt_v2_context_manifests_chat_sessions_scope();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_context_reads_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "context_manifests" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.manifest_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'context_reads requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  RAISE EXCEPTION 'context_reads is append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER context_reads_guard BEFORE UPDATE OR DELETE ON "context_reads"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_context_reads_guard();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_workflow_events_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "workflow_instances" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.instance_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'workflow_events requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.attempt_id IS DISTINCT FROM OLD.attempt_id) AND
     (to_jsonb(NEW) - ARRAY['attempt_id']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['attempt_id']) AND
     (NEW.attempt_id IS NOT DISTINCT FROM OLD.attempt_id OR (NEW.attempt_id IS NULL AND NOT EXISTS (SELECT 1 FROM "node_attempts" WHERE "workspace_id" = OLD.workspace_id AND "instance_id" = OLD.instance_id AND "id" = OLD.attempt_id))) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'workflow_events is append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER workflow_events_guard BEFORE UPDATE OR DELETE ON "workflow_events"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_workflow_events_guard();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_review_evidence_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "project" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.project_id) OR
      NOT EXISTS (SELECT 1 FROM "task" WHERE "project_id" = OLD.project_id AND "id" = OLD.task_id) OR
      NOT EXISTS (SELECT 1 FROM "node_attempts" WHERE "workspace_id" = OLD.workspace_id AND "project_id" = OLD.project_id AND "task_id" = OLD.task_id AND "id" = OLD.attempt_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'review_evidence requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  RAISE EXCEPTION 'review_evidence is append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER review_evidence_guard BEFORE UPDATE OR DELETE ON "review_evidence"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_review_evidence_guard();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_acceptance_decisions_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.actor_user_id IS NULL THEN
    RAISE EXCEPTION 'A live acceptance decision requires a human actor' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER acceptance_decisions_insert BEFORE INSERT ON "acceptance_decisions"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_acceptance_decisions_insert();
--> statement-breakpoint
CREATE FUNCTION orbyt_v2_acceptance_decisions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "project" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.project_id) OR
      NOT EXISTS (SELECT 1 FROM "task" WHERE "project_id" = OLD.project_id AND "id" = OLD.task_id) OR
      NOT EXISTS (SELECT 1 FROM "workflow_instances" WHERE "workspace_id" = OLD.workspace_id AND "project_id" = OLD.project_id AND "task_id" = OLD.task_id AND "id" = OLD.instance_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'acceptance_decisions requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id) AND
     (to_jsonb(NEW) - ARRAY['actor_user_id']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['actor_user_id']) AND
     (NEW.actor_user_id IS NOT DISTINCT FROM OLD.actor_user_id OR (NEW.actor_user_id IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.actor_user_id))) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'acceptance_decisions is append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER acceptance_decisions_guard BEFORE UPDATE OR DELETE ON "acceptance_decisions"
FOR EACH ROW EXECUTE FUNCTION orbyt_v2_acceptance_decisions_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION orbyt_v2_artifact_revisions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "artifacts" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.artifact_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'artifact_revisions requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.producer_attempt_id IS DISTINCT FROM OLD.producer_attempt_id OR NEW.created_by IS DISTINCT FROM OLD.created_by) AND
     (to_jsonb(NEW) - ARRAY['producer_attempt_id', 'created_by']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['producer_attempt_id', 'created_by']) AND
     (NEW.producer_attempt_id IS NOT DISTINCT FROM OLD.producer_attempt_id OR (NEW.producer_attempt_id IS NULL AND NOT EXISTS (SELECT 1 FROM "node_attempts" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.producer_attempt_id))) AND
     (NEW.created_by IS NOT DISTINCT FROM OLD.created_by OR (NEW.created_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.created_by))) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'artifact_revisions is append-only' USING ERRCODE = '23514';
END;
$$;
