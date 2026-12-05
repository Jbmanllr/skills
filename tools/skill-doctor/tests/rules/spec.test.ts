import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runDoctor } from "../../src/engine.ts";

function withTempRepo(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "skill-doctor-spec-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeSkill(repoDir: string, relDir: string, content: string | Buffer): string {
  const fullDir = join(repoDir, "skills", relDir);
  mkdirSync(fullDir, { recursive: true });
  const filePath = join(fullDir, "SKILL.md");
  writeFileSync(filePath, content);
  return filePath;
}

test("spec: accepts an empty skills repo with score 100 and 0 diagnostics", () => {
  withTempRepo((dir) => {
    mkdirSync(join(dir, "skills"), { recursive: true });
    const result = runDoctor({ rootDir: dir, mode: "repo" });
    assert.equal(result.skillCount, 0);
    assert.equal(result.diagnostics.length, 0);
    assert.equal(result.score, 100);
  });
});

test("spec: accepts a clean 5-key skill with quoted metadata.internal and valid skills.sh.json", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "commit-helper",
      [
        "---",
        "name: commit-helper",
        'description: "Write clear git commit messages. Use when committing staged changes."',
        "license: MIT",
        "compatibility: Requires git",
        "metadata:",
        '  version: "1.0.0"',
        '  internal: "true"',
        "---",
        "",
        "# Commit Helper",
        "",
        "Inspect staged changes and write a concise imperative commit message.",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "skills.sh.json"),
      JSON.stringify({
        $schema: "https://skills.sh/schemas/skills.sh.schema.json",
        notGrouped: "bottom",
        groupings: [{ title: "Core", skills: ["commit-helper"] }],
      }),
      "utf8",
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    assert.equal(result.skillCount, 1);
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.deepEqual(errors, []);
  });
});

test("spec/utf8-bom: flags UTF-8 BOM without producing a spurious YAML parse error", () => {
  withTempRepo((dir) => {
    const raw = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(
        '---\nname: bom-skill\ndescription: "Check BOM handling. Use when auditing UTF-8 files."\n---\n\n# BOM Skill\n\nBody text here.\n',
        "utf8",
      ),
    ]);
    writeSkill(dir, "bom-skill", raw);
    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const bomFinding = result.diagnostics.find((d) => d.ruleId === "spec/utf8-bom");
    assert.ok(bomFinding, "expected spec/utf8-bom error");
    assert.equal(bomFinding.severity, "error");
    assert.ok(bomFinding.llmEvalCode.includes("BOM_OR_STRICT_YAML"));
    assert.deepEqual(
      result.diagnostics.filter((d) => d.ruleId === "spec/strict-yaml"),
      [],
      "BOM decoding must not strip the opening '-' of '---' and emit a fake YAML error",
    );
  });
});

test("spec/file-integrity: rejects NUL bytes, wrong filename casing, and symlinked SKILL.md", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "nul-skill",
      Buffer.from(
        '---\nname: nul-skill\ndescription: "Detect NUL bytes. Use when testing."\n---\n\nBody\0byte.\n',
        "utf8",
      ),
    );

    const wrongCaseDir = join(dir, "skills", "lower-case");
    mkdirSync(wrongCaseDir, { recursive: true });
    writeFileSync(
      join(wrongCaseDir, "skill.md"),
      '---\nname: lower-case\ndescription: "Lowercase filename test. Use when testing."\n---\n\nBody text.\n',
    );

    const targetDir = join(dir, "skills", "real-target");
    const symSkillDir = join(dir, "skills", "sym-file");
    mkdirSync(targetDir, { recursive: true });
    mkdirSync(symSkillDir, { recursive: true });
    const targetFile = join(targetDir, "SKILL.md");
    writeFileSync(
      targetFile,
      '---\nname: real-target\ndescription: "Target skill. Use when testing symlinks."\n---\n\nBody text.\n',
    );
    symlinkSync(targetFile, join(symSkillDir, "SKILL.md"));

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const integrityFindings = result.diagnostics.filter((d) => d.ruleId === "spec/file-integrity");
    assert.ok(integrityFindings.some((d) => d.skill === "nul-skill" && d.message.includes("NUL")));
    assert.ok(
      integrityFindings.some((d) => d.skill === "lower-case" && d.message.includes("exact filename")),
    );
    assert.ok(
      integrityFindings.some((d) => d.skill === "sym-file" && d.message.includes("symlink")),
    );
  });
});

