import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const HARNESS_GATE = resolve(REPO_ROOT, "skills/harness-gating/scripts/harness-gate.mjs");
const GATE_PROBE = resolve(REPO_ROOT, "skills/harness-gating/scripts/gate-probe.mjs");
const HARNESS_GATE_URL = pathToFileURL(HARNESS_GATE).href;
const GATE_PROBE_URL = pathToFileURL(GATE_PROBE).href;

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

function runNodeScript(scriptPath, args, opts = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: opts.cwd ?? REPO_ROOT,
    encoding: "utf8",
    env: opts.env ?? process.env,
    timeout: opts.timeout ?? 20_000,
    maxBuffer: opts.maxBuffer ?? 32 * 1024 * 1024,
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
// C-01 (P0): --junit-file fail-closed on missing file, <failure>/<error>, and
//            Playwright/Surefire <flakyFailure>/<rerunFailure> retry provenance
// ============================================================================

test("C-01: --junit-file fails closed on missing JUnit, fails on <failure>/<error> despite exit 0, supersedes prior stamp, and marks <flakyFailure> as retried", () => {
  withTempDir("hg-w2-c01-", (dir) => {
    initGitRepo(dir);
    const runnerScript = join(dir, "runner.mjs");
    writeFileSync(
      runnerScript,
      `import { writeFileSync } from "node:fs";
const mode = process.env.JUNIT_MODE;
const junitOut = process.env.JUNIT_OUT;
console.log("# tests 2");
console.log("# pass 2");
console.log("# fail 0");
if (mode === "pass") {
  writeFileSync(junitOut, \`<?xml version="1.0"?>
<testsuites><testsuite name="s">
  <testcase classname="suite" name="t1" time="0.1" />
  <testcase classname="suite" name="t2" time="0.2" />
</testsuite></testsuites>\`, "utf8");
} else if (mode === "fail-on-zero") {
  writeFileSync(junitOut, \`<?xml version="1.0"?>
<testsuites><testsuite name="s">
  <testcase classname="suite" name="t1" time="0.1" />
  <testcase classname="suite" name="t2" time="0.2"><failure message="boom">stack</failure></testcase>
</testsuite></testsuites>\`, "utf8");
} else if (mode === "error-on-zero") {
  writeFileSync(junitOut, \`<?xml version="1.0"?>
<testsuites><testsuite name="s">
  <testcase classname="suite" name="t1" time="0.1"><error message="crash">err</error></testcase>
</testsuite></testsuites>\`, "utf8");
} else if (mode === "flaky") {
  writeFileSync(junitOut, \`<?xml version="1.0"?>
<testsuites><testsuite name="s">
  <testcase classname="suite" name="t1" time="0.1">
    <flakyFailure message="transient">retry1</flakyFailure>
  </testcase>
  <testcase classname="suite" name="t2" time="0.2" />
</testsuite></testsuites>\`, "utf8");
} else if (mode === "rerun") {
  writeFileSync(junitOut, \`<?xml version="1.0"?>
<testsuites><testsuite name="s">
  <testcase classname="suite" name="t1" time="0.1">
    <rerunError message="net">retry1</rerunError>
  </testcase>
</testsuite></testsuites>\`, "utf8");
} else if (mode === "missing") {
  // Deliberately do not write junitOut
}
process.exit(0);
`,
      "utf8",
    );
    git(dir, "add", "runner.mjs");
    git(dir, "commit", "-m", "init");

    const externalDir = mkdtempSync(join(tmpdir(), "hg-w2-c01-ext-"));
    try {
      const stampDir = join(externalDir, "stamps");
      const stateFile = join(externalDir, "state.json");
      const logDir = join(externalDir, "logs");
      const cmd = `"${process.execPath}" "${runnerScript}"`;

      // 1. Positive control: valid passing JUnit mints pass stamp & Stage 2 pass
      const junitPass = join(externalDir, "pass.xml");
      const passRes = runNodeScript(
        HARNESS_GATE,
        [
          "--repo",
          dir,
          "--log-dir",
          logDir,
          "--stamp-dir",
          stampDir,
          "--state-file",
          stateFile,
          "--step-id",
          "unit",
          "--junit-file",
          junitPass,
          "--cmd",
          cmd,
          "--format",
          "json",
        ],
        { env: { ...process.env, JUNIT_MODE: "pass", JUNIT_OUT: junitPass } },
      );
      assert.equal(passRes.status, 0, passRes.stdout + passRes.stderr);
      const passData = parseJsonStdout(passRes);
      assert.equal(passData.ok, true);
      assert.equal(passData.retried, false);
      assert.equal(passData.executedTests, 2);
      assert.ok(passData.stampWritten && existsSync(passData.stampWritten));
      const stampPath = passData.stampWritten;

      // 2. Counterexample: command exits 0 but fails to create --junit-file -> missing_junit_file (exit 1) & supersedes prior stamp
      const junitMissing = join(externalDir, "missing.xml");
      const missRes = runNodeScript(
        HARNESS_GATE,
        [
          "--repo",
          dir,
          "--log-dir",
          logDir,
          "--stamp-dir",
          stampDir,
          "--state-file",
          stateFile,
          "--step-id",
          "unit",
          "--junit-file",
          junitMissing,
          "--cmd",
          cmd,
          "--format",
          "json",
        ],
        { env: { ...process.env, JUNIT_MODE: "missing", JUNIT_OUT: junitMissing } },
      );
      assert.equal(missRes.status, 1, missRes.stdout + missRes.stderr);
      const missData = parseJsonStdout(missRes);
      assert.equal(missData.ok, false);
      assert.equal(missData.reason, "missing_junit_file");
      assert.equal(missData.stampWritten, null);
      assert.equal(missData.stampSuperseded, stampPath);
      assert.equal(JSON.parse(readFileSync(stampPath, "utf8")).outcome, "fail");
      assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).steps.unit.status, "fail");

      // Re-mint pass stamp before testing failed JUnit supersession
      const remintRes = runNodeScript(
        HARNESS_GATE,
        [
          "--repo",
          dir,
          "--log-dir",
          logDir,
          "--stamp-dir",
          stampDir,
          "--state-file",
          stateFile,
          "--step-id",
          "unit",
          "--junit-file",
          junitPass,
          "--cmd",
          cmd,
          "--format",
          "json",
        ],
        { env: { ...process.env, JUNIT_MODE: "pass", JUNIT_OUT: junitPass } },
      );
      assert.equal(remintRes.status, 0);

      // 3. Counterexample: command exits 0 but --junit-file contains <failure> -> junit_failed_testcases (exit 1) & supersedes prior stamp
      const junitFail = join(externalDir, "fail.xml");
      const failRes = runNodeScript(
        HARNESS_GATE,
        [
          "--repo",
          dir,
          "--log-dir",
          logDir,
          "--stamp-dir",
          stampDir,
          "--state-file",
          stateFile,
          "--step-id",
          "unit",
          "--junit-file",
          junitFail,
          "--cmd",
          cmd,
          "--format",
          "json",
        ],
        { env: { ...process.env, JUNIT_MODE: "fail-on-zero", JUNIT_OUT: junitFail } },
      );
      assert.equal(failRes.status, 1, failRes.stdout + failRes.stderr);
      const failData = parseJsonStdout(failRes);
      assert.equal(failData.ok, false);
      assert.equal(failData.reason, "junit_failed_testcases");
      assert.equal(failData.stampWritten, null);
      assert.equal(failData.stampSuperseded, stampPath);
      assert.equal(JSON.parse(readFileSync(stampPath, "utf8")).outcome, "fail");
      assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).steps.unit.status, "fail");

      // 4. Counterexample: command exits 0 with <error> element -> junit_failed_testcases (exit 1)
      const junitErr = join(externalDir, "error.xml");
      const errRes = runNodeScript(
        HARNESS_GATE,
        [
          "--repo",
          dir,
          "--log-dir",
          logDir,
          "--junit-file",
          junitErr,
          "--cmd",
          cmd,
          "--format",
          "json",
        ],
        { env: { ...process.env, JUNIT_MODE: "error-on-zero", JUNIT_OUT: junitErr } },
      );
      assert.equal(errRes.status, 1, errRes.stdout + errRes.stderr);
      assert.equal(parseJsonStdout(errRes).reason, "junit_failed_testcases");

      // 5. Counterexample: <flakyFailure> in --junit-file sets retried=true and MUST NOT mint reusable pass stamp
      const junitFlaky = join(externalDir, "flaky.xml");
      const flakyRes = runNodeScript(
        HARNESS_GATE,
        [
          "--repo",
          dir,
          "--log-dir",
          logDir,
          "--stamp-dir",
          stampDir,
          "--state-file",
          stateFile,
          "--step-id",
          "e2e",
          "--junit-file",
          junitFlaky,
          "--cmd",
          cmd,
          "--format",
          "json",
        ],
        { env: { ...process.env, JUNIT_MODE: "flaky", JUNIT_OUT: junitFlaky } },
      );
      assert.equal(flakyRes.status, 0, flakyRes.stdout + flakyRes.stderr);
      const flakyData = parseJsonStdout(flakyRes);
      assert.equal(flakyData.retried, true);
      assert.ok(flakyData.flakyCount >= 1);
      assert.equal(flakyData.stampWritten, null);
      assert.equal(flakyData.stampSkippedReason, "retried_run_not_reusable");
      assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).steps.e2e.retried, true);

      // 6. Counterexample: <rerunError> in --junit-file also marks retried=true
      const junitRerun = join(externalDir, "rerun.xml");
      const rerunRes = runNodeScript(
        HARNESS_GATE,
        [
          "--repo",
          dir,
          "--log-dir",
          logDir,
          "--stamp-dir",
          stampDir,
          "--junit-file",
          junitRerun,
          "--cmd",
          cmd,
          "--format",
          "json",
        ],
        { env: { ...process.env, JUNIT_MODE: "rerun", JUNIT_OUT: junitRerun } },
      );
      assert.equal(rerunRes.status, 0, rerunRes.stdout + rerunRes.stderr);
      const rerunData = parseJsonStdout(rerunRes);
      assert.equal(rerunData.retried, true);
      assert.equal(rerunData.stampWritten, null);
    } finally {
      rmSync(externalDir, { recursive: true, force: true });
    }
  });
});

