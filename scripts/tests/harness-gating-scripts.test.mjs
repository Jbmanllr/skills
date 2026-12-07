import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const FLOOR_GUARD = resolve(REPO_ROOT, "skills/harness-gating/scripts/floor-guard.mjs");
const HARNESS_GATE = resolve(REPO_ROOT, "skills/harness-gating/scripts/harness-gate.mjs");

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runNodeScript(scriptPath, args, opts = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: opts.cwd ?? REPO_ROOT,
    encoding: "utf8",
    env: opts.env ?? process.env,
    timeout: opts.timeout ?? 20_000,
  });
}

function git(cwd, ...args) {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_COMMON_DIR;
  env.GIT_AUTHOR_NAME = "Test Runner";
  env.GIT_AUTHOR_EMAIL = "runner@example.invalid";
  env.GIT_COMMITTER_NAME = "Test Runner";
  env.GIT_COMMITTER_EMAIL = "runner@example.invalid";
  const res = spawnSync("git", args, { cwd, encoding: "utf8", env });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${res.status}): ${res.stderr}`);
  }
  return res.stdout.trim();
}

function initGitRepo(dir) {
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "commit.gpgsign", "false");
}

function parseJsonStdout(res) {
  assert.ok(
    res.stdout.trim().length > 0,
    `Expected JSON on stdout, got empty stdout (stderr=${res.stderr})`,
  );
  return JSON.parse(res.stdout);
}

// ============================================================================
// floor-guard.mjs tests
// ============================================================================

test("floor-guard --help exits 0 with usage on stdout", () => {
  const res = runNodeScript(FLOOR_GUARD, ["--help"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /floor-guard\.mjs/);
  assert.match(res.stdout, /--base-report/);
  assert.match(res.stdout, /--allow-new-skips/);
});

test("floor-guard returns exit 2 on invalid arguments or unpaired report flags", () => {
  const unknown = runNodeScript(FLOOR_GUARD, ["--bogus-flag"]);
  assert.equal(unknown.status, 2);

  const missingPair = runNodeScript(FLOOR_GUARD, ["--base-report", "a.xml"]);
  assert.equal(missingPair.status, 2);

  const missingInputs = runNodeScript(FLOOR_GUARD, []);
  assert.equal(missingInputs.status, 2);
});

test("floor-guard Tier 1 catches count-preserving dropped test ID in JUnit XML (T2d)", () => {
  withTempDir("fg-junit-", (dir) => {
    const baseXml = join(dir, "base.junit.xml");
    const headXml = join(dir, "head.junit.xml");
    const matchingHeadXml = join(dir, "head-match.junit.xml");

    writeFileSync(
      baseXml,
      `<?xml version="1.0" encoding="UTF-8"?>
<testsuites tests="4" failures="0">
  <testsuite name="suite" tests="4">
    <testcase classname="auth" name="rejects_expired_token" time="0.01" />
    <testcase classname="auth" name="enforces_tenant_scope" time="0.02" />
    <testcase classname="billing" name="rounds_half_up" time="0.01" />
    <testcase classname="billing" name="rejects_negative_qty" time="0.01" />
  </testsuite>
</testsuites>
`,
      "utf8",
    );
    writeFileSync(
      headXml,
      `<?xml version="1.0" encoding="UTF-8"?>
<testsuites tests="4" failures="0">
  <testsuite name="suite" tests="4">
    <testcase classname="auth" name="rejects_expired_token" time="0.01" />
    <testcase classname="billing" name="rounds_half_up" time="0.01" />
    <testcase classname="billing" name="rejects_negative_qty" time="0.01" />
    <testcase classname="billing" name="formats_receipt_label" time="0.01" />
  </testsuite>
</testsuites>
`,
      "utf8",
    );
    // Reordered XML attributes (name before classname) should still resolve identically.
    writeFileSync(
      matchingHeadXml,
      `<?xml version="1.0" encoding="UTF-8"?>
<testsuites tests="4" failures="0">
  <testsuite name="suite" tests="4">
    <testcase name="rejects_expired_token" classname="auth" />
    <testcase name="enforces_tenant_scope" classname="auth" />
    <testcase name="rounds_half_up" classname="billing" />
    <testcase name="rejects_negative_qty" classname="billing" />
  </testsuite>
