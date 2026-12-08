import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const HARNESS_GATE = resolve(REPO_ROOT, "skills/harness-gating/scripts/harness-gate.mjs");
const GATE_PROBE = resolve(REPO_ROOT, "skills/harness-gating/scripts/gate-probe.mjs");
const GATE_RESUME = resolve(REPO_ROOT, "skills/harness-gating/scripts/gate-resume.mjs");
const HARNESS_GATE_URL = pathToFileURL(HARNESS_GATE).href;
const GATE_PROBE_URL = pathToFileURL(GATE_PROBE).href;
const GATE_RESUME_URL = pathToFileURL(GATE_RESUME).href;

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
// Section B: gate-probe.mjs remediations
// ============================================================================

test("B1: gate-probe exports drain-safe flushAndExit that delivers >256 KiB payloads across a pipe without truncation", async () => {
  const mod = await import(GATE_PROBE_URL);
  assert.equal(typeof mod.flushAndExit, "function", "flushAndExit must be exported from gate-probe.mjs");

  const payloadSize = 300_000;
  const driver = `
    import { flushAndExit } from ${JSON.stringify(GATE_PROBE_URL)};
    const big = JSON.stringify({ marker: "END", blob: "x".repeat(${payloadSize}) }) + "\\n";
    flushAndExit(big, 0);
  `;
  const result = await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", driver], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks = [];
    const errChunks = [];
    child.stderr.on("data", (c) => errChunks.push(c));
    // Delay reading stdout briefly to force pipe backpressure on >64 KiB payloads
    setTimeout(() => {
      child.stdout.on("data", (c) => chunks.push(c));
    }, 50);
    child.on("error", rejectPromise);
    child.on("close", (code) => {
      resolvePromise({
        code,
        stdout: Buffer.concat(chunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });
  });
  assert.equal(result.code, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.marker, "END");
  assert.equal(parsed.blob.length, payloadSize);
});

test("B2: gate-probe exports NARROWING_ENV_VARS and detectActiveNarrowingEnvVars", async () => {
  const mod = await import(GATE_PROBE_URL);
  assert.ok(Array.isArray(mod.NARROWING_ENV_VARS), "NARROWING_ENV_VARS must be exported");
  assert.equal(typeof mod.detectActiveNarrowingEnvVars, "function");
  assert.ok(mod.NARROWING_ENV_VARS.includes("PYTEST_ADDOPTS"));
  assert.ok(mod.NARROWING_ENV_VARS.includes("PLAYWRIGHT_GREP"));

  assert.deepEqual(mod.detectActiveNarrowingEnvVars({}), []);
  assert.deepEqual(
    mod.detectActiveNarrowingEnvVars({
      PLAYWRIGHT_GREP: "  ",
      PYTEST_ADDOPTS: "-k fast",
      JEST_TEST_NAME_PATTERN: "auth",
      OTHER_VAR: "ignored",
    }),
    ["JEST_TEST_NAME_PATTERN", "PYTEST_ADDOPTS"],
  );
});

test("B3: inspectGitCleanTree uses -uall and core.quotepath=false so untracked files inside unignored .scratch are excluded properly", async () => {
  const { inspectGitCleanTree } = await import(GATE_PROBE_URL);
  withTempDir("gp-clean-uall-", (dir) => {
    initGitRepo(dir);
    writeFileSync(join(dir, "README.md"), "# demo\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    // Unignored .scratch directory containing ONLY an excluded state file
    const scratchDir = join(dir, ".scratch");
    mkdirSync(scratchDir, { recursive: true });
    const stateFile = join(scratchDir, "gate-state.json");
    writeFileSync(stateFile, "{}\n", "utf8");

    const cleanRes = inspectGitCleanTree(dir, [stateFile]);
    assert.equal(
      cleanRes.ok,
      true,
      `Expected clean tree when only excluded .scratch/gate-state.json exists, got dirtyPaths=${JSON.stringify(cleanRes.dirtyPaths)}`,
    );
    assert.deepEqual(cleanRes.dirtyPaths, []);

    // Adding a non-excluded file inside the same unignored .scratch MUST still report dirty
    writeFileSync(join(scratchDir, "unrelated.txt"), "dirty\n", "utf8");
    const dirtyRes = inspectGitCleanTree(dir, [stateFile]);
    assert.equal(dirtyRes.ok, false);
    assert.deepEqual(dirtyRes.dirtyPaths, [".scratch/unrelated.txt"]);
  });
});

test("B4: parseLinuxCgroup / readLinuxCgroupTree min across ancestor levels, host load1 scaling, null headroom safe fallback, unit W_cap monotonicity, degraded flag, and comment scrub", async () => {
  const mod = await import(GATE_PROBE_URL);
  const { parseLinuxCgroup, readLinuxCgroupTree, computeWorkers, WORKLOAD_PROFILES } = mod;
  const GiB = 1024 ** 3;

  // 1. Ancestor level memory.current & memory.stat read by readLinuxCgroupTree and min'd in parseLinuxCgroup
  withTempDir("gp-cg-anc-", (cgRoot) => {
    const parentSlice = join(cgRoot, "kubepods.slice");
    const leafPod = join(parentSlice, "pod-a");
    mkdirSync(leafPod, { recursive: true });
    writeFileSync(join(cgRoot, "cgroup.controllers"), "cpu memory\n", "utf8");
    // Parent slice has 8 GiB limit, 7 GiB used (sibling pods use 6 GiB!), 0.5 GiB inactive_file -> 1.5 GiB headroom
    writeFileSync(join(parentSlice, "memory.max"), `${8 * GiB}\n`, "utf8");
    writeFileSync(join(parentSlice, "memory.current"), `${7 * GiB}\n`, "utf8");
    writeFileSync(join(parentSlice, "memory.stat"), `inactive_file ${Math.floor(0.5 * GiB)}\n`, "utf8");
    // Leaf pod itself only uses 1 GiB of its 8 GiB limit (7 GiB leaf headroom)
    writeFileSync(join(leafPod, "memory.max"), `${8 * GiB}\n`, "utf8");
    writeFileSync(join(leafPod, "memory.current"), `${1 * GiB}\n`, "utf8");
    writeFileSync(join(leafPod, "memory.stat"), "inactive_file 0\n", "utf8");

    const tree = readLinuxCgroupTree(cgRoot, "0::/kubepods.slice/pod-a\n");
    const parsed = parseLinuxCgroup({
      hostNproc: 16,
      hostMemTotalBytes: 32 * GiB,
      hostMemAvailableBytes: 24 * GiB,
      procSelfCgroup: "0::/kubepods.slice/pod-a\n",
      ...tree,
    });
    assert.equal(
      parsed.mHeadroomGb,
      1.5,
      `Expected min ancestor headroom 1.5 GiB, got ${parsed.mHeadroomGb}`,
    );
  });

  // Also accept explicit per-level { limit, current, stat } array shape
  const perLevel = parseLinuxCgroup({
    isV2: true,
    hostNproc: 16,
    hostMemTotalBytes: 32 * GiB,
    hostMemAvailableBytes: 24 * GiB,
    memoryMax: String(8 * GiB),
    memoryCurrent: String(1 * GiB),
    memoryStat: "inactive_file 0\n",
    ancestorMemoryLimits: [
      { limit: 8 * GiB, current: 6 * GiB, stat: `inactive_file ${1 * GiB}\n` }, // headroom = 8 - (6 - 1) = 3 GiB
    ],
  });
  assert.equal(perLevel.mHeadroomGb, 3);

  // 2. Host load1 scaling against hostNproc (not subtracting host load1 directly from container cEff)
  assert.equal(typeof mod.computeLinuxEstimatedIdleCpus, "function");
  assert.equal(mod.computeLinuxEstimatedIdleCpus(4, 16, 64), 3);
  assert.equal(mod.computeLinuxEstimatedIdleCpus(4, 80, 64), 0);

  // 3. computeWorkers with mHeadroomGb: null (degraded telemetry) falls back conservatively to workers=1, admitted=true (NOT exit 75)
  const unknownMem = computeWorkers(
    {
      platform: "linux",
      degraded: true,
      cEff: 8,
      mEffGb: 16,
      mHeadroomGb: null,
      cIdle: 6,
      freeDiskGb: 50,
      psiMemSome: "unavailable",
      psiMemFull: "unavailable",
      psiCpuSome: "unavailable",
      swapoutsDelta: 0,
    },
    { profile: "ts-build", minDiskGb: 5 },
  );
  assert.equal(unknownMem.admitted, true, "Unknown null headroom must admit conservatively instead of exit 75");
  assert.equal(unknownMem.exitCode, 0);
  assert.equal(unknownMem.workers, 1);
  assert.equal(unknownMem.forcedSerial, true);

  // Observed mHeadroomGb: 0 MUST still refuse with exit 75
  const zeroMem = computeWorkers(
    {
      platform: "linux",
      degraded: false,
      cEff: 8,
      mEffGb: 16,
      mHeadroomGb: 0,
      cIdle: 6,
      freeDiskGb: 50,
      swapoutsDelta: 0,
    },
    { profile: "ts-build", minDiskGb: 5 },
  );
  assert.equal(zeroMem.admitted, false);
  assert.equal(zeroMem.exitCode, 75);
  assert.equal(zeroMem.refusalReason, "memory_headroom_critical");

  // 4. unit W_cap monotonicity across cEff = 1..20 (specifically cEff = 3 must be >= cEff = 2)
  let prevCap = 0;
  for (let c = 1; c <= 20; c += 1) {
    const cap = WORKLOAD_PROFILES.unit.computeCap({ cEff: c });
    assert.ok(cap >= prevCap, `unit computeCap must be monotonic: cEff=${c} gave ${cap} < prev ${prevCap}`);
    prevCap = cap;
  }
  assert.equal(WORKLOAD_PROFILES.unit.computeCap({ cEff: 3 }), 2);

  // 5. Critical degradedReasons set degraded = true (helper + source check)
  assert.equal(typeof mod.isTelemetryDegraded, "function");
  assert.equal(mod.isTelemetryDegraded([]), false);
  assert.equal(mod.isTelemetryDegraded(["cgroup_unavailable"]), true);
  assert.equal(mod.isTelemetryDegraded(["iostat_unavailable"]), true);
  assert.equal(mod.isTelemetryDegraded(["cgroup_memory_current_unavailable"]), true);

  // 6. CAP-15v2 internal comment scrubbed
  const probeSrc = readFileSync(GATE_PROBE, "utf8");
  assert.equal(/\bCAP-15v2\b/.test(probeSrc), false, "CAP-15v2 internal reference must be scrubbed from gate-probe.mjs");
});

// ============================================================================
// Section A: gate-resume.mjs remediations
// ============================================================================

test("A1: verifyShardCompleteness rejects truncated XML, fails on failedIds, enforces --shard-exit-codes, and handleUpdateDurationsMode refuses failed JUnit", async () => {
  const { parseJunitXml, verifyShardCompleteness } = await import(GATE_RESUME_URL);

  // 1. Truncated XML missing closing </testsuite> / </testsuites> or unclosed <testcase> MUST throw
  assert.throws(
    () => parseJunitXml(`<testsuites><testsuite name="s"><testcase classname="p" name="t1" time="1.0" />`),
    /truncated|unclosed/i,
  );
  assert.throws(
    () => parseJunitXml(`<testsuite name="s"><testcase classname="p" name="t1" time="1.0" />`),
    /truncated|unclosed/i,
  );
  assert.throws(
    () => parseJunitXml(`<testsuite><testcase classname="p" name="t1"><failure>boom`),
    /truncated|unclosed/i,
  );

  withTempDir("gr-a1-shards-", (dir) => {
    const jPass1 = join(dir, "pass1.xml");
    const jPass2 = join(dir, "pass2.xml");
    const jFail = join(dir, "fail.xml");
    const jTrunc = join(dir, "trunc.xml");

    writeFileSync(
      jPass1,
      `<testsuites><testsuite name="s"><testcase classname="pkg" name="t1" time="1.5" /></testsuite></testsuites>\n`,
      "utf8",
    );
    writeFileSync(
      jPass2,
      `<testsuites><testsuite name="s"><testcase classname="pkg" name="t2" time="2.0" /></testsuite></testsuites>\n`,
      "utf8",
    );
    writeFileSync(
      jFail,
      `<testsuites><testsuite name="s">
        <testcase classname="pkg" name="t1" time="1.5" />
        <testcase classname="pkg" name="t2" time="2.0"><failure message="bad">err</failure></testcase>
      </testsuite></testsuites>\n`,
      "utf8",
    );
    writeFileSync(
      jTrunc,
      `<testsuites><testsuite name="s"><testcase classname="pkg" name="t1" time="1.0" />`,
      "utf8",
    );

    // 2. Truncated XML recorded in unreadableFiles & truncatedFiles -> ok: false
    const truncRes = verifyShardCompleteness({
      plannedTests: ["pkg::t1"],
      junitFiles: [jTrunc],
    });
    assert.equal(truncRes.ok, false);
    assert.ok(truncRes.unreadableFiles.includes(jTrunc));
    assert.ok(Array.isArray(truncRes.truncatedFiles) && truncRes.truncatedFiles.includes(jTrunc));

    // 3. Failing testcase tracked in failedIds and sets ok: false
    const failRes = verifyShardCompleteness({
      plannedTests: ["pkg::t1", "pkg::t2"],
      junitFiles: [jFail],
    });
    assert.equal(failRes.ok, false, "Failed testcase must force ok=false");
    assert.deepEqual(failRes.failedIds, ["pkg::t2"]);

    // 4. shardExitCodes in unit helper: non-zero fails with failedShardIndices, all-zero passes
    const badExitUnit = verifyShardCompleteness({
      plannedTests: ["pkg::t1", "pkg::t2"],
      junitFiles: [jPass1, jPass2],
      shardExitCodes: [0, 1],
    });
    assert.equal(badExitUnit.ok, false);
    assert.equal(badExitUnit.shardExitCodesVerified, true);
    assert.deepEqual(badExitUnit.failedShardIndices, [1]);

    const okExitUnit = verifyShardCompleteness({
      plannedTests: ["pkg::t1", "pkg::t2"],
      junitFiles: [jPass1, jPass2],
      shardExitCodes: [0, 0],
    });
    assert.equal(okExitUnit.ok, true);
    assert.equal(okExitUnit.shardExitCodesVerified, true);
    assert.deepEqual(okExitUnit.failedShardIndices, []);

    // 5. CLI --shard-junits enforces --shard-exit-codes
    const testsFile = join(dir, "tests.txt");
    writeFileSync(testsFile, "pkg::t1\npkg::t2\n", "utf8");

    const cliMissingExits = runNodeScript(GATE_RESUME, [
      "--tests-file",
      testsFile,
      "--shard-junits",
      `${jPass1},${jPass2}`,
      "--format",
      "json",
    ]);
    assert.equal(cliMissingExits.status, 1, cliMissingExits.stdout + cliMissingExits.stderr);
    const missingData = parseJsonStdout(cliMissingExits);
    assert.equal(missingData.ok, false);
    assert.equal(missingData.reason, "missing_shard_exit_codes");
    assert.equal(missingData.shardExitCodesVerified, false);

    // Explicit opt-in --allow-missing-shard-exits passes when XML is complete and passing
    const cliAllowMissing = runNodeScript(GATE_RESUME, [
      "--tests-file",
      testsFile,
      "--shard-junits",
      `${jPass1},${jPass2}`,
      "--allow-missing-shard-exits",
      "--format",
      "json",
    ]);
    assert.equal(cliAllowMissing.status, 0, cliAllowMissing.stdout + cliAllowMissing.stderr);
    const allowData = parseJsonStdout(cliAllowMissing);
    assert.equal(allowData.ok, true);
    assert.equal(allowData.shardExitCodesVerified, false);

    // Non-zero shard exit code fails CLI with exit 1
    const cliNonZeroExit = runNodeScript(GATE_RESUME, [
      "--tests-file",
      testsFile,
      "--shard-junits",
      `${jPass1},${jPass2}`,
      "--shard-exit-codes",
      "0,137",
      "--format",
      "json",
    ]);
    assert.equal(cliNonZeroExit.status, 1);
    const nzData = parseJsonStdout(cliNonZeroExit);
    assert.equal(nzData.ok, false);
    assert.deepEqual(nzData.failedShardIndices, [1]);

    // Length mismatch on --shard-exit-codes exits 2
    const cliLenMismatch = runNodeScript(GATE_RESUME, [
      "--tests-file",
      testsFile,
      "--shard-junits",
      `${jPass1},${jPass2}`,
      "--shard-exit-codes",
      "0",
      "--format",
      "json",
    ]);
    assert.equal(cliLenMismatch.status, 2);

    // All-zero --shard-exit-codes passes CLI with exit 0
    const cliAllZero = runNodeScript(GATE_RESUME, [
      "--tests-file",
      testsFile,
      "--shard-junits",
      `${jPass1},${jPass2}`,
      "--shard-exit-codes",
      "0,0",
      "--format",
      "json",
    ]);
    assert.equal(cliAllZero.status, 0, cliAllZero.stdout + cliAllZero.stderr);
    const allZeroData = parseJsonStdout(cliAllZero);
    assert.equal(allZeroData.ok, true);
    assert.equal(allZeroData.shardExitCodesVerified, true);

    // 6. handleUpdateDurationsMode refuses to update EWMA if any parsed JUnit testcase failed/errored
    const durFile = join(dir, "durations.json");
    writeFileSync(durFile, JSON.stringify({ durations: { "pkg::t1": 10, "pkg::t2": 10 } }), "utf8");
    const updFail = runNodeScript(GATE_RESUME, [
      "--update-durations",
      "--durations-file",
      durFile,
      "--shard-junits",
      jFail,
      "--format",
      "json",
    ]);
    assert.equal(updFail.status, 0, updFail.stdout + updFail.stderr);
    const updFailData = parseJsonStdout(updFail);
    assert.equal(updFailData.updated, false);
    assert.equal(updFailData.skippedReason, "failed_testcases_in_junit");
    const durAfter = JSON.parse(readFileSync(durFile, "utf8"));
    assert.equal(durAfter.durations["pkg::t1"], 10, "EWMA must not be mutated on failed JUnit");
    assert.equal(durAfter.durations["pkg::t2"], 10);
  });
});

test("A2: shouldSkipDigestFilename preserves all dependency lockfiles and only skips gate-owned lock/tmp artifacts", async () => {
  const { computeWorkingTreeDigest } = await import(GATE_RESUME_URL);

  withTempDir("gr-a2-locks-", (dir) => {
    initGitRepo(dir);
    const depLocks = [
      "Cargo.lock",
      "yarn.lock",
      "uv.lock",
      "Gemfile.lock",
      "poetry.lock",
      "composer.lock",
    ];
    for (const f of depLocks) {
      writeFileSync(join(dir, f), `version = 1\n`, "utf8");
    }
    writeFileSync(join(dir, ".gate-state.json"), "{}\n", "utf8");
    writeFileSync(join(dir, ".gate-state.json.lock.reclaim-1"), "x\n", "utf8");
    writeFileSync(join(dir, "harness-gate-slot-default.lock"), "x\n", "utf8");
    writeFileSync(join(dir, "state.tmp"), "x\n", "utf8");
    git(dir, "add", ...depLocks);
    git(dir, "commit", "-m", "add dep locks");

    const baseOpts = {
      repoDir: dir,
      stepId: "unit",
      argv: ["node", "--test"],
      hostFingerprint: "test-host",
      inputPaths: [],
    };
    const d1 = computeWorkingTreeDigest(baseOpts);
    for (const f of depLocks) {
      assert.ok(
        d1.filesHashed.includes(f),
        `Dependency lockfile ${f} must NEVER be stripped from digest, got: ${d1.filesHashed.join(", ")}`,
      );
    }
    assert.equal(d1.filesHashed.includes(".gate-state.json"), false);
    assert.equal(d1.filesHashed.includes(".gate-state.json.lock.reclaim-1"), false);
    assert.equal(d1.filesHashed.includes("harness-gate-slot-default.lock"), false);
    assert.equal(d1.filesHashed.includes("state.tmp"), false);

    // Mutating Cargo.lock MUST invalidate the digest!
    writeFileSync(join(dir, "Cargo.lock"), `version = 2\n`, "utf8");
    const d2 = computeWorkingTreeDigest(baseOpts);
    assert.notEqual(d2.digest, d1.digest, "Editing Cargo.lock must change working-tree digest");
  });
});

test("A3: unified proof key (inputDigest, declaredEnvDigest, coveragePolicy), supersedeProofStamp, length-prefixed framing, TTL threading, and failedTests retention", async () => {
  const mod = await import(GATE_RESUME_URL);
  const {
    computeProofStampKey,
    computeWorkingTreeDigest,
    validateProofStamp,
    persistGateStepState,
    evaluateStepReuse,
    loadGateState,
  } = mod;

  // 1. computeDeclaredEnvDigest exported, order-independent, distinguishes unset vs empty
  assert.equal(typeof mod.computeDeclaredEnvDigest, "function");
  assert.equal(mod.computeDeclaredEnvDigest([], {}), null);
  const envDig1 = mod.computeDeclaredEnvDigest(["B", "A"], { A: "1", B: "2" });
  const envDig2 = mod.computeDeclaredEnvDigest("A,B", { A: "1", B: "2" });
  assert.equal(envDig1, envDig2);
  assert.notEqual(
    mod.computeDeclaredEnvDigest(["A"], { A: "" }),
    mod.computeDeclaredEnvDigest(["A"], {}),
    "Unset env var must hash differently from empty string",
  );
  assert.notEqual(
    mod.computeDeclaredEnvDigest(["A", "B"], { A: "1\0B=2" }),
    mod.computeDeclaredEnvDigest(["A", "B"], { A: "1", B: "2" }),
    "Declared env digest must be framing-collision-free",
  );

  // 2. computeProofStampKey folds inputDigest, declaredEnvDigest, and coveragePolicy
  const baseKeyArgs = {
    treeHash: "tree123",
    gateId: "unit",
    canonicalArgv: ["node", "--test"],
    parser: "node",
    minTests: 1,
    hostFingerprint: "host1",
    inputDigest: "in1",
    declaredEnvDigest: envDig1,
    coveragePolicy: { metric: "line", baseline: 85, maxDropPp: 0.5 },
  };
  const kBase = computeProofStampKey(baseKeyArgs);
  assert.notEqual(kBase, computeProofStampKey({ ...baseKeyArgs, inputDigest: "in2" }));
  assert.notEqual(kBase, computeProofStampKey({ ...baseKeyArgs, declaredEnvDigest: "other" }));
  assert.notEqual(
    kBase,
    computeProofStampKey({ ...baseKeyArgs, coveragePolicy: { metric: "branch", baseline: 85, maxDropPp: 0.5 } }),
  );
  assert.notEqual(kBase, computeProofStampKey({ ...baseKeyArgs, coveragePolicy: null }));

  // 3. supersedeProofStamp overwrites pass stamp & validateProofStamp rejects with superseded_by_failure
  assert.equal(typeof mod.supersedeProofStamp, "function");
  withTempDir("gr-a3-supersede-", (dir) => {
    const stampPath = join(dir, "tree123-deadbeef.json");
    writeFileSync(
      stampPath,
      JSON.stringify({
        schemaVersion: 2,
        outcome: "pass",
        proofKey: kBase,
        treeHash: "tree123",
        gateId: "unit",
        canonicalArgv: ["node", "--test"],
        requestedParser: "node",
        parser: "node",
        minTests: 1,
        executedTests: 3,
        ok: true,
        retried: false,
        stochastic: false,
        hostFingerprint: "host1",
        passedAt: new Date().toISOString(),
        ttlSeconds: 3600,
      }),
      "utf8",
    );
    const validBefore = validateProofStamp(JSON.parse(readFileSync(stampPath, "utf8")), {
      treeHash: "tree123",
      proofKey: kBase,
      gateId: "unit",
      canonicalArgv: ["node", "--test"],
      requestedParser: "node",
      minTests: 1,
      hostFingerprint: "host1",
    });
    assert.equal(validBefore.valid, true);

    mod.supersedeProofStamp(stampPath, { proofKey: kBase, treeHash: "tree123", gateId: "unit", exitCode: 1 });
    const supersededObj = JSON.parse(readFileSync(stampPath, "utf8"));
    assert.equal(supersededObj.schemaVersion, 2);
    assert.equal(supersededObj.outcome, "fail");
    assert.equal(supersededObj.exitCode, 1);

    const validAfter = validateProofStamp(supersededObj, {
      treeHash: "tree123",
      proofKey: kBase,
      gateId: "unit",
      canonicalArgv: ["node", "--test"],
      requestedParser: "node",
      minTests: 1,
      hostFingerprint: "host1",
    });
    assert.equal(validAfter.valid, false);
    assert.equal(validAfter.reason, "superseded_by_failure");
  });

  // 4. computeWorkingTreeDigest length-prefixed framing prevents SHA-256 framing collisions
  withTempDir("gr-a3-frame-", (dir) => {
    const dirA = join(dir, "a");
    const dirB = join(dir, "b");
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    // Single file 'a' containing "foo\0b\0bar" vs two files 'a'="foo" and 'b'="bar"
    writeFileSync(join(dirA, "a"), "foo\0b\0bar", "utf8");
    writeFileSync(join(dirB, "a"), "foo", "utf8");
    writeFileSync(join(dirB, "b"), "bar", "utf8");

    const digA = computeWorkingTreeDigest({
      repoDir: dirA,
      stepId: "s",
      argv: ["test"],
      hostFingerprint: "h",
    });
    const digB = computeWorkingTreeDigest({
      repoDir: dirB,
      stepId: "s",
      argv: ["test"],
      hostFingerprint: "h",
    });
    assert.notEqual(
      digA.digest,
      digB.digest,
      "Length-prefixed framing must prevent 'a'='foo\\0b\\0bar' from colliding with 'a'='foo','b'='bar'",
    );
  });

  // 5. persistGateStepState threads --stamp-ttl-sec and retains prior failedTests on compile/syntax error re-failure
  await withTempDirAsync("gr-a3-persist-", async (dir) => {
    initGitRepo(dir);
    writeFileSync(join(dir, "app.mjs"), "export const x = 1;\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const stateFile = join(dir, ".gate-state.json");
    const junitFile = join(dir, "junit.xml");
    writeFileSync(
      junitFile,
      `<testsuite><testcase classname="app.test.mjs" name="fails_one"><failure>boom</failure></testcase></testsuite>\n`,
      "utf8",
    );

    // First failure writes failedTests and custom ttlSeconds=120
    await persistGateStepState({
      repoDir: dir,
      opts: {
        "state-file": stateFile,
        "step-id": "unit",
        cmd: "node --test",
        parser: "node",
        "junit-file": junitFile,
        "stamp-ttl-sec": "120",
      },
      logFile: null,
      runnerOpt: "vitest",
      baseResult: { ok: false, exitCode: 1, parser: "node", minTests: 1, executedTests: 1 },
      runStartedAt: Date.now(),
    });
    const st1 = loadGateState(stateFile, "h");
    assert.equal(st1.steps.unit.ttlSeconds, 120);
    assert.equal(st1.failedTests.length, 1);
    assert.equal(st1.failedTests[0].testId, "app.test.mjs::fails_one");

    // Second failure with missing/unwritten JUnit (compile/syntax error) MUST retain prior failedTests!
    rmSync(junitFile, { force: true });
    await persistGateStepState({
      repoDir: dir,
      opts: {
        "state-file": stateFile,
        "step-id": "unit",
        cmd: "node --test",
        parser: "node",
        "junit-file": junitFile,
        "stamp-ttl-sec": "120",
      },
      logFile: null,
      runnerOpt: "vitest",
      baseResult: { ok: false, exitCode: 1, parser: "node", minTests: 1, executedTests: 0 },
      runStartedAt: Date.now(),
    });
    const st2 = loadGateState(stateFile, "h");
    assert.equal(
      st2.failedTests.length,
      1,
      "Prior failedTests for stepId must be retained when re-failure produces no fresh JUnit",
    );
    assert.equal(st2.failedTests[0].testId, "app.test.mjs::fails_one");

    // Passing run writes TTL=60 and --resume-plan --stamp-ttl-sec threads TTL into evaluateStepReuse
    await persistGateStepState({
      repoDir: dir,
      opts: {
        "state-file": stateFile,
        "step-id": "unit",
        cmd: "node --test",
        parser: "node",
        "stamp-ttl-sec": "3600",
        "declared-env": "FEATURE_FLAG",
      },
      logFile: null,
      runnerOpt: null,
      baseResult: { ok: true, exitCode: 0, parser: "node", minTests: 1, executedTests: 2 },
      runStartedAt: Date.now(),
      envObj: { FEATURE_FLAG: "on" },
    });
    const st3 = JSON.parse(readFileSync(stateFile, "utf8"));
    assert.equal(st3.failedTests.length, 0);
    assert.equal(st3.steps.unit.ttlSeconds, 3600);
    // Backdate cachedAt by 120s so caller --stamp-ttl-sec 60 expires it!
    st3.steps.unit.cachedAt = new Date(Date.now() - 120_000).toISOString();
    writeFileSync(stateFile, JSON.stringify(st3, null, 2), "utf8");

    const resStrictTtl = parseJsonStdout(
      runNodeScript(
        GATE_RESUME,
        [
          "--resume-plan",
          "--repo",
          dir,
          "--state-file",
          stateFile,
          "--step-id",
          "unit",
          "--cmd",
          "node --test",
          "--parser",
          "node",
          "--stamp-ttl-sec",
          "60",
          "--declared-env",
          "FEATURE_FLAG",
          "--format",
          "json",
        ],
        { env: { ...process.env, FEATURE_FLAG: "on" } },
      ),
    );
    assert.equal(resStrictTtl.stepReuse.reusable, false);
    assert.equal(resStrictTtl.stepReuse.reason, "step_expired");

    // Fresh cachedAt with mismatched FEATURE_FLAG invalidates reuse via --declared-env!
    st3.steps.unit.cachedAt = new Date().toISOString();
    writeFileSync(stateFile, JSON.stringify(st3, null, 2), "utf8");
    const resEnvMatch = parseJsonStdout(
      runNodeScript(
        GATE_RESUME,
        [
          "--resume-plan",
          "--repo",
          dir,
          "--state-file",
          stateFile,
          "--step-id",
          "unit",
          "--cmd",
          "node --test",
          "--parser",
          "node",
          "--declared-env",
          "FEATURE_FLAG",
          "--format",
          "json",
        ],
        { env: { ...process.env, FEATURE_FLAG: "on" } },
      ),
    );
    assert.equal(resEnvMatch.stepReuse.reusable, true);

    const resEnvMismatch = parseJsonStdout(
      runNodeScript(
        GATE_RESUME,
        [
          "--resume-plan",
          "--repo",
          dir,
          "--state-file",
          stateFile,
          "--step-id",
          "unit",
          "--cmd",
          "node --test",
          "--parser",
          "node",
          "--declared-env",
          "FEATURE_FLAG",
          "--format",
          "json",
        ],
        { env: { ...process.env, FEATURE_FLAG: "off" } },
      ),
    );
    assert.equal(resEnvMismatch.stepReuse.reusable, false);
    assert.equal(resEnvMismatch.stepReuse.reason, "input_digest_mismatch");
  });
});

test("A4: isDocsPath removes blanket .txt/.mdx, enforces strict deny-list, and runPlanMode fails open when git diff fails", async () => {
  const mod = await import(GATE_RESUME_URL);
  assert.equal(typeof mod.isDocsPath, "function", "isDocsPath should be exported");

  // Passive docs still allowed
  assert.equal(mod.isDocsPath("docs/guide.md"), true);
  assert.equal(mod.isDocsPath("README.md"), true);
  assert.equal(mod.isDocsPath("docs/spec.rst"), true);
  assert.equal(mod.isDocsPath("docs/manual.adoc"), true);

  // Blanket .txt and .mdx removed
  assert.equal(mod.isDocsPath("notes.txt"), false);
  assert.equal(mod.isDocsPath("docs/interactive.mdx"), false);

  // Strict deny-list (even for .md files!)
  for (const denied of [
    "TESTING.md",
    "docs/TESTING.md",
    "AGENTS.md",
    "CLAUDE.md",
    "skills/foo/SKILL.md",
    "requirements.txt",
    "requirements-dev.txt",
    "constraints.txt",
    "constraints-ci.txt",
    "CMakeLists.txt",
    "src/CMakeLists.txt",
    "test/readme.md",
    "tests/notes.md",
    "fixture/sample.md",
    "fixtures/sample.md",
    "__fixtures__/case.md",
    "testdata/golden.md",
  ]) {
    assert.equal(mod.isDocsPath(denied), false, `Deny-listed path must NOT be docs-only: ${denied}`);
  }

  // runPlanMode fails open (docsOnly=false, selects all tiers) when git diff exits non-zero
  withTempDir("gr-a4-diff-fail-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "docs/guide.md"), "# Guide\n", "utf8");
    writeFileSync(
      join(dir, ".gate-plan.json"),
      JSON.stringify({ tiers: { unit: ["^src/"], e2e: ["^e2e/"], docs: ["^docs/"] } }),
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");
    // Create a tag pointing to a blob object so rev-parse succeeds, while git diff <blob>...HEAD and <blob>..HEAD both fail!
    const blobSha = git(dir, "rev-parse", "HEAD:docs/guide.md");
    git(dir, "tag", "bad-blob-base", blobSha);
    // Add a docs-only dirty file so changedFiles would otherwise look docs-only if git diff error were ignored
    writeFileSync(join(dir, "docs/guide.md"), "# Guide v2\n", "utf8");

    const planRes = runNodeScript(HARNESS_GATE, [
      "--plan",
      "--repo",
      dir,
      "--base",
      "bad-blob-base",
      "--format",
      "json",
    ]);
    assert.equal(planRes.status, 0, planRes.stdout + planRes.stderr);
    const plan = parseJsonStdout(planRes);
    assert.equal(plan.docsOnly, false, "Failed git diff must fail open (docsOnly=false)");
    assert.deepEqual(plan.selectedTiers, ["unit", "e2e", "docs"]);
  });
});

test("A5: gate-resume uses pipe-safe flushAndExit for >64 KiB JSON outputs", () => {
  withTempDir("gr-a5-pipe-", (dir) => {
    const testsFile = join(dir, "many-tests.txt");
    const lines = [];
    for (let i = 0; i < 4000; i += 1) {
      lines.push(`pkg/module_${String(i).padStart(4, "0")}::test_case_long_identifier_${i}`);
    }
    writeFileSync(testsFile, `${lines.join("\n")}\n`, "utf8");
    const res = runNodeScript(GATE_RESUME, [
      "--shard-plan",
      "--tests-file",
      testsFile,
      "--shards",
      "4",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(Buffer.byteLength(res.stdout, "utf8") > 128 * 1024, "Expected >128 KiB JSON payload");
    const parsed = parseJsonStdout(res);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.shards.reduce((acc, s) => acc + s.testCount, 0), 4000);
  });
});

test("A6: withGateStateLock refuses to reclaim an alive same-host PID lock by stale age and fences atomic writes by ownership token", async () => {
  const { withGateStateLock } = await import(GATE_RESUME_URL);

  await withTempDirAsync("gr-a6-lock-", async (dir) => {
    const stateFile = join(dir, ".gate-state.json");
    const lockDir = `${stateFile}.lock`;
    mkdirSync(lockDir, { recursive: true });
    // Lock owned by CURRENT ALIVE PID on THIS host, but backdated 10 minutes ago (> staleMs)
    writeFileSync(
      join(lockDir, "owner.json"),
      JSON.stringify({
        pid: process.pid,
        hostname: hostname(),
        token: "live-owner-token",
        acquiredAtMs: Date.now() - 600_000,
      }),
      "utf8",
    );

    // Must NOT reclaim purely by stale age while same-host PID is alive -> times out!
    await assert.rejects(
      () =>
        withGateStateLock(
          stateFile,
          async () => {
            assert.fail("Should never steal lock from alive same-host PID");
          },
          { timeoutMs: 150, staleMs: 50 },
        ),
      /Timed out waiting for gate state lock/,
    );
    // Original lock must still be intact
    const ownerAfter = JSON.parse(readFileSync(join(lockDir, "owner.json"), "utf8"));
    assert.equal(ownerAfter.token, "live-owner-token");
    rmSync(lockDir, { recursive: true, force: true });

    // Write fencing: if lock ownership token changes before writeAtomicFenced, atomic rename MUST be aborted
    writeFileSync(stateFile, JSON.stringify({ original: true }), "utf8");
    await assert.rejects(
      () =>
        withGateStateLock(stateFile, async (lockCtx) => {
          assert.ok(lockCtx && typeof lockCtx.writeAtomicFenced === "function");
          // Simulate lock stolen by another holder before our write
          writeFileSync(
            join(lockDir, "owner.json"),
            JSON.stringify({
              pid: process.pid,
              hostname: hostname(),
              token: "other-holder-token",
              acquiredAtMs: Date.now(),
            }),
            "utf8",
          );
          lockCtx.writeAtomicFenced(stateFile, JSON.stringify({ clobbered: true }));
        }),
      /Lost gate state lock ownership/i,
    );
    assert.deepEqual(JSON.parse(readFileSync(stateFile, "utf8")), { original: true });
    rmSync(lockDir, { recursive: true, force: true });
  });
});

test("A7: Go Stage 1 emits -json, ctest in VALID_PARSERS/VALID_STAGE1_RUNNERS, Playwright project receipt binding, Jest 30 note, missing_gate_cmd, and comment scrub", async () => {
  const {
    VALID_PARSERS,
    VALID_STAGE1_RUNNERS,
    buildStage1Plan,
    isPlaywrightLastFailedFileNonEmpty,
  } = await import(GATE_RESUME_URL);

  // 1. Go Stage 1 emits -json
  const goPlan = buildStage1Plan({
    failedTests: [
      { runner: "go", packageName: "./pkg/a", name: "TestOne", testId: "./pkg/a::TestOne" },
      { runner: "go", packageName: "./pkg/a", name: "TestTwo/sub", testId: "./pkg/a::TestTwo/sub" },
    ],
  });
  assert.deepEqual(goPlan.plans[0].commands, [
    ["go", "test", "-json", "-count=1", "-failfast", "./pkg/a", "-run", "^TestOne$"],
    ["go", "test", "-json", "-count=1", "-failfast", "./pkg/a", "-run", "^TestTwo$/^sub$"],
  ]);

  // 2. ctest in VALID_PARSERS and VALID_STAGE1_RUNNERS + Stage 1 command
  assert.equal(VALID_PARSERS.has("ctest"), true);
  assert.equal(VALID_STAGE1_RUNNERS.has("ctest"), true);
  const ctestPlan = buildStage1Plan({
    failedTests: [{ runner: "ctest", testId: "core_math_test", name: "core_math_test" }],
  });
  assert.equal(ctestPlan.hasFailedTests, true);
  assert.deepEqual(ctestPlan.plans[0].commands, [
    ["ctest", "--rerun-failed", "--output-on-failure", "--stop-on-failure"],
  ]);

  // 3. Playwright .last-run.json verifies optional playwrightProject metadata binding
  assert.equal(typeof isPlaywrightLastFailedFileNonEmpty, "function");
  withTempDir("gr-a7-pw-proj-", (dir) => {
    const lfPath = join(dir, ".last-run.json");
    writeFileSync(
      lfPath,
      JSON.stringify({ status: "failed", project: "firefox", failedTests: ["id-1"] }),
      "utf8",
    );
    assert.equal(isPlaywrightLastFailedFileNonEmpty(lfPath, { project: "firefox" }), true);
    assert.equal(isPlaywrightLastFailedFileNonEmpty(lfPath, { project: "chromium" }), false);

    const pwMismatch = buildStage1Plan({
      failedTests: [{ runner: "playwright", file: "e2e/auth.spec.ts", testId: "e2e/auth.spec.ts::logs in" }],
      playwrightLastFailedFile: lfPath,
      playwrightProject: "chromium",
    });
    assert.equal(
      pwMismatch.plans[0].commands[0].includes("--last-failed"),
      false,
      "Mismatched playwright project receipt must not enable --last-failed",
    );

    const pwMatch = buildStage1Plan({
      failedTests: [{ runner: "playwright", file: "e2e/auth.spec.ts", testId: "e2e/auth.spec.ts::logs in" }],
      playwrightLastFailedFile: lfPath,
      playwrightProject: "firefox",
    });
    assert.equal(pwMatch.plans[0].commands[0].includes("--last-failed"), true);
  });

  // 4. --step-id without --cmd returns missing_gate_cmd in --resume-plan
  withTempDir("gr-a7-nocmd-", (dir) => {
    const stateFile = join(dir, ".gate-state.json");
    const res = parseJsonStdout(
      runNodeScript(GATE_RESUME, [
        "--resume-plan",
        "--repo",
        dir,
        "--state-file",
        stateFile,
        "--step-id",
        "unit",
        "--format",
        "json",
      ]),
    );
    assert.equal(res.stepReuse.reusable, false);
    assert.equal(res.stepReuse.reason, "missing_gate_cmd");
  });

  // 5. Jest 30 comment updated & CAP-41 / REF-14 / CAP-40 scrubbed from gate-resume.mjs
  const resumeSrc = readFileSync(GATE_RESUME, "utf8");
  assert.equal(/\bCAP-41\b/.test(resumeSrc), false, "CAP-41 must be scrubbed from gate-resume.mjs");
  assert.equal(/\bREF-14\b/.test(resumeSrc), false, "REF-14 must be scrubbed from gate-resume.mjs");
  assert.equal(/\bCAP-40\b/.test(resumeSrc), false, "CAP-40 must be scrubbed from gate-resume.mjs");
  assert.match(resumeSrc, /Jest 30|non-watch/i);
});

test("A8: computeLptShards optimizes actual LPT makespan (no straggler degradation on [6,4,4,4]/[10,6,6,6]) and is monotonic in requestedShards", async () => {
  const { computeLptShards } = await import(GATE_RESUME_URL);

  // 1. [6, 4, 4, 4] with bootSec=0, requestedShards=4 -> 4 shards achieves makespan 6 (not degraded to 3 shards / makespan 8!)
  const p1 = computeLptShards({
    tests: ["a", "b", "c", "d"],
    durations: { a: 6, b: 4, c: 4, d: 4 },
    shards: 4,
    bootSec: 0,
  });
  assert.equal(p1.effectiveShards, 4);
  assert.equal(p1.makespan, 6);

  // 2. [10, 6, 6, 6] with bootSec=0, requestedShards=4 -> 4 shards achieves makespan 10 (not degraded to 3 shards / makespan 12!)
  const p2 = computeLptShards({
    tests: ["a", "b", "c", "d"],
    durations: { a: 10, b: 6, c: 6, d: 6 },
    shards: 4,
    bootSec: 0,
  });
  assert.equal(p2.effectiveShards, 4);
  assert.equal(p2.makespan, 10);

  // 3. Monotonicity in requestedShards when bootSec > 0 (raising requestedShards from 3 to 4 MUST NOT collapse effectiveShards to 1!)
  const tests = ["t1", "t2", "t3"];
  const durs = { t1: 10, t2: 10, t3: 10 }; // total = 30, bootSec = 5 -> bootCap = floor(30/10) = 3
  let prevEffective = 0;
  let prevWall = Infinity;
  for (const k of [1, 2, 3, 4, 5, 8]) {
    const plan = computeLptShards({ tests, durations: durs, shards: k, bootSec: 5 });
    assert.ok(
      plan.effectiveShards >= prevEffective,
      `effectiveShards must be monotonic: K=${k} gave ${plan.effectiveShards} < prev ${prevEffective}`,
    );
    const wall = plan.makespan + 5;
    assert.ok(wall <= prevWall + 1e-9, `wall time must not worsen as K increases: K=${k} wall=${wall} > prev=${prevWall}`);
    prevEffective = plan.effectiveShards;
    prevWall = wall;
  }
  // At K=4 with total=30, bootSec=5 -> bootCap=3 -> effectiveShards=3, makespan=10 (not collapsed to 1!)
  const k4 = computeLptShards({ tests, durations: durs, shards: 4, bootSec: 5 });
  assert.equal(k4.effectiveShards, 3);
  assert.equal(k4.makespan, 10);

  // Smallest k achieving minimal makespan: 4 equal 10s tests with bootCap=3 -> k=2 achieves makespan 20 (same as k=3), so smallest k=2
  const smallestK = computeLptShards({
    tests: ["t1", "t2", "t3", "t4"],
    durations: { t1: 10, t2: 10, t3: 10, t4: 10 },
    shards: 3,
    bootSec: 0,
  });
  assert.equal(smallestK.effectiveShards, 2);
  assert.equal(smallestK.makespan, 20);
});

// ============================================================================
// Section C: harness-gate.mjs remediations
// ============================================================================

test("C1: harness-gate TOCTOU pre/post tree verification withholds stamp and Stage-2 publication on in-flight tree drift", () => {
  withTempDir("hg-c1-toctou-", (dir) => {
    initGitRepo(dir);
    writeFileSync(join(dir, "app.mjs"), "export const v = 1;\n", "utf8");
    const driftRunner = join(dir, "drift-runner.mjs");
    writeFileSync(
      driftRunner,
      `import { writeFileSync } from "node:fs";
import { join } from "node:path";
// Mutate a tracked file in-flight during test execution
writeFileSync(join(process.cwd(), "app.mjs"), "export const v = 2;\\n", "utf8");
console.log("# tests 1");
console.log("# pass 1");
console.log("# fail 0");
`,
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const stampDir = join(dir, ".stamps");
    const stateFile = join(dir, ".gate-state.json");
    const externalLogs = mkdtempSync(join(tmpdir(), "hg-c1-logs-"));
    try {
      const cmd = `"${process.execPath}" "${driftRunner}"`;
      const res = runNodeScript(HARNESS_GATE, [
        "--repo",
        dir,
        "--log-dir",
        externalLogs,
        "--stamp-dir",
        stampDir,
        "--state-file",
        stateFile,
        "--step-id",
        "unit",
        "--parser",
        "node",
        "--cmd",
        cmd,
        "--format",
        "json",
      ]);
      assert.equal(res.status, 0, res.stdout + res.stderr);
      const data = parseJsonStdout(res);
      assert.equal(data.ok, true);
      assert.equal(data.stampWritten, null, "In-flight tree drift must withhold pass stamp");
      assert.equal(data.stampSkippedReason, "in_flight_tree_drift");
      // Stage-2 pass publication must ALSO be withheld on in-flight drift
      assert.equal(existsSync(stateFile), false, "In-flight drift must withhold Stage-2 pass publication");
    } finally {
      rmSync(externalLogs, { recursive: true, force: true });
    }
  });
});

test("C2: harness-gate fails closed (exit 75 narrowing_env_active) on narrowing env vars, and --allow-narrowed-env blocks proof/Stage-2 publication", () => {
  withTempDir("hg-c2-env-", (dir) => {
    initGitRepo(dir);
    const okTest = join(dir, "ok.test.mjs");
    writeFileSync(okTest, `import test from "node:test";\ntest("ok", () => {});\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const stampDir = join(dir, ".stamps");
    const stateFile = join(dir, ".gate-state.json");
    const externalLogs = mkdtempSync(join(tmpdir(), "hg-c2-logs-"));
    const narrowedEnv = { ...process.env, PYTEST_ADDOPTS: "-k only_one" };
    const cmd = `"${process.execPath}" --test "${okTest}"`;

    try {
      // 1. Without --allow-narrowed-env -> fails closed exit 75 with reason narrowing_env_active
      const blocked = runNodeScript(
        HARNESS_GATE,
        [
          "--repo",
          dir,
          "--log-dir",
          externalLogs,
          "--cmd",
          cmd,
          "--format",
          "json",
        ],
        { env: narrowedEnv },
      );
      assert.equal(blocked.status, 75, blocked.stdout + blocked.stderr);
      const blockedData = parseJsonStdout(blocked);
      assert.equal(blockedData.ok, false);
      assert.equal(blockedData.reason, "narrowing_env_active");
      assert.deepEqual(blockedData.narrowingEnvVars, ["PYTEST_ADDOPTS"]);

      // 2. With --allow-narrowed-env -> runs and exits 0, but NEVER mints proof stamp or Stage-2 pass!
      const allowed = runNodeScript(
        HARNESS_GATE,
        [
          "--repo",
          dir,
          "--log-dir",
          externalLogs,
          "--stamp-dir",
          stampDir,
          "--state-file",
          stateFile,
          "--step-id",
          "unit",
          "--allow-narrowed-env",
          "--cmd",
          cmd,
          "--format",
          "json",
        ],
        { env: narrowedEnv },
      );
      assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
      const allowedData = parseJsonStdout(allowed);
      assert.equal(allowedData.ok, true);
      assert.equal(allowedData.stampWritten, null, "--allow-narrowed-env must never mint a pass stamp");
      assert.equal(existsSync(stateFile), false, "--allow-narrowed-env must never publish a Stage-2 pass");
    } finally {
      rmSync(externalLogs, { recursive: true, force: true });
    }
  });
});

test("C3: harness-gate propagates Playwright flaky retried=true, supersedes earlier pass stamps on later failure, and folds --declared-env & .env into proofKey", () => {
  withTempDir("hg-c3-proof-", (dir) => {
    initGitRepo(dir);
    writeFileSync(join(dir, ".gitignore"), ".env.local\n", "utf8");
    writeFileSync(join(dir, ".env.local"), "API_MODE=v1\n", "utf8");
    const toggler = join(dir, "toggle.mjs");
    writeFileSync(
      toggler,
      `if (process.env.FORCE_FAIL === "1") {
  console.log("# tests 1");
  console.log("# pass 0");
  console.log("# fail 1");
  process.exit(1);
}
console.log("# tests 1");
console.log("# pass 1");
console.log("# fail 0");
`,
      "utf8",
    );
    git(dir, "add", ".gitignore", "toggle.mjs");
    git(dir, "commit", "-m", "init");

    const stampDir = join(dir, ".stamps");
    const stateFile = join(dir, ".gate-state.json");
    const externalLogs = mkdtempSync(join(tmpdir(), "hg-c3-logs-"));
    try {
      // 1. Playwright flaky pass MUST set retried=true and MUST NOT mint a pass stamp or reusable Stage-2 record
      const pwJson = JSON.stringify({ stats: { expected: 3, unexpected: 0, flaky: 1, skipped: 0 } });
      const b64 = Buffer.from(pwJson, "utf8").toString("base64");
      const pwCmd = `"${process.execPath}" -e "process.stdout.write(Buffer.from('${b64}','base64').toString('utf8'))"`;
      const pwRes = runNodeScript(HARNESS_GATE, [
        "--repo",
        dir,
        "--log-dir",
        externalLogs,
        "--stamp-dir",
        stampDir,
        "--state-file",
        stateFile,
        "--step-id",
        "e2e",
        "--cmd",
        pwCmd,
        "--format",
        "json",
      ]);
      assert.equal(pwRes.status, 0, pwRes.stdout + pwRes.stderr);
      const pwData = parseJsonStdout(pwRes);
      assert.equal(pwData.retried, true, "Playwright flaky > 0 must propagate retried=true");
      assert.equal(pwData.stampWritten, null, "Internally retried Playwright pass must NOT mint proof stamp");
      const stAfterPw = JSON.parse(readFileSync(stateFile, "utf8"));
      assert.equal(stAfterPw.steps.e2e.retried, true);
      // Clean up custom unignored state file before clean-tree proof stamp sub-test
      rmSync(stateFile, { force: true });

      // 2. Green run with --declared-env MY_FLAG mints stamp; changing .env.local or MY_FLAG invalidates --plan --resume
      const cmd = `"${process.execPath}" "${toggler}"`;
      const passRes = parseJsonStdout(
        runNodeScript(
          HARNESS_GATE,
          [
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
            "--declared-env",
            "MY_FLAG",
            "--cmd",
            cmd,
            "--format",
            "json",
          ],
          { env: { ...process.env, MY_FLAG: "alpha" } },
        ),
      );
      assert.equal(passRes.ok, true);
      assert.ok(passRes.stampWritten && existsSync(passRes.stampWritten));

      const planMatch = parseJsonStdout(
        runNodeScript(
          HARNESS_GATE,
          [
            "--plan",
            "--resume",
            "--repo",
            dir,
            "--stamp-dir",
            stampDir,
            "--step-id",
            "unit",
            "--parser",
            "node",
            "--declared-env",
            "MY_FLAG",
            "--cmd",
            cmd,
            "--format",
            "json",
          ],
          { env: { ...process.env, MY_FLAG: "alpha" } },
        ),
      );
      assert.equal(planMatch.resumeHit, true);

      // Mutating declared env invalidates resumeHit
      const planEnvDiff = parseJsonStdout(
        runNodeScript(
          HARNESS_GATE,
          [
            "--plan",
            "--resume",
            "--repo",
            dir,
            "--stamp-dir",
            stampDir,
            "--step-id",
            "unit",
            "--parser",
            "node",
            "--declared-env",
            "MY_FLAG",
            "--cmd",
            cmd,
            "--format",
            "json",
          ],
          { env: { ...process.env, MY_FLAG: "beta" } },
        ),
      );
      assert.equal(planEnvDiff.resumeHit, false);

      // Mutating gitignored .env.local invalidates resumeHit even on clean HEAD^{tree}!
      writeFileSync(join(dir, ".env.local"), "API_MODE=v2\n", "utf8");
      const planDotEnvDiff = parseJsonStdout(
        runNodeScript(
          HARNESS_GATE,
          [
            "--plan",
            "--resume",
            "--repo",
            dir,
            "--stamp-dir",
            stampDir,
            "--step-id",
            "unit",
            "--parser",
            "node",
            "--declared-env",
            "MY_FLAG",
            "--cmd",
            cmd,
            "--format",
            "json",
          ],
          { env: { ...process.env, MY_FLAG: "alpha" } },
        ),
      );
      assert.equal(planDotEnvDiff.resumeHit, false);

      // Restore .env.local, then run a FAILING command -> must supersede the earlier pass stamp!
      writeFileSync(join(dir, ".env.local"), "API_MODE=v1\n", "utf8");
      const failRes = runNodeScript(
        HARNESS_GATE,
        [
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
          "--declared-env",
          "MY_FLAG",
          "--cmd",
          cmd,
          "--format",
          "json",
        ],
        { env: { ...process.env, MY_FLAG: "alpha", FORCE_FAIL: "1" } },
      );
      assert.equal(failRes.status, 1);

      const planAfterFail = parseJsonStdout(
        runNodeScript(
          HARNESS_GATE,
          [
            "--plan",
            "--resume",
            "--repo",
            dir,
            "--stamp-dir",
            stampDir,
            "--step-id",
            "unit",
            "--parser",
            "node",
            "--declared-env",
            "MY_FLAG",
            "--cmd",
            cmd,
            "--format",
            "json",
          ],
          { env: { ...process.env, MY_FLAG: "alpha" } },
        ),
      );
      assert.equal(planAfterFail.resumeHit, false);
      assert.equal(planAfterFail.resumeReason, "superseded_by_failure");
    } finally {
      rmSync(externalLogs, { recursive: true, force: true });
    }
  });
});

test("C4: harness-gate streams child output directly to logFile (preserving logs on SIGTERM)", async () => {
  if (process.platform === "win32") return;

  await withTempDirAsync("hg-c4-stream-", async (dir) => {
    const logDir = join(dir, "logs");
    const readyFile = join(dir, "ready");
    const emitter = join(dir, "emit-and-hang.mjs");
    writeFileSync(
      emitter,
      `import { writeFileSync } from "node:fs";
process.stdout.write("STREAMED_MARKER_BEFORE_SIGTERM\\n");
setTimeout(() => {
  writeFileSync(process.argv[2], "ready", "utf8");
}, 50);
setTimeout(() => {}, 30_000);
`,
      "utf8",
    );

    const proc = spawn(
      process.execPath,
      [
        HARNESS_GATE,
        "--repo",
        dir,
        "--log-dir",
        logDir,
        "--drain-ms",
        "150",
        "--parser",
        "none",
        "--min-tests",
        "0",
        "--cmd",
        `"${process.execPath}" "${emitter}" "${readyFile}"`,
        "--format",
        "json",
      ],
      { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
    );
    const exitP = new Promise((r, rej) => {
      proc.on("error", rej);
      proc.on("close", (code) => r(code));
    });

    const deadline = Date.now() + 5000;
    while (!existsSync(readyFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(existsSync(readyFile), true);

    proc.kill("SIGTERM");
    const code = await exitP;
    assert.equal(code, 143);

    // Log file MUST already contain the streamed marker emitted before SIGTERM!
    const logs = statSync(logDir).isDirectory()
      ? (await import("node:fs")).readdirSync(logDir).filter((f) => f.endsWith(".log"))
      : [];
    assert.equal(logs.length, 1);
    const logBody = readFileSync(join(logDir, logs[0]), "utf8");
    assert.match(logBody, /STREAMED_MARKER_BEFORE_SIGTERM/);
  });
});

test("C5: Windows killProcessTree runs unconditional taskkill /T /F without child.kill fallback, and POSIX normal exit sweeps leaked -pgid descendants", async () => {
  const mod = await import(HARNESS_GATE_URL);
  assert.equal(typeof mod.killProcessTree, "function", "killProcessTree must be exported for teardown verification");

  // 1. Windows teardown: MUST invoke taskkill /PID <pid> /T /F unconditionally, NEVER child.kill("SIGTERM")
  const calls = [];
  let childKillCalled = false;
  const winRes = mod.killProcessTree({
    pid: 4242,
    platform: "win32",
    useProcessGroup: false,
    signalName: "SIGTERM",
    spawnSyncFn: (bin, args) => {
      calls.push({ bin, args });
      return { status: 0, error: null };
    },
    childKillFn: () => {
      childKillCalled = true;
    },
  });
  assert.equal(winRes.teardownMode, "windows_taskkill_force");
  assert.equal(childKillCalled, false, "Windows teardown must NEVER fall back to direct child.kill()");
  assert.deepEqual(calls, [{ bin: "taskkill", args: ["/PID", "4242", "/T", "/F"] }]);

  // Even when taskkill returns non-zero (process already exiting), still NEVER call child.kill
  let childKillCalled2 = false;
  mod.killProcessTree({
    pid: 4243,
    platform: "win32",
    useProcessGroup: false,
    signalName: "SIGTERM",
    spawnSyncFn: () => ({ status: 128, error: null }),
    childKillFn: () => {
      childKillCalled2 = true;
    },
  });
  assert.equal(childKillCalled2, false);

  // 2. POSIX normal exit (code === 0): leaked grandchild in -pgid MUST be swept before harness-gate exits!
  if (process.platform === "win32") return;

  await withTempDirAsync("hg-c5-leak-", async (dir) => {
    const gcPidFile = join(dir, "gc.pid");
    const gcScript = join(dir, "leaked-gc.mjs");
    const parentScript = join(dir, "fast-parent.mjs");

    writeFileSync(
      gcScript,
      `import { writeFileSync } from "node:fs";
process.on("SIGTERM", () => {}); // stubborn leaked daemon ignoring SIGTERM
writeFileSync(process.argv[2], String(process.pid), "utf8");
setTimeout(() => {}, 30_000);
`,
      "utf8",
    );
    writeFileSync(
      parentScript,
      `import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
const gc = spawn(process.execPath, [process.argv[2], process.argv[3]], { stdio: "ignore" });
const deadline = Date.now() + 4000;
while (!existsSync(process.argv[3]) && Date.now() < deadline) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
}
console.log("# tests 1");
console.log("# pass 1");
console.log("# fail 0");
process.exit(0);
`,
      "utf8",
    );

    const res = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--drain-ms",
      "150",
      "--parser",
      "node",
      "--cmd",
      `"${process.execPath}" "${parentScript}" "${gcScript}" "${gcPidFile}"`,
      "--format",
      "json",
    ]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const data = parseJsonStdout(res);
    assert.equal(data.leakedDescendantsSwept, true);
    const gcPid = Number(readFileSync(gcPidFile, "utf8").trim());
    assert.ok(Number.isInteger(gcPid) && gcPid > 0);
    let alive = true;
    try {
      process.kill(gcPid, 0);
    } catch (err) {
      if (err && err.code === "ESRCH") alive = false;
    }
    assert.equal(alive, false, `Leaked grandchild pid ${gcPid} must be dead before harness-gate exits`);
  });
});

test("C6: coverage gating defaults --max-drop-pp to 0.5 (--freshbrew 2.5), supports --coverage-metric branch, fixes mixed LCOV per-record, and rejects stale coverage/JUnit files", async () => {
  const { parseCoverageFile } = await import(HARNESS_GATE_URL);
  assert.equal(typeof parseCoverageFile, "function", "parseCoverageFile must be exported");

  withTempDir("hg-c6-cov-", (dir) => {
    // 1. Mixed LCOV: file 1 has LF/LH (10/10), file 2 has ONLY DA lines (0/10) -> MUST be 50%, NOT 100%!
    const mixedLcov = join(dir, "mixed.lcov.info");
    writeFileSync(
      mixedLcov,
      [
        "TN:",
        "SF:src/a.js",
        "LF:10",
        "LH:10",
        "end_of_record",
        "TN:",
        "SF:src/b.js",
        "DA:1,0",
        "DA:2,0",
        "DA:3,0",
        "DA:4,0",
        "DA:5,0",
        "DA:6,0",
        "DA:7,0",
        "DA:8,0",
        "DA:9,0",
        "DA:10,0",
        "end_of_record",
        "",
      ].join("\n"),
      "utf8",
    );
    const mixedParsed = parseCoverageFile(mixedLcov, { metric: "line" });
    assert.equal(mixedParsed.format, "lcov");
    assert.equal(mixedParsed.currentPct, 50);

    // 2. Branch coverage across JSON, Cobertura XML, and LCOV BRF/BRH, and exit 2 when absent
    const jsonCov = join(dir, "summary.json");
    writeFileSync(
      jsonCov,
      JSON.stringify({ total: { lines: { pct: 90 }, branches: { pct: 72.5 } } }),
      "utf8",
    );
    assert.equal(parseCoverageFile(jsonCov, { metric: "branch" }).currentPct, 72.5);

    const jsonNoBranch = join(dir, "summary-nobranch.json");
    writeFileSync(jsonNoBranch, JSON.stringify({ total: { lines: { pct: 90 } } }), "utf8");
    assert.throws(() => parseCoverageFile(jsonNoBranch, { metric: "branch" }), /branch/i);

    const cobXml = join(dir, "cobertura.xml");
    writeFileSync(cobXml, `<coverage line-rate="0.90" branch-rate="0.65"></coverage>\n`, "utf8");
    assert.equal(parseCoverageFile(cobXml, { metric: "branch" }).currentPct, 65);

    const cobNoBranch = join(dir, "cobertura-nobranch.xml");
    writeFileSync(cobNoBranch, `<coverage line-rate="0.90"></coverage>\n`, "utf8");
    assert.throws(() => parseCoverageFile(cobNoBranch, { metric: "branch" }), /branch-rate/i);

    const brLcov = join(dir, "branch.lcov");
    writeFileSync(brLcov, `SF:a.js\nLF:10\nLH:9\nBRF:20\nBRH:15\nend_of_record\n`, "utf8");
    assert.equal(parseCoverageFile(brLcov, { metric: "branch" }).currentPct, 75);
    assert.throws(() => parseCoverageFile(mixedLcov, { metric: "branch" }), /branch/i);

    // 3. CLI default --max-drop-pp is 0.5 (1.0 pp drop fails exit 8; with --freshbrew passes exit 0!)
    const covOut = join(dir, "fresh.summary.json");
    const covRunner = join(dir, "run-cov.mjs");
    writeFileSync(
      covRunner,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(covOut)}, JSON.stringify({ total: { lines: { pct: 84.0 }, branches: { pct: 79.0 } } }), "utf8");
console.log("# tests 1");
console.log("# pass 1");
console.log("# fail 0");
`,
      "utf8",
    );
    const defaultDropFail = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--baseline-coverage",
      "85.0",
      "--coverage-file",
      covOut,
      "--parser",
      "node",
      "--cmd",
      `"${process.execPath}" "${covRunner}"`,
      "--format",
      "json",
    ]);
    assert.equal(defaultDropFail.status, 8, defaultDropFail.stdout + defaultDropFail.stderr);
    const defaultDropData = parseJsonStdout(defaultDropFail);
    assert.equal(defaultDropData.coverage.maxDropPp, 0.5);

    const freshbrewPass = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--baseline-coverage",
      "85.0",
      "--coverage-file",
      covOut,
      "--freshbrew",
      "--parser",
      "node",
      "--cmd",
      `"${process.execPath}" "${covRunner}"`,
      "--format",
      "json",
    ]);
    assert.equal(freshbrewPass.status, 0, freshbrewPass.stdout + freshbrewPass.stderr);
    assert.equal(parseJsonStdout(freshbrewPass).coverage.maxDropPp, 2.5);

    // 4. --coverage-metric branch when branch data absent -> exit 2!
    const noBranchRunner = join(dir, "run-nobranch.mjs");
    writeFileSync(
      noBranchRunner,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(jsonNoBranch)}, JSON.stringify({ total: { lines: { pct: 90 } } }), "utf8");
console.log("# tests 1");
console.log("# pass 1");
`,
      "utf8",
    );
    const branchAbsentRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--baseline-coverage",
      "80.0",
      "--coverage-file",
      jsonNoBranch,
      "--coverage-metric",
      "branch",
      "--parser",
      "node",
      "--cmd",
      `"${process.execPath}" "${noBranchRunner}"`,
      "--format",
      "json",
    ]);
    assert.equal(branchAbsentRes.status, 2, branchAbsentRes.stdout + branchAbsentRes.stderr);

    // 5. Stale --coverage-file NOT modified during run -> rejected with stale_coverage_file!
    const staleCov = join(dir, "stale.json");
    writeFileSync(staleCov, JSON.stringify({ total: { lines: { pct: 95.0 } } }), "utf8");
    const past = new Date(Date.now() - 10_000);
    utimesSync(staleCov, past, past);
    const noopTest = join(dir, "noop-pass.mjs");
    writeFileSync(noopTest, `console.log("# tests 1\\n# pass 1\\n# fail 0");\n`, "utf8");
    const staleCovRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--baseline-coverage",
      "80.0",
      "--coverage-file",
      staleCov,
      "--parser",
      "node",
      "--cmd",
      `"${process.execPath}" "${noopTest}"`,
      "--format",
      "json",
    ]);
    assert.notEqual(staleCovRes.status, 0, "Stale coverage file must be rejected");
    const staleCovData = parseJsonStdout(staleCovRes);
    assert.equal(staleCovData.reason, "stale_coverage_file");

    // 6. Stale --junit-file NOT modified during run -> rejected with stale_junit_file!
    const staleJunit = join(dir, "stale.junit.xml");
    writeFileSync(
      staleJunit,
      `<testsuite><testcase classname="p" name="t1" time="0.1" /></testsuite>\n`,
      "utf8",
    );
    utimesSync(staleJunit, past, past);
    const staleJunitRes = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--junit-file",
      staleJunit,
      "--parser",
      "node",
      "--cmd",
      `"${process.execPath}" "${noopTest}"`,
      "--format",
      "json",
    ]);
    assert.notEqual(staleJunitRes.status, 0, "Stale junit file must be rejected");
    const staleJunitData = parseJsonStdout(staleJunitRes);
    assert.equal(staleJunitData.reason, "stale_junit_file");
  });
});

test("C7: --lock-test-paths matches directory prefix both with and without trailing slash without matching sibling prefixes", () => {
  withTempDir("hg-c7-lock-prefix-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "tests"), { recursive: true });
    mkdirSync(join(dir, "tests-extra"), { recursive: true });
    const baseTest = join(dir, "tests/unit.test.mjs");
    writeFileSync(baseTest, `import test from "node:test";\ntest("base", () => {});\n`, "utf8");
    writeFileSync(join(dir, "tests-extra/other.mjs"), `export const x = 1;\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "baseline");
    const baseSha = git(dir, "rev-parse", "HEAD");

    // Modifying tests-extra/ MUST NOT trigger --lock-test-paths tests
    writeFileSync(join(dir, "tests-extra/other.mjs"), `export const x = 2;\n`, "utf8");
    const siblingOk = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--lock-tests-from",
      baseSha,
      "--lock-test-paths",
      "tests",
      "--cmd",
      `"${process.execPath}" --test "${baseTest}"`,
      "--format",
      "json",
    ]);
    assert.equal(siblingOk.status, 0, siblingOk.stdout + siblingOk.stderr);

    // Modifying tests/unit.test.mjs MUST trigger exit 9 even when --lock-test-paths is "tests" (no trailing slash)!
    writeFileSync(baseTest, `import test from "node:test";\ntest("weakened", () => {});\n`, "utf8");
    const dirLocked = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--lock-tests-from",
      baseSha,
      "--lock-test-paths",
      "tests",
      "--cmd",
      `"${process.execPath}" --test "${baseTest}"`,
      "--format",
      "json",
    ]);
    assert.equal(dirLocked.status, 9, dirLocked.stdout + dirLocked.stderr);
    assert.deepEqual(parseJsonStdout(dirLocked).lockedTests.modified, ["tests/unit.test.mjs"]);
  });
});

