import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { withVerificationDatabase } from "./isolated-verification-db.mjs";

const requireApi = createRequire(new URL("../apps/api/package.json", import.meta.url));
const { drizzle } = requireApi("drizzle-orm/node-postgres");
const { readMigrationFiles } = requireApi("drizzle-orm/migrator");
const migrations = readMigrationFiles({
  migrationsFolder: fileURLToPath(new URL("../apps/api/drizzle", import.meta.url)),
});
const digest = "a".repeat(64);
const fk = "23503",
  immutable = "23514",
  unique = "23505";

let rejected = 0;
async function reject(label, operation, code, constraint) {
  try {
    await operation;
  } catch (error) {
    assert.equal(error.code, code, `${label}: expected ${code}, received ${error.code}`);
    if (constraint) assert.equal(error.constraint, constraint, label);
    rejected++;
    return;
  }
  assert.fail(`${label}: statement unexpectedly succeeded`);
}

async function ledger(db, end) {
  const { rows } = await db.query(
    "SELECT hash, created_at::text FROM drizzle.__drizzle_migrations ORDER BY id",
  );
  assert.deepEqual(
    rows,
    migrations.slice(0, end + 1).map((m) => ({ hash: m.hash, created_at: String(m.folderMillis) })),
  );
}

async function upgrade(db, migrateRange, checkSnapshot) {
  // The helper migrates a fresh template0 database before invoking us. Reset ONLY
  // that disposable database, so the second path has a genuine pre-A schema.
  await db.query("DROP SCHEMA drizzle CASCADE");
  await db.query("DROP SCHEMA public CASCADE");
  await db.query("CREATE SCHEMA public");
  await migrateRange(migrations.slice(0, 85));
  await ledger(db, 84);
  assert.equal((await db.query("SELECT to_regclass('roles') AS id")).rows[0].id, null);
  await db.query(
    "INSERT INTO workspace(id,name,slug,created_at) VALUES ('w','Legacy','legacy',now()), ('w2','Other','other',now())",
  );
  await db.query(
    "INSERT INTO project(id,workspace_id,name,slug) VALUES ('p','w','Legacy project','p'), ('p2','w','Second','p2'), ('p3','w2','Other','p3')",
  );
  await db.query(
    `INSERT INTO task(id,project_id,title,number) VALUES ('t','p','Original task',1), ('t2','p','Second task',2), ('t3','p2','Other project task',1)`,
  );
  await db.query(
    `INSERT INTO project_workflows(workspace_id,project_id,version,template_key,config) VALUES ('w','p',4,'custom','{"legacy":true}')`,
  );
  await db.query(`INSERT INTO "user"(id,name,email) VALUES ('upgrade-user','Upgrade','upgrade@example.invalid')`);
  await db.query(`INSERT INTO ticket_runs(run_id,workspace_id,project_id,task_id,initiated_by,role,status,snapshot,fence,released_at)
    VALUES ('upgrade-run','w','p','t','upgrade-user','developer','succeeded','{}',1,now())`);
  await db.query(`INSERT INTO run_deliveries(delivery_id,run_id,fence,workspace_id,project_id,task_id,repo_owner,repo_name,
      base_branch,head_branch,base_commit,head_commit,status,updated_at)
    VALUES ('upgrade-delivery','upgrade-run',1,'w','p','t','org','repo','main','enoia/old','base','head','failed','2026-01-15'),
           ('upgrade-pending','upgrade-run',2,'w','p','t','org','repo','main','enoia/old','base','head','pending','2026-01-16')`);
  const legacy = () =>
    db.query(
      `SELECT to_jsonb(t) AS task, to_jsonb(w) AS workflow FROM task t JOIN project_workflows w USING (project_id) WHERE t.id='t'`,
    );
  const { rows: before } = await legacy();
  assert.equal(before.length, 1);
  for (let version = 85; version <= 88; version++) {
    await migrateRange(migrations.slice(0, version + 1));
    await ledger(db, version);
    await checkSnapshot(db, version);
  }
  assert.deepEqual((await db.query(`SELECT status, push_attempted_at = updated_at AS backfilled FROM run_deliveries
    WHERE delivery_id IN ('upgrade-delivery','upgrade-pending') AND pushed_at IS NULL AND pr_url IS NULL ORDER BY status`)).rows,
    [{ status: "failed", backfilled: true }, { status: "pending", backfilled: true }]);
  console.log("PASS ambiguous pre-0088 failed and pending deliveries preserve the push attempt timestamp");
  assert.deepEqual((await legacy()).rows, before);
  console.log("PASS 0084 upgrade preserves native tasks and legacy workflow configuration");
}

