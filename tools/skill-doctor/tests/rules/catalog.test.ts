import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runDoctor } from "../../src/engine.ts";

function withTempRepo(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "skill-doctor-cat-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeSkillAt(rootDir: string, skillName: string, desc: string, extraFm = ""): void {
  const dir = join(rootDir, skillName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: ${skillName}\ndescription: "${desc}"\n${extraFm}---\n\n# ${skillName}\n\nFollow the verification workflow carefully.\n`,
    "utf8",
  );
}

test("catalog/duplicate-name: catches exact cross-root shadow and normalized near-duplicates", () => {
  withTempRepo((dir) => {
    const r1 = join(dir, "root1");
    const r2 = join(dir, "root2");
    writeSkillAt(r1, "code-review", "Review git branches and pull requests for defects. Use when reviewing code.");
    writeSkillAt(r2, "code-review", "Duplicate review skill shadowing root1. Use when reviewing pull requests.");
    writeSkillAt(r1, "codereview", "Audit SQL queries for performance regressions. Use when optimizing Postgres.");

    const result = runDoctor({ rootDir: dir, roots: [r1, r2], mode: "catalog" });
    const dupFindings = result.diagnostics.filter((d) => d.ruleId === "catalog/duplicate-name");
    assert.ok(dupFindings.some((d) => d.severity === "error" && d.message.includes("code-review")));
    assert.ok(dupFindings.some((d) => d.severity === "warning" && d.message.includes("codereview")));
  });
});

test("catalog/budget-overflow: simulates Claude 1%, Codex 2%, Antigravity 20k tok, ACES >50 count, and excludes disable-model-invocation", () => {
  withTempRepo((dir) => {
    const root = join(dir, "installed");
    for (let i = 0; i < 52; i += 1) {
      writeSkillAt(
        root,
        `skill-item-${String(i).padStart(2, "0")}`,
        `Specialized deterministic workflow ${i} for module ${i}. Use when running domain check ${i} across workspace files. ${"detail ".repeat(25)}`,
      );
    }
    // User-invoked skill should NOT be counted toward Claude model-invoked budget.
    writeSkillAt(
      root,
      "manual-only",
      "Manual checklist.",
      "disable-model-invocation: true\n",
    );

    const result = runDoctor({
      rootDir: dir,
      roots: [root],
      mode: "catalog",
      contextTokens: 200_000,
    });
    assert.equal(result.catalogMetrics.totalSkills, 53);
    assert.equal(result.catalogMetrics.modelInvokedSkills, 52);
    assert.equal(result.catalogMetrics.disabledModelInvocationSkills, 1);

    const budgetFindings = result.diagnostics.filter((d) => d.ruleId === "catalog/budget-overflow");
    assert.ok(budgetFindings.some((d) => d.message.includes("50")));
    assert.ok(budgetFindings.some((d) => d.message.includes("Claude Code")));
  });
});

test("catalog/trigger-collision: flags Jaccard/BM25 overlapping descriptions and unknown negative-trigger skill references", () => {
  withTempRepo((dir) => {
    const root = join(dir, "skills");
    writeSkillAt(
      root,
      "docker-debug",
      "Debug Docker container builds, Dockerfile layers, and Compose networking errors. Use when diagnosing Docker build failures.",
    );
    writeSkillAt(
      root,
      "container-debug",
      "Debug Docker container builds, Dockerfile layers, and Compose networking errors. Use when fixing Docker container failures.",
    );
    writeSkillAt(
      root,
      "sql-tune",
      "Optimize Postgres query plans and B-tree indexes. Do not use for Docker; use nonexistent-skill instead.",
    );

    const result = runDoctor({ rootDir: dir, roots: [root], mode: "catalog" });
    const collisions = result.diagnostics.filter((d) => d.ruleId === "catalog/trigger-collision");
    assert.ok(
      collisions.some(
        (d) =>
          (d.skill === "docker-debug" || d.skill === "container-debug") &&
          (d.message.includes("Jaccard") || d.message.includes("BM25")),
      ),
    );
    assert.ok(
      collisions.some(
        (d) => d.skill === "sql-tune" && d.message.includes("nonexistent-skill"),
      ),
    );
  });
});

test("catalog/description-routing-smell: catches procedural workflow leaks and catch-all attractors while staying quiet on clean descriptions", () => {
  withTempRepo((dir) => {
    const root = join(dir, "skills");
    writeSkillAt(
      root,
      "leaky-proc",
      "Step 1: scan files, then step 2: parse AST, then step 3: write report. Pipeline: scan -> filter -> triage -> fix -> validate.",
    );
    writeSkillAt(
      root,
      "vague-catchall",
      "Helps with any coding task or anything the user asks for in general.",
    );
    writeSkillAt(
      root,
      "clean-trigger",
      "Convert OpenAPI -> CLI wrappers deterministically. Use when turning an OpenAPI schema into a local script.",
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const smells = result.diagnostics.filter((d) => d.ruleId === "catalog/description-routing-smell");
    assert.ok(smells.some((d) => d.skill === "leaky-proc" && d.message.includes("procedural")));
    assert.ok(smells.some((d) => d.skill === "vague-catchall" && d.message.includes("attractor")));
    assert.equal(smells.filter((d) => d.skill === "clean-trigger").length, 0);
  });
});