test("C-01b: parsePlaywrightTests JUnit stdout detects <flakyFailure> and ignores fake tags inside <system-out>", async () => {
  const { parsePlaywrightTests } = await import(HARNESS_GATE_URL);

  const flakyJunit = `<testsuites><testsuite name="e2e"><testcase classname="a.spec.ts" name="logs in" time="1.0"><flakyFailure message="timeout">err</flakyFailure></testcase></testsuite></testsuites>`;
  const parsedFlaky = parsePlaywrightTests(flakyJunit);
  assert.equal(parsedFlaky.parser, "playwright");
  assert.equal(parsedFlaky.executedTests, 1);
  assert.equal(parsedFlaky.flaky, 1);
  assert.equal(parsedFlaky.retried, true);

  const benignSystemOut = `<testsuites><testsuite name="e2e"><testcase classname="a.spec.ts" name="logs in" time="1.0"><system-out><![CDATA[<flakyFailure/>]]></system-out></testcase></testsuite></testsuites>`;
  const parsedClean = parsePlaywrightTests(benignSystemOut);
  assert.equal(parsedClean.retried, false);
  assert.equal(parsedClean.flaky, 0);
});

// ============================================================================
// C-04 (P0): Execution floor parsers (parsePytestTests, parseCtestTests)
// ============================================================================

test("C-04: parsePytestTests excludes xfailed from executedTests, returns xfailedCount, and recognizes quiet summary lines", async () => {
  const { parsePytestTests, parseExecutedTests } = await import(HARNESS_GATE_URL);

  // Counterexample: all-xfailed pytest run MUST report executedTests: 0 (so --min-tests 1 exits 7)
  const allXfail = parsePytestTests("===== 4 xfailed in 0.02s =====\n");
  assert.equal(allXfail.parser, "pytest");
  assert.equal(allXfail.executedTests, 0);
  assert.equal(allXfail.xfailedCount, 4);

  // Mixed bannered summary: 3 passed + 2 errors + 1 xpassed = 6 (excludes 2 xfailed & 4 skipped)
  const mixed = parsePytestTests(
    "===== 3 passed, 2 errors, 2 xfailed, 1 xpassed, 4 skipped in 0.4s =====\n",
  );
  assert.equal(mixed.executedTests, 6);
  assert.equal(mixed.xfailedCount, 2);

  // Quiet bannerless pytest (-q) positive controls
  assert.deepEqual(parsePytestTests(".\n1 passed in 0.01s\n"), {
    parser: "pytest",
    executedTests: 1,
    xfailedCount: 0,
  });
  assert.deepEqual(parseExecutedTests("..s\n2 passed, 1 skipped in 0.12s\n", "auto"), {
    parser: "pytest",
    executedTests: 2,
    xfailedCount: 0,
  });
  assert.deepEqual(parsePytestTests("xx\n2 xfailed in 0.03s\n"), {
    parser: "pytest",
    executedTests: 0,
    xfailedCount: 2,
  });

  // CLI end-to-end: all-xfailed run exits 7 (--min-tests 1)
  withTempDir("hg-w2-c04-py-", (dir) => {
    const res = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--parser",
      "pytest",
      "--min-tests",
      "1",
      "--cmd",
      `"${process.execPath}" -e "console.log('===== 3 xfailed in 0.01s =====')"`,
      "--format",
      "json",
    ]);
    assert.equal(res.status, 7, res.stdout + res.stderr);
    assert.equal(parseJsonStdout(res).executedTests, 0);
  });
});

test("C-04: parseCtestTests subtracts skipped/Not Run CTest entries without double-counting", async () => {
  const { parseCtestTests } = await import(HARNESS_GATE_URL);

  // Counterexample 1: all-skipped CTest run with ***Skipped & (Not Run) -> executedTests: 0
  const allSkippedCtest = [
    "Test project /tmp/build",
    "    Start 1: test_alpha",
    "1/2 Test #1: test_alpha .......................***Skipped   0.00 sec",
    "    Start 2: test_beta",
    "2/2 Test #2: test_beta ........................***Not Run   0.00 sec",
    "",
    "100% tests passed, 0 tests failed out of 2",
    "",
    "The following tests did not run:",
    "\t  1 - test_alpha (Skipped)",
    "\t  2 - test_beta (Not Run)",
  ].join("\n");
  assert.equal(parseCtestTests(allSkippedCtest).executedTests, 0);

  // Counterexample 2: explicit "Tests skipped:" summary
  const summarySkipped = "100% tests passed, 0 tests failed out of 5\nTests skipped: 5\n";
  assert.equal(parseCtestTests(summarySkipped).executedTests, 0);

  // Positive control 1: 1 passed + 2 skipped (with BOTH per-test lines AND trailing list) MUST NOT double-count!
  const partialSkipped = [
    "Test project /tmp/build",
    "1/3 Test #1: test_skipped_name_ok .............   Passed    0.01 sec",
    "2/3 Test #2: test_skip ........................***Skipped   0.00 sec",
    "3/3 Test #3: test_disabled ....................***Not Run (Disabled)   0.00 sec",
    "",
    "100% tests passed, 0 tests failed out of 3",
    "",
    "The following tests did not run:",
    "\t  2 - test_skip (Skipped)",
    "\t  3 - test_disabled (Disabled)",
  ].join("\n");
  assert.equal(parseCtestTests(partialSkipped).executedTests, 1);

  // Positive control 2: all passing tests (no skips)
  assert.deepEqual(parseCtestTests("100% tests passed, 0 tests failed out of 12\n"), {
    parser: "ctest",
    executedTests: 12,
  });
});

// ============================================================================
// C-05 (P0): checkLockedBaselineTests (--lock-tests-from)
// ============================================================================

