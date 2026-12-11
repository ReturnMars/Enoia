import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { withVerificationDatabase } from "./isolated-verification-db.mjs";

const root = process.cwd();
const requireApi = createRequire(new URL("../apps/api/package.json", import.meta.url));
requireApi("tsx/cjs");
requireApi("tsx/esm/api").register();
let checked = 0,
  stage = "graph tests",
  databaseName;
async function verify(url, pool) {
  const scratch = await mkdtemp(join(tmpdir(), "enoia-phase-a-"));
  const origin = "http://localhost:1337";
  process.chdir(scratch);
  Object.assign(process.env, {
    NODE_ENV: "test",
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
    apiPool = (await import("../apps/api/src/database/index.ts")).getDatabasePool();
    const realtime = await import("../apps/api/src/ws/index.ts");
    await realtime.initializeWebSocketAdapter();
    shutdownWs = realtime.shutdownWebSocketAdapter;
    app = createApp();
    let cookie;
    async function http(path, { body, method, status = 200, headers = {}, credential, code } = {}) {
      const response = await app.app.request(origin + path, {
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          origin,
          ...(credential ? { authorization: `Bearer ${credential}` } : cookie ? { cookie } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const pathname = new URL(path, origin).pathname;
      if (pathname.startsWith("/api/enoia/v2/"))
        assert.equal(response.headers.get("Cache-Control"), "no-store", pathname);
      const text = await response.text();
      const data = response.headers.get("content-type")?.includes("text/event-stream")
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
        body: { name, email: `${name}@example.invalid`, password: randomBytes(32).toString("hex") },
      });
    const [owner, member, outsider] = await Promise.all(["owner", "member", "outsider"].map(signup));
    cookie = owner.cookie;
    const workspace = await http("/api/auth/organization/create", {
        body: { name: "Phase A", slug: "phase-a" },
      }),
      w = workspace.id;
    const foreign = await http("/api/auth/organization/create", {
      credential: outsider.token,
      body: { name: "Foreign", slug: "foreign" },
    });
    await query(
      "insert into workspace_member(id,user_id,workspace_id,role,joined_at) values($1,$2,$3,'member',now())",
      [randomUUID(), member.user.id, w],
    );
    const project = (slug, ws = w, credential) =>
      http("/api/project", { credential, body: { workspaceId: ws, name: slug, slug, icon: "folder" } });
    const clean = await project("clean"),
      managed = await project("managed"),
      legacy = await project("legacy"),
      foreignProject = await project("foreign", foreign.id, outsider.token);
    const taskBody = { title: "Fixture", description: "Phase A", status: "to-do", priority: "medium" };
    const createTask = (p) => http(`/api/task/${p.id}`, { body: taskBody });
    const [a, b, c, free] = await Promise.all([managed, managed, managed, legacy].map(createTask));
    const moving = await createTask(legacy),
      peer = await createTask(legacy);
    async function waitForLock(holder, waiters = 1) {
      const deadline = Date.now() + 4000;
      while (
        !(
          await holder.query(
            "select count(*) >= $1 as blocked from pg_stat_activity where datname=current_database() and pg_backend_pid()=any(pg_blocking_pids(pid))", [waiters],
          )
        ).rows[0].blocked
      ) {
        if (Date.now() >= deadline) throw Error("Writer did not reach the expected lock");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
    const holder = await pool.connect();
    try {
      await holder.query("begin");
      await holder.query("select id from task where id=$1 for update", [moving.id]);
      const relationRequest = http("/api/task-relation", {
        body: { sourceTaskId: moving.id, targetTaskId: peer.id, relationType: "blocks" },
        status: 409,
        code: "TASK_MOVED",
      });
      await waitForLock(holder);
      await holder.query("update task set project_id=$2, column_id=null, number=999 where id=$1", [
        moving.id,
        managed.id,
      ]);
      await holder.query("commit");
      await relationRequest;
    } finally {
      try {
        await holder.query("rollback");
      } finally {
        holder.release();
      }
    }
    // Hold the first resource, wait for the writer, then prove the second is still available.
    const { default: database } = await import("../apps/api/src/database/index.ts");
    const { acceptanceScope } = await import("../apps/api/src/enoia/acceptance-service.ts");
    const parentEdge = await http("/api/task-relation", {
      body: { sourceTaskId: peer.id, targetTaskId: free.id, relationType: "subtask" },
    });
    for (const scope of ["duplicate", "acceptance"]) {
      const blocker = await pool.connect();
      let completion;
      try {
        await blocker.query("begin");
        if (scope === "duplicate") {
          await blocker.query("select id from project where id=$1 for no key update", [legacy.id]);
          completion = http(`/api/task/duplicate/${free.id}`, { body: { title: "Lock order" } });
          await waitForLock(blocker);
          await blocker.query("select id from task where id=$1 for update nowait", [peer.id]);
        } else {
          await blocker.query("select id from workspace where id=$1 for update", [w]);
          completion = database.transaction((tx) =>
            acceptanceScope(tx, { workspaceId: w, taskId: free.id, userId: owner.user.id }, true),
          );
          await waitForLock(blocker);
          await blocker.query("select id from project where id=$1 for update nowait", [legacy.id]);
        }
      } finally {
        try {
          await blocker.query("rollback");
        } finally {
          blocker.release();
          await completion;
        }
      }
    }
    await http(`/api/task-relation/${parentEdge.id}`, { method: "DELETE" });
    const edge = { sourceTaskId: a.id, targetTaskId: b.id, relationType: "blocks" };
    const relation = await http("/api/task-relation", { body: edge });
    const v2 = "/api/enoia/v2",
      old = `/api/enoia/v1/workspaces/${w}`;
    const cmd = (id, p, payload = {}, options = {}) =>
      http(`${v2}/commands/${id}`, {
        body: {
          workspaceId: options.ws ?? w,
          projectId: p?.id,
          idempotencyKey: options.key ?? randomUUID(),
          payload,
        },
        ...options,
      });
    const cut = (name, p, payload, opts) => cmd(`delivery.project.${name}`, p, payload, opts);
    stage = "unresolved delivery cascade and moved task";
    const sourceProject = await project("delivery-source"), destinationProject = await project("delivery-destination");
    const movable = await createTask(sourceProject), moveRun = randomUUID();
    await query(`insert into ticket_runs(run_id,workspace_id,project_id,task_id,initiated_by,role,status,snapshot,fence,released_at)
      values($1,$2,$3,$4,$5,'developer','succeeded','{}',1,now())`, [moveRun,w,sourceProject.id,movable.id,owner.user.id]);
    const movedUrl = "https://github.com/test/moved/pull/7";
    await query(`insert into run_deliveries(delivery_id,run_id,fence,workspace_id,project_id,task_id,repo_owner,repo_name,base_branch,head_branch,base_commit,head_commit)
      values($1,$2,1,$3,$4,$5,'test','moved','main','enoia/moved','base','head')`, [randomUUID(),moveRun,w,sourceProject.id,movable.id]);
    const assertRemovalBlocked = async (task, destination, code) => {
      for (const [method, path, body] of [
        ["DELETE", `/api/task/${task.id}`],
        ["PATCH", "/api/task/bulk", { taskIds: [task.id], operation: "delete" }],
        ["DELETE", `/api/project/${sourceProject.id}`],
        ["PUT", `/api/task/move/${task.id}`, { destinationProjectId: destination.id }],
      ]) await http(path, { method, body, status: 409, code });
    };
    for (const status of ["pending", "failed"]) {
      await query("update run_deliveries set status=$1,push_attempted_at=now() where run_id=$2", [status,moveRun]);
      await assertRemovalBlocked(movable, destinationProject, "ACTIVE_DELIVERY_EXISTS");
    }
    await query("update run_deliveries set status='pr_created',push_attempted_at=null,pr_number=7,pr_url=$2 where run_id=$1", [moveRun,movedUrl]);
    await query("update ticket_runs set reported_last_seq=1 where run_id=$1", [moveRun]);
    await assertRemovalBlocked(movable, destinationProject);
    await query("update ticket_runs set last_acked_seq=1 where run_id=$1", [moveRun]);
    await query("insert into external_link(id,task_id,resource_type,external_id,url,title) values('moved-pr',$1,'pull_request','7',$2,'original')",[movable.id,movedUrl]);
    const webhook = await import("../apps/api/src/enoia/github-delivery-webhook.ts");
    // Both deliveries match. Hold the later project and delete it after the webhook
    // has read its snapshot. The earlier task must still be available to lock.
    const lateId = `zz-${randomUUID()}`, lateTask = randomUUID();
    await query("insert into project(id,workspace_id,name,slug) values($1,$2,'Late','late-lock')", [lateId,w]);
    await query("insert into task(id,project_id,title,number) values($1,$2,'Late',1)", [lateTask,lateId]);
    await query("insert into external_link(id,task_id,resource_type,external_id,url) values('late-link',$1,'issue','1','https://example.invalid/1')", [lateTask]);
    await query(`insert into ticket_runs(run_id,workspace_id,project_id,task_id,initiated_by,role,status,snapshot,fence,released_at)
      values('late-run',$1,$2,$3,$4,'developer','succeeded','{}',1,now())`, [w,lateId,lateTask,owner.user.id]);
    await query(`insert into run_deliveries(delivery_id,run_id,fence,workspace_id,project_id,task_id,repo_owner,repo_name,base_branch,head_branch,base_commit,head_commit,pr_number)
      values('late-delivery','late-run',1,$1,$2,$3,'test','moved','main','enoia/moved','base','head',7)`, [w,lateId,lateTask]);
    const { deleteOrphanedAssets } = await import("../apps/api/src/storage/cleanup-assets.ts");
    const { updateExternalLink } = await import("../apps/api/src/plugins/github/services/link-manager.ts");
    const deleting = await pool.connect();
    let cleanup, callback, linkUpdate;
    try {
      await deleting.query("begin");
      await deleting.query("delete from project where id=$1", [lateId]);
      callback = webhook.syncDeliveredPr({owner:{login:"test"},name:"moved"}, {head:{ref:"enoia/moved"},number:7,html_url:movedUrl,title:"changed",state:"closed",merged:true});
      await waitForLock(deleting);
      await deleting.query("select id from task where id=$1 for update nowait", [movable.id]);
      cleanup = deleteOrphanedAssets("/api/asset/removed", "", { taskId: lateTask });
      linkUpdate = updateExternalLink("late-link", { title: "obsolete" });
      await waitForLock(deleting, 3);
      await deleting.query("commit");
    } finally {
      await deleting.query("rollback");
      deleting.release();
      await Promise.all([cleanup, callback, linkUpdate]);
    }
    assert.equal(await linkUpdate, false);
    console.log("PASS webhook locks all projects before tasks and callbacks tolerate project deletion");
    await http(`/api/task/move/${movable.id}`,{method:"PUT",body:{destinationProjectId:destinationProject.id}});
    await query("insert into run_events(run_id,seq,fence,kind,payload,payload_hash) values($1,1,1,'log','{}',$2)", [moveRun, "a".repeat(64)]);
    const deleteDestination = () => http(`/api/project/${destinationProject.id}`, { method: "DELETE", status: 409 });
    const reporting = await pool.connect();
    let deletion;
    try {
      await reporting.query("begin");
      await reporting.query("select id from task where id=$1 for update", [movable.id]);
      deletion = deleteDestination();
      await waitForLock(reporting);
      await reporting.query("update ticket_runs set reported_last_seq=2 where run_id=$1", [moveRun]);
      await reporting.query("commit");
    } finally {
      await reporting.query("rollback");
      reporting.release();
      await deletion;
    }
    await deleteDestination();
    assert.deepEqual(await query(`select r.project_id,e.seq from ticket_runs r join run_events e using(run_id)
      where r.run_id=$1 and r.reported_last_seq > r.last_acked_seq`, [moveRun]), [{ project_id: sourceProject.id, seq: 1 }]);
    await query("insert into run_events(run_id,seq,fence,kind,payload,payload_hash) values($1,2,1,'log','{}',$2)", [moveRun, "b".repeat(64)]);
    await query("update ticket_runs set last_acked_seq=2 where run_id=$1", [moveRun]);
    await cut("begin_drain",destinationProject);
    await cut("switch_v2",destinationProject,{acknowledgePhaseALegacyTasks:true});
    const movedLinks = () => query("select id,xmin::text as version,title,metadata from external_link where task_id=$1 order by id",[movable.id]);
    const linksBefore = await movedLinks();
    assert.equal(linksBefore.length,1);
    await http(`${old}/runs/${moveRun}/retry-delivery`,{method:"POST",status:409,code:"TASK_MOVED"});
    await webhook.syncDeliveredPr({owner:{login:"test"},name:"moved"},{head:{ref:"enoia/moved"},number:7,html_url:movedUrl,title:"changed",state:"closed",merged:true});
    assert.deepEqual(await movedLinks(),linksBefore);
    const integrationTask = await createTask(sourceProject), integrationId = randomUUID();
    await query("insert into integration(id,project_id,type,config) values($1,$2,'github','{}')",[integrationId,sourceProject.id]);
    await query("insert into external_link(id,task_id,integration_id,resource_type,external_id,url,metadata) values('authorized-link',$1,$2,'issue','3','https://example.invalid/3',$3)",
      [integrationTask.id,integrationId,JSON.stringify({syncPendingWrite:true})]);
    const { deleteProjectIntegration } = await import("../apps/api/src/integration-sync/delete-project-integration.ts");
    await assert.rejects(deleteProjectIntegration(sourceProject.id,"github",foreign.id),{status:404,code:"NOT_FOUND"});
    assert.deepEqual(await query("select i.id from integration i join external_link l on l.integration_id=i.id where l.id='authorized-link'"),[{id:integrationId}]);
    await assertRemovalBlocked(integrationTask, legacy, "ACTIVE_SYNC_WRITE_EXISTS");
    await http(`/api/github-integration/project/${sourceProject.id}`, { method: "DELETE", status: 409, code: "ACTIVE_SYNC_WRITE_EXISTS" });
    await http(`/api/external-link/task/${integrationTask.id}/authorized-link`, { method: "DELETE", status: 409, code: "ACTIVE_SYNC_WRITE_EXISTS" });
    await cut("begin_drain",sourceProject);
    assert.equal((await cut("inspect",sourceProject)).blockers.pendingSyncWrites,1);
    await cut("switch_v2",sourceProject,{acknowledgePhaseALegacyTasks:true},{status:409,code:"RECONCILE_REQUIRED"});
    await cut("abort_drain",sourceProject);
    await updateExternalLink("authorized-link", { metadata: { syncPendingWrite: false } });
    await cut("begin_drain", sourceProject);
    const isolatedBlocker = await cut("inspect", sourceProject);
    assert.deepEqual(Object.entries(isolatedBlocker.blockers).filter(([, count]) => count > 0), [["activeIntegrations", 1]]);
    await cut("switch_v2",sourceProject,{acknowledgePhaseALegacyTasks:true},{status:409,code:"RECONCILE_REQUIRED"});
    await cut("abort_drain", sourceProject);
    await http(`/api/github-integration/project/${sourceProject.id}`, { method: "DELETE" });
    await query("insert into external_link(id,task_id,resource_type,external_id,url) values('sync-history',$1,'issue','4','https://example.invalid/4')", [integrationTask.id]);
    const updateLink = params => updateExternalLink("sync-history", params);
    await updateLink({ metadata: { syncPendingWrite: false, outbound: { pending: { existing: true } } } });
    const intent = { field: "title", value: "registered", intentId: randomUUID() };
    await updateLink({ outbound: { ...intent, pending: true } });
    await cut("begin_drain", sourceProject);
    const blockedSwitch = () => cut("switch_v2", sourceProject, { acknowledgePhaseALegacyTasks: true }, { status: 409, code: "RECONCILE_REQUIRED" });
    await blockedSwitch();
    await assert.rejects(updateLink({ metadata: { outbound: { pending: { fresh: true } } } }), { code: "PROJECT_WRITER_DRAINING" });
    await assert.rejects(updateLink({ outbound: { ...intent, intentId: randomUUID(), pending: true } }), { code: "PROJECT_WRITER_DRAINING" });
    await assert.rejects(updateLink({ outbound: { ...intent, intentId: randomUUID(), pending: false } }), { code: "PROJECT_WRITER_DRAINING" });
    await updateLink({ outbound: { ...intent, pending: false } });
    await blockedSwitch(); // Only the pending map remains.
    await updateLink({ metadata: { outbound: { pending: {} } } });
    assert.equal((await cut("inspect", sourceProject)).blockers.pendingSyncWrites, 0);
    await cut("abort_drain", sourceProject);
    await updateLink({ outbound: { ...intent, intentId: "second", pending: true } });
    await cut("begin_drain", sourceProject);
    await blockedSwitch(); // Only the production lastSync intent remains.
    await updateLink({ outbound: { ...intent, intentId: "second", pending: false } });
    await cut("switch_v2", sourceProject, { acknowledgePhaseALegacyTasks: true });
    await assert.rejects(updateLink({ outbound: { ...intent, pending: false } }), { code: "PROJECT_MANAGED_BY_V2" });
    console.log("PASS trailing run events and both external sync registrations survive removal and cutover until settlement");
    stage = "new project and RBAC";
    assert.equal((await cut("inspect", clean)).writerEpoch, 0);
    const rollback = await project("rollback");
    await cut("enable_v2", rollback);
    assert.equal((await cut("abort_drain", rollback)).result.writerMode, "legacy");
    const inspector = await pool.connect();
    try {
      await inspector.query("begin");
      await inspector.query("select id from project where id=$1 for no key update", [clean.id]);
      assert.equal((await cut("inspect", clean, {}, { credential: member.token })).writerMode, "legacy");
    } finally {
      try {
        await inspector.query("rollback");
      } finally {
        inspector.release();
      }
    }
    const explicit = (
      await query('select id from "column" where project_id=$1 order by position limit 1', [clean.id])
    )[0].id;
    await cut(
      "enable_v2",
      clean,
      { columns: { ready: explicit, done: explicit } },
      { status: 400, code: "DUPLICATE_STAGE_COLUMN" },
    );
    const enabled = await cut("enable_v2", clean, { expectedEpoch: 0, columns: { backlog: explicit } });
    assert.equal(enabled.result.backlogColumnId, explicit);
    assert.equal(enabled.result.writerEpoch, 1);
    const fields = [
      "backlogColumnId",
      "readyColumnId",
      "inProgressColumnId",
      "inReviewColumnId",
      "waitingAcceptanceColumnId",
      "doneColumnId",
    ];
    assert.equal(new Set(fields.map((k) => enabled.result[k]).filter(Boolean)).size, 6);
    assert.deepEqual(
      await query("select project_id from project_enoia_bindings where project_id=$1", [clean.id]),
      [],
    );
    await cut("inspect", managed, {}, { credential: outsider.token, status: 403, code: "FORBIDDEN" });
    await cut("inspect", foreignProject, {}, { status: 404, code: "NOT_FOUND" });
    await cut("inspect", managed, {}, { ws: randomUUID(), status: 404, code: "NOT_FOUND" });
    await cut("enable_v2", managed, {}, { status: 409, code: "RECONCILE_REQUIRED" });
    await query("update project set archived_at=now() where id=$1", [managed.id]);
    await cut("inspect", managed, {}, { status: 403, code: "PROJECT_ARCHIVED" });
    await query("update project set archived_at=null where id=$1", [managed.id]);
    await query("update workspace set archived_at=now() where id=$1", [w]);
    await cut("inspect", managed, {}, { status: 403, code: "WORKSPACE_ARCHIVED" });
    await query("update workspace set archived_at=null where id=$1", [w]);
    const graph = {
      schemaVersion: 2,
      key: "test",
      inputs: [],
      outputs: [
        {
          key: "out",
          artifactKind: "prd",
          schemaId: "prd",
          schemaVersion: 1,
          cardinality: "one",
          required: true,
        },
      ],
      nodes: [],
      edges: [],
    };
    graph.nodes = [
      {
        key: "author",
        kind: "produce",
        owner: { roleRevisionId: "r1" },
        inputs: [],
        outputs: graph.outputs,
        requiredCapabilities: ["doc_read"],
        entryGates: [],
        exitGates: [],
        timeoutSec: 60,
        maxReworkRounds: 1,
      },
    ];
    graph.edges = [
      { key: "finish", from: { node: "author", port: "out" }, to: { node: "$workflow", port: "out" } },
    ];
    assert.equal((await cmd("workflow.graph.validate", null, { graph })).ok, false);
    const preview = await cmd("workflow.graph.validate", null, { graph, mode: "structural_preview" });
    assert.ok(preview.ok);
    assert.equal(preview.validationMode, "structural_only");
    assert.equal(preview.publishable, false);
    await cmd(
      "workflow.graph.validate",
      null,
      { graph, roleRevisionIds: [] },
      { status: 400, code: "INVALID_PAYLOAD" },
    );
    await query(
      "insert into roles(id,workspace_id,key,display_name,hard_capability_ceiling) values('graph-role',$1,'author','Author',array['doc_read'])",
      [w],
    );
    await query(
      "insert into role_revisions(id,workspace_id,role_id,version,responsibilities,instructions_content,content_sha256) values('r1',$1,'graph-role',1,'Write','Write',$2)",
      [w, "0".repeat(64)],
    );
    assert.ok(
      (
        await cmd(
          "workflow.graph.validate",
          null,
          { graph },
          { headers: { "content-type": "APPLICATION/JSON" } },
        )
      ).ok,
    );
    const excessive = structuredClone(graph);
    excessive.nodes[0].requiredCapabilities = ["repo_read"];
    assert.equal((await cmd("workflow.graph.validate", null, { graph: excessive })).ok, false);
    assert.equal(
      (await cmd("workflow.graph.validate", null, { graph }, { ws: foreign.id, credential: outsider.token }))
        .ok,
      false,
    );
    for (const kind of ["binding", "artifact", "pending"]) {
      const target = await project(`rollback-${kind}`);
      await cut("enable_v2", target);
      if (kind === "binding") {
        await query(
          "insert into backend_profiles(id,workspace_id,profile_key,version,kind,display_name,model,capabilities,data_boundary,billing_kind,managed_pool_key) values('profile',$1,'profile',1,'acp_runtime','Profile','fixture',array['doc_read'],'local_only','workspace','pool')",
          [w],
        );
        await query(
          "insert into project_role_bindings(id,workspace_id,project_id,role_id,role_revision_id,backend_profile_id,version,narrowed_capabilities) values('rollback-binding',$1,$2,'graph-role','r1','profile',1,array['doc_read'])",
          [w, target.id],
        );
      } else if (kind === "artifact") {
        await query(
          "insert into artifacts(id,workspace_id,project_id,key,kind) values('rollback-artifact',$1,$2,'draft','prd')",
          [w, target.id],
        );
      } else {
        await query(
          "insert into pending_actions(id,workspace_id,project_id,command,policy_tier,policy_version,request_principal_key,idempotency_key,canonical_payload,payload_hash,target_fingerprint,status,expires_at) values('rollback-pending',$1,$2,'dependency.contract.create','ask',1,'fixture','active','{}',$3,'fixture','pending',$4)",
          [w, target.id, "1".repeat(64), new Date(Date.now() + 600000)],
        );
        assert.equal((await cut("inspect", target)).blockers.pendingV2Actions, 1);
      }
      await cut("abort_drain", target, {}, { status: 409, code: "V2_WRITES_ALREADY_EXIST" });
    }
    await query("update roles set revoked_at=now() where id='graph-role'");
    assert.equal((await cmd("workflow.graph.validate", null, { graph })).ok, false);
    await cmd(
      "workflow.graph.validate",
      null,
      { graph: "x".repeat(256 * 1024) },
      { headers: { "content-length": "1" }, status: 413, code: "BODY_TOO_LARGE" },
    );
    const draft = await cmd("role.definition.draft", null, {
      key: "planner",
      responsibilities: "Draft PRDs",
      capabilities: ["doc_read"],
    });
    assert.equal(
      (await query("select kind from artifacts where id=$1", [draft.result.artifactId]))[0].kind,
      "role_definition_draft",
    );
    stage = "drain race and native/MCP write coverage";
    const chat = `${old}/chat`;
    const session = (
      await http(`${chat}/sessions`, {
        status: 201,
        body: { scope: { kind: "project", projectId: managed.id } },
      })
    ).session;
    const { chatProposalCreator } = await import("../apps/api/src/enoia/chat-proposals.ts");
    let seq = 0;
    async function proposeTask() {
      const messageId = randomUUID();
      await query(
        "insert into chat_messages(message_id,session_id,seq,role,content) values($1,$2,$3,'assistant','fixture')",
        [messageId, session.sessionId, ++seq],
      );
      return chatProposalCreator.createPending(
        {
          name: "propose_create_tasks",
          args: { projectId: managed.id, tasks: [{ tempId: "item", title: "Proposed fixture" }] },
        },
        {
          userId: owner.user.id,
          workspaceId: w,
          sessionId: session.sessionId,
          messageId,
          callId: randomUUID(),
        },
      );
    }
    const firstProposal = await proposeTask();
    const v1confirm = (p) => `${chat}/proposals/${p.proposalId}/confirm`;
    assert.equal((await http(v1confirm(firstProposal), { body: {} })).receipt.taskIds.length, 1);
    const waitingProposal = await proposeTask();
    const run = randomUUID();
    await query(
      "insert into ticket_runs(run_id,workspace_id,project_id,task_id,initiated_by,role,status,snapshot) values($1,$2,$3,$4,$5,'developer','interrupted',$6)",
      [
        run,
        w,
        managed.id,
        c.id,
        owner.user.id,
        {
          runId: run,
          taskId: c.id,
          projectId: managed.id,
          repoId: "fixture",
          role: "developer",
          timeoutSec: 60,
          baseCommit: "0".repeat(40),
          promptBundle: "fixture",
          allowedPathsHint: [],
        },
      ],
    );
    await assert.rejects(query("update ticket_runs set reported_last_seq=-1 where run_id=$1", [run]), {
      code: "23514",
      constraint: "ticket_runs_reported_last_seq_check",
    });
    const col = a.columnId,
      startTime = new Date().toISOString();
    const uploadBody = { filename: "draft.png", contentType: "image/png", size: 10, surface: "description" };
    const field = await http("/api/custom-field", {
      body: { projectId: managed.id, name: "Field", type: "text" },
      status: [200, 201],
    });
    const time = await http("/api/time-entry", { body: { taskId: a.id, startTime }, status: [200, 201] });
    const comment = await http(`/api/comment/${a.id}`, { body: { content: "Original" }, status: [200, 201] });
    const link = await http(`/api/external-link/task/${a.id}`, {
      body: { url: "https://example.invalid/item" },
      status: [200, 201],
    });
    const labelData = { name: "writer-test", color: "ffffff", workspaceId: w };
    const rootLabel = await http("/api/label", { body: labelData, status: [200, 201] });
    const label = await http("/api/label", { body: { ...labelData, taskId: a.id }, status: [200, 201] });
    const rule = await http(`/api/workflow-rule/${managed.id}`, {
      method: "PUT",
      body: { integrationType: "github", eventType: "pr_opened", columnId: col },
    });
    const destination = await http("/api/auth/organization/create", { body: { name: "Move", slug: "move" } });
    await http("/api/task-relation", {
      body: { sourceTaskId: free.id, targetTaskId: a.id, relationType: "blocks" },
    });
    const race = await Promise.all(
      [0, 1].map(() => cut("begin_drain", managed, { expectedEpoch: 0 }, { status: [200, 409] })),
    );
    assert.equal(race.filter((r) => r.result?.writerEpoch === 2).length, 1);
    assert.equal(race.filter((r) => r.code === "WRITER_EPOCH_CONFLICT").length, 1);
    await cut("switch_v2", managed, { expectedEpoch: 1 }, { status: 409, code: "WRITER_EPOCH_CONFLICT" });
    await cut("switch_v2", managed, { expectedEpoch: 2 }, { status: 409, code: "RECONCILE_REQUIRED" });
    assert.equal(
      (await query("select released_at from ticket_runs where run_id=$1", [run]))[0].released_at,
      null,
    );
    const node = randomUUID();
    await query(
      "insert into runtime_nodes(node_id,workspace_id,owner_user_id,name,visibility,deployment_kind,token_id,token_hash) values($1,$2,$3,'fixture','team','managed',$4,$5)",
      [node, w, owner.user.id, randomUUID(), "0".repeat(64)],
    );
    const mockBinding = {
      repoId: "fixture",
      readyColumnId: "r",
      inProgressColumnId: "w",
      inReviewColumnId: "v",
      doneColumnId: "d",
      blockedColumnId: "b",
    };
    await query(
      "insert into asset(id,workspace_id,project_id,task_id,object_key,filename,mime_type,size) values('legacyasset',$1,$2,$3,'legacy-object','file.png','image/png',10)",
      [w, legacy.id, free.id],
    );
    await query("update task set description='/api/asset/legacyasset' where id=$1", [free.id]);
    await deleteOrphanedAssets("/api/asset/legacyasset", "", { taskId: free.id });
    assert.equal((await query("select id from asset where id='legacyasset'")).length, 1);
    await query("update task set description='' where id=$1", [free.id]);
    await deleteOrphanedAssets("/api/asset/legacyasset", "", { taskId: free.id });
    assert.equal((await query("select id from asset where id='legacyasset'")).length, 0);
    assert.equal(
      (await query("select object_key from storage_cleanup where object_key='legacy-object'")).length,
      1,
    );
    const rules = { incoming: { mode: "all" }, outgoing: { mode: "all" } };
    const syncId = randomUUID(),
      tangledId = randomUUID();
    const seedIntegratedProject = async () => {
      await query(
        "insert into integration(id,project_id,type,config,is_active) values($1,$2,'github',$3,true),($4,$2,'tangled','{}',true)",
        [syncId, managed.id, JSON.stringify({ syncRules: rules }), tangledId],
      );
      await query(
        "insert into external_link(id,task_id,integration_id,resource_type,external_id,url) values('protected-branch',$1,$2,'branch','feature','https://example.invalid/branch')",
        [a.id, tangledId],
      );
    };
    await seedIntegratedProject();
    await query(
      "insert into asset(id,workspace_id,project_id,task_id,object_key,filename,mime_type,size) values('liveasset',$1,$2,$3,'phase-a-object','image.png','image/png',10)",
      [w, managed.id, a.id],
    );
    const nativeMatrix = async (code) => {
      await deleteOrphanedAssets("/api/asset/liveasset", "", { taskId: a.id });
      assert.equal((await query("select id from asset where id='liveasset'")).length, 1);
      assert.equal(
        (await query("select object_key from storage_cleanup where object_key='phase-a-object'")).length,
        0,
      );
      const { reconcileTangledBranch } = await import("../apps/api/src/plugins/tangled/reconcile-branch.ts");
      const { removeMissingTangledBranch } =
        await import("../apps/api/src/plugins/tangled/remove-missing-branch.ts");
      const conn = {
        id: tangledId,
        projectId: managed.id,
        config: "{}",
        parsed: { repositoryDid: "did:plc:fixture" },
      };
      assert.equal((await reconcileTangledBranch(conn, "refs/heads/feature")).code, "project_writer_changed");
      assert.equal(await removeMissingTangledBranch(conn, "feature", Date.now() + 1000), false);
      assert.equal((await query("select id from external_link where id='protected-branch'")).length, 1);
      const { getPlugin, registerPlugin } = await import("../apps/api/src/plugins/registry.ts");
      const { reconcileProjectSync } = await import("../apps/api/src/plugins/sync/reconcile.ts");
      if (!getPlugin("github")) registerPlugin({ type: "github", name: "Fixture" });
      const plugin = getPlugin("github"),
        original = plugin.onTaskCreated;
      let outbound = 0;
      plugin.onTaskCreated = async () => {
        outbound++;
      };
      try {
        await reconcileProjectSync(managed.id, syncId);
      } finally {
        plugin.onTaskCreated = original;
      }
      assert.equal(outbound, 0);

      for (const [method, path, body] of [
        ["DELETE", `/api/github-integration/project/${managed.id}`],
        [
          "PATCH",
          `/api/integration-sync/project/${managed.id}/github`,
          { rules, previewToken: "0".repeat(64) },
        ],
        ["PUT", `/api/task/image-upload/${a.id}`, uploadBody],
        ["DELETE", `/api/task/${free.id}`],
        ["PATCH", "/api/task/bulk", { taskIds: [free.id], operation: "delete" }],
        ["DELETE", `/api/project/${legacy.id}`],
        ["PUT", `/api/project/${managed.id}/move`, { workspaceId: destination.id }],
        ["POST", `/api/column/${managed.id}`, { name: "new" }],
        ["PUT", `/api/column/${col}`, { isFinal: true }],
        ["DELETE", `/api/column/${col}`],
        ["PUT", `/api/column/reorder/${managed.id}`, { columns: [{ id: col, position: 1 }] }],
        ["POST", "/api/activity/create", { type: "update", message: null, taskId: a.id }],
        ["POST", "/api/activity/comment", { comment: "new", taskId: a.id }],
        ["PUT", "/api/activity/comment", { activityId: comment.id, comment: "changed" }],
        ["DELETE", "/api/activity/comment", { activityId: comment.id }],
        ["PUT", `/api/label/${rootLabel.id}`, { name: "renamed", color: "ffffff" }],
        ["DELETE", `/api/label/${rootLabel.id}`],
        ["POST", "/api/label", { ...labelData, taskId: a.id }],
        ["PUT", `/api/label/${label.id}/task`, { taskId: free.id }],
        ["DELETE", `/api/label/${label.id}/task`],
        ["PUT", `/api/label/${label.id}`, { name: "renamed", color: "ffffff" }],
        ["DELETE", `/api/label/${label.id}`],
        ["POST", "/api/custom-field", { projectId: managed.id, name: "Denied", type: "text" }],
        ["PUT", `/api/custom-field/${field.id}`, { name: "Update" }],
        ["DELETE", `/api/custom-field/${field.id}`],
        ["PUT", `/api/custom-field/reorder/${managed.id}`, { fields: [{ id: field.id, position: 1 }] }],
        ["PUT", "/api/custom-field/value", { fieldId: field.id, taskId: a.id, value: "x" }],
        ["POST", `/api/external-link/task/${a.id}`, { url: "https://example.invalid/new" }],
        ["PATCH", `/api/external-link/task/${a.id}/${link.id}`, { title: "change" }],
        ["DELETE", `/api/external-link/task/${a.id}/${link.id}`],
        [
          "PUT",
          `/api/workflow-rule/${managed.id}`,
          { integrationType: "github", eventType: "pr_merged", columnId: col },
        ],
        ["DELETE", `/api/workflow-rule/${rule.id}`],
        ["POST", `/api/task/image-upload/${a.id}/finalize`, { ...uploadBody, key: "fixture" }],
        ["POST", `/api/task/draft-upload/${managed.id}`, uploadBody],
        ["POST", `/api/task/draft-upload/${managed.id}/finalize`, { ...uploadBody, key: "fixture" }],
        ["POST", "/api/time-entry", { startTime, taskId: a.id }],
        ["PUT", `/api/time-entry/${time.id}`, { startTime }],
        ["POST", `/api/task/${managed.id}`, taskBody],
        [
          "PUT",
          `/api/task/${a.id}`,
          {
            title: a.title,
            priority: a.priority,
            status: "to-do",
            position: a.position,
            projectId: managed.id,
          },
        ],
        ["PATCH", `/api/task/${a.id}`, { title: "updated" }],
        ["PUT", `/api/task/status/${a.id}`, { status: "to-do" }],
        [
          "POST",
          "/api/task/reorder",
          { projectId: managed.id, tasks: [{ id: a.id, status: "to-do", position: 0 }] },
        ],
        ["PATCH", "/api/task/bulk", { taskIds: [a.id], operation: "updatePriority", value: "high" }],
        ["POST", `/api/task/duplicate/${a.id}`, { title: "Copy" }],
        ["DELETE", `/api/task/${a.id}`],
        ["DELETE", `/api/project/${managed.id}`],
        ["POST", `/api/task/import/${managed.id}`, { tasks: [taskBody] }],
        ["PUT", `/api/task/move/${a.id}`, { destinationProjectId: legacy.id }],
        ["PUT", `/api/task/move/${free.id}`, { destinationProjectId: managed.id }],
        ["POST", "/api/task-relation", { ...edge, targetTaskId: c.id }],
        ["DELETE", `/api/task-relation/${relation.id}`],
        ["PUT", `${old}/projects/${managed.id}/binding`, mockBinding],
        ["PUT", `${old}/projects/${managed.id}/workflow`, { templateKey: "fast" }],
        ["POST", `${old}/runs/dispatch`, { taskId: a.id, nodeId: node, role: "developer" }],
      ])
        await http(path, { method, body, status: 409, code });
      for (const [name, args] of [
        ["create_task_comment", { taskId: a.id, content: "new" }],
        ["update_task_comment", { commentId: comment.id, content: "changed" }],
        ["delete_task_comment", { commentId: comment.id }],
        ["set_task_custom_field_value", { taskId: a.id, fieldId: field.id, value: "x" }],
        ["create_time_entry", { taskId: a.id, startTime }],
        ["create_task", { ...taskBody, projectId: managed.id }],
        ["move_task", { taskId: free.id, destinationProjectId: managed.id }],
        ["delete_task", { taskId: a.id }],
      ]) {
        const result = await http("/api/mcp", {
          credential: owner.token,
          headers: { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-03-26" },
          body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
        });
        assert.equal(result.result?.isError, true, name);
        assert.ok(JSON.stringify(result.result.content).includes(code), name);
      }
    };
    await nativeMatrix("PROJECT_WRITER_DRAINING");
    const { withIntegrationTask } =
      await import("../apps/api/src/plugins/github/services/integration-task-scope.ts");
    for (const [project, task, code] of [
      [clean, null, "PROJECT_MANAGED_BY_V2"],
      [managed, a, "PROJECT_WRITER_DRAINING"],
      [legacy, free, null],
    ]) {
      const id = project.id === managed.id ? syncId : randomUUID();
      if (id !== syncId)
        await query("insert into integration(id,project_id,type,config) values($1,$2,'github','{}')", [
          id,
          project.id,
        ]);
      const write = withIntegrationTask(task?.id ?? null, { id, projectId: project.id }, async () => true);
      if (code) await assert.rejects(write, { code });
      else assert.equal(await write, true);
    }
    const reported = randomUUID(),
      snapshot = {
        runId: reported,
        taskId: b.id,
        projectId: managed.id,
        repoId: "fixture",
        role: "developer",
        timeoutSec: 60,
        baseCommit: "0".repeat(40),
        promptBundle: "fixture",
        allowedPathsHint: [],
        fence: 1,
      };
    await query("update runtime_nodes set status='online',session_epoch=1 where node_id=$1", [node]);
    await query(
      "insert into ticket_runs(run_id,workspace_id,project_id,task_id,node_id,initiated_by,role,status,snapshot,fence) values($1,$2,$3,$4,$5,$6,'developer','running',$7,1)",
      [reported, w, managed.id, b.id, node, owner.user.id, snapshot],
    );
    const { PgRuntimeSchedulerStore } = await import("../apps/api/src/enoia/pg-store.ts");
    const store = new PgRuntimeSchedulerStore(),
      nodeSession = { nodeId: node, sessionEpoch: 1 };
    const terminal = {
      seq: 1,
      fence: 1,
      runId: reported,
      kind: "terminal",
      truncated: false,
      data: { outcome: "failed", processTreeExitedAt: new Date().toISOString() },
      createdAt: new Date(),
      payloadHash: "7".repeat(64),
    };
    assert.equal((await store.ingestEventTransaction(nodeSession, terminal)).ackedSeq, 1);
    assert.equal(
      (await query("select release_evidence from ticket_runs where run_id=$1", [reported]))[0]
        .release_evidence.source,
      "daemon_event",
    );
    await http(v1confirm(waitingProposal), { body: {}, status: 409, code: "PROJECT_WRITER_DRAINING" });
    await http(`${chat}/proposals/${waitingProposal.proposalId}/cancel`, { body: {} });
    await http(`${old}/runs/${run}/release`, {
      body: { reason: "Confirmed fixture process is isolated", confirmedIsolated: true },
    });
    assert.ok((await query("select released_at from ticket_runs where run_id=$1", [run]))[0].released_at);
    assert.equal((await cut("abort_drain", managed, { expectedEpoch: 2 })).result.writerEpoch, 3);
    for (const type of ["github", "tangled"]) await deleteProjectIntegration(managed.id, type, w);
    assert.equal((await cut("begin_drain", managed, { expectedEpoch: 3 })).result.writerEpoch, 4);
    const legacyProposal = randomUUID();
    await query(
      "insert into chat_proposals(proposal_id,workspace_id,created_by,payload,target_fingerprint,expires_at) values($1,$2,$3,$4,'{}',now()+interval '5 minutes')",
      [legacyProposal, w, owner.user.id, { projectId: managed.id }],
    );
    await cut("switch_v2", managed, {}, { status: 409, code: "RECONCILE_REQUIRED" });
    await query("update chat_proposals set status='cancelled' where proposal_id=$1", [legacyProposal]);
    const acknowledge = { expectedEpoch: 4, acknowledgePhaseALegacyTasks: true };
    const trailing = randomUUID(),
      snap = { ...snapshot, runId: trailing };
    await query(
      "insert into ticket_runs(run_id,workspace_id,project_id,task_id,node_id,initiated_by,role,status,snapshot,fence) values($1,$2,$3,$4,$5,$6,'developer','running',$7,1)",
      [trailing, w, managed.id, b.id, node, owner.user.id, snap],
    );
    const report = {
      runId: trailing,
      fence: 1,
      state: "stopped",
      processAlive: false,
      processTreeExitedAt: new Date().toISOString(),
      localExecId: "buffered",
      lastSeq: 1,
    };
    assert.deepEqual(
      (await store.reconcileSession(nodeSession, [report], new Date(), new Date())).resolvedRunIds,
      [],
    );
    assert.equal((await cut("inspect", managed)).blockers.trailingRunEvents, 1);
    await cut("switch_v2", managed, acknowledge, { status: 409, code: "RECONCILE_REQUIRED" });
    assert.equal(
      (await store.ingestEventTransaction(nodeSession, { ...terminal, runId: trailing })).ackedSeq,
      1,
    );
    // A delivery retry owns task first. While RESUME waits there, the run must still be lockable.
    const retryLocks = await pool.connect();
    let reconciling;
    try {
      await retryLocks.query("begin");
      await retryLocks.query("select id from project where id=$1 for key share", [managed.id]);
      await retryLocks.query("select id from task where id=$1 for update", [b.id]);
      reconciling = store.reconcileSession(nodeSession, [{ ...report, lastSeq: 2 }], new Date(), new Date());
      await waitForLock(retryLocks);
      await retryLocks.query("select run_id from ticket_runs where run_id=$1 for update nowait", [trailing]);
    } finally {
      await retryLocks.query("rollback");
      retryLocks.release();
      await reconciling;
    }
    for (const lastSeq of [2, 1]) {
      const resumed = await store.reconcileSession(
        nodeSession,
        [{ ...report, lastSeq }],
        new Date(),
        new Date(),
      );
      assert.deepEqual(resumed.resolvedRunIds, []);
    }
    await cut("switch_v2", managed, acknowledge, { status: 409, code: "RECONCILE_REQUIRED" });
    assert.equal(
      (
        await store.ingestEventTransaction(nodeSession, {
          ...terminal,
          runId: trailing,
          seq: 2,
          kind: "log",
          data: { text: "tail" },
        })
      ).ackedSeq,
      2,
    );
    assert.deepEqual(
      (await store.reconcileSession(nodeSession, [{ ...report, lastSeq: 2 }], new Date(), new Date()))
        .resolvedRunIds,
      [trailing],
    );
    const delivery = randomUUID();
    await query(
      "insert into run_deliveries(delivery_id,run_id,fence,workspace_id,project_id,task_id,repo_owner,repo_name,base_branch,head_branch,base_commit,head_commit,status,pushed_at) values($1,$2,1,$3,$4,$5,'test','repo','main','enoia/phase-a','base','head','failed',now())",
      [delivery, trailing, w, managed.id, b.id],
    );
    assert.equal((await cut("inspect", managed)).blockers.pendingLegacyDeliveries, 1);
    await cut("switch_v2", managed, acknowledge, { status: 409, code: "RECONCILE_REQUIRED" });
    await query(
      "update run_deliveries set status='pr_created', pr_url='https://github.com/test/repo/pull/1',pr_number=1 where delivery_id=$1",
      [delivery],
    );
    await cut("switch_v2", managed, { expectedEpoch: 4 }, { status: 409, code: "RECONCILE_REQUIRED" });
    assert.ok((await cut("inspect", managed)).unmappedLegacyTaskCount >= 3);
    await query(
      "insert into pending_actions(id,workspace_id,project_id,command,policy_tier,policy_version,request_principal_key,idempotency_key,canonical_payload,payload_hash,target_fingerprint,status,expires_at) values($1,$2,$3,'dependency.contract.create','ask',1,'fixture','expired','{}',$4,'fixture','pending',(now() at time zone 'UTC')-interval '1 second')",
      [randomUUID(), w, managed.id, "1".repeat(64)],
    );
    assert.equal((await cut("inspect", managed)).blockers.pendingV2Actions, 0);

    assert.equal((await cut("switch_v2", managed, acknowledge)).result.writerEpoch, 5);
    await seedIntegratedProject(); // Exercise stale integration callbacks against an already-v2 project.
    await nativeMatrix("PROJECT_MANAGED_BY_V2");
    const { syncDeliveredPr } = await import("../apps/api/src/enoia/github-delivery-webhook.ts");
    const prUrl = "https://github.com/test/repo/pull/1";
    await query(
      "insert into external_link(id,task_id,resource_type,external_id,url,title) values('protected-pr',$1,'pull_request','1',$2,'Original')",
      [b.id, prUrl],
    );
    assert.ok(
      (
        await syncDeliveredPr(
          { owner: { login: "test" }, name: "repo" },
          {
            head: { ref: "enoia/phase-a" },
            number: 1,
            html_url: prUrl,
            title: "Changed",
            state: "closed",
            merged: true,
          },
        )
      ).has(managed.id),
    );
    assert.deepEqual(await query("select title,metadata from external_link where id='protected-pr'"), [
      { title: "Original", metadata: null },
    ]);
    assert.equal((await store.ingestEventTransaction(nodeSession, terminal)).ackedSeq, 1);
    await assert.rejects(store.ingestEventTransaction(nodeSession, { ...terminal, seq: 2 }), {
      code: "PROJECT_MANAGED_BY_V2",
    });
    await http(`/api/task/${free.id}`, { method: "PATCH", body: { title: "legacy works" } });
    const disposable = await createTask(legacy);
    await http(`/api/task/${disposable.id}`, { method: "DELETE" });
    console.log(
      "PASS single writer across native REST, MCP tools, dispatch, binding and workflow. Concurrent drain and release verified",
    );
    stage = "verified sessions and ASK";
    const { registerClient, createAuthorizationRequest } = await import("../apps/api/src/mcp/oauth.ts");
    const redirectUri = "http://127.0.0.1:49152/callback",
      verifier = randomBytes(32).toString("base64url");
    const client = await registerClient({ redirectUris: [redirectUri] });
    const requestId = await createAuthorizationRequest({
      clientId: client.clientId,
      redirectUri,
      codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    const consent = await http(`/api/mcp/authorize/request/${requestId}`, { body: { approved: true } });
    const oauth = await http("/api/mcp/token", {
      body: {
        grant_type: "authorization_code",
        code: new URL(consent.redirect).searchParams.get("code"),
        client_id: client.clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      },
    });
    const device = await http("/api/auth/device/code", { body: { client_id: "kaneo-mcp" } });
    await http(`/api/auth/device?user_code=${encodeURIComponent(device.user_code)}`);
    await http("/api/auth/device/approve", { body: { userCode: device.user_code } });
    const exchange = await http("/api/auth/device/token", {
      body: {
        client_id: "kaneo-mcp",
        device_code: device.device_code,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      },
    });
    const { key } = await http("/api/auth/api-key/create", {
      credential: member.token,
      body: { name: "phase-a" },
    });
    const p = {
      upstreamTaskId: a.id,
      downstreamTaskId: b.id,
      outputPort: "prd",
      unlockOn: "artifact_accepted",
    };
    const ask = (payload, options = {}) =>
      cmd("dependency.contract.create", managed, payload, { status: 202, ...options });
    const decide = (id, d = "confirm", options = {}) =>
      http(`${v2}/actions/${id}/${d}`, { body: {}, ...options });
    const options = { credential: key, key: randomUUID() };
    const runtimeCredential = (
      await import("../packages/runtime-scheduler/dist/index.js")
    ).issueRuntimeNodeToken().plaintextToken;
    await cut("begin_drain", managed, {}, { credential: runtimeCredential, status: 401 });
    const proposal = await ask(p, options);
    const firstWrite = (await cut("inspect", managed)).row.firstV2WriteAt;
    assert.ok(firstWrite);
    await cut("abort_drain", managed, { firstV2WriteAt: null }, { status: 400, code: "INVALID_PAYLOAD" });
    await cut("abort_drain", managed, {}, { status: 409, code: "V2_WRITES_ALREADY_EXIST" });
    await decide(proposal.actionId, "confirm", {
      headers: { origin: "null" },
      status: 403,
      code: "ORIGIN_DENIED",
    });
    assert.equal(proposal.status, "pending_approval");
    assert.equal(proposal.reviewUrl, `/inbox/actions/${proposal.actionId}`);
    assert.equal((await ask(p, options)).actionId, proposal.actionId);
    await ask({ ...p, outputPort: "drift" }, { ...options, status: 409, code: "IDEMPOTENCY_CONFLICT" });
    for (const credential of [key, oauth.access_token, exchange.access_token]) {
      const deny = {
        credential,
        headers: { "x-actor-kind": "human", "x-session-auth-kind": "human_interactive" },
        status: 403,
        code: "HUMAN_SESSION_REQUIRED",
      };
      await decide(proposal.actionId, "confirm", deny);
      await decide(proposal.actionId, "cancel", deny);
      await cut("begin_drain", managed, {}, deny);
    }
    await decide(proposal.actionId, "confirm", {
      headers: { origin: "https://foreign.invalid" },
      status: 403,
      code: "ORIGIN_DENIED",
    });
    await decide(proposal.actionId, "confirm", { credential: member.token, status: 403, code: "FORBIDDEN" });
    await decide(proposal.actionId, "confirm", {
      headers: { origin: "" },
      status: 403,
      code: "ORIGIN_DENIED",
    });
    await decide(proposal.actionId, "confirm", {
      credential: outsider.token,
      status: 404,
      code: "NOT_FOUND",
    });
    await query("update session set impersonated_by=$1 where user_id=$2", [owner.user.id, member.user.id]);
    const impersonated = { credential: member.token, status: 403, code: "HUMAN_SESSION_REQUIRED" };
    await decide(proposal.actionId, "confirm", impersonated);
    await decide(proposal.actionId, "cancel", impersonated);
    await cut("abort_drain", managed, {}, impersonated);
    const { deniesInteractiveAuth } = await import("../apps/api/src/utils/interactive-auth.ts");
    const sessionState = async () => ({
      session: { id: "interactive", token: member.token, impersonatedBy: owner.user.id },
    });
    assert.equal(await deniesInteractiveAuth("/admin/stop-impersonating", { cookie }, sessionState), false);
    assert.equal(await deniesInteractiveAuth("/admin/impersonate-user", { cookie }, sessionState), true);
    assert.equal(
      await deniesInteractiveAuth("/admin/stop-impersonating", { cookie }, async () => ({
        session: { ...(await sessionState()).session, id: "enoia-device:fixture" },
      })),
      true,
    );
    await query("update session set impersonated_by=null where user_id=$1", [member.user.id]);
    const banned = await signup("revoked-initiator");
    await query(
      "insert into workspace_member(id,user_id,workspace_id,role,joined_at) values($1,$2,$3,'member',now())",
      [randomUUID(), banned.user.id, w],
    );
    const unrevoked = await http("/api/auth/api-key/create", {
      credential: banned.token,
      body: { name: "unrevoked" },
    });
    await query("update session set impersonated_by=$1 where user_id=$2", [banned.user.id, member.user.id]);
    const byImpersonated = await ask(
      { ...p, outputPort: "banned-impersonator" },
      { credential: member.token },
    );
    const byBanned = await ask({ ...p, outputPort: "banned-owner" }, { credential: unrevoked.key });
    await query(`update "user" set role='admin' where id=$1`, [owner.user.id]);
    await http(`/api/admin/users/${banned.user.id}/deactivate`, { method: "POST" });
    assert.equal((await query("select enabled from apikey where id=$1", [unrevoked.id]))[0].enabled, true);
    await decide(byBanned.actionId, "confirm", { status: 403, code: "INITIATOR_CREDENTIAL_REVOKED" });
    await decide(byImpersonated.actionId, "confirm", { status: 403, code: "INITIATOR_CREDENTIAL_REVOKED" });
    await decide(byImpersonated.actionId, "cancel");
    await query("update session set impersonated_by=null where user_id=$1", [member.user.id]);
    await decide(byBanned.actionId, "cancel");
    for (const change of ["disabled", "narrowed", "expired", "deleted"]) {
      const temporary = await http("/api/auth/api-key/create", {
        credential: member.token,
        body: { name: `test-${change}` },
      });
      const queued = await ask({ ...p, outputPort: change }, { credential: temporary.key });
      const sql = {
        disabled: "update apikey set enabled=false",
        narrowed: `update apikey set permissions='{"task":["read"]}'`,
        expired: "update apikey set expires_at=now()",
        deleted: "delete from apikey",
      }[change];
      await query(`${sql} where id=$1`, [temporary.id]);
      await decide(queued.actionId, "confirm", {
        status: 403,
        code: change === "narrowed" ? "FORBIDDEN" : "INITIATOR_CREDENTIAL_REVOKED",
      });
    }
    for (const credential of [oauth.access_token, exchange.access_token]) {
      const queued = await ask({ ...p, outputPort: randomUUID() }, { credential });
      await query(
        "delete from session where id=(select initiator_credential_id from pending_actions where id=$1)",
        [queued.actionId],
      );
      await decide(queued.actionId, "confirm", { status: 403, code: "INITIATOR_CREDENTIAL_REVOKED" });
    }
    // A revocation owns the initiator membership. Confirm must wait before taking the project.
    const revocation = await pool.connect();
    let confirming;
    try {
      await revocation.query("begin");
      await revocation.query("select id from workspace_member where workspace_id=$1 and user_id=$2 for update", [w,member.user.id]);
      confirming = Promise.all([decide(proposal.actionId), decide(proposal.actionId)]);
      await waitForLock(revocation);
      await revocation.query("select id from project where id=$1 for update nowait", [managed.id]);
    } finally {
      await revocation.query("rollback");
      revocation.release();
      await confirming;
    }
    const confirmed = await confirming;
    assert.equal(confirmed[0].receipt.id, confirmed[1].receipt.id);
    assert.equal((await cut("inspect", managed)).row.firstV2WriteAt, firstWrite);
    assert.deepEqual(confirmed[0].receipt.actorChain, {
      sessionAuthKind: "api_key",
      initiatorUserId: member.user.id,
      approverUserId: owner.user.id,
      delegateType: "none",
      delegateId: null,
      delegationId: null,
    });
    assert.equal(
      (
        await query("select count(*)::int n from command_outbox where receipt_id=$1", [
          confirmed[0].receipt.id,
        ])
      )[0].n,
      1,
    );
    const stale = await ask({ ...p, outputPort: "stale" });
    await query("update task set title=$2 where id=$1", [a.id, "Changed after proposal"]);
    await decide(stale.actionId, "confirm", { status: 409, code: "ACTION_STALE" });
    assert.equal(
      (await query("select status from pending_actions where id=$1", [stale.actionId]))[0].status,
      "conflict",
    );
    const expired = randomUUID();
    await query(
      `insert into pending_actions(id,workspace_id,project_id,initiator_user_id,command,policy_tier,policy_version,request_principal_key,idempotency_key,canonical_payload,payload_hash,target_fingerprint,status,expires_at) select $2,workspace_id,project_id,initiator_user_id,command,policy_tier,policy_version,request_principal_key,$2,canonical_payload,payload_hash,target_fingerprint,'pending',(now() at time zone 'UTC')-interval '1 second' from pending_actions where id=$1`,
      [stale.actionId, expired],
    );
    await decide(expired, "confirm", { status: 410, code: "ACTION_EXPIRED" });
    assert.equal(
      (await query("select status from pending_actions where id=$1", [expired]))[0].status,
      "expired",
    );
    const cancel = await ask({ ...p, outputPort: "cancel" });
    assert.ok((await http(`${v2}/actions?workspaceId=${w}`)).actions.some((v) => v.id === cancel.actionId));
    await query("update task set assignee_id=$1 where id in ($2,$3)", [member.user.id, free.id, a.id]);
    await http(`/api/workspace/${w}/members/${member.user.id}/project-access`, {
      method: "PUT",
      body: { projectAccess: "selected", projectIds: [] },
    });
    assert.equal(
      (await query("select assignee_id from task where id=$1", [a.id]))[0].assignee_id,
      member.user.id,
    );
    assert.equal((await query("select assignee_id from task where id=$1", [free.id]))[0].assignee_id, null);
    assert.deepEqual(
      (await http(`${v2}/actions?workspaceId=${w}`, { credential: member.token })).actions,
      [],
    );
    await cut("inspect", managed, {}, { credential: member.token, status: 403, code: "FORBIDDEN" });
    await decide(cancel.actionId, "cancel");
    await decide(cancel.actionId, "confirm", { status: 409, code: "ACTION_CANCELLED" });
    stage = "dependency contracts";
    await ask({ ...p, upstreamTaskId: b.id }, { status: 409, code: "DEPENDENCY_CYCLE" });
    const two = await ask({ ...p, upstreamTaskId: b.id, downstreamTaskId: a.id });
    await decide(two.actionId, "confirm", { status: 409, code: "DEPENDENCY_CYCLE" });
    await ask({ ...p, unlockOn: "pr_merged" }, { status: 400, code: "INVALID_PAYLOAD" });
    const merge = await ask({
      ...p,
      upstreamTaskId: b.id,
      downstreamTaskId: c.id,
      unlockOn: "pr_merged",
      repoId: "repo",
      targetRef: "refs/heads/main",
    });
    await decide(merge.actionId);
    const three = await ask({ ...p, upstreamTaskId: c.id, downstreamTaskId: a.id });
    await decide(three.actionId, "confirm", { status: 409, code: "DEPENDENCY_CYCLE" });
    assert.equal(
      (await query("select count(*)::int n from dependency_contracts where project_id=$1", [managed.id]))[0]
        .n,
      2,
    );
    stage = "immutable workflow instance";
    const digest = createHash("sha256").update(JSON.stringify(graph)).digest("hex");
    await query("insert into artifacts(id,workspace_id,key,kind) values('flow',$1,'flow','workflow_graph')", [
      w,
    ]);
    await query(
      "insert into artifact_revisions(id,workspace_id,artifact_id,revision_no,kind,sha256,bytes,content_text,extraction_status) values('rev',$1,'flow',1,'workflow_graph',$2,2,'{}','not_applicable')",
      [w, digest],
    );
    await query(
      "insert into library_documents(id,workspace_id,artifact_id,library_kind,authority,scope,title,lifecycle_state,published_revision_id,mirror_status) values('doc',$1,'flow','process','platform','workspace','Flow','published','rev','none')",
      [w],
    );
    await query(
      "insert into workflow_revisions(id,workspace_id,workflow_key,version,library_document_id,library_artifact_id,library_revision_id,schema_version,graph,digest,published_by_snapshot) values('wr',$1,'flow',1,'doc','flow','rev',2,$2,$3,'test')",
      [w, graph, digest],
    );
    await query(
      "insert into workflow_instances(id,workspace_id,project_id,task_id,workflow_revision_id,stage,disposition) values('instance',$1,$2,$3,'wr','ready','normal')",
      [w, managed.id, a.id],
    );
    await cut("abort_drain", managed, {}, { status: 409, code: "V2_WRITES_ALREADY_EXIST" });
    console.log(
      `PASS four policy tiers, verified identity, action lifecycle, dependency cycles, immutable cutover (${checked} HTTP responses)`,
    );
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
      }
    }
    if (failures.length) throw new AggregateError(failures, "Phase A teardown failed");
  }
}
try {
  execFileSync(process.execPath, ["--test", "packages/workflow-engine/test/v2-graph.test.ts"], {
    stdio: "inherit",
  });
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
      ["exec", "-i", "enoia-dev-postgres", "psql", "-X", "-w", "-At", "-U", "enoia", "-d", "postgres"],
      {
        input: `select (select count(*) from pg_database where datname='${databaseName}'),(select count(*) from pg_roles where rolname='${databaseName}');`,
        encoding: "utf8",
      },
    ).trim();
    assert.equal(leftover, "0|0");
    console.log("PASS isolated database and role cleanup 0|0");
  }
}
