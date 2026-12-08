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
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const FLOOR_GUARD = resolve(REPO_ROOT, "skills/harness-gating/scripts/floor-guard.mjs");
const HARNESS_GATE = resolve(REPO_ROOT, "skills/harness-gating/scripts/harness-gate.mjs");
const GATE_PROBE = resolve(REPO_ROOT, "skills/harness-gating/scripts/gate-probe.mjs");
const GATE_RESUME = resolve(REPO_ROOT, "skills/harness-gating/scripts/gate-resume.mjs");
const HARNESS_GATE_URL = pathToFileURL(HARNESS_GATE).href;
const GATE_RESUME_URL = pathToFileURL(GATE_RESUME).href;

function slotTmpNamespace(baseTmp) {
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : "user";
  return join(baseTmp, `harness-gate-${uid}`);
}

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
  assert.match(res.stdout, /--drain-ms/);
  assert.match(res.stdout, /--probe/);
  assert.match(res.stdout, /--workers-for/);
  assert.match(res.stdout, /--preflight/);
  assert.match(res.stdout, /--resume-plan/);
  assert.match(res.stdout, /--regime/);
  assert.match(res.stdout, /--shard-plan/);
  assert.match(res.stdout, /--update-durations/);
  assert.match(res.stdout, /--shard-junits/);
  assert.match(res.stdout, /\b129\b/);
  assert.match(res.stdout, /\b130\b/);
  assert.match(res.stdout, /\b143\b/);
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
      `"${process.execPath}" --test-name-pattern=^__never_matches__$ "${sampleTest}"`,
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
    const lcovFile = join(dir, "lcov.info");
    const summaryFile = join(dir, "coverage-summary.json");
    // Write coverage report during wrapped command execution (stale pre-existing coverage files are rejected).
    const lcovRunner = join(dir, "run-lcov.mjs");
    writeFileSync(
      lcovRunner,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(lcovFile)}, "TN:\\nSF:src/a.js\\nLF:100\\nLH:80\\nend_of_record\\n", "utf8");
console.log("# tests 1");
console.log("# pass 1");
console.log("# fail 0");
`,
      "utf8",
    );
    const summaryRunner = join(dir, "run-summary.mjs");
    writeFileSync(
      summaryRunner,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(summaryFile)}, JSON.stringify({ total: { lines: { total: 100, covered: 86, pct: 86.0 } } }), "utf8");
console.log("# tests 1");
console.log("# pass 1");
console.log("# fail 0");
`,
      "utf8",
    );

    const lcovFail = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--cmd",
      `"${process.execPath}" "${lcovRunner}"`,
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
      `"${process.execPath}" "${lcovRunner}"`,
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

    const summaryFail = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--cmd",
      `"${process.execPath}" "${summaryRunner}"`,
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

    // 1. Live lock held by current PID -> exit 75 (heavy-slot locks live under UID-namespaced tmpdir)
    const slotBase = slotTmpNamespace(fakeTmp);
    const busyLockDir = join(slotBase, "harness-gate-slot-busy.lock");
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
    const staleLockDir = join(slotBase, "harness-gate-slot-stale.lock");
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
    assert.equal(docsPlan.proofKey, null);
    assert.equal(docsPlan.stampPath, null);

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

    const gateCmd = `"${process.execPath}" --test "${okTest}"`;
    const codePlan1 = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--plan",
        "--repo",
        dir,
        "--resume",
        "--stamp-dir",
        stampDir,
        "--cmd",
        gateCmd,
        "--format",
        "json",
      ]),
    );
    assert.equal(codePlan1.docsOnly, false);
    assert.equal(codePlan1.resumeHit, false);
    assert.ok(codePlan1.stampPath && codePlan1.stampPath.includes(codePlan1.treeHash));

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
        gateCmd,
        "--format",
        "json",
      ]);
      assert.equal(execRes.status, 0, execRes.stdout + execRes.stderr);
    } finally {
      rmSync(externalLogDir, { recursive: true, force: true });
    }

    // Same clean tree + matching composite proof key -> resumeHit === true
    const codePlan2 = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--plan",
        "--repo",
        dir,
        "--resume",
        "--stamp-dir",
        stampDir,
        "--cmd",
        gateCmd,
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
        "--cmd",
        gateCmd,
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
        "--cmd",
        gateCmd,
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
    const slotBase = slotTmpNamespace(fakeTmp);
    const lockDir = join(slotBase, `harness-gate-slot-${slotName}.lock`);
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
    const leftovers = readdirSync(slotBase).filter((name) => name.includes(".reclaim-"));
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
      const lockDir = join(slotTmpNamespace(fakeTmp), `harness-gate-slot-${slotName}.lock`);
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

