import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const WEAK_ASSERT_SCRIPT = resolve(
  REPO_ROOT,
  "skills/spec-tdd/scripts/weak-assert-scan.mjs",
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

// ---------------------------------------------------------------------------
// C-09: Python dedented closing triple quotes, PEP 701 f-strings, UTF-8 BOM
// ---------------------------------------------------------------------------

test("C-09: Python dedented closing triple quotes do not truncate top-level or unittest.TestCase bodies", () => {
  withTempDir("weak-assert-c09-triple-", (dir) => {
    const cleanPy = writeFixture(
      dir,
      "tests/test_dedented_triple_clean.py",
      [
        "import unittest",
        "",
        "def test_col0_closing_double_triple_quote():",
        '    sql = """',
        "SELECT id, amount",
        "FROM invoices",
        '""".strip()',
        '    assert sql.startswith("SELECT")',
        "",
        "def test_col0_closing_single_triple_quote():",
        "    doc = '''",
        "line 1",
        "line 2",
        "'''",
        '    assert "line 2" in doc',
        "",
        "class TestCaseDedented(unittest.TestCase):",
        "    def test_method_with_dedented_closing_quote(self):",
        '        payload = """',
        "  hello",
        '  """',
        '        self.assertEqual(payload.strip(), "hello")',
        "",
      ].join("\n"),
    );

    const badPy = writeFixture(
      dir,
      "tests/test_dedented_triple_bad.py",
      [
        "def test_tautology_after_dedented_closing_quote():",
        '    sql = """',
        "SELECT 1",
        '"""',
        "    assert sql == sql",
        "",
        "def test_zero_assert_with_dedented_closing_quote():",
        '    sql = """',
        "assert True",
        '"""',
        "    compute(sql)",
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
        { rule: "tautological-assertion", line: 5 },
        { rule: "zero-assertion-test", line: 7 },
      ],
    );
  });
});

test("C-09: Python 3.12 PEP 701 reused-quote f-strings and leading UTF-8 BOM lex cleanly", () => {
  withTempDir("weak-assert-c09-pep701-bom-", (dir) => {
    const cleanPy = writeFixture(
      dir,
      "tests/test_pep701_bom_clean.py",
      "\uFEFF" +
        [
          "def test_bom_and_pep701_reused_quotes():",
          '    msg = f"error: {fmt("mock.ANY")}"',
          "    single = f'val: {fmt('mock.ANY')}'",
          '    nested = f"outer {f"inner {fmt("mock.ANY")}"}"',
          '    formatted = f"num: {value:\'^10}"',
          '    assert msg.startswith("error:")',
          '    assert single.startswith("val:")',
          '    assert nested.startswith("outer")',
          '    assert formatted.startswith("num:")',
          "",
        ].join("\n"),
    );

    const badPy = writeFixture(
      dir,
      "tests/test_pep701_bom_bad.py",
      "\uFEFF" +
        [
          "def test_bom_first_line_zero_assert():",
          '    msg = f"error: {fmt("not_a_wildcard")}"',
          "    consume(msg)",
          "",
          "def test_real_wildcard_inside_fstring_expr_caught():",
          '    msg = f"got {mock.ANY}"',
          "    assert msg == expected",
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
        { rule: "broad-wildcard-matcher", line: 6 },
      ],
    );
  });
});

// ---------------------------------------------------------------------------
// C-10: JS/TSX JSX text children, regex ++/-- & '/', extractJsCallbackBlock
// ---------------------------------------------------------------------------

test("C-10: JSX text apostrophes and URLs in .tsx/.jsx do not corrupt lexing while expressions inside {} stay active", () => {
  withTempDir("weak-assert-c10-jsx-", (dir) => {
    const tsxPath = writeFixture(
      dir,
      "tests/alerts.test.tsx",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('JSX text apostrophe and URL do not corrupt following assertions', () => {",
        "  render(<Alert>Can't save — visit https://example.com/help</Alert>);",
        "  render(<a>https://example.com</a>);",
        "  expect(screen.getByRole('alert')).toHaveTextContent('save');",
        "});",
        "",
        "test('zero-assert test after JSX text apostrophe/URL is still caught', () => {",
        "  render(<Alert>Can't save</Alert>);",
        "  render(<a>https://example.com</a>);",
        "});",
        "",
        "test('JS expression inside JSX braces is still scanned while JSX text wildcard is ignored', () => {",
        "  const val = 42;",
        "  render(<Box onClick={() => expect(val).toBe(val)}>Don't call expect.anything() here</Box>);",
        "});",
        "",
        "const genericHelper = <T extends object>(x: T) => x;",
        "test('TS generic arrow in tsx does not trigger JSX mode', () => {",
        "  const a = 1;",
        "  const b = 2;",
        "  expect(a < b && b > a).toBe(true);",
        "  expect(genericHelper({ ok: true })).toEqual({ ok: true });",
        "});",
        "",
      ].join("\n"),
    );

    const jsxPath = writeFixture(
      dir,
      "tests/link.test.jsx",
      [
        "test('jsx file handles apostrophes and URLs cleanly', () => {",
        "  render(<p>It's live at https://example.com/docs</p>);",
        "  expect(1 + 1).toBe(2);",
        "});",
        "",
      ].join("\n"),
    );

    const tsxRes = runWeakAssert(["--files", tsxPath, "--format", "json"]);
    assert.equal(tsxRes.status, 1, `expected exit 1, got: ${tsxRes.stdout}`);
    assert.deepEqual(
      tsxRes.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [
        { rule: "zero-assertion-test", line: 9 },
        { rule: "tautological-assertion", line: 16 },
      ],
    );

    const jsxRes = runWeakAssert(["--files", jsxPath, "--format", "json"]);
    assert.equal(jsxRes.status, 0, `expected exit 0, got: ${jsxRes.stdout}`);
    assert.deepEqual(jsxRes.payload.findings, []);
  });
});

test("C-10: Regex lexing handles postfix ++/-- division and division before regex literal", () => {
  withTempDir("weak-assert-c10-regex-", (dir) => {
    const tsPath = writeFixture(
      dir,
      "tests/regex_div.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('postfix n++ / 2 and n-- / 2 do not open regex literals', () => {",
        "  let n = 4;",
        "  const a = n++ / 2;",
        "  const b = n-- / 2;",
        "  const c = 'a`b';",
        "  expect(a).toBe(2);",
        "  expect(b).toBe(2.5);",
        "  expect(c).toBe('a`b');",
        "});",
        "",
        "test('10 / /foo`bar/ lexes regex containing backtick without corrupting following test', () => {",
        "  const weird = 10 / Number(/foo`bar/.test('foo`bar'));",
        "  const ratio = 10 / /foo`bar/.source.length;",
        "  expect(weird).toBe(10);",
        "  expect(ratio).toBeGreaterThan(1);",
        "});",
        "",
        "test('tautology after ++/-- and / /regex/ is still caught', () => {",
        "  const v = 7;",
        "  expect(v).toBe(v);",
        "});",
        "",
      ].join("\n"),
    );

    const res = runWeakAssert(["--files", tsPath, "--format", "json"]);
    assert.equal(res.status, 1, `expected exit 1, got: ${res.stdout}`);
    assert.deepEqual(
      res.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [{ rule: "tautological-assertion", line: 22 }],
    );
  });
});

test("C-10: extractJsCallbackBlock handles Playwright destructured async function, default arrow params, and functionUnderTest", () => {
  withTempDir("weak-assert-c10-cb-", (dir) => {
    const cleanPath = writeFixture(
      dir,
      "tests/callbacks_clean.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('playwright destructured async function', async function ({ page }): Promise<void> {",
        "  await page.goto('/login');",
        "  expect(page.url()).toContain('/login');",
        "});",
        "",
        "test('playwright destructured async function with object return type', async function ({ page }): { ok: boolean } {",
        "  expect(page).not.toBeNull();",
        "  return { ok: true };",
        "});",
        "",
        "test('arrow callback with default arrow parameter', (cb = () => {}) => {",
        "  const out = cb();",
        "  expect(out).toBeUndefined();",
        "});",
        "",
        "test('arrow callback calling functionUnderTest in default param', (x = functionUnderTest()) => {",
        "  expect(x).toBe(1);",
        "});",
        "",
      ].join("\n"),
    );

    const badPath = writeFixture(
      dir,
      "tests/callbacks_bad.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('playwright destructured async function without assert', async function ({ page }) {",
        "  await page.goto('/login');",
        "});",
        "",
        "test('arrow with default arrow param without assert', (cb = () => {}) => {",
        "  cb();",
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
      [
        { rule: "zero-assertion-test", line: 3 },
        { rule: "zero-assertion-test", line: 7 },
      ],
    );
  });
});

