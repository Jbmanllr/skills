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

test("structure/broken-relative-link: resolves backtick-paths in references/*.md against skillDir and ignores Unicode ellipsis and possessive cross-skill refs", () => {
  withTempRepo((dir) => {
    const sDir = writeSkill(
      dir,
      "ref-backtick-base",
      [
        "---",
        "name: ref-backtick-base",
        'description: "Verify backtick path resolution inside references. Use when auditing references."',
        "---",
        "",
        "Read [doc](references/doc.md) and [other](references/other.md).",
        "Run `scripts/check.mjs` when needed.",
        "See cloudflare and its `references/mcp.md`, or sibling-skill's `references/floor-guard.md`.",
        "",
      ].join("\n"),
    );
    mkdirSync(join(sDir, "references"), { recursive: true });
    mkdirSync(join(sDir, "scripts"), { recursive: true });
    writeFileSync(
      join(sDir, "references", "doc.md"),
      [
        "# Doc",
        "",
        "Cite `references/other.md` and `scripts/check.mjs` from skill root.",
        "Placeholder example: `references/…` must stay quiet.",
        "Possessive sibling reference: test-gating's `references/hosted-ci.md` must stay quiet.",
        "Broken Markdown link relative to references/: [missing](missing-sibling.md).",
        "Broken backtick path from skill root: `references/truly-missing.md`.",
        "",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(join(sDir, "references", "other.md"), "# Other\n", "utf8");
    writeFileSync(
      join(sDir, "scripts", "check.mjs"),
      "#!/usr/bin/env node\nconsole.log('ok');\n",
      { mode: 0o755 },
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const linkFindings = result.diagnostics.filter((d) => d.ruleId === "structure/broken-relative-link");
    assert.ok(
      !linkFindings.some((d) => d.subject === "references/other.md"),
      "backticked `references/other.md` inside references/doc.md must resolve against skillDir",
    );
    assert.ok(
      !linkFindings.some((d) => d.subject === "scripts/check.mjs"),
      "backticked `scripts/check.mjs` inside references/doc.md must resolve against skillDir",
    );
    assert.ok(
      !linkFindings.some((d) => d.subject === "references/…"),
      "Unicode ellipsis placeholder `references/…` must stay quiet",
    );
    assert.ok(
      !linkFindings.some((d) => d.subject === "references/mcp.md"),
      "possessive `its references/mcp.md` cross-skill ref must stay quiet",
    );
    assert.ok(
      !linkFindings.some((d) => d.subject === "references/floor-guard.md"),
      "possessive `'s references/floor-guard.md` cross-skill ref must stay quiet",
    );
    assert.ok(
      !linkFindings.some((d) => d.subject === "references/hosted-ci.md"),
      "possessive `'s references/hosted-ci.md` inside references/ must stay quiet",
    );
    assert.ok(
      linkFindings.some((d) => d.filePath.endsWith("references/doc.md") && d.subject === "missing-sibling.md"),
      "standard Markdown link [missing](missing-sibling.md) must still resolve relative to dirname(currentFile)",
    );
    assert.ok(
      linkFindings.some((d) => d.filePath.endsWith("references/doc.md") && d.subject === "references/truly-missing.md"),
      "truly missing backticked `references/truly-missing.md` must still be flagged",
    );
  });
});

test("structure: skips reading >2 MiB reference files in BFS traversal without raw readFileSync", () => {
  withTempRepo((dir) => {
    const sDir = writeSkill(
      dir,
      "oversize-bfs",
      [
        "---",
        "name: oversize-bfs",
        'description: "Ensure BFS traversal respects 2 MiB file cap. Use when checking structure."',
        "---",
        "",
        "See [huge](references/huge.md).",
        "",
      ].join("\n"),
    );
    mkdirSync(join(sDir, "references"), { recursive: true });
    // Over 2 MiB file containing a broken link — discovery skips reading rawBytes (rawBytes: null),
    // so structure BFS must NOT reopen it with readFileSync and emit a link diagnostic from it.
    const hugeContent =
      "# Huge\n\nSee [broken-inside-oversize](does-not-exist.md).\n" + "a".repeat(2 * 1024 * 1024 + 128);
    writeFileSync(join(sDir, "references", "huge.md"), hugeContent, "utf8");

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    assert.ok(
      result.diagnostics.some(
        (d) => d.ruleId === "spec/file-integrity" && d.filePath.endsWith("references/huge.md"),
      ),
      "discovery must report oversize file via spec/file-integrity",
    );
    assert.equal(
      result.diagnostics.filter(
        (d) => d.ruleId === "structure/broken-relative-link" && d.subject === "does-not-exist.md",
      ).length,
      0,
      "structure BFS must NOT bypass the 2 MiB discovery cap with raw readFileSync",
    );
  });
});

test("structure/unreferenced-files: blocks bundled evals/ directory and holdout manifests in --mode repo only", () => {
  withTempRepo((dir) => {
    const evalsSkill = writeSkill(
      dir,
      "bundled-evals",
      '---\nname: bundled-evals\ndescription: "Test evals boundary. Use when checking repo boundaries."\n---\n\nRun checks.\n',
    );
    mkdirSync(join(evalsSkill, "evals"), { recursive: true });
    writeFileSync(join(evalsSkill, "evals", "evals.json"), "{}\n", "utf8");

    const holdoutSkill = writeSkill(
      dir,
      "bundled-holdout",
      '---\nname: bundled-holdout\ndescription: "Test holdout manifest boundary. Use when checking repo boundaries."\n---\n\nRun checks.\n',
    );
    writeFileSync(join(holdoutSkill, "holdout.yaml"), "tasks: []\n", "utf8");

    const repoRes = runDoctor({ rootDir: dir, mode: "repo" });
    assert.ok(
      repoRes.diagnostics.some(
        (d) =>
          d.ruleId === "structure/unreferenced-files" &&
          d.skill === "bundled-evals" &&
          d.severity === "error" &&
          d.subject === "bundled-evals-dir",
      ),
      "bundled evals/ dir must emit a blocking error in --mode repo",
    );
    assert.ok(
      repoRes.diagnostics.some(
        (d) =>
          d.ruleId === "structure/unreferenced-files" &&
          d.skill === "bundled-holdout" &&
          d.severity === "error" &&
          d.subject?.startsWith("bundled-eval-manifest:"),
      ),
      "bundled holdout.yaml must emit a blocking error in --mode repo",
    );

    // In --mode catalog, third-party skills with evals/ must NOT trigger repo-only evals/ errors.
    const catRes = runDoctor({ rootDir: dir, roots: [join(dir, "skills")], mode: "catalog" });
    assert.equal(
      catRes.diagnostics.filter(
        (d) =>
          d.subject === "bundled-evals-dir" || d.subject?.startsWith("bundled-eval-manifest:"),
      ).length,
      0,
      "bundled evals/ boundary check must be repo-only",
    );
  });
});

test("structure/hygiene-and-placeholders: reports multiple home paths per line, allows /Users/you, catches mid-line [TODO:] and linked root markdown", () => {
  withTempRepo((dir) => {
    const sDir = writeSkill(
      dir,
      "hygiene-multi",
      [
        "---",
        "name: hygiene-multi",
        'description: "Verify hygiene multi-match and root linked docs. Use when auditing hygiene."',
        "---",
        "",
        "Compare /Users/alice/one.md and /Users/bob/two.md on the same line.",
        "Generic doc example: /Users/you/my_app stays quiet.",
        "Complete this workflow and [TODO: fill remaining detail] before shipping.",
        "Keep inline code `[TODO:]` documentation mentions quiet.",
        "Read [root guide](guide.md) for more details.",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(sDir, "guide.md"),
      "# Root Guide\n\nFollow steps and [TODO: finish root guide] using /Users/carol/local.\n",
      "utf8",
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const hygiene = result.diagnostics.filter((d) => d.ruleId === "structure/hygiene-and-placeholders");
    assert.ok(
      hygiene.some((d) => d.subject === "hardcoded-home:/Users/alice/one.md"),
      "first home path on line must be reported",
    );
    assert.ok(
      hygiene.some((d) => d.subject === "hardcoded-home:/Users/bob/two.md"),
      "second home path on the same line must ALSO be reported",
    );
    assert.equal(
      hygiene.filter((d) => d.message.includes("/Users/you/")).length,
      0,
      "generic /Users/you/... example must stay quiet",
    );
    assert.ok(
      hygiene.some((d) => d.filePath.endsWith("SKILL.md") && d.line === 8 && d.message.includes("[TODO:")),
      "mid-line [TODO: ...] placeholder must be detected",
    );
    assert.equal(
      hygiene.filter((d) => d.filePath.endsWith("SKILL.md") && d.line === 9).length,
      0,
      "inline-code `[TODO:]` documentation mention must stay quiet",
    );
    assert.ok(
      hygiene.some((d) => d.filePath.endsWith("guide.md") && d.message.includes("[TODO:")),
      "linked root-level guide.md must be scanned for [TODO:] placeholders",
    );
    assert.ok(
      hygiene.some((d) => d.filePath.endsWith("guide.md") && d.subject === "hardcoded-home:/Users/carol/local"),
      "linked root-level guide.md must be scanned for hardcoded home paths",
    );
    const todoDiag = hygiene.find((d) => d.subject?.startsWith("todo:"));
    const homeDiag = hygiene.find((d) => d.subject === "hardcoded-home:/Users/alice/one.md");
    assert.equal(todoDiag?.autofix, "never", "non-autofixable [TODO:] findings should report autofix: never");
    assert.equal(homeDiag?.autofix, "never", "non-autofixable hardcoded-home findings should report autofix: never");
  });
});

test("structure/broken-relative-link: includes peer-skill prefix guidance on backtick-path diagnostics in SKILL.md and references/, but not on Markdown links", () => {
  withTempRepo((dir) => {
    const sDir = writeSkill(
      dir,
      "peer-hint-check",
      [
        "---",
        "name: peer-hint-check",
        'description: "Verify peer-skill prefix guidance on broken backtick paths. Use when checking link hints."',
        "---",
        "",
        "Read [guide](references/guide.md).",
        "Conjoined peer paths: see `peer-skill`'s `references/a.md` and `references/b.md`.",
        "Broken markdown link: [broken-md](references/missing-md.md).",
        "",
      ].join("\n"),
    );
    mkdirSync(join(sDir, "references"), { recursive: true });
    writeFileSync(
      join(sDir, "references", "guide.md"),
      [
        "# Guide",
        "",
        "Conjoined peer paths in reference: see `peer-skill`'s `references/a.md` and `scripts/run.mjs`.",
        "Broken markdown link in reference: [broken-sub](missing-sub.md).",
        "",
      ].join("\n"),
      "utf8",
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const linkFindings = result.diagnostics.filter((d) => d.ruleId === "structure/broken-relative-link");

    // Possessively prefixed first peer path stays quiet in both SKILL.md and references/guide.md.
    assert.equal(
      linkFindings.filter((d) => d.subject === "references/a.md").length,
      0,
      "possessively prefixed peer path must stay quiet",
    );

    // 1. Unprefixed second backtick path in SKILL.md gets actionable message + hint.
    const skillBacktick = linkFindings.find(
      (d) => d.filePath.endsWith("SKILL.md") && d.subject === "references/b.md",
    );
    assert.ok(skillBacktick, "unprefixed second backtick path in SKILL.md must be flagged");
    assert.match(skillBacktick.message, /`<peer>`'s or "its"/);
    assert.match(skillBacktick.hint ?? "", /`<peer>`'s or "its"/);

    // 2. Unprefixed second backtick path in references/guide.md gets actionable message + hint.
    const refBacktick = linkFindings.find(
      (d) => d.filePath.endsWith("references/guide.md") && d.subject === "scripts/run.mjs",
    );
    assert.ok(refBacktick, "unprefixed second backtick path in references/guide.md must be flagged");
    assert.match(refBacktick.message, /`<peer>`'s or "its"/);
    assert.match(refBacktick.hint ?? "", /`<peer>`'s or "its"/);

    // 3. Standard Markdown links must NOT include peer-skill backtick guidance.
    const skillMdLink = linkFindings.find(
      (d) => d.filePath.endsWith("SKILL.md") && d.subject === "references/missing-md.md",
    );
    assert.ok(skillMdLink, "broken Markdown link in SKILL.md must be flagged");
    assert.doesNotMatch(skillMdLink.message, /peer-skill/i);
    assert.doesNotMatch(skillMdLink.hint ?? "", /peer-skill/i);

    const refMdLink = linkFindings.find(
      (d) => d.filePath.endsWith("references/guide.md") && d.subject === "missing-sub.md",
    );
    assert.ok(refMdLink, "broken Markdown link in references/guide.md must be flagged");
    assert.doesNotMatch(refMdLink.message, /peer-skill/i);
    assert.doesNotMatch(refMdLink.hint ?? "", /peer-skill/i);
  });
});
