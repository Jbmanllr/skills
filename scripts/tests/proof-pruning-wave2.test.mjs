import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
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
// Cluster C-11: JS/TS/TSX/Python/Rust lexer-blinding fixes
// ---------------------------------------------------------------------------

test("C-11: TSX generics, generic JSX, JSX template/comment attrs, and backslash in JSX string attrs never blind seams", () => {
  withTempDir("seam-c11-tsx-", (dir) => {
    // 1. Generic type alias / generic arrows without matching closing tags (top-level seam right after!)
    writeFixture(
      dir,
      "src/generics.tsx",
      [
        "export type Mapper = <T>(x: T) => T;",
        "export const leakedAfterTypeAlias = process.env.NODE_ENV === 'test' ? 1 : 2;",
        "export const identity = <const T>(x: T) => x;",
        "export const leakedAfterConstGeneric = process.env.VITEST ? 1 : 2;",
        "export const defaulted = <T = string>(x: T) => x;",
        "export const leakedAfterDefaultGeneric = process.env.JEST_WORKER_ID ? 1 : 2;",
        "",
      ].join("\n"),
    );

    // 2. Generic JSX <Select<Option>> with apostrophe in children text (blinds if not recognized as JSX!)
    writeFixture(
      dir,
      "src/generic-jsx.tsx",
      [
        "export function Picker() {",
        "  return <Select<Option>>Don't leak process.env.NODE_ENV === 'test'</Select>;",
        "}",
        "export const afterPicker = process.env.NODE_ENV === 'test' ? 1 : 2;",
        "",
      ].join("\n"),
    );

    // 3. JSX attribute brace with template literal containing `}` / `>` and comment containing `}` / `>`,
    //    plus JSX string attribute ending with backslash `"C:\\test\\"`!
    writeFixture(
      dir,
      "src/jsx-attrs.tsx",
      [
        "export function Panel(n: number) {",
        '  const a = <Box label={`a } > b`} title={/* } > */ `${n}`}><p>Don\'t leak process.env.VITEST</p></Box>;',
        '  const b = <Code path="C:\\test\\" />;',
        "  const c = process.env.NODE_ENV === 'test' ? 1 : 2;",
        "  return [a, b, c];",
        "}",
        "",
      ].join("\n"),
    );

    // Valid passing control: all of the above TSX constructs, zero real seams
    writeFixture(
      dir,
      "src/clean-tsx.tsx",
      [
        "export type Mapper = <T>(x: T) => T;",
        "export const identity = <const T>(x: T) => x;",
        "export const defaulted = <T = string>(x: T) => x;",
        "export function CleanPanel(n: number) {",
        "  return (",
        "    <Select<Record<string, () => void>> label={`a } > b`} title={/* } > */ `${n}`}>",
        '      <Code path="C:\\test\\" />',
        "      <p>Don't mention process.env.NODE_ENV === 'test' here</p>",
        "    </Select>",
        "  );",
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
      payload.findings
        .filter((f) => f.file === file)
        .map((f) => ({ line: f.line, rule: f.rule }));

    assert.deepEqual(byFile("src/generics.tsx"), [
      { line: 2, rule: "prod-test-env-branch" },
      { line: 4, rule: "prod-test-env-branch" },
      { line: 6, rule: "prod-test-env-branch" },
    ]);
    assert.deepEqual(byFile("src/generic-jsx.tsx"), [
      { line: 4, rule: "prod-test-env-branch" },
    ]);
    assert.deepEqual(byFile("src/jsx-attrs.tsx"), [
      { line: 4, rule: "prod-test-env-branch" },
    ]);
    assert.deepEqual(byFile("src/clean-tsx.tsx"), []);
  });
});

test("C-11: JS/TS regex after statement-block } and division after member keyword o.default never blind seams", () => {
  withTempDir("seam-c11-js-regex-", (dir) => {
    writeFixture(
      dir,
      "src/regex-block.ts",
      [
        "export function checkBlock(s: string) {",
        '  if (!s) { return ""; }',
        "  /foo`bar/.test(s);",
        "  if (process.env.NODE_ENV === 'test') return 'leaked-after-block';",
        "  return s;",
        "}",
        "export function checkMemberDiv(o: { default: number }) {",
        '  return o.default / (process.env.NODE_ENV === "test" ? 1 : 2) / 10;',
        "}",
        "export function checkAsi(s: string) {",
        "  const cfg = { a: 1 }",
        "  /foo`bar/.test(s)",
        "  return process.env.VITEST ? 'mock' : 'real'",
        "}",
        "",
      ].join("\n"),
    );

    // Valid passing control: regex after block + division after o.default, no real seams
    writeFixture(
      dir,
      "src/clean-regex.ts",
      [
        "export function clean(s: string, o: { default: number }) {",
        '  if (!s) { return ""; }',
        "  /process\\.env\\.VITEST`/.test(s);",
        "  return o.default / 2 / 10;",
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

    const leakFindings = payload.findings
      .filter((f) => f.file === "src/regex-block.ts")
      .map((f) => ({ line: f.line, rule: f.rule }));
    const cleanFindings = payload.findings.filter((f) => f.file === "src/clean-regex.ts");

    assert.deepEqual(leakFindings, [
      { line: 4, rule: "prod-test-env-branch" },
      { line: 8, rule: "prod-test-env-branch" },
      { line: 13, rule: "prod-test-env-branch" },
    ]);
    assert.deepEqual(cleanFindings, []);
  });
});

test("C-11: Python f-string format specifier with # never blinds subsequent lines", () => {
  withTempDir("seam-c11-py-fstring-", (dir) => {
    writeFixture(
      dir,
      "src/fmt_leak.py",
      [
        "import os",
        'MSG = f"""Hex: {val:#x}',
        'end"""',
        'if "PYTEST_CURRENT_TEST" in os.environ:',
        "    mode = 'mock'",
        "",
      ].join("\n"),
    );

    writeFixture(
      dir,
      "src/fmt_clean.py",
      [
        "import os",
        'MSG = f"""Hex: {val:#x}',
        'avoid PYTEST_CURRENT_TEST in os.environ"""',
        'ENV = os.getenv("APP_ENV", "production")',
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

    const leakFindings = payload.findings
      .filter((f) => f.file === "src/fmt_leak.py")
      .map((f) => ({ line: f.line, rule: f.rule }));
    const cleanFindings = payload.findings.filter((f) => f.file === "src/fmt_clean.py");

    assert.deepEqual(leakFindings, [{ line: 4, rule: "prod-test-env-branch" }]);
    assert.deepEqual(cleanFindings, []);
  });
});

test("C-11: Rust generic <...> balancing skips ->, =>, and >= so fn bodies are scanned", () => {
  withTempDir("seam-c11-rs-generics-", (dir) => {
    writeFixture(
      dir,
      "src/generic_leak.rs",
      [
        "pub fn apply<F: Fn(i32) -> i32>(f: F) -> i32 {",
        "    #[cfg(test)]",
        "    return 42;",
        "    f(1)",
        "}",
        "pub fn with_ge<const OK: bool = { 2 >= 1 }>() -> bool {",
        "    #[cfg(test)]",
        "    return false;",
        "    OK",
        "}",
        "pub fn with_arrow<const N: usize = { match 1 { 1 => 2, _ => 0 } }>() -> usize {",
        "    #[cfg(test)]",
        "    return 0;",
        "    N",
        "}",
        "",
      ].join("\n"),
    );

    writeFixture(
      dir,
      "src/generic_clean.rs",
      [
        "pub fn apply<F: Fn(i32) -> i32>(f: F) -> i32 {",
        "    f(1)",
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

    const leakFindings = payload.findings
      .filter((f) => f.file === "src/generic_leak.rs")
      .map((f) => ({ line: f.line, rule: f.rule }));
    const cleanFindings = payload.findings.filter((f) => f.file === "src/generic_clean.rs");

    assert.deepEqual(leakFindings, [
      { line: 2, rule: "prod-test-env-branch" },
      { line: 7, rule: "prod-test-env-branch" },
      { line: 12, rule: "prod-test-env-branch" },
    ]);
    assert.deepEqual(cleanFindings, []);
  });
});

// ---------------------------------------------------------------------------
// Cluster C-45: Pipe-safe stdout drain before exit (> 64 KB JSON)
// ---------------------------------------------------------------------------

function runSeamScanPipedSlowReader(args, cwd = REPO_ROOT) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [SEAM_SCAN_SCRIPT, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const outChunks = [];
    const errChunks = [];
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.pause();
    child.stdout.on("data", (chunk) => outChunks.push(chunk));
    child.stderr.on("data", (chunk) => errChunks.push(chunk));
    child.on("error", rejectPromise);
    const timer = setTimeout(() => {
      child.stdout.resume();
    }, 30);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({
        status: code,
        stdout: outChunks.join(""),
        stderr: errChunks.join(""),
      });
    });
  });
}

async function withTempDirAsync(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("C-45: > 64 KB piped JSON output drains completely without truncation (both exit 1 and exit 0)", async () => {
  await withTempDirAsync("seam-c45-pipe-", async (dir) => {
    // Generate > 128 KB of JSON findings output (exit 1)
    const leakLines = [];
    for (let i = 0; i < 600; i += 1) {
      leakLines.push(`export const v${i} = process.env.VITEST ? ${i} : 0;`);
    }
    writeFixture(dir, "src/many-seams.ts", `${leakLines.join("\n")}\n`);

    const leakRes = await runSeamScanPipedSlowReader([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(leakRes.status, 1, `expected exit 1, got ${leakRes.status}: stderr=${leakRes.stderr}`);
    assert.ok(
      Buffer.byteLength(leakRes.stdout, "utf8") > 64 * 1024,
      `expected > 64 KB stdout, got ${Buffer.byteLength(leakRes.stdout, "utf8")} bytes`,
    );
    const leakPayload = JSON.parse(leakRes.stdout);
    assert.equal(leakPayload.findings.length, 600);
    assert.equal(leakPayload.summary.blockingCount, 600);

    // Valid passing control: > 64 KB clean JSON output (exit 0)
    const cleanDir = join(dir, "clean-repo");
    for (let i = 0; i < 900; i += 1) {
      writeFixture(
        cleanDir,
        `src/module-with-a-very-long-descriptive-name-for-buffer-pressure-${String(i).padStart(4, "0")}.ts`,
        `export const n${i} = ${i};\n`,
      );
    }
    const cleanRes = await runSeamScanPipedSlowReader([
      "--root",
      cleanDir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(cleanRes.status, 0, `expected exit 0, got ${cleanRes.status}: stderr=${cleanRes.stderr}`);
    assert.ok(
      Buffer.byteLength(cleanRes.stdout, "utf8") > 64 * 1024,
      `expected > 64 KB clean stdout, got ${Buffer.byteLength(cleanRes.stdout, "utf8")} bytes`,
    );
    const cleanPayload = JSON.parse(cleanRes.stdout);
    assert.equal(cleanPayload.ok, true);
    assert.equal(cleanPayload.scannedSourceFiles.length, 900);
  });
});

// ---------------------------------------------------------------------------
// Cluster C-52: Rust cfg predicate soundness
// ---------------------------------------------------------------------------

test("C-52: #[cfg(not(test))] is flagged as prod-test-env-branch and never suppresses reset_for_test; #[cfg(any(test, feature))] is never blanked", () => {
  withTempDir("seam-c52-cfg-predicates-", (dir) => {
    writeFixture(
      dir,
      "src/not_test_leak.rs",
      [
        "#[cfg(not(test))]",
        "pub fn charge_real_card() -> bool { true }",
        "",
        "#[cfg(not(test))]",
        "pub fn reset_for_test() {}",
        "",
        '#[cfg(any(test, feature = "mock"))]',
        "mod mock_support {",
        "    pub fn active_under_mock() -> bool { cfg!(test) }",
        "    pub fn reset_for_test() {}",
        "}",
        "",
      ].join("\n"),
    );

    // Valid passing control: strictly test-only private mods (cfg(test) and cfg(all(unix, test)))
    writeFixture(
      dir,
      "src/strict_private_mod.rs",
      [
        "pub fn add(a: i32, b: i32) -> i32 { a + b }",
        "",
        "#[cfg(all(unix, test))]",
        "mod unix_tests {",
        "    #[test]",
        "    fn ok() {",
        "        assert!(cfg!(test));",
        "    }",
        "}",
        "",
        "#[cfg(test)]",
        "mod tests {",
        "    #[cfg(not(test))]",
        "    fn unreachable_in_test_mod() {}",
        "    #[test]",
        "    fn ok() { assert_eq!(1, 1); }",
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

    const leakFindings = payload.findings
      .filter((f) => f.file === "src/not_test_leak.rs")
      .map((f) => ({ line: f.line, rule: f.rule, severity: f.severity }));
    const cleanFindings = payload.findings.filter((f) => f.file === "src/strict_private_mod.rs");

    assert.deepEqual(cleanFindings, []);
    assert.ok(
      leakFindings.some((f) => f.line === 1 && f.rule === "prod-test-env-branch" && f.severity === "error"),
      `expected prod-test-env-branch on line 1: ${JSON.stringify(leakFindings)}`,
    );
    assert.ok(
      leakFindings.some((f) => f.line === 4 && f.rule === "prod-test-env-branch" && f.severity === "error"),
      `expected prod-test-env-branch on line 4: ${JSON.stringify(leakFindings)}`,
    );
    assert.ok(
      leakFindings.some((f) => f.line === 5 && f.rule === "leaked-test-only-export" && f.severity === "error"),
      `expected leaked-test-only-export on line 5 (not suppressed by cfg(not(test))): ${JSON.stringify(leakFindings)}`,
    );
    assert.ok(
      leakFindings.some((f) => f.line === 9 && f.rule === "prod-test-env-branch" && f.severity === "error"),
      `expected cfg!(test) inside cfg(any(test, feature = "mock")) mod to be caught: ${JSON.stringify(leakFindings)}`,
    );
    assert.ok(
      leakFindings.some((f) => f.line === 10 && f.rule === "leaked-test-only-export" && f.severity === "error"),
      `expected pub fn reset_for_test inside cfg(any(test, feature = "mock")) mod to be caught: ${JSON.stringify(leakFindings)}`,
    );
  });
});

test("C-52: long doc comments above #[cfg(test)] items, scoped #[cfg(test)] pub mod/impl, and all(..., test)/const/extern advisories", () => {
  withTempDir("seam-c52-advisory-scoping-", (dir) => {
    const longDoc = Array.from({ length: 12 }, (_, idx) => `/// Documentation line ${idx}: ${"x".repeat(50)}`).join("\n");

    writeFixture(
      dir,
      "src/advisory_only.rs",
      [
        "pub struct Client;",
        "",
        "#[cfg(test)]",
        longDoc,
        "pub fn reset_for_test() {}",
        "",
        "#[cfg(test)]",
        "pub mod test_helpers {",
        "    pub fn reset_for_test() {}",
        "    pub fn in_test() -> bool { cfg!(test) }",
        "}",
        "",
        "#[cfg(test)]",
        "pub(crate) mod crate_helpers {",
        "    pub(crate) fn reset_for_test() {}",
        "}",
        "",
        "#[cfg(test)]",
        "impl Client {",
        "    pub fn reset_for_test(&mut self) {}",
        "    pub fn check(&self) -> bool { cfg!(test) }",
        "}",
        "",
        "#[cfg(all(unix, test))]",
        "pub const fn test_limit() -> usize { 1 }",
        "",
        "#[cfg(test)]",
        'pub extern "C" fn test_ffi_hook() {}',
        "",
        '// Positive cfg combining test with features (no not(test)) must NOT trigger prod-test-env-branch',
        '#[cfg(all(feature = "a", any(feature = "b", test)))]',
        "pub fn positive_feature_or_test() {}",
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
    assert.equal(
      res.status,
      0,
      `expected exit 0 (advisory-only, 0 blocking escalations), got ${res.status}: stdout=${res.stdout} stderr=${res.stderr}`,
    );
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.summary.blockingCount, 0);
    assert.equal(
      payload.findings.length,
      7,
      `expected 7 advisory leaked-cfg-test-pub-helper findings (0 blocking prod-test-env-branch), got ${JSON.stringify(payload.findings)}`,
    );
    assert.ok(
      payload.findings.every((f) => f.rule === "leaked-cfg-test-pub-helper" && f.severity === "advisory"),
      `unexpected non-advisory findings: ${JSON.stringify(payload.findings)}`,
    );
  });
});

// ---------------------------------------------------------------------------
// Cluster C-53: Config & orphan discovery engine
// ---------------------------------------------------------------------------

test("C-53: discovers runner-native Jest __tests__ suffixless files and Cargo tests/<subdir>/main.rs", () => {
  withTempDir("seam-c53-native-discovery-", (dir) => {
    writeFixture(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
    writeFixture(dir, "src/lib.rs", "pub fn ok() -> i32 { 1 }\n");
    writeFixture(dir, "src/__tests__/refund.ts", "export {};\n");
    writeFixture(dir, "src/__tests__/nested/checkout.jsx", "export {};\n");
    writeFixture(dir, "tests/integration/main.rs", "#[test] fn integ() { assert_eq!(1, 1); }\n");
    writeFixture(dir, "tests/integration/helper.rs", "pub fn helper() {}\n");
    writeFixture(dir, "tests/common/mod.rs", "pub fn shared() {}\n");

    // Counterexample: globs don't cover suffixless __tests__ or tests/*/main.rs -> flagged as orphans
    const orphanRes = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.rs",
      "--format",
      "json",
    ]);
    assert.equal(orphanRes.status, 1, `stdout=${orphanRes.stdout} stderr=${orphanRes.stderr}`);
    const orphanPayload = JSON.parse(orphanRes.stdout);
    assert.deepEqual(orphanPayload.discoveredTestFiles, [
      "src/__tests__/nested/checkout.jsx",
      "src/__tests__/refund.ts",
      "tests/integration/main.rs",
    ]);
    assert.deepEqual(orphanPayload.orphanTestFiles, [
      "src/__tests__/nested/checkout.jsx",
      "src/__tests__/refund.ts",
      "tests/integration/main.rs",
    ]);

    // Valid passing control: globs cover all three -> exit 0
    const coveredRes = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "src/__tests__/**/*.[jt]s?(x),tests/*/main.rs",
      "--format",
      "json",
    ]);
    assert.equal(coveredRes.status, 0, `stdout=${coveredRes.stdout} stderr=${coveredRes.stderr}`);
  });
});

test("C-53: JS/TS config uses codeOnly for brace tracking so regex /}/ never pops objectStack, and scopes includes/excludes per group", () => {
  withTempDir("seam-c53-js-config-scoping-", (dir) => {
    writeFixture(dir, "src/ok.ts", "export const ok = 1;\n");
    writeFixture(dir, "src/unit.test.ts", "export {};\n");
    writeFixture(dir, "e2e/login.spec.ts", "export {};\n");
    writeFixture(dir, "legacy/old.test.ts", "export {};\n");
    writeFixture(
      dir,
      "vitest.config.ts",
      [
        "import { defineConfig } from 'vitest/config';",
        "export default defineConfig({",
        "  test: {",
        "    testNamePattern: /\\}/,",
        "    include: ['src/**/*.test.ts'],",
        "    exclude: ['e2e/**', 'legacy/**'],",
        "  },",
        "});",
        "",
      ].join("\n"),
    );

    // Combining --config vitest.config.ts (which excludes e2e/**) with --test-globs e2e/**/*.spec.ts:
    // e2e/login.spec.ts is covered by the CLI group and must NOT be excluded by Vitest's exclude;
    // legacy/old.test.ts remains an orphan.
    const res = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--config",
      "vitest.config.ts",
      "--test-globs",
      "e2e/**/*.spec.ts",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, `stdout=${res.stdout} stderr=${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.deepEqual(payload.orphanTestFiles, ["legacy/old.test.ts"]);

    // Multi-project Vitest config: project A excludes packages/b/**, project B includes packages/b/**
    writeFixture(dir, "packages/a/a.test.ts", "export {};\n");
    writeFixture(dir, "packages/b/b.test.ts", "export {};\n");
    writeFixture(
      dir,
      "vitest.projects.ts",
      [
        "export default {",
        "  test: {",
        "    projects: [",
        "      { test: { include: ['packages/a/**/*.test.ts'], exclude: ['packages/b/**'] } },",
        "      { test: { include: ['packages/b/**/*.test.ts'] } },",
        "    ],",
        "  },",
        "};",
        "",
      ].join("\n"),
    );
    const projRes = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--config",
      "vitest.projects.ts",
      "--format",
      "json",
    ]);
    assert.equal(projRes.status, 1, `stdout=${projRes.stdout} stderr=${projRes.stderr}`);
    const projPayload = JSON.parse(projRes.stdout);
    assert.ok(!projPayload.orphanTestFiles.includes("packages/a/a.test.ts"));
    assert.ok(!projPayload.orphanTestFiles.includes("packages/b/b.test.ts"));
    assert.ok(projPayload.orphanTestFiles.includes("legacy/old.test.ts"));
  });
});

test("C-53: Jest ^<rootDir>/ excludes & testRegex, Playwright testDir + testMatch, pyproject.toml testpaths & triple-quoted strings, and !(...) negated extglobs", () => {
  withTempDir("seam-c53-jest-pw-toml-extglob-", (dir) => {
    // 1. Jest ^<rootDir>/ exclude + testRegex
    const jestDir = join(dir, "jest-repo");
    writeFixture(jestDir, "src/ok.ts", "export const ok = 1;\n");
    writeFixture(jestDir, "src/billing.spec.ts", "export {};\n");
    writeFixture(jestDir, "tests/legacy/old.spec.ts", "export {};\n");
    writeFixture(jestDir, "packages/sub/tests/legacy/nested.spec.ts", "export {};\n");
    writeFixture(
      jestDir,
      "jest.config.js",
      [
        "module.exports = {",
        "  testRegex: '.*\\.spec\\.ts$',",
        "  testPathIgnorePatterns: ['^<rootDir>/tests/legacy/'],",
        "};",
        "",
      ].join("\n"),
    );
    const jestRes = runSeamScan([
      "--root",
      jestDir,
      "--src-dirs",
      "src",
      "--config",
      "jest.config.js",
      "--format",
      "json",
    ]);
    assert.equal(jestRes.status, 1, `jest stdout=${jestRes.stdout} stderr=${jestRes.stderr}`);
    const jestPayload = JSON.parse(jestRes.stdout);
    // ^<rootDir>/tests/legacy/ excludes root tests/legacy/old.spec.ts (orphan)
    // but preserves ^ anchor so packages/sub/tests/legacy/nested.spec.ts stays covered!
    assert.deepEqual(jestPayload.orphanTestFiles, ["tests/legacy/old.spec.ts"]);

    // 2. Playwright testDir + testMatch
    const pwDir = join(dir, "pw-repo");
    writeFixture(pwDir, "src/ok.ts", "export const ok = 1;\n");
    writeFixture(pwDir, "e2e/auth/login.spec.ts", "export {};\n");
    writeFixture(pwDir, "other/stray.spec.ts", "export {};\n");
    writeFixture(
      pwDir,
      "playwright.config.ts",
      [
        "export default {",
        "  testDir: './e2e',",
        "  testMatch: '**/*.spec.ts',",
        "};",
        "",
      ].join("\n"),
    );
    const pwRes = runSeamScan([
      "--root",
      pwDir,
      "--src-dirs",
      "src",
      "--config",
      "playwright.config.ts",
      "--format",
      "json",
    ]);
    assert.equal(pwRes.status, 1, `pw stdout=${pwRes.stdout} stderr=${pwRes.stderr}`);
    const pwPayload = JSON.parse(pwRes.stdout);
    assert.deepEqual(pwPayload.orphanTestFiles, ["other/stray.spec.ts"]);

    // 3. pyproject.toml testpaths (defaulting python_files) & multiline """..."""
    const pyDir = join(dir, "py-repo");
    writeFixture(pyDir, "src/app.py", "def ok():\n    return 1\n");
    writeFixture(pyDir, "tests/unit/test_billing.py", "def test_a(): assert True\n");
    writeFixture(pyDir, "tests/unit/refund_test.py", "def test_b(): assert True\n");
    writeFixture(pyDir, "extra/test_orphan.py", "def test_c(): assert True\n");
    writeFixture(
      pyDir,
      "pyproject.toml",
      [
        "[tool.pytest.ini_options]",
        'testpaths = """',
        "tests",
        '"""',
        "",
      ].join("\n"),
    );
    const pyRes = runSeamScan([
      "--root",
      pyDir,
      "--src-dirs",
      "src",
      "--config",
      "pyproject.toml",
      "--format",
      "json",
    ]);
    assert.equal(pyRes.status, 1, `py stdout=${pyRes.stdout} stderr=${pyRes.stderr}`);
    const pyPayload = JSON.parse(pyRes.stdout);
    assert.deepEqual(pyPayload.orphanTestFiles, ["extra/test_orphan.py"]);

    // 4. Negated extglob !(legacy)
    const extDir = join(dir, "extglob-repo");
    writeFixture(extDir, "src/ok.ts", "export const ok = 1;\n");
    writeFixture(extDir, "src/billing/rate.test.ts", "export {};\n");
    writeFixture(extDir, "src/legacy-v2/rate.test.ts", "export {};\n");
    writeFixture(extDir, "src/legacy/old.test.ts", "export {};\n");
    const extRes = runSeamScan([
      "--root",
      extDir,
      "--src-dirs",
      "src",
      "--test-globs",
      "src/!(legacy)/**/*.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(extRes.status, 1, `extglob stdout=${extRes.stdout} stderr=${extRes.stderr}`);
    const extPayload = JSON.parse(extRes.stdout);
    assert.deepEqual(extPayload.orphanTestFiles, ["src/legacy/old.test.ts"]);
  });
});

// ---------------------------------------------------------------------------
// Cluster C-54: Directory skip, FPs, and multi-language FNs
// ---------------------------------------------------------------------------

test("C-54: TEST_DIR_NAMES and root-only IGNORED_DIRS respect explicit --src-dirs roots (scans src/spec and src/vendor)", () => {
  withTempDir("seam-c54-dir-skips-", (dir) => {
    writeFixture(
      dir,
      "src/spec/openapi.ts",
      "export const mode = process.env.NODE_ENV === 'test' ? 'stub' : 'live';\n",
    );
    writeFixture(
      dir,
      "src/spec/tests/helper.ts",
      "export const h = process.env.VITEST ? 1 : 2;\n",
    );
    writeFixture(
      dir,
      "src/vendor/billing.ts",
      "export const v = process.env.VITEST ? 1 : 2;\n",
    );
    writeFixture(
      dir,
      "vendor/thirdparty.ts",
      "export const ignored = process.env.VITEST ? 1 : 2;\n",
    );
    writeFixture(
      dir,
      "dist/bundle.js",
      "export const built = process.env.VITEST ? 1 : 2;\n",
    );

    // Explicit --src-dirs src/spec,src/vendor scans both openapi.ts and billing.ts, still skipping src/spec/tests/helper.ts
    const explicitRes = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src/spec,src/vendor",
      "--test-globs",
      "tests/*.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(explicitRes.status, 1, `stdout=${explicitRes.stdout} stderr=${explicitRes.stderr}`);
    const explicitPayload = JSON.parse(explicitRes.stdout);
    assert.deepEqual(explicitPayload.scannedSourceFiles, [
      "src/spec/openapi.ts",
      "src/vendor/billing.ts",
    ]);
    assert.deepEqual(
      explicitPayload.findings.map((f) => f.file),
      ["src/spec/openapi.ts", "src/vendor/billing.ts"],
    );

    // Root auto-scan ignores top-level vendor/ and dist/ while still scanning src/vendor/billing.ts
    const autoRes = runSeamScan([
      "--root",
      dir,
      "--test-globs",
      "tests/*.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(autoRes.status, 1, `stdout=${autoRes.stdout} stderr=${autoRes.stderr}`);
    const autoPayload = JSON.parse(autoRes.stdout);
    assert.ok(autoPayload.scannedSourceFiles.includes("src/vendor/billing.ts"));
    assert.ok(!autoPayload.scannedSourceFiles.includes("vendor/thirdparty.ts"));
    assert.ok(!autoPayload.scannedSourceFiles.includes("dist/bundle.js"));
  });
});

test("C-54: lexical envAliases scoping, (?<!.) member guard, narrowed setTest* verbs, and non-prod / fixture / root non-code file classifications", () => {
  withTempDir("seam-c54-fps-and-classification-", (dir) => {
    // 1. Clean controls that must NOT FP
    writeFixture(
      dir,
      "src/scoped-clean.ts",
      [
        "function helperA() {",
        "  const { MODE: mode } = import.meta.env;",
        "  return mode === 'production';",
        "}",
        "export function helperB(mode: string, cfg: { mode: string }) {",
        "  if (mode === 'test') return 'domain-mode';",
        "  if (cfg.mode === 'test') return 'cfg-mode';",
        "  return 'ok';",
        "}",
        "const envMode = import.meta.env.MODE;",
        "export function checkCfg(cfg: { envMode: string }) {",
        "  return cfg.envMode === 'test' ? 1 : 2;",
        "}",
        "export function setTestScore(score: number) { return score; }",
        "export function setTestResult(ok: boolean) { return ok; }",
        "",
      ].join("\n"),
    );
    writeFixture(dir, "src/domain.py", "def set_test_score(score):\n    return score\n");
    writeFixture(dir, "src/domain.go", "package domain\n\nfunc SetTestResult(ok bool) bool { return ok }\n");
    writeFixture(dir, "src/domain.rs", "pub fn set_test_score(s: i32) -> i32 { s }\n");

    // 2. Non-prod files & fixtures & standard root non-code files (must NOT be flagged or listed in unsupportedFiles/discoveredTestFiles)
    writeFixture(dir, "conftest.py", 'import os\nX = os.environ["PYTEST_CURRENT_TEST"]\n');
    writeFixture(dir, "src/types.test-d.ts", "export const x = process.env.VITEST;\n");
    writeFixture(dir, "src/ui.test-d.tsx", "export const y = process.env.VITEST;\n");
    writeFixture(dir, "src/__mocks__/client.ts", "export const mock = process.env.NODE_ENV === 'test';\n");
    writeFixture(dir, "tests/fixtures/sample.test.ts", "export {};\n");
    writeFixture(dir, "tests/test-fixtures/helper.spec.ts", "export {};\n");
    writeFixture(dir, "LICENSE", "MIT License\n");
    writeFixture(dir, "Dockerfile", "FROM node:22\n");
    writeFixture(dir, "Makefile", "test:\n\tnode --test\n");
    writeFixture(dir, "Procfile", "web: node index.js\n");
    writeFixture(dir, "CODEOWNERS", "* @owner\n");

    const cleanRes = runSeamScan([
      "--root",
      dir,
      "--test-globs",
      "tests/*.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(cleanRes.status, 0, `expected 0 findings/orphans, got ${cleanRes.status}: stdout=${cleanRes.stdout} stderr=${cleanRes.stderr}`);
    const cleanPayload = JSON.parse(cleanRes.stdout);
    assert.deepEqual(cleanPayload.findings, []);
    assert.deepEqual(cleanPayload.discoveredTestFiles, []);
    assert.deepEqual(cleanPayload.unsupportedFiles, []);

    // 3. Explicit test-seam verbs MUST still be caught across all 4 languages
    writeFixture(
      dir,
      "src/verbs.ts",
      [
        "export function setForTestClock() {}",
        "export function setTestOnlyClock() {}",
        "export function setTestDoubleClient() {}",
        "export function setTestMockApi() {}",
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "src/verbs.py",
      [
        "def set_test_only_clock(): pass",
        "def set_test_double_client(): pass",
        "def set_test_mock_api(): pass",
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "src/verbs.go",
      [
        "package verbs",
        "func SetTestOnlyClock() {}",
        "func SetTestDoubleClient() {}",
        "func SetTestMockApi() {}",
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "src/verbs.rs",
      [
        "pub fn set_test_only_clock() {}",
        "pub fn set_test_double_client() {}",
        "pub fn set_test_mock_api() {}",
        "",
      ].join("\n"),
    );

    const verbsRes = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(verbsRes.status, 1, `stdout=${verbsRes.stdout} stderr=${verbsRes.stderr}`);
    const verbsPayload = JSON.parse(verbsRes.stdout);
    const countRule = (file) =>
      verbsPayload.findings.filter((f) => f.file === file && f.rule === "leaked-test-only-export").length;
    assert.equal(countRule("src/verbs.ts"), 4);
    assert.equal(countRule("src/verbs.py"), 3);
    assert.equal(countRule("src/verbs.go"), 3);
    assert.equal(countRule("src/verbs.rs"), 3);
  });
});

test("C-54: multi-language new seam patterns (TS-annotated aliases, import.meta.env.VITEST, CJS, *ForTest, ternary/in/switch, Python imports/elif/multiline, Go env/Short/var)", () => {
  withTempDir("seam-c54-multilang-fns-", (dir) => {
    writeFixture(
      dir,
      "src/js-seams.ts",
      [
        "const e: string | undefined = process.env.NODE_ENV;",
        "export const a = e === 'test' ? 1 : 2;",
        "export const b = import.meta.env.VITEST ? 1 : 2;",
        "export function clearCacheForTest() {}",
        "export interface Opts { isTestEnv?: boolean }",
        "export const c = (isTestEnv ? 'mock' : 'live');",
        "export const d = 'VITEST' in process.env;",
        "export function route() {",
        "  switch (process.env.NODE_ENV) {",
        "    case 'test': return 'mock';",
        "    default: return 'live';",
        "  }",
        "}",
        "export function cleanSwitch(kind: string) {",
        "  switch (kind) { case 'test': return 1; default: return 2; }",
        "  switch (process.env.NODE_ENV) { case 'production': return 1; default: return 2; }",
        "}",
        "",
      ].join("\n"),
    );

    writeFixture(
      dir,
      "src/cjs-seams.cjs",
      [
        "function resetForTest() {}",
        "function overrideClockForTest() {}",
        "exports.resetForTest = resetForTest;",
        "module.exports = { overrideClockForTest };",
        "",
      ].join("\n"),
    );

    writeFixture(
      dir,
      "src/py_seams.py",
      [
        "from os import getenv, environ",
        'a = getenv("PYTEST_CURRENT_TEST")',
        'b = "PYTEST_CURRENT_TEST" in environ',
        'c = getenv("APP_ENV") == "test"',
        "def pick(ready, is_test_env, IS_TEST_ENV):",
        "    if ready:",
        "        return 1",
        "    elif is_test_env:",
        "        return 2",
        "    if (",
        "        ready",
        "        and IS_TEST_ENV",
        "    ):",
        "        return 3",
        "    return 0",
        "def clear_cache_for_test():",
        "    pass",
        "",
      ].join("\n"),
    );

    writeFixture(
      dir,
      "src/py_clean.py",
      [
        "def getenv(k):",
        "    return k",
        'x = getenv("PYTEST_CURRENT_TEST")',
        "",
      ].join("\n"),
    );

    writeFixture(
      dir,
      "src/go_seams.go",
      [
        "package svc",
        'import ("os"; "testing")',
        "var ResetForTest = func() {}",
        "var SetTestScore = 10",
        "func run() int {",
        '    if os.Getenv("APP_ENV") == "test" { return 1 }',
        '    if os.Getenv("APP_ENV") == "production" { return 2 }',
        "    if testing.Short() { return 3 }",
        "    return 0",
        "}",
        "func ClearCacheForTest() {}",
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
      payload.findings
        .filter((f) => f.file === file)
        .map((f) => ({ line: f.line, rule: f.rule }));

    assert.deepEqual(byFile("src/js-seams.ts"), [
      { line: 2, rule: "prod-test-env-branch" },
      { line: 3, rule: "prod-test-env-branch" },
      { line: 4, rule: "leaked-test-only-export" },
      { line: 6, rule: "prod-test-env-branch" },
      { line: 7, rule: "prod-test-env-branch" },
      { line: 10, rule: "prod-test-env-branch" },
    ]);
    assert.deepEqual(byFile("src/cjs-seams.cjs"), [
      { line: 3, rule: "leaked-test-only-export" },
      { line: 4, rule: "leaked-test-only-export" },
    ]);
    assert.deepEqual(byFile("src/py_seams.py"), [
      { line: 2, rule: "prod-test-env-branch" },
      { line: 3, rule: "prod-test-env-branch" },
      { line: 4, rule: "prod-test-env-branch" },
      { line: 8, rule: "prod-test-env-branch" },
      { line: 12, rule: "prod-test-env-branch" },
      { line: 16, rule: "leaked-test-only-export" },
    ]);
    assert.deepEqual(byFile("src/py_clean.py"), []);
    assert.deepEqual(byFile("src/go_seams.go"), [
      { line: 3, rule: "leaked-test-only-export" },
      { line: 6, rule: "prod-test-env-branch" },
      { line: 8, rule: "prod-test-env-branch" },
      { line: 11, rule: "leaked-test-only-export" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Clusters C-78, C-88, C-91: Allowlist, CLI flags, & hygiene
// ---------------------------------------------------------------------------

test("C-78/C-88: span-based dedup charges 2 waivers for same-line seams, reports underutilizedAllowlistEntries, normalizes backslashes, excludes allowlisted orphans, and rejects line+maxCount", () => {
  withTempDir("seam-c78-allowlist-", (dir) => {
    writeFixture(
      dir,
      "src/same-line.ts",
      [
        "export const x = (process.env.VITEST ? 1 : 0) + (process.env.JEST_WORKER_ID ? 2 : 0);",
        "export function singleOverlap() { if (isTestEnv()) return 1; return 2; }",
        "",
      ].join("\n"),
    );
    writeFixture(dir, "tests/legacy.spec.ts", "export {};\n");
    writeFixture(dir, "tests/ok.test.ts", "export {};\n");

    // 1. Two distinct seams on line 1 + 1 seam on line 2 = 3 total seams (overlapping isTestEnv() must NOT double-count!)
    //    With maxCount=1 on line 1 file, only 1 of 3 is allowlisted -> exit 1 with 2 remaining!
    writeFixture(
      dir,
      "allow-one.json",
      JSON.stringify({
        entries: [
          {
            file: "src\\same-line.ts",
            rule: "prod-test-env-branch",
            maxCount: 1,
            reason: "Windows-path entry covering 1 slot",
          },
          {
            file: "tests\\legacy.spec.ts",
            rule: "orphan-test-file",
            reason: "Tracked orphan migration #77",
          },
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
      "allow-one.json",
      "--format",
      "json",
    ]);
    assert.equal(oneRes.status, 1, `stdout=${oneRes.stdout} stderr=${oneRes.stderr}`);
    const onePayload = JSON.parse(oneRes.stdout);
    // Allowlisted orphan must NOT appear in orphanTestFiles!
    assert.deepEqual(onePayload.orphanTestFiles, []);
    assert.equal(onePayload.summary.orphanCount, 0);
    // Backslash path in allowlist matched 1 seam in src/same-line.ts + 1 orphan in tests/legacy.spec.ts
    assert.equal(onePayload.allowlistedFindings.length, 2);
    // 2 remaining seams in src/same-line.ts (2nd seam on line 1 + overlap-deduped seam on line 2)
    assert.deepEqual(
      onePayload.findings.map((f) => ({ file: f.file, line: f.line, rule: f.rule })),
      [
        { file: "src/same-line.ts", line: 1, rule: "prod-test-env-branch" },
        { file: "src/same-line.ts", line: 2, rule: "prod-test-env-branch" },
      ],
    );

    // 2. Underutilized allowlist entry (matchedCount=3 < maxCount=5) -> exit 0, non-blocking warning in JSON, stderr, text
    writeFixture(
      dir,
      "allow-over.json",
      JSON.stringify({
        entries: [
          {
            file: "src\\same-line.ts",
            rule: "prod-test-env-branch",
            maxCount: 5,
            reason: "Over-budgeted waiver",
          },
          {
            file: "tests/legacy.spec.ts",
            rule: "orphan-test-file",
            reason: "Tracked orphan migration #77",
          },
        ],
      }),
    );
    const overJson = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.ts",
      "--allowlist",
      "allow-over.json",
      "--format",
      "json",
    ]);
    assert.equal(overJson.status, 0, `stdout=${overJson.stdout} stderr=${overJson.stderr}`);
    assert.match(overJson.stderr, /WARN:.*underutilized/i);
    const overPayload = JSON.parse(overJson.stdout);
    assert.deepEqual(overPayload.orphanTestFiles, []);
    assert.equal(overPayload.summary.underutilizedAllowlistCount, 1);
    assert.equal(overPayload.underutilizedAllowlistEntries.length, 1);
    assert.equal(overPayload.underutilizedAllowlistEntries[0].file, "src/same-line.ts");
    assert.equal(overPayload.underutilizedAllowlistEntries[0].matchedCount, 3);
    assert.equal(overPayload.underutilizedAllowlistEntries[0].maxCount, 5);
    assert.deepEqual(overPayload.staleAllowlistEntries, []);

    const overText = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.ts",
      "--allowlist",
      "allow-over.json",
      "--format",
      "text",
    ]);
    assert.equal(overText.status, 0);
    assert.match(overText.stdout, /underutilized/i);

    // 3. Exact maxCount=3 -> 0 underutilized, 0 stale, exit 0
    writeFixture(
      dir,
      "allow-exact.json",
      JSON.stringify({
        entries: [
          {
            file: "src/same-line.ts",
            rule: "prod-test-env-branch",
            maxCount: 3,
            reason: "Exact waiver",
          },
          {
            file: "tests/legacy.spec.ts",
            rule: "orphan-test-file",
            reason: "Tracked orphan migration #77",
          },
        ],
      }),
    );
    const exactRes = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.ts",
      "--allowlist",
      "allow-exact.json",
      "--format",
      "json",
    ]);
    assert.equal(exactRes.status, 0, `stdout=${exactRes.stdout} stderr=${exactRes.stderr}`);
    const exactPayload = JSON.parse(exactRes.stdout);
    assert.deepEqual(exactPayload.underutilizedAllowlistEntries, []);
    assert.equal(exactPayload.summary.underutilizedAllowlistCount, 0);

    // 4. Plain-text allowlist with backslashes normalizes cleanly too
    writeFixture(
      dir,
      "allow.txt",
      [
        "src\\same-line.ts:1 # line 1 waiver",
        "src\\same-line.ts:2 # line 2 waiver",
        "tests\\legacy.spec.ts:orphan-test-file # orphan waiver",
        "",
      ].join("\n"),
    );
    const txtRes = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--test-globs",
      "tests/*.test.ts",
      "--allowlist",
      "allow.txt",
      "--format",
      "json",
    ]);
    assert.equal(txtRes.status, 0, `stdout=${txtRes.stdout} stderr=${txtRes.stderr}`);

    // 5. Reject entry setting BOTH line AND maxCount simultaneously (exit 2)
    writeFixture(
      dir,
      "allow-both.json",
      JSON.stringify({
        entries: [
          {
            file: "src/same-line.ts",
            line: 1,
            maxCount: 2,
            reason: "Invalid combination",
          },
        ],
      }),
    );
    const bothRes = runSeamScan([
      "--root",
      dir,
      "--src-dirs",
      "src",
      "--allowlist",
      "allow-both.json",
    ]);
    assert.equal(bothRes.status, 2, `expected exit 2 when both line and maxCount are set: ${bothRes.stderr}`);
    assert.match(bothRes.stderr, /ERROR:/);
  });
});

test("C-91: --repo alias for --root, merging multiple --config flags, and extended IGNORED_DIRS", () => {
  withTempDir("seam-c91-cli-hygiene-", (dir) => {
    writeFixture(dir, "src/ok.ts", "export const ok = 1;\n");
    writeFixture(dir, "src/unit.test.ts", "export {};\n");
    writeFixture(dir, "e2e/login.spec.ts", "export {};\n");
    writeFixture(dir, "misc/stray.test.ts", "export {};\n");

    // Files inside extended IGNORED_DIRS must be skipped completely
    for (const ignoredDir of [
      ".pytest_cache",
      ".mypy_cache",
      ".tox",
      ".gradle",
      ".svelte-kit",
      ".nuxt",
      "out",
    ]) {
      writeFixture(
        dir,
        `${ignoredDir}/cached.ts`,
        "export const leak = process.env.VITEST ? 1 : 2;\n",
      );
    }

    writeFixture(
      dir,
      "vitest.config.ts",
      [
        "export default {",
        "  test: {",
        "    include: ['src/**/*.test.ts'],",
        "    exclude: ['e2e/**'],",
        "  },",
        "};",
        "",
      ].join("\n"),
    );
    writeFixture(
      dir,
      "playwright.config.ts",
      [
        "export default {",
        "  testDir: './e2e',",
        "  testMatch: '**/*.spec.ts',",
        "  testIgnore: 'src/**',",
        "};",
        "",
      ].join("\n"),
    );

    // Multiple --config flags + --repo alias (instead of --root):
    // Both src/unit.test.ts and e2e/login.spec.ts are covered; only misc/stray.test.ts is orphan;
    // zero findings from any of the 7 extended IGNORED_DIRS!
    const multiRes = runSeamScan([
      "--repo",
      dir,
      "--config",
      "vitest.config.ts",
      "--config=playwright.config.ts",
      "--format",
      "json",
    ]);
    assert.equal(multiRes.status, 1, `stdout=${multiRes.stdout} stderr=${multiRes.stderr}`);
    const multiPayload = JSON.parse(multiRes.stdout);
    assert.deepEqual(multiPayload.scannedSourceFiles, [
      "playwright.config.ts",
      "src/ok.ts",
      "vitest.config.ts",
    ]);
    assert.deepEqual(multiPayload.orphanTestFiles, ["misc/stray.test.ts"]);
    assert.equal(multiPayload.findings.length, 1);

    // Valid passing control with --repo=<dir> and no stray orphan
    rmSync(join(dir, "misc/stray.test.ts"));
    const cleanRes = runSeamScan([
      `--repo=${dir}`,
      "--config",
      "vitest.config.ts",
      "--config",
      "playwright.config.ts",
      "--format",
      "json",
    ]);
    assert.equal(cleanRes.status, 0, `stdout=${cleanRes.stdout} stderr=${cleanRes.stderr}`);

    // Empty --repo= exits 2
    assert.equal(runSeamScan(["--repo="]).status, 2);

    // --help documents both --root and --repo
    const helpRes = runSeamScan(["--help"]);
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /--root/);
    assert.match(helpRes.stdout, /--repo/);
  });
});
