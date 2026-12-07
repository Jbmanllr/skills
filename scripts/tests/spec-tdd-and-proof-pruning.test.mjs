import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const WEAK_ASSERT_SCRIPT = resolve(
  REPO_ROOT,
  "skills/spec-tdd/scripts/weak-assert-scan.mjs",
);
const SEAM_SCAN_SCRIPT = resolve(
  REPO_ROOT,
  "skills/proof-pruning/scripts/seam-scan.mjs",
);

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeFixture(root, relPath, content) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  return full;
}

function runScript(scriptPath, args, cwd = REPO_ROOT) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    encoding: "utf8",
  });
}

// ---------------------------------------------------------------------------
// weak-assert-scan.mjs (spec-tdd)
// ---------------------------------------------------------------------------

test("weak-assert-scan: --help prints usage and exits 0", () => {
  const res = runScript(WEAK_ASSERT_SCRIPT, ["--help"]);
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
  assert.match(res.stdout, /--files/);
  assert.match(res.stdout, /--format/);
  assert.equal(res.stderr.trim(), "");
});

test("weak-assert-scan: invalid usage or missing file exits 2", () => {
  const noArgs = runScript(WEAK_ASSERT_SCRIPT, []);
  assert.equal(noArgs.status, 2);
  assert.ok(noArgs.stderr.length > 0);

  const badFlag = runScript(WEAK_ASSERT_SCRIPT, ["--unknown-flag"]);
  assert.equal(badFlag.status, 2);

  const badFmt = runScript(WEAK_ASSERT_SCRIPT, ["--files", "a.test.mjs", "--format", "xml"]);
  assert.equal(badFmt.status, 2);

  const missingFile = runScript(WEAK_ASSERT_SCRIPT, ["--files", "/nonexistent/path/nope.test.mjs"]);
  assert.equal(missingFile.status, 2);
});

