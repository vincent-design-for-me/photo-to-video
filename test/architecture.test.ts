import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runArchitectureChecks } from "../scripts/check-architecture";

test("codebase satisfies all automated architecture invariants", () => {
  const violations = runArchitectureChecks();
  assert.deepEqual(
    violations,
    [],
    `Architecture violations found:\n${violations
      .map((v) => `  [${v.rule}] ${v.file}: ${v.message}`)
      .join("\n")}`
  );
});

test("architecture checker catches transitive client leaks, store bypasses, AST env reads, and helper duplicates", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "p2v-arch-check-"));
  try {
    await mkdir(path.join(tmpDir, "app", "components"), { recursive: true });
    await mkdir(path.join(tmpDir, "lib", "jobs"), { recursive: true });
    await mkdir(path.join(tmpDir, "test"), { recursive: true });

    await writeFile(
      path.join(tmpDir, "lib", "jobs", "store.d1.ts"),
      `export const db = true;\n`
    );
    await writeFile(
      path.join(tmpDir, "lib", "helper.ts"),
      `import fs from "fs";\nexport const read = () => fs.existsSync(".");\n`
    );
    await writeFile(
      path.join(tmpDir, "lib", "orphan.ts"),
      `export const unusedInProd = 1;\n`
    );
    await writeFile(
      path.join(tmpDir, "test", "orphan.test.ts"),
      `import { unusedInProd } from "../lib/orphan";\nvoid unusedInProd;\n`
    );
    await writeFile(
      path.join(tmpDir, "app", "components", "Widget.tsx"),
      `"use client";\nimport { read } from "@/lib/helper";\nimport { db } from "@/lib/jobs/store.d1";\nconst { ALLOW_PREVIEW_FALLBACK } = process.env;\nconst toPublicJob = () => null;\nexport function Widget() { return String(read()) + String(db) + String(ALLOW_PREVIEW_FALLBACK) + String(toPublicJob()); }\n`
    );
    await writeFile(
      path.join(tmpDir, "app", "page.tsx"),
      `import { Widget } from "@/app/components/Widget";\nexport default function Page() { return Widget(); }\n`
    );

    const violations = runArchitectureChecks(tmpDir);
    const rules = new Set(violations.map((v) => v.rule));

    assert.ok(rules.has("client-bundle-safety"), "expected client-bundle-safety violation");
    assert.ok(rules.has("store-boundary"), "expected store-boundary violation");
    assert.ok(rules.has("env-config-ssot"), "expected env-config-ssot violation");
    assert.ok(rules.has("no-duplicate-helper"), "expected no-duplicate-helper violation");
    assert.ok(rules.has("no-orphan-modules"), "expected no-orphan-modules violation for test-only lib module");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