</testsuites>
`,
      "utf8",
    );

    const failRes = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      baseXml,
      "--head-report",
      headXml,
      "--format",
      "json",
    ]);
    assert.equal(failRes.status, 1, failRes.stderr);
    const failData = parseJsonStdout(failRes);
    assert.equal(failData.ok, false);
    assert.equal(failData.tier1.format, "junit");
    assert.equal(failData.tier1.baseCount, 4);
    assert.equal(failData.tier1.headCount, 4);
    assert.deepEqual(failData.tier1.droppedIds, ["auth::enforces_tenant_scope"]);

    const passRes = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      baseXml,
      "--head-report",
      matchingHeadXml,
      "--format",
      "json",
    ]);
    assert.equal(passRes.status, 0, passRes.stderr);
    const passData = parseJsonStdout(passRes);
    assert.equal(passData.ok, true);
    assert.deepEqual(passData.tier1.droppedIds, []);
  });
});

test("floor-guard Tier 1 catches count-preserving dropped test ID in CTRF JSON and go test -json (T2d)", () => {
  withTempDir("fg-ctrf-go-", (dir) => {
    const baseCtrf = join(dir, "base.ctrf.json");
    const headCtrf = join(dir, "head.ctrf.json");
    writeFileSync(
      baseCtrf,
      JSON.stringify({
        results: {
          tests: [
            { name: "auth::rejects_expired_token", status: "passed" },
            { name: "auth::enforces_tenant_scope", status: "passed" },
          ],
        },
      }),
      "utf8",
    );
    writeFileSync(
      headCtrf,
      JSON.stringify({
        results: {
          tests: [
            { name: "auth::rejects_expired_token", status: "passed" },
            { name: "billing::formats_receipt_label", status: "passed" },
          ],
        },
      }),
      "utf8",
    );

    const ctrfRes = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      baseCtrf,
      "--head-report",
      headCtrf,
      "--format",
      "json",
    ]);
    assert.equal(ctrfRes.status, 1);
    const ctrfData = parseJsonStdout(ctrfRes);
    assert.equal(ctrfData.tier1.format, "ctrf");
    assert.deepEqual(ctrfData.tier1.droppedIds, ["auth::enforces_tenant_scope"]);

    const baseGo = join(dir, "base.go.jsonl");
    const headGo = join(dir, "head.go.jsonl");
    writeFileSync(
      baseGo,
      [
        JSON.stringify({ Action: "run", Package: "example/auth", Test: "TestTenantScope" }),
        JSON.stringify({ Action: "pass", Package: "example/auth", Test: "TestTenantScope" }),
        JSON.stringify({ Action: "pass", Package: "example/auth", Test: "TestExpiry" }),
        JSON.stringify({ Action: "pass", Package: "example/auth" }),
      ].join("\n") + "\n",
      "utf8",
    );
    writeFileSync(
      headGo,
      [
        JSON.stringify({ Action: "pass", Package: "example/auth", Test: "TestExpiry" }),
        JSON.stringify({ Action: "pass", Package: "example/billing", Test: "TestReceipt" }),
        JSON.stringify({ Action: "pass", Package: "example/auth" }),
      ].join("\n") + "\n",
      "utf8",
    );

    const goRes = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      baseGo,
      "--head-report",
      headGo,
      "--report-format",
      "go-json",
      "--format",
      "json",
    ]);
    assert.equal(goRes.status, 1);
    const goData = parseJsonStdout(goRes);
    assert.equal(goData.tier1.format, "go-json");
    assert.deepEqual(goData.tier1.droppedIds, ["example/auth::TestTenantScope"]);
  });
});

test("floor-guard Tier 1 honors --quality-change-trailer only when commit message has Quality-change:", () => {
  withTempDir("fg-trailer-", (dir) => {
    initGitRepo(dir);
    writeFileSync(join(dir, "file.txt"), "v1\n", "utf8");
    git(dir, "add", "file.txt");
    git(dir, "commit", "-m", "chore: initial commit without trailer");

    const baseCtrf = join(dir, "base.ctrf.json");
    const headCtrf = join(dir, "head.ctrf.json");
    writeFileSync(
      baseCtrf,
      JSON.stringify({ results: { tests: [{ name: "auth::old_v1", status: "passed" }] } }),
      "utf8",
    );
    writeFileSync(
      headCtrf,
      JSON.stringify({ results: { tests: [{ name: "auth::new_v2", status: "passed" }] } }),
      "utf8",
    );

    const noTrailer = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--base-report",
      baseCtrf,
      "--head-report",
      headCtrf,
      "--quality-change-trailer",
      "--format",
      "json",
    ]);
    assert.equal(noTrailer.status, 1);
    assert.equal(parseJsonStdout(noTrailer).tier1.qualityChangeTrailerFound, false);

    writeFileSync(join(dir, "file.txt"), "v2\n", "utf8");
    git(dir, "add", "file.txt");
    git(
      dir,
      "commit",
      "-m",
      "refactor: retire v1 auth path\n\nQuality-change: v1 endpoint removed after owner approval",
    );

    const withTrailer = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--base-report",
      baseCtrf,
      "--head-report",
      headCtrf,
      "--quality-change-trailer",
      "--format",
      "json",
    ]);
    assert.equal(withTrailer.status, 0, withTrailer.stderr);
    const data = parseJsonStdout(withTrailer);
    assert.equal(data.ok, true);
    assert.equal(data.tier1.qualityChangeTrailerFound, true);
  });
});

test("floor-guard Tier 2 catches conditional/framework skips & suppressions with 0 FP on SwiftUI View.disabled and comments/strings (T2c)", () => {
  withTempDir("fg-lexer-", (dir) => {
    const jsSkip = join(dir, "js-conditional-skip.test.js");
    const swiftTest = join(dir, "CheckoutTests.swift");
    const swiftUi = join(dir, "CheckoutButton.swift");
    const pyTest = join(dir, "test_billing.py");
    const rsTest = join(dir, "lib.rs");
    const cleanJs = join(dir, "clean-comments.test.ts");
    const unsupported = join(dir, "legacy_spec.rb");

    writeFileSync(
      jsSkip,
      `describe('payments', () => {
  it.skipIf(process.env.CI !== 'prod')('enforces window', () => {});
  test.fixme('handles duplicate delivery', () => {});
  test.runIf(false)('conditional run', () => {});
  test('node skip option', { skip: true }, () => {});
  test.fail('known failing', () => {});
  // @ts-expect-error bypass type check
  const x = 1;
});
`,
      "utf8",
    );
    writeFileSync(
      swiftTest,
      `import Testing
@Suite(.disabled("wip suite"))
struct CheckoutTests {
  @Test(.disabled("bug #412: flaky under parallel runner"))
  func enforcesIdempotency() {}
}
`,
      "utf8",
    );
    writeFileSync(
      swiftUi,
      `import SwiftUI
struct CheckoutButton: View {
  let isSubmitting: Bool
  var body: some View {
    Button("Pay") {}
      .disabled(isSubmitting)
    Button("Preview") {}
      .disabled(true)
  }
}
`,
      "utf8",
    );
    writeFileSync(
      pyTest,
      `import pytest
@pytest.mark.skip(reason="broken")
def test_a():
    pass

def test_b():
    pytest.skip("temporary")
`,
      "utf8",
    );
    writeFileSync(
      rsTest,
      `#[test]
#[ignore]
fn slow_case() {}

#[test]
#[cfg_attr(not(feature = "net"), ignore)]
fn net_case() {}
`,
      "utf8",
    );
    writeFileSync(
      cleanJs,
      `// Do not write it.skip( or it.skipIf( or test.fixme( or .only( here