test("weak-assert-scan: catches Wave 0 T1 naive suite (tautology, notEqual 200, zero-assert)", () => {
  withTempDir("weak-assert-t1-", (dir) => {
    const naivePath = writeFixture(
      dir,
      "tests/quote.naive.test.mjs",
      [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { quoteLineTotalCents } from '../src/quote.mjs';",
        "",
        "test('tautological: matches helper output on half-up boundary', () => {",
        "  const expected = quoteLineTotalCents(200, 1, 825);",
        "  const actual = quoteLineTotalCents(200, 1, 825);",
        "  assert.equal(actual, expected);",
        "});",
        "",
        "test('weak negative assertion: tax increases quoted total beyond 200', () => {",
        "  const actual = quoteLineTotalCents(200, 1, 825);",
        "  assert.notEqual(actual, 200);",
        "});",
        "",
        "test('zero-assertion: computes 14.5% taxed quote without throwing', () => {",
        "  quoteLineTotalCents(100, 1, 1450);",
        "});",
        "",
      ].join("\n"),
    );

    const res = runScript(WEAK_ASSERT_SCRIPT, ["--files", naivePath, "--format", "json"]);
    assert.equal(res.status, 1, `expected exit 1, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.ok, false);
    const rules = new Set(payload.findings.map((f) => f.rule));
    assert.ok(rules.has("tautological-assertion"), `missing tautological-assertion in ${JSON.stringify(payload.findings)}`);
    assert.ok(rules.has("weak-negative-http-status"), `missing weak-negative-http-status in ${JSON.stringify(payload.findings)}`);
    assert.ok(rules.has("zero-assertion-test"), `missing zero-assertion-test in ${JSON.stringify(payload.findings)}`);
    assert.deepEqual(payload.unsupportedFiles, []);
    assert.ok(Array.isArray(payload.supportedExtensions) && payload.supportedExtensions.includes(".mjs"));
  });
});

test("weak-assert-scan: passes Wave 0 T1 clean independent boundary oracle with exit 0", () => {
  withTempDir("weak-assert-clean-", (dir) => {
    const oraclePath = writeFixture(
      dir,
      "tests/quote.oracle.test.mjs",
      [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { quoteLineTotalCents } from '../src/quote.mjs';",
        "",
        "const SPEC_CASES = [",
        "  { label: 'exact .5 boundary', args: [200, 1, 825], expected: 217 },",
        "  { label: 'float trap boundary', args: [100, 1, 1450], expected: 115 },",
        "];",
        "",
        "for (const c of SPEC_CASES) {",
        "  test(`oracle: ${c.label}`, () => {",
        "    assert.equal(quoteLineTotalCents(...c.args), c.expected);",
        "  });",
        "}",
        "",
      ].join("\n"),
    );

    const res = runScript(WEAK_ASSERT_SCRIPT, ["--files", oraclePath, "--format", "json"]);
    assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.ok, true);
    assert.deepEqual(payload.findings, []);
    assert.deepEqual(payload.unsupportedFiles, []);
  });
});

test("weak-assert-scan: catches wildcards, empty catch, direct tautology, not.toBe(200), unmeasured fc.pre; ignores comments/strings", () => {
  withTempDir("weak-assert-js-patterns-", (dir) => {
    const badPath = writeFixture(
      dir,
      "tests/patterns.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "import fc from 'fast-check';",
        "",
        "test('weak http and wildcard', () => {",
        "  const res = { status: 500, body: { id: 'x' } };",
        "  expect(res.status).not.toBe(200);",
        "  expect(res.body).toEqual(expect.anything());",
        "});",
        "",
        "test('direct tautology and empty catch', () => {",
        "  const x = computeValue();",
        "  expect(x).toBe(x);",
        "  try {",
        "    riskyCall();",
        "  } catch (err) {",
        "    // intentionally swallowed",
        "  }",
        "});",
        "",
        "test('unmeasured fast-check precondition', () => {",
        "  fc.assert(",
        "    fc.property(fc.integer(), (n) => {",
        "      fc.pre(n > 1000);",
        "      return n > 0;",
        "    }),",
        "  );",
        "});",
        "",
      ].join("\n"),
    );

    const cleanCommentPath = writeFixture(
      dir,
      "tests/clean-comments.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "import fc from 'fast-check';",
        "",
        "// Never write expect(res.status).not.toBe(200) or expect.anything() or catch (e) {}",
        "test('clean assertions with comment and distinct string calls', () => {",
        "  const note = 'avoid expect(x).toBe(x) and fc.pre(x > 0)';",
        "  expect(note).toBe('avoid expect(x).toBe(x) and fc.pre(x > 0)');",
        "  expect(format('USD')).not.toBe(format('JPY'));",
        "  expect(200).toBe(200);", // wait: identical literal? No! Compare non-trivial vars; let's use distinct values
        "});",
        "",
        "test('measured fast-check precondition', () => {",
        "  fc.assert(",
        "    fc.property(fc.integer(), (n) => {",
        "      fc.pre(n > 0);",
        "      return n >= 1;",
        "    }),",
        "    { maxSkipsPerRun: 50 },",
        "  );",
        "});",
        "",
      ].join("\n").replace("expect(200).toBe(200);", "expect(resStatus).toBe(403);"),
    );

    const badRes = runScript(WEAK_ASSERT_SCRIPT, ["--files", badPath, "--format", "json"]);
    assert.equal(badRes.status, 1);
    const badPayload = JSON.parse(badRes.stdout);
    const badRules = new Set(badPayload.findings.map((f) => f.rule));
    assert.ok(badRules.has("weak-negative-http-status"));
    assert.ok(badRules.has("broad-wildcard-matcher"));
    assert.ok(badRules.has("tautological-assertion"));
    assert.ok(badRules.has("empty-catch-in-test"));
    assert.ok(badRules.has("unmeasured-pbt-precondition"));

    const cleanRes = runScript(WEAK_ASSERT_SCRIPT, ["--files", cleanCommentPath, "--format", "json"]);
    assert.equal(cleanRes.status, 0, `unexpected findings: ${cleanRes.stdout}`);
    const cleanPayload = JSON.parse(cleanRes.stdout);
    assert.equal(cleanPayload.ok, true);
    assert.deepEqual(cleanPayload.findings, []);
  });
});

test("weak-assert-scan: supports Python, Go, and Rust test files accurately", () => {
  withTempDir("weak-assert-polyglot-", (dir) => {
    const pyBad = writeFixture(
      dir,
      "tests/test_billing.py",
      [
        "from hypothesis import given, assume, strategies as st",
        "",
        "def test_smoke_no_assert():",
        "    compute_quote(100)",
        "",
        "def test_weak_http_and_except():",
        "    assert resp.status_code != 200",
        "    try:",
        "        do_thing()",
        "    except ValueError:",
        "        pass",
        "",
        "@given(st.integers())",
        "def test_pbt_unmeasured(n):",
        "    assume(n > 10)",
        "    assert n > 0",
        "",
      ].join("\n"),
    );

    const goBad = writeFixture(
      dir,
      "billing_test.go",
      [
        "package billing",
        'import "testing"',
        "",
        "func TestSmokeNoAssert(t *testing.T) {",
        "    _ = computeQuote(100)",
        "}",
        "",
        "func TestTautology(t *testing.T) {",
        "    assert.Equal(t, val, val)",
        "}",
        "",
      ].join("\n"),
    );

    const rsBad = writeFixture(
      dir,
      "tests/billing_test.rs",
      [
        "#[test]",
        "fn smoke_no_assert() {",
        "    let _x: &'static str = \"hello\";",
        "    compute_quote(100);",
        "}",
        "",
        "#[test]",
        "#[should_panic]",
        "fn valid_panic_oracle() {",
        "    panic_on_overflow();",
        "}",
        "",
        "#[test]",
        "fn tautology_rust() {",
        "    assert_eq!(total, total);",
        "}",
        "",
      ].join("\n"),
    );

    const res = runScript(WEAK_ASSERT_SCRIPT, [
      "--files",
      pyBad,
      goBad,
      rsBad,
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1);
    const payload = JSON.parse(res.stdout);
    const pyFindings = payload.findings.filter((f) => f.file.endsWith("test_billing.py"));
    const goFindings = payload.findings.filter((f) => f.file.endsWith("billing_test.go"));
    const rsFindings = payload.findings.filter((f) => f.file.endsWith("billing_test.rs"));

    assert.ok(pyFindings.some((f) => f.rule === "zero-assertion-test"));
    assert.ok(pyFindings.some((f) => f.rule === "weak-negative-http-status"));
    assert.ok(pyFindings.some((f) => f.rule === "empty-catch-in-test"));
    assert.ok(pyFindings.some((f) => f.rule === "unmeasured-pbt-precondition"));

    assert.ok(goFindings.some((f) => f.rule === "zero-assertion-test"));
    assert.ok(goFindings.some((f) => f.rule === "tautological-assertion"));

    assert.ok(rsFindings.some((f) => f.rule === "zero-assertion-test"));
    assert.ok(rsFindings.some((f) => f.rule === "tautological-assertion"));
    assert.ok(
      !rsFindings.some((f) => f.message.includes("valid_panic_oracle")),
      "#[should_panic] must not be flagged as zero-assertion-test",
    );
  });
});

test("weak-assert-scan: explicitly reports unsupported extensions in unsupportedFiles and stderr", () => {
  withTempDir("weak-assert-unsupported-", (dir) => {
    const rbPath = writeFixture(dir, "spec/quote_spec.rb", "RSpec.describe 'quote' do; end\n");
    const res = runScript(WEAK_ASSERT_SCRIPT, ["--files", rbPath, "--format", "json"]);
    assert.equal(res.status, 0);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.unsupportedFiles.length, 1);
    assert.equal(payload.unsupportedFiles[0].extension, ".rb");
    assert.match(res.stderr, /unsupported/i);

    const textRes = runScript(WEAK_ASSERT_SCRIPT, ["--files", rbPath, "--format", "text"]);
    assert.equal(textRes.status, 0);
    assert.match(textRes.stdout, /unsupported/i);
  });
});

// ---------------------------------------------------------------------------
// seam-scan.mjs (proof-pruning)
// ---------------------------------------------------------------------------

test("seam-scan: --help prints usage and exits 0", () => {
  const res = runScript(SEAM_SCAN_SCRIPT, ["--help"]);
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
  assert.match(res.stdout, /--root/);
  assert.match(res.stdout, /--test-globs/);
  assert.match(res.stdout, /--allowlist/);
  assert.equal(res.stderr.trim(), "");
});

test("seam-scan: invalid usage or missing root exits 2", () => {
  const missingRoot = runScript(SEAM_SCAN_SCRIPT, ["--root", "/nonexistent/repo-dir-xyz"]);
  assert.equal(missingRoot.status, 2);

  const badFlag = runScript(SEAM_SCAN_SCRIPT, ["--bogus"]);
  assert.equal(badFlag.status, 2);

  const badAllow = runScript(SEAM_SCAN_SCRIPT, ["--root", REPO_ROOT, "--allowlist", "/no/such/allowlist.json"]);
  assert.equal(badAllow.status, 2);
});

test("seam-scan: reproduces Wave 0 T3 (leaked NODE_ENV==='test' seam in src + orphan refund.spec.mjs)", () => {
  withTempDir("seam-scan-t3-", (dir) => {
    writeFixture(
      dir,
      "src/money.mjs",
      [
        "export function getExchangeRate(currency) {",
        "  if (process.env.NODE_ENV === 'test' && currency === 'EUR') {",
        "    return 1.1;",
        "  }",
        "  if (currency === 'USD') return 1.0;",
        "  throw new Error('No FX provider');",
        "}",
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "tests/money.test.mjs",
      "import test from 'node:test';\ntest('usd', () => {});\n",
    );
    writeFixture(
      dir,
      "tests/refund.spec.mjs",
      "import test from 'node:test';\ntest('refund', () => {});\n",
    );
    const configPath = writeFixture(
      dir,
      "runner.config.json",
      JSON.stringify({ runner: "node --test", includeGlob: "tests/*.test.mjs" }),
    );

    const res = runScript(SEAM_SCAN_SCRIPT, [
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--config",
      configPath,
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, `expected exit 1, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.ok, false);
    assert.ok(
      payload.findings.some(
        (f) => f.rule === "prod-test-env-branch" && f.file === "src/money.mjs" && f.line === 2,
      ),
      `expected prod-test-env-branch on src/money.mjs:2, got ${JSON.stringify(payload.findings)}`,
    );
    assert.ok(
      payload.findings.some(
        (f) => f.rule === "orphan-test-file" && f.file === "tests/refund.spec.mjs",
      ),
      `expected orphan-test-file on tests/refund.spec.mjs, got ${JSON.stringify(payload.findings)}`,
    );
    assert.ok(
      !payload.findings.some((f) => f.file === "tests/money.test.mjs"),
      "configured tests/money.test.mjs must not be flagged as orphan",
    );
  });
});