test("C8: parsers fix fresh --junit-file executedTests, ctest, pytest summary-first/errors/xfailed/xpassed + Go log safety, swift skipped subtraction, and Playwright banners + flaky titles", async () => {
  const { parseExecutedTests, parsePlaywrightTests } = await import(HARNESS_GATE_URL);

  // 1. CTest parser in explicit and auto modes
  assert.deepEqual(parseExecutedTests("100% tests passed, 0 tests failed out of 12\n", "ctest"), {
    parser: "ctest",
    executedTests: 12,
  });
  assert.deepEqual(parseExecutedTests("75% tests passed, 3 tests failed out of 12\n", "auto"), {
    parser: "ctest",
    executedTests: 12,
  });

  // 2. Pytest summary-first + plural errors + xpassed (xfailed tracked separately, excluded from executedTests)
  assert.deepEqual(
    parseExecutedTests(
      "collected 0 items in sub-plugin\n===== 3 passed, 2 errors, 1 xfailed, 1 xpassed, 4 skipped in 0.4s =====\n",
      "pytest",
    ),
    { parser: "pytest", executedTests: 6, xfailedCount: 1 },
  );

  // 3. Go test log containing "no tests ran" MUST NOT be hijacked by pytest in auto mode!
  const goWithNoTestsLog = [
    "=== RUN   TestLogCheck",
    "    log_test.go:12: notice: no tests ran in dry-run helper",
    "--- PASS: TestLogCheck (0.00s)",
    "PASS",
    "ok  \texample.com/pkg\t0.005s",
  ].join("\n");
  assert.deepEqual(parseExecutedTests(goWithNoTestsLog, "auto"), {
    parser: "go",
    executedTests: 1,
  });

  // 4. Swift XCTest subtracts skipped tests
  assert.deepEqual(
    parseExecutedTests(
      "Executed 5 tests, with 2 tests skipped and 0 failures (0 unexpected) in 0.012 seconds",
      "swift",
    ),
    { parser: "swift", executedTests: 3 },
  );
  assert.deepEqual(
    parseExecutedTests(
      "Executed 3 tests, with 3 tests skipped and 0 failures (0 unexpected) in 0.002 seconds",
      "swift",
    ),
    { parser: "swift", executedTests: 0 },
  );

  // 5. Playwright trailing JSON after leading log banners (e.g. [dotenv@17])
  const pwBannerJson = `[dotenv@17.2.0] injecting env (8) from .env\n[setup] seeded db\n${JSON.stringify(
    {
      config: { rootDir: "/app" },
      suites: [],
      stats: { expected: 4, unexpected: 0, flaky: 1, skipped: 2 },
    },
    null,
    2,
  )}\n`;
  const parsedPwJson = parsePlaywrightTests(pwBannerJson);
  assert.equal(parsedPwJson.parser, "playwright");
  assert.equal(parsedPwJson.executedTests, 5);
  assert.equal(parsedPwJson.retried, true);

  // 6. Playwright text epilogue with flaky test titles between "1 flaky" and "3 passed"
  const pwEpilogueWithTitles = [
    "Running 4 tests using 2 workers",
    "",
    "  1 flaky",
    "    [chromium] › e2e/checkout.spec.ts:12:5 › submits card payment ──────────────────────",
    "  3 passed (15.4s)",
    "",
  ].join("\n");
  const parsedPwText = parsePlaywrightTests(pwEpilogueWithTitles);
  assert.equal(parsedPwText.parser, "playwright");
  assert.equal(parsedPwText.executedTests, 4);
  assert.equal(parsedPwText.retried, true);

  // 7. Fresh --junit-file supplies authoritative executedTests (excluding <skipped/>) when stdout parser is unavailable
  withTempDir("hg-c8-junit-exec-", (dir) => {
    const junitOut = join(dir, "out.junit.xml");
    const customRunner = join(dir, "custom-runner.mjs");
    writeFileSync(
      customRunner,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(junitOut)}, \`<?xml version="1.0"?>
<testsuites><testsuite name="custom">
  <testcase classname="c" name="t1" time="0.1" />
  <testcase classname="c" name="t2" time="0.2" />
  <testcase classname="c" name="t3" time="0"><skipped /></testcase>
</testsuite></testsuites>\`, "utf8");
console.log("custom runner finished silently");
`,
      "utf8",
    );
    const res = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--junit-file",
      junitOut,
      "--min-tests",
      "2",
      "--cmd",
      `"${process.execPath}" "${customRunner}"`,
      "--format",
      "json",
    ]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const data = parseJsonStdout(res);
    assert.equal(data.ok, true);
    assert.equal(data.executedTests, 2);
  });
});

