// §7.1 of docs/engineering/enoia-engineering-implementation-v2.md.
const modules = "^apps/api/src/enoia-modules/";
const features = "^apps/web/src/features/";
const dag = [
  "platform",
  "catalog",
  "knowledge",
  "task-flow",
  "dispatch|review",
  "chat|quality-release",
];
const checked = ["^packages/", modules, features];
const index = "[^/]+/index\\.ts$";
const error = (name, from, to) => ({ name, severity: "error", from, to });

// Frozen MCP uses register → get-current-user → (type only) register.
// A self-import, third file or change in import kind is still forbidden.
const register = "^packages/mcp/src/tools/register\\.ts$";
const currentUser = "^packages/mcp/src/tools/get-current-user\\.ts$";

module.exports = {
  forbidden: [
    error(
      "no-circular",
      { path: checked },
      {
        circular: true,
        via: { pathNot: register + "|" + currentUser },
      },
    ),
    ...[register, currentUser].map((path) =>
      error("no-circular", { path }, { path }),
    ),
    error(
      "no-circular",
      { path: currentUser },
      {
        circular: true,
        dependencyTypesNot: ["type-only"],
      },
    ),
    error(
      "no-circular",
      { path: register },
      {
        circular: true,
        dependencyTypes: ["type-only"],
      },
    ),
    error(
      "apps-no-cross-import",
      { path: "^apps/(api|web)/" },
      {
        path: "^(apps|@kaneo)/(api|web)(/|$)",
        pathNot: "^(apps|@kaneo)/$1(/|$)",
      },
    ),
    error(
      "pure-packages-no-infra",
      {
        path: "^packages/(contracts|protocol|workflow-engine|workspace-adapter)/",
      },
      {
        path: "(^|(^|/)node_modules/)(@types/)?(drizzle-orm|pg|hono|express|react)(/|$)",
      },
    ),
    error(
      "module-facade-only",
      { path: modules + "([^/]+)/" },
      {
        path: modules,
        pathNot: [modules + "$1/", modules + index],
      },
    ),
    // knowledge → catalog is the explicit L0.5 exception in §3.1.
    ...dag.map((group, rank) =>
      error(
        "module-layer-direction",
        {
          path: modules + "(" + group + ")/",
        },
        {
          path: modules + "(" + dag.slice(rank).join("|") + ")/",
          pathNot: modules + "$1/",
        },
      ),
    ),
    error(
      "read-models-readonly",
      {
        pathNot: [
          modules + "(chat|read-models)/",
          "^apps/api/src/routes\\.ts$",
          "^apps/api/src/.*/routes\\.ts$",
        ],
      },
      { path: modules + "read-models/" },
    ),
    // The mixed platform facade is checked by export name in check-arch.mjs.
    error(
      "read-models-readonly",
      { path: modules + "read-models/" },
      {
        path: [
          modules,
          "^apps/api/src/enoia/(commands|v2-commands|v2-command-gateway|v2-command-common|v2-project-writer|service|acceptance-service|delivery-service)\\.ts$",
        ],
        pathNot: [modules + "read-models/", modules + "platform/index\\.ts$"],
        dependencyTypesNot: ["type-only"],
      },
    ),
    error(
      "web-feature-isolation",
      { path: features + "([^/]+)/" },
      {
        path: [features, "^apps/web/src/components/(kanban-board|v2)(/|\\.|$)"],
        pathNot: [features + "$1/", features + index],
      },
    ),
    // scripts/check-arch.mjs also checks the same files for global fetch calls.
    error(
      "web-components-no-fetch",
      {
        path: features + "[^/]+/(components/|[^/]*Page\\.tsx$)",
      },
      {
        path: [
          "^apps/web/src/shared/api-client(/|\\.|$)",
          features + "[^/]+/api\\.ts$",
        ],
      },
    ),
  ],
  options: {
    tsConfig: { fileName: "apps/web/tsconfig.json" },
    tsPreCompilationDeps: true,
    doNotFollow: "(^|/)node_modules(/|$)",
    exclude: "^(apps/(api|web)|packages/[^/]+)/(dist|coverage|build)(/|$)",
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["types", "import", "node", "default"],
    },
  },
};
