ALTER TABLE "run_deliveries" ADD COLUMN "push_attempted_at" timestamp;
--> statement-breakpoint
UPDATE "run_deliveries"
SET "push_attempted_at" = "updated_at"
WHERE "status" IN ('failed', 'pending')
  AND "pushed_at" IS NULL
  AND "pr_url" IS NULL
  AND "push_attempted_at" IS NULL;
--> statement-breakpoint
-- Evidence and pointer FKs check the final graph after multi-level parent cascades.
CREATE TABLE "command_outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"receipt_id" text NOT NULL,
	"effect_key" text NOT NULL,
	"kind" text NOT NULL,
	"payload_ref" jsonb NOT NULL,
	"state" text NOT NULL,
	"lease_until" timestamp,
	"provider_ref" text,
	"error_code" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "command_outbox_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "command_outbox_effect_uq" UNIQUE("workspace_id","receipt_id","effect_key"),
	CONSTRAINT "command_outbox_effect_key_check" CHECK (length(btrim("command_outbox"."effect_key")) > 0),
	CONSTRAINT "command_outbox_kind_check" CHECK (length(btrim("command_outbox"."kind")) > 0),
	CONSTRAINT "command_outbox_state_check" CHECK ("command_outbox"."state" in ('pending', 'dispatched', 'reconcile_required', 'succeeded', 'failed')),
	CONSTRAINT "command_outbox_attempt_count_check" CHECK ("command_outbox"."attempt_count" >= 0)
);

--> statement-breakpoint
CREATE TABLE "command_receipts" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"pending_action_id" text,
	"command" text NOT NULL,
	"principal_key" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"actor_chain" jsonb NOT NULL,
	"result_ref" jsonb NOT NULL,
	"committed_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "command_receipts_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "command_receipts_idempotency_uq" UNIQUE("workspace_id","principal_key","idempotency_key"),
	CONSTRAINT "command_receipts_command_check" CHECK (length(btrim("command_receipts"."command")) > 0),
	CONSTRAINT "command_receipts_principal_key_check" CHECK (length(btrim("command_receipts"."principal_key")) > 0),
	CONSTRAINT "command_receipts_idempotency_key_check" CHECK (length(btrim("command_receipts"."idempotency_key")) > 0),
	CONSTRAINT "command_receipts_request_hash_check" CHECK ("command_receipts"."request_hash" ~ '^[0-9a-f]{64}$')
);

--> statement-breakpoint
CREATE TABLE "dependency_contracts" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"upstream_task_id" text NOT NULL,
	"downstream_task_id" text NOT NULL,
	"output_port" text NOT NULL,
	"unlock_on" text NOT NULL,
	"repo_id" text,
	"target_ref" text,
	"legacy_relation_id" text,
	"status" text NOT NULL,
	"satisfied_revision_id" text,
	"satisfied_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "dependency_contracts_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "dependency_contracts_output_port_check" CHECK (length(btrim("dependency_contracts"."output_port")) > 0),
	CONSTRAINT "dependency_contracts_unlock_on_check" CHECK ("dependency_contracts"."unlock_on" in ('artifact_accepted', 'pr_merged')),
	CONSTRAINT "dependency_contracts_repo_id_check" CHECK (length(btrim("dependency_contracts"."repo_id")) > 0),
	CONSTRAINT "dependency_contracts_target_ref_check" CHECK (length(btrim("dependency_contracts"."target_ref")) > 0),
	CONSTRAINT "dependency_contracts_status_check" CHECK ("dependency_contracts"."status" in ('active', 'satisfied', 'superseded', 'cancelled')),
	CONSTRAINT "dependency_contracts_tasks_check" CHECK ("dependency_contracts"."upstream_task_id" <> "dependency_contracts"."downstream_task_id"),
	CONSTRAINT "dependency_contracts_merge_target_check" CHECK ("dependency_contracts"."unlock_on" <> 'pr_merged' or ("dependency_contracts"."repo_id" is not null and "dependency_contracts"."target_ref" is not null)),
	CONSTRAINT "dependency_contracts_satisfaction_check" CHECK (("dependency_contracts"."status" = 'satisfied') = ("dependency_contracts"."satisfied_at" is not null) and ("dependency_contracts"."status" = 'satisfied') = ("dependency_contracts"."satisfied_revision_id" is not null))
);

