import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const WEAK_ASSERT_SCRIPT = resolve(
  REPO_ROOT,
  "skills/spec-tdd/scripts/weak-assert-scan.mjs",
);
const WEAK_ASSERT_URL = pathToFileURL(WEAK_ASSERT_SCRIPT).href;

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

function runWeakAssert(args, cwd = REPO_ROOT) {
  const res = spawnSync(process.execPath, [WEAK_ASSERT_SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
  });
  let payload = null;
  if (args.includes("--format") && args[args.indexOf("--format") + 1] === "json" && res.stdout.trim()) {
    payload = JSON.parse(res.stdout);
  }
  return { ...res, payload };
}

test("weak-assert-scan script URL is valid across OSes", () => {
  assert.ok(WEAK_ASSERT_URL.startsWith("file://"));
});

// ---------------------------------------------------------------------------
// Slice 1: P0 Python multiline def & decorators + JS/TSX & Rust lexers
// ---------------------------------------------------------------------------

test("Python multiline def signatures extract body after header and report accurate line numbers", () => {
  withTempDir("weak-assert-py-multiline-", (dir) => {
    const cleanPy = writeFixture(
      dir,
      "tests/test_multiline_clean.py",
      [
        "def test_multiline_with_assert(",
        "    client,",
        "    user_id: int = 1,",
        ") -> None:",
        "    resp = client.get(user_id)",
        "    assert resp.status_code == 200",
        "",
        "async def test_multiline_nested_types(",
        "    pair: tuple[int, int] = (1, 2),",
        "    mapping: dict[str, int] = {'a': 1},",
        ") -> dict[str, int]:",
        "    assert pair[0] == mapping['a']",
        "",
      ].join("\n"),
    );

    const badPy = writeFixture(
      dir,
      "tests/test_multiline_bad.py",
      [
        "def test_multiline_zero_assert(",
        "    client,",
        "    user_id: int = 1,",
        ") -> None:",
        "    client.get(user_id)",
        "",
        "def test_multiline_tautology(",
        "    amount: int = 100,",
        ") -> None:",
        "    assert amount == amount",
        "",
      ].join("\n"),
    );

    const cleanRes = runWeakAssert(["--files", cleanPy, "--format", "json"]);
    assert.equal(cleanRes.status, 0, `expected exit 0, got: ${cleanRes.stdout}`);
    assert.deepEqual(cleanRes.payload.findings, []);

    const badRes = runWeakAssert(["--files", badPy, "--format", "json"]);
    assert.equal(badRes.status, 1, `expected exit 1, got: ${badRes.stdout}`);
    assert.deepEqual(
      badRes.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [
        { rule: "zero-assertion-test", line: 1 },
        { rule: "tautological-assertion", line: 10 },
      ],
    );
  });
});

test("Python contiguous leading decorators exempt @pytest.mark.skip and require Hypothesis event()/target() rather than max_examples alone", () => {
  withTempDir("weak-assert-py-decorators-", (dir) => {
    const pyFile = writeFixture(
      dir,
      "tests/test_decorators.py",
      [
        "import pytest",
        "from hypothesis import HealthCheck, assume, event, given, settings, strategies as st",
        "",
        "@pytest.mark.skip(reason='pending contract')",
        "def test_skipped_no_assert():",
        "    compute_something()",
        "",
        "@pytest.mark.skip(",
        "    reason='multiline skip'",
        ")",
        "def test_multiline_skipped_no_assert():",
        "    compute_something()",
        "",
        "@given(st.integers())",
        "@settings(",
        "    max_examples=200,",
        ")",
        "def test_hypothesis_with_max_examples_only_still_advisory(n):",
        "    assume(n > 0)",
        "    assert n >= 1",
        "",
        "@given(st.integers())",
        "@settings(suppress_health_check=[HealthCheck.filter_too_much])",
        "def test_hypothesis_suppressed_healthcheck_still_advisory(n):",
        "    assume(n > 100)",
        '    event("gt100")',
        "    assert n > 0",
        "",
        "@given(st.integers())",
        "@settings(max_examples=200)",
        "def test_hypothesis_measured_with_event_clean(n):",
        "    assume(n > 0)",
        '    event("positive")',
        "    assert n >= 1",
        "",
      ].join("\n"),
    );

    const res = runWeakAssert(["--files", pyFile, "--format", "json"]);
    assert.equal(res.status, 0, `expected exit 0 (advisory only), got: ${res.stdout}`);
    assert.equal(res.payload.summary.blockingCount, 0);
    assert.deepEqual(
      res.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [
        { rule: "unmeasured-pbt-precondition", line: 19 },
        { rule: "unmeasured-pbt-precondition", line: 25 },
      ],
    );
  });
});

