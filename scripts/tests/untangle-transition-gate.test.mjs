import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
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

function runGate(args, { cwd = REPO_ROOT, extraEnv = {} } = {}) {
  return spawnSync(process.execPath, [GATE_SCRIPT, ...args], {
    cwd,
    env: cleanGitEnv(extraEnv),
    encoding: "utf8",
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
        exit_code: 0,
        executed_tests: 12,
        coverage_pct: 82.0,
        coverage_delta_pp: 0.2,
        baseline_tests_untouched: true,
        log_ref: "logs/verify1.log",
      },
      step3_delete_sha: deleteSha,
      step4_verify_after_delete: {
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
  assert.equal(runGate([]).status, 2);
  assert.equal(runGate(["--unknown-flag"]).status, 2);
  assert.equal(runGate(["--ledger", "/no/such/ledger.json", "--batch", "BATCH-01"]).status, 2);
  assert.equal(
    runGate(["--ledger", "a.json", "--batch", "B1", "--format", "yaml"]).status,
    2,
  );
  assert.equal(
    runGate(["--ledger", "a.json", "--batch", "B1", "--now-utc", "not-a-date"]).status,
    2,
  );

  withTempDir("untangle-schema-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    const badJsonPath = join(dir, "bad.json");
    writeFileSync(badJsonPath, "{not-valid-json", "utf8");
    assert.equal(
      runGate(["--ledger", badJsonPath, "--batch", "BATCH-01", "--repo", repoDir]).status,
      2,
    );

    const wrongVersionPath = join(dir, "wrong-ver.json");
    writeFileSync(
      wrongVersionPath,
      JSON.stringify(makeLedger({ ...shas, overrides: { schema_version: "2.0" } })),
      "utf8",
    );
    assert.equal(
      runGate(["--ledger", wrongVersionPath, "--batch", "BATCH-01", "--repo", repoDir]).status,
      2,
    );

    const wrongTypePath = join(dir, "wrong-type.json");
    writeFileSync(
      wrongTypePath,
      JSON.stringify(makeLedger({ ...shas, overrides: { artifact_type: "coverage-ledger" } })),
      "utf8",
    );
    assert.equal(
      runGate(["--ledger", wrongTypePath, "--batch", "BATCH-01", "--repo", repoDir]).status,
      2,
    );

    const validLedgerPath = join(dir, "valid.json");
    writeFileSync(validLedgerPath, JSON.stringify(makeLedger(shas)), "utf8");
    assert.equal(
      runGate(["--ledger", validLedgerPath, "--batch", "MISSING-BATCH", "--repo", repoDir]).status,
      2,
    );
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
    assert.equal(
      runGate(["--ledger", p3, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]).status,
      13,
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
    assert.equal(
      runGate(["--ledger", p5, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]).status,
      13,
    );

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

test("untangle-transition-gate: pre-release DDL in-place, base_branch fallback without baseline_sha, and expand-only empty deletions exit 0", () => {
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

    // Single-commit batch with empty chesterton_deletions AND omitted characterization_baseline_sha (uses base_branch)
    const ledger = makeLedger({
      baselineSha: undefined,
      baselineTree: undefined,
      migrateSha: ddlSha,
      deleteSha: ddlSha,
      releaseStatus: "pre-release",
      stage: "in_place_prerelease",
      overrides: {
        characterization_baseline_sha: undefined,
        characterization_baseline_tree: undefined,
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