async function verifyContracts(db) {
  const q = (sql, args) => db.query(sql, args);
  // Identifiers come exclusively from fixture literals. All values are parameters.
  const put = (table, record) => {
    const fields = Object.keys(record);
    return q(
      `INSERT INTO "${table}" (${fields.map((k) => `"${k}"`).join(",")}) VALUES (${fields.map((_, i) => "$" + (i + 1)).join(",")})`,
      Object.values(record),
    );
  };
  const update = (table, id, changes) => {
    const fields = Object.keys(changes);
    return q(`UPDATE "${table}" SET ${fields.map((k, i) => `"${k}"=$${i + 2}`).join(",")} WHERE id=$1`, [
      id,
      ...Object.values(changes),
    ]);
  };
  const count = async (sql, n) =>
    assert.equal((await q(`SELECT count(*)::int AS n FROM ${sql}`)).rows[0].n, n, sql);
  const w = { workspace_id: "w" },
    p = { ...w, project_id: "p" },
    task = { ...p, task_id: "t" };
  const auth = {
    id: "actor",
    name: "Actor",
    email: "actor@example.test",
    email_verified: false,
  };
  await put("user", auth);
  const ownerSession = {
    ...w,
    session_id: "chat",
    created_by: "actor",
    scope_kind: "global",
  };
  await put("chat_sessions", ownerSession);
  await put("chat_sessions", {
    ...ownerSession,
    workspace_id: "w2",
    session_id: "foreign-chat",
  });
  await put("column", {
    id: "col",
    project_id: "p",
    slug: "ready",
    name: "Ready",
  });
  await put("column", {
    id: "foreign-col",
    project_id: "p2",
    slug: "ready",
    name: "Ready",
  });
  await put("delivery_projects", { ...p, ready_column_id: "col" });
  await count("delivery_projects WHERE writer_mode='legacy' AND writer_epoch=1", 1);
  await reject("projection scope", q("UPDATE delivery_projects SET done_column_id='foreign-col'"), fk);
  await reject("duplicate stages", q("UPDATE delivery_projects SET done_column_id='col'"), immutable);
  await reject("bound column delete", q("DELETE FROM \"column\" WHERE id='col'"), fk);
  await q("UPDATE delivery_projects SET writer_epoch=2");
  await reject("writer epoch rollback", q("UPDATE delivery_projects SET writer_epoch=1"), immutable);
  const role = {
    ...w,
    id: "role",
    key: "custom-role",
    display_name: "Role",
    hard_capability_ceiling: ["doc_read"],
  };
  await reject("mode change without epoch", q("update delivery_projects set writer_mode='v2'"), immutable);
  await q("update delivery_projects set writer_mode='v2', writer_epoch=3");
  await put("roles", role);
  for (const capabilities of [["doc_read", "doc_read"], [null], ["invented"]]) {
    await reject(
      "invalid capability set",
      update("roles", "role", { hard_capability_ceiling: capabilities }),
      immutable,
      "roles_hard_capability_ceiling_check",
    );
  }
  const revision = {
    ...w,
    id: "rr",
    role_id: "role",
    version: 1,
    responsibilities: "Author",
    instructions_content: "Draft",
    content_sha256: digest,
    published_by: "actor",
  };
  await put("role_revisions", revision);
  await update("roles", "role", { current_revision_id: "rr" });
  const profile = {
    ...w,
    id: "bp",
    profile_key: "pool",
    version: 1,
    kind: "acp_runtime",
    display_name: "Pool",
    model: "test",
    capabilities: ["doc_read"],
    data_boundary: "local_only",
    billing_kind: "workspace",
    managed_pool_key: "managed",
  };
  await put("backend_profiles", profile);
  const personal = {
    ...profile,
    id: "personal",
    profile_key: "personal",
    owner_user_id: "actor",
    billing_kind: "personal",
    created_by: "actor",
  };
  await put("backend_profiles", personal);
  const config = {
    ...w,
    id: "conf",
    owner_user_id: "actor",
    provider: "openai_compatible",
    model: "fixture",
    base_url: "https://invalid.example",
    key_id: "fixture",
    nonce: "fixture",
    tag: "fixture",
    ciphertext: "fixture",
    key_mask: "fixture",
  };
  await put("chat_model_configs", config);
  const direct = {
    ...personal,
    id: "direct",
    profile_key: "direct",
    kind: "direct_llm_api",
    managed_pool_key: null,
    chat_model_config_id: "conf",
  };
  await put("backend_profiles", direct);
  const node = {
    ...w,
    node_id: "runtime",
    owner_user_id: "actor",
    name: "fixture",
    visibility: "personal",
    token_id: "fixture-id",
    token_hash: "fixture-hash",
  };
  await put("runtime_nodes", node);
  await put("backend_profiles", {
    ...personal,
    id: "node",
    profile_key: "node",
    runtime_node_id: "runtime",
    managed_pool_key: null,
  });
  for (const extra of [
    { managed_pool_key: null },
    { runtime_node_id: "runtime" },
    { kind: "direct_llm_api" },
    {
      kind: "direct_llm_api",
      chat_model_config_id: "conf",
      owner_user_id: "actor",
      billing_kind: "personal",
    },
    { managed_pool_key: null, disabled_at: new Date() },
  ]) {
    await reject(
      "backend exclusive reference",
      put("backend_profiles", {
        ...profile,
        id: "bad",
        profile_key: "bad",
        ...extra,
      }),
      immutable,
    );
  }
  await reject(
    "cross-workspace model config",
    put("backend_profiles", { ...direct, id: "bad", workspace_id: "w2" }),
    fk,
  );
  await reject(
    "cross-workspace runtime",
    put("backend_profiles", {
      ...profile,
      id: "bad",
      workspace_id: "w2",
      managed_pool_key: null,
      runtime_node_id: "runtime",
    }),
    fk,
  );
  await reject("backend version edit", update("backend_profiles", "bp", { model: "changed" }), immutable);
  await reject(
    "manual owner detach",
    update("backend_profiles", "personal", { owner_user_id: null }),
    immutable,
  );
  await reject(
    "personal runtime billed to workspace",
    put("backend_profiles", {
      ...profile,
      id: "wrong-bill",
      managed_pool_key: null,
      runtime_node_id: "runtime",
    }),
    fk,
  );
  await put("user", { ...auth, id: "second-owner", email: "second@example.test" });
  await reject(
    "personal runtime wrong owner",
    put("backend_profiles", {
      ...personal,
      id: "wrong-owner",
      owner_user_id: "second-owner",
      managed_pool_key: null,
      runtime_node_id: "runtime",
    }),
    fk,
  );
  await reject(
    "live profile with reason",
    update("backend_profiles", "bp", { disabled_reason: "wrong" }),
    immutable,
  );
  await put("backend_profiles", {
    ...profile,
    id: "disabled",
    profile_key: "disabled",
    disabled_at: new Date(),
    disabled_reason: "offline",
  });
  await reject(
    "disabled reason immutable",
    update("backend_profiles", "disabled", { disabled_reason: "rewritten" }),
    immutable,
  );
  const binding = {
    ...p,
    id: "binding",
    role_id: "role",
    role_revision_id: "rr",
    backend_profile_id: "bp",
    version: 1,
    narrowed_capabilities: ["doc_read"],
  };
  await reject(
    "binding ceiling",
    put("project_role_bindings", {
      ...binding,
      narrowed_capabilities: ["exec_test"],
    }),
    immutable,
  );
  await put("project_role_bindings", binding);
  await reject(
    "role binding blocks rollback",
    q("update delivery_projects set writer_mode='legacy',writer_epoch=4"),
    immutable,
  );
  await reject(
    "lower ceiling with live grant",
    update("roles", "role", { hard_capability_ceiling: [] }),
    immutable,
  );
  await reject("role identity", update("roles", "role", { key: "changed" }), immutable);
  await update("project_role_bindings", "binding", {
    is_active: false,
    retired_at: new Date(),
  });
  await reject(
    "reactivate binding",
    update("project_role_bindings", "binding", {
      is_active: true,
      retired_at: null,
    }),
    immutable,
  );
  await reject("delete live revision", q("DELETE FROM role_revisions WHERE id='rr'"), immutable);

  const art = {
    ...task,
    id: "artifact",
    key: "candidate",
    kind: "prd",
    created_by: "actor",
  };
  const rev = {
    ...w,
    id: "ar",
    artifact_id: "artifact",
    revision_no: 1,
    kind: "prd",
    sha256: digest,
    bytes: 5,
    content_text: "Draft",
    extraction_status: "not_applicable",
    created_by: "actor",
  };
  await reject("cross-workspace project", put("artifacts", { ...art, workspace_id: "w2" }), fk);
  await reject("cross-project task", put("artifacts", { ...art, task_id: "t3" }), fk);
  await put("artifacts", art);
  await put("artifact_revisions", rev);
  await put("artifact_revisions", { ...rev, id: "no-output-proof", revision_no: 30 });
  await update("artifacts", "artifact", { current_revision_id: "ar" });
  await put("artifacts", { ...art, id: "other", key: "other", task_id: "t2" });
  await put("artifact_revisions", {
    ...rev,
    id: "other-r",
    artifact_id: "other",
  });
  await reject(
    "cross-artifact revision pointer",
    update("artifacts", "artifact", { current_revision_id: "other-r" }),
    fk,
  );
  await reject("cross-task identity edit", update("artifacts", "artifact", { task_id: "t2" }), immutable);
  await reject(
    "revision content edit",
    update("artifact_revisions", "ar", { content_text: "Changed" }),
    immutable,
  );
  await put("artifacts", {
    ...w,
    id: "flow",
    key: "workflow",
    kind: "workflow_graph",
  });
  await put("artifact_revisions", {
    ...rev,
    id: "flow-r",
    artifact_id: "flow",
    kind: "workflow_graph",
  });
  const doc = {
    ...w,
    id: "doc",
    artifact_id: "flow",
    library_kind: "process",
    authority: "platform",
    scope: "workspace",
    title: "Workflow",
    lifecycle_state: "published",
    published_revision_id: "flow-r",
    mirror_status: "none",
  };
  await reject(
    "library rejects task artifact",
    put("library_documents", {
      ...doc,
      id: "bad",
      scope: "project",
      project_id: "p",
      artifact_id: "artifact",
      published_revision_id: "ar",
    }),
    fk,
  );
  await reject(
    "library rejects project mismatch",
    put("library_documents", { ...doc, id: "bad", scope: "project", project_id: "p" }),
    fk,
  );
  await put("library_documents", doc);
  await put("library_publications", {
    ...w,
    id: "publication",
    document_id: "doc",
    artifact_id: "flow",
    revision_id: "flow-r",
    seq: 1,
    to_state: "published",
    actor_user_id: "actor",
    actor_snapshot: { name: "Actor" },
  });
  await put("workflow_revisions", {
    ...w,
    id: "wr",
    workflow_key: "flow",
    version: 1,
    library_document_id: "doc",
    library_artifact_id: "flow",
    library_revision_id: "flow-r",
    schema_version: 2,
    graph: {},
    digest,
    published_by: "actor",
    published_by_snapshot: "Actor",
  });
  const instance = {
    ...task,
    id: "instance",
    workflow_revision_id: "wr",
    stage: "ready",
    disposition: "normal",
    created_by: "actor",
  };
  await put("artifacts", { ...p, id: "private-flow", key: "private", kind: "workflow_graph" });
  await put("artifact_revisions", {
    ...rev,
    id: "private-r",
    artifact_id: "private-flow",
    kind: "workflow_graph",
  });
  await put("library_documents", {
    ...doc,
    id: "private-doc",
    scope: "project",
    project_id: "p",
    artifact_id: "private-flow",
    published_revision_id: "private-r",
  });
  await q(
    "insert into workflow_revisions(id,workspace_id,workflow_key,version,library_document_id,library_artifact_id,library_revision_id,schema_version,graph,digest,published_by_snapshot) select 'private-wr',workspace_id,'private',1,'private-doc','private-flow','private-r',schema_version,graph,digest,published_by_snapshot from workflow_revisions where id='wr'",
  );
  await reject(
    "private workflow in another project",
    put("workflow_instances", {
      ...instance,
      project_id: "p2",
      task_id: "t3",
      workflow_revision_id: "private-wr",
    }),
    fk,
  );
  await put("workflow_instances", instance);
  for (const mode of ["draining", "legacy"])
    await reject(
      "rollback after v2 write",
      q("update delivery_projects set writer_mode=$1, writer_epoch=4", [mode]),
      immutable,
    );
  await put("workflow_instances", { ...instance, id: "i2", task_id: "t2" });
  await reject(
    "instance candidate from another task",
    update("workflow_instances", "instance", {
      current_candidate_artifact_id: "other",
      current_candidate_revision_id: "other-r",
    }),
    fk,
  );
  await update("workflow_instances", "instance", {
    status_revision: 1,
    current_candidate_artifact_id: "artifact",
    current_candidate_revision_id: "ar",
  });
  await reject(
    "instance revision rollback",
    update("workflow_instances", "instance", { status_revision: 0 }),
    immutable,
  );
  const attempt = {
    ...task,
    id: "attempt",
    instance_id: "instance",
    role_revision_id: "rr",
    backend_profile_id: "bp",
    node_key: "draft",
    attempt_no: 1,
    fence: 1,
    state: "running",
    actual_backend_snapshot: { model: "fixture" },
    billing_owner: { kind: "workspace" },
    granted_capabilities: ["doc_read"],
    data_boundary: "local_only",
    initiated_by: "actor",
  };
  await reject("cross-task instance", put("node_attempts", { ...attempt, instance_id: "i2" }), fk);
  await put("node_attempts", attempt);
  await reject(
    "second live attempt",
    put("node_attempts", { ...attempt, id: "second", attempt_no: 2 }),
    unique,
    "node_attempts_unreleased_idx",
  );
  await reject(
    "release while unreconciled",
    update("node_attempts", "attempt", {
      state: "reconcile_required",
      released_at: new Date(),
    }),
    immutable,
    "node_attempts_release_check",
  );
  await reject(
    "terminal without release",
    update("node_attempts", "attempt", { state: "succeeded" }),
    immutable,
    "node_attempts_release_check",
  );
  await update("node_attempts", "attempt", {
    state: "succeeded",
    released_at: new Date(),
    release_evidence: { exit: 0 },
  });
  await put("node_attempts", {
    ...attempt,
    id: "second",
    attempt_no: 2,
    fence: 2,
  });
  await reject(
    "grant edit",
    update("node_attempts", "second", { granted_capabilities: ["exec_test"] }),
    immutable,
  );
  for (const [field, value] of [
    ["error_code", "changed"],
    ["error_message", "changed"],
    ["execution_ref", "changed"],
    ["lease_expires_at", new Date()],
  ])
    await reject(
      `released attempt ${field}`,
      update("node_attempts", "attempt", { [field]: value }),
      immutable,
    );
  // A workspace-scoped produced revision survives task deletion and only loses its pointer.
  await put("artifact_revisions", {
    ...rev,
    id: "produced",
    artifact_id: "flow",
    revision_no: 2,
    producer_attempt_id: "attempt",
  });
  await reject(
    "direct producer detach",
    update("artifact_revisions", "produced", { producer_attempt_id: null }),
    immutable,
  );
  await put("attempt_ports", {
    ...w,
    attempt_id: "attempt",
    direction: "out",
    port_key: "prd",
    ordinal: 0,
    artifact_revision_id: "ar",
  });
  const manifest = {
    ...w,
    id: "manifest",
    attempt_id: "attempt",
    backend_profile_id: "bp",
    manifest_digest: digest,
    policy_version: 1,
    budget: {},
    ordered_entries: "[]",
    data_destination: "local_only",
  };
  await put("context_manifests", manifest);
  for (const fields of [
    { attempt_id: null },
    { session_id: "chat", turn_no: 1 },
    { attempt_id: null, session_id: "chat" },
  ]) {
    await reject(
      "context owner XOR and turn",
      put("context_manifests", { ...manifest, id: "bad", ...fields }),
      immutable,
      "context_manifests_owner_check",
    );
  }
  await reject(
    "context foreign session",
    put("context_manifests", {
      ...manifest,
      id: "bad",
      attempt_id: null,
      session_id: "foreign-chat",
      turn_no: 1,
    }),
    fk,
  );
  await put("context_manifests", {
    ...manifest,
    id: "turn",
    attempt_id: null,
    session_id: "chat",
    turn_no: 1,
  });
  await put("context_reads", {
    ...w,
    manifest_id: "manifest",
    seq: 1,
    artifact_revision_id: "ar",
    fragment_sha256: digest,
    bytes: 5,
  });
  await put("workflow_events", {
    ...w,
    instance_id: "instance",
    seq: 1,
    event_key: "done",
    attempt_id: "attempt",
    type: "produced",
    payload: {},
    actor_chain: {},
  });
  console.log(
    "PASS tenant, project, task, artifact and session scope; ceilings, row guards, attempt serialization and context ownership",
  );

  const review = {
    ...task,
    id: "review",
    attempt_id: "attempt",
    subject_artifact_id: "artifact",
    subject_revision_id: "ar",
    kind: "review",
    verdict: "approve",
    findings: "[]",
    isolation_proof: {},
    is_independent: true,
  };
  for (const verdict of ["approve", "pass"])
    for (const invalid of [{ is_independent: false }, { p0_count: 1 }]) {
      await reject(
        "independence and P0",
        put("review_evidence", {
          ...review,
          kind: verdict === "pass" ? "qa" : "review",
          verdict,
          ...invalid,
        }),
        immutable,
        "review_evidence_approval_check",
      );
    }
  await reject(
    "review another task",
    put("review_evidence", {
      ...review,
      subject_artifact_id: "other",
      subject_revision_id: "other-r",
    }),
    fk,
  );
  await reject(
    "review another task attempt",
    put("review_evidence", {
      ...review,
      task_id: "t2",
      subject_artifact_id: "other",
      subject_revision_id: "other-r",
    }),
    fk,
    "review_evidence_attempt_fk",
  );
  for (const [kind, verdict] of [
    ["review", "pass"],
    ["qa", "approve"],
    ["review", "fail"],
    ["qa", "request_changes"],
  ])
    await reject(
      "verdict bound to kind",
      put("review_evidence", { ...review, kind, verdict }),
      immutable,
      "review_evidence_verdict_check",
    );
  await put("review_evidence", review);
  const decision = {
    ...task,
    id: "decision",
    instance_id: "instance",
    candidate_artifact_id: "artifact",
    candidate_revision_id: "ar",
    decision: "approved",
    expected_status_revision: 1,
    actor_user_id: "actor",
    actor_snapshot: { name: "Actor" },
    command_id: "accept",
    from_stage: "waiting_acceptance",
    to_stage: "done",
  };
  await reject(
    "decision another task",
    put("acceptance_decisions", {
      ...decision,
      candidate_artifact_id: "other",
      candidate_revision_id: "other-r",
    }),
    fk,
  );
  await reject(
    "decision another instance",
    put("acceptance_decisions", { ...decision, instance_id: "i2" }),
    fk,
  );
  await reject(
    "missing live actor",
    put("acceptance_decisions", { ...decision, actor_user_id: null }),
    immutable,
  );
  await reject(
    "blank rejection",
    put("acceptance_decisions", {
      ...decision,
      decision: "rejected",
      reason: "   ",
    }),
    immutable,
    "acceptance_decisions_reason_check",
  );
  await put("acceptance_decisions", decision);
  await reject(
    "duplicate decision command",
    put("acceptance_decisions", {
      ...decision,
      id: "d2",
      expected_status_revision: 2,
    }),
    unique,
    "acceptance_decisions_command_uq",
  );
  await reject(
    "duplicate decision revision",
    put("acceptance_decisions", {
      ...decision,
      id: "d2",
      command_id: "different",
    }),
    unique,
    "acceptance_decisions_status_revision_uq",
  );
  await reject(
    "direct actor detach",
    update("acceptance_decisions", "decision", { actor_user_id: null }),
    immutable,
  );
  await reject(
    "rewrite decision",
    update("acceptance_decisions", "decision", {
      actor_snapshot: { name: "changed" },
    }),
    immutable,
  );
  await update("node_attempts", "second", {
    state: "failed",
    released_at: new Date(),
  });
  await update("workflow_instances", "instance", {
    closed_at: new Date(),
    stage: "done",
  });
  await reject(
    "closed instance edit",
    update("workflow_instances", "instance", { stage: "ready" }),
    immutable,
  );
  console.log("PASS independent reviews and immutable, idempotent human decisions");

  const dependency = {
    ...p,
    id: "dep",
    upstream_task_id: "t",
    downstream_task_id: "t2",
    output_port: "prd",
    unlock_on: "artifact_accepted",
    status: "active",
  };
  await reject(
    "self dependency",
    put("dependency_contracts", { ...dependency, downstream_task_id: "t" }),
    immutable,
    "dependency_contracts_tasks_check",
  );
  for (const fields of [{}, { repo_id: "repo" }, { repo_id: "repo", target_ref: "  " }]) {
    await reject(
      "merge target required",
      put("dependency_contracts", {
        ...dependency,
        unlock_on: "pr_merged",
        ...fields,
      }),
      immutable,
    );
  }
  await put("artifacts", { ...art, id: "peer-art", key: "peer-art", project_id: "p2", task_id: "t3" });
  await put("artifact_revisions", { ...rev, id: "peer-revision", artifact_id: "peer-art" });
  // The artifact belongs to the upstream task but its output port belongs to a different task.
  await put("artifact_revisions", {
    ...rev,
    id: "wrong-producer",
    artifact_id: "other",
    revision_no: 2,
    producer_attempt_id: "attempt",
  });
  await put("attempt_ports", {
    ...w,
    attempt_id: "attempt",
    direction: "out",
    port_key: "prd",
    ordinal: 1,
    artifact_revision_id: "wrong-producer",
  });
  await reject(
    "output from another task attempt",
    put("dependency_contracts", {
      ...dependency,
      upstream_task_id: "t2",
      downstream_task_id: "t",
      status: "satisfied",
      satisfied_revision_id: "wrong-producer",
      satisfied_at: new Date(),
    }),
    immutable,
  );
  for (const [status, revision, port] of [
    ["active", "ar", "prd"],
    ["satisfied", "other-r", "prd"],
    ["satisfied", "peer-revision", "prd"],
    ["satisfied", "wrong-producer", "prd"],
    ["satisfied", "no-output-proof", "prd"],
    ["satisfied", "ar", "wrong-port"],
    ["satisfied", "flow-r", "prd"],
  ])
    await reject(
      "contract satisfaction provenance",
      put("dependency_contracts", {
        ...dependency,
        status,
        output_port: port,
        satisfied_revision_id: revision,
        satisfied_at: new Date(),
      }),
      immutable,
    );
  await put("dependency_contracts", { ...dependency, id: "cancelled", status: "cancelled" });
  await put("dependency_contracts", { ...dependency, id: "superseded", status: "superseded" });
  await put("dependency_contracts", dependency);
  await update("dependency_contracts", "dep", {
    status: "satisfied",
    satisfied_revision_id: "ar",
    satisfied_at: new Date(),
  });
  await reject(
    "replace satisfied evidence",
    update("dependency_contracts", "dep", { satisfied_revision_id: "other-r" }),
    immutable,
  );
  const action = {
    ...p,
    id: "action",
    session_id: "chat",
    initiator_user_id: "actor",
    request_principal_key: "requester",
    idempotency_key: "submit",
    command: "start",
    policy_tier: "ask",
    policy_version: 1,
    canonical_payload: { task: "t" },
    payload_hash: digest,
    target_fingerprint: "v1",
    status: "pending",
    expires_at: new Date(),
  };
  await reject(
    "invalid initiator",
    put("pending_actions", { ...action, initiator_auth_kind: "unknown" }),
    immutable,
    "pending_actions_initiator_auth_kind_check",
  );
  for (const kind of ["artifact", "pending", "stamp"]) {
    await put("project", { id: kind, workspace_id: "w", name: kind, slug: kind });
    await put("delivery_projects", { ...w, project_id: kind, writer_mode: "v2" });
    if (kind === "artifact")
      await put("artifacts", { ...art, id: kind + "-row", project_id: kind, task_id: null });
    if (kind === "pending")
      await put("pending_actions", {
        ...action,
        project_id: kind,
        id: kind,
        idempotency_key: kind,
        expires_at: new Date(Date.now() + 60000),
      });
    if (kind === "stamp") {
      await q(
        "update delivery_projects set first_v2_write_at=timezone('UTC', now()) where project_id='stamp'",
      );
      for (const value of ["null", "first_v2_write_at + interval '1 second'"])
        await reject(
          "immutable first write",
          q(`update delivery_projects set first_v2_write_at=${value} where project_id='stamp'`),
          immutable,
        );
    }
    for (const mode of ["draining", "legacy"])
      await reject(
        `${kind} blocks ${mode}`,
        q("update delivery_projects set writer_mode=$2,writer_epoch=2 where project_id=$1", [kind, mode]),
        immutable,
      );
    await q("delete from project where id=$1", [kind]);
  }
  await put("pending_actions", action);
  await put("pending_actions", {
    ...action,
    id: "workspace-action",
    project_id: null,
    session_id: null,
    idempotency_key: "workspace",
  });
  await put("artifacts", { ...p, id: "project-art", key: "project-art", kind: "prd" });
  const probe = await db.connect();
  try {
    await probe.query(`CREATE TEMP TABLE guard_check (target text, row_id text);
      CREATE FUNCTION pg_temp.verify_nested_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN EXECUTE format('DELETE FROM public.%I WHERE id=$1',NEW.target) USING NEW.row_id; RETURN NEW; END $$;
      CREATE TRIGGER guard_check AFTER INSERT ON guard_check FOR EACH ROW EXECUTE FUNCTION pg_temp.verify_nested_delete()`);
    for (const [table, id] of [
      ["context_manifests", "turn"],
      ["context_manifests", "manifest"],
      ["artifacts", "flow"],
      ["artifacts", "project-art"],
      ["library_documents", "doc"],
      ["pending_actions", "workspace-action"],
    ])
      await reject(
        `live parent ${table}/${id}`,
        probe.query("insert into pg_temp.guard_check values($1,$2)", [table, id]),
        immutable,
      );
  } finally {
    probe.release();
  }
  await reject(
    "action payload edit",
    update("pending_actions", "action", { canonical_payload: { task: "t2" } }),
    immutable,
  );
  await update("pending_actions", "action", {
    status: "confirmed",
    decided_by: "actor",
    decided_at: new Date(),
  });
  const receipt = {
    ...w,
    id: "receipt",
    pending_action_id: "action",
    command: "start",
    principal_key: "requester",
    idempotency_key: "submit",
    request_hash: digest,
    actor_chain: { user: "actor" },
    result_ref: { attempt: "attempt" },
  };
  await put("command_receipts", receipt);
  await reject(
    "duplicate action receipt",
    put("command_receipts", { ...receipt, id: "r2", idempotency_key: "new" }),
    unique,
    "command_receipts_pending_action_idx",
  );
  await put("command_outbox", {
    ...w,
    id: "effect",
    receipt_id: "receipt",
    effect_key: "dispatch",
    kind: "dispatch",
    payload_ref: { task: "t" },
    state: "pending",
  });
  await reject("outbox content edit", update("command_outbox", "effect", { payload_ref: {} }), immutable);
  await update("command_outbox", "effect", {
    state: "dispatched",
    attempt_count: 1,
  });
  console.log("PASS dependency, pending action, receipt and outbox contracts");

  await q("DELETE FROM \"user\" WHERE id='actor'");
  await count(
    `acceptance_decisions WHERE id='decision' AND actor_user_id IS NULL AND actor_snapshot='{"name":"Actor"}'::jsonb`,
    1,
  );
  await count("workflow_instances WHERE id='instance' AND created_by IS NULL AND closed_at IS NOT NULL", 1);
  await count(
    "backend_profiles WHERE billing_kind='personal' AND disabled_at IS NOT NULL AND disabled_reason IS NOT NULL AND owner_user_id IS NULL AND chat_model_config_id IS NULL AND runtime_node_id IS NULL",
    3,
  );
  await count(
    "pending_actions WHERE id='action' AND session_id IS NULL AND initiator_user_id IS NULL AND decided_by IS NULL",
    1,
  );
  await count("context_manifests WHERE id='turn'", 0);
  await count("backend_profiles WHERE id='bp' AND disabled_at IS NULL", 1);
  // Each parent deletion starts from the SAME populated graph. Roll back the first
  // two so the workspace cascade also exercises every FK and both circular pointers.
  const client = await db.connect();
  try {
    for (const [parent, id] of [
      ["task", "t"],
      ["project", "p"],
      ["workspace", "w"],
    ]) {
      await client.query("BEGIN");
      try {
        await client.query(`DELETE FROM ${parent} WHERE id=$1`, [id]);
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
        const residue = await client.query(
          "SELECT (SELECT count(*) FROM node_attempts) + (SELECT count(*) FROM acceptance_decisions) + (SELECT count(*) FROM review_evidence) + (SELECT count(*) FROM workflow_events) + (SELECT count(*) FROM attempt_ports) + (SELECT count(*) FROM context_reads) AS n",
        );
        assert.equal(Number(residue.rows[0].n), 0, parent);
        if (parent === "workspace") {
          assert.equal((await client.query("SELECT count(*)::int AS n FROM command_receipts")).rows[0].n, 0);
        } else {
          assert.deepEqual(
            (
              await client.query(
                "SELECT producer_attempt_id,content_text FROM artifact_revisions WHERE id='produced'",
              )
            ).rows,
            [{ producer_attempt_id: null, content_text: "Draft" }],
          );
          if (parent === "project")
            assert.deepEqual(
              (
                await client.query(
                  "SELECT pending_action_id,actor_chain FROM command_receipts WHERE id='receipt'",
                )
              ).rows,
              [{ pending_action_id: null, actor_chain: { user: "actor" } }],
            );
        }
      } finally {
        await client.query("ROLLBACK");
      }
    }
  } finally {
    client.release();
  }
  console.log("PASS genuine user, task, project and workspace cascades with immutable snapshots");
}

