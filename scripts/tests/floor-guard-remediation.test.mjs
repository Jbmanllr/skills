import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const FLOOR_GUARD = resolve(REPO_ROOT, "skills/harness-gating/scripts/floor-guard.mjs");

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDirAsync(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runFloorGuard(args, opts = {}) {
  return spawnSync(process.execPath, [FLOOR_GUARD, ...args], {
    cwd: opts.cwd ?? REPO_ROOT,
    encoding: "utf8",
    env: opts.env ?? process.env,
    timeout: opts.timeout ?? 20_000,
    maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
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
    `Expected JSON on stdout, got empty stdout (status=${res.status}, stderr=${res.stderr})`,
  );
  return JSON.parse(res.stdout);
}

// ============================================================================
// 1. P0 Tier 1: Skipped-Test Exclusion & Canonical Identity
// ============================================================================

test("Tier 1 JUnit excludes <skipped> testcases, keeps failed/commented/logged ones, preserves multiplicity, and rejects truncated XML", () => {
  withTempDir("fg-rem-junit-", (dir) => {
    const baseXml = join(dir, "base.junit.xml");
    const headSkippedXml = join(dir, "head-skipped.junit.xml");
    const headOkXml = join(dir, "head-ok.junit.xml");
    const dupBaseXml = join(dir, "dup-base.junit.xml");
    const dupHeadSkippedXml = join(dir, "dup-head-skipped.junit.xml");

    writeFileSync(
      baseXml,
      `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="auth">
    <testcase classname="auth" name="enforces_tenant_scope" />
    <testcase classname="auth" name="rejects_expired_token" />
    <testcase classname="auth" name="logs_skipped_text" />
    <testcase classname="auth" name="failed_but_executed" />
  </testsuite>
</testsuites>
`,
      "utf8",
    );

    // Head marks enforces_tenant_scope as <skipped/> and rejects_expired_token as <skipped>reason</skipped>
    // while logs_skipped_text only mentions <skipped/> in system-out/comment/CDATA, and failed_but_executed has <failure>.
    writeFileSync(
      headSkippedXml,
      `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="auth">
    <testcase classname="auth" name="enforces_tenant_scope"><skipped message="flaky" /></testcase>
    <testcase classname="auth" name="rejects_expired_token"><skipped type="pytest.skip">wip</skipped></testcase>
    <testcase classname="auth" name="logs_skipped_text">
      <!-- <skipped /> -->
      <system-out><![CDATA[<skipped />]]></system-out>
      <system-err><skipped /></system-err>
    </testcase>
    <testcase classname="auth" name="failed_but_executed">
      <failure message="assertion failed">expected 1 == 2</failure>
    </testcase>
  </testsuite>
</testsuites>
`,
      "utf8",
    );

    const skippedRes = runFloorGuard([
      "--base-report",
      baseXml,
      "--head-report",
      headSkippedXml,
      "--format",
      "json",
    ]);
    assert.equal(skippedRes.status, 1, skippedRes.stdout + skippedRes.stderr);
    const skippedData = parseJsonStdout(skippedRes);
    assert.equal(skippedData.tier1.baseCount, 4);
    assert.equal(skippedData.tier1.headCount, 2);
    assert.deepEqual(skippedData.tier1.droppedIds, [
      "auth::enforces_tenant_scope",
      "auth::rejects_expired_token",
    ]);

    // When all 4 actually execute (including one with <skipped/> only inside system-out/comment/CDATA) -> pass
    writeFileSync(
      headOkXml,
      `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="auth">
    <testcase classname="auth" name="enforces_tenant_scope" />
    <testcase classname="auth" name="rejects_expired_token" />
    <testcase classname="auth" name="logs_skipped_text">
      <!-- <skipped /> -->
      <system-out><skipped /></system-out>
      <system-err><![CDATA[<skipped />]]></system-err>
    </testcase>
    <testcase classname="auth" name="failed_but_executed">
      <error message="boom">stack</error>
    </testcase>
  </testsuite>
</testsuites>
`,
      "utf8",
    );
    const okRes = runFloorGuard([
      "--base-report",
      baseXml,
      "--head-report",
      headOkXml,
      "--format",
      "json",
    ]);
    assert.equal(okRes.status, 0, okRes.stdout + okRes.stderr);
    assert.deepEqual(parseJsonStdout(okRes).tier1.droppedIds, []);

    // Duplicate multiplicity: 3 executed in base -> 2 executed + 1 skipped in head catches #3 dropped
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
      dupHeadSkippedXml,
      `<testsuites><testsuite name="s">
        <testcase classname="auth" name="check" />
        <testcase classname="auth" name="check"><skipped /></testcase>
        <testcase classname="auth" name="check" />
      </testsuite></testsuites>\n`,
      "utf8",
    );
    const dupRes = runFloorGuard([
      "--base-report",
      dupBaseXml,
      "--head-report",
      dupHeadSkippedXml,
      "--format",
      "json",
    ]);
    assert.equal(dupRes.status, 1, dupRes.stdout + dupRes.stderr);
    const dupData = parseJsonStdout(dupRes);
    assert.equal(dupData.tier1.baseCount, 3);
    assert.equal(dupData.tier1.headCount, 2);
    assert.deepEqual(dupData.tier1.droppedIds, ["auth::check#3"]);

    // Truncated XML cases must fail with exit 2
    const truncatedSamples = [
      ["unclosed-testcase.xml", `<testsuites><testsuite name="s"><testcase classname="a" name="t">`],
      ["unclosed-testsuite.xml", `<testsuites><testsuite name="s"><testcase classname="a" name="t" /></testsuites>`],
      ["unclosed-testsuite-eof.xml", `<testsuite name="s"><testcase classname="a" name="t" />`],
      ["unclosed-testsuites-eof.xml", `<testsuites><testsuite name="s"><testcase classname="a" name="t" /></testsuite>`],
    ];
    for (const [filename, content] of truncatedSamples) {
      const badPath = join(dir, filename);
      writeFileSync(badPath, content, "utf8");
      const badRes = runFloorGuard([
        "--base-report",
        baseXml,
        "--head-report",
        badPath,
        "--format",
        "json",
      ]);
      assert.equal(badRes.status, 2, `Expected exit 2 for ${filename}, got ${badRes.status}: ${badRes.stdout}${badRes.stderr}`);
    }
  });
});

test("Tier 1 CTRF excludes non-executed statuses and uses canonical testId/id/filePath/suite identity with multiplicity", () => {
  withTempDir("fg-rem-ctrf-", (dir) => {
    // 1. Status exclusion: passed & failed included; skipped, pending, other excluded
    const statusBase = join(dir, "status-base.ctrf.json");
    const statusHead = join(dir, "status-head.ctrf.json");
    writeFileSync(
      statusBase,
      JSON.stringify({
        results: {
          tests: [
            { name: "stays_passed", status: "passed" },
            { name: "becomes_failed", status: "passed" },
            { name: "becomes_skipped", status: "passed" },
            { name: "becomes_pending", status: "passed" },
            { name: "becomes_other", status: "passed" },
          ],
        },
      }),
      "utf8",
    );
    writeFileSync(
      statusHead,
      JSON.stringify({
        results: {
          tests: [
            { name: "stays_passed", status: "passed" },
            { name: "becomes_failed", status: "failed" },
            { name: "becomes_skipped", status: "skipped" },
            { name: "becomes_pending", status: "pending" },
            { name: "becomes_other", status: "other" },
          ],
        },
      }),
      "utf8",
    );

    const statusRes = runFloorGuard([
      "--base-report",
      statusBase,
      "--head-report",
      statusHead,
      "--format",
      "json",
    ]);
    assert.equal(statusRes.status, 1, statusRes.stdout + statusRes.stderr);
    const statusData = parseJsonStdout(statusRes);
    assert.equal(statusData.tier1.baseCount, 5);
    assert.equal(statusData.tier1.headCount, 2);
    assert.deepEqual(statusData.tier1.droppedIds, [
      "becomes_other",
      "becomes_pending",
      "becomes_skipped",
    ]);

    // 2. Canonical identity: same display name in different suites/filePaths or distinct testId/id MUST NOT collapse
    const idBase = join(dir, "id-base.ctrf.json");
    const idHead = join(dir, "id-head.ctrf.json");
    writeFileSync(
      idBase,
      JSON.stringify({
        results: {
          tests: [
            { name: "validates input", suite: "auth", status: "passed" },
            { name: "validates input", suite: "billing", status: "passed" },
            { name: "renders form", filePath: "tests/a.test.ts", status: "passed" },
            { name: "renders form", filePath: "tests/b.test.ts", status: "passed" },
            { name: "duplicate title", testId: "tid-1", status: "passed" },
            { name: "duplicate title", testId: "tid-2", status: "passed" },
            { name: "fallback id title", id: "id-1", status: "passed" },
            { name: "fallback id title", id: "id-2", status: "passed" },
            { name: "same suite dup", suite: "checkout", status: "passed" },
            { name: "same suite dup", suite: "checkout", status: "passed" },
          ],
        },
      }),
      "utf8",
    );
    // Delete one from each pair (leaving the other with the exact same display name!)
    writeFileSync(
      idHead,
      JSON.stringify({
        results: {
          tests: [
            { name: "validates input", suite: "auth", status: "passed" },
            { name: "renders form", filePath: "tests/a.test.ts", status: "passed" },
            { name: "duplicate title", testId: "tid-1", status: "passed" },
            { name: "fallback id title", id: "id-1", status: "passed" },
            { name: "same suite dup", suite: "checkout", status: "passed" },
          ],
        },
      }),
      "utf8",
    );

    const idRes = runFloorGuard([
      "--base-report",
      idBase,
      "--head-report",
      idHead,
      "--format",
      "json",
    ]);
    assert.equal(idRes.status, 1, idRes.stdout + idRes.stderr);
    const idData = parseJsonStdout(idRes);
    assert.equal(idData.tier1.baseCount, 10);
    assert.equal(idData.tier1.headCount, 5);
    assert.deepEqual(idData.tier1.droppedIds, [
      "billing::validates input",
      "checkout::same suite dup#2",
      "id-2",
      "tests/b.test.ts::renders form",
      "tid-2",
    ]);
  });
});

test("Tier 1 go test -json excludes Action: skip and accepts pass/fail only", () => {
  withTempDir("fg-rem-go-json-", (dir) => {
    const baseGo = join(dir, "base.go.jsonl");
    const headGo = join(dir, "head.go.jsonl");

    writeFileSync(
      baseGo,
      [
        JSON.stringify({ Action: "run", Package: "example/auth", Test: "TestPass" }),
        JSON.stringify({ Action: "pass", Package: "example/auth", Test: "TestPass" }),
        JSON.stringify({ Action: "run", Package: "example/auth", Test: "TestNowSkipped" }),
        JSON.stringify({ Action: "pass", Package: "example/auth", Test: "TestNowSkipped" }),
        JSON.stringify({ Action: "run", Package: "example/auth", Test: "TestNowFailed" }),
        JSON.stringify({ Action: "pass", Package: "example/auth", Test: "TestNowFailed" }),
      ].join("\n") + "\n",
      "utf8",
    );
    writeFileSync(
      headGo,
      [
        JSON.stringify({ Action: "pass", Package: "example/auth", Test: "TestPass" }),
        JSON.stringify({ Action: "skip", Package: "example/auth", Test: "TestNowSkipped" }),
        JSON.stringify({ Action: "fail", Package: "example/auth", Test: "TestNowFailed" }),
      ].join("\n") + "\n",
      "utf8",
    );

    const res = runFloorGuard([
      "--base-report",
      baseGo,
      "--head-report",
      headGo,
      "--report-format",
      "go-json",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    const data = parseJsonStdout(res);
    assert.equal(data.tier1.baseCount, 3);
    assert.equal(data.tier1.headCount, 2);
    assert.deepEqual(data.tier1.droppedIds, ["example/auth::TestNowSkipped"]);
  });
});

// ============================================================================
// 2. P0 Tier 2: JS/TS Regex-Literal Lexing & Anchored Option-Skip Detection
// ============================================================================

test("Tier 2 JS/TS lexer handles regex literals without blinding subsequent skips/suppressions and avoids division/JSX mis-lexing", () => {
  withTempDir("fg-rem-js-regex-", (dir) => {
    const regexBlind = join(dir, "regex-blind.test.ts");
    const jsxAndDiv = join(dir, "jsx-and-div.test.tsx");
    const cleanRegex = join(dir, "clean-regex.test.ts");

    writeFileSync(
      regexBlind,
      `const re = /\`/;
it.skip("must not be blinded by backtick regex", () => {});

const sepRe = /[/*]/;
test.only("must not be blinded by char-class slash-star regex", () => {});

// @ts-expect-error must not be blinded by regex above
const badType: number = "oops" as unknown as number;

function helper(cond: boolean, s: string) {
  if (cond) /\`/.test(s);
  const q = cond ? /['"\`/]/g : /\\/\\*not comment\\*\\//;
  const tpl = \`val=\${/\`/.test(s)}\`;
  return /\\\`/;
}
it.skipIf(true)("after complex regexes", () => {});
`,
      "utf8",
    );

    const blindRes = runFloorGuard(["--files", regexBlind, "--format", "json"]);
    assert.equal(blindRes.status, 1, blindRes.stdout + blindRes.stderr);
    const blindFindings = parseJsonStdout(blindRes).tier2.findings;
    assert.deepEqual(
      blindFindings.map((f) => ({ line: f.line, token: f.token })),
      [
        { line: 2, token: ".skip(" },
        { line: 5, token: ".only(" },
        { line: 16, token: ".skipIf(" },
        { line: 7, token: "@ts-expect-error" },
      ],
    );

    // Division and JSX tags on same line must NOT swallow skips between slashes
    writeFileSync(
      jsxAndDiv,
      `const ratio = a / b + fn(c) / arr[0] + obj.return / 2;
const view = <div>a</div><span>{it.skip("inside jsx", () => {})}</span>;
const buttons = <Btn onClick={() => {}} /> <Btn onClick={() => test.only("after self-close", () => {})} />;
`,
      "utf8",
    );
    const jsxRes = runFloorGuard(["--files", jsxAndDiv, "--format", "json"]);
    assert.equal(jsxRes.status, 1, jsxRes.stdout + jsxRes.stderr);
    const jsxFindings = parseJsonStdout(jsxRes).tier2.findings;
    assert.deepEqual(
      jsxFindings.map((f) => ({ line: f.line, token: f.token })),
      [
        { line: 2, token: ".skip(" },
        { line: 3, token: ".only(" },
      ],
    );

    // Regex body mentioning it.skip( must produce 0 FP
    writeFileSync(
      cleanRegex,
      `const skipPattern = /it\\.skip\\(|test\\.only\\(/g;
const backtick = /\`/;
const ratio = foo(1) / bar(2);
expect(skipPattern.test("ok")).toBe(false);
`,
      "utf8",
    );
    const cleanRes = runFloorGuard(["--files", cleanRegex, "--format", "json"]);
    assert.equal(cleanRes.status, 0, cleanRes.stdout + cleanRes.stderr);
    assert.deepEqual(parseJsonStdout(cleanRes).tier2.findings, []);
  });
});

test("Tier 2 JS/TS option-skip anchors to test-runner calls at any property position with 0 FP on ORM queries inside test files", () => {
  withTempDir("fg-rem-js-optskip-", (dir) => {
    const cleanOrmTest = join(dir, "prisma-pagination.test.ts");
    const badOptionsTest = join(dir, "option-skips.test.ts");

    writeFileSync(
      cleanOrmTest,
      `import { test } from "node:test";
test("paginates invoices via prisma", async () => {
  const page = await prisma.invoice.findMany({ skip: offset, take: 20 });
  const filtered = await prisma.invoice.findMany({ where: { active: true }, skip: 10, take: 20 });
  return { page, filtered };
});
test("explicitly not skipped", { timeout: 5000, skip: false }, () => {});
test("nested meta skip is not runner option", { meta: { skip: true } }, () => {});
obj.test("non-runner helper", { skip: true }, () => {});
`,
      "utf8",
    );

    const cleanRes = runFloorGuard(["--files", cleanOrmTest, "--format", "json"]);
    assert.equal(cleanRes.status, 0, cleanRes.stdout + cleanRes.stderr);
    assert.deepEqual(parseJsonStdout(cleanRes).tier2.findings, []);

    writeFileSync(
      badOptionsTest,
      `test("critical", { timeout: 5000, skip: true }, () => {});
it("reason skip", { retry: 2, skip: "flaky" }, () => {});
describe("suite skip", { concurrency: true, skip: true }, () => {});
suite("suite alias", { timeout: 1000, skip: true }, () => {});
test.concurrent("concurrent skip", { timeout: 5000, skip: true }, () => {});
it.each([1, 2])("each skip", { timeout: 5000, skip: true }, () => {});
test.concurrent.each([1, 2])("nested each", { retry: { count: 2 }, skip: true }, () => {});
test({ timeout: 5000, skip: true }, () => {});
test("subtest", async (t) => {
  await t.test("inner", { timeout: 2000, skip: true }, () => {});
});
`,
      "utf8",
    );

    const badRes = runFloorGuard(["--files", badOptionsTest, "--format", "json"]);
    assert.equal(badRes.status, 1, badRes.stdout + badRes.stderr);
    const findings = parseJsonStdout(badRes).tier2.findings;
    assert.deepEqual(
      findings.map((f) => ({ line: f.line, kind: f.kind })),
      [
        { line: 1, kind: "option-skip" },
        { line: 2, kind: "option-skip" },
        { line: 3, kind: "option-skip" },
        { line: 4, kind: "option-skip" },
        { line: 5, kind: "option-skip" },
        { line: 6, kind: "option-skip" },
        { line: 7, kind: "option-skip" },
        { line: 8, kind: "option-skip" },
        { line: 10, kind: "option-skip" },
      ],
    );
  });
});

// ============================================================================
// 3. P0 Pipe-Safe Stdout (>64 KiB JSON report on piped stdout)
// ============================================================================

test("Pipe-safe stdout flushes >64 KiB JSON reports completely without truncation before exiting", async () => {
  await withTempDirAsync("fg-rem-pipe-", async (dir) => {
    const baseCtrf = join(dir, "large-base.ctrf.json");
    const headCtrf = join(dir, "large-head.ctrf.json");
    const tests = [];
    for (let i = 0; i < 2500; i += 1) {
      tests.push({
        name: `suite_${String(i).padStart(4, "0")}::verifies_large_piped_stdout_report_without_truncation_${"x".repeat(32)}`,
        status: "passed",
      });
    }
    writeFileSync(baseCtrf, JSON.stringify({ results: { tests } }), "utf8");
    writeFileSync(headCtrf, JSON.stringify({ results: { tests: [] } }), "utf8");

    const result = await new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(
        process.execPath,
        [FLOOR_GUARD, "--base-report", baseCtrf, "--head-report", headCtrf, "--format", "json"],
        { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] },
      );
      const stdoutChunks = [];
      const stderrChunks = [];
      // Pause stdout briefly so the child definitely hits pipe backpressure (>64 KiB)
      child.stdout.pause();
      setTimeout(() => {
        child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
        child.stdout.resume();
      }, 40);
      child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
      child.on("error", rejectPromise);
      child.on("close", (code) => {
        resolvePromise({
          code,
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
        });
      });
    });

    assert.equal(result.code, 1, result.stderr);
    assert.ok(
      Buffer.byteLength(result.stdout, "utf8") > 128 * 1024,
      `Expected >128 KiB JSON report, got ${Buffer.byteLength(result.stdout, "utf8")} bytes`,
    );
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.tier1.droppedIds.length, 2500);
  });
});

