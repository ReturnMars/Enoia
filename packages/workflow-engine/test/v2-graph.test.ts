import assert from "node:assert/strict";
import { test } from "node:test";
import {
  validateWorkflowGraphV2 as validate,
  resolveNextDeterministicStep as next,
  canonicalizeJson,
  sha256Hex,
  matchRoleExecutionBackend as match,
  projectStageToColumn,
  hasDependencyCycle,
  evaluateCandidateEvidenceQualification as qualify,
  V2_CAPABILITIES,
  V2_DIRECT_API_CAPABILITIES,
  type WorkflowGraphV2,
  type BackendMatchInput,
} from "../src/index.ts";
const workflow = "$workflow";
const port = (key: string) => ({
  key,
  artifactKind: "prd",
  schemaId: "enoia.prd",
  schemaVersion: 1,
  cardinality: "one" as const,
  required: true,
});
type Node = WorkflowGraphV2["nodes"][number];
const node = (key: string, kind: Node["kind"]): Node => ({
  key,
  kind,
  owner: kind === "human_gate" ? { humanPolicyId: "owner" } : { roleRevisionId: kind },
  inputs: [port("in")],
  outputs: [port("out")],
  requiredCapabilities: ["doc_read"],
  entryGates: [],
  exitGates: [],
  timeoutSec: 60,
  maxReworkRounds: 2,
});
const edge = (a: string, b: string, source = "out", target = "in", when?: string) => ({
  key: [a, source, b, target, when].join(":"),
  from: { node: a, port: source },
  to: { node: b, port: target },
  ...(when ? { when } : {}),
});
function linear(): WorkflowGraphV2 {
  const gate = node("accept", "human_gate");
  gate.inputs.push(port("prd"));
  return {
    schemaVersion: 2,
    key: "prd",
    inputs: [port("in")],
    outputs: [port("out")],
    nodes: [node("author", "produce"), node("critic", "review"), gate],
    edges: [
      edge(workflow, "author", "in"),
      edge("author", "critic"),
      edge("author", "accept", "out", "prd"),
      edge("critic", "accept"),
      edge("accept", workflow, "out", "out"),
    ],
  };
}
function branching(): WorkflowGraphV2 {
  const pick = node("pick", "decision");
  pick.allowedChoices = ["a", "b"];
  return {
    ...linear(),
    nodes: [pick, node("a", "produce"), node("b", "produce"), node("join", "review")],
    edges: [
      edge(workflow, "pick", "in"),
      edge("pick", "a", "out", "in", "a"),
      edge("pick", "b", "out", "in", "b"),
      edge("a", "join"),
      edge("b", "join"),
      edge("join", workflow, "out", "out"),
    ],
  };
}
function rejects(raw: unknown, code: string, options?: Parameters<typeof validate>[1]) {
  const result = validate(raw, options);
  assert.ok(!result.ok && result.errors.some((e) => e.code === code), `${code}: ${JSON.stringify(result)}`);
}
test("serial artifact diamond advances to review first, then acceptance", () => {
  const g = linear();
  g.nodes[1]!.reworkTarget = "author";
  assert.equal(validate(g).ok, true);
  assert.deepEqual(next(g, "author"), { kind: "next", nodeKey: "critic" });
  assert.deepEqual(next(g, "accept"), { kind: "completed" });
  const r = validate(g);
  assert.ok(r.ok);
  assert.equal(r.digest, sha256Hex(canonicalizeJson(g)));
});
test("decision choices are exclusive even at a shared one-input join", () => {
  const g = branching();
  assert.equal(validate(g).ok, true);
  assert.deepEqual(next(g, "pick"), { kind: "decision_required", allowedChoices: ["a", "b"] });
  assert.deepEqual(next(g, "pick", { decisionChoice: "x" }), { kind: "invalid_choice" });
  assert.deepEqual(next(g, "pick", { decisionChoice: "b" }), { kind: "next", nodeKey: "b" });
  g.nodes[3]!.inputs.push(port("extra"));
  g.edges.push(edge("a", "join", "out", "extra"));
  rejects(g, "REQUIRED_INPUT_MISSING");
});
test("workflow outputs and rework ancestors must exist on each active branch", () => {
  const g = branching();
  g.nodes[3]!.reworkTarget = "a";
  rejects(g, "INVALID_REWORK_TARGET");
  delete g.nodes[3]!.reworkTarget;
  g.outputs.push(port("extra"));
  g.edges.push(edge("b", workflow, "out", "extra"));
  rejects(g, "REQUIRED_INPUT_MISSING");
});
for (const [name, code, mutate] of [
  ["cycle", "GRAPH_CYCLE", (g: WorkflowGraphV2) => g.edges.push(edge("accept", "critic"))],
  ["unresolved endpoint", "UNKNOWN_ENDPOINT", (g: WorkflowGraphV2) => (g.edges[0]!.from.port = "missing")],
  ["reserved node", "RESERVED_NODE_KEY", (g: WorkflowGraphV2) => (g.nodes[0]!.key = workflow)],
  [
    "many to one",
    "PORT_INCOMPATIBLE",
    (g: WorkflowGraphV2) => (g.nodes[0]!.outputs[0]!.cardinality = "many"),
  ],
  ["duplicate live feed", "MULTIPLE_INPUTS", (g: WorkflowGraphV2) => g.edges.push(edge("author", "accept"))],
  [
    "delegated human gate",
    "INVALID_OWNER",
    (g: WorkflowGraphV2) => (g.nodes[2]!.owner = { roleRevisionId: "review" }),
  ],
  [
    "writable review",
    "READONLY_ROLE_WRITE_FORBIDDEN",
    (g: WorkflowGraphV2) => g.nodes[1]!.requiredCapabilities.push("doc_write_draft"),
  ],
  [
    "independent siblings",
    "CONCURRENT_SPLIT_UNSUPPORTED",
    (g: WorkflowGraphV2) => {
      g.edges.splice(3, 1);
      g.nodes[2]!.inputs.shift();
    },
  ],
  [
    "unreachable output",
    "OUTPUT_UNREACHABLE",
    (g: WorkflowGraphV2) => g.outputs.push({ ...port("unused"), required: false }),
  ],
  [
    "unknown gate",
    "INVALID_SCHEMA",
    (g: WorkflowGraphV2) => Object.assign(g.nodes[0]!, { entryGates: [{ kind: "shell", parameters: {} }] }),
  ],
  [
    "unknown gate parameter",
    "INVALID_SCHEMA",
    (g: WorkflowGraphV2) =>
      Object.assign(g.nodes[1]!, { exitGates: [{ kind: "dependency", parameters: { allow: true } }] }),
  ],
  ["unknown field", "INVALID_SCHEMA", (g: WorkflowGraphV2) => Object.assign(g, { version: 2 })],
  ["NUL", "INVALID_SCHEMA", (g: WorkflowGraphV2) => (g.key = "\0")],
  ["unbounded cap", "INVALID_SCHEMA", (g: WorkflowGraphV2) => (g.nodes[0]!.costCapMicros = Infinity)],
  ["missing currency", "CURRENCY_REQUIRED", (g: WorkflowGraphV2) => (g.nodes[0]!.costCapMicros = 0)],
] as const)
  test(name, () => {
    const g = linear();
    mutate(g);
    rejects(g, code);
  });
