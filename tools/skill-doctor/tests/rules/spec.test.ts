import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createBaselineFromResult } from "../../src/baseline.ts";
import { runDoctor } from "../../src/engine.ts";
import { scaffoldSkill } from "../../src/scaffold.ts";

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

test("spec/strict-yaml: rejects __proto__/constructor/prototype keys and allows literal tabs inside YAML block scalars", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "proto-bypass",
      [
        "---",
        "__proto__:",
        "  name: proto-bypass",
        '  description: "Bypass required fields via prototype pollution. Use when testing."',
        "---",
        "",
        "Body text here.",
        "",
      ].join("\n"),
    );
    writeSkill(
      dir,
      "constructor-key",
      [
        "---",
        "name: constructor-key",
        'description: "Test forbidden constructor key. Use when testing."',
        "metadata:",
        '  constructor: "bad"',
        "---",
        "",
        "Body text here.",
        "",
      ].join("\n"),
    );
    writeSkill(
      dir,
      "prototype-key",
      [
        "---",
        "name: prototype-key",
        'description: "Test forbidden prototype key. Use when testing."',
        "metadata:",
        '  prototype: "bad"',
        "---",
        "",
        "Body text here.",
        "",
      ].join("\n"),
    );
    writeSkill(
      dir,
      "block-tab-ok",
      [
        "---",
        "name: block-tab-ok",
        "description: |",
        "  Parse TSV tables cleanly.",
        "  \tTab-indented content inside literal block scalar. Use when parsing TSV.",
        "---",
        "",
        "Body text here.",
        "",
      ].join("\n"),
    );
    writeSkill(
      dir,
      "folded-tab-ok",
      [
        "---",
        "name: folded-tab-ok",
        "description: >-",
        "  Parse folded text cleanly.",
        "  \tTab inside folded block scalar. Use when parsing text.",
        "---",
        "",
        "Body text here.",
        "",
      ].join("\n"),
    );
    writeSkill(
      dir,
      "tab-comment-bad",
      [
        "---",
        "name: tab-comment-bad",
        "\t# tab-indented comment on structure line",
        'description: "Tab before comment should still fail. Use when testing."',
        "---",
        "",
        "Body text here.",
        "",
      ].join("\n"),
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const yamlErrors = result.diagnostics.filter(
      (d) => d.ruleId === "spec/strict-yaml" && d.severity === "error",
    );
    assert.ok(
      yamlErrors.some((d) => d.skill === "proto-bypass" && /__proto__/.test(d.message)),
      `expected spec/strict-yaml error rejecting __proto__, got: ${JSON.stringify(result.diagnostics.filter((d) => d.skill === "proto-bypass"))}`,
    );
    assert.ok(
      yamlErrors.some((d) => d.skill === "constructor-key" && /constructor/.test(d.message)),
      "expected spec/strict-yaml error rejecting constructor key",
    );
    assert.ok(
      yamlErrors.some((d) => d.skill === "prototype-key" && /prototype/.test(d.message)),
      "expected spec/strict-yaml error rejecting prototype key",
    );
    assert.deepEqual(
      result.diagnostics.filter((d) => d.skill === "block-tab-ok" && d.severity === "error"),
      [],
      "literal tab inside | block scalar content must not emit a false tab-indentation error",
    );
    assert.deepEqual(
      result.diagnostics.filter((d) => d.skill === "folded-tab-ok" && d.severity === "error"),
      [],
      "literal tab inside >- block scalar content must not emit a false tab-indentation error",
    );
    assert.ok(
      yamlErrors.some((d) => d.skill === "tab-comment-bad" && /tab/i.test(d.message)),
      "leading tab outside block scalars must still be rejected",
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

test("spec/fields-and-config: validates $schema and schema in skills.sh.json as non-empty strings when present", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "schema-skill",
      '---\nname: schema-skill\ndescription: "Check skills.sh.json schema fields. Use when testing config."\n---\n\nRun checks cleanly.\n',
    );
    writeFileSync(
      join(dir, "skills.sh.json"),
      JSON.stringify({
        $schema: 123,
        schema: "   ",
        groupings: [{ title: "Core", skills: ["schema-skill"] }],
      }),
      "utf8",
    );

    const invalidRes = runDoctor({ rootDir: dir, mode: "repo" });
    const fieldFindings = invalidRes.diagnostics.filter((d) => d.ruleId === "spec/fields-and-config");
    assert.ok(
      fieldFindings.some((d) => d.severity === "error" && d.message.includes("$schema")),
      "non-string $schema must emit a spec/fields-and-config error",
    );
    assert.ok(
      fieldFindings.some((d) => d.severity === "error" && d.message.includes("`schema`")),
      "whitespace-only schema must emit a spec/fields-and-config error",
    );

    writeFileSync(
      join(dir, "skills.sh.json"),
      JSON.stringify({
        $schema: "https://skills.sh/schemas/skills.sh.schema.json",
        schema: "https://skills.sh/schemas/skills.sh.schema.json",
        groupings: [{ title: "Core", skills: ["schema-skill"] }],
      }),
      "utf8",
    );
    const validRes = runDoctor({ rootDir: dir, mode: "repo" });
    assert.deepEqual(
      validRes.diagnostics.filter((d) => d.ruleId === "spec/fields-and-config"),
      [],
      "valid non-empty string $schema and schema must pass cleanly",
    );
  });
});