test("JS/TSX lexer handles JSX closing tags before comments and regex literals after JS keywords", () => {
  withTempDir("weak-assert-js-lexer-", (dir) => {
    const tsxPath = writeFixture(
      dir,
      "tests/component.test.tsx",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('renders button and asserts role', () => {",
        "  render(<Button>OK</Button>); // comment",
        "  render(<><Icon disabled={true}/></>); // another comment",
        "  expect(screen.getByRole('button').textContent).toBe('OK');",
        "});",
        "",
        "test('subsequent zero-assertion test after JSX is not dropped', () => {",
        "  render(<Button>Click</Button>);",
        "});",
        "",
        "function getPattern() {",
        "  return /foo`bar/;",
        "}",
        "",
        "test('test after keyword regex containing backtick is scanned properly', () => {",
        "  const p = getPattern();",
        "  expect(p).toBe(p);",
        "});",
        "",
      ].join("\n"),
    );

    const res = runWeakAssert(["--files", tsxPath, "--format", "json"]);
    assert.equal(res.status, 1, `expected exit 1, got: ${res.stdout}`);
    assert.deepEqual(
      res.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [
        { rule: "zero-assertion-test", line: 9 },
        { rule: "tautological-assertion", line: 19 },
      ],
    );
  });
});

test("Rust lexer handles escaped single-quote and backslash char literals without blanking following tests", () => {
  withTempDir("weak-assert-rs-lexer-", (dir) => {
    const rsPath = writeFixture(
      dir,
      "tests/lexer_test.rs",
      [
        "#[test]",
        "fn parses_escaped_chars() {",
        "    let quotes = ['\\'','\"','\\\\','\\n','\\r','\\t','\\0','\\x7f','\\u{1F600}'];",
        "    assert_eq!(quotes.len(), 9);",
        "}",
        "",
        "#[test]",
        "fn following_test_is_still_scanned() {",
        "    let x = 42;",
        "    assert_eq!(x, x);",
        "}",
        "",
      ].join("\n"),
    );

    const res = runWeakAssert(["--files", rsPath, "--format", "json"]);
    assert.equal(res.status, 1, `expected exit 1, got: ${res.stdout}`);
    assert.equal(res.payload.findings.length, 1, `expected 1 finding, got: ${res.stdout}`);
    assert.equal(res.payload.findings[0].rule, "tautological-assertion");
    assert.equal(res.payload.findings[0].line, 10);
  });
});

// ---------------------------------------------------------------------------
// Slice 2: P0 blocking false-positive fixes (S1-03, T-11)
// ---------------------------------------------------------------------------

test("JS alias tautology skips before/replay/after and mutated bindings while catching back-to-back aliases", () => {
  withTempDir("weak-assert-js-side-effects-", (dir) => {
    const cleanPath = writeFixture(
      dir,
      "tests/idempotence.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('async before/replay/after state unchanged is not tautological', async () => {",
        "  const before = repo.get();",
        "  await replay();",
        "  const after = repo.get();",
        "  expect(after).toEqual(before);",
        "});",
        "",
        "test('sync intervening mutation call between before and after is not tautological', () => {",
        "  const before = repo.get();",
        "  repo.applyDuplicateWebhook(evt);",
        "  const after = repo.get();",
        "  expect(after).toEqual(before);",
        "});",
        "",
        "test('single binding compared against re-read after await is not tautological', async () => {",
        "  const before = repo.get();",
        "  await replay();",
        "  expect(repo.get()).toEqual(before);",
        "});",
        "",
        "test('mutated binding via property assignment or method call is not tautological', () => {",
        "  const state = makeState();",
        "  const baseline = makeState();",
        "  state.count = 2;",
        "  expect(state).toEqual(baseline);",
        "",
        "  const items = makeList();",
        "  items.push('x');",
        "  expect(items).toEqual(makeList());",
        "});",
        "",
      ].join("\n"),
    );

    const badPath = writeFixture(
      dir,
      "tests/true-tautology.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('back-to-back identical calls with zero intervening side effects remain blocking', () => {",
        "  const expected = quote(200);",
        "  const actual = quote(200);",
        "  expect(actual).toEqual(expected);",
        "});",
        "",
      ].join("\n"),
    );

    const cleanRes = runWeakAssert(["--files", cleanPath, "--format", "json"]);
    assert.equal(cleanRes.status, 0, `expected exit 0, got: ${cleanRes.stdout}`);
    assert.deepEqual(cleanRes.payload.findings, []);

    const badRes = runWeakAssert(["--files", badPath, "--format", "json"]);
    assert.equal(badRes.status, 1, `expected exit 1, got: ${badRes.stdout}`);
    assert.deepEqual(
      badRes.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [{ rule: "tautological-assertion", line: 6 }],
    );
  });
});