// ---------------------------------------------------------------------------
// C-43: Narrow STATUS_BEARING_RE (no bare res/resp/response or res.amount FP)
// ---------------------------------------------------------------------------

test("C-43: STATUS_BEARING_RE ignores bare res/resp/response and non-status fields while catching status properties and bracket keys", () => {
  withTempDir("weak-assert-c43-status-", (dir) => {
    const jsPath = writeFixture(
      dir,
      "tests/status_narrow.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "import assert from 'node:assert/strict';",
        "",
        "test('bare res/resp/response and non-status fields are clean', () => {",
        "  expect(res).not.toBe(200);",
        "  expect(resp).not.toBe(201);",
        "  expect(response).not.toEqual(204);",
        "  expect(res.amount).not.toBe(200);",
        "  expect(response.totalCents).not.toBe(200);",
        "  expect(res['amount']).not.toBe(200);",
        "  assert.notStrictEqual(res.count, 200);",
        "  assert(resp.latencyMs !== 200);",
        "});",
        "",
        "test('status properties, optional chaining, and bracket status keys are caught', () => {",
        "  expect(res.status).not.toBe(200);",
        "  expect(res?.statusCode).not.toBe(201);",
        "  expect(resp.code).not.toEqual(204);",
        "  expect(response['status']).not.toBe(200);",
        '  expect(res?.["status_code"]).not.toStrictEqual(200);',
        "  assert.notEqual(httpStatus, 200);",
        "});",
        "",
      ].join("\n"),
    );

    const pyPath = writeFixture(
      dir,
      "tests/test_status_narrow.py",
      [
        "def test_non_status_fields_clean():",
        "    assert res != 200",
        "    assert response.total_cents != 200",
        '    assert resp["amount"] != 200',
        "",
        "def test_status_bracket_and_code_caught():",
        '    assert resp["status_code"] != 200',
        "    assert response.code != 201",
        "",
      ].join("\n"),
    );

    const res = runWeakAssert(["--files", jsPath, pyPath, "--format", "json"]);
    assert.equal(res.status, 1, `expected exit 1, got: ${res.stdout}`);
    const bySuffix = (suffix) =>
      res.payload.findings
        .filter((f) => f.file.endsWith(suffix))
        .map((f) => ({ rule: f.rule, line: f.line }));

    assert.deepEqual(bySuffix("status_narrow.test.ts"), [
      { rule: "weak-negative-http-status", line: 16 },
      { rule: "weak-negative-http-status", line: 17 },
      { rule: "weak-negative-http-status", line: 18 },
      { rule: "weak-negative-http-status", line: 19 },
      { rule: "weak-negative-http-status", line: 20 },
      { rule: "weak-negative-http-status", line: 21 },
    ]);
    assert.deepEqual(bySuffix("test_status_narrow.py"), [
      { rule: "weak-negative-http-status", line: 7 },
      { rule: "weak-negative-http-status", line: 8 },
    ]);
  });
});

