import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { checkXrefContracts } from "../check-xref-contracts.ts";
import { checkDocsSync, generateRulesMarkdown } from "../sync-rules-doc.ts";

function withTempRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), "xref-contracts-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeSkillFile(repoDir, slug, relPath, content) {
  const fullPath = join(repoDir, "skills", slug, relPath);
  mkdirSync(join(fullPath, ".."), { recursive: true });
  writeFileSync(fullPath, content, "utf8");
}

function createValidStackPack(repoDir, slug, extraSlots = []) {
  const slots = [
    "references/v0-toolchain.md",
    "references/design-and-idioms.md",
    "references/review-footguns.md",
    "references/testing-and-perf.md",
    ...extraSlots,
  ];
  const links = slots.map((s) => `- [${s}](${s})`).join("\n");
  writeSkillFile(
    repoDir,
    slug,
    "SKILL.md",
    [
      "---",
      `name: ${slug}`,
      `description: "Specialist rules for ${slug}. Use when working on ${slug}."`,
      "license: MIT",
      "metadata:",
      '  internal: "true"',
      '  layer: "stack"',
      '  slot_schema: "v1"',
      "---",
      "",
      `# ${slug}`,
      "",
      "Run `oxlint` and `squawk` as configured for this stack.",
      "",
      links,
      "",
    ].join("\n"),
  );
  for (const slot of slots) {
    writeSkillFile(repoDir, slug, slot, `# ${slot}\n\nDetails for ${slug}.\n`);
  }
}

function writeMinimalSyncedDocs(repoDir, publicSlugs = []) {
  mkdirSync(join(repoDir, "docs"), { recursive: true });
  writeFileSync(join(repoDir, "docs", "RULES.md"), generateRulesMarkdown(), "utf8");
  const rows =
    publicSlugs.length > 0
      ? publicSlugs.map((slug) => `| \`${slug}\` | Description for ${slug} |`)
      : ["| _None_ | Empty |"];
  writeFileSync(
    join(repoDir, "README.md"),
    [
      "# Skills",
      "",
      "### Public Skills",
      "",
      "| Skill | Description |",
      "| --- | --- |",
      ...rows,
      "",
    ].join("\n"),
    "utf8",
  );
}

test("passes valid repo with generalist + stack packs and possessive reference/script refs (including conjunctive and its)", () => {
  withTempRepo((dir) => {
    createValidStackPack(dir, "stack-postgres-data", ["references/migrations-rls.md"]);
    createValidStackPack(dir, "stack-web-ui", ["references/a11y-rendering.md"]);
    createValidStackPack(dir, "stack-rust", ["references/unsafe-ffi-formal.md"]);
    createValidStackPack(dir, "stack-c-cpp", ["references/unsafe-ffi-formal.md"]);

    writeSkillFile(
      dir,
      "peer-helper",
      "SKILL.md",
      [
        "---",
        "name: peer-helper",
        'description: "Peer helper skill. Use when verifying peer scripts."',
        "license: MIT",
        "metadata:",
        '  layer: "generalist"',
        "---",
        "",
        "# Peer Helper",
        "",
        "Run `node scripts/verify-gate.mjs`.",
        "",
      ].join("\n"),
    );
    writeSkillFile(dir, "peer-helper", "scripts/verify-gate.mjs", "#!/usr/bin/env node\n");

    writeSkillFile(
      dir,
      "core-review",
      "SKILL.md",
      [
        "---",
        "name: core-review",
        'description: "Generalist review skill. Use when reviewing diffs."',
        "license: MIT",
        "metadata:",
        '  layer: "generalist"',
        "---",
        "",
        "# Core Review",
        "",
        "If the `stack-postgres-data` skill is installed, load its `references/migrations-rls.md` (and its `references/v0-toolchain.md`).",
        "Load `stack-postgres-data`'s `references/review-footguns.md` and its `references/testing-and-perf.md`.",
        "Also check `peer-helper`'s `scripts/verify-gate.mjs` and `stack-go`\u2019s `references/review-footguns.md`.",
        "If `evidence-review` is installed, run its `scripts/pass0-ledger.mjs`; if `harness-gating` is installed, run its `scripts/harness-gate.mjs`.",
        "If `untangle-evolve` is installed, invoke its `scripts/untangle-transition-gate.mjs` and its `references/release-switch-and-expand-contract.md`.",
        "If `writing-for-agents` is installed, follow its `references/style-guide.md`.",
        "When choosing a slot dynamically, load its `references/<slot>.md` and `stack-go`'s `references/<slot>.md`.",
        "",
      ].join("\n"),
    );
    writeSkillFile(
      dir,
      "core-review",
      "references/handoffs.md",
      [
        "# Handoffs",
        "",
        "Delegate web rendering audits to `stack-web-ui`'s `references/a11y-rendering.md`.",
        "Delegate systems safety checks to `stack-rust`'s `references/unsafe-ffi-formal.md` or `stack-c-cpp`'s `references/unsafe-ffi-formal.md`.",
        "",
      ].join("\n"),
    );

    const result = checkXrefContracts(dir);
    assert.equal(result.ok, true, `Expected pass, got errors:\n${result.errors.join("\n")}`);
    assert.deepEqual(result.errors, []);
    assert.equal(result.checkedSkills, 6);
    assert.equal(result.checkedRefs, 14);
  });
});

