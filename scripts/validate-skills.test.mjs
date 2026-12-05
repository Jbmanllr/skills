import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { validateRepo } from "./validate-skills.mjs";

function withTempRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), "skills-validate-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeSkill(repoDir, relDir, content) {
  const fullDir = join(repoDir, "skills", relDir);
  mkdirSync(fullDir, { recursive: true });
  writeFileSync(join(fullDir, "SKILL.md"), content, "utf8");
}

test("accepts an empty skills directory", () => {
  withTempRepo((dir) => {
    mkdirSync(join(dir, "skills"), { recursive: true });
    const result = validateRepo(dir);
    assert.equal(result.skillCount, 0);
    assert.deepEqual(result.errors, []);
  });
});

test("accepts valid flat depth-1 skills and valid skills.sh.json", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "commit-helper",
      `---\nname: commit-helper\ndescription: "Write clear git commits. Use when committing changes."\n---\n\n# Commit Helper\n\nInspect staged changes before committing.\n`,
    );
    writeSkill(
      dir,
      "css-audit",
      `---\nname: css-audit\ndescription: "Audit CSS layout issues. Use when debugging styles."\ncompatibility: Requires Node.js 22+\nmetadata:\n  version: "1.0"\n---\n\n# CSS Audit\n\nInspect stylesheet rules carefully.\n`,
    );
    writeFileSync(
      join(dir, "skills.sh.json"),
      JSON.stringify({
        $schema: "https://skills.sh/schemas/skills.sh.schema.json",
        notGrouped: "bottom",
        groupings: [{ title: "Core", skills: ["commit-helper", "css-audit"] }],
      }),
      "utf8",
    );

    const result = validateRepo(dir);
    assert.equal(result.skillCount, 2);
    assert.deepEqual(result.errors, []);
  });
});

test("rejects mismatched directory name, bad YAML, duplicates, and nested skills (> depth 1)", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "wrong-dir",
      `---\nname: other-name\ndescription: Valid description\n---\n\nBody text here.\n`,
    );
    writeSkill(
      dir,
      "bad-yaml",
      `---\nname: bad-yaml\ndescription: Unquoted: colon breaks yaml\n---\n\nBody text here.\n`,
    );
    writeSkill(
      dir,
      "frontend/nested-depth2",
      `---\nname: nested-depth2\ndescription: Nested depth 2 breaks Antigravity/Gemini direct mount.\n---\n\nBody text here.\n`,
    );
    writeSkill(
      dir,
      "a/b/c/too-deep",
      `---\nname: too-deep\ndescription: Nested too deeply for skills CLI\n---\n\nBody text here.\n`,
    );

    const result = validateRepo(dir);
    assert.equal(result.skillCount, 4);
    assert.ok(result.errors.some((e) => e.includes('must match parent directory "wrong-dir"')));
    assert.ok(result.errors.some((e) => e.includes("invalid YAML frontmatter")));
    assert.ok(result.errors.some((e) => e.includes("nested 2 levels")));
    assert.ok(result.errors.some((e) => e.includes("nested 4 levels")));
  });
});

test("rejects skills.sh.json referencing unknown skills", () => {
  withTempRepo((dir) => {
    mkdirSync(join(dir, "skills"), { recursive: true });
    writeFileSync(
      join(dir, "skills.sh.json"),
      JSON.stringify({
        groupings: [{ title: "Missing", skills: ["nonexistent-skill"] }],
      }),
      "utf8",
    );

    const result = validateRepo(dir);
    assert.ok(result.errors.some((e) => e.includes('unknown skill "nonexistent-skill"')));
  });
});