test("role ceilings, reviewer identity, bounded branch exploration", () => {
  rejects(linear(), "CAPABILITY_EXCEEDS_CEILING", { roleCeilings: { produce: [] } });
  rejects(linear(), "REVIEWER_SAME_ROLE_AS_PRODUCER", {
    roleKeysByRevision: { produce: "dev", review: "dev" },
  });
  assert.ok(validate(linear(), { roleKeysByRevision: { produce: "dev", review: "reviewer" } }).ok);
  const g = linear();
  g.nodes = [];
  g.edges = [];
  for (let i = 0; i < 16; i++) {
    const n = node(String(i), "decision");
    n.allowedChoices = ["a", "b"];
    g.nodes.push(n);
    for (const c of n.allowedChoices)
      g.edges.push(edge(n.key, i === 15 ? workflow : String(i + 1), "out", i === 15 ? "out" : "in", c));
  }
  g.edges.push(edge(workflow, "0", "in"));
  rejects(g, "GRAPH_BRANCH_EXPLOSION");
});
for (const middle of ["decision", "qa"] as const)
  test(`transitive role separation through ${middle}`, () => {
    const g = linear();
    const n = node("between", middle);
    if (middle === "decision") n.allowedChoices = ["go"];
    g.nodes.push(n);
    g.edges.splice(
      1,
      1,
      edge("author", n.key),
      edge(n.key, "critic", "out", "in", middle === "decision" ? "go" : undefined),
    );
    assert.ok(validate(g).ok);
    rejects(g, "REVIEWER_SAME_ROLE_AS_PRODUCER", { roleKeysByRevision: { produce: "dev", review: "dev" } });
  });
