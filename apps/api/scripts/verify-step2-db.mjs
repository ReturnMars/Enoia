import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { readMigrationFiles } from "drizzle-orm/migrator";
import pg from "pg";
import {
  LocalDatabaseTargetError,
  localDatabaseTarget,
  requireLocalDatabaseUrl,
} from "../../../scripts/local-db-target.mjs";

const tables = [
  "runtime_nodes",
  "ticket_runs",
  "run_events",
  "chat_proposals",
  "chat_model_configs",
  "project_orbyt_bindings",
];

const indexes = [
  ["runtime_nodes", "runtime_nodes_token_id_unique", "(token_id)", true],
  [
    "runtime_nodes",
    "runtime_nodes_workspace_last_seen_idx",
    "(workspace_id, last_seen_at)",
  ],
  [
    "runtime_nodes",
    "runtime_nodes_workspace_status_idx",
    "(workspace_id, status)",
  ],
  [
    "ticket_runs",
    "ticket_runs_unreleased_task_unique",
    "(task_id) where released_at is null",
    true,
  ],
  ["ticket_runs", "ticket_runs_workspace_status_idx", "(workspace_id, status)"],
  [
    "ticket_runs",
    "ticket_runs_unreleased_node_status_idx",
    "(node_id, status) where released_at is null",
  ],
  ["run_events", "run_events_pkey", "(run_id, seq)", true],
  [
    "chat_proposals",
    "chat_proposals_pending_expires_idx",
    "(expires_at) where status = 'pending'",
  ],
  [
    "chat_proposals",
    "chat_proposals_workspace_created_idx",
    "(workspace_id, created_at)",
  ],
  [
    "chat_model_configs",
    "chat_model_configs_enabled_team_unique",
    "(workspace_id, scene) where owner_user_id is null and enabled = true",
    true,
  ],
  [
    "chat_model_configs",
    "chat_model_configs_enabled_personal_unique",
    "(workspace_id, owner_user_id, scene) where owner_user_id is not null and enabled = true",
    true,
  ],
  [
    "project_orbyt_bindings",
    "project_orbyt_bindings_workspace_repo_idx",
    "(workspace_id, repo_id)",
  ],
];

class VerificationError extends Error {}

function check(condition, message) {
  if (!condition) throw new VerificationError(message);
}

function safeCode(error) {
  return /^[A-Z0-9_]{5,20}$/.test(error?.code ?? "") ? error.code : "unknown";
}

async function expectViolation(operation, code, constraint) {
  try {
    await operation;
  } catch (error) {
    check(
      error.code === code && (!constraint || error.constraint === constraint),
      `Expected ${code}${constraint ? ` (${constraint})` : ""}; received ${safeCode(error)}`,
    );
    return;
  }
  throw new VerificationError(
    `Expected ${code}${constraint ? ` (${constraint})` : ""}; statement succeeded`,
  );
}

async function verifyCatalog(pool) {
  const normalize = (value) =>
    value.toLowerCase().replace(/::text|[()"\s]/g, "");
  const { rows: relations } = await pool.query(
    `SELECT relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname = ANY($1)`,
    [tables],
  );
  check(
    relations.length === tables.length,
    "Expected all six Orbyt tables in public",
  );

  const { rows: installed } = await pool.query(
    `SELECT tablename, indexname, indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = ANY($1)`,
    [tables],
  );
  for (const [table, name, definition, unique = false] of indexes) {
    const index = installed.find(
      (row) => row.tablename === table && row.indexname === name,
    );
    check(
      index &&
        index.indexdef.startsWith(
          unique ? "CREATE UNIQUE INDEX " : "CREATE INDEX ",
        ) &&
        normalize(index.indexdef.split(" USING btree ")[1] ?? "") ===
          normalize(definition),
      `Missing or incorrect index: ${name}`,
    );
  }

  const { rows: primaryKey } =
    await pool.query(`SELECT pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE conrelid = 'public.run_events'::regclass AND contype = 'p'`);
  check(
    primaryKey[0]?.definition === "PRIMARY KEY (run_id, seq)",
    "Incorrect run_events primary key",
  );
  const { rows: projectUnique } =
    await pool.query(`SELECT pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE conrelid = 'public.project'::regclass
      AND conname = 'project_workspace_id_id_unique' AND contype = 'u'`);
  check(
    projectUnique[0]?.definition === "UNIQUE (workspace_id, id)",
    "Missing project workspace and ID unique constraint",
  );

  const migrations = readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
  });
  const migration = migrations[79];
  check(
    migration?.sql.some((statement) =>
      statement.includes('CREATE TABLE "runtime_nodes"'),
    ),
    "Startup migrator could not resolve migration 0079",
  );
  const { rows: ledger } = await pool.query(
    `SELECT hash FROM drizzle.__drizzle_migrations
    WHERE created_at = $1`,
    [migration.folderMillis],
  );
  check(
    ledger.length === 1 && ledger[0].hash === migration.hash,
    "Migration 0079 must be recorded exactly once with its expected hash",
  );
  console.log(
    "PASS catalog: six tables, required indexes, composite PK, project workspace uniqueness, and one migration 0079 ledger entry",
  );
}

