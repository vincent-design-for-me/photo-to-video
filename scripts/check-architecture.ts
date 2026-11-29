import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export type ArchitectureViolation = {
  rule: string;
  file: string;
  message: string;
};

const SOURCE_EXTS = new Set([".ts", ".tsx"]);
const IGNORED_DIRS = new Set(["node_modules", ".next", ".git", ".data", ".vercel"]);

const EDGE_SAFE_FILES = new Set([
  "middleware.ts",
  "lib/auth/middleware.ts",
  "lib/auth/paths.ts",
  "lib/auth/cookies.ts",
]);

const BROWSER_SAFE_LIB_FILES = new Set([
  "lib/jobs/types.ts",
  "lib/jobs/stale.ts",
  "lib/jobs/config.ts",
  "lib/media/mime.ts",
  "lib/async/concurrency.ts",
  "lib/observability/errors.ts",
]);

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

const FORBIDDEN_DUPLICATE_FUNCTIONS = [
  { name: "allowPreviewFallback", owner: "lib/config/env.ts" },
  { name: "sanitizeJob", owner: "lib/jobs/types.ts" },
  { name: "inferMimeType", owner: "lib/media/mime.ts" },
  { name: "extensionFor", owner: "lib/media/mime.ts" },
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

function extractModuleSpecifiers(sourceFile: ts.SourceFile): string[] {
  const specifiers: string[] = [];

  function visit(node: ts.Node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const expr = node.expression;
      const isDynamicImport = expr.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(expr) && expr.text === "require";
      if (isDynamicImport || isRequire) {
        specifiers.push(node.arguments[0].text);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return specifiers;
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
  const importedBy = new Map<string, Set<string>>();

  for (const relFile of allFiles) {
    const absPath = path.join(rootDir, relFile);
    const content = fs.readFileSync(absPath, "utf8");
    const kind = relFile.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(relFile, content, ts.ScriptTarget.ES2022, true, kind);
    const specifiers = extractModuleSpecifiers(sf);

    const localDeps: string[] = [];
    const isCoreFile = relFile.startsWith("app/") || relFile.startsWith("lib/") || relFile === "middleware.ts";

    for (const spec of specifiers) {
      const resolved = resolveLocalModule(rootDir, relFile, spec);
      if (resolved) {
        localDeps.push(resolved);
        if (!importedBy.has(resolved)) importedBy.set(resolved, new Set());
        importedBy.get(resolved)!.add(relFile);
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

      // Rule 4: Edge-safe auth/middleware files must stay free of Node/DB/Better Auth
      if (EDGE_SAFE_FILES.has(relFile)) {
        const forbiddenEdge =
          spec.startsWith("node:") ||
          spec.startsWith("better-auth") ||
          resolved?.startsWith("lib/db/") ||
          resolved?.startsWith("lib/cloudflare/") ||
          resolved?.startsWith("lib/jobs/store");
        if (forbiddenEdge) {
          violations.push({
            rule: "edge-runtime-safety",
            file: relFile,
            message: `Edge-safe file must not import "${spec}".`,
          });
        }
      }

      // Rule 5: Browser-safe lib primitives must never import node:*
      if (BROWSER_SAFE_LIB_FILES.has(relFile) && spec.startsWith("node:")) {
        violations.push({
          rule: "browser-safe-lib",
          file: relFile,
          message: `Browser-safe lib module must not import "${spec}".`,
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
    }

    if (isCoreFile) {
      coreGraph.set(relFile, localDeps);
    }

    // Rule 7: Centralized runtime env keys must only be read in lib/config/env.ts
    if (isCoreFile && relFile !== "lib/config/env.ts") {
      for (const match of content.matchAll(/process\.env\.([A-Z0-9_]+)/g)) {
        const key = match[1];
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

    // Rule 10: Prevent reintroduction of previously duplicated local helpers
    if (isCoreFile) {
      for (const { name, owner } of FORBIDDEN_DUPLICATE_FUNCTIONS) {
        if (relFile === owner) continue;
        const fnRe = new RegExp(`\\bfunction\\s+${name}\\b`);
        if (fnRe.test(content)) {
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

  // Rule 9: No orphaned non-entrypoint modules in lib/ or app/components/
  for (const relFile of [...libFiles, ...appFiles]) {
    const isCheckable = relFile.startsWith("lib/") || relFile.startsWith("app/components/");
    if (!isCheckable) continue;
    const importers = importedBy.get(relFile);
    if (!importers || importers.size === 0) {
      violations.push({
        rule: "no-orphan-modules",
        file: relFile,
        message: "Module has zero importers across app/, lib/, scripts/, and test/.",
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
