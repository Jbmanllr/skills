import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { parse as parseYaml } from "yaml";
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

test("new-skill: scaffolds flat depth-1 Open 5-Key skill with quoted metadata.internal, rejects traversal/reserved names and bogus flags cleanly", () => {
  withTempDir((dir) => {
    assert.throws(() => scaffoldSkill({ repoRoot: dir, name: "../escape" }), /invalid/i);
    assert.throws(() => scaffoldSkill({ repoRoot: dir, name: "a/b" }), /invalid/i);
    assert.throws(() => scaffoldSkill({ repoRoot: dir, name: "skill-doctor" }), /reserved/i);

    const bogus = spawnSync(process.execPath, [resolve("scripts/new-skill.ts"), "--bogus-flag"], {
      encoding: "utf8",
    });
    assert.equal(bogus.status, 64);
    assert.ok(!bogus.stderr.includes("at parseArgs"), "unknown flags must exit 64 cleanly without a stack trace");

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
    assert.match(content, /^name: "?demo-check"?$/m);
    assert.ok(content.includes('internal: "true"'));
    assert.ok(!content.includes("disable-model-invocation"));

    // Untouched scaffold with [TODO:] MUST fail repo gate until placeholders are replaced!
    const rawReport = runDoctor({ rootDir: dir, mode: "repo" });
    assert.ok(
      rawReport.diagnostics.some(
        (d) => d.ruleId === "structure/hygiene-and-placeholders" && d.severity === "error",
      ),
      "unresolved scaffold [TODO:] must block in repo mode",
    );

    const scriptPath = join(created.skillDir, "scripts", "demo-check.mjs");
    assert.ok(existsSync(scriptPath));
    if (process.platform !== "win32") {
      assert.notEqual(statSync(scriptPath).mode & 0o111, 0, "scaffolded script must be executable");
    }

    // Replace TODOs in SKILL.md and references/guide.md -> 0 errors!
    const finalized = content
      .replace(
        /description: "\[TODO:[^\n"]+"/,
        'description: "Verify demo workspace invariants deterministically. Use when auditing demo projects."',
      )
      .replace(/\[TODO:[^\n]+\]/g, "Run the bundled script and verify zero errors.");
    writeFileSync(created.skillMdPath, finalized, "utf8");
    writeFileSync(
      join(created.skillDir, "references", "guide.md"),
      "# Demo Check Reference\n\nDetailed branch instructions.\n",
      "utf8",
    );

    const report = runDoctor({ rootDir: dir, mode: "repo" });
    const errors = report.diagnostics.filter((d) => d.severity === "error");
    assert.deepEqual(errors, [], `Expected 0 errors on finalized skill, got: ${JSON.stringify(errors)}`);
  });
});

test("sync-rules-doc: enforces strict bidirectional README ### Public Skills parity and rejects missing README", () => {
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
    writeFileSync(join(dir, "docs", "RULES.md"), md, "utf8");

    // Missing README.md must fail explicitly!
    const noReadme = checkDocsSync(dir);
    assert.equal(noReadme.ok, false);
    assert.ok(noReadme.errors.some((e) => e.includes("README.md is missing")));

    // Mentioning `alpha-skill` ONLY in an internal section (empty Public Skills table) MUST fail!
    writeFileSync(
      join(dir, "README.md"),
      [
        "# Skills",
        "",
        "### Public Skills",
        "",
        "| Skill | Description |",
        "| --- | --- |",
        "| _None_ | Empty |",
        "",
        "### Internal Skills",
        "",
        "| `alpha-skill` | Mentioned only here |",
        "",
      ].join("\n"),
      "utf8",
    );
    const wrongSection = checkDocsSync(dir);
    assert.equal(wrongSection.ok, false);
    assert.ok(wrongSection.errors.some((e) => e.includes("alpha-skill")));

    // Listing a stale deleted skill in Public Skills MUST also fail (bidirectional)!
    writeFileSync(
      join(dir, "README.md"),
      [
        "# Skills",
        "",
        "### Public Skills",
        "",
        "| Skill | Description |",
        "| --- | --- |",
        "| `alpha-skill` | Alpha |",
        "| `ghost-skill` | Deleted skill |",
        "",
      ].join("\n"),
      "utf8",
    );
    const staleRow = checkDocsSync(dir);
    assert.equal(staleRow.ok, false);
    assert.ok(staleRow.errors.some((e) => e.includes("ghost-skill")));

    // Exact match passes!
    writeFileSync(
      join(dir, "README.md"),
      [
        "# Skills",
        "",
        "### Public Skills",
        "",
        "| Skill | Description |",
        "| --- | --- |",
        "| `alpha-skill` | Alpha |",
        "",
      ].join("\n"),
      "utf8",
    );
    const synced = checkDocsSync(dir);
    assert.equal(synced.ok, true);
  });
});

function collectDtsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectDtsFiles(abs, out);
    } else if (entry.isFile() && entry.name.endsWith(".d.ts")) {
      out.push(abs);
    }
  }
  return out;
}

test("build: emitted dist/**/*.d.ts contain zero relative .ts specifiers", () => {
  const relTsSpecifierRe = /(?:from\s+["']|import\(\s*["'])\.\.?\/[^"']+\.ts["']/;

  // Test scripts/build.mjs end-to-end into an isolated output directory (safe under parallel node --test).
  withTempDir((tmpOut) => {
    const res = spawnSync(
      process.execPath,
      [resolve("scripts/build.mjs"), "--out-dir", tmpOut],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 0, `build.mjs --out-dir failed: ${res.stderr}`);
    const dtsFiles = collectDtsFiles(tmpOut);
    assert.ok(dtsFiles.length >= 10, `expected emitted .d.ts files in ${tmpOut}, found ${dtsFiles.length}`);
    for (const file of dtsFiles) {
      const content = readFileSync(file, "utf8");
      assert.ok(
        !relTsSpecifierRe.test(content),
        `Found unrewritten relative .ts specifier in ${file}:\n${content}`,
      );
    }
    const indexDts = readFileSync(join(tmpOut, "index.d.ts"), "utf8");
    assert.ok(indexDts.includes('from "./engine.js"'), "expected index.d.ts to export from ./engine.js");
  });

  // Custom non-empty --out-dir MUST be refused without deleting existing files!
  withTempDir((nonEmptyOut) => {
    const sentinel = join(nonEmptyOut, "keep-me.txt");
    writeFileSync(sentinel, "do not delete\n", "utf8");
    const refused = spawnSync(
      process.execPath,
      [resolve("scripts/build.mjs"), "--out-dir", nonEmptyOut],
      { encoding: "utf8" },
    );
    assert.notEqual(refused.status, 0, "build.mjs must exit non-zero for a non-empty custom --out-dir");
    assert.match(refused.stderr, /non-empty|refus/i);
    assert.equal(
      readFileSync(sentinel, "utf8"),
      "do not delete\n",
      "build.mjs must preserve existing files when refusing a non-empty custom --out-dir",
    );
  });

  // Also verify the repository's real built dist/**/*.d.ts when present (e.g. CI after `npm run build`).
  const distDir = resolve("dist");
  if (existsSync(distDir)) {
    const distDts = collectDtsFiles(distDir);
    assert.ok(distDts.length >= 10, "expected built dist/ to contain declaration files");
    for (const file of distDts) {
      const content = readFileSync(file, "utf8");
      assert.ok(
        !relTsSpecifierRe.test(content),
        `Found unrewritten relative .ts specifier in built ${file}:\n${content}`,
      );
    }
  }
});

test("CI workflow provenance: upload-sarif downloads into runner.temp/sarif and gates on download outcome + non-empty file", () => {
  const workflowRaw = readFileSync(resolve(".github/workflows/validate.yml"), "utf8");
  const workflow = parseYaml(workflowRaw) as {
    jobs: {
      "upload-sarif": {
        steps: {
          id?: string;
          uses?: string;
          if?: string;
          with?: Record<string, string>;
          env?: Record<string, string>;
          run?: string;
        }[];
      };
    };
  };
  const steps = workflow.jobs["upload-sarif"].steps;
  const downloadStep = steps.find((s) => s.id === "download_sarif");
  const checkStep = steps.find((s) => s.id === "check_sarif");
  const uploadStep = steps.find((s) => s.uses?.startsWith("github/codeql-action/upload-sarif@"));

  assert.ok(downloadStep, "expected download_sarif step");
  assert.equal(
    downloadStep.with?.["path"],
    "${{ runner.temp }}/sarif",
    "SARIF artifact must download into ${{ runner.temp }}/sarif, never workspace root",
  );
  assert.ok(checkStep, "expected check_sarif step");
  assert.ok(
    checkStep.env?.["DOWNLOAD_OUTCOME"]?.includes("steps.download_sarif.outcome") ||
      checkStep.run?.includes("steps.download_sarif.outcome"),
    "check_sarif must verify steps.download_sarif.outcome",
  );
  assert.ok(
    checkStep.env?.["SARIF_PATH"] === "${{ runner.temp }}/sarif/skill-doctor.sarif" ||
      checkStep.run?.includes("${{ runner.temp }}/sarif/skill-doctor.sarif"),
    "check_sarif must check non-empty file inside runner.temp/sarif",
  );
  assert.ok(uploadStep, "expected upload-sarif step");
  assert.equal(
    uploadStep.with?.["sarif_file"],
    "${{ runner.temp }}/sarif/skill-doctor.sarif",
    "upload-sarif must upload from ${{ runner.temp }}/sarif/skill-doctor.sarif",
  );
  assert.ok(
    uploadStep.if?.includes("steps.download_sarif.outcome == 'success'"),
    "upload-sarif must require steps.download_sarif.outcome == 'success'",
  );
});