// ============================================================================
// 4. P1/P2 Tier 2: Language Coverage & False-Positive Fixes
// ============================================================================

test("Tier 2 JS/TS detects @ts-nocheck, xit/xtest/xdescribe/fit/fdescribe, and .todo( with 0 FP on non-runner calls", () => {
  withTempDir("fg-rem-js-extra-", (dir) => {
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "tests"), { recursive: true });

    const prodFile = join(dir, "src/legacy.ts");
    writeFileSync(
      prodFile,
      `// @ts-nocheck
export function train(model: { fit: (x: number) => void }) {
  model.fit(42);
}
`,
      "utf8",
    );

    const badTestFile = join(dir, "tests/legacy.test.ts");
    writeFileSync(
      badTestFile,
      `// @ts-nocheck
xdescribe("skipped suite", () => {
  xit("skipped it", () => {});
  xtest("skipped test", () => {});
});
fdescribe("focused suite", () => {
  fit("focused it", () => {});
});
test.todo("implement edge case later");
it.todo("pending assertion");
describe.todo("future suite");
`,
      "utf8",
    );

    const cleanTestFile = join(dir, "tests/clean-methods.test.ts");
    writeFileSync(
      cleanTestFile,
      `// @ts-check
// Comments mentioning xit( fit( xtest( xdescribe( fdescribe( .todo( @ts-check
const msg = "xit('no') fit('no') test.todo('no') // @ts-nocheck";
test("uses non-runner fit and todo methods cleanly", () => {
  model.fit(dataset);
  viewport.fit();
  myApp.todo("buy milk");
  expect(msg.length).toBeGreaterThan(0);
});
`,
      "utf8",
    );

    // Production file catches @ts-nocheck globally (not model.fit)
    const prodRes = runFloorGuard(["--repo", dir, "--files", "src/legacy.ts", "--format", "json"]);
    assert.equal(prodRes.status, 1, prodRes.stdout + prodRes.stderr);
    const prodFindings = parseJsonStdout(prodRes).tier2.findings;
    assert.deepEqual(
      prodFindings.map((f) => ({ line: f.line, token: f.token })),
      [{ line: 1, token: "@ts-nocheck" }],
    );

    // Clean test file has 0 FP
    const cleanRes = runFloorGuard([
      "--repo",
      dir,
      "--files",
      "tests/clean-methods.test.ts",
      "--format",
      "json",
    ]);
    assert.equal(cleanRes.status, 0, cleanRes.stdout + cleanRes.stderr);
    assert.deepEqual(parseJsonStdout(cleanRes).tier2.findings, []);

    // Bad test file catches all 9 findings
    const badRes = runFloorGuard(["--repo", dir, "--files", "tests/legacy.test.ts", "--format", "json"]);
    assert.equal(badRes.status, 1, badRes.stdout + badRes.stderr);
    const badTokens = parseJsonStdout(badRes)
      .tier2.findings.map((f) => ({ line: f.line, token: f.token }))
      .sort((a, b) => a.line - b.line);
    assert.deepEqual(badTokens, [
      { line: 1, token: "@ts-nocheck" },
      { line: 2, token: "xdescribe(" },
      { line: 3, token: "xit(" },
      { line: 4, token: "xtest(" },
      { line: 6, token: "fdescribe(" },
      { line: 7, token: "fit(" },
      { line: 9, token: ".todo(" },
      { line: 10, token: ".todo(" },
      { line: 11, token: ".todo(" },
    ]);
  });
});