test("C-05: checkLockedBaselineTests rejects unsafe refs, catches git mv out of locked dir, handles spaces/non-ASCII, and fails closed on git errors", async () => {
  const { checkLockedBaselineTests } = await import(HARNESS_GATE_URL);

  withTempDir("hg-w2-c05-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "tests"), { recursive: true });
    mkdirSync(join(dir, "moved"), { recursive: true });
    const spaceTest = join(dir, "tests", "my café test.mjs");
    writeFileSync(spaceTest, `import test from "node:test";\ntest("ok", () => {});\n`, "utf8");
    writeFileSync(join(dir, "tests", "keep.mjs"), `export const k = 1;\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "baseline");
    const baseSha = git(dir, "rev-parse", "HEAD");
    const baseTree = git(dir, "rev-parse", "HEAD^{tree}");

    // 1. Positive control: clean repo passes
    const clean = checkLockedBaselineTests(dir, baseSha, "tests");
    assert.equal(clean.ok, true);
    assert.deepEqual(clean.modified, []);

    // 2. Counterexample: unsafe refs starting with '-' or containing whitespace/NUL MUST throw
    for (const badRef of ["--all", "-n", `${baseSha} --stat`, `${baseSha}\0`, "   "]) {
      assert.throws(() => checkLockedBaselineTests(dir, badRef, "tests"), /Invalid --lock-tests-from/);
    }

    // 3. Counterexample: git mv out of locked directory (with spaces & non-ASCII filename!) MUST be caught!
    git(dir, "mv", "tests/my café test.mjs", "moved/my café test.mjs");
    git(dir, "commit", "-m", "move locked test out");
    const movedCheck = checkLockedBaselineTests(dir, baseSha, "tests");
    assert.equal(movedCheck.ok, false);
    assert.deepEqual(movedCheck.modified, ["tests/my café test.mjs"]);

    // 4. Counterexample: failed git diff (e.g. unborn HEAD where rev-parse baseTree^{tree} works but diff baseTree HEAD fails) MUST fail closed (throw), NOT return modified: []!
    git(dir, "symbolic-ref", "HEAD", "refs/heads/unborn-branch");
    assert.throws(
      () => checkLockedBaselineTests(dir, baseTree, "tests"),
      /Locked baseline test check failed/,
    );
  });
});

// ============================================================================
// C-25, C-19, C-26, C-90, C-74 (P1/P2/P3): gate-probe.mjs
// ============================================================================

test("C-25: macOS degraded fallback sets mHeadroomGb=null (mHeadroomUnknown=true) when vm_stat fails so computeWorkers admits W=1 instead of exit 75", async () => {
  const { computeWorkers } = await import(GATE_PROBE_URL);

  // Cross-platform control: darwin degraded probe with null headroom admits conservatively at W=1
  const darwinDegraded = computeWorkers(
    {
      platform: "darwin",
      degraded: true,
      degradedReasons: ["sysctl_unavailable", "vm_stat_unavailable"],
      cEff: 8,
      mEffGb: 16,
      mHeadroomGb: null,
      mHeadroomUnknown: true,
      cIdle: 6,
      pressureLevel: 1,
      swapoutsDelta: 0,
      freeDiskGb: 50,
    },
    { profile: "ts-build", minDiskGb: 5 },
  );
  assert.equal(darwinDegraded.admitted, true);
  assert.equal(darwinDegraded.exitCode, 0);
  assert.equal(darwinDegraded.workers, 1);
  assert.equal(darwinDegraded.forcedSerial, true);

  // Real CLI test on macOS using failing sysctl & vm_stat stubs on PATH
  if (process.platform === "darwin") {
    withTempDir("gp-w2-c25-", (dir) => {
      const fakeBin = join(dir, "bin");
      mkdirSync(fakeBin, { recursive: true });
      for (const tool of ["sysctl", "vm_stat"]) {
        const stub = join(fakeBin, tool);
        writeFileSync(stub, "#!/bin/sh\nexit 1\n", "utf8");
        chmodSync(stub, 0o755);
      }
      const env = { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ""}` };

      const probeRes = runNodeScript(GATE_PROBE, ["--probe", "--repo", dir, "--format", "json"], {
        env,
      });
      assert.equal(probeRes.status, 0, probeRes.stdout + probeRes.stderr);
      const probe = parseJsonStdout(probeRes);
      assert.equal(probe.degraded, true);
      assert.equal(probe.mHeadroomGb, null);
      assert.equal(probe.mHeadroomUnknown, true);
      assert.ok(probe.degradedReasons.includes("vm_stat_unavailable"));

      const workersRes = runNodeScript(
        GATE_PROBE,
        ["--workers-for", "ts-build", "--repo", dir, "--min-disk-gb", "0", "--format", "json"],
        { env },
      );
      assert.equal(workersRes.status, 0, workersRes.stdout + workersRes.stderr);
      const sizing = parseJsonStdout(workersRes);
      assert.equal(sizing.admitted, true);
      assert.equal(sizing.workers, 1);
      assert.equal(sizing.forcedSerial, true);
    });
  }
});

test("C-19: parseLinuxCgroup distinguishes explicit ancestor memoryCurrent:null read failure from omitted key and guards non-root cgroup v1 headroom", async () => {
  const { parseLinuxCgroup, readLinuxCgroupTree } = await import(GATE_PROBE_URL);
  const GiB = 1024 ** 3;

  // Counterexample 1: explicit memoryCurrent: null on constrained ancestor MUST NOT fall back to leaf usage
  const explicitNullAnc = parseLinuxCgroup({
    isV2: true,
    hostNproc: 8,
    hostMemTotalBytes: 32 * GiB,
    hostMemAvailableBytes: 24 * GiB,
    memoryMax: "max",
    memoryCurrent: String(1 * GiB),
    memoryStat: "inactive_file 0\n",
    ancestorMemoryLimits: [{ memoryMax: String(4 * GiB), memoryCurrent: null }],
  });
  assert.equal(explicitNullAnc.mHeadroomGb, null);
  assert.equal(explicitNullAnc.cgroupMemoryCurrentUnavailable, true);

  // Counterexample 2: readLinuxCgroupTree with non-root constrained ancestor missing memory.current -> null headroom
  withTempDir("gp-w2-c19-anc-", (cgRoot) => {
    const parentSlice = join(cgRoot, "kubepods.slice");
    const leafPod = join(parentSlice, "pod-a");
    mkdirSync(leafPod, { recursive: true });
    writeFileSync(join(cgRoot, "cgroup.controllers"), "cpu memory\n", "utf8");
    writeFileSync(join(parentSlice, "memory.max"), `${4 * GiB}\n`, "utf8");
    // Deliberately omit parentSlice/memory.current to simulate unreadable/unavailable ancestor usage
    writeFileSync(join(leafPod, "memory.max"), "max\n", "utf8");
    writeFileSync(join(leafPod, "memory.current"), `${1 * GiB}\n`, "utf8");

    const tree = readLinuxCgroupTree(cgRoot, "0::/kubepods.slice/pod-a\n");
    const parsed = parseLinuxCgroup({
      hostNproc: 8,
      hostMemTotalBytes: 32 * GiB,
      hostMemAvailableBytes: 24 * GiB,
      procSelfCgroup: "0::/kubepods.slice/pod-a\n",
      ...tree,
    });
    assert.equal(parsed.mHeadroomGb, null);
    assert.equal(parsed.cgroupMemoryCurrentUnavailable, true);
  });

  // Positive control 1: legacy fixture omitting memoryCurrent key still falls back to leaf usage
  const omittedAnc = parseLinuxCgroup({
    isV2: true,
    hostNproc: 8,
    hostMemTotalBytes: 32 * GiB,
    hostMemAvailableBytes: 24 * GiB,
    memoryMax: String(8 * GiB),
    memoryCurrent: String(2 * GiB),
    memoryStat: "inactive_file 0\n",
    ancestorMemoryLimits: [{ memoryMax: String(6 * GiB) }],
  });
  assert.equal(omittedAnc.mHeadroomGb, 4);
  assert.equal(omittedAnc.cgroupMemoryCurrentUnavailable, false);

  // Counterexample 3: non-root cgroup v1 container without readable v1 limit MUST NOT blindly report host MemAvailable
  const v1ContainerUnknown = parseLinuxCgroup({
    hostNproc: 8,
    procMeminfo: "MemTotal:       33554432 kB\nMemAvailable:   25165824 kB\n",
    procSelfCgroup: "1:memory:/docker/abc123\n",
    isV2: false,
    cgroupControllers: null,
  });
  assert.equal(v1ContainerUnknown.cgroupVersion, "fallback");
  assert.equal(v1ContainerUnknown.mHeadroomGb, null);

  // Positive control 2: root cgroup v1 (bare host, path "/") still reports host MemAvailable
  const v1RootHost = parseLinuxCgroup({
    hostNproc: 4,
    procMeminfo: "MemTotal:        8388608 kB\nMemAvailable:    6291456 kB\n",
    procSelfCgroup: "1:memory:/\n",
    isV2: false,
    cgroupControllers: null,
  });
  assert.equal(v1RootHost.mHeadroomGb, 6);
});