test("xref/valid-peer-slot: rejects broken on-disk refs, case mismatches, unknown peers, typoed planned slots, and ignores disk-present planned allowlist", () => {
  withTempRepo((dir) => {
    // Existing on-disk peer skill with lowercase guide.md and no scripts/missing.mjs.
    writeSkillFile(
      dir,
      "evidence-review",
      "SKILL.md",
      [
        "---",
        "name: evidence-review",
        'description: "Evidence review skill on disk. Use when reviewing code."',
        "license: MIT",
        "metadata:",
        '  layer: "generalist"',
        "---",
        "",
        "# Evidence Review",
        "",
        "On-disk peer skill.",
        "",
      ].join("\n"),
    );
    writeSkillFile(dir, "evidence-review", "references/guide.md", "# Guide\n");

    writeSkillFile(
      dir,
      "caller-skill",
      "SKILL.md",
      [
        "---",
        "name: caller-skill",
        'description: "Caller skill for broken xref test. Use when testing."',
        "license: MIT",
        "metadata:",
        '  layer: "generalist"',
        "---",
        "",
        "# Caller",
        "",
        "Broken on-disk reference: load `evidence-review`'s `references/missing.md`.",
        "Disk wins over plannedRepoPeers: load `evidence-review`'s `references/pass3-refutation-and-preservation.md`.",
        "Broken on-disk script: if `evidence-review` is installed, run its `scripts/pass0-ledger.mjs`.",
        "Case-mismatched on-disk file: load `evidence-review`'s `references/Guide.md`.",
        "Unknown peer via Pattern A: load `ghost-skill`'s `references/foo.md`.",
        "Unknown peer via Pattern B: if `mystery-peer` is installed, run its `scripts/check.mjs`.",
        "Second peer in same sentence after Pattern A: load `evidence-review`'s `references/guide.md` (or `second-unknown` and its `references/bar.md`).",
        "Typoed planned slot: if `untangle-evolve` is installed, run its `scripts/untangle-typo.mjs`.",
        "Disallowed Slot 5 on planned stack pack: load `stack-go`'s `references/migrations-rls.md`.",
        "```markdown",
        "Fenced block must be ignored: load `not-a-real-peer`'s `references/nope.md`.",
        "```",
        "",
      ].join("\n"),
    );
    writeSkillFile(
      dir,
      "caller-skill",
      "references/nested-ref.md",
      [
        "# Nested Ref",
        "",
        "Broken peer ref inside references/: load `system-architect`'s `references/does-not-exist.md`.",
        "~~~md",
        "Tilde fenced block must be ignored: load `also-ignored`'s `scripts/fake.mjs`.",
        "~~~",
        "",
      ].join("\n"),
    );

    const result = checkXrefContracts(dir);
    assert.equal(result.ok, false);
    assert.equal(result.errors.length, 10, `Expected 10 errors, got:\n${result.errors.join("\n")}`);
    assert.ok(result.errors.some((e) => e.includes("[xref/valid-peer-slot]") && e.includes("references/missing.md")));
    assert.ok(
      result.errors.some(
        (e) =>
          e.includes("[xref/valid-peer-slot]") &&
          e.includes('peer skill "evidence-review" exists on disk') &&
          e.includes("references/pass3-refutation-and-preservation.md"),
      ),
      "on-disk skill must override plannedRepoPeers so missing disk slots fail",
    );
    assert.ok(result.errors.some((e) => e.includes("scripts/pass0-ledger.mjs")));
    assert.ok(result.errors.some((e) => e.includes("references/Guide.md")));
    assert.ok(result.errors.some((e) => e.includes('unknown peer skill "ghost-skill"')));
    assert.ok(result.errors.some((e) => e.includes('unknown peer skill "mystery-peer"')));
    assert.ok(result.errors.some((e) => e.includes('unknown peer skill "second-unknown"')));
    assert.ok(result.errors.some((e) => e.includes("scripts/untangle-typo.mjs")));
    assert.ok(result.errors.some((e) => e.includes("references/migrations-rls.md")));
    assert.ok(result.errors.some((e) => e.includes("references/nested-ref.md:3") && e.includes("references/does-not-exist.md")));
    assert.ok(!result.errors.some((e) => e.includes("not-a-real-peer") || e.includes("also-ignored")));
  });
});

