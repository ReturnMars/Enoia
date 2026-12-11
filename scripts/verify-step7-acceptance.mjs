import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runSafely, waitFor } from "./local-processes.mjs";
import { withReviewRoutingFixture } from "./verify-step6-review-routing.mjs";
import { preset } from "../packages/workflow-engine/dist/index.js";

async function acceptanceScenario(fixture) {
  const { query, http, owner, outsider, restricted, workspace, root, nodeA, nodeB, project, task, dispatch, until,
    workflow, acceptanceView, stagedPath, githubRequests, pulls, pushed, pat, baseCommit, taskRuns, column, scratch, startPersonalNode } = fixture;
  const path = (item, action) => `${root}/tasks/${item.id}/acceptance/${action}`;
  const input = view => ({ candidateId: view.currentCandidate.candidateId, expectedStatusRevision: view.task.statusRevision });
  const error = async (item, action, body, status, code, options = {}) => {
    const response = await http(path(item, action), { status, body, ...options });
    if (code) assert.equal(response.code, code);
    return response;
  };
  const patchStatus = (item, target, status, auth) => http(`/api/task/${item.id}`, { method: "PATCH", status, auth, body: { status: target } });
  const statusRoute = (item, target, status, auth) => http(`/api/task/status/${item.id}`, { method: "PUT", status, auth, body: { status: target } });
  const readyForAcceptance = async (item, previousId) => {
    await until("isolated review ready for human acceptance", item, view => view.currentCandidate?.status === "ready_for_acceptance" &&
      view.currentCandidate.candidateId !== previousId && view.reviews[0]?.sessionIsolated);
    return acceptanceView(item);
  };
  const fast = await project("step7-fast");
  const item = await task(fast, "step7-lifecycle");
  const { run: firstRun } = await dispatch(item, nodeA);
  let first = await readyForAcceptance(item);
  const candidateOne = first.currentCandidate;
  assert.equal(first.task.columnId, fast.humanAcceptanceColumnId);
  assert.equal(candidateOne.sourceRunId, firstRun.runId);
  assert.equal(candidateOne.delivery.prNumber, 1);
  assert.equal(candidateOne.reviews[0].verdict, "approve");
  assert.notEqual(candidateOne.reviews[0].reviewerSessionId, candidateOne.sourceSessionId);
  assert.equal(candidateOne.reviews[0].heterogeneous, true);
  assert.equal(first.permissions.canApprove, true);
  assert.equal(first.permissions.canReject, true);
  await access(stagedPath(candidateOne.candidateId));

  const member = await http("/api/auth/sign-up/email", { auth: null, body: { name: "Regular member", email: "step7-member@example.invalid",
    password: randomBytes(24).toString("hex") } });
  await query("insert into workspace_member (id,workspace_id,user_id,role,joined_at) values ($1,$2,$3,'member',now())", [randomUUID(), workspace.id, member.user.id]);
  const { registerClient, createAuthorizationRequest } = await import("../apps/api/src/mcp/oauth.ts");
  const redirectUri = "http://127.0.0.1:49152/callback";
  const verifier = randomBytes(32).toString("base64url");
  const client = await registerClient({ redirectUris: [redirectUri] });
  const requestId = await createAuthorizationRequest({ clientId: client.clientId, redirectUri,
    codeChallenge: createHash("sha256").update(verifier).digest("base64url") });
  const consent = await http(`/api/mcp/authorize/request/${requestId}`, { body: { approved: true } });
  const oauth = await http("/api/mcp/token", { body: { grant_type: "authorization_code", code: new URL(consent.redirect).searchParams.get("code"),
    client_id: client.clientId, redirect_uri: redirectUri, code_verifier: verifier } });
  const device = await http("/api/auth/device/code", { body: { client_id: "kaneo-mcp" } });
  await http(`/api/auth/device?user_code=${encodeURIComponent(device.user_code)}`);
  await http("/api/auth/device/approve", { body: { userCode: device.user_code } });
  const deviceSession = await http("/api/auth/device/token", { body: { client_id: "kaneo-mcp", device_code: device.device_code,
    grant_type: "urn:ietf:params:oauth:grant-type:device_code" } });
  const { key } = await http("/api/auth/api-key/create", { body: { name: "Step 7 fixture" } });
  const automations = [key, oauth.access_token, deviceSession.access_token];
  for (const [action, body] of [["approve", input(first)], ["reject", { ...input(first), reason: "No authority" }]]) {
    const denied = await error(item, action, body, 403, "APPROVAL_REQUIRED", { auth: member.token });
    assert.equal(denied.gate, "human_acceptance_to_done");
    for (const auth of [...automations, nodeA.token])
      await error(item, action, body, 403, "HUMAN_SESSION_REQUIRED", { auth });
  }
  const memberView = await acceptanceView(item, { auth: member.token });
  assert.deepEqual(memberView.permissions, { canApprove: false, canReject: false, requiredApproverRoles: ["owner", "admin"], blockedReason: "APPROVAL_REQUIRED" });
  for (const reason of ["  \n ", "invalid\0reason", "r".repeat(4001), " ".repeat(8000) + "r"])
    await error(item, "reject", { ...input(first), reason }, 400);
  await error(item, "approve", { ...input(first), comment: "a\0b" }, 400);
  await error(item, "approve", { ...input(first), ignored: true }, 400);
  await error(item, "approve", { ...input(first), expectedStatusRevision: first.task.statusRevision - 1 }, 409, "STALE_STATUS_REVISION");
  await error(item, "reject", { ...input(first), candidateId: randomUUID(), reason: "Wrong candidate" }, 409, "STALE_CANDIDATE");

  const backlog = await http(`/api/column/${fast.id}`, { body: { name: "Backlog" } });
  const unmapped = await http(`/api/column/${fast.id}`, { body: { name: "Unmapped" } });
  await query("update project_enoia_bindings set backlog_column_id=$2 where project_id=$1", [fast.id, backlog.id]);
  for (const auth of automations) {
    for (const target of ["to-do", "in-progress", "done"]) {
      const denied = await statusRoute(item, target, 403, auth);
      assert.equal(denied.code, "APPROVAL_REQUIRED");
      assert.equal(denied.gate, "human_acceptance_to_done");
    }
  }
  for (const target of ["in-progress", "to-do", "in-review", "blocked", backlog.slug, "archived", "planned", unmapped.slug, "done"])
    assert.equal((await patchStatus(item, target, 409, member.token)).code, "ACCEPTANCE_COMMAND_REQUIRED");
  const currentTask = await http(`/api/task/${item.id}`, { auth: member.token });
  assert.equal((await http(`/api/task/${item.id}`, { method: "PUT", status: 409, auth: member.token,
    body: { status: "archived", title: currentTask.title, position: currentTask.position, priority: currentTask.priority, projectId: fast.id } })).code,
  "ACCEPTANCE_COMMAND_REQUIRED");
  const destination = await http("/api/project", { body: { workspaceId: workspace.id, name: "Move destination", slug: "step7-move", icon: "folder" } });
  assert.equal((await http(`/api/task/move/${item.id}`, { method: "PUT", status: 409, auth: member.token,
    body: { destinationProjectId: destination.id } })).code, "ACCEPTANCE_COMMAND_REQUIRED");
  const unchanged = await acceptanceView(item);
  assert.equal(unchanged.task.statusRevision, first.task.statusRevision);
  assert.equal(unchanged.task.columnId, fast.humanAcceptanceColumnId);
  assert.equal(unchanged.workflowState.humanRejectCount, 0);
  assert.deepEqual(unchanged.decisions, []);
  await query("update task set status='in-review', column_id=$2 where id=$1", [item.id, fast.inReviewColumnId]);
  for (const auth of automations) {
    for (const target of ["to-do", first.task.status])
      assert.equal((await patchStatus(item, target, 403, auth)).code, "APPROVAL_REQUIRED");
  }
  for (const target of ["to-do", "in-progress", "archived", unmapped.slug])
    assert.equal((await statusRoute(item, target, 409, member.token)).code, "ACCEPTANCE_COMMAND_REQUIRED");
  assert.equal(await column(item), fast.inReviewColumnId);
  await statusRoute(item, first.task.status, 200, member.token);
  first = await acceptanceView(item);
  assert.equal(first.task.columnId, fast.humanAcceptanceColumnId);
  assert.equal(first.currentCandidate.candidateId, candidateOne.candidateId);

  const absent = { id: randomUUID() };
  const checkOutsider = async () => {
    const auth = outsider.token;
    for (const target of [item, absent])
      assert.equal((await acceptanceView(target, { status: 403, auth })).code, "FORBIDDEN");
    for (const [action, body] of [["approve", input(first)], ["reject", { ...input(first), reason: "Not a workspace member" }]]) {
      const denied = await error(item, action, body, 403, "FORBIDDEN", { auth });
      assert.deepEqual(await error(absent, action, body, 403, "FORBIDDEN", { auth }), denied);
    }
  };
  await checkOutsider();
  assert.equal((await acceptanceView(absent, { status: 404 })).code, "NOT_FOUND");
  assert.equal((await http(`/api/enoia/v1/workspaces/${randomUUID()}/tasks/${item.id}/acceptance`, { status: 404, auth: outsider.token })).code, "NOT_FOUND");

  const foreign = await http("/api/auth/organization/create", { auth: outsider.token, body: { name: "Other workspace", slug: "step7-other" } });
  const foreignProject = await http("/api/project", { auth: outsider.token, body: { workspaceId: foreign.id, name: "Other project", slug: "step7-other", icon: "folder" } });
  const foreignTask = await http(`/api/task/${foreignProject.id}`, { auth: outsider.token,
    body: { title: "Foreign candidate", description: "Independent workspace fixture", status: "to-do", priority: "medium" } });
  const foreignRunId = randomUUID(), foreignCandidateId = randomUUID();
  await query("insert into ticket_runs(run_id,workspace_id,project_id,task_id,initiated_by,role,snapshot,released_at) values ($1,$2,$3,$4,$5,'developer','{}',now())",
    [foreignRunId, foreign.id, foreignProject.id, foreignTask.id, outsider.user.id]);
  await query(`insert into task_candidates(candidate_id,workspace_id,project_id,task_id,source_run_id,source_fence,source_role,repo_id,base_commit,head_commit,status)
    values ($1,$2,$3,$4,$5,1,'developer','review-repo',$6,$7,'ready_for_acceptance')`,
    [foreignCandidateId, foreign.id, foreignProject.id, foreignTask.id, foreignRunId, baseCommit, candidateOne.headCommit]);
  await error(item, "approve", { ...input(first), candidateId: foreignCandidateId }, 409, "STALE_CANDIDATE");
  for (const status of ["changes_requested", "blocked", "review_failed", "qa_failed", "pending_review"]) {
    await query("update task_candidates set status=$2 where candidate_id=$1", [candidateOne.candidateId, status]);
    await error(item, "approve", input(first), 409, "CANDIDATE_NOT_ACCEPTABLE");
  }
  await query("update task_candidates set status='ready_for_acceptance' where candidate_id=$1", [candidateOne.candidateId]);
  await query("update project set archived_at=now() where id=$1", [fast.id]);
  await error(item, "approve", input(first), 403, "FORBIDDEN", { auth: restricted.token });
  await error(item, "reject", { ...input(first), reason: "Private" }, 403, "FORBIDDEN", { auth: restricted.token });
  assert.equal((await acceptanceView(item, { status: 403, auth: restricted.token })).code, "FORBIDDEN");
  assert.equal((await acceptanceView(item, { status: 403 })).code, "PROJECT_ARCHIVED");
  assert.equal((await workflow(item, { status: 403 })).code, "PROJECT_ARCHIVED");
  await query("update project set archived_at=null where id=$1", [fast.id]);
  await query("update workspace set archived_at=now() where id=$1", [workspace.id]);
  assert.equal((await acceptanceView(item, { status: 403 })).code, "WORKSPACE_ARCHIVED");
  assert.equal((await acceptanceView(item, { status: 403, auth: restricted.token })).code, "FORBIDDEN");
  await checkOutsider();
  await query("update workspace set archived_at=null where id=$1", [workspace.id]);
  const activeRunId = randomUUID();
  await query("insert into ticket_runs(run_id,workspace_id,project_id,task_id,initiated_by,role,snapshot) values($1,$2,$3,$4,$5,'reviewer','{}')",
    [activeRunId, workspace.id, fast.id, item.id, owner.user.id]);
  await error(item, "approve", input(first), 409, "ACTIVE_RUNS_EXIST");
  await error(item, "reject", { ...input(first), reason: "Active" }, 409, "ACTIVE_RUNS_EXIST");
  await query("update ticket_runs set released_at=now(), snapshot=$2 where run_id=$1",
    [activeRunId, JSON.stringify({ permissionMode: "allow", promptBundle: "{invalid legacy JSON" })]);
  const legacyRun = (await acceptanceView(item)).timeline.find(event => event.kind === "run" && event.id === activeRunId);
  assert.equal(legacyRun.run.rework, null);
  const blocker = await task(fast, "Unresolved acceptance dependency");
  await patchStatus(blocker, "archived", 200, owner.token);
  assert.equal((await acceptanceView(blocker, { auth: member.token })).permissions.blockedReason, "TASK_ARCHIVED");
  await error(blocker, "approve", input(first), 409, "TASK_ARCHIVED", { auth: member.token });
  await error(blocker, "reject", { ...input(first), reason: "Archived" }, 409, "TASK_ARCHIVED", { auth: member.token });
  await patchStatus(blocker, "to-do", 200, owner.token);
  const relationId = randomUUID();
  await query("insert into task_relation(id,source_task_id,target_task_id,relation_type) values($1,$2,$3,'blocks')", [relationId, blocker.id, item.id]);
  assert.deepEqual((await error(item, "approve", input(first), 409, "DEPENDENCY_BLOCKED")).blockingTaskIds, [blocker.id]);
  await query("delete from task_relation where id=$1", [relationId]);
  console.log("PASS Step 7 human-only approval RBAC, archive visibility, validation, stale locks and active-run conflicts");

  const reason = "Leader: fix the fixture regression.";
  await query("update task_workflow_states set circuit_breaker_tripped=true,circuit_breaker_reason='fixture' where task_id=$1", [item.id]);
  const rejected = await http(path(item, "reject"), { body: { ...input(first), reason: ` ${reason} `, autoDispatchRework: true } });
  assert.equal(rejected.task.columnId, fast.readyColumnId);
  assert.equal(rejected.task.statusRevision, first.task.statusRevision + 1);
  assert.equal(rejected.decision.actorName, owner.user.name);
  assert.equal(rejected.decision.comment, reason);
  assert.equal(rejected.decision.triggeredRework, true);
  assert.equal(rejected.candidate.status, "human_rejected");
  assert.equal(rejected.workflowState.humanRejectCount, 1);
  assert.equal(rejected.workflowState.autoReviewRejectCount, 0);
  assert.equal(rejected.workflowState.circuitBreakerTripped, false);
  assert.equal(rejected.workflowState.circuitBreakerReason, null);
  assert.equal(rejected.reworkDispatch.status, "dispatched");
  assert.equal(rejected.workflowState.lastAutoDispatchKey, `human-rejection:${rejected.decision.decisionId}`);
  for (const statement of ["update candidate_acceptance_decisions set actor_user_id=null where decision_id=$1",
    "update candidate_acceptance_decisions set comment='tampered' where decision_id=$1", "delete from candidate_acceptance_decisions where decision_id=$1"]) {
    await assert.rejects(query(statement, [rejected.decision.decisionId]), { code: "23514" });
  }
  assert.deepEqual(await query("select type,event_data->>'decisionId' as decision from activity where task_id=$1 and event_data->>'decisionId'=$2",
    [item.id, rejected.decision.decisionId]), [{ type: "status_changed", decision: rejected.decision.decisionId }]);
  const rework = await waitFor("developer rework Run starts on a real Codeg node", () =>
    [nodeA, nodeB].flatMap(node => node.wire.starts).find(run => run.runId === rejected.reworkDispatch.runId));
  assert.deepEqual(JSON.parse(rework.promptBundle).untrustedTaskData.reworkFeedback, rejected.workflowState.pendingReworkContext);
  const second = await readyForAcceptance(item, candidateOne.candidateId);
  const candidateTwo = second.currentCandidate;
  assert.equal(candidateTwo.sourceRunId, rework.runId);
  assert.notEqual(candidateTwo.headCommit, candidateOne.headCommit);
  assert.ok(pushed.has(candidateTwo.delivery.headBranch));
  assert.equal(candidateTwo.reviews[0].verdict, "approve");
  assert.notEqual(candidateTwo.reviews[0].reviewerSessionId, candidateOne.reviews[0].reviewerSessionId);
  await error(item, "approve", { ...input(second), candidateId: candidateOne.candidateId }, 409, "STALE_CANDIDATE");
  await access(stagedPath(candidateTwo.candidateId));
  const beforeApprove = githubRequests.length;
  const attempts = await Promise.all([1, 2].map(() => http(path(item, "approve"), { status: [200, 409], body: { ...input(second), comment: "Verified" } })));
  const approved = attempts.find(result => result.decision);
  assert.equal(attempts.find(result => result.code)?.code, "STALE_STATUS_REVISION");
  assert.equal(approved.task.columnId, fast.doneColumnId);
  assert.equal(approved.task.statusRevision, second.task.statusRevision + 1);
  assert.equal(approved.candidate.status, "accepted");
  const duplicate = await http(`/api/task/duplicate/${item.id}`, { body: { title: "Copy of accepted task" } });
  assert.notEqual(duplicate.id, item.id);
  assert.equal(await column(duplicate), fast.doneColumnId);
  const duplicateView = await acceptanceView(duplicate);
  assert.equal(duplicateView.currentCandidate, null);
  assert.deepEqual(duplicateView.decisions, []);
  assert.deepEqual(approved.prMergeHint, { prNumber: candidateTwo.delivery.prNumber, prUrl: candidateTwo.delivery.prUrl, manualMergeRequired: true });
  await assert.rejects(access(stagedPath(candidateTwo.candidateId)), { code: "ENOENT" });
  assert.equal(githubRequests.length, beforeApprove);
  assert.ok(pulls.size >= 1);
  assert.equal(githubRequests.filter(request => request.path.includes("/merge")).length, 0);
  const completed = await acceptanceView(item);
  assert.deepEqual(completed.decisions.map(decision => decision.decision), ["approved", "rejected"]);
  assert.equal(completed.workflowState.pendingReworkContext, null);
  assert.equal(completed.workflowState.waitingReason, null);
  assert.equal(completed.workflowState.humanRejectCount, 1);
  assert.equal(completed.workflowState.autoReviewRejectCount, 0);
  const milestones = completed.timeline.filter(event => event.kind === "delivery" || event.kind === "review" || event.kind === "human_decision" ||
    (event.kind === "run" && event.run.role === "developer"));
  assert.deepEqual(milestones.map(event => event.kind), ["run", "delivery", "review", "human_decision", "run", "delivery", "review", "human_decision"]);
  assert.ok(completed.timeline.every((event, index) => !index || event.at >= completed.timeline[index - 1].at));
  assert.ok(completed.timeline.some(event => event.kind === "rework_run" && event.decisionId === rejected.decision.decisionId && event.runId === rework.runId));
  const encoded = JSON.stringify(completed);
  for (const forbidden of [pat, "promptBundle", "testCommand", "candidateBundleSha256", "bundleSha256", "finalOutput", "STEP7_RAW_OUTPUT_SENTINEL", "gitCredential", "apiKey"]) assert.ok(!encoded.includes(forbidden), `acceptance DTO leaked ${forbidden === pat ? "fixture credential" : forbidden}`);
  const detachedDecision = randomUUID();
  await query(`insert into candidate_acceptance_decisions(decision_id, workspace_id, project_id, task_id, candidate_id, decision,
    actor_user_id, actor_name, comment, status_revision, from_column_id, to_column_id)
    values ($1,$2,$3,$4,$5,'approved',$6,$7,'Column FK fixture',$8,$9,$9)`,
    [detachedDecision, workspace.id, fast.id, item.id, candidateTwo.candidateId, owner.user.id, owner.user.name, approved.task.statusRevision, unmapped.id]);
  const auditRow = async () => (await query("select * from candidate_acceptance_decisions where decision_id=$1", [detachedDecision]))[0];
  const beforeColumnDelete = await auditRow();
  await query('delete from "column" where id=$1', [unmapped.id]);
  assert.deepEqual(await auditRow(), { ...beforeColumnDelete, from_column_id: null, to_column_id: null });
  console.log("PASS Step 7 Dev → PR → isolated review → human reject → real rework → isolated review → Done, redaction and zero merges");

  const manual = await project("step7-manual", { autoReviewOnInReview: false });
  const waiting = await task(manual, "manual");
  await dispatch(waiting, nodeA);
  await until("manual pending review", waiting, view => view.currentCandidate?.status === "pending_review");
  const pending = await acceptanceView(waiting);
  const expected = { taskId: waiting.id, nodeId: nodeB.nodeId, role: "reviewer", expectedCandidateId: randomUUID() };
  for (const role of ["reviewer", "qa"]) assert.equal((await http(`${root}/runs/dispatch`, { status: 409, body: { ...expected, role } })).code, "STALE_CANDIDATE");
  await query("update project_enoia_bindings set repo_id='different-repo' where project_id=$1", [manual.id]);
  for (const view of [await workflow(waiting), await acceptanceView(waiting)]) {
    assert.equal(view.repoMismatch, true);
    assert.equal(view.currentCandidate.repoMismatch, true);
    assert.ok(!view.availableDispatchRoles.includes("reviewer") && !view.availableDispatchRoles.includes("qa"));
    assert.deepEqual(view.eligibleReviewNodes, []);
  }
  await query("update project_enoia_bindings set repo_id='review-repo' where project_id=$1", [manual.id]);
  await http(`${root}/runs/dispatch`, { body: { ...expected, expectedCandidateId: pending.currentCandidate.candidateId, timeoutSec: 30 }, status: 201 });
  await writeFile(join(scratch, "release-manual"), "ok");
  const waitingView = await readyForAcceptance(waiting);

  const fallback = await project("step7-fallback", { autoReviewOnInReview: false }, false);
  await http(`${root}/projects/${fallback.id}/binding`, { method: "PUT", body: { repoId: "review-repo", baseBranch: "main",
    readyColumnId: fallback.readyColumnId, inProgressColumnId: fallback.inProgressColumnId, inReviewColumnId: fallback.inReviewColumnId,
    doneColumnId: fallback.doneColumnId, blockedColumnId: fallback.blockedColumnId, humanAcceptanceColumnId: null } });
  await http(`${root}/projects/${fallback.id}/workflow`, { method: "PUT", body: { templateKey: "custom", config: {
    ...preset("fast"), autoReviewOnInReview: false, approvalGates: [{ transition: "human_acceptance_to_done", approverRoles: [], approverUserIds: [member.user.id] }],
  } } });
  const manualApproval = await task(fallback, "Allowlisted pending review");
  await dispatch(manualApproval, nodeA);
  await until("pending review without mapped acceptance column", manualApproval, view => view.currentCandidate?.status === "pending_review");
  const manualView = await acceptanceView(manualApproval, { auth: member.token });
  assert.equal(manualView.task.stage, "in_review");
  assert.equal(manualView.permissions.canApprove, true);
  await error(manualApproval, "approve", input(manualView), 403, "APPROVAL_REQUIRED");
  const allowlisted = await http(path(manualApproval, "approve"), { auth: member.token, body: input(manualView) });
  assert.deepEqual(allowlisted.prMergeHint, { prNumber: null, prUrl: null, manualMergeRequired: true });
  await query('delete from "user" where id=$1', [member.user.id]);
  assert.deepEqual(await query("select actor_user_id,actor_name from candidate_acceptance_decisions where decision_id=$1", [allowlisted.decision.decisionId]),
    [{ actor_user_id: null, actor_name: member.user.name }]);

  for (const node of [nodeA, nodeB]) await http(`${root}/runtimes/${node.nodeId}/drain`, { method: "POST" });
  const personal = await startPersonalNode("step7-other-personal", restricted.token);
  assert.deepEqual(await query("select node_id,owner_user_id,visibility,repo_ids from runtime_nodes where workspace_id=$1 and status='online'", [workspace.id]),
    [{ node_id: personal.nodeId, owner_user_id: restricted.user.id, visibility: "personal", repo_ids: ["review-repo"] }]);
  const runsBeforeReject = (await taskRuns(waiting)).length;
  const noNode = await http(path(waiting, "reject"), { body: { ...input(waitingView), reason: "Wait for a developer", autoDispatchRework: true } });
  assert.deepEqual(noNode.reworkDispatch, { status: "waiting_for_node", runId: null, waitingReason: "NO_ELIGIBLE_REWORK_NODE" });
  assert.equal(noNode.workflowState.waitingReason, "NO_ELIGIBLE_REWORK_NODE");
  assert.equal(await column(waiting), manual.readyColumnId);
  assert.deepEqual((await acceptanceView(waiting)).workflowState, noNode.workflowState);
  assert.equal((await taskRuns(waiting)).length, runsBeforeReject);
  await patchStatus(waiting, "in-review", 200, owner.token);
  await patchStatus(waiting, "to-do", 200, owner.token);
  assert.equal((await acceptanceView(waiting)).currentCandidate.status, "human_rejected");
  await query("delete from project where id=$1", [manual.id]);
  assert.deepEqual(await query("select decision_id from candidate_acceptance_decisions where project_id=$1", [manual.id]), []);
  assert.equal(githubRequests.filter(request => request.path.includes("/merge")).length, 0);
  console.log("PASS Step 7 immutable decisions, column SET NULL and project cascade, personal node isolation and reviewer/QA stale dispatch guards");
}

runSafely(signal => withReviewRoutingFixture(signal, acceptanceScenario));