test("harness-gate unconditionally kills child+grandchild process group and exits 143/130/129 WITHOUT --heavy-slot and validates --drain-ms (CAP-42)", async () => {
  // Validate --drain-ms CLI rejection first (runs on all platforms)
  assert.equal(runNodeScript(HARNESS_GATE, ["--cmd", "echo ok", "--drain-ms", "0"]).status, 2);
  assert.equal(runNodeScript(HARNESS_GATE, ["--cmd", "echo ok", "--drain-ms", "-50"]).status, 2);
  assert.equal(runNodeScript(HARNESS_GATE, ["--cmd", "echo ok", "--drain-ms", "1.5"]).status, 2);
  assert.equal(runNodeScript(HARNESS_GATE, ["--cmd", "echo ok", "--drain-ms", "abc"]).status, 2);

  if (process.platform === "win32") {
    return;
  }

  const dir = mkdtempSync(join(tmpdir(), "hg-uncond-sig-"));
  const spawnedPids = [];
  try {
    const logDir = join(dir, "logs");
    mkdirSync(logDir, { recursive: true });

    const runUnconditionalCase = async ({ label, signal, expectedCode, ignoreSigterm }) => {
      const pidsFile = join(dir, `${label}-pids.json`);
      const childScript = join(dir, `${label}-child.mjs`);
      writeFileSync(
        childScript,
        `import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
const pidsFile = process.argv[2];
const ignoreSigterm = process.argv[3] === "true";
const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], { stdio: "ignore" });
process.on("SIGTERM", () => {
  if (!ignoreSigterm) {
    setTimeout(() => process.exit(0), 60);
  }
});
const tmp = pidsFile + ".tmp";
writeFileSync(tmp, JSON.stringify({ childPid: process.pid, grandchildPid: grandchild.pid }), "utf8");
renameSync(tmp, pidsFile);
setTimeout(() => {}, 30_000);
`,
        "utf8",
      );

      const gateProc = spawn(
        process.execPath,
        [
          HARNESS_GATE,
          "--repo",
          dir,
          "--log-dir",
          logDir,
          "--drain-ms",
          "200",
          "--parser",
          "none",
          "--min-tests",
          "0",
          "--cmd",
          `"${process.execPath}" "${childScript}" "${pidsFile}" "${ignoreSigterm}"`,
          "--format",
          "json",
        ],
        { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
      );

      const exitPromise = new Promise((resolvePromise, rejectPromise) => {
        gateProc.on("error", rejectPromise);
        gateProc.on("close", (code, sig) => resolvePromise({ code, sig }));
      });

      await waitForFile(pidsFile, 5000);
      const { childPid, grandchildPid } = JSON.parse(readFileSync(pidsFile, "utf8"));
      spawnedPids.push(childPid, grandchildPid);

      gateProc.kill(signal);
      const exitInfo = await exitPromise;
      assert.equal(
        exitInfo.code,
        expectedCode,
        `${label}: expected exit ${expectedCode} on ${signal} without --heavy-slot (got code=${exitInfo.code}, sig=${exitInfo.sig})`,
      );
      assert.equal(isPidAlive(childPid), false, `${label}: child pid ${childPid} must be terminated`);
      assert.equal(
        isPidAlive(grandchildPid),
        false,
        `${label}: grandchild pid ${grandchildPid} must be terminated`,
      );
    };

    await runUnconditionalCase({ label: "sigterm-no-slot", signal: "SIGTERM", expectedCode: 143, ignoreSigterm: false });
    await runUnconditionalCase({ label: "sigint-no-slot", signal: "SIGINT", expectedCode: 130, ignoreSigterm: true });
    await runUnconditionalCase({ label: "sighup-no-slot", signal: "SIGHUP", expectedCode: 129, ignoreSigterm: false });

    // Also verify SIGINT + --heavy-slot + --drain-ms 200 exits 130 and releases lock after child termination
    const fakeTmp = join(dir, "slot-tmp");
    mkdirSync(fakeTmp, { recursive: true });
    const lockDir = join(slotTmpNamespace(fakeTmp), "harness-gate-slot-sigint-slot.lock");
    const pidsFile = join(dir, "sigint-slot-pids.json");
    const childScript = join(dir, "sigint-slot-child.mjs");
    writeFileSync(
      childScript,
      `import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
const pidsFile = process.argv[2];
const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], { stdio: "ignore" });
process.on("SIGTERM", () => {});
writeFileSync(pidsFile + ".tmp", JSON.stringify({ childPid: process.pid, grandchildPid: grandchild.pid }), "utf8");
renameSync(pidsFile + ".tmp", pidsFile);
setTimeout(() => {}, 30_000);
`,
      "utf8",
    );
    const gateSlot = spawn(
      process.execPath,
      [
        HARNESS_GATE,
        "--repo",
        dir,
        "--log-dir",
        logDir,
        "--heavy-slot",
        "--slot-name",
        "sigint-slot",
        "--min-disk-gb",
        "0",
        "--drain-ms",
        "200",
        "--parser",
        "none",
        "--min-tests",
        "0",
        "--cmd",
        `"${process.execPath}" "${childScript}" "${pidsFile}"`,
        "--format",
        "json",
      ],
      { cwd: dir, env: { ...process.env, TMPDIR: fakeTmp, TEMP: fakeTmp, TMP: fakeTmp }, stdio: ["ignore", "pipe", "pipe"] },
    );
    const slotExit = new Promise((r, rej) => {
      gateSlot.on("error", rej);
      gateSlot.on("close", (code, sig) => r({ code, sig }));
    });
    await waitForFile(pidsFile, 5000);
    const slotPids = JSON.parse(readFileSync(pidsFile, "utf8"));
    spawnedPids.push(slotPids.childPid, slotPids.grandchildPid);
    assert.equal(existsSync(lockDir), true);
    gateSlot.kill("SIGINT");
    const slotInfo = await slotExit;
    assert.equal(slotInfo.code, 130);
    assert.equal(existsSync(lockDir), false);
    assert.equal(isPidAlive(slotPids.childPid), false);
    assert.equal(isPidAlive(slotPids.grandchildPid), false);
  } finally {
    for (const pid of spawnedPids) {
      forceKillProcessOrGroup(pid);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("harness-gate kills SIGTERM-trapping grandchild after fast-exiting parent closes before drain-ms (HIGH #1)", async () => {
  if (process.platform === "win32") {
    return;
  }

  const dir = mkdtempSync(join(tmpdir(), "hg-orphan-gc-"));
  const spawnedPids = [];
  try {
    const fakeTmp = join(dir, "tmp");
    const logDir = join(dir, "logs");
    mkdirSync(fakeTmp, { recursive: true });
    mkdirSync(logDir, { recursive: true });

    const slotName = "orphan-gc";
    const lockDir = join(slotTmpNamespace(fakeTmp), `harness-gate-slot-${slotName}.lock`);
    const pidsFile = join(dir, "pids.json");
    const gcReadyFile = join(dir, "gc-ready");
    const gcScript = join(dir, "grandchild.mjs");
    const parentScript = join(dir, "parent.mjs");

    // Grandchild ignores SIGTERM and stays alive for 30s with stdio ignored
    writeFileSync(
      gcScript,
      `import { writeFileSync } from "node:fs";
process.on("SIGTERM", () => {});
writeFileSync(process.argv[2], String(process.pid), "utf8");
setTimeout(() => {}, 30_000);
`,
      "utf8",
    );

    // Parent spawns stdio:ignore grandchild and exits 0 immediately on SIGTERM
    writeFileSync(
      parentScript,
      `import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
const gcScript = process.argv[2];
const gcReadyFile = process.argv[3];
const pidsFile = process.argv[4];
const grandchild = spawn(process.execPath, [gcScript, gcReadyFile], { stdio: "ignore" });
process.on("SIGTERM", () => {
  process.exit(0);
});
writeFileSync(pidsFile + ".tmp", JSON.stringify({ childPid: process.pid, grandchildPid: grandchild.pid }), "utf8");
renameSync(pidsFile + ".tmp", pidsFile);
setTimeout(() => {}, 30_000);
`,
      "utf8",
    );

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
        "--drain-ms",
        "200",
        "--parser",
        "none",
        "--min-tests",
        "0",
        "--cmd",
        `"${process.execPath}" "${parentScript}" "${gcScript}" "${gcReadyFile}" "${pidsFile}"`,
        "--format",
        "json",
      ],
      { cwd: dir, env: { ...process.env, TMPDIR: fakeTmp, TEMP: fakeTmp, TMP: fakeTmp }, stdio: ["ignore", "pipe", "pipe"] },
    );

    const exitPromise = new Promise((resolvePromise, rejectPromise) => {
      gateProc.on("error", rejectPromise);
      gateProc.on("close", (code, sig) => resolvePromise({ code, sig }));
    });

    await waitForFile(pidsFile, 5000);
    await waitForFile(gcReadyFile, 5000);
    const { childPid, grandchildPid } = JSON.parse(readFileSync(pidsFile, "utf8"));
    spawnedPids.push(childPid, grandchildPid);

    assert.equal(isPidAlive(grandchildPid), true, "Grandchild must be running before SIGTERM");
    gateProc.kill("SIGTERM");

    const exitInfo = await exitPromise;
    assert.equal(exitInfo.code, 143, `Expected exit 143 on SIGTERM (got code=${exitInfo.code}, sig=${exitInfo.sig})`);
    assert.equal(existsSync(lockDir), false, "Heavy-slot lock must be released after process group dies");
    assert.throws(
      () => process.kill(grandchildPid, 0),
      (err) => err && err.code === "ESRCH",
      `Grandchild pid ${grandchildPid} must be terminated with ESRCH after fast-exiting parent`,
    );
  } finally {
    for (const pid of spawnedPids) {
      forceKillProcessOrGroup(pid);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseMacVmStat parses Apple Silicon 16KB and Intel 4KB vm_stat outputs without double-counting speculative pages", async () => {
  const { parseMacVmStat } = await import(HARNESS_GATE_URL);

  const armSample = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    16384.
Pages active:                                 500000.
Pages speculative:                              4096.
Pages purgeable:                                8192.
File-backed pages:                            233472.
Swapouts:                                     123456.
`;
  const arm = parseMacVmStat(armSample);
  assert.ok(arm);
  assert.equal(arm.pageSize, 16384);
  assert.equal(arm.pagesSpeculative, 4096);
  // XNU File-backed already includes Pages speculative:
  // (16384 + 8192 + 233472) = 258048 pages * 16384 B = 3.9375 GiB exact (NOT +4096 double-counted)
  assert.equal(arm.headroomPages, 258048);
  assert.equal(arm.mHeadroomGb, 3.9375);
  assert.equal(arm.swapouts, 123456);

  // Varying Pages speculative while File-backed stays fixed must not inflate headroom
  const armHigherSpeculative = parseMacVmStat(
    armSample.replace("Pages speculative:                              4096.", "Pages speculative:                             65536."),
  );
  assert.ok(armHigherSpeculative);
  assert.equal(armHigherSpeculative.pagesSpeculative, 65536);
  assert.equal(armHigherSpeculative.headroomPages, 258048);
  assert.equal(armHigherSpeculative.mHeadroomGb, 3.9375);

  const intelSample = `Mach Virtual Memory Statistics: (page size of 4096 bytes)
Pages free:                                   262144.
Pages speculative:                                 0.
Pages purgeable:                                   0.
File-backed pages:                            262144.
Swapouts:                                          7.
`;
  const intel = parseMacVmStat(intelSample);
  assert.ok(intel);
  assert.equal(intel.pageSize, 4096);
  // 524288 * 4096 B = 2 GiB exact
  assert.equal(intel.mHeadroomGb, 2);
  assert.equal(intel.swapouts, 7);

  assert.equal(parseMacVmStat("not vm_stat output"), null);
});

test("parseLinuxCgroup handles cgroup v2 quotas, ancestor memory.high, inactive_file, PSI, and non-v2/no-PSI fallbacks", async () => {
  const { parseLinuxCgroup } = await import(HARNESS_GATE_URL);

  const GiB = 1024 ** 3;
  const v2 = parseLinuxCgroup({
    hostNproc: 16,
    procMeminfo: `MemTotal:       33554432 kB\nMemAvailable:   25165824 kB\n`,
    procSelfCgroup: "0::/kubepods/burstable/pod123\n",
    cgroupControllers: "cpu io memory pids",
    cpusetEffective: "0-3,6,8-9", // 7 CPUs
    cpuMax: "200000 100000", // 2 CPUs
    memoryMax: String(8 * GiB),
    memoryHigh: String(7 * GiB),
    ancestorMemoryLimits: [{ memoryMax: "max", memoryHigh: String(10 * GiB) }],
    memoryCurrent: String(2 * GiB),
    memoryStat: "anon 1073741824\ninactive_file 1073741824\n", // 1 GiB discardable -> net used 1 GiB
    memoryPressure: "some avg10=12.50 avg60=5.00 avg300=2.00 total=100\nfull avg10=1.25 avg60=0.50 avg300=0.10 total=20\n",
    cpuPressure: "some avg10=18.25 avg60=10.00 avg300=5.00 total=50\n",
  });
  assert.equal(v2.cgroupVersion, "v2");
  assert.equal(v2.cgroupPath, "/kubepods/burstable/pod123");
  assert.equal(v2.cEff, 2);
  assert.equal(v2.mEffGb, 7);
  // 7 GiB limit - (2 GiB - 1 GiB inactive_file) = 6 GiB headroom (< 24 GiB host MemAvailable)
  assert.equal(v2.mHeadroomGb, 6);
  assert.equal(v2.psiMemSome, 12.5);
  assert.equal(v2.psiMemFull, 1.25);
  assert.equal(v2.psiCpuSome, 18.25);

  // Absent cgroup v2 & absent PSI: non-root cgroup v1 container hides unknown container headroom (null),
  // while root cgroup v1 host falls back to host MemAvailable, and PSI reports "unavailable"
  const fallback = parseLinuxCgroup({
    hostNproc: 4,
    procMeminfo: `MemTotal:        8388608 kB\nMemAvailable:    6291456 kB\n`,
    procSelfCgroup: "1:memory:/docker/abc\n",
    cgroupControllers: null,
    memoryPressure: null,
    cpuPressure: null,
  });
  assert.equal(fallback.cgroupVersion, "fallback");
  assert.equal(fallback.cEff, 4);
  assert.equal(fallback.mEffGb, 8);
  assert.equal(fallback.mHeadroomGb, null);
  assert.equal(fallback.psiMemSome, "unavailable");
  assert.equal(fallback.psiMemFull, "unavailable");
  assert.equal(fallback.psiCpuSome, "unavailable");

  const rootFallback = parseLinuxCgroup({
    hostNproc: 4,
    procMeminfo: `MemTotal:        8388608 kB\nMemAvailable:    6291456 kB\n`,
    procSelfCgroup: "1:memory:/\n",
    cgroupControllers: null,
    memoryPressure: null,
    cpuPressure: null,
  });
  assert.equal(rootFallback.mHeadroomGb, 6);
});

test("computeWorkers implements REF-11 2c/7GiB ts-build W=2, 7 profiles, hysteresis, anti-starvation, and hard refusals (CAP-15v2)", async () => {
  const { computeWorkers } = await import(HARNESS_GATE_URL);

  // 1. REF-11 critical proof: 2c / 7 GiB CI runner with ts-build MUST return W=2, NOT W=1!
  const ci2c = computeWorkers(
    {
      platform: "linux",
      cEff: 2,
      mEffGb: 7,
      mHeadroomGb: 6.0,
      cIdle: 1.8,
      freeDiskGb: 25,
      psiMemSome: "unavailable",
      psiMemFull: "unavailable",
      psiCpuSome: "unavailable",
      swapoutsDelta: 0,
    },
    { profile: "ts-build", otherSlots: 0, minDiskGb: 5 },
  );
  assert.equal(ci2c.admitted, true);
  assert.equal(ci2c.exitCode, 0);
  assert.equal(ci2c.workers, 2);
  assert.equal(ci2c.cReserve, 0);
  assert.equal(ci2c.mReserveGb, 1.5);
  assert.equal(ci2c.forcedSerial, false);

  // 2. Proportional idle gate: cIdle < 0.35 * cEff forces W=1
  const ci2cBusy = computeWorkers(
    {
      platform: "linux",
      cEff: 2,
      mEffGb: 7,
      mHeadroomGb: 6.0,
      cIdle: 0.6, // < 0.70
      freeDiskGb: 25,
      psiMemSome: "unavailable",
      psiMemFull: "unavailable",
      psiCpuSome: "unavailable",
      swapoutsDelta: 0,
    },
    { profile: "ts-build", otherSlots: 0, minDiskGb: 5 },
  );
  assert.equal(ci2cBusy.admitted, true);
  assert.equal(ci2cBusy.workers, 1);
  assert.equal(ci2cBusy.forcedSerial, true);

  // 3. All 7 profiles on 14c / 36 GiB macOS host
  const macHost = {
    platform: "darwin",
    cEff: 14,
    mEffGb: 36,
    mHeadroomGb: 24,
    cIdle: 11,
    pressureLevel: 1,
    swapoutsDelta: 0,
    freeDiskGb: 100,
  };
  assert.equal(computeWorkers(macHost, { profile: "unit" }).workers, 9);
  assert.equal(computeWorkers(macHost, { profile: "ts-build" }).workers, 4);
  assert.equal(computeWorkers(macHost, { profile: "browser-unit" }).workers, 6);
  assert.equal(computeWorkers(macHost, { profile: "e2e-browser" }).workers, 7);
  // pg-integration: min(4, floor(0.7 * 100 / 25)) = min(4, 2) = 2
  assert.equal(
    computeWorkers(macHost, { profile: "pg-integration", maxConnections: 100, poolMax: 25 }).workers,
    2,
  );
  assert.equal(computeWorkers(macHost, { profile: "rust-nextest" }).workers, 11);
  // ios-sim: mReserve = 4.32 + 4.0 = 8.32, mAvail = 15.68, floor(15.68 / 7.0) = 2 (cap 3)
  assert.equal(computeWorkers(macHost, { profile: "ios-sim" }).workers, 2);

  // 4. Co-tenant slots reduce cAvail
  const cotenant = computeWorkers(macHost, { profile: "rust-nextest", otherSlots: 3 });
  // cReserve = 2, cCotenant = 3 * 2 = 6 -> cBudget = 14 - 8 = 6
  assert.equal(cotenant.workers, 6);

  // 5. Anti-starvation + soft pressure: darwin warn (2) admits at W=1, never refuses when otherSlots=0
  const macWarn = computeWorkers(
    { ...macHost, pressureLevel: 2 },
    { profile: "e2e-browser", otherSlots: 0 },
  );
  assert.equal(macWarn.admitted, true);
  assert.equal(macWarn.exitCode, 0);
  assert.equal(macWarn.workers, 1);
  assert.equal(macWarn.forcedSerial, true);

  // 6. Hard refusals (exit 75): disk below floor, headroom < ramW + 0.5, critical pressure
  const lowDisk = computeWorkers({ ...macHost, freeDiskGb: 3.2 }, { profile: "unit", minDiskGb: 5 });
  assert.equal(lowDisk.admitted, false);
  assert.equal(lowDisk.exitCode, 75);
  assert.equal(lowDisk.refusalReason, "disk_below_floor");

  const lowRam = computeWorkers({ ...macHost, mHeadroomGb: 2.2 }, { profile: "ts-build" });
  assert.equal(lowRam.admitted, false);
  assert.equal(lowRam.exitCode, 75);
  assert.equal(lowRam.refusalReason, "memory_headroom_critical");

  const macCrit = computeWorkers({ ...macHost, pressureLevel: 4 }, { profile: "unit" });
  assert.equal(macCrit.admitted, false);
  assert.equal(macCrit.exitCode, 75);
  assert.equal(macCrit.refusalReason, "critical_memory_pressure");

  const linuxCrit = computeWorkers(
    {
      platform: "linux",
      cEff: 8,
      mEffGb: 16,
      mHeadroomGb: 10,
      cIdle: 6,
      freeDiskGb: 50,
      psiMemSome: 40,
      psiMemFull: 12,
      psiCpuSome: 10,
      swapoutsDelta: 0,
    },
    { profile: "unit" },
  );
  assert.equal(linuxCrit.admitted, false);
  assert.equal(linuxCrit.exitCode, 75);
  assert.equal(linuxCrit.refusalReason, "critical_memory_pressure");

  // 7. Linux soft PSI thresholds & swapouts & degraded probe fail-safe
  const linuxSoftBase = {
    platform: "linux",
    cEff: 8,
    mEffGb: 16,
    mHeadroomGb: 10,
    cIdle: 6,
    freeDiskGb: 50,
    psiMemSome: 5,
    psiMemFull: 0.5,
    psiCpuSome: 10,
    swapoutsDelta: 0,
  };
  assert.equal(computeWorkers(linuxSoftBase, { profile: "e2e-browser" }).workers, 4);
  assert.equal(
    computeWorkers({ ...linuxSoftBase, psiMemSome: 15 }, { profile: "e2e-browser" }).workers,
    1,
  );
  assert.equal(
    computeWorkers({ ...linuxSoftBase, psiMemFull: 2 }, { profile: "e2e-browser" }).workers,
    1,
  );
  assert.equal(
    computeWorkers({ ...linuxSoftBase, psiCpuSome: 30 }, { profile: "e2e-browser" }).workers,
    1,
  );
  assert.equal(
    computeWorkers({ ...linuxSoftBase, swapoutsDelta: 3 }, { profile: "e2e-browser" }).workers,
    1,
  );
  assert.equal(
    computeWorkers({ ...linuxSoftBase, degraded: true }, { profile: "e2e-browser" }).workers,
    1,
  );
  assert.equal(
    computeWorkers({ ...linuxSoftBase, degraded: true }, { profile: "unit" }).workers,
    2,
  );
});

test("harness-gate --probe and --workers-for CLI work end-to-end with fast default --sample-sec 0", () => {
  const probeRes = runNodeScript(HARNESS_GATE, ["--probe", "--format", "json"]);
  assert.equal(probeRes.status, 0, probeRes.stderr);
  const probe = parseJsonStdout(probeRes);
  assert.equal(probe.ok, true);
  assert.ok(probe.cEff >= 1);
  assert.ok(probe.mEffGb > 0);
  assert.ok(probe.freeDiskGb >= 0);
  assert.equal(probe.sampledSec, 0);

  const workersRes = runNodeScript(HARNESS_GATE, ["--workers-for", "unit", "--min-disk-gb", "0", "--format", "json"]);
  assert.equal(workersRes.status, 0, workersRes.stderr);
  const wData = parseJsonStdout(workersRes);
  assert.equal(wData.admitted, true);
  assert.ok(wData.workers >= 1);
  assert.equal(wData.profile, "unit");

  const refusedRes = runNodeScript(HARNESS_GATE, [
    "--workers-for",
    "unit",
    "--min-disk-gb",
    "999999999",
    "--format",
    "json",
  ]);
  assert.equal(refusedRes.status, 75);
  assert.equal(parseJsonStdout(refusedRes).refusalReason, "disk_below_floor");

  assert.equal(runNodeScript(HARNESS_GATE, ["--workers-for", "unknown-profile"]).status, 2);
  assert.equal(runNodeScript(HARNESS_GATE, ["--probe", "--sample-sec", "5"]).status, 2);
  assert.equal(runNodeScript(HARNESS_GATE, ["--workers-for", "unit", "--other-slots", "-1"]).status, 2);
});

test("evaluatePreflight validates disk, critical pressure, FD soft limit warning, narrowing env vars, bins, dirty tree, and hooks (CAP-40)", async () => {
  const { evaluatePreflight } = await import(HARNESS_GATE_URL);

  const healthyProbe = {
    platform: "darwin",
    cEff: 8,
    mEffGb: 16,
    mHeadroomGb: 10,
    pressureLevel: 1,
    freeDiskGb: 40,
    fdLimit: { soft: 65536, hard: "unlimited", lowWarning: false },
  };

  // Healthy -> exit 0, zero warnings
  const ok = evaluatePreflight({ probe: healthyProbe, minDiskGb: 5, env: {} });
  assert.equal(ok.ok, true);
  assert.equal(ok.exitCode, 0);
  assert.deepEqual(ok.warnings, []);
  assert.deepEqual(ok.failures, []);

  // Low FD soft limit (< 8192) -> warns but still passes (exit 0)
  const lowFd = evaluatePreflight({
    probe: { ...healthyProbe, fdLimit: { soft: 256, hard: 65536, lowWarning: true } },
    minDiskGb: 5,
    env: {},
  });
  assert.equal(lowFd.ok, true);
  assert.equal(lowFd.exitCode, 0);
  assert.ok(lowFd.warnings.some((w) => w.includes("fd") || w.includes("8192")));

  // Narrowing env vars -> fail exit 75 with exact var names
  const narrowed = evaluatePreflight({
    probe: healthyProbe,
    minDiskGb: 5,
    env: {
      PYTEST_ADDOPTS: "-k only_one",
      VITEST_TEST_NAME_PATTERN: "billing",
      PLAYWRIGHT_GREP: "",
      NEXTEST_FILTER: "test(a)",
      JEST_TEST_NAME_PATTERN: "foo",
      UNRELATED_VAR: "ok",
    },
  });
  assert.equal(narrowed.ok, false);
  assert.equal(narrowed.exitCode, 75);
  assert.deepEqual(narrowed.narrowingEnvVars, [
    "JEST_TEST_NAME_PATTERN",
    "NEXTEST_FILTER",
    "PYTEST_ADDOPTS",
    "VITEST_TEST_NAME_PATTERN",
  ]);

  // Critical pressure -> exit 75
  const crit = evaluatePreflight({
    probe: { ...healthyProbe, pressureLevel: 4 },
    minDiskGb: 5,
    env: {},
  });
  assert.equal(crit.ok, false);
  assert.equal(crit.exitCode, 75);

  // Tampered hooks -> exit 11 (takes precedence)
  const hooksBad = evaluatePreflight({
    probe: healthyProbe,
    minDiskGb: 5,
    env: {},
    hooksCheck: { ok: false, reason: "core.hooksPath is redirected to \"/dev/null\"" },
  });
  assert.equal(hooksBad.ok, false);
  assert.equal(hooksBad.exitCode, 11);
});

test("harness-gate --preflight CLI checks narrowing env vars, --require-bins, --check-clean, and --check-hooks end-to-end", () => {
  withTempDir("hg-preflight-", (dir) => {
    initGitRepo(dir);
    writeFileSync(join(dir, "README.md"), "# Test\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const cleanEnv = { ...process.env };
    for (const k of [
      "PYTEST_ADDOPTS",
      "VITEST_TEST_NAME_PATTERN",
      "PLAYWRIGHT_GREP",
      "NEXTEST_FILTER",
      "JEST_TEST_NAME_PATTERN",
    ]) {
      delete cleanEnv[k];
    }

    // 1. Clean repo + present bin -> exit 0
    const passRes = runNodeScript(
      HARNESS_GATE,
      [
        "--preflight",
        "--repo",
        dir,
        "--min-disk-gb",
        "0",
        "--require-bins",
        "node,git",
        "--check-clean",
        "--check-hooks",
        "--format",
        "json",
      ],
      { env: cleanEnv },
    );
    assert.equal(passRes.status, 0, passRes.stdout + passRes.stderr);
    assert.equal(parseJsonStdout(passRes).ok, true);

    // 2. Narrowing env var -> exit 75
    const envRes = runNodeScript(
      HARNESS_GATE,
      ["--preflight", "--repo", dir, "--min-disk-gb", "0", "--format", "json"],
      { env: { ...cleanEnv, PLAYWRIGHT_GREP: "@smoke" } },
    );
    assert.equal(envRes.status, 75);
    assert.deepEqual(parseJsonStdout(envRes).narrowingEnvVars, ["PLAYWRIGHT_GREP"]);

    // 3. Missing required binary -> exit 75
    const binRes = runNodeScript(
      HARNESS_GATE,
      [
        "--preflight",
        "--repo",
        dir,
        "--min-disk-gb",
        "0",
        "--require-bins",
        "node,__nonexistent_gate_bin_xyz__",
        "--format",
        "json",
      ],
      { env: cleanEnv },
    );
    assert.equal(binRes.status, 75);
    assert.deepEqual(parseJsonStdout(binRes).missingBins, ["__nonexistent_gate_bin_xyz__"]);

    // 4. Dirty tree with --check-clean -> exit 75
    writeFileSync(join(dir, "dirty.txt"), "uncommitted\n", "utf8");
    const dirtyRes = runNodeScript(
      HARNESS_GATE,
      ["--preflight", "--repo", dir, "--min-disk-gb", "0", "--check-clean", "--format", "json"],
      { env: cleanEnv },
    );
    assert.equal(dirtyRes.status, 75);
    assert.ok(parseJsonStdout(dirtyRes).dirtyPaths.includes("dirty.txt"));

    // 5. Tampered hooks with --check-hooks -> exit 11
    git(dir, "config", "core.hooksPath", "/dev/null");
    const hooksRes = runNodeScript(
      HARNESS_GATE,
      ["--preflight", "--repo", dir, "--min-disk-gb", "0", "--check-hooks", "--format", "json"],
      { env: cleanEnv },
    );
    assert.equal(hooksRes.status, 11);
  });
});

test("buildStage1Plan generates safe failed-first commands for all 7 runners (REF-13)", async () => {
  const { buildStage1Plan } = await import(HARNESS_GATE_URL);

  // 1a. Vitest >= 5.1 with cache -> native --last-failed --bail=1
  const vitestNative = buildStage1Plan({
    failedTests: [{ runner: "vitest", file: "src/vat.test.ts", testId: "src/vat.test.ts::rounds (half-up)" }],
    vitestVersion: "5.1.2",
    vitestCachePresent: true,
  });
  assert.equal(vitestNative.hasFailedTests, true);
  assert.deepEqual(vitestNative.plans[0].commands, [["vitest", "run", "--last-failed", "--bail=1"]]);

  // 1b. Vitest < 5.1 -> exact file + escaped -t regex + --bail=1
  const vitestOld = buildStage1Plan({
    failedTests: [{ runner: "vitest", file: "src/vat.test.ts", testId: "src/vat.test.ts::rounds (USD) +$1.00" }],
    vitestVersion: "5.0.4",
    vitestCachePresent: true,
  });
  assert.deepEqual(vitestOld.plans[0].commands, [
    ["vitest", "run", "src/vat.test.ts", "-t", "rounds \\(USD\\) \\+\\$1\\.00", "--bail=1"],
  ]);

  // 2a. Playwright with verified non-empty last-failed file -> --last-failed
  withTempDir("hg-pw-lf-", (dir) => {
    const nonEmptyLf = join(dir, "last-run.json");
    writeFileSync(nonEmptyLf, JSON.stringify({ status: "failed", failedTests: ["abc123"] }), "utf8");
    const emptyLf = join(dir, "empty-run.json");
    writeFileSync(emptyLf, JSON.stringify({ status: "passed", failedTests: [] }), "utf8");

    const pwNative = buildStage1Plan({
      failedTests: [{ runner: "playwright", file: "e2e/pay.spec.ts", testId: "e2e/pay.spec.ts::pays [USD]" }],
      playwrightLastFailedFile: nonEmptyLf,
    });
    assert.ok(pwNative.plans[0].commands[0].includes("--last-failed"));
    assert.ok(pwNative.plans[0].commands[0].includes(nonEmptyLf));

    // 2b. Playwright with empty last-failed file -> NEVER --last-failed, exact --grep -x
    const pwFallback = buildStage1Plan({
      failedTests: [{ runner: "playwright", file: "e2e/pay.spec.ts", testId: "e2e/pay.spec.ts::pays [USD]" }],
      playwrightLastFailedFile: emptyLf,
    });
    assert.ok(!pwFallback.plans[0].commands[0].includes("--last-failed"));
    assert.deepEqual(pwFallback.plans[0].commands, [
      ["playwright", "test", "e2e/pay.spec.ts", "--grep", "pays \\[USD\\]", "-x"],
    ]);
  });

  // 3. Jest -> always exact files + -t + --bail=1 (NEVER --onlyFailures)
  const jestPlan = buildStage1Plan({
    failedTests: [{ runner: "jest", file: "src/bill.spec.js", testId: "src/bill.spec.js::charges tax (20%)" }],
  });
  assert.ok(!jestPlan.plans[0].commands[0].includes("--onlyFailures"));
  assert.deepEqual(jestPlan.plans[0].commands, [
    ["jest", "src/bill.spec.js", "-t", "charges tax \\(20%\\)", "--bail=1"],
  ]);

  // 4. nextest -> JUnit -E 'binary_id(=...) & test(=...)' --fail-fast, batched under ARG_MAX, NEVER -R latest
  const nextestPlan = buildStage1Plan({
    failedTests: [
      { runner: "nextest", binaryId: "billing_bin", name: "tests::rounds_a", testId: "billing_bin::tests::rounds_a" },
      { runner: "nextest", binaryId: "billing_bin", name: "tests::rounds_b", testId: "billing_bin::tests::rounds_b" },
      { runner: "nextest", binaryId: "auth_bin", name: "tests::exp_c", testId: "auth_bin::tests::exp_c" },
    ],
    maxArgBytes: 110,
  });
  assert.ok(nextestPlan.plans[0].commands.length >= 2, "Expected batching across multiple commands under maxArgBytes");
  for (const argv of nextestPlan.plans[0].commands) {
    assert.ok(!argv.includes("-R"));
    assert.equal(argv[0], "cargo");
    assert.equal(argv[1], "nextest");
    assert.ok(argv.includes("-E"));
    assert.ok(argv.includes("--fail-fast"));
    const expr = argv[argv.indexOf("-E") + 1];
    assert.match(expr, /binary_id\(=/);
    assert.match(expr, /test\(=/);
  }

  // 5. pytest -> exact nodeIds -x OR --lf --lfnf=none -x
  const pytestExact = buildStage1Plan({
    failedTests: [
      { runner: "pytest", testId: "tests/test_vat.py::test_round" },
      { runner: "pytest", testId: "tests/test_vat.py::test_zero" },
    ],
  });
  assert.deepEqual(pytestExact.plans[0].commands, [
    ["pytest", "tests/test_vat.py::test_round", "tests/test_vat.py::test_zero", "-x"],
  ]);
  const pytestCache = buildStage1Plan({
    failedTests: [{ runner: "pytest", testId: "" }],
    pytestCachePresent: true,
  });
  assert.deepEqual(pytestCache.plans[0].commands, [["pytest", "--lf", "--lfnf=none", "-x"]]);

  // 6. Go -> NEVER ^(TestA/sub|TestB)$! Group slash-free top-level with |, emit per-subtest ^TestA$/^sub$
  const goPlan = buildStage1Plan({
    failedTests: [
      { runner: "go", packageName: "./pkg/vat", name: "TestTopA", testId: "./pkg/vat::TestTopA" },
      { runner: "go", packageName: "./pkg/vat", name: "TestTopB", testId: "./pkg/vat::TestTopB" },
      { runner: "go", packageName: "./pkg/vat", name: "TestVat/half_up", testId: "./pkg/vat::TestVat/half_up" },
      { runner: "go", packageName: "./pkg/vat", name: "TestVat/sub/nested+1", testId: "./pkg/vat::TestVat/sub/nested+1" },
    ],
  });
  // Go Stage 1 commands include -json for structured execution parsing
  assert.deepEqual(goPlan.plans[0].commands, [
    ["go", "test", "-json", "-count=1", "-failfast", "./pkg/vat", "-run", "^(TestTopA|TestTopB)$"],
    ["go", "test", "-json", "-count=1", "-failfast", "./pkg/vat", "-run", "^TestVat$/^half_up$"],
    ["go", "test", "-json", "-count=1", "-failfast", "./pkg/vat", "-run", "^TestVat$/^sub$/^nested\\+1$"],
  ]);

  // 7. xcodebuild -> Target/Class/Method, suite fallback on parameterized @Test args/parens, minExpectedTests
  const xcodePlan = buildStage1Plan({
    failedTests: [
      { runner: "xcodebuild", testId: "AppTests/BillingTests/testRoundsHalfUp" },
      { runner: "xcodebuild", testId: "AppTests/PricingSuite/appliesDiscount(rate: 0.2)" },
      { runner: "xcodebuild", testId: "AppTests/CurrencySuite/formatsEuro()" },
    ],
  });
  assert.equal(xcodePlan.plans[0].minExpectedTests, 3);
  assert.deepEqual(xcodePlan.plans[0].commands, [
    [
      "xcodebuild",
      "test-without-building",
      "-only-testing:AppTests/BillingTests/testRoundsHalfUp",
      "-only-testing:AppTests/PricingSuite",
      "-only-testing:AppTests/CurrencySuite",
    ],
  ]);
});

test("buildStage1Plan and JUnit round-trip fix nextest comma escape, xcodebuild ::/empty testId, pytest/jest classname without file, Playwright passed cache, pytestCachePresent, and --runner validation (HIGH #4, LOW #13)", async () => {
  const { buildStage1Plan } = await import(HARNESS_GATE_URL);

  // 4(a) nextest escapes commas alongside backslashes and closing parens
  const nextestComma = buildStage1Plan({
    failedTests: [
      { runner: "nextest", binaryId: "dummy", name: "case(1, 2)", testId: "dummy::case(1, 2)" },
      { runner: "nextest", binaryId: "a\\b", name: "x(3, 4)", testId: "a\\b::x(3, 4)" },
    ],
  });
  assert.deepEqual(nextestComma.plans[0].commands, [
    [
      "cargo",
      "nextest",
      "run",
      "-E",
      "(binary_id(=dummy) & test(=case(1\\, 2\\))) | (binary_id(=a\\\\b) & test(=x(3\\, 4\\)))",
      "--fail-fast",
    ],
  ]);

  // 4(b) xcodebuild splits :: and . separators cleanly for parameterized Swift @Test and rejects empty testId
  const xcodeColon = buildStage1Plan({
    failedTests: [
      { runner: "xcodebuild", testId: "AppTests/MathSuite::testAdd(x: 1)" },
      { runner: "xcodebuild", testId: "AppTests.BillingSuite::testPlain" },
    ],
  });
  assert.equal(xcodeColon.plans[0].mode, "suite-fallback");
  assert.deepEqual(xcodeColon.plans[0].commands, [
    [
      "xcodebuild",
      "test-without-building",
      "-only-testing:AppTests/MathSuite",
      "-only-testing:AppTests/BillingSuite/testPlain",
    ],
  ]);

  const xcodeEmpty = buildStage1Plan({
    failedTests: [{ runner: "xcodebuild", testId: "" }, { runner: "xcodebuild", testId: "   " }],
  });
  assert.equal(xcodeEmpty.hasFailedTests, false);
  assert.deepEqual(xcodeEmpty.plans[0].commands, []);

  // 4(c) pytest dotted classname without .py file uses -k instead of invalid dotted nodeid; jest omits bare suite classname as file filter
  const pytestDotted = buildStage1Plan({
    failedTests: [
      { runner: "pytest", testId: "tests.test_auth::test_login", classname: "tests.test_auth", name: "test_login" },
      {
        runner: "pytest",
        testId: "tests.test_auth.TestLogin::test_expired",
        classname: "tests.test_auth.TestLogin",
        name: "test_expired",
      },
    ],
  });
  assert.deepEqual(pytestDotted.plans[0].commands, [
    ["pytest", "-k", "test_login or test_expired", "-x"],
  ]);

  const jestBareSuite = buildStage1Plan({
    failedTests: [
      { runner: "jest", testId: "MathSuite::adds numbers", classname: "MathSuite", file: "MathSuite", name: "adds numbers" },
    ],
  });
  assert.deepEqual(jestBareSuite.plans[0].commands, [
    ["jest", "-t", "adds numbers", "--bail=1"],
  ]);

  // 4(d) Playwright { "status": "passed" } without failedTests MUST NOT trigger --last-failed
  withTempDir("hg-pw-passed-", (dir) => {
    const passedOnlyLf = join(dir, "last-run-passed.json");
    writeFileSync(passedOnlyLf, JSON.stringify({ status: "passed" }), "utf8");
    const pwPlan = buildStage1Plan({
      failedTests: [{ runner: "playwright", file: "e2e/pay.spec.ts", testId: "e2e/pay.spec.ts::pays" }],
      playwrightLastFailedFile: passedOnlyLf,
    });
    assert.ok(!pwPlan.plans[0].commands[0].includes("--last-failed"));
    assert.deepEqual(pwPlan.plans[0].commands, [
      ["playwright", "test", "e2e/pay.spec.ts", "--grep", "pays", "-x"],
    ]);

    // End-to-end JUnit -> exec -> --resume-plan round-trip for pytest & jest without file attr
    // (JUnit XML is emitted during wrapped command execution because stale pre-existing JUnit files are rejected.)
    const stateFile = join(dir, ".gate-state.json");
    const pytestJunit = join(dir, "pytest.xml");
    const pyFailScript = join(dir, "py-fail.mjs");
    writeFileSync(
      pyFailScript,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pytestJunit)}, '<testsuite><testcase classname="tests.test_auth" name="test_login"><failure message="bad">err</failure></testcase></testsuite>', "utf8");
process.exit(1);
`,
      "utf8",
    );
    const pyExec = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--state-file",
      stateFile,
      "--step-id",
      "py",
      "--runner",
      "pytest",
      "--junit-file",
      pytestJunit,
      "--parser",
      "none",
      "--min-tests",
      "0",
      "--cmd",
      `"${process.execPath}" "${pyFailScript}"`,
      "--format",
      "json",
    ]);
    assert.equal(pyExec.status, 1);
    const pyResume = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--resume-plan", "--repo", dir, "--state-file", stateFile, "--format", "json"]),
    );
    assert.deepEqual(pyResume.stage1Plan.plans[0].commands, [["pytest", "-k", "test_login", "-x"]]);

    const jestJunit = join(dir, "jest.xml");
    const jestState = join(dir, ".gate-state-jest.json");
    const jestFailScript = join(dir, "jest-fail.mjs");
    writeFileSync(
      jestFailScript,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(jestJunit)}, '<testsuite><testcase classname="MathSuite" name="adds numbers"><failure message="bad">err</failure></testcase></testsuite>', "utf8");
process.exit(1);
`,
      "utf8",
    );
    const jestExec = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--state-file",
      jestState,
      "--step-id",
      "jest",
      "--runner",
      "jest",
      "--junit-file",
      jestJunit,
      "--parser",
      "none",
      "--min-tests",
      "0",
      "--cmd",
      `"${process.execPath}" "${jestFailScript}"`,
      "--format",
      "json",
    ]);
    assert.equal(jestExec.status, 1);
    const jestResume = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--resume-plan", "--repo", dir, "--state-file", jestState, "--format", "json"]),
    );
    assert.deepEqual(jestResume.stage1Plan.plans[0].commands, [["jest", "-t", "adds numbers", "--bail=1"]]);
  });

  // LOW #13: pytestCachePresent controls cache fallback (no dead branch) & --runner rejects invalid names with exit 2
  const pytestNoCache = buildStage1Plan({
    failedTests: [{ runner: "pytest", testId: "" }],
    pytestCachePresent: false,
  });
  assert.equal(pytestNoCache.hasFailedTests, false);
  assert.deepEqual(pytestNoCache.plans[0].commands, []);

  const pytestEmptyWithCache = buildStage1Plan({
    failedTests: [],
    runner: "pytest",
    pytestCachePresent: true,
  });
  assert.equal(pytestEmptyWithCache.hasFailedTests, true);
  assert.deepEqual(pytestEmptyWithCache.plans[0].commands, [["pytest", "--lf", "--lfnf=none", "-x"]]);

  assert.equal(runNodeScript(HARNESS_GATE, ["--resume-plan", "--runner", "bogus"]).status, 2);
  assert.equal(runNodeScript(HARNESS_GATE, ["--cmd", "echo ok", "--runner", "bogus"]).status, 2);
  assert.equal(runNodeScript(HARNESS_GATE, ["--resume-plan", "--runner", "auto"]).status, 0);
});

test("computeWorkingTreeDigest hashes working-tree bytes + global invalidation files + fail-open, and canReuseStep enforces all 6 invariants (REF-14)", async () => {
  const { computeWorkingTreeDigest, canReuseStep } = await import(HARNESS_GATE_URL);

  withTempDir("hg-digest-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "other"), { recursive: true });
    writeFileSync(join(dir, "package.json"), `{"name":"app","version":"1.0.0"}\n`, "utf8");
    writeFileSync(join(dir, ".gitignore"), `.env.test.local\n`, "utf8");
    writeFileSync(join(dir, "src/auth.mjs"), `export const ok = true;\n`, "utf8");
    writeFileSync(join(dir, "other/unrelated.mjs"), `export const u = 1;\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "base");

    const baseOpts = {
      repoDir: dir,
      stepId: "unit:auth",
      argv: ["vitest", "run", "src/auth.test.mjs"],
      hostFingerprint: "darwin-arm64|node22",
      inputPaths: ["src/auth.mjs"],
      declaredEnv: { NODE_ENV: "development" },
    };

    const d1 = computeWorkingTreeDigest(baseOpts);
    assert.equal(d1.failOpen, false);

    // Unrelated non-global file edit does NOT change scoped digest
    writeFileSync(join(dir, "other/unrelated.mjs"), `export const u = 2;\n`, "utf8");
    assert.equal(computeWorkingTreeDigest(baseOpts).digest, d1.digest);

    // Uncommitted edit to scoped input file changes digest (working-tree bytes, NOT blob_oid!)
    writeFileSync(join(dir, "src/auth.mjs"), `export const ok = false;\n`, "utf8");
    const d2 = computeWorkingTreeDigest(baseOpts);
    assert.notEqual(d2.digest, d1.digest);

    // Gitignored .env.test.local edit changes digest via global invalidation files
    writeFileSync(join(dir, ".env.test.local"), `API_URL=http://127.0.0.1:4000\n`, "utf8");
    const d3 = computeWorkingTreeDigest(baseOpts);
    assert.notEqual(d3.digest, d2.digest);

    // Global config edit (package.json) changes digest
    writeFileSync(join(dir, "package.json"), `{"name":"app","version":"1.0.1"}\n`, "utf8");
    const d4 = computeWorkingTreeDigest(baseOpts);
    assert.notEqual(d4.digest, d3.digest);

    // Empty or unmapped inputPaths fails open to entire working tree (so unrelated.mjs changes digest)
    const fo1 = computeWorkingTreeDigest({ ...baseOpts, inputPaths: [] });
    assert.equal(fo1.failOpen, true);
    writeFileSync(join(dir, "other/unrelated.mjs"), `export const u = 3;\n`, "utf8");
    const fo2 = computeWorkingTreeDigest({ ...baseOpts, inputPaths: [] });
    assert.notEqual(fo2.digest, fo1.digest);

    const foMissing = computeWorkingTreeDigest({ ...baseOpts, inputPaths: ["src/does-not-exist.mjs"] });
    assert.equal(foMissing.failOpen, true);
  });

  // canReuseStep: true IFF all invariants hold (incl. structured parser + executedTests >= minTests)
  const nowMs = Date.parse("2026-12-07T18:00:00Z");
  const validRecord = {
    inputDigest: "abc123",
    status: "pass",
    exitCode: 0,
    retried: false,
    stochastic: false,
    requestedParser: "auto",
    parser: "node",
    minTests: 1,
    executedTests: 1,
    cachedAt: "2026-12-07T17:00:00Z",
    ttlSeconds: 86400,
    hostFingerprint: "darwin-arm64|node22",
  };
  const checkOpts = { inputDigest: "abc123", hostFingerprint: "darwin-arm64|node22", nowMs };

  assert.equal(canReuseStep(validRecord, checkOpts), true);
  assert.equal(canReuseStep({ ...validRecord, status: "fail" }, checkOpts), false);
  assert.equal(canReuseStep({ ...validRecord, exitCode: 1 }, checkOpts), false);
  assert.equal(canReuseStep({ ...validRecord, inputDigest: "different" }, checkOpts), false);
  assert.equal(canReuseStep({ ...validRecord, retried: true }, checkOpts), false);
  assert.equal(canReuseStep({ ...validRecord, stochastic: true }, checkOpts), false);
  assert.equal(canReuseStep({ ...validRecord, hostFingerprint: "linux-x64|node22" }, checkOpts), false);
  assert.equal(
    canReuseStep({ ...validRecord, cachedAt: "2026-12-05T00:00:00Z", ttlSeconds: 3600 }, checkOpts),
    false,
  );
});

