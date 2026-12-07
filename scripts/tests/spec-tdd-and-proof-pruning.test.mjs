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
        "test('weak negative HTTP status assertion: response status is not 200', () => {",
        "  const res = { status: quoteLineTotalCents(200, 1, 825) };",
        "  assert.notEqual(res.status, 200);",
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

    assert.equal(
      rsFindings.length,
      2,
      `expected exactly 2 Rust findings (smoke_no_assert + tautology_rust), got ${JSON.stringify(rsFindings)}`,
    );
    assert.deepEqual(
      rsFindings.map((f) => f.rule),
      ["zero-assertion-test", "tautological-assertion"],
    );
    assert.ok(
      rsFindings[0].message.includes("smoke_no_assert"),
      `expected zero-assertion-test on smoke_no_assert, got ${rsFindings[0].message}`,
    );
    assert.ok(
      !rsFindings.some((f) => f.message.includes("valid_panic_oracle")),
      "#[should_panic] must not be flagged as zero-assertion-test",
    );
    assert.ok(
      !rsFindings.some((f) => f.rule === "zero-assertion-test" && f.message.includes("tautology_rust")),
      "tautology_rust contains assert_eq! and must not be flagged as zero-assertion-test",
    );
  });
});

test("weak-assert-scan: passes clean Rust tests using assert macros and error methods with 0 findings", () => {
  withTempDir("weak-assert-rust-clean-", (dir) => {
    const rsClean = writeFixture(
      dir,
      "tests/clean_math_test.rs",
      [
        "#[test]",
        "fn adds_two_numbers() {",
        "    let result = 2 + 2;",
        "    assert_eq!(result, 4);",
        "}",
        "",
        "#[test]",
        "fn covers_macro_and_err_variants() {",
        "    assert!(true);",
        "    assert_ne!(1, 2);",
        "    debug_assert_eq![2 + 2, 4];",
        "    prop_assert_eq! { 1 + 2, 3 };",
        "}",
        "",
        "#[test]",
        "fn asserts_error_result_methods() {",
        "    let res: Result<(), &str> = Err(\"boom\");",
        "    let _ = res.unwrap_err();",
        "}",
        "",
        "#[test]",
        "fn asserts_expect_err_method() {",
        "    let res: Result<(), &str> = Err(\"boom\");",
        "    let _ = res.expect_err(\"expected failure\");",
        "}",
        "",
      ].join("\n"),
    );

    const res = runScript(WEAK_ASSERT_SCRIPT, ["--files", rsClean, "--format", "json"]);
    assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.findings.length, 0, `unexpected Rust findings: ${JSON.stringify(payload.findings)}`);
  });
});

test("weak-assert-scan: drops JS alias on single or compound reassignment while catching unchanged bindings", () => {
  withTempDir("weak-assert-js-reassign-", (dir) => {
    const cleanPath = writeFixture(
      dir,
      "tests/reassigned.test.mjs",
      [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "",
        "test('single reassignment invalidates initial alias', () => {",
        "  let x = compute(1);",
        "  x = compute(2);",
        "  assert.strictEqual(x, compute(1));",
        "});",
        "",
        "test('compound assignments and updates invalidate initial alias', () => {",
        "  let a = compute(1);",
        "  a += 1;",
        "  assert.strictEqual(a, compute(1));",
        "",
        "  let b = compute(2);",
        "  b -= 1;",
        "  assert.strictEqual(b, compute(2));",
        "",
        "  let c = compute(3);",
        "  c *= 2;",
        "  assert.strictEqual(c, compute(3));",
        "",
        "  let d = compute(4);",
        "  d /= 2;",
        "  assert.strictEqual(d, compute(4));",
        "",
        "  let e = compute(5);",
        "  e ??= 9;",
        "  assert.strictEqual(e, compute(5));",
        "",
        "  let f = compute(6);",
        "  f ||= 9;",
        "  assert.strictEqual(f, compute(6));",
        "",
        "  let g = compute(7);",
        "  g &&= 9;",
        "  assert.strictEqual(g, compute(7));",
        "",
        "  let h = compute(8);",
        "  h++;",
        "  assert.strictEqual(h, compute(8));",
        "",
        "  let i = compute(9);",
        "  i--;",
        "  assert.strictEqual(i, compute(9));",
        "",
        "  let j = compute(10);",
        "  ++j;",
        "  assert.strictEqual(j, compute(10));",
        "",
        "  let k = compute(11);",
        "  --k;",
        "  assert.strictEqual(k, compute(11));",
        "});",
        "",
      ].join("\n"),
    );

    const tautPath = writeFixture(
      dir,
      "tests/unchanged-taut.test.mjs",
      [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "",
        "test('unchanged binding still flags tautology even after comparisons', () => {",
        "  let unchanged = compute(1);",
        "  if (unchanged <= 0 || unchanged >= 99 || unchanged == 2) {",
        "    assert.ok(false);",
        "  }",
        "  assert.strictEqual(unchanged, compute(1));",
        "});",
        "",
      ].join("\n"),
    );

    const cleanRes = runScript(WEAK_ASSERT_SCRIPT, ["--files", cleanPath, "--format", "json"]);
    assert.equal(cleanRes.status, 0, `expected exit 0, got ${cleanRes.status}: ${cleanRes.stdout}`);
    const cleanPayload = JSON.parse(cleanRes.stdout);
    assert.equal(cleanPayload.ok, true);
    assert.deepEqual(cleanPayload.findings, []);

    const tautRes = runScript(WEAK_ASSERT_SCRIPT, ["--files", tautPath, "--format", "json"]);
    assert.equal(tautRes.status, 1, `expected exit 1, got ${tautRes.status}: ${tautRes.stdout}`);
    const tautPayload = JSON.parse(tautRes.stdout);
    assert.equal(tautPayload.findings.length, 1);
    assert.equal(tautPayload.findings[0].rule, "tautological-assertion");
  });
});

