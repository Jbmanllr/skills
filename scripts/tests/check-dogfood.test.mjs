import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
  assert.ok(report.testFilesCount >= 20, `Expected >=20 test files scanned, got ${report.testFilesCount}`);
  assert.equal(report.seamScan.exitCode, 0);
  assert.equal(report.seamScan.blockingFindings, 0);
  assert.equal(report.weakAssertScan.exitCode, 0);
  assert.equal(report.weakAssertScan.blockingFindings, 0);
  assert.deepEqual(report.weakAssertScan.unsupportedFiles, []);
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
  });
});