test("spec/strict-yaml: rejects duplicate keys, anchors/aliases, custom tags, tabs, and allows indented '---' inside block scalars", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "dup-key",
      '---\nname: dup-key\ndescription: "First."\ndescription: "Second."\n---\n\nBody text.\n',
    );
    writeSkill(
      dir,
      "anchor-bomb",
      '---\nname: anchor-bomb\ndescription: &a "Anchored"\nlicense: *a\n---\n\nBody text.\n',
    );
    writeSkill(
      dir,
      "custom-tag",
      '---\nname: custom-tag\ndescription: !custom "Tagged scalar fails PyYAML"\n---\n\nBody text.\n',
    );
    writeSkill(
      dir,
      "tab-indent",
      '---\nname: tab-indent\ndescription: "Tabs break strict YAML. Use when testing."\nmetadata:\n\tversion: "1.0"\n---\n\nBody text.\n',
    );
    writeSkill(
      dir,
      "crlf-skill",
      '---\r\nname: crlf-skill\r\ndescription: "Check CRLF line endings. Use when testing."\r\n---\r\n\r\nBody text here.\r\n',
    );
    writeSkill(
      dir,
      "indented-dashes",
      [
        "---",
        "name: indented-dashes",
        "description: >-",
        "  Handle YAML files safely.",
        "  ---",
        "  Use when validating block scalars.",
        "---",
        "",
        "Body text here.",
        "",
      ].join("\n"),
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const yamlFindings = result.diagnostics.filter((d) => d.ruleId === "spec/strict-yaml");
    assert.ok(yamlFindings.some((d) => d.skill === "dup-key" && d.severity === "error"));
    assert.ok(yamlFindings.some((d) => d.skill === "anchor-bomb" && d.severity === "error"));
    assert.ok(yamlFindings.some((d) => d.skill === "custom-tag" && d.severity === "error"));
    assert.ok(yamlFindings.some((d) => d.skill === "tab-indent" && d.severity === "error"));
    assert.ok(
      yamlFindings.some(
        (d) => d.skill === "crlf-skill" && d.severity === "warning" && d.message.includes("CRLF"),
      ),
    );
    assert.deepEqual(
      result.diagnostics.filter((d) => d.skill === "indented-dashes" && d.severity === "error"),
      [],
      "indented '---' inside a YAML block scalar must not truncate frontmatter",
    );
  });
});

test("spec/valid-name: rejects raw numeric/boolean scalars, YAML 1.1 unquoted 'on'/'yes', dir mismatch, and reserved names", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "1e3",
      '---\nname: 1e3\ndescription: "Raw scalar scientific notation trap. Use when testing."\n---\n\nBody text.\n',
    );
    writeSkill(
      dir,
      "on",
      '---\nname: on\ndescription: "YAML 1.1 boolean trap for PyYAML. Use when testing."\n---\n\nBody text.\n',
    );
    writeSkill(
      dir,
      "wrong-dir",
      '---\nname: other-name\ndescription: "Dir mismatch test. Use when testing."\n---\n\nBody text.\n',
    );
    writeSkill(
      dir,
      "skill-doctor",
      '---\nname: skill-doctor\ndescription: "Reserved Claude built-in collision. Use when testing."\n---\n\nBody text.\n',
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const nameFindings = result.diagnostics.filter((d) => d.ruleId === "spec/valid-name");
    assert.ok(nameFindings.some((d) => d.skill === "1e3"));
    assert.ok(nameFindings.some((d) => d.skill === "on" && d.subject === "yaml11-bool-name"));
    assert.ok(nameFindings.some((d) => d.skill === "wrong-dir" && d.message.includes("parent directory")));
    assert.ok(nameFindings.some((d) => d.skill === "skill-doctor" && d.message.includes("reserved")));
  });
});