test("C-26 & C-90: numeric zero memory.high preserves 0 headroom, infeasible pg-integration pool refuses with exit 75 db_pool_infeasible, and CLI documents poolMax=10 / warns without --max-connections", async () => {
  const { parseLinuxCgroup, computeWorkers } = await import(GATE_PROBE_URL);
  const GiB = 1024 ** 3;

  // 1. Numeric zero memory.high MUST mean 0 bytes headroom (not discarded as unconstrained!)
  const zeroHigh = parseLinuxCgroup({
    isV2: true,
    hostNproc: 8,
    hostMemTotalBytes: 16 * GiB,
    hostMemAvailableBytes: 12 * GiB,
    memoryMax: String(8 * GiB),
    memoryHigh: "0",
    memoryCurrent: String(1 * GiB),
    memoryStat: "inactive_file 0\n",
  });
  assert.equal(zeroHigh.mCgLimitGb, 0);
  assert.equal(zeroHigh.mHeadroomGb, 0);

  const zeroHighAnc = parseLinuxCgroup({
    isV2: true,
    hostNproc: 8,
    hostMemTotalBytes: 16 * GiB,
    hostMemAvailableBytes: 12 * GiB,
    memoryMax: "max",
    memoryCurrent: "0",
    ancestorMemoryLimits: [{ memoryMax: "max", memoryHigh: 0, memoryCurrent: "0" }],
  });
  assert.equal(zeroHighAnc.mCgLimitGb, 0);
  assert.equal(zeroHighAnc.mHeadroomGb, 0);

  // 2. Infeasible DB worker capacity MUST refuse with exit 75 db_pool_infeasible (wCap=0, workers=0)
  const healthyProbe = {
    platform: "linux",
    degraded: false,
    cEff: 8,
    mEffGb: 16,
    mHeadroomGb: 12,
    cIdle: 7,
    freeDiskGb: 50,
    psiMemSome: 0,
    psiMemFull: 0,
    psiCpuSome: 0,
    swapoutsDelta: 0,
  };
  const infeasible = computeWorkers(healthyProbe, {
    profile: "pg-integration",
    maxConnections: 10,
    poolMax: 10, // 0.7 * 10 = 7 < 10 -> floor(0.7) = 0
  });
  assert.equal(infeasible.ok, false);
  assert.equal(infeasible.admitted, false);
  assert.equal(infeasible.exitCode, 75);
  assert.equal(infeasible.wCap, 0);
  assert.equal(infeasible.workers, 0);
  assert.equal(infeasible.refusalReason, "db_pool_infeasible");

  // Positive control: feasible pg-integration config still admits accurately
  const feasible = computeWorkers(healthyProbe, {
    profile: "pg-integration",
    maxConnections: 100,
    poolMax: 25,
  });
  assert.equal(feasible.admitted, true);
  assert.equal(feasible.exitCode, 0);
  assert.equal(feasible.workers, 2);

  // CLI end-to-end infeasible DB pool -> exit 75
  const cliInfeasible = runNodeScript(GATE_PROBE, [
    "--workers-for",
    "pg-integration",
    "--max-connections",
    "10",
    "--pool-max",
    "10",
    "--min-disk-gb",
    "0",
    "--format",
    "json",
  ]);
  assert.equal(cliInfeasible.status, 75, cliInfeasible.stdout + cliInfeasible.stderr);
  assert.equal(parseJsonStdout(cliInfeasible).refusalReason, "db_pool_infeasible");

  // 2b. Non-pg-integration profile (unit) ignores --max-connections / --pool-max cleanly (no false exit 75)
  const cliUnitWithMaxConn = runNodeScript(GATE_PROBE, [
    "--workers-for",
    "unit",
    "--max-connections",
    "10",
    "--pool-max",
    "10",
    "--min-disk-gb",
    "0",
    "--format",
    "json",
  ]);
  assert.equal(cliUnitWithMaxConn.status, 0, cliUnitWithMaxConn.stdout + cliUnitWithMaxConn.stderr);
  const unitData = parseJsonStdout(cliUnitWithMaxConn);
  assert.equal(unitData.refusalReason, null);
  assert.ok(unitData.wCap >= 1);

  // 3. C-90: --help documents default 10 for --pool-max; passing --pool-max without --max-connections warns
  for (const script of [GATE_PROBE, HARNESS_GATE]) {
    const helpRes = runNodeScript(script, ["--help"]);
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /--pool-max[^\n]*10/);
  }
  const warnRes = runNodeScript(GATE_PROBE, [
    "--workers-for",
    "pg-integration",
    "--pool-max",
    "20",
    "--min-disk-gb",
    "0",
    "--format",
    "json",
  ]);
  assert.equal(warnRes.status, 0, warnRes.stdout + warnRes.stderr);
  assert.match(warnRes.stderr, /--pool-max.*--max-connections/i);
  const warnData = parseJsonStdout(warnRes);
  assert.ok(
    Array.isArray(warnData.warnings) &&
      warnData.warnings.includes("pool_max_ignored_without_max_connections"),
  );
});

test("C-74 (gate-probe): checkGitHooksIntegrity resolves relative hooksPath against git toplevel, expands ~/, and rejects /dev/null or empty", async () => {
  const { checkGitHooksIntegrity } = await import(GATE_PROBE_URL);

  withTempDir("gp-w2-c74-hooks-", (dir) => {
    const repo = join(dir, "repo");
    const subDir = join(repo, "packages", "web");
    const fakeHome = join(dir, "home");
    mkdirSync(subDir, { recursive: true });
    mkdirSync(join(repo, ".githooks"), { recursive: true });
    mkdirSync(join(fakeHome, ".custom-hooks"), { recursive: true });

    initGitRepo(repo);
    writeFileSync(join(repo, "README.md"), "# demo\n", "utf8");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "init");

    // 1. Positive control: relative core.hooksPath=".githooks" checked from nested subDir MUST resolve against repo toplevel
    git(repo, "config", "core.hooksPath", ".githooks");
    const subCheck = checkGitHooksIntegrity(subDir);
    assert.equal(subCheck.ok, true, `Expected ok from nested subdir, got: ${JSON.stringify(subCheck)}`);

    // 2. Positive control: tilde path "~/.custom-hooks" expands via git config --type=path
    git(repo, "config", "core.hooksPath", "~/.custom-hooks");
    const prevHome = process.env.HOME;
    process.env.HOME = fakeHome;
    try {
      const tildeCheck = checkGitHooksIntegrity(repo);
      assert.equal(tildeCheck.ok, true, `Expected ~/ expansion to succeed, got: ${JSON.stringify(tildeCheck)}`);
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
    }

    // 3. Counterexamples: empty string, /dev/null, and nul MUST fail closed
    for (const badPath of ["", "/dev/null", "nul"]) {
      git(repo, "config", "core.hooksPath", badPath);
      const badCheck = checkGitHooksIntegrity(repo);
      assert.equal(badCheck.ok, false, `Expected core.hooksPath=${JSON.stringify(badPath)} to fail`);
    }
  });
});