async function verifyConstraints(pool) {
  const fixture = `orbyt-step2-${randomUUID()}`;
  const workspaceId = `${fixture}-workspace`;
  const otherWorkspaceId = `${fixture}-other-workspace`;
  const ownerId = `${fixture}-owner`;
  const memberId = `${fixture}-member`;
  const projectId = `${fixture}-project`;
  const taskId = `${fixture}-task`;
  const nodeId = `${fixture}-node`;
  const columnIds = ["ready", "progress", "review", "done", "blocked"].map(
    (name) => `${fixture}-${name}`,
  );
  const tokenId = `${fixture}-token-id`;
  const readyColumnId = columnIds[0];

  try {
    await pool.query(
      `INSERT INTO public.workspace (id, name, slug, created_at)
      VALUES ($1, $1, $1, now()), ($2, $2, $2, now())`,
      [workspaceId, otherWorkspaceId],
    );
    await pool.query(
      `INSERT INTO public."user" (id, name, email, email_verified)
      VALUES ($1, $1, $1 || '@example.test', false), ($2, $2, $2 || '@example.test', false)`,
      [ownerId, memberId],
    );
    await pool.query(
      `INSERT INTO public.project (id, workspace_id, name, slug)
      VALUES ($1, $2, $1, $1)`,
      [projectId, workspaceId],
    );
    await pool.query(
      `INSERT INTO public."column" (id, project_id, name, slug)
      SELECT id, $1, id, id FROM unnest($2::text[]) AS id`,
      [projectId, columnIds],
    );
    await pool.query(
      `INSERT INTO public.task (id, project_id, title, column_id)
      VALUES ($1, $2, $1, $3)`,
      [taskId, projectId, readyColumnId],
    );

    const insertNode = (id, token, agents = "[]", repoIds = "[]") =>
      pool.query(
        `INSERT INTO public.runtime_nodes
      (node_id, workspace_id, owner_user_id, name, visibility, token_id, token_hash, agents, repo_ids)
      VALUES ($1, $2, $3, 'fixture', 'team', $4, 'fixture-hash', $5, $6)
      RETURNING platform_os, platform_arch`,
        [id, workspaceId, ownerId, token, agents, repoIds],
      );
    const { rows: [registeredNode] } = await insertNode(
      nodeId,
      tokenId,
      '["fixture-agent"]',
      '["fixture-repo"]',
    );
    check(
      registeredNode?.platform_os === null &&
        registeredNode.platform_arch === null,
      "New node must have NULL platform fields before HELLO",
    );
    const { rows: [connectedNode] } = await pool.query(
      `UPDATE public.runtime_nodes SET platform_os = 'linux', platform_arch = 'arm64'
      WHERE node_id = $1 RETURNING platform_os, platform_arch`,
      [nodeId],
    );
    check(
      connectedNode?.platform_os === "linux" &&
        connectedNode.platform_arch === "arm64",
      "Node platform fields must accept updates after HELLO",
    );
    await expectViolation(
      insertNode(`${nodeId}-duplicate`, tokenId),
      "23505",
      "runtime_nodes_token_id_unique",
    );
    await expectViolation(
      insertNode(
        `${nodeId}-bad-agents`,
        `${tokenId}-bad-agents`,
        '{"name":"not-array"}',
      ),
      "23514",
      "runtime_nodes_agents_check",
    );
    await expectViolation(
      insertNode(
        `${nodeId}-bad-repo`,
        `${tokenId}-bad-repo`,
        "[]",
        '[["nested"]]',
      ),
      "23514",
      "runtime_nodes_repo_ids_check",
    );
    console.log(
      "PASS runtime_nodes: NULL platform before HELLO, platform update after HELLO, duplicate token ID and invalid JSON arrays rejected",
    );

    const insertRun = (client, runId, workspace = workspaceId) =>
      client.query(
        `INSERT INTO public.ticket_runs
      (run_id, workspace_id, project_id, task_id, node_id, initiated_by, role, snapshot)
      VALUES ($1, $2, $3, $4, $5, $6, 'developer', '{}')`,
        [runId, workspace, projectId, taskId, nodeId, ownerId],
      );
    await expectViolation(
      insertRun(pool, `${fixture}-wrong-workspace`, otherWorkspaceId),
      "23503",
      "ticket_runs_workspace_project_fk",
    );

    const firstClient = await pool.connect();
    const attempts = [`${fixture}-run-a`, `${fixture}-run-b`];
    const compete = (client, runId) =>
      insertRun(client, runId).then(
        () => runId,
        (error) => error,
      );
    let results;
    try {
      const secondClient = await pool.connect();
      try {
        results = await Promise.all([
          compete(firstClient, attempts[0]),
          compete(secondClient, attempts[1]),
        ]);
      } finally {
        secondClient.release();
      }
    } finally {
      firstClient.release();
    }
    const winners = results.filter((result) => attempts.includes(result));
    const losers = results.filter((result) => !attempts.includes(result));
    check(
      winners.length === 1 &&
        losers.length === 1 &&
        losers[0]?.code === "23505" &&
        losers[0].constraint === "ticket_runs_unreleased_task_unique",
      `Expected one successful insert and one unreleased-task 23505; got ${winners.length} successes and ${safeCode(losers[0])}`,
    );
    const [runId] = winners;
    const { rowCount: released } = await pool.query(
      `UPDATE public.ticket_runs
      SET released_at = now() AT TIME ZONE 'utc' WHERE run_id = $1`,
      [runId],
    );
    check(released === 1, "The winning run was not released");
    await insertRun(pool, `${fixture}-replacement`);
    const { rowCount: detached } = await pool.query(
      `DELETE FROM public.runtime_nodes WHERE node_id = $1`,
      [nodeId],
    );
    const { rows: runs } = await pool.query(
      `SELECT node_id FROM public.ticket_runs WHERE task_id = $1`,
      [taskId],
    );
    check(
      detached === 1 &&
        runs.length === 2 &&
        runs.every((run) => run.node_id === null),
      "Node deletion must preserve both runs and clear their node IDs",
    );
    console.log(
      "PASS ticket_runs: two connections, one winner and one 23505; release allows a new run",
    );

    const insertEvent = (id, seq) =>
      pool.query(
        `INSERT INTO public.run_events
      (run_id, seq, fence, kind, payload, payload_hash) VALUES ($1, $2, 0, 'log', '{}', 'fixture-hash')`,
        [id, seq],
      );
    await insertEvent(runId, 1);
    await insertEvent(`${fixture}-replacement`, 1);
    await expectViolation(insertEvent(runId, 1), "23505", "run_events_pkey");
    await expectViolation(
      insertEvent(runId, 0),
      "23514",
      "run_events_seq_check",
    );
    console.log(
      "PASS run_events: sequence scoped to run; duplicate and zero sequence rejected",
    );

    const insertModel = (suffix, owner, enabled) =>
      pool.query(
        `INSERT INTO public.chat_model_configs
      (id, workspace_id, owner_user_id, provider, base_url, model, enabled, key_id, nonce, tag, ciphertext, key_mask)
      VALUES ($1, $2, $3, 'openai_compatible', 'https://example.test', 'fixture', $4,
        'fixture', 'fixture', 'fixture', 'fixture', 'masked')`,
        [`${fixture}-${suffix}`, workspaceId, owner, enabled],
      );
    await insertModel("team", null, true);
    await expectViolation(
      insertModel("team-conflict", null, true),
      "23505",
      "chat_model_configs_enabled_team_unique",
    );
    await insertModel("team-disabled", null, false);
    await insertModel("team-disabled-second", null, false);
    await insertModel("personal", ownerId, true);
    await expectViolation(
      insertModel("personal-conflict", ownerId, true),
      "23505",
      "chat_model_configs_enabled_personal_unique",
    );
    await insertModel("personal-disabled", ownerId, false);
    await insertModel("personal-disabled-second", ownerId, false);
    await insertModel("other-personal", memberId, true);
    console.log(
      "PASS chat_model_configs: independent team/personal uniqueness; disabled and different owners coexist",
    );

    const { rows: proposals } = await pool.query(
      `INSERT INTO public.chat_proposals
      (proposal_id, workspace_id, created_by, payload, target_fingerprint, expires_at)
      VALUES ($1, $2, $3, '{}', '{}', now() AT TIME ZONE 'utc') RETURNING status`,
      [fixture, workspaceId, ownerId],
    );
    check(
      proposals[0]?.status === "pending",
      "New proposal must default to pending",
    );
    const insertBinding = (workspace, columns) =>
      pool.query(
        `INSERT INTO public.project_orbyt_bindings
      (project_id, workspace_id, repo_id, ready_column_id, in_progress_column_id, in_review_column_id, done_column_id, blocked_column_id)
      VALUES ($1, $2, $1, $3, $4, $5, $6, $7) RETURNING base_branch`,
        [projectId, workspace, ...columns],
      );
    await expectViolation(
      insertBinding(otherWorkspaceId, columnIds),
      "23503",
      "project_orbyt_bindings_workspace_project_fk",
    );
    for (const [position, name] of [
      "ready",
      "in_progress",
      "in_review",
      "done",
      "blocked",
    ].entries()) {
      await expectViolation(
        insertBinding(
          workspaceId,
          columnIds.with(position, `${fixture}-missing`),
        ),
        "23503",
        `project_orbyt_bindings_${name}_column_id_column_id_fk`,
      );
    }
    const { rows: bindings } = await insertBinding(
      workspaceId,
      columnIds.with(4, null),
    );
    check(
      bindings[0]?.base_branch === "main",
      "New binding must default to main",
    );
    await expectViolation(
      pool.query(`DELETE FROM public."column" WHERE id = $1`, [readyColumnId]),
      "23503",
      "project_orbyt_bindings_ready_column_id_column_id_fk",
    );
    console.log(
      "PASS chat_proposals and project_orbyt_bindings: pending default, five real column FKs and restricted deletion",
    );
  } finally {
    await pool.query(
      "DELETE FROM public.project_orbyt_bindings WHERE project_id = $1",
      [projectId],
    );
    await pool.query("DELETE FROM public.workspace WHERE id = ANY($1)", [
      [workspaceId, otherWorkspaceId],
    ]);
    await pool.query('DELETE FROM public."user" WHERE id = ANY($1)', [
      [ownerId, memberId],
    ]);
  }
  console.log("PASS cleanup: all fixture rows removed");
}

let stage = "connection setup";
try {
  const databaseUrl =
    process.env.DATABASE_URL ??
    parseEnv(
      await readFile(new URL("../../../.env", import.meta.url), "utf8").catch(
        () => {
          throw new VerificationError(
            "Missing local .env; create it from .env.example",
          );
        },
      ),
    ).DATABASE_URL;
  const pool = new pg.Pool({
    connectionString: requireLocalDatabaseUrl(databaseUrl, { allowVerificationDatabase: true }),
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    max: 2,
  });
  try {
    stage = "catalog verification";
    await verifyCatalog(pool);
    stage = "constraint verification and fixture cleanup";
    await verifyConstraints(pool);
  } finally {
    await pool.end();
  }
} catch (error) {
  const reason =
    error instanceof VerificationError ||
    error instanceof LocalDatabaseTargetError
      ? error.message
      : `error code ${safeCode(error)}; raw details suppressed`;
  console.error(`FAIL ${stage} for ${localDatabaseTarget}: ${reason}`);
  process.exitCode = 1;
}