test("spec/valid-description: rejects empty, >1024 codepoints (with |HERE| excerpt), and angle brackets", () => {
  withTempRepo((dir) => {
    writeSkill(dir, "empty-desc", '---\nname: empty-desc\ndescription: "   "\n---\n\nBody text.\n');
    writeSkill(
      dir,
      "angle-desc",
      '---\nname: angle-desc\ndescription: "Use for <xml> tags in descriptions."\n---\n\nBody text.\n',
    );
    writeSkill(
      dir,
      "long-desc",
      `---\nname: long-desc\ndescription: "${"a".repeat(1030)}"\n---\n\nBody text.\n`,
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const descFindings = result.diagnostics.filter((d) => d.ruleId === "spec/valid-description");
    assert.ok(descFindings.some((d) => d.skill === "empty-desc"));
    assert.ok(descFindings.some((d) => d.skill === "angle-desc" && d.message.includes("<")));
    assert.ok(descFindings.some((d) => d.skill === "long-desc" && d.message.includes("|HERE|")));
  });
});

test("spec/fields-and-config: enforces string-only metadata (including quoted metadata.internal) and full skills.sh.json schema + paths discovery", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "nested-meta",
      [
        "---",
        "name: nested-meta",
        'description: "Metadata type test. Use when checking strict string maps."',
        "compatibility: " + "x".repeat(505),
        "metadata:",
        "  internal: true",
        "  version: 3",
        "  credits:",
        "    author: someone",
        "---",
        "",
        "Body text here.",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "skills.sh.json"),
      JSON.stringify({
        notGrouped: "middle",
        paths: [3],
        groupings: [{ title: "Core", skills: ["ghost-skill"] }],
      }),
      "utf8",
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const fieldFindings = result.diagnostics.filter((d) => d.ruleId === "spec/fields-and-config");
    assert.ok(fieldFindings.some((d) => d.message.includes("compatibility")));
    assert.ok(fieldFindings.some((d) => d.message.includes("metadata.credits")));
    assert.ok(fieldFindings.some((d) => d.message.includes("metadata.version")));
    assert.ok(fieldFindings.some((d) => d.message.includes("metadata.internal")));
    assert.ok(fieldFindings.some((d) => d.message.includes("notGrouped")));
    assert.ok(fieldFindings.some((d) => d.message.includes("paths[0]")));
    assert.ok(fieldFindings.some((d) => d.message.includes('unknown skill "ghost-skill"')));
  });

  // Also prove valid skills.sh.json `paths` roots are discovered automatically in default repo mode!
  withTempRepo((dir) => {
    const extraSkillDir = join(dir, "extra-skills", "extra-one");
    mkdirSync(extraSkillDir, { recursive: true });
    writeFileSync(
      join(extraSkillDir, "SKILL.md"),
      '---\nname: extra-one\ndescription: "Extra container skill. Use when testing skills.sh.json paths."\n---\n\nRun checks cleanly.\n',
      "utf8",
    );
    writeFileSync(
      join(dir, "skills.sh.json"),
      JSON.stringify({ paths: ["./extra-skills"], groupings: [{ title: "Extra", skills: ["extra-one"] }] }),
      "utf8",
    );

    const res = runDoctor({ rootDir: dir, mode: "repo" });
    assert.equal(res.skillCount, 1);
    assert.deepEqual(res.diagnostics.filter((d) => d.severity === "error"), []);
  });
});
