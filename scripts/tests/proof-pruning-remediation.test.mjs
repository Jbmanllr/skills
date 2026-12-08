import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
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

function runSeamScan(args, cwd = REPO_ROOT) {
  return spawnSync(process.execPath, [SEAM_SCAN_SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
  });
}

// ---------------------------------------------------------------------------
// Slice 1: Glob / Config Engine & Orphan Discovery (S3-01, T-17)
// ---------------------------------------------------------------------------

test("seam-scan: recursively translates wildcards and negated classes inside brace globs without SyntaxError", () => {
  withTempDir("seam-glob-brace-", (dir) => {
    writeFixture(dir, "src/ok.ts", "export const ok = 1;\n");
    writeFixture(dir, "tests/a.test.ts", "export {};\n");
    writeFixture(dir, "tests/b.spec.ts", "export {};\n");
    writeFixture(dir, "tests/c.test.js", "export {};\n");
    writeFixture(dir, "tests/ignored.spec.py", "def test_x(): assert True\n");

    const res = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "<rootDir>/tests/{*.test.ts,*.spec.ts,*.test.[!p]s}",
      "--format",
      "json",
    ]);
    assert.equal(
      res.status,
      1,
      `expected exit 1 (only tests/ignored.spec.py orphan), got ${res.status}: stdout=${res.stdout} stderr=${res.stderr}`,
    );
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.orphanCheckSkipped, false);
    assert.deepEqual(payload.orphanTestFiles, ["tests/ignored.spec.py"]);

    // Leading wildcard inside top-level brace alternation must never throw SyntaxError
    const rootBrace = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "{tests/*.test.ts,tests/*.spec.ts}",
      "--format",
      "json",
    ]);
    assert.equal(rootBrace.status, 1, `stdout=${rootBrace.stdout} stderr=${rootBrace.stderr}`);
    const rootPayload = JSON.parse(rootBrace.stdout);
    assert.deepEqual(rootPayload.orphanTestFiles, [
      "tests/c.test.js",
      "tests/ignored.spec.py",
    ]);

    // Malformed character range inside glob must return clean CLI exit 2 (not uncaught SyntaxError)
    const badRange = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/[z-a].test.ts",
      "--format",
      "json",
    ]);
    assert.equal(badRange.status, 2, `expected clean exit 2 on invalid glob range, got ${badRange.status}: ${badRange.stderr}`);
    assert.match(badRange.stderr, /ERROR:/);
  });
});

test("seam-scan: --test-globs splits commas at brace depth 0 only (preserves {test,spec}.{js,ts})", () => {
  withTempDir("seam-glob-csv-", (dir) => {
    writeFixture(dir, "src/ok.ts", "export const ok = 1;\n");
    writeFixture(dir, "tests/sub/alpha.test.ts", "export {};\n");
    writeFixture(dir, "tests/beta.spec.js", "export {};\n");
    writeFixture(dir, "e2e/login.spec.ts", "export {};\n");
    writeFixture(dir, "misc/stray.test.ts", "export {};\n");

    const res = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/**/*.{test,spec}.{js,ts},e2e/**/*.spec.ts",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, `stdout=${res.stdout} stderr=${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.deepEqual(payload.configuredTestGlobs, [
      "tests/**/*.{test,spec}.{js,ts}",
      "e2e/**/*.spec.ts",
    ]);
    assert.deepEqual(payload.orphanTestFiles, ["misc/stray.test.ts"]);
  });
});