// ============================================================================
// C-17 (P1): runWrappedCommand leaked-descendant stdio hang & verified teardown
// ============================================================================

test("C-17: runWrappedCommand sweeps leaked descendants holding inherited stdout/stderr without hanging until timeout, preserves exit code, and checks taskkill 0|128", async () => {
  const { killProcessTree } = await import(HARNESS_GATE_URL);

  // 1. Windows killProcessTree checks status 0 and 128 as verified, rejects non-zero error status
  const ok0 = killProcessTree({
    pid: 1001,
    platform: "win32",
    useProcessGroup: false,
    spawnSyncFn: () => ({ status: 0, error: null }),
  });
  assert.equal(ok0.ok, true);
  assert.equal(ok0.verified, true);

  const ok128 = killProcessTree({
    pid: 1002,
    platform: "win32",
    useProcessGroup: false,
    spawnSyncFn: () => ({ status: 128, error: null }),
  });
  assert.equal(ok128.ok, true);
  assert.equal(ok128.verified, true);

  const failDenied = killProcessTree({
    pid: 1003,
    platform: "win32",
    useProcessGroup: false,
    spawnSyncFn: () => ({ status: 1, error: null }),
  });
  assert.equal(failDenied.ok, false);
  assert.equal(failDenied.verified, false);

  const failErr = killProcessTree({
    pid: 1004,
    platform: "win32",
    useProcessGroup: false,
    spawnSyncFn: () => ({ status: null, error: new Error("ENOENT") }),
  });
  assert.equal(failErr.ok, false);
  assert.equal(failErr.verified, false);

  if (process.platform === "win32") return;

  // 2. POSIX counterexample: leaked grandchild INHERITING stdout/stderr (previously hung until --timeout-sec -> exit 124!)
  await withTempDirAsync("hg-w2-c17-stdio-", async (dir) => {
    const gcPidFile = join(dir, "gc.pid");
    const gcScript = join(dir, "stdio-holder.mjs");
    const parentScript = join(dir, "parent-exit.mjs");

    writeFileSync(
      gcScript,
      `import { writeFileSync } from "node:fs";
process.on("SIGTERM", () => {}); // stubborn descendant ignoring SIGTERM while holding stdout/stderr open
writeFileSync(process.argv[2], String(process.pid), "utf8");
setTimeout(() => {}, 30_000);
`,
      "utf8",
    );
    writeFileSync(
      parentScript,
      `import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
const gc = spawn(process.execPath, [process.argv[2], process.argv[3]], { stdio: "inherit" });
const deadline = Date.now() + 4000;
while (!existsSync(process.argv[3]) && Date.now() < deadline) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
}
console.log("# tests 1");
console.log("# pass 1");
console.log("# fail 0");
process.exit(Number(process.argv[4] || "0"));
`,
      "utf8",
    );

    // 2a. Primary child exits 0 while grandchild holds stdout open -> must complete well before 5s timeout with exit 0!
    const t0 = Date.now();
    const passRes = runNodeScript(
      HARNESS_GATE,
      [
        "--repo",
        dir,
        "--log-dir",
        join(dir, "logs"),
        "--timeout-sec",
        "5",
        "--drain-ms",
        "150",
        "--parser",
        "node",
        "--cmd",
        `"${process.execPath}" "${parentScript}" "${gcScript}" "${gcPidFile}" 0`,
        "--format",
        "json",
      ],
      { timeout: 10_000 },
    );
    const elapsedMs = Date.now() - t0;
    assert.equal(passRes.status, 0, `Expected exit 0 (not 124 timeout), elapsed=${elapsedMs}ms: ${passRes.stdout} ${passRes.stderr}`);
    assert.ok(elapsedMs < 3500, `Expected prompt sweep without waiting for 5s timeout, took ${elapsedMs}ms`);
    const passData = parseJsonStdout(passRes);
    assert.equal(passData.commandExitCode, 0);
    assert.equal(passData.timedOut, false);
    assert.equal(passData.executedTests, 1);
    assert.equal(passData.leakedDescendantsSwept, true);
    assert.equal(passData.teardownVerified, true);
    const gcPid = Number(readFileSync(gcPidFile, "utf8").trim());
    let alive = true;
    try {
      process.kill(gcPid, 0);
    } catch (err) {
      if (err && err.code === "ESRCH") alive = false;
    }
    assert.equal(alive, false, `Leaked stdio-holding grandchild ${gcPid} must be dead`);

    // 2b. Primary child exits 1 while grandchild holds stdout open -> must preserve exit 1 (not 124)
    rmSync(gcPidFile, { force: true });
    const failRes = runNodeScript(
      HARNESS_GATE,
      [
        "--repo",
        dir,
        "--log-dir",
        join(dir, "logs"),
        "--timeout-sec",
        "5",
        "--drain-ms",
        "150",
        "--parser",
        "node",
        "--cmd",
        `"${process.execPath}" "${parentScript}" "${gcScript}" "${gcPidFile}" 1`,
        "--format",
        "json",
      ],
      { timeout: 10_000 },
    );
    assert.equal(failRes.status, 1, failRes.stdout + failRes.stderr);
    const failData = parseJsonStdout(failRes);
    assert.equal(failData.commandExitCode, 1);
    assert.equal(failData.timedOut, false);
    assert.equal(failData.leakedDescendantsSwept, true);
    assert.equal(failData.teardownVerified, true);
  });
});

// ============================================================================
// C-28 (P1): parseGoTests JSON hijack in auto mode
// ============================================================================

test("C-28: parseGoTests ignores non-Go JSON lines with Action field so auto mode does not hijack pytest/playwright", async () => {
  const { parseGoTests, parseExecutedTests } = await import(HARNESS_GATE_URL);

  // Counterexample 1: AWS IAM / app JSON log with Action before pytest summary
  const awsLogAndPytest = [
    JSON.stringify({ Action: "sts:AssumeRole", Resource: "*" }),
    "===== 4 passed in 0.12s =====",
  ].join("\n");
  assert.equal(parseGoTests(awsLogAndPytest), null);
  assert.deepEqual(parseExecutedTests(awsLogAndPytest, "auto"), {
    parser: "pytest",
    executedTests: 4,
    xfailedCount: 0,
  });

  // Counterexample 2: JSON object with a Go action word ("pass") but missing Package/Time/Test
  const appPassAndPytest = [
    JSON.stringify({ Action: "pass", user: "alice" }),
    "2 passed in 0.05s",
  ].join("\n");
  assert.equal(parseGoTests(appPassAndPytest), null);
  assert.deepEqual(parseExecutedTests(appPassAndPytest, "auto"), {
    parser: "pytest",
    executedTests: 2,
    xfailedCount: 0,
  });

  // Positive control: genuine go test -json with valid Action and Package/Test/Time
  const realGoJson = [
    JSON.stringify({ Time: "2026-12-08T00:00:00Z", Action: "run", Package: "example/a", Test: "TestOne" }),
    JSON.stringify({ Time: "2026-12-08T00:00:01Z", Action: "pass", Package: "example/a", Test: "TestOne" }),
    JSON.stringify({ Time: "2026-12-08T00:00:01Z", Action: "pass", Package: "example/a" }),
  ].join("\n");
  assert.deepEqual(parseExecutedTests(realGoJson, "auto"), {
    parser: "go",
    executedTests: 1,
  });
});

// ============================================================================
// C-29 (P1): parseCoverageFile Cobertura root-only & single-quotes + LCOV guards
// ============================================================================