// ---------------------------------------------------------------------------
// C-44: Post-second side effects in bL && bR, multiline RHS, leading .method(
// ---------------------------------------------------------------------------

test("C-44: isTautologicalPair checks side effects after second declaration and collects multiline chained/operator RHS", () => {
  withTempDir("weak-assert-c44-aliases-", (dir) => {
    const cleanPath = writeFixture(
      dir,
      "tests/aliases_clean.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('mutateInPlace after second declaration invalidates alias tautology', () => {",
        "  const a = make();",
        "  const b = make();",
        "  mutateInPlace(a);",
        "  expect(a).toEqual(b);",
        "});",
        "",
        "test('indexed array method call after second declaration invalidates alias tautology', () => {",
        "  const a = makeList();",
        "  const b = makeList();",
        "  rows[0].mutate(a);",
        "  expect(a).toEqual(b);",
        "});",
        "",
        "test('multiline method chain RHS with different arguments is not tautological', () => {",
        "  const a = makeBuilder()",
        "    .withFlag(true)",
        "    .build();",
        "  const b = makeBuilder()",
        "    .withFlag(false)",
        "    .build();",
        "  expect(a).toEqual(b);",
        "});",
        "",
        "test('multiline binary and optional chain RHS with different operands is not tautological', () => {",
        "  const x = compute(1) +",
        "    compute(2)",
        "  const y = compute(1) +",
        "    compute(3)",
        "  expect(x).toBe(y)",
        "",
        "  const p = fetchUser()",
        "    ?.profile('a')",
        "  const q = fetchUser()",
        "    ?.profile('b')",
        "  expect(p).toEqual(q)",
        "});",
        "",
      ].join("\n"),
    );

    const badPath = writeFixture(
      dir,
      "tests/aliases_bad.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('identical multiline method chains without side effects remain tautological', () => {",
        "  const a = makeBuilder()",
        "    .withFlag(true)",
        "    .build();",
        "  const b = makeBuilder()",
        "    .withFlag(true)",
        "    .build();",
        "  expect(a).toEqual(b);",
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
      [{ rule: "tautological-assertion", line: 10 }],
    );
  });
});