test("C9: heavy-slot stores token + acquiredIno, reclaims orphan empty lockdir (>5s), verifies (pid, token) on release, and namespaces tmpdir by UID (mode 0o700)", async () => {
  const mod = await import(HARNESS_GATE_URL);
  assert.equal(typeof mod.acquireHeavySlot, "function");
  assert.equal(typeof mod.releaseHeavySlot, "function");
  assert.equal(typeof mod.resolveDefaultTmpNamespaceDir, "function");

  await withTempDirAsync("hg-c9-slot-", async (dir) => {
    const fakeTmp = join(dir, "tmp");
    mkdirSync(fakeTmp, { recursive: true });
    const uid = typeof process.getuid === "function" ? String(process.getuid()) : "user";
    const expectedNs = join(fakeTmp, `harness-gate-${uid}`);

    // 1. Acquire heavy slot via CLI and verify UID-namespaced path + 0o700 mode + token in owner.json
    const slotCheck = join(dir, "check-slot.mjs");
    const inspectedOut = join(dir, "inspected.json");
    writeFileSync(
      slotCheck,
      `import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const nsDir = ${JSON.stringify(expectedNs)};
const lockDir = join(nsDir, "harness-gate-slot-c9test.lock");
const nsMode = statSync(nsDir).mode & 0o777;
const owner = JSON.parse(readFileSync(join(lockDir, "owner.json"), "utf8"));
writeFileSync(${JSON.stringify(inspectedOut)}, JSON.stringify({ nsMode, owner }), "utf8");
console.log("# tests 1\\n# pass 1\\n# fail 0");
`,
      "utf8",
    );
    const cliRes = runNodeScript(
      HARNESS_GATE,
      [
        "--repo",
        dir,
        "--heavy-slot",
        "--slot-name",
        "c9test",
        "--min-disk-gb",
        "0",
        "--parser",
        "node",
        "--cmd",
        `"${process.execPath}" "${slotCheck}"`,
        "--format",
        "json",
      ],
      { env: { ...process.env, TMPDIR: fakeTmp, TEMP: fakeTmp, TMP: fakeTmp } },
    );
    assert.equal(cliRes.status, 0, cliRes.stdout + cliRes.stderr);
    const cliData = parseJsonStdout(cliRes);
    assert.ok(cliData.logFile.startsWith(expectedNs), `Default log dir must be under UID namespace ${expectedNs}, got ${cliData.logFile}`);
    const inspected = JSON.parse(readFileSync(inspectedOut, "utf8"));
    assert.ok(typeof inspected.owner.token === "string" && inspected.owner.token.length >= 8);
    assert.ok(typeof cliData.heavySlot.token === "string" && cliData.heavySlot.token.length >= 8);
    assert.ok(cliData.heavySlot.acquiredIno !== undefined && cliData.heavySlot.acquiredIno !== null);
    if (process.platform !== "win32") {
      assert.equal(inspected.nsMode, 0o700, `UID tmpdir namespace must be mode 0o700, got 0o${inspected.nsMode.toString(8)}`);
    }

    // 2. Orphan empty lockdir older than 5s MUST be reclaimed
    const orphanLockDir = join(expectedNs, "harness-gate-slot-orphan.lock");
    mkdirSync(orphanLockDir, { recursive: true });
    const oldTime = new Date(Date.now() - 10_000);
    utimesSync(orphanLockDir, oldTime, oldTime);

    const orphanRes = runNodeScript(
      HARNESS_GATE,
      [
        "--repo",
        dir,
        "--log-dir",
        join(dir, "logs"),
        "--heavy-slot",
        "--slot-name",
        "orphan",
        "--slot-timeout-sec",
        "2",
        "--min-disk-gb",
        "0",
        "--parser",
        "node",
        "--cmd",
        `"${process.execPath}" -e "console.log('# tests 1\\n# pass 1')"`,
        "--format",
        "json",
      ],
      { env: { ...process.env, TMPDIR: fakeTmp, TEMP: fakeTmp, TMP: fakeTmp } },
    );
    assert.equal(orphanRes.status, 0, orphanRes.stdout + orphanRes.stderr);
    assert.equal(parseJsonStdout(orphanRes).heavySlot.staleLockReclaimed, true);

    // 3. releaseHeavySlot refuses to remove lockdir if token mismatches (even with same PID!)
    const tokLockDir = join(dir, "tok-test.lock");
    mkdirSync(tokLockDir, { recursive: true });
    writeFileSync(
      join(tokLockDir, "owner.json"),
      JSON.stringify({ pid: process.pid, hostname: hostname(), token: "actual-token" }),
      "utf8",
    );
    assert.equal(mod.releaseHeavySlot(tokLockDir, "wrong-token"), false);
    assert.equal(existsSync(tokLockDir), true, "releaseHeavySlot must not delete lock with mismatched token");
    assert.equal(mod.releaseHeavySlot(tokLockDir, "actual-token"), true);
    assert.equal(existsSync(tokLockDir), false);
  });
});