test("seam-scan: extracts Vitest default globs with character classes, ignores comments and coverage.include, honors exclude", () => {
  withTempDir("seam-vitest-cfg-", (dir) => {
    writeFixture(dir, "src/ok.ts", "export const ok = 1;\n");
    writeFixture(dir, "src/a.test.ts", "export {};\n");
    writeFixture(dir, "src/b.spec.tsx", "export {};\n");
    writeFixture(dir, "src/c.test.mts", "export {};\n");
    writeFixture(dir, "src/quarantine/skipped.test.ts", "export {};\n");
    writeFixture(dir, "legacy/commented.spec.ts", "export {};\n");
    writeFixture(
      dir,
      "vitest.config.ts",
      [
        "import { defineConfig } from 'vitest/config';",
        "export default defineConfig({",
        "  // testMatch: ['legacy/**/*.spec.ts'],",
        "  /* include: ['legacy/**'] */",
        "  test: {",
        "    include: ['src/**/*.{test,spec}.?(c|m)[jt]s?(x)'],",
        "    exclude: ['**/node_modules/**', 'src/quarantine/**'],",
        "    coverage: {",
        "      include: ['**/*.ts', 'legacy/**/*.spec.ts'],",
        "      exclude: ['src/a.test.ts'],",
        "    },",
        "  },",
        "});",
        "",
      ].join("\n"),
    );

    const res = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--config",
      "vitest.config.ts",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, `stdout=${res.stdout} stderr=${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.orphanCheckSkipped, false);
    assert.deepEqual(payload.configuredTestGlobs, [
      "src/**/*.{test,spec}.?(c|m)[jt]s?(x)",
    ]);
    assert.deepEqual(payload.orphanTestFiles, [
      "legacy/commented.spec.ts",
      "src/quarantine/skipped.test.ts",
    ]);
  });
});

test("seam-scan: extracts Jest default globs with character classes and honors testPathIgnorePatterns", () => {
  withTempDir("seam-jest-cfg-", (dir) => {
    writeFixture(dir, "src/ok.js", "export const ok = 1;\n");
    writeFixture(dir, "src/__tests__/valid.tsx", "export {};\n");
    writeFixture(dir, "src/__tests__/a.test.ts", "export {};\n");
    writeFixture(dir, "tests/legacy/old.test.js", "export {};\n");
    writeFixture(
      dir,
      "jest.config.js",
      [
        "module.exports = {",
        "  // testMatch: ['tests/legacy/*.test.js'],",
        "  testMatch: [",
        "    '**/__tests__/**/*.[jt]s?(x)',",
        "    '**/?(*.)+(spec|test).[jt]s?(x)',",
        "  ],",
        "  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/tests/legacy/'],",
        "};",
        "",
      ].join("\n"),
    );

    const res = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--config",
      "jest.config.js",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, `stdout=${res.stdout} stderr=${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.deepEqual(payload.orphanTestFiles, ["tests/legacy/old.test.js"]);
  });
});

test("seam-scan: pyproject.toml strips TOML comments and treats slash-less python_files as basename patterns", () => {
  withTempDir("seam-pyproject-", (dir) => {
    writeFixture(dir, "src/app.py", "def run():\n    return 1\n");
    writeFixture(dir, "tests/unit/test_billing.py", "def test_ok():\n    assert True\n");
    writeFixture(dir, "tests/unit/refund_test.py", "def test_refund():\n    assert True\n");
    writeFixture(dir, "tests/unit/orphan.spec.py", "def test_orphan():\n    assert True\n");
    writeFixture(
      dir,
      "pyproject.toml",
      [
        "[tool.pytest.ini_options]",
        '# python_files = ["*.spec.py"]',
        'python_files = ["test_*.py", "*_test.py"]',
        "",
      ].join("\n"),
    );

    const res = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--config",
      "pyproject.toml",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, `stdout=${res.stdout} stderr=${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.deepEqual(payload.orphanTestFiles, ["tests/unit/orphan.spec.py"]);
  });
});

test("seam-scan: resolves relative --config and --allowlist against --root FIRST (not CWD)", () => {
  withTempDir("seam-root-first-", (outerDir) => {
    const cwdDir = join(outerDir, "cwd-repo");
    const targetDir = join(outerDir, "target-repo");

    // Decoy config and allowlist in CWD
    writeFixture(
      cwdDir,
      "runner.config.json",
      JSON.stringify({ includeGlob: "wrong/*.test.mjs" }),
    );
    writeFixture(
      cwdDir,
      "allowlist.json",
      JSON.stringify({ entries: [] }),
    );

    // Real config and allowlist in target-repo
    writeFixture(
      targetDir,
      "src/rate.mjs",
      "export const r = () => (process.env.NODE_ENV === 'test' ? 1 : 2);\n",
    );
    writeFixture(targetDir, "tests/rate.test.mjs", "export {};\n");
    writeFixture(
      targetDir,
      "runner.config.json",
      JSON.stringify({ includeGlob: "tests/*.test.mjs" }),
    );
    writeFixture(
      targetDir,
      "allowlist.json",
      JSON.stringify({
        entries: [
          {
            file: "src/rate.mjs",
            rule: "prod-test-env-branch",
            line: 1,
            reason: "Tracked in #99",
          },
        ],
      }),
    );

    const res = runSeamScan(
      [
        "--root",
        targetDir,
        "--src-dirs",
        "src",
        "--config",
        "runner.config.json",
        "--allowlist",
        "allowlist.json",
        "--format",
        "json",
      ],
      cwdDir,
    );
    assert.equal(res.status, 0, `expected exit 0 using target-repo config/allowlist, got ${res.status}: stdout=${res.stdout} stderr=${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.ok, true);
    assert.deepEqual(payload.orphanTestFiles, []);
    assert.equal(payload.allowlistedFindings.length, 1);
  });
});

test("seam-scan: warns on stderr and in text report when orphanCheckSkipped is true, and exits 2 when --config yields 0 globs", () => {
  withTempDir("seam-orphan-warn-", (dir) => {
    writeFixture(dir, "src/ok.mjs", "export const ok = 1;\n");
    writeFixture(dir, "tests/ok.test.mjs", "export {};\n");
    writeFixture(dir, "empty.config.json", JSON.stringify({ name: "no-globs-here" }));

    const skippedJson = runSeamScan(["--root", dir, "--src-dirs", "src", "--format", "json"]);
    assert.equal(skippedJson.status, 0);
    assert.match(skippedJson.stderr, /WARN: orphan test check skipped/);
    const payload = JSON.parse(skippedJson.stdout);
    assert.equal(payload.orphanCheckSkipped, true);

    const skippedText = runSeamScan(["--root", dir, "--src-dirs", "src", "--format", "text"]);
    assert.equal(skippedText.status, 0);
    assert.match(skippedText.stderr, /WARN: orphan test check skipped/);
    assert.match(skippedText.stdout, /WARN: orphan test check skipped/);

    const emptyCfg = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--config",
      "empty.config.json",
    ]);
    assert.equal(emptyCfg.status, 2, `expected exit 2 on 0-glob config, got ${emptyCfg.status}`);
    assert.match(emptyCfg.stderr, /ERROR:/);
  });
});