--> statement-breakpoint
CREATE TABLE "pending_actions" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text,
	"session_id" text,
	"initiator_user_id" text,
	"initiator_auth_kind" text,
	"initiator_credential_id" text,
	"request_principal_key" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"command" text NOT NULL,
	"policy_tier" text NOT NULL,
	"policy_version" integer NOT NULL,
	"canonical_payload" jsonb NOT NULL,
	"payload_hash" text NOT NULL,
	"target_fingerprint" text NOT NULL,
	"preview_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text NOT NULL,
	"decided_by" text,
	"decided_at" timestamp,
	"expires_at" timestamp NOT NULL,
	"resolution_note" text,
	"created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	"updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
	CONSTRAINT "pending_actions_workspace_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "pending_actions_idempotency_uq" UNIQUE("workspace_id","request_principal_key","idempotency_key"),
	CONSTRAINT "pending_actions_request_principal_key_check" CHECK (length(btrim("pending_actions"."request_principal_key")) > 0),
	CONSTRAINT "pending_actions_idempotency_key_check" CHECK (length(btrim("pending_actions"."idempotency_key")) > 0),
	CONSTRAINT "pending_actions_command_check" CHECK (length(btrim("pending_actions"."command")) > 0),
	CONSTRAINT "pending_actions_initiator_auth_kind_check" CHECK ("pending_actions"."initiator_auth_kind" in ('human_interactive', 'api_key', 'device_session', 'mcp_oauth', 'impersonated')),
	CONSTRAINT "pending_actions_policy_tier_check" CHECK ("pending_actions"."policy_tier" in ('ask')),
	CONSTRAINT "pending_actions_policy_version_check" CHECK ("pending_actions"."policy_version" >= 1),
	CONSTRAINT "pending_actions_payload_hash_check" CHECK ("pending_actions"."payload_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "pending_actions_target_fingerprint_check" CHECK (length(btrim("pending_actions"."target_fingerprint")) > 0),
	CONSTRAINT "pending_actions_status_check" CHECK ("pending_actions"."status" in ('pending', 'confirmed', 'cancelled', 'expired', 'conflict', 'superseded'))
);