// ---------------------------------------------------------------------------
// C-42 (JS/TS): Matcher invocation, node:assert imports, Supertest, Vitest,
//               call-expr tautology restriction, soft/resolves, test.each<T>,
//               test.concurrent.only, Deno.test object form, regex spacing
// ---------------------------------------------------------------------------

test("C-42 JS/TS: unfinished expect chains and expect.assertions(0) trigger zero-assertion-test while valid idioms pass", () => {
  withTempDir("weak-assert-c42-js-asserts-", (dir) => {
    const badPath = writeFixture(
      dir,
      "tests/unfinished_expect.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('uninvoked matcher property', () => {",
        "  expect(res.status).toBe;",
        "});",
        "",
        "test('uninvoked modifier property', () => {",
        "  expect(value).not;",
        "});",
        "",
        "test('expect.assertions(0) is not a real assertion', () => {",
        "  expect.assertions(0);",
        "  doWork();",
        "});",
        "",
        "test('local ok() without node:assert import is not an assertion', () => {",
        "  ok(compute());",
        "});",
        "",
      ].join("\n"),
    );

    const cleanPath = writeFixture(
      dir,
      "tests/valid_idioms.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "import assert, { strictEqual, deepStrictEqual, notStrictEqual, ok, throws, rejects, doesNotThrow, match, fail } from 'node:assert/strict';",
        "",
        "test('parenthesized/negated assert(!err)', () => {",
        "  assert(!err);",
        "});",
        "",
        "test('imported strictEqual', () => { strictEqual(compute(), 1); });",
        "test('imported deepStrictEqual', () => { deepStrictEqual(compute(), { a: 1 }); });",
        "test('imported notStrictEqual', () => { notStrictEqual(compute(), 0); });",
        "test('imported ok', () => { ok(compute()); });",
        "test('imported throws', () => { throws(() => boom()); });",
        "test('imported rejects', async () => { await rejects(async () => boom()); });",
        "test('imported doesNotThrow', () => { doesNotThrow(() => safe()); });",
        "test('imported match', () => { match(label(), /^ok/); });",
        "test('imported fail', () => { if (!ready) fail('not ready'); });",
        "",
        "test('vitest expect.unreachable and expect.fail', () => {",
        "  if (bad) expect.unreachable('should not reach');",
        "});",
        "",
        "test('vitest expect.fail', () => {",
        "  if (bad) expect.fail('failed');",
        "});",
        "",
        "test('expect.assertions(1) and expect.hasAssertions()', () => {",
        "  expect.assertions(1);",
        "  runCallback();",
        "});",
        "",
        "test('supertest chained .expect(204) and .expect(200, body)', async () => {",
        "  await request(app).delete('/items/1').expect(204);",
        "});",
        "",
        "test('supertest chained .expect(200, payload)', async () => {",
        "  await request(app).get('/items/1').expect(200, { id: 1 });",
        "});",
        "",
      ].join("\n"),
    );

    const badRes = runWeakAssert(["--files", badPath, "--format", "json"]);
    assert.equal(badRes.status, 1, `expected exit 1, got: ${badRes.stdout}`);
    assert.deepEqual(
      badRes.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [
        { rule: "zero-assertion-test", line: 3 },
        { rule: "zero-assertion-test", line: 7 },
        { rule: "zero-assertion-test", line: 11 },
        { rule: "zero-assertion-test", line: 16 },
      ],
    );

    const cleanRes = runWeakAssert(["--files", cleanPath, "--format", "json"]);
    assert.equal(cleanRes.status, 0, `expected exit 0, got: ${cleanRes.stdout}`);
    assert.deepEqual(cleanRes.payload.findings, []);
  });
});