test("weak-assert-scan: ignores Python assert x == x inside triple-quoted strings while catching real tautologies", () => {
  withTempDir("weak-assert-py-triple-", (dir) => {
    const cleanPy = writeFixture(
      dir,
      "tests/test_triple_quoted.py",
      [
        "def test_fixture_contains_assert_text():",
        '    snippet_double = """',
        "    assert x == x",
        '    """',
        "    snippet_single = '''",
        "    assert y == y",
        "    '''",
        '    assert "hello" == "world"',
        '    assert get_label("a") == get_label("b")',
        "    assert len(snippet_double) > len(snippet_single) - 10",
        "",
      ].join("\n"),
    );

    const badPy = writeFixture(
      dir,
      "tests/test_real_tautology.py",
      [
        "def test_real_tautologies():",
        "    assert x == x",
        '    assert total == total, "must match"',
        "",
      ].join("\n"),
    );

    const cleanRes = runScript(WEAK_ASSERT_SCRIPT, ["--files", cleanPy, "--format", "json"]);
    assert.equal(cleanRes.status, 0, `expected exit 0, got ${cleanRes.status}: ${cleanRes.stdout}`);
    const cleanPayload = JSON.parse(cleanRes.stdout);
    assert.equal(cleanPayload.ok, true);
    assert.deepEqual(cleanPayload.findings, []);

    const badRes = runScript(WEAK_ASSERT_SCRIPT, ["--files", badPy, "--format", "json"]);
    assert.equal(badRes.status, 1, `expected exit 1, got ${badRes.status}: ${badRes.stdout}`);
    const badPayload = JSON.parse(badRes.stdout);
    assert.equal(badPayload.findings.length, 2);
    assert.deepEqual(
      badPayload.findings.map((f) => f.rule),
      ["tautological-assertion", "tautological-assertion"],
    );
    assert.deepEqual(
      badPayload.findings.map((f) => f.line),
      [2, 3],
    );
  });
});