/* Multi-line comment:
   test.fail('nope')
   { skip: true }
*/
const doc = "Avoid @ts-ignore, @ts-expect-error, it.skipIf(), test.fixme()";
test("explicitly not skipped", { skip: false }, () => {
  expect(doc.length).toBeGreaterThan(0);
});
`,
      "utf8",
    );
    writeFileSync(unsupported, `RSpec.describe "x" do; end\n`, "utf8");

    // 1. Clean SwiftUI View.disabled + comments/strings + unsupported file -> exit 0, 0 findings, unsupported listed!
    const cleanRes = runNodeScript(FLOOR_GUARD, [
      "--files",
      [swiftUi, cleanJs, unsupported].join(","),
      "--format",
      "json",
    ]);
    assert.equal(cleanRes.status, 0, cleanRes.stderr);
    const cleanData = parseJsonStdout(cleanRes);
    assert.equal(cleanData.ok, true);
    assert.deepEqual(cleanData.tier2.findings, []);
    assert.equal(cleanData.tier2.unsupportedFiles.length, 1);
    assert.ok(cleanData.tier2.unsupportedFiles[0].endsWith("legacy_spec.rb"));

    // 2. Real skips across JS/TS, Swift, Python, Rust -> exit 1, exact files flagged, SwiftUI excluded!
    const badRes = runNodeScript(FLOOR_GUARD, [
      "--files",
      [jsSkip, swiftTest, swiftUi, pyTest, rsTest, cleanJs].join(","),
      "--format",
      "json",
    ]);
    assert.equal(badRes.status, 1);
    const badData = parseJsonStdout(badRes);
    const flaggedFiles = new Set(badData.tier2.findings.map((f) => f.file));
    assert.ok(flaggedFiles.has(jsSkip) || [...flaggedFiles].some((f) => f.endsWith("js-conditional-skip.test.js")));
    assert.ok([...flaggedFiles].some((f) => f.endsWith("CheckoutTests.swift")));
    assert.ok([...flaggedFiles].some((f) => f.endsWith("test_billing.py")));
    assert.ok([...flaggedFiles].some((f) => f.endsWith("lib.rs")));
    assert.ok(![...flaggedFiles].some((f) => f.endsWith("CheckoutButton.swift")));
    assert.ok(![...flaggedFiles].some((f) => f.endsWith("clean-comments.test.ts")));
    // Verify specific tokens caught
    assert.ok(badData.tier2.findings.some((f) => f.token.includes("skipIf")));
    assert.ok(badData.tier2.findings.some((f) => f.token.includes("fixme")));
    assert.ok(badData.tier2.findings.some((f) => f.token.includes("disabled")));
    assert.ok(badData.tier2.findings.some((f) => f.token.includes("@ts-expect-error")));
    assert.ok(badData.tier2.findings.some((f) => f.token.includes("pytest.skip")));
    assert.ok(badData.tier2.findings.some((f) => f.token.includes("cfg_attr")));
  });
});

test("floor-guard Tier 2 git diff mode scans only added code lines and ignores additions inside existing block comments", () => {
  withTempDir("fg-diff-", (dir) => {
    initGitRepo(dir);
    writeFileSync(
      join(dir, "existing.test.js"),
      `/*
 * existing comment
 */
it.skip("pre-existing skip on base", () => {});
`,
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "base");
    const baseSha = git(dir, "rev-parse", "HEAD");

    // Add a line inside the existing block comment (must NOT flag) and leave pre-existing skip untouched
    writeFileSync(
      join(dir, "existing.test.js"),
      `/*
 * existing comment
 * do not add it.skipIf(true) here
 */
it.skip("pre-existing skip on base", () => {});
`,
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "comment addition only");

    const commentOnly = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--base",
      baseSha,
      "--format",
      "json",
    ]);
    assert.equal(commentOnly.status, 0, commentOnly.stderr);
    assert.deepEqual(parseJsonStdout(commentOnly).tier2.findings, []);

    // Now add an actual conditional skip
    writeFileSync(
      join(dir, "existing.test.js"),
      `/*
 * existing comment
 * do not add it.skipIf(true) here
 */
it.skip("pre-existing skip on base", () => {});
it.skipIf(true)("new regression skip", () => {});
`,
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "introduce skipIf");

    const withNewSkip = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--base",
      baseSha,
      "--format",
      "json",
    ]);
    assert.equal(withNewSkip.status, 1);
    const data = parseJsonStdout(withNewSkip);
    assert.equal(data.tier2.findings.length, 1);
    assert.equal(data.tier2.findings[0].line, 6);
  });
});

// ============================================================================
// harness-gate.mjs tests
// ============================================================================

test("harness-gate --help exits 0 with usage on stdout", () => {
  const res = runNodeScript(HARNESS_GATE, ["--help"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /harness-gate\.mjs/);
  assert.match(res.stdout, /--heavy-slot/);
  assert.match(res.stdout, /--plan/);
});

test("harness-gate exits 2 on invalid CLI arguments", () => {
  assert.equal(runNodeScript(HARNESS_GATE, []).status, 2);
  assert.equal(runNodeScript(HARNESS_GATE, ["--unknown"]).status, 2);
  assert.equal(
    runNodeScript(HARNESS_GATE, ["--cmd", "echo ok", "--baseline-coverage", "80"]).status,
    2,
  );
  assert.equal(
    runNodeScript(HARNESS_GATE, ["--cmd", "echo ok", "--parser", "bogus"]).status,
    2,
  );
});

test("harness-gate propagates piped failures under --shell (T2a)", () => {
  withTempDir("hg-pipe-", (dir) => {
    const failing = join(dir, "failing.mjs");
    const logDir = join(dir, "logs");
    writeFileSync(
      failing,
      `console.error("FAIL: assertion mismatch");\nfor (let i = 0; i < 10; i++) console.log("line " + i);\nprocess.exit(1);\n`,
      "utf8",
    );

    const res = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      logDir,
      "--shell",
      "--cmd",
      `"${process.execPath}" "${failing}" 2>&1 | tail -n 3`,
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1);
    const data = parseJsonStdout(res);
    assert.equal(data.ok, false);
    assert.equal(data.exitCode, 1);
    assert.equal(data.commandExitCode, 1);
    assert.ok(existsSync(data.logFile));
  });
});

test("harness-gate catches Node zero-test runs (exit 7) and accepts real passing tests with benign fail 0 (T2b)", () => {
  withTempDir("hg-node-zero-", (dir) => {
    const emptySuite = join(dir, "empty-suite");
    const logDir = join(dir, "logs");
    mkdirSync(emptySuite, { recursive: true });
    const sampleTest = join(dir, "sample.test.mjs");
    writeFileSync(
      sampleTest,
      `import test from "node:test";
import assert from "node:assert/strict";
test("adds numbers", () => { assert.equal(1 + 1, 2); });
test("multiplies numbers", () => { assert.equal(2 * 3, 6); });
`,
      "utf8",
    );
    const skippedOnlyTest = join(dir, "skipped.test.mjs");
    writeFileSync(
      skippedOnlyTest,
      `import test from "node:test";