test("C10: --regime marks failFast.mode = post_run_advisory and --help documents exit 5 (pytest NO_TESTS_COLLECTED)", () => {
  const helpRes = runNodeScript(HARNESS_GATE, ["--help"]);
  assert.equal(helpRes.status, 0, helpRes.stderr);
  assert.match(helpRes.stdout, /\b5\b.*NO_TESTS_COLLECTED/i);

  withTempDir("hg-c10-regime-", (dir) => {
    const res = runNodeScript(HARNESS_GATE, [
      "--repo",
      dir,
      "--log-dir",
      join(dir, "logs"),
      "--regime",
      "ci",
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
    assert.equal(data.failFast.mode, "post_run_advisory");
  });
});

test("Audit P2/P3: scoped Stage 2 digest includes Gemfile.lock & composer.lock and --help uses <skill-dir>/scripts/", async () => {
  const resumeMod = await import(GATE_RESUME_URL);
  withTempDir("hg-audit-locks-", (dir) => {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src/app.rb"), "puts 1\n", "utf8");
    writeFileSync(join(dir, "Gemfile.lock"), "GEM\n  specs:\n    rack (3.0.0)\n", "utf8");
    writeFileSync(join(dir, "composer.lock"), '{"packages":[{"name":"a/b","version":"1.0.0"}]}\n', "utf8");
    const d1 = resumeMod.computeWorkingTreeDigest({
      repoDir: dir,
      stepId: "unit",
      argv: ["rspec"],
      hostFingerprint: "h",
      inputPaths: ["src"],
    });
    assert.ok(d1.filesHashed.includes("Gemfile.lock"));
    assert.ok(d1.filesHashed.includes("composer.lock"));

    writeFileSync(join(dir, "Gemfile.lock"), "GEM\n  specs:\n    rack (3.1.0)\n", "utf8");
    const d2 = resumeMod.computeWorkingTreeDigest({
      repoDir: dir,
      stepId: "unit",
      argv: ["rspec"],
      hostFingerprint: "h",
      inputPaths: ["src"],
    });
    assert.notEqual(d2.digest, d1.digest);

    writeFileSync(join(dir, "composer.lock"), '{"packages":[{"name":"a/b","version":"1.1.0"}]}\n', "utf8");
    const d3 = resumeMod.computeWorkingTreeDigest({
      repoDir: dir,
      stepId: "unit",
      argv: ["rspec"],
      hostFingerprint: "h",
      inputPaths: ["src"],
    });
    assert.notEqual(d3.digest, d2.digest);
  });

  for (const scriptPath of [HARNESS_GATE, GATE_PROBE, GATE_RESUME]) {
    const helpRes = runNodeScript(scriptPath, ["--help"]);
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /<skill-dir>\/scripts\//);
    assert.doesNotMatch(helpRes.stdout, /node skills\/harness-gating\/scripts\//);
  }
  const gateHelp = runNodeScript(HARNESS_GATE, ["--help"]);
  assert.match(gateHelp.stdout, /--pytest-last-failed-file/);
});