test("JS .not.toBeDefined() and .not.toBeTruthy() produce 0 FP while positive wildcards still block", () => {
  withTempDir("weak-assert-not-wildcard-", (dir) => {
    const filePath = writeFixture(
      dir,
      "tests/wildcards.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('negated checks are specific, positive wildcards are blocked', () => {",
        "  expect(missing).not.toBeDefined();",
        "  expect(flag).not.toBeTruthy();",
        "  expect(present).toBeDefined();",
        "  expect(other).toBeTruthy();",
        "});",
        "",
      ].join("\n"),
    );

    const res = runWeakAssert(["--files", filePath, "--format", "json"]);
    assert.equal(res.status, 1, `expected exit 1, got: ${res.stdout}`);
    assert.deepEqual(
      res.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [
        { rule: "broad-wildcard-matcher", line: 6 },
        { rule: "broad-wildcard-matcher", line: 7 },
      ],
    );
  });
});

test("Rust empty Err match arm ignores named error variants and matches that panic on Ok", () => {
  withTempDir("weak-assert-rs-err-", (dir) => {
    const cleanRs = writeFixture(
      dir,
      "tests/auth_ok_test.rs",
      [
        "#[test]",
        "fn asserts_forbidden_variant() {",
        "    match auth_check() {",
        "        Err(AuthError::Forbidden) => {}",
        "        Ok(_) => panic!(\"expected forbidden\"),",
        "    }",
        "}",
        "",
        "#[test]",
        "fn asserts_any_err_by_panicking_on_ok() {",
        "    match parse_bad() {",
        "        Ok(val) => panic!(\"expected error, got {:?}\", val),",
        "        Err(_) => {}",
        "    }",
        "}",
        "",
      ].join("\n"),
    );

    const badRs = writeFixture(
      dir,
      "tests/auth_swallow_test.rs",
      [
        "#[test]",
        "fn swallows_wildcard_err() {",
        "    match auth_check() {",
        "        Ok(v) => assert_eq!(v, 1),",
        "        Err(_) => {}",
        "    }",
        "}",
        "",
        "#[test]",
        "fn swallows_unused_binding_err() {",
        "    match auth_check() {",
        "        Ok(v) => assert_eq!(v, 1),",
        "        Err(_err) => ()",
        "    }",
        "}",
        "",
      ].join("\n"),
    );

    const cleanRes = runWeakAssert(["--files", cleanRs, "--format", "json"]);
    assert.equal(cleanRes.status, 0, `expected exit 0, got: ${cleanRes.stdout}`);
    assert.deepEqual(cleanRes.payload.findings, []);

    const badRes = runWeakAssert(["--files", badRs, "--format", "json"]);
    assert.equal(badRes.status, 1, `expected exit 1, got: ${badRes.stdout}`);
    assert.deepEqual(
      badRes.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [
        { rule: "empty-catch-in-test", line: 5 },
        { rule: "empty-catch-in-test", line: 13 },
      ],
    );
  });
});