test("C-29: parseCoverageFile restricts Cobertura rates to root <coverage>, supports single quotes, and rejects LCOV missing LF or LH > LF", async () => {
  const { parseCoverageFile } = await import(HARNESS_GATE_URL);

  withTempDir("hg-w2-c29-", (dir) => {
    // 1. Cobertura counterexample: root <coverage> lacks branch-rate, child <class> has branch-rate="1.0" -> MUST throw!
    const cobNested = join(dir, "nested.xml");
    writeFileSync(
      cobNested,
      `<?xml version="1.0"?>
<coverage line-rate="0.90">
  <packages><package name="pkg"><classes><class name="A" branch-rate="1.0" line-rate="1.0"/></classes></package></packages>
</coverage>
`,
      "utf8",
    );
    assert.throws(() => parseCoverageFile(cobNested, { metric: "branch" }), /branch-rate/i);

    // 2. Cobertura positive control: single-quoted attributes on root <coverage>
    const cobSingle = join(dir, "single.xml");
    writeFileSync(
      cobSingle,
      `<coverage line-rate='0.875' branch-rate='0.625'><packages/></coverage>\n`,
      "utf8",
    );
    assert.equal(parseCoverageFile(cobSingle, { metric: "line" }).currentPct, 87.5);
    assert.equal(parseCoverageFile(cobSingle, { metric: "branch" }).currentPct, 62.5);

    // 3. LCOV counterexample: LH without explicit LF MUST be rejected (prevents coverage inflation!)
    const lcovNoLf = join(dir, "no-lf.info");
    writeFileSync(
      lcovNoLf,
      `SF:src/a.js\nLF:10\nLH:5\nend_of_record\nSF:src/b.js\nLH:5\nend_of_record\n`,
      "utf8",
    );
    assert.throws(() => parseCoverageFile(lcovNoLf, { metric: "line" }), /LF/i);

    // 4. LCOV counterexample: LH > LF (>100%) MUST be rejected as invalid coverage data
    const lcovOver100 = join(dir, "over100.info");
    writeFileSync(lcovOver100, `SF:src/a.js\nLF:10\nLH:12\nend_of_record\n`, "utf8");
    assert.throws(() => parseCoverageFile(lcovOver100, { metric: "line" }), /LH.*LF|invalid/i);

    // 5. LCOV positive control: valid LF/LH record passes cleanly
    const lcovOk = join(dir, "ok.info");
    writeFileSync(lcovOk, `SF:src/a.js\nLF:20\nLH:17\nend_of_record\n`, "utf8");
    assert.equal(parseCoverageFile(lcovOk, { metric: "line" }).currentPct, 85);
  });
});

// ============================================================================
// C-30 (P1) & shared buildNormalizedCoveragePolicy: --no-resume flag
// ============================================================================

