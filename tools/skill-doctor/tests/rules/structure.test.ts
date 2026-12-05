import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runDoctor } from "../../src/engine.ts";

function withTempRepo(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "skill-doctor-struct-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeSkill(repoDir: string, name: string, content: string): string {
  const fullDir = join(repoDir, "skills", name);
  mkdirSync(fullDir, { recursive: true });
  writeFileSync(join(fullDir, "SKILL.md"), content, "utf8");
  return fullDir;
}

test("structure/empty-body & structure/unclosed-code-fence", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "empty-one",
      '---\nname: empty-one\ndescription: "Empty body test. Use when verifying empty body detection."\n---\n\n<!-- only comment -->\n',
    );
    writeSkill(
      dir,
      "unclosed-fence",
      '---\nname: unclosed-fence\ndescription: "Unclosed fence test. Use when verifying fence parser."\n---\n\n# Steps\n\n```bash\necho hi\n\nNext instruction swallowed.\n',
    );
    writeSkill(
      dir,
      "nested-fence-ok",
      '---\nname: nested-fence-ok\ndescription: "Nested fence test. Use when verifying valid fences."\n---\n\n# Example\n\n````markdown\n```ts\nconst x = 1;\n```\n````\n',
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    assert.ok(result.diagnostics.some((d) => d.ruleId === "structure/empty-body" && d.skill === "empty-one"));
    assert.ok(
      result.diagnostics.some(
        (d) => d.ruleId === "structure/unclosed-code-fence" && d.skill === "unclosed-fence",
      ),
    );
    assert.equal(
      result.diagnostics.filter(
        (d) => d.ruleId === "structure/unclosed-code-fence" && d.skill === "nested-fence-ok",
      ).length,
      0,
    );
  });
});

test("structure/broken-relative-link: supports angle links with spaces, checks secondary reference links, and ignores target-project backticks", () => {
  withTempRepo((dir) => {
    const sDir = writeSkill(
      dir,
      "link-audit",
      [
        "---",
        "name: link-audit",
        'description: "Audit relative links and prose paths. Use when checking links."',
        "---",
        "",
        "Read [guide](references/Guide.md) and [escape](../other-skill/SKILL.md).",
        "Also inspect `references/missing.md` and `../outside.md`.",
        "Valid links: [real](references/guide.md), [spaced](<references/User guide.md>), [web](https://example.com), [sec](#section), [tpl](references/<name>.md).",
        "Target project instruction: create `docs/adr/` if needed and update `playbooks/deploy.md`.",
        "",
        "```md",
        "[ignored-in-fence](references/does-not-exist.md)",
        "```",
        "",
      ].join("\n"),
    );
    mkdirSync(join(sDir, "references"), { recursive: true });
    writeFileSync(
      join(sDir, "references", "guide.md"),
      "# Guide\n\nBroken secondary link: [missing](nope.md).\n",
      "utf8",
    );
    writeFileSync(join(sDir, "references", "User guide.md"), "# User Guide\n", "utf8");

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const linkFindings = result.diagnostics.filter((d) => d.ruleId === "structure/broken-relative-link");
    assert.ok(linkFindings.some((d) => d.subject === "references/Guide.md" && d.message.includes("guide.md")));
    assert.ok(linkFindings.some((d) => d.subject === "../other-skill/SKILL.md" && d.message.includes("escapes")));
    assert.ok(linkFindings.some((d) => d.subject === "references/missing.md"));
    assert.ok(linkFindings.some((d) => d.subject === "../outside.md" && d.message.includes("escapes")));
    assert.ok(
      linkFindings.some((d) => d.filePath.endsWith("references/guide.md") && d.subject === "nope.md"),
      "broken links inside references/*.md must also be reported",
    );
    assert.ok(!linkFindings.some((d) => d.subject === "references/guide.md"));
    assert.ok(!linkFindings.some((d) => d.subject === "references/User guide.md"), "angle-bracket link with space must resolve cleanly");
    assert.ok(!linkFindings.some((d) => d.subject === "docs/adr/"), "target-project backtick path must stay quiet");
    assert.ok(!linkFindings.some((d) => d.subject === "playbooks/deploy.md"));
    assert.ok(!linkFindings.some((d) => d.subject === "references/does-not-exist.md"));
    assert.ok(!linkFindings.some((d) => d.subject === "references/<name>.md"));
  });
});

test("structure/unreferenced-files & structure/hygiene-and-placeholders: scans references/ and allows container paths like /home/node/app", () => {
  withTempRepo((dir) => {
    const sDir = writeSkill(
      dir,
      "orphan-hygiene",
      [
        "---",
        "name: orphan-hygiene",
        'description: "Check orphans and hygiene placeholders. Use when auditing structure."',
        "---",
        "",
        "Read [level1](references/level1.md).",
        "[TODO: finish this section]",
        "Use `references\\level1.md`, /Users/alice/secret/project, and container workdir /home/node/app.",
        "",
        "```md",
        "[TODO: allowed inside fenced example]",
        "/Users/alice/example-inside-fence",
        "```",
        "",
      ].join("\n"),
    );
    mkdirSync(join(sDir, "references"), { recursive: true });
    writeFileSync(
      join(sDir, "references", "level1.md"),
      "See [level2](level2.md).\n[TODO: unresolved ref placeholder]\n",
      "utf8",
    );
    writeFileSync(join(sDir, "references", "level2.md"), "Deep detail.\n", "utf8");
    writeFileSync(join(sDir, "references", "unused.md"), "Orphaned doc.\n", "utf8");
    writeFileSync(join(sDir, "README.md"), "# Extraneous readme\n", "utf8");

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const unref = result.diagnostics.filter((d) => d.ruleId === "structure/unreferenced-files");
    assert.ok(unref.some((d) => d.subject === "references/unused.md"));
    assert.ok(unref.some((d) => d.subject === "references/level2.md" && d.message.includes("depth")));
    assert.ok(unref.some((d) => d.subject === "README.md"));

    const hygiene = result.diagnostics.filter((d) => d.ruleId === "structure/hygiene-and-placeholders");
    assert.ok(hygiene.some((d) => d.message.includes("[TODO:") && d.severity === "error"));
    assert.ok(
      hygiene.some((d) => d.filePath.endsWith("references/level1.md") && d.message.includes("[TODO:") && d.severity === "error"),
      "unresolved [TODO:] in references/*.md must be flagged",
    );
    assert.ok(hygiene.some((d) => d.message.includes("Windows backslash")));
    assert.ok(hygiene.some((d) => d.message.includes("/Users/alice") && d.severity === "error"));
    assert.equal(hygiene.filter((d) => d.message.includes("/home/node/app")).length, 0, "container path /home/node/app must stay quiet");
    assert.equal(hygiene.filter((d) => d.message.includes("example-inside-fence")).length, 0);
  });
});