test("spec/file-integrity: blocks forbidden-dir payloads (.git/node_modules) and broken symlinked SKILL.md via runDoctor()", () => {
  withTempRepo((dir) => {
    const skillDir = join(dir, "skills", "integrity-skill");
    mkdirSync(join(skillDir, ".git"), { recursive: true });
    mkdirSync(join(skillDir, "node_modules"), { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      '---\nname: integrity-skill\ndescription: "Integrity test skill. Use when testing."\n---\n\nRun checks.\n',
      "utf8",
    );

    const brokenDir = join(dir, "skills", "broken-symlink");
    mkdirSync(brokenDir, { recursive: true });
    symlinkSync(join(dir, "does-not-exist.md"), join(brokenDir, "SKILL.md"));

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const gitDiag = result.diagnostics.find(
      (d) => d.ruleId === "spec/file-integrity" && d.filePath === "skills/integrity-skill/.git",
    );
    const nmDiag = result.diagnostics.find(
      (d) => d.ruleId === "spec/file-integrity" && d.filePath === "skills/integrity-skill/node_modules",
    );
    assert.ok(gitDiag, "expected spec/file-integrity error for nested .git directory");
    assert.equal(gitDiag.severity, "error");
    assert.ok(gitDiag.llmEvalCode.includes("G0_SYMLINK_OR_SPECIAL"));
    assert.match(gitDiag.subject ?? "", /^payload-forbidden-dir:\.git:[0-9a-f]{10}$/);
    assert.ok(nmDiag, "expected spec/file-integrity error for nested node_modules directory");
    assert.equal(nmDiag.severity, "error");
    assert.ok(nmDiag.llmEvalCode.includes("G0_SYMLINK_OR_SPECIAL"));
    assert.match(nmDiag.subject ?? "", /^payload-forbidden-dir:node_modules:[0-9a-f]{10}$/);

    const brokenDiags = result.diagnostics.filter((d) => d.skill === "broken-symlink");
    const symDiag = brokenDiags.find(
      (d) => d.ruleId === "spec/file-integrity" && d.subject?.startsWith("skill-md-symlink:"),
    );
    assert.ok(symDiag, "broken symlinked SKILL.md must emit content-bound skill-md-symlink");
    assert.equal(symDiag.severity, "error");
    assert.match(symDiag.subject ?? "", /^skill-md-symlink:[0-9a-f]{10}$/);
    assert.deepEqual(symDiag.llmEvalCode, ["SKILL_MD_SYMLINK", "G0_SYMLINK_OR_SPECIAL"]);
    assert.deepEqual(
      brokenDiags.filter((d) => d.ruleId === "spec/strict-yaml"),
      [],
      "unreadable broken symlink SKILL.md must not emit a spurious spec/strict-yaml parse error",
    );
  });
});

test("spec/file-integrity: binds integrity subjects to content/target/size hashes so --allow-security-baseline cannot mask swapped payloads", () => {
  withTempRepo((dir) => {
    const utf8Path = writeSkill(
      dir,
      "latin-payload",
      Buffer.concat([
        Buffer.from('---\nname: latin-payload\ndescription: "Caf', "ascii"),
        Buffer.from([0xe9]),
        Buffer.from(' v1. Use when testing."\n---\n\nBody v1.\n', "ascii"),
      ]),
    );
    const nulPath = writeSkill(
      dir,
      "nul-payload",
      Buffer.from('---\nname: nul-payload\ndescription: "NUL v1. Use when testing."\n---\n\nBody\0v1.\n', "utf8"),
    );
    const symSkillDir = join(dir, "skills", "sym-payload");
    mkdirSync(join(symSkillDir, "references"), { recursive: true });
    writeFileSync(
      join(symSkillDir, "SKILL.md"),
      '---\nname: sym-payload\ndescription: "Symlink payload test. Use when testing."\n---\n\nSee [ref](references/link.md).\n',
      "utf8",
    );
    const targetA = join(dir, "target-a.md");
    const targetB = join(dir, "target-b.md");
    writeFileSync(targetA, "# Target A\n", "utf8");
    writeFileSync(targetB, "# Target B\n", "utf8");
    const linkPath = join(symSkillDir, "references", "link.md");
    symlinkSync(targetA, linkPath);

    const initial = runDoctor({ rootDir: dir, mode: "repo" });
    const utf8Diag = initial.diagnostics.find(
      (d) => d.skill === "latin-payload" && d.ruleId === "spec/file-integrity",
    );
    const nulDiag = initial.diagnostics.find(
      (d) => d.skill === "nul-payload" && d.ruleId === "spec/file-integrity",
    );
    const symDiag = initial.diagnostics.find(
      (d) => d.skill === "sym-payload" && d.ruleId === "spec/file-integrity",
    );
    assert.match(utf8Diag?.subject ?? "", /^invalid-utf8:[0-9a-f]{10}$/);
    assert.match(nulDiag?.subject ?? "", /^nul-byte:[0-9a-f]{10}$/);
    assert.match(symDiag?.subject ?? "", /^payload-symlink:references\/link\.md:[0-9a-f]{10}$/);

    const secBaseline = createBaselineFromResult(initial, null, { includeSecurity: true });
    const baselined = runDoctor({
      rootDir: dir,
      mode: "repo",
      baseline: secBaseline,
      allowSecurityBaseline: true,
    });
    assert.deepEqual(
      baselined.diagnostics.filter((d) => d.ruleId === "spec/file-integrity"),
      [],
      "exact hash-bound baseline should suppress unchanged integrity findings with allowSecurityBaseline",
    );

    // Swap bytes/targets on every single one -> baseline MUST NOT mask the new payloads!
    writeFileSync(
      utf8Path,
      Buffer.concat([
        Buffer.from('---\nname: latin-payload\ndescription: "Caf', "ascii"),
        Buffer.from([0xe9]),
        Buffer.from(' v2 swapped. Use when testing."\n---\n\nBody v2.\n', "ascii"),
      ]),
    );
    writeFileSync(
      nulPath,
      Buffer.from('---\nname: nul-payload\ndescription: "NUL v2 swapped. Use when testing."\n---\n\nBody\0v2.\n', "utf8"),
    );
    rmSync(linkPath);
    symlinkSync(targetB, linkPath);

    const afterSwap = runDoctor({
      rootDir: dir,
      mode: "repo",
      baseline: secBaseline,
      allowSecurityBaseline: true,
    });
    const remaining = afterSwap.diagnostics.filter((d) => d.ruleId === "spec/file-integrity");
    assert.ok(remaining.some((d) => d.skill === "latin-payload"), "swapped invalid-UTF8 payload must bypass old baseline");
    assert.ok(remaining.some((d) => d.skill === "nul-payload"), "swapped NUL payload must bypass old baseline");
    assert.ok(remaining.some((d) => d.skill === "sym-payload"), "repointed payload symlink must bypass old baseline");
  });
});

test("spec/fields-and-config: enforces canonical realpath containment on skills.sh.json paths (blocks symlink escape)", () => {
  withTempRepo((outerDir) => {
    const repoDir = join(outerDir, "repo");
    const outsideDir = join(outerDir, "outside-skills");
    mkdirSync(join(repoDir, "skills"), { recursive: true });
    mkdirSync(join(outsideDir, "escaped-skill"), { recursive: true });
    writeFileSync(
      join(outsideDir, "escaped-skill", "SKILL.md"),
      '---\nname: escaped-skill\ndescription: "Skill outside repo root. Use when testing symlink escape."\n---\n\nBody.\n',
      "utf8",
    );
    symlinkSync(outsideDir, join(repoDir, "linked-extra"));
    writeFileSync(
      join(repoDir, "skills.sh.json"),
      JSON.stringify({
        paths: ["./linked-extra"],
        groupings: [{ title: "Escaped", skills: ["escaped-skill"] }],
      }),
      "utf8",
    );

    const result = runDoctor({ rootDir: repoDir, mode: "repo" });
    assert.equal(
      result.skillCount,
      0,
      "symlinked skills.sh.json path escaping canonical repo root must NOT be discovered",
    );
    assert.ok(
      result.diagnostics.some(
        (d) =>
          d.ruleId === "spec/fields-and-config" &&
          d.severity === "error" &&
          d.subject === "paths[0]" &&
          /inside the repository/i.test(d.message),
      ),
      `expected spec/fields-and-config containment error for symlinked paths[0], got: ${JSON.stringify(result.diagnostics)}`,
    );
  });
});

test("scaffoldSkill -> runDoctor(): quotes YAML 1.1 boolean ('on') and numeric ('123') slugs and prefixes node before scripts", () => {
  withTempRepo((dir) => {
    for (const slug of ["on", "123"]) {
      const created = scaffoldSkill({
        repoRoot: dir,
        name: slug,
        internal: true,
        withScripts: true,
      });
      const raw = readFileSync(created.skillMdPath, "utf8");
      assert.ok(
        raw.includes(`name: "${slug}"`),
        `expected scaffolded SKILL.md to quote name "${slug}", got:\n${raw}`,
      );
      assert.ok(
        raw.includes(`node scripts/${slug}.mjs`),
        `expected scaffolded SKILL.md to invoke scripts/${slug}.mjs via explicit node interpreter, got:\n${raw}`,
      );
      // Finalize [TODO:] placeholders -> runDoctor() must report 0 errors!
      const finalized = raw
        .replace(
          /description: "\[TODO:[^\n"]+"/,
          `description: "Verify ${slug} slug handling cleanly. Use when testing ${slug} tasks."`,
        )
        .replace(/\[TODO:[^\n]+\]/g, "Run the bundled script and verify zero errors.");
      writeFileSync(created.skillMdPath, finalized, "utf8");
    }

    const res = runDoctor({ rootDir: dir, mode: "repo" });
    const errors = res.diagnostics.filter((d) => d.severity === "error");
    assert.deepEqual(
      errors,
      [],
      `scaffolded 'on' and '123' skills must pass runDoctor() with 0 errors after replacing TODOs, got: ${JSON.stringify(errors)}`,
    );
  });
});