test("Tier 2 Python detects pytestmark skip, @pytest.mark.xfail, @unittest.skip*, and self.skipTest( with 0 FP in comments/strings", () => {
  withTempDir("fg-rem-py-", (dir) => {
    const badPy = join(dir, "test_all_skips.py");
    const cleanPy = join(dir, "test_clean.py");

    writeFileSync(
      badPy,
      `import pytest
import unittest

pytestmark = pytest.mark.skip(reason="module disabled")

@pytest.mark.xfail(reason="known bug")
def test_xfail():
    assert False

class LegacySuite(unittest.TestCase):
    @unittest.skip("wip")
    def test_u1(self):
        pass

    @unittest.skipIf(True, "cond")
    def test_u2(self):
        pass

    @unittest.skipUnless(False, "cond")
    def test_u3(self):
        pass

    def test_u4(self):
        self.skipTest("runtime skip")
`,
      "utf8",
    );

    writeFileSync(
      cleanPy,
      `# pytestmark = pytest.mark.skip(reason="comment")
# @pytest.mark.xfail @unittest.skip @unittest.skipIf @unittest.skipUnless self.skipTest("no")
DOC = """
pytestmark = pytest.mark.skip(reason="docstring")
@unittest.skip("docstring")
self.skipTest("docstring")
"""
def test_real():
    assert len(DOC) > 0
`,
      "utf8",
    );

    const cleanRes = runFloorGuard(["--files", cleanPy, "--format", "json"]);
    assert.equal(cleanRes.status, 0, cleanRes.stdout + cleanRes.stderr);
    assert.deepEqual(parseJsonStdout(cleanRes).tier2.findings, []);

    const badRes = runFloorGuard(["--files", badPy, "--format", "json"]);
    assert.equal(badRes.status, 1, badRes.stdout + badRes.stderr);
    const findings = parseJsonStdout(badRes)
      .tier2.findings.map((f) => f.line)
      .sort((a, b) => a - b);
    assert.deepEqual(findings, [4, 6, 11, 15, 19, 24]);
  });
});