test("harness-gate CLI persists .gate-state.json atomically with JUnit failures, generates --resume-plan, and supports Stage 2 reuse", () => {
  withTempDir("hg-resume-e2e-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    const srcFile = join(dir, "src/calc.mjs");
    writeFileSync(srcFile, `export const add = (a, b) => a + b;\n`, "utf8");
    const okTest = join(dir, "ok.test.mjs");
    writeFileSync(okTest, `import test from "node:test";\ntest("ok", () => {});\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const stateFile = join(dir, ".gate-state.json");
    const junitFile = join(dir, "report.junit.xml");
    const failScript = join(dir, "fail-with-junit.mjs");
    writeFileSync(
      failScript,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(junitFile)}, \`<?xml version="1.0" encoding="UTF-8"?>
<testsuites tests="2" failures="1">
  <testsuite name="suite">
    <testcase classname="src/calc.test.ts" name="adds integers" time="0.01" />
    <testcase classname="src/calc.test.ts" name="rounds half-up" time="0.02">
      <failure message="expected 2 got 1">AssertionError</failure>
    </testcase>
  </testsuite>
</testsuites>\`, "utf8");
console.log("# tests 2");
console.log("# pass 1");
console.log("# fail 1");
process.exit(1);
`,
      "utf8",
    );

    // 1. Failing execution records failedTests from JUnit into .gate-state.json
    const failRun = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--state-file",
      stateFile,
      "--step-id",
      "unit:calc",
      "--step-inputs",
      "src/calc.mjs",
      "--runner",
      "vitest",
      "--junit-file",
      junitFile,
      "--cmd",
      `"${process.execPath}" "${failScript}"`,
      "--format",
      "json",
    ]);
    assert.equal(failRun.status, 1);
    assert.equal(existsSync(stateFile), true);
    const stateAfterFail = JSON.parse(readFileSync(stateFile, "utf8"));
    assert.equal(stateAfterFail.schemaVersion, 1);
    assert.equal(stateAfterFail.failedTests.length, 1);
    assert.equal(stateAfterFail.failedTests[0].testId, "src/calc.test.ts::rounds half-up");
    assert.equal(stateAfterFail.steps["unit:calc"].status, "fail");

    // 2. --resume-plan reads .gate-state.json and emits Stage 1 command
    const resumePlanRes = runNodeScript(HARNESS_GATE, [
      "--resume-plan",
      "--repo",
      dir,
      "--state-file",
      stateFile,
      "--format",
      "json",
    ]);
    assert.equal(resumePlanRes.status, 0, resumePlanRes.stderr);
    const resumePlan = parseJsonStdout(resumePlanRes);
    assert.equal(resumePlan.stage1Plan.hasFailedTests, true);
    assert.equal(resumePlan.stage1Plan.plans[0].runner, "vitest");
    assert.deepEqual(resumePlan.stage1Plan.plans[0].commands, [
      ["vitest", "run", "src/calc.test.ts", "-t", "rounds half-up", "--bail=1"],
    ]);

    // 3. Passing run clears failedTests for stepId and writes reusable Stage 2 record
    const passCmd = `"${process.execPath}" --test "${okTest}"`;
    const passRun = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--state-file",
      stateFile,
      "--step-id",
      "unit:calc",
      "--step-inputs",
      "src/calc.mjs",
      "--cmd",
      passCmd,
      "--format",
      "json",
    ]);
    assert.equal(passRun.status, 0, passRun.stdout + passRun.stderr);
    const stateAfterPass = JSON.parse(readFileSync(stateFile, "utf8"));
    assert.equal(stateAfterPass.failedTests.length, 0);
    assert.equal(stateAfterPass.steps["unit:calc"].status, "pass");
    assert.equal(stateAfterPass.steps["unit:calc"].retried, false);

    // 4. --plan --resume --state-file --step-id sees Stage 2 reuse hit, then edit invalidates
    const planHit = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--plan",
        "--resume",
        "--repo",
        dir,
        "--state-file",
        stateFile,
        "--step-id",
        "unit:calc",
        "--step-inputs",
        "src/calc.mjs",
        "--cmd",
        passCmd,
        "--format",
        "json",
      ]),
    );
    assert.equal(planHit.stepReuse.reusable, true);

    writeFileSync(srcFile, `export const add = (a, b) => a + b + 1;\n`, "utf8");
    const planMiss = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--plan",
        "--resume",
        "--repo",
        dir,
        "--state-file",
        stateFile,
        "--step-id",
        "unit:calc",
        "--step-inputs",
        "src/calc.mjs",
        "--cmd",
        passCmd,
        "--format",
        "json",
      ]),
    );
    assert.equal(planMiss.stepReuse.reusable, false);

    // 5. Passing run with --retried records retried=true and MUST NOT be reusable (ADR 0064)
    const retriedRun = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--state-file",
      stateFile,
      "--step-id",
      "unit:calc",
      "--step-inputs",
      "src/calc.mjs",
      "--retried",
      "--cmd",
      passCmd,
      "--format",
      "json",
    ]);
    assert.equal(retriedRun.status, 0);
    const planRetried = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--plan",
        "--resume",
        "--repo",
        dir,
        "--state-file",
        stateFile,
        "--step-id",
        "unit:calc",
        "--step-inputs",
        "src/calc.mjs",
        "--cmd",
        passCmd,
        "--format",
        "json",
      ]),
    );
    assert.equal(planRetried.stepReuse.reusable, false);
  });
});

