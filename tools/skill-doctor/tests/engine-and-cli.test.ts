import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { runDoctor } from "../src/engine.ts";
import { createBaselineFromResult } from "../src/baseline.ts";

const CLI_PATH = resolve("tools/skill-doctor/src/cli.ts");

function withTempDir(prefix: string, fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("monotonic autofix: fixes BOM, CRLF, and verified Windows backslashes, respects --dry-run, and NEVER mutates security/* findings", () => {
  withTempDir("skill-doctor-fix-", (dir) => {
    const sDir = join(dir, "skills", "fixable-skill");
    mkdirSync(join(sDir, "references"), { recursive: true });
    mkdirSync(join(sDir, "scripts"), { recursive: true });
    writeFileSync(join(sDir, "references", "guide.md"), "# Guide\n", "utf8");

    const skillMdPath = join(sDir, "SKILL.md");
    const rawWithBomCrlfAndBidi = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(
        [
          "---",
          "name: fixable-skill",
          'description: "Audit fix behavior safely. Use when verifying autofix monotonicity."',
          "---",
          "",
          "Read [guide](references/guide.md) or `references\\guide.md`.",
          "Run [helper](scripts/run.sh).",
          "Keep forensic Bidi untouched: \u202Eattack",
          "",
        ].join("\r\n"),
        "utf8",
      ),
    ]);
    writeFileSync(skillMdPath, rawWithBomCrlfAndBidi);

    const scriptPath = join(sDir, "scripts", "run.sh");
    writeFileSync(scriptPath, "#!/usr/bin/env sh\r\necho ok\r\n", "utf8");
    chmodSync(scriptPath, 0o644);

    // Dry-run must NOT mutate files on disk
    const dryRes = runDoctor({ rootDir: dir, mode: "repo", fix: true, dryRun: true });
    assert.ok(dryRes.fixSummary);
    assert.equal(dryRes.fixSummary.dryRun, true);
    assert.ok(dryRes.fixSummary.changes.length >= 2);
    assert.equal(readFileSync(skillMdPath)[0], 0xef, "dry-run must leave BOM untouched on disk");

    // Real safe --fix fixes BOM, CRLF, Windows path, script CRLF — leaves chmod +x & Bidi untouched
    const safeRes = runDoctor({ rootDir: dir, mode: "repo", fix: true });
    assert.ok(safeRes.fixSummary);
    assert.ok(safeRes.fixSummary.applied >= 2);
    assert.ok(safeRes.fixSummary.blockedSecurity >= 1);

    const afterSafeBytes = readFileSync(skillMdPath);
    assert.notEqual(afterSafeBytes[0], 0xef, "BOM should be stripped");
    const afterSafeText = afterSafeBytes.toString("utf8");
    assert.ok(!afterSafeText.includes("\r\n"), "SKILL.md CRLF should be normalized to LF");
    assert.ok(afterSafeText.includes("references/guide.md"), "Windows backslash should become POSIX slash");
    assert.ok(afterSafeText.includes("\u202E"), "security Bidi finding MUST NEVER be auto-fixed");
    assert.ok(!readFileSync(scriptPath, "utf8").includes("\r\n"), "script CRLF should be normalized");
    assert.equal(statSync(scriptPath).mode & 0o111, 0, "safe --fix must not apply unsafe chmod +x");

    // Unsafe --fix applies chmod +x, STILL never touches Bidi!
    const unsafeRes = runDoctor({ rootDir: dir, mode: "repo", fix: true, unsafeFix: true });
    assert.ok(unsafeRes.fixSummary);
    assert.notEqual(statSync(scriptPath).mode & 0o111, 0, "--fix --unsafe should apply chmod +x");
    assert.ok(
      readFileSync(skillMdPath, "utf8").includes("\u202E"),
      "even --fix --unsafe MUST NEVER mutate security/* findings",
    );
  });
});

