import { globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { allExtensions, cruise, format } from "dependency-cruiser";
import config from "../.dependency-cruiser.cjs";

// Resolve package exports to the corresponding TS sources, even on a clean
// checkout. Following dist/ would split one module into two different nodes.
function workspaceAliases() {
  const alias = {};
  for (const file of globSync([
    "packages/*/package.json",
    "apps/api/package.json",
  ])) {
    const {
      name,
      exports: entries,
      main,
    } = JSON.parse(readFileSync(file, "utf8"));
    const exports = entries?.["."] ? entries : { ".": entries ?? main };
    for (const [key, value] of Object.entries(exports)) {
      const target =
        typeof value === "string" ? value : (value?.import ?? value?.default);
      if (!target) continue;
      const source = target.replace(/^\.\/dist\//, "./src/");
      alias[name + key.slice(1) + "$"] = resolve(dirname(file), source);
    }
  }
  return alias;
}

// Reuse the parser pinned to dependency-cruiser for symbol-level checks.
const ts = createRequire(import.meta.resolve("dependency-cruiser"))(
  "typescript",
);

// Only explicit reads may cross the platform facade. A namespace, import()
// or export * would also make invokePlatformCommand available.
function checkReadModels(modules) {
  const root = "apps/api/src/enoia-modules/";
  const reads = new Set(["readPlatformConfig", "platformTrace"]);
  const violations = [];
  for (const { source, dependencies } of modules) {
    if (!source.startsWith(root + "read-models/")) continue;
    for (const dep of dependencies) {
      if (
        dep.resolved !== root + "platform/index.ts" ||
        dep.dependencyTypes.includes("type-only")
      )
        continue;
      const file = ts.createSourceFile(
        source,
        readFileSync(source, "utf8"),
        ts.ScriptTarget.Latest,
      );
      const imports = file.statements.filter(
        (s) => s.moduleSpecifier?.text === dep.module,
      );
      const allowed = imports.every(
        ({ importClause, exportClause, isTypeOnly }) => {
          if (isTypeOnly || importClause?.isTypeOnly) return true;
          const names = importClause?.namedBindings ?? exportClause;
          return (
            !importClause?.name &&
            names?.elements?.every(
              (n) => n.isTypeOnly || reads.has((n.propertyName ?? n.name).text),
            )
          );
        },
      );
      if (
        dep.dynamic ||
        dep.moduleSystem !== "es6" ||
        !imports.length ||
        !allowed
      ) {
        violations.push(`read-models-readonly: ${source} → ${dep.resolved}`);
      }
    }
  }
  return violations;
}

// Bind local names without resolving imports or loading ambient DOM declarations.
function checkFetch(files) {
  const program = ts.createProgram(files, {
    noLib: true,
    noResolve: true,
    types: [],
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    moduleDetection: ts.ModuleDetectionKind.Force,
  });
  const checker = program.getTypeChecker();
  function globalIdentifier(node, names) {
    return (
      ts.isIdentifier(node) &&
      names.includes(node.text) &&
      !checker.getSymbolAtLocation(node)?.declarations?.length
    );
  }
  function isGlobalFetch(node) {
    const target = ts.skipOuterExpressions(node);
    if (globalIdentifier(target, ["fetch"])) return true;
    if (
      !ts.isPropertyAccessExpression(target) &&
      !ts.isElementAccessExpression(target)
    )
      return false;
    const name = ts.isPropertyAccessExpression(target)
      ? target.name
      : target.argumentExpression;
    return (
      name.text === "fetch" &&
      globalIdentifier(ts.skipOuterExpressions(target.expression), [
        "window",
        "globalThis",
        "self",
      ])
    );
  }
  const violations = [];
  for (const file of program.getSourceFiles()) {
    function visit(node) {
      if (ts.isCallExpression(node) && isGlobalFetch(node.expression)) {
        const { line } = file.getLineAndCharacterOfPosition(
          node.getStart(file),
        );
        violations.push(
          `web-components-no-fetch: ${file.fileName}:${line + 1} → fetch`,
        );
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return violations;
}

for (const extension of [".ts", ".tsx"]) {
  if (
    !allExtensions.some((ext) => ext.available && ext.extension === extension)
  ) {
    throw new Error(`dependency-cruiser cannot analyze ${extension} files`);
  }
}
const { output } = await cruise(
  ["apps/api", "apps/web", "packages"],
  {
    ...config.options,
    validate: true,
    ruleSet: { forbidden: config.forbidden },
  },
  {
    alias: workspaceAliases(),
    extensionAlias: {
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
      ".cjs": [".cts", ".cjs"],
    },
  },
);
const report = await format(output, { outputType: "err" });
const components = new RegExp(
  config.forbidden.find((rule) => rule.name === "web-components-no-fetch").from
    .path,
);
const violations = [
  ...checkReadModels(output.modules),
  ...checkFetch(
    output.modules
      .map(({ source }) => source)
      .filter((path) => components.test(path)),
  ),
];
if (report.exitCode || !violations.length) process.stdout.write(report.output);
for (const violation of violations) console.error(violation);
if (report.exitCode || violations.length) process.exitCode = 1;
