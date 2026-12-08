import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const CHECK_DOGFOOD_SCRIPT = join(REPO_ROOT, "scripts", "check-dogfood.mjs");

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "check-dogfood-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runDogfood(args) {
  return spawnSync(process.execPath, [CHECK_DOGFOOD_SCRIPT, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
}

test("check-dogfood CLI: --help exits 0, unknown flag exits 64, real repo passes cleanly with 0 findings and 0 unsupported files", () => {
  const helpRes = runDogfood(["--help"]);
  assert.equal(helpRes.status, 0, helpRes.stderr);
  assert.match(helpRes.stdout, /Usage:/);

  const badFlag = runDogfood(["--bogus"]);
  assert.equal(badFlag.status, 64, badFlag.stderr);
  assert.match(badFlag.stderr, /CLI error:/);

  const liveRes = runDogfood(["--format", "json"]);
  assert.equal(
    liveRes.status,
    0,
    `Expected live repo dogfood check to pass, got ${liveRes.status}:\n${liveRes.stdout}\n${liveRes.stderr}`,
  );
  const report = JSON.parse(liveRes.stdout);
  assert.equal(report.ok, true);
  assert.ok(
    report.srcDirs.includes("docs/engineering-wiki/_protocol/scripts"),
    `Expected docs/engineering-wiki/_protocol/scripts in srcDirs, got: ${JSON.stringify(report.srcDirs)}`,
  );
  assert.ok(
    report.seamScan.scannedSourceCount >= 45,
    `Expected >=45 scanned sources (including verify-wiki.mjs), got ${report.seamScan.scannedSourceCount}`,
  );
  assert.ok(report.testFilesCount >= 20, `Expected >=20 test files scanned, got ${report.testFilesCount}`);
  assert.equal(report.seamScan.exitCode, 0);
  assert.equal(report.seamScan.blockingFindings, 0);
  assert.deepEqual(report.seamScan.unsupportedFiles, []);
  assert.equal(report.weakAssertScan.exitCode, 0);
  assert.equal(report.weakAssertScan.blockingFindings, 0);
  assert.deepEqual(report.weakAssertScan.unsupportedFiles, []);

  const liveTextRes = runDogfood(["--format", "text"]);
  assert.equal(liveTextRes.status, 0, liveTextRes.stderr);
  assert.match(liveTextRes.stdout, /Dogfood scanners passed/);
});

test("check-dogfood non-vacuous detection: fails on leaked NODE_ENV test seam in src and on zero-assertion test in scripts/tests", () => {
  // 1. Leaked production test seam -> must exit 1
  withTempDir((dir) => {
    mkdirSync(join(dir, "scripts", "tests"), { recursive: true });
    writeFileSync(
      join(dir, "scripts", "prod.mjs"),
      'export function run() { if (process.env.NODE_ENV === "test") return "bypass"; return "ok"; }\n',
      "utf8",
    );
    writeFileSync(
      join(dir, "scripts", "tests", "prod.test.mjs"),
      'import assert from "node:assert/strict";\nimport test from "node:test";\ntest("ok", () => { assert.equal(1 + 1, 2); });\n',
      "utf8",
    );

    const res = runDogfood(["--root", dir, "--format", "json"]);
    assert.equal(res.status, 1, `Expected exit 1 on leaked test seam, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const report = JSON.parse(res.stdout);
    assert.equal(report.ok, false);
    assert.ok(report.seamScan.blockingFindings >= 1, `Expected seam finding, got: ${res.stdout}`);
  });

  // 2. Weak zero-assertion test -> must exit 1
  withTempDir((dir) => {
    mkdirSync(join(dir, "scripts", "tests"), { recursive: true });
    writeFileSync(join(dir, "scripts", "prod.mjs"), "export const answer = 42;\n", "utf8");
    writeFileSync(
      join(dir, "scripts", "tests", "empty.test.mjs"),
      'import test from "node:test";\ntest("zero assertion trap", () => { const x = 1 + 1; void x; });\n',
      "utf8",
    );

    const res = runDogfood(["--root", dir, "--format", "json"]);
    assert.equal(res.status, 1, `Expected exit 1 on weak assertion test, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const report = JSON.parse(res.stdout);
    assert.equal(report.ok, false);
    assert.ok(report.weakAssertScan.blockingFindings >= 1, `Expected weak-assert finding, got: ${res.stdout}`);
  });

  // 3. Clean synthetic mini-repo -> must exit 0
  withTempDir((dir) => {
    mkdirSync(join(dir, "scripts", "tests"), { recursive: true });
    writeFileSync(join(dir, "scripts", "prod.mjs"), "export function add(a, b) { return a + b; }\n", "utf8");
    writeFileSync(
      join(dir, "scripts", "tests", "prod.test.mjs"),
      'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { add } from "../prod.mjs";\ntest("adds numbers", () => { assert.equal(add(2, 3), 5); });\n',
      "utf8",
    );

    const res = runDogfood(["--root", dir, "--format", "json"]);
    assert.equal(res.status, 0, `Expected exit 0 on clean mini-repo, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const report = JSON.parse(res.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.testFilesCount, 1);
    assert.deepEqual(report.seamScan.unsupportedFiles, []);
    assert.deepEqual(report.weakAssertScan.unsupportedFiles, []);
  });
});

test("check-dogfood hardening: scans engineering-wiki protocol scripts, fails closed on unsupported files and silent scanner failures, and never truncates large JSON", () => {
  // 1. docs/engineering-wiki/_protocol/scripts is scanned as a production source dir (adversarial + positive control)
  withTempDir((dir) => {
    const wikiDir = join(dir, "docs", "engineering-wiki", "_protocol", "scripts");
    mkdirSync(wikiDir, { recursive: true });
    writeFileSync(
      join(wikiDir, "verify-wiki.mjs"),
      'export function verify() { if (process.env.NODE_ENV === "test") return true; return false; }\n',
      "utf8",
    );
    writeFileSync(
      join(wikiDir, "verify-wiki.test.mjs"),
      'import assert from "node:assert/strict";\nimport test from "node:test";\ntest("ok", () => { assert.equal(2 + 2, 4); });\n',
      "utf8",
    );

    const leakedRes = runDogfood(["--root", dir, "--format", "json"]);
    assert.equal(
      leakedRes.status,
      1,
      `Expected leaked seam in verify-wiki.mjs to fail (exit 1), got ${leakedRes.status}: ${leakedRes.stdout} ${leakedRes.stderr}`,
    );
    const leakedReport = JSON.parse(leakedRes.stdout);
    assert.equal(leakedReport.ok, false);
    assert.equal(leakedReport.seamScan.scannedSourceCount, 1);
    assert.ok(leakedReport.seamScan.blockingFindings >= 1);

    // Positive control: clean verify-wiki.mjs passes
    writeFileSync(
      join(wikiDir, "verify-wiki.mjs"),
      "export function verify(x) { return Boolean(x); }\n",
      "utf8",
    );
    const cleanRes = runDogfood(["--root", dir, "--format", "json"]);
    assert.equal(cleanRes.status, 0, `Expected clean verify-wiki.mjs to pass: ${cleanRes.stdout} ${cleanRes.stderr}`);
    const cleanReport = JSON.parse(cleanRes.stdout);
    assert.equal(cleanReport.ok, true);
    assert.equal(cleanReport.seamScan.scannedSourceCount, 1);
    assert.deepEqual(cleanReport.seamScan.unsupportedFiles, []);
    assert.deepEqual(cleanReport.weakAssertScan.unsupportedFiles, []);
  });

  // 2. Unsupported source file (.sh) fails closed in both JSON and text mode with non-empty stderr
  withTempDir((dir) => {
    mkdirSync(join(dir, "scripts", "tests"), { recursive: true });
    writeFileSync(join(dir, "scripts", "prod.mjs"), "export const ok = true;\n", "utf8");
    writeFileSync(join(dir, "scripts", "helper.sh"), "#!/usr/bin/env sh\necho hi\n", "utf8");
    writeFileSync(
      join(dir, "scripts", "tests", "prod.test.mjs"),
      'import assert from "node:assert/strict";\nimport test from "node:test";\ntest("ok", () => { assert.equal(1, 1); });\n',
      "utf8",
    );

    const jsonRes = runDogfood(["--root", dir, "--format", "json"]);
    assert.equal(
      jsonRes.status,
      1,
      `Expected exit 1 on unsupported .sh file (json), got ${jsonRes.status}: ${jsonRes.stdout} ${jsonRes.stderr}`,
    );
    const report = JSON.parse(jsonRes.stdout);
    assert.equal(report.ok, false);
    assert.equal(report.seamScan.blockingFindings, 0);
    assert.ok(
      report.seamScan.unsupportedFiles.some((u) => (typeof u === "string" ? u : u.file).includes("helper.sh")),
      `Expected helper.sh in seamScan.unsupportedFiles, got: ${JSON.stringify(report.seamScan.unsupportedFiles)}`,
    );

    const textRes = runDogfood(["--root", dir, "--format", "text"]);
    assert.equal(
      textRes.status,
      1,
      `Expected exit 1 on unsupported .sh file (text), got ${textRes.status}: ${textRes.stdout} ${textRes.stderr}`,
    );
    assert.match(
      textRes.stderr,
      /helper\.sh/,
      `Expected diagnostic mentioning helper.sh on stderr, got: ${JSON.stringify(textRes.stderr)}`,
    );
    assert.match(textRes.stderr, /unsupported/i);
  });

  // 3. Isolated copy of check-dogfood.mjs with stub scanners proves weakAssertScan.unsupportedFiles gating
  //    and non-empty stderr on unexpected non-zero scanner exit with empty blockingFindings
  withTempDir((dir) => {
    const copiedScript = join(dir, "scripts", "check-dogfood.mjs");
    const stubSeam = join(dir, "skills", "proof-pruning", "scripts", "seam-scan.mjs");
    const stubWeak = join(dir, "skills", "spec-tdd", "scripts", "weak-assert-scan.mjs");
    const fixtureRoot = join(dir, "fixture");
    mkdirSync(join(dir, "scripts"), { recursive: true });
    mkdirSync(dirname(stubSeam), { recursive: true });
    mkdirSync(dirname(stubWeak), { recursive: true });
    mkdirSync(join(fixtureRoot, "scripts", "tests"), { recursive: true });
    copyFileSync(CHECK_DOGFOOD_SCRIPT, copiedScript);
    writeFileSync(join(fixtureRoot, "scripts", "ok.mjs"), "export const x = 1;\n", "utf8");
    writeFileSync(
      join(fixtureRoot, "scripts", "tests", "ok.test.mjs"),
      'import assert from "node:assert/strict";\nimport test from "node:test";\ntest("ok", () => { assert.equal(1, 1); });\n',
      "utf8",
    );

    // 3a. weak-assert-scan reports unsupportedFiles with exit 0 & 0 blockingFindings -> must fail closed (exit 1 + stderr)
    writeFileSync(
      stubSeam,
      'process.stdout.write(JSON.stringify({ summary: { scannedSourceCount: 1, discoveredTestCount: 1, orphanCount: 0, blockingCount: 0, advisoryCount: 0 }, unsupportedFiles: [], findings: [] }) + "\\n");\n',
      "utf8",
    );
    writeFileSync(
      stubWeak,
      'process.stdout.write(JSON.stringify({ summary: { scannedCount: 1, blockingCount: 0, advisoryCount: 0 }, unsupportedFiles: [{ file: "scripts/tests/extra.rb", extension: ".rb", reason: "unsupported test extension" }], findings: [] }) + "\\n");\n',
      "utf8",
    );
    const weakUnsupJson = spawnSync(process.execPath, [copiedScript, "--root", fixtureRoot, "--format", "json"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(weakUnsupJson.status, 1, `Expected exit 1 on weakAssertScan.unsupportedFiles: ${weakUnsupJson.stdout} ${weakUnsupJson.stderr}`);
    const weakUnsupReport = JSON.parse(weakUnsupJson.stdout);
    assert.equal(weakUnsupReport.ok, false);
    assert.equal(weakUnsupReport.weakAssertScan.unsupportedFiles.length, 1);

    const weakUnsupText = spawnSync(process.execPath, [copiedScript, "--root", fixtureRoot, "--format", "text"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(weakUnsupText.status, 1, `Expected exit 1 (text) on weakAssertScan.unsupportedFiles`);
    assert.match(weakUnsupText.stderr, /extra\.rb/);
    assert.match(weakUnsupText.stderr, /unsupported/i);

    // 3b. Scanner exits 1 with valid JSON but empty blockingFindings & unsupportedFiles -> text mode MUST emit stderr diagnostic (never silent!)
    writeFileSync(
      stubSeam,
      'process.stderr.write("simulated seam-scan internal abort\\n");\nprocess.stdout.write(JSON.stringify({ summary: { scannedSourceCount: 1, discoveredTestCount: 1, orphanCount: 0, blockingCount: 0, advisoryCount: 0 }, unsupportedFiles: [], findings: [] }) + "\\n");\nprocess.exitCode = 1;\n',
      "utf8",
    );
    writeFileSync(
      stubWeak,
      'process.stdout.write(JSON.stringify({ summary: { scannedCount: 1, blockingCount: 0, advisoryCount: 0 }, unsupportedFiles: [], findings: [] }) + "\\n");\n',
      "utf8",
    );
    const silentFailText = spawnSync(process.execPath, [copiedScript, "--root", fixtureRoot, "--format", "text"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(silentFailText.status, 1, `Expected exit 1 on unexpected seam-scan exit 1`);
    assert.ok(
      silentFailText.stderr.trim().length > 0,
      "Text mode MUST emit a diagnostic to stderr when !ok with 0 blockingFindings",
    );
    assert.match(silentFailText.stderr, /seam-scan/i);

    // 3c. Scanner crashes with exit 3 -> check-dogfood exits 2 with non-empty stderr
    writeFileSync(
      stubSeam,
      'process.stderr.write("crash\\n");\nprocess.stdout.write(JSON.stringify({ summary: { scannedSourceCount: 1, discoveredTestCount: 1, orphanCount: 0, blockingCount: 0, advisoryCount: 0 }, unsupportedFiles: [], findings: [] }) + "\\n");\nprocess.exitCode = 3;\n',
      "utf8",
    );
    const crashRes = spawnSync(process.execPath, [copiedScript, "--root", fixtureRoot, "--format", "text"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(crashRes.status, 2, `Expected exit 2 on scanner exit 3, got ${crashRes.status}`);
    assert.match(crashRes.stderr, /seam-scan.*3/i);
  });

  // 4. Large JSON output (>128 KiB, exceeding OS pipe buffer) completes untruncated without process.exit truncation
  withTempDir((dir) => {
    mkdirSync(join(dir, "scripts", "tests"), { recursive: true });
    writeFileSync(join(dir, "scripts", "prod.mjs"), "export const ok = true;\n", "utf8");
    const lines = ['import test from "node:test";'];
    const totalCases = 450;
    for (let i = 0; i < totalCases; i += 1) {
      lines.push(`test("large_json_case_${String(i).padStart(4, "0")}_padding_payload", () => { const v = ${i}; void v; });`);
    }
    writeFileSync(join(dir, "scripts", "tests", "many-weak.test.mjs"), `${lines.join("\n")}\n`, "utf8");

    const bigRes = runDogfood(["--root", dir, "--format", "json"]);
    assert.equal(bigRes.status, 1, `Expected exit 1 on ${totalCases} weak tests, got ${bigRes.status}: ${bigRes.stderr}`);
    assert.ok(
      bigRes.stdout.length > 131_072,
      `Expected >128 KiB JSON stdout to exercise pipe buffering, got ${bigRes.stdout.length} bytes`,
    );
    const parsed = JSON.parse(bigRes.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.weakAssertScan.blockingFindings, totalCases);
  });
});