test("C-30: --no-resume disables stamp and Stage-2 state reuse (overriding --resume) and buildNormalizedCoveragePolicy normalizes coverage options", async () => {
  const { buildNormalizedCoveragePolicy } = await import(HARNESS_GATE_URL);
  assert.equal(typeof buildNormalizedCoveragePolicy, "function");

  assert.equal(buildNormalizedCoveragePolicy({}), null);
  assert.deepEqual(buildNormalizedCoveragePolicy({ "baseline-coverage": "85" }), {
    baselineCoverage: 85,
    coverageMetric: "line",
    maxDropPp: 0.5,
    freshbrew: false,
  });
  assert.deepEqual(buildNormalizedCoveragePolicy({ "baseline-coverage": "85", freshbrew: true }), {
    baselineCoverage: 85,
    coverageMetric: "line",
    maxDropPp: 2.5,
    freshbrew: true,
  });
  assert.deepEqual(
    buildNormalizedCoveragePolicy({
      "baseline-coverage": "80.5",
      "coverage-metric": "branch",
      "max-drop-pp": "1.25",
    }),
    {
      baselineCoverage: 80.5,
      coverageMetric: "branch",
      maxDropPp: 1.25,
      freshbrew: false,
    },
  );

  // --help documents --no-resume
  const helpRes = runNodeScript(HARNESS_GATE, ["--help"]);
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /--no-resume/);

  withTempDir("hg-w2-c30-", (dir) => {
    initGitRepo(dir);
    const okTest = join(dir, "ok.test.mjs");
    writeFileSync(okTest, `import test from "node:test";\ntest("ok", () => {});\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const externalDir = mkdtempSync(join(tmpdir(), "hg-w2-c30-ext-"));
    try {
      const stampDir = join(externalDir, "stamps");
      const stateFile = join(externalDir, "state.json");
      const logDir = join(externalDir, "logs");
      const cmd = `"${process.execPath}" --test "${okTest}"`;

      // Mint pass stamp & Stage 2 state
      const execRes = runNodeScript(HARNESS_GATE, [
        "--repo",
        dir,
        "--log-dir",
        logDir,
        "--stamp-dir",
        stampDir,
        "--state-file",
        stateFile,
        "--step-id",
        "unit",
        "--cmd",
        cmd,
        "--format",
        "json",
      ]);
      assert.equal(execRes.status, 0, execRes.stdout + execRes.stderr);

      // Positive control: --plan --resume hits both stamp and Stage 2 state
      const resumePlan = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--resume",
          "--repo",
          dir,
          "--stamp-dir",
          stampDir,
          "--state-file",
          stateFile,
          "--step-id",
          "unit",
          "--cmd",
          cmd,
          "--format",
          "json",
        ]),
      );
      assert.equal(resumePlan.resumeHit, true);
      assert.equal(resumePlan.stepReuse.reusable, true);

      // Counterexample: --no-resume overrides --resume and skips stamp/state reuse
      const noResumePlanRes = runNodeScript(HARNESS_GATE, [
        "--plan",
        "--resume",
        "--no-resume",
        "--repo",
        dir,
        "--stamp-dir",
        stampDir,
        "--state-file",
        stateFile,
        "--step-id",
        "unit",
        "--cmd",
        cmd,
        "--format",
        "json",
      ]);
      assert.equal(noResumePlanRes.status, 0, noResumePlanRes.stdout + noResumePlanRes.stderr);
      const noResumePlan = parseJsonStdout(noResumePlanRes);
      assert.equal(noResumePlan.resumeDisabled, true);
      assert.equal(noResumePlan.resumeHit, false);
      assert.equal(noResumePlan.resumeReason, "resume_disabled");
      assert.equal(noResumePlan.stage1Plan.hasFailedTests, false);
      assert.equal(noResumePlan.stepReuse.reusable, false);
      assert.equal(noResumePlan.stepReuse.reason, "resume_disabled");

      // --resume-plan --no-resume refuses to reuse cached state AND suppresses cached Stage 1 failedTests
      const seededState = JSON.parse(readFileSync(stateFile, "utf8"));
      seededState.failedTests = [{ id: "ok.test.mjs::stale_fail", file: "ok.test.mjs", runner: "node" }];
      writeFileSync(stateFile, JSON.stringify(seededState, null, 2), "utf8");

      const noResumeStepRes = runNodeScript(HARNESS_GATE, [
        "--resume-plan",
        "--no-resume",
        "--repo",
        dir,
        "--state-file",
        stateFile,
        "--step-id",
        "unit",
        "--cmd",
        cmd,
        "--format",
        "json",
      ]);
      assert.equal(noResumeStepRes.status, 0, noResumeStepRes.stdout + noResumeStepRes.stderr);
      const noResumeStep = parseJsonStdout(noResumeStepRes);
      assert.equal(noResumeStep.resumeDisabled, true);
      assert.equal(noResumeStep.stage1Plan.hasFailedTests, false);
      assert.equal(noResumeStep.stage1Plan.totalFailedTests, 0);
      assert.equal(noResumeStep.stepReuse.reusable, false);
      assert.equal(noResumeStep.stepReuse.reason, "resume_disabled");

      // Case-insensitive --coverage-metric LINE accepted identically by harness-gate.mjs
      assert.deepEqual(buildNormalizedCoveragePolicy({ "baseline-coverage": "80", "coverage-metric": "LINE" }), {
        baselineCoverage: 80,
        coverageMetric: "line",
        maxDropPp: 0.5,
        freshbrew: false,
      });
    } finally {
      rmSync(externalDir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// C-36 (P1): cargo-nextest exit 5 (RERUN_TESTS_OUTSTANDING)
// ============================================================================

test("C-36: cargo-nextest exit 5 preserves exit 5 (RERUN_TESTS_OUTSTANDING), sets action=continue_outstanding, and does not mint pass stamp", () => {
  withTempDir("hg-w2-c36-", (dir) => {
    initGitRepo(dir);
    const runner = join(dir, "fake-nextest.mjs");
    writeFileSync(
      runner,
      `const code = Number(process.env.EXIT_CODE || "0");
console.log("     Summary [ 0.120s] 2 tests run: 2 passed, 0 skipped");
process.exit(code);
`,
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const externalDir = mkdtempSync(join(tmpdir(), "hg-w2-c36-ext-"));
    try {
      const stampDir = join(externalDir, "stamps");
      const logDir = join(externalDir, "logs");
      const cmd = `"${process.execPath}" "${runner}"`;

      // Positive control: nextest exit 0 mints pass stamp
      const passRes = runNodeScript(
        HARNESS_GATE,
        [
          "--repo",
          dir,
          "--log-dir",
          logDir,
          "--stamp-dir",
          stampDir,
          "--runner",
          "nextest",
          "--parser",
          "nextest",
          "--cmd",
          cmd,
          "--format",
          "json",
        ],
        { env: { ...process.env, EXIT_CODE: "0" } },
      );
      assert.equal(passRes.status, 0, passRes.stdout + passRes.stderr);
      const passData = parseJsonStdout(passRes);
      assert.ok(passData.stampWritten && existsSync(passData.stampWritten));
      const stampPath = passData.stampWritten;

      // Counterexample: nextest exit 5 -> MUST exit 5 with continue_outstanding and supersede prior stamp!
      const outRes = runNodeScript(
        HARNESS_GATE,
        [
          "--repo",
          dir,
          "--log-dir",
          logDir,
          "--stamp-dir",
          stampDir,
          "--runner",
          "nextest",
          "--parser",
          "nextest",
          "--cmd",
          cmd,
          "--format",
          "json",
        ],
        { env: { ...process.env, EXIT_CODE: "5" } },
      );
      assert.equal(outRes.status, 5, outRes.stdout + outRes.stderr);
      const outData = parseJsonStdout(outRes);
      assert.equal(outData.ok, false);
      assert.equal(outData.exitCode, 5);
      assert.equal(outData.reason, "nextest_rerun_tests_outstanding_exit_5");
      assert.equal(outData.action, "continue_outstanding");
      assert.equal(outData.stampWritten, null);
      assert.equal(outData.stampSuperseded, stampPath);
      assert.equal(JSON.parse(readFileSync(stampPath, "utf8")).outcome, "fail");
    } finally {
      rmSync(externalDir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// C-49 (P1): --require-test-id and --require-test-pattern
// ============================================================================

test("C-49: --require-test-id and --require-test-pattern verify passing test IDs in JUnit & structured output and fail closed otherwise", () => {
  const helpRes = runNodeScript(HARNESS_GATE, ["--help"]);
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /--require-test-id/);
  assert.match(helpRes.stdout, /--require-test-pattern/);

  withTempDir("hg-w2-c49-", (dir) => {
    const junitOut = join(dir, "junit.xml");
    const logDir = join(dir, "logs");
    const runner = join(dir, "emit-junit.mjs");
    writeFileSync(
      runner,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(junitOut)}, \`<?xml version="1.0"?>
<testsuites><testsuite name="auth">
  <testcase classname="auth" name="enforces_tenant_scope" time="0.1" />
  <testcase classname="auth" name="skipped_guard" time="0.0"><skipped /></testcase>
</testsuite></testsuites>\`, "utf8");
console.log("# tests 2\\n# pass 1\\n# skipped 1\\n# fail 0");
`,
      "utf8",
    );

    // 1. Positive control: required test ID passed in JUnit -> exit 0
    const passIdRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      logDir,
      "--junit-file",
      junitOut,
      "--require-test-id",
      "auth::enforces_tenant_scope",
      "--cmd",
      `"${process.execPath}" "${runner}"`,
      "--format",
      "json",
    ]);
    assert.equal(passIdRes.status, 0, passIdRes.stdout + passIdRes.stderr);
    const passIdData = parseJsonStdout(passIdRes);
    assert.equal(passIdData.ok, true);
    assert.equal(passIdData.requiredTests.ok, true);

    // 2. Counterexample: required test ID was SKIPPED -> exit 1, required_test_not_passed
    const skippedIdRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      logDir,
      "--junit-file",
      junitOut,
      "--require-test-id",
      "auth::skipped_guard",
      "--cmd",
      `"${process.execPath}" "${runner}"`,
      "--format",
      "json",
    ]);
    assert.equal(skippedIdRes.status, 1, skippedIdRes.stdout + skippedIdRes.stderr);
    const skippedIdData = parseJsonStdout(skippedIdRes);
    assert.equal(skippedIdData.ok, false);
    assert.equal(skippedIdData.reason, "required_test_not_passed");

    // 3. Counterexample: required test pattern does not match any passing test -> exit 1, required_test_not_passed
    const missPatRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      logDir,
      "--junit-file",
      junitOut,
      "--require-test-pattern",
      "^billing::",
      "--cmd",
      `"${process.execPath}" "${runner}"`,
      "--format",
      "json",
    ]);
    assert.equal(missPatRes.status, 1, missPatRes.stdout + missPatRes.stderr);
    assert.equal(parseJsonStdout(missPatRes).reason, "required_test_not_passed");

    // 4. Positive control: --require-test-pattern matches go test -json passing test without JUnit file
    const goPassScript = join(dir, "go-pass.mjs");
    writeFileSync(
      goPassScript,
      `console.log(JSON.stringify({ Time: "2026-12-08T00:00:00Z", Action: "pass", Package: "pkg/auth", Test: "TestTenantScope" }));
console.log(JSON.stringify({ Time: "2026-12-08T00:00:00Z", Action: "pass", Package: "pkg/auth" }));
`,
      "utf8",
    );
    const goPatRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      logDir,
      "--require-test-pattern",
      "^pkg/auth::TestTenant",
      "--cmd",
      `"${process.execPath}" "${goPassScript}"`,
      "--format",
      "json",
    ]);
    assert.equal(goPatRes.status, 0, goPatRes.stdout + goPatRes.stderr);
    assert.equal(parseJsonStdout(goPatRes).requiredTests.ok, true);

    // 5. Usage error: invalid regex in --require-test-pattern -> exit 2
    const badRegexRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      logDir,
      "--require-test-pattern",
      "[invalid",
      "--cmd",
      `"${process.execPath}" "${runner}"`,
      "--format",
      "json",
    ]);
    assert.equal(badRegexRes.status, 2);
  });
});

// ============================================================================
// C-74 (P2): Secondary harness-gate.mjs edge cases
// ============================================================================

test("C-74: parseSwiftTests returns 0 on skipped summary and subtracts skipped test lines without false positives", async () => {
  const { parseSwiftTests } = await import(HARNESS_GATE_URL);

  // Counterexample 1: summary reports skipped -> 0
  assert.deepEqual(
    parseSwiftTests("✔ Test run with 3 tests skipped after 0.001 seconds.\n"),
    { parser: "swift", executedTests: 0 },
  );
  assert.deepEqual(
    parseSwiftTests("◇ Test run with 4 tests in 1 suite skipped after 0.002 seconds.\n"),
    { parser: "swift", executedTests: 0 },
  );

  // Counterexample 2: summary reports 3 tests passed, but 2 individual lines say `✘ Test ... skipped` -> 1
  const partialSkipped = [
    "◇ Test run started.",
    '✔ Test "adds()" passed after 0.001 seconds.',
    '✘ Test "slowA()" skipped: disabled on CI',
    '✘ Test "slowB()" skipped',
    "✔ Test run with 3 tests in 1 suite passed after 0.002 seconds.",
  ].join("\n");
  assert.deepEqual(parseSwiftTests(partialSkipped), { parser: "swift", executedTests: 1 });

  // Positive control: passed/failed test whose name contains "skipped" MUST NOT be subtracted
  const nameContainsSkipped = [
    '✔ Test "handles skipped records" passed after 0.001 seconds.',
    '✘ Test "rejects skipped payload" failed after 0.002 seconds.',
    "✘ Test run with 2 tests in 1 suite failed after 0.003 seconds.",
  ].join("\n");
  assert.deepEqual(parseSwiftTests(nameContainsSkipped), { parser: "swift", executedTests: 2 });
});