test("xref/stack-slot-schema: rejects missing mandatory slot, disallowed extra slot, wrong Slot-5 pack, missing metadata, and oversize SKILL.md", () => {
  withTempRepo((dir) => {
    // 1. Missing mandatory slot + missing slot_schema + wrong pack for migrations-rls.md + disallowed extra slot + nested ref.
    writeSkillFile(
      dir,
      "stack-typescript",
      "SKILL.md",
      [
        "---",
        "name: stack-typescript",
        'description: "TypeScript pack. Use for TS repos."',
        "license: MIT",
        "metadata:",
        '  internal: "true"',
        "---",
        "",
        "# Stack TypeScript",
        "",
        "Missing layer, slot_schema, and testing-and-perf.md.",
        "",
      ].join("\n"),
    );
    writeSkillFile(dir, "stack-typescript", "references/v0-toolchain.md", "# V0\n");
    writeSkillFile(dir, "stack-typescript", "references/design-and-idioms.md", "# Design\n");
    writeSkillFile(dir, "stack-typescript", "references/review-footguns.md", "# Footguns\n");
    writeSkillFile(dir, "stack-typescript", "references/migrations-rls.md", "# Wrong pack\n");
    writeSkillFile(dir, "stack-typescript", "references/extra-stuff.md", "# Disallowed\n");
    writeSkillFile(dir, "stack-typescript", "references/sub/nested.md", "# Nested\n");

    // 2. Oversize line count (> 200 lines) in stack-go.
    createValidStackPack(dir, "stack-go");
    const longLines = Array.from({ length: 205 }, (_, i) => `Line ${i + 1}`).join("\n");
    writeSkillFile(
      dir,
      "stack-go",
      "SKILL.md",
      [
        "---",
        "name: stack-go",
        'description: "Go pack. Use for Go repos."',
        "license: MIT",
        "metadata:",
        '  layer: "stack"',
        '  slot_schema: "v1"',
        "---",
        "",
        longLines,
        "",
      ].join("\n"),
    );

    // 3. Oversize body bytes (> 8000 bytes) under 200 lines in stack-python.
    createValidStackPack(dir, "stack-python");
    const longBody = Array.from({ length: 10 }, () => "x".repeat(900)).join("\n");
    writeSkillFile(
      dir,
      "stack-python",
      "SKILL.md",
      [
        "---",
        "name: stack-python",
        'description: "Python pack. Use for Python repos."',
        "license: MIT",
        "metadata:",
        '  layer: "stack"',
        '  slot_schema: "v1"',
        "---",
        "",
        longBody,
        "",
      ].join("\n"),
    );

    const result = checkXrefContracts(dir);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes("[xref/stack-slot-schema]") && e.includes('metadata.layer: "stack"')));
    assert.ok(result.errors.some((e) => e.includes("[xref/stack-slot-schema]") && e.includes('metadata.slot_schema: "v1"')));
    assert.ok(result.errors.some((e) => e.includes('missing mandatory slot "references/testing-and-perf.md"')));
    assert.ok(
      result.errors.some(
        (e) =>
          e.includes('Slot 5 "references/migrations-rls.md"') &&
          e.includes('not permitted for stack pack "stack-typescript"'),
      ),
    );
    assert.ok(result.errors.some((e) => e.includes('disallowed extra reference "references/extra-stuff.md"')));
    assert.ok(result.errors.some((e) => e.includes('disallowed nested reference "references/sub/nested.md"')));
    assert.ok(result.errors.some((e) => e.includes("stack-go") && e.includes("max 200")));
    assert.ok(result.errors.some((e) => e.includes("stack-python") && e.includes("max 8000")));
  });
});

