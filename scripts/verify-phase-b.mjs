import { createServer } from "node:http";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  chmod,
  symlink,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { withVerificationDatabase } from "./isolated-verification-db.mjs";

const root = process.cwd();
const requireApi = createRequire(
  new URL("../apps/api/package.json", import.meta.url),
);
requireApi("tsx/cjs");
requireApi("tsx/esm/api").register();
let checked = 0,
  stage = "migrations",
  databaseName;
async function verify(url, pool) {
  const scratch = await mkdtemp(join(tmpdir(), "enoia-phase-b-"));
  const origin = "http://localhost:1337";
  process.chdir(scratch);
  Object.assign(process.env, {
    NODE_ENV: "test",
    ENOIA_MODEL_SSRF_ALLOWLIST: "127.0.0.1/32",
    DATABASE_URL: url,
    AUTH_SECRET: randomBytes(48).toString("hex"),
    ENOIA_CHAT_MASTER_KEY: randomBytes(32).toString("hex"),
    KANEO_API_URL: origin,
    KANEO_INTERNAL_API_URL: origin,
    KANEO_CLIENT_URL: origin,
    CORS_ORIGINS: `*,file:///fixture,${origin}`,
  });
  let app, apiPool, shutdownWs;
  const query = async (s, args = []) => (await pool.query(s, args)).rows;
  try {
    databaseName = (await query("select current_database() as name"))[0].name;
    stage = "API bootstrap";
    const { createApp } = await import("../apps/api/src/index.ts");
    apiPool = (
      await import("../apps/api/src/database/index.ts")
    ).getDatabasePool();
    const realtime = await import("../apps/api/src/ws/index.ts");
    await realtime.initializeWebSocketAdapter();
    shutdownWs = realtime.shutdownWebSocketAdapter;
    app = createApp();
    let cookie;
    async function http(
      path,
      { body, method, status = 200, headers = {}, credential, code } = {},
    ) {
      const response = await app.app.request(origin + path, {
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          origin,
          ...(credential
            ? { authorization: `Bearer ${credential}` }
            : cookie
              ? { cookie }
              : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const pathname = new URL(path, origin).pathname;
      if (pathname.startsWith("/api/enoia/v2/"))
        assert.equal(
          response.headers.get("Cache-Control"),
          "no-store",
          pathname,
        );
      const text = await response.text();
      const data = response.headers
        .get("content-type")
        ?.includes("text/event-stream")
        ? text
            .split("\n")
            .filter((l) => l.startsWith("data: "))
            .map((l) => JSON.parse(l.slice(6)))
            .at(-1)
        : JSON.parse(text || "{}");
      assert.ok(
        [status].flat().includes(response.status),
        `${pathname}: expected ${status}, received ${response.status} (${data.code ?? "no code"})`,
      );
      if (code) assert.equal(data.code, code, pathname);
      checked++;
      if (path === "/api/auth/sign-up/email")
        data.cookie = response.headers
          .getSetCookie()
          .map((v) => v.split(";")[0])
          .join("; ");
      return data;
    }
    const signup = (name) =>
      http("/api/auth/sign-up/email", {
        body: {
          name,
          email: `${name}@example.invalid`,
          password: randomBytes(32).toString("hex"),
        },
      });
    const [owner, member] = await Promise.all(["owner", "member"].map(signup));
    cookie = owner.cookie;
    const workspace = await http("/api/auth/organization/create", {
        body: { name: "Phase B", slug: "phase-b" },
      }),
      w = workspace.id;
    await query(
      "insert into workspace_member(id,user_id,workspace_id,role,joined_at) values($1,$2,$3,'member',now())",
      [randomUUID(), member.user.id, w],
    );
    assert.equal(
      (
        await query("select count(*)::int n from drizzle.__drizzle_migrations")
      )[0].n,
      89,
    );
    const prefix = `/api/enoia/v2/workspaces/${w}`;
    async function cmd(command, payload = {}, opts = {}) {
      const { result } = await http(`/api/enoia/v2/commands/${command}`, {
        body: {
          workspaceId: w,
          projectId: opts.projectId,
          idempotencyKey: opts.key ?? randomUUID(),
          payload,
        },
        ...opts,
      });
      return result;
    }
    const fail = (status, code, opts = {}) => ({ status, code, ...opts });
    stage = "atomic bootstrap";
    const create = (slug, extra = {}, opts = {}) =>
      cmd("delivery.project.create_v2", { name: slug, slug, ...extra }, opts);
    await create(
      "rollback",
      { defaultWorkflowKey: "unpublished" },
      fail(409, "PUBLISHED_WORKFLOW_REQUIRED"),
    );
    for (const table of [
      "project",
      "roles",
      "workflow_revisions",
      "command_receipts",
      "command_outbox",
    ]) {
      assert.equal(
        (
          await query(
            `select count(*)::int n from ${table} where workspace_id=$1`,
            [w],
          )
        )[0].n,
        0,
        table,
      );
    }
    const key = randomUUID();
    const created = await create("prd", {}, { key });
    const {
      project: { id: projectId },
      deliveryProject,
      defaultWorkflowRevisionId,
      seededRoles,
    } = created;
    assert.deepEqual(await create("prd", {}, { key }), created);
    await create(
      "different",
      {},
      { key, ...fail(409, "IDEMPOTENCY_CONFLICT") },
    );
    assert.equal(deliveryProject.writerMode, "v2");
    assert.equal(deliveryProject.writerEpoch, 1);
    assert.equal(
      new Set(
        [
          "backlog",
          "ready",
          "inProgress",
          "inReview",
          "waitingAcceptance",
          "done",
        ].map((k) => {
          assert.ok(deliveryProject[k + "ColumnId"]);
          return deliveryProject[k + "ColumnId"];
        }),
      ).size,
      6,
    );
    assert.equal(
      (
        await query(
          'select count(*)::int n from "column" where project_id=$1',
          [projectId],
        )
      )[0].n,
      6,
    );
    assert.equal(
      (
        await query(
          "select * from project_enoia_bindings where project_id=$1",
          [projectId],
        )
      ).length,
      0,
    );
    assert.equal(
      (await cmd("workspace.delivery.bootstrap")).defaultWorkflowRevisionId,
      defaultWorkflowRevisionId,
    );
    const roles = (await http(prefix + "/roles")).roles;
    assert.equal(roles.length, 5);
    assert.ok(roles.every((r) => r.currentRevision?.version === 1));
    const pm = seededRoles.find((r) => r.key === "product_manager");
    const { workflow } = await http(
      prefix + "/workflows/" + defaultWorkflowRevisionId,
    );
    assert.equal((await http(prefix + "/workflows")).workflows.length, 1);
    assert.equal(
      (
        await http("/api/enoia/v2/commands/workflow.graph.validate", {
          body: { workspaceId: w, payload: { graph: workflow.graph } },
        })
      ).publishable,
      true,
    );
    stage = "roles and backend isolation";
    const other = { credential: member.token };
    // A previously authorized receipt cannot reopen a project after its grant is removed.
    await query(
      "update workspace_member set role='admin' where workspace_id=$1 and user_id=$2",
      [w, member.user.id],
    );
    const replayKey = randomUUID();
    await create("restricted-create", {}, { key: replayKey, ...other });
    await query(
      "insert into workspace_member_access(id,workspace_id,user_id,project_access) values($1,$2,$3,'selected')",
      [randomUUID(), w, member.user.id],
    );
    await create(
      "restricted-create",
      {},
      { key: replayKey, ...other, status: 403 },
    );
    await query(
      "delete from workspace_member_access where workspace_id=$1 and user_id=$2",
      [w, member.user.id],
    );
    await query(
      "update workspace_member set role='member' where workspace_id=$1 and user_id=$2",
      [w, member.user.id],
    );

    await cmd(
      "workspace.delivery.bootstrap",
      {},
      fail(403, "FORBIDDEN", other),
    );
    const roleData = {
      key: "writer",
      displayName: "Writer",
      responsibilities: "Write",
      ioContract: {},
      instructionsContent: "Create draft",
      hardCapabilityCeiling: ["doc_read", "doc_write_draft"],
    };
    const role = await cmd("role.workspace.create", roleData);
    const draft = await cmd("role.definition.draft", {
      key: "writer",
      responsibilities: "Updated",
      capabilities: roleData.hardCapabilityCeiling,
    });
    const roleV2 = await cmd("role.revision.publish", {
      roleId: role.roleId,
      draftRevisionId: draft.revisionId,
    });
    assert.equal(roleV2.version, 2);
    const fresh = { ...roleData, key: "unused" };
    const unused = await cmd("role.workspace.create", fresh);
    await cmd("role.workspace.revoke", { roleId: unused.roleId });
    for (const [id, user] of [
      ["team-model", null],
      ["private-model", owner.user.id],
    ])
      await query(
        `insert into chat_model_configs(id,workspace_id,owner_user_id,provider,model,base_url,key_id,nonce,tag,ciphertext,key_mask) values($1,$2,$3,'openai_compatible','fixture','https://example.invalid','fixture','fixture','fixture','fixture','fixture')`,
        [id, w, user],
      );
    const profile = {
      kind: "direct_llm_api",
      profileKey: "team",
      displayName: "Team",
      chatModelConfigId: "team-model",
      model: "fixture",
      billingKind: "workspace",
      capabilities: roleData.hardCapabilityCeiling,
      dataBoundary: "org_approved_cloud",
    };
    const team = await cmd("backend.profile.create", profile),
      personal = await cmd("backend.profile.create", {
        ...profile,
        dataBoundary: "personal_cloud",
        profileKey: "private",
        chatModelConfigId: "private-model",
        billingKind: "personal",
      });
    const workspaceCloud = {
      ...profile,
      profileKey: "team_personal_cloud",
      dataBoundary: "personal_cloud",
    };
    await cmd("backend.profile.create", workspaceCloud, fail(403, "FORBIDDEN", other));
    await cmd(
      "backend.profile.create",
      { ...workspaceCloud, chatModelConfigId: "private-model" },
      fail(403, "MODEL_CONFIG_DENIED"),
    );
    const cloud = await cmd("backend.profile.create", workspaceCloud);
    await cmd(
      "backend.profile.create",
      {
        ...profile,
        billingKind: "personal",
        chatModelConfigId: "private-model",
      },
      fail(403, "DATA_BOUNDARY_DENIED"),
    );
    const setMemberRole = (role) =>
      query(
        "update workspace_member set role=$3 where workspace_id=$1 and user_id=$2",
        [w, member.user.id, role],
      );
    await setMemberRole("admin");
    await cmd(
      "backend.profile.disable",
      { backendProfileId: personal.backendProfileId },
      fail(403, "PERSONAL_BACKEND_DENIED", other),
    );
    await setMemberRole("member");
    assert.equal((await cmd("backend.profile.create", profile)).version, 2);
    await cmd(
      "backend.profile.create",
      { ...profile, capabilities: ["exec_test"] },
      fail(400, "BACKEND_CAPABILITY_CONFLICT"),
    );
    await cmd(
      "backend.profile.create",
      {
        ...profile,
        dataBoundary: "local_only",
        endpointPolicy: { localOnly: true },
      },
      fail(403, "DATA_BOUNDARY_DENIED"),
    );
    await cmd(
      "backend.profile.create",
      {
        ...profile,
        billingKind: "personal",
        dataBoundary: "personal_cloud",
        chatModelConfigId: "private-model",
      },
      fail(403, "MODEL_CONFIG_DENIED", other),
    );
    assert.equal(
      (await http(prefix + "/backends", other)).backends.some(
        (b) => b.billingKind === "personal",
      ),
      false,
    );
    assert.ok(
      (await http(prefix + "/backends")).backends.some(
        (b) => b.id === personal.backendProfileId,
      ),
    );
    const binding = {
      roleId: role.roleId,
      roleRevisionId: roleV2.roleRevisionId,
      backendProfileId: team.backendProfileId,
      narrowedCapabilities: ["doc_read"],
    };
    const bind = (data, opts) =>
      cmd(
        "project.role_binding.set",
        { ...binding, ...data },
        { projectId, ...opts },
      );
    await bind({}, {});
    assert.equal((await bind({}, {})).version, 2);
    await bind(
      { narrowedCapabilities: ["exec_test"] },
      fail(400, "CAPABILITY_CEILING_EXCEEDED"),
    );
    await query(
      "update workspace_member set role='admin' where workspace_id=$1 and user_id=$2",
      [w, member.user.id],
    );
    await bind(
      { backendProfileId: personal.backendProfileId },
      fail(403, "PERSONAL_BACKEND_DENIED", other),
    );
    await bind(
      { mountedDocumentIds: ["missing"] },
      fail(403, "MOUNTED_DOCUMENT_DENIED"),
    );
    const active = await http(`${prefix}/projects/${projectId}/role-bindings`);
    assert.equal(active.active.length, 1);
    assert.equal(active.history.length, 2);
    assert.deepEqual(active.active[0].effectiveCapabilities, ["doc_read"]);
    await cmd(
      "role.workspace.revoke",
      { roleId: role.roleId },
      fail(409, "ROLE_IN_USE"),
    );
    await cmd(
      "role.revision.publish",
      {
        roleId: role.roleId,
        draftRevisionId: draft.revisionId,
        hardCapabilityCeiling: [],
      },
      fail(409, "ACTIVE_BINDING_INCOMPATIBLE"),
    );
    await cmd("backend.profile.disable", {
      backendProfileId: personal.backendProfileId,
    });
    stage = "publication pointer and project ACL";
    const make = (kind, key, content, extra = {}) =>
      cmd("library.document.create_draft", {
        libraryKind: kind,
        key,
        title: key,
        scope: "workspace",
        content,
        ...extra,
      });
    const publish = (doc, opts = {}) =>
      cmd(
        "library.document.publish",
        {
          documentId: doc.documentId,
          revisionId: doc.revisionId,
          reason: "verified",
        },
        opts,
      );
    const standard = await make("standard", "s", "规范\nredline"),
      knowledge = await make("knowledge", "k", "known"),
      optional = await make("knowledge", "optional", "optional material"),
      privateDoc = await make("knowledge", "restricted", "needle exclusive", {
        scope: "project",
        projectId,
      });
    const processDoc = await make(
      "process",
      "another",
      JSON.stringify({ ...workflow.graph, key: "another" }),
      {
        mimeType: "application/json",
      },
    );
    const apiKey = (
      await http("/api/auth/api-key/create", {
        body: { name: "B1 verification" },
      })
    ).key;
    for (const doc of [standard, processDoc])
      await publish(
        doc,
        fail(403, "HUMAN_SESSION_REQUIRED", { credential: apiKey }),
      );
    for (const doc of [standard, knowledge, optional, privateDoc])
      await publish(doc);
    await setMemberRole("viewer");
    await cmd(
      "library.document.create_draft",
      {
        libraryKind: "knowledge",
        scope: "workspace",
        key: "viewer-draft",
        title: "Viewer",
        content: "draft",
      },
      fail(403, "FORBIDDEN", other),
    );
    await cmd(
      "library.document.append_revision",
      { documentId: knowledge.documentId, content: "edit", changeNote: "edit" },
      fail(403, "FORBIDDEN", other),
    );
    await setMemberRole("member");
    const processRevision = await publish(processDoc);
    assert.ok(processRevision.workflowRevisionId);
    const append = (doc, content) =>
      cmd("library.document.append_revision", {
        documentId: doc.documentId,
        content,
        changeNote: "update",
      });
    const legacy = await http("/api/project", {
      body: { name: "legacy", slug: "legacy", icon: "folder", workspaceId: w },
    });
    await cmd(
      "library.document.create_draft",
      {
        scope: "project",
        projectId: legacy.id,
        key: "legacy",
        libraryKind: "knowledge",
        title: "legacy",
        content: "legacy",
      },
      fail(409, "PROJECT_NOT_V2"),
    );
    const foreignArtifact = randomUUID(),
      mirrorId = randomUUID();
    await query(
      "insert into artifacts(id,workspace_id,key,kind) values($1,$2,'mirror','standard')",
      [foreignArtifact, w],
    );
    await query(
      "insert into library_documents(id,workspace_id,artifact_id,library_kind,authority,scope,title,lifecycle_state,repo_id,target_ref,repo_path,mirror_status) values($1,$2,$3,'standard','git','workspace','mirror','draft','repo','main','standard.md','synced')",
      [mirrorId, w, foreignArtifact],
    );
    await cmd(
      "library.document.append_revision",
      { documentId: mirrorId, content: "edit" },
      fail(409, "GIT_MIRROR_READONLY"),
    );
    const next = await append(standard, "新草案");
    let detail = await http(prefix + "/libraries/" + standard.documentId);
    assert.equal(detail.revisions.length, 2);
    assert.equal(detail.latestRevision.id, next.revisionId);
    assert.equal(detail.currentPublishedRevision.id, standard.revisionId);
    assert.equal(detail.publications.length, 2);
    const badGraph = structuredClone(workflow.graph);
    badGraph.key = "another";
    badGraph.nodes[1].owner = badGraph.nodes[0].owner;
    const invalid = await append(processDoc, JSON.stringify(badGraph));
    await publish(invalid, fail(400, "INVALID_WORKFLOW_GRAPH"));
    detail = await http(prefix + "/libraries/" + processDoc.documentId);
    assert.equal(detail.currentPublishedRevision.id, processDoc.revisionId);
    assert.equal(detail.publications.length, 2);
    assert.equal((await http(prefix + "/workflows")).workflows.length, 2);
    await query(
      "update workspace_member set role='member' where workspace_id=$1 and user_id=$2",
      [w, member.user.id],
    );
    await query(
      "insert into workspace_member_access(id,workspace_id,user_id,project_access) values($1,$2,$3,'selected') on conflict(workspace_id,user_id) do update set project_access='selected'",
      [randomUUID(), w, member.user.id],
    );
    assert.equal(
      (await http(prefix + "/libraries?q=needle")).documents.length,
      1,
    );
    assert.equal(
      (await http(prefix + "/libraries?q=needle", other)).documents.length,
      0,
    );
    await http(
      prefix + "/libraries/" + privateDoc.documentId,
      fail(404, "DOCUMENT_NOT_FOUND", other),
    );
    await publish(standard, fail(403, "FORBIDDEN", other));
    stage = "context compile and live reads";
    const { default: db } = await import("../apps/api/src/database/index.ts");
    const { compileContextManifestTx, readContextRevisionTx } =
      await import("../apps/api/src/enoia/v2-context-compiler.ts");
    const session = randomUUID();
    await query(
      "insert into chat_sessions(session_id,workspace_id,created_by,scope_kind) values($1,$2,$3,'global')",
      [session, w, member.user.id],
    );
    const ref = (d) => ({ artifactRevisionId: d.revisionId });
    const base = {
      workspaceId: w,
      actorUserId: member.user.id,
      roleRevisionId: pm.roleRevisionId,
      backendProfileId: team.backendProfileId,
      target: { kind: "session_turn", sessionId: session, turnNo: 1 },
      dataDestination: "org_approved_cloud",
      tokenBudget: { maxTotalTokens: 26, reservedOutputTokens: 2 },
      systemContract: [{ key: "sys", text: "sys" }],
      requiredStandards: [ref(standard)],
      requiredKnowledge: [ref(knowledge)],
      optionalKnowledge: [ref(optional)],
      untrustedInputs: [{ key: "task", text: "user input" }],
    };
    const compile = (extra = {}) =>
      db.transaction((tx) =>
        compileContextManifestTx(tx, { ...base, ...extra }),
      );
    const denied = (fn, code) => assert.rejects(fn, (e) => e.code === code);
    await denied(
      () => compile({ tokenBudget: { maxTotalTokens: 7 } }),
      "CONTEXT_REQUIRED_BUDGET_EXCEEDED",
    );
    await denied(
      () => compile({ requiredStandards: [ref(next)] }),
      "CONTEXT_SOURCE_UNPUBLISHED",
    );
    const local = await make("knowledge", "local", "secret-local", {
      metadata: { dataBoundary: "local_only" },
    });
    await publish(local);
    await denied(
      () => compile({ optionalKnowledge: [ref(local)] }),
      "DATA_BOUNDARY_DENIED",
    );
    const workspaceCloudTarget = {
      backendProfileId: cloud.backendProfileId,
      dataDestination: "personal_cloud",
    };
    const cloudContext = await compile({
      ...workspaceCloudTarget,
      target: { ...base.target, turnNo: 2 },
    });
    assert.equal(cloudContext.manifest.dataDestination, "personal_cloud");
    assert.ok(cloudContext.manifest.permittedRevisionIds.includes(knowledge.revisionId));
    await denied(
      () => compile({ ...workspaceCloudTarget, requiredKnowledge: [ref(local)] }),
      "DATA_BOUNDARY_DENIED",
    );
    await denied(
      () => compile({ ...workspaceCloudTarget, requiredKnowledge: [ref(privateDoc)] }),
      "CONTEXT_SOURCE_DENIED",
    );
    await denied(
      () =>
        compile({
          requiredKnowledge: [{ ...ref(knowledge), sha256: "0".repeat(64) }],
        }),
      "CONTEXT_DIGEST_MISMATCH",
    );
    await denied(
      () => compile({ requiredKnowledge: [ref(privateDoc)] }),
      "CONTEXT_SOURCE_DENIED",
    );
    const taskId = randomUUID(),
      instanceId = randomUUID(),
      attemptId = randomUUID();
    await query(
      "insert into task(id,project_id,title,number) values($1,$2,'PRD',1)",
      [taskId, projectId],
    );
    await query(
      "insert into workflow_instances(id,workspace_id,project_id,task_id,workflow_revision_id,stage,disposition) values($1,$2,$3,$4,$5,'ready','normal')",
      [instanceId, w, projectId, taskId, defaultWorkflowRevisionId],
    );
    await query(
      `insert into node_attempts(id,workspace_id,project_id,task_id,instance_id,role_revision_id,backend_profile_id,node_key,attempt_no,fence,state,actual_backend_snapshot,billing_owner,granted_capabilities,data_boundary,initiated_by) values($1,$2,$3,$4,$5,$6,$7,'produce_prd',1,1,'running','{}','{}',array['doc_read'],'org_approved_cloud',$8)`,
      [
        attemptId,
        w,
        projectId,
        taskId,
        instanceId,
        pm.roleRevisionId,
        team.backendProfileId,
        owner.user.id,
      ],
    );
    const attemptCtx = {
      actorUserId: owner.user.id,
      projectId,
      target: { kind: "attempt", attemptId },
      requiredKnowledge: [ref(privateDoc)],
      tokenBudget: { maxTotalTokens: 1024 },
    };
    assert.equal((await compile(attemptCtx)).manifest.attemptId, attemptId);
    await denied(
      () => compile({ ...attemptCtx, roleRevisionId: roleV2.roleRevisionId }),
      "CONTEXT_TARGET_DENIED",
    );
    const { manifest, segments } = await compile();
    assert.deepEqual(
      segments.map((s) => s.layer),
      [
        "system_contract",
        "published_standard",
        "verified_knowledge_data",
        "untrusted_task_and_tool_output",
      ],
    );
    assert.ok(segments[3].truncated);
    assert.ok(!manifest.permittedRevisionIds.includes(optional.revisionId));
    const read = (doc, extra = {}) =>
      db.transaction((tx) =>
        readContextRevisionTx(tx, {
          workspaceId: w,
          actorUserId: member.user.id,
          manifestId: manifest.id,
          ...ref(doc),
          ...extra,
        }),
      );
    await denied(() => read(optional), "CONTEXT_REVISION_NOT_PERMITTED");
    await denied(
      () => read(standard, { bytes: 0 }),
      "CONTEXT_FRAGMENT_MISMATCH",
    );
    const reads = await Promise.all([
      read(standard, { startLine: 1, endLine: 1 }),
      read(knowledge),
    ]);
    assert.equal(reads[0].content, "规范\n");
    assert.equal(reads[0].receipt.bytes, Buffer.byteLength(reads[0].content));
    assert.equal(
      reads[0].receipt.fragmentSha256,
      createHash("sha256").update(reads[0].content).digest("hex"),
    );
    assert.deepEqual(reads.map((r) => r.receipt.seq).sort(), [1, 2]);
    await cmd("library.document.archive", {
      documentId: knowledge.documentId,
      reason: "archived",
    });
    await denied(() => read(knowledge), "CONTEXT_SOURCE_DENIED");
    await query(
      "delete from workspace_member where user_id=$1 and workspace_id=$2",
      [member.user.id, w],
    );
    await denied(() => read(standard), "FORBIDDEN");
    assert.equal(
      (await query("select count(*)::int n from context_reads"))[0].n,
      2,
    );
    assert.ok(
      (
        await query(
          "select first_v2_write_at from delivery_projects where project_id=$1",
          [projectId],
        )
      )[0].first_v2_write_at,
    );
    assert.equal(
      (
        await query(
          "select count(*)::int n from command_receipts r left join command_outbox o on o.receipt_id=r.id where o.id is null",
        )
      )[0].n,
      0,
    );
    console.log(
      `PASS B1 atomic project, catalogs, publications, context ACL and read ledger (${checked} HTTP responses)`,
    );
    stage = "B2 direct delivery";
    const project = (await create("delivery-slice")).project.id;
    const chatBase = `/api/enoia/v1/workspaces/${w}/chat`;
    const plan = {
      title: "无仓产品设计",
      description: "定义用户旅程",
      acceptanceCriteria: ["包含验收场景"],
    };
    const calls = { produce: 0, review: 0, private: 0 };
    let holdDirect = false,
      privateSuccess = false;
    let truncate = false,
      interruptReview = false,
      demandRework = false;
    const modelServer = createServer(async (req, res) => {
      try {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw),
          frames = [];
        if (body.model === "personal-fails") {
          calls.private++;
          if (!privateSuccess) {
            res.writeHead(503).end();
            return;
          }
        }
        const lastMessage = body.messages.at(-1);
        if (
          body.tools &&
          lastMessage.role === "user" &&
          typeof lastMessage.content === "string" &&
          lastMessage.content.endsWith("\n\nGLOBAL_NO_TOOL")
        ) {
          frames.push({
            choices: [{ delta: { content: "GLOBAL_CONTEXT_ECHO" }, finish_reason: "stop" }],
          });
        } else if (body.tools) {
          assert.ok(
            body.tools.some(
              (t) => t.function.name === "v2_draft_delivery_plan",
            ),
          );
          assert.ok(
            !body.tools.some((t) => t.function.name === "propose_create_tasks"),
          );
          const results = body.messages.filter((m) => m.role === "tool");
          if (results.length < 2) {
            const name = results.length
              ? "v2_propose_start_delivery"
              : "v2_draft_delivery_plan";
            frames.push({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: randomUUID(),
                        function: { name, arguments: JSON.stringify(plan) },
                      },
                    ],
                  },
                  finish_reason: "tool_calls",
                },
              ],
            });
          } else
            frames.push({
              choices: [
                { delta: { content: "请确认交付计划" }, finish_reason: "stop" },
              ],
            });
        } else if (body.model === "review-model") {
          calls.review++;
          assert.equal(body.messages.length, 1);
          assert.equal(body.messages[0].role, "user");
          assert.ok(!body.tools);
          assert.ok(JSON.stringify(body.messages).includes("# PRD"));
          const content =
            "```enoia-review-json\n" +
            JSON.stringify({
              verdict: demandRework ? "request_changes" : "approve",
              summary: "已核对",
              p0: demandRework
                ? [
                    {
                      location: "范围",
                      scenario: "访客登录",
                      impact: "流程缺失",
                      evidence: "缺失角色说明",
                    },
                  ]
                : [],
              p1: [],
              p2: [],
            }) +
            "\n```";
          frames.push(
            { type: "message_start", message: { usage: { input_tokens: 16 } } },
            {
              type: "content_block_start",
              index: 0,
              content_block: { type: "text", text: content },
            },
            { type: "content_block_stop", index: 0 },
            {
              type: "message_delta",
              delta: {
                stop_reason: interruptReview ? "max_tokens" : "end_turn",
              },
              usage: { output_tokens: 9 },
            },
            { type: "message_stop" },
          );
        } else {
          if (body.model !== "personal-fails") calls.produce++;
          if (holdDirect) {
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.flushHeaders();
            return;
          }
          assert.equal(body.messages.length, 2);
          assert.ok(body.stream_options.include_usage);
          frames.push(
            {
              choices: [
                {
                  delta: { content: `# PRD\n修订 ${calls.produce}` },
                  finish_reason: truncate ? "length" : "stop",
                },
              ],
            },
            { choices: [], usage: { prompt_tokens: 21, completion_tokens: 7 } },
          );
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(
          frames.map((f) => "data: " + JSON.stringify(f) + "\n\n").join("") +
            (body.model === "review-model" ? "" : "data: [DONE]\n\n"),
        );
      } catch (e) {
        res.writeHead(500).end();
        console.error("Fixture rejected model request", e.name);
      }
    });
    await new Promise((resolve) => modelServer.listen(0, "127.0.0.1", resolve));
    try {
      const baseUrl = `http://127.0.0.1:${modelServer.address().port}`;
      async function model(model, provider, scene, scope = "team") {
        const { config } = await http(chatBase + "/model-configs", {
          status: 201,
          body: {
            model,
            provider,
            scene,
            scope,
            baseUrl,
            apiKey: randomBytes(32).toString("hex"),
          },
        });
        return config.configId;
      }
      const productId = await model(
          "producer-model",
          "openai_compatible",
          "delivery-chat",
        ),
        reviewId = await model("review-model", "anthropic", "delivery-review");
      const mkBackend = async (
        key,
        model,
        chatModelConfigId,
        capabilities,
        billingKind = "workspace",
      ) =>
        (
          await cmd("backend.profile.create", {
            ...profile,
            profileKey: key,
            model,
            chatModelConfigId,
            capabilities,
            billingKind,
            dataBoundary:
              billingKind === "personal"
                ? "personal_cloud"
                : profile.dataBoundary,
          })
        ).backendProfileId;
      const pmCaps = ["doc_read", "doc_write_draft"],
        reviewCaps = ["doc_read", "review_structured"];
      const direct = await mkBackend(
          "b2_producer",
          "producer-model",
          productId,
          pmCaps,
        ),
        audit = await mkBackend(
          "b2_review",
          "review-model",
          reviewId,
          reviewCaps,
        );
      const bindRole = (role, backendProfileId, capabilities) =>
        cmd(
          "project.role_binding.set",
          {
            roleId: role.roleId,
            roleRevisionId: role.roleRevisionId,
            backendProfileId,
            narrowedCapabilities: capabilities,
            ...(role.key === "product_manager"
              ? {
                  mountedDocumentIds: [optional.documentId],
                  projectInstructionsOverride: "MOUNTED_OVERRIDE_FIXTURE",
                }
              : {}),
          },
          { projectId: project },
        );
      await bindRole(pm, direct, pmCaps);
      await bindRole(
        seededRoles.find((r) => r.key === "reviewer"),
        audit,
        reviewCaps,
      );
      const spec = await make("standard", "prd_standard", "发布的项目规范", {
        scope: "project",
        projectId: project,
      });
      await publish(spec);
      const { session: thread } = await http(chatBase + "/sessions", {
        status: 201,
        body: { scope: { kind: "project", projectId: project } },
      });
      stage = "B2 steward draft + ASK";
      const turn = await http(
        `${chatBase}/sessions/${thread.sessionId}/messages`,
        {
          body: {
            text: "起草并提请确认",
            scene: "delivery-chat",
            clientMessageId: randomUUID(),
          },
        },
      );
      assert.equal(turn.type, "done", turn.code);
      const page = await http(
        `${chatBase}/sessions/${thread.sessionId}/messages`,
      );
      const card = page.messages
        .flatMap((m) => m.toolResults ?? [])
        .map((e) => e.result.data)
        .find((e) => e?.kind === "v2_pending_action");
      assert.ok(card);
      assert.equal(
        (
          await query("select count(*)::int n from task where project_id=$1", [
            project,
          ])
        )[0].n,
        0,
      );
      const actionDetail = await http(prefix + "/actions/" + card.actionId);
      assert.ok(actionDetail.canConfirm);
      const locker = await pool.connect();
      try {
        await locker.query("begin");
        await locker.query(
          "select id from pending_actions where id=$1 for update",
          [card.actionId],
        );
        await locker.query("select id from project where id=$1 for update", [
          project,
        ]);
        assert.equal(
          (await http(prefix + "/actions/" + card.actionId)).canConfirm,
          true,
        );
        const inboxAction = (await http(prefix + "/inbox")).pendingActions.find(
          (p) => p.id === card.actionId,
        );
        assert.ok(inboxAction);
        assert.equal(inboxAction.canConfirm, actionDetail.canConfirm);
        assert.equal(inboxAction.canCancel, actionDetail.canCancel);
        assert.equal(inboxAction.blockedReason, null);
      } finally {
        await locker.query("rollback");
        locker.release();
      }
      assert.deepEqual(
        actionDetail.action.previewSummary.acceptanceCriteria,
        plan.acceptanceCriteria,
      );
      assert.equal(
        actionDetail.action.previewSummary.description,
        plan.description,
      );
      assert.ok(
        actionDetail.action.previewSummary.nodes.every(
          (n) => n.backendProfileId && n.displayName,
        ),
      );
      const pending = await http(`/api/enoia/v2/actions?workspaceId=${w}`);
      assert.ok(
        pending.actions.length &&
          pending.actions.every(
            (a) =>
              !("requestPrincipalKey" in a) && !("initiatorCredentialId" in a),
          ),
      );
      assert.ok(
        (await http(prefix + "/projects")).projects.some(
          (p) => p.id === project && p.writerEpoch && p.slug,
        ),
      );
      assert.ok(
        !(await http(prefix + "/projects")).projects.some(
          (p) => p.slug === "legacy",
        ),
      );
      assert.equal(
        actionDetail.action.previewSummary.actorChain.delegateType,
        "steward",
      );
      assert.equal(actionDetail.action.sessionId, thread.sessionId);
      const confirm = (actionId, opts = {}) =>
        http(`/api/enoia/v2/actions/${actionId}/confirm`, {
          body: {},
          ...opts,
        });
      const ask = (name, payload, opts = {}) =>
        http("/api/enoia/v2/commands/" + name, {
          status: 202,
          body: {
            workspaceId: w,
            projectId: project,
            idempotencyKey: randomUUID(),
            payload,
          },
          ...opts,
        });
      await query(
        "insert into workspace_member(id,user_id,workspace_id,role,joined_at) values($1,$2,$3,'member',now())",
        [randomUUID(), member.user.id, w],
      );
      await query(
        "delete from workspace_member_access where user_id=$1 and workspace_id=$2",
        [member.user.id, w],
      );
      await confirm(card.actionId, { credential: member.token, status: 403 });
      const blockedCredentials = [apiKey];
      for (const prefix of ["enoia-mcp:", "enoia-device:"]) {
        const token = randomBytes(32).toString("hex");
        await query(
          "insert into session(id,user_id,token,created_at,updated_at,expires_at) values($1,$2,$3,now(),now(),now()+interval '1 hour')",
          [prefix + randomUUID(), owner.user.id, token],
        );
        blockedCredentials.push(token);
      }
      for (const credential of blockedCredentials)
        await confirm(
          card.actionId,
          fail(403, "HUMAN_SESSION_REQUIRED", { credential }),
        );
      stage = "B2 production and independent review";
      const [confirmed, replayed] = await Promise.all([
        confirm(card.actionId),
        confirm(card.actionId),
      ]);
      assert.equal(confirmed.receipt.id, replayed.receipt.id);
      for (const response of [confirmed, replayed])
        assert.deepEqual(
          Object.keys(response.receipt).sort(),
          [
            "id",
            "command",
            "pendingActionId",
            "resultRef",
            "actorChain",
            "committedAt",
          ].sort(),
        );
      assert.equal(
        (
          await query("select count(*)::int n from task where project_id=$1", [
            project,
          ])
        )[0].n,
        1,
      );
      const job = confirmed.receipt.resultRef;
      assert.equal(confirmed.receipt.actorChain.delegateType, "steward");
      const report = (id) => http(`${prefix}/tasks/${id}/delivery-report`);
      async function wait(id, check) {
        let r;
        for (let n = 0; n < 100; n++) {
          r = await report(id);
          if (check(r)) return r;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.fail(
          `state ${r.task.stage}/${r.task.dispositionReason}/${r.attempts.at(-1)?.state}`,
        );
      }
      const waiting = (r) => r.task.stage === "waiting_acceptance";
      const first = await wait(job.taskId, waiting);
      await http(
        `${prefix}/tasks/${job.taskId}/delivery-report?projectId=${projectId}`,
        fail(404, "DELIVERY_NOT_FOUND"),
      );
      await query(
        "insert into workspace_role(id,workspace_id,role,permission) values ($1,$2,'project_reader',$3)",
        [randomUUID(), w, JSON.stringify({ project: ["read"] })],
      );
      const unreadable = await ask("task.delivery.start", plan);
      await setMemberRole("project_reader");
      const { authorized } = await import("../apps/api/src/enoia/v2-command-common.ts");
      const lockRoleFromOtherSession = () => query(
        "select id from workspace_role where workspace_id=$1 and role='project_reader' for update nowait",
        [w],
      );
      for (const mode of ["preview", "share"]) {
        await db.transaction(async (tx) => {
          await authorized(tx, member.user.id, w, project, null, { project: ["read"] }, mode);
          if (mode === "preview")
            assert.equal((await lockRoleFromOtherSession()).length, 1);
          else
            await assert.rejects(lockRoleFromOtherSession, { code: "55P03" });
        });
      }
      assert.equal((await lockRoleFromOtherSession()).length, 1);
      await http(
        prefix + "/actions/" + unreadable.actionId,
        fail(403, "FORBIDDEN", other),
      );
      assert.ok(
        !(
          await http(`/api/enoia/v2/actions?workspaceId=${w}`, other)
        ).actions.some((a) => a.id === unreadable.actionId),
      );
      for (const key of ["pendingActions", "recentActions"])
        assert.equal((await http(prefix + "/inbox", other))[key].length, 0);
      await http(
        `${prefix}/tasks/${job.taskId}/delivery-report`,
        fail(403, "FORBIDDEN", other),
      );
      await http(prefix + "/deliveries", fail(403, "FORBIDDEN", other));
      assert.deepEqual(
        (await http(prefix + "/inbox", other)).waitingAcceptance,
        [],
      );
      await setMemberRole("member");
      await query(
        `update apikey set permissions='{"project":["read"]}' where name='B1 verification'`,
      );
      await http(
        `${prefix}/tasks/${job.taskId}/delivery-report`,
        fail(403, "FORBIDDEN", { credential: apiKey }),
      );
      const actor = { userId: member.user.id, workspaceId: w };
      const { session: globalThread } = await http(chatBase + "/sessions", {
        ...other,
        status: 201,
        body: { scope: { kind: "global" } },
      });
      const openPlainTurn = async (scope) => {
        const { session } = await http(chatBase + "/sessions", {
          ...other, status: 201, body: { scope },
        });
        const path = `${chatBase}/sessions/${session.sessionId}/messages`;
        const result = await http(path, {
          ...other,
          body: { clientMessageId: randomUUID(), scene: "delivery-chat", text: "GLOBAL_NO_TOOL" },
        });
        assert.equal(result.type, "done", result.code);
        const reply = (await http(path, other)).messages[1];
        assert.equal(reply.content, "GLOBAL_CONTEXT_ECHO");
        assert.deepEqual(reply.toolResults, []);
        return { session, path };
      };
      const { session: plainThread, path: plainPath } = await openPlainTurn({ kind: "global" });
      const { listMessages } = await import("../apps/api/src/enoia/chat-messages.ts");
      const limited = await listMessages(
        { ...actor, keyPermissions: { project: ["read"] } },
        plainThread.sessionId, 0, 10,
      );
      assert.equal(limited.messages[1].contentRedacted, true);
      assert.equal(limited.messages[1].content, "");
      const { replayTurn, reserveTurn } = await import("../apps/api/src/enoia/chat-messages.ts");
      const { loadChatMasterKey } = await import("../apps/api/src/enoia/chat-access.ts");
      stage = "B2 legacy global replies and recorded empty scopes";
      const { session: legacyThread } = await http(chatBase + "/sessions", {
        ...other, status: 201, body: { scope: { kind: "global" } },
      });
      const legacyId = legacyThread.sessionId;
      const legacyRows = () => query(
        "select seq,content,tool_results from chat_messages where session_id=$1 and seq<=6 order by seq",
        [legacyId],
      );
      for (const [seq, metadata] of [
        [2, null],
        [4, { source: "team", events: [] }],
        [6, { source: "team", events: [], contextScopes: [] }],
      ]) {
        await query(
          `insert into chat_messages(message_id,session_id,seq,role,content,tool_results)
           values($1,$2,$3,'user',$4,null),($5,$2,$6,'assistant',$7,$8)`,
          [randomUUID(), legacyId, seq - 1, `question-${seq}`, randomUUID(), seq,
            `answer-${seq}`, metadata],
        );
      }
      const originals = await legacyRows();
      const legacyPage = await http(`${chatBase}/sessions/${legacyId}/messages`, other);
      for (const seq of [2, 4, 6]) {
        const reply = legacyPage.messages[seq - 1];
        const hidden = seq !== 6;
        assert.equal(legacyPage.messages[seq - 2].content, `question-${seq}`);
        assert.equal(reply.content, hidden ? "" : `answer-${seq}`);
        assert.equal(reply.contentRedacted, hidden ? true : undefined);
        const deltas = [], completed = [];
        await replayTurn(actor, legacyId, seq, AbortSignal.timeout(2000), async (name, data) => {
          if (name === "delta") deltas.push(data.text);
          if (name === "done") completed.push(data.contentRedacted);
        });
        assert.deepEqual(deltas, hidden ? [] : [`answer-${seq}`]);
        assert.deepEqual(completed, [hidden ? true : undefined]);
      }
      const nextTurn = await reserveTurn(
        actor, legacyId,
        { clientMessageId: randomUUID(), text: "next", scene: "delivery-chat" },
        loadChatMasterKey(),
      );
      assert.equal(nextTurn.kind, "turn");
      assert.deepEqual(nextTurn.history, [
        { role: "user", content: "question-6" },
        { role: "assistant", content: "answer-6" },
      ]);
      assert.deepEqual(await legacyRows(), originals);
      stage = "B2 chat scope and tool revocation";
      const checkRevocation = async (thread, path) => {
        const hidden = (await http(path, other)).messages[1];
        assert.equal(hidden.contentRedacted, true);
        assert.equal(hidden.content, "");
        const events = [];
        await replayTurn(actor, thread.sessionId, 2, AbortSignal.timeout(2000), async (name, data) => {
          assert.notEqual(name, "delta");
          if (name === "done") events.push(data.contentRedacted);
        });
        assert.deepEqual(events, [true]);
        const next = await reserveTurn(
          actor, thread.sessionId,
          { clientMessageId: randomUUID(), text: "next", scene: "delivery-chat" },
          loadChatMasterKey(),
        );
        assert.equal(next.kind, "turn");
        assert.deepEqual(next.history, []);
      };
      for (const scope of [
        { kind: "project", projectId: project },
        { kind: "task", projectId: project, taskId: job.taskId },
      ]) {
        const { session, path } = await openPlainTurn(scope);
        // Older scoped replies still have a project to check even without a snapshot.
        const legacy = await openPlainTurn(scope);
        await query(
          "update chat_messages set tool_results=tool_results-'contextScopes' where session_id=$1 and seq=2",
          [legacy.session.sessionId],
        );
        assert.equal((await http(legacy.path, other)).messages[1].content, "GLOBAL_CONTEXT_ECHO");
        await setMemberRole("project_reader");
        await checkRevocation(session, path);
        await checkRevocation(legacy.session, legacy.path);
        await setMemberRole("member");
      }
      const { stewardTools, actionCard } =
        await import("../apps/api/src/enoia/v2-steward.ts");
      const runtime = await stewardTools(
        actor,
        { kind: "global" },
        {
          key: "fixture",
          credentialId: null,
          chain: {
            initiatorUserId: actor.userId,
            approverUserId: null,
            sessionAuthKind: "human_interactive",
            delegateType: "none",
            delegateId: null,
            delegationId: null,
          },
        },
        globalThread.sessionId,
        () => false,
        [{ id: project, name: "Delivery" }],
      );
      for (const raw of [
        "{",
        JSON.stringify({ projectId: 2 }),
        JSON.stringify({ projectId: project, taskId: 42 }),
      ])
        assert.throws(
          () => runtime.parseToolCall("v2_get_delivery_report", raw),
          (e) => e.code === "TOOL_INPUT_INVALID",
        );
      const reportCall = runtime.parseToolCall(
        "v2_get_delivery_report",
        JSON.stringify({ taskId: job.taskId, projectId: project }),
      );
      const result = await runtime.executeToolCall(reportCall, {
        messageId: "m",
        callId: "c",
      });
      assert.deepEqual(result.scope, {
        workspaceId: w,
        projectId: project,
        taskId: job.taskId,
        requiresTaskRead: true,
      });
      assert.equal(
        result.data.currentCandidate.revisionId,
        first.currentCandidate.revisionId,
      );
      assert.equal(result.data.revisionCount, 1);
      assert.doesNotMatch(
        JSON.stringify(result.data),
        /contentText|timeline|runtimeNodeId|backendProfileId|# PRD/,
      );
      assert.equal(actionCard({ ...result, data: card }), null);
      const event = { type: "tool_result", callId: "c", result };
      await query(
        "insert into chat_messages(message_id,session_id,seq,role,content,tool_results) values ($1,$2,2,'assistant','PRIVATE_ASSISTANT_ECHO',$3)",
        [
          randomUUID(),
          globalThread.sessionId,
          JSON.stringify({
            source: "team",
            events: [
              event,
              {
                type: "tool_result",
                callId: "legacy",
                result: {
                  name: "query_tasks",
                  data: {
                    tasks: [{ projectId: project, title: "PRIVATE_TASK" }],
                  },
                },
              },
            ],
          }),
        ],
      );
      const messagesPath = `${chatBase}/sessions/${globalThread.sessionId}/messages`;
      const [legacyToolReply] = (await http(messagesPath, other)).messages;
      assert.equal(legacyToolReply.toolResults[0].result.data.taskId, job.taskId);
      // A visible tool result cannot account for the initial model context.
      assert.equal(legacyToolReply.contentRedacted, true);
      assert.equal(legacyToolReply.content, "");
      await query(
        "insert into workspace_member_access(id,workspace_id,user_id,project_access) values($1,$2,$3,'selected')",
        [randomUUID(), w, actor.userId],
      );
      const redacted = {
        redacted: true,
        reason: "PROJECT_ACCESS_REVOKED",
        projectId: project,
      };
      assert.deepEqual(
        (await http(messagesPath, other)).messages[0].toolResults[0].result
          .data,
        redacted,
      );
      const [hidden] = (await http(messagesPath, other)).messages;
      assert.equal(hidden.contentRedacted, true);
      assert.equal(hidden.content, "");
      assert.deepEqual(hidden.toolResults[1].result.data, redacted);
      await checkRevocation(plainThread, plainPath);
      const replay = [];
      await replayTurn(
        actor,
        globalThread.sessionId,
        2,
        AbortSignal.timeout(2000),
        async (name, data) => {
          assert.ok(!["delta", "proposal", "action"].includes(name));
          if (name === "tool_result") replay.push(data.result.data);
        },
      );
      assert.deepEqual(replay, [redacted, redacted]);
      await query(
        "insert into chat_messages(message_id,session_id,seq,role,content) values($1,$2,1,'user','PRIVATE_HISTORY_USER')",
        [randomUUID(), globalThread.sessionId],
      );
      const reserved = await reserveTurn(
        actor,
        globalThread.sessionId,
        { clientMessageId: randomUUID(), text: "next", scene: "delivery-chat" },
        loadChatMasterKey(),
      );
      assert.equal(reserved.kind, "turn");
      assert.deepEqual(reserved.history, []);
      await query(
        "delete from workspace_member_access where workspace_id=$1 and user_id=$2",
        [w, actor.userId],
      );
      assert.equal(first.project.hasRepoBinding, false);
      assert.equal(first.currentCandidate.revisionNo, 1);
      assert.ok(
        first.provenance.contextManifest.orderedEntries.some(
          (e) => e.artifactRevisionId === spec.revisionId && e.sha256,
        ),
      );
      assert.ok(first.provenance.contextReads.length);
      assert.deepEqual(first.provenance.usage, {
        inputTokens: 21,
        outputTokens: 7,
      });
      assert.deepEqual(first.attempts[1].usage, {
        inputTokens: 16,
        outputTokens: 9,
      });
      assert.equal(
        first.review.currentRevisionReviews[0].isolationProof.freshRequestChain,
        true,
      );
      assert.equal(
        first.review.currentRevisionReviews[0].isolationProof.acpSessionId,
        undefined,
      );
      assert.deepEqual(
        (
          await query(
            "select direction,port_key from attempt_ports where attempt_id=$1 order by direction",
            [first.attempts[1].id],
          )
        ).map((p) => [p.direction, p.port_key]),
        [
          ["in", "prd"],
          ["out", "review_report"],
        ],
      );
      assert.ok(
        (await http(prefix + "/inbox")).waitingAcceptance.some(
          (d) => d.taskId === job.taskId,
        ),
      );
      assert.equal(
        (await http(prefix + "/inbox", other)).counts.waitingAcceptance,
        0,
      );
      const decision = (r) => ({
        taskId: r.task.id,
        instanceId: r.workflow.instanceId,
        expectedStatusRevision: r.task.statusRevision,
        candidateRevisionId: r.currentCandidate.revisionId,
      });
      const act = (name, p, opts = {}) =>
        cmd(name, p, { projectId: project, ...opts });
      for (const credential of blockedCredentials)
        await act(
          "task.acceptance.approve",
          decision(first),
          fail(403, "HUMAN_SESSION_REQUIRED", { credential }),
        );
      await act(
        "task.acceptance.approve",
        decision(first),
        fail(403, "APPROVAL_REQUIRED", other),
      );
      stage = "B2 reject, version isolation and dependency unlock";
      const childPlan = await ask("task.delivery.start", {
        ...plan,
        title: "下游",
        dependencies: [
          {
            upstreamTaskId: job.taskId,
            outputPort: "prd",
            unlockOn: "artifact_accepted",
          },
        ],
      });
      const child = (await confirm(childPlan.actionId)).receipt.resultRef;
      assert.equal(
        (await report(child.taskId)).task.dispositionReason,
        "DEPENDENCY_BLOCKED",
      );
      interruptReview = true;
      await act("task.acceptance.reject", {
        ...decision(first),
        reason: "补充第二个用户旅程",
      });
      const second = await wait(
        job.taskId,
        (r) => r.task.dispositionReason === "MODEL_OUTPUT_TRUNCATED",
      );
      assert.equal(second.currentCandidate.revisionNo, 2);
      assert.equal(second.review.qualifiedForAcceptance, false);
      assert.equal(second.acceptance.decisions[0].decision, "rejected");
      await act(
        "task.acceptance.approve",
        decision(second),
        fail(409, "REVIEW_EVIDENCE_REQUIRED"),
      );
      await act(
        "task.acceptance.approve",
        decision(first),
        fail(409, "STALE_STATUS_REVISION"),
      );
      await act(
        "task.acceptance.approve",
        {
          ...decision(second),
          candidateRevisionId: first.currentCandidate.revisionId,
        },
        fail(409, "STALE_CANDIDATE"),
      );
      interruptReview = false;
      await act("task.delivery.resume", { taskId: job.taskId });
      const reviewed = await wait(job.taskId, waiting);
      const race = await Promise.all(
        [1, 2].map(() =>
          http("/api/enoia/v2/commands/task.acceptance.approve", {
            status: [200, 409],
            body: {
              workspaceId: w,
              projectId: project,
              idempotencyKey: randomUUID(),
              payload: decision(reviewed),
            },
          }),
        ),
      );
      assert.equal(race.filter((r) => r.code === "INSTANCE_CLOSED").length, 1);
      assert.equal(race.filter((r) => r.result?.decisionId).length, 1);
      const done = await report(job.taskId);
      assert.equal(done.task.stage, "done");
      assert.equal(
        done.task.columnId,
        (
          await query(
            "select done_column_id from delivery_projects where project_id=$1",
            [project],
          )
        )[0].done_column_id,
      );
      assert.equal(
        done.dependencies[0].satisfiedRevisionId,
        done.currentCandidate.revisionId,
      );
      assert.equal(done.dependencies[0].status, "satisfied");
      assert.deepEqual(
        done.acceptance.decisions.map((d) => d.decision),
        ["rejected", "approved"],
      );
      assert.ok(done.diffFromPrevious.added.length);
      assert.ok(done.timeline.some((e) => e.type === "proposal"));
      assert.equal(done.workflow.workflowRevisionId, defaultWorkflowRevisionId);
      stage = "B2 offline, reconciliation and explicit switch";
      const runtimeId = randomUUID();
      await query(
        `insert into runtime_nodes(node_id,workspace_id,owner_user_id,name,visibility,token_id,token_hash,status) values($1,$2,$3,'fixture','team',$4,$5,'offline')`,
        [runtimeId, w, owner.user.id, randomUUID(), randomUUID()],
      );
      const offlineProfile = (
        await cmd("backend.profile.create", {
          profileKey: "b2_offline",
          displayName: "离线",
          kind: "acp_runtime",
          runtimeNodeId: runtimeId,
          model: "offline",
          billingKind: "workspace",
          dataBoundary: "org_approved_cloud",
          capabilities: pmCaps,
        })
      ).backendProfileId;
      const start = async (payload) =>
        (
          await confirm(
            (await ask("task.delivery.start", { ...plan, ...payload }))
              .actionId,
          )
        ).receipt.resultRef;
      await query("update chat_model_configs set base_url=$2 where id=$1", [
        productId,
        baseUrl + "/changed",
      ]);
      await ask(
        "task.delivery.start",
        plan,
        fail(409, "BACKEND_ENDPOINT_DRIFT"),
      );
      await query("update chat_model_configs set base_url=$2 where id=$1", [
        productId,
        baseUrl,
      ]);
      const prior = calls.produce;
      const offline = await start({
        inputRevisionIds: [optional.revisionId],
        roleBackendOverrides: { produce_prd: offlineProfile },
      });
      const paused = await report(offline.taskId);
      assert.equal(paused.task.dispositionReason, "RUNNER_OFFLINE");
      assert.equal(calls.produce, prior);
      assert.ok(
        paused.availableBackendsForSwitch.some(
          (b) => b.profileId === direct && b.online,
        ),
      );
      // Adding a dependency after approval must not wait for a second approval.
      const lateEdge = await ask("dependency.contract.create", {
        upstreamTaskId: job.taskId,
        downstreamTaskId: offline.taskId,
        outputPort: "prd",
        unlockOn: "artifact_accepted",
      });
      await confirm(lateEdge.actionId);
      const [attached] = (await report(offline.taskId)).dependencies;
      assert.equal(attached.status, "satisfied");
      assert.equal(attached.satisfiedRevisionId, done.currentCandidate.revisionId);
      // Recreate the older writer's still-active edge against an already accepted PRD.
      const oldChild = await start({ roleBackendOverrides: { produce_prd: offlineProfile } });
      const oldId = randomUUID();
      await query(
        `insert into dependency_contracts(id, workspace_id, project_id, upstream_task_id, downstream_task_id,
          output_port, unlock_on, status, created_by) values ($1,$2,$3,$4,$5,'prd','artifact_accepted','active',$6)`,
        [oldId, w, project, job.taskId, oldChild.taskId, owner.user.id],
      );
      const canRetry = await report(oldChild.taskId);
      assert.equal(canRetry.acceptance.canResume, true);
      const oldEdge = async () => (await query(
        "select status, satisfied_revision_id from dependency_contracts where id=$1", [oldId],
      ))[0];
      assert.equal((await oldEdge()).status, "active", "a report must not repair the ledger");
      await act("task.delivery.resume", { taskId: oldChild.taskId });
      assert.deepEqual(await oldEdge(), {
        status: "satisfied", satisfied_revision_id: done.currentCandidate.revisionId,
      });
      const switching = {
        taskId: offline.taskId,
        instanceId: offline.instanceId,
        nodeKey: "produce_prd",
        targetBackendProfileId: direct,
        reason: "改用团队 API",
        carriedRevisionIds: [next.revisionId],
      };
      const old = await ask("task.delivery.switch_backend", switching);
      assert.deepEqual(
        old.previewSummary.carriedRevisions.map((r) => r.revisionId),
        switching.carriedRevisionIds,
      );
      assert.equal(old.previewSummary.targetBackend.profileId, direct);
      assert.equal(old.previewSummary.excludedSources.length, 7);
      const unreleased = randomUUID();
      await query(
        `insert into node_attempts(id,workspace_id,project_id,task_id,instance_id,node_key,role_revision_id,backend_profile_id,attempt_no,fence,state,actual_backend_snapshot,billing_owner,granted_capabilities,data_boundary,initiated_by) values($1,$2,$3,$4,$5,'produce_prd',$6,$7,1,1,'running','{"kind":"acp_runtime"}','{}',array['doc_read'],'org_approved_cloud',$8)`,
        [
          unreleased,
          w,
          project,
          offline.taskId,
          offline.instanceId,
          pm.roleRevisionId,
          offlineProfile,
          owner.user.id,
        ],
      );
      // Ordinary disconnect is recoverable. Explicit cancellation is exercised separately below.
      await query(
        "update node_attempts set state='reconcile_required' where id=$1",
        [unreleased],
      );
      assert.equal(
        (
          await query(
            "select released_at,state from node_attempts where id=$1",
            [unreleased],
          )
        )[0].released_at,
        null,
      );
      await ask(
        "task.delivery.switch_backend",
        switching,
        fail(409, "ACTIVE_ATTEMPT_UNRECONCILED"),
      );
      await confirm(old.actionId, fail(409, "ACTIVE_ATTEMPT_UNRECONCILED"));
      await act(
        "task.delivery.resume",
        { taskId: offline.taskId },
        fail(409, "ACTIVE_ATTEMPT_UNRECONCILED"),
      );
      await act("attempt.reconcile_release", {
        taskId: offline.taskId,
        attemptId: unreleased,
        reason: "已在节点核实停止",
      });
      assert.equal(calls.produce, prior);
      assert.equal(
        (await report(offline.taskId)).task.dispositionReason,
        "HUMAN_RECONCILED",
      );
      await ask(
        "task.delivery.switch_backend",
        { ...switching, carriedRevisionIds: [local.revisionId] },
        fail(403, "DATA_BOUNDARY_DENIED"),
      );
      await confirm(
        (await ask("task.delivery.switch_backend", switching)).actionId,
      );
      const switched = await wait(offline.taskId, waiting);
      assert.ok(
        switched.provenance.contextManifest.permittedRevisionIds.includes(
          next.revisionId,
        ),
      );
      assert.ok(
        !switched.provenance.contextManifest.permittedRevisionIds.includes(
          optional.revisionId,
        ),
      );
      assert.deepEqual(
        [...switched.provenance.contextManifest.permittedRevisionIds].sort(),
        [
          ...new Set([
            ...old.previewSummary.fixedStandardRevisionIds,
            ...switching.carriedRevisionIds,
          ]),
        ].sort(),
      );
      await act("task.acceptance.reject", {
        ...decision(switched),
        reason: "extend the switched draft",
      });
      const switchedRework = await wait(
        offline.taskId,
        (r) => r.currentCandidate?.revisionNo === 2 && waiting(r),
      );
      assert.equal(
        switchedRework.provenance.producerAttempt.backendProfileId,
        direct,
      );
      assert.ok(
        switchedRework.provenance.contextManifest.permittedRevisionIds.includes(
          switched.currentCandidate.revisionId,
        ),
      );
      stage = "B2 partial output and personal billing";
      truncate = true;
      const truncated = await start({});
      const partial = await wait(
        truncated.taskId,
        (r) => r.task.dispositionReason === "MODEL_OUTPUT_TRUNCATED",
      );
      assert.equal(partial.currentCandidate, null);
      assert.equal(partial.revisions.length, 0);
      truncate = false;
      const personalConfigId = await model(
          "personal-fails",
          "openai_compatible",
          "b2-personal",
          "personal",
        ),
        privateBackend = await mkBackend(
          "b2_private",
          "personal-fails",
          personalConfigId,
          pmCaps,
          "personal",
        );
      const teamBefore = calls.produce;
      await ask(
        "task.delivery.start",
        { ...plan, roleBackendOverrides: { produce_prd: privateBackend } },
        fail(403, "PERSONAL_BACKEND_DENIED", other),
      );
      const privateJob = await start({
        roleBackendOverrides: { produce_prd: privateBackend },
      });
      await wait(privateJob.taskId, (r) => r.task.disposition === "blocked");
      assert.equal(calls.produce, teamBefore);
      assert.equal(calls.private, 1);
      await act(
        "task.delivery.resume",
        { taskId: privateJob.taskId },
        fail(403, "PERSONAL_BACKEND_DENIED", other),
      );
      const localProfile = {
        ...profile,
        profileKey: "local-audit",
        chatModelConfigId: reviewId,
        model: "review-model",
        capabilities: reviewCaps,
        dataBoundary: "local_only",
        endpointPolicy: { localOnly: true },
      };
      process.env.ENOIA_LOCAL_ONLY_MODEL_ENDPOINTS = `${baseUrl}|other-model`;
      await cmd(
        "backend.profile.create",
        localProfile,
        fail(403, "DATA_BOUNDARY_DENIED"),
      );
      process.env.ENOIA_LOCAL_ONLY_MODEL_ENDPOINTS = `${baseUrl}|review-model,${baseUrl}|personal-fails`;
      await cmd(
        "backend.profile.create",
        {
          ...localProfile,
          billingKind: "personal",
          chatModelConfigId: personalConfigId,
          model: "personal-fails",
        },
        fail(403, "DATA_BOUNDARY_DENIED"),
      );
      const localReview = (
        await cmd("backend.profile.create", {
          ...profile,
          profileKey: "local-audit",
          chatModelConfigId: reviewId,
          model: "review-model",
          capabilities: reviewCaps,
          dataBoundary: "local_only",
          endpointPolicy: { localOnly: true },
        })
      ).backendProfileId;
      privateSuccess = true;
      const privateDelivery = await start({
        roleBackendOverrides: {
          produce_prd: privateBackend,
          review_prd: localReview,
        },
      });
      const privateReport = await wait(privateDelivery.taskId, waiting);
      await setMemberRole("admin");
      const publicReport = await http(
        `${prefix}/tasks/${privateDelivery.taskId}/delivery-report`,
        other,
      );
      assert.ok(!JSON.stringify(publicReport).includes(privateBackend));
      assert.deepEqual(publicReport.provenance.billingOwner, {
        kind: "personal",
      });
      assert.deepEqual(publicReport.attempts[0].billingOwner, {
        kind: "personal",
      });
      const privateAsk = await ask("task.delivery.start", {
        ...plan,
        roleBackendOverrides: { produce_prd: privateBackend },
      });
      const privateActionView = await http(
        `${prefix}/actions/${privateAsk.actionId}`,
        other,
      );
      assert.deepEqual(privateActionView.action.previewSummary.nodes[0], {
        kind: "direct_llm_api",
        dataBoundary: "personal_cloud",
        billingKind: "personal",
      });
      assert.equal(
        privateActionView.action.canonicalPayload.roleBackendOverrides
          .produce_prd,
        "[REDACTED_PERSONAL_BACKEND]",
      );
      assert.ok(!JSON.stringify(privateActionView).includes(privateBackend));
      const privateCalls = calls.private;
      const rejected = await act(
        "task.acceptance.reject",
        { ...decision(privateReport), reason: "revise" },
        other,
      );
      assert.equal(rejected.dispatch, false);
      const blocked = await report(privateDelivery.taskId);
      assert.equal(
        blocked.task.dispositionReason,
        "PERSONAL_BACKEND_OWNER_RESUME_REQUIRED",
      );
      assert.equal(blocked.acceptance.canResume, true);
      assert.equal(
        (
          await http(
            `${prefix}/tasks/${privateDelivery.taskId}/delivery-report`,
            other,
          )
        ).acceptance.resumeBlockedReason,
        "PERSONAL_BACKEND_DENIED",
      );
      assert.equal(calls.private, privateCalls);
      await setMemberRole("member");
      const privateReviewConfig = await model(
        "review-model",
        "anthropic",
        "private-review",
        "personal",
      );
      const privateReviewer = await mkBackend(
        "private-review",
        "review-model",
        privateReviewConfig,
        reviewCaps,
        "personal",
      );
      const teamPersonalBoundary = (
        await cmd("backend.profile.create", {
          ...profile,
          profileKey: "team-personal-dest",
          model: "producer-model",
          chatModelConfigId: productId,
          capabilities: pmCaps,
          dataBoundary: "personal_cloud",
        })
      ).backendProfileId;
      const mixed = await start({
        roleBackendOverrides: {
          produce_prd: teamPersonalBoundary,
          review_prd: privateReviewer,
        },
      });
      const initialMixed = await wait(mixed.taskId, waiting);
      await setMemberRole("admin");
      const beforeMixed = calls.review;
      await act(
        "task.acceptance.reject",
        { ...decision(initialMixed), reason: "team rework" },
        other,
      );
      const blockedMixed = await wait(
        mixed.taskId,
        (r) =>
          r.task.dispositionReason === "PERSONAL_BACKEND_OWNER_RESUME_REQUIRED",
      );
      assert.equal(blockedMixed.attempts.at(-1).initiatedBy, member.user.id);
      assert.equal(blockedMixed.workflow.currentNodeKey, "review_prd");
      assert.equal(calls.review, beforeMixed);
      await act(
        "task.delivery.resume",
        { taskId: mixed.taskId },
        fail(403, "PERSONAL_BACKEND_DENIED", other),
      );
      await setMemberRole("member");
      const ordinary = await wait((await start({})).taskId, waiting);
      await act("task.acceptance.reject", {
        ...decision(ordinary),
        reason: "revise",
        autoDispatchRework: false,
      });
      const readyReport = await report(ordinary.task.id);
      assert.equal(readyReport.task.stage, "ready");
      assert.equal(readyReport.acceptance.canResume, true);
      demandRework = true;
      const countBefore = calls.produce;
      const boundary = await start({
        roleBackendOverrides: { review_prd: localReview },
      });
      const deniedFeedback = await wait(
        boundary.taskId,
        (r) => r.task.dispositionReason === "DATA_BOUNDARY_DENIED",
      );
      assert.equal(deniedFeedback.attempts.length, 2);
      assert.equal(calls.produce, countBefore + 1);
      demandRework = false;
      holdDirect = true;
      const inFlight = await start({});
      const activeRun = (await report(inFlight.taskId)).attempts[0];
      await act("attempt.cancel", {
        taskId: inFlight.taskId,
        attemptId: activeRun.id,
      });
      const cancelled = (await report(inFlight.taskId)).attempts[0];
      assert.equal(cancelled.state, "reconcile_required");
      assert.equal(cancelled.releasedAt, null);
      assert.equal(
        cancelled.releaseEvidence.providerTerminationConfirmed,
        false,
      );
      assert.ok(cancelled.releaseEvidence.localStreamAbortedAt);
      await act(
        "task.delivery.resume",
        { taskId: inFlight.taskId },
        fail(409, "ACTIVE_ATTEMPT_UNRECONCILED"),
      );
      await ask(
        "task.delivery.switch_backend",
        {
          ...switching,
          taskId: inFlight.taskId,
          instanceId: inFlight.instanceId,
        },
        fail(409, "ACTIVE_ATTEMPT_UNRECONCILED"),
      );
      await act("attempt.reconcile_release", {
        taskId: inFlight.taskId,
        attemptId: activeRun.id,
        reason: "verified upstream",
      });
      assert.ok(
        (await report(inFlight.taskId)).attempts[0].releaseEvidence
          .humanReconciliation.releasedAt,
      );
      assert.equal(
        (await report(inFlight.taskId)).task.disposition,
        "cancelled",
      );
      assert.ok((await report(inFlight.taskId)).workflow.closedAt);
      holdDirect = false;
      const confirmedPrincipal = {
        key: "replay-fixture",
        credentialId: (
          await query("select id from session where token=$1", [owner.token])
        )[0].id,
        chain: {
          initiatorUserId: owner.user.id,
          approverUserId: null,
          sessionAuthKind: "human_interactive",
          delegateType: "none",
          delegateId: null,
          delegationId: null,
        },
      };
      const replayTools = await stewardTools(
        { userId: owner.user.id, workspaceId: w },
        { kind: "project", projectId: project },
        confirmedPrincipal,
        thread.sessionId,
        () => false,
        [{ id: project, name: "Delivery" }],
      );
      const proposal = replayTools.parseToolCall(
        "v2_propose_start_delivery",
        JSON.stringify(plan),
      );
      const sameCall = { messageId: randomUUID(), callId: randomUUID() };
      const proposed = await replayTools.executeToolCall(proposal, sameCall);
      const decided = await confirm(proposed.data.actionId);
      const confirmedReplay = await replayTools.executeToolCall(
        proposal,
        sameCall,
      );
      assert.equal(confirmedReplay.data.status, "confirmed");
      assert.equal(confirmedReplay.data.receipt.id, decided.receipt.id);
      assert.deepEqual(confirmedReplay.data.result, decided.receipt.resultRef);
      await wait(decided.receipt.resultRef.taskId, waiting);
      stage = "B2 review rework circuit breaker";
      demandRework = true;
      const rewrites = await start({});
      const fused = await wait(
        rewrites.taskId,
        (r) => r.task.dispositionReason === "AUTO_REVIEW_REWORK_LIMIT_EXCEEDED",
      );
      assert.equal(fused.workflow.reworkCounts.review_prd, 3);
      assert.equal(fused.currentCandidate.revisionNo, 3);
      assert.equal(fused.attempts.length, 6);
      assert.ok(fused.attempts.every((a) => a.releasedAt));
      assert.equal(fused.review.qualifiedForAcceptance, false);
      demandRework = false;

      console.log(
        `PASS B2 steward, direct API production/review, versioned acceptance, dependencies, offline switching, cancellation reconciliation and billing isolation (${checked} HTTP responses)`,
      );
      stage = "B3 negotiation";
      const { ManagedCodegAdapter, RuntimeV2DaemonClient, taskDirectory } =
        await import("../packages/runtime-daemon/dist/index.js");
      const Ws = createRequire(
        new URL("../packages/runtime-daemon/package.json", import.meta.url),
      )("ws");
      const fixture = join(root, "scripts/fixtures/phase-b-non-repo-acp.mjs");
      const stateDirectory = await realpath(scratch),
        bin = join(scratch, "bin"),
        marker = join(scratch, "repeat-session");
      await mkdir(bin);
      await symlink(process.execPath, join(bin, "node"));
      await writeFile(
        join(bin, "npx"),
        `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "${marker}"\n`,
        { mode: 0o700 },
      );
      const registryId = "phase-b-agent",
        agent = `custom:${registryId}`;
      const registered = await http(`/api/enoia/v1/workspaces/${w}/runtimes`, {
        status: 201,
        body: { name: "phase-b", visibility: "team", deploymentKind: "local" },
      });
      const nodeId = registered.node.nodeId;
      const mkAcp = async (
        key,
        capabilities,
        dataBoundary = "org_approved_cloud",
      ) =>
        (
          await cmd("backend.profile.create", {
            profileKey: key,
            displayName: key,
            kind: "acp_runtime",
            runtimeNodeId: nodeId,
            model: "fixture",
            billingKind: "workspace",
            dataBoundary,
            capabilities,
          })
        ).backendProfileId;
      const prod = await mkAcp("acp_product", pmCaps),
        rev = await mkAcp("acp_review", reviewCaps);
      assert.ok(await mkAcp("acp_workspace_cloud", pmCaps, "personal_cloud"));
      const overrides = { produce_prd: prod, review_prd: rev };
      await cmd(
        "backend.profile.create",
        {
          profileKey: "local_model_required",
          displayName: "Local",
          kind: "acp_runtime",
          runtimeNodeId: nodeId,
          model: "fixture",
          billingKind: "workspace",
          dataBoundary: "local_only",
          capabilities: pmCaps,
        },
        fail(403, "DATA_BOUNDARY_DENIED"),
      );
      const adapter = new ManagedCodegAdapter({
        binary: join(root, "apps/runtime-core/target/debug/codeg-server"),
        ledgerDirectory: join(stateDirectory, "v2-codeg"),
        agentPath: `${bin}:/usr/bin:/bin`,
        stateDirectory,
        groupBoundAgent: agent,
        isolateWorktree: true,
        onFault: (f) => console.error("Codeg fixture fault", f),
        prepare: (post) =>
          post("acp_save_custom_agent", {
            params: {
              registryId,
              name: "fixture",
              distributionKind: "npx",
              supportsMcp: false,
              spec: {
                npx: {
                  package: "phase-b-fixture",
                  cmd: "node",
                  args: [fixture, marker],
                },
              },
            },
          }),
      });
      const listener = requireApi("@hono/node-server").getRequestListener(
        app.app.fetch,
      );
      let uploadChecks = 0,
        quota = false,
        ws,
        client,
        epoch,
        ready = false,
        legacy;
      let onOffer,
        instantTerminal = false,
        fastAttemptId,
        fastAck,
        fixtureFault;
      let heldCancel,
        delayCancel = false;
      const starts = [];
      const terminalEpochs = new Map();
      const acknowledged = new Set();
      // Exercise the real Node HTTP adapter for every upload. Additional requests at this
      // boundary probe auth, session fencing and idempotency before the daemon sees its receipt.
      const server = createServer(async (req, res) => {
        if (
          req.method !== "POST" ||
          !req.url.endsWith("/artifacts") ||
          req.headers["x-fixture-probe"] === "1"
        )
          return listener(req, res);
        try {
          assert.ok(
            req.headers.authorization === `Bearer ${registered.token}`,
            "daemon uses registered node identity",
          );
          let raw = "";
          for await (const chunk of req) raw += chunk;
          const body = JSON.parse(raw),
            url = `http://127.0.0.1:${server.address().port}${req.url}`;
          const post = async (payload, status, code, session = false) => {
            const response = await fetch(url, {
              method: "POST",
              headers: {
                "content-type": "Application/JSON ; charset=utf-8",
                "x-fixture-probe": "1",
                ...(session
                  ? { cookie }
                  : { authorization: req.headers.authorization }),
              },
              body: JSON.stringify(payload),
              signal: AbortSignal.timeout(8000),
            });
            const data = await response.json();
            assert.equal(response.status, status);
            if (code) assert.equal(data.code, code);
            return data;
          };
          await post(body, 401, "UNAUTHORIZED", true);
          await post(
            { ...body, sha256: "0".repeat(64) },
            400,
            "ARTIFACT_SHA256_MISMATCH",
          );
          await post(
            { ...body, sessionEpoch: epoch + 1 },
            403,
            "ATTEMPT_AUTHORITY_DENIED",
          );
          await post(
            { ...body, fence: body.fence + 1 },
            403,
            "ATTEMPT_AUTHORITY_DENIED",
          );
          const [a, b] = await Promise.all([post(body, 200), post(body, 200)]);
          assert.deepEqual(a, b);
          const conflict = body.contentText + "!";
          await post(
            {
              ...body,
              contentText: conflict,
              sha256: createHash("sha256").update(conflict).digest("hex"),
            },
            409,
            "ARTIFACT_CONFLICT",
          );
          uploadChecks++;
          res
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify(a));
        } catch (e) {
          console.error("Fixture upload check failed", e.name, e.code);
          res.writeHead(500).end();
        }
      });
      const until = async (fn, label) => {
        let value;
        const end = Date.now() + 25000;
        do {
          value = await fn();
          if (value) return value;
          await new Promise((r) => setTimeout(r, 40));
        } while (Date.now() < end);
        assert.fail(label);
      };
      const waitReport = (id, check) =>
        until(async () => {
          const r = await report(id);
          if (check(r)) return r;
          if (r.task.disposition === "blocked")
            assert.fail(
              `unexpected blocked disposition ${r.task.dispositionReason}`,
            );
        }, "ACP delivery timed out");
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      app.injectWebSocket(server);
      app.startEnoia();
      const address = `ws://127.0.0.1:${server.address().port}`;
      const connect = async () => {
        ready = false;
        client = new RuntimeV2DaemonClient({
          controlPlaneWsUrl: address,
          stateDirectory,
          token: registered.token,
          adapter,
          pollIntervalMs: 35,
          onFault: (e) =>
            console.error(
              "ACP fixture fault",
              e.issues?.map((i) => [i.path, i.message]) ?? e.message,
            ),
          telemetry: () => ({
            os: process.platform,
            arch: process.arch,
            agents: [{ agent, version: "1", available: true }],
            models: [
              { agent, modelId: "fixture", dataBoundary: "org_approved_cloud" },
            ],
            workspaceModes: ["non_repo_task"],
            dataBoundaries: ["org_approved_cloud"],
            capabilities: [...new Set([...pmCaps, ...reviewCaps])],
            maxConcurrency: 1,
            quota: { paused: quota },
          }),
          websocketFactory: (url, options) => {
            ws = new Ws(url, options);
            const sendFrame = ws.send.bind(ws);
            ws.send = (raw, ...args) => {
              const frame = JSON.parse(String(raw));
              if (frame.type === "ATTEMPT_EVENT" && frame.payload.kind === "terminal")
                terminalEpochs.set(frame.payload.attemptId, frame.sessionEpoch);
              return sendFrame(raw, ...args);
            };
            const emit = ws.emit.bind(ws);
            ws.emit = (name, ...args) => {
              if (name === "message") {
                const frame = JSON.parse(String(args[0]));
                if (frame.type === "WELCOME_V2") epoch = frame.sessionEpoch;
                if (frame.type === "RESUME_ACK_V2") ready = true;
                if (frame.type === "ATTEMPT_EVENT_ACK") acknowledged.add(frame.payload.attemptId);
                if (frame.type === "ATTEMPT_OFFER" && onOffer) {
                  const run = onOffer;
                  onOffer = undefined;
                  void run(frame.payload)
                    .then(() => emit(name, ...args))
                    .catch((e) => {
                      fixtureFault = e;
                      ws.close();
                    });
                  return true;
                }
                if (
                  frame.type === "ATTEMPT_EVENT_ACK" &&
                  frame.payload.attemptId === fastAttemptId
                ) {
                  fastAck = frame.payload;
                  return true;
                }
                if (frame.type === "ATTEMPT_START" && instantTerminal) {
                  instantTerminal = false;
                  const { attemptId, fence } = frame.payload;
                  fastAttemptId = attemptId;
                  ws.send(
                    JSON.stringify({
                      v: 2,
                      messageId: randomUUID(),
                      traceId: randomUUID(),
                      sessionEpoch: epoch,
                      type: "ATTEMPT_EVENT",
                      payload: {
                        attemptId,
                        fence,
                        seq: 1,
                        kind: "terminal",
                        data: {
                          status: "failed",
                          acpSessionId: randomUUID(),
                          exitProof: {
                            processTreeExitedAt: new Date().toISOString(),
                          },
                          uploadedArtifacts: [],
                          errorCode: "FIXTURE_FAST_TERMINAL",
                        },
                      },
                    }),
                  );
                  return true;
                }
                if (frame.type === "ATTEMPT_START") starts.push(frame.payload);
                if (frame.type === "ATTEMPT_CANCEL" && delayCancel) {
                  heldCancel = () => emit(name, ...args);
                  return true;
                }
              }
              return emit(name, ...args);
            };
            return ws;
          },
        });
        client.start();
        await until(() => ready, "v2 handshake");
      };
      const runAcp = (extra = {}) =>
        start({
          inputRevisionIds: [optional.revisionId],
          roleBackendOverrides: overrides,
          ...extra,
        });
      const before = calls.produce,
        reviewBefore = calls.review;
      try {
        legacy = new Ws(address + "/api/runtime/v1/ws", {
          headers: { authorization: `Bearer ${registered.token}` },
        });
        await new Promise((resolve, reject) => {
          legacy.once("error", reject);
          legacy.on("message", (raw) => {
            const f = JSON.parse(String(raw));
            if (f.type === "WELCOME") {
              for (const [type, payload] of [
                [
                  "HELLO",
                  {
                    os: "fixture",
                    arch: "fixture",
                    agents: [agent],
                    repoIds: [],
                    maxConcurrency: 1,
                  },
                ],
                ["RESUME", { runs: [] }],
              ])
                legacy.send(
                  JSON.stringify({
                    v: 1,
                    messageId: randomUUID(),
                    traceId: randomUUID(),
                    sessionEpoch: f.sessionEpoch,
                    type,
                    payload,
                  }),
                );
            } else if (f.type === "RESUME_ACK") resolve();
            else assert.notEqual(f.type, "RUN_OFFER");
          });
        });
        const v1Only = await runAcp();
        assert.equal(
          (await report(v1Only.taskId)).task.dispositionReason,
          "RUNNER_V2_UNAVAILABLE",
        );
        legacy.close();
        await connect();
        stage = "B3 ACP PRD and review";
        const acp = await runAcp();
        const v1 = await waitReport(acp.taskId, waiting);
        assert.equal(v1.project.hasRepoBinding, false);
        assert.equal(v1.currentCandidate.revisionNo, 1);
        assert.match(v1.currentCandidate.contentText, /\/api\/orders/);
        assert.ok(v1.workflow.graphEdges.length);
        for (const a of v1.attempts) {
          assert.ok(a.executionRef && a.releasedAt);
          const [m] = await query(
            "select permitted_revision_ids, array(select artifact_revision_id from context_reads r where r.manifest_id=m.id) as reads from context_manifests m where attempt_id=$1",
            [a.id],
          );
          assert.deepEqual(m.reads.sort(), m.permitted_revision_ids.sort());
        }
        assert.equal(
          starts.find((s) => s.nodeKey === "produce_prd").permissionMode,
          "reads",
        );
        const proof = v1.review.currentRevisionReviews[0].isolationProof;
        assert.ok(
          proof.sessionIsolated &&
            proof.acpSessionId &&
            proof.producerSessionId,
        );
        assert.notEqual(proof.acpSessionId, proof.producerSessionId);
        assert.equal(proof.nodeId, nodeId);
        await act("task.acceptance.reject", {
          ...decision(v1),
          reason: "补充用户旅程",
        });
        const rework = await waitReport(
          acp.taskId,
          (r) => r.currentCandidate?.revisionNo === 2,
        );
        const auditStart = await until(
          () => starts.find((s) => s.taskId === acp.taskId && s.fence === 4),
          "review v2 START",
        );
        const auditDir = taskDirectory(
          join(stateDirectory, "tasks"),
          auditStart.attemptId,
          auditStart.fence,
        );
        await until(async () => {
          try {
            await readFile(join(auditDir, "fixture-review-ready"));
            return true;
          } catch (e) {
            if (e.code !== "ENOENT") throw e;
          }
        }, "fresh review reading v2");
        assert.equal(rework.review.qualifiedForAcceptance, false);
        await act(
          "task.acceptance.approve",
          decision(rework),
          fail(409, "ACTIVE_ATTEMPT_EXISTS"),
        );
        await http(auditStart.artifactUploadPath, {
          credential: registered.token,
          status: 403,
          code: "READONLY_ATTEMPT",
          body: {
            portKey: "review_report",
            filename: "port-1.md",
            fence: auditStart.fence,
            sessionEpoch: epoch,
            sha256: createHash("sha256").update("test").digest("hex"),
            mimeType: "text/markdown",
            contentText: "test",
          },
        });
        await writeFile(join(scratch, "review-v2-permitted"), "ok");
        const v2 = await waitReport(
          acp.taskId,
          (r) => r.currentCandidate?.revisionNo === 2 && waiting(r),
        );
        await act(
          "task.acceptance.approve",
          {
            ...decision(v2),
            candidateRevisionId: v1.currentCandidate.revisionId,
          },
          fail(409, "STALE_CANDIDATE"),
        );
        await act("task.acceptance.approve", decision(v2));
        const accepted = await report(acp.taskId);
        assert.equal(accepted.task.stage, "done");
        assert.deepEqual(
          accepted.acceptance.decisions.map((d) => d.decision),
          ["rejected", "approved"],
        );
        assert.equal(accepted.currentCandidate.revisionNo, 2);
        assert.equal(
          accepted.provenance.actualBackendSnapshot.runtimeNodeId,
          nodeId,
        );
        assert.equal(
          new Set(accepted.attempts.map((a) => a.releaseEvidence.acpSessionId))
            .size,
          4,
        );
        assert.equal(uploadChecks, 2);
        assert.ok(
          starts.every(
            (s) =>
              s.workspace.mode === "non_repo_task" &&
              !("repoId" in s.workspace),
          ),
        );
        await until(
          async () => !(await readdir(join(stateDirectory, "tasks"))).length,
          "terminal ACK cleanup",
        );
        assert.ok(
          !(await readdir(join(stateDirectory, "v2-codeg"))).includes(
            "worktrees",
          ),
        );
        stage = "B3 accepted offer preflight and start accounting races";
        onOffer = async ({ attemptId }) => {
          const [a] = await query(
            "select task_id from node_attempts where id=$1",
            [attemptId],
          );
          await act("attempt.cancel", { taskId: a.task_id, attemptId });
        };
        const withdrawn = await runAcp();
        if (fixtureFault) throw fixtureFault;
        const withdrawnReport = await report(withdrawn.taskId);
        assert.equal(withdrawnReport.task.disposition, "cancelled");
        assert.ok(
          withdrawnReport.workflow.closedAt &&
            withdrawnReport.attempts[0].releasedAt,
        );
        assert.ok(
          withdrawnReport.attempts[0].releaseEvidence.withdrawnBeforeStart,
        );
        assert.ok(!starts.some((s) => s.taskId === withdrawn.taskId));
        onOffer = () =>
          query("update backend_profiles set disabled_at=now() where id=$1", [
            prod,
          ]);
        const revokedOffer = await runAcp();
        if (fixtureFault) throw fixtureFault;
        const revokedReport = await report(revokedOffer.taskId);
        assert.equal(
          revokedReport.task.dispositionReason,
          "BACKEND_UNAVAILABLE",
        );
        assert.ok(!starts.some((s) => s.taskId === revokedOffer.taskId));
        const fastProfile = await mkAcp("acp_product_after_revoke", pmCaps);
        overrides.produce_prd = fastProfile;
        instantTerminal = true;
        const fast = await runAcp();
        const fastReport = await waitReport(
          fast.taskId,
          (r) => r.task.dispositionReason === "FIXTURE_FAST_TERMINAL",
        );
        const fastAttempt = fastReport.attempts[0];
        assert.equal(fastAttempt.state, "failed");
        assert.ok(fastAttempt.executionRef && fastAttempt.releasedAt);
        assert.equal(
          (await until(() => fastAck, "fast terminal ACK")).ackedSeq,
          1,
        );
        // The fixture took the place of the daemon for this START. Clear its local reservation.
        ws.emit(
          "message",
          Buffer.from(
            JSON.stringify({
              v: 2,
              type: "ATTEMPT_CANCEL",
              payload: {
                attemptId: fastAttempt.id,
                fence: fastAttempt.fence,
                reason: "user",
              },
              sessionEpoch: epoch,
              messageId: randomUUID(),
              traceId: randomUUID(),
            }),
          ),
        );
        const [accounting] = await query(
          "select permitted_revision_ids,array(select artifact_revision_id from context_reads r where r.manifest_id=m.id) as reads,(select count(*)::int from workflow_events e where e.attempt_id=m.attempt_id and type='attempt.started') as starts from context_manifests m where attempt_id=$1",
          [fastAttempt.id],
        );
        assert.ok(accounting.reads.length > 0);
        assert.deepEqual(
          accounting.reads.sort(),
          accounting.permitted_revision_ids.sort(),
        );
        assert.equal(accounting.starts, 1);
        stage = "B3 produce upload after epoch change";
        const reconnecting = await runAcp({ title: "B3_RECONNECT_UPLOAD" });
        const pendingUpload = await until(
          () => starts.find((s) => s.taskId === reconnecting.taskId),
          "await reconnecting producer",
        );
        const uploadRoot = taskDirectory(
          join(stateDirectory, "tasks"),
          pendingUpload.attemptId,
          pendingUpload.fence,
        );
        await until(
          () =>
            readFile(join(uploadRoot, "fixture-upload-ready")).catch((e) => {
              if (e.code !== "ENOENT") throw e;
            }),
          "producer ready",
        );
        const oldEpoch = epoch;
        ws.terminate();
        await until(
          async () =>
            epoch > oldEpoch &&
            (
              await query(
                "select state,release_evidence->>'sessionEpoch' as epoch from node_attempts where id=$1",
                [pendingUpload.attemptId],
              )
            ).some(
              (r) =>
                Number(r.epoch) === epoch && r.state === "reconcile_required",
            ),
          "reconciled producer epoch",
        );
        await writeFile(join(scratch, "reconnect-upload-permitted"), "yes");
        const recovered = await wait(reconnecting.taskId, waiting);
        assert.equal(recovered.currentCandidate.revisionNo, 1);
        assert.equal(recovered.attempts[0].state, "succeeded");
        stage = "B3 reused ACP session";
        await writeFile(marker, proof.acpSessionId);
        const duplicate = await runAcp();
        const denied = await waitReport(
          duplicate.taskId,
          (r) => r.task.dispositionReason === "REVIEW_NOT_INDEPENDENT",
        );
        assert.equal(denied.review.qualifiedForAcceptance, false);
        assert.notEqual(
          denied.attempts[0].releaseEvidence.acpSessionId,
          proof.acpSessionId,
        );
        assert.equal(
          denied.attempts[1].releaseEvidence.acpSessionId,
          proof.acpSessionId,
        );
        await rm(marker);
        stage = "B3 historical ACP producer missing session evidence";
        await query(
          `insert into node_attempts(id,workspace_id,project_id,task_id,instance_id,node_key,role_revision_id,backend_profile_id,attempt_no,fence,state,actual_backend_snapshot,billing_owner,granted_capabilities,data_boundary,initiated_by)
          select $2,workspace_id,project_id,task_id,instance_id,node_key,role_revision_id,backend_profile_id,attempt_no+1,fence+10,'queued',actual_backend_snapshot,billing_owner,granted_capabilities,data_boundary,initiated_by from node_attempts where id=$1`,
          [recovered.attempts[0].id, "historical-acp"],
        );
        await query(
          "update node_attempts set state='reconcile_required' where id='historical-acp'",
        );
        await act("attempt.reconcile_release", {
          taskId: reconnecting.taskId,
          attemptId: "historical-acp",
          reason: "verified historical process exit",
        });
        const historical = await report(duplicate.taskId);
        await act("task.acceptance.reject", {
          ...decision(historical),
          reason: "require fresh independent evidence",
        });
        const unverifiable = await waitReport(
          duplicate.taskId,
          (r) => r.task.dispositionReason === "REVIEW_NOT_INDEPENDENT",
        );
        assert.equal(unverifiable.review.qualifiedForAcceptance, false);
        assert.notEqual(
          unverifiable.attempts.at(-2).releaseEvidence.acpSessionId,
          unverifiable.attempts.at(-1).releaseEvidence.acpSessionId,
        );
        stage = "B3 live cancellation";
        const hold = async () => {
          const job = await runAcp({ title: "B3_HOLD" });
          const a = await until(async () => {
            const rows = await query(
              "select id,fence from node_attempts where task_id=$1 and state='running'",
              [job.taskId],
            );
            if (!rows.length) return;
            const { id, fence } = rows[0];
            const dir = taskDirectory(join(stateDirectory, "tasks"), id, fence);
            try {
              await readFile(join(dir, "fixture-running"));
            } catch (e) {
              if (e.code === "ENOENT") return;
              throw e;
            }
            return rows[0];
          }, "fixture process start");
          return {
            job,
            a,
            pgid: (await adapter.readLedger({ runId: a.id, fence: a.fence }))
              .sessionPgid,
          };
        };
        const live = await hold();
        delayCancel = true;
        await act("attempt.cancel", {
          taskId: live.job.taskId,
          attemptId: live.a.id,
        });
        await until(() => heldCancel, "cancel frame");
        process.kill(-live.pgid, 0);
        assert.deepEqual(
          (
            await query(
              "select state,released_at from node_attempts where id=$1",
              [live.a.id],
            )
          )[0],
          { state: "stopping", released_at: null },
        );
        await act(
          "task.delivery.resume",
          { taskId: live.job.taskId },
          fail(409, "ACTIVE_ATTEMPT_UNRECONCILED"),
        );
        await ask(
          "task.delivery.switch_backend",
          {
            ...switching,
            taskId: live.job.taskId,
            instanceId: live.job.instanceId,
          },
          fail(409, "ACTIVE_ATTEMPT_UNRECONCILED"),
        );
        delayCancel = false;
        heldCancel();
        await until(
          async () =>
            (
              await query("select released_at from node_attempts where id=$1", [
                live.a.id,
              ])
            )[0].released_at,
          "cancel proof",
        );
        assert.throws(() => process.kill(-live.pgid, 0), { code: "ESRCH" });
        const closedCancel = await report(live.job.taskId);
        assert.ok(closedCancel.workflow.closedAt);
        assert.equal(closedCancel.acceptance.canResume, false);
        await act(
          "task.delivery.resume",
          { taskId: live.job.taskId },
          fail(409, "INSTANCE_CLOSED"),
        );
        stage = "B3 delivered START followed by a rolled-back commit";
        // Fault injection is confined to the disposable verification database.
        await query(`create function fixture_rollback_start() returns trigger language plpgsql as $$ begin
          raise exception 'Fixture rolled back START'; end $$;
          create constraint trigger fixture_rollback_start after update on node_attempts
          deferrable initially deferred for each row
          when (old.execution_ref is null and new.execution_ref is not null)
          execute function fixture_rollback_start()`);
        const uncertain = await runAcp({ title: "B3_HOLD" });
        await query("drop trigger fixture_rollback_start on node_attempts");
        const rolledBack = await until(
          () => starts.find((s) => s.taskId === uncertain.taskId), "START sent before rollback",
        );
        const uncertainId = rolledBack.attemptId;
        const firstEpoch = await until(() => terminalEpochs.get(uncertainId), "cancelled local job");
        assert.ok(await adapter.isProcessTreeExited({ runId: uncertainId, fence: rolledBack.fence }));
        ws.terminate();
        await until(() => ready && terminalEpochs.get(uncertainId) > firstEpoch, "unconfirmed terminal replay");
        const replayEpoch = epoch;
        const [pending] = await query(
          "select state,execution_ref,released_at from node_attempts where id=$1", [uncertainId],
        );
        assert.deepEqual(pending, { state: "reconcile_required", execution_ref: null, released_at: null });
        assert.equal(acknowledged.has(uncertainId), false);
        assert.equal((await report(uncertain.taskId)).task.disposition, "blocked");
        await act("attempt.reconcile_release", {
          taskId: uncertain.taskId, attemptId: uncertainId, reason: "已核实测试执行进程退出",
        });
        stage = "B3 offline lock and switch";
        const lost = await hold();
        assert.equal(epoch, replayEpoch, "replay must not disconnect the next job");
        assert.equal(acknowledged.has(uncertainId), false);
        await until(
          async () =>
            (
              await query(
                "select seq from workflow_events where event_key=$1",
                [`attempt.session_observed:${lost.a.id}:${lost.a.fence}`],
              )
            ).length,
          "first session observation before disconnect",
        );
        await client.stop();
        await until(
          async () =>
            (
              await query("select state from node_attempts where id=$1", [
                lost.a.id,
              ])
            )[0].state === "reconcile_required",
          "disconnect reconciliation",
        );
        assert.equal(
          (
            await query("select released_at from node_attempts where id=$1", [
              lost.a.id,
            ])
          )[0].released_at,
          null,
        );
        assert.throws(() => process.kill(-lost.pgid, 0), { code: "ESRCH" });
        await act("attempt.reconcile_release", {
          taskId: lost.job.taskId,
          attemptId: lost.a.id,
          reason: "在节点核实进程组已退出",
        });
        const reconciled = (await report(lost.job.taskId)).attempts[0];
        const observed = (
          await query(
            "select payload from workflow_events where event_key=$1",
            [`attempt.session_observed:${lost.a.id}:${lost.a.fence}`],
          )
        )[0];
        assert.ok(observed?.payload.acpSessionId);
        assert.equal(
          reconciled.releaseEvidence.acpSessionId,
          observed.payload.acpSessionId,
        );
        assert.ok(reconciled.releaseEvidence.humanReconciliation.releasedAt);
        const broken = await runAcp({
          roleBackendOverrides: { produce_prd: fastProfile },
        });
        assert.equal(
          (await report(broken.taskId)).task.dispositionReason,
          "RUNNER_OFFLINE",
        );
        assert.equal(calls.produce, before);
        assert.equal(calls.review, reviewBefore);
        await confirm(
          (
            await ask("task.delivery.switch_backend", {
              ...switching,
              taskId: broken.taskId,
              instanceId: broken.instanceId,
            })
          ).actionId,
        );
        const back = await waitReport(broken.taskId, waiting);
        assert.ok(
          back.provenance.contextManifest.permittedRevisionIds.includes(
            next.revisionId,
          ),
        );
        assert.ok(
          !back.provenance.contextManifest.permittedRevisionIds.includes(
            optional.revisionId,
          ),
        );
        stage = "B3 quota";
        quota = true;
        await connect();
        const pausedAcp = await runAcp();
        assert.equal(
          (await report(pausedAcp.taskId)).task.dispositionReason,
          "QUOTA_PAUSED",
        );
        stage = "B3 expired direct controller";
        const abandoned = await runAcp();
        const orphan = randomUUID();
        await query(
          `insert into node_attempts(id,workspace_id,project_id,task_id,instance_id,node_key,role_revision_id,backend_profile_id,attempt_no,fence,state,actual_backend_snapshot,billing_owner,granted_capabilities,data_boundary,initiated_by,lease_expires_at) values($1,$2,$3,$4,$5,'produce_prd',$6,$7,1,1,'running','{"kind":"direct_llm_api"}','{}',array['doc_read'],'org_approved_cloud',$8,now()-interval '1 minute')`,
          [
            orphan,
            w,
            project,
            abandoned.taskId,
            abandoned.instanceId,
            pm.roleRevisionId,
            direct,
            owner.user.id,
          ],
        );
        const { sweepDirectAttempts } =
          await import("../apps/api/src/enoia/v2-backend-registry.ts");
        await sweepDirectAttempts();
        assert.deepEqual(
          (
            await query(
              "select state,released_at from node_attempts where id=$1",
              [orphan],
            )
          )[0],
          { state: "reconcile_required", released_at: null },
        );
        stage = "B3 dispatch preflight on an empty manifest";
        await cmd("library.document.archive", {
          documentId: standard.documentId,
          reason: "verify empty manifest",
        });
        await cmd("library.document.archive", {
          documentId: spec.documentId,
          reason: "verify empty manifest",
        });
        await cmd(
          "project.role_binding.set",
          {
            roleId: pm.roleId,
            roleRevisionId: pm.roleRevisionId,
            backendProfileId: direct,
            narrowedCapabilities: pmCaps,
          },
          { projectId: project },
        );
        await setMemberRole("admin");
        // The trigger runs at the allocation commit, after compilation and before preflight.
        await query(`create function fixture_revoke_after_compile() returns trigger language plpgsql as $$ begin
          update workspace_member set role='project_reader' where workspace_id=new.workspace_id and user_id=(select initiated_by from node_attempts where id=new.attempt_id);
          return null; end $$;
          create constraint trigger fixture_revoke_after_compile after insert on context_manifests deferrable initially deferred for each row execute function fixture_revoke_after_compile()`);
        const emptyPlan = await ask("task.delivery.start", plan, other);
        const emptyTask = (await confirm(emptyPlan.actionId, other)).receipt
          .resultRef.taskId;
        const deniedEmpty = await report(emptyTask);
        assert.equal(deniedEmpty.task.dispositionReason, "FORBIDDEN");
        assert.ok(deniedEmpty.attempts[0].releasedAt);
        assert.deepEqual(deniedEmpty.attempts[0].releaseEvidence, {
          kind: "preflight_failed",
          errorCode: "FORBIDDEN",
        });
        const [emptyManifest] = await query(
          "select permitted_revision_ids, (select count(*)::int from context_reads r where r.manifest_id=m.id) as reads from context_manifests m where attempt_id=$1",
          [deniedEmpty.attempts[0].id],
        );
        assert.deepEqual(emptyManifest, {
          permitted_revision_ids: [],
          reads: 0,
        });
        console.log(
          `PASS B3 real Codeg private .task production, independent review, rework, immutable acceptance, upload checks, cancel ESRCH, offline reconcile, switch and quota (${checked} HTTP responses)`,
        );
      } catch (e) {
        console.error(
          "B3 assertion",
          e.name,
          e instanceof assert.AssertionError
            ? e.message.split("\n")[0]
            : e.code,
        );
        throw e;
      } finally {
        legacy?.close();
        await client?.stop();
        for (const name of await readdir(join(stateDirectory, "tasks")).catch(
          (e) => {
            if (e.code === "ENOENT") return [];
            throw e;
          },
        ))
          await chmod(join(stateDirectory, "tasks", name, "inputs"), 0o700);
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    } finally {
      modelServer.closeAllConnections();
      await new Promise((resolve) => modelServer.close(resolve));
    }
  } finally {
    const failures = [];
    for (const cleanup of [
      () => app?.stopEnoia(),
      () => shutdownWs?.(),
      () => apiPool?.end(),
      () => process.chdir(root),
      () => rm(scratch, { recursive: true, force: true }),
    ]) {
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
        console.error("Verification teardown", error.code, error.name);
      }
    }
    if (failures.length)
      throw new AggregateError(failures, "Phase B teardown failed");
  }
}
try {
  await withVerificationDatabase(verify);
} catch (error) {
  const detail =
    error instanceof assert.AssertionError
      ? error.message.split("\n")[0]
      : [error.name, error.code, error.constraint].filter(Boolean).join(" ");
  console.error(`FAIL ${stage}: ${detail}`);
  process.exitCode = 1;
} finally {
  if (databaseName && /^enoia_v6_[a-f0-9]{16}$/.test(databaseName)) {
    const leftover = execFileSync(
      "docker",
      [
        "exec",
        "-i",
        "enoia-dev-postgres",
        "psql",
        "-X",
        "-w",
        "-At",
        "-U",
        "enoia",
        "-d",
        "postgres",
      ],
      {
        input: `select (select count(*) from pg_database where datname='${databaseName}'),(select count(*) from pg_roles where rolname='${databaseName}');`,
        encoding: "utf8",
      },
    ).trim();
    assert.equal(leftover, "0|0");
    console.log("PASS isolated database and role cleanup 0|0");
  }
}