// ---------------------------------------------------------------------------
// Slice 2: Lexer Blinding, probeOffset FPs, Python & Rust Soundness (S3-02, T-19)
// ---------------------------------------------------------------------------

test("seam-scan: JS/TS regex literals and JSX text never blind subsequent lines", () => {
  withTempDir("seam-lexer-regex-jsx-", (dir) => {
    writeFixture(
      dir,
      "src/regex.ts",
      [
        "export const tickRe = /[^`]/;",
        "export const sepRe = /[/*]/g;",
        "export const quoteRe = /['\"]/",
        "export function makeRe() { return /foo`bar/; }",
        "export const ratio = 10 / 2 / 5;",
        "export function leaked() {",
        "  if (process.env.NODE_ENV === 'test') return 'stub';",
        "  return 'real';",
        "}",
        "",
      ].join("\n"),
    );

    writeFixture(
      dir,
      "src/panel.tsx",
      [
        "export function HelpPanel() {",
        "  return (",
        "    <div>",
        "      <p>Press ` to open console</p>",
        "      <p>Don't put process.env.NODE_ENV === 'test' in code</p>",
        "      <span>{process.env.VITEST ? 'mock' : 'real'}</span>",
        "    </div>",
        "  );",
        "}",
        "export function afterJsx() {",
        "  if (process.env.NODE_ENV === 'test') return 1;",
        "  return 2;",
        "}",
        "",
      ].join("\n"),
    );

    const res = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, `stdout=${res.stdout} stderr=${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    const regexFindings = payload.findings.filter((f) => f.file === "src/regex.ts");
    const jsxFindings = payload.findings.filter((f) => f.file === "src/panel.tsx");

    assert.deepEqual(
      regexFindings.map((f) => ({ line: f.line, rule: f.rule })),
      [{ line: 7, rule: "prod-test-env-branch" }],
    );
    assert.deepEqual(
      jsxFindings.map((f) => ({ line: f.line, rule: f.rule })),
      [
        { line: 6, rule: "prod-test-env-branch" },
        { line: 11, rule: "prod-test-env-branch" },
      ],
    );
  });
});

test("seam-scan: probeOffset verifies seam token itself is in code (0 FP on string literals inside if across JS/Python/Go)", () => {
  withTempDir("seam-probe-offset-", (dir) => {
    writeFixture(
      dir,
      "src/rules.ts",
      [
        'export function checkRule(rule: string, x: number, flag: boolean) {',
        '  if (rule === "isTestEnv") return true;',
        '  if (rule === "__TEST__") return true;',
        '  if (rule === "IS_TEST_ENV") return true;',
        "  if (isValid(x) && (flag || IS_TEST_ENV)) return false;",
        "  return false;",
        "}",
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "src/rules.py",
      [
        "def check_rule(rule, ready, is_test_env):",
        '    if rule == "IS_TEST_ENV":',
        "        return True",
        '    if rule == "is_test_env":',
        "        return True",
        "    if ready and is_test_env:",
        "        return False",
        "    return False",
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "src/rules.go",
      [
        "package rules",
        "",
        "func checkRule(rule string, ready bool, isTestEnv bool) bool {",
        '    if rule == "isTestEnv" {',
        "        return true",
        "    }",
        "    if ready && isTestEnv {",
        "        return false",
        "    }",
        "    return false",
        "}",
        "",
      ].join("\n"),
    );

    const res = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, `stdout=${res.stdout} stderr=${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    const byFile = (file) =>
      payload.findings.filter((f) => f.file === file).map((f) => ({ line: f.line, rule: f.rule }));

    assert.deepEqual(byFile("src/rules.ts"), [{ line: 5, rule: "prod-test-env-branch" }]);
    assert.deepEqual(byFile("src/rules.py"), [{ line: 6, rule: "prod-test-env-branch" }]);
    assert.deepEqual(byFile("src/rules.go"), [{ line: 7, rule: "prod-test-env-branch" }]);
  });
});

test("seam-scan: Python requires explicit test comparison for APP_ENV/NODE_ENV and catches PYTEST_CURRENT_TEST in/[] and f-strings", () => {
  withTempDir("seam-python-soundness-", (dir) => {
    writeFixture(
      dir,
      "src/clean.py",
      [
        "import os",
        'ENV = os.getenv("APP_ENV", "production")',
        'NODE = os.environ.get("NODE_ENV", "production")',
        'if os.getenv("APP_ENV") == "staging":',
        "    pass",
        'DOC = f"never check PYTEST_CURRENT_TEST in os.environ"',
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "src/leaks.py",
      [
        "import os",
        'if os.getenv("APP_ENV", "production") == "test":',
        "    mode = 1",
        'if os.environ.get("NODE_ENV") == "test":',
        "    mode = 2",
        'if "PYTEST_CURRENT_TEST" in os.environ:',
        "    mode = 3",
        'cur = os.environ["PYTEST_CURRENT_TEST"]',
        'url = f"http://{\'mock\' if \'PYTEST_CURRENT_TEST\' in os.environ else \'live\'}"',
        'tag = f"id={os.environ[\'PYTEST_CURRENT_TEST\']}"',
        "",
      ].join("\n"),
    );

    const res = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/test_*.py",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, `stdout=${res.stdout} stderr=${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    const cleanFindings = payload.findings.filter((f) => f.file === "src/clean.py");
    const leakFindings = payload.findings.filter((f) => f.file === "src/leaks.py");

    assert.deepEqual(cleanFindings, [], `unexpected FP in src/clean.py: ${JSON.stringify(cleanFindings)}`);
    assert.deepEqual(
      leakFindings.map((f) => f.line),
      [2, 4, 6, 8, 9, 10],
      `unexpected Python findings: ${JSON.stringify(leakFindings)}`,
    );
  });
});

test("seam-scan: Rust ignores inline private #[cfg(test)] mod interiors while detecting cfg!(any(..., test)) and statement-level #[cfg(test)]/#[cfg(not(test))] in prod fn bodies", () => {
  withTempDir("seam-rust-soundness-", (dir) => {
    writeFixture(
      dir,
      "src/clean.rs",
      [
        "pub fn add(a: i32, b: i32) -> i32 { a + b }",
        'pub fn has_feat() -> bool { cfg!(feature = "test") }',
        "",
        "#[cfg(test)]",
        "mod tests {",
        "    use super::*;",
        "    #[test]",
        "    fn inside_inline_mod() {",
        "        assert!(cfg!(test));",
        "        #[cfg(test)]",
        "        let expected = 4;",
        "        assert_eq!(add(2, 2), expected);",
        "    }",
        "}",
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "src/leaks.rs",
      [
        "pub const QUOTES: [char; 2] = ['\\'', '\"'];",
        'pub fn any_cfg() -> bool { cfg!(any(feature = "mock", test)) }',
        "pub fn stmt_cfg(currency: &str) -> f64 {",
        "    #[cfg(test)]",
        '    if currency == "EUR" { return 1.1; }',
        "    #[cfg(not(test))]",
        "    let rate = 1.0;",
        "    rate",
        "}",
        "",
      ].join("\n"),
    );

    const res = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.rs",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, `stdout=${res.stdout} stderr=${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    const cleanFindings = payload.findings.filter((f) => f.file === "src/clean.rs");
    const leakFindings = payload.findings.filter((f) => f.file === "src/leaks.rs");

    assert.deepEqual(cleanFindings, [], `unexpected FP in src/clean.rs: ${JSON.stringify(cleanFindings)}`);
    assert.deepEqual(
      leakFindings.map((f) => ({ line: f.line, rule: f.rule })),
      [
        { line: 2, rule: "prod-test-env-branch" },
        { line: 4, rule: "prod-test-env-branch" },
        { line: 6, rule: "prod-test-env-branch" },
      ],
    );
  });
});

// ---------------------------------------------------------------------------
// Slice 3: Allowlist Ratchet, Asset Exclusion, Cargo, --src-dirs, Exports (S3-09, T-18)
// ---------------------------------------------------------------------------

test("seam-scan: strictly validates allowlist schema, caps file-level entries to maxCount (default 1), and reports staleAllowlistEntries", () => {
  withTempDir("seam-allowlist-ratchet-", (dir) => {
    writeFixture(
      dir,
      "src/two.ts",
      [
        "export function a() { return process.env.VITEST ? 1 : 2; }",
        "export function b() { return process.env.VITEST ? 3 : 4; }",
        "",
      ].join("\n"),
    );

    // 1. Malformed entry (empty reason) -> exit 2
    writeFixture(
      dir,
      "bad-empty-reason.json",
      JSON.stringify({ entries: [{ file: "src/two.ts", rule: "prod-test-env-branch", reason: "   " }] }),
    );
    assert.equal(
      runSeamScan(["--root", dir, "--src-dirs", "src", "--allowlist", "bad-empty-reason.json"]).status,
      2,
    );

    // 2. Unknown key -> exit 2
    writeFixture(
      dir,
      "bad-unknown-key.json",
      JSON.stringify({
        entries: [{ file: "src/two.ts", rule: "prod-test-env-branch", path: "typo", reason: "ok" }],
      }),
    );
    assert.equal(
      runSeamScan(["--root", dir, "--src-dirs", "src", "--allowlist", "bad-unknown-key.json"]).status,
      2,
    );

    // 3. Non-object entry -> exit 2
    writeFixture(dir, "bad-string.json", JSON.stringify({ entries: ["src/two.ts"] }));
    assert.equal(
      runSeamScan(["--root", dir, "--src-dirs", "src", "--allowlist", "bad-string.json"]).status,
      2,
    );

    // 4. Default maxCount=1 when line is omitted: 1 entry MUST NOT swallow 2nd same-rule seam!
    writeFixture(
      dir,
      "one-slot.json",
      JSON.stringify({
        entries: [
          { file: "src/two.ts", rule: "prod-test-env-branch", reason: "Legacy slot #1" },
          { file: "src/removed.ts", rule: "prod-test-env-branch", line: 9, reason: "Already fixed" },
        ],
      }),
    );
    const oneRes = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.ts",
      "--allowlist",
      "one-slot.json",
      "--format",
      "json",
    ]);
    assert.equal(oneRes.status, 1, `expected exit 1 because 2nd seam is unallowlisted: ${oneRes.stdout}`);
    const onePayload = JSON.parse(oneRes.stdout);
    assert.equal(onePayload.allowlistedFindings.length, 1);
    assert.equal(onePayload.findings.length, 1);
    assert.equal(onePayload.findings[0].line, 2);
    assert.equal(onePayload.staleAllowlistEntries.length, 1);
    assert.equal(onePayload.staleAllowlistEntries[0].file, "src/removed.ts");

    // Text output also surfaces stale allowlist entries
    const oneText = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.ts",
      "--allowlist",
      "one-slot.json",
      "--format",
      "text",
    ]);
    assert.match(oneText.stdout, /stale allowlist/i);

    // 5. Explicit maxCount: 2 allows both seams cleanly
    writeFixture(
      dir,
      "two-slots.json",
      JSON.stringify({
        entries: [
          { file: "src/two.ts", rule: "prod-test-env-branch", maxCount: 2, reason: "Tracked in #42" },
        ],
      }),
    );
    const twoRes = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.ts",
      "--allowlist",
      "two-slots.json",
      "--format",
      "json",
    ]);
    assert.equal(twoRes.status, 0, `expected exit 0 with maxCount=2: ${twoRes.stdout}`);
    const twoPayload = JSON.parse(twoRes.stdout);
    assert.equal(twoPayload.allowlistedFindings.length, 2);
    assert.deepEqual(twoPayload.staleAllowlistEntries, []);
  });
});