test("computeWorkingTreeDigest respects .gitignore/build dirs, hashes symlinked .env.local safely, and preserves exec -> --resume-plan reuse parity (HIGH #2)", async () => {
  const { computeWorkingTreeDigest } = await import(HARNESS_GATE_URL);

  // 1. Git repo: .gitignore directories skipped, symlinked .env.local hashed into globalFilesIncluded, dir symlink cycle safe
  withTempDir("hg-digest-gitignore-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "dist"), { recursive: true });
    mkdirSync(join(dir, "target", "debug"), { recursive: true });
    mkdirSync(join(dir, "docs", "ignored-wiki"), { recursive: true });
    mkdirSync(join(dir, "secrets"), { recursive: true });

    writeFileSync(
      join(dir, ".gitignore"),
      `dist/\ntarget/\ndocs/ignored-wiki/\n.env.local\n.gate-logs/\nsecrets/\n`,
      "utf8",
    );
    writeFileSync(join(dir, "package.json"), `{"name":"demo","version":"1.0.0"}\n`, "utf8");
    writeFileSync(join(dir, "src/index.mjs"), `export const v = 1;\n`, "utf8");
    writeFileSync(join(dir, "dist/bundle.js"), "A".repeat(1024), "utf8");
    writeFileSync(join(dir, "target/debug/app.bin"), "B".repeat(1024), "utf8");
    writeFileSync(join(dir, "docs/ignored-wiki/page.md"), "ignored wiki\n", "utf8");
    const envTarget = join(dir, "secrets/dev.env");
    writeFileSync(envTarget, "DB_URL=postgres://localhost/v1\n", "utf8");

    let symlinkCreated = false;
    try {
      symlinkSync(envTarget, join(dir, ".env.local"));
      symlinkSync(dir, join(dir, "loop-self"));
      symlinkCreated = true;
    } catch (err) {
      if (process.platform !== "win32" || (err && err.code !== "EPERM")) {
        throw err;
      }
    }

    git(dir, "add", ".gitignore", "package.json", "src/index.mjs");
    git(dir, "commit", "-m", "init");

    const d1 = computeWorkingTreeDigest({
      repoDir: dir,
      stepId: "unit",
      argv: ["node", "--test"],
      hostFingerprint: "test-host",
      inputPaths: [],
    });
    assert.equal(d1.failOpen, true);
    assert.equal(
      d1.filesHashed.some((f) => f.startsWith("dist/") || f.startsWith("target/") || f.startsWith("docs/ignored-wiki/")),
      false,
      `Gitignored dirs must be excluded from filesHashed, got: ${d1.filesHashed.join(", ")}`,
    );

    // Mutating gitignored build outputs must NOT change the digest
    writeFileSync(join(dir, "dist/bundle.js"), "Z".repeat(2048), "utf8");
    writeFileSync(join(dir, "docs/ignored-wiki/page.md"), "changed wiki\n", "utf8");
    const dAfterIgnoredEdit = computeWorkingTreeDigest({
      repoDir: dir,
      stepId: "unit",
      argv: ["node", "--test"],
      hostFingerprint: "test-host",
      inputPaths: [],
    });
    assert.equal(dAfterIgnoredEdit.digest, d1.digest);

    if (symlinkCreated) {
      assert.ok(
        d1.globalFilesIncluded.includes(".env.local"),
        `Symlinked .env.local must appear in globalFilesIncluded, got: ${d1.globalFilesIncluded.join(", ")}`,
      );
      // Editing the symlink target MUST invalidate the digest
      writeFileSync(envTarget, "DB_URL=postgres://localhost/v2\n", "utf8");
      const dAfterEnvEdit = computeWorkingTreeDigest({
        repoDir: dir,
        stepId: "unit",
        argv: ["node", "--test"],
        hostFingerprint: "test-host",
        inputPaths: [],
      });
      assert.notEqual(dAfterEnvEdit.digest, d1.digest);
    }

    // 2. Exec -> --resume-plan round-trip with .gate-logs inside repo
    const okTest = join(dir, "ok.test.mjs");
    writeFileSync(okTest, `import test from "node:test";\ntest("ok", () => {});\n`, "utf8");
    const stateFile = join(dir, ".gate-state.json");
    const passCmd = `"${process.execPath}" --test "${okTest}"`;

    // Case A: gitignored .gate-logs -> even WITHOUT passing --log-dir to --resume-plan, reusable MUST be true
    const execGitignored = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      ".gate-logs",
      "--state-file",
      stateFile,
      "--step-id",
      "unit",
      "--cmd",
      passCmd,
      "--format",
      "json",
    ]);
    assert.equal(execGitignored.status, 0, execGitignored.stdout + execGitignored.stderr);

    const resumeNoLogDir = runNodeScript(HARNESS_GATE, [
      "--resume-plan",
      "--repo",
      dir,
      "--state-file",
      stateFile,
      "--step-id",
      "unit",
      "--cmd",
      passCmd,
      "--format",
      "json",
    ]);
    assert.equal(resumeNoLogDir.status, 0, resumeNoLogDir.stderr);
    assert.equal(
      parseJsonStdout(resumeNoLogDir).stepReuse.reusable,
      true,
      "Gitignored --log-dir .gate-logs must yield reusable=true in --resume-plan even without --log-dir",
    );

    // Case B: UNIGNORED custom log-dir passed to BOTH exec and --resume-plan -> symmetric excludePaths -> reusable=true
    const execCustomLog = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      ".custom-logs",
      "--state-file",
      stateFile,
      "--step-id",
      "unit-custom",
      "--cmd",
      passCmd,
      "--format",
      "json",
    ]);
    assert.equal(execCustomLog.status, 0, execCustomLog.stdout + execCustomLog.stderr);

    const resumeWithLogDir = runNodeScript(HARNESS_GATE, [
      "--resume-plan",
      "--repo",
      dir,
      "--log-dir",
      ".custom-logs",
      "--state-file",
      stateFile,
      "--step-id",
      "unit-custom",
      "--cmd",
      passCmd,
      "--format",
      "json",
    ]);
    assert.equal(resumeWithLogDir.status, 0, resumeWithLogDir.stderr);
    assert.equal(
      parseJsonStdout(resumeWithLogDir).stepReuse.reusable,
      true,
      "Passing symmetric --log-dir .custom-logs to --resume-plan must yield reusable=true",
    );
  });

  // 3. Non-git directory skips expanded build/cache dirs (dist, target, .next, .venv, DerivedData, build, coverage, .turbo, .cache)
  withTempDir("hg-digest-nongit-", (dir) => {
    for (const skipDir of ["dist", "target", ".next", ".venv", "venv", "DerivedData", "build", "coverage", ".turbo", ".cache"]) {
      mkdirSync(join(dir, skipDir), { recursive: true });
      writeFileSync(join(dir, skipDir, "artifact.dat"), "ignored\n", "utf8");
    }
    writeFileSync(join(dir, "app.mjs"), "export const x = 1;\n", "utf8");
    const res = computeWorkingTreeDigest({
      repoDir: dir,
      stepId: "unit",
      argv: ["node", "--test"],
      hostFingerprint: "test-host",
      inputPaths: [],
    });
    assert.deepEqual(res.filesHashed, ["app.mjs"]);
  });
});

test("evaluateFailFast implements 3-regime policy (preflight, local, ci circuit breaker) while preserving green records (CAP-40)", async () => {
  const { evaluateFailFast } = await import(HARNESS_GATE_URL);

  // 1. Preflight regime
  assert.deepEqual(
    evaluateFailFast({ regime: "preflight", failedCount: 0, failedPackages: 0, exitCode: 0 }),
    { halt: false, reason: null, preserveGreenRecords: true },
  );
  const preInfra = evaluateFailFast({ regime: "preflight", failedCount: 0, failedPackages: 0, exitCode: 75 });
  assert.equal(preInfra.halt, true);
  assert.equal(preInfra.preserveGreenRecords, true);

  // 2. Local regime: stops on 1st failure
  assert.equal(
    evaluateFailFast({ regime: "local", failedCount: 0, failedPackages: 0, exitCode: 0 }).halt,
    false,
  );
  const localFirst = evaluateFailFast({ regime: "local", failedCount: 1, failedPackages: 1, exitCode: 1 });
  assert.equal(localFirst.halt, true);
  assert.equal(localFirst.preserveGreenRecords, true);

  // 3. CI regime: collects errors up to bounds (<=15 failures AND <3 failed packages), trips circuit breaker beyond
  assert.equal(
    evaluateFailFast({ regime: "ci", failedCount: 15, failedPackages: 2, exitCode: 1 }).halt,
    false,
  );
  const ciMaxFails = evaluateFailFast({ regime: "ci", failedCount: 16, failedPackages: 1, exitCode: 1 });
  assert.equal(ciMaxFails.halt, true);
  assert.equal(ciMaxFails.reason, "max_failures_exceeded");
  assert.equal(ciMaxFails.preserveGreenRecords, true);

  const ciMaxPkgs = evaluateFailFast({ regime: "ci", failedCount: 3, failedPackages: 3, exitCode: 1 });
  assert.equal(ciMaxPkgs.halt, true);
  assert.equal(ciMaxPkgs.reason, "max_failed_packages_reached");
  assert.equal(ciMaxPkgs.preserveGreenRecords, true);

  const ciExit75 = evaluateFailFast({ regime: "ci", failedCount: 0, failedPackages: 0, exitCode: 75 });
  assert.equal(ciExit75.halt, true);
  assert.equal(ciExit75.preserveGreenRecords, true);

  const ciOom137 = evaluateFailFast({ regime: "ci", failedCount: 0, failedPackages: 0, exitCode: 137 });
  assert.equal(ciOom137.halt, true);
  assert.equal(ciOom137.preserveGreenRecords, true);

  // Custom thresholds
  assert.equal(
    evaluateFailFast({ regime: "ci", failedCount: 6, failedPackages: 1, exitCode: 1, maxFailures: 5 }).halt,
    true,
  );
  assert.throws(() => evaluateFailFast({ regime: "bogus", failedCount: 0, failedPackages: 0, exitCode: 0 }));

  // CLI validation and execution integration
  assert.equal(runNodeScript(HARNESS_GATE, ["--cmd", "echo ok", "--regime", "invalid"]).status, 2);
  assert.equal(runNodeScript(HARNESS_GATE, ["--cmd", "echo ok", "--max-failures", "-1"]).status, 2);
  assert.equal(runNodeScript(HARNESS_GATE, ["--cmd", "echo ok", "--max-failed-pkgs", "0"]).status, 2);

  withTempDir("hg-regime-", (dir) => {
    const res = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--regime",
      "local",
      "--max-failures",
      "10",
      "--max-failed-pkgs",
      "2",
      "--parser",
      "none",
      "--min-tests",
      "0",
      "--cmd",
      `"${process.execPath}" -e "process.exit(1)"`,
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1);
    const data = parseJsonStdout(res);
    assert.equal(data.failFast.halt, true);
    assert.equal(data.failFast.preserveGreenRecords, true);
  });
});

test("computeLptShards balances descending onto lowest-load shards, defaults unknown to p75/1.0, and enforces break-even gate (CAP-42)", async () => {
  const { computeLptShards } = await import(HARNESS_GATE_URL);

  // 1. Unknown durations default to p75 of known durations ([2, 4, 6, 8] -> p75 = 6)
  const balanced = computeLptShards({
    tests: ["t1", "t2", "t3", "t4", "t_unknown"],
    durations: { t1: 8, t2: 6, t3: 4, t4: 2 },
    shards: 2,
    bootSec: 5, // 2 * 2 * 5 = 20 <= total 26 -> breakEvenMet = true
  });
  assert.equal(balanced.defaultDuration, 6);
  assert.equal(balanced.totalDuration, 26);
  assert.equal(balanced.breakEvenMet, true);
  assert.equal(balanced.effectiveShards, 2);
  // Graham LPT on [8, 6, 6, 4, 2] across 2 shards:
  // s0: 8 -> +4 -> +2 = 14 (or 8+6=14), s1: 6+6=12 -> makespan = 14
  assert.equal(balanced.makespan, 14);
  const allAssigned = balanced.shards.flatMap((s) => s.tests).sort();
  assert.deepEqual(allAssigned, ["t1", "t2", "t3", "t4", "t_unknown"]);

  // 2. Break-even gate fails (total 26 < 2 * 3 * 30 = 180) -> recommends effectiveShards = 1
  const belowBreakEven = computeLptShards({
    tests: ["t1", "t2", "t3", "t4", "t_unknown"],
    durations: { t1: 8, t2: 6, t3: 4, t4: 2 },
    shards: 3,
    bootSec: 30,
  });
  assert.equal(belowBreakEven.breakEvenMet, false);
  assert.equal(belowBreakEven.effectiveShards, 1);
  assert.equal(belowBreakEven.shards.length, 1);
  assert.equal(belowBreakEven.shards[0].testCount, 5);

  // 3. No known durations -> default 1.0
  const noHistory = computeLptShards({
    tests: ["a", "b", "c"],
    durations: {},
    shards: 2,
    bootSec: 0,
  });
  assert.equal(noHistory.defaultDuration, 1.0);
  assert.equal(noHistory.totalDuration, 3.0);
  assert.equal(noHistory.effectiveShards, 2);
});

test("updateDurationEwma clamps outliers, prunes stale keys on fullRun and >=3 partial misses, and skips poisoned runs (TF-11)", async () => {
  const { updateDurationEwma } = await import(HARNESS_GATE_URL);

  // 1. Clamped EWMA + fullRun stale key pruning
  const res1 = updateDurationEwma({
    existing: { "suite::fast": 10, "suite::stalled_test": 10, "suite::deleted_old": 505 },
    observed: { "suite::fast": 1, "suite::stalled_test": 500, "suite::brand_new": 4 },
    activeTests: ["suite::fast", "suite::stalled_test", "suite::brand_new"],
    exitCode: 0,
    stalled: false,
    criticalPressure: false,
    fullRun: true,
  });
  assert.equal(res1.updated, true);
  // fast: clamp(1, 2.5, 30) = 2.5 -> 0.3 * 2.5 + 0.7 * 10 = 7.75
  assert.equal(res1.durations["suite::fast"], 7.75);
  // stalled_test: clamp(500, 2.5, 30) = 30 -> 0.3 * 30 + 0.7 * 10 = 16
  assert.equal(res1.durations["suite::stalled_test"], 16);
  // brand_new: 4
  assert.equal(res1.durations["suite::brand_new"], 4);
  // deleted_old pruned immediately on fullRun!
  assert.equal("suite::deleted_old" in res1.durations, false);
  assert.deepEqual(res1.prunedKeys, ["suite::deleted_old"]);

  // 2. Partial runs track missedFullRuns and prune at >= 3
  let state = {
    durations: { "suite::keep": 5, "suite::stale": 12 },
    missedFullRuns: {},
  };
  for (let i = 1; i <= 2; i += 1) {
    state = updateDurationEwma({
      existing: state,
      observed: { "suite::keep": 5 },
      activeTests: ["suite::keep"],
      exitCode: 0,
      stalled: false,
      criticalPressure: false,
      fullRun: false,
    });
    assert.equal("suite::stale" in state.durations, true, `Must keep until 3rd miss (miss #${i})`);
    assert.equal(state.missedFullRuns["suite::stale"], i);
  }
  const miss3 = updateDurationEwma({
    existing: state,
    observed: { "suite::keep": 5 },
    activeTests: ["suite::keep"],
    exitCode: 0,
    stalled: false,
    criticalPressure: false,
    fullRun: false,
  });
  assert.equal("suite::stale" in miss3.durations, false);
  assert.deepEqual(miss3.prunedKeys, ["suite::stale"]);

  // 3. Poisoned runs (exitCode !== 0, stalled, or criticalPressure) MUST skip updates entirely
  const base = { "suite::a": 10 };
  for (const flags of [
    { exitCode: 1, stalled: false, criticalPressure: false },
    { exitCode: 0, stalled: true, criticalPressure: false },
    { exitCode: 0, stalled: false, criticalPressure: true },
  ]) {
    const skipped = updateDurationEwma({
      existing: base,
      observed: { "suite::a": 25 },
      activeTests: ["suite::a"],
      fullRun: true,
      ...flags,
    });
    assert.equal(skipped.updated, false);
    assert.equal(skipped.durations["suite::a"], 10);
  }
});