async function main() {
  const journal = "apps/api/drizzle/meta/_journal.json";
  const frozenEntries = JSON.parse(
    execFileSync("git", ["show", `32dc64b:${journal}`]),
  ).entries.slice(0, 85);
  // ADR 0021 permits only the engineering name to change in the frozen migrations.
  const firstRenamedMigration = 79;
  const historicalIdentifier = frozenEntries[firstRenamedMigration].tag.split("_")[1];
  const renameIdentifier = (value) => value.replaceAll(historicalIdentifier, "enoia");
  const historical = execFileSync("git", ["ls-tree", "-r", "--name-only", "32dc64b", "apps/api/drizzle"], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map((file) => ({ file, index: Number(file.match(/\/(\d{4})_/)?.[1]) }))
    .filter(({ index }) => index < frozenEntries.length);
  const sha = (data) => createHash("sha256").update(data).digest("hex");
  for (const { file, index } of historical) {
    const baseline = execFileSync("git", ["show", `32dc64b:${file}`], { maxBuffer: 16 * 1024 * 1024 });
    const renamed = index >= firstRenamedMigration;
    const currentPath = renamed ? renameIdentifier(file) : file;
    const expected = renamed ? renameIdentifier(baseline.toString("utf8")) : baseline;
    assert.equal(sha(readFileSync(currentPath)), sha(expected), currentPath);
  }
  assert.deepEqual(
    JSON.parse(readFileSync(journal)).entries.slice(0, 85),
    frozenEntries.map((entry) =>
      entry.idx >= firstRenamedMigration ? { ...entry, tag: renameIdentifier(entry.tag) } : entry,
    ),
  );
  console.log(`PASS ${historical.length} historical file hashes and 85 journal entries`);
  requireApi("tsx/cjs");
  const { generateDrizzleJson, generateMigration } = requireApi("drizzle-kit/api");
  const tables = [...new Set(Object.values(requireApi("./src/database/schema.ts")))];
  const schema = generateDrizzleJson(Object.fromEntries(tables.map((v, i) => [i, v])));
  const snapshot = JSON.parse(
    readFileSync(new URL("../apps/api/drizzle/meta/0088_snapshot.json", import.meta.url)),
  );
  assert.deepEqual(await generateMigration(snapshot, schema), []);
  console.log("PASS 0088 snapshot matches the final schema (0 statements)");
  let name;
  try {
    await withVerificationDatabase(async (_url, pool) => {
      const {
        rows: [target],
      } = await pool.query("SELECT current_database() AS db, current_user AS role");
      assert.match(target.db, /^enoia_v6_[0-9a-f]{16}$/);
      assert.equal(target.role, target.db);
      name = target.db;
      await ledger(pool, migrations.length - 1);
      console.log("PASS fresh 0000–0088 migration ledger and hashes");
      const db = drizzle(pool);
      await upgrade(pool, (range) => db.dialect.migrate(range, db.session, {}), async (pool, version) => {
        const saved = JSON.parse(readFileSync(`apps/api/drizzle/meta/${String(version).padStart(4, "0")}_snapshot.json`));
        const stage = structuredClone(schema);
        const { rows } = await pool.query("select table_name from information_schema.tables where table_schema='public'");
        const tables = new Set(rows.map(row => `public.${row.table_name}`));
        for (const key of Object.keys(stage.tables)) if (!tables.has(key)) delete stage.tables[key];
        // These are the only Phase A changes to tables created in an earlier stage.
        if (version === 86) delete stage.tables["public.artifact_revisions"].foreignKeys.artifact_revisions_producer_attempt_fk;
        if (version < 88) {
          delete stage.tables["public.ticket_runs"].columns.reported_last_seq;
          delete stage.tables["public.ticket_runs"].checkConstraints.ticket_runs_reported_last_seq_check;
          delete stage.tables["public.run_deliveries"].columns.push_attempted_at;
        }
        assert.deepEqual(await generateMigration(saved, stage), [], `snapshot ${version}`);
        console.log(`PASS ${String(version).padStart(4, "0")} stage snapshot (0 statements)`);
      });
      await verifyContracts(pool);
      console.log(`PASS ${rejected} rejected database mutations`);
    });
  } finally {
    if (name) {
      const leftovers = execFileSync(
        "docker",
        ["exec", "-i", "enoia-dev-postgres", "psql", "-X", "-w", "-At", "-U", "enoia", "-d", "postgres"],
        {
          input: `SELECT (SELECT count(*) FROM pg_database WHERE datname='${name}'), (SELECT count(*) FROM pg_roles WHERE rolname='${name}');`,
          encoding: "utf8",
          timeout: 15_000,
        },
      ).trim();
      assert.equal(leftovers, "0|0");
      console.log(`PASS isolated database and role cleanup ${leftovers}`);
    }
  }
}

if (process.argv[1] === import.meta.filename)
  main().catch((error) => {
    // The fixture helper's admin calls can include ephemeral credentials on stdin.
    // Never dump child-process objects, SQL parameters or connection strings.
    const safeCode = /^[A-Z0-9_]+$/.test(error.code ?? "") ? error.code : "unknown";
    if (error instanceof assert.AssertionError) console.error("Phase A verification failed:", error.message);
    else if (error.path === "docker" || error.cmd?.startsWith("docker "))
      console.error(
        "Phase A verification failed: Docker exec for isolated PostgreSQL on 127.0.0.1:15432 failed",
      );
    else
      console.error(
        `Phase A database verification failed (${safeCode}${error.constraint ? ", " + error.constraint : ""})`,
      );
    process.exitCode = 1;
  });