test("seam-scan: excludes non-code assets from test discovery and discovers Cargo tests/*.rs when Cargo.toml exists", () => {
  withTempDir("seam-assets-cargo-", (dir) => {
    writeFixture(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
    writeFixture(dir, "src/lib.rs", "pub fn ok() -> i32 { 1 }\n");
    writeFixture(dir, "tests/__snapshots__/ui.test.snap", "snapshot content\n");
    writeFixture(dir, "docs/openapi.spec.yaml", "openapi: 3.1.0\n");
    writeFixture(dir, "docs/api.spec.yml", "openapi: 3.1.0\n");
    writeFixture(dir, "schemas/api.spec.json", "{}\n");
    writeFixture(dir, "docs/design.spec.md", "# Spec\n");
    writeFixture(dir, "notes/plan.test.txt", "notes\n");
    writeFixture(dir, "reports/junit.test.xml", "<testsuites/>\n");
    writeFixture(dir, "tests/common/mod.rs", "pub fn helper() {}\n");
    writeFixture(dir, "tests/billing.rs", "#[test] fn billing_ok() { assert_eq!(1, 1); }\n");

    const res = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "other/*.rs",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, `stdout=${res.stdout} stderr=${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.deepEqual(payload.discoveredTestFiles, ["tests/billing.rs"]);
    assert.deepEqual(payload.orphanTestFiles, ["tests/billing.rs"]);

    const covered = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.rs",
      "--format",
      "json",
    ]);
    assert.equal(covered.status, 0, `stdout=${covered.stdout} stderr=${covered.stderr}`);
  });
});

test("seam-scan: --src-dirs skips nested test dirs, deduplicates overlapping dirs, and rejects empty --flag= values", () => {
  withTempDir("seam-src-dirs-", (dir) => {
    writeFixture(
      dir,
      "src/api/rate.ts",
      "export const r = () => (process.env.VITEST ? 1 : 2);\n",
    );
    writeFixture(
      dir,
      "src/__tests__/setup.ts",
      "export const setup = () => (process.env.NODE_ENV === 'test' ? 1 : 2);\n",
    );

    const res = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src,src/api",
      "--test-globs",
      "src/**/*.test.ts,src/__tests__/*.ts",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, `stdout=${res.stdout} stderr=${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.deepEqual(payload.scannedSourceFiles, ["src/api/rate.ts"]);
    assert.equal(payload.findings.length, 1);
    assert.equal(payload.findings[0].file, "src/api/rate.ts");

    for (const emptyArg of ["--root=", "--src-dirs=", "--test-globs=", "--config=", "--allowlist="]) {
      const bad = runSeamScan([emptyArg]);
      assert.equal(bad.status, 2, `expected exit 2 for ${emptyArg}, got ${bad.status}`);
    }
  });
});

test("seam-scan: detects expanded JS env forms, multi-language test-only exports, advisory import.meta.vitest, and updated --help", () => {
  withTempDir("seam-expanded-patterns-", (dir) => {
    writeFixture(
      dir,
      "src/env-forms.ts",
      [
        "const { NODE_ENV } = process.env;",
        "export const a = NODE_ENV === 'test' ? 1 : 2;",
        "const { NODE_ENV: prodEnv } = process.env;",
        "export const cleanProd = prodEnv === 'production';",
        "export const b = process.env['NODE_ENV'] === 'test' ? 1 : 2;",
        "export const c = process?.env?.NODE_ENV === 'test' ? 1 : 2;",
        "export const d = import.meta.env.MODE === 'test' ? 1 : 2;",
        "export const e = Bun.env.NODE_ENV === 'test' ? 1 : 2;",
        "function resetForTest() {}",
        "export { resetForTest };",
        "export const __TEST_HOOKS__ = {};",
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "src/insource.ts",
      [
        "export const add = (a: number, b: number) => a + b;",
        "if (import.meta.vitest) {",
        "  const { it, expect } = import.meta.vitest;",
        "  it('adds', () => expect(add(1, 2)).toBe(3));",
        "}",
        "",
      ].join("\n"),
    );
    writeFixture(dir, "src/py_export.py", "def reset_for_test():\n    pass\n");
    writeFixture(dir, "src/go_export.go", "package svc\n\nfunc ResetForTest() {}\n");
    writeFixture(dir, "src/rs_export.rs", "pub fn reset_for_test() {}\n");

    const res = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, `stdout=${res.stdout} stderr=${res.stderr}`);
    const payload = JSON.parse(res.stdout);

    const jsEnvLines = payload.findings
      .filter((f) => f.file === "src/env-forms.ts" && f.rule === "prod-test-env-branch")
      .map((f) => f.line);
    assert.deepEqual(jsEnvLines, [2, 5, 6, 7, 8]);

    const jsExportLines = payload.findings
      .filter((f) => f.file === "src/env-forms.ts" && f.rule === "leaked-test-only-export")
      .map((f) => f.line);
    assert.deepEqual(jsExportLines, [10, 11]);

    assert.ok(
      payload.findings.some((f) => f.file === "src/py_export.py" && f.rule === "leaked-test-only-export"),
      `missing Python leaked-test-only-export: ${JSON.stringify(payload.findings)}`,
    );
    assert.ok(
      payload.findings.some((f) => f.file === "src/go_export.go" && f.rule === "leaked-test-only-export"),
      `missing Go leaked-test-only-export: ${JSON.stringify(payload.findings)}`,
    );
    assert.ok(
      payload.findings.some((f) => f.file === "src/rs_export.rs" && f.rule === "leaked-test-only-export"),
      `missing Rust leaked-test-only-export: ${JSON.stringify(payload.findings)}`,
    );

    // import.meta.vitest alone is advisory (exit 0, blockingCount === 0, advisoryCount >= 1)
    const vitestOnly = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src/insource.ts",
      "--test-globs",
      "tests/*.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(vitestOnly.status, 0, `expected exit 0 for advisory import.meta.vitest: ${vitestOnly.stdout}`);
    const vPayload = JSON.parse(vitestOnly.stdout);
    assert.equal(vPayload.summary.blockingCount, 0);
    assert.ok(vPayload.summary.advisoryCount >= 1);

    const helpRes = runSeamScan(["--help"]);
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /<skill-dir>\/scripts\/seam-scan\.mjs/);
  });
});

test("Audit P2/P3: Yoda NODE_ENV alias substring of 'test' and control-paren regex after if (cond)", () => {
  withTempDir("seam-audit-edge-", (dir) => {
    writeFixture(
      dir,
      "src/edge.ts",
      [
        "const e = process.env.NODE_ENV;",
        "export const a = 'test' === e ? 1 : 2;",
        "const t = process.env.NODE_ENV;",
        "export const b = 'test' === t ? 1 : 2;",
        "export function check(cond: boolean, s: string) {",
        "  if (cond) /foo`bar/.test(s);",
        "  return process.env.NODE_ENV === 'test';",
        "}",
        "",
      ].join("\n"),
    );
    writeFixture(dir, "tests/ok.test.ts", "export const ok = true;\n");
    const res = runSeamScan(["--root", dir, "--src-dirs", "src", "--test-globs", "tests/*.test.ts", "--format", "json"]);
    assert.equal(res.status, 1, `expected blocking findings: ${res.stdout}`);
    const payload = JSON.parse(res.stdout);
    const lines = payload.findings.filter((f) => f.rule === "prod-test-env-branch").map((f) => f.line);
    assert.ok(lines.includes(2), `missed Yoda alias 'e' on line 2: ${JSON.stringify(payload.findings)}`);
    assert.ok(lines.includes(4), `missed Yoda alias 't' on line 4: ${JSON.stringify(payload.findings)}`);
    assert.ok(lines.includes(7), `missed post-control-paren regex seam on line 7: ${JSON.stringify(payload.findings)}`);
  });
});