test("verifyShardCompleteness verifies exact planned==union(junits), catches gaps/dups/extras/corrupt XML without ReDoS, and works via CLI", async () => {
  const { verifyShardCompleteness } = await import(HARNESS_GATE_URL);

  withTempDir("hg-shards-", (dir) => {
    const j1 = join(dir, "shard1.xml");
    const j2 = join(dir, "shard2.xml");
    const jDup = join(dir, "shard-dup.xml");
    const jBad = join(dir, "corrupt-redos.xml");

    writeFileSync(
      j1,
      `<?xml version="1.0"?><testsuite><testcase classname="pkg" name="t1" time="1.5" /><testcase classname="pkg" name="t2" time="2.5" /></testsuite>\n`,
      "utf8",
    );
    writeFileSync(
      j2,
      `<?xml version="1.0"?><testsuite><testcase classname="pkg" name="t3" time="3.0" /></testsuite>\n`,
      "utf8",
    );
    writeFileSync(
      jDup,
      `<?xml version="1.0"?><testsuite><testcase classname="pkg" name="t2" time="2.0" /><testcase classname="pkg" name="t_extra" time="1.0" /></testsuite>\n`,
      "utf8",
    );
    // Adversarial 100KB malformed tag without closing '>' -> must finish linearly in < 100ms
    writeFileSync(jBad, `<testsuite><testcase ${"a='x' ".repeat(16000)}`, "utf8");

    // 1. Exact union match
    const okRes = verifyShardCompleteness({
      plannedTests: ["pkg::t1", "pkg::t2", "pkg::t3"],
      junitFiles: [j1, j2],
    });
    assert.equal(okRes.ok, true);
    assert.deepEqual(okRes.notRun, []);
    assert.deepEqual(okRes.runTwice, []);
    assert.deepEqual(okRes.notSelected, []);
    assert.deepEqual(okRes.unreadableFiles, []);

    // 2. Detects notRun, runTwice, notSelected
    const mismatchRes = verifyShardCompleteness({
      plannedTests: ["pkg::t1", "pkg::t2", "pkg::t3"],
      junitFiles: [j1, jDup],
    });
    assert.equal(mismatchRes.ok, false);
    assert.deepEqual(mismatchRes.notRun, ["pkg::t3"]);
    assert.deepEqual(mismatchRes.runTwice, ["pkg::t2"]);
    assert.deepEqual(mismatchRes.notSelected, ["pkg::t_extra"]);

    // 3. Linear handling of huge malformed XML (zero ReDoS)
    const t0 = Date.now();
    const badRes = verifyShardCompleteness({
      plannedTests: ["pkg::t1"],
      junitFiles: [jBad, join(dir, "missing.xml")],
    });
    const elapsedMs = Date.now() - t0;
    assert.equal(badRes.ok, false);
    assert.equal(badRes.unreadableFiles.length, 2);
    assert.ok(elapsedMs < 500, `JUnit parser took ${elapsedMs}ms on adversarial malformed XML`);

    // 4. End-to-end CLI: --shard-plan, --update-durations, and --shard-junits verification
    const testsFile = join(dir, "tests.txt");
    const durationsFile = join(dir, "durations.json");
    writeFileSync(testsFile, `pkg::t1\npkg::t2\npkg::t3\n`, "utf8");
    writeFileSync(durationsFile, JSON.stringify({ "pkg::t1": 10, "pkg::t2": 4, "pkg::stale": 99 }), "utf8");

    const planCli = runNodeScript(HARNESS_GATE, [
      "--shard-plan",
      "--shards",
      "2",
      "--boot-sec",
      "1",
      "--tests-file",
      testsFile,
      "--durations-file",
      durationsFile,
      "--format",
      "json",
    ]);
    assert.equal(planCli.status, 0, planCli.stderr);
    const planJson = parseJsonStdout(planCli);
    assert.equal(planJson.effectiveShards, 2);
    assert.equal(planJson.breakEvenMet, true);

    // Verify exact shards CLI -> exit 0 (CLI --shard-junits requires all-zero --shard-exit-codes)
    const verifyOk = runNodeScript(HARNESS_GATE, [
      "--tests-file",
      testsFile,
      "--shard-junits",
      `${j1},${j2}`,
      "--shard-exit-codes",
      "0,0",
      "--format",
      "json",
    ]);
    assert.equal(verifyOk.status, 0, verifyOk.stdout + verifyOk.stderr);
    assert.equal(parseJsonStdout(verifyOk).ok, true);

    // Verify mismatched shards CLI -> exit 1
    const verifyFail = runNodeScript(HARNESS_GATE, [
      "--tests-file",
      testsFile,
      "--shard-junits",
      `${j1},${jDup}`,
      "--format",
      "json",
    ]);
    assert.equal(verifyFail.status, 1);
    assert.deepEqual(parseJsonStdout(verifyFail).notRun, ["pkg::t3"]);

    // Update durations CLI with --full-run -> updates EWMA and prunes pkg::stale!
    const updCli = runNodeScript(HARNESS_GATE, [
      "--update-durations",
      "--durations-file",
      durationsFile,
      "--tests-file",
      testsFile,
      "--shard-junits",
      `${j1},${j2}`,
      "--full-run",
      "--format",
      "json",
    ]);
    assert.equal(updCli.status, 0, updCli.stdout + updCli.stderr);
    const updatedDisk = JSON.parse(readFileSync(durationsFile, "utf8"));
    assert.equal("pkg::stale" in updatedDisk.durations, false);
    assert.equal(updatedDisk.durations["pkg::t3"], 3);
  });
});

test("JUnit parser ignores CDATA/system-out/comments, unescapes XML entities, and excludes skipped cases from shard completeness and EWMA (HIGH #3)", async () => {
  const { verifyShardCompleteness } = await import(HARNESS_GATE_URL);

  withTempDir("hg-junit-adv-", (dir) => {
    // 1. All-skipped testcase MUST fail shard completeness (notRun)
    const allSkipped = join(dir, "all-skipped.xml");
    writeFileSync(
      allSkipped,
      `<?xml version="1.0"?>
<testsuite>
  <testcase classname="pkg" name="t1" time="0"><skipped message="filtered out" /></testcase>
</testsuite>
`,
      "utf8",
    );
    const skippedCheck = verifyShardCompleteness({
      plannedTests: ["pkg::t1"],
      junitFiles: [allSkipped],
    });
    assert.equal(skippedCheck.ok, false);
    assert.deepEqual(skippedCheck.notRun, ["pkg::t1"]);
    assert.deepEqual(skippedCheck.runTwice, []);

    // 2. Multi-shard skipped stubs on peer shards MUST NOT cause false runTwice
    const shardA = join(dir, "shard-a.xml");
    const shardB = join(dir, "shard-b.xml");
    writeFileSync(
      shardA,
      `<testsuite>
  <testcase classname="pkg" name="t1" time="1.2" />
  <testcase classname="pkg" name="t2" time="0"><skipped /></testcase>
</testsuite>`,
      "utf8",
    );
    writeFileSync(
      shardB,
      `<testsuite>
  <testcase classname="pkg" name="t1" time="0"><skipped /></testcase>
  <testcase classname="pkg" name="t2" time="2.4" />
</testsuite>`,
      "utf8",
    );
    const multiShardCheck = verifyShardCompleteness({
      plannedTests: ["pkg::t1", "pkg::t2"],
      junitFiles: [shardA, shardB],
    });
    assert.equal(multiShardCheck.ok, true);
    assert.deepEqual(multiShardCheck.notRun, []);
    assert.deepEqual(multiShardCheck.runTwice, []);
    assert.deepEqual(multiShardCheck.notSelected, []);

    // 3. Passing test with <failure/> / </testcase> / <testcase name="fake"/> inside <system-out>/CDATA/comments + XML entities
    const trickyXml = join(dir, "tricky.xml");
    writeFileSync(
      trickyXml,
      `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <!-- <testcase classname="pkg" name="commented_fake" /> -->
  <testsuite name="suite">
    <testcase classname="pkg" name="checks &lt;a&gt; &amp; &quot;b&quot; &#39;c&#39;" time="0.5">
      <!-- <failure message="commented failure"/> -->
      <system-out><![CDATA[<failure message="boom"/> </testcase> <testcase name="fake"/>]]></system-out>
      <system-err><error message="stderr noise"/> </testcase> <testcase name="fake_err"/></system-err>
    </testcase>
    <testcase classname="pkg" name="real_fail" time="0.2">
      <failure message="assertion failed">expected 1 to equal 2</failure>
    </testcase>
  </testsuite>
</testsuites>
`,
      "utf8",
    );
    // trickyXml includes a real <failure> (pkg::real_fail), so ok is false with failedIds=["pkg::real_fail"],
    // while completeness sets (notRun, runTwice, notSelected, unreadableFiles) are empty.
    const trickyCheck = verifyShardCompleteness({
      plannedTests: ['pkg::checks <a> & "b" \'c\'', "pkg::real_fail"],
      junitFiles: [trickyXml],
    });
    assert.equal(trickyCheck.ok, false, JSON.stringify(trickyCheck));
    assert.deepEqual(trickyCheck.failedIds, ["pkg::real_fail"]);
    assert.deepEqual(trickyCheck.notRun, []);
    assert.deepEqual(trickyCheck.notSelected, []);

    // Verify exec mode --junit-file does NOT record passing test with <system-out><![CDATA[<failure/>]]></system-out> as failed!
    // Emit trickyXml fresh during the wrapped command so stale-JUnit protection accepts it.
    const stateFile = join(dir, ".gate-state.json");
    const trickyFreshXml = join(dir, "tricky-fresh.xml");
    const trickyFailScript = join(dir, "tricky-fail.mjs");
    writeFileSync(
      trickyFailScript,
      `import { copyFileSync } from "node:fs";
copyFileSync(${JSON.stringify(trickyXml)}, ${JSON.stringify(trickyFreshXml)});
process.exit(1);
`,
      "utf8",
    );
    const execFail = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--state-file",
      stateFile,
      "--step-id",
      "unit",
      "--runner",
      "vitest",
      "--junit-file",
      trickyFreshXml,
      "--parser",
      "none",
      "--min-tests",
      "0",
      "--cmd",
      `"${process.execPath}" "${trickyFailScript}"`,
      "--format",
      "json",
    ]);
    assert.equal(execFail.status, 1);
    const savedState = JSON.parse(readFileSync(stateFile, "utf8"));
    assert.equal(savedState.failedTests.length, 1);
    assert.equal(savedState.failedTests[0].testId, "pkg::real_fail");

    // 4. --update-durations MUST ignore skipped time="0" so existing 20s EWMA is never poisoned
    const durFile = join(dir, "durations.json");
    writeFileSync(durFile, JSON.stringify({ durations: { "pkg::t1": 20 } }), "utf8");
    const updRes = runNodeScript(HARNESS_GATE, [
      "--update-durations",
      "--durations-file",
      durFile,
      "--shard-junits",
      allSkipped,
      "--format",
      "json",
    ]);
    assert.equal(updRes.status, 0, updRes.stdout + updRes.stderr);
    const durAfter = JSON.parse(readFileSync(durFile, "utf8"));
    assert.equal(durAfter.durations["pkg::t1"], 20, "Skipped time=0 must never poison EWMA");
  });
});

test("CLI rejects empty/non-numeric args and 32-bit setTimeout overflows with exit 2 (MEDIUM #5, MEDIUM #9)", () => {
  const invalidCases = [
    ["--preflight", "--min-disk-gb", ""],
    ["--preflight", "--min-disk-gb", "   "],
    ["--cmd", "true", "--parser", "none", "--min-tests", ""],
    ["--cmd", "true", "--parser", "none", "--min-tests", "1abc"],
    ["--probe", "--sample-sec", ""],
    ["--workers-for", "unit", "--other-slots", ""],
    ["--workers-for", "pg-integration", "--max-connections", ""],
    ["--workers-for", "pg-integration", "--pool-max", ""],
    ["--cmd", "true", "--max-failures", ""],
    ["--cmd", "true", "--max-failed-pkgs", ""],
    ["--shard-plan", "--tests-file", "x.txt", "--boot-sec", ""],
    ["--shard-plan", "--tests-file", "x.txt", "--shards", ""],
    ["--update-durations", "--durations-file", "d.json", "--shard-junits", "a.xml", "--run-exit-code", ""],
    ["--cmd", "true", "--slot-timeout-sec", ""],
    ["--cmd", "true", "--max-drop-pp", ""],
    ["--cmd", "true", "--baseline-coverage", "", "--coverage-file", "lcov.info"],
    ["--cmd", "true", "--timeout-sec", ""],
    ["--cmd", "true", "--timeout-sec", "Infinity"],
    ["--cmd", "true", "--drain-ms", ""],
    // MEDIUM #9: 32-bit setTimeout overflow guards
    ["--cmd", "true", "--drain-ms", "3000000000"],
    ["--cmd", "true", "--drain-ms", "2147483647"],
    ["--cmd", "true", "--timeout-sec", "3000000"],
  ];

  for (const args of invalidCases) {
    const res = runNodeScript(HARNESS_GATE, args);
    assert.equal(
      res.status,
      2,
      `Expected exit 2 for [${args.join(" ")}], got status=${res.status}, stdout=${res.stdout}, stderr=${res.stderr}`,
    );
  }
});

test("computeLptShards preserves known 0.000s durations without inflating to p75 (MEDIUM #6)", async () => {
  const { computeLptShards } = await import(HARNESS_GATE_URL);

  const durations = { t_slow: 10 };
  const tests = ["t_slow"];
  for (let i = 1; i <= 10; i += 1) {
    const id = `t_zero_${i}`;
    tests.push(id);
    durations[id] = 0;
  }

  const plan = computeLptShards({ tests, durations, shards: 2, bootSec: 5 });
  assert.equal(plan.totalDuration, 10);
  assert.equal(plan.breakEvenMet, false);
  assert.equal(plan.effectiveShards, 1);

  // Truly unknown test still defaults to p75 of positive durations (10s) -> total 20s >= 20s
  const withUnknown = computeLptShards({
    tests: [...tests, "t_brand_new"],
    durations,
    shards: 2,
    bootSec: 5,
  });
  assert.equal(withUnknown.defaultDuration, 10);
  assert.equal(withUnknown.totalDuration, 20);
  assert.equal(withUnknown.breakEvenMet, true);
  assert.equal(withUnknown.effectiveShards, 2);
});

test("updateDurationEwma preserves untouched tests across partial runs without activeTests (MEDIUM #7)", async () => {
  const { updateDurationEwma } = await import(HARNESS_GATE_URL);

  let state = {
    durations: { t1: 5, t2: 10, t3: 15 },
    missedFullRuns: {},
  };
  for (let i = 0; i < 4; i += 1) {
    state = updateDurationEwma({
      existing: state,
      observed: { t1: 5 },
      exitCode: 0,
      stalled: false,
      criticalPressure: false,
      fullRun: false,
    });
    assert.equal(state.updated, true);
    assert.deepEqual(state.prunedKeys, []);
    assert.equal(state.durations.t2, 10, `Partial run #${i + 1} must not prune t2`);
    assert.equal(state.durations.t3, 15, `Partial run #${i + 1} must not prune t3`);
    assert.deepEqual(state.missedFullRuns, {});
  }
});

test("preflight --check-clean fails closed in non-git dirs, invalid --repo / unterminated --cmd quote exit 2, and --require-bins resolves relative to --repo (MEDIUM #8, LOW #14)", () => {
  const cleanEnv = { ...process.env };
  for (const k of [
    "PYTEST_ADDOPTS",
    "VITEST_TEST_NAME_PATTERN",
    "PLAYWRIGHT_GREP",
    "NEXTEST_FILTER",
    "JEST_TEST_NAME_PATTERN",
  ]) {
    delete cleanEnv[k];
  }

  // 1. Non-git dir + --check-clean -> fail closed (exit 75, ok: false, reason: not_a_git_repository)
  withTempDir("hg-nongit-preflight-", (dir) => {
    writeFileSync(join(dir, "dirty.txt"), "untracked\n", "utf8");
    const res = runNodeScript(
      HARNESS_GATE,
      ["--preflight", "--repo", dir, "--min-disk-gb", "0", "--check-clean", "--format", "json"],
      { env: cleanEnv },
    );
    assert.equal(res.status, 75, res.stdout + res.stderr);
    const data = parseJsonStdout(res);
    assert.equal(data.ok, false);
    assert.equal(data.exitCode, 75);
    assert.equal(data.checks.cleanTree.ok, false);
    assert.equal(data.checks.cleanTree.reason, "not_a_git_repository");

    // 2. LOW #14: relative --require-bins resolved against --repo (not process.cwd())
    mkdirSync(join(dir, "tools"), { recursive: true });
    const relBin = join(dir, "tools", "custom-check");
    writeFileSync(relBin, "#!/bin/sh\nexit 0\n", "utf8");
    if (process.platform !== "win32") {
      chmodSync(relBin, 0o755);
    }
    const binOk = runNodeScript(
      HARNESS_GATE,
      ["--preflight", "--repo", dir, "--min-disk-gb", "0", "--require-bins", "./tools/custom-check", "--format", "json"],
      { cwd: REPO_ROOT, env: cleanEnv },
    );
    assert.equal(binOk.status, 0, binOk.stdout + binOk.stderr);
    assert.deepEqual(parseJsonStdout(binOk).missingBins, []);

    const binMissing = runNodeScript(
      HARNESS_GATE,
      ["--preflight", "--repo", dir, "--min-disk-gb", "0", "--require-bins", "./tools/absent-check", "--format", "json"],
      { cwd: REPO_ROOT, env: cleanEnv },
    );
    assert.equal(binMissing.status, 75);
    assert.deepEqual(parseJsonStdout(binMissing).missingBins, ["./tools/absent-check"]);
  });

  // 3. Invalid/nonexistent --repo exits 2 cleanly with no stack trace
  const bogusRepo = join(tmpdir(), `nonexistent-harness-gate-${Date.now()}`);
  for (const modeArgs of [
    ["--probe", "--repo", bogusRepo],
    ["--preflight", "--repo", bogusRepo],
    ["--workers-for", "unit", "--repo", bogusRepo],
  ]) {
    const res = runNodeScript(HARNESS_GATE, modeArgs);
    assert.equal(res.status, 2, `Expected exit 2 for ${modeArgs.join(" ")}, got ${res.status}: ${res.stderr}`);
    assert.equal(res.stderr.includes("ENOENT"), false, `Should not leak raw ENOENT stack trace: ${res.stderr}`);
  }

  // 4. Unterminated quote in --cmd inside --resume-plan exits 2 cleanly with no stack trace
  const badQuote = runNodeScript(HARNESS_GATE, ["--resume-plan", "--step-id", "u", "--cmd", 'echo "bad']);
  assert.equal(badQuote.status, 2, `Expected exit 2, got ${badQuote.status}: ${badQuote.stderr}`);
  assert.equal(badQuote.stderr.includes("at splitCommandArgs"), false);
});

