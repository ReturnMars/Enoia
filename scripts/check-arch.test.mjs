import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("./check-arch.mjs", import.meta.url));
const api = "apps/api/src/enoia-modules/";
const features = "apps/web/src/features/";
const contracts = "packages/contracts/src/index.ts";

// Run the production entry in an isolated workspace. Never add a broken
// import to a developer's real files, even temporarily.
function check(files, rule) {
  const cwd = mkdtempSync(join(tmpdir(), "enoia-arch-"));
  try {
    const sources = {
      "apps/web/tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "@/*": ["./src/*"] } },
      }),
      "apps/web/src/main.tsx": "export const web = true",
      "apps/api/src/index.ts": "export const api = true",
      "packages/contracts/package.json": JSON.stringify({
        name: "@enoia/contracts",
        exports: { ".": { default: "./dist/index.js" } },
      }),
      [contracts]: "export type Receipt = string",
      ...files,
    };
    for (const [path, source] of Object.entries(sources)) {
      const file = join(cwd, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, source);
    }
    const result = spawnSync(process.execPath, [entry], {
      cwd,
      encoding: "utf8",
    });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    assert.equal(result.status, rule ? 1 : 0, output);
    if (rule) assert.match(output, new RegExp(rule), output);
    return output;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("facades, knowledge → catalog, read consumers, feature hooks and shadowed fetch are allowed", () => {
  check({
    [api + "knowledge/index.ts"]: 'export * from "../catalog"',
    [api + "catalog/index.ts"]: 'export * from "./service"',
    [api + "catalog/service.ts"]:
      'import type { Receipt } from "@enoia/contracts"',
    [api + "catalog/routes.ts"]: 'import "../read-models"',
    [api + "chat/service.ts"]: 'import "../read-models"',
    [api + "read-models/index.ts"]: "export {}",
    [features + "list/index.ts"]: "export {}",
    [features + "cards/hooks.ts"]: 'import "@/features/list"',
    [features + "cards/components/Card.tsx"]: `
      import "../hooks";
      // fetch("/ignored")
      const help = "window.fetch('/ignored')";
      function render(fetch: () => string) { return <p>{fetch()}</p> }
      client.fetch();
    `,
  });
});

test("no-circular resolves workspace exports and .js references to TS sources", () => {
  check(
    {
      [contracts]: 'import "./nested.js"',
      "packages/contracts/src/nested.ts": 'import "@enoia/contracts"',
    },
    "no-circular",
  );
});

test("no-circular rejects new type-only cycles", () => {
  check(
    {
      [contracts]: 'export type { Value } from "./types"',
      "packages/contracts/src/types.ts":
        'import type { Receipt } from "./index"',
    },
    "no-circular",
  );
});

test("the frozen MCP type edge cannot become a value import or exempt other cycles", () => {
  const output = check(
    {
      "packages/mcp/src/tools/register.ts": 'import "./get-current-user.js"',
      "packages/mcp/src/tools/get-current-user.ts": 'import "./register.js"',
      "packages/runtime-daemon/src/index.ts": 'import "./worktree"',
      "packages/runtime-daemon/src/worktree.ts":
        'import type { Event } from "./index"',
    },
    "no-circular",
  );
  assert.match(output, /get-current-user\.ts/);
  assert.match(output, /worktree\.ts/);
});

test("MCP cannot reverse the type edge or add a third file to its cycle", () => {
  const register = "packages/mcp/src/tools/register.ts";
  const currentUser = "packages/mcp/src/tools/get-current-user.ts";
  check(
    {
      [register]: 'import type { User } from "./get-current-user.js"',
      [currentUser]: 'import "./register.js"',
    },
    "no-circular",
  );
  check(
    {
      [register]: 'import "./get-current-user.js"',
      [currentUser]: 'import type { User } from "./helper.js"',
      "packages/mcp/src/tools/helper.ts": 'import "./register.js"',
    },
    "no-circular",
  );
});

const mcpPair = {
  "packages/mcp/src/tools/register.ts":
    'import "./get-current-user.js"; export type User = string;',
  "packages/mcp/src/tools/get-current-user.ts":
    'import type { User } from "./register.js"; export type Self = User;',
};

test("the frozen MCP pair only allows its existing cross-file imports", () => {
  check(mcpPair);
});

for (const [name, selfImport] of [
  ["register", 'import "./register.js"'],
  [
    "get-current-user",
    'import type { Self as Alias } from "./get-current-user.js"',
  ],
]) {
  test(`MCP self-import in ${name} is a cycle`, () => {
    const file = `packages/mcp/src/tools/${name}.ts`;
    const output = check(
      { ...mcpPair, [file]: mcpPair[file] + selfImport },
      "no-circular",
    );
    assert.ok(output.includes(file), output);
  });
}

test("apps-no-cross-import also covers type imports", () => {
  check(
    { "apps/web/src/main.tsx": 'import type { api } from "../../api/src"' },
    "apps-no-cross-import",
  );
});

test("pure-packages-no-infra catches installed modules and subpaths", () => {
  const output = check(
    {
      [contracts]: 'import "pg"; import "drizzle-orm/node-postgres"',
      "node_modules/pg/index.js": "module.exports = {}",
    },
    "pure-packages-no-infra",
  );
  assert.match(output, /node_modules\/pg\/index\.js/);
  assert.match(output, /drizzle-orm\/node-postgres/);
});

test("module-facade-only catches deep imports even in a valid direction", () => {
  check(
    {
      [api + "dispatch/service.ts"]: 'import "../task-flow/internal/split"',
      [api + "task-flow/internal/split.ts"]: "export {}",
    },
    "module-facade-only",
  );
});

test("module-layer-direction rejects upward and peer imports through index.ts", () => {
  const output = check(
    {
      [api + "platform/service.ts"]: 'import "../dispatch"',
      [api + "dispatch/index.ts"]: 'import "../review"',
      [api + "review/index.ts"]: "export {}",
    },
    "module-layer-direction",
  );
  assert.match(output, /platform\/service/);
  assert.match(output, /review\/index/);
});

test("read-models-readonly rejects a write service consuming read-models", () => {
  check(
    {
      [api + "task-flow/service.ts"]: 'import "../read-models"',
      [api + "read-models/index.ts"]: "export {}",
    },
    "read-models-readonly",
  );
});

const readModel = api + "read-models/query.ts";
const platform = api + "platform/index.ts";
const gateway = "apps/api/src/enoia/v2-command-gateway.ts";

test("read-models can use query inputs, platform reads and explicit types", () => {
  check({
    [readModel]: `
      import { readPlatformConfig as readConfig, type TraceEnvironment } from "../platform";
      import type { Principal } from "../../enoia/v2-command-gateway";
      import { db } from "../../database";
      import { tasks } from "../../database/schema";
      export const list = () => db.select().from(tasks);
    `,
    [platform]:
      "export const readPlatformConfig = () => ({}); export type TraceEnvironment = {}",
    [gateway]: "export type Principal = {}",
    "apps/api/src/database/index.ts": "export const db = {}",
    "apps/api/src/database/schema.ts": "export const tasks = {}",
  });
});

test("read-models cannot import a legacy command gateway or a write domain", () => {
  const output = check(
    {
      [readModel]: `
        import { invokePhaseACommand } from "../../enoia/v2-command-gateway";
        import { completeTask } from "../task-flow";
      `,
      [gateway]: "export function invokePhaseACommand() {}",
      [api + "task-flow/index.ts"]: 'export { completeTask } from "./service"',
      [api + "task-flow/service.ts"]: "export function completeTask() {}",
    },
    "read-models-readonly",
  );
  assert.match(output, /v2-command-gateway\.ts/);
  assert.match(output, /task-flow\/index\.ts/);
});

test("read-models cannot acquire platform commands through a named alias or namespace", () => {
  for (const statement of [
    'import { invokePlatformCommand as run } from "../platform"',
    'import * as platform from "../platform"',
    'export * from "../platform"',
    'const platform = import("../platform")',
  ]) {
    check(
      {
        [readModel]: statement,
        [platform]: "export function invokePlatformCommand() {}",
      },
      "read-models-readonly",
    );
  }
});

test("web-feature-isolation resolves @ aliases into private and frozen files", () => {
  const output = check(
    {
      [features + "cards/hooks.ts"]:
        'import "@/features/list/hooks"; import "@/components/kanban-board"',
      [features + "list/hooks.ts"]: "export {}",
      "apps/web/src/components/kanban-board/index.tsx": "export {}",
    },
    "web-feature-isolation",
  );
  assert.match(output, /list\/hooks/);
  assert.match(output, /kanban-board/);
});

test("web-components-no-fetch catches shared API client imports", () => {
  check(
    {
      [features + "cards/components/Card.tsx"]: 'import "@/shared/api-client"',
      "apps/web/src/shared/api-client/index.ts": "export {}",
    },
    "web-components-no-fetch",
  );
});

test("web-components-no-fetch catches direct calls without any client import", () => {
  const output = check(
    {
      [features + "cards/components/Card.tsx"]:
        'fetch("/a"); window.fetch("/b")',
      [features + "cards/CardsPage.tsx"]: 'globalThis["fetch"]?.("/c")',
    },
    "web-components-no-fetch",
  );
  assert.equal(output.match(/web-components-no-fetch/g)?.length, 3, output);
});