test("C-42 JS/TS: call-expression tautology restriction, expect.soft/resolves, test.each<T>, test.concurrent.only, Deno.test object form, and regex spacing", () => {
  withTempDir("weak-assert-c42-js-taut-", (dir) => {
    const cleanPath = writeFixture(
      dir,
      "tests/js_c42_clean.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('singleton identity call-vs-call is not a blocking tautology FP', () => {",
        "  expect(getInstance()).toBe(getInstance());",
        "  expect(Registry.getInstance()).toBe(Registry.getInstance());",
        "  expect(createSnapshot('a')).toEqual(createSnapshot('a'));",
        "});",
        "",
        "test('regex literals with different spacing are not tautological', () => {",
        "  expect(/a +/).toEqual(/a+/);",
        "  expect(match(/a +/)).toBe(match(/a+/));",
        "});",
        "",
        "test.each<[number, number]>([[1, 2]])('generic test.each with assert %i', (a, b) => {",
        "  expect(a + 1).toBe(b);",
        "});",
        "",
        "test.concurrent.only('chained modifiers with assert', () => {",
        "  expect(compute()).toBe(42);",
        "});",
        "",
        "Deno.test({",
        "  name: 'deno object shorthand with assert',",
        "  fn() {",
        "    assertEquals(compute(), 1);",
        "  },",
        "});",
        "",
      ].join("\n"),
    );

    const badPath = writeFixture(
      dir,
      "tests/js_c42_bad.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "",
        "test('real binding tautologies, expect.soft, and resolves still trigger', async () => {",
        "  const a = fn();",
        "  expect(a).toBe(a);",
        "  expect.soft(a).toBe(a);",
        "  await expect(p).resolves.toBe(p);",
        "  expect(/a +/).toEqual(/a +/);",
        "});",
        "",
        "test.each<number>([1, 2])('generic test.each missing assert %i', (n) => {",
        "  compute(n);",
        "});",
        "",
        "test.concurrent.only('chained modifiers missing assert', () => {",
        "  compute(1);",
        "});",
        "",
        "Deno.test({",
        "  name,",
        "  fn() {",
        "    compute(1);",
        "  },",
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
      [
        { rule: "tautological-assertion", line: 5 },
        { rule: "tautological-assertion", line: 6 },
        { rule: "tautological-assertion", line: 7 },
        { rule: "tautological-assertion", line: 8 },
        { rule: "zero-assertion-test", line: 11 },
        { rule: "zero-assertion-test", line: 15 },
        { rule: "zero-assertion-test", line: 19 },
      ],
    );
  });
});

// ---------------------------------------------------------------------------
// C-42 (Python, Go, Rust): Assertion recognition, tautologies, offsets, macros
// ---------------------------------------------------------------------------

test("C-42 Python: self.fail(), uncalled nested helper, parenthesized/multiline assert, and self.assertEqual(x, x)", () => {
  withTempDir("weak-assert-c42-py-", (dir) => {
    const cleanPy = writeFixture(
      dir,
      "tests/test_c42_py_clean.py",
      [
        "import unittest",
        "",
        "class TestValid(unittest.TestCase):",
        "    def test_self_fail_counts_as_assertion(self):",
        "        if unexpected():",
        '            self.fail("must not happen")',
        "",
        "    def test_called_nested_helper_counts(self):",
        "        def helper():",
        "            self.assertEqual(actual, expected)",
        "        helper()",
        "",
        "    def test_multiline_and_parens_distinct_values_clean(self):",
        "        assert (lhs == rhs)",
        "        assert (",
        "            compute(1) == compute(2)",
        "        )",
        "        self.assertEqual(lhs, rhs)",
        "",
      ].join("\n"),
    );

    const badPy = writeFixture(
      dir,
      "tests/test_c42_py_bad.py",
      [
        "import unittest",
        "",
        "def test_uncalled_nested_helper_does_not_satisfy_outer():",
        "    def helper():",
        "        assert True",
        "    compute_only()",
        "",
        "class TestTautologies(unittest.TestCase):",
        "    def test_parenthesized_multiline_and_unittest_tautologies(self):",
        "        assert (x == x)",
        "        assert (",
        "            y == y",
        "        )",
        "        self.assertEqual(z, z)",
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
        { rule: "zero-assertion-test", line: 3 },
        { rule: "tautological-assertion", line: 10 },
        { rule: "tautological-assertion", line: 11 },
        { rule: "tautological-assertion", line: 14 },
      ],
    );
  });
});