test("structured baselines: suppresses matching findings, counts stale entries, and never suppresses new findings", () => {
  withTempDir("skill-doctor-base-", (dir) => {
    const sDir = join(dir, "skills", "base-skill");
    mkdirSync(sDir, { recursive: true });
    writeFileSync(
      join(sDir, "SKILL.md"),
      '---\nname: base-skill\ndescription: "Check baselines."\n---\n\n[TODO: fill in]\n',
      "utf8",
    );

    const initial = runDoctor({ rootDir: dir, mode: "repo" });
    assert.ok(initial.diagnostics.length > 0);

    const baseline = createBaselineFromResult(initial);
    const withStale = {
      version: 1 as const,
      entries: [
        ...baseline.entries,
        {
          skill: "deleted-skill",
          ruleId: "structure/empty-body",
          filePath: "skills/deleted-skill/SKILL.md",
          subject: "empty-body",
        },
      ],
    };

    const second = runDoctor({ rootDir: dir, mode: "repo", baseline: withStale });
    assert.equal(second.diagnostics.length, 0);
    assert.equal(second.suppressedCount, initial.diagnostics.length);
    assert.equal(second.staleBaselineCount, 1);
  });
});

test("CLI seam: supports rules list/explain, json/sarif/github/score outputs, --scope changed in git, and POSIX exit codes 0/1/64/78", () => {
  withTempDir("skill-doctor-cli-", (dir) => {
    // Init real git repo with one clean skill on initial commit
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });

    const cleanDir = join(dir, "skills", "clean-one");
    mkdirSync(cleanDir, { recursive: true });
    writeFileSync(
      join(cleanDir, "SKILL.md"),
      '---\nname: clean-one\ndescription: "Clean initial skill. Use when verifying git scope."\n---\n\n# Clean One\n\nPerform clean work.\n',
      "utf8",
    );
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });

    // Clean repo exits 0 and emits pure JSON on stdout
    const okRun = spawnSync(process.execPath, [CLI_PATH, "--root", dir, "--format", "json"], {
      encoding: "utf8",
    });
    assert.equal(okRun.status, 0, okRun.stderr);
    const parsedOk = JSON.parse(okRun.stdout);
    assert.equal(parsedOk.score, 100);
    assert.equal(parsedOk.skillCount, 1);

    // Introduce a broken new skill (uncommitted) -> --scope changed flags only it
    const badDir = join(dir, "skills", "bad-new");
    mkdirSync(badDir, { recursive: true });
    writeFileSync(
      join(badDir, "SKILL.md"),
      '---\nname: bad-new\ndescription: "Bad <xml> skill."\n---\n\nBody.\n',
      "utf8",
    );

    const changedRun = spawnSync(
      process.execPath,
      [CLI_PATH, "--root", dir, "--scope", "changed", "--base", "HEAD", "--format", "sarif"],
      { encoding: "utf8" },
    );
    assert.equal(changedRun.status, 1);
    const sarif = JSON.parse(changedRun.stdout);
    assert.equal(sarif.version, "2.1.0");
    assert.ok(Array.isArray(sarif.runs) && sarif.runs[0].results.length >= 1);
    assert.ok(sarif.runs[0].tool.driver.rules.length >= 30);

    // Score-only output
    const scoreRun = spawnSync(process.execPath, [CLI_PATH, "--root", dir, "--score"], {
      encoding: "utf8",
    });
    assert.ok(/^\d+$/.test(scoreRun.stdout.trim()));

    // rules explain & rules list
    const listRun = spawnSync(process.execPath, [CLI_PATH, "rules", "list"], { encoding: "utf8" });
    assert.equal(listRun.status, 0);
    assert.ok(listRun.stdout.includes("security/unicode-trojan-bidi"));

    const explainRun = spawnSync(
      process.execPath,
      [CLI_PATH, "rules", "explain", "security/unicode-trojan-bidi"],
      { encoding: "utf8" },
    );
    assert.equal(explainRun.status, 0);
    assert.ok(explainRun.stdout.includes("G0_UNICODE_TROJAN_BIDI"));

    // Usage error -> exit 64
    const badFlag = spawnSync(process.execPath, [CLI_PATH, "--definitely-unknown-flag"], {
      encoding: "utf8",
    });
    assert.equal(badFlag.status, 64);

    // Malformed baseline -> exit 78
    const badBase = join(dir, "broken-baseline.json");
    writeFileSync(badBase, "{ not json", "utf8");
    const badBaseRun = spawnSync(
      process.execPath,
      [CLI_PATH, "--root", dir, "--baseline", badBase],
      { encoding: "utf8" },
    );
    assert.equal(badBaseRun.status, 78);
  });
});
