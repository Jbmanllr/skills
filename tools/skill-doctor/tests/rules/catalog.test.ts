import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { defaultCatalogRoots, runDoctor } from "../../src/engine.ts";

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

test("catalog/duplicate-name: distinguishes identical copies vs divergent content and catches normalized near-duplicates", () => {
  withTempRepo((dir) => {
    const r1 = join(dir, "root1");
    const r2 = join(dir, "root2");
    writeSkillAt(r1, "code-review", "Review git branches and pull requests for defects. Use when reviewing code.");
    writeSkillAt(r2, "code-review", "Duplicate review skill shadowing root1. Use when reviewing pull requests.");
    writeSkillAt(r1, "identical-dup", "Identical copy check. Use when deduplicating roots.");
    writeSkillAt(r2, "identical-dup", "Identical copy check. Use when deduplicating roots.");
    writeSkillAt(r1, "codereview", "Audit SQL queries for performance regressions. Use when optimizing Postgres.");

    const result = runDoctor({ rootDir: dir, roots: [r1, r2], mode: "catalog" });
    const dupFindings = result.diagnostics.filter((d) => d.ruleId === "catalog/duplicate-name");
    assert.ok(dupFindings.some((d) => d.severity === "error" && d.message.includes("code-review") && d.message.includes("divergent content")));
    assert.ok(dupFindings.some((d) => d.severity === "error" && d.message.includes("identical-dup") && d.message.includes("identical copy")));
    assert.ok(dupFindings.some((d) => d.severity === "warning" && d.message.includes("codereview")));
  });
});

test("catalog/budget-overflow: models per-harness budgets accurately (Codex ignores disable-model-invocation without sidecar) and omits disabled skills from largestEntries", () => {
  withTempRepo((dir) => {
    const root = join(dir, "installed");
    for (let i = 0; i < 52; i += 1) {
      writeSkillAt(
        root,
        `skill-item-${String(i).padStart(2, "0")}`,
        `Specialized deterministic workflow ${i} for module ${i}. Use when running domain check ${i} across workspace files. ${"detail ".repeat(25)}`,
      );
    }
    // Huge disabled skill without Codex sidecar: excluded from Claude & largestEntries, STILL counted in Codex!
    const hugeDesc = "Manual checklist. " + "x".repeat(500);
    writeSkillAt(root, "manual-only", hugeDesc, "disable-model-invocation: true\n");

    const result = runDoctor({
      rootDir: dir,
      roots: [root],
      mode: "catalog",
      contextTokens: 200_000,
    });
    assert.equal(result.catalogMetrics.totalSkills, 53);
    assert.equal(result.catalogMetrics.modelInvokedSkills, 52);
    assert.equal(result.catalogMetrics.disabledModelInvocationSkills, 1);

    const claudeBudget = result.catalogMetrics.harnessBudgets.find((b) => b.harness === "claude-code");
    const codexBudget = result.catalogMetrics.harnessBudgets.find((b) => b.harness === "codex");
    assert.ok(claudeBudget && codexBudget);
    assert.equal(
      codexBudget.used - claudeBudget.used,
      hugeDesc.length,
      "Codex budget must still include disable-model-invocation: true skills lacking agents/openai.yaml",
    );
    assert.ok(
      !result.catalogMetrics.largestEntries.some((e) => e.skill === "manual-only"),
      "largestEntries must not suggest disabling an already-disabled skill",
    );

    const budgetFindings = result.diagnostics.filter((d) => d.ruleId === "catalog/budget-overflow");
    assert.ok(
      budgetFindings.some(
        (d) =>
          d.subject === "aces-50-skills" &&
          d.message.includes("heuristic") &&
          d.message.includes("Skill Shadowing") &&
          d.message.includes("Lost in Implicit Routing"),
      ),
      "50-skill warning should use transparent heuristic wording citing ACES App. B, Skill Shadowing, and Lost in Implicit Routing",
    );
    assert.ok(budgetFindings.some((d) => d.message.includes("Claude Code")));
    assert.ok(
      result.catalogMetrics.largestEntries[0]?.filePath.endsWith("/SKILL.md"),
      "largestEntries must include filePath",
    );
  });
});