test("C-74: parsePlaywrightTests matches flaky-only timed epilogues without banner and handles trailing teardown logs after JSON", async () => {
  const { parsePlaywrightTests } = await import(HARNESS_GATE_URL);

  // Counterexample 1: flaky-only timed epilogue without "Running N tests using M workers" banner
  const flakyOnly = "  1 flaky (4.2s)\n";
  const parsedFlaky = parsePlaywrightTests(flakyOnly);
  assert.ok(parsedFlaky, "Flaky-only timed epilogue must be recognized");
  assert.equal(parsedFlaky.parser, "playwright");
  assert.equal(parsedFlaky.executedTests, 1);
  assert.equal(parsedFlaky.flaky, 1);
  assert.equal(parsedFlaky.retried, true);

  // Counterexample 2: Playwright JSON reporter followed by trailing globalTeardown logs
  const jsonWithTeardown = `[dotenv] loaded\n${JSON.stringify(
    {
      config: { rootDir: "/app" },
      suites: [
        {
          title: "auth.spec.ts",
          file: "e2e/auth.spec.ts",
          specs: [{ title: "logs in", tests: [{ status: "expected" }] }],
        },
      ],
      stats: { expected: 3, unexpected: 0, flaky: 0, skipped: 1 },
    },
    null,
    2,
  )}\n[teardown] closed browser pool\n[teardown] done { ok: true }\n`;
  const parsedJson = parsePlaywrightTests(jsonWithTeardown);
  assert.ok(parsedJson, "Playwright JSON with trailing teardown logs must parse");
  assert.equal(parsedJson.parser, "playwright");
  assert.equal(parsedJson.executedTests, 3);
  assert.equal(parsedJson.retried, false);
  assert.ok(
    Array.isArray(parsedJson.passingTestIds) &&
      parsedJson.passingTestIds.includes("e2e/auth.spec.ts::logs in"),
  );
});

test("C-74: untracked --junit-file and --coverage-file inside repo do not trigger in_flight_tree_drift on pass stamp minting", () => {
  withTempDir("hg-w2-c74-drift-", (dir) => {
    initGitRepo(dir);
    const junitOut = join(dir, "reports", "junit.xml");
    const covOut = join(dir, "reports", "coverage-summary.json");
    const runner = join(dir, "run-reports.mjs");
    writeFileSync(
      runner,
      `import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
mkdirSync(dirname(${JSON.stringify(junitOut)}), { recursive: true });
writeFileSync(${JSON.stringify(junitOut)}, '<testsuites><testsuite name="s"><testcase classname="s" name="ok" time="0.1"/></testsuite></testsuites>', "utf8");
writeFileSync(${JSON.stringify(covOut)}, JSON.stringify({ total: { lines: { pct: 92.0 } } }), "utf8");
if (process.env.MUTATE_SRC === "1") {
  writeFileSync(${JSON.stringify(join(dir, "unrelated-dirty.txt"))}, "drift\\n", "utf8");
}
console.log("# tests 1\\n# pass 1\\n# fail 0");
`,
      "utf8",
    );
    git(dir, "add", "run-reports.mjs");
    git(dir, "commit", "-m", "init");

    const externalDir = mkdtempSync(join(tmpdir(), "hg-w2-c74-ext-"));
    try {
      const stampDir = join(externalDir, "stamps");
      const logDir = join(externalDir, "logs");

      // Positive control: writing untracked --junit-file & --coverage-file MUST NOT cause in_flight_tree_drift!
      const okRes = runNodeScript(HARNESS_GATE, [
        "--repo",
        dir,
        "--log-dir",
        logDir,
        "--stamp-dir",
        stampDir,
        "--junit-file",
        junitOut,
        "--baseline-coverage",
        "90.0",
        "--coverage-file",
        covOut,
        "--cmd",
        `"${process.execPath}" "${runner}"`,
        "--format",
        "json",
      ]);
      assert.equal(okRes.status, 0, okRes.stdout + okRes.stderr);
      const okData = parseJsonStdout(okRes);
      assert.equal(okData.ok, true);
      assert.equal(okData.stampSkippedReason, null);
      assert.ok(okData.stampWritten && existsSync(okData.stampWritten));

      // Counterexample: mutating an unrelated file in-flight MUST STILL trigger in_flight_tree_drift!
      const driftRes = runNodeScript(
        HARNESS_GATE,
        [
          "--repo",
          dir,
          "--log-dir",
          logDir,
          "--stamp-dir",
          stampDir,
          "--junit-file",
          junitOut,
          "--baseline-coverage",
          "90.0",
          "--coverage-file",
          covOut,
          "--cmd",
          `"${process.execPath}" "${runner}"`,
          "--format",
          "json",
        ],
        { env: { ...process.env, MUTATE_SRC: "1" } },
      );
      assert.equal(driftRes.status, 0, driftRes.stdout + driftRes.stderr);
      const driftData = parseJsonStdout(driftRes);
      assert.equal(driftData.stampWritten, null);
      assert.equal(driftData.stampSkippedReason, "in_flight_tree_drift");
    } finally {
      rmSync(externalDir, { recursive: true, force: true });
    }
  });
});

test("C-74: resolveDefaultTmpNamespaceDir rejects pre-planted symlinks / non-directories on POSIX", async () => {
  if (process.platform === "win32") return;
  const { resolveDefaultTmpNamespaceDir } = await import(HARNESS_GATE_URL);

  withTempDir("hg-w2-c74-tmp-", (dir) => {
    const fakeTmp = join(dir, "tmp");
    const attackerTarget = join(dir, "attacker-target");
    mkdirSync(fakeTmp, { recursive: true });
    mkdirSync(attackerTarget, { recursive: true });
    const uid = typeof process.getuid === "function" ? String(process.getuid()) : "user";
    const nsPath = join(fakeTmp, `harness-gate-${uid}`);
    symlinkSync(attackerTarget, nsPath);

    // Counterexample 1: direct call MUST fail closed on symlinked namespace dir
    assert.throws(
      () => resolveDefaultTmpNamespaceDir({ baseTmp: fakeTmp }),
      /Unsafe tmp namespace/i,
    );

    // Counterexample 2: CLI with --heavy-slot against symlinked TMPDIR namespace MUST fail closed (non-zero) and never write into attackerTarget
    const slotRes = runNodeScript(
      HARNESS_GATE,
      [
        "--repo",
        dir,
        "--log-dir",
        join(dir, "logs"),
        "--heavy-slot",
        "--slot-name",
        "symtest",
        "--min-disk-gb",
        "0",
        "--parser",
        "none",
        "--min-tests",
        "0",
        "--cmd",
        `"${process.execPath}" -e "process.exit(0)"`,
        "--format",
        "json",
      ],
      { env: { ...process.env, TMPDIR: fakeTmp, TEMP: fakeTmp, TMP: fakeTmp } },
    );
    assert.notEqual(slotRes.status, 0, "Heavy-slot MUST fail closed on symlinked tmp namespace");
    assert.equal(existsSync(join(attackerTarget, "harness-gate-slot-symtest.lock")), false);

    // Positive control: real owned directory (even initially 0o755) is tightened to 0o700 and accepted
    rmSync(nsPath, { force: true });
    mkdirSync(nsPath, { mode: 0o755 });
    chmodSync(nsPath, 0o755);
    const resolved = resolveDefaultTmpNamespaceDir({ baseTmp: fakeTmp });
    assert.equal(resolved, nsPath);
  });
});