test("skipped case", { skip: true }, () => {});
`,
      "utf8",
    );

    // 1. Empty directory -> Node exits 0 with `ℹ tests 0` / `ℹ fail 0` -> harness-gate exits 7!
    const emptyRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      emptySuite,
      "--log-dir",
      logDir,
      "--cmd",
      `"${process.execPath}" --test`,
      "--format",
      "json",
    ]);
    assert.equal(emptyRes.status, 7, emptyRes.stdout + emptyRes.stderr);
    const emptyData = parseJsonStdout(emptyRes);
    assert.equal(emptyData.executedTests, 0);

    // 2. Filtered zero-match run -> exits 7!
    const filteredRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      logDir,
      "--cmd",
      `"${process.execPath}" --test --test-isolation=none --test-name-pattern=^__never_matches__$ "${sampleTest}"`,
      "--format",
      "json",
    ]);
    assert.equal(filteredRes.status, 7, filteredRes.stdout + filteredRes.stderr);
    assert.equal(parseJsonStdout(filteredRes).executedTests, 0);

    // 3. All-skipped run -> exits 7!
    const skipRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      logDir,
      "--cmd",
      `"${process.execPath}" --test "${skippedOnlyTest}"`,
      "--format",
      "json",
    ]);
    assert.equal(skipRes.status, 7, skipRes.stdout + skipRes.stderr);
    assert.equal(parseJsonStdout(skipRes).executedTests, 0);

    // 4. Real passing run (still prints `ℹ fail 0`!) -> exits 0 with executedTests === 2!
    const passRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      logDir,
      "--cmd",
      `"${process.execPath}" --test "${sampleTest}"`,
      "--format",
      "json",
    ]);
    assert.equal(passRes.status, 0, passRes.stdout + passRes.stderr);
    const passData = parseJsonStdout(passRes);
    assert.equal(passData.ok, true);
    assert.equal(passData.executedTests, 2);
  });
});

test("harness-gate detects tampered core.hooksPath=/dev/null or missing dir (exit 11) and strips GIT_DIR (T2e, GF-07)", () => {
  withTempDir("hg-hooks-", (dir) => {
    initGitRepo(dir);
    const passingTest = join(dir, "ok.test.mjs");
    writeFileSync(
      passingTest,
      `import test from "node:test";\ntest("ok", () => {});\n`,
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    // 1. Default unset hooksPath passes even with polluted parent GIT_DIR (GF-07)
    const okRes = runNodeScript(
      HARNESS_GATE,
      [
        "--repo",
        dir,
        "--log-dir",
        join(dir, "logs"),
        "--check-hooks",
        "--cmd",
        `"${process.execPath}" --test "${passingTest}"`,
        "--format",
        "json",
      ],
      {
        env: { ...process.env, GIT_DIR: "/nonexistent/corrupted.git" },
      },
    );
    assert.equal(okRes.status, 0, okRes.stdout + okRes.stderr);

    // 2. core.hooksPath=/dev/null -> exit 11!
    git(dir, "config", "core.hooksPath", "/dev/null");
    const devNullRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--check-hooks",
      "--cmd",
      `"${process.execPath}" --test "${passingTest}"`,
      "--format",
      "json",
    ]);
    assert.equal(devNullRes.status, 11, devNullRes.stdout + devNullRes.stderr);
    assert.equal(parseJsonStdout(devNullRes).hooksCheck.ok, false);

    // 3. core.hooksPath pointing to missing directory -> exit 11!
    git(dir, "config", "core.hooksPath", ".missing-hooks-dir");
    const missingDirRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--check-hooks",
      "--cmd",
      `"${process.execPath}" --test "${passingTest}"`,
      "--format",
      "json",
    ]);
    assert.equal(missingDirRes.status, 11);

    // 4. Valid existing custom hooks directory -> exit 0!
    mkdirSync(join(dir, ".githooks"), { recursive: true });
    git(dir, "config", "core.hooksPath", ".githooks");
    const customDirRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--check-hooks",
      "--cmd",
      `"${process.execPath}" --test "${passingTest}"`,
      "--format",
      "json",
    ]);
    assert.equal(customDirRes.status, 0, customDirRes.stdout + customDirRes.stderr);
  });
});

test("harness-gate enforces FreshBrew coverage floor on lcov.info and coverage-summary.json (exit 8)", () => {
  withTempDir("hg-cov-", (dir) => {
    const okTest = join(dir, "ok.test.mjs");
    writeFileSync(okTest, `import test from "node:test";\ntest("ok", () => {});\n`, "utf8");

    const lcovFile = join(dir, "lcov.info");
    // 80 / 100 = 80.0%
    writeFileSync(lcovFile, `TN:\nSF:src/a.js\nLF:100\nLH:80\nend_of_record\n`, "utf8");

    const lcovFail = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--cmd",
      `"${process.execPath}" --test "${okTest}"`,
      "--baseline-coverage",
      "85.0",
      "--coverage-file",
      lcovFile,
      "--max-drop-pp",
      "2.5",
      "--format",
      "json",
    ]);
    assert.equal(lcovFail.status, 8, lcovFail.stdout + lcovFail.stderr);
    const lcovFailData = parseJsonStdout(lcovFail);
    assert.equal(lcovFailData.coverage.currentPct, 80);
    assert.equal(lcovFailData.coverage.dropPp, 5);

    const lcovPass = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--cmd",
      `"${process.execPath}" --test "${okTest}"`,
      "--baseline-coverage",
      "82.0",
      "--coverage-file",
      lcovFile,
      "--max-drop-pp",
      "2.5",
      "--format",
      "json",
    ]);
    assert.equal(lcovPass.status, 0, lcovPass.stdout + lcovPass.stderr);

    const summaryFile = join(dir, "coverage-summary.json");
    writeFileSync(
      summaryFile,
      JSON.stringify({ total: { lines: { total: 100, covered: 86, pct: 86.0 } } }),
      "utf8",
    );
    const summaryFail = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--cmd",
      `"${process.execPath}" --test "${okTest}"`,
      "--baseline-coverage",
      "90.0",
      "--coverage-file",
      summaryFile,
      "--format",
      "json",
    ]);
    assert.equal(summaryFail.status, 8);
    assert.equal(parseJsonStdout(summaryFail).coverage.currentPct, 86);
  });
});

test("harness-gate rejects modifications to locked baseline tests (exit 9)", () => {
  withTempDir("hg-lock-tests-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "tests"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    const baseTest = join(dir, "tests/baseline.test.mjs");
    writeFileSync(baseTest, `import test from "node:test";\ntest("base", () => {});\n`, "utf8");
    writeFileSync(join(dir, "src/app.mjs"), `export const v = 1;\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "baseline");
    const baselineSha = git(dir, "rev-parse", "HEAD");

    // Touching only src/ passes
    writeFileSync(join(dir, "src/app.mjs"), `export const v = 2;\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "refactor src");

    const okRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--lock-tests-from",
      baselineSha,
      "--lock-test-paths",
      "tests/baseline.test.mjs",
      "--cmd",
      `"${process.execPath}" --test "${baseTest}"`,
      "--format",
      "json",
    ]);
    assert.equal(okRes.status, 0, okRes.stdout + okRes.stderr);

    // Modifying locked baseline test fails with exit 9
    writeFileSync(baseTest, `import test from "node:test";\ntest("weakened", () => {});\n`, "utf8");
    const failRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--lock-tests-from",
      baselineSha,
      "--lock-test-paths",
      "tests/baseline.test.mjs",
      "--cmd",
      `"${process.execPath}" --test "${baseTest}"`,
      "--format",
      "json",
    ]);
    assert.equal(failRes.status, 9, failRes.stdout + failRes.stderr);
    assert.deepEqual(parseJsonStdout(failRes).lockedTests.modified, ["tests/baseline.test.mjs"]);
  });
});

test("harness-gate heavy-slot handles contention (exit 75), stale-PID recovery (exit 0), and disk floor (exit 75)", () => {
  withTempDir("hg-slot-", (dir) => {
    const fakeTmp = join(dir, "tmp");
    mkdirSync(fakeTmp, { recursive: true });
    const okTest = join(dir, "ok.test.mjs");
    writeFileSync(okTest, `import test from "node:test";\ntest("ok", () => {});\n`, "utf8");

    // 1. Live lock held by current PID -> exit 75
    const busyLockDir = join(fakeTmp, "harness-gate-slot-busy.lock");
    mkdirSync(busyLockDir, { recursive: true });
    writeFileSync(
      join(busyLockDir, "owner.json"),
      JSON.stringify({ pid: process.pid, hostname: hostname(), startedAt: new Date().toISOString() }),
      "utf8",
    );
    const busyRes = runNodeScript(
      HARNESS_GATE,
      [
        "--repo",
        dir,
        "--log-dir",
        join(dir, "logs"),
        "--heavy-slot",
        "--slot-name",
        "busy",
        "--slot-timeout-sec",
        "1",
        "--min-disk-gb",
        "0",
        "--cmd",
        `"${process.execPath}" --test "${okTest}"`,
        "--format",
        "json",
      ],
      { env: { ...process.env, TMPDIR: fakeTmp, TEMP: fakeTmp, TMP: fakeTmp } },
    );
    assert.equal(busyRes.status, 75, busyRes.stdout + busyRes.stderr);
    assert.equal(parseJsonStdout(busyRes).heavySlot.reason, "heavy_slot_busy");

    // 2. Stale lock held by a guaranteed-dead PID -> reclaimed and exits 0, then cleaned up
    const exitedChild = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
    const deadPid = exitedChild.pid;
    assert.ok(deadPid && deadPid > 0);
    const staleLockDir = join(fakeTmp, "harness-gate-slot-stale.lock");
    mkdirSync(staleLockDir, { recursive: true });
    writeFileSync(
      join(staleLockDir, "owner.json"),
      JSON.stringify({ pid: deadPid, hostname: hostname(), startedAt: "2025-01-01T00:00:00Z" }),
      "utf8",
    );

    const staleRes = runNodeScript(
      HARNESS_GATE,
      [
        "--repo",
        dir,
        "--log-dir",
        join(dir, "logs"),
        "--heavy-slot",
        "--slot-name",
        "stale",
        "--slot-timeout-sec",
        "3",
        "--min-disk-gb",
        "0",
        "--cmd",
        `"${process.execPath}" --test "${okTest}"`,
        "--format",
        "json",
      ],
      { env: { ...process.env, TMPDIR: fakeTmp, TEMP: fakeTmp, TMP: fakeTmp } },
    );
    assert.equal(staleRes.status, 0, staleRes.stdout + staleRes.stderr);
    const staleData = parseJsonStdout(staleRes);
    assert.equal(staleData.heavySlot.staleLockReclaimed, true);
    assert.equal(existsSync(staleLockDir), false, "Lock directory must be cleaned up on exit");

    // 3. Impossible disk floor -> exit 75
    const diskRes = runNodeScript(
      HARNESS_GATE,
      [
        "--repo",
        dir,
        "--log-dir",
        join(dir, "logs"),
        "--heavy-slot",
        "--slot-name",
        "diskcheck",
        "--min-disk-gb",
        "999999999",
        "--cmd",
        `"${process.execPath}" --test "${okTest}"`,
        "--format",
        "json",
      ],
      { env: { ...process.env, TMPDIR: fakeTmp, TEMP: fakeTmp, TMP: fakeTmp } },
    );
    assert.equal(diskRes.status, 75);
    assert.equal(parseJsonStdout(diskRes).heavySlot.reason, "disk_below_floor");
  });
});

test("harness-gate enforces wall-clock --timeout-sec (exit 124)", () => {
  withTempDir("hg-timeout-", (dir) => {
    const slow = join(dir, "slow.mjs");
    writeFileSync(slow, `setTimeout(() => {}, 10_000);\n`, "utf8");
    const res = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--timeout-sec",
      "1",
      "--parser",
      "none",
      "--cmd",
      `"${process.execPath}" "${slow}"`,
      "--format",
      "json",
    ]);
    assert.equal(res.status, 124, res.stdout + res.stderr);
    assert.equal(parseJsonStdout(res).timedOut, true);
  });
});

test("harness-gate --plan --resume computes HEAD^{tree} stamps, docsOnly fast path, and .gate-plan.json", () => {
  withTempDir("hg-plan-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "docs"), { recursive: true });
    const okTest = join(dir, "ok.test.mjs");
    writeFileSync(okTest, `import test from "node:test";\ntest("ok", () => {});\n`, "utf8");
    writeFileSync(join(dir, "src/app.mjs"), `export const x = 1;\n`, "utf8");
    writeFileSync(join(dir, "docs/guide.md"), `# Guide\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "main base");

    // Docs-only branch
    git(dir, "checkout", "-q", "-b", "docs-branch");
    writeFileSync(join(dir, "docs/guide.md"), `# Guide v2\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "docs update");

    const stampDir = join(dir, ".stamps");
    const docsPlanRes = runNodeScript(HARNESS_GATE, [
      "--plan",
      "--repo",
      dir,
      "--base",
      "main",
      "--resume",
      "--stamp-dir",
      stampDir,
      "--format",
      "json",
    ]);
    assert.equal(docsPlanRes.status, 0, docsPlanRes.stderr);
    const docsPlan = parseJsonStdout(docsPlanRes);
    const expectedTree = git(dir, "rev-parse", "HEAD^{tree}");
    assert.equal(docsPlan.baseRef, "main");
    assert.equal(docsPlan.treeHash, expectedTree);
    assert.deepEqual(docsPlan.changedFiles, ["docs/guide.md"]);
    assert.equal(docsPlan.docsOnly, true);
    assert.equal(docsPlan.resumeHit, false);
    assert.ok(docsPlan.stampPath.includes(expectedTree));

    // Code branch + stamp write + resume hit + dirty invalidation + new commit miss
    git(dir, "checkout", "-q", "-b", "feat-branch", "main");
    writeFileSync(join(dir, "src/app.mjs"), `export const x = 2;\n`, "utf8");
    writeFileSync(
      join(dir, ".gate-plan.json"),
      JSON.stringify({
        baseRef: "main",
        tiers: {
          unit: ["^src/"],
          docs: ["^docs/"],
        },
      }),
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "code change");

    const codePlan1 = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--plan",
        "--repo",
        dir,
        "--resume",
        "--stamp-dir",
        stampDir,
        "--format",
        "json",
      ]),
    );
    assert.equal(codePlan1.docsOnly, false);
    assert.equal(codePlan1.resumeHit, false);

    // Run passing gate writing stamp (logs outside repo so working tree stays clean)
    const externalLogDir = mkdtempSync(join(tmpdir(), "hg-plan-logs-"));
    try {
      const execRes = runNodeScript(HARNESS_GATE, [
        "--repo",
        dir,
        "--log-dir",
        externalLogDir,
        "--stamp-dir",
        stampDir,
        "--cmd",
        `"${process.execPath}" --test "${okTest}"`,
        "--format",
        "json",
      ]);
      assert.equal(execRes.status, 0, execRes.stdout + execRes.stderr);
    } finally {
      rmSync(externalLogDir, { recursive: true, force: true });
    }

    // Same clean tree -> resumeHit === true
    const codePlan2 = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--plan",
        "--repo",
        dir,
        "--resume",
        "--stamp-dir",
        stampDir,
        "--format",
        "json",
      ]),
    );
    assert.equal(codePlan2.resumeHit, true);

    // Dirtying working tree invalidates resumeHit
    writeFileSync(join(dir, "src/app.mjs"), `export const x = 3;\n`, "utf8");
    const dirtyPlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--plan",
        "--repo",
        dir,
        "--resume",
        "--stamp-dir",
        stampDir,
        "--format",
        "json",
      ]),
    );
    assert.equal(dirtyPlan.resumeHit, false);

    // Committing produces a new HEAD^{tree} -> resumeHit === false
    git(dir, "add", "src/app.mjs");
    git(dir, "commit", "-m", "x = 3");
    const nextTreePlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--plan",
        "--repo",
        dir,
        "--resume",
        "--stamp-dir",
        stampDir,
        "--format",
        "json",
      ]),
    );
    assert.notEqual(nextTreePlan.treeHash, codePlan2.treeHash);
    assert.equal(nextTreePlan.resumeHit, false);
  });
});

test("floor-guard honors --allow-new-skips threshold and rejects malformed reports with exit 2", () => {
  withTempDir("fg-threshold-", (dir) => {
    const file = join(dir, "one-skip.test.js");
    writeFileSync(file, `it.skipIf(true)("one", () => {});\n`, "utf8");

    const passWithAllow = runNodeScript(FLOOR_GUARD, [
      "--files",
      file,
      "--allow-new-skips",
      "1",
      "--format",
      "json",
    ]);
    assert.equal(passWithAllow.status, 0, passWithAllow.stderr);

    const badReport = join(dir, "corrupt.json");
    writeFileSync(badReport, "{not valid json", "utf8");
    const parseErr = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      badReport,
      "--head-report",
      badReport,
    ]);
    assert.equal(parseErr.status, 2);
  });
});

test("floor-guard scopes JS/TS skip rules to test files and anchors to test-runner identifiers while keeping type suppressions global", () => {
  withTempDir("fg-js-scope-", (dir) => {
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "tests"), { recursive: true });
    mkdirSync(join(dir, "e2e"), { recursive: true });

    const prodPagination = join(dir, "src/pagination.ts");
    writeFileSync(
      prodPagination,
      `export async function listInvoices(cursor, prisma, offset) {
  const rows = await cursor.skip(offset).limit(20).toArray();
  const page = await prisma.invoice.findMany({ skip: offset, take: 20 });
  const focused = cursor.only("id");
  return { rows, page, focused };
}
`,
      "utf8",
    );

    const prodSuppressed = join(dir, "src/suppressed.ts");
    writeFileSync(
      prodSuppressed,
      `// @ts-expect-error legacy mismatch
export const a = 1;
/* @ts-ignore quick bypass */
export const b = 2;
`,
      "utf8",
    );

    const testPagination = join(dir, "tests/pagination.test.ts");
    writeFileSync(
      testPagination,
      `import { test } from "node:test";
test("paginates invoices with cursor.skip", async (t) => {
  const rows = await cursor.skip(offset).limit(20).toArray();
  const subset = await db.collection("items").find().skip(10);
  const nested = await t.cursor.skip(5);
  const custom = obj.test.skip(1);
  const query = cursor.only("id");
  return [rows, subset, nested, custom, query];
});
`,
      "utf8",
    );

    const testCheckout = join(dir, "tests/checkout.test.ts");
    writeFileSync(
      testCheckout,
      `describe("checkout", () => {
  it.skip("skips payment", () => {});
  test.only("focuses refund", () => {});
  describe.skipIf(process.env.CI)("conditional suite", () => {});
  test.runIf(false)("conditional test", () => {});
  test.fixme("known broken", () => {});
  test.fail("expected failure", () => {});
  it.concurrent.skip("concurrent skip", () => {});
  describe.each([1, 2]).only("parameterized only", () => {});
  test.concurrent.each([{ id: build(1) }]).skip("nested each skip", () => {});
  test.describe.parallel.skip("playwright parallel skip", () => {});
  it.skip.each([1, 2])("jest skip.each", () => {});
  test.each\`a | b\`.skip("tagged each skip", () => {});
  test("subtest skip", (t) => { t.skip("wip"); });
  test("subtest fail assertion is not xfail", (t) => { t.fail("boom"); });
});
`,
      "utf8",
    );

    const e2eCheckout = join(dir, "e2e/checkout.ts");
    writeFileSync(
      e2eCheckout,
      `test.skip("e2e skip without .test suffix", () => {});\n`,
      "utf8",
    );

    // (a) Production file with cursor.skip / .only / { skip: offset } -> exit 0, 0 findings
    const prodRes = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--files",
      "src/pagination.ts",
      "--format",
      "json",
    ]);
    assert.equal(prodRes.status, 0, prodRes.stdout + prodRes.stderr);
    assert.deepEqual(parseJsonStdout(prodRes).tier2.findings, []);

    // Production file with TypeScript suppression directives -> still caught (exit 1)
    const prodSuppRes = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--files",
      "src/suppressed.ts",
      "--format",
      "json",
    ]);
    assert.equal(prodSuppRes.status, 1, prodSuppRes.stdout + prodSuppRes.stderr);
    const prodSuppFindings = parseJsonStdout(prodSuppRes).tier2.findings;
    assert.equal(prodSuppFindings.length, 2);
    assert.deepEqual(
      prodSuppFindings.map((f) => f.token).sort(),
      ["@ts-expect-error", "@ts-ignore"],
    );

    // (b) Integration test file with cursor.skip(offset) / non-runner receivers -> exit 0, 0 findings
    const testCleanRes = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--files",
      "tests/pagination.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(testCleanRes.status, 0, testCleanRes.stdout + testCleanRes.stderr);
    assert.deepEqual(parseJsonStdout(testCleanRes).tier2.findings, []);

    // (c) Test file with real test-runner skips/only/fixme/fail/chained forms -> exit 1, exact findings
    const testBadRes = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--files",
      "tests/checkout.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(testBadRes.status, 1, testBadRes.stdout + testBadRes.stderr);
    const badFindings = parseJsonStdout(testBadRes).tier2.findings;
    assert.deepEqual(
      badFindings.map((f) => ({ line: f.line, token: f.token })),
      [
        { line: 2, token: ".skip(" },
        { line: 3, token: ".only(" },
        { line: 4, token: ".skipIf(" },
        { line: 5, token: ".runIf(" },
        { line: 6, token: "test.fixme(" },
        { line: 7, token: "test.fail(" },
        { line: 8, token: ".skip(" },
        { line: 9, token: ".only(" },
        { line: 10, token: ".skip(" },
        { line: 11, token: ".skip(" },
        { line: 12, token: ".skip(" },
        { line: 13, token: ".skip(" },
        { line: 14, token: ".skip(" },
      ],
    );

    // (d) e2e/ directory file without .test. suffix -> still scoped as test file (exit 1)
    const e2eRes = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--files",
      "e2e/checkout.ts",
      "--format",
      "json",
    ]);
    assert.equal(e2eRes.status, 1, e2eRes.stdout + e2eRes.stderr);
    assert.equal(parseJsonStdout(e2eRes).tier2.findings.length, 1);
  });
});