test("gate ports, restricted capabilities, currency and error limit", () => {
  for (const kind of ["review", "qa", "human_gate", "decision"] as const) {
    const g = linear();
    const n = node("critic", kind);
    g.nodes[1] = n;
    n.requiredCapabilities = kind === "decision" ? ["exec_test"] : ["platform_cli"];
    rejects(g, "READONLY_ROLE_WRITE_FORBIDDEN");
  }
  for (const kind of ["schema_valid", "revision_current"] as const) {
    const g = linear();
    g.nodes[0]!.entryGates = [{ kind, parameters: { port: "missing" } }];
    rejects(g, "UNKNOWN_GATE_PORT");
  }
  const g = linear();
  g.nodes[0]!.currency = "USD";
  rejects(g, "COST_CAP_REQUIRED");
  g.nodes[0]!.requiredCapabilities = ["doc_read", "doc_read"];
  rejects(g, "DUPLICATE_KEY");
  for (let i = 0; i < 80; i++) g.edges.push(edge(`missing${i}`, "author"));
  const result = validate(g);
  assert.ok(!result.ok);
  assert.equal(result.errors.length, 64);
  assert.equal(result.truncated, true);
});
test("decision CLI and direction-specific gate contracts", () => {
  const g = linear();
  g.nodes[0]!.entryGates = [{ kind: "schema_valid", parameters: { port: "out" } }];
  rejects(g, "UNKNOWN_GATE_PORT");
  g.nodes[0]!.entryGates = [];
  g.nodes[0]!.exitGates = [{ kind: "revision_current", parameters: { port: "in" } }];
  rejects(g, "UNKNOWN_GATE_PORT");
  g.nodes[0] = node("author", "decision");
  g.nodes[0].requiredCapabilities = ["platform_cli"];
  rejects(g, "READONLY_ROLE_WRITE_FORBIDDEN");
});
test("oversized graph collections are rejected before reading their elements", () => {
  for (const [field, size] of [
    ["nodes", 257],
    ["edges", 1025],
    ["inputs", 65],
    ["outputs", 65],
  ] as const) {
    const graph = linear();
    const oversized = Array(size);
    Object.defineProperty(oversized, 0, {
      get() {
        throw new Error("visited oversized collection");
      },
    });
    if (field === "nodes" || field === "edges") graph[field] = oversized;
    else graph.nodes[0]![field] = oversized;
    rejects(graph, "INVALID_SCHEMA");
  }
});
test("check all container lengths before parsing earlier nodes", () => {
  for (const oversized of ["edges", "ports"]) {
    const graph = linear();
    Object.defineProperty(graph.nodes[0]!, "owner", {
      get() {
        throw new Error("parsed before size check");
      },
    });
    if (oversized === "edges") graph.edges = Array(1025);
    else {
      graph.nodes[1]!.inputs = Array(32);
      graph.nodes[1]!.outputs = Array(33);
    }
    rejects(graph, "INVALID_SCHEMA");
  }
});
test("SHA-256 matches the standard UTF-8 vector", () => {
  assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
test("canonical hashing rejects non-JSON values", () => {
  assert.equal(canonicalizeJson({ b: { z: 0, a: 1 }, a: [2] }), '{"a":[2],"b":{"a":1,"z":0}}');
  for (const invalid of [Infinity, undefined, { u: undefined }, [NaN], new Date()])
    assert.throws(() => canonicalizeJson(invalid));
});
test("evidence qualification binds independence, verdict and revision", () => {
  const base = {
    kind: "review" as const,
    subjectRevisionId: "new",
    isIndependent: true,
    verdict: "approve",
    p0Count: 0,
  };
  assert.equal(
    qualify({
      currentRevisionId: "new",
      requiredKinds: ["review"],
      reviews: [base, { ...base, verdict: "request_changes", p0Count: 1 }],
    }).qualified,
    false,
  );
  assert.equal(
    qualify({
      currentRevisionId: "new",
      requiredKinds: ["review"],
      reviews: [base, { ...base, subjectRevisionId: "old", verdict: "request_changes", p0Count: 1 }],
    }).qualified,
    true,
  );
  const q = qualify({
    currentRevisionId: "new",
    requiredKinds: ["review", "qa"],
    reviews: [
      base,
      { ...base, kind: "qa", subjectRevisionId: "old", verdict: "fail", p0Count: 1, isIndependent: false },
    ],
  });
  assert.deepEqual(q, {
    qualified: false,
    missingKinds: ["qa"],
    disqualifiedReasons: ["STALE_REVISION", "NOT_INDEPENDENT", "HAS_P0", "NON_PASSING_VERDICT"],
  });
});
test("orthogonal stage projection and dependency cycle", () => {
  const columns = {
    backlog: "1",
    ready: "2",
    in_progress: "3",
    in_review: "4",
    waiting_acceptance: "5",
    done: "6",
  };
  assert.equal(
    projectStageToColumn({ stage: "in_review", disposition: "blocked", columns }).badge,
    "blocked",
  );
  assert.equal(
    projectStageToColumn({ stage: "ready", disposition: "blocked", columns: { ...columns, blocked: "7" } })
      .columnId,
    "7",
  );
  const dep = (a: string, b: string) => ({ upstreamTaskId: a, downstreamTaskId: b });
  assert.ok(hasDependencyCycle([dep("a", "b"), dep("b", "c")], dep("c", "a")));
  assert.ok(hasDependencyCycle([dep("a", "b"), dep("b", "a")], dep("c", "d")));
  assert.ok(!hasDependencyCycle([dep("a", "b")], dep("b", "c")));
});
test("matcher fails closed for each dispatch boundary", () => {
  const base: BackendMatchInput = {
    backendKind: "acp_runtime",
    profileDisabled: false,
    memberAuthorized: true,
    backendOnline: true,
    quotaPaused: false,
    requiredCapabilities: ["exec_test"],
    workspaceHardCeiling: ["exec_test"],
    projectNarrowedCapabilities: ["exec_test"],
    nodeGrantedCapabilities: ["exec_test"],
    backendVerifiedCapabilities: ["exec_test"],
    backendDataBoundary: "local_only",
    inputs: [{ allowedBoundaries: ["local_only"] }],
    billingOwner: { kind: "personal", userId: "me" },
    initiatorUserId: "me",
    workspaceId: "ws",
    backendSupportsHardCostCap: false,
    deadlineAt: "2030-01-01T00:00:00Z",
  };
  assert.ok(match(base, 0).ok);
  assert.deepEqual(match({ ...base, nodeGrantedCapabilities: ["doc_read", "exec_test"] }, 0), {
    ok: false,
    code: "CAPABILITY_EXCEEDS_CEILING",
  });
  assert.deepEqual(
    match({ ...base, initiatorUserId: "", billingOwner: { kind: "personal", userId: "" } }, 0),
    {
      ok: false,
      code: "BILLING_OWNER_MISMATCH",
    },
  );
  const direct = ["doc_read", "doc_write_draft", "review_structured"];
  assert.deepEqual(V2_DIRECT_API_CAPABILITIES, direct);
  for (const capability of V2_CAPABILITIES) {
    const grants = [capability];
    const allowed = direct.includes(capability);
    const result = match({
      ...base,
      backendKind: "direct_llm_api",
      requiredCapabilities: allowed ? grants : [],
      nodeGrantedCapabilities: grants,
      workspaceHardCeiling: grants,
      projectNarrowedCapabilities: grants,
      backendVerifiedCapabilities: grants,
    }, 0);
    if (allowed) assert.ok(result.ok, capability);
    else assert.deepEqual(result, { ok: false, code: "CAPABILITY_MISSING" }, capability);
  }
  for (const [change, code] of [
    [{ profileDisabled: true }, "BACKEND_DISABLED"],
    [{ memberAuthorized: false }, "FORBIDDEN"],
    [{ backendOnline: false }, "BACKEND_OFFLINE"],
    [{ quotaPaused: true }, "QUOTA_PAUSED"],
    [{ nodeGrantedCapabilities: [] }, "CAPABILITY_EXCEEDS_CEILING"],
    [{ backendVerifiedCapabilities: [] }, "CAPABILITY_MISSING"],
    [{ backendKind: "direct_llm_api" }, "CAPABILITY_MISSING"],
    [{ backendDataBoundary: null }, "DATA_BOUNDARY_DENIED"],
    [{ backendDataBoundary: "personal_cloud" }, "DATA_BOUNDARY_DENIED"],
    [{ billingOwner: { kind: "personal", userId: "them" } }, "BILLING_OWNER_MISMATCH"],
    [{ costCapMicros: 0 }, "COST_CAP_UNENFORCEABLE"],
    [{ deadlineAt: "invalid" }, "DEADLINE_EXPIRED"],
  ] as const)
    assert.deepEqual(match({ ...base, ...change }, 0), { ok: false, code });
});