test("Tier 2 Swift detects @Test(.disabled) without parens and @Test(.enabled(if: ...)) with 0 FP on SwiftUI", () => {
  withTempDir("fg-rem-swift-", (dir) => {
    const swiftTest = join(dir, "AuthTests.swift");
    const swiftUi = join(dir, "FormView.swift");

    writeFileSync(
      swiftTest,
      `import Testing

@Suite(.disabled)
struct AuthTests {
  @Test(.disabled)
  func bareDisabled() {}

  @Test(.disabled("known issue"))
  func reasonDisabled() {}

  @Test(.enabled(if: ProcessInfo.processInfo.environment["CI"] != nil))
  func conditionalEnabled() {}

  @Suite(.enabled(if: featureFlag))
  struct NestedSuite {}
}
`,
      "utf8",
    );

    writeFileSync(
      swiftUi,
      `import SwiftUI
struct FormView: View {
  var body: some View {
    Button("Submit") {}
      .disabled(true)
      .disabled
  }
}
`,
      "utf8",
    );

    const uiRes = runFloorGuard(["--files", swiftUi, "--format", "json"]);
    assert.equal(uiRes.status, 0, uiRes.stdout + uiRes.stderr);
    assert.deepEqual(parseJsonStdout(uiRes).tier2.findings, []);

    const testRes = runFloorGuard(["--files", swiftTest, "--format", "json"]);
    assert.equal(testRes.status, 1, testRes.stdout + testRes.stderr);
    const findings = parseJsonStdout(testRes)
      .tier2.findings.map((f) => ({ line: f.line, kind: f.kind }))
      .sort((a, b) => a.line - b.line);
    assert.deepEqual(findings, [
      { line: 3, kind: "anchored-disabled" },
      { line: 5, kind: "anchored-disabled" },
      { line: 8, kind: "anchored-disabled" },
      { line: 11, kind: "conditional-skip" },
      { line: 14, kind: "conditional-skip" },
    ]);
  });
});

