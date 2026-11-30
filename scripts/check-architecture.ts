import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import ts from "typescript";

export type ArchitectureViolation = {
  rule: string;
  file: string;
  message: string;
};

type ModuleImport = {
  specifier: string;
  typeOnly: boolean;
};

const SOURCE_EXTS = new Set([".ts", ".tsx"]);
const IGNORED_DIRS = new Set(["node_modules", ".next", ".git", ".data", ".vercel"]);

const NODE_BUILTINS = new Set<string>([
  ...builtinModules,
  ...builtinModules.map((mod) => (mod.startsWith("node:") ? mod : `node:${mod}`)),
]);

const EDGE_ROOT_FILES = new Set([
  "middleware.ts",
  "lib/auth/middleware.ts",
  "lib/auth/paths.ts",
  "lib/auth/cookies.ts",
]);

const SERVER_ONLY_LOCAL_PREFIXES = [
  "lib/db/",
  "lib/cloudflare/",
  "lib/auth/server.ts",
  "lib/auth/session.ts",
  "lib/jobs/store",
  "lib/jobs/storage.ts",
];

const APP_FORBIDDEN_PERSISTENCE_TARGETS = [
  "lib/jobs/store.d1.ts",
  "lib/jobs/store.local.ts",
  "lib/db/",
  "lib/cloudflare/d1.ts",
];

const CENTRALIZED_ENV_KEYS = new Set([
  "IMAGE_PHASE_CONCURRENCY",
  "VIDEO_PHASE_CONCURRENCY",
  "INNGEST_JOB_CONCURRENCY",
  "JUDGE_CONCURRENCY",
  "JUDGE_THRESHOLD",
  "FFMPEG_CONCURRENCY",
  "FFMPEG_THREADS",
  "FFMPEG_TIMEOUT_MS",
  "KLING_POLL_ATTEMPTS",
  "KLING_POLL_INTERVAL_MS",
  "JOB_STALE_RUNNING_MS",
  "JOB_STALE_REGEN_MS",
  "ALLOW_PREVIEW_FALLBACK",
]);

const CANONICAL_HELPERS = [
  { name: "allowPreviewFallback", owner: "lib/config/env.ts" },
  { name: "isPreviewFallbackAllowed", owner: "lib/config/env.ts" },
  { name: "sanitizeJob", owner: "lib/jobs/types.ts" },
  { name: "toPublicJob", owner: "lib/jobs/types.ts" },
  { name: "toJobDetailPayload", owner: "lib/jobs/types.ts" },
  { name: "inferMimeType", owner: "lib/media/mime.ts" },
  { name: "inferImageMimeType", owner: "lib/media/mime.ts" },
  { name: "extensionFor", owner: "lib/media/mime.ts" },
  { name: "extensionForImage", owner: "lib/media/mime.ts" },
  { name: "pollAsyncVideoTask", owner: "lib/providers/videoCommon.ts" },
  { name: "serveJobMediaResponse", owner: "lib/http/mediaResponse.ts" },
  { name: "formatErrorMessage", owner: "lib/observability/errors.ts" },
];

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

function walkTsFiles(rootDir: string, relDir: string, out: string[] = []): string[] {
  const absDir = path.join(rootDir, relDir);
  if (!fs.existsSync(absDir)) return out;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const relPath = relDir ? path.join(relDir, entry.name) : entry.name;
    if (entry.isDirectory()) {
      walkTsFiles(rootDir, relPath, out);
    } else if (SOURCE_EXTS.has(path.extname(entry.name))) {
      out.push(toPosix(relPath));
    }
  }
  return out;
}

function hasUseClientDirective(sf: ts.SourceFile): boolean {
  for (const stmt of sf.statements) {
    if (ts.isExpressionStatement(stmt) && ts.isStringLiteral(stmt.expression)) {
      if (stmt.expression.text === "use client") return true;
      continue;
    }
    break;
  }
  return false;
}

function getStaticStringValue(node: ts.Node | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function isTypeOnlyImportDeclaration(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return false; // side-effect import `import "./x"` is runtime
  if (clause.isTypeOnly) return true;
  if (clause.name) return false;
  if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
    return (
      clause.namedBindings.elements.length > 0 &&
      clause.namedBindings.elements.every((el) => el.isTypeOnly)
    );
  }
  return false;
}

