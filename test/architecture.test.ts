import test from "node:test";
import assert from "node:assert/strict";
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
