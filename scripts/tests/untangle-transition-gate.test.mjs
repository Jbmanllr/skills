import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const GATE_SCRIPT = join(
  REPO_ROOT,
  "skills",
  "untangle-evolve",
  "scripts",
  "untangle-transition-gate.mjs",
);
const PASS0_SCRIPT = join(
  REPO_ROOT,
  "skills",
  "evidence-review",
  "scripts",
  "pass0-ledger.mjs",
);
const PASS3_SCRIPT = join(
  REPO_ROOT,
  "skills",
  "evidence-review",
  "scripts",
  "pass3-verify-gate.mjs",
);

function cleanGitEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) {
    delete env[key];
  }
  return env;
}

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function git(cwd, args, dateIso = "2026-12-07T16:00:00Z") {
  return execFileSync("git", args, {
    cwd,
    env: cleanGitEnv({
      GIT_AUTHOR_NAME: "Test Author",
      GIT_AUTHOR_EMAIL: "author@example.invalid",
      GIT_COMMITTER_NAME: "Test Author",
      GIT_COMMITTER_EMAIL: "author@example.invalid",
      GIT_AUTHOR_DATE: dateIso,
      GIT_COMMITTER_DATE: dateIso,
    }),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function writeTree(rootDir, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(rootDir, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    if (Buffer.isBuffer(content)) {
      writeFileSync(abs, content);
    } else {
      writeFileSync(abs, content, "utf8");
    }
  }
}

function runGate(args, { cwd = REPO_ROOT, extraEnv = {}, timeout } = {}) {
  return spawnSync(process.execPath, [GATE_SCRIPT, ...args], {
    cwd,
    env: cleanGitEnv(extraEnv),
    encoding: "utf8",
    timeout,
  });
}

function initUntangleRepo(repoDir) {
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.name", "Test Author"]);
  git(repoDir, ["config", "user.email", "author@example.invalid"]);
  git(repoDir, ["config", "commit.gpgsign", "false"]);

  writeTree(repoDir, {
    "src/pricing/legacy.js": "export function legacyCalcFee(cents) { return Math.round(cents * 0.05); }\n",
    "src/checkout/handler.js": "import { legacyCalcFee } from '../pricing/legacy.js';\nexport const fee = (c) => legacyCalcFee(c);\n",
  });
  git(repoDir, ["add", "-A"]);
  git(repoDir, ["commit", "-m", "chore: initial"], "2026-12-07T15:00:00Z");

  // Commit 1: Separate characterization baseline commit
  writeTree(repoDir, {
    "test/characterization/pricing.test.js": "// baseline test\nexport const expected = 5;\n",
  });
  git(repoDir, ["add", "-A"]);
  git(repoDir, ["commit", "-m", "test: characterization baseline"], "2026-12-07T15:30:00Z");
  const baselineSha = git(repoDir, ["rev-parse", "HEAD"]);
  const baselineTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

  // Commit 2: Step 1 migrate callers
  git(repoDir, ["checkout", "-b", "refactor/ut-01-pricing"]);
  writeTree(repoDir, {
    "src/pricing/canonical.js": "export function calcFee(cents) { return Math.round(cents * 0.05); }\n",
    "src/checkout/handler.js": "import { calcFee } from '../pricing/canonical.js';\nexport const fee = (c) => calcFee(c);\n",
  });
  git(repoDir, ["add", "-A"]);
  git(repoDir, ["commit", "-m", "refactor: migrate callers to calcFee"], "2026-12-07T16:10:00Z");
  const migrateSha = git(repoDir, ["rev-parse", "HEAD"]);

  // Commit 3: Step 3 delete legacy path (after Verify #1)
  git(repoDir, ["rm", "src/pricing/legacy.js"]);
  git(repoDir, ["commit", "-m", "refactor: remove retired legacyCalcFee"], "2026-12-07T16:20:00Z");
  const deleteSha = git(repoDir, ["rev-parse", "HEAD"]);

  return { baselineSha, baselineTree, migrateSha, deleteSha };
}

function makeLedger({
  baselineSha,
  baselineTree,
  migrateSha,
  deleteSha,
  releaseStatus = "pre-release",
  stage = "in_place_prerelease",
  overrides = {},
  batchOverrides = {},
}) {
  const baseBatch = {
    batch_id: "BATCH-01",
    task_id: "UT-01",
    worktree_branch: "refactor/ut-01-pricing",
    created_at_utc: "2026-12-07T16:00:00Z",
    expand_contract_stage: stage,
    chesterton_deletions: [
      {
        symbol: "legacyCalcFee",
        path: "src/pricing/legacy.js",
        tier: "tier1_private",
        git_blame_checked: true,
        telemetry_proof_ref: null,
      },
    ],
    loop_receipts: {
      step1_migrate_sha: migrateSha,
      step2_verify_after_migrate: {
        tested_sha: migrateSha,
        exit_code: 0,
        executed_tests: 12,
        coverage_pct: 82.0,
        coverage_delta_pp: 0.2,
        baseline_tests_untouched: true,
        log_ref: "logs/verify1.log",
      },
      step3_delete_sha: deleteSha,
      step4_verify_after_delete: {
        tested_sha: deleteSha,
        exit_code: 0,
        executed_tests: 12,
        coverage_pct: 82.1,
        coverage_delta_pp: 0.3,
        baseline_tests_untouched: true,
        log_ref: "logs/verify2.log",
      },
      step5_sha_locked_review: {
        reviewed_sha: deleteSha,
        refutation_report_ref: "refutation-report.json",
        migration_completeness_passed: true,
        deletion_preservation_passed: true,
        non_functional_gates_passed: true,
      },
    },
    pr_status: "OPEN",
    ...batchOverrides,
  };

  return {
    schema_version: "1.0",
    artifact_type: "untangle-ledger",
    run_id: "20261207-160000-test",
    release_status: releaseStatus,
    release_status_source: "AGENTS.md#L7",
    owner_confirmed: true,
    base_branch: "main",
    characterization_baseline_sha: baselineSha,
    characterization_baseline_tree: baselineTree,
    locked_baseline_test_paths: ["test/characterization/pricing.test.js"],
    coverage_baseline_pct: 81.8,
    max_allowed_coverage_drop_pp: 2.5,
    stop_budget: {
      max_open_prs: 3,
      current_open_prs: 1,
      max_batches: 5,
      max_diff_loc_per_pr: 400,
      max_branch_age_hours: 24,
      stop_reason: null,
    },
    pr_batches: [baseBatch],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Slice 1: --help, CLI & schema validation (exit 0 / exit 2), happy path
// ---------------------------------------------------------------------------

test("untangle-transition-gate: --help prints usage and exits 0", () => {
  const res = runGate(["--help"]);
  assert.equal(res.status, 0, `expected 0, got ${res.status}: ${res.stderr}`);
  assert.match(res.stdout, /--ledger/);
  assert.match(res.stdout, /--batch/);
  assert.match(res.stdout, /--check-legacy-pattern/);
  assert.match(res.stdout, /--quarantine-allowlist/);
  assert.match(res.stdout, /--now-utc/);
  assert.match(res.stdout, /--format/);
  assert.equal(res.stderr.trim(), "");
});

test("untangle-transition-gate: invalid CLI args, malformed schema, or missing batch exit 2", () => {
  const rEmpty = runGate([]);
  assert.equal(rEmpty.status, 2);
  assert.match(rEmpty.stderr, /--ledger/i);

  const rUnknown = runGate(["--unknown-flag"]);
  assert.equal(rUnknown.status, 2);
  assert.match(rUnknown.stderr, /Invalid CLI arguments/i);

  const rMissingFile = runGate(["--ledger", "/no/such/ledger.json", "--batch", "BATCH-01"]);
  assert.equal(rMissingFile.status, 2);
  assert.match(rMissingFile.stderr, /Unable to read untangle-ledger/i);

  const rBadFmt = runGate(["--ledger", "a.json", "--batch", "B1", "--format", "yaml"]);
  assert.equal(rBadFmt.status, 2);
  assert.match(rBadFmt.stderr, /Invalid --format/i);

  const rBadNow = runGate(["--ledger", "a.json", "--batch", "B1", "--now-utc", "not-a-date"]);
  assert.equal(rBadNow.status, 2);
  assert.match(rBadNow.stderr, /--now-utc/i);

  withTempDir("untangle-schema-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    const badJsonPath = join(dir, "bad.json");
    writeFileSync(badJsonPath, "{not-valid-json", "utf8");
    const rBadJson = runGate(["--ledger", badJsonPath, "--batch", "BATCH-01", "--repo", repoDir]);
    assert.equal(rBadJson.status, 2);
    assert.match(rBadJson.stderr, /Malformed JSON/i);

    const wrongVersionPath = join(dir, "wrong-ver.json");
    writeFileSync(
      wrongVersionPath,
      JSON.stringify(makeLedger({ ...shas, overrides: { schema_version: "2.0" } })),
      "utf8",
    );
    const rWrongVer = runGate(["--ledger", wrongVersionPath, "--batch", "BATCH-01", "--repo", repoDir]);
    assert.equal(rWrongVer.status, 2);
    assert.match(rWrongVer.stderr, /schema_version/i);

    const wrongTypePath = join(dir, "wrong-type.json");
    writeFileSync(
      wrongTypePath,
      JSON.stringify(makeLedger({ ...shas, overrides: { artifact_type: "coverage-ledger" } })),
      "utf8",
    );
    const rWrongType = runGate(["--ledger", wrongTypePath, "--batch", "BATCH-01", "--repo", repoDir]);
    assert.equal(rWrongType.status, 2);
    assert.match(rWrongType.stderr, /artifact_type/i);

    const validLedgerPath = join(dir, "valid.json");
    writeFileSync(validLedgerPath, JSON.stringify(makeLedger(shas)), "utf8");
    const rMissingBatch = runGate(["--ledger", validLedgerPath, "--batch", "MISSING-BATCH", "--repo", repoDir]);
    assert.equal(rMissingBatch.status, 2);
    assert.match(rMissingBatch.stderr, /not found in pr_batches/i);
  });
});

test("untangle-transition-gate: happy-path pre-release passes with exit 0", () => {
  withTempDir("untangle-happy-pre-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);
    const ledgerPath = join(dir, "untangle-ledger.json");
    writeFileSync(ledgerPath, JSON.stringify(makeLedger(shas)), "utf8");

    const res = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--now-utc",
      "2026-12-07T18:00:00Z",
      "--format",
      "json",
    ]);
    assert.equal(res.status, 0, `expected 0, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.exit_code, 0);
    assert.equal(payload.batch_id, "BATCH-01");
    assert.equal(payload.release_status, "pre-release");
    assert.deepEqual(payload.violations, []);
  });
});

// ---------------------------------------------------------------------------
// Slice 2: Git ancestry & SHA parity (exit 3)
// ---------------------------------------------------------------------------

test("untangle-transition-gate: inverted Migrate/Delete ancestry (L83->L84->L85->L86) exits 3", () => {
  withTempDir("untangle-inverted-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);
    // Swap migrate and delete SHAs so delete precedes migrate!
    const ledger = makeLedger({
      ...shas,
      migrateSha: shas.deleteSha,
      deleteSha: shas.migrateSha,
    });
    const ledgerPath = join(dir, "untangle-ledger.json");
    writeFileSync(ledgerPath, JSON.stringify(ledger), "utf8");

    const res = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(res.status, 3, `expected 3, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.ok, false);
    assert.equal(payload.exit_code, 3);
    assert.ok(payload.violations.some((v) => v.check === "git_ancestry_migrate_to_delete"));
  });
});

test("untangle-transition-gate: reviewed_sha TOCTOU mismatch and broken baseline ancestry exit 3", () => {
  withTempDir("untangle-sha-parity-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // 1. reviewed_sha points to migrateSha instead of deleteSha
    const staleReview = makeLedger(shas);
    staleReview.pr_batches[0].loop_receipts.step5_sha_locked_review.reviewed_sha = shas.migrateSha;
    const p1 = join(dir, "stale-review.json");
    writeFileSync(p1, JSON.stringify(staleReview), "utf8");
    const r1 = runGate([
      "--ledger",
      p1,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(r1.status, 3, `expected 3, got ${r1.status}: ${r1.stdout} ${r1.stderr}`);
    assert.ok(JSON.parse(r1.stdout).violations.some((v) => v.check === "sha_locked_review_parity"));

    // 2. characterization_baseline_sha is AFTER migrateSha (not an ancestor)
    const badBaseline = makeLedger({ ...shas, baselineSha: shas.deleteSha, baselineTree: null });
    const p2 = join(dir, "bad-baseline.json");
    writeFileSync(p2, JSON.stringify(badBaseline), "utf8");
    const r2 = runGate([
      "--ledger",
      p2,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(r2.status, 3, `expected 3, got ${r2.status}: ${r2.stdout} ${r2.stderr}`);
    assert.ok(JSON.parse(r2.stdout).violations.some((v) => v.check === "git_ancestry_baseline_to_migrate"));

    // 3. Unknown SHA in step1_migrate_sha
    const unknownSha = makeLedger({ ...shas, migrateSha: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef" });
    const p3 = join(dir, "unknown-sha.json");
    writeFileSync(p3, JSON.stringify(unknownSha), "utf8");
    const r3 = runGate([
      "--ledger",
      p3,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(r3.status, 3, `expected 3, got ${r3.status}: ${r3.stdout} ${r3.stderr}`);
    assert.ok(JSON.parse(r3.stdout).violations.some((v) => v.check === "git_commit_step1_migrate"));

    // 4. characterization_baseline_tree mismatch
    const badTree = makeLedger({ ...shas, baselineTree: "0000000000000000000000000000000000000000" });
    const p4 = join(dir, "bad-tree.json");
    writeFileSync(p4, JSON.stringify(badTree), "utf8");
    const r4 = runGate([
      "--ledger",
      p4,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(r4.status, 3, `expected 3, got ${r4.status}: ${r4.stdout} ${r4.stderr}`);
    assert.ok(JSON.parse(r4.stdout).violations.some((v) => v.check === "baseline_tree_parity"));
  });
});

// ---------------------------------------------------------------------------
// Slice 3: Loop order, Expand-Contract, and Chesterton's Fence (exit 13)
// ---------------------------------------------------------------------------

test("untangle-transition-gate: happy-path released Expand-Contract with DDL and Tier-2 proofs exits 0", () => {
  withTempDir("untangle-released-ok-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // Add a DDL + OpenAPI expand commit after baseline
    git(repoDir, ["checkout", shas.baselineSha]);
    git(repoDir, ["checkout", "-b", "refactor/ut-02-expand"]);
    writeTree(repoDir, {
      "db/migrations/0002_add_fee_v2.sql": "ALTER TABLE orders ADD COLUMN fee_v2_cents BIGINT;\n",
      "api/openapi.yaml": "openapi: 3.1.0\ninfo:\n  title: Orders\n  version: 1.1.0\n",
      "src/pricing/canonical.js": "export function calcFee(cents) { return Math.round(cents * 0.05); }\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: expand schema for fee_v2"], "2026-12-07T16:10:00Z");
    const expandSha = git(repoDir, ["rev-parse", "HEAD"]);

    writeTree(repoDir, {
      "src/pricing/quarantine.js": "// instrumented deprecated wrapper\nexport function oldWebhook() {}\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: quarantine old webhook"], "2026-12-07T16:15:00Z");
    const afterSha = git(repoDir, ["rev-parse", "HEAD"]);

    const ledger = makeLedger({
      ...shas,
      migrateSha: expandSha,
      deleteSha: afterSha,
      releaseStatus: "released",
      stage: "expand",
      batchOverrides: {
        chesterton_deletions: [
          {
            symbol: "legacyWebhookV1",
            path: "src/pricing/quarantine.js",
            tier: "tier2_quarantined",
            git_blame_checked: true,
            telemetry_proof_ref: null,
          },
          {
            symbol: "unusedExportedHelper",
            path: "src/pricing/legacy.js",
            tier: "tier2_telemetry_proven",
            git_blame_checked: true,
            telemetry_proof_ref: "telemetry/prom-zero-30d.json",
          },
        ],
      },
    });
    const ledgerPath = join(dir, "ledger.json");
    writeFileSync(ledgerPath, JSON.stringify(ledger), "utf8");

    const res = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(res.status, 0, `expected 0, got ${res.status}: ${res.stdout} ${res.stderr}`);
    assert.equal(JSON.parse(res.stdout).ok, true);
  });
});

test("untangle-transition-gate: step2/step4 verification failures, coverage drop, locked baseline edit, and step5 flags exit 13", () => {
  withTempDir("untangle-loop-fail-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // 1. step2_verify_after_migrate exit_code !== 0
    const badStep2 = makeLedger(shas);
    badStep2.pr_batches[0].loop_receipts.step2_verify_after_migrate.exit_code = 1;
    const p1 = join(dir, "bad-step2.json");
    writeFileSync(p1, JSON.stringify(badStep2), "utf8");
    const r1 = runGate(["--ledger", p1, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(r1.status, 13, `expected 13, got ${r1.status}: ${r1.stdout}`);
    assert.ok(JSON.parse(r1.stdout).violations.some((v) => v.check === "step2_verify_after_migrate"));

    // 2. step4 coverage drop > max_allowed_coverage_drop_pp (2.5)
    const badCov = makeLedger(shas);
    badCov.pr_batches[0].loop_receipts.step4_verify_after_delete.coverage_delta_pp = -2.6;
    const p2 = join(dir, "bad-cov.json");
    writeFileSync(p2, JSON.stringify(badCov), "utf8");
    const r2 = runGate(["--ledger", p2, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(r2.status, 13, `expected 13, got ${r2.status}: ${r2.stdout}`);
    assert.ok(JSON.parse(r2.stdout).violations.some((v) => v.check === "step4_verify_after_delete"));

    // 3. step2 executed_tests === 0
    const zeroTests = makeLedger(shas);
    zeroTests.pr_batches[0].loop_receipts.step2_verify_after_migrate.executed_tests = 0;
    const p3 = join(dir, "zero-tests.json");
    writeFileSync(p3, JSON.stringify(zeroTests), "utf8");
    const r3 = runGate(["--ledger", p3, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(r3.status, 13, `expected 13, got ${r3.status}: ${r3.stdout}`);
    assert.ok(
      JSON.parse(r3.stdout).violations.some(
        (v) => v.check === "step2_verify_after_migrate" && /executed_tests/.test(v.message),
      ),
    );

    // 4. step5_sha_locked_review deletion_preservation_passed === false
    const badReview = makeLedger(shas);
    badReview.pr_batches[0].loop_receipts.step5_sha_locked_review.deletion_preservation_passed = false;
    const p4 = join(dir, "bad-review.json");
    writeFileSync(p4, JSON.stringify(badReview), "utf8");
    const r4 = runGate(["--ledger", p4, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(r4.status, 13, `expected 13, got ${r4.status}: ${r4.stdout}`);
    assert.ok(JSON.parse(r4.stdout).violations.some((v) => v.check === "step5_sha_locked_review"));

    // 5. Same commit for migrate and delete when deletions exist
    const sameCommit = makeLedger({ ...shas, deleteSha: shas.migrateSha });
    const p5 = join(dir, "same-commit.json");
    writeFileSync(p5, JSON.stringify(sameCommit), "utf8");
    const r5 = runGate([
      "--ledger",
      p5,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--candidate-sha",
      shas.migrateSha,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(r5.status, 13, `expected 13, got ${r5.status}: ${r5.stdout}`);
    assert.ok(JSON.parse(r5.stdout).violations.some((v) => v.check === "separate_migrate_and_delete_commits"));

    // 6. Locked baseline test edited in git diff even when ledger claims baseline_tests_untouched: true
    writeTree(repoDir, {
      "test/characterization/pricing.test.js": "// tampered baseline\nexport const expected = 999;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "test: tamper baseline"], "2026-12-07T16:25:00Z");
    const tamperedSha = git(repoDir, ["rev-parse", "HEAD"]);
    const tampered = makeLedger({ ...shas, deleteSha: tamperedSha });
    const p6 = join(dir, "tampered.json");
    writeFileSync(p6, JSON.stringify(tampered), "utf8");
    const r6 = runGate(["--ledger", p6, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(r6.status, 13, `expected 13, got ${r6.status}: ${r6.stdout}`);
    assert.ok(JSON.parse(r6.stdout).violations.some((v) => v.check === "locked_baseline_tests_immutable"));
  });
});

test("untangle-transition-gate: released in_place_prerelease touching DDL/API/SDK exits 13, internal-only exits 0", () => {
  withTempDir("untangle-released-ec-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // Internal-only refactor on released with in_place_prerelease is allowed
    const internalReleased = makeLedger({
      ...shas,
      releaseStatus: "released",
      stage: "in_place_prerelease",
    });
    const pOk = join(dir, "internal-released.json");
    writeFileSync(pOk, JSON.stringify(internalReleased), "utf8");
    assert.equal(
      runGate(["--ledger", pOk, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]).status,
      0,
    );

    // Touch DDL, OpenAPI, Proto, GraphQL, contracts, or SDK -> must exit 13 under released + in_place_prerelease
    const sensitivePaths = [
      "db/migrations/0009_drop_old.sql",
      "migrations/20261207_alter.js",
      "api/openapi.yaml",
      "proto/pricing.proto",
      "schema/public.graphql",
      "contracts/webhook-v1.json",
      "packages/sdk/src/index.ts",
    ];
    for (let i = 0; i < sensitivePaths.length; i += 1) {
      const rel = sensitivePaths[i];
      git(repoDir, ["checkout", shas.migrateSha]);
      git(repoDir, ["checkout", "-b", `case-${i}`]);
      writeTree(repoDir, { [rel]: "// breaking contract edit\n" });
      git(repoDir, ["add", "-A"]);
      git(repoDir, ["commit", "-m", `edit ${rel}`], "2026-12-07T16:25:00Z");
      const badSha = git(repoDir, ["rev-parse", "HEAD"]);

      const ledger = makeLedger({
        ...shas,
        deleteSha: badSha,
        releaseStatus: "released",
        stage: "in_place_prerelease",
      });
      const lp = join(dir, `sensitive-${i}.json`);
      writeFileSync(lp, JSON.stringify(ledger), "utf8");
      const res = runGate(["--ledger", lp, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
      assert.equal(res.status, 13, `expected 13 for ${rel}, got ${res.status}: ${res.stdout}`);
      assert.ok(
        JSON.parse(res.stdout).violations.some((v) => v.check === "released_expand_contract_required"),
        `missing released_expand_contract_required for ${rel}`,
      );
    }
  });
});

test("untangle-transition-gate: unproven Tier-2 Chesterton deletions exit 13", () => {
  withTempDir("untangle-chesterton-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    const badCases = [
      {
        label: "tier2_telemetry_proven missing telemetry_proof_ref",
        deletion: {
          symbol: "exportedLegacy",
          path: "src/pricing/legacy.js",
          tier: "tier2_telemetry_proven",
          git_blame_checked: true,
          telemetry_proof_ref: null,
        },
      },
      {
        label: "tier2_quarantined missing git_blame_checked",
        deletion: {
          symbol: "exportedLegacy",
          path: "src/pricing/legacy.js",
          tier: "tier2_quarantined",
          git_blame_checked: false,
          telemetry_proof_ref: null,
        },
      },
      {
        label: "tier2_unproven without quarantine or telemetry_proven",
        deletion: {
          symbol: "exportedLegacy",
          path: "src/pricing/legacy.js",
          tier: "tier2_unproven",
          git_blame_checked: true,
          telemetry_proof_ref: null,
        },
      },
    ];

    for (let i = 0; i < badCases.length; i += 1) {
      const c = badCases[i];
      const ledger = makeLedger({
        ...shas,
        batchOverrides: { chesterton_deletions: [c.deletion] },
      });
      const lp = join(dir, `chesterton-${i}.json`);
      writeFileSync(lp, JSON.stringify(ledger), "utf8");
      const res = runGate(["--ledger", lp, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
      assert.equal(res.status, 13, `${c.label}: expected 13, got ${res.status}: ${res.stdout}`);
      assert.ok(
        JSON.parse(res.stdout).violations.some((v) => v.check === "chesterton_tier2_proof"),
        `${c.label}: missing chesterton_tier2_proof`,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// Slice 4: Stage-1 Migration Completeness residual legacy-symbol scan (exit 14)
// ---------------------------------------------------------------------------

test("untangle-transition-gate: residual legacy symbol or regex match exits 14; quarantine allowlist and binary skip pass with exit 0", () => {
  withTempDir("untangle-legacy-scan-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // Add a forgotten caller + a binary fixture containing the substring
    writeTree(repoDir, {
      "src/billing/forgotten.js": "export function invoice(x) { return legacyCalcFee(x); }\n",
      "assets/sample.bin": Buffer.concat([Buffer.from([0x00, 0x01, 0x02]), Buffer.from("legacyCalcFee")]),
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: leftover caller and bin"], "2026-12-07T16:25:00Z");
    const afterSha = git(repoDir, ["rev-parse", "HEAD"]);

    const ledger = makeLedger({ ...shas, deleteSha: afterSha });
    const ledgerPath = join(dir, "ledger.json");
    writeFileSync(ledgerPath, JSON.stringify(ledger), "utf8");

    // Plain substring match -> exit 14
    const r1 = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(r1.status, 14, `expected 14, got ${r1.status}: ${r1.stdout} ${r1.stderr}`);
    const p1 = JSON.parse(r1.stdout);
    assert.equal(p1.exit_code, 14);
    assert.equal(p1.legacy_scan.total_matches, 1);
    assert.equal(p1.legacy_scan.matches[0].path, "src/billing/forgotten.js");
    assert.equal(p1.legacy_scan.matches[0].line, 1);

    // Regex match -> exit 14
    const r2 = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "/LEGACYCALCFEE\\s*\\(/i",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(r2.status, 14, `expected 14 on regex, got ${r2.status}: ${r2.stdout}`);

    // Quarantine allowlist (array form) excludes forgotten.js; binary still skipped -> exit 0
    const allowArrayPath = join(dir, "allow-array.json");
    writeFileSync(allowArrayPath, JSON.stringify(["src/billing/forgotten.js"]), "utf8");
    const r3 = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--quarantine-allowlist",
      allowArrayPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(r3.status, 0, `expected 0 with allowlist, got ${r3.status}: ${r3.stdout} ${r3.stderr}`);
    assert.equal(JSON.parse(r3.stdout).legacy_scan.total_matches, 0);

    // Quarantine allowlist (object { paths: [...] } directory prefix form) -> exit 0
    const allowObjPath = join(dir, "allow-obj.json");
    writeFileSync(allowObjPath, JSON.stringify({ paths: ["src/billing/"] }), "utf8");
    const r4 = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--quarantine-allowlist",
      allowObjPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(r4.status, 0, `expected 0 with dir allowlist, got ${r4.status}: ${r4.stdout}`);

    // Invalid regex -> exit 2
    const r5 = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "/[unclosed/",
    ]);
    assert.equal(r5.status, 2);
    assert.match(r5.stderr, /Invalid regex/i);

    // Invalid allowlist JSON -> exit 2
    const badAllowPath = join(dir, "bad-allow.json");
    writeFileSync(badAllowPath, JSON.stringify({ wrong: 123 }), "utf8");
    const r6 = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--quarantine-allowlist",
      badAllowPath,
    ]);
    assert.equal(r6.status, 2);
    assert.match(r6.stderr, /quarantine-allowlist/i);
  });
});

// ---------------------------------------------------------------------------
// Slice 5: PR batch anti-rot caps (exit 15), --format text, and GF-07 env hygiene
// ---------------------------------------------------------------------------

test("untangle-transition-gate: diff LOC, branch age, and open PR cap violations exit 15; rename numstat handled cleanly", () => {
  withTempDir("untangle-pr-caps-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // Add a rename + 25 added lines so diff LOC > 20
    git(repoDir, ["mv", "src/pricing/canonical.js", "src/pricing/fee-engine.js"]);
    const bigLines = Array.from({ length: 25 }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n";
    writeTree(repoDir, {
      "src/pricing/extra.js": bigLines,
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: rename and add lines"], "2026-12-07T16:25:00Z");
    const afterSha = git(repoDir, ["rev-parse", "HEAD"]);

    // 1. Diff LOC exceeded (max_diff_loc_per_pr: 10) -> exit 15
    const locLedger = makeLedger({
      ...shas,
      deleteSha: afterSha,
      overrides: {
        stop_budget: {
          max_open_prs: 3,
          current_open_prs: 1,
          max_batches: 5,
          max_diff_loc_per_pr: 10,
          max_branch_age_hours: 24,
          stop_reason: null,
        },
      },
    });
    const pLoc = join(dir, "loc.json");
    writeFileSync(pLoc, JSON.stringify(locLedger), "utf8");
    const rLoc = runGate([
      "--ledger",
      pLoc,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rLoc.status, 15, `expected 15 for LOC cap, got ${rLoc.status}: ${rLoc.stdout}`);
    const jLoc = JSON.parse(rLoc.stdout);
    assert.ok(jLoc.pr_batch_caps.diff_loc >= 25, `expected diff_loc >= 25, got ${jLoc.pr_batch_caps.diff_loc}`);
    assert.ok(jLoc.violations.some((v) => v.check === "pr_batch_diff_loc_cap"));

    // 2. Branch age exceeded (created 16:00Z, now = +30h > 24h cap) -> exit 15
    const ageLedger = makeLedger({ ...shas, deleteSha: afterSha });
    const pAge = join(dir, "age.json");
    writeFileSync(pAge, JSON.stringify(ageLedger), "utf8");
    const rAge = runGate([
      "--ledger",
      pAge,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-08T22:00:00Z",
    ]);
    assert.equal(rAge.status, 15, `expected 15 for age cap, got ${rAge.status}: ${rAge.stdout}`);
    const jAge = JSON.parse(rAge.stdout);
    assert.equal(jAge.pr_batch_caps.branch_age_hours, 30);
    assert.ok(jAge.violations.some((v) => v.check === "pr_batch_age_cap"));

    // 3. Open PR cap exceeded (current_open_prs: 4 > max_open_prs: 3) -> exit 15
    const prsLedger = makeLedger({
      ...shas,
      deleteSha: afterSha,
      overrides: {
        stop_budget: {
          max_open_prs: 3,
          current_open_prs: 4,
          max_batches: 5,
          max_diff_loc_per_pr: 400,
          max_branch_age_hours: 24,
          stop_reason: null,
        },
      },
    });
    const pPrs = join(dir, "prs.json");
    writeFileSync(pPrs, JSON.stringify(prsLedger), "utf8");
    const rPrs = runGate([
      "--ledger",
      pPrs,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rPrs.status, 15, `expected 15 for open PR cap, got ${rPrs.status}: ${rPrs.stdout}`);
    assert.ok(JSON.parse(rPrs.stdout).violations.some((v) => v.check === "pr_batch_open_prs_cap"));

    // 4. --format text on FAIL and PASS
    const rTextFail = runGate([
      "--ledger",
      pPrs,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
      "--format",
      "text",
    ]);
    assert.equal(rTextFail.status, 15);
    assert.match(rTextFail.stdout, /FAIL \(exit 15\)/);
    assert.match(rTextFail.stdout, /pr_batch_open_prs_cap/);

    const rTextPass = runGate([
      "--ledger",
      pAge,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
      "--format",
      "text",
    ]);
    assert.equal(rTextPass.status, 0);
    assert.match(rTextPass.stdout, /PASS \(exit 0\)/);
  });
});

test("untangle-transition-gate: strips poisoned GIT_DIR/GIT_WORK_TREE env vars (GF-07)", () => {
  withTempDir("untangle-gf07-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);
    const ledgerPath = join(dir, "ledger.json");
    writeFileSync(ledgerPath, JSON.stringify(makeLedger(shas)), "utf8");

    const res = runGate(
      [
        "--ledger",
        ledgerPath,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ],
      {
        extraEnv: {
          GIT_DIR: "/nonexistent/poisoned.git",
          GIT_WORK_TREE: "/nonexistent/poisoned-tree",
          GIT_INDEX_FILE: "/nonexistent/poisoned-index",
          GIT_COMMON_DIR: "/nonexistent/poisoned-common",
        },
      },
    );
    assert.equal(res.status, 0, `expected 0 under poisoned git env, got ${res.status}: ${res.stdout} ${res.stderr}`);
  });
});

test("untangle-transition-gate: pre-release DDL in-place and expand-only empty deletions exit 0", () => {
  withTempDir("untangle-edge-ok-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // 1. pre-release allows in_place_prerelease on DDL
    git(repoDir, ["checkout", shas.baselineSha]);
    git(repoDir, ["checkout", "-b", "refactor/pre-ddl"]);
    writeTree(repoDir, {
      "db/migrations/0003_replace_col.sql": "ALTER TABLE orders DROP COLUMN old_fee;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: drop old col in pre-release"], "2026-12-07T16:10:00Z");
    const ddlSha = git(repoDir, ["rev-parse", "HEAD"]);

    // Single-commit expand/in-place batch with empty chesterton_deletions and pinned characterization_baseline_sha
    const ledger = makeLedger({
      baselineSha: shas.baselineSha,
      baselineTree: shas.baselineTree,
      migrateSha: ddlSha,
      deleteSha: ddlSha,
      releaseStatus: "pre-release",
      stage: "in_place_prerelease",
      overrides: {
        base_branch: "main",
      },
      batchOverrides: {
        chesterton_deletions: [],
      },
    });
    const lp = join(dir, "pre-ddl.json");
    writeFileSync(lp, JSON.stringify(ledger), "utf8");
    const res = runGate([
      "--ledger",
      lp,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(res.status, 0, `expected 0, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.shas.base_sha, shas.baselineSha);
  });
});

// ---------------------------------------------------------------------------
// Slice 6: Adversarial hardening regressions (G-01 through G-07)
// ---------------------------------------------------------------------------

test("untangle-transition-gate (G-01): legacy scan reads committed step3_delete_sha tree without working-tree TOCTOU", () => {
  withTempDir("untangle-g01-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // Commit a residual legacy caller into dirtyDeleteSha
    writeTree(repoDir, {
      "src/billing/forgotten.js": "export function invoice(x) { return legacyCalcFee(x); }\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: residual legacy caller"], "2026-12-07T16:25:00Z");
    const dirtyDeleteSha = git(repoDir, ["rev-parse", "HEAD"]);

    const dirtyLedgerPath = join(dir, "dirty-ledger.json");
    writeFileSync(
      dirtyLedgerPath,
      JSON.stringify(makeLedger({ ...shas, deleteSha: dirtyDeleteSha })),
      "utf8",
    );

    // 1. Uncommitted deletion of the offending file on disk must NOT bypass exit 14
    rmSync(join(repoDir, "src/billing/forgotten.js"));
    const rDeleted = runGate([
      "--ledger",
      dirtyLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rDeleted.status, 14, `expected 14 despite uncommitted rm, got ${rDeleted.status}: ${rDeleted.stdout} ${rDeleted.stderr}`);
    const jDeleted = JSON.parse(rDeleted.stdout);
    assert.ok(jDeleted.violations.some((v) => v.check === "stage1_migration_completeness"));
    assert.equal(jDeleted.legacy_scan.total_matches, 1);
    assert.equal(jDeleted.legacy_scan.matches[0].path, "src/billing/forgotten.js");

    // 2. Checking out a different branch (clean deleteSha) must NOT bypass exit 14 for dirtyDeleteSha when auditing historical SHA
    git(repoDir, ["checkout", "--force", shas.deleteSha]);
    const rWrongBranch = runGate([
      "--ledger",
      dirtyLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--allow-historical-sha",
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rWrongBranch.status, 14, `expected 14 on wrong branch checkout, got ${rWrongBranch.status}: ${rWrongBranch.stdout} ${rWrongBranch.stderr}`);
    assert.ok(JSON.parse(rWrongBranch.stdout).violations.some((v) => v.check === "stage1_migration_completeness"));

    // 3. Dirty uncommitted edits containing legacyCalcFee on a clean step3_delete_sha must still exit 0
    writeTree(repoDir, {
      "src/checkout/handler.js": "// uncommitted dirty scratch calling legacyCalcFee(1)\n",
      "src/untracked-scratch.js": "export const scratch = legacyCalcFee;\n",
    });
    const cleanLedgerPath = join(dir, "clean-ledger.json");
    writeFileSync(cleanLedgerPath, JSON.stringify(makeLedger(shas)), "utf8");
    const rClean = runGate([
      "--ledger",
      cleanLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rClean.status, 0, `expected 0 for clean committed tree despite dirty working tree, got ${rClean.status}: ${rClean.stdout} ${rClean.stderr}`);
    const jClean = JSON.parse(rClean.stdout);
    assert.equal(jClean.ok, true);
    assert.equal(jClean.legacy_scan.total_matches, 0);
  });
});

test("untangle-transition-gate (G-05): tracked ledger passed via symlinked repo path does not self-match", () => {
  withTempDir("untangle-g05-", (dir) => {
    const repoDir = join(dir, "real-repo");
    const shas = initUntangleRepo(repoDir);

    // Commit a placeholder ledger inside the repo containing "legacyCalcFee", then update SHA self-reference
    // Wait: ledger JSON contains chesterton_deletions[].symbol = "legacyCalcFee"
    writeTree(repoDir, {
      "docs/tracked-ledger.json": JSON.stringify(makeLedger(shas), null, 2) + "\n",
    });
    git(repoDir, ["add", "docs/tracked-ledger.json"]);
    git(repoDir, ["commit", "-m", "chore: commit ledger containing legacy symbol name"], "2026-12-07T16:25:00Z");
    const ledgerCommitSha = git(repoDir, ["rev-parse", "HEAD"]);

    // Overwrite tracked-ledger.json on disk with updated deleteSha pointing to ledgerCommitSha (still committed with legacyCalcFee text)
    const updatedLedger = makeLedger({ ...shas, deleteSha: ledgerCommitSha });
    const trackedLedgerAbs = join(repoDir, "docs/tracked-ledger.json");
    writeFileSync(trackedLedgerAbs, JSON.stringify(updatedLedger, null, 2) + "\n", "utf8");

    const symlinkRepo = join(dir, "sym-repo");
    symlinkSync(repoDir, symlinkRepo, "dir");

    const realRepo = realpathSync(repoDir);
    const res1 = runGate([
      "--ledger",
      join(symlinkRepo, "docs/tracked-ledger.json"),
      "--batch",
      "BATCH-01",
      "--repo",
      realRepo,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(res1.status, 0, `expected 0 when ledger passed via symlink, got ${res1.status}: ${res1.stdout} ${res1.stderr}`);
    assert.equal(JSON.parse(res1.stdout).legacy_scan.total_matches, 0);

    const res2 = runGate([
      "--ledger",
      join(realRepo, "docs/tracked-ledger.json"),
      "--batch",
      "BATCH-01",
      "--repo",
      symlinkRepo,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(res2.status, 0, `expected 0 when repo passed via symlink, got ${res2.status}: ${res2.stdout} ${res2.stderr}`);
    assert.equal(JSON.parse(res2.stdout).legacy_scan.total_matches, 0);
  });
});

test("untangle-transition-gate (G-02): canonicalizes non-canonical repo paths and rejects traversal/root paths", () => {
  withTempDir("untangle-g02-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // Tamper locked baseline test + add residual legacy file
    writeTree(repoDir, {
      "test/characterization/pricing.test.js": "// tampered baseline\nexport const expected = 42;\n",
      "src/billing/forgotten.js": "export const f = () => legacyCalcFee(1);\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "test: tamper baseline and add leftover"], "2026-12-07T16:25:00Z");
    const tamperedSha = git(repoDir, ["rev-parse", "HEAD"]);

    // 1. Non-canonical locked_baseline_test_paths MUST still catch tampered baseline (exit 13)
    for (const [idx, variant] of [
      "././test/characterization/pricing.test.js",
      "test//characterization/pricing.test.js",
      "test/a/../characterization/pricing.test.js",
      "test\\characterization\\pricing.test.js",
    ].entries()) {
      const lp = join(dir, `locked-norm-${idx}.json`);
      writeFileSync(
        lp,
        JSON.stringify(
          makeLedger({
            ...shas,
            deleteSha: tamperedSha,
            overrides: { locked_baseline_test_paths: [variant] },
          }),
        ),
        "utf8",
      );
      const res = runGate(["--ledger", lp, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
      assert.equal(res.status, 13, `variant ${variant}: expected 13, got ${res.status}: ${res.stdout} ${res.stderr}`);
      assert.ok(
        JSON.parse(res.stdout).violations.some((v) => v.check === "locked_baseline_tests_immutable"),
        `variant ${variant}: missing locked_baseline_tests_immutable`,
      );
    }

    // 2. Traversal / leading-slash / dot paths in locked_baseline_test_paths MUST fail closed (exit 2)
    for (const [idx, badPath] of ["../outside.js", "/etc/passwd", ".", "./", "src/../../outside.js"].entries()) {
      const lp = join(dir, `locked-bad-${idx}.json`);
      writeFileSync(
        lp,
        JSON.stringify(makeLedger({ ...shas, overrides: { locked_baseline_test_paths: [badPath] } })),
        "utf8",
      );
      const res = runGate(["--ledger", lp, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
      assert.equal(res.status, 2, `bad locked path ${badPath}: expected 2, got ${res.status}: ${res.stdout}`);
      assert.match(res.stderr, /locked_baseline_test_paths/i);
    }

    // 3. Non-canonical quarantine-allowlist paths MUST match committed forgotten.js (exit 0)
    // Commit forgotten.js without tampering baseline
    git(repoDir, ["checkout", shas.deleteSha]);
    git(repoDir, ["checkout", "-b", "allow-norm"]);
    writeTree(repoDir, {
      "src/billing/forgotten.js": "export const f = () => legacyCalcFee(1);\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: leftover for allowlist test"], "2026-12-07T16:25:00Z");
    const allowSha = git(repoDir, ["rev-parse", "HEAD"]);
    const allowLedgerPath = join(dir, "allow-ledger.json");
    writeFileSync(allowLedgerPath, JSON.stringify(makeLedger({ ...shas, deleteSha: allowSha })), "utf8");

    for (const [idx, variant] of [
      "././src/billing/forgotten.js",
      "src//billing/forgotten.js",
      "src/a/../billing/forgotten.js",
      "././src//a/../billing/",
    ].entries()) {
      const ap = join(dir, `allow-good-${idx}.json`);
      writeFileSync(ap, JSON.stringify([variant]), "utf8");
      const res = runGate([
        "--ledger",
        allowLedgerPath,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--check-legacy-pattern",
        "legacyCalcFee",
        "--quarantine-allowlist",
        ap,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(res.status, 0, `allowlist ${variant}: expected 0, got ${res.status}: ${res.stdout} ${res.stderr}`);
      assert.equal(JSON.parse(res.stdout).legacy_scan.total_matches, 0);
    }

    // 4. Traversal / leading-slash / root / dot paths in quarantine-allowlist MUST exit 2
    for (const [idx, badPath] of ["../outside.js", "/src/billing/forgotten.js", "/", ".", "./"].entries()) {
      const ap = join(dir, `allow-bad-${idx}.json`);
      writeFileSync(ap, JSON.stringify([badPath]), "utf8");
      const res = runGate([
        "--ledger",
        allowLedgerPath,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--check-legacy-pattern",
        "legacyCalcFee",
        "--quarantine-allowlist",
        ap,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(res.status, 2, `bad allowlist ${badPath}: expected 2, got ${res.status}: ${res.stdout}`);
      assert.match(res.stderr, /quarantine-allowlist/i);
    }
  });
});

test("untangle-transition-gate (G-03): enforces strict RFC 3339 timestamps and rejects future created_at_utc", () => {
  withTempDir("untangle-g03-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);
    const validLedgerPath = join(dir, "valid.json");
    writeFileSync(validLedgerPath, JSON.stringify(makeLedger(shas)), "utf8");

    // 1. Invalid --now-utc formats must exit 2
    for (const badNow of [
      "1",
      "2026-12-07T18:00:00",
      "2026-12-07",
      "2026-02-30T12:00:00Z",
      "2026-02-29T12:00:00Z",
      "2026-12-07T12:00:00+25:00",
    ]) {
      const res = runGate([
        "--ledger",
        validLedgerPath,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--now-utc",
        badNow,
      ]);
      assert.equal(res.status, 2, `bad --now-utc ${badNow}: expected 2, got ${res.status}: ${res.stdout}`);
      assert.match(res.stderr, /--now-utc/i);
    }

    // 2. Invalid created_at_utc formats must exit 2
    for (const [idx, badCreated] of [
      "1",
      "2026-12-07T16:00:00",
      "2026-12-07",
      "2026-02-30T12:00:00Z",
      "2026-02-29T12:00:00Z",
      "2026-12-07T12:00:00-24:00",
    ].entries()) {
      const lp = join(dir, `bad-created-${idx}.json`);
      writeFileSync(
        lp,
        JSON.stringify(makeLedger({ ...shas, batchOverrides: { created_at_utc: badCreated } })),
        "utf8",
      );
      const res = runGate([
        "--ledger",
        lp,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(res.status, 2, `bad created_at_utc ${badCreated}: expected 2, got ${res.status}: ${res.stdout}`);
      assert.match(res.stderr, /created_at_utc/i);
    }

    // 3. Future created_at_utc exceeding 60s skew tolerance must exit 2
    for (const [idx, futureTs] of ["2099-01-01T00:00:00Z", "2026-12-07T18:01:01Z"].entries()) {
      const lp = join(dir, `future-${idx}.json`);
      writeFileSync(
        lp,
        JSON.stringify(makeLedger({ ...shas, batchOverrides: { created_at_utc: futureTs } })),
        "utf8",
      );
      const res = runGate([
        "--ledger",
        lp,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(res.status, 2, `future created_at_utc ${futureTs}: expected 2, got ${res.status}: ${res.stdout}`);
      assert.match(res.stderr, /future|clock-skew/i);
    }

    // 4. Within 60s clock-skew tolerance passes with branch_age_hours === 0
    const skewPath = join(dir, "skew-ok.json");
    writeFileSync(
      skewPath,
      JSON.stringify(makeLedger({ ...shas, batchOverrides: { created_at_utc: "2026-12-07T18:00:30Z" } })),
      "utf8",
    );
    const rSkew = runGate([
      "--ledger",
      skewPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rSkew.status, 0, `skew 30s: expected 0, got ${rSkew.status}: ${rSkew.stdout} ${rSkew.stderr}`);
    assert.equal(JSON.parse(rSkew.stdout).pr_batch_caps.branch_age_hours, 0);

    // 5. Explicit timezone offset RFC 3339 (+02:00) computes exact UTC age
    const offsetPath = join(dir, "offset-ok.json");
    writeFileSync(
      offsetPath,
      JSON.stringify(makeLedger({ ...shas, batchOverrides: { created_at_utc: "2026-12-07T18:00:00+02:00" } })),
      "utf8",
    );
    const rOffset = runGate([
      "--ledger",
      offsetPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rOffset.status, 0, `offset +02:00: expected 0, got ${rOffset.status}: ${rOffset.stdout} ${rOffset.stderr}`);
    assert.equal(JSON.parse(rOffset.stdout).pr_batch_caps.branch_age_hours, 2);
  });
});

test("untangle-transition-gate (G-04): validates regex flags before stripping, rejects ReDoS patterns fast, and bounds regex line length", () => {
  withTempDir("untangle-g04-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    writeTree(repoDir, {
      "src/billing/redos.js": [
        `export const trap = "${"a".repeat(30)}!";`,
        `export const longLine = "${"x".repeat(20_000)}legacyTailToken";`,
        `export const okToken = "legacyFee42 foobar";`,
      ].join("\n") + "\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: add regex stress fixtures"], "2026-12-07T16:25:00Z");
    const fixtureSha = git(repoDir, ["rev-parse", "HEAD"]);

    const ledgerPath = join(dir, "ledger.json");
    writeFileSync(ledgerPath, JSON.stringify(makeLedger({ ...shas, deleteSha: fixtureSha })), "utf8");

    // 1. Catastrophic backtracking patterns must fail fast (exit 2, < 500ms) instead of hanging
    for (const redosPat of ["/(a+)+$/", "/([a-z]+)*$/", "/(a|aa)+$/", "/(\\w+)+$/", "/.*.*$/"]) {
      const start = Date.now();
      const res = runGate(
        [
          "--ledger",
          ledgerPath,
          "--batch",
          "BATCH-01",
          "--repo",
          repoDir,
          "--check-legacy-pattern",
          redosPat,
          "--now-utc",
          "2026-12-07T18:00:00Z",
        ],
        { timeout: 1500 },
      );
      const elapsedMs = Date.now() - start;
      assert.equal(res.signal, null, `${redosPat} timed out (${elapsedMs}ms)`);
      assert.equal(res.status, 2, `${redosPat}: expected exit 2, got ${res.status}: ${res.stdout} ${res.stderr}`);
      assert.ok(elapsedMs < 500, `${redosPat} took ${elapsedMs}ms (>= 500ms)`);
      assert.match(res.stderr, /backtrack|ReDoS|unsafe/i);
    }

    // 2. Invalid flags must be reported uncorrupted (before g/y stripping)
    for (const [pat, expectedFlagFragment] of [
      ["/foo/gyx", "gyx"],
      ["/api/v1/legacy", "legacy"],
      ["/foo/z", "z"],
      ["/foo/gg", "gg"],
    ]) {
      const res = runGate([
        "--ledger",
        ledgerPath,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--check-legacy-pattern",
        pat,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(res.status, 2, `${pat}: expected 2, got ${res.status}`);
      assert.ok(
        res.stderr.includes(expectedFlagFragment),
        `${pat}: expected stderr to contain uncorrupted flags "${expectedFlagFragment}", got: ${res.stderr}`,
      );
    }

    // 3. Safe regexes (disjoint adjacent quantifiers, disjoint quantified alternation, /g flag) still match (exit 14)
    for (const safePat of ["/legacy[a-z]+[0-9]+/i", "/(?:foo|bar)+/g"]) {
      const res = runGate([
        "--ledger",
        ledgerPath,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--check-legacy-pattern",
        safePat,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(res.status, 14, `${safePat}: expected 14, got ${res.status}: ${res.stdout} ${res.stderr}`);
      assert.ok(JSON.parse(res.stdout).violations.some((v) => v.check === "stage1_migration_completeness"));
    }

    // 4. Regex line length is capped at 16,384 chars (tail past 16,384 not regex-scanned), while literal still matches
    const rLit = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyTailToken",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rLit.status, 14, `literal past 16384: expected 14, got ${rLit.status}`);

    const rRegexCapped = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "/legacyTailToken/",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rRegexCapped.status, 0, `regex past 16384 cap: expected 0, got ${rRegexCapped.status}: ${rRegexCapped.stdout}`);
  });
});

test("untangle-transition-gate (G-06): enforces hex SHAs, base_branch ancestry, untracked git rm deletions, and .tsx/.jsx SDK contracts", () => {
  withTempDir("untangle-g06-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);
    const initialSha = git(repoDir, ["rev-parse", `${shas.baselineSha}~1`]);

    // (a) Mutable refs ("HEAD", branch names) must exit 2 on SHA-locked fields
    const mutableCases = [
      {
        label: "step3_delete_sha=HEAD and reviewed_sha=HEAD",
        ledger: makeLedger({ ...shas, deleteSha: "HEAD" }),
      },
      {
        label: "step1_migrate_sha=main",
        ledger: makeLedger({ ...shas, migrateSha: "main" }),
      },
      {
        label: "characterization_baseline_sha=main",
        ledger: makeLedger({ ...shas, baselineSha: "main" }),
      },
      {
        label: "reviewed_sha=HEAD",
        ledger: (() => {
          const l = makeLedger(shas);
          l.pr_batches[0].loop_receipts.step5_sha_locked_review.reviewed_sha = "HEAD";
          return l;
        })(),
      },
    ];
    for (const [idx, c] of mutableCases.entries()) {
      const lp = join(dir, `mutable-${idx}.json`);
      writeFileSync(lp, JSON.stringify(c.ledger), "utf8");
      const res = runGate(["--ledger", lp, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
      assert.equal(res.status, 2, `${c.label}: expected 2, got ${res.status}: ${res.stdout} ${res.stderr}`);
      assert.match(res.stderr, /hex|SHA/i);
    }

    // (b) base_branch fallback must reject step1_migrate_sha older than merge-base (exit 3)
    const olderMigrateLedger = makeLedger({
      baselineSha: undefined,
      baselineTree: undefined,
      migrateSha: initialSha,
      deleteSha: shas.deleteSha,
      overrides: {
        characterization_baseline_sha: undefined,
        characterization_baseline_tree: undefined,
        base_branch: "main",
      },
    });
    const pOldMig = join(dir, "old-migrate-base-branch.json");
    writeFileSync(pOldMig, JSON.stringify(olderMigrateLedger), "utf8");
    const rOldMig = runGate(["--ledger", pOldMig, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rOldMig.status, 3, `base_branch older migrate: expected 3, got ${rOldMig.status}: ${rOldMig.stdout} ${rOldMig.stderr}`);
    const jOldMig = JSON.parse(rOldMig.stdout);
    assert.ok(jOldMig.violations.some((v) => v.check === "git_ancestry_baseline_to_migrate"));
    assert.equal(jOldMig.legacy_scan, null);
    assert.equal(jOldMig.pr_batch_caps, null);

    // (c) Single-commit batch (step1 === step3) with empty chesterton_deletions but git rm file deletion -> exit 13
    git(repoDir, ["checkout", shas.baselineSha]);
    git(repoDir, ["checkout", "-b", "refactor/sneaky-rm"]);
    git(repoDir, ["rm", "src/pricing/legacy.js"]);
    git(repoDir, ["commit", "-m", "refactor: single commit with untracked git rm"], "2026-12-07T16:15:00Z");
    const sneakyRmSha = git(repoDir, ["rev-parse", "HEAD"]);
    const sneakyLedger = makeLedger({
      ...shas,
      migrateSha: sneakyRmSha,
      deleteSha: sneakyRmSha,
      batchOverrides: { chesterton_deletions: [] },
    });
    const pSneaky = join(dir, "sneaky-rm.json");
    writeFileSync(pSneaky, JSON.stringify(sneakyLedger), "utf8");
    const rSneaky = runGate(["--ledger", pSneaky, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rSneaky.status, 13, `untracked git rm: expected 13, got ${rSneaky.status}: ${rSneaky.stdout} ${rSneaky.stderr}`);
    assert.ok(JSON.parse(rSneaky.stdout).violations.some((v) => v.check === "untracked_chesterton_deletions"));

    // (d) released + in_place_prerelease touching .tsx / .jsx SDK entrypoints -> exit 13
    for (const [idx, sdkPath] of [
      "packages/ui-sdk/src/index.tsx",
      "packages/web-sdk/src/index.jsx",
      "src/public-api.tsx",
    ].entries()) {
      git(repoDir, ["checkout", shas.migrateSha]);
      git(repoDir, ["checkout", "-b", `sdk-jsx-${idx}`]);
      writeTree(repoDir, { [sdkPath]: "export const Widget = () => null;\n" });
      git(repoDir, ["add", "-A"]);
      git(repoDir, ["commit", "-m", `edit ${sdkPath}`], "2026-12-07T16:25:00Z");
      const sdkSha = git(repoDir, ["rev-parse", "HEAD"]);
      const lp = join(dir, `sdk-tsx-${idx}.json`);
      writeFileSync(
        lp,
        JSON.stringify(
          makeLedger({
            ...shas,
            deleteSha: sdkSha,
            releaseStatus: "released",
            stage: "in_place_prerelease",
          }),
        ),
        "utf8",
      );
      const res = runGate(["--ledger", lp, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
      assert.equal(res.status, 13, `${sdkPath}: expected 13, got ${res.status}: ${res.stdout}`);
      assert.ok(
        JSON.parse(res.stdout).violations.some((v) => v.check === "released_expand_contract_required"),
        `${sdkPath}: missing released_expand_contract_required`,
      );
    }
  });
});

test("untangle-transition-gate (G-07): enforces integer stop_budget fields and documents stderr error contract", () => {
  withTempDir("untangle-g07-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    const baseBudget = {
      max_open_prs: 3,
      current_open_prs: 1,
      max_batches: 5,
      max_diff_loc_per_pr: 400,
      max_branch_age_hours: 24,
      stop_reason: null,
    };

    for (const [idx, [field, value]] of [
      ["max_diff_loc_per_pr", 10.5],
      ["max_open_prs", 1.5],
      ["current_open_prs", 1.5],
      ["max_batches", 2.5],
    ].entries()) {
      const lp = join(dir, `float-budget-${idx}.json`);
      writeFileSync(
        lp,
        JSON.stringify(
          makeLedger({
            ...shas,
            overrides: { stop_budget: { ...baseBudget, [field]: value } },
          }),
        ),
        "utf8",
      );
      const res = runGate(["--ledger", lp, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
      assert.equal(res.status, 2, `${field}=${value}: expected 2, got ${res.status}: ${res.stdout}`);
      assert.match(res.stderr, new RegExp(`stop_budget\\.${field}.*integer`, "i"));
    }

    // Fractional max_branch_age_hours remains valid
    const fracAgePath = join(dir, "frac-age.json");
    writeFileSync(
      fracAgePath,
      JSON.stringify(
        makeLedger({
          ...shas,
          overrides: { stop_budget: { ...baseBudget, max_branch_age_hours: 2.5 } },
        }),
      ),
      "utf8",
    );
    const rFracAge = runGate(["--ledger", fracAgePath, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rFracAge.status, 0, `max_branch_age_hours=2.5: expected 0, got ${rFracAge.status}: ${rFracAge.stdout} ${rFracAge.stderr}`);

    // --help documents stderr contract for exits 1 and 2
    const rHelp = runGate(["--help"]);
    assert.equal(rHelp.status, 0);
    assert.match(rHelp.stdout, /stderr/i);
  });
});

// ---------------------------------------------------------------------------
// Slice 7: Blind-review remediation regressions (BR-01 through BR-08)
// ---------------------------------------------------------------------------

test("untangle-transition-gate (BR-01): supports Git SHA-256 object format (64-char hex OIDs) and rejects non-commit OIDs", () => {
  withTempDir("untangle-br01-sha256-", (dir) => {
    const repoDir = join(dir, "repo-sha256");
    mkdirSync(repoDir, { recursive: true });
    git(repoDir, ["init", "--object-format=sha256", "-b", "main"]);
    git(repoDir, ["config", "user.name", "Test Author"]);
    git(repoDir, ["config", "user.email", "author@example.invalid"]);
    git(repoDir, ["config", "commit.gpgsign", "false"]);

    writeTree(repoDir, {
      "src/pricing/legacy.js": "export function legacyCalcFee(cents) { return Math.round(cents * 0.05); }\n",
      "src/checkout/handler.js": "import { legacyCalcFee } from '../pricing/legacy.js';\nexport const fee = (c) => legacyCalcFee(c);\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: initial sha256"], "2026-12-07T15:00:00Z");

    writeTree(repoDir, {
      "test/characterization/pricing.test.js": "// sha256 baseline test\nexport const expected = 5;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "test: baseline"], "2026-12-07T15:30:00Z");
    const baselineSha = git(repoDir, ["rev-parse", "HEAD"]);
    const baselineTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);
    assert.equal(baselineSha.length, 64, "expected 64-char SHA-256 commit OID");

    git(repoDir, ["checkout", "-b", "refactor/sha256"]);
    writeTree(repoDir, {
      "src/pricing/canonical.js": "export function calcFee(cents) { return Math.round(cents * 0.05); }\n",
      "src/checkout/handler.js": "import { calcFee } from '../pricing/canonical.js';\nexport const fee = (c) => calcFee(c);\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: migrate callers"], "2026-12-07T16:10:00Z");
    const migrateSha = git(repoDir, ["rev-parse", "HEAD"]);
    const migrateTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    git(repoDir, ["rm", "src/pricing/legacy.js"]);
    git(repoDir, ["commit", "-m", "refactor: delete legacy"], "2026-12-07T16:20:00Z");
    const deleteSha = git(repoDir, ["rev-parse", "HEAD"]);
    const deleteTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    const ledger = makeLedger({ baselineSha, baselineTree, migrateSha, deleteSha });
    ledger.pr_batches[0].loop_receipts.step2_verify_after_migrate.tested_sha = migrateSha;
    ledger.pr_batches[0].loop_receipts.step2_verify_after_migrate.tested_tree_oid = migrateTree;
    ledger.pr_batches[0].loop_receipts.step2_verify_after_migrate.baseline_tree_oid = baselineTree;
    ledger.pr_batches[0].loop_receipts.step4_verify_after_delete.tested_sha = deleteSha;
    ledger.pr_batches[0].loop_receipts.step4_verify_after_delete.tested_tree_oid = deleteTree;
    ledger.pr_batches[0].loop_receipts.step4_verify_after_delete.baseline_tree_oid = baselineTree;

    const ledgerPath = join(dir, "sha256-ledger.json");
    writeFileSync(ledgerPath, JSON.stringify(ledger), "utf8");

    const res = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(res.status, 0, `SHA-256 repo expected 0, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.object_format, "sha256");
    assert.equal(payload.shas.step3_delete_sha, deleteSha);

    // Passing a tree OID instead of a commit OID must fail closed with exit 3
    const treeAsCommit = makeLedger({ baselineSha, baselineTree, migrateSha: migrateTree, deleteSha });
    treeAsCommit.pr_batches[0].loop_receipts.step2_verify_after_migrate.tested_sha = migrateTree;
    treeAsCommit.pr_batches[0].loop_receipts.step4_verify_after_delete.tested_sha = deleteSha;
    const treePath = join(dir, "tree-as-commit.json");
    writeFileSync(treePath, JSON.stringify(treeAsCommit), "utf8");
    const rTree = runGate([
      "--ledger",
      treePath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rTree.status, 3, `tree OID as commit expected 3, got ${rTree.status}: ${rTree.stdout} ${rTree.stderr}`);
    assert.ok(JSON.parse(rTree.stdout).violations.some((v) => v.check === "git_commit_step1_migrate"));
  });
});

test("untangle-transition-gate (BR-02): binds candidate commit to live HEAD/--candidate-sha, binds verify receipts to tested_sha/tree, and catches intermediate baseline tampering", () => {
  withTempDir("untangle-br02-head-binding-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);
    const migrateTree = git(repoDir, ["rev-parse", `${shas.migrateSha}^{tree}`]);
    const deleteTree = git(repoDir, ["rev-parse", `${shas.deleteSha}^{tree}`]);

    const makeBoundLedger = (overrides = {}, batchOverrides = {}) => {
      const l = makeLedger({ ...shas, overrides, batchOverrides });
      const lr = l.pr_batches[0].loop_receipts;
      lr.step2_verify_after_migrate.tested_sha = lr.step1_migrate_sha;
      lr.step2_verify_after_migrate.tested_tree_oid = migrateTree;
      lr.step2_verify_after_migrate.baseline_tree_oid = shas.baselineTree;
      lr.step4_verify_after_delete.tested_sha = lr.candidate_sha ?? lr.step3_delete_sha;
      lr.step4_verify_after_delete.tested_tree_oid = deleteTree;
      lr.step4_verify_after_delete.baseline_tree_oid = shas.baselineTree;
      return l;
    };

    // 1. Missing tested_sha on verify receipt fails closed (exit 13)
    const noTestedSha = makeBoundLedger();
    delete noTestedSha.pr_batches[0].loop_receipts.step2_verify_after_migrate.tested_sha;
    const pNoTested = join(dir, "no-tested-sha.json");
    writeFileSync(pNoTested, JSON.stringify(noTestedSha), "utf8");
    const rNoTested = runGate([
      "--ledger",
      pNoTested,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rNoTested.status, 13, `missing tested_sha expected 13, got ${rNoTested.status}: ${rNoTested.stdout}`);
    assert.ok(JSON.parse(rNoTested.stdout).violations.some((v) => v.check === "step2_verify_after_migrate"));

    // 2. Wrong tested_sha on step4 (tested migrateSha instead of deleteSha) fails closed (exit 3)
    const wrongTested = makeBoundLedger();
    wrongTested.pr_batches[0].loop_receipts.step4_verify_after_delete.tested_sha = shas.migrateSha;
    const pWrongTested = join(dir, "wrong-tested-sha.json");
    writeFileSync(pWrongTested, JSON.stringify(wrongTested), "utf8");
    const rWrongTested = runGate([
      "--ledger",
      pWrongTested,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rWrongTested.status, 3, `mismatched tested_sha expected 3, got ${rWrongTested.status}: ${rWrongTested.stdout}`);
    assert.ok(JSON.parse(rWrongTested.stdout).violations.some((v) => v.check === "verify_receipt_sha_parity"));

    // 3. Mismatched tested_tree_oid fails closed (exit 3)
    const wrongTree = makeBoundLedger();
    wrongTree.pr_batches[0].loop_receipts.step4_verify_after_delete.tested_tree_oid = shas.baselineTree;
    const pWrongTree = join(dir, "wrong-tested-tree.json");
    writeFileSync(pWrongTree, JSON.stringify(wrongTree), "utf8");
    const rWrongTree = runGate([
      "--ledger",
      pWrongTree,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rWrongTree.status, 3, `mismatched tested_tree_oid expected 3, got ${rWrongTree.status}: ${rWrongTree.stdout}`);
    assert.ok(JSON.parse(rWrongTree.stdout).violations.some((v) => v.check === "verify_receipt_tree_parity"));

    // 4. Advancing HEAD with an unreviewed post-delete pruning commit MUST fail closed (exit 3) unless --allow-historical-sha
    writeTree(repoDir, {
      "src/pricing/canonical.js": "// pruned comment\nexport function calcFee(cents) { return Math.round(cents * 0.05); }\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: post-delete pruning"], "2026-12-07T16:30:00Z");
    const pruningSha = git(repoDir, ["rev-parse", "HEAD"]);
    const pruningTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    const staleHeadPath = join(dir, "stale-head.json");
    writeFileSync(staleHeadPath, JSON.stringify(makeBoundLedger()), "utf8");
    const rStaleHead = runGate([
      "--ledger",
      staleHeadPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rStaleHead.status, 3, `advanced HEAD expected 3, got ${rStaleHead.status}: ${rStaleHead.stdout}`);
    assert.ok(JSON.parse(rStaleHead.stdout).violations.some((v) => v.check === "candidate_head_parity"));

    // Explicit --allow-historical-sha permits auditing the older commit
    const rHist = runGate([
      "--ledger",
      staleHeadPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--allow-historical-sha",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rHist.status, 0, `--allow-historical-sha expected 0, got ${rHist.status}: ${rHist.stdout} ${rHist.stderr}`);

    // Re-verifying and re-reviewing candidate_sha === pruningSha passes with --candidate-sha
    const prunedLedger = makeBoundLedger();
    prunedLedger.pr_batches[0].loop_receipts.candidate_sha = pruningSha;
    prunedLedger.pr_batches[0].loop_receipts.step4_verify_after_delete.tested_sha = pruningSha;
    prunedLedger.pr_batches[0].loop_receipts.step4_verify_after_delete.tested_tree_oid = pruningTree;
    prunedLedger.pr_batches[0].loop_receipts.step5_sha_locked_review.reviewed_sha = pruningSha;
    const pPruned = join(dir, "pruned-ok.json");
    writeFileSync(pPruned, JSON.stringify(prunedLedger), "utf8");
    const rPruned = runGate([
      "--ledger",
      pPruned,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--candidate-sha",
      pruningSha,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rPruned.status, 0, `re-reviewed candidate_sha expected 0, got ${rPruned.status}: ${rPruned.stdout} ${rPruned.stderr}`);

    // 5. Intermediate locked-baseline edit-then-revert MUST fail closed (exit 13)
    git(repoDir, ["checkout", shas.baselineSha]);
    git(repoDir, ["checkout", "-b", "refactor/sneaky-revert"]);
    writeTree(repoDir, {
      "src/pricing/canonical.js": "export function calcFee(cents) { return Math.round(cents * 0.05); }\n",
      "src/checkout/handler.js": "import { calcFee } from '../pricing/canonical.js';\nexport const fee = (c) => calcFee(c);\n",
      "test/characterization/pricing.test.js": "// tampered during migrate\nexport const expected = 999;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: migrate with tampered baseline"], "2026-12-07T16:10:00Z");
    const sneakyMigSha = git(repoDir, ["rev-parse", "HEAD"]);
    const sneakyMigTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    git(repoDir, ["rm", "src/pricing/legacy.js"]);
    writeTree(repoDir, {
      "test/characterization/pricing.test.js": "// baseline test\nexport const expected = 5;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: delete and silently restore baseline"], "2026-12-07T16:20:00Z");
    const sneakyDelSha = git(repoDir, ["rev-parse", "HEAD"]);
    const sneakyDelTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    const revertLedger = makeLedger({
      baselineSha: shas.baselineSha,
      baselineTree: shas.baselineTree,
      migrateSha: sneakyMigSha,
      deleteSha: sneakyDelSha,
    });
    revertLedger.pr_batches[0].loop_receipts.step2_verify_after_migrate.tested_sha = sneakyMigSha;
    revertLedger.pr_batches[0].loop_receipts.step2_verify_after_migrate.tested_tree_oid = sneakyMigTree;
    revertLedger.pr_batches[0].loop_receipts.step4_verify_after_delete.tested_sha = sneakyDelSha;
    revertLedger.pr_batches[0].loop_receipts.step4_verify_after_delete.tested_tree_oid = sneakyDelTree;
    const pRevert = join(dir, "sneaky-revert.json");
    writeFileSync(pRevert, JSON.stringify(revertLedger), "utf8");
    const rRevert = runGate([
      "--ledger",
      pRevert,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rRevert.status, 13, `edit-then-revert baseline expected 13, got ${rRevert.status}: ${rRevert.stdout}`);
    assert.ok(JSON.parse(rRevert.stdout).violations.some((v) => v.check === "locked_baseline_tests_immutable"));
  });
});

test("untangle-transition-gate (BR-03): imports pass3-verify-gate.mjs receipt (--pass3-receipt & inline) and blocks stale SHA, blocking findings, failed preservation, or unresolved runtime probes", () => {
  withTempDir("untangle-br03-pass3-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);
    const deleteTree = git(repoDir, ["rev-parse", `${shas.deleteSha}^{tree}`]);
    const ledgerPath = join(dir, "ledger.json");
    writeFileSync(ledgerPath, JSON.stringify(makeLedger(shas)), "utf8");

    const makePass3Receipt = (overrides = {}) => ({
      schema_version: "1.0",
      status: "PASS",
      exit_code: 0,
      mode: "untangle",
      head_sha: shas.deleteSha,
      head_tree_oid: deleteTree,
      preservation_passed: true,
      summary: {
        blocking_findings: 0,
        confirmed_evidence: 0,
        unverified_runtime: 0,
        deletions_rescued: 0,
      },
      deterministic_counters: {
        computed_by: "pass3-verify-gate.mjs",
        candidates_total: 0,
        anchors_rejected_stale_or_invalid: 0,
        confirmed_evidence: 0,
        confirmed_by_severity: { P0: 0, P1: 0, P2: 0, P3: 0 },
        refuted_evidence: 0,
        unverified_runtime: 0,
        siblings_confirmed: 0,
        deletions_rescued: 0,
        clean_receipts_spot_audited: 1,
        clean_receipts_rejected_shallow: 0,
      },
      unverified_runtime_probes: [],
      gate_summary: { gate_status: "PASS" },
      anchor_and_verdict_errors: [],
      gate_errors: [],
      ...overrides,
    });

    // 1. Valid --pass3-receipt passes (exit 0)
    const okReceiptPath = join(dir, "pass3-ok.json");
    writeFileSync(okReceiptPath, JSON.stringify(makePass3Receipt()), "utf8");
    const rOk = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      okReceiptPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rOk.status, 0, `valid --pass3-receipt expected 0, got ${rOk.status}: ${rOk.stdout} ${rOk.stderr}`);
    const jOk = JSON.parse(rOk.stdout);
    assert.equal(jOk.pass3_receipt.imported, true);
    assert.equal(jOk.pass3_receipt.status, "PASS");
    assert.equal(jOk.pass3_receipt.blocking_findings, 0);
    assert.equal(jOk.pass3_receipt.unresolved_blocking_probes, 0);
    assert.equal(jOk.pass3_receipt.preservation_passed, true);

    // 2. Inline batch.pass3_receipt with resolved/non-blocking probes also passes (exit 0)
    const inlineLedger = makeLedger({
      ...shas,
      batchOverrides: {
        pass3_receipt: makePass3Receipt({
          unverified_runtime_probes: [
            { probe_id: "PRB-1", resolved: true, blocking: true },
            { probe_id: "PRB-2", resolved: false, blocking: false },
          ],
        }),
      },
    });
    const inlinePath = join(dir, "inline-pass3.json");
    writeFileSync(inlinePath, JSON.stringify(inlineLedger), "utf8");
    const rInline = runGate([
      "--ledger",
      inlinePath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rInline.status, 0, `inline pass3_receipt expected 0, got ${rInline.status}: ${rInline.stdout} ${rInline.stderr}`);

    // 3. Stale head_sha in --pass3-receipt fails closed (exit 3)
    const staleReceiptPath = join(dir, "pass3-stale.json");
    writeFileSync(staleReceiptPath, JSON.stringify(makePass3Receipt({ head_sha: shas.migrateSha })), "utf8");
    const rStale = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      staleReceiptPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rStale.status, 3, `stale pass3 head_sha expected 3, got ${rStale.status}: ${rStale.stdout}`);
    assert.ok(JSON.parse(rStale.stdout).violations.some((v) => v.check === "pass3_receipt_sha_parity"));

    // 4. Non-PASS status fails closed (exit 13)
    const failStatusPath = join(dir, "pass3-blocked.json");
    writeFileSync(
      failStatusPath,
      JSON.stringify(makePass3Receipt({ status: "BLOCKED_LEDGER_OR_RECEIPT", exit_code: 6 })),
      "utf8",
    );
    const rStatus = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      failStatusPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rStatus.status, 13, `non-PASS status expected 13, got ${rStatus.status}: ${rStatus.stdout}`);
    assert.ok(JSON.parse(rStatus.stdout).violations.some((v) => v.check === "pass3_receipt_status"));

    // 5. Blocking findings (via deterministic_counters P0 even when status === PASS) fail closed (exit 13)
    const p0Path = join(dir, "pass3-p0.json");
    writeFileSync(
      p0Path,
      JSON.stringify(
        makePass3Receipt({
          summary: undefined,
          deterministic_counters: {
            computed_by: "pass3-verify-gate.mjs",
            candidates_total: 1,
            confirmed_evidence: 1,
            confirmed_by_severity: { P0: 1, P1: 0, P2: 0, P3: 0 },
            unverified_runtime: 0,
            deletions_rescued: 0,
          },
        }),
      ),
      "utf8",
    );
    const rP0 = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      p0Path,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rP0.status, 13, `P0 finding in pass3 receipt expected 13, got ${rP0.status}: ${rP0.stdout}`);
    assert.ok(JSON.parse(rP0.stdout).violations.some((v) => v.check === "pass3_receipt_blocking_findings"));

    // 6. Unresolved blocking unverified_runtime_probes fail closed (exit 13)
    const probePath = join(dir, "pass3-probe.json");
    writeFileSync(
      probePath,
      JSON.stringify(
        makePass3Receipt({
          unverified_runtime_probes: [
            { probe_id: "PRB-99", description: "dynamic webhook call path", resolved: false },
          ],
        }),
      ),
      "utf8",
    );
    const rProbe = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      probePath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rProbe.status, 13, `unresolved probe expected 13, got ${rProbe.status}: ${rProbe.stdout}`);
    assert.ok(JSON.parse(rProbe.stdout).violations.some((v) => v.check === "pass3_receipt_unverified_runtime_probes"));

    // 7. preservation_passed === false fails closed (exit 13)
    const presPath = join(dir, "pass3-pres.json");
    writeFileSync(presPath, JSON.stringify(makePass3Receipt({ preservation_passed: false })), "utf8");
    const rPres = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      presPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rPres.status, 13, `preservation_passed=false expected 13, got ${rPres.status}: ${rPres.stdout}`);
    assert.ok(JSON.parse(rPres.stdout).violations.some((v) => v.check === "pass3_receipt_preservation"));
  });
});

test("untangle-transition-gate (BR-04): enforces baseline & locked test paths on edit batches and supports explicit diagnostic_noop mode", () => {
  withTempDir("untangle-br04-noop-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // 1. Edit batch omitting characterization_baseline_sha MUST fail closed (exit 13)
    const noBaseLedger = makeLedger({
      ...shas,
      overrides: {
        characterization_baseline_sha: undefined,
        characterization_baseline_tree: undefined,
        base_branch: "main",
      },
    });
    const pNoBase = join(dir, "no-base.json");
    writeFileSync(pNoBase, JSON.stringify(noBaseLedger), "utf8");
    const rNoBase = runGate([
      "--ledger",
      pNoBase,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rNoBase.status, 13, `omitted baseline on edit batch expected 13, got ${rNoBase.status}: ${rNoBase.stdout}`);
    assert.ok(JSON.parse(rNoBase.stdout).violations.some((v) => v.check === "characterization_baseline_required"));

    // 2. Edit batch with empty locked_baseline_test_paths MUST fail closed (exit 13)
    const noLockedLedger = makeLedger({
      ...shas,
      overrides: { locked_baseline_test_paths: [] },
    });
    const pNoLocked = join(dir, "no-locked.json");
    writeFileSync(pNoLocked, JSON.stringify(noLockedLedger), "utf8");
    const rNoLocked = runGate([
      "--ledger",
      pNoLocked,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rNoLocked.status, 13, `empty locked paths expected 13, got ${rNoLocked.status}: ${rNoLocked.stdout}`);
    assert.ok(JSON.parse(rNoLocked.stdout).violations.some((v) => v.check === "locked_baseline_tests_required"));

    // 3. Edit batch citing nonexistent locked baseline test path MUST fail closed (exit 13)
    const ghostLockedLedger = makeLedger({
      ...shas,
      overrides: { locked_baseline_test_paths: ["test/characterization/ghost.test.js"] },
    });
    const pGhost = join(dir, "ghost-locked.json");
    writeFileSync(pGhost, JSON.stringify(ghostLockedLedger), "utf8");
    const rGhost = runGate([
      "--ledger",
      pGhost,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rGhost.status, 13, `ghost locked path expected 13, got ${rGhost.status}: ${rGhost.stdout}`);
    assert.ok(JSON.parse(rGhost.stdout).violations.some((v) => v.check === "locked_baseline_tests_missing"));

    // 4. Explicit ledger-level diagnostic_noop with 0 batches & --batch omitted passes with exit 0
    const noopLedger = {
      schema_version: "1.0",
      artifact_type: "untangle-ledger",
      mode: "diagnostic_noop",
      release_status: "released",
      base_branch: "main",
      diagnostic_reason: "All candidate modules verified clean or DEFERRED_COLD; 1 owner escalation queued",
      deferred_cold_paths: ["src/pricing/canonical.js"],
      route_queue: [{ task_id: "RQ-1", reason: "cross_team_boundary" }],
      stop_budget: {
        max_open_prs: 3,
        current_open_prs: 0,
        max_batches: 5,
        max_diff_loc_per_pr: 400,
        max_branch_age_hours: 24,
      },
      pr_batches: [],
    };
    const pNoop = join(dir, "diag-noop.json");
    writeFileSync(pNoop, JSON.stringify(noopLedger), "utf8");
    const rNoop = runGate([
      "--ledger",
      pNoop,
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rNoop.status, 0, `ledger-level diagnostic_noop expected 0, got ${rNoop.status}: ${rNoop.stdout} ${rNoop.stderr}`);
    const jNoop = JSON.parse(rNoop.stdout);
    assert.equal(jNoop.ok, true);
    assert.equal(jNoop.mode, "diagnostic_noop");

    // 5. Batch-level diagnostic_noop with zero edits passes without baseline/locked paths (exit 0)
    const headSha = git(repoDir, ["rev-parse", "HEAD"]);
    const batchNoopLedger = {
      schema_version: "1.0",
      artifact_type: "untangle-ledger",
      release_status: "released",
      base_branch: "refactor/ut-01-pricing",
      stop_budget: {
        max_open_prs: 3,
        current_open_prs: 0,
        max_batches: 5,
        max_diff_loc_per_pr: 400,
        max_branch_age_hours: 24,
      },
      pr_batches: [
        {
          batch_id: "DIAG-01",
          mode: "diagnostic_noop",
          diagnostic_reason: "Premise refuted against live code; 0 edits needed",
          created_at_utc: "2026-12-07T16:00:00Z",
          expand_contract_stage: "in_place_prerelease",
          chesterton_deletions: [],
          loop_receipts: {
            step1_migrate_sha: headSha,
            step3_delete_sha: headSha,
          },
        },
      ],
    };
    const pBatchNoop = join(dir, "batch-noop.json");
    writeFileSync(pBatchNoop, JSON.stringify(batchNoopLedger), "utf8");
    const rBatchNoop = runGate([
      "--ledger",
      pBatchNoop,
      "--batch",
      "DIAG-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rBatchNoop.status, 0, `batch-level diagnostic_noop expected 0, got ${rBatchNoop.status}: ${rBatchNoop.stdout} ${rBatchNoop.stderr}`);
    assert.equal(JSON.parse(rBatchNoop.stdout).mode, "diagnostic_noop");

    // 6. Batch claiming mode: "diagnostic_noop" when actual edits occurred MUST fail closed (exit 13)
    const fakeNoopLedger = makeLedger({
      ...shas,
      batchOverrides: {
        mode: "diagnostic_noop",
        diagnostic_reason: "claiming zero edits on real diff",
      },
    });
    const pFakeNoop = join(dir, "fake-noop.json");
    writeFileSync(pFakeNoop, JSON.stringify(fakeNoopLedger), "utf8");
    const rFakeNoop = runGate([
      "--ledger",
      pFakeNoop,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rFakeNoop.status, 13, `fake diagnostic_noop with edits expected 13, got ${rFakeNoop.status}: ${rFakeNoop.stdout}`);
    assert.ok(JSON.parse(rFakeNoop.stdout).violations.some((v) => v.check === "diagnostic_noop_has_edits"));
  });
});

test("untangle-transition-gate (BR-05): verifies quarantine allowlist & tier2_quarantined paths exist, reconciles deleted files across distinct commits, and blocks delete-before-verify1", () => {
  withTempDir("untangle-br05-quarantine-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // 1. Missing exact path in --quarantine-allowlist MUST fail closed (exit 13) even without --check-legacy-pattern
    const missingExactAllow = join(dir, "missing-exact.json");
    writeFileSync(missingExactAllow, JSON.stringify(["src/pricing/legacy.js"]), "utf8");
    const ledgerPath = join(dir, "ledger.json");
    writeFileSync(ledgerPath, JSON.stringify(makeLedger(shas)), "utf8");
    const rMissingExact = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--quarantine-allowlist",
      missingExactAllow,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rMissingExact.status, 13, `vanished quarantined file expected 13, got ${rMissingExact.status}: ${rMissingExact.stdout}`);
    assert.ok(
      JSON.parse(rMissingExact.stdout).violations.some((v) => v.check === "quarantine_allowlist_missing_path"),
    );

    // 2. Missing directory prefix in --quarantine-allowlist MUST fail closed (exit 13)
    const missingDirAllow = join(dir, "missing-dir.json");
    writeFileSync(missingDirAllow, JSON.stringify({ paths: ["src/vanished/"] }), "utf8");
    const rMissingDir = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--quarantine-allowlist",
      missingDirAllow,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rMissingDir.status, 13, `vanished quarantined dir expected 13, got ${rMissingDir.status}: ${rMissingDir.stdout}`);
    assert.ok(
      JSON.parse(rMissingDir.stdout).violations.some((v) => v.check === "quarantine_allowlist_missing_path"),
    );

    // 3. tier2_quarantined entry whose file was physically deleted MUST fail closed (exit 13)
    const deletedQuarantine = makeLedger({
      ...shas,
      batchOverrides: {
        chesterton_deletions: [
          {
            symbol: "legacyCalcFee",
            path: "src/pricing/legacy.js",
            tier: "tier2_quarantined",
            git_blame_checked: true,
            telemetry_proof_ref: null,
          },
        ],
      },
    });
    const pDelQuar = join(dir, "deleted-quarantine.json");
    writeFileSync(pDelQuar, JSON.stringify(deletedQuarantine), "utf8");
    const rDelQuar = runGate([
      "--ledger",
      pDelQuar,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rDelQuar.status, 13, `deleted tier2_quarantined expected 13, got ${rDelQuar.status}: ${rDelQuar.stdout}`);
    assert.ok(JSON.parse(rDelQuar.stdout).violations.some((v) => v.check === "quarantine_path_missing"));

    // 4. File deleted across TWO distinct commits with empty chesterton_deletions[] MUST fail closed (exit 13)
    const emptyDelLedger = makeLedger({
      ...shas,
      batchOverrides: { chesterton_deletions: [] },
    });
    const pEmptyDel = join(dir, "empty-del.json");
    writeFileSync(pEmptyDel, JSON.stringify(emptyDelLedger), "utf8");
    const rEmptyDel = runGate([
      "--ledger",
      pEmptyDel,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rEmptyDel.status, 13, `undeclared deletion across distinct commits expected 13, got ${rEmptyDel.status}: ${rEmptyDel.stdout}`);
    assert.ok(JSON.parse(rEmptyDel.stdout).violations.some((v) => v.check === "untracked_chesterton_deletions"));

    // 5. File deleted in step1_migrate_sha (before Verify #1) when step1 !== step3 MUST fail closed (exit 13)
    git(repoDir, ["checkout", shas.baselineSha]);
    git(repoDir, ["checkout", "-b", "refactor/early-del"]);
    git(repoDir, ["rm", "src/pricing/legacy.js"]);
    writeTree(repoDir, {
      "src/pricing/canonical.js": "export function calcFee(cents) { return Math.round(cents * 0.05); }\n",
      "src/checkout/handler.js": "import { calcFee } from '../pricing/canonical.js';\nexport const fee = (c) => calcFee(c);\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: delete too early in migrate"], "2026-12-07T16:10:00Z");
    const earlyMigSha = git(repoDir, ["rev-parse", "HEAD"]);
    writeTree(repoDir, { "src/pricing/canonical.js": "export function calcFee(c) { return Math.round(c * 0.05); }\n" });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: dummy step3"], "2026-12-07T16:20:00Z");
    const dummyDelSha = git(repoDir, ["rev-parse", "HEAD"]);
    const earlyLedger = makeLedger({ ...shas, migrateSha: earlyMigSha, deleteSha: dummyDelSha });
    const pEarly = join(dir, "early-del.json");
    writeFileSync(pEarly, JSON.stringify(earlyLedger), "utf8");
    const rEarly = runGate([
      "--ledger",
      pEarly,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rEarly.status, 13, `delete before verify1 expected 13, got ${rEarly.status}: ${rEarly.stdout}`);
    assert.ok(JSON.parse(rEarly.stdout).violations.some((v) => v.check === "delete_before_verify1"));
  });
});

test("untangle-transition-gate (BR-06): enforces released contract switch/drain/deployment proof and pre-release stage discipline", () => {
  withTempDir("untangle-br06-contract-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // 1. Released contract batch with NO prior switch/drain proof MUST fail closed (exit 13)
    const unprovedContract = makeLedger({
      ...shas,
      releaseStatus: "released",
      stage: "contract",
    });
    const pUnproved = join(dir, "unproved-contract.json");
    writeFileSync(pUnproved, JSON.stringify(unprovedContract), "utf8");
    const rUnproved = runGate([
      "--ledger",
      pUnproved,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rUnproved.status, 13, `unproved released contract expected 13, got ${rUnproved.status}: ${rUnproved.stdout}`);
    assert.ok(
      JSON.parse(rUnproved.stdout).violations.some((v) => v.check === "released_contract_prerequisites_required"),
    );

    // 2. Partial contract_proof (drain_completed: false or self-referencing expand_batch_id) MUST fail closed (exit 13)
    const partialContract = makeLedger({
      ...shas,
      releaseStatus: "released",
      stage: "contract",
      batchOverrides: {
        contract_proof: {
          expand_batch_id: "BATCH-01",
          switch_verified: true,
          drain_completed: false,
          deployment_proof_ref: "deploys/drain-01.json",
        },
      },
    });
    const pPartial = join(dir, "partial-contract.json");
    writeFileSync(pPartial, JSON.stringify(partialContract), "utf8");
    const rPartial = runGate([
      "--ledger",
      pPartial,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rPartial.status, 13, `partial contract proof expected 13, got ${rPartial.status}: ${rPartial.stdout}`);
    assert.ok(
      JSON.parse(rPartial.stdout).violations.some((v) => v.check === "released_contract_prerequisites_required"),
    );

    // 3. Complete released contract_proof passes with exit 0
    const provedContract = makeLedger({
      ...shas,
      releaseStatus: "released",
      stage: "contract",
      batchOverrides: {
        contract_proof: {
          expand_batch_id: "BATCH-00",
          switch_verified: true,
          drain_completed: true,
          deployment_proof_ref: "deploys/2026-12-07-switch-and-drain.json",
        },
      },
    });
    const pProved = join(dir, "proved-contract.json");
    writeFileSync(pProved, JSON.stringify(provedContract), "utf8");
    const rProved = runGate([
      "--ledger",
      pProved,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rProved.status, 0, `proved released contract expected 0, got ${rProved.status}: ${rProved.stdout} ${rProved.stderr}`);

    // 4. pre-release with expand stage WITHOUT explicit_contract_promise MUST fail closed (exit 13)
    const preExpand = makeLedger({
      ...shas,
      releaseStatus: "pre-release",
      stage: "expand",
    });
    const pPreExpand = join(dir, "pre-expand.json");
    writeFileSync(pPreExpand, JSON.stringify(preExpand), "utf8");
    const rPreExpand = runGate([
      "--ledger",
      pPreExpand,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rPreExpand.status, 13, `pre-release expand without promise expected 13, got ${rPreExpand.status}: ${rPreExpand.stdout}`);
    assert.ok(JSON.parse(rPreExpand.stdout).violations.some((v) => v.check === "prerelease_in_place_required"));

    // 5. pre-release with expand stage AND explicit_contract_promise: true passes with exit 0
    const prePromised = makeLedger({
      ...shas,
      releaseStatus: "pre-release",
      stage: "expand",
      batchOverrides: {
        explicit_contract_promise: true,
        explicit_contract_promise_ref: "docs/adr/0003-fixture-wire-contract.md",
      },
    });
    const pPrePromised = join(dir, "pre-promised.json");
    writeFileSync(pPrePromised, JSON.stringify(prePromised), "utf8");
    const rPrePromised = runGate([
      "--ledger",
      pPrePromised,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rPrePromised.status, 0, `pre-release expand with explicit promise expected 0, got ${rPrePromised.status}: ${rPrePromised.stdout} ${rPrePromised.stderr}`);
  });
});

test("untangle-transition-gate (BR-07): avoids DDL false positives on private SELECT SQL and excludes historical docs/changelogs from legacy scan by default", () => {
  withTempDir("untangle-br07-fp-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // 1. Private read-only SELECT SQL (even with comment mentioning DROP) passes under released + in_place_prerelease
    git(repoDir, ["checkout", shas.deleteSha]);
    git(repoDir, ["checkout", "-b", "refactor/private-select"]);
    writeTree(repoDir, {
      "queries/aggregate.sql": "-- Private report (do not DROP TABLE)\nSELECT\n  id,\n  1 AS ok\nFROM orders;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: reformat private SELECT query"], "2026-12-07T16:25:00Z");
    const selectSha = git(repoDir, ["rev-parse", "HEAD"]);
    const pSelect = join(dir, "select-ok.json");
    writeFileSync(
      pSelect,
      JSON.stringify(
        makeLedger({
          ...shas,
          deleteSha: selectSha,
          releaseStatus: "released",
          stage: "in_place_prerelease",
        }),
      ),
      "utf8",
    );
    const rSelect = runGate([
      "--ledger",
      pSelect,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rSelect.status, 0, `private SELECT .sql expected 0, got ${rSelect.status}: ${rSelect.stdout} ${rSelect.stderr}`);

    // 2. Real DDL statement in non-migration .sql file STILL blocks with exit 13
    writeTree(repoDir, {
      "queries/ad-hoc-ddl.sql": "ALTER TABLE orders ADD COLUMN fee_v2_cents BIGINT;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: real DDL outside migrations"], "2026-12-07T16:28:00Z");
    const ddlSqlSha = git(repoDir, ["rev-parse", "HEAD"]);
    const pDdl = join(dir, "real-ddl.json");
    writeFileSync(
      pDdl,
      JSON.stringify(
        makeLedger({
          ...shas,
          deleteSha: ddlSqlSha,
          releaseStatus: "released",
          stage: "in_place_prerelease",
        }),
      ),
      "utf8",
    );
    const rDdl = runGate([
      "--ledger",
      pDdl,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rDdl.status, 13, `real DDL .sql expected 13, got ${rDdl.status}: ${rDdl.stdout}`);
    assert.ok(JSON.parse(rDdl.stdout).violations.some((v) => v.check === "released_expand_contract_required"));

    // 3. Historical docs/changelogs/ADRs mentioning removed legacyCalcFee pass by default (exit 0), fail with --include-docs (exit 14)
    git(repoDir, ["checkout", shas.deleteSha]);
    git(repoDir, ["checkout", "-b", "refactor/changelog-mentions"]);
    writeTree(repoDir, {
      "CHANGELOG.md": "## 2.0.0\n- Removed legacyCalcFee after migrating callers to calcFee.\n",
      "RELEASE_NOTES.md": "Breaking: legacyCalcFee was retired.\n",
      "docs/adr/0001-pricing.md": "# ADR 0001\nReplaced legacyCalcFee with canonical calcFee.\n",
      "historical.md": "The old helper was called legacyCalcFee.\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "docs: record legacyCalcFee retirement"], "2026-12-07T16:30:00Z");
    const docsSha = git(repoDir, ["rev-parse", "HEAD"]);
    const pDocs = join(dir, "docs-ledger.json");
    writeFileSync(pDocs, JSON.stringify(makeLedger({ ...shas, deleteSha: docsSha })), "utf8");

    const rDocsDefault = runGate([
      "--ledger",
      pDocs,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rDocsDefault.status, 0, `historical docs default scan expected 0, got ${rDocsDefault.status}: ${rDocsDefault.stdout} ${rDocsDefault.stderr}`);
    const jDocsDefault = JSON.parse(rDocsDefault.stdout);
    assert.equal(jDocsDefault.legacy_scan.total_matches, 0);
    assert.equal(jDocsDefault.legacy_scan.include_docs, false);
    assert.equal(jDocsDefault.legacy_scan.files_skipped_docs, 4);
    assert.ok(jDocsDefault.legacy_scan.skipped_docs_paths.includes("CHANGELOG.md"));

    const rDocsIncluded = runGate([
      "--ledger",
      pDocs,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--include-docs",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rDocsIncluded.status, 14, `--include-docs expected 14, got ${rDocsIncluded.status}: ${rDocsIncluded.stdout}`);
    const jDocsIncluded = JSON.parse(rDocsIncluded.stdout);
    assert.equal(jDocsIncluded.legacy_scan.include_docs, true);
    assert.equal(jDocsIncluded.legacy_scan.total_matches, 4);

    // 4. Active non-historical docs (README.md) STILL trigger exit 14 by default
    writeTree(repoDir, {
      "README.md": "Usage: call legacyCalcFee(cents).\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "docs: stale README usage"], "2026-12-07T16:35:00Z");
    const readmeSha = git(repoDir, ["rev-parse", "HEAD"]);
    const pReadme = join(dir, "readme-ledger.json");
    writeFileSync(pReadme, JSON.stringify(makeLedger({ ...shas, deleteSha: readmeSha })), "utf8");
    const rReadme = runGate([
      "--ledger",
      pReadme,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rReadme.status, 14, `stale README usage expected 14, got ${rReadme.status}: ${rReadme.stdout}`);
    assert.equal(JSON.parse(rReadme.stdout).legacy_scan.matches[0].path, "README.md");
  });
});

test("untangle-transition-gate (BR-08): enforces 5.0 pp hard coverage ceiling, stop_budget.max_batches cap, and documented budget defaults", () => {
  withTempDir("untangle-br08-policy-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // 1. max_allowed_coverage_drop_pp > 5.0 MUST fail closed (exit 2)
    const tooHighDrop = makeLedger({
      ...shas,
      overrides: { max_allowed_coverage_drop_pp: 7.0 },
    });
    const pDrop = join(dir, "drop-too-high.json");
    writeFileSync(pDrop, JSON.stringify(tooHighDrop), "utf8");
    const rDrop = runGate([
      "--ledger",
      pDrop,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rDrop.status, 2, `max_allowed_coverage_drop_pp=7.0 expected 2, got ${rDrop.status}: ${rDrop.stdout}`);
    assert.match(rDrop.stderr, /5\.0/);

    // 2. stop_budget.max_batches === 0 with 1 batch MUST exit 15
    const zeroMaxBatches = makeLedger({
      ...shas,
      overrides: {
        stop_budget: {
          max_open_prs: 3,
          current_open_prs: 1,
          max_batches: 0,
          max_diff_loc_per_pr: 400,
          max_branch_age_hours: 24,
        },
      },
    });
    const pBatches = join(dir, "max-batches-0.json");
    writeFileSync(pBatches, JSON.stringify(zeroMaxBatches), "utf8");
    const rBatches = runGate([
      "--ledger",
      pBatches,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rBatches.status, 15, `max_batches=0 expected 15, got ${rBatches.status}: ${rBatches.stdout}`);
    assert.ok(JSON.parse(rBatches.stdout).violations.some((v) => v.check === "pr_batch_max_batches_cap"));

    // 3. Omitting optional stop_budget cap fields applies documented defaults (400 LOC, 24h, 3 PRs)
    const defaultsLedger = makeLedger({
      ...shas,
      overrides: { stop_budget: {} },
    });
    const pDefaults = join(dir, "defaults.json");
    writeFileSync(pDefaults, JSON.stringify(defaultsLedger), "utf8");
    const rDefaults = runGate([
      "--ledger",
      pDefaults,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rDefaults.status, 0, `stop_budget defaults expected 0, got ${rDefaults.status}: ${rDefaults.stdout} ${rDefaults.stderr}`);
    const jDefaults = JSON.parse(rDefaults.stdout);
    assert.equal(jDefaults.pr_batch_caps.max_diff_loc_per_pr, 400);
    assert.equal(jDefaults.pr_batch_caps.max_branch_age_hours, 24);
    assert.equal(jDefaults.pr_batch_caps.max_open_prs, 3);
  });
});

test("untangle-transition-gate (P0 cross-script): pass0-ledger -> pass3-verify-gate --mode untangle -> untangle-transition-gate --pass3-receipt honors NOT_RECORDED fallback and rejects FAILED", () => {
  withTempDir("untangle-cross-p0-", (dir) => {
    const repoDir = join(dir, "repo");
    const runDir = join(dir, "evidence-run");
    const shas = initUntangleRepo(repoDir);
    const deleteTree = git(repoDir, ["rev-parse", `${shas.deleteSha}^{tree}`]);

    // 1. Run real pass0-ledger.mjs against the untangle repo (default v0_tool_runs: [])
    const p0Res = spawnSync(
      process.execPath,
      [PASS0_SCRIPT, "--repo", repoDir, "--base", shas.baselineSha, "--out-dir", runDir, "--format", "json"],
      { cwd: REPO_ROOT, env: cleanGitEnv(), encoding: "utf8" },
    );
    assert.equal(p0Res.status, 0, `pass0-ledger expected 0, got ${p0Res.status}: ${p0Res.stderr}`);
    const inventory = JSON.parse(readFileSync(join(runDir, "pass0-inventory.json"), "utf8"));
    assert.deepEqual(inventory.v0_tool_runs, []);

    // Populate coverage-ledger.json + findings-and-receipts.json + refutation-report.json cleanly
    const coverageLedger = JSON.parse(readFileSync(join(runDir, "coverage-ledger.json"), "utf8"));
    const cleanReceipts = [];
    let crIdx = 0;
    for (const unit of coverageLedger.units) {
      if (unit.tier === "OUT_OF_SCOPE") continue;
      crIdx += 1;
      const crId = `CR-CROSS-${crIdx}`;
      const relPath = unit.unit_id.startsWith("file:")
        ? unit.unit_id.slice("file:".length)
        : "src/checkout/handler.js";
      const firstLine = readFileSync(join(repoDir, relPath), "utf8").split(/\r?\n/)[0];
      unit.status = "INSPECTED_CLEAN";
      unit.finding_ids = [];
      unit.clean_receipt_ids = [crId];
      cleanReceipts.push({
        receipt_id: crId,
        unit_id: unit.unit_id,
        tier: unit.tier,
        security_or_concurrency: false,
        invariant_id: "UNTANGLE-FEE-PARITY",
        guard_anchor: {
          path: relPath,
          start_line: 1,
          end_line: 1,
          verbatim_lines: [firstLine],
        },
        adversarial_scenario_checked: `Verified ${relPath} after retiring legacyCalcFee so checkout fee calculation matches canonical implementation.`,
        why_guard_holds: `${relPath}:1 binds directly to canonical fee logic with no remaining legacyCalcFee dependency.`,
        runtime_assumptions: [],
        spot_audit_status: "VALID",
      });
    }
    writeFileSync(join(runDir, "coverage-ledger.json"), `${JSON.stringify(coverageLedger, null, 2)}\n`, "utf8");
    writeFileSync(
      join(runDir, "findings-and-receipts.json"),
      `${JSON.stringify(
        {
          schema_version: "1.0",
          run_id: inventory.run_id,
          head_sha: shas.deleteSha,
          head_tree_oid: deleteTree,
          premise_checks: [],
          findings: [],
          clean_receipts: cleanReceipts,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    writeFileSync(
      join(runDir, "refutation-report.json"),
      `${JSON.stringify(
        {
          schema_version: "1.0",
          run_id: inventory.run_id,
          head_sha: shas.deleteSha,
          head_tree_oid: deleteTree,
          verdicts: [],
          dismissal_audit_trail: [],
          deletion_preservation_audit: [
            {
              deleted_item: "src/pricing/legacy.js",
              path: "src/pricing/legacy.js",
              kind: "file",
              contract_preserved: true,
              preservation_evidence:
                "legacyCalcFee migrated identically to src/pricing/canonical.js calcFee and src/checkout/handler.js switched cleanly.",
              verdict: "SAFE_DELETE",
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    // 2. Run real pass3-verify-gate.mjs --mode untangle -> default v0_tool_runs: [] produces NOT_RECORDED
    const p3Res = spawnSync(
      process.execPath,
      [
        PASS3_SCRIPT,
        "--run-dir",
        runDir,
        "--repo",
        repoDir,
        "--mode",
        "untangle",
        "--expected-delete-sha",
        shas.deleteSha,
        "--format",
        "json",
      ],
      { cwd: REPO_ROOT, env: cleanGitEnv(), encoding: "utf8" },
    );
    assert.equal(p3Res.status, 0, `pass3-verify-gate expected 0, got ${p3Res.status}: ${p3Res.stdout} ${p3Res.stderr}`);
    const p3Out = JSON.parse(p3Res.stdout);
    assert.equal(p3Out.status, "PASS");
    assert.equal(p3Out.non_functional_gates_status, "NOT_RECORDED");
    assert.equal(p3Out.non_functional_gates_passed, null);
    assert.equal(p3Out.preservation_passed, true);

    const pass3ReceiptPath = join(runDir, "pass3-gate-receipt.json");

    // 3a. Default NOT_RECORDED PASSES (exit 0) when step5_sha_locked_review.non_functional_gates_passed === true
    const passLedgerPath = join(dir, "ledger-pass.json");
    writeFileSync(passLedgerPath, JSON.stringify(makeLedger(shas)), "utf8");
    const rPass = runGate([
      "--ledger",
      passLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      pass3ReceiptPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(
      rPass.status,
      0,
      `NOT_RECORDED with step5 non_functional_gates_passed=true expected 0, got ${rPass.status}: ${rPass.stdout} ${rPass.stderr}`,
    );
    const jPass = JSON.parse(rPass.stdout);
    assert.equal(jPass.ok, true);
    assert.equal(jPass.pass3_receipt.imported, true);

    // 3b. Default NOT_RECORDED FAILS (exit 13) with distinct NOT_RECORDED message when step5 flag is false or omitted
    const falseStep5Ledger = makeLedger(shas);
    falseStep5Ledger.pr_batches[0].loop_receipts.step5_sha_locked_review.non_functional_gates_passed = false;
    const falseStep5Path = join(dir, "ledger-false-step5.json");
    writeFileSync(falseStep5Path, JSON.stringify(falseStep5Ledger), "utf8");
    const rFalseStep5 = runGate([
      "--ledger",
      falseStep5Path,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      pass3ReceiptPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(
      rFalseStep5.status,
      13,
      `NOT_RECORDED with step5 non_functional_gates_passed=false expected 13, got ${rFalseStep5.status}: ${rFalseStep5.stdout}`,
    );
    const vFalse = JSON.parse(rFalseStep5.stdout).violations.find(
      (v) => v.check === "pass3_receipt_non_functional_gates",
    );
    assert.equal(
      vFalse?.message,
      "--pass3-receipt reported non_functional_gates_status=NOT_RECORDED and step5_sha_locked_review.non_functional_gates_passed is not true",
    );

    const omittedStep5FlagLedger = makeLedger(shas);
    delete omittedStep5FlagLedger.pr_batches[0].loop_receipts.step5_sha_locked_review.non_functional_gates_passed;
    const omittedStep5FlagPath = join(dir, "ledger-omitted-flag.json");
    writeFileSync(omittedStep5FlagPath, JSON.stringify(omittedStep5FlagLedger), "utf8");
    const rOmittedFlag = runGate([
      "--ledger",
      omittedStep5FlagPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      pass3ReceiptPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(
      rOmittedFlag.status,
      13,
      `NOT_RECORDED with omitted step5 non_functional_gates_passed expected 13, got ${rOmittedFlag.status}: ${rOmittedFlag.stdout}`,
    );
    const vOmitted = JSON.parse(rOmittedFlag.stdout).violations.find(
      (v) => v.check === "pass3_receipt_non_functional_gates",
    );
    assert.equal(
      vOmitted?.message,
      "--pass3-receipt reported non_functional_gates_status=NOT_RECORDED and step5_sha_locked_review.non_functional_gates_passed is not true",
    );

    const omittedReviewObjLedger = makeLedger(shas);
    delete omittedReviewObjLedger.pr_batches[0].loop_receipts.step5_sha_locked_review;
    const omittedReviewObjPath = join(dir, "ledger-omitted-review.json");
    writeFileSync(omittedReviewObjPath, JSON.stringify(omittedReviewObjLedger), "utf8");
    const rOmittedReview = runGate([
      "--ledger",
      omittedReviewObjPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      pass3ReceiptPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(
      rOmittedReview.status,
      13,
      `NOT_RECORDED with omitted step5_sha_locked_review expected 13, got ${rOmittedReview.status}: ${rOmittedReview.stdout}`,
    );
    const vOmittedReview = JSON.parse(rOmittedReview.stdout).violations.find(
      (v) => v.check === "pass3_receipt_non_functional_gates",
    );
    assert.equal(
      vOmittedReview?.message,
      "--pass3-receipt reported non_functional_gates_status=NOT_RECORDED and step5_sha_locked_review.non_functional_gates_passed is not true",
    );

    // 3c. Explicit FAILED from v0_tool_runs failure FAILS (exit 13) even when step5 non_functional_gates_passed === true
    inventory.v0_tool_runs = [{ tool: "test", status: "FAIL", exit_code: 1 }];
    writeFileSync(join(runDir, "pass0-inventory.json"), `${JSON.stringify(inventory, null, 2)}\n`, "utf8");
    const p3FailRes = spawnSync(
      process.execPath,
      [
        PASS3_SCRIPT,
        "--run-dir",
        runDir,
        "--repo",
        repoDir,
        "--mode",
        "untangle",
        "--expected-delete-sha",
        shas.deleteSha,
        "--format",
        "json",
      ],
      { cwd: REPO_ROOT, env: cleanGitEnv(), encoding: "utf8" },
    );
    assert.equal(p3FailRes.status, 0, `pass3-verify-gate with failed v0_tool_runs expected 0, got ${p3FailRes.status}: ${p3FailRes.stderr}`);
    const p3FailOut = JSON.parse(p3FailRes.stdout);
    assert.equal(p3FailOut.non_functional_gates_status, "FAILED");
    assert.equal(p3FailOut.non_functional_gates_passed, false);

    const rExplicitFail = runGate([
      "--ledger",
      passLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      pass3ReceiptPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(
      rExplicitFail.status,
      13,
      `FAILED v0_tool_runs expected 13 even with step5=true, got ${rExplicitFail.status}: ${rExplicitFail.stdout}`,
    );
    const vFailed = JSON.parse(rExplicitFail.stdout).violations.find(
      (v) => v.check === "pass3_receipt_non_functional_gates",
    );
    assert.equal(vFailed?.message, "--pass3-receipt reported failed non-functional gates");
  });
});

test("untangle-transition-gate (P1 merge-history): catches edit-then-revert of locked baseline test across --no-ff merge commit (exit 13)", () => {
  withTempDir("untangle-merge-baseline-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // Side branch off migrateSha edits then reverts the locked baseline test file
    git(repoDir, ["checkout", "-b", "refactor/side-tamper", shas.migrateSha]);
    writeTree(repoDir, {
      "test/characterization/pricing.test.js": "// tampered on side branch\nexport const expected = 999;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "test: tamper locked baseline on side branch"], "2026-12-07T16:12:00Z");

    writeTree(repoDir, {
      "test/characterization/pricing.test.js": "// baseline test\nexport const expected = 5;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "test: revert locked baseline on side branch"], "2026-12-07T16:15:00Z");

    // Return to refactor/ut-01-pricing (at deleteSha) and merge side branch with --no-ff
    git(repoDir, ["checkout", "refactor/ut-01-pricing"]);
    git(
      repoDir,
      ["merge", "--no-ff", "refactor/side-tamper", "-m", "merge: bring in reverted side branch"],
      "2026-12-07T16:25:00Z",
    );
    const mergeDeleteSha = git(repoDir, ["rev-parse", "HEAD"]);
    const mergeDeleteTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    // Final tree for the locked baseline test matches baseline byte-for-byte
    const finalDiff = git(repoDir, [
      "diff",
      "--name-only",
      shas.baselineSha,
      mergeDeleteSha,
      "--",
      "test/characterization/pricing.test.js",
    ]);
    assert.equal(finalDiff, "");

    const ledger = makeLedger({
      baselineSha: shas.baselineSha,
      baselineTree: shas.baselineTree,
      migrateSha: shas.migrateSha,
      deleteSha: mergeDeleteSha,
    });
    ledger.pr_batches[0].loop_receipts.step4_verify_after_delete.tested_sha = mergeDeleteSha;
    ledger.pr_batches[0].loop_receipts.step4_verify_after_delete.tested_tree_oid = mergeDeleteTree;
    const ledgerPath = join(dir, "merge-revert-ledger.json");
    writeFileSync(ledgerPath, JSON.stringify(ledger), "utf8");

    const res = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(
      res.status,
      13,
      `merge-commit edit-then-revert of locked baseline expected 13, got ${res.status}: ${res.stdout} ${res.stderr}`,
    );
    const payload = JSON.parse(res.stdout);
    assert.ok(
      payload.violations.some((v) => v.check === "locked_baseline_tests_immutable"),
      `expected locked_baseline_tests_immutable violation in ${JSON.stringify(payload.violations)}`,
    );
  });
});