test("computeWorkers reports memory_headroom_single_worker, parseLinuxCgroup rejects empty memoryCurrent and walks cgroup root, and canReuseStep rejects ttl<=0 & future clock skew (LOW #10, #11, #12)", async () => {
  const { computeWorkers, parseLinuxCgroup, readLinuxCgroupTree, canReuseStep } = await import(HARNESS_GATE_URL);

  // LOW #10: memory_headroom_single_worker fires when mAvailGb < 2 * ramWGb
  const lowHeadroom = computeWorkers(
    {
      platform: "linux",
      cEff: 8,
      mEffGb: 10,
      mHeadroomGb: 5.08, // mReserveGb = 1.5 -> mAvailGb = 3.58 < 2 * 2.0 (4.0)
      cIdle: 7,
      freeDiskGb: 50,
      psiMemSome: 0,
      psiMemFull: 0,
      psiCpuSome: 0,
      swapoutsDelta: 0,
    },
    { profile: "ts-build", otherSlots: 0, minDiskGb: 5 },
  );
  assert.equal(lowHeadroom.admitted, true);
  assert.equal(lowHeadroom.workers, 1);
  assert.equal(lowHeadroom.forcedSerial, true);
  assert.ok(lowHeadroom.forcedSerialReasons.includes("memory_headroom_single_worker"));

  // LOW #11(a): parseLinuxCgroup empty memoryCurrent: "" returns null headroom (never 0 used -> 4 GiB)
  const GiB = 1024 ** 3;
  const emptyCur = parseLinuxCgroup({
    isV2: true,
    hostNproc: 8,
    hostMemTotalBytes: 16 * GiB,
    hostMemAvailableBytes: 12 * GiB,
    memoryMax: String(4 * GiB),
    memoryCurrent: "",
  });
  assert.equal(emptyCur.memoryCurrentBytes, null);
  assert.equal(emptyCur.mHeadroomGb, null);

  const wsCur = parseLinuxCgroup({
    isV2: true,
    hostNproc: 8,
    hostMemTotalBytes: 16 * GiB,
    hostMemAvailableBytes: 12 * GiB,
    memoryMax: String(4 * GiB),
    memoryCurrent: "   \n",
  });
  assert.equal(wsCur.memoryCurrentBytes, null);
  assert.equal(wsCur.mHeadroomGb, null);

  // LOW #11(b): readLinuxCgroupTree includes root cgroup dir limits in ancestor walk
  withTempDir("hg-cgroup-root-", (cgRoot) => {
    mkdirSync(join(cgRoot, "app"), { recursive: true });
    writeFileSync(join(cgRoot, "cgroup.controllers"), "cpu memory\n", "utf8");
    writeFileSync(join(cgRoot, "memory.max"), `${String(2 * GiB)}\n`, "utf8");
    writeFileSync(join(cgRoot, "memory.high"), "max\n", "utf8");
    writeFileSync(join(cgRoot, "cpu.max"), "200000 100000\n", "utf8");
    writeFileSync(join(cgRoot, "app", "memory.max"), "max\n", "utf8");
    writeFileSync(join(cgRoot, "app", "memory.current"), `${String(512 * 1024 * 1024)}\n`, "utf8");

    const tree = readLinuxCgroupTree(cgRoot, "0::/app\n");
    assert.equal(tree.ancestorMemoryLimits.length, 1);
    assert.equal(tree.ancestorMemoryLimits[0].memoryMax.trim(), String(2 * GiB));
    assert.equal(tree.ancestorCpuMax.length, 1);

    const parsed = parseLinuxCgroup({
      hostNproc: 8,
      hostMemTotalBytes: 16 * GiB,
      hostMemAvailableBytes: 12 * GiB,
      procSelfCgroup: "0::/app\n",
      isV2: true,
      ...tree,
    });
    assert.equal(parsed.cEff, 2);
    assert.equal(parsed.mCgLimitGb, 2);
    assert.equal(parsed.mHeadroomGb, 1.5);
  });

  // LOW #12: canReuseStep enforces strict ttlSeconds > 0 and rejects future cachedAt > 60s skew
  const nowMs = Date.parse("2026-12-07T18:00:00Z");
  const baseRec = {
    inputDigest: "digest-ok",
    status: "pass",
    exitCode: 0,
    retried: false,
    stochastic: false,
    requestedParser: "auto",
    parser: "node",
    minTests: 1,
    executedTests: 1,
    cachedAt: "2026-12-07T18:00:10Z", // +10s in the future
    ttlSeconds: 3600,
    hostFingerprint: "darwin-arm64|node22",
  };
  const opts = { inputDigest: "digest-ok", hostFingerprint: "darwin-arm64|node22", nowMs };

  assert.equal(canReuseStep(baseRec, opts), true);
  assert.equal(canReuseStep(baseRec, { ...opts, ttlSeconds: 0 }), false);
  assert.equal(canReuseStep(baseRec, { ...opts, ttlSeconds: -5 }), false);
  assert.equal(canReuseStep({ ...baseRec, ttlSeconds: 0 }, opts), false);
  assert.equal(canReuseStep({ ...baseRec, ttlSeconds: -5 }, opts), false);
  assert.equal(canReuseStep({ ...baseRec, cachedAt: "2026-12-07T18:01:05Z" }, opts), false);
});

// ============================================================================
// Lot 4A: Sibling CLIs, LPT straggler bound, P0-01, P0-02, P0-04, P1-08, Locking
// ============================================================================

test("gate-probe.mjs and gate-resume.mjs work as standalone CLIs and computeLptShards enforces indivisible straggler bound", async () => {
  // 1. gate-probe.mjs standalone CLI + exports
  const probeHelp = runNodeScript(GATE_PROBE, ["--help"]);
  assert.equal(probeHelp.status, 0, probeHelp.stderr);
  assert.match(probeHelp.stdout, /gate-probe\.mjs/);

  const probeWorkers = runNodeScript(GATE_PROBE, ["--probe", "--workers-for", "unit", "--format", "json"]);
  assert.ok(probeWorkers.status === 0 || probeWorkers.status === 75, probeWorkers.stderr);
  const probeData = parseJsonStdout(probeWorkers);
  assert.equal(probeData.profile, "unit");
  assert.ok(probeData.probe && typeof probeData.probe.cEff === "number");

  const probeUsageErr = runNodeScript(GATE_PROBE, []);
  assert.equal(probeUsageErr.status, 2);

  // 2. gate-resume.mjs standalone CLI + exports
  const resumeHelp = runNodeScript(GATE_RESUME, ["--help"]);
  assert.equal(resumeHelp.status, 0, resumeHelp.stderr);
  assert.match(resumeHelp.stdout, /gate-resume\.mjs/);

  const resumeUsageErr = runNodeScript(GATE_RESUME, []);
  assert.equal(resumeUsageErr.status, 2);

  const regimeRes = runNodeScript(GATE_RESUME, [
    "--regime",
    "ci",
    "--failed-count",
    "16",
    "--failed-packages",
    "1",
    "--format",
    "json",
  ]);
  assert.equal(regimeRes.status, 0, regimeRes.stderr);
  const regimeData = parseJsonStdout(regimeRes);
  assert.equal(regimeData.halt, true);
  assert.equal(regimeData.reason, "max_failures_exceeded");

  // 3. computeLptShards indivisible straggler bound: K <= Math.max(1, Math.ceil(totalSec / maxItemSec))
  const { computeLptShards } = await import(GATE_RESUME_URL);
  const { computeLptShards: reexportedLpt } = await import(HARNESS_GATE_URL);
  assert.equal(computeLptShards, reexportedLpt);

  // Giant straggler (100s) + four 5s tests -> total 120s, maxItem 100s -> stragglerCap = ceil(120/100) = 2
  const stragglerPlan = computeLptShards({
    tests: ["t_giant", "t_a", "t_b", "t_c", "t_d"],
    durations: { t_giant: 100, t_a: 5, t_b: 5, t_c: 5, t_d: 5 },
    shards: 8,
    bootSec: 5, // 2*8*5 = 80 <= 120, so boot gate passes, straggler cap constrains K -> 2
  });
  assert.equal(stragglerPlan.maxItemDuration, 100);
  assert.equal(stragglerPlan.stragglerCap, 2);
  assert.equal(stragglerPlan.stragglerCapped, true);
  assert.equal(stragglerPlan.effectiveShards, 2);
  assert.equal(stragglerPlan.shards.length, 2);
  assert.equal(stragglerPlan.makespan, 100);

  // Single dominant test + zero-duration tests -> ceil(10/10) = 1
  const dominantPlan = computeLptShards({
    tests: ["t_dom", "t_z1", "t_z2", "t_z3"],
    durations: { t_dom: 10, t_z1: 0, t_z2: 0, t_z3: 0 },
    shards: 4,
    bootSec: 0,
  });
  assert.equal(dominantPlan.stragglerCap, 1);
  assert.equal(dominantPlan.effectiveShards, 1);

  // CLI --lpt-plan alias on gate-resume.mjs
  withTempDir("gr-lpt-", (dir) => {
    const testsFile = join(dir, "tests.txt");
    const durFile = join(dir, "dur.json");
    writeFileSync(testsFile, "t_giant\nt_a\nt_b\nt_c\nt_d\n", "utf8");
    writeFileSync(durFile, JSON.stringify({ t_giant: 100, t_a: 5, t_b: 5, t_c: 5, t_d: 5 }), "utf8");
    const lptRes = runNodeScript(GATE_RESUME, [
      "--lpt-plan",
      "--tests-file",
      testsFile,
      "--durations-file",
      durFile,
      "--shards",
      "8",
      "--boot-sec",
      "5",
      "--format",
      "json",
    ]);
    assert.equal(lptRes.status, 0, lptRes.stderr);
    const lptData = parseJsonStdout(lptRes);
    assert.equal(lptData.effectiveShards, 2);
    assert.equal(lptData.stragglerCap, 2);
  });
});

test("harness-gate --plan --resume enforces composite proof-reuse key and rejects bare tree stamps, parser=none, retried, mismatched cmd/step/minTests, and expired TTL (P0-01)", () => {
  withTempDir("hg-p0-01-", (dir) => {
    initGitRepo(dir);
    const okTest = join(dir, "ok.test.mjs");
    writeFileSync(okTest, `import test from "node:test";\ntest("ok", () => {});\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const treeHash = git(dir, "rev-parse", "HEAD^{tree}");
    const stampDir = join(dir, ".stamps");
    mkdirSync(stampDir, { recursive: true });

    // 1. Bare legacy `${treeHash}.json` MUST NEVER produce resumeHit: true
    writeFileSync(join(stampDir, `${treeHash}.json`), JSON.stringify({ treeHash, ok: true }), "utf8");
    const cmdA = `"${process.execPath}" --test "${okTest}"`;
    const bareWithoutCmd = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--resume", "--stamp-dir", stampDir, "--format", "json"]),
    );
    assert.equal(bareWithoutCmd.resumeHit, false, "Bare treeHash.json without --cmd must never hit");

    const bareWithCmd = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--plan",
        "--repo",
        dir,
        "--resume",
        "--stamp-dir",
        stampDir,
        "--cmd",
        cmdA,
        "--step-id",
        "unit",
        "--format",
        "json",
      ]),
    );
    assert.equal(bareWithCmd.resumeHit, false, "Bare treeHash.json must never satisfy composite proof key");

    const externalLogs = mkdtempSync(join(tmpdir(), "hg-p0-01-logs-"));
    try {
      // 2. Run with --parser none --min-tests 0 -> MUST NOT produce resumeHit: true
      const noneCmd = `"${process.execPath}" -e "console.log('ok')"`;
      const noneExec = runNodeScript(HARNESS_GATE, [
        "--repo",
        dir,
        "--log-dir",
        externalLogs,
        "--stamp-dir",
        stampDir,
        "--step-id",
        "noop",
        "--parser",
        "none",
        "--min-tests",
        "0",
        "--cmd",
        noneCmd,
        "--format",
        "json",
      ]);
      assert.equal(noneExec.status, 0, noneExec.stdout + noneExec.stderr);
      const nonePlan = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--repo",
          dir,
          "--resume",
          "--stamp-dir",
          stampDir,
          "--step-id",
          "noop",
          "--parser",
          "none",
          "--min-tests",
          "0",
          "--cmd",
          noneCmd,
          "--format",
          "json",
        ]),
      );
      assert.equal(nonePlan.resumeHit, false, "--parser none run must never be reused as proof");

      // 3. Run with --retried -> MUST NOT produce resumeHit: true
      const retriedExec = runNodeScript(HARNESS_GATE, [
        "--repo",
        dir,
        "--log-dir",
        externalLogs,
        "--stamp-dir",
        stampDir,
        "--step-id",
        "unit-retried",
        "--retried",
        "--cmd",
        cmdA,
        "--format",
        "json",
      ]);
      assert.equal(retriedExec.status, 0, retriedExec.stdout + retriedExec.stderr);
      const retriedPlan = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--repo",
          dir,
          "--resume",
          "--stamp-dir",
          stampDir,
          "--step-id",
          "unit-retried",
          "--cmd",
          cmdA,
          "--format",
          "json",
        ]),
      );
      assert.equal(retriedPlan.resumeHit, false, "Retried run must never produce resumeHit: true");

      // 4. Real clean passing run -> exact composite key matches
      const cleanExec = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--repo",
          dir,
          "--log-dir",
          externalLogs,
          "--stamp-dir",
          stampDir,
          "--step-id",
          "unit",
          "--parser",
          "node",
          "--min-tests",
          "1",
          "--cmd",
          cmdA,
          "--format",
          "json",
        ]),
      );
      assert.equal(cleanExec.ok, true);
      assert.ok(cleanExec.stampWritten && existsSync(cleanExec.stampWritten));

      const exactPlan = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--repo",
          dir,
          "--resume",
          "--stamp-dir",
          stampDir,
          "--step-id",
          "unit",
          "--parser",
          "node",
          "--min-tests",
          "1",
          "--cmd",
          cmdA,
          "--format",
          "json",
        ]),
      );
      assert.equal(exactPlan.resumeHit, true);

      // 5. Mismatched step-id, cmd, parser, or min-tests -> MUST be false
      const wrongStep = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--repo",
          dir,
          "--resume",
          "--stamp-dir",
          stampDir,
          "--step-id",
          "integration",
          "--parser",
          "node",
          "--min-tests",
          "1",
          "--cmd",
          cmdA,
          "--format",
          "json",
        ]),
      );
      assert.equal(wrongStep.resumeHit, false);

      const wrongCmd = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--repo",
          dir,
          "--resume",
          "--stamp-dir",
          stampDir,
          "--step-id",
          "unit",
          "--parser",
          "node",
          "--min-tests",
          "1",
          "--cmd",
          `"${process.execPath}" --test "${okTest}" --test-name-pattern foo`,
          "--format",
          "json",
        ]),
      );
      assert.equal(wrongCmd.resumeHit, false);

      const wrongParser = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--repo",
          dir,
          "--resume",
          "--stamp-dir",
          stampDir,
          "--step-id",
          "unit",
          "--parser",
          "vitest",
          "--min-tests",
          "1",
          "--cmd",
          cmdA,
          "--format",
          "json",
        ]),
      );
      assert.equal(wrongParser.resumeHit, false);

      const higherMinTests = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--repo",
          dir,
          "--resume",
          "--stamp-dir",
          stampDir,
          "--step-id",
          "unit",
          "--parser",
          "node",
          "--min-tests",
          "5",
          "--cmd",
          cmdA,
          "--format",
          "json",
        ]),
      );
      assert.equal(higherMinTests.resumeHit, false);

      // 6. Expired TTL (backdated passedAt in stamp file) -> MUST be false
      const stampObj = JSON.parse(readFileSync(cleanExec.stampWritten, "utf8"));
      stampObj.passedAt = new Date(Date.now() - 100_000 * 1000).toISOString();
      writeFileSync(cleanExec.stampWritten, JSON.stringify(stampObj, null, 2), "utf8");

      const expiredPlan = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--repo",
          dir,
          "--resume",
          "--stamp-dir",
          stampDir,
          "--step-id",
          "unit",
          "--parser",
          "node",
          "--min-tests",
          "1",
          "--cmd",
          cmdA,
          "--format",
          "json",
        ]),
      );
      assert.equal(expiredPlan.resumeHit, false);
    } finally {
      rmSync(externalLogs, { recursive: true, force: true });
    }
  });
});

test("harness-gate preserves exact 128+sigNum commandExitCode, blocks pass stamps when child catches SIGTERM during parent fatal signal, and exits 130/143 without --heavy-slot (P0-02)", async () => {
  if (process.platform === "win32") {
    return;
  }

  const { signalExitCode } = await import(HARNESS_GATE_URL);
  assert.equal(signalExitCode("SIGHUP"), 129);
  assert.equal(signalExitCode("SIGINT"), 130);
  assert.equal(signalExitCode("SIGKILL"), 137);
  assert.equal(signalExitCode("SIGSEGV"), 139);
  assert.equal(signalExitCode("SIGTERM"), 143);

  const dir = mkdtempSync(join(tmpdir(), "hg-p0-02-"));
  const externalLogs = mkdtempSync(join(tmpdir(), "hg-p0-02-logs-"));
  try {
    // (a) Child killed by SIGKILL -> commandExitCode === 137; child killed by SIGTERM -> commandExitCode === 143
    const sigkillRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      externalLogs,
      "--parser",
      "none",
      "--min-tests",
      "0",
      "--cmd",
      `"${process.execPath}" -e "process.kill(process.pid, 'SIGKILL')"`,
      "--format",
      "json",
    ]);
    assert.equal(sigkillRes.status, 1, sigkillRes.stdout + sigkillRes.stderr);
    const sigkillData = parseJsonStdout(sigkillRes);
    assert.equal(sigkillData.ok, false);
    assert.equal(sigkillData.commandExitCode, 137);

    const sigtermChildRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      externalLogs,
      "--parser",
      "none",
      "--min-tests",
      "0",
      "--cmd",
      `"${process.execPath}" -e "process.kill(process.pid, 'SIGTERM')"`,
      "--format",
      "json",
    ]);
    assert.equal(sigtermChildRes.status, 1);
    const sigtermChildData = parseJsonStdout(sigtermChildRes);
    assert.equal(sigtermChildData.ok, false);
    assert.equal(sigtermChildData.commandExitCode, 143);

    // (b) Child catching SIGTERM and exiting 0 with fake pass output during parent fatal signal
    // MUST NOT produce ok: true or write a pass stamp
    initGitRepo(dir);
    const readyFile = join(dir, "ready");
    const trapChild = join(dir, "trap-child.mjs");
    writeFileSync(
      trapChild,
      `import { writeFileSync } from "node:fs";
process.on("SIGTERM", () => {
  process.stdout.write("\\u2139 tests 1\\n\\u2139 pass 1\\n\\u2139 fail 0\\n");
  process.exit(0);
});
writeFileSync(process.argv[2], "ready", "utf8");
setTimeout(() => {}, 30_000);
`,
      "utf8",
    );
    git(dir, "add", "trap-child.mjs");
    git(dir, "commit", "-m", "add trap child");
    const stampDir = join(dir, ".stamps");
    mkdirSync(stampDir, { recursive: true });

    const gateProc = spawn(
      process.execPath,
      [
        HARNESS_GATE,
        "--repo",
        dir,
        "--log-dir",
        externalLogs,
        "--stamp-dir",
        stampDir,
        "--drain-ms",
        "200",
        "--cmd",
        `"${process.execPath}" "${trapChild}" "${readyFile}"`,
        "--format",
        "json",
      ],
      { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
    );
    const stdoutChunks = [];
    gateProc.stdout.on("data", (c) => stdoutChunks.push(c));
    const exitP = new Promise((r, rej) => {
      gateProc.on("error", rej);
      gateProc.on("close", (code, sig) => r({ code, sig }));
    });
    await waitForFile(readyFile, 5000);
    // Remove readyFile so working tree would be clean if a stamp were erroneously attempted
    rmSync(readyFile, { force: true });
    gateProc.kill("SIGTERM");
    const exitInfo = await exitP;
    assert.equal(exitInfo.code, 143, `Expected 143 on SIGTERM, got code=${exitInfo.code}, sig=${exitInfo.sig}`);
    const outText = Buffer.concat(stdoutChunks).toString("utf8");
    assert.ok(!/"ok"\s*:\s*true/.test(outText), `Must not emit ok:true on fatal signal: ${outText}`);
    assert.deepEqual(readdirSync(stampDir), [], "Must not write pass stamp when fatally signaled");

    // (c) Non---heavy-slot SIGINT exits 130 and SIGTERM exits 143
    for (const [sig, expectedCode] of [
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ]) {
      const rf = join(dir, `ready-${sig}`);
      const proc = spawn(
        process.execPath,
        [
          HARNESS_GATE,
          "--repo",
          dir,
          "--log-dir",
          externalLogs,
          "--drain-ms",
          "200",
          "--parser",
          "none",
          "--min-tests",
          "0",
          "--cmd",
          `"${process.execPath}" "${trapChild}" "${rf}"`,
          "--format",
          "json",
        ],
        { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
      );
      const pExit = new Promise((r, rej) => {
        proc.on("error", rej);
        proc.on("close", (code, s) => r({ code, s }));
      });
      await waitForFile(rf, 5000);
      proc.kill(sig);
      const info = await pExit;
      assert.equal(info.code, expectedCode, `Non---heavy-slot ${sig} must exit ${expectedCode}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(externalLogs, { recursive: true, force: true });
  }
});

test("parseGoTests handles mixed multi-package [no test files], go test -json terminal leaf events, parent-only subtest guard, and Go Stage 1 RE2/space/slash escaping (P0-04)", async () => {
  const { parseGoTests, parseExecutedTests, buildStage1Plan } = await import(HARNESS_GATE_URL);

  // 1. Mixed multi-package verbose run: pkgA has [no test files], pkgB runs 2 tests -> MUST return 2 (not 0)
  const mixedVerbose = [
    "?   \texample.com/pkg/empty\t[no test files]",
    "=== RUN   TestAdd",
    "--- PASS: TestAdd (0.00s)",
    "=== RUN   TestSub",
    "--- PASS: TestSub (0.00s)",
    "PASS",
    "ok  \texample.com/pkg/math\t0.004s",
  ].join("\n");
  assert.deepEqual(parseGoTests(mixedVerbose), { parser: "go", executedTests: 2 });

  // 2. Mixed multi-package go test -json: pkgA [no test files], pkgB has top-level + parent with 2 subtests -> 3 leaf tests
  const mixedJson = [
    JSON.stringify({ Action: "output", Package: "example.com/empty", Output: "?   \texample.com/empty\t[no test files]\n" }),
    JSON.stringify({ Action: "skip", Package: "example.com/empty" }),
    JSON.stringify({ Action: "run", Package: "example.com/math", Test: "TestAdd" }),
    JSON.stringify({ Action: "pass", Package: "example.com/math", Test: "TestAdd" }),
    JSON.stringify({ Action: "run", Package: "example.com/math", Test: "TestVat" }),
    JSON.stringify({ Action: "run", Package: "example.com/math", Test: "TestVat/half_up" }),
    JSON.stringify({ Action: "pass", Package: "example.com/math", Test: "TestVat/half_up" }),
    JSON.stringify({ Action: "run", Package: "example.com/math", Test: "TestVat/zero" }),
    JSON.stringify({ Action: "pass", Package: "example.com/math", Test: "TestVat/zero" }),
    JSON.stringify({ Action: "pass", Package: "example.com/math", Test: "TestVat" }),
    JSON.stringify({ Action: "pass", Package: "example.com/math" }),
  ].join("\n");
  assert.deepEqual(parseGoTests(mixedJson), { parser: "go", executedTests: 3 });

  // 3. Parent-only pass when subtest -run filter is active MUST NOT prove subtest ran (executedTests === 0)
  const parentOnlyJson = [
    JSON.stringify({ Action: "run", Package: "example.com/math", Test: "TestVat" }),
    JSON.stringify({ Action: "pass", Package: "example.com/math", Test: "TestVat" }),
    JSON.stringify({ Action: "pass", Package: "example.com/math" }),
  ].join("\n");
  assert.deepEqual(
    parseExecutedTests(parentOnlyJson, "go", {
      cmd: "go test -json -count=1 ./pkg/math -run ^TestVat$/^nonexistent$",
    }),
    { parser: "go", executedTests: 0 },
  );

  // Same parent-only check end-to-end via CLI -> exits 7 (--min-tests 1) instead of false green 0!
  withTempDir("hg-go-sub-", (dir) => {
    const goRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--parser",
      "go",
      "--min-tests",
      "1",
      "--cmd",
      `"${process.execPath}" -e "console.log(JSON.stringify({Action:'pass',Package:'example/p',Test:'TestVat'}))" -- -run "^TestVat$/^missing$"`,
      "--format",
      "json",
    ]);
    assert.equal(goRes.status, 7, `Parent-only pass for subtest filter must exit 7: ${goRes.stdout}`);
    assert.equal(parseJsonStdout(goRes).executedTests, 0);
  });

  // 4. All packages genuinely [no test files] -> still returns 0
  assert.deepEqual(parseGoTests("?   \texample.com/empty\t[no test files]\n"), {
    parser: "go",
    executedTests: 0,
  });

  // 5. Go Stage 1 -run escapes RE2 metacharacters, spaces -> _, and cleans stray slashes
  const goEscPlan = buildStage1Plan({
    failedTests: [
      {
        runner: "go",
        packageName: "./pkg/price",
        name: "TestFormat/price (USD) [a|b] +$1.00",
        testId: "./pkg/price::TestFormat/price (USD) [a|b] +$1.00",
      },
      {
        runner: "go",
        packageName: "./pkg/price",
        name: "TestSlash//nested/",
        testId: "./pkg/price::TestSlash//nested/",
      },
    ],
  });
  // Go Stage 1 commands include -json for structured execution parsing
  assert.deepEqual(goEscPlan.plans[0].commands, [
    [
      "go",
      "test",
      "-json",
      "-count=1",
      "-failfast",
      "./pkg/price",
      "-run",
      "^TestFormat$/^price_\\(USD\\)_\\[a\\|b\\]_\\+\\$1\\.00$",
    ],
    ["go", "test", "-json", "-count=1", "-failfast", "./pkg/price", "-run", "^TestSlash$/^nested$"],
  ]);
});