test("C-42 Go: *testing.T parameter binding, discarded reflect.DeepEqual, and multiline t.Run offset", () => {
  withTempDir("weak-assert-c42-go-", (dir) => {
    const cleanGo = writeFixture(
      dir,
      "c42_clean_test.go",
      [
        "package api",
        'import ( "net/http"; "reflect"; "testing" )',
        "",
        "func TestLoggerErrorOn200IsNotWeakHttp(tb *testing.T) {",
        "    if resp.StatusCode == 200 {",
        '        logger.Error("info log, not test failure")',
        "    }",
        "    if !reflect.DeepEqual(got, want) {",
        '        tb.Errorf("got %v, want %v", got, want)',
        "    }",
        "}",
        "",
        "func TestMultilineTRunWithAssert(t *testing.T) {",
        "    t.Run(",
        '        "multiline valid subtest",',
        "        func(sub *testing.T) {",
        '            sub.Fatalf("boom: %s", err.Error())',
        "        },",
        "    )",
        "}",
        "",
      ].join("\n"),
    );

    const badGo = writeFixture(
      dir,
      "c42_bad_test.go",
      [
        "package api",
        'import ( "reflect"; "testing" )',
        "",
        "func TestErrErrorIsNotAssertion(t *testing.T) {",
        "    _ = err.Error()",
        "}",
        "",
        "func TestLoggerErrorIsNotAssertion(t *testing.T) {",
        '    logger.Error("logged")',
        "}",
        "",
        "func TestDiscardedReflectDeepEqualIsNotAssertion(t *testing.T) {",
        "    reflect.DeepEqual(got, want)",
        "}",
        "",
        "func TestMultilineTRunMissingAssert(t *testing.T) {",
        "    t.Run(",
        '        "multiline empty subtest",',
        "        func(sub *testing.T) {",
        "            _ = err.Error()",
        "        },",
        "    )",
        "}",
        "",
      ].join("\n"),
    );

    const cleanRes = runWeakAssert(["--files", cleanGo, "--format", "json"]);
    assert.equal(cleanRes.status, 0, `expected exit 0, got: ${cleanRes.stdout}`);
    assert.deepEqual(cleanRes.payload.findings, []);

    const badRes = runWeakAssert(["--files", badGo, "--format", "json"]);
    assert.equal(badRes.status, 1, `expected exit 1, got: ${badRes.stdout}`);
    assert.deepEqual(
      badRes.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [
        { rule: "zero-assertion-test", line: 4 },
        { rule: "zero-assertion-test", line: 8 },
        { rule: "zero-assertion-test", line: 12 },
        { rule: "zero-assertion-test", line: 17 },
      ],
    );
  });
});

test("C-42 Rust: generalized assert macros, Result-returning tests, -> in generics, [/{ delimiters, and 'a lifetimes", () => {
  withTempDir("weak-assert-c42-rs-", (dir) => {
    const cleanRs = writeFixture(
      dir,
      "tests/c42_rs_clean_test.rs",
      [
        "#[test]",
        "fn third_party_assert_macros_are_recognized() {",
        "    insta::assert_snapshot!(render());",
        "    claims::assert_err!(parse_bad());",
        "    approx::assert_relative_eq!(actual, 1.0);",
        "    expect_that!(value, eq(42));",
        "    assert_that!(items).has_length(3);",
        "}",
        "",
        "#[test]",
        "fn result_returning_test_with_try_operator() -> Result<(), Box<dyn std::error::Error>> {",
        "    let parsed = parse_input()?;",
        "    let _ = parsed;",
        "    Ok(())",
        "}",
        "",
        "#[test]",
        "fn result_returning_test_with_explicit_err() -> anyhow::Result<()> {",
        '    if !valid() { return Err(anyhow::anyhow!("invalid")); }',
        "    Ok(())",
        "}",
        "",
        "#[test]",
        "fn generic_fn_bound_with_arrow_and_distinct_lifetimes_clean<F: Fn() -> i32>() {",
        "    assert_eq!(left as &'a str, right as &'a str);",
        "    assert_eq!('a', 'b');",
        "}",
        "",
      ].join("\n"),
    );

    const badRs = writeFixture(
      dir,
      "tests/c42_rs_bad_test.rs",
      [
        "#[test]",
        "fn result_returning_without_try_or_err_still_flagged() -> Result<(), String> {",
        "    compute();",
        "    Ok(())",
        "}",
        "",
        "#[test]",
        "fn generic_fn_bound_with_arrow_missing_assert<F: Fn() -> i32>() {",
        "    compute();",
        "}",
        "",
        "#[test]",
        "fn bracket_and_brace_delimiters_and_lifetimes_caught() {",
        "    assert_eq![x, x];",
        "    assert_eq!{val as &'a str, val as &'b str};",
        "    assert!(matches![out, _]);",
        "    assert_ne![resp.status(), 200];",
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
        { rule: "zero-assertion-test", line: 1 },
        { rule: "zero-assertion-test", line: 7 },
        { rule: "tautological-assertion", line: 14 },
        { rule: "tautological-assertion", line: 15 },
        { rule: "broad-wildcard-matcher", line: 16 },
        { rule: "weak-negative-http-status", line: 17 },
      ],
    );
  });
});

// ---------------------------------------------------------------------------
// C-45: Pipe-safe >64 KB stdout drain before exit
// ---------------------------------------------------------------------------