test("weak-negative-http-status scopes to status-bearing expressions across JS, Python, Go, and Rust", () => {
  withTempDir("weak-assert-http-scope-", (dir) => {
    const jsPath = writeFixture(
      dir,
      "tests/http_scope.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "import assert from 'node:assert/strict';",
        "",
        "test('non-HTTP numeric 200 checks are clean', () => {",
        "  expect(discountedCents).not.toBe(200);",
        "  assert.notEqual(actualTotal, 200);",
        "  assert(actualTotal !== 200);",
        "});",
        "",
        "test('status-bearing negative HTTP checks are caught', () => {",
        "  expect(res.status).not.toBe(200);",
        "  expect(resp.statusCode).not.toEqual(201);",
        "  assert.notStrictEqual(response.status, 204);",
        "  assert(status !== 200);",
        "});",
        "",
      ].join("\n"),
    );

    const pyPath = writeFixture(
      dir,
      "tests/test_http_scope.py",
      [
        "def test_non_http_200_clean():",
        "    assert discounted_cents != 200",
        "    self.assertNotEqual(price, 200)",
        "",
        "def test_status_bearing_caught():",
        "    assert resp.status_code != 200",
        "    self.assertNotEqual(response.status, 201)",
        "",
      ].join("\n"),
    );

    const goPath = writeFixture(
      dir,
      "http_scope_test.go",
      [
        "package api",
        'import ( "net/http"; "testing" )',
        "",
        "func TestGoHttpScope(t *testing.T) {",
        "    assert.NotEqual(t, discountedCents, 200)",
        "    if resp.StatusCode == 200 {",
        '        assert.Equal(t, "ok", body)',
        "    }",
        "    assert.NotEqual(t, resp.StatusCode, 200)",
        "    require.NotEqual(t, got, http.StatusOK)",
        "    if resp.StatusCode == 200 {",
        '        t.Fatalf("expected error, got 200")',
        "    }",
        "}",
        "",
      ].join("\n"),
    );

    const rsPath = writeFixture(
      dir,
      "tests/http_scope_test.rs",
      [
        "#[test]",
        "fn rust_http_scope() {",
        "    assert_ne!(discounted_cents, 200);",
        "    assert_ne!(resp.status(), 200);",
        "    assert_ne!(resp.status(), StatusCode::OK);",
        "}",
        "",
      ].join("\n"),
    );

    const res = runWeakAssert(["--files", jsPath, pyPath, goPath, rsPath, "--format", "json"]);
    assert.equal(res.status, 1, `expected exit 1, got: ${res.stdout}`);

    const bySuffix = (suffix) =>
      res.payload.findings
        .filter((f) => f.file.endsWith(suffix))
        .map((f) => ({ rule: f.rule, line: f.line }));

    assert.deepEqual(bySuffix("http_scope.test.ts"), [
      { rule: "weak-negative-http-status", line: 11 },
      { rule: "weak-negative-http-status", line: 12 },
      { rule: "weak-negative-http-status", line: 13 },
      { rule: "weak-negative-http-status", line: 14 },
    ]);
    assert.deepEqual(bySuffix("test_http_scope.py"), [
      { rule: "weak-negative-http-status", line: 6 },
      { rule: "weak-negative-http-status", line: 7 },
    ]);
    assert.deepEqual(bySuffix("http_scope_test.go"), [
      { rule: "weak-negative-http-status", line: 9 },
      { rule: "weak-negative-http-status", line: 10 },
      { rule: "weak-negative-http-status", line: 11 },
    ]);
    assert.deepEqual(bySuffix("http_scope_test.rs"), [
      { rule: "weak-negative-http-status", line: 4 },
      { rule: "weak-negative-http-status", line: 5 },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Slice 3: P1/P2 dead regex, polyglot coverage, PBT precision, and HELP_TEXT
// ---------------------------------------------------------------------------

test("Python catches except ellipsis (...), balanced assert RHS tautologies, and requires Hypothesis event()/target() calls", () => {
  withTempDir("weak-assert-py-p1-", (dir) => {
    const pyPath = writeFixture(
      dir,
      "tests/test_py_p1.py",
      [
        "from hypothesis import assume, event, given, target, strategies as st",
        "",
        "def test_except_ellipsis_and_balanced_assert():",
        "    try:",
        "        do_thing()",
        "    except ValueError:",
        "        ...",
        "    assert compute(200, 1) == compute(200, 1)",
        '    assert (a, b) == (a, b), "must match"',
        "    assert compute(200, 1) == compute(200, 2)",
        "",
        "@given(st.integers())",
        "def test_hypothesis_var_named_event_is_still_unmeasured(n):",
        "    event = make_event(n)",
        "    assume(n > 10)",
        "    assert event.ok",
        "",
        "@given(st.integers())",
        "def test_hypothesis_event_and_target_calls_are_measured(n):",
        "    assume(n > 10)",
        '    event("positive")',
        "    target(float(n))",
        "    assert n > 0",
        "",
      ].join("\n"),
    );

    const res = runWeakAssert(["--files", pyPath, "--format", "json"]);
    assert.equal(res.status, 1, `expected exit 1, got: ${res.stdout}`);
    assert.deepEqual(
      res.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [
        { rule: "empty-catch-in-test", line: 6 },
        { rule: "tautological-assertion", line: 8 },
        { rule: "tautological-assertion", line: 9 },
        { rule: "unmeasured-pbt-precondition", line: 15 },
      ],
    );
  });
});

test("JS/TS handles typed declarations, anchored assert tokens, bare expect(), test.each/it.each, t.test(), and strict PBT measurement", () => {
  withTempDir("weak-assert-js-p1-", (dir) => {
    const tsPath = writeFixture(
      dir,
      "tests/js_p1.test.ts",
      [
        "import { test, it, expect } from 'vitest';",
        "import fc from 'fast-check';",
        "",
        "test('typed alias tautology', () => {",
        "  const expected: number = quote(200);",
        "  const actual: Record<string, number> = quote(200);",
        "  expect(actual).toEqual(expected);",
        "});",
        "",
        "test('bare words should/fail/throws/rejects are not assertions', () => {",
        "  const should = true;",
        "  const fail = 0;",
        "  const throws = false;",
        "  const rejects = [];",
        "  consume(should, fail, throws, rejects);",
        "});",
        "",
        "test('bare unfinished expect without matcher is non-asserting', () => {",
        "  const val = compute(1);",
        "  expect(val);",
        "});",
        "",
        "test('anchored fail() and .should count as assertions', () => {",
        "  if (!ok) fail('must succeed');",
        "});",
        "",
        "test.each([1, 2])('param test.each %i without assert', (n) => {",
        "  compute(n);",
        "});",
        "",
        "it.each([[1, 2]])('param it.each with assert', (a, b) => {",
        "  expect(a + 1).toBe(b);",
        "});",
        "",
        "test('node:test subtests via t.test', async (t) => {",
        "  await t.test('subtest missing assert', () => {",
        "    compute(1);",
        "  });",
        "  await t.test('subtest with tautology reported once', () => {",
        "    const x = compute(1);",
        "    expect(x).toBe(x);",
        "  });",
        "});",
        "",
        "test('fast-check endOnFailure and verbose do not count as discard measurement', () => {",
        "  fc.assert(",
        "    fc.property(fc.integer(), (n) => {",
        "      fc.pre(n > 10);",
        "      return n > 0;",
        "    }),",
        "    { endOnFailure: true, verbose: true },",
        "  );",
        "});",
        "",
      ].join("\n"),
    );

    const res = runWeakAssert(["--files", tsPath, "--format", "json"]);
    assert.equal(res.status, 1, `expected exit 1, got: ${res.stdout}`);
    assert.deepEqual(
      res.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [
        { rule: "tautological-assertion", line: 7 },
        { rule: "zero-assertion-test", line: 10 },
        { rule: "zero-assertion-test", line: 18 },
        { rule: "zero-assertion-test", line: 27 },
        { rule: "zero-assertion-test", line: 36 },
        { rule: "tautological-assertion", line: 41 },
        { rule: "unmeasured-pbt-precondition", line: 48 },
      ],
    );
  });
});

test("Go extracts t.Run subtest bodies without counting t.Run as assertion and catches init-statement empty err branch", () => {
  withTempDir("weak-assert-go-p1-", (dir) => {
    const goPath = writeFixture(
      dir,
      "subtests_test.go",
      [
        "package billing",
        'import "testing"',
        "",
        "func TestSubtests(t *testing.T) {",
        '    t.Run("missing assert subtest", func(t *testing.T) {',
        "        _ = computeQuote(100)",
        "    })",
        '    t.Run("valid assert subtest", func(t *testing.T) {',
        "        assert.Equal(t, 217, computeQuote(200))",
        "    })",
        '    t.Run("swallows inline err", func(t *testing.T) {',
        "        if err := saveQuote(); err != nil {}",
        "        assert.Equal(t, 1, 2)",
        "    })",
        "}",
        "",
      ].join("\n"),
    );

    const res = runWeakAssert(["--files", goPath, "--format", "json"]);
    assert.equal(res.status, 1, `expected exit 1, got: ${res.stdout}`);
    assert.deepEqual(
      res.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [
        { rule: "zero-assertion-test", line: 5 },
        { rule: "empty-catch-in-test", line: 12 },
      ],
    );
  });
});

test("Rust handles nested parens in matches!, contiguous leading attributes (#[should_panic] before #[test], #[ignore]), and per-block prop_assume!", () => {
  withTempDir("weak-assert-rs-p1-", (dir) => {
    const rsPath = writeFixture(
      dir,
      "tests/rust_p1_test.rs",
      [
        "#[should_panic]",
        "#[test]",
        "fn should_panic_before_test_is_exempt() {",
        "    boom();",
        "}",
        "",
        "#[test]",
        "#[ignore = \"wip\"]",
        "fn ignored_test_is_exempt() {",
        "    compute();",
        "}",
        "",
        "#[test]",
        "fn nested_matches_wildcard_caught() {",
        "    assert!(matches!(compute(1, 2), _));",
        "    assert!(matches!(compute(1, 2), Ok(_)));",
        "}",
        "",
        "proptest! {",
        "    #![proptest_config(ProptestConfig { max_local_rejects: 50, .. ProptestConfig::default() })]",
        "    #[test]",
        "    fn measured_proptest_block(x in 0..100i32) {",
        "        prop_assume!(x > 50);",
        "        prop_assert!(x > 0);",
        "    }",
        "}",
        "",
        "proptest! {",
        "    #[test]",
        "    fn unmeasured_proptest_block(x in 0..100i32) {",
        "        prop_assume!(x > 50);",
        "        prop_assert!(x > 0);",
        "    }",
        "}",
        "",
      ].join("\n"),
    );

    const res = runWeakAssert(["--files", rsPath, "--format", "json"]);
    assert.equal(res.status, 1, `expected exit 1, got: ${res.stdout}`);
    assert.deepEqual(
      res.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [
        { rule: "broad-wildcard-matcher", line: 15 },
        { rule: "unmeasured-pbt-precondition", line: 31 },
      ],
    );
  });
});

test("HELP_TEXT documents <skill-dir>/scripts/weak-assert-scan.mjs and single-binding alias scope", () => {
  const res = runWeakAssert(["--help"]);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /<skill-dir>\/scripts\/weak-assert-scan\.mjs/);
  assert.match(res.stdout, /JS\/TS/);
});

test("Adversarial edge cases: JSX zero-assert block with comment, tagged test.each, property division obj.return / 2, nested Go if, sibling Rust proptest fns", () => {
  withTempDir("weak-assert-adversarial-", (dir) => {
    const tsxPath = writeFixture(
      dir,
      "tests/edge.test.tsx",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('zero-assert JSX block with trailing comment is not dropped', () => {",
        "  render(<Button>OK</Button>); // comment",
        "});",
        "",
        "test('property named return divided by number does not start regex', () => {",
        "  const ratio = obj.return / 2;",
        "  expect(ratio).toBe(1);",
        "});",
        "",
        "test.each`",
        "  a | b",
        "  ${1} | ${2}",
        "`('tagged each without assert', ({ a, b }) => {",
        "  compute(a, b);",
        "});",
        "",
      ].join("\n"),
    );

    const goPath = writeFixture(
      dir,
      "edge_test.go",
      [
        "package edge",
        'import ( "net/http"; "testing" )',
        "",
        "func TestNestedIfOn200Clean(t *testing.T) {",
        "    if resp.StatusCode == 200 {",
        '        if body != "ok" {',
        '            t.Errorf("unexpected body: %s", body)',
        "        }",
        "    }",
        "}",
        "",
        "func TestStatusOKDirectFailCaught(t *testing.T) {",
        "    if resp.StatusCode == http.StatusOK {",
        '        t.Error("expected failure")',
        "    }",
        "}",
        "",
      ].join("\n"),
    );

    const rsPath = writeFixture(
      dir,
      "tests/edge_test.rs",
      [
        "proptest! {",
        "    #[test]",
        "    fn local_budget_does_not_leak_to_sibling(x in 0..10i32) {",
        "        let _cfg = ProptestConfig { max_local_rejects: 10, .. ProptestConfig::default() };",
        "        prop_assume!(x > 5);",
        "        prop_assert!(x > 0);",
        "    }",
        "    #[test]",
        "    fn sibling_without_budget_is_flagged(x in 0..10i32) {",
        "        prop_assume!(x > 5);",
        "        prop_assert!(x > 0);",
        "    }",
        "}",
        "",
      ].join("\n"),
    );

    const res = runWeakAssert(["--files", tsxPath, goPath, rsPath, "--format", "json"]);
    assert.equal(res.status, 1, `expected exit 1, got: ${res.stdout}`);
    const bySuffix = (suffix) =>
      res.payload.findings
        .filter((f) => f.file.endsWith(suffix))
        .map((f) => ({ rule: f.rule, line: f.line }));

    assert.deepEqual(bySuffix("edge.test.tsx"), [
      { rule: "zero-assertion-test", line: 3 },
      { rule: "zero-assertion-test", line: 12 },
    ]);
    assert.deepEqual(bySuffix("edge_test.go"), [
      { rule: "weak-negative-http-status", line: 13 },
    ]);
    assert.deepEqual(bySuffix("edge_test.rs"), [
      { rule: "unmeasured-pbt-precondition", line: 10 },
    ]);
  });
});

test("Audit P3: JS control-paren regex after if (cond) does not blind subsequent assertions", () => {
  withTempDir("weak-assert-audit-ctrl-", (dir) => {
    const filePath = writeFixture(
      dir,
      "tests/ctrl-regex.test.ts",
      [
        "test('control paren regex followed by tautology', () => {",
        "  const s = 'foo`bar';",
        "  if (s.length > 0) /foo`bar/.test(s);",
        "  expect(s).toBe(s);",
        "});",
        "",
      ].join("\n"),
    );
    const res = runWeakAssert(["--files", filePath, "--format", "json"]);
    assert.equal(res.status, 1, `expected tautological-assertion after if(cond) /regex/: ${res.stdout}`);
    assert.ok(
      res.payload.findings.some((f) => f.rule === "tautological-assertion" && f.line === 4),
      `missing line 4 tautology: ${JSON.stringify(res.payload.findings)}`,
    );
  });
});