test("Tier 2 Go restricts Skip/Skipf/SkipNow to t/b/f/tb testing handles with 0 FP on cursor.Skip(10)", () => {
  withTempDir("fg-rem-go-", (dir) => {
    const cleanGoTest = join(dir, "pagination_test.go");
    const badGoTest = join(dir, "auth_test.go");

    writeFileSync(
      cleanGoTest,
      `package pagination

import "testing"

func TestCursorPagination(t *testing.T) {
	rows := cursor.Skip(10).Limit(20)
	_ = reader.Skipf("not a testing handle")
	_ = wrapper.t.SkipNow()
	_ = rows
}
`,
      "utf8",
    );

    writeFileSync(
      badGoTest,
      `package auth

import "testing"

func TestSkipA(t *testing.T) { t.Skip("wip") }
func TestSkipB(t *testing.T) { t.Skipf("reason: %s", "flaky") }
func TestSkipC(t *testing.T) { t.SkipNow() }
func BenchmarkSkip(b *testing.B) { b.Skip("slow") }
func FuzzSkip(f *testing.F) { f.Skip("unsupported") }
func helperSkip(tb testing.TB) { tb.Skip("helper") }
`,
      "utf8",
    );

    const cleanRes = runFloorGuard(["--files", cleanGoTest, "--format", "json"]);
    assert.equal(cleanRes.status, 0, cleanRes.stdout + cleanRes.stderr);
    assert.deepEqual(parseJsonStdout(cleanRes).tier2.findings, []);

    const badRes = runFloorGuard(["--files", badGoTest, "--format", "json"]);
    assert.equal(badRes.status, 1, badRes.stdout + badRes.stderr);
    const lines = parseJsonStdout(badRes)
      .tier2.findings.map((f) => f.line)
      .sort((a, b) => a - b);
    assert.deepEqual(lines, [5, 6, 7, 8, 9, 10]);
  });
});