test("weak-assert-scan: truncates long JS test titles cleanly without unmatched leading quotes", () => {
  withTempDir("weak-assert-long-title-", (dir) => {
    const filePath = writeFixture(
      dir,
      "tests/long-title.test.mjs",
      [
        "import test from 'node:test';",
        "",
        "test('this is a very long single-quoted test title that exceeds sixty characters in total length', () => {",
        "  doWork();",
        "});",
        "",
        'test("this is a very long double-quoted test title that exceeds sixty characters in total length", () => {',
        "  doWork();",
        "});",
        "",
        "test(`this is a very long backtick-quoted test title that exceeds sixty characters in total length`, () => {",
        "  doWork();",
        "});",
        "",
      ].join("\n"),
    );

    const res = runScript(WEAK_ASSERT_SCRIPT, ["--files", filePath, "--format", "json"]);
    assert.equal(res.status, 1);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.findings.length, 3);

    const expectedQuotes = ["'", '"', "`"];
    for (let idx = 0; idx < payload.findings.length; idx += 1) {
      const f = payload.findings[idx];
      assert.equal(f.rule, "zero-assertion-test");
      const m = /^Test block \((.+)\) contains no explicit assertion/.exec(f.message);
      assert.ok(m, `unexpected message format: ${f.message}`);
      const label = m[1];
      const q = expectedQuotes[idx];
      assert.ok(label.length <= 60, `label exceeded 60 chars (${label.length}): ${label}`);
      assert.equal(label[0], q, `expected opening ${q} in ${label}`);
      assert.equal(label[label.length - 1], q, `unmatched leading ${q} in ${label}`);
      assert.ok(label.endsWith(`...${q}`), `expected ellipsis before closing ${q} in ${label}`);
    }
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

test("seam-scan: catches JS seams inside template literal interpolations while ignoring static template text and Go raw backticks", () => {
  withTempDir("seam-scan-js-template-", (dir) => {
    writeFixture(
      dir,
      "src/endpoint.mjs",
      [
        "export const endpoint = `${process.env.NODE_ENV === 'test' ? 'http://mock' : 'https://prod'}/v1`;",
        "export const nested = `${fn({ flag: process.env.VITEST ? `mock-${id}` : 'real' })} literal process.env.JEST_WORKER_ID`;",
        "export const docStatic = `never write process.env.NODE_ENV === 'test' or \\${process.env.VITEST}`;",
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "src/help.go",
      [
        "package help",
        "",
        "const Doc = `avoid ${testing.Testing()} in prod`",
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
    assert.equal(res.status, 1, `expected exit 1, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    const jsFindings = payload.findings.filter((f) => f.file === "src/endpoint.mjs");
    const goFindings = payload.findings.filter((f) => f.file === "src/help.go");

    assert.equal(
      jsFindings.length,
      2,
      `expected 2 interpolated seam findings on lines 1 and 2, got ${JSON.stringify(jsFindings)}`,
    );
    assert.deepEqual(
      jsFindings.map((f) => ({ line: f.line, rule: f.rule })),
      [
        { line: 1, rule: "prod-test-env-branch" },
        { line: 2, rule: "prod-test-env-branch" },
      ],
    );
    assert.deepEqual(goFindings, []);
  });
});

test("seam-scan: ignores Rust raw string literals while still catching real cfg!(test) seams after them", () => {
  withTempDir("seam-scan-rust-raw-", (dir) => {
    writeFixture(
      dir,
      "src/docs.rs",
      [
        'pub fn help() -> &\'static str { r#"see "if cfg!(test)" docs"# }',
        'pub fn plain_raw() -> &\'static str { r"avoid if cfg!(test) in prod" }',
        'pub fn double_hash() -> &\'static str { r##"contains "# and "if cfg!(test)" text"## }',
        'pub fn byte_raw() -> &\'static [u8] { br#"#[cfg(test)] pub fn fake() {}"# }',
        "",
      ].join("\n"),
    );

    const cleanRes = runScript(SEAM_SCAN_SCRIPT, [
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--format",
      "json",
    ]);
    assert.equal(
      cleanRes.status,
      0,
      `expected exit 0 for Rust raw strings, got ${cleanRes.status}: ${cleanRes.stdout} ${cleanRes.stderr}`,
    );
    const cleanPayload = JSON.parse(cleanRes.stdout);
    assert.equal(cleanPayload.ok, true);
    assert.deepEqual(cleanPayload.findings, []);

    writeFixture(
      dir,
      "src/mixed.rs",
      [
        'pub fn help() -> &\'static str { r#"see "if cfg!(test)" docs"# }',
        "pub fn real_leak() -> bool { if cfg!(test) { true } else { false } }",
        "",
      ].join("\n"),
    );

    const mixedRes = runScript(SEAM_SCAN_SCRIPT, [
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--format",
      "json",
    ]);
    assert.equal(mixedRes.status, 1, `expected exit 1, got ${mixedRes.status}: ${mixedRes.stdout}`);
    const mixedPayload = JSON.parse(mixedRes.stdout);
    assert.equal(mixedPayload.findings.length, 1);
    assert.equal(mixedPayload.findings[0].file, "src/mixed.rs");
    assert.equal(mixedPayload.findings[0].line, 2);
    assert.equal(mixedPayload.findings[0].rule, "prod-test-env-branch");
  });
});