test("harness-gate parses executed test counts across vitest, jest, pytest, nextest, go, and swift", () => {
  withTempDir("hg-parsers-", (dir) => {
    const cases = [
      { parser: "vitest", line: "      Tests  4 passed (4)", expected: 4 },
      { parser: "jest", line: "Tests:       3 passed, 3 total", expected: 3 },
      { parser: "pytest", line: "====== 5 passed in 0.12s ======", expected: 5 },
      { parser: "nextest", line: "     Summary [ 0.412s] 6 tests run: 6 passed, 0 skipped", expected: 6 },
      { parser: "go", line: "--- PASS: TestOne (0.00s)\\n--- PASS: TestTwo (0.00s)", expected: 2 },
      { parser: "swift", line: "Test run with 7 tests passed after 0.01 seconds.", expected: 7 },
    ];
    for (const c of cases) {
      const res = runNodeScript(HARNESS_GATE, [
        "--repo",
        dir,
        "--log-dir",
        join(dir, "logs"),
        "--parser",
        c.parser,
        "--cmd",
        `"${process.execPath}" -e "console.log('${c.line}')"`,
        "--format",
        "json",
      ]);
      assert.equal(res.status, 0, `parser=${c.parser}: ${res.stdout} ${res.stderr}`);
      assert.equal(parseJsonStdout(res).executedTests, c.expected, `parser=${c.parser}`);
    }
  });
});

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === "EPERM";
  }
}

