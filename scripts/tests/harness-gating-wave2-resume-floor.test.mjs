import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const GATE_RESUME = resolve(REPO_ROOT, "skills/harness-gating/scripts/gate-resume.mjs");
const FLOOR_GUARD = resolve(REPO_ROOT, "skills/harness-gating/scripts/floor-guard.mjs");
const HARNESS_GATE = resolve(REPO_ROOT, "skills/harness-gating/scripts/harness-gate.mjs");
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
  delete env.GIT_OBJECT_DIRECTORY;
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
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
// C-02: Stage 2 coveragePolicy persistence/reuse & gate-resume CLI flags
// ============================================================================

test("C-02: normalizeCoveragePolicy, Stage 2 coveragePolicy persistence & reuse, CLI coverage flags, and --no-resume", async () => {
  const mod = await import(GATE_RESUME_URL);
  assert.equal(typeof mod.normalizeCoveragePolicy, "function", "normalizeCoveragePolicy must be exported");

  // 1. normalizeCoveragePolicy unit behavior (null when absent, freshbrew default 2.5 vs 0.5, lowercase metric)
  assert.equal(mod.normalizeCoveragePolicy({}), null);
  assert.equal(mod.normalizeCoveragePolicy(null), null);
  assert.equal(mod.normalizeCoveragePolicy({ "baseline-coverage": undefined }), null);
  assert.deepEqual(
    mod.normalizeCoveragePolicy({ "baseline-coverage": "82.5", "coverage-metric": "BRANCH" }),
    {
      baselineCoverage: 82.5,
      coverageMetric: "branch",
      maxDropPp: 0.5,
      freshbrew: false,
    },
  );
  assert.deepEqual(
    mod.normalizeCoveragePolicy({ "baseline-coverage": "80", freshbrew: true }),
    {
      baselineCoverage: 80,
      coverageMetric: "line",
      maxDropPp: 2.5,
      freshbrew: true,
    },
  );
  assert.deepEqual(
    mod.normalizeCoveragePolicy({ "baseline-coverage": "80", "max-drop-pp": "1.2", freshbrew: true }),
    {
      baselineCoverage: 80,
      coverageMetric: "line",
      maxDropPp: 1.2,
      freshbrew: true,
    },
  );

  // 2. evaluateStepReuse enforces coveragePolicy equality & rejects missing field when policy required
  const nowMs = Date.parse("2026-12-08T00:00:00Z");
  const basePolicy = { baselineCoverage: 85, coverageMetric: "line", maxDropPp: 0.5, freshbrew: false };
  const baseRec = {
    inputDigest: "dig-cov",
    status: "pass",
    exitCode: 0,
    retried: false,
    stochastic: false,
    requestedParser: "node",
    parser: "node",
    minTests: 1,
    executedTests: 3,
    cachedAt: "2026-12-07T23:55:00Z",
    ttlSeconds: 3600,
    hostFingerprint: "host-a",
    coveragePolicy: basePolicy,
  };
  const baseCheck = {
    inputDigest: "dig-cov",
    hostFingerprint: "host-a",
    requestedParser: "node",
    minTests: 1,
    nowMs,
    coveragePolicy: basePolicy,
  };

  // Passing control: identical coveragePolicy -> reusable
  assert.deepEqual(mod.evaluateStepReuse(baseRec, baseCheck), { reusable: true, reason: null });

  // Counterexamples: mismatched baseline, metric, maxDropPp, freshbrew, null vs non-null, legacy record missing key
  for (const [label, rec, opts] of [
    ["higher baseline", baseRec, { ...baseCheck, coveragePolicy: { ...basePolicy, baselineCoverage: 90 } }],
    ["branch vs line", baseRec, { ...baseCheck, coveragePolicy: { ...basePolicy, coverageMetric: "branch" } }],
    ["tighter maxDropPp", baseRec, { ...baseCheck, coveragePolicy: { ...basePolicy, maxDropPp: 0.1 } }],
    ["freshbrew mismatch", baseRec, { ...baseCheck, coveragePolicy: { ...basePolicy, freshbrew: true } }],
    ["policy added later", { ...baseRec, coveragePolicy: null }, baseCheck],
    ["policy removed later", baseRec, { ...baseCheck, coveragePolicy: null }],
    [
      "legacy record lacking coveragePolicy key when caller requires one",
      (() => {
        const copy = { ...baseRec };
        delete copy.coveragePolicy;
        return copy;
      })(),
      baseCheck,
    ],
  ]) {
    const check = mod.evaluateStepReuse(rec, opts);
    assert.equal(check.reusable, false, `Expected reuse=false for ${label}`);
    assert.equal(check.reason, "coverage_policy_mismatch", `Expected coverage_policy_mismatch for ${label}`);
  }

  // 3. gate-resume --help advertises all coverage flags and --no-resume
  const helpRes = runNodeScript(GATE_RESUME, ["--help"]);
  assert.equal(helpRes.status, 0, helpRes.stderr);
  for (const flag of ["--baseline-coverage", "--coverage-metric", "--max-drop-pp", "--freshbrew", "--no-resume"]) {
    assert.ok(helpRes.stdout.includes(flag), `Expected ${flag} in gate-resume --help`);
  }

  // 4. End-to-end persistGateStepState -> --resume-plan & --plan --resume with coveragePolicy and --no-resume
  await withTempDirAsync("w2-c02-", async (dir) => {
    initGitRepo(dir);
    writeFileSync(join(dir, "app.mjs"), "export const v = 1;\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const stateFile = join(dir, ".gate-state.json");
    const cmd = "node --test";
    await mod.persistGateStepState({
      repoDir: dir,
      opts: {
        "state-file": stateFile,
        "step-id": "unit",
        cmd,
        parser: "node",
        "baseline-coverage": "80",
        "coverage-metric": "line",
        "max-drop-pp": "0.5",
        freshbrew: false,
      },
      logFile: null,
      runnerOpt: null,
      baseResult: { ok: true, exitCode: 0, parser: "node", minTests: 1, executedTests: 2 },
      runStartedAt: Date.now(),
    });

    const saved = JSON.parse(readFileSync(stateFile, "utf8"));
    assert.deepEqual(saved.steps.unit.coveragePolicy, {
      baselineCoverage: 80,
      coverageMetric: "line",
      maxDropPp: 0.5,
      freshbrew: false,
    });

    // Matching coverage flags in --resume-plan AND --plan --resume -> reusable: true
    for (const modeFlags of [["--resume-plan"], ["--plan", "--resume"]]) {
      const matchRes = runNodeScript(GATE_RESUME, [
        ...modeFlags,
        "--repo",
        dir,
        "--state-file",
        stateFile,
        "--step-id",
        "unit",
        "--cmd",
        cmd,
        "--parser",
        "node",
        "--baseline-coverage",
        "80",
        "--coverage-metric",
        "line",
        "--max-drop-pp",
        "0.5",
        "--format",
        "json",
      ]);
      assert.equal(matchRes.status, 0, `${modeFlags.join(" ")}: ${matchRes.stderr}`);
      assert.equal(parseJsonStdout(matchRes).stepReuse.reusable, true);

      // Tightened baseline (85 != 80) -> coverage_policy_mismatch
      const mismatchRes = runNodeScript(GATE_RESUME, [
        ...modeFlags,
        "--repo",
        dir,
        "--state-file",
        stateFile,
        "--step-id",
        "unit",
        "--cmd",
        cmd,
        "--parser",
        "node",
        "--baseline-coverage",
        "85",
        "--coverage-metric",
        "line",
        "--max-drop-pp",
        "0.5",
        "--format",
        "json",
      ]);
      assert.equal(mismatchRes.status, 0, `${modeFlags.join(" ")}: ${mismatchRes.stderr}`);
      const mismatchData = parseJsonStdout(mismatchRes);
      assert.equal(mismatchData.stepReuse.reusable, false);
      assert.equal(mismatchData.stepReuse.reason, "coverage_policy_mismatch");

      // Seed a cached failedTest and prove --no-resume suppresses BOTH Stage 1 failedTests and Stage 2 stepReuse!
      const rawState = JSON.parse(readFileSync(stateFile, "utf8"));
      rawState.failedTests = [{ id: "unit::cached_fail", file: "a.test.mjs", runner: "node" }];
      writeFileSync(stateFile, JSON.stringify(rawState, null, 2), "utf8");

      const noResumeRes = runNodeScript(GATE_RESUME, [
        ...modeFlags,
        "--no-resume",
        "--repo",
        dir,
        "--state-file",
        stateFile,
        "--step-id",
        "unit",
        "--cmd",
        cmd,
        "--parser",
        "node",
        "--baseline-coverage",
        "80",
        "--coverage-metric",
        "line",
        "--max-drop-pp",
        "0.5",
        "--format",
        "json",
      ]);
      assert.equal(noResumeRes.status, 0, `${modeFlags.join(" ")} --no-resume: ${noResumeRes.stderr}`);
      const noResumeData = parseJsonStdout(noResumeRes);
      assert.equal(noResumeData.resumeDisabled, true);
      assert.equal(noResumeData.stage1Plan.hasFailedTests, false);
      assert.equal(noResumeData.stage1Plan.totalFailedTests, 0);
      if (modeFlags.includes("--plan")) {
        assert.equal(noResumeData.resumeHit, false);
        assert.equal(noResumeData.resumeReason, "resume_disabled");
      }
      assert.equal(noResumeData.stepReuse.reusable, false);
      assert.equal(noResumeData.stepReuse.reason, "resume_disabled");
    }

    // computeProofStampKey parity with normalizeCoveragePolicy (freshbrew + omitted maxDropPp)
    const { computeProofStampKey } = await import(GATE_RESUME_URL);
    const keyPlain25 = computeProofStampKey({
      treeHash: "t1",
      gateId: "unit",
      coveragePolicy: { baseline: 80, metric: "line", maxDropPp: 2.5, freshbrew: false },
    });
    const keyFreshbrewExplicit = computeProofStampKey({
      treeHash: "t1",
      gateId: "unit",
      coveragePolicy: { baseline: 80, metric: "line", maxDropPp: 2.5, freshbrew: true },
    });
    const keyFreshbrewImplicit = computeProofStampKey({
      treeHash: "t1",
      gateId: "unit",
      coveragePolicy: { baseline: 80, metric: "line", freshbrew: true },
    });
    assert.notEqual(keyPlain25, keyFreshbrewExplicit, "freshbrew flag must distinguish proof stamp key");
    assert.equal(keyFreshbrewExplicit, keyFreshbrewImplicit, "omitted maxDropPp under freshbrew must normalize to 2.5");

    // Invalid coverage flag values exit 2
    assert.equal(
      runNodeScript(GATE_RESUME, ["--resume-plan", "--baseline-coverage", "105"]).status,
      2,
    );
    assert.equal(
      runNodeScript(GATE_RESUME, ["--resume-plan", "--coverage-metric", "statement"]).status,
      2,
    );
    assert.equal(
      runNodeScript(GATE_RESUME, ["--resume-plan", "--max-drop-pp", "9.9"]).status,
      2,
    );
  });
});

// ============================================================================
// C-14 / C-15 / C-74: .gate-plan.json strict schema, additive docsPatterns, isDocsPath
// ============================================================================

test("C-14/C-15/C-74: validateGatePlanConfig rejects unknown keys & empty tiers, docsPatterns is additive, and isDocsPath denies Dockerfile.*/.env*/Makefile.*/script-iac/skills-refs", async () => {
  const { validateGatePlanConfig, isDocsPath } = await import(GATE_RESUME_URL);

  // 1. Unknown top-level keys and empty tiers: {} fail validation (exit 2 via CLI too)
  assert.throws(
    () => validateGatePlanConfig({ baseRef: "main", unknownKey: true, tiers: { unit: ["^src/"] } }),
    /unknown/i,
  );
  assert.throws(
    () => validateGatePlanConfig({ baseRef: "main", tiers: {} }),
    /tiers/i,
  );
  // Passing control: valid config with all 4 allowed keys
  const validCompiled = validateGatePlanConfig({
    baseRef: "main",
    docsPatterns: ["^guides/"],
    globalEscalation: ["^package\\.json$"],
    tiers: { unit: ["^src/"] },
  });
  assert.equal(validCompiled.tiers.length, 1);

  // 2. isDocsPath denies Dockerfile.*, .env*, Makefile.*, .ps1/.bat/.cmd/.mk/.tf/.hcl/.nix, and skills/**/references/*.md
  const broadPatterns = [/.*/];
  for (const denied of [
    "Dockerfile.prod",
    "deploy/Dockerfile.dev",
    ".env",
    ".env.local",
    "apps/api/.env.production",
    "Makefile.ci",
    "build/Makefile.inc",
    "scripts/deploy.ps1",
    "scripts/run.bat",
    "scripts/run.cmd",
    "build/rules.mk",
    "infra/main.tf",
    "infra/vars.hcl",
    "flake.nix",
    "skills/harness-gating/SKILL.md",
    "skills/harness-gating/references/archetype-tier-design.md",
    "AGENTS.md",
    "CLAUDE.md",
  ]) {
    assert.equal(isDocsPath(denied, broadPatterns), false, `Expected isDocsPath("${denied}") === false`);
  }
  // Passing controls remain passive docs
  assert.equal(isDocsPath("README.md"), true);
  assert.equal(isDocsPath("docs/guide.md"), true);

  // 3. End-to-end --plan: unknown key & empty tiers exit 2; custom docsPatterns is ADDITIVE with DEFAULT_DOCS_PATTERNS
  withTempDir("w2-c14-c15-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "src/app.ts"), "export const a = 1;\n", "utf8");
    writeFileSync(join(dir, "README.md"), "# Demo\n", "utf8");
    writeFileSync(join(dir, "docs/diagram.svg"), "<svg/>\n", "utf8");
    writeFileSync(
      join(dir, ".gate-plan.json"),
      JSON.stringify({
        baseRef: "main",
        docsPatterns: ["^docs/.*\\.svg$"],
        tiers: { unit: ["^src/"], e2e: ["^e2e/"] },
      }),
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    // CLI unknown key -> exit 2
    const badKeyPath = join(dir, "bad-key.json");
    writeFileSync(badKeyPath, JSON.stringify({ baseRef: "main", extra: 1, tiers: { unit: ["^src/"] } }), "utf8");
    assert.equal(
      runNodeScript(GATE_RESUME, ["--plan", "--repo", dir, "--config", badKeyPath, "--format", "json"]).status,
      2,
    );
    rmSync(badKeyPath, { force: true });

    // CLI empty tiers: {} -> exit 2
    const emptyTiersPath = join(dir, "empty-tiers.json");
    writeFileSync(emptyTiersPath, JSON.stringify({ baseRef: "main", tiers: {} }), "utf8");
    assert.equal(
      runNodeScript(GATE_RESUME, ["--plan", "--repo", dir, "--config", emptyTiersPath, "--format", "json"]).status,
      2,
    );
    rmSync(emptyTiersPath, { force: true });

    // Additive docsPatterns: editing README.md stays docsOnly=true even though docsPatterns only lists ^docs/.*\.svg$!
    git(dir, "checkout", "-q", "-b", "edit-readme");
    writeFileSync(join(dir, "README.md"), "# Demo v2\n", "utf8");
    git(dir, "add", "README.md");
    git(dir, "commit", "-m", "update readme");
    const readmePlan = parseJsonStdout(
      runNodeScript(GATE_RESUME, ["--plan", "--repo", dir, "--format", "json"]),
    );
    assert.equal(readmePlan.docsOnly, true, "Custom docsPatterns must be additive with DEFAULT_DOCS_PATTERNS");
    assert.deepEqual(readmePlan.selectedTiers, []);
    assert.equal(readmePlan.escalated, false);

    // Custom pattern ^docs/.*\.svg$ ALSO still works
    git(dir, "checkout", "-q", "-b", "edit-svg", "main");
    writeFileSync(join(dir, "docs/diagram.svg"), "<svg><circle/></svg>\n", "utf8");
    git(dir, "add", "docs/diagram.svg");
    git(dir, "commit", "-m", "update svg");
    const svgPlan = parseJsonStdout(
      runNodeScript(GATE_RESUME, ["--plan", "--repo", dir, "--format", "json"]),
    );
    assert.equal(svgPlan.docsOnly, true);
    assert.deepEqual(svgPlan.selectedTiers, []);
  });
});

// ============================================================================
// C-16 (gate-resume): JUnit XML <testsuite name> qualification & unclosed tags
// ============================================================================

test("C-16 (gate-resume): parseJunitXml qualifies missing classname with enclosing <testsuite name> and rejects unclosed <failure>/<error>/<skipped>", async () => {
  const { parseJunitXml } = await import(GATE_RESUME_URL);

  // Qualifying testcase lacking classname with innermost non-empty <testsuite name>
  const parsed = parseJunitXml(`<?xml version="1.0"?>
<testsuites>
  <testsuite name="suiteA">
    <testcase name="validates_input" time="0.1" />
    <testcase classname="" name="empty_classname" time="0.2" />
    <testcase classname="explicit.Class" name="keeps_classname" time="0.3" />
  </testsuite>
  <testsuite name="suiteB">
    <testsuite name="">
      <testcase name="inherits_outer_suite" time="0.4" />
    </testsuite>
    <testcase name="validates_input" time="0.5" />
  </testsuite>
</testsuites>`);
  assert.deepEqual(
    parsed.map((tc) => tc.id),
    [
      "suiteA::validates_input",
      "suiteA::empty_classname",
      "explicit.Class::keeps_classname",
      "suiteB::inherits_outer_suite",
      "suiteB::validates_input",
    ],
  );

  // Reject unclosed <failure>, <error>, <skipped> on </testcase> and EOF
  for (const badXml of [
    `<testsuite name="s"><testcase name="t"><failure>unclosed</testcase></testsuite>`,
    `<testsuite name="s"><testcase name="t"><error>unclosed</testcase></testsuite>`,
    `<testsuite name="s"><testcase name="t"><skipped>unclosed</testcase></testsuite>`,
    `<testsuite name="s"><testcase name="t"><skipped>unclosed at eof`,
  ]) {
    assert.throws(() => parseJunitXml(badXml), /unclosed/i, `Expected throw for: ${badXml}`);
  }

  // Passing control: properly closed <skipped>body</skipped> and self-closing <skipped />
  const validSkipped = parseJunitXml(
    `<testsuite name="s"><testcase name="t1"><skipped>reason</skipped></testcase><testcase name="t2"><skipped /></testcase></testsuite>`,
  );
  assert.deepEqual(
    validSkipped.map((c) => ({ id: c.id, status: c.status })),
    [
      { id: "s::t1", status: "skipped" },
      { id: "s::t2", status: "skipped" },
    ],
  );
});

// ============================================================================
// C-18: withGateStateLock inode guard, releaseStateLock owner check, foreign-host safety
// ============================================================================

test("C-18: withGateStateLock guards release by inode+owner+token and refuses foreign-host age reclamation", async () => {
  const { withGateStateLock } = await import(GATE_RESUME_URL);

  await withTempDirAsync("w2-c18-lock-", async (dir) => {
    const stateFile = join(dir, ".gate-state.json");
    const lockDir = `${stateFile}.lock`;

    // 1. If lockDir is replaced with a fresh lockDir (no owner.json yet -> owner===null, different inode),
    //    our finally releaseStateLock MUST NOT delete the new holder's lockDir!
    await withGateStateLock(stateFile, async () => {
      rmSync(lockDir, { recursive: true, force: true });
      mkdirSync(lockDir);
      // Leave owner.json absent (owner === null) simulating a brand new acquirer mid-mkdir!
    });
    assert.equal(existsSync(lockDir), true, "releaseStateLock must NOT delete a lockDir with owner===null / different inode");
    rmSync(lockDir, { recursive: true, force: true });

    // 2. If lockDir is replaced by a foreign-host owner, releaseStateLock MUST NOT delete it!
    await withGateStateLock(stateFile, async () => {
      writeFileSync(
        join(lockDir, "owner.json"),
        JSON.stringify({
          pid: process.pid,
          hostname: "other-host.invalid",
          token: "foreign-tok",
          acquiredAtMs: Date.now(),
        }),
        "utf8",
      );
    });
    assert.equal(existsSync(lockDir), true, "releaseStateLock must NOT delete foreign-host lockDir");
    rmSync(lockDir, { recursive: true, force: true });

    // 3. Foreign-host lock MUST NOT be reclaimed merely by stale age (fail closed!)
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(
      join(lockDir, "owner.json"),
      JSON.stringify({
        pid: 12345,
        hostname: "remote-host.invalid",
        token: "remote-tok",
        acquiredAtMs: Date.now() - 600_000,
      }),
      "utf8",
    );
    await assert.rejects(
      () =>
        withGateStateLock(
          stateFile,
          async () => {
            assert.fail("Must not reclaim foreign-host lock by age");
          },
          { timeoutMs: 200, staleMs: 50 },
        ),
      /foreign|host-local/i,
    );
    assert.equal(existsSync(join(lockDir, "owner.json")), true, "Foreign lock must stay intact");
    rmSync(lockDir, { recursive: true, force: true });

    // 4. Passing control: stale dead local PID lock IS still atomically reclaimed and cleaned up
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(
      join(lockDir, "owner.json"),
      JSON.stringify({
        pid: 999_999_999,
        hostname: hostname(),
        token: "dead-local",
        acquiredAtMs: Date.now(),
      }),
      "utf8",
    );
    let entered = false;
    await withGateStateLock(stateFile, async () => {
      entered = true;
    });
    assert.equal(entered, true);
    assert.equal(existsSync(lockDir), false);
  });
});

// ============================================================================
// C-20: computeWorkingTreeDigest subdir gitignored .env* & Git submodules
// ============================================================================

test("C-20: computeWorkingTreeDigest folds subdirectory gitignored .env* files (skipping DIGEST_SKIP_DIRS) and Git submodule commits/dirty state", async () => {
  const { computeWorkingTreeDigest } = await import(GATE_RESUME_URL);

  withTempDir("w2-c20-env-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "services/billing"), { recursive: true });
    mkdirSync(join(dir, "dist/nested"), { recursive: true });
    writeFileSync(join(dir, ".gitignore"), ".env*\ndist/\n", "utf8");
    writeFileSync(join(dir, "services/billing/app.mjs"), "export const x = 1;\n", "utf8");
    writeFileSync(join(dir, "services/billing/.env.local"), "SECRET=v1\n", "utf8");
    writeFileSync(join(dir, "dist/nested/.env.local"), "IGNORED=1\n", "utf8");
    git(dir, "add", ".gitignore", "services/billing/app.mjs");
    git(dir, "commit", "-m", "init");

    const baseOpts = {
      repoDir: dir,
      stepId: "unit:billing",
      argv: ["node", "--test"],
      hostFingerprint: "host-a",
      inputPaths: ["services/billing/app.mjs"],
    };

    const d1 = computeWorkingTreeDigest(baseOpts);
    assert.ok(
      d1.globalFilesIncluded.includes("services/billing/.env.local"),
      `Expected services/billing/.env.local in globalFilesIncluded, got: ${d1.globalFilesIncluded.join(", ")}`,
    );
    assert.equal(
      d1.globalFilesIncluded.includes("dist/nested/.env.local"),
      false,
      "Files under DIGEST_SKIP_DIRS (dist/) must stay excluded",
    );

    // Editing subdir gitignored .env.local MUST invalidate digest
    writeFileSync(join(dir, "services/billing/.env.local"), "SECRET=v2\n", "utf8");
    const d2 = computeWorkingTreeDigest(baseOpts);
    assert.notEqual(d2.digest, d1.digest);

    // Passing control: editing dist/nested/.env.local does NOT change digest
    writeFileSync(join(dir, "dist/nested/.env.local"), "IGNORED=2\n", "utf8");
    const d3 = computeWorkingTreeDigest(baseOpts);
    assert.equal(d3.digest, d2.digest);
  });

  // Submodule commit & dirty worktree invalidation
  withTempDir("w2-c20-submod-", (rootDir) => {
    const subOrigin = join(rootDir, "sub-origin");
    const mainRepo = join(rootDir, "main-repo");
    mkdirSync(subOrigin, { recursive: true });
    mkdirSync(mainRepo, { recursive: true });

    initGitRepo(subOrigin);
    writeFileSync(join(subOrigin, "lib.txt"), "sub-v1\n", "utf8");
    git(subOrigin, "add", ".");
    git(subOrigin, "commit", "-m", "sub init");

    initGitRepo(mainRepo);
    writeFileSync(join(mainRepo, "index.mjs"), "export const m = 1;\n", "utf8");
    git(mainRepo, "add", ".");
    git(mainRepo, "commit", "-m", "main init");
    git(mainRepo, "-c", "protocol.file.allow=always", "submodule", "add", subOrigin, "libs/sub");
    git(mainRepo, "commit", "-m", "add submodule");

    const baseOpts = {
      repoDir: mainRepo,
      stepId: "unit",
      argv: ["node", "--test"],
      hostFingerprint: "host-a",
      inputPaths: ["index.mjs"],
    };

    const dClean = computeWorkingTreeDigest(baseOpts);

    // 1. Dirtying a file inside the submodule invalidates digest
    writeFileSync(join(mainRepo, "libs/sub/lib.txt"), "sub-dirty-v1\n", "utf8");
    const dDirty1 = computeWorkingTreeDigest(baseOpts);
    assert.notEqual(dDirty1.digest, dClean.digest, "Dirty submodule file must invalidate digest");

    // Second dirty edit inside submodule also changes digest
    writeFileSync(join(mainRepo, "libs/sub/lib.txt"), "sub-dirty-v2\n", "utf8");
    const dDirty2 = computeWorkingTreeDigest(baseOpts);
    assert.notEqual(dDirty2.digest, dDirty1.digest, "Subsequent dirty edit inside submodule must change digest");

    // 2. Committing inside the submodule (checked-out SHA != gitlink SHA) invalidates digest vs clean
    git(join(mainRepo, "libs/sub"), "add", "lib.txt");
    git(join(mainRepo, "libs/sub"), "commit", "-m", "sub commit 2");
    const dSubCommit = computeWorkingTreeDigest(baseOpts);
    assert.notEqual(dSubCommit.digest, dClean.digest, "Submodule HEAD change must invalidate digest");

    // 3. Staging updated gitlink SHA in superproject changes digest vs clean
    git(mainRepo, "add", "libs/sub");
    const dGitlinkUpdated = computeWorkingTreeDigest(baseOpts);
    assert.notEqual(dGitlinkUpdated.digest, dClean.digest, "Updated gitlink SHA must invalidate digest");
  });
});