test("Tier 2 C/C++ scans .c/.cc/.cpp/.cxx/.h/.hpp with DISABLED_/GTEST_SKIP(/SKIP( and 0 unsupportedFiles", () => {
  withTempDir("fg-rem-cpp-", (dir) => {
    const files = {
      c: join(dir, "test_c.c"),
      cc: join(dir, "test_gtest.cc"),
      cpp: join(dir, "test_catch2.cpp"),
      cxx: join(dir, "test_extra.cxx"),
      h: join(dir, "test_helper.h"),
      hpp: join(dir, "test_clean.hpp"),
    };

    writeFileSync(files.c, `void test_c(void) {\n  SKIP("disabled on platform");\n}\n`, "utf8");
    writeFileSync(
      files.cc,
      `TEST(AuthSuite, DISABLED_RejectsExpiredToken) {\n  int n = 1'000'000;\n  GTEST_SKIP() << "flaky " << n;\n}\n`,
      "utf8",
    );
    writeFileSync(
      files.cpp,
      `TEST_CASE("checkout") {\n  SKIP("requires hardware");\n}\n`,
      "utf8",
    );
    writeFileSync(files.cxx, `TEST_F(BillingFixture, DISABLED_RoundsHalfUp) {}\n`, "utf8");
    writeFileSync(files.h, `#define MAYBE_SKIP() GTEST_SKIP()\n`, "utf8");
    writeFileSync(
      files.hpp,
      `// DISABLED_Comment GTEST_SKIP() SKIP("comment")
/* GTEST_SKIP() DISABLED_Block */
const char* doc = "DISABLED_Str GTEST_SKIP() SKIP(1)";
const char* raw = R"(GTEST_SKIP() SKIP("raw") DISABLED_Raw)";
const int IS_DISABLED_FLAG = 1;
inline void run(auto& cursor, auto* ptr) {
  cursor.SKIP(10);
  ptr->SKIP(20);
}
`,
      "utf8",
    );

    // Clean .hpp must be scanned (NOT unsupported!) with 0 FP
    const cleanRes = runFloorGuard(["--files", files.hpp, "--format", "json"]);
    assert.equal(cleanRes.status, 0, cleanRes.stdout + cleanRes.stderr);
    const cleanData = parseJsonStdout(cleanRes);
    assert.deepEqual(cleanData.tier2.unsupportedFiles, []);
    assert.equal(cleanData.tier2.scannedFiles.length, 1);
    assert.deepEqual(cleanData.tier2.findings, []);

    // All 6 C/C++ files scanned, 0 unsupportedFiles, exact skips detected
    const allRes = runFloorGuard([
      "--files",
      Object.values(files).join(","),
      "--format",
      "json",
    ]);
    assert.equal(allRes.status, 1, allRes.stdout + allRes.stderr);
    const allData = parseJsonStdout(allRes);
    assert.deepEqual(allData.tier2.unsupportedFiles, []);
    assert.equal(allData.tier2.scannedFiles.length, 6);
    assert.equal(allData.tier2.findings.length, 6);
    assert.ok(allData.tier2.findings.some((f) => f.token === "DISABLED_"));
    assert.ok(allData.tier2.findings.some((f) => f.token === "GTEST_SKIP("));
    assert.ok(allData.tier2.findings.some((f) => f.token === "SKIP("));
  });
});

// ============================================================================
// 5. P2 Git Diff Non-ASCII Quotes, --working-tree, Trailer Parsing, & Help
// ============================================================================