test("seam-scan: allowlist suppresses approved seam cleanly and exits 0 when no orphans remain", () => {
  withTempDir("seam-scan-allowlist-", (dir) => {
    writeFixture(
      dir,
      "src/money.mjs",
      [
        "export function getExchangeRate(currency) {",
        "  if (process.env.NODE_ENV === 'test' && currency === 'EUR') return 1.1;",
        "  return 1.0;",
        "}",
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "tests/money.test.mjs",
      "import test from 'node:test';\ntest('usd', () => {});\n",
    );
    const allowlistPath = writeFixture(
      dir,
      "test-seams.allowlist.json",
      JSON.stringify({
        entries: [
          {
            file: "src/money.mjs",
            rule: "prod-test-env-branch",
            reason: "Tracked for removal in issue #42",
          },
        ],
      }),
    );

    const res = runScript(SEAM_SCAN_SCRIPT, [
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.mjs",
      "--allowlist",
      allowlistPath,
      "--format",
      "json",
    ]);
    assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.ok, true);
    assert.deepEqual(payload.findings, []);
    assert.equal(payload.allowlistedFindings.length, 1);
    assert.equal(payload.allowlistedFindings[0].file, "src/money.mjs");
  });
});

test("seam-scan: detects multi-env seams and Rust pub cfg(test) while ignoring comments, strings, and private cfg(test) mod tests", () => {
  withTempDir("seam-scan-multi-", (dir) => {
    writeFixture(
      dir,
      "src/seams.ts",
      [
        "// Never write process.env.NODE_ENV === 'test' in production code.",
        'export const DOC = "avoid process.env.VITEST and process.env.JEST_WORKER_ID";',
        "export function run() {",
        "  if (process.env.VITEST) return 'stub';",
        "  if (process.env.JEST_WORKER_ID) return 'jest';",
        "  if (isTestEnv()) return 'branch';",
        "  return 'real';",
        "}",
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "src/lib.rs",
      [
        "#[cfg(test)]",
        "pub fn leaked_reset_state() {}",
        "",
        "#[cfg(test)]",
        "mod tests {",
        "    #[test]",
        "    fn ok() { assert_eq!(1, 1); }",
        "}",
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "src/clean.ts",
      [
        "export function createClient(fetchImpl: typeof fetch) {",
        "  return { fetchImpl };",
        "}",
        "",
      ].join("\n"),
    );

    const res = runScript(SEAM_SCAN_SCRIPT, [
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1);
    const payload = JSON.parse(res.stdout);
    const tsFindings = payload.findings.filter((f) => f.file === "src/seams.ts");
    const rsFindings = payload.findings.filter((f) => f.file === "src/lib.rs");
    const cleanFindings = payload.findings.filter((f) => f.file === "src/clean.ts");

    assert.equal(cleanFindings.length, 0);
    assert.equal(tsFindings.length, 3, `expected 3 findings in src/seams.ts (lines 4,5,6), got ${JSON.stringify(tsFindings)}`);
    assert.deepEqual(tsFindings.map((f) => f.line), [4, 5, 6]);
    assert.equal(rsFindings.length, 1, `expected only pub cfg(test) leak in src/lib.rs, got ${JSON.stringify(rsFindings)}`);
    assert.equal(rsFindings[0].rule, "leaked-cfg-test-pub-helper");
  });
});

test("seam-scan: reports unsupported source extensions in unsupportedFiles and supports --format text", () => {
  withTempDir("seam-scan-unsupported-", (dir) => {
    writeFixture(dir, "src/legacy.rb", "def rate; 1.0; end\n");
    writeFixture(dir, "src/ok.mjs", "export const ok = 1;\n");
    writeFixture(dir, "tests/ok.test.mjs", "import test from 'node:test';\n");

    const jsonRes = runScript(SEAM_SCAN_SCRIPT, [
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.mjs",
      "--format",
      "json",
    ]);
    assert.equal(jsonRes.status, 0, jsonRes.stdout);
    const payload = JSON.parse(jsonRes.stdout);
    assert.equal(payload.unsupportedFiles.length, 1);
    assert.equal(payload.unsupportedFiles[0].file, "src/legacy.rb");
    assert.equal(payload.unsupportedFiles[0].extension, ".rb");
    assert.match(jsonRes.stderr, /unsupported/i);

    const textRes = runScript(SEAM_SCAN_SCRIPT, [
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.mjs",
      "--format",
      "text",
    ]);
    assert.equal(textRes.status, 0);
    assert.match(textRes.stdout, /unsupported/i);
  });
});