function forceKillProcessOrGroup(pid) {
  const targets = process.platform === "win32" ? [pid] : [-pid, pid];
  for (const target of targets) {
    try {
      process.kill(target, "SIGKILL");
    } catch (err) {
      if (err && err.code !== "ESRCH") {
        throw err;
      }
    }
  }
}

async function waitForFile(filePath, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) {
      return;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for file: ${filePath}`);
}

function runNodeScriptAsync(scriptPath, args, opts = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: opts.cwd ?? REPO_ROOT,
      env: opts.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const outChunks = [];
    const errChunks = [];
    child.stdout.on("data", (c) => outChunks.push(c));
    child.stderr.on("data", (c) => errChunks.push(c));
    child.on("error", rejectPromise);
    child.on("close", (status, signal) => {
      resolvePromise({
        status,
        signal,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });
  });
}

test("harness-gate heavy-slot reclaims stale lock atomically under concurrent contention without overlapping live holders", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hg-stale-race-"));
  let holderProc = null;
  try {
    const fakeTmp = join(dir, "tmp");
    const logDir = join(dir, "logs");
    const activeDir = join(dir, "active-critical-section");
    mkdirSync(fakeTmp, { recursive: true });
    mkdirSync(logDir, { recursive: true });

    // Start a live holder process so all waiters boot and park in acquireHeavySlot first,
    // then SIGKILL it so every waiter simultaneously discovers a stale lock.
    holderProc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], {
      stdio: "ignore",
    });
    assert.ok(holderProc.pid && holderProc.pid > 0);
    const slotName = "stale-race";
    const lockDir = join(fakeTmp, `harness-gate-slot-${slotName}.lock`);
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(
      join(lockDir, "owner.json"),
      JSON.stringify({ pid: holderProc.pid, hostname: hostname(), startedAt: new Date().toISOString() }),
      "utf8",
    );

    // Worker script proves mutual exclusion by atomically creating/removing activeDir
    const workScript = join(dir, "work.mjs");
    writeFileSync(
      workScript,
      `import { mkdirSync, rmSync } from "node:fs";
const activeDir = process.argv[2];
mkdirSync(activeDir);
await new Promise((r) => setTimeout(r, 120));
rmSync(activeDir, { recursive: true, force: true });
console.log("# tests 1");
console.log("# pass 1");
`,
      "utf8",
    );

    const env = { ...process.env, TMPDIR: fakeTmp, TEMP: fakeTmp, TMP: fakeTmp };
    const args = [
      "--repo",
      dir,
      "--log-dir",
      logDir,
      "--heavy-slot",
      "--slot-name",
      slotName,
      "--slot-timeout-sec",
      "15",
      "--min-disk-gb",
      "0",
      "--parser",
      "node",
      "--cmd",
      `"${process.execPath}" "${workScript}" "${activeDir}"`,
      "--format",
      "json",
    ];

    // Start 6 concurrent waiters while the lock is live
    const waiters = Array.from({ length: 6 }, () => runNodeScriptAsync(HARNESS_GATE, args, { env }));

    // Give waiters time to boot and enter the polling loop, then crash the holder
    await new Promise((r) => setTimeout(r, 300));
    const holderClosed = new Promise((r) => holderProc.once("close", r));
    holderProc.kill("SIGKILL");
    await holderClosed;
    holderProc = null;

    const results = await Promise.all(waiters);

    let reclaimCount = 0;
    for (const res of results) {
      assert.equal(res.status, 0, `Worker failed: stdout=${res.stdout} stderr=${res.stderr}`);
      const parsed = parseJsonStdout(res);
      assert.equal(parsed.ok, true);
      if (parsed.heavySlot.staleLockReclaimed) {
        reclaimCount += 1;
      }
    }
    assert.equal(reclaimCount, 1, `Expected exactly 1 atomic stale-lock reclaimer, got ${reclaimCount}`);
    assert.equal(existsSync(lockDir), false, "Lock directory must be cleaned up after all workers exit");
    const leftovers = readdirSync(fakeTmp).filter((name) => name.includes(".reclaim-"));
    assert.deepEqual(leftovers, [], "No temporary .reclaim-* directories may remain");
  } finally {
    if (holderProc && holderProc.pid) {
      forceKillProcessOrGroup(holderProc.pid);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("harness-gate heavy-slot terminates child process group before releasing lock on SIGTERM", async () => {
  if (process.platform === "win32") {
    return;
  }

  const dir = mkdtempSync(join(tmpdir(), "hg-sigterm-"));
  const spawnedPids = [];
  try {
    const fakeTmp = join(dir, "tmp");
    const logDir = join(dir, "logs");
    mkdirSync(fakeTmp, { recursive: true });
    mkdirSync(logDir, { recursive: true });

    const runSignalCase = async ({ slotName, ignoreSigterm }) => {
      const lockDir = join(fakeTmp, `harness-gate-slot-${slotName}.lock`);
      const pidsFile = join(dir, `${slotName}-pids.json`);
      const signalSeenFile = join(dir, `${slotName}-sigterm-seen.json`);
      const childScript = join(dir, `${slotName}-child.mjs`);

      writeFileSync(
        childScript,
        `import { spawn } from "node:child_process";
import { existsSync, renameSync, writeFileSync } from "node:fs";
const lockDir = process.argv[2];
const pidsFile = process.argv[3];
const signalSeenFile = process.argv[4];
const ignoreSigterm = process.argv[5] === "true";

const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], {
  stdio: "ignore",
});