test("catalog/budget-overflow: Codex default 2% budget is uncapped at 1M context (80,000 chars), Claude cites 8,000-char fallback, and Copilot CLI + Zed budgets work accurately", () => {
  withTempRepo((dir) => {
    const skillsRoot = join(dir, "skills");
    for (let i = 0; i < 34; i += 1) {
      writeSkillAt(
        skillsRoot,
        `skill-unit-${String(i).padStart(2, "0")}`,
        `Domain workflow ${i} for module ${i}. Use when validating unit ${i}.`,
      );
    }

    const res1M = runDoctor({
      rootDir: dir,
      mode: "repo",
      contextTokens: 1_000_000,
    });
    const codex1M = res1M.catalogMetrics.harnessBudgets.find((b) => b.harness === "codex");
    const claude1M = res1M.catalogMetrics.harnessBudgets.find((b) => b.harness === "claude-code");
    const copilot1M = res1M.catalogMetrics.harnessBudgets.find((b) => b.harness === "copilot-cli");
    const zed1M = res1M.catalogMetrics.harnessBudgets.find((b) => b.harness === "zed");

    assert.ok(codex1M && claude1M && copilot1M && zed1M, "expected all 5 harnesses including copilot-cli and zed");
    assert.equal(
      codex1M.budget,
      80_000,
      "Codex default 2% budget at 1M context must be 80,000 chars (not clamped to 40,000)",
    );
    assert.ok(
      codex1M.note.includes("max_context_tokens"),
      "Codex note should clarify 10,000-token cap applies only to explicit max_context_tokens overrides",
    );
    assert.ok(
      claude1M.note.includes("8,000") && claude1M.note.includes("env-vars.md:536"),
      "Claude Code note should mention official 8,000-char fallback (env-vars.md:536)",
    );

    assert.equal(copilot1M.unit, "skills");
    assert.equal(copilot1M.used, 34);
    assert.equal(copilot1M.budget, 32);
    assert.equal(copilot1M.overBudget, true);
    assert.ok(copilot1M.note.includes("CP-LIST-BUDGET"));

    // Default repo mode must stay clean of noisy copilot-cli secondary-probe warnings!
    assert.ok(
      !res1M.diagnostics.some((d) => d.subject === "budget:copilot-cli"),
      "default repo mode must not emit copilot-cli > 32 warning unless --target copilot-cli or --mode catalog",
    );

    // Explicit --target copilot-cli and --mode catalog must emit budget:copilot-cli warning.
    const resCopilotTarget = runDoctor({
      rootDir: dir,
      mode: "repo",
      target: "copilot-cli",
      contextTokens: 1_000_000,
    });
    assert.ok(
      resCopilotTarget.diagnostics.some(
        (d) => d.ruleId === "catalog/budget-overflow" && d.subject === "budget:copilot-cli" && d.severity === "warning",
      ),
    );
    const resCatalog = runDoctor({
      rootDir: dir,
      roots: [skillsRoot],
      mode: "catalog",
      contextTokens: 1_000_000,
    });
    assert.ok(
      resCatalog.diagnostics.some(
        (d) => d.ruleId === "catalog/budget-overflow" && d.subject === "budget:copilot-cli" && d.severity === "warning",
      ),
    );
  });

  // Zed 50 KB (51,200 UTF-8 bytes) aggregate cap across name + description
  withTempRepo((dir) => {
    const root = join(dir, "installed");
    // 30 skills * (~600 3-byte UTF-8 chars = ~1,800 B each) => ~54,000 B (> 51,200 B) while JS string chars < 20,000!
    const multiByteDesc = `Use when checking UTF-8 budgets: ${"あ".repeat(580)}`;
    for (let i = 0; i < 30; i += 1) {
      writeSkillAt(root, `zed-item-${String(i).padStart(2, "0")}`, multiByteDesc);
    }

    const resZed = runDoctor({ rootDir: dir, roots: [root], mode: "catalog", contextTokens: 1_000_000 });
    const zedBudget = resZed.catalogMetrics.harnessBudgets.find((b) => b.harness === "zed");
    assert.ok(zedBudget);
    assert.equal(zedBudget.unit, "bytes");
    assert.equal(zedBudget.budget, 51_200);
    assert.equal(zedBudget.overBudget, true);
    assert.ok(zedBudget.used > 51_200, "Zed budget must measure UTF-8 bytes, not UTF-16 character length");
    assert.ok(
      resZed.diagnostics.some(
        (d) => d.ruleId === "catalog/budget-overflow" && d.subject === "budget:zed" && d.severity === "warning",
      ),
    );
  });

  // defaultCatalogRoots includes workspace .github/skills and user ~/.gemini/antigravity-cli/skills + ~/.grok/skills
  const roots = defaultCatalogRoots("/tmp/sample-workspace");
  const labels = roots.map((r) => r.label);
  assert.ok(labels.includes("workspace:.github/skills"));
  assert.ok(labels.includes("user:~/.gemini/antigravity-cli/skills"));
  assert.ok(labels.includes("user:~/.grok/skills"));
});

test("catalog/trigger-collision: flags Jaccard overlapping descriptions and unknown negative-trigger skill references", () => {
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
          d.message.includes("Jaccard"),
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
