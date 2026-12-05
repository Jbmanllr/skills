import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { scaffoldSkill } from "../../../scripts/new-skill.ts";
import { generateRulesMarkdown, checkDocsSync } from "../../../scripts/sync-rules-doc.ts";
import { runDoctor } from "../src/engine.ts";

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "skill-tooling-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("new-skill: scaffolds flat depth-1 Open 5-Key skill, rejects traversal/reserved names, and passes skill-doctor after replacing [TODO:]", () => {
  withTempDir((dir) => {
    assert.throws(() => scaffoldSkill({ repoRoot: dir, name: "../escape" }), /invalid/i);
    assert.throws(() => scaffoldSkill({ repoRoot: dir, name: "a/b" }), /invalid/i);
    assert.throws(() => scaffoldSkill({ repoRoot: dir, name: "skill-doctor" }), /reserved/i);

    const created = scaffoldSkill({
      repoRoot: dir,
      name: "demo-check",
      internal: true,
      withReferences: true,
      withScripts: true,
    });

    assert.ok(existsSync(created.skillMdPath));
    assert.ok(!existsSync(join(created.skillDir, "agents", "openai.yaml")));
    const content = readFileSync(created.skillMdPath, "utf8");
    assert.ok(content.includes("name: demo-check"));
    assert.ok(content.includes("internal: true"));
    assert.ok(!content.includes("disable-model-invocation"));

    const scriptPath = join(created.skillDir, "scripts", "demo-check.mjs");
    assert.ok(existsSync(scriptPath));
    assert.notEqual(statSync(scriptPath).mode & 0o111, 0, "scaffolded script must be executable");

    // Replace TODOs and confirm skill-doctor reports 0 errors!
    const finalized = content
      .replace(
        /description: "\[TODO:[^\n"]+"/,
        'description: "Verify demo workspace invariants deterministically. Use when auditing demo projects."',
      )
      .replace(/\[TODO:[^\n]+\]/g, "Run the bundled script and verify zero errors.");
    writeFileSync(created.skillMdPath, finalized, "utf8");

    const report = runDoctor({ rootDir: dir, mode: "repo" });
    const errors = report.diagnostics.filter((d) => d.severity === "error");
    assert.deepEqual(errors, [], `Expected 0 errors on scaffolded skill, got: ${JSON.stringify(errors)}`);
  });
});

test("sync-rules-doc: generates deterministic docs/RULES.md for all 30 rules and detects README/RULES drift", () => {
  withTempDir((dir) => {
    const md = generateRulesMarkdown();
    assert.ok(md.includes("security/unicode-trojan-bidi"));
    assert.ok(md.includes("portability/no-harness-lock-in"));
    assert.ok(md.includes("G0_UNICODE_TROJAN_BIDI"));

    mkdirSync(join(dir, "docs"), { recursive: true });
    mkdirSync(join(dir, "skills", "alpha-skill"), { recursive: true });
    writeFileSync(
      join(dir, "skills", "alpha-skill", "SKILL.md"),
      '---\nname: alpha-skill\ndescription: "Alpha helper. Use when testing."\n---\n\nBody text here.\n',
      "utf8",
    );
    writeFileSync(join(dir, "docs", "RULES.md"), "# stale\n", "utf8");
    writeFileSync(join(dir, "README.md"), "# Skills\n\nNo skills listed yet.\n", "utf8");

    const drifted = checkDocsSync(dir);
    assert.equal(drifted.ok, false);
    assert.ok(drifted.errors.some((e) => e.includes("docs/RULES.md")));
    assert.ok(drifted.errors.some((e) => e.includes("alpha-skill")));

    writeFileSync(join(dir, "docs", "RULES.md"), md, "utf8");
    writeFileSync(join(dir, "README.md"), "# Skills\n\n| `alpha-skill` | Alpha |\n", "utf8");
    const synced = checkDocsSync(dir);
    assert.equal(synced.ok, true);
  });
});