// ============================================================================
// C-21: verifyShardCompleteness empty plannedTests fail-closed
// ============================================================================

test("C-21: verifyShardCompleteness fails closed with empty_planned_tests unless allowEmptyPlan=true", async () => {
  const { verifyShardCompleteness } = await import(GATE_RESUME_URL);

  withTempDir("w2-c21-", (dir) => {
    const emptyJunit = join(dir, "empty.xml");
    writeFileSync(emptyJunit, `<testsuite name="s"></testsuite>\n`, "utf8");

    // Counterexample: empty plannedTests fails closed
    const failRes = verifyShardCompleteness({
      plannedTests: [],
      junitFiles: [emptyJunit],
      shardExitCodes: [0],
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.reason, "empty_planned_tests");

    // Passing control: explicit allowEmptyPlan: true allows empty plan
    const optInRes = verifyShardCompleteness({
      plannedTests: [],
      junitFiles: [emptyJunit],
      shardExitCodes: [0],
      allowEmptyPlan: true,
    });
    assert.equal(optInRes.ok, true);
    assert.equal(optInRes.reason, null);
  });
});

// ============================================================================
// C-22 (gate-resume): indeterminate merge-base fails closed to all tiers
// ============================================================================

test("C-22 (gate-resume): indeterminate merge-base (unrelated histories) sets indeterminateScope=true, docsOnly=false, escalationReason=indeterminate_merge_base", () => {
  withTempDir("w2-c22-plan-", (dir) => {
    initGitRepo(dir);
    writeFileSync(join(dir, "README.md"), "# Base\n", "utf8");
    writeFileSync(
      join(dir, ".gate-plan.json"),
      JSON.stringify({
        baseRef: "main",
        tiers: { unit: ["^src/"], e2e: ["^e2e/"] },
      }),
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "main base");

    // Create an orphan branch with NO common ancestor whose only diff against main is README.md
    git(dir, "checkout", "--orphan", "unrelated-pr");
    writeFileSync(join(dir, "README.md"), "# Unrelated docs edit\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "orphan commit");

    const planRes = runNodeScript(GATE_RESUME, [
      "--plan",
      "--repo",
      dir,
      "--base",
      "main",
      "--format",
      "json",
    ]);
    assert.equal(planRes.status, 0, planRes.stderr);
    const plan = parseJsonStdout(planRes);
    assert.equal(plan.indeterminateScope, true);
    assert.equal(plan.docsOnly, false);
    assert.equal(plan.escalated, true);
    assert.equal(plan.escalationReason, "indeterminate_merge_base");
    assert.deepEqual(plan.selectedTiers, ["unit", "e2e"]);

    // Passing control: normal descendant branch editing only README.md still reports docsOnly=true
    git(dir, "checkout", "-q", "-b", "normal-docs", "main");
    writeFileSync(join(dir, "README.md"), "# Normal docs edit\n", "utf8");
    git(dir, "add", "README.md");
    git(dir, "commit", "-m", "docs only");
    const normalPlan = parseJsonStdout(
      runNodeScript(GATE_RESUME, ["--plan", "--repo", dir, "--base", "main", "--format", "json"]),
    );
    assert.equal(normalPlan.docsOnly, true);
    assert.equal(normalPlan.escalated, false);
    assert.deepEqual(normalPlan.selectedTiers, []);
  });
});

// ============================================================================
// C-23 / C-24 / C-36: Stage 1 pytest/go/playwright & nextest exit 5
// ============================================================================

test("C-23/C-24/C-36: Stage 1 prefers pytest cache / resolves dotted classname / sanitizes -k, Go never emits *_test.go, Playwright fails closed on missing project metadata, nextest exit 5 widens", async () => {
  const { buildStage1Plan, isPlaywrightLastFailedFileNonEmpty, evaluateStage1Exit } =
    await import(GATE_RESUME_URL);

  // 1. pytest: prefers --lf --lfnf=none -x when valid pytest cache exists (even when failedTests are parametrized)
  withTempDir("w2-c23-pytest-", (dir) => {
    mkdirSync(join(dir, "tests"), { recursive: true });
    writeFileSync(join(dir, "tests/test_calc.py"), "def test_add(): pass\n", "utf8");
    const cacheDir = join(dir, ".pytest_cache/v/cache");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      join(cacheDir, "lastfailed"),
      JSON.stringify({ "tests/test_calc.py::test_add[1-2]": true }),
      "utf8",
    );

    const withCache = buildStage1Plan({
      failedTests: [
        { runner: "pytest", classname: "tests.test_calc", name: "test_add[1-2]", testId: "tests.test_calc::test_add[1-2]" },
      ],
      repoDir: dir,
    });
    assert.equal(withCache.plans[0].mode, "native-last-failed");
    assert.deepEqual(withCache.plans[0].commands, [["pytest", "--lf", "--lfnf=none", "-x"]]);
    assert.deepEqual(withCache.plans[0].widenOnExitCodes, [5]);

    // Without pytest cache: resolves dotted classname to existing .py node ID under repoDir!
    rmSync(join(dir, ".pytest_cache"), { recursive: true, force: true });
    const resolvedDotted = buildStage1Plan({
      failedTests: [
        { runner: "pytest", classname: "tests.test_calc", name: "test_add[1-2]", testId: "tests.test_calc::test_add[1-2]" },
        { runner: "pytest", classname: "tests.test_calc.TestSuite", name: "test_mul[a-b]", testId: "tests.test_calc.TestSuite::test_mul[a-b]" },
      ],
      repoDir: dir,
    });
    assert.deepEqual(resolvedDotted.plans[0].commands, [
      [
        "pytest",
        "tests/test_calc.py::test_add[1-2]",
        "tests/test_calc.py::TestSuite::test_mul[a-b]",
        "-x",
      ],
    ]);

    // When .py file does NOT exist: -k strips [...] parametrization suffixes and never emits invalid syntax!
    const fallbackK = buildStage1Plan({
      failedTests: [
        { runner: "pytest", classname: "missing.mod", name: "test_add[1-2]", testId: "missing.mod::test_add[1-2]" },
        { runner: "pytest", classname: "missing.mod", name: "test_sub[x+y=3]", testId: "missing.mod::test_sub[x+y=3]" },
      ],
      repoDir: dir,
    });
    assert.equal(fallbackK.plans[0].mode, "keyword-filter");
    assert.deepEqual(fallbackK.plans[0].commands, [
      ["pytest", "-k", "test_add or test_sub", "-x"],
    ]);
  });

  // 2. Go: resolves package path from packageName/classname/dirname(file), NEVER emits bare *_test.go
  const goFromFiles = buildStage1Plan({
    failedTests: [
      { runner: "go", file: "pkg/auth/auth_test.go", name: "TestToken", testId: "pkg/auth/auth_test.go::TestToken" },
      { runner: "go", file: "root_test.go", name: "TestRoot", testId: "root_test.go::TestRoot" },
      { runner: "go", classname: "github.com/acme/app/billing", file: "billing/bill_test.go", name: "TestTax", testId: "github.com/acme/app/billing::TestTax" },
    ],
  });
  for (const argv of goFromFiles.plans[0].commands) {
    assert.equal(
      argv.some((tok) => tok.endsWith(".go")),
      false,
      `Go Stage 1 must never emit bare .go file paths: ${JSON.stringify(argv)}`,
    );
  }
  assert.deepEqual(goFromFiles.plans[0].commands, [
    ["go", "test", "-json", "-count=1", "-failfast", "./pkg/auth", "-run", "^TestToken$"],
    ["go", "test", "-json", "-count=1", "-failfast", ".", "-run", "^TestRoot$"],
    ["go", "test", "-json", "-count=1", "-failfast", "github.com/acme/app/billing", "-run", "^TestTax$"],
  ]);

  // 3. Playwright: fails closed when expectedProject is provided and .last-run.json has NO project metadata
  withTempDir("w2-c24-pw-", (dir) => {
    const noMetaLf = join(dir, "last-run-no-proj.json");
    writeFileSync(noMetaLf, JSON.stringify({ status: "failed", failedTests: ["id-1"] }), "utf8");
    const matchingMetaLf = join(dir, "last-run-proj.json");
    writeFileSync(
      matchingMetaLf,
      JSON.stringify({ status: "failed", project: "chromium", failedTests: ["id-1"] }),
      "utf8",
    );

    // Counterexample: expectedProject given, no project metadata in JSON -> MUST return false (fail closed)
    assert.equal(isPlaywrightLastFailedFileNonEmpty(noMetaLf, "chromium"), false);
    assert.equal(isPlaywrightLastFailedFileNonEmpty(noMetaLf, { project: "chromium" }), false);

    // Passing controls: no expectedProject -> true; matching project metadata -> true
    assert.equal(isPlaywrightLastFailedFileNonEmpty(noMetaLf), true);
    assert.equal(isPlaywrightLastFailedFileNonEmpty(matchingMetaLf, "chromium"), true);

    const pwFailClosed = buildStage1Plan({
      failedTests: [{ runner: "playwright", file: "e2e/login.spec.ts", testId: "e2e/login.spec.ts::logs in" }],
      playwrightLastFailedFile: noMetaLf,
      playwrightProject: "chromium",
    });
    assert.equal(pwFailClosed.plans[0].commands[0].includes("--last-failed"), false);
    assert.ok(pwFailClosed.plans[0].warnings.includes("playwright_last_failed_project_mismatch"));
  });

  // 4. nextest exit 5 (RERUN_TESTS_OUTSTANDING) widens cleanly alongside pytest exit 5
  const nextestExit5 = evaluateStage1Exit({
    runner: "nextest",
    exitCode: 5,
    executedTests: 1,
    minExpectedTests: 1,
  });
  assert.equal(nextestExit5.ok, false);
  assert.equal(nextestExit5.action, "widen");
  assert.equal(nextestExit5.widenToFullSuite, true);
  assert.equal(nextestExit5.exitCode, 5);
  assert.match(nextestExit5.reason, /nextest/i);

  // Passing control: nextest exit 0 with executedTests >= 1 proceeds to stage 2
  const nextestOk = evaluateStage1Exit({
    runner: "nextest",
    exitCode: 0,
    executedTests: 2,
    minExpectedTests: 1,
  });
  assert.equal(nextestOk.ok, true);
  assert.equal(nextestOk.action, "proceed_stage2");
});

// ============================================================================
// C-73 / C-90: LPT break-even + marginal savings & missedFullRuns on partial CLI runs
// ============================================================================

test("C-73/C-90: computeLptShards aligns breakEvenMet with minBreakEvenDuration & requires >= bootSec marginal gain; CLI partial --update-durations does not increment missedFullRuns", async () => {
  const { computeLptShards } = await import(GATE_RESUME_URL);

  // 1. Marginal gain < bootSec must NOT add an extra shard (100s + 0.01s with bootSec=10 saves only 0.01s!)
  const tinySaving = computeLptShards({
    tests: ["t_big", "t_tiny"],
    durations: { t_big: 100, t_tiny: 0.01 },
    shards: 2,
    bootSec: 10,
  });
  assert.equal(tinySaving.effectiveShards, 1, "Must not add a shard for 0.01s savings when bootSec=10");
  assert.equal(tinySaving.breakEvenMet, false);

  // 2. Break-even consistency: when totalDuration=30, requestedShards=4, bootSec=5 -> effectiveShards=3,
  //    minBreakEvenDuration reflects effectiveShards (2*3*5=30 <= totalDuration) so breakEvenMet=true is consistent!
  const aligned = computeLptShards({
    tests: ["t1", "t2", "t3"],
    durations: { t1: 10, t2: 10, t3: 10 },
    shards: 4,
    bootSec: 5,
  });
  assert.equal(aligned.effectiveShards, 3);
  assert.equal(aligned.breakEvenMet, true);
  assert.ok(
    aligned.totalDuration >= aligned.minBreakEvenDuration,
    `breakEvenMet=true must satisfy totalDuration (${aligned.totalDuration}) >= minBreakEvenDuration (${aligned.minBreakEvenDuration})`,
  );

  // 3. C-90: CLI --update-durations with partial --tests-file (WITHOUT --full-run) must NOT increment missedFullRuns or prune untouched tests
  withTempDir("w2-c90-ewma-", (dir) => {
    const durFile = join(dir, "durations.json");
    const subsetFile = join(dir, "subset.txt");
    const fullListFile = join(dir, "all.txt");
    const junitFile = join(dir, "partial.xml");

    writeFileSync(
      durFile,
      JSON.stringify({
        schemaVersion: 1,
        durations: { "pkg::t1": 10, "pkg::untouched": 20 },
        missedFullRuns: {},
      }),
      "utf8",
    );
    writeFileSync(subsetFile, "pkg::t1\n", "utf8");
    writeFileSync(fullListFile, "pkg::t1\n", "utf8");
    writeFileSync(
      junitFile,
      `<testsuite><testcase classname="pkg" name="t1" time="10" /></testsuite>\n`,
      "utf8",
    );

    // Run 4 partial runs with --tests-file subset.txt (NO --full-run)
    for (let i = 0; i < 4; i += 1) {
      const res = runNodeScript(GATE_RESUME, [
        "--update-durations",
        "--durations-file",
        durFile,
        "--tests-file",
        subsetFile,
        "--junit-file",
        junitFile,
        "--format",
        "json",
      ]);
      assert.equal(res.status, 0, res.stderr);
      const data = parseJsonStdout(res);
      assert.deepEqual(data.prunedKeys, []);
      assert.deepEqual(data.missedFullRuns, {});
      assert.equal(data.durations["pkg::untouched"], 20);
    }

    // Passing control: explicit --full-run DOES prune missing pkg::untouched
    const fullRes = runNodeScript(GATE_RESUME, [
      "--update-durations",
      "--durations-file",
      durFile,
      "--tests-file",
      fullListFile,
      "--junit-file",
      junitFile,
      "--full-run",
      "--format",
      "json",
    ]);
    assert.equal(fullRes.status, 0, fullRes.stderr);
    const fullData = parseJsonStdout(fullRes);
    assert.deepEqual(fullData.prunedKeys, ["pkg::untouched"]);
    assert.equal("pkg::untouched" in fullData.durations, false);
  });
});

// ============================================================================
// C-06 / C-07 / C-08 / C-16 / C-22 (floor-guard.mjs):
//   Git --base option injection, +++ hunk hijack, diff.mnemonicPrefix/noprefix,
//   JUnit <testsuite name> + unclosed child tags, indeterminate merge-base
// ============================================================================

test("C-06/C-07/C-08/C-22 (floor-guard): blocks --base option injection, +++ hunk hijack, diff.noprefix/mnemonicPrefix bypass, and indeterminate merge-base", () => {
  withTempDir("w2-fg-git-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "tests"), { recursive: true });
    writeFileSync(
      join(dir, "tests/counter.test.js"),
      `let count = 0;\ntest("counts", () => {\n  count += 1;\n});\n`,
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "base");
    const baseSha = git(dir, "rev-parse", "HEAD");

    // 1. C-06: Git option injection via --base (leading -, whitespace, NUL, non-existent ref) exits 2 and creates NO side-effect file
    const pwnFile = join(dir, "pwned.txt");
    for (const badBase of [
      `--output=${pwnFile}`,
      "-U99",
      "main --output=x",
      "main\tHEAD",
      "nonexistent-ref-xyz",
    ]) {
      const injRes = runNodeScript(FLOOR_GUARD, [
        "--repo",
        dir,
        `--base=${badBase}`,
        "--format",
        "json",
      ]);
      assert.equal(
        injRes.status,
        2,
        `Expected exit 2 for unsafe --base="${badBase}", got ${injRes.status} (${injRes.stdout}${injRes.stderr})`,
      );
      assert.equal(existsSync(pwnFile), false, `Option injection must not create ${pwnFile}`);
    }

    // 2. C-07: Added code starting with "++ /dev/null" (rendered as "+++ /dev/null" in unified diff!)
    //    MUST NOT hijack currentFile and hide subsequent it.skip(...)!
    writeFileSync(
      join(dir, "tests/counter.test.js"),
      `let count = 0;\ntest("counts", () => {\n  count += 1;\n  // next added lines start with ++ in diff:\n  ++ count;\n});\n/*\n++ /dev/null\n*/\nit.skip("hidden after +++ /dev/null", () => {});\n`,
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "add +++ /dev/null followed by skip");

    // 3. C-08: Force BOTH diff.mnemonicPrefix=true AND diff.noprefix=true in repo config!
    git(dir, "config", "diff.mnemonicPrefix", "true");
    git(dir, "config", "diff.noprefix", "true");

    const hijackRes = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--base",
      baseSha,
      "--format",
      "json",
    ]);
    assert.equal(hijackRes.status, 1, hijackRes.stdout + hijackRes.stderr);
    const hijackData = parseJsonStdout(hijackRes);
    assert.deepEqual(hijackData.tier2.scannedFiles, ["tests/counter.test.js"]);
    assert.equal(hijackData.tier2.findings.length, 1);
    assert.equal(hijackData.tier2.findings[0].token, ".skip(");

    // Also works with --working-tree when diff.mnemonicPrefix=true / diff.noprefix=true
    writeFileSync(
      join(dir, "tests/wt.test.js"),
      `/*\n++ /dev/null\n*/\ntest.only("wt skip under mnemonicPrefix", () => {});\n`,
      "utf8",
    );
    git(dir, "add", "tests/wt.test.js");
    const wtRes = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--working-tree",
      "--format",
      "json",
    ]);
    assert.equal(wtRes.status, 1, wtRes.stdout + wtRes.stderr);
    const wtData = parseJsonStdout(wtRes);
    assert.ok(
      wtData.tier2.findings.some((f) => f.file === "tests/wt.test.js" && f.token === ".only("),
      `Expected wt.test.js finding, got ${JSON.stringify(wtData.tier2.findings)}`,
    );

    // Passing control: clean commit on top of current HEAD passes exit 0 under mnemonicPrefix/noprefix
    git(dir, "reset", "--hard", "HEAD");
    const curHead = git(dir, "rev-parse", "HEAD");
    writeFileSync(join(dir, "tests/clean.test.js"), `test("clean", () => { expect(1).toBe(1); });\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "clean test");
    const cleanRes = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--base",
      curHead,
      "--format",
      "json",
    ]);
    assert.equal(cleanRes.status, 0, cleanRes.stdout + cleanRes.stderr);

    // 4. C-22 (floor-guard): indeterminate merge-base (unrelated orphan history) fails closed with exit 2
    git(dir, "checkout", "--orphan", "unrelated-branch");
    writeFileSync(join(dir, "tests/orphan.test.js"), `test("ok", () => {});\n`, "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "orphan");
    const noBaseRes = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--base",
      baseSha,
      "--format",
      "json",
    ]);
    assert.equal(
      noBaseRes.status,
      2,
      `Indeterminate merge-base must fail closed with exit 2, got ${noBaseRes.status} (${noBaseRes.stdout}${noBaseRes.stderr})`,
    );
    assert.match(noBaseRes.stderr, /merge-base|common ancestor/i);
  });
});

test("C-16 (floor-guard): JUnit parser qualifies missing classname with <testsuite name> and rejects unclosed <failure>/<error>/<skipped>", () => {
  withTempDir("w2-fg-junit-", (dir) => {
    const baseXml = join(dir, "base.xml");
    const headDropSuiteB = join(dir, "head-drop-b.xml");
    const headKeepBoth = join(dir, "head-keep-both.xml");

    writeFileSync(
      baseXml,
      `<testsuites>
  <testsuite name="suiteA"><testcase name="check" /></testsuite>
  <testsuite name="suiteB"><testcase name="check" /></testsuite>
</testsuites>\n`,
      "utf8",
    );
    // Drop suiteB::check while adding a second check to suiteA! Without suite qualification, counts/names would collide!
    writeFileSync(
      headDropSuiteB,
      `<testsuites>
  <testsuite name="suiteA"><testcase name="check" /><testcase name="check" /></testsuite>
  <testsuite name="suiteB"></testsuite>
</testsuites>\n`,
      "utf8",
    );
    writeFileSync(
      headKeepBoth,
      `<testsuites>
  <testsuite name="suiteA"><testcase name="check" /></testsuite>
  <testsuite name="suiteB"><testcase name="check" /></testsuite>
</testsuites>\n`,
      "utf8",
    );

    const dropRes = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      baseXml,
      "--head-report",
      headDropSuiteB,
      "--format",
      "json",
    ]);
    assert.equal(dropRes.status, 1, dropRes.stdout + dropRes.stderr);
    assert.deepEqual(parseJsonStdout(dropRes).tier1.droppedIds, ["suiteB::check"]);

    // Passing control
    const okRes = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      baseXml,
      "--head-report",
      headKeepBoth,
      "--format",
      "json",
    ]);
    assert.equal(okRes.status, 0, okRes.stdout + okRes.stderr);

    // Unclosed <failure>, <error>, <skipped> inside </testcase> or at EOF MUST exit 2
    for (const [label, badXml] of [
      ["unclosed failure before </testcase>", `<testsuite name="s"><testcase name="t"><failure>boom</testcase></testsuite>`],
      ["unclosed error before </testcase>", `<testsuite name="s"><testcase name="t"><error>boom</testcase></testsuite>`],
      ["unclosed skipped before </testcase>", `<testsuite name="s"><testcase name="t"><skipped>why</testcase></testsuite>`],
      ["unclosed failure at EOF", `<testsuite name="s"><testcase name="t"><failure>boom`],
    ]) {
      const badPath = join(dir, "bad.xml");
      writeFileSync(badPath, badXml, "utf8");
      const badRes = runNodeScript(FLOOR_GUARD, [
        "--base-report",
        baseXml,
        "--head-report",
        badPath,
        "--format",
        "json",
      ]);
      assert.equal(badRes.status, 2, `Expected exit 2 for ${label}, got ${badRes.status}`);
    }
  });
});

// ============================================================================
// C-27 / C-85: floor-guard Tier-2 language rules, JSX apostrophe, C/C++ prod FP, .test-d.ts
// ============================================================================

test("C-27/C-85: JS/TS option-todo/only/quoted-skip, fails/failing, TS generics, JSX apostrophes, Python/Go/Swift/C++ rules, and .test-d.ts @ts-expect-error exemption", () => {
  withTempDir("w2-fg-tier2-", (dir) => {
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "tests"), { recursive: true });

    // 1. JS/TS: { todo: true }, { only: true }, { "skip": true }, { 'skip': true }, test.fails, it.failing, test.skip<Ctx>(...)
    const jsBad = join(dir, "tests/extended-skips.test.ts");
    writeFileSync(
      jsBad,
      `test("t1", { todo: true }, () => {});
test("t2", { only: true }, () => {});
test("t3", { "skip": true }, () => {});
test("t4", { 'skip': "flaky" }, () => {});
test.fails("t5", () => {});
it.failing("t6", () => {});
test.skip<Ctx>("t7", () => {});
it.only<{ a: () => number }>("t8", () => {});
test("clean-false", { todo: false, only: false, "skip": false }, () => {});
`,
      "utf8",
    );
    const jsBadRes = runNodeScript(FLOOR_GUARD, ["--repo", dir, "--files", "tests/extended-skips.test.ts", "--format", "json"]);
    assert.equal(jsBadRes.status, 1, jsBadRes.stdout + jsBadRes.stderr);
    const jsLines = parseJsonStdout(jsBadRes)
      .tier2.findings.map((f) => f.line)
      .sort((a, b) => a - b);
    assert.deepEqual(jsLines, [1, 2, 3, 4, 5, 6, 7, 8]);

    // 2. JSX text apostrophes on .tsx/.jsx MUST NOT blind subsequent skips
    const tsxBad = join(dir, "tests/apostrophe.test.tsx");
    writeFileSync(
      tsxBad,
      `render(<div>It's ok</div>); test.skip("after jsx apostrophe", () => {});
const ui = <section>Don't panic {it.only("inside jsx expr after apostrophe", () => {})}</section>;
const ok = <Btn onClick={(x) => x > 1} label="It's fine">We're ready</Btn>;
`,
      "utf8",
    );
    const tsxRes = runNodeScript(FLOOR_GUARD, ["--repo", dir, "--files", "tests/apostrophe.test.tsx", "--format", "json"]);
    assert.equal(tsxRes.status, 1, tsxRes.stdout + tsxRes.stderr);
    const tsxFindings = parseJsonStdout(tsxRes).tier2.findings.map((f) => ({ line: f.line, token: f.token }));
    assert.deepEqual(tsxFindings, [
      { line: 1, token: ".skip(" },
      { line: 2, token: ".only(" },
    ]);

    // 3. Python: pytest.xfail(, @unittest.expectedFailure, unittest.SkipTest
    const pyBad = join(dir, "tests/test_py_extra.py");
    writeFileSync(
      pyBad,
      `import pytest, unittest

def test_x():
    pytest.xfail("known bug")

@unittest.expectedFailure
def test_ef():
    assert False

def test_raise_skip():
    raise unittest.SkipTest("runtime")
`,
      "utf8",
    );
    const pyRes = runNodeScript(FLOOR_GUARD, ["--repo", dir, "--files", "tests/test_py_extra.py", "--format", "json"]);
    assert.equal(pyRes.status, 1, pyRes.stdout + pyRes.stderr);
    assert.deepEqual(
      parseJsonStdout(pyRes).tier2.findings.map((f) => f.line).sort((a, b) => a - b),
      [4, 6, 11],
    );

    // 4. Go: custom *testing.T parameter names in test & subtest signatures (with 0 FP on non-testing .Skip)
    const goCustom = join(dir, "tests/custom_handle_test.go");
    writeFileSync(
      goCustom,
      `package auth

import "testing"

func TestCustomHandle(check *testing.T) {
	check.Skip("custom param")
	check.Run("sub", func(subT *testing.T) {
		subT.Skipf("nested %s", "skip")
	})
}

func TestCleanCursor(t *testing.T) {
	rows := check.Skip(10)
	_ = cursor.Skip(20)
	_ = rows
}
`,
      "utf8",
    );
    const goRes = runNodeScript(FLOOR_GUARD, ["--repo", dir, "--files", "tests/custom_handle_test.go", "--format", "json"]);
    assert.equal(goRes.status, 1, goRes.stdout + goRes.stderr);
    assert.deepEqual(
      parseJsonStdout(goRes).tier2.findings.map((f) => f.line).sort((a, b) => a - b),
      [6, 8],
    );

    // 5. Swift: ConditionTrait.disabled(...) detected AND extended raw strings #+"..."#+ produce 0 FP
    const swiftBad = join(dir, "tests/TraitTests.swift");
    const swiftRawClean = join(dir, "tests/RawStringTests.swift");
    writeFileSync(
      swiftBad,
      `import Testing

@Test(ConditionTrait.disabled("tracked bug"))
func disabledViaTrait() {}

@Suite(Testing.ConditionTrait.disabled("suite bug"))
struct DisabledSuite {}
`,
      "utf8",
    );
    writeFileSync(
      swiftRawClean,
      `import Testing
let sample1 = #"@Test(.disabled("not real"))"#
let sample2 = ##"@Test(ConditionTrait.disabled("not real"))"##
let sample3 = #"""
@Test(.disabled)
"""#
`,
      "utf8",
    );
    const swiftBadRes = runNodeScript(FLOOR_GUARD, ["--repo", dir, "--files", "tests/TraitTests.swift", "--format", "json"]);
    assert.equal(swiftBadRes.status, 1, swiftBadRes.stdout + swiftBadRes.stderr);
    assert.deepEqual(
      parseJsonStdout(swiftBadRes).tier2.findings.map((f) => f.line).sort((a, b) => a - b),
      [3, 6],
    );
    const swiftCleanRes = runNodeScript(FLOOR_GUARD, ["--repo", dir, "--files", "tests/RawStringTests.swift", "--format", "json"]);
    assert.equal(swiftCleanRes.status, 0, swiftCleanRes.stdout + swiftCleanRes.stderr);
    assert.deepEqual(parseJsonStdout(swiftCleanRes).tier2.findings, []);

    // 6. C/C++: production header src/driver.h with DISABLED_IRQ & #define SKIP(x) produces 0 FP,
    //    while explicit TEST(..., DISABLED_Foo) in non-test file AND test files are still caught!
    const cppProd = join(dir, "src/driver.h");
    const cppProdGtest = join(dir, "src/inline_suite.cc");
    writeFileSync(
      cppProd,
      `#pragma once
enum Irq { DISABLED_IRQ = 0, ENABLED_IRQ = 1 };
#define SKIP(x) ((x)++)
`,
      "utf8",
    );
    writeFileSync(
      cppProdGtest,
      `TEST(DriverSuite, DISABLED_HardwareProbe) {}\n`,
      "utf8",
    );
    const cppProdRes = runNodeScript(FLOOR_GUARD, ["--repo", dir, "--files", "src/driver.h", "--format", "json"]);
    assert.equal(cppProdRes.status, 0, cppProdRes.stdout + cppProdRes.stderr);
    assert.deepEqual(parseJsonStdout(cppProdRes).tier2.findings, []);

    const cppGtestRes = runNodeScript(FLOOR_GUARD, ["--repo", dir, "--files", "src/inline_suite.cc", "--format", "json"]);
    assert.equal(cppGtestRes.status, 1, cppGtestRes.stdout + cppGtestRes.stderr);
    assert.equal(parseJsonStdout(cppGtestRes).tier2.findings[0].token, "DISABLED_");

    // 7. C-85: @ts-expect-error exempted in *.test-d.ts and *.test-d.tsx, STILL enforced in prod & normal tests,
    //    while @ts-ignore / @ts-nocheck stay enforced even in *.test-d.ts!
    const typeTestClean = join(dir, "tests/api.test-d.ts");
    const typeTestBadIgnore = join(dir, "tests/bad.test-d.tsx");
    const normalTestExpectErr = join(dir, "tests/normal.test.ts");
    writeFileSync(
      typeTestClean,
      `// @ts-expect-error negative type test asserting invalid arg fails compile
const x: number = "not a number";
`,
      "utf8",
    );
    writeFileSync(
      typeTestBadIgnore,
      `// @ts-expect-error allowed in test-d
const ok: number = "x";
// @ts-ignore still forbidden even in test-d!
const bad: number = "y";
`,
      "utf8",
    );
    writeFileSync(
      normalTestExpectErr,
      `// @ts-expect-error still forbidden in normal test files
const z: number = "nope";
`,
      "utf8",
    );
    assert.equal(
      runNodeScript(FLOOR_GUARD, ["--repo", dir, "--files", "tests/api.test-d.ts", "--format", "json"]).status,
      0,
    );
    const badTypeTestRes = runNodeScript(FLOOR_GUARD, ["--repo", dir, "--files", "tests/bad.test-d.tsx", "--format", "json"]);
    assert.equal(badTypeTestRes.status, 1);
    assert.deepEqual(
      parseJsonStdout(badTypeTestRes).tier2.findings.map((f) => ({ line: f.line, token: f.token })),
      [{ line: 3, token: "@ts-ignore" }],
    );
    const normalExpectRes = runNodeScript(FLOOR_GUARD, ["--repo", dir, "--files", "tests/normal.test.ts", "--format", "json"]);
    assert.equal(normalExpectRes.status, 1);
    assert.deepEqual(
      parseJsonStdout(normalExpectRes).tier2.findings.map((f) => ({ line: f.line, token: f.token })),
      [{ line: 1, token: "@ts-expect-error" }],
    );
  });
});

// ============================================================================
// C-74 & C-41: Scoped trailer precedence, linear wildcard (no ReDoS),
//   strict --allow-new-skips & --repo validation, and --quarantine-file
// ============================================================================

test("C-74: earlier unscoped Quality-change does not override later scoped trailer, linear wildcard has zero ReDoS, and --allow-new-skips / --repo validate strictly", () => {
  withTempDir("w2-fg-c74-", (dir) => {
    initGitRepo(dir);
    writeFileSync(join(dir, "f.txt"), "v0\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");
    const rangeBase = git(dir, "rev-parse", "HEAD");

    const baseCtrf = join(dir, "base.ctrf.json");
    const headDropBoth = join(dir, "head-drop-both.ctrf.json");
    const headDropT1 = join(dir, "head-drop-t1.ctrf.json");
    writeFileSync(
      baseCtrf,
      JSON.stringify({
        results: {
          tests: [
            { name: "suite::t1", status: "passed" },
            { name: "suite::t2", status: "passed" },
          ],
        },
      }),
      "utf8",
    );
    writeFileSync(
      headDropT1,
      JSON.stringify({ results: { tests: [{ name: "suite::t2", status: "passed" }] } }),
      "utf8",
    );
    writeFileSync(headDropBoth, JSON.stringify({ results: { tests: [] } }), "utf8");

    // Earlier commit has unscoped Quality-change:, later commit has scoped Quality-change(suite::t1):
    writeFileSync(join(dir, "f.txt"), "v1\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "chore: earlier commit\n\nQuality-change: broad earlier note");

    writeFileSync(join(dir, "f.txt"), "v2\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "refactor: narrow scope\n\nQuality-change(suite::t1): only t1 retired");

    // Dropping ONLY suite::t1 -> covered!
    const t1Ok = runNodeScript(FLOOR_GUARD, [
      "--repo",
      dir,
      "--base",
      rangeBase,
      "--base-report",
      baseCtrf,
      "--head-report",
      headDropT1,
      "--quality-change-trailer",
      "--format",
      "json",
    ]);
    assert.equal(t1Ok.status, 0, t1Ok.stdout + t1Ok.stderr);
    assert.equal(parseJsonStdout(t1Ok).tier1.qualityChangeScopeBound, true);

    // Dropping BOTH suite::t1 AND suite::t2 -> MUST FAIL because earlier unscoped MUST NOT override scoped suite::t1!
    const bothFail = runNodeScript(FLOOR_GUARD, [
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
    assert.equal(bothFail.status, 1, bothFail.stdout + bothFail.stderr);
    const bothData = parseJsonStdout(bothFail);
    assert.equal(bothData.tier1.qualityChangeScopeBound, true);
    assert.deepEqual(bothData.tier1.uncoveredDroppedIds, ["suite::t2"]);

    // Adversarial ReDoS wildcard pattern "a*a*a*...b" against "aaa...c" must finish linearly (< 1s)
    const redosBase = join(dir, "redos-base.ctrf.json");
    const redosHead = join(dir, "redos-head.ctrf.json");
    const evilId = `${"a".repeat(60)}c`;
    const evilPattern = `${"a*".repeat(25)}b`;
    writeFileSync(
      redosBase,
      JSON.stringify({ results: { tests: [{ name: evilId, status: "passed" }] } }),
      "utf8",
    );
    writeFileSync(redosHead, JSON.stringify({ results: { tests: [] } }), "utf8");
    writeFileSync(join(dir, "f.txt"), "v3\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", `chore: redos check\n\nQuality-change(${evilPattern}): evil glob`);
    const t0 = Date.now();
    const maxWildcardTimeoutMs = process.platform === "win32" ? 5_000 : 3_000;
    const maxWildcardMs = process.platform === "win32" ? 3_000 : 1_500;
    const redosRes = runNodeScript(
      FLOOR_GUARD,
      [
        "--repo",
        dir,
        "--base-report",
        redosBase,
        "--head-report",
        redosHead,
        "--quality-change-trailer",
        "--format",
        "json",
      ],
      { timeout: maxWildcardTimeoutMs },
    );
    const elapsedMs = Date.now() - t0;
    assert.equal(redosRes.status, 1, redosRes.stdout + redosRes.stderr);
    assert.ok(elapsedMs < maxWildcardMs, `Linear wildcard matcher took too long: ${elapsedMs}ms (>= ${maxWildcardMs}ms)`);

    // Strict --allow-new-skips validation (reject "", "   ", "0x10", "1e2", "+1", "-1") -> exit 2
    for (const badVal of ["", "   ", "0x10", "1e2", "+1", "-1", "1.5", " 2 "]) {
      const res = runNodeScript(FLOOR_GUARD, [
        "--repo",
        dir,
        "--base-report",
        baseCtrf,
        "--head-report",
        baseCtrf,
        "--allow-new-skips",
        badVal,
      ]);
      assert.equal(res.status, 2, `Expected exit 2 for --allow-new-skips="${badVal}", got ${res.status}`);
    }

    // Strict --repo validation (nonexistent path & file-not-dir) -> exit 2
    assert.equal(
      runNodeScript(FLOOR_GUARD, [
        "--repo",
        join(dir, "does-not-exist"),
        "--base-report",
        baseCtrf,
        "--head-report",
        baseCtrf,
      ]).status,
      2,
    );
    assert.equal(
      runNodeScript(FLOOR_GUARD, [
        "--repo",
        join(dir, "f.txt"),
        "--base-report",
        baseCtrf,
        "--head-report",
        baseCtrf,
      ]).status,
      2,
    );
  });
});

test("C-41: floor-guard --quarantine-file waives matching unexpired IDs, fails closed on expired or malformed entries, and reports activeQuarantines/expiredQuarantines", () => {
  const helpRes = runNodeScript(FLOOR_GUARD, ["--help"]);
  assert.equal(helpRes.status, 0, helpRes.stderr);
  assert.ok(helpRes.stdout.includes("--quarantine-file"));

  withTempDir("w2-fg-c41-", (dir) => {
    const baseCtrf = join(dir, "base.ctrf.json");
    const headDropQ = join(dir, "head-drop-q.ctrf.json");
    const headDropBoth = join(dir, "head-drop-both.ctrf.json");
    writeFileSync(
      baseCtrf,
      JSON.stringify({
        results: {
          tests: [
            { name: "auth::flaky_oauth", status: "passed" },
            { name: "billing::must_not_drop", status: "passed" },
          ],
        },
      }),
      "utf8",
    );
    writeFileSync(
      headDropQ,
      JSON.stringify({
        results: { tests: [{ name: "billing::must_not_drop", status: "passed" }] },
      }),
      "utf8",
    );
    writeFileSync(headDropBoth, JSON.stringify({ results: { tests: [] } }), "utf8");

    // 1. Passing control: unexpired valid quarantine waives ONLY matching test ID
    const validQ = join(dir, "quarantine-valid.json");
    writeFileSync(
      validQ,
      JSON.stringify([
        {
          id: "auth::flaky_oauth",
          ticket: "ISSUE-401",
          owner: "@alice",
          expires: "2099-12-31",
        },
      ]),
      "utf8",
    );
    const waivedRes = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      baseCtrf,
      "--head-report",
      headDropQ,
      "--quarantine-file",
      validQ,
      "--format",
      "json",
    ]);
    assert.equal(waivedRes.status, 0, waivedRes.stdout + waivedRes.stderr);
    const waivedData = parseJsonStdout(waivedRes);
    assert.equal(waivedData.ok, true);
    assert.equal(waivedData.activeQuarantines.length, 1);
    assert.equal(waivedData.activeQuarantines[0].id, "auth::flaky_oauth");
    assert.deepEqual(waivedData.expiredQuarantines, []);

    // Non-quarantined dropped test MUST STILL FAIL!
    const partialFailRes = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      baseCtrf,
      "--head-report",
      headDropBoth,
      "--quarantine-file",
      validQ,
      "--format",
      "json",
    ]);
    assert.equal(partialFailRes.status, 1, partialFailRes.stdout + partialFailRes.stderr);
    const partialData = parseJsonStdout(partialFailRes);
    assert.equal(partialData.ok, false);
    assert.ok(partialData.errors.some((e) => e.includes("billing::must_not_drop")));

    // 2. Expired quarantine entry MUST fail closed (exit 1) and report expiredQuarantines
    const expiredQ = join(dir, "quarantine-expired.json");
    writeFileSync(
      expiredQ,
      JSON.stringify([
        {
          id: "auth::flaky_oauth",
          ticket: "ISSUE-401",
          owner: "@alice",
          expires: "2020-01-01",
        },
      ]),
      "utf8",
    );
    const expiredRes = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      baseCtrf,
      "--head-report",
      headDropQ,
      "--quarantine-file",
      expiredQ,
      "--format",
      "json",
    ]);
    assert.equal(expiredRes.status, 1, expiredRes.stdout + expiredRes.stderr);
    const expiredData = parseJsonStdout(expiredRes);
    assert.equal(expiredData.ok, false);
    assert.deepEqual(expiredData.activeQuarantines, []);
    assert.equal(expiredData.expiredQuarantines.length, 1);
    assert.equal(expiredData.expiredQuarantines[0].id, "auth::flaky_oauth");

    // Even when 0 tests are dropped, expired quarantine entry MUST still fail closed!
    const expiredNoDropRes = runNodeScript(FLOOR_GUARD, [
      "--base-report",
      baseCtrf,
      "--head-report",
      baseCtrf,
      "--quarantine-file",
      expiredQ,
      "--format",
      "json",
    ]);
    assert.equal(expiredNoDropRes.status, 1, expiredNoDropRes.stdout + expiredNoDropRes.stderr);

    // 3. Malformed schemas / invalid ISO dates / missing file MUST exit 2
    for (const [label, content] of [
      ["object instead of array", JSON.stringify({ id: "a" })],
      ["missing ticket", JSON.stringify([{ id: "a", owner: "@x", expires: "2099-01-01" }])],
      ["empty owner", JSON.stringify([{ id: "a", ticket: "T-1", owner: "  ", expires: "2099-01-01" }])],
      ["invalid calendar date", JSON.stringify([{ id: "a", ticket: "T-1", owner: "@x", expires: "2099-02-30" }])],
      ["non-ISO date", JSON.stringify([{ id: "a", ticket: "T-1", owner: "@x", expires: "next friday" }])],
    ]) {
      const badQ = join(dir, "bad-q.json");
      writeFileSync(badQ, content, "utf8");
      const badRes = runNodeScript(FLOOR_GUARD, [
        "--base-report",
        baseCtrf,
        "--head-report",
        baseCtrf,
        "--quarantine-file",
        badQ,
        "--format",
        "json",
      ]);
      assert.equal(badRes.status, 2, `Expected exit 2 for malformed quarantine (${label}), got ${badRes.status}`);
    }
    assert.equal(
      runNodeScript(FLOOR_GUARD, [
        "--base-report",
        baseCtrf,
        "--head-report",
        baseCtrf,
        "--quarantine-file",
        join(dir, "nonexistent-q.json"),
      ]).status,
      2,
    );
  });
});