test("harness-gate auto-mode parses Playwright list/line, JSON, JUnit, and zero-test outputs (P0-04)", () => {
  withTempDir("hg-pw-parse-", (dir) => {
    const cases = [
      {
        label: "list summary",
        output: "Running 4 tests using 2 workers\n\n  4 passed (2.3s)\n",
        expected: 4,
        exitCode: 0,
      },
      {
        label: "line summary with flaky",
        output: "  1 flaky\n  3 passed (15.4s)\n",
        expected: 4,
        exitCode: 0,
      },
      {
        label: "json reporter",
        output: JSON.stringify({
          config: { rootDir: "/tmp" },
          suites: [],
          stats: { expected: 5, unexpected: 0, flaky: 1, skipped: 2 },
        }),
        expected: 6,
        exitCode: 0,
      },
      {
        label: "junit reporter stdout",
        output: `<testsuites tests="3"><testsuite name="e2e"><testcase classname="e2e/login.spec.ts" name="logs in" time="0.5"/><testcase classname="e2e/login.spec.ts" name="logs out" time="0.3"/><testcase classname="e2e/login.spec.ts" name="skipped" time="0"><skipped/></testcase></testsuite></testsuites>\n`,
        expected: 2,
        exitCode: 0,
      },
      {
        label: "all skipped fails closed exit 7",
        output: "  3 skipped (0.5s)\n",
        expected: 0,
        exitCode: 7,
      },
      {
        label: "no tests found fails closed exit 7",
        output: "Error: No tests found.\n",
        expected: 0,
        exitCode: 7,
      },
    ];

    for (const c of cases) {
      const b64 = Buffer.from(c.output, "utf8").toString("base64");
      const res = runNodeScript(HARNESS_GATE, [
        "--repo",
        dir,
        "--log-dir",
        join(dir, "logs"),
        "--parser",
        "auto",
        "--min-tests",
        "1",
        "--cmd",
        `"${process.execPath}" -e "process.stdout.write(Buffer.from('${b64}','base64').toString('utf8'))"`,
        "--format",
        "json",
      ]);
      assert.equal(res.status, c.exitCode, `${c.label}: ${res.stdout} ${res.stderr}`);
      const data = parseJsonStdout(res);
      assert.equal(data.parser, "playwright", c.label);
      assert.equal(data.executedTests, c.expected, c.label);
    }
  });
});

test("pytest Stage 1 pre-checks non-empty .pytest_cache/v/cache/lastfailed and handles exit 5 (NO_TESTS_COLLECTED) by widening instead of exit 7 (P0-04)", async () => {
  const { buildStage1Plan, isPytestLastFailedCacheNonEmpty, evaluateStage1Exit } = await import(GATE_RESUME_URL);

  withTempDir("hg-pytest-exit5-", (dir) => {
    const cacheDir = join(dir, ".pytest_cache", "v", "cache");
    mkdirSync(cacheDir, { recursive: true });
    const lfPath = join(cacheDir, "lastfailed");

    // 1. Empty {} cache MUST NOT trigger --lf --lfnf=none
    writeFileSync(lfPath, "{}\n", "utf8");
    assert.equal(isPytestLastFailedCacheNonEmpty(lfPath), false);
    const emptyPlan = buildStage1Plan({
      failedTests: [],
      runner: "pytest",
      pytestLastFailedFile: lfPath,
    });
    assert.equal(emptyPlan.hasFailedTests, false);
    assert.equal(emptyPlan.widenToFullSuite, true);
    assert.deepEqual(emptyPlan.plans, []);

    // 2. Non-empty lastfailed cache -> triggers --lf --lfnf=none -x with widenOnExitCodes: [5]
    writeFileSync(lfPath, JSON.stringify({ "tests/test_vat.py::test_round": true }), "utf8");
    assert.equal(isPytestLastFailedCacheNonEmpty(lfPath), true);
    const validPlan = buildStage1Plan({
      failedTests: [],
      runner: "pytest",
      repoDir: dir,
    });
    assert.equal(validPlan.hasFailedTests, true);
    assert.deepEqual(validPlan.plans[0].commands, [["pytest", "--lf", "--lfnf=none", "-x"]]);
    assert.deepEqual(validPlan.plans[0].widenOnExitCodes, [5]);

    // 3. evaluateStage1Exit explicitly maps pytest exit 5 to widen_to_full_suite (not pass, not exit 7)
    const exit5Decision = evaluateStage1Exit({
      runner: "pytest",
      exitCode: 5,
      executedTests: 0,
      minExpectedTests: 1,
    });
    assert.equal(exit5Decision.ok, false);
    assert.equal(exit5Decision.action, "widen");
    assert.equal(exit5Decision.widenToFullSuite, true);
    assert.equal(exit5Decision.exitCode, 5);

    // 4. harness-gate CLI executing pytest command that exits 5 emits exit 5 + widenToFullSuite: true (NOT exit 7, NOT exit 0)
    const cliRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--runner",
      "pytest",
      "--parser",
      "pytest",
      "--min-tests",
      "1",
      "--cmd",
      `"${process.execPath}" -e "console.log('collected 0 items\\nno tests ran in 0.01s'); process.exit(5)"`,
      "--format",
      "json",
    ]);
    assert.equal(cliRes.status, 5, cliRes.stdout + cliRes.stderr);
    const cliData = parseJsonStdout(cliRes);
    assert.equal(cliData.ok, false);
    assert.equal(cliData.exitCode, 5);
    assert.equal(cliData.widenToFullSuite, true);
    assert.equal(cliData.stage1Action, "widen");
  });
});

test("withGateStateLock serializes concurrent .gate-state.json read-modify-write updates, recovers stale locks, and cleans up on throw", async () => {
  const { withGateStateLock } = await import(GATE_RESUME_URL);
  const { withGateStateLock: reexportedLock } = await import(HARNESS_GATE_URL);
  assert.equal(withGateStateLock, reexportedLock);

  const dir = mkdtempSync(join(tmpdir(), "hg-state-lock-"));
  const externalLogs = mkdtempSync(join(tmpdir(), "hg-state-lock-logs-"));
  try {
    const stateFile = join(dir, ".gate-state.json");
    const lockDir = `${stateFile}.lock`;

    // 1. Stale dead-PID lockdir is atomically reclaimed
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(
      join(lockDir, "owner.json"),
      JSON.stringify({ pid: 999_999_999, hostname: hostname(), acquiredAtMs: Date.now() }),
      "utf8",
    );
    let ranInside = false;
    await withGateStateLock(stateFile, async () => {
      ranInside = true;
      assert.equal(existsSync(lockDir), true);
    });
    assert.equal(ranInside, true);
    assert.equal(existsSync(lockDir), false, "Lock dir must be cleaned up after callback");

    // 2. Stale age lockdir from a foreign host fails closed by default (C-18 host-local safety)
    //    and is only reclaimed when allowForeignHostReclaim: true is explicitly opted in
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(
      join(lockDir, "owner.json"),
      JSON.stringify({ pid: 12345, hostname: "remote-stale-host.invalid", acquiredAtMs: Date.now() - 60_000 }),
      "utf8",
    );
    await assert.rejects(
      () => withGateStateLock(stateFile, async () => {}, { staleMs: 500, timeoutMs: 250 }),
      /foreign-host/i,
    );
    assert.equal(existsSync(lockDir), true, "Foreign-host lock dir must not be deleted by default");
    await withGateStateLock(
      stateFile,
      async () => {
        assert.equal(existsSync(lockDir), true);
      },
      { staleMs: 500, allowForeignHostReclaim: true },
    );
    assert.equal(existsSync(lockDir), false);

    // 3. Exception inside callback still releases lockdir cleanly
    await assert.rejects(
      () =>
        withGateStateLock(stateFile, async () => {
          throw new Error("boom");
        }),
      /boom/,
    );
    assert.equal(existsSync(lockDir), false, "Lock dir must be removed in finally on throw");

    // 4. End-to-end: 8 concurrent harness-gate processes updating the same .gate-state.json lose 0 steps
    const stepIds = Array.from({ length: 8 }, (_, idx) => `parallel-step-${idx + 1}`);
    const results = await Promise.all(
      stepIds.map((stepId) =>
        runNodeScriptAsync(HARNESS_GATE, [
          "--repo",
          dir,
          "--log-dir",
          externalLogs,
          "--state-file",
          stateFile,
          "--step-id",
          stepId,
          "--parser",
          "none",
          "--min-tests",
          "0",
          "--cmd",
          `"${process.execPath}" -e "setTimeout(() => {}, 20)"`,
          "--format",
          "json",
        ]),
      ),
    );
    for (let i = 0; i < results.length; i += 1) {
      assert.equal(results[i].status, 0, `${stepIds[i]} failed: ${results[i].stdout} ${results[i].stderr}`);
    }
    assert.equal(existsSync(lockDir), false, "No leftover lockdir after concurrent updates");
    const persisted = JSON.parse(readFileSync(stateFile, "utf8"));
    for (const stepId of stepIds) {
      assert.ok(persisted.steps[stepId], `Lost concurrent update for ${stepId}`);
      assert.equal(persisted.steps[stepId].status, "pass");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(externalLogs, { recursive: true, force: true });
  }
});

test("floor-guard JUnit strips comments/CDATA/system-out/system-err and preserves duplicate testcase multiplicity (P0-04)", () => {
  withTempDir("fg-junit-harden-", (dir) => {
    const baseXml = join(dir, "base.junit.xml");
    const spoofedHeadXml = join(dir, "spoofed-head.junit.xml");
    const dupBaseXml = join(dir, "dup-base.junit.xml");
    const dupDroppedXml = join(dir, "dup-dropped.junit.xml");
    const dupMatchingXml = join(dir, "dup-matching.junit.xml");

    writeFileSync(
      baseXml,
      `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="s">
    <testcase classname="auth" name="enforces_tenant_scope" />
    <testcase classname="auth" name="rejects_expired_token" />
  </testsuite>
</testsuites>
`,
      "utf8",
    );

    // Head drops auth::enforces_tenant_scope, but attempts to spoof it in comment, CDATA, system-out, and system-err
    writeFileSync(
      spoofedHeadXml,
      `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="s">
    <!-- <testcase classname="auth" name="enforces_tenant_scope" /> -->
    <testcase classname="auth" name="rejects_expired_token">
      <system-out><![CDATA[<testcase classname="auth" name="enforces_tenant_scope" />]]></system-out>
      <system-err><testcase classname="auth" name="enforces_tenant_scope" /></system-err>
    </testcase>
  </testsuite>
</testsuites>
`,
      "utf8",
    );

    const spoofRes = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      baseXml,
      "--head-report",
      spoofedHeadXml,
      "--format",
      "json",
    ]);
    assert.equal(spoofRes.status, 1, spoofRes.stdout + spoofRes.stderr);
    const spoofData = parseJsonStdout(spoofRes);
    assert.deepEqual(spoofData.tier1.droppedIds, ["auth::enforces_tenant_scope"]);

    // Duplicate testcase names must preserve multiplicity (#2, #3)
    writeFileSync(
      dupBaseXml,
      `<testsuites><testsuite name="s">
        <testcase classname="auth" name="check" />
        <testcase classname="auth" name="check" />
        <testcase classname="auth" name="check" />
      </testsuite></testsuites>\n`,
      "utf8",
    );
    writeFileSync(
      dupDroppedXml,
      `<testsuites><testsuite name="s">
        <testcase classname="auth" name="check" />
        <testcase classname="auth" name="check" />
      </testsuite></testsuites>\n`,
      "utf8",
    );
    writeFileSync(
      dupMatchingXml,
      `<testsuites><testsuite name="s">
        <testcase classname="auth" name="check" />
        <testcase classname="auth" name="check" />
        <testcase classname="auth" name="check" />
      </testsuite></testsuites>\n`,
      "utf8",
    );

    const dupDropRes = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      dupBaseXml,
      "--head-report",
      dupDroppedXml,
      "--format",
      "json",
    ]);
    assert.equal(dupDropRes.status, 1, dupDropRes.stdout + dupDropRes.stderr);
    const dupDropData = parseJsonStdout(dupDropRes);
    assert.equal(dupDropData.tier1.baseCount, 3);
    assert.equal(dupDropData.tier1.headCount, 2);
    assert.deepEqual(dupDropData.tier1.droppedIds, ["auth::check#3"]);

    const dupMatchRes = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      dupBaseXml,
      "--head-report",
      dupMatchingXml,
      "--format",
      "json",
    ]);
    assert.equal(dupMatchRes.status, 0, dupMatchRes.stdout + dupMatchRes.stderr);
    assert.deepEqual(parseJsonStdout(dupMatchRes).tier1.droppedIds, []);
  });
});