test("xref/no-stack-tool-leak: flags generalist leaks with exact file:line while exempting stack packs, fences, counterexamples, and partial words", () => {
  withTempRepo((dir) => {
    // Stack pack mentioning stack tools must PASS.
    createValidStackPack(dir, "stack-typescript");

    // Unlayered skill (no metadata.layer) mentioning stack tools must PASS.
    writeSkillFile(
      dir,
      "meta-audit",
      "SKILL.md",
      [
        "---",
        "name: meta-audit",
        'description: "Meta audit skill without generalist layer. Use when auditing."',
        "license: MIT",
        "---",
        "",
        "# Meta Audit",
        "",
        "Discusses oxlint and squawk in general.",
        "",
      ].join("\n"),
    );

    // Generalist skill with clean exemptions + real leaks in SKILL.md and references/.
    writeSkillFile(
      dir,
      "leaky-generalist",
      "SKILL.md",
      [
        "---",
        "name: leaky-generalist",
        'description: "Generalist skill. Use when reviewing."',
        "license: MIT",
        "metadata:",
        '  layer: "generalist"',
        "---",
        "",
        "# Leaky Generalist",
        "",
        "Avoid hardcoding oxlint flags in generalist prose.",
        "Never hardcode squawk or ruff commands directly here.",
        "Anti-pattern: invoking clippy from a generalist skill.",
        "Whole-word boundary checks: gruff, asynctest, boxlint, file-size-limit.",
        "Run `oxlint` before committing.",
        "For example, run SQUAWK on migrations.",
        "```bash",
        "oxlint --type-aware",
        "squawk migrations/*.sql",
        "```",
        "",
      ].join("\n"),
    );
    writeSkillFile(
      dir,
      "leaky-generalist",
      "references/checks.md",
      [
        "# Checks",
        "",
        "Verify bundle budgets with `size-limit` and check cycles with `dependency-cruiser`.",
        "~~~sh",
        "golangci-lint run",
        "~~~",
        "",
      ].join("\n"),
    );

    const result = checkXrefContracts(dir);
    assert.equal(result.ok, false);
    assert.equal(result.errors.length, 4, `Expected 4 leaks, got:\n${result.errors.join("\n")}`);
    assert.ok(
      result.errors.some(
        (e) =>
          e.includes("[xref/no-stack-tool-leak]") &&
          e.includes("skills/leaky-generalist/SKILL.md:15") &&
          e.includes('"oxlint"'),
      ),
    );
    assert.ok(
      result.errors.some(
        (e) =>
          e.includes("[xref/no-stack-tool-leak]") &&
          e.includes("skills/leaky-generalist/SKILL.md:16") &&
          e.includes('"squawk"'),
      ),
    );
    assert.ok(
      result.errors.some(
        (e) =>
          e.includes("[xref/no-stack-tool-leak]") &&
          e.includes("skills/leaky-generalist/references/checks.md:3") &&
          e.includes('"size-limit"'),
      ),
    );
    assert.ok(
      result.errors.some(
        (e) =>
          e.includes("[xref/no-stack-tool-leak]") &&
          e.includes("skills/leaky-generalist/references/checks.md:3") &&
          e.includes('"dependency-cruiser"'),
      ),
    );
  });
});