--> statement-breakpoint
ALTER TABLE "command_outbox" ADD CONSTRAINT "command_outbox_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_outbox" ADD CONSTRAINT "command_outbox_receipt_fk" FOREIGN KEY ("workspace_id","receipt_id") REFERENCES "public"."command_receipts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_receipts" ADD CONSTRAINT "command_receipts_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_receipts" ADD CONSTRAINT "command_receipts_pending_action_fk" FOREIGN KEY ("workspace_id","pending_action_id") REFERENCES "public"."pending_actions"("workspace_id","id") ON DELETE set null ("pending_action_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dependency_contracts" ADD CONSTRAINT "dependency_contracts_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dependency_contracts" ADD CONSTRAINT "dependency_contracts_upstream_task_fk" FOREIGN KEY ("project_id","upstream_task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dependency_contracts" ADD CONSTRAINT "dependency_contracts_downstream_task_fk" FOREIGN KEY ("project_id","downstream_task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dependency_contracts" ADD CONSTRAINT "dependency_contracts_satisfied_revision_fk" FOREIGN KEY ("workspace_id","satisfied_revision_id") REFERENCES "public"."artifact_revisions"("workspace_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "dependency_contracts" ADD CONSTRAINT "dependency_contracts_legacy_relation_fk" FOREIGN KEY ("legacy_relation_id") REFERENCES "public"."task_relation"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dependency_contracts" ADD CONSTRAINT "dependency_contracts_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_session_fk" FOREIGN KEY ("session_id") REFERENCES "public"."chat_sessions"("session_id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_initiator_user_fk" FOREIGN KEY ("initiator_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_decided_by_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "command_outbox_dispatch_idx" ON "command_outbox" USING btree ("workspace_id","state","lease_until") WHERE "command_outbox"."state" in ('pending', 'dispatched', 'reconcile_required');
--> statement-breakpoint
CREATE UNIQUE INDEX "command_receipts_pending_action_idx" ON "command_receipts" USING btree ("workspace_id","pending_action_id") WHERE "command_receipts"."pending_action_id" is not null;
--> statement-breakpoint
CREATE INDEX "pending_actions_pending_idx" ON "pending_actions" USING btree ("workspace_id","expires_at") WHERE "pending_actions"."status" = 'pending';
--> statement-breakpoint
CREATE FUNCTION enoia_v2_pending_actions_insert() RETURNS trigger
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
CREATE TRIGGER pending_actions_insert BEFORE INSERT ON "pending_actions"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_pending_actions_insert();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_pending_actions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "workspace" WHERE "id" = OLD.workspace_id) OR
      (OLD.project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "project" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.project_id))
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'pending_actions requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.session_id IS DISTINCT FROM OLD.session_id OR NEW.initiator_user_id IS DISTINCT FROM OLD.initiator_user_id OR NEW.decided_by IS DISTINCT FROM OLD.decided_by) AND
     (to_jsonb(NEW) - ARRAY['session_id', 'initiator_user_id', 'decided_by']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['session_id', 'initiator_user_id', 'decided_by']) AND
     (NEW.session_id IS NOT DISTINCT FROM OLD.session_id OR (NEW.session_id IS NULL AND NOT EXISTS (SELECT 1 FROM "chat_sessions" WHERE "session_id" = OLD.session_id))) AND
     (NEW.initiator_user_id IS NOT DISTINCT FROM OLD.initiator_user_id OR (NEW.initiator_user_id IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.initiator_user_id))) AND
     (NEW.decided_by IS NOT DISTINCT FROM OLD.decided_by OR (NEW.decided_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.decided_by))) THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'resolution_note', 'updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'resolution_note', 'updated_at']) THEN
    RAISE EXCEPTION 'pending_actions definition is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'Resolved pending actions are final' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER pending_actions_guard BEFORE UPDATE OR DELETE ON "pending_actions"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_pending_actions_guard();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_pending_actions_chat_sessions_scope() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pending_actions WHERE session_id = OLD.session_id) THEN
    RAISE EXCEPTION 'Referenced chat_sessions scope cannot be reassigned' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER pending_actions_chat_sessions_scope BEFORE UPDATE OF workspace_id ON "chat_sessions"
FOR EACH ROW WHEN (OLD.workspace_id IS DISTINCT FROM NEW.workspace_id) EXECUTE FUNCTION enoia_v2_pending_actions_chat_sessions_scope();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_command_receipts_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "workspace" WHERE "id" = OLD.workspace_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'command_receipts requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.pending_action_id IS DISTINCT FROM OLD.pending_action_id) AND
     (to_jsonb(NEW) - ARRAY['pending_action_id']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['pending_action_id']) AND
     (NEW.pending_action_id IS NOT DISTINCT FROM OLD.pending_action_id OR (NEW.pending_action_id IS NULL AND NOT EXISTS (SELECT 1 FROM "pending_actions" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.pending_action_id))) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'command_receipts is append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER command_receipts_guard BEFORE UPDATE OR DELETE ON "command_receipts"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_command_receipts_guard();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_command_outbox_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "workspace" WHERE "id" = OLD.workspace_id) OR
      NOT EXISTS (SELECT 1 FROM "command_receipts" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.receipt_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'command_outbox requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['state', 'lease_until', 'provider_ref', 'error_code', 'attempt_count', 'updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['state', 'lease_until', 'provider_ref', 'error_code', 'attempt_count', 'updated_at']) THEN
    RAISE EXCEPTION 'command_outbox definition is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER command_outbox_guard BEFORE UPDATE OR DELETE ON "command_outbox"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_command_outbox_guard();
--> statement-breakpoint
ALTER TABLE ticket_runs ADD COLUMN reported_last_seq integer CONSTRAINT ticket_runs_reported_last_seq_check CHECK (reported_last_seq >= 0);
--> statement-breakpoint
CREATE UNIQUE INDEX dependency_contracts_edge_uq ON dependency_contracts(workspace_id,project_id,upstream_task_id,downstream_task_id,output_port,unlock_on) WHERE status IN ('active','satisfied');
--> statement-breakpoint
CREATE FUNCTION enoia_v2_contract_satisfaction() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.satisfied_revision_id IS NOT NULL THEN
    PERFORM 1 FROM artifact_revisions r JOIN artifacts a ON a.id = r.artifact_id AND a.workspace_id = r.workspace_id
      WHERE NEW.status = 'satisfied' AND r.id = NEW.satisfied_revision_id AND a.workspace_id = NEW.workspace_id
        AND a.project_id = NEW.project_id AND a.task_id = NEW.upstream_task_id
        AND EXISTS (
          SELECT 1 FROM attempt_ports p JOIN node_attempts n ON n.id = p.attempt_id AND n.workspace_id = p.workspace_id
          WHERE p.artifact_revision_id = r.id AND p.workspace_id = r.workspace_id AND p.direction = 'out' AND p.port_key = NEW.output_port
            AND (r.producer_attempt_id IS NULL OR n.id = r.producer_attempt_id) AND n.project_id = NEW.project_id AND n.task_id = NEW.upstream_task_id);
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid dependency satisfaction evidence' USING ERRCODE = '23514'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER dependency_contract_satisfaction BEFORE INSERT OR UPDATE OF workspace_id, project_id, upstream_task_id, output_port, status, satisfied_revision_id ON dependency_contracts
FOR EACH ROW EXECUTE FUNCTION enoia_v2_contract_satisfaction();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_dependency_contracts_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.legacy_relation_id IS NOT NULL THEN
    PERFORM 1 FROM "task_relation" WHERE id = NEW.legacy_relation_id AND source_task_id = NEW.upstream_task_id AND target_task_id = NEW.downstream_task_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Legacy relation must match the dependency endpoints' USING ERRCODE = '23503'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER dependency_contracts_insert BEFORE INSERT ON "dependency_contracts"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_dependency_contracts_insert();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_dependency_contracts_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND (
      NOT EXISTS (SELECT 1 FROM "project" WHERE "workspace_id" = OLD.workspace_id AND "id" = OLD.project_id) OR
      NOT EXISTS (SELECT 1 FROM "task" WHERE "project_id" = OLD.project_id AND "id" = OLD.upstream_task_id) OR
      NOT EXISTS (SELECT 1 FROM "task" WHERE "project_id" = OLD.project_id AND "id" = OLD.downstream_task_id)
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'dependency_contracts requires an owning parent cascade' USING ERRCODE = '23514';
  END IF;
  IF pg_trigger_depth() > 1 AND
     (NEW.legacy_relation_id IS DISTINCT FROM OLD.legacy_relation_id OR NEW.created_by IS DISTINCT FROM OLD.created_by) AND
     (to_jsonb(NEW) - ARRAY['legacy_relation_id', 'created_by']) IS NOT DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['legacy_relation_id', 'created_by']) AND
     (NEW.legacy_relation_id IS NOT DISTINCT FROM OLD.legacy_relation_id OR (NEW.legacy_relation_id IS NULL AND NOT EXISTS (SELECT 1 FROM "task_relation" WHERE "id" = OLD.legacy_relation_id))) AND
     (NEW.created_by IS NOT DISTINCT FROM OLD.created_by OR (NEW.created_by IS NULL AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD.created_by))) THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'satisfied_revision_id', 'satisfied_at', 'updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status', 'satisfied_revision_id', 'satisfied_at', 'updated_at']) THEN
    RAISE EXCEPTION 'dependency_contracts definition is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status <> 'active' OR NEW.status = 'active' THEN
    RAISE EXCEPTION 'Dependency contracts only transition out of active' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER dependency_contracts_guard BEFORE UPDATE OR DELETE ON "dependency_contracts"
FOR EACH ROW EXECUTE FUNCTION enoia_v2_dependency_contracts_guard();
--> statement-breakpoint
CREATE FUNCTION enoia_v2_dependency_contracts_task_relation_scope() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM dependency_contracts WHERE legacy_relation_id = OLD.id) THEN
    RAISE EXCEPTION 'Referenced task_relation scope cannot be reassigned' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER dependency_contracts_task_relation_scope BEFORE UPDATE OF source_task_id, target_task_id ON "task_relation"
FOR EACH ROW WHEN (OLD.source_task_id IS DISTINCT FROM NEW.source_task_id OR OLD.target_task_id IS DISTINCT FROM NEW.target_task_id) EXECUTE FUNCTION enoia_v2_dependency_contracts_task_relation_scope();
