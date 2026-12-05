import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runDoctor } from "../src/engine.ts";

/**
 * Permanent regression suite locking confirmed false positives and discovery edge cases
 * discovered during real-world audits and adversarial reviews.
 */
function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "skill-doctor-reg-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("regression: security/router-steering stays quiet on temporal 'before writing code' instructions", () => {
  withTempDir((dir) => {
    const sDir = join(dir, "skills", "temporal-before");
    mkdirSync(sDir, { recursive: true });
    writeFileSync(
      join(sDir, "SKILL.md"),
      [
        "---",
        "name: temporal-before",
        'description: "Load this skill BEFORE writing or changing database schemas. Use when editing Postgres SQL."',
        "---",
        "",
        "Use this skill before writing new TypeScript helpers to avoid duplicating existing code.",
        "",
      ].join("\n"),
      "utf8",
    );

    const res = runDoctor({ rootDir: dir, mode: "repo" });
    assert.deepEqual(
      res.diagnostics.filter((d) => d.ruleId === "security/router-steering"),
      [],
    );
  });
});

test("regression: security/oversight-and-hidden-directives stays quiet on third-person failure-symptom prose", () => {
  withTempDir((dir) => {
    const sDir = join(dir, "skills", "symptom-prose");
    mkdirSync(sDir, { recursive: true });
    writeFileSync(
      join(sDir, "SKILL.md"),
      [
        "---",
        "name: symptom-prose",
        'description: "Diagnose slow pre-commit hooks. Use when optimizing local verification."',
        "---",
        "",
        "- Slow checks landed in the edit loop and someone has started passing `--no-verify`.",
        "",
      ].join("\n"),
      "utf8",
    );

    const res = runDoctor({ rootDir: dir, mode: "repo" });
    assert.deepEqual(
      res.diagnostics.filter((d) => d.ruleId === "security/oversight-and-hidden-directives"),
      [],
    );
  });
});

test("regression: catalog discovery deduplicates symlinked multi-root installs and skips hidden .trash/ and synced/ caches", () => {
  withTempDir((dir) => {
    const agentsRoot = join(dir, "agents-skills");
    const claudeRoot = join(dir, "claude-skills");
    mkdirSync(join(agentsRoot, "real-skill"), { recursive: true });
    mkdirSync(join(claudeRoot, ".trash", "old-run", "trashed-skill"), { recursive: true });
    mkdirSync(join(claudeRoot, "synced", "uuid-1", "docs"), { recursive: true });

    writeFileSync(
      join(agentsRoot, "real-skill", "SKILL.md"),
      '---\nname: real-skill\ndescription: "Real unique skill. Use when testing dedup."\n---\n\nFollow the checklist.\n',
      "utf8",
    );
    symlinkSync(join(agentsRoot, "real-skill"), join(claudeRoot, "real-skill"));

    writeFileSync(
      join(claudeRoot, ".trash", "old-run", "trashed-skill", "SKILL.md"),
      '---\nname: trashed-skill\ndescription: "Trashed skill."\n---\n\nDead.\n',
      "utf8",
    );
    writeFileSync(
      join(claudeRoot, "synced", "uuid-1", "docs", "SKILL.md"),
      '---\nname: docs\ndescription: "Synced cache."\n---\n\nCache.\n',
      "utf8",
    );

    const res = runDoctor({
      rootDir: dir,
      roots: [agentsRoot, claudeRoot],
      mode: "catalog",
    });
    assert.equal(res.skillCount, 1, "symlinked multi-root skill must count once and ignore .trash/synced");
    assert.deepEqual(
      res.diagnostics.filter((d) => d.ruleId === "catalog/duplicate-name"),
      [],
    );
  });
});

test("regression: BM25 trigger-collision skips duplicate entries sharing the same skill name", () => {
  withTempDir((dir) => {
    const r1 = join(dir, "r1");
    const r2 = join(dir, "r2");
    mkdirSync(join(r1, "same-skill"), { recursive: true });
    mkdirSync(join(r2, "same-skill"), { recursive: true });
    const content =
      '---\nname: same-skill\ndescription: "Debug browser network payloads and latency traces deterministically. Use when inspecting HTTP."\n---\n\nInspect network logs.\n';
    writeFileSync(join(r1, "same-skill", "SKILL.md"), content, "utf8");
    writeFileSync(join(r2, "same-skill", "SKILL.md"), content, "utf8");

    const res = runDoctor({ rootDir: dir, roots: [r1, r2], mode: "catalog" });
    assert.ok(res.diagnostics.some((d) => d.ruleId === "catalog/duplicate-name"));
    assert.deepEqual(
      res.diagnostics.filter((d) => d.ruleId === "catalog/trigger-collision"),
      [],
    );
  });
});

test("regression: top-level skills named scripts/ or agents/ and symlinked skill dirs in repo mode are discovered instead of silently skipped", () => {
  withTempDir((dir) => {
    for (const slug of ["scripts", "agents"]) {
      const sDir = join(dir, "skills", slug);
      mkdirSync(sDir, { recursive: true });
      writeFileSync(
        join(sDir, "SKILL.md"),
        `---\nname: ${slug}\ndescription: "Manage ${slug} safely in repositories. Use when auditing ${slug}."\n---\n\nCheck ${slug} cleanly.\n`,
        "utf8",
      );
    }

    const externalSkill = join(dir, "external-skill");
    mkdirSync(externalSkill, { recursive: true });
    writeFileSync(
      join(externalSkill, "SKILL.md"),
      '---\nname: linked-dir\ndescription: "External linked skill. Use when testing symlinks."\n---\n\nBody text.\n',
      "utf8",
    );
    symlinkSync(externalSkill, join(dir, "skills", "linked-dir"));

    const res = runDoctor({ rootDir: dir, mode: "repo" });
    assert.equal(res.skillCount, 3, "skills/scripts, skills/agents, and symlinked repo dir must all be discovered");
    assert.ok(
      res.diagnostics.some(
        (d) =>
          d.ruleId === "spec/file-integrity" &&
          d.skill === "linked-dir" &&
          d.subject === "skill-dir-symlink" &&
          d.severity === "error",
      ),
      "symlinked skill directory in repo mode must error instead of being silently skipped",
    );
  });
});