test("floor-guard Quality-change trailer supports optional scope/ID binding and emits honest approvalNote (P1-08)", () => {
  const EXPECTED_NOTE =
    "Trailer records rationale only; enforce owner approval via branch rulesets / CODEOWNERS";

  withTempDir("fg-p1-08-", (dir) => {
    initGitRepo(dir);
    writeFileSync(join(dir, "f.txt"), "v1\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "base");

    const baseCtrf = join(dir, "base.ctrf.json");
    const headDropOne = join(dir, "head-drop-one.ctrf.json");
    const headDropTwo = join(dir, "head-drop-two.ctrf.json");
    writeFileSync(
      baseCtrf,
      JSON.stringify({
        results: {
          tests: [
            { name: "auth::old_v1", status: "passed" },
            { name: "billing::rounds_half_up", status: "passed" },
          ],
        },
      }),
      "utf8",
    );
    writeFileSync(
      headDropOne,
      JSON.stringify({
        results: {
          tests: [{ name: "billing::rounds_half_up", status: "passed" }],
        },
      }),
      "utf8",
    );
    writeFileSync(
      headDropTwo,
      JSON.stringify({
        results: {
          tests: [{ name: "other::new_test", status: "passed" }],
        },
      }),
      "utf8",
    );

    // Scoped trailer covering ONLY auth::old_v1
    writeFileSync(join(dir, "f.txt"), "v2\n", "utf8");
    git(dir, "add", ".");
    git(
      dir,
      "commit",
      "-m",
      "refactor: remove v1 auth\n\nQuality-change(auth::old_v1): v1 auth retired",
    );

    // Dropping only auth::old_v1 -> passes with approvalNote
    const coveredRes = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--base-report",
      baseCtrf,
      "--head-report",
      headDropOne,
      "--quality-change-trailer",
      "--format",
      "json",
    ]);
    assert.equal(coveredRes.status, 0, coveredRes.stdout + coveredRes.stderr);
    const coveredData = parseJsonStdout(coveredRes);
    assert.equal(coveredData.ok, true);
    assert.equal(coveredData.approvalNote, EXPECTED_NOTE);
    assert.equal(coveredData.tier1.approvalNote, EXPECTED_NOTE);
    assert.equal(coveredData.tier1.qualityChangeScopeBound, true);
    assert.deepEqual(coveredData.tier1.uncoveredDroppedIds, []);

    // Dropping BOTH auth::old_v1 and billing::rounds_half_up -> fails because billing::rounds_half_up is uncovered!
    const uncoveredRes = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--base-report",
      baseCtrf,
      "--head-report",
      headDropTwo,
      "--quality-change-trailer",
      "--format",
      "json",
    ]);
    assert.equal(uncoveredRes.status, 1, uncoveredRes.stdout + uncoveredRes.stderr);
    const uncoveredData = parseJsonStdout(uncoveredRes);
    assert.equal(uncoveredData.ok, false);
    assert.equal(uncoveredData.approvalNote, EXPECTED_NOTE);
    assert.equal(uncoveredData.tier1.approvalNote, EXPECTED_NOTE);
    assert.deepEqual(uncoveredData.tier1.uncoveredDroppedIds, ["billing::rounds_half_up"]);

    // Wildcard scoped trailer Quality-change(auth::*, billing::*): covers both
    writeFileSync(join(dir, "f.txt"), "v3\n", "utf8");
    git(dir, "add", ".");
    git(
      dir,
      "commit",
      "-m",
      "refactor: retire legacy suites\n\nQuality-change(auth::*, billing::*): both retired",
    );
    const wildcardRes = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--base-report",
      baseCtrf,
      "--head-report",
      headDropTwo,
      "--quality-change-trailer",
      "--format",
      "json",
    ]);
    assert.equal(wildcardRes.status, 0, wildcardRes.stdout + wildcardRes.stderr);
    const wildcardData = parseJsonStdout(wildcardRes);
    assert.equal(wildcardData.ok, true);
    assert.equal(wildcardData.approvalNote, EXPECTED_NOTE);
  });
});

test("harness-gate --plan --resume honors recorded --stamp-ttl-sec without default 86400 shadowing and enforces stricter Math.min TTL bound (P1-1)", () => {
  withTempDir("hg-p1-1-", (dir) => {
    initGitRepo(dir);
    const okTest = join(dir, "ok.test.mjs");
    writeFileSync(okTest, `import test from "node:test";\ntest("ok", () => {});\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const stampDir = join(dir, ".stamps");
    const externalLogs = mkdtempSync(join(tmpdir(), "hg-p1-1-logs-"));
    try {
      const gateCmd = `"${process.execPath}" --test "${okTest}"`;
      const execRes = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--repo",
          dir,
          "--log-dir",
          externalLogs,
          "--stamp-dir",
          stampDir,
          "--stamp-ttl-sec",
          "60",
          "--cmd",
          gateCmd,
          "--format",
          "json",
        ]),
      );
      assert.equal(execRes.ok, true);
      assert.ok(execRes.stampWritten && existsSync(execRes.stampWritten));

      // Backdate stamp passedAt by 120s (> 60s recorded ttlSeconds, < 86400s default)
      const stampObj = JSON.parse(readFileSync(execRes.stampWritten, "utf8"));
      assert.equal(stampObj.ttlSeconds, 60);
      stampObj.passedAt = new Date(Date.now() - 120 * 1000).toISOString();
      writeFileSync(execRes.stampWritten, JSON.stringify(stampObj, null, 2), "utf8");

      // Default --plan --resume (WITHOUT repeating --stamp-ttl-sec) MUST expire using recorded 60s TTL
      const planDefault = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--resume",
          "--repo",
          dir,
          "--stamp-dir",
          stampDir,
          "--cmd",
          gateCmd,
          "--format",
          "json",
        ]),
      );
      assert.equal(planDefault.resumeHit, false);
      assert.equal(planDefault.resumeReason, "stamp_expired");

      // Explicit looser --stamp-ttl-sec 86400 MUST NOT loosen a stricter recorded 60s TTL (Math.min)
      const planLooser = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--resume",
          "--repo",
          dir,
          "--stamp-dir",
          stampDir,
          "--stamp-ttl-sec",
          "86400",
          "--cmd",
          gateCmd,
          "--format",
          "json",
        ]),
      );
      assert.equal(planLooser.resumeHit, false);
      assert.equal(planLooser.resumeReason, "stamp_expired");

      // Conversely, a looser recorded 86400s TTL with a stricter caller --stamp-ttl-sec 60 MUST expire
      stampObj.ttlSeconds = 86400;
      writeFileSync(execRes.stampWritten, JSON.stringify(stampObj, null, 2), "utf8");
      const planStricter = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--resume",
          "--repo",
          dir,
          "--stamp-dir",
          stampDir,
          "--stamp-ttl-sec",
          "60",
          "--cmd",
          gateCmd,
          "--format",
          "json",
        ]),
      );
      assert.equal(planStricter.resumeHit, false);
      assert.equal(planStricter.resumeReason, "stamp_expired");
    } finally {
      rmSync(externalLogs, { recursive: true, force: true });
    }
  });
});

test("Stage 2 .gate-state.json persists parser/minTests/executedTests and rejects --parser none or raised --min-tests on reuse (P1-2)", async () => {
  const { canReuseStep, evaluateStepReuse } = await import(GATE_RESUME_URL);

  const nowMs = Date.parse("2026-12-07T18:00:00Z");
  const goodRec = {
    inputDigest: "dig1",
    status: "pass",
    exitCode: 0,
    retried: false,
    stochastic: false,
    requestedParser: "node",
    parser: "node",
    minTests: 1,
    executedTests: 2,
    cachedAt: "2026-12-07T17:50:00Z",
    ttlSeconds: 3600,
    hostFingerprint: "darwin-arm64|node22",
  };
  const baseCheck = {
    inputDigest: "dig1",
    hostFingerprint: "darwin-arm64|node22",
    requestedParser: "node",
    minTests: 1,
    nowMs,
  };
  assert.equal(canReuseStep(goodRec, baseCheck), true);
  assert.equal(evaluateStepReuse(goodRec, baseCheck).reason, null);
  assert.equal(evaluateStepReuse({ ...goodRec, parser: "none" }, baseCheck).reusable, false);
  assert.equal(evaluateStepReuse({ ...goodRec, parser: "none" }, baseCheck).reason, "unstructured_parser_none");
  assert.equal(evaluateStepReuse(goodRec, { ...baseCheck, requestedParser: "none" }).reusable, false);
  assert.equal(evaluateStepReuse({ ...goodRec, executedTests: 0 }, baseCheck).reusable, false);
  assert.equal(evaluateStepReuse(goodRec, { ...baseCheck, minTests: 3 }).reusable, false);
  assert.equal(evaluateStepReuse(goodRec, { ...baseCheck, requestedParser: "vitest" }).reason, "parser_mismatch");

  withTempDir("hg-p1-2-", (dir) => {
    initGitRepo(dir);
    const okTest = join(dir, "ok.test.mjs");
    writeFileSync(okTest, `import test from "node:test";\ntest("ok", () => {});\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const stateFile = join(dir, ".gate-state.json");
    const externalLogs = mkdtempSync(join(tmpdir(), "hg-p1-2-logs-"));
    try {
      // (a) --parser none --min-tests 0 persisted to .gate-state.json MUST yield stepReuse.reusable === false
      const noopCmd = `"${process.execPath}" -e "console.log('noop')"`;
      const noopExec = runNodeScript(HARNESS_GATE, [
        "--repo",
        dir,
        "--log-dir",
        externalLogs,
        "--state-file",
        stateFile,
        "--step-id",
        "noop",
        "--parser",
        "none",
        "--min-tests",
        "0",
        "--cmd",
        noopCmd,
        "--format",
        "json",
      ]);
      assert.equal(noopExec.status, 0, noopExec.stdout + noopExec.stderr);
      const stateAfterNoop = JSON.parse(readFileSync(stateFile, "utf8"));
      assert.equal(stateAfterNoop.steps.noop.requestedParser, "none");
      assert.equal(stateAfterNoop.steps.noop.parser, "none");
      assert.equal(stateAfterNoop.steps.noop.minTests, 0);
      assert.equal(stateAfterNoop.steps.noop.executedTests, null);

      const noopResume = parseJsonStdout(
        runNodeScript(GATE_RESUME, [
          "--resume-plan",
          "--repo",
          dir,
          "--state-file",
          stateFile,
          "--step-id",
          "noop",
          "--parser",
          "none",
          "--min-tests",
          "0",
          "--cmd",
          noopCmd,
          "--format",
          "json",
        ]),
      );
      assert.equal(noopResume.stepReuse.reusable, false);
      assert.equal(noopResume.stepReuse.reason, "unstructured_parser_none");

      const noopPlan = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--resume",
          "--repo",
          dir,
          "--state-file",
          stateFile,
          "--step-id",
          "noop",
          "--parser",
          "none",
          "--min-tests",
          "0",
          "--cmd",
          noopCmd,
          "--format",
          "json",
        ]),
      );
      assert.equal(noopPlan.stepReuse.reusable, false);

      // (b) Structured passing test step is reusable at matching parser/minTests, invalidated when --min-tests raised or --parser changed
      const testCmd = `"${process.execPath}" --test "${okTest}"`;
      const passExec = runNodeScript(HARNESS_GATE, [
        "--repo",
        dir,
        "--log-dir",
        externalLogs,
        "--state-file",
        stateFile,
        "--step-id",
        "unit",
        "--parser",
        "node",
        "--min-tests",
        "1",
        "--cmd",
        testCmd,
        "--format",
        "json",
      ]);
      assert.equal(passExec.status, 0, passExec.stdout + passExec.stderr);
      const stateAfterPass = JSON.parse(readFileSync(stateFile, "utf8"));
      assert.equal(stateAfterPass.steps.unit.requestedParser, "node");
      assert.equal(stateAfterPass.steps.unit.parser, "node");
      assert.equal(stateAfterPass.steps.unit.minTests, 1);
      assert.equal(stateAfterPass.steps.unit.executedTests, 1);

      const matchResume = parseJsonStdout(
        runNodeScript(GATE_RESUME, [
          "--resume-plan",
          "--repo",
          dir,
          "--state-file",
          stateFile,
          "--step-id",
          "unit",
          "--parser",
          "node",
          "--min-tests",
          "1",
          "--cmd",
          testCmd,
          "--format",
          "json",
        ]),
      );
      assert.equal(matchResume.stepReuse.reusable, true);

      const raisedMinResume = parseJsonStdout(
        runNodeScript(GATE_RESUME, [
          "--resume-plan",
          "--repo",
          dir,
          "--state-file",
          stateFile,
          "--step-id",
          "unit",
          "--parser",
          "node",
          "--min-tests",
          "2",
          "--cmd",
          testCmd,
          "--format",
          "json",
        ]),
      );
      assert.equal(raisedMinResume.stepReuse.reusable, false);

      const raisedMinPlan = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--resume",
          "--repo",
          dir,
          "--state-file",
          stateFile,
          "--step-id",
          "unit",
          "--parser",
          "node",
          "--min-tests",
          "2",
          "--cmd",
          testCmd,
          "--format",
          "json",
        ]),
      );
      assert.equal(raisedMinPlan.stepReuse.reusable, false);

      const wrongParserResume = parseJsonStdout(
        runNodeScript(GATE_RESUME, [
          "--resume-plan",
          "--repo",
          dir,
          "--state-file",
          stateFile,
          "--step-id",
          "unit",
          "--parser",
          "vitest",
          "--min-tests",
          "1",
          "--cmd",
          testCmd,
          "--format",
          "json",
        ]),
      );
      assert.equal(wrongParserResume.stepReuse.reusable, false);
      assert.equal(wrongParserResume.stepReuse.reason, "parser_mismatch");
    } finally {
      rmSync(externalLogs, { recursive: true, force: true });
    }
  });
});

test("runPlanMode sets stampPath=null when proofKey is null (P1-3) and excludes logDir/stateFile/lock from clean-tree check (P2-7a)", () => {
  withTempDir("hg-p1-3-p2-7a-", (dir) => {
    initGitRepo(dir);
    const okTest = join(dir, "ok.test.mjs");
    writeFileSync(okTest, `import test from "node:test";\ntest("ok", () => {});\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const stampDir = join(dir, ".stamps");
    const logDir = join(dir, ".gate-logs");
    const stateFile = join(dir, ".gate-state.json");

    // P1-3: --plan without --cmd yields proofKey: null and stampPath: null
    const noCmdPlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--plan",
        "--resume",
        "--repo",
        dir,
        "--stamp-dir",
        stampDir,
        "--format",
        "json",
      ]),
    );
    assert.equal(noCmdPlan.proofKey, null);
    assert.equal(noCmdPlan.stampPath, null);
    assert.equal(noCmdPlan.resumeHit, false);

    // P2-7a: Exec writing in-repo logDir, stateFile, and stampDir keeps --plan --resume clean (dirty: false, resumeHit: true)
    const gateCmd = `"${process.execPath}" --test "${okTest}"`;
    const execRes = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--repo",
        dir,
        "--log-dir",
        logDir,
        "--state-file",
        stateFile,
        "--step-id",
        "unit",
        "--stamp-dir",
        stampDir,
        "--cmd",
        gateCmd,
        "--format",
        "json",
      ]),
    );
    assert.equal(execRes.ok, true);
    assert.ok(execRes.stampWritten && existsSync(execRes.stampWritten));
    assert.equal(existsSync(stateFile), true);

    const planRes = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--plan",
        "--resume",
        "--repo",
        dir,
        "--log-dir",
        logDir,
        "--state-file",
        stateFile,
        "--step-id",
        "unit",
        "--stamp-dir",
        stampDir,
        "--cmd",
        gateCmd,
        "--format",
        "json",
      ]),
    );
    assert.equal(planRes.dirty, false, `Expected clean tree excluding logDir/stateFile/stampDir, changedFiles=${JSON.stringify(planRes.changedFiles)}`);
    assert.equal(planRes.resumeHit, true);
    assert.ok(planRes.stampPath && planRes.stampPath.includes(planRes.treeHash));
  });
});

test("CLI --help scrubs internal TF-11 label (P2-5) and gate-probe emits degradedReasons array on healthy and degraded probes (P2-6)", () => {
  // P2-5: No internal ID TF-11 in CLI --help text
  const hgHelp = runNodeScript(HARNESS_GATE, ["--help"]);
  assert.equal(hgHelp.status, 0, hgHelp.stderr);
  assert.ok(!/\bTF-11\b/.test(hgHelp.stdout), "harness-gate --help must not contain TF-11");
  assert.match(hgHelp.stdout, /stale-key pruning/i);

  const grHelp = runNodeScript(GATE_RESUME, ["--help"]);
  assert.equal(grHelp.status, 0, grHelp.stderr);
  assert.ok(!/\bTF-11\b/.test(grHelp.stdout), "gate-resume --help must not contain TF-11");
  assert.match(grHelp.stdout, /stale-key pruning/i);

  // P2-6: Healthy probe always emits degradedReasons array
  const healthyProbe = parseJsonStdout(runNodeScript(GATE_PROBE, ["--probe", "--format", "json"]));
  assert.ok(Array.isArray(healthyProbe.degradedReasons), "probe must emit degradedReasons array");
  if (!healthyProbe.degraded) {
    assert.deepEqual(healthyProbe.degradedReasons, []);
  }

  // On darwin, hiding sysctl and vm_stat via empty/nonexistent PATH triggers degraded telemetry with concrete reasons
  if (process.platform === "darwin") {
    const degradedProbe = parseJsonStdout(
      runNodeScript(GATE_PROBE, ["--probe", "--format", "json"], {
        env: { ...process.env, PATH: "/nonexistent-gate-probe-path" },
      }),
    );
    assert.equal(degradedProbe.degraded, true);
    assert.ok(Array.isArray(degradedProbe.degradedReasons));
    assert.ok(degradedProbe.degradedReasons.includes("sysctl_unavailable"));
    assert.ok(degradedProbe.degradedReasons.includes("vm_stat_unavailable"));
  }
});