process.on("SIGTERM", () => {
  const tmp = signalSeenFile + ".tmp";
  writeFileSync(tmp, JSON.stringify({ lockExistedOnSigterm: existsSync(lockDir) }), "utf8");
  renameSync(tmp, signalSeenFile);
  if (!ignoreSigterm) {
    setTimeout(() => process.exit(0), 120);
  }
});

const tmpPids = pidsFile + ".tmp";
writeFileSync(tmpPids, JSON.stringify({ childPid: process.pid, grandchildPid: grandchild.pid }), "utf8");
renameSync(tmpPids, pidsFile);

setTimeout(() => {}, 30_000);
`,
        "utf8",
      );

      const env = { ...process.env, TMPDIR: fakeTmp, TEMP: fakeTmp, TMP: fakeTmp };
      const gateProc = spawn(
        process.execPath,
        [
          HARNESS_GATE,
          "--repo",
          dir,
          "--log-dir",
          logDir,
          "--heavy-slot",
          "--slot-name",
          slotName,
          "--min-disk-gb",
          "0",
          "--parser",
          "none",
          "--min-tests",
          "0",
          "--cmd",
          `"${process.execPath}" "${childScript}" "${lockDir}" "${pidsFile}" "${signalSeenFile}" "${ignoreSigterm}"`,
          "--format",
          "json",
        ],
        { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] },
      );

      const exitPromise = new Promise((resolvePromise, rejectPromise) => {
        gateProc.on("error", rejectPromise);
        gateProc.on("close", (code, signal) => resolvePromise({ code, signal }));
      });

      await waitForFile(pidsFile, 5000);
      const { childPid, grandchildPid } = JSON.parse(readFileSync(pidsFile, "utf8"));
      spawnedPids.push(childPid, grandchildPid);

      assert.equal(existsSync(lockDir), true, "Heavy-slot lock must exist while child is running");
      gateProc.kill("SIGTERM");

      const exitInfo = await exitPromise;
      assert.equal(exitInfo.code, 143, `Expected exit 143 on SIGTERM (got code=${exitInfo.code}, signal=${exitInfo.signal})`);
      assert.equal(existsSync(lockDir), false, "Heavy-slot lock must be released after child terminates");
      assert.equal(existsSync(signalSeenFile), true, "Child must receive SIGTERM before harness-gate exits");
      const seen = JSON.parse(readFileSync(signalSeenFile, "utf8"));
      assert.equal(
        seen.lockExistedOnSigterm,
        true,
        "Heavy-slot lock must still be held when SIGTERM is delivered to the child",
      );
      assert.equal(isPidAlive(childPid), false, `Child pid ${childPid} must not be orphaned`);
      assert.equal(isPidAlive(grandchildPid), false, `Grandchild pid ${grandchildPid} must not be orphaned`);
    };

    // Case 1: graceful SIGTERM shutdown (child takes 120ms to exit)
    await runSignalCase({ slotName: "sigterm-graceful", ignoreSigterm: false });
    // Case 2: stubborn child ignoring SIGTERM (must escalate to SIGKILL before releasing lock)
    await runSignalCase({ slotName: "sigterm-stubborn", ignoreSigterm: true });
  } finally {
    for (const pid of spawnedPids) {
      forceKillProcessOrGroup(pid);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