test("C-45: piped stdout > 64 KB flushes complete valid JSON without truncation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "weak-assert-c45-pipe-"));
  try {
    // Generate ~450 findings (~130+ KB formatted JSON) to exceed 64 KB OS pipe buffer
    const lines = ["import { test, expect } from 'vitest';", ""];
    const count = 450;
    for (let i = 0; i < count; i += 1) {
      lines.push(`test('large piped test case number ${String(i).padStart(4, "0")} verifying drain', () => {`);
      lines.push(`  computeWork(${i});`);
      lines.push("});");
    }
    const bigFile = writeFixture(dir, "tests/big_pipe.test.ts", lines.join("\n") + "\n");

    const { code, stdout, stderr } = await new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(process.execPath, [WEAK_ASSERT_SCRIPT, "--files", bigFile, "--format", "json"], {
        cwd: REPO_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const outChunks = [];
      const errChunks = [];
      child.stdout.on("data", (chunk) => outChunks.push(chunk));
      child.stderr.on("data", (chunk) => errChunks.push(chunk));
      child.on("error", rejectPromise);
      child.on("close", (exitCode) => {
        resolvePromise({
          code: exitCode,
          stdout: Buffer.concat(outChunks).toString("utf8"),
          stderr: Buffer.concat(errChunks).toString("utf8"),
        });
      });
    });

    assert.equal(code, 1, `expected exit 1, stderr=${stderr}`);
    assert.ok(Buffer.byteLength(stdout, "utf8") > 65536, `expected > 64KB JSON output, got ${Buffer.byteLength(stdout, "utf8")} bytes`);
    const payload = JSON.parse(stdout);
    assert.equal(payload.summary.blockingCount, count);
    assert.equal(payload.findings.length, count);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// C-46: Directory walk symlinks, cycle guard, broken symlink, dedup, EACCES
// ---------------------------------------------------------------------------

test("C-46: directory walk follows symlinks with cycle guard, deduplicates canonical paths, and exits 2 on broken symlink / EACCES", () => {
  withTempDir("weak-assert-c46-walk-", (dir) => {
    const externalDir = join(dir, "external");
    const realFile = writeFixture(
      externalDir,
      "real.test.ts",
      [
        "import { test } from 'vitest';",
        "test('symlinked zero assert', () => {",
        "  compute();",
        "});",
        "",
      ].join("\n"),
    );

    const scanDir = join(dir, "suite");
    mkdirSync(scanDir, { recursive: true });
    const linkFile = join(scanDir, "linked.test.ts");
    const cycleLink = join(scanDir, "loop_dir");
    const brokenDir = join(dir, "broken_suite");
    mkdirSync(brokenDir, { recursive: true });
    let symlinksSupported = true;
    try {
      symlinkSync(realFile, linkFile);
      symlinkSync(scanDir, cycleLink, process.platform === "win32" ? "junction" : "dir");
      symlinkSync(join(dir, "does_not_exist.test.ts"), join(brokenDir, "broken.test.ts"));
    } catch (err) {
      if (process.platform === "win32" && err && err.code === "EPERM") {
        symlinksSupported = false;
      } else {
        throw err;
      }
    }

    if (symlinksSupported) {
      // 1. Directory walk follows symlinked file and avoids infinite cycle
      const dirRes = runWeakAssert(["--files", scanDir, "--format", "json"]);
      assert.equal(dirRes.status, 1, `expected exit 1, got ${dirRes.status}: ${dirRes.stdout} ${dirRes.stderr}`);
      assert.equal(dirRes.payload.scannedFiles.length, 1);
      assert.equal(dirRes.payload.findings.length, 1);
      assert.equal(dirRes.payload.findings[0].rule, "zero-assertion-test");

      // 2. Duplicate --files arguments (same path or symlink to same target) are deduplicated
      const dupRes = runWeakAssert(["--files", realFile, realFile, linkFile, "--format", "json"]);
      assert.equal(dupRes.status, 1, `expected exit 1, got ${dupRes.status}: ${dupRes.stdout}`);
      assert.equal(dupRes.payload.scannedFiles.length, 1, `expected deduplicated scannedFiles, got ${JSON.stringify(dupRes.payload.scannedFiles)}`);
      assert.equal(dupRes.payload.findings.length, 1, `expected 1 deduplicated finding, got ${JSON.stringify(dupRes.payload.findings)}`);

      // 3. Broken symlink inside walked directory exits 2 cleanly with error on stderr & empty stdout
      const brokenRes = runWeakAssert(["--files", brokenDir, "--format", "json"]);
      assert.equal(brokenRes.status, 2, `expected exit 2 on broken symlink, got ${brokenRes.status}: ${brokenRes.stderr}`);
      assert.equal(brokenRes.stdout.trim(), "");
      assert.match(brokenRes.stderr, /ERROR:/);
    } else {
      // Fallback on unprivileged Windows: still verify duplicate regular --files deduplication
      const dupRes = runWeakAssert(["--files", realFile, realFile, "--format", "json"]);
      assert.equal(dupRes.status, 1, `expected exit 1, got ${dupRes.status}: ${dupRes.stdout}`);
      assert.equal(dupRes.payload.scannedFiles.length, 1);
      assert.equal(dupRes.payload.findings.length, 1);
    }

    // 4. Unreadable subdirectory (EACCES) exits 2 cleanly with empty stdout (POSIX non-root)
    if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
      const lockedParent = join(dir, "locked_suite");
      const lockedSub = join(lockedParent, "secret");
      mkdirSync(lockedSub, { recursive: true });
      chmodSync(lockedSub, 0o000);
      try {
        const eaccesRes = runWeakAssert(["--files", lockedParent, "--format", "json"]);
        assert.equal(eaccesRes.status, 2, `expected exit 2 on EACCES, got ${eaccesRes.status}: ${eaccesRes.stderr}`);
        assert.equal(eaccesRes.stdout.trim(), "");
        assert.match(eaccesRes.stderr, /ERROR:/);
      } finally {
        chmodSync(lockedSub, 0o755);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// C-66: Hypothesis max_examples does not suppress advisory; fast-check numSkips
// ---------------------------------------------------------------------------

test("C-66: Hypothesis @settings(max_examples=...) does not suppress unmeasured-pbt-precondition and fast-check numSkips is recognized", () => {
  withTempDir("weak-assert-c66-pbt-", (dir) => {
    const pyPath = writeFixture(
      dir,
      "tests/test_c66_hypothesis.py",
      [
        "from hypothesis import HealthCheck, assume, event, given, settings, strategies as st",
        "",
        "@given(st.integers())",
        "@settings(max_examples=200)",
        "def test_max_examples_alone_still_advisory(n):",
        "    assume(n > 0)",
        "    assert n >= 1",
        "",
        "@given(st.integers())",
        "@settings(suppress_health_check=[HealthCheck.filter_too_much])",
        "def test_suppressed_filter_too_much_with_event_still_advisory(n):",
        "    assume(n > 10)",
        '    event("gt10")',
        "    assert n > 0",
        "",
        "@given(st.integers())",
        "@settings(max_examples=200)",
        "def test_event_measurement_without_suppression_clean(n):",
        "    assume(n > 0)",
        '    event("positive")',
        "    assert n >= 1",
        "",
      ].join("\n"),
    );

    const jsPath = writeFixture(
      dir,
      "tests/c66_fastcheck.test.ts",
      [
        "import { test, expect } from 'vitest';",
        "import fc from 'fast-check';",
        "",
        "test('fast-check numSkips counts as discard measurement', () => {",
        "  const details = fc.check(",
        "    fc.property(fc.integer(), (n) => {",
        "      fc.pre(n > 0);",
        "      return n >= 1;",
        "    }),",
        "  );",
        "  expect(details.numSkips).toBeLessThan(20);",
        "});",
        "",
        "test('nonexistent skipCount does not suppress unmeasured-pbt-precondition', () => {",
        "  const skipCount = 0;",
        "  fc.assert(",
        "    fc.property(fc.integer(), (n) => {",
        "      fc.pre(n > 0);",
        "      return n >= 1;",
        "    }),",
        "  );",
        "  expect(skipCount).toBe(0);",
        "});",
        "",
      ].join("\n"),
    );

    const pyRes = runWeakAssert(["--files", pyPath, "--format", "json"]);
    assert.equal(pyRes.status, 0, `expected exit 0 (advisory only), got: ${pyRes.stdout}`);
    assert.equal(pyRes.payload.summary.blockingCount, 0);
    assert.deepEqual(
      pyRes.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [
        { rule: "unmeasured-pbt-precondition", line: 6 },
        { rule: "unmeasured-pbt-precondition", line: 12 },
      ],
    );

    const jsRes = runWeakAssert(["--files", jsPath, "--format", "json"]);
    assert.equal(jsRes.status, 0, `expected exit 0 (advisory only), got: ${jsRes.stdout}`);
    assert.equal(jsRes.payload.summary.blockingCount, 0);
    assert.deepEqual(
      jsRes.payload.findings.map((f) => ({ rule: f.rule, line: f.line })),
      [{ rule: "unmeasured-pbt-precondition", line: 18 }],
    );
  });
});

// ---------------------------------------------------------------------------
// C-91: HELP_TEXT fixes (/.*/ instead of /.* /, documents matches! & mock.Anything)
// ---------------------------------------------------------------------------

test("C-91: HELP_TEXT renders /.*/ cleanly and documents Rust matches! and Go mock.Anything", () => {
  const res = runWeakAssert(["--help"]);
  assert.equal(res.status, 0);
  assert.ok(!res.stdout.includes("/.* /"), "HELP_TEXT must not contain typo '/.* /'");
  assert.match(res.stdout, /\/\.\*\//);
  assert.match(res.stdout, /matches!/);
  assert.match(res.stdout, /mock\.Anything/);
});