test("allowlist validation: respects custom repo scripts/xref-allowlist.json and rejects malformed JSON cleanly", () => {
  withTempRepo((dir) => {
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(
      join(dir, "scripts", "xref-allowlist.json"),
      JSON.stringify({
        version: 1,
        externalOptionalPeers: ["custom-external"],
        plannedRepoPeers: {
          "custom-planned": ["references/custom-slot.md"],
        },
        stackOwnedTools: ["custom-linter"],
      }),
      "utf8",
    );
    writeSkillFile(
      dir,
      "gen-custom",
      "SKILL.md",
      [
        "---",
        "name: gen-custom",
        'description: "Custom allowlist test. Use when testing."',
        "license: MIT",
        "metadata:",
        '  layer: "generalist"',
        "---",
        "",
        "Load `custom-external`'s `references/anything.md` and `custom-planned`'s `references/custom-slot.md`.",
        "This mentions oxlint (not in custom list) cleanly.",
        "",
      ].join("\n"),
    );

    const valid = checkXrefContracts(dir);
    assert.equal(valid.ok, true, `Expected custom allowlist pass, got:\n${valid.errors.join("\n")}`);

    // Now write invalid JSON and verify explicit error without throwing.
    writeFileSync(join(dir, "scripts", "xref-allowlist.json"), "{ invalid json", "utf8");
    const broken = checkXrefContracts(dir);
    assert.equal(broken.ok, false);
    assert.ok(broken.errors.some((e) => e.includes("[xref/allowlist-invalid]")));
  });
});

test("CLI seam: --help exits 0, unknown flag exits 64, --format json emits clean JSON with exit 0/1", () => {
  const cliPath = resolve("scripts/check-xref-contracts.ts");

  const helpRes = spawnSync(process.execPath, [cliPath, "--help"], { encoding: "utf8" });
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /Usage:/);

  const badFlag = spawnSync(process.execPath, [cliPath, "--bogus"], { encoding: "utf8" });
  assert.equal(badFlag.status, 64);
  assert.match(badFlag.stderr, /CLI error:/);

  withTempRepo((dir) => {
    writeSkillFile(
      dir,
      "gen-bad",
      "SKILL.md",
      [
        "---",
        "name: gen-bad",
        'description: "Bad generalist. Use when testing CLI."',
        "license: MIT",
        "metadata:",
        '  layer: "generalist"',
        "---",
        "",
        "Run `oxlint` directly.",
        "",
      ].join("\n"),
    );
    const failJson = spawnSync(process.execPath, [cliPath, "--root", dir, "--format", "json"], {
      encoding: "utf8",
    });
    assert.equal(failJson.status, 1);
    const parsed = JSON.parse(failJson.stdout);
    assert.equal(parsed.ok, false);
    assert.ok(parsed.errors.some((e) => e.includes("[xref/no-stack-tool-leak]")));
  });
});