test("Tier 2 git diff handles non-ASCII filenames even when repo core.quotepath=true", () => {
  withTempDir("fg-rem-nonascii-", (dir) => {
    initGitRepo(dir);
    // Explicitly force core.quotepath=true to prove floor-guard overrides with -c core.quotepath=false
    git(dir, "config", "core.quotepath", "true");
    mkdirSync(join(dir, "tests"), { recursive: true });
    writeFileSync(join(dir, "tests/base.test.ts"), `test("base", () => {});\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "base");
    const baseSha = git(dir, "rev-parse", "HEAD");

    writeFileSync(
      join(dir, "tests/café.test.ts"),
      `test("ok", () => {});\nit.skip("non-ascii skip", () => {});\n`,
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "add non-ascii test");

    const res = runFloorGuard(["--repo", dir, "--base", baseSha, "--format", "json"]);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    const data = parseJsonStdout(res);
    assert.equal(data.tier2.scannedFiles.length, 1);
    assert.equal(data.tier2.findings.length, 1);
    assert.equal(data.tier2.findings[0].line, 2);
    assert.equal(data.tier2.findings[0].token, ".skip(");
  });
});

test("Tier 2 --working-tree scans staged, unstaged, and untracked additions against HEAD or --base", () => {
  withTempDir("fg-rem-worktree-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "tests"), { recursive: true });
    writeFileSync(
      join(dir, "tests/existing.test.ts"),
      `it.skip("pre-existing on base", () => {});\ntest("stable", () => {});\n`,
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "base");
    const baseSha = git(dir, "rev-parse", "HEAD");

    // Committed addition ahead of base
    writeFileSync(
      join(dir, "tests/committed.test.ts"),
      `test.only("committed focus", () => {});\n`,
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "add committed focus");

    // Staged (not committed) addition
    writeFileSync(
      join(dir, "tests/staged.test.ts"),
      `it.skip("staged skip", () => {});\n`,
      "utf8",
    );
    git(dir, "add", "tests/staged.test.ts");

    // Unstaged modification to tracked file (preserving pre-existing line 1 skip)
    writeFileSync(
      join(dir, "tests/existing.test.ts"),
      `it.skip("pre-existing on base", () => {});\ntest("stable", () => {});\nit.skipIf(true)("unstaged skip", () => {});\n`,
      "utf8",
    );

    // Untracked new test file
    writeFileSync(
      join(dir, "tests/untracked.test.ts"),
      `test.todo("untracked todo");\n`,
      "utf8",
    );

    // 1. --working-tree alone (against HEAD): catches staged + unstaged + untracked, ignores pre-existing & committed
    const headWtRes = runFloorGuard(["--repo", dir, "--working-tree", "--format", "json"]);
    assert.equal(headWtRes.status, 1, headWtRes.stdout + headWtRes.stderr);
    const headWtData = parseJsonStdout(headWtRes);
    assert.deepEqual(
      headWtData.tier2.findings.map((f) => ({ file: f.file, line: f.line, token: f.token })),
      [
        { file: "tests/existing.test.ts", line: 3, token: ".skipIf(" },
        { file: "tests/staged.test.ts", line: 1, token: ".skip(" },
        { file: "tests/untracked.test.ts", line: 1, token: ".todo(" },
      ],
    );

    // 2. --base <baseSha> --working-tree: catches committed + staged + unstaged + untracked (and still ignores line 1 pre-existing)
    const baseWtRes = runFloorGuard([
      "--repo",
      dir,
      "--base",
      baseSha,
      "--working-tree",
      "--format",
      "json",
    ]);
    assert.equal(baseWtRes.status, 1, baseWtRes.stdout + baseWtRes.stderr);
    const baseWtData = parseJsonStdout(baseWtRes);
    assert.deepEqual(
      baseWtData.tier2.findings.map((f) => ({ file: f.file, line: f.line, token: f.token })),
      [
        { file: "tests/committed.test.ts", line: 1, token: ".only(" },
        { file: "tests/existing.test.ts", line: 3, token: ".skipIf(" },
        { file: "tests/staged.test.ts", line: 1, token: ".skip(" },
        { file: "tests/untracked.test.ts", line: 1, token: ".todo(" },
      ],
    );

    // 3. Without --working-tree, --base <baseSha> still scans committed base...HEAD only
    const committedOnlyRes = runFloorGuard(["--repo", dir, "--base", baseSha, "--format", "json"]);
    assert.equal(committedOnlyRes.status, 1, committedOnlyRes.stdout + committedOnlyRes.stderr);
    assert.deepEqual(
      parseJsonStdout(committedOnlyRes).tier2.findings.map((f) => ({ file: f.file, token: f.token })),
      [{ file: "tests/committed.test.ts", token: ".only(" }],
    );
  });
});

test("Tier 1 Quality-change trailer parses ONLY from trailing git trailer block and avoids glob backtracking", () => {
  withTempDir("fg-rem-trailer-", (dir) => {
    initGitRepo(dir);
    writeFileSync(join(dir, "f.txt"), "v0\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const baseCtrf = join(dir, "base.ctrf.json");
    const headDropOne = join(dir, "head-drop-one.ctrf.json");
    const headDropBoth = join(dir, "head-drop-both.ctrf.json");
    writeFileSync(
      baseCtrf,
      JSON.stringify({
        results: {
          tests: [
            { name: "auth::old_v1", status: "passed" },
            { name: "billing::keep_me", status: "passed" },
          ],
        },
      }),
      "utf8",
    );
    writeFileSync(
      headDropOne,
      JSON.stringify({
        results: {
          tests: [{ name: "billing::keep_me", status: "passed" }],
        },
      }),
      "utf8",
    );
    writeFileSync(
      headDropBoth,
      JSON.stringify({ results: { tests: [] } }),
      "utf8",
    );

    // 1. Indented prose in commit body must NOT be recognized as a trailer
    writeFileSync(join(dir, "f.txt"), "v1\n", "utf8");
    git(dir, "add", ".");
    git(
      dir,
      "commit",
      "-m",
      "docs: explain trailer format\n\nDo not write:\n  Quality-change: accidental prose",
    );
    const indentedRes = runFloorGuard([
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
    assert.equal(indentedRes.status, 1, indentedRes.stdout + indentedRes.stderr);
    assert.equal(parseJsonStdout(indentedRes).tier1.qualityChangeTrailerFound, false);

    // 2. Non-indented prose in the middle of the commit body (not trailing block) must NOT match
    writeFileSync(join(dir, "f.txt"), "v2\n", "utf8");
    git(dir, "add", ".");
    git(
      dir,
      "commit",
      "-m",
      "docs: mid-body example\n\nQuality-change: this is body prose\n\nTrailing body paragraph without trailers.",
    );
    const midBodyRes = runFloorGuard([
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
    assert.equal(midBodyRes.status, 1, midBodyRes.stdout + midBodyRes.stderr);
    assert.equal(parseJsonStdout(midBodyRes).tier1.qualityChangeTrailerFound, false);

    // 3. Indented continuation line inside trailing trailer block must NOT be parsed as a trailer key
    writeFileSync(join(dir, "f.txt"), "v3\n", "utf8");
    git(dir, "add", ".");
    git(
      dir,
      "commit",
      "-m",
      "chore: folded trailer\n\nSigned-off-by: Alice <alice@example.invalid>\n  Quality-change: folded continuation prose",
    );
    const foldedRes = runFloorGuard([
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
    assert.equal(foldedRes.status, 1, foldedRes.stdout + foldedRes.stderr);
    assert.equal(parseJsonStdout(foldedRes).tier1.qualityChangeTrailerFound, false);

    // 4. Subject-only commit message must NOT match
    writeFileSync(join(dir, "f.txt"), "v4\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "Quality-change: sneaky subject line only");
    const subjectOnlyRes = runFloorGuard([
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
    assert.equal(subjectOnlyRes.status, 1, subjectOnlyRes.stdout + subjectOnlyRes.stderr);
    assert.equal(parseJsonStdout(subjectOnlyRes).tier1.qualityChangeTrailerFound, false);

    // 5. Real trailing trailer block alongside body prose + other trailers:
    //    body prose is ignored (does NOT become unscoped!), only trailing scoped trailer counts!
    writeFileSync(join(dir, "f.txt"), "v5\n", "utf8");
    git(dir, "add", ".");
    git(
      dir,
      "commit",
      "-m",
      "refactor: retire auth v1\n\nNotes:\n  Quality-change: accidental prose in body\n\nReviewed-by: Alice <alice@example.invalid>\nQuality-change(auth::old_v1): approved removal\nSigned-off-by: Bob <bob@example.invalid>",
    );
    const scopedPass = runFloorGuard([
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
    assert.equal(scopedPass.status, 0, scopedPass.stdout + scopedPass.stderr);
    const scopedPassData = parseJsonStdout(scopedPass);
    assert.equal(scopedPassData.tier1.qualityChangeTrailerFound, true);
    assert.equal(scopedPassData.tier1.qualityChangeScopeBound, true);

    const scopedFail = runFloorGuard([
      "--repo",
      dir,
      "--base-report",
      baseCtrf,
      "--head-report",
      headDropBoth,
      "--quality-change-trailer",
      "--format",
      "json",
    ]);
    assert.equal(scopedFail.status, 1, scopedFail.stdout + scopedFail.stderr);
    assert.deepEqual(parseJsonStdout(scopedFail).tier1.uncoveredDroppedIds, ["billing::keep_me"]);

    // 6. Repeated *+ glob in scope collapses cleanly without backtracking
    const longBase = join(dir, "long-base.ctrf.json");
    const longHead = join(dir, "long-head.ctrf.json");
    const longNonMatchId = `auth::${"a".repeat(80)}_nomatch`;
    writeFileSync(
      longBase,
      JSON.stringify({ results: { tests: [{ name: longNonMatchId, status: "passed" }] } }),
      "utf8",
    );
    writeFileSync(longHead, JSON.stringify({ results: { tests: [] } }), "utf8");

    writeFileSync(join(dir, "f.txt"), "v6\n", "utf8");
    git(dir, "add", ".");
    git(
      dir,
      "commit",
      "-m",
      `refactor: test glob collapse\n\nQuality-change(auth::${"*".repeat(40)}end): glob pattern`,
    );
    const t0 = Date.now();
    const globRes = runFloorGuard(
      [
        "--repo",
        dir,
        "--base-report",
        longBase,
        "--head-report",
        longHead,
        "--quality-change-trailer",
        "--format",
        "json",
      ],
      { timeout: 5_000 },
    );
    const elapsedMs = Date.now() - t0;
    assert.equal(globRes.status, 1, globRes.stdout + globRes.stderr);
    assert.ok(elapsedMs < 3_000, `Expected fast glob evaluation, took ${elapsedMs}ms`);
    assert.deepEqual(parseJsonStdout(globRes).tier1.uncoveredDroppedIds, [longNonMatchId]);

    // 7. Multi-commit range (--base <sha>) ignores indented body prose in earlier commits and reads valid trailing trailers
    const rangeBase = git(dir, "rev-parse", "HEAD");
    writeFileSync(join(dir, "f.txt"), "v7\n", "utf8");
    git(dir, "add", ".");
    git(
      dir,
      "commit",
      "-m",
      "docs: commit 1 with indented prose only\n\nExample:\n  Quality-change: must be ignored in range",
    );
    writeFileSync(join(dir, "f.txt"), "v8\n", "utf8");
    git(dir, "add", ".");
    git(
      dir,
      "commit",
      "-m",
      "refactor: commit 2 with real scoped trailer\n\nQuality-change(auth::old_v1): approved in commit 2",
    );

    const rangeCovered = runFloorGuard([
      "--repo",
      dir,
      "--base",
      rangeBase,
      "--base-report",
      baseCtrf,
      "--head-report",
      headDropOne,
      "--quality-change-trailer",
      "--format",
      "json",
    ]);
    assert.equal(rangeCovered.status, 0, rangeCovered.stdout + rangeCovered.stderr);
    const rangeCoveredData = parseJsonStdout(rangeCovered);
    assert.equal(rangeCoveredData.tier1.qualityChangeTrailerFound, true);
    assert.equal(rangeCoveredData.tier1.qualityChangeScopeBound, true);

    const rangeUncovered = runFloorGuard([
      "--repo",
      dir,
      "--base",
      rangeBase,
      "--base-report",
      baseCtrf,
      "--head-report",
      headDropBoth,
      "--quality-change-trailer",
      "--format",
      "json",
    ]);
    assert.equal(rangeUncovered.status, 1, rangeUncovered.stdout + rangeUncovered.stderr);
    assert.deepEqual(parseJsonStdout(rangeUncovered).tier1.uncoveredDroppedIds, ["billing::keep_me"]);
  });
});

test("floor-guard --help displays <skill-dir>/scripts/floor-guard.mjs usage and --working-tree option", () => {
  const res = runFloorGuard(["--help"]);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(
    res.stdout.includes("<skill-dir>/scripts/floor-guard.mjs"),
    `Expected <skill-dir>/scripts/floor-guard.mjs in help text:\n${res.stdout}`,
  );
  assert.ok(
    res.stdout.includes("--working-tree"),
    `Expected --working-tree in help text:\n${res.stdout}`,
  );
});