function isTypeOnlyExportDeclaration(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return true;
  if (node.exportClause && ts.isNamedExports(node.exportClause)) {
    return (
      node.exportClause.elements.length > 0 &&
      node.exportClause.elements.every((el) => el.isTypeOnly)
    );
  }
  return false;
}

function extractModuleImports(sourceFile: ts.SourceFile): ModuleImport[] {
  const imports: ModuleImport[] = [];

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      const spec = getStaticStringValue(node.moduleSpecifier);
      if (spec) {
        imports.push({ specifier: spec, typeOnly: isTypeOnlyImportDeclaration(node) });
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const spec = getStaticStringValue(node.moduleSpecifier);
      if (spec) {
        imports.push({ specifier: spec, typeOnly: isTypeOnlyExportDeclaration(node) });
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      const spec = getStaticStringValue(node.moduleReference.expression);
      if (spec) {
        imports.push({ specifier: spec, typeOnly: node.isTypeOnly });
      }
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const spec = getStaticStringValue(node.argument.literal);
      if (spec) {
        imports.push({ specifier: spec, typeOnly: true });
      }
    } else if (ts.isCallExpression(node) && node.arguments.length === 1) {
      const spec = getStaticStringValue(node.arguments[0]);
      if (spec) {
        const expr = node.expression;
        const isDynamicImport = expr.kind === ts.SyntaxKind.ImportKeyword;
        const isRequire = ts.isIdentifier(expr) && expr.text === "require";
        if (isDynamicImport || isRequire) {
          imports.push({ specifier: spec, typeOnly: false });
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return imports;
}

function isProcessEnvExpression(node: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "process" &&
    node.name.text === "env"
  );
}

function extractProcessEnvKeys(sourceFile: ts.SourceFile): string[] {
  const keys: string[] = [];

  function visit(node: ts.Node) {
    if (ts.isPropertyAccessExpression(node) && isProcessEnvExpression(node.expression)) {
      keys.push(node.name.text);
    } else if (ts.isElementAccessExpression(node) && isProcessEnvExpression(node.expression)) {
      const key = getStaticStringValue(node.argumentExpression);
      if (key) keys.push(key);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      isProcessEnvExpression(node.initializer)
    ) {
      for (const el of node.name.elements) {
        if (el.propertyName) {
          if (ts.isIdentifier(el.propertyName)) keys.push(el.propertyName.text);
          else {
            const literalKey = getStaticStringValue(el.propertyName);
            if (literalKey) keys.push(literalKey);
          }
        } else if (ts.isIdentifier(el.name)) {
          keys.push(el.name.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return keys;
}

function extractDeclaredHelperNames(sourceFile: ts.SourceFile): string[] {
  const names: string[] = [];

  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name) {
      names.push(node.name.text);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      names.push(node.name.text);
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return names;
}

function resolveLocalModule(rootDir: string, fromRel: string, spec: string): string | null {
  let candidateBase: string;
  if (spec.startsWith("@/")) {
    candidateBase = spec.slice(2);
  } else if (spec.startsWith(".")) {
    candidateBase = toPosix(path.normalize(path.join(path.dirname(fromRel), spec)));
  } else {
    return null;
  }

  const candidates = [
    candidateBase,
    `${candidateBase}.ts`,
    `${candidateBase}.tsx`,
    `${candidateBase}/index.ts`,
    `${candidateBase}/index.tsx`,
  ];

  for (const rel of candidates) {
    const abs = path.join(rootDir, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      return toPosix(rel);
    }
  }
  return null;
}

function findCycles(graph: Map<string, string[]>): string[][] {
  const visited = new Set<string>();
  const active = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  function dfs(node: string) {
    visited.add(node);
    active.add(node);
    stack.push(node);

    for (const dep of graph.get(node) ?? []) {
      if (!visited.has(dep)) {
        dfs(dep);
      } else if (active.has(dep)) {
        const startIdx = stack.indexOf(dep);
        cycles.push([...stack.slice(startIdx), dep]);
      }
    }

    stack.pop();
    active.delete(node);
  }

  for (const node of graph.keys()) {
    if (!visited.has(node)) dfs(node);
  }
  return cycles;
}

function isServerOnlyLocalPath(relPath: string): boolean {
  return SERVER_ONLY_LOCAL_PREFIXES.some((prefix) =>
    prefix.endsWith("/") ? relPath.startsWith(prefix) : relPath === prefix || relPath.startsWith(prefix)
  );
}

export function runArchitectureChecks(rootDir = process.cwd()): ArchitectureViolation[] {
  const violations: ArchitectureViolation[] = [];

  const appFiles = walkTsFiles(rootDir, "app");
  const libFiles = walkTsFiles(rootDir, "lib");
  const scriptFiles = walkTsFiles(rootDir, "scripts");
  const testFiles = walkTsFiles(rootDir, "test");
  const rootConfigFiles = ["middleware.ts", "next.config.ts", "drizzle.config.ts"].filter((f) =>
    fs.existsSync(path.join(rootDir, f))
  );

  const allFiles = [...appFiles, ...libFiles, ...scriptFiles, ...testFiles, ...rootConfigFiles];
  const coreGraph = new Map<string, string[]>();
  const runtimeLocalGraph = new Map<string, string[]>();
  const runtimeExternalSpecs = new Map<string, string[]>();
  const nonTestImportedBy = new Map<string, Set<string>>();
  const clientRoots = new Set<string>();

  for (const relFile of allFiles) {
    const absPath = path.join(rootDir, relFile);
    const content = fs.readFileSync(absPath, "utf8");
    const kind = relFile.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(relFile, content, ts.ScriptTarget.ES2022, true, kind);
    const imports = extractModuleImports(sf);

    const isTestFile = relFile.startsWith("test/");
    const isCoreFile =
      relFile.startsWith("app/") || relFile.startsWith("lib/") || relFile === "middleware.ts";

    if (isCoreFile && hasUseClientDirective(sf)) {
      clientRoots.add(relFile);
    }

    const localDeps: string[] = [];
    const runtimeLocals: string[] = [];
    const runtimeExternals: string[] = [];

    for (const { specifier: spec, typeOnly } of imports) {
      const resolved = resolveLocalModule(rootDir, relFile, spec);
      if (resolved) {
        localDeps.push(resolved);
        if (!typeOnly) runtimeLocals.push(resolved);
        if (!isTestFile) {
          if (!nonTestImportedBy.has(resolved)) nonTestImportedBy.set(resolved, new Set());
          nonTestImportedBy.get(resolved)!.add(relFile);
        }
      } else if (!typeOnly) {
        runtimeExternals.push(spec);
      }

      // Rule 2: lib/jobs/types.ts must remain a 0-import pure leaf module
      if (relFile === "lib/jobs/types.ts") {
        violations.push({
          rule: "pure-domain-leaf",
          file: relFile,
          message: `lib/jobs/types.ts must not import "${spec}" — keep it a zero-import leaf module.`,
        });
      }

      // Rule 3: lib/ must never import app/
      if (relFile.startsWith("lib/") && (spec.startsWith("@/app/") || resolved?.startsWith("app/"))) {
        violations.push({
          rule: "layer-direction",
          file: relFile,
          message: `lib/ module must not depend on app/ ("${spec}").`,
        });
      }

      // Rule 6: No deep relative imports (../../) inside app/
      if (relFile.startsWith("app/") && spec.startsWith("../../")) {
        violations.push({
          rule: "alias-imports-in-app",
          file: relFile,
          message: `Use "@/" path alias instead of deep relative import "${spec}".`,
        });
      }

      // Rule 11: app/ must go through lib/jobs/store.ts instead of direct DB/adapter imports
      if (
        relFile.startsWith("app/") &&
        resolved &&
        APP_FORBIDDEN_PERSISTENCE_TARGETS.some((target) =>
          target.endsWith("/") ? resolved.startsWith(target) : resolved === target
        )
      ) {
        violations.push({
          rule: "store-boundary",
          file: relFile,
          message: `app/ must interact with job persistence through "@/lib/jobs/store" instead of importing "${resolved}" directly.`,
        });
      }
    }

    if (isCoreFile) {
      coreGraph.set(relFile, localDeps);
    }
    runtimeLocalGraph.set(relFile, runtimeLocals);
    runtimeExternalSpecs.set(relFile, runtimeExternals);

    // Rule 7: Centralized runtime env keys must only be read in lib/config/env.ts (AST-verified)
    if (isCoreFile && relFile !== "lib/config/env.ts") {
      for (const key of extractProcessEnvKeys(sf)) {
        if (CENTRALIZED_ENV_KEYS.has(key)) {
          violations.push({
            rule: "env-config-ssot",
            file: relFile,
            message: `Read process.env.${key} through lib/config/env.ts instead of directly.`,
          });
        }
      }
    }

    // Rule 8: Zero legacy Supabase references in app/ or lib/
    if ((relFile.startsWith("app/") || relFile.startsWith("lib/")) && /\bsupabase\b/i.test(content)) {
      violations.push({
        rule: "no-legacy-supabase",
        file: relFile,
        message: "Found legacy Supabase reference; production uses Cloudflare D1, R2, and Better Auth.",
      });
    }

    // Rule 10: Prevent reintroduction of canonical or previously duplicated local helpers (AST-verified)
    if (isCoreFile) {
      const declared = new Set(extractDeclaredHelperNames(sf));
      for (const { name, owner } of CANONICAL_HELPERS) {
        if (relFile === owner) continue;
        if (declared.has(name)) {
          violations.push({
            rule: "no-duplicate-helper",
            file: relFile,
            message: `Do not redefine ${name}(); import the canonical implementation from ${owner}.`,
          });
        }
      }
    }
  }

  // Rule 1: Zero circular dependencies in app/ + lib/ + middleware.ts
  for (const cycle of findCycles(coreGraph)) {
    violations.push({
      rule: "no-circular-dependencies",
      file: cycle[0],
      message: `Circular dependency detected: ${cycle.join(" -> ")}`,
    });
  }

  // Rule 4: Transitive Edge-runtime safety from Edge middleware & Edge-safe auth helpers
  function checkTransitiveSafety(
    roots: Iterable<string>,
    rule: string,
    isForbiddenExternal: (spec: string) => boolean,
    isForbiddenLocal: (rel: string) => boolean
  ) {
    for (const root of roots) {
      if (!runtimeLocalGraph.has(root)) continue;
      const visited = new Set<string>([root]);
      const queue: Array<{ file: string; trail: string[] }> = [{ file: root, trail: [root] }];

      while (queue.length > 0) {
        const { file, trail } = queue.shift()!;
        for (const ext of runtimeExternalSpecs.get(file) ?? []) {
          if (isForbiddenExternal(ext)) {
            violations.push({
              rule,
              file: root,
              message: `Transitive runtime import reaches forbidden module "${ext}" via ${trail.join(" -> ")}.`,
            });
          }
        }
        for (const next of runtimeLocalGraph.get(file) ?? []) {
          if (isForbiddenLocal(next)) {
            violations.push({
              rule,
              file: root,
              message: `Transitive runtime import reaches server-only module "${next}" via ${[...trail, next].join(" -> ")}.`,
            });
            continue;
          }
          if (!visited.has(next)) {
            visited.add(next);
            queue.push({ file: next, trail: [...trail, next] });
          }
        }
      }
    }
  }

  checkTransitiveSafety(
    EDGE_ROOT_FILES,
    "edge-runtime-safety",
    (spec) => NODE_BUILTINS.has(spec) || spec.startsWith("better-auth"),
    (rel) => isServerOnlyLocalPath(rel)
  );

  // Rule 5: Transitive client-bundle safety from every `"use client"` component/hook
  checkTransitiveSafety(
    clientRoots,
    "client-bundle-safety",
    (spec) => NODE_BUILTINS.has(spec),
    (rel) => isServerOnlyLocalPath(rel)
  );

  // Rule 9: No orphaned non-entrypoint modules in lib/ or app/components/ (must have a non-test importer)
  for (const relFile of [...libFiles, ...appFiles]) {
    const isCheckable = relFile.startsWith("lib/") || relFile.startsWith("app/components/");
    if (!isCheckable) continue;
    const importers = nonTestImportedBy.get(relFile);
    if (!importers || importers.size === 0) {
      violations.push({
        rule: "no-orphan-modules",
        file: relFile,
        message: "Module has zero non-test importers across app/, lib/, scripts/, and root configs.",
      });
    }
  }

  return violations;
}

// Allow direct CLI invocation via `npm run check:arch`
const isDirectCli =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.join("scripts", "check-architecture.ts"));

if (isDirectCli) {
  const violations = runArchitectureChecks();
  if (violations.length > 0) {
    console.error(`Architecture check failed with ${violations.length} violation(s):`);
    for (const v of violations) {
      console.error(`  [${v.rule}] ${v.file}: ${v.message}`);
    }
    process.exit(1);
  }
  console.log("Architecture checks passed: 0 violations.");
}