test("checkDocsSync integration: passes on minimal temp repo without xref-allowlist.json and fails on xref contract violations", () => {
  withTempRepo((dir) => {
    writeMinimalSyncedDocs(dir, ["alpha-skill"]);
    writeSkillFile(
      dir,
      "alpha-skill",
      "SKILL.md",
      [
        "---",
        "name: alpha-skill",
        'description: "Alpha helper. Use when testing docs sync."',
        "license: MIT",
        "---",
        "",
        "Clean body without scripts/xref-allowlist.json present in temp dir.",
        "",
      ].join("\n"),
    );

    const clean = checkDocsSync(dir);
    assert.equal(clean.ok, true, `Expected clean docs sync, got:\n${clean.errors.join("\n")}`);

    // Introduce a generalist skill with a leaked stack tool -> checkDocsSync MUST fail!
    writeSkillFile(
      dir,
      "leaky-internal",
      "SKILL.md",
      [
        "---",
        "name: leaky-internal",
        'description: "Internal generalist skill. Use when testing."',
        "license: MIT",
        "metadata:",
        '  internal: "true"',
        '  layer: "generalist"',
        "---",
        "",
        "Run `squawk` directly on SQL files.",
        "",
      ].join("\n"),
    );

    const leaky = checkDocsSync(dir);
    assert.equal(leaky.ok, false, "checkDocsSync must propagate xref contract failures");
    assert.ok(leaky.errors.some((e) => e.includes("[xref/no-stack-tool-leak]")));
  });
});

test("no-internal-atlas-tag: flags leaked Pack B..F tags across description, SKILL.md, and references while allowing Pack A, fences, counterexamples, and lowercase prose", () => {
  withTempRepo((dir) => {
    writeSkillFile(
      dir,
      "clean-atlas",
      "SKILL.md",
      [
        "---",
        "name: clean-atlas",
        'description: "Clean skill referencing Pack A and backpack B2 safely. Use when verifying."',
        "license: MIT",
        "---",
        "",
        "See Pack A for the canonical baseline.",
        "Never embed Pack B2 or Pack D1 labels in skill prose.",
        "Lowercase prose like pack b or pack c is normal English.",
        "",
        "```text",
        "Pack B2 and Pack F inside a fenced example must be ignored.",
        "```",
        "",
      ].join("\n"),
    );

    const clean = checkXrefContracts(dir);
    assert.equal(clean.ok, true, `Expected 0 errors on clean atlas skill, got:\n${clean.errors.join("\n")}`);

    writeSkillFile(
      dir,
      "leaked-atlas",
      "SKILL.md",
      [
        "---",
        "name: leaked-atlas",
        'description: "Implements Pack C3 checks. Use when auditing."',
        "license: MIT",
        "---",
        "",
        "Follow Pack B2 for architecture and Pack F for closure.",
        "",
      ].join("\n"),
    );
    writeSkillFile(
      dir,
      "leaked-atlas",
      "references/guide.md",
      [
        "# Guide",
        "",
        "Detailed steps from Pack D1 belong here.",
        "",
      ].join("\n"),
    );

    const leaky = checkXrefContracts(dir);
    assert.equal(leaky.ok, false, "Expected leaked Pack B..F atlas tags to fail");
    assert.ok(
      leaky.errors.some(
        (e) =>
          e.includes("[xref/no-internal-atlas-tag]") &&
          e.includes("skills/leaked-atlas/SKILL.md:3") &&
          e.includes('"Pack C3"'),
      ),
      `Expected description Pack C3 error, got:\n${leaky.errors.join("\n")}`,
    );
    assert.ok(
      leaky.errors.some(
        (e) =>
          e.includes("[xref/no-internal-atlas-tag]") &&
          e.includes("skills/leaked-atlas/SKILL.md:7") &&
          e.includes('"Pack B2"'),
      ),
      `Expected body Pack B2 error, got:\n${leaky.errors.join("\n")}`,
    );
    assert.ok(
      leaky.errors.some(
        (e) =>
          e.includes("[xref/no-internal-atlas-tag]") &&
          e.includes("skills/leaked-atlas/SKILL.md:7") &&
          e.includes('"Pack F"'),
      ),
      `Expected body Pack F error, got:\n${leaky.errors.join("\n")}`,
    );
    assert.ok(
      leaky.errors.some(
        (e) =>
          e.includes("[xref/no-internal-atlas-tag]") &&
          e.includes("skills/leaked-atlas/references/guide.md:3") &&
          e.includes('"Pack D1"'),
      ),
      `Expected references Pack D1 error, got:\n${leaky.errors.join("\n")}`,
    );
  });
});
