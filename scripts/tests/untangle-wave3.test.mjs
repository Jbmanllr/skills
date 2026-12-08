import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  ]) {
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
    writeFileSync(abs, content, "utf8");
  }
}

function runGate(args, { cwd = REPO_ROOT, timeout = 15000 } = {}) {
  return spawnSync(process.execPath, [GATE_SCRIPT, ...args], {
    cwd,
    env: cleanGitEnv(),
    encoding: "utf8",
    timeout,
  });
}

function initRepo(repoDir, { releaseStatus = "released", initialFiles = {} } = {}) {
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.name", "Test Author"]);
  git(repoDir, ["config", "user.email", "author@example.invalid"]);
  git(repoDir, ["config", "commit.gpgsign", "false"]);

  writeTree(repoDir, {
    "AGENTS.md": `# Demo Repo\n\n## Release status\n\n\`${releaseStatus}\`\n`,
    "src/app.js": "export function run() { return 1; }\n",
    "test/characterization/app.test.js": "export const expected = 1;\n",
    ...initialFiles,
  });
  git(repoDir, ["add", "-A"]);
  git(repoDir, ["commit", "-m", "chore: initial"], "2026-12-07T15:00:00Z");
  const mainSha = git(repoDir, ["rev-parse", "HEAD"]);
  const mainTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);
  return { mainSha, mainTree };
}

function makePass3Receipt(repoDir, { headSha, baseSha, mergeBaseSha, releaseStatus = "released", overrides = {} }) {
  const headTree = git(repoDir, ["rev-parse", `${headSha}^{tree}`]);
  return {
    schema_version: "1.0",
    artifact_type: "pass3-gate-receipt",
    status: "PASS",
    exit_code: 0,
    mode: "untangle",
    head_sha: headSha,
    head_tree_oid: headTree,
    reviewed_sha: headSha,
    base_sha: baseSha,
    merge_base_sha: mergeBaseSha ?? baseSha,
    release_status: releaseStatus,
    refuter_context_isolated: true,
    preservation_passed: true,
    preservation_status: "PASSED",
    non_functional_gates_status: "PASSED",
    non_functional_gates_passed: true,
    migration_completeness_passed: true,
    blocking_findings_count: 0,
    unverified_runtime_probes: [],
    anchor_and_verdict_errors: [],
    gate_errors: [],
    ...overrides,
  };
}

function makeLedger({
  baselineSha,
  baselineTree,
  migrateSha,
  deleteSha,
  releaseStatus = "released",
  stage = "expand",
  baseBranch = "main",
  lockedPaths = ["test/characterization/app.test.js"],
  overrides = {},
  batchOverrides = {},
}) {
  const ledger = {
    schema_version: "1.0",
    artifact_type: "untangle-ledger",
    run_id: "20261207-wave3",
    release_status: releaseStatus,
    release_status_source: "AGENTS.md#L5",
    policy_source: "origin/main",
    base_branch: baseBranch,
    characterization_baseline_sha: baselineSha,
    characterization_baseline_tree: baselineTree,
    locked_baseline_test_paths: lockedPaths,
    max_allowed_coverage_drop_pp: 2.5,
    stop_budget: {
      max_open_prs: 3,
      current_open_prs: 1,
      max_batches: 5,
      max_diff_loc_per_pr: 400,
      max_files_changed: 25,
      max_branch_age_hours: 24,
    },
    pr_batches: [
      {
        batch_id: "BATCH-01",
        transition_id: "TR-W3-01",
        created_at_utc: "2026-12-07T16:00:00Z",
        expand_contract_stage: stage,
        pr_status: "OPEN",
        chesterton_deletions: [],
        loop_receipts: {
          step1_migrate_sha: migrateSha,
          step2_verify_after_migrate: {
            tested_sha: migrateSha,
            exit_code: 0,
            executed_tests: 4,
            coverage_delta_pp: 0.0,
            baseline_tests_untouched: true,
          },
          step3_delete_sha: deleteSha,
          step4_verify_after_delete: {
            tested_sha: deleteSha,
            exit_code: 0,
            executed_tests: 4,
            coverage_delta_pp: 0.0,
            baseline_tests_untouched: true,
          },
          step5_sha_locked_review: {
            reviewed_sha: deleteSha,
            migration_completeness_passed: true,
            deletion_preservation_passed: true,
            non_functional_gates_passed: true,
          },
        },
        ...batchOverrides,
      },
    ],
    ...overrides,
  };
  if (baseBranch === null) {
    delete ledger.base_branch;
  }
  return ledger;
}

// ---------------------------------------------------------------------------
// W3-01 (P0-06 / R1): Mandatory base_branch on mode: "edit" batches
// ---------------------------------------------------------------------------

test("W3-01 (P0-06): omitting base_branch on edit batch fails closed instead of hiding smuggled DROP TABLE + 1200 LOC in baseline", () => {
  withTempDir("untangle-w3-01-", (dir) => {
    const repoDir = join(dir, "repo");
    const { mainSha } = initRepo(repoDir, {
      releaseStatus: "released",
      initialFiles: {
        "contracts/openapi.yaml": "openapi: 3.1.0\npaths:\n  /v1/users:\n    get: {}\n",
        "src/legacy.js": `${Array.from({ length: 600 }, (_, i) => `export const old${i} = ${i};`).join("\n")}\n`,
      },
    });

    git(repoDir, ["checkout", "-b", "refactor/smuggle-no-base"]);
    git(repoDir, ["rm", "contracts/openapi.yaml", "src/legacy.js"]);
    writeTree(repoDir, {
      "migrations/001_drop.sql": "DROP TABLE users;\n",
      "src/new.js": `${Array.from({ length: 600 }, (_, i) => `export const n${i} = ${i};`).join("\n")}\n`,
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "test: smuggle drop table + 1200 LOC into baseline"], "2026-12-07T15:30:00Z");
    const smuggledBaseSha = git(repoDir, ["rev-parse", "HEAD"]);
    const smuggledBaseTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    writeTree(repoDir, { "src/app.js": "export function run() { return 2; }\n" });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: tiny 1-line migrate"], "2026-12-07T16:10:00Z");
    const headSha = git(repoDir, ["rev-parse", "HEAD"]);

    const receiptPath = join(dir, "pass3.json");
    writeFileSync(
      receiptPath,
      JSON.stringify(
        makePass3Receipt(repoDir, {
          headSha,
          baseSha: smuggledBaseSha,
          mergeBaseSha: smuggledBaseSha,
        }),
      ),
      "utf8",
    );

    const ledger = makeLedger({
      baselineSha: smuggledBaseSha,
      baselineTree: smuggledBaseTree,
      migrateSha: headSha,
      deleteSha: headSha,
      releaseStatus: "released",
      stage: "in_place_prerelease",
      baseBranch: null,
    });
    const ledgerPath = join(dir, "ledger-no-base.json");
    writeFileSync(ledgerPath, JSON.stringify(ledger), "utf8");

    const res = runGate([
      "--ledger",
      ledgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      receiptPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.ok(
      res.status === 2 || res.status === 13,
      `omitted base_branch on edit batch must fail closed (exit 2 or 13), got ${res.status}: stdout=${res.stdout} stderr=${res.stderr}`,
    );
    assert.match(`${res.stdout}\n${res.stderr}`, /base_branch/i);
  });
});

// ---------------------------------------------------------------------------
// W3-02 (P0-05 / R2 / UE-H1): Canonical release_status from origin/<base>:AGENTS.md + receipt parity
// ---------------------------------------------------------------------------

test("W3-02 (P0-05): resolves canonical release_status from origin/<base>:AGENTS.md (fallback local <base>) and fails closed on ANY mismatch", () => {
  withTempDir("untangle-w3-02-", (dir) => {
    // 1. Remote origin/main declares released; stale local main & candidate edit try to claim pre-release
    const bareOrigin = join(dir, "origin.git");
    mkdirSync(bareOrigin, { recursive: true });
    git(bareOrigin, ["init", "--bare", "-b", "main"]);

    const repoDir = join(dir, "repo");
    const { mainSha: staleLocalMainSha, mainTree: staleLocalMainTree } = initRepo(repoDir, {
      releaseStatus: "pre-release",
    });
    git(repoDir, ["remote", "add", "origin", bareOrigin]);
    git(repoDir, ["push", "-u", "origin", "main"]);

    // Owner flips origin/main to released from a second clone
    const ownerDir = join(dir, "owner");
    git(dir, ["clone", bareOrigin, ownerDir]);
    git(ownerDir, ["config", "user.name", "Repo Owner"]);
    git(ownerDir, ["config", "user.email", "owner@example.invalid"]);
    git(ownerDir, ["config", "commit.gpgsign", "false"]);
    writeTree(ownerDir, {
      "AGENTS.md": "# Demo Repo\n\n## Release status\n\n`released`\n",
    });
    git(ownerDir, ["add", "AGENTS.md"]);
    git(ownerDir, ["commit", "-m", "chore: promote repo to released"], "2026-12-07T15:10:00Z");
    git(ownerDir, ["push", "origin", "main"]);

    // Fetch origin/main into worker repo WITHOUT fast-forwarding local main!
    git(repoDir, ["fetch", "origin"]);

    // Candidate branch off stale local main tries DROP TABLE + editing AGENTS.md to pre-release
    git(repoDir, ["checkout", "-b", "refactor/spoof-prerelease", staleLocalMainSha]);
    writeTree(repoDir, {
      "AGENTS.md": "# Demo Repo\n\n## Release status\n\n`pre-release`\n",
      "migrations/001_drop.sql": "DROP TABLE users;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: drop users claiming pre-release"], "2026-12-07T16:10:00Z");
    const spoofSha = git(repoDir, ["rev-parse", "HEAD"]);

    const p3ReleasedPath = join(dir, "p3-released.json");
    writeFileSync(
      p3ReleasedPath,
      JSON.stringify(
        makePass3Receipt(repoDir, {
          headSha: spoofSha,
          baseSha: staleLocalMainSha,
          mergeBaseSha: staleLocalMainSha,
          releaseStatus: "released",
        }),
      ),
      "utf8",
    );

    const spoofLedger = makeLedger({
      baselineSha: staleLocalMainSha,
      baselineTree: staleLocalMainTree,
      migrateSha: spoofSha,
      deleteSha: spoofSha,
      releaseStatus: "pre-release",
      stage: "in_place_prerelease",
    });
    const spoofLedgerPath = join(dir, "spoof-ledger.json");
    writeFileSync(spoofLedgerPath, JSON.stringify(spoofLedger), "utf8");

    const rSpoof = runGate([
      "--ledger",
      spoofLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      p3ReleasedPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rSpoof.status, 13, `origin/main released vs ledger pre-release must exit 13, got ${rSpoof.status}: ${rSpoof.stdout}`);
    const jSpoof = JSON.parse(rSpoof.stdout);
    assert.ok(
      jSpoof.violations.some((v) => v.check === "release_status_policy_mismatch"),
      `expected release_status_policy_mismatch, got ${JSON.stringify(jSpoof.violations)}`,
    );
    assert.ok(
      jSpoof.violations.some((v) => v.check === "pass3_receipt_release_status_mismatch"),
      `expected pass3_receipt_release_status_mismatch, got ${JSON.stringify(jSpoof.violations)}`,
    );

    // 2. Local repo (no remote): AGENTS.md pre-release + ledger pre-release, but Pass 3 receipt claims released -> exit 13
    const localRepo = join(dir, "local-repo");
    const { mainSha: lMain, mainTree: lTree } = initRepo(localRepo, { releaseStatus: "pre-release" });
    git(localRepo, ["checkout", "-b", "refactor/local-ok"]);
    writeTree(localRepo, { "src/app.js": "export function run() { return 2; }\n" });
    git(localRepo, ["add", "-A"]);
    git(localRepo, ["commit", "-m", "refactor: update app"], "2026-12-07T16:10:00Z");
    const lHead = git(localRepo, ["rev-parse", "HEAD"]);

    const lLedgerPath = join(dir, "local-ledger.json");
    writeFileSync(
      lLedgerPath,
      JSON.stringify(
        makeLedger({
          baselineSha: lMain,
          baselineTree: lTree,
          migrateSha: lHead,
          deleteSha: lHead,
          releaseStatus: "pre-release",
          stage: "in_place_prerelease",
        }),
      ),
      "utf8",
    );

    const p3MismatchPath = join(dir, "p3-mismatch.json");
    writeFileSync(
      p3MismatchPath,
      JSON.stringify(
        makePass3Receipt(localRepo, {
          headSha: lHead,
          baseSha: lMain,
          mergeBaseSha: lMain,
          releaseStatus: "released",
        }),
      ),
      "utf8",
    );
    const rMismatch = runGate([
      "--ledger",
      lLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      localRepo,
      "--pass3-receipt",
      p3MismatchPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rMismatch.status, 13, `pass3 receipt release_status mismatch must exit 13, got ${rMismatch.status}: ${rMismatch.stdout}`);
    assert.ok(JSON.parse(rMismatch.stdout).violations.some((v) => v.check === "pass3_receipt_release_status_mismatch"));

    // 3. Matching pre-release across local main:AGENTS.md, ledger, and Pass 3 receipt passes (exit 0)
    const p3MatchPath = join(dir, "p3-match.json");
    writeFileSync(
      p3MatchPath,
      JSON.stringify(
        makePass3Receipt(localRepo, {
          headSha: lHead,
          baseSha: lMain,
          mergeBaseSha: lMain,
          releaseStatus: "pre-release",
        }),
      ),
      "utf8",
    );
    const rMatch = runGate([
      "--ledger",
      lLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      localRepo,
      "--pass3-receipt",
      p3MatchPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rMatch.status, 0, `consistent pre-release must exit 0, got ${rMatch.status}: ${rMatch.stdout} ${rMatch.stderr}`);

    // 4. Repo WITHOUT AGENTS.md defaults canonical policy to "released"; ledger claiming "pre-release" MUST fail (exit 13)
    const noAgentsRepo = join(dir, "no-agents");
    mkdirSync(noAgentsRepo, { recursive: true });
    git(noAgentsRepo, ["init", "-b", "main"]);
    git(noAgentsRepo, ["config", "user.name", "Test Author"]);
    git(noAgentsRepo, ["config", "user.email", "author@example.invalid"]);
    git(noAgentsRepo, ["config", "commit.gpgsign", "false"]);
    writeTree(noAgentsRepo, {
      "src/app.js": "export const x = 1;\n",
      "test/characterization/app.test.js": "export const ok = 1;\n",
    });
    git(noAgentsRepo, ["add", "-A"]);
    git(noAgentsRepo, ["commit", "-m", "chore: init without AGENTS.md"], "2026-12-07T15:00:00Z");
    const naMain = git(noAgentsRepo, ["rev-parse", "HEAD"]);
    const naTree = git(noAgentsRepo, ["rev-parse", "HEAD^{tree}"]);
    git(noAgentsRepo, ["checkout", "-b", "refactor/no-agents"]);
    writeTree(noAgentsRepo, { "src/app.js": "export const x = 2;\n" });
    git(noAgentsRepo, ["add", "-A"]);
    git(noAgentsRepo, ["commit", "-m", "refactor: edit"], "2026-12-07T16:10:00Z");
    const naHead = git(noAgentsRepo, ["rev-parse", "HEAD"]);
    const naLedgerPath = join(dir, "na-ledger.json");
    writeFileSync(
      naLedgerPath,
      JSON.stringify(
        makeLedger({
          baselineSha: naMain,
          baselineTree: naTree,
          migrateSha: naHead,
          deleteSha: naHead,
          releaseStatus: "pre-release",
          stage: "in_place_prerelease",
        }),
      ),
      "utf8",
    );
    const naP3Path = join(dir, "na-p3.json");
    writeFileSync(
      naP3Path,
      JSON.stringify(
        makePass3Receipt(noAgentsRepo, {
          headSha: naHead,
          baseSha: naMain,
          mergeBaseSha: naMain,
          releaseStatus: "pre-release",
        }),
      ),
      "utf8",
    );
    const rNa = runGate([
      "--ledger",
      naLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      noAgentsRepo,
      "--pass3-receipt",
      naP3Path,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rNa.status, 13, `missing AGENTS.md defaults to released; ledger pre-release must exit 13, got ${rNa.status}: ${rNa.stdout}`);
    assert.ok(JSON.parse(rNa.stdout).violations.some((v) => v.check === "release_status_policy_mismatch"));
  });
});

// ---------------------------------------------------------------------------
// W3-03 (C06 & P0-05 / UE-H3): Mandatory Pass 3 receipt + refuter_context_isolated === true on edit batches
// ---------------------------------------------------------------------------

test("W3-03 (C06 / P0-05): edit batches require Pass 3 receipt with refuter_context_isolated === true and explicit blocking count; diagnostic_noop stays independent", () => {
  withTempDir("untangle-w3-03-", (dir) => {
    const repoDir = join(dir, "repo");
    const { mainSha, mainTree } = initRepo(repoDir, { releaseStatus: "pre-release" });

    // Clean diagnostic_noop on main WITHOUT --pass3-receipt must pass (exit 0)
    const noopLedgerPath = join(dir, "noop.json");
    writeFileSync(
      noopLedgerPath,
      JSON.stringify({
        schema_version: "1.0",
        artifact_type: "untangle-ledger",
        mode: "diagnostic_noop",
        release_status: "pre-release",
        base_branch: "main",
        diagnostic_reason: "All hotspots verified DEFERRED_COLD",
        stop_budget: { max_open_prs: 3, current_open_prs: 0, max_diff_loc_per_pr: 400, max_branch_age_hours: 24 },
        pr_batches: [],
      }),
      "utf8",
    );
    const rNoop = runGate(["--ledger", noopLedgerPath, "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rNoop.status, 0, `diagnostic_noop without Pass 3 receipt must exit 0, got ${rNoop.status}: ${rNoop.stdout}`);

    // Now make an edit commit on a branch
    git(repoDir, ["checkout", "-b", "refactor/pass3-mandatory"]);
    writeTree(repoDir, { "src/app.js": "export function run() { return 42; }\n" });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: update return"], "2026-12-07T16:10:00Z");
    const headSha = git(repoDir, ["rev-parse", "HEAD"]);

    const editLedgerPath = join(dir, "edit-ledger.json");
    writeFileSync(
      editLedgerPath,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: headSha,
          deleteSha: headSha,
          releaseStatus: "pre-release",
          stage: "in_place_prerelease",
        }),
      ),
      "utf8",
    );

    // 1. Omitting --pass3-receipt entirely on edit batch MUST fail closed (exit 13)
    const rMissing = runGate([
      "--ledger",
      editLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rMissing.status, 13, `edit batch without --pass3-receipt must exit 13, got ${rMissing.status}: ${rMissing.stdout}`);
    assert.ok(JSON.parse(rMissing.stdout).violations.some((v) => v.check === "pass3_receipt_required"));

    // 2. Pass 3 receipt omitting refuter_context_isolated MUST fail closed (exit 13)
    const omittedIso = makePass3Receipt(repoDir, {
      headSha,
      baseSha: mainSha,
      mergeBaseSha: mainSha,
      releaseStatus: "pre-release",
    });
    delete omittedIso.refuter_context_isolated;
    const pOmittedIso = join(dir, "p3-omitted-iso.json");
    writeFileSync(pOmittedIso, JSON.stringify(omittedIso), "utf8");
    const rOmittedIso = runGate([
      "--ledger",
      editLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      pOmittedIso,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rOmittedIso.status, 13, `omitted refuter_context_isolated must exit 13, got ${rOmittedIso.status}: ${rOmittedIso.stdout}`);
    assert.ok(JSON.parse(rOmittedIso.stdout).violations.some((v) => v.check === "pass3_receipt_independent_review"));

    // 3. Pass 3 receipt with refuter_context_isolated: false MUST fail closed (exit 13)
    const falseIsoPath = join(dir, "p3-false-iso.json");
    writeFileSync(
      falseIsoPath,
      JSON.stringify(
        makePass3Receipt(repoDir, {
          headSha,
          baseSha: mainSha,
          mergeBaseSha: mainSha,
          releaseStatus: "pre-release",
          overrides: { refuter_context_isolated: false },
        }),
      ),
      "utf8",
    );
    const rFalseIso = runGate([
      "--ledger",
      editLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      falseIsoPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rFalseIso.status, 13, `refuter_context_isolated=false must exit 13, got ${rFalseIso.status}: ${rFalseIso.stdout}`);
    assert.ok(JSON.parse(rFalseIso.stdout).violations.some((v) => v.check === "pass3_receipt_independent_review"));

    // 4. Pass 3 receipt omitting explicit blocking_findings_count with empty findings: [] MUST fail closed (exit 13)
    const noCount = makePass3Receipt(repoDir, {
      headSha,
      baseSha: mainSha,
      mergeBaseSha: mainSha,
      releaseStatus: "pre-release",
      overrides: { findings: [] },
    });
    delete noCount.blocking_findings_count;
    const pNoCount = join(dir, "p3-no-count.json");
    writeFileSync(pNoCount, JSON.stringify(noCount), "utf8");
    const rNoCount = runGate([
      "--ledger",
      editLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      pNoCount,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rNoCount.status, 13, `omitted explicit blocking_findings_count must exit 13, got ${rNoCount.status}: ${rNoCount.stdout}`);
    assert.ok(JSON.parse(rNoCount.stdout).violations.some((v) => v.check === "pass3_receipt_blocking_findings"));

    // 5. Complete independent Pass 3 receipt passes (exit 0)
    const okPath = join(dir, "p3-ok.json");
    writeFileSync(
      okPath,
      JSON.stringify(
        makePass3Receipt(repoDir, {
          headSha,
          baseSha: mainSha,
          mergeBaseSha: mainSha,
          releaseStatus: "pre-release",
        }),
      ),
      "utf8",
    );
    const rOk = runGate([
      "--ledger",
      editLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      okPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rOk.status, 0, `valid independent Pass 3 receipt must exit 0, got ${rOk.status}: ${rOk.stdout} ${rOk.stderr}`);
    assert.equal(JSON.parse(rOk.stdout).pass3_receipt.refuter_context_isolated, true);
  });
});

// ---------------------------------------------------------------------------
// W3-04 (C06): Phase 4 Expand-Contract stages (relax_legacy_constraints & stop_legacy_writes)
// ---------------------------------------------------------------------------

test("W3-04 (C06): supports relax_legacy_constraints and stop_legacy_writes stages with prerequisite guards while still blocking destructive drops", () => {
  withTempDir("untangle-w3-04-", (dir) => {
    const repoDir = join(dir, "repo");
    const { mainSha, mainTree } = initRepo(repoDir, { releaseStatus: "released" });

    // Branch 1: relax legacy NOT NULL and CHECK constraints
    git(repoDir, ["checkout", "-b", "refactor/relax-constraints", mainSha]);
    writeTree(repoDir, {
      "migrations/004_relax_legacy.sql":
        "ALTER TABLE orders ALTER COLUMN old_fee DROP NOT NULL, DROP CONSTRAINT chk_old_fee;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: relax legacy NOT NULL and CHECK"], "2026-12-07T16:10:00Z");
    const relaxSha = git(repoDir, ["rev-parse", "HEAD"]);
    const relaxP3 = join(dir, "p3-relax.json");
    writeFileSync(
      relaxP3,
      JSON.stringify(makePass3Receipt(repoDir, { headSha: relaxSha, baseSha: mainSha, mergeBaseSha: mainSha })),
      "utf8",
    );

    // 1a. relax_legacy_constraints WITHOUT backfill+switch proof MUST fail closed (exit 13)
    const relaxNoProofPath = join(dir, "relax-no-proof.json");
    writeFileSync(
      relaxNoProofPath,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: relaxSha,
          deleteSha: relaxSha,
          releaseStatus: "released",
          stage: "relax_legacy_constraints",
        }),
      ),
      "utf8",
    );
    const rRelaxNoProof = runGate([
      "--ledger",
      relaxNoProofPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      relaxP3,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(
      rRelaxNoProof.status,
      13,
      `relax_legacy_constraints without backfill+switch proof must exit 13, got ${rRelaxNoProof.status}: ${rRelaxNoProof.stdout} ${rRelaxNoProof.stderr}`,
    );
    assert.ok(
      JSON.parse(rRelaxNoProof.stdout).violations.some(
        (v) => v.check === "released_relax_constraints_prerequisites_required",
      ),
    );

    // 1b. relax_legacy_constraints WITH grounded backfill+switch production proof PASSES (exit 0)
    const switchReceiptPath = join(dir, "deploy-switch-prod.json");
    writeFileSync(
      switchReceiptPath,
      JSON.stringify({
        transition_id: "TR-W3-01",
        expand_sha: mainSha,
        target_environment: "production",
        backfill_verified: true,
        backfill_observation: "100% rows backfilled and reconciled with 0 discrepancies",
        switch_verified: true,
        switch_verified_at_utc: "2026-12-07T16:30:00Z",
        switch_observation: "100% production readers switched to fee_v2 with dual-write active",
      }),
      "utf8",
    );
    const relaxOkPath = join(dir, "relax-ok.json");
    writeFileSync(
      relaxOkPath,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: relaxSha,
          deleteSha: relaxSha,
          releaseStatus: "released",
          stage: "relax_legacy_constraints",
          batchOverrides: {
            phase4_proof: {
              transition_id: "TR-W3-01",
              backfill_verified: true,
              switch_verified: true,
              deployment_proof_ref: switchReceiptPath,
            },
          },
        }),
      ),
      "utf8",
    );
    const rRelaxOk = runGate([
      "--ledger",
      relaxOkPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      relaxP3,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rRelaxOk.status, 0, `grounded relax_legacy_constraints must exit 0, got ${rRelaxOk.status}: ${rRelaxOk.stdout} ${rRelaxOk.stderr}`);

    // 1c. relax_legacy_constraints STILL blocks DROP COLUMN / DROP TABLE (exit 13)
    git(repoDir, ["checkout", "-b", "refactor/relax-drop-col", mainSha]);
    writeTree(repoDir, {
      "migrations/004_bad_drop.sql": "ALTER TABLE orders DROP COLUMN old_fee;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: illegal drop column in relax stage"], "2026-12-07T16:10:00Z");
    const relaxDropSha = git(repoDir, ["rev-parse", "HEAD"]);
    const relaxDropP3 = join(dir, "p3-relax-drop.json");
    writeFileSync(
      relaxDropP3,
      JSON.stringify(makePass3Receipt(repoDir, { headSha: relaxDropSha, baseSha: mainSha, mergeBaseSha: mainSha })),
      "utf8",
    );
    const relaxDropPath = join(dir, "relax-drop.json");
    writeFileSync(
      relaxDropPath,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: relaxDropSha,
          deleteSha: relaxDropSha,
          releaseStatus: "released",
          stage: "relax_legacy_constraints",
          batchOverrides: {
            phase4_proof: {
              transition_id: "TR-W3-01",
              backfill_verified: true,
              switch_verified: true,
              deployment_proof_ref: switchReceiptPath,
            },
          },
        }),
      ),
      "utf8",
    );
    const rRelaxDrop = runGate([
      "--ledger",
      relaxDropPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      relaxDropP3,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rRelaxDrop.status, 13, `DROP COLUMN in relax_legacy_constraints must exit 13, got ${rRelaxDrop.status}: ${rRelaxDrop.stdout}`);
    assert.ok(JSON.parse(rRelaxDrop.stdout).violations.some((v) => v.check === "released_destructive_ddl_in_expand"));

    // 2a. stop_legacy_writes WITHOUT rollback point-of-no-return / stopped-writers proof MUST fail (exit 13)
    git(repoDir, ["checkout", "-b", "refactor/stop-legacy", mainSha]);
    writeTree(repoDir, { "src/app.js": "export function run() { return 2; } // new-only writes\n" });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: stop dual-writing legacy column"], "2026-12-07T16:10:00Z");
    const stopSha = git(repoDir, ["rev-parse", "HEAD"]);
    const stopP3 = join(dir, "p3-stop.json");
    writeFileSync(
      stopP3,
      JSON.stringify(makePass3Receipt(repoDir, { headSha: stopSha, baseSha: mainSha, mergeBaseSha: mainSha })),
      "utf8",
    );

    const stopNoProofPath = join(dir, "stop-no-proof.json");
    writeFileSync(
      stopNoProofPath,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: stopSha,
          deleteSha: stopSha,
          releaseStatus: "released",
          stage: "stop_legacy_writes",
        }),
      ),
      "utf8",
    );
    const rStopNoProof = runGate([
      "--ledger",
      stopNoProofPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      stopP3,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rStopNoProof.status, 13, `stop_legacy_writes without proof must exit 13, got ${rStopNoProof.status}: ${rStopNoProof.stdout}`);
    assert.ok(
      JSON.parse(rStopNoProof.stdout).violations.some(
        (v) => v.check === "released_stop_legacy_writes_prerequisites_required",
      ),
    );

    // 2b. stop_legacy_writes WITH grounded stopped-writers + rollback point-of-no-return PASSES (exit 0)
    const stopReceiptPath = join(dir, "deploy-stop-prod.json");
    writeFileSync(
      stopReceiptPath,
      JSON.stringify({
        transition_id: "TR-W3-01",
        expand_sha: mainSha,
        target_environment: "production",
        switch_verified: true,
        switch_verified_at_utc: "2026-12-07T16:30:00Z",
        switch_observation: "100% production readers switched",
        legacy_constraints_relaxed: true,
        legacy_writers_stopped: true,
        legacy_writers_stopped_observation: "0 legacy dual-writers active in production",
        rollback_point_of_no_return: "First new-only write after 2026-12-07T17:15:00Z closes N-1 rollback",
      }),
      "utf8",
    );
    const stopOkPath = join(dir, "stop-ok.json");
    writeFileSync(
      stopOkPath,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: stopSha,
          deleteSha: stopSha,
          releaseStatus: "released",
          stage: "stop_legacy_writes",
          batchOverrides: {
            phase4_proof: {
              transition_id: "TR-W3-01",
              legacy_constraints_relaxed: true,
              legacy_writers_stopped: true,
              rollback_point_of_no_return: "First new-only write after 2026-12-07T17:15:00Z closes N-1 rollback",
              deployment_proof_ref: stopReceiptPath,
            },
          },
        }),
      ),
      "utf8",
    );
    const rStopOk = runGate([
      "--ledger",
      stopOkPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      stopP3,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rStopOk.status, 0, `grounded stop_legacy_writes must exit 0, got ${rStopOk.status}: ${rStopOk.stdout} ${rStopOk.stderr}`);

    // 2c. stop_legacy_writes STILL blocks DROP TABLE / DROP COLUMN (exit 13)
    git(repoDir, ["checkout", "-b", "refactor/stop-drop", mainSha]);
    writeTree(repoDir, { "migrations/005_illegal_drop.sql": "DROP TABLE legacy_orders;\n" });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: illegal drop table in stop_legacy_writes"], "2026-12-07T16:10:00Z");
    const stopDropSha = git(repoDir, ["rev-parse", "HEAD"]);
    const stopDropP3 = join(dir, "p3-stop-drop.json");
    writeFileSync(
      stopDropP3,
      JSON.stringify(makePass3Receipt(repoDir, { headSha: stopDropSha, baseSha: mainSha, mergeBaseSha: mainSha })),
      "utf8",
    );
    const stopDropPath = join(dir, "stop-drop.json");
    writeFileSync(
      stopDropPath,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: stopDropSha,
          deleteSha: stopDropSha,
          releaseStatus: "released",
          stage: "stop_legacy_writes",
          batchOverrides: {
            phase4_proof: {
              transition_id: "TR-W3-01",
              legacy_constraints_relaxed: true,
              legacy_writers_stopped: true,
              rollback_point_of_no_return: "First new-only write after 2026-12-07T17:15:00Z closes N-1 rollback",
              deployment_proof_ref: stopReceiptPath,
            },
          },
        }),
      ),
      "utf8",
    );
    const rStopDrop = runGate([
      "--ledger",
      stopDropPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      stopDropP3,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rStopDrop.status, 13, `DROP TABLE in stop_legacy_writes must exit 13, got ${rStopDrop.status}: ${rStopDrop.stdout}`);
    assert.ok(JSON.parse(rStopDrop.stdout).violations.some((v) => v.check === "released_destructive_ddl_in_expand"));
  });
});

// ---------------------------------------------------------------------------
// W3-05 (P0-06 & C06 / R4 / UE-H2): Strict contract predecessor (merged into base) + production-only proof
// ---------------------------------------------------------------------------

test("W3-05 (P0-06 / C06): contract rejects unmerged same-PR expand_sha and staging-only deployment proof, allowing merged production proof", () => {
  withTempDir("untangle-w3-05-", (dir) => {
    const repoDir = join(dir, "repo");
    const { mainSha, mainTree } = initRepo(repoDir, {
      releaseStatus: "released",
      initialFiles: { "src/legacy.js": "export const oldCol = 1;\n" },
    });

    // Single unmerged PR branch combining c2 (expand) + c3 (drop column)
    git(repoDir, ["checkout", "-b", "refactor/same-pr-expand-contract", mainSha]);
    writeTree(repoDir, {
      "migrations/001_expand.sql": "ALTER TABLE orders ADD COLUMN new_code text;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: c2 expand on PR branch"], "2026-12-07T16:10:00Z");
    const unmergedExpandSha = git(repoDir, ["rev-parse", "HEAD"]);

    writeTree(repoDir, {
      "migrations/002_contract.sql": "ALTER TABLE orders DROP COLUMN old_code;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: c3 contract drop on same PR branch"], "2026-12-07T16:20:00Z");
    const contractSha = git(repoDir, ["rev-parse", "HEAD"]);

    const p3Path = join(dir, "p3-contract.json");
    writeFileSync(
      p3Path,
      JSON.stringify(makePass3Receipt(repoDir, { headSha: contractSha, baseSha: mainSha, mergeBaseSha: mainSha })),
      "utf8",
    );

    // 1. Unmerged expand_sha on same PR branch MUST fail closed (exit 13)
    const unmergedDeployPath = join(dir, "deploy-unmerged.json");
    writeFileSync(
      unmergedDeployPath,
      JSON.stringify({
        transition_id: "TR-W3-05",
        expand_sha: unmergedExpandSha,
        target_environment: "production",
        switch_verified: true,
        switch_verified_at_utc: "2026-12-07T16:30:00Z",
        switch_observation: "switched",
        drain_completed: true,
        drain_completed_at_utc: "2026-12-07T17:00:00Z",
        drain_observation: "drained",
      }),
      "utf8",
    );
    const unmergedLedgerPath = join(dir, "ledger-unmerged-expand.json");
    writeFileSync(
      unmergedLedgerPath,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: unmergedExpandSha,
          deleteSha: contractSha,
          releaseStatus: "released",
          stage: "contract",
          batchOverrides: {
            transition_id: "TR-W3-05",
            contract_proof: {
              transition_id: "TR-W3-05",
              switch_verified: true,
              drain_completed: true,
              deployment_proof_ref: unmergedDeployPath,
            },
          },
        }),
      ),
      "utf8",
    );
    const rUnmerged = runGate([
      "--ledger",
      unmergedLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      p3Path,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rUnmerged.status, 13, `same-PR unmerged expand_sha must exit 13, got ${rUnmerged.status}: ${rUnmerged.stdout}`);
    assert.ok(JSON.parse(rUnmerged.stdout).violations.some((v) => v.check === "released_contract_prerequisites_required"));

    // 2. Merged expand_sha (mainSha) but STAGING-ONLY deployment receipt MUST fail closed (exit 13)
    for (const badEnv of ["staging", "preprod", "dev", "prod-staging", "canary"]) {
      const stagingDeployPath = join(dir, `deploy-${badEnv}.json`);
      writeFileSync(
        stagingDeployPath,
        JSON.stringify({
          transition_id: "TR-W3-05",
          expand_sha: mainSha,
          target_environment: badEnv,
          switch_verified: true,
          switch_verified_at_utc: "2026-12-07T16:30:00Z",
          switch_observation: "100% staging readers switched",
          drain_completed: true,
          drain_completed_at_utc: "2026-12-07T17:00:00Z",
          drain_observation: "0 staging legacy writers",
        }),
        "utf8",
      );
      const stagingLedgerPath = join(dir, `ledger-${badEnv}.json`);
      writeFileSync(
        stagingLedgerPath,
        JSON.stringify(
          makeLedger({
            baselineSha: mainSha,
            baselineTree: mainTree,
            migrateSha: unmergedExpandSha,
            deleteSha: contractSha,
            releaseStatus: "released",
            stage: "contract",
            batchOverrides: {
              transition_id: "TR-W3-05",
              contract_proof: {
                transition_id: "TR-W3-05",
                switch_verified: true,
                drain_completed: true,
                deployment_proof_ref: stagingDeployPath,
              },
            },
          }),
        ),
        "utf8",
      );
      const rStaging = runGate([
        "--ledger",
        stagingLedgerPath,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--pass3-receipt",
        p3Path,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(rStaging.status, 13, `target_environment="${badEnv}" must exit 13, got ${rStaging.status}: ${rStaging.stdout}`);
      assert.ok(JSON.parse(rStaging.stdout).violations.some((v) => v.check === "released_contract_prerequisites_required"));
    }

    // 3. Merged expand_sha (mainSha) + explicit production environment PASSES (exit 0)
    const prodDeployPath = join(dir, "deploy-prod.json");
    writeFileSync(
      prodDeployPath,
      JSON.stringify({
        transition_id: "TR-W3-05",
        expand_sha: mainSha,
        target_environment: "production",
        switch_verified: true,
        switch_verified_at_utc: "2026-12-07T16:30:00Z",
        switch_observation: "100% production readers switched",
        drain_completed: true,
        drain_completed_at_utc: "2026-12-07T17:00:00Z",
        drain_observation: "0 production legacy writers; reconciliation clean",
      }),
      "utf8",
    );
    const prodLedgerPath = join(dir, "ledger-prod.json");
    writeFileSync(
      prodLedgerPath,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: unmergedExpandSha,
          deleteSha: contractSha,
          releaseStatus: "released",
          stage: "contract",
          batchOverrides: {
            transition_id: "TR-W3-05",
            contract_proof: {
              transition_id: "TR-W3-05",
              switch_verified: true,
              drain_completed: true,
              deployment_proof_ref: prodDeployPath,
            },
          },
        }),
      ),
      "utf8",
    );
    const rProd = runGate([
      "--ledger",
      prodLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      p3Path,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rProd.status, 0, `merged production contract proof must exit 0, got ${rProd.status}: ${rProd.stdout} ${rProd.stderr}`);
  });
});

// ---------------------------------------------------------------------------
// W3-06 (P0-06 / R3b): SQL E' word-boundary & quoted identifiers ("...", `...`)
// ---------------------------------------------------------------------------

test("W3-06 (P0-06): SQL E' requires non-identifier boundary and quoted identifiers cannot swallow DROP TABLE", () => {
  withTempDir("untangle-w3-06-", (dir) => {
    const repoDir = join(dir, "repo");
    const { mainSha, mainTree } = initRepo(repoDir, { releaseStatus: "released" });

    const cases = [
      {
        name: "else-adjacent-quote",
        sql: "SELECT CASE WHEN 1=1 THEN 'x' ELSE'ok\\';\nDROP TABLE users;\nSELECT 'done';\n",
        expectExit: 13,
      },
      {
        name: "double-quoted-ident-single-quote",
        sql: "SELECT \"foo'bar\" FROM t;\nDROP TABLE users;\nSELECT 'done';\n",
        expectExit: 13,
      },
      {
        name: "backtick-ident-single-quote",
        sql: "SELECT `foo'bar` FROM t;\nDROP TABLE users;\nSELECT 'done';\n",
        expectExit: 13,
      },
      {
        name: "legit-pg-escape-string",
        sql: "SELECT E'hello \\'world\\'; DROP TABLE not_real';\n",
        expectExit: 0,
      },
      {
        name: "legit-quoted-ident-with-semicolon",
        sql: 'SELECT "a; DROP TABLE not_real" FROM orders;\n',
        expectExit: 0,
      },
    ];

    for (const c of cases) {
      git(repoDir, ["checkout", "-b", `w3-06-${c.name}`, mainSha]);
      writeTree(repoDir, { [`migrations/001_${c.name}.sql`]: c.sql });
      git(repoDir, ["add", "-A"]);
      git(repoDir, ["commit", "-m", `sql: ${c.name}`], "2026-12-07T16:10:00Z");
      const sha = git(repoDir, ["rev-parse", "HEAD"]);
      const p3Path = join(dir, `p3-${c.name}.json`);
      writeFileSync(
        p3Path,
        JSON.stringify(makePass3Receipt(repoDir, { headSha: sha, baseSha: mainSha, mergeBaseSha: mainSha })),
        "utf8",
      );
      const lp = join(dir, `ledger-${c.name}.json`);
      writeFileSync(
        lp,
        JSON.stringify(
          makeLedger({
            baselineSha: mainSha,
            baselineTree: mainTree,
            migrateSha: sha,
            deleteSha: sha,
            releaseStatus: "released",
            stage: "expand",
          }),
        ),
        "utf8",
      );
      const res = runGate([
        "--ledger",
        lp,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--pass3-receipt",
        p3Path,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(res.status, c.expectExit, `${c.name}: expected ${c.expectExit}, got ${res.status}: ${res.stdout}`);
      if (c.expectExit === 13) {
        assert.ok(
          JSON.parse(res.stdout).violations.some((v) => v.check === "released_destructive_ddl_in_expand"),
          `${c.name}: missing released_destructive_ddl_in_expand`,
        );
      }
    }
  });
});

// ---------------------------------------------------------------------------
// W3-07 (P1-06 & C06 / R5): Alembic/Knex/TypeORM/Rails downgrade()/down() FP fix
// ---------------------------------------------------------------------------

test("W3-07 (P1-06 / C06): additive expand migrations with drops strictly in downgrade()/down() pass while forward drops in upgrade()/up() fail closed", () => {
  withTempDir("untangle-w3-07-", (dir) => {
    const repoDir = join(dir, "repo");
    const { mainSha, mainTree } = initRepo(repoDir, { releaseStatus: "released" });

    const cases = [
      {
        name: "alembic-reversible-expand",
        file: "alembic/versions/001_add_code.py",
        content: [
          "from alembic import op",
          "import sqlalchemy as sa",
          "",
          "def upgrade():",
          "    op.add_column('orders', sa.Column('new_code', sa.String(), nullable=True))",
          "",
          "def downgrade():",
          "    op.drop_column('orders', 'new_code')",
          "",
        ].join("\n"),
        expectExit: 0,
      },
      {
        name: "alembic-forward-drop",
        file: "alembic/versions/002_drop_legacy.py",
        content: [
          "from alembic import op",
          "",
          "def upgrade():",
          "    op.drop_column('orders', 'legacy_code')",
          "",
          "def downgrade():",
          "    pass",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "alembic-forward-nullable-false",
        file: "alembic/versions/003_narrow_null.py",
        content: [
          "from alembic import op",
          "",
          "def upgrade():",
          "    op.alter_column('orders', 'new_code', nullable=False)",
          "",
          "def downgrade():",
          "    op.alter_column('orders', 'new_code', nullable=True)",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "alembic-forward-raw-drop",
        file: "alembic/versions/004_raw_drop.py",
        content: [
          "from alembic import op",
          "",
          "def upgrade():",
          "    op.execute('DROP TABLE legacy_orders')",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "knex-reversible-expand",
        file: "migrations/20261207_add_code.ts",
        content: [
          "export async function up(knex) {",
          "  await knex.schema.alterTable('orders', (t) => {",
          "    t.string('new_code').nullable();",
          "  });",
          "}",
          "",
          "export async function down(knex) {",
          "  await knex.schema.alterTable('orders', (t) => {",
          "    t.dropColumn('new_code');",
          "  });",
          "}",
          "",
        ].join("\n"),
        expectExit: 0,
      },
      {
        name: "typeorm-reversible-expand",
        file: "migrations/20261207_typeorm_add.ts",
        content: [
          "export class AddNewTable1700000000000 {",
          "  public async up(queryRunner: QueryRunner): Promise<void> {",
          "    await queryRunner.query('CREATE TABLE new_audit (id int)');",
          "  }",
          "  public async down(queryRunner: QueryRunner): Promise<void> {",
          "    await queryRunner.dropTable('new_audit');",
          "  }",
          "}",
          "",
        ].join("\n"),
        expectExit: 0,
      },
      {
        name: "knex-forward-drop",
        file: "migrations/20261207_bad_drop.ts",
        content: [
          "export async function up(knex) {",
          "  await knex.schema.dropTable('legacy_orders');",
          "}",
          "export async function down(knex) {}",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "rails-reversible-up-down",
        file: "db/migrate/20261207_add_code.rb",
        content: [
          "class AddCodeToOrders < ActiveRecord::Migration[7.1]",
          "  def up",
          "    add_column :orders, :new_code, :string",
          "  end",
          "",
          "  def down",
          "    remove_column :orders, :new_code",
          "  end",
          "end",
          "",
        ].join("\n"),
        expectExit: 0,
      },
      {
        name: "rails-reversible-change-dir-down",
        file: "db/migrate/20261207_rev_change.rb",
        content: [
          "class CreateAudit < ActiveRecord::Migration[7.1]",
          "  def change",
          "    reversible do |dir|",
          "      dir.up { execute 'CREATE TABLE audit_v2 (id int)' }",
          "      dir.down { drop_table :audit_v2 }",
          "    end",
          "  end",
          "end",
          "",
        ].join("\n"),
        expectExit: 0,
      },
      {
        name: "rails-forward-remove-column",
        file: "db/migrate/20261207_bad_remove.rb",
        content: [
          "class DropLegacyCode < ActiveRecord::Migration[7.1]",
          "  def up",
          "    remove_column :orders, :legacy_code",
          "  end",
          "  def down",
          "    add_column :orders, :legacy_code, :string",
          "  end",
          "end",
          "",
        ].join("\n"),
        expectExit: 13,
      },
    ];

    for (const c of cases) {
      git(repoDir, ["checkout", "-b", `w3-07-${c.name}`, mainSha]);
      writeTree(repoDir, { [c.file]: c.content });
      git(repoDir, ["add", "-A"]);
      git(repoDir, ["commit", "-m", `migration: ${c.name}`], "2026-12-07T16:10:00Z");
      const sha = git(repoDir, ["rev-parse", "HEAD"]);
      const p3Path = join(dir, `p3-${c.name}.json`);
      writeFileSync(
        p3Path,
        JSON.stringify(makePass3Receipt(repoDir, { headSha: sha, baseSha: mainSha, mergeBaseSha: mainSha })),
        "utf8",
      );
      const lp = join(dir, `ledger-${c.name}.json`);
      writeFileSync(
        lp,
        JSON.stringify(
          makeLedger({
            baselineSha: mainSha,
            baselineTree: mainTree,
            migrateSha: sha,
            deleteSha: sha,
            releaseStatus: "released",
            stage: "expand",
          }),
        ),
        "utf8",
      );
      const res = runGate([
        "--ledger",
        lp,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--pass3-receipt",
        p3Path,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(res.status, c.expectExit, `${c.name}: expected ${c.expectExit}, got ${res.status}: ${res.stdout}`);
      if (c.expectExit === 13) {
        assert.ok(
          JSON.parse(res.stdout).violations.some((v) => v.check === "released_destructive_ddl_in_expand"),
          `${c.name}: missing released_destructive_ddl_in_expand`,
        );
      }
    }
  });
});

// ---------------------------------------------------------------------------
// W3-08a (P1-06 / R8b): Lookaround ReDoS rejection in findUnsafeRegexReason
// ---------------------------------------------------------------------------

test("W3-08a (P1-06): rejects lookarounds inside quantified groups fast (<500ms, exit 2) while allowing safe non-quantified lookarounds", () => {
  withTempDir("untangle-w3-08a-", (dir) => {
    const repoDir = join(dir, "repo");
    const { mainSha, mainTree } = initRepo(repoDir, { releaseStatus: "pre-release" });

    git(repoDir, ["checkout", "-b", "refactor/redos-lookaround"]);
    writeTree(repoDir, {
      "src/app.js": `export const pad = "${"a".repeat(300)}";\nexport const call = () => legacyFee();\n`,
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: add 300-char lookaround stress line"], "2026-12-07T16:10:00Z");
    const headSha = git(repoDir, ["rev-parse", "HEAD"]);

    const p3Path = join(dir, "p3.json");
    writeFileSync(
      p3Path,
      JSON.stringify(
        makePass3Receipt(repoDir, {
          headSha,
          baseSha: mainSha,
          mergeBaseSha: mainSha,
          releaseStatus: "pre-release",
        }),
      ),
      "utf8",
    );
    const lp = join(dir, "ledger.json");
    writeFileSync(
      lp,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: headSha,
          deleteSha: headSha,
          releaseStatus: "pre-release",
          stage: "in_place_prerelease",
        }),
      ),
      "utf8",
    );

    const dangerousPatterns = [
      "/(?:a(?=(?:a(?=(?:a(?=a*a))+a))+a))+b/",
      "/(?:a(?=a*a))+b/",
      "/(?=a+)+/",
    ];
    for (const pat of dangerousPatterns) {
      const start = Date.now();
      const res = runGate(
        [
          "--ledger",
          lp,
          "--batch",
          "BATCH-01",
          "--repo",
          repoDir,
          "--pass3-receipt",
          p3Path,
          "--check-legacy-pattern",
          pat,
          "--now-utc",
          "2026-12-07T18:00:00Z",
        ],
        { timeout: process.platform === "win32" ? 4000 : 1500 },
      );
      const elapsedMs = Date.now() - start;
      const maxRedosMs = process.platform === "win32" ? 3000 : 1000;
      assert.equal(res.signal, null, `${pat} timed out (${elapsedMs}ms)`);
      assert.equal(res.status, 2, `${pat} must exit 2, got ${res.status}: ${res.stdout} ${res.stderr}`);
      assert.ok(elapsedMs < maxRedosMs, `${pat} took ${elapsedMs}ms (>= ${maxRedosMs}ms)`);
      assert.match(res.stderr, /lookaround|backtrack|ReDoS|unsafe/i);
    }

    // Positive control: safe single-level non-quantified lookbehind still matches legacyFee (exit 14)
    const rSafe = runGate([
      "--ledger",
      lp,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      p3Path,
      "--check-legacy-pattern",
      "/(?<!new_)legacyFee\\b/",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rSafe.status, 14, `safe non-quantified lookaround must match (exit 14), got ${rSafe.status}: ${rSafe.stdout} ${rSafe.stderr}`);
  });
});

// ---------------------------------------------------------------------------
// W3-08b (P1-06 / R6a+b / H4): schema.sql dropped tables + ENGINE=InnoDB + blocking DDL reclassification
// ---------------------------------------------------------------------------

test("W3-08b (P1-06): detects dropped tables & ENGINE=InnoDB dropped columns in schema.sql and blocks non-concurrent CREATE INDEX, ENABLE RLS, DROP DEFAULT, and DELETE FROM in expand", () => {
  withTempDir("untangle-w3-08b-", (dir) => {
    const repoDir = join(dir, "repo");
    const { mainSha, mainTree } = initRepo(repoDir, {
      releaseStatus: "released",
      initialFiles: {
        "db/schema.sql": [
          "CREATE TABLE legacy_orders (id int PRIMARY KEY, amount int);",
          "CREATE TABLE events (id int PRIMARY KEY, legacy_col text) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;",
          "",
        ].join("\n"),
      },
    });

    const cases = [
      {
        name: "schema-drop-table",
        files: {
          "db/schema.sql": "CREATE TABLE events (id int PRIMARY KEY, legacy_col text) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n",
        },
        expectExit: 13,
      },
      {
        name: "schema-drop-col-innodb",
        files: {
          "db/schema.sql": [
            "CREATE TABLE legacy_orders (id int PRIMARY KEY, amount int);",
            "CREATE TABLE events (id int PRIMARY KEY) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;",
            "",
          ].join("\n"),
        },
        expectExit: 13,
      },
      {
        name: "create-index-blocking",
        files: {
          "migrations/010_idx.sql": "CREATE INDEX idx_orders_user ON orders (user_id);\n",
        },
        expectExit: 13,
      },
      {
        name: "create-unique-index-blocking",
        files: {
          "migrations/011_uidx.sql": "CREATE UNIQUE INDEX idx_orders_code ON orders (code);\n",
        },
        expectExit: 13,
      },
      {
        name: "enable-rls-no-judgment",
        files: {
          "migrations/012_rls.sql": "ALTER TABLE orders ENABLE ROW LEVEL SECURITY;\n",
        },
        expectExit: 13,
      },
      {
        name: "drop-default-in-expand",
        files: {
          "migrations/013_drop_def.sql": "ALTER TABLE orders ALTER COLUMN fee DROP DEFAULT;\n",
        },
        expectExit: 13,
      },
      {
        name: "delete-from-in-expand",
        files: {
          "migrations/014_del.sql": "DELETE FROM orders WHERE legacy = true;\n",
        },
        expectExit: 13,
      },
      {
        name: "create-index-concurrently-ok",
        files: {
          "migrations/015_idx_conc.sql": "CREATE INDEX CONCURRENTLY idx_orders_user ON orders (user_id);\n",
        },
        expectExit: 0,
      },
      {
        name: "enable-rls-with-judgment-ok",
        files: {
          "migrations/016_rls_reviewed.sql": "ALTER TABLE orders ENABLE ROW LEVEL SECURITY;\nCREATE POLICY p_orders ON orders FOR ALL USING (true);\n",
        },
        batchOverrides: { migration_judgment_ref: "reviews/dba-rls-016.md" },
        expectExit: 0,
      },
      {
        name: "schema-add-col-innodb-ok",
        files: {
          "db/schema.sql": [
            "CREATE TABLE legacy_orders (id int PRIMARY KEY, amount int);",
            "CREATE TABLE events (id int PRIMARY KEY, legacy_col text, new_col text) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;",
            "",
          ].join("\n"),
        },
        expectExit: 0,
      },
    ];

    for (const c of cases) {
      git(repoDir, ["checkout", "-b", `w3-08b-${c.name}`, mainSha]);
      writeTree(repoDir, c.files);
      git(repoDir, ["add", "-A"]);
      git(repoDir, ["commit", "-m", `ddl: ${c.name}`], "2026-12-07T16:10:00Z");
      const sha = git(repoDir, ["rev-parse", "HEAD"]);
      const p3Path = join(dir, `p3-${c.name}.json`);
      writeFileSync(
        p3Path,
        JSON.stringify(makePass3Receipt(repoDir, { headSha: sha, baseSha: mainSha, mergeBaseSha: mainSha })),
        "utf8",
      );
      const lp = join(dir, `ledger-${c.name}.json`);
      writeFileSync(
        lp,
        JSON.stringify(
          makeLedger({
            baselineSha: mainSha,
            baselineTree: mainTree,
            migrateSha: sha,
            deleteSha: sha,
            releaseStatus: "released",
            stage: "expand",
            batchOverrides: c.batchOverrides ?? {},
          }),
        ),
        "utf8",
      );
      const res = runGate([
        "--ledger",
        lp,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--pass3-receipt",
        p3Path,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(res.status, c.expectExit, `${c.name}: expected ${c.expectExit}, got ${res.status}: ${res.stdout}`);
    }
  });
});

// ---------------------------------------------------------------------------
// W3-08c (P1-06 / R7): Recursive package.json exports & sideEffects diffing
// ---------------------------------------------------------------------------

test("W3-08c (P1-06): recursively detects nested package.json exports condition removals and sideEffects narrowing while allowing additive changes", () => {
  withTempDir("untangle-w3-08c-", (dir) => {
    const repoDir = join(dir, "repo");
    const basePkg = {
      name: "demo-sdk",
      exports: {
        ".": {
          node: { import: "./dist/node.mjs", require: "./dist/node.cjs" },
          import: "./dist/index.mjs",
          require: "./dist/index.cjs",
        },
      },
      sideEffects: ["./dist/polyfill.js", "*.css"],
    };
    const { mainSha, mainTree } = initRepo(repoDir, {
      releaseStatus: "released",
      initialFiles: {
        "package.json": `${JSON.stringify(basePkg, null, 2)}\n`,
      },
    });

    const cases = [
      {
        name: "drop-nested-require",
        pkg: {
          ...basePkg,
          exports: {
            ".": {
              node: { import: "./dist/node.mjs", require: "./dist/node.cjs" },
              import: "./dist/index.mjs",
            },
          },
        },
        expectExit: 13,
      },
      {
        name: "drop-deep-node-require",
        pkg: {
          ...basePkg,
          exports: {
            ".": {
              node: { import: "./dist/node.mjs" },
              import: "./dist/index.mjs",
              require: "./dist/index.cjs",
            },
          },
        },
        expectExit: 13,
      },
      {
        name: "collapse-conditional-exports-to-string",
        pkg: {
          ...basePkg,
          exports: {
            ".": "./dist/index.mjs",
          },
        },
        expectExit: 13,
      },
      {
        name: "narrow-sideEffects-to-false",
        pkg: {
          ...basePkg,
          sideEffects: false,
        },
        expectExit: 13,
      },
      {
        name: "drop-sideEffects-entry",
        pkg: {
          ...basePkg,
          sideEffects: ["*.css"],
        },
        expectExit: 13,
      },
      {
        name: "additive-exports-and-sideEffects-ok",
        pkg: {
          ...basePkg,
          exports: {
            ".": {
              ...basePkg.exports["."],
              types: "./dist/index.d.ts",
            },
            "./v2": {
              import: "./dist/v2.mjs",
              require: "./dist/v2.cjs",
            },
          },
          sideEffects: ["./dist/polyfill.js", "*.css", "./dist/v2-init.js"],
        },
        expectExit: 0,
      },
    ];

    for (const c of cases) {
      git(repoDir, ["checkout", "-b", `w3-08c-${c.name}`, mainSha]);
      writeTree(repoDir, { "package.json": `${JSON.stringify(c.pkg, null, 2)}\n` });
      git(repoDir, ["add", "-A"]);
      git(repoDir, ["commit", "-m", `pkg: ${c.name}`], "2026-12-07T16:10:00Z");
      const sha = git(repoDir, ["rev-parse", "HEAD"]);
      const p3Path = join(dir, `p3-${c.name}.json`);
      writeFileSync(
        p3Path,
        JSON.stringify(makePass3Receipt(repoDir, { headSha: sha, baseSha: mainSha, mergeBaseSha: mainSha })),
        "utf8",
      );
      const lp = join(dir, `ledger-${c.name}.json`);
      writeFileSync(
        lp,
        JSON.stringify(
          makeLedger({
            baselineSha: mainSha,
            baselineTree: mainTree,
            migrateSha: sha,
            deleteSha: sha,
            releaseStatus: "released",
            stage: "expand",
          }),
        ),
        "utf8",
      );
      const res = runGate([
        "--ledger",
        lp,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--pass3-receipt",
        p3Path,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(res.status, c.expectExit, `${c.name}: expected ${c.expectExit}, got ${res.status}: ${res.stdout}`);
      if (c.expectExit === 13) {
        assert.ok(
          JSON.parse(res.stdout).violations.some((v) => v.check === "released_contract_removal_in_expand"),
          `${c.name}: missing released_contract_removal_in_expand`,
        );
      }
    }
  });
});

// ---------------------------------------------------------------------------
// W3-08d (P1-06 / R9 / R10c): tier2_quarantined symbol retention + (path, symbol) allowlist scoping
// ---------------------------------------------------------------------------

test("W3-08d (P1-06): verifies tier2_quarantined symbol exists in target blob, scopes allowlist by (path, symbol), and tracks unverified_retired_symbols", () => {
  withTempDir("untangle-w3-08d-", (dir) => {
    const repoDir = join(dir, "repo");
    const { mainSha, mainTree } = initRepo(repoDir, {
      releaseStatus: "released",
      initialFiles: {
        "src/api.js": "export function legacyPublic() { return 1; }\nexport function keepMe() { return unrelatedRetired(); }\n",
        "src/retired.js": "export function symA() {}\nexport function symB() {}\n",
      },
    });

    // Case 1: Physically delete legacyPublic inside surviving src/api.js (only a comment mentions it) -> exit 13 quarantine_symbol_missing
    git(repoDir, ["checkout", "-b", "w3-08d-deleted-sym", mainSha]);
    writeTree(repoDir, {
      "src/api.js": "// removed legacyPublic\nexport function keepMe() { return 1; }\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: delete legacyPublic inside surviving file"], "2026-12-07T16:10:00Z");
    const delSymSha = git(repoDir, ["rev-parse", "HEAD"]);
    const p3DelSym = join(dir, "p3-del-sym.json");
    writeFileSync(
      p3DelSym,
      JSON.stringify(makePass3Receipt(repoDir, { headSha: delSymSha, baseSha: mainSha, mergeBaseSha: mainSha })),
      "utf8",
    );
    const ledgerDelSym = join(dir, "ledger-del-sym.json");
    writeFileSync(
      ledgerDelSym,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: delSymSha,
          deleteSha: delSymSha,
          releaseStatus: "released",
          stage: "expand",
          batchOverrides: {
            chesterton_deletions: [
              {
                symbol: "legacyPublic",
                path: "src/api.js",
                tier: "tier2_quarantined",
                git_blame_checked: true,
                telemetry_proof_ref: null,
              },
            ],
          },
        }),
      ),
      "utf8",
    );
    const rDelSym = runGate([
      "--ledger",
      ledgerDelSym,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      p3DelSym,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rDelSym.status, 13, `deleted quarantined symbol in surviving file must exit 13, got ${rDelSym.status}: ${rDelSym.stdout}`);
    assert.ok(JSON.parse(rDelSym.stdout).violations.some((v) => v.check === "quarantine_symbol_missing"));

    // Case 2: legacyPublic IS retained in src/api.js, alongside a live call to unrelatedRetired()
    git(repoDir, ["checkout", "-b", "w3-08d-scoped-allow", mainSha]);
    writeTree(repoDir, {
      "src/app.js": "export function run() { return 2; }\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: migrate app"], "2026-12-07T16:10:00Z");
    const migSha = git(repoDir, ["rev-parse", "HEAD"]);
    git(repoDir, ["rm", "src/retired.js"]);
    git(repoDir, ["commit", "-m", "refactor: retire symA and symB"], "2026-12-07T16:20:00Z");
    const retainedSha = git(repoDir, ["rev-parse", "HEAD"]);

    const p3Retained = join(dir, "p3-retained.json");
    writeFileSync(
      p3Retained,
      JSON.stringify(makePass3Receipt(repoDir, { headSha: retainedSha, baseSha: mainSha, mergeBaseSha: mainSha })),
      "utf8",
    );
    const ledgerRetained = join(dir, "ledger-retained.json");
    writeFileSync(
      ledgerRetained,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: migSha,
          deleteSha: retainedSha,
          releaseStatus: "released",
          stage: "expand",
          batchOverrides: {
            chesterton_deletions: [
              {
                symbol: "legacyPublic",
                path: "src/api.js",
                tier: "tier2_quarantined",
                git_blame_checked: true,
                telemetry_proof_ref: null,
              },
              {
                symbol: "symA",
                path: "src/retired.js",
                tier: "tier1_private",
                git_blame_checked: true,
                telemetry_proof_ref: null,
              },
              {
                symbol: "symB",
                path: "src/retired.js",
                tier: "tier1_private",
                git_blame_checked: true,
                telemetry_proof_ref: null,
              },
            ],
          },
        }),
      ),
      "utf8",
    );

    // 2a. Scoped allowlist { entries: [{ path, symbol }] } exempts legacyPublic in src/api.js -> exit 0
    const scopedAllowPath = join(dir, "allow-scoped.json");
    writeFileSync(
      scopedAllowPath,
      JSON.stringify({ entries: [{ path: "src/api.js", symbol: "legacyPublic" }] }),
      "utf8",
    );
    const rScopedOk = runGate([
      "--ledger",
      ledgerRetained,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      p3Retained,
      "--quarantine-allowlist",
      scopedAllowPath,
      "--check-legacy-pattern",
      "legacyPublic",
      "--check-legacy-pattern",
      "symA",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rScopedOk.status, 0, `scoped allowlist for legacyPublic must exit 0, got ${rScopedOk.status}: ${rScopedOk.stdout}`);
    const jScopedOk = JSON.parse(rScopedOk.stdout);
    assert.deepEqual(jScopedOk.legacy_scan.unverified_retired_symbols, ["symB"]);

    // 2b. Scoped allowlist for (src/api.js, legacyPublic) MUST NOT mask unrelatedRetired in src/api.js -> exit 14
    const rUnrelatedScoped = runGate([
      "--ledger",
      ledgerRetained,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      p3Retained,
      "--quarantine-allowlist",
      scopedAllowPath,
      "--check-legacy-pattern",
      "unrelatedRetired",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rUnrelatedScoped.status, 14, `scoped allowlist must NOT mask unrelatedRetired in src/api.js, got ${rUnrelatedScoped.status}: ${rUnrelatedScoped.stdout}`);
    assert.equal(JSON.parse(rUnrelatedScoped.stdout).legacy_scan.matches[0].path, "src/api.js");

    // 2c. Path-only allowlist ["src/api.js"] when batch quarantines only legacyPublic on src/api.js ALSO must NOT mask unrelatedRetired -> exit 14
    const pathAllowPath = join(dir, "allow-path.json");
    writeFileSync(pathAllowPath, JSON.stringify(["src/api.js"]), "utf8");
    const rUnrelatedPath = runGate([
      "--ledger",
      ledgerRetained,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      p3Retained,
      "--quarantine-allowlist",
      pathAllowPath,
      "--check-legacy-pattern",
      "unrelatedRetired",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rUnrelatedPath.status, 14, `path-only allowlist on quarantined file must scope to quarantined symbols and catch unrelatedRetired, got ${rUnrelatedPath.status}: ${rUnrelatedPath.stdout}`);

    // 2d. String "path::symbol" allowlist syntax works identically
    const colonAllowPath = join(dir, "allow-colon.json");
    writeFileSync(colonAllowPath, JSON.stringify(["src/api.js::legacyPublic"]), "utf8");
    const rColonOk = runGate([
      "--ledger",
      ledgerRetained,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      p3Retained,
      "--quarantine-allowlist",
      colonAllowPath,
      "--check-legacy-pattern",
      "legacyPublic",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rColonOk.status, 0, `path::symbol allowlist expected 0, got ${rColonOk.status}: ${rColonOk.stdout}`);
  });
});

// ---------------------------------------------------------------------------
// W3-08e: diagnostic_noop rename-to-scratch & HEAD parity, non-test locked path, UTF-8 BOM
// ---------------------------------------------------------------------------

test("W3-08e: catches git mv into .scratch/ and stale --candidate-sha in diagnostic_noop, rejects non-test locked baseline paths, and strips UTF-8 BOM", () => {
  withTempDir("untangle-w3-08e-", (dir) => {
    const repoDir = join(dir, "repo");
    const { mainSha, mainTree } = initRepo(repoDir, { releaseStatus: "pre-release" });

    // 1. Staged `git mv src/app.js .scratch/moved.js` MUST fail diagnostic_noop (exit 13)
    const noopPath = join(dir, "noop.json");
    writeFileSync(
      noopPath,
      JSON.stringify({
        schema_version: "1.0",
        artifact_type: "untangle-ledger",
        mode: "diagnostic_noop",
        release_status: "pre-release",
        base_branch: "main",
        diagnostic_start_sha: mainSha,
        diagnostic_reason: "checking clean tree",
        stop_budget: { max_open_prs: 3, current_open_prs: 0, max_diff_loc_per_pr: 400, max_branch_age_hours: 24 },
        pr_batches: [],
      }),
      "utf8",
    );
    mkdirSync(join(repoDir, ".scratch"), { recursive: true });
    git(repoDir, ["mv", "src/app.js", ".scratch/moved.js"]);
    const rMvNoop = runGate(["--ledger", noopPath, "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rMvNoop.status, 13, `git mv into .scratch must fail diagnostic_noop (exit 13), got ${rMvNoop.status}: ${rMvNoop.stdout}`);
    assert.ok(JSON.parse(rMvNoop.stdout).violations.some((v) => v.check === "diagnostic_noop_has_edits"));
    git(repoDir, ["reset", "--hard", mainSha]);

    // 2. Advancing HEAD with a commit and passing --candidate-sha <oldStartSha> MUST fail diagnostic_noop (exit 13)
    git(repoDir, ["checkout", "-b", "refactor/advanced-noop"]);
    writeTree(repoDir, { "src/app.js": "export function run() { return 99; }\n" });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: commit after start"], "2026-12-07T16:10:00Z");
    const advSha = git(repoDir, ["rev-parse", "HEAD"]);
    const rStaleCand = runGate([
      "--ledger",
      noopPath,
      "--repo",
      repoDir,
      "--candidate-sha",
      mainSha,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rStaleCand.status, 13, `diagnostic_noop with live HEAD ahead of --candidate-sha must exit 13, got ${rStaleCand.status}: ${rStaleCand.stdout}`);

    // 3. Locking a non-test file ("AGENTS.md") in locked_baseline_test_paths MUST fail closed (exit 13)
    const p3Adv = join(dir, "p3-adv.json");
    writeFileSync(
      p3Adv,
      JSON.stringify(
        makePass3Receipt(repoDir, {
          headSha: advSha,
          baseSha: mainSha,
          mergeBaseSha: mainSha,
          releaseStatus: "pre-release",
        }),
      ),
      "utf8",
    );
    const nonTestLockPath = join(dir, "nontest-lock.json");
    writeFileSync(
      nonTestLockPath,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: advSha,
          deleteSha: advSha,
          releaseStatus: "pre-release",
          stage: "in_place_prerelease",
          lockedPaths: ["AGENTS.md"],
        }),
      ),
      "utf8",
    );
    const rNonTestLock = runGate([
      "--ledger",
      nonTestLockPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      p3Adv,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rNonTestLock.status, 13, `locking non-test AGENTS.md must exit 13, got ${rNonTestLock.status}: ${rNonTestLock.stdout}`);
    assert.ok(JSON.parse(rNonTestLock.stdout).violations.some((v) => v.check === "locked_baseline_tests_non_test_path"));

    // 4. UTF-8 BOM on line 1 does not break ^-anchored legacy regex scan (exit 14)
    const bomPath = join(repoDir, "src/bom.js");
    writeFileSync(bomPath, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("legacyStartToken();\n", "utf8")]));
    git(repoDir, ["add", "src/bom.js"]);
    git(repoDir, ["commit", "-m", "chore: utf8 bom file"], "2026-12-07T16:15:00Z");
    const bomSha = git(repoDir, ["rev-parse", "HEAD"]);
    const p3Bom = join(dir, "p3-bom.json");
    writeFileSync(
      p3Bom,
      JSON.stringify(
        makePass3Receipt(repoDir, {
          headSha: bomSha,
          baseSha: mainSha,
          mergeBaseSha: mainSha,
          releaseStatus: "pre-release",
        }),
      ),
      "utf8",
    );
    const bomLedgerPath = join(dir, "bom-ledger.json");
    writeFileSync(
      bomLedgerPath,
      JSON.stringify(
        makeLedger({
          baselineSha: mainSha,
          baselineTree: mainTree,
          migrateSha: bomSha,
          deleteSha: bomSha,
          releaseStatus: "pre-release",
          stage: "in_place_prerelease",
        }),
      ),
      "utf8",
    );
    const rBom = runGate([
      "--ledger",
      bomLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      p3Bom,
      "--check-legacy-pattern",
      "/^legacyStartToken/",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rBom.status, 14, `UTF-8 BOM line 1 ^-anchored regex must exit 14, got ${rBom.status}: ${rBom.stdout}`);
  });
});

// ---------------------------------------------------------------------------
// W3-09 (Adversarial #11 & #12): Code-migration multi-line raw SQL, nested/same-line/arrow down bypasses, & export const down
// ---------------------------------------------------------------------------

test("W3-09 (#11 / #12): closes code-migration downgrade bypasses (multiline raw SQL, nested down, arrow down, same-line down+up) and allows export const down", () => {
  withTempDir("untangle-w3-09-", (dir) => {
    const cases = [
      {
        name: "alembic-multiline-op-execute-drop",
        file: "alembic/versions/20261208_multiline_sql.py",
        content: [
          "from alembic import op",
          "",
          "def upgrade():",
          "    op.execute(",
          '        "DROP TABLE users"',
          "    )",
          "",
          "def downgrade():",
          "    pass",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "knex-multiline-template-raw-drop",
        file: "migrations/20261208_multiline_raw.js",
        content: [
          "export async function up(knex) {",
          "  await knex.raw(`",
          "    DROP TABLE users",
          "  `);",
          "}",
          "export async function down() {}",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "alembic-nested-downgrade-inside-upgrade",
        file: "alembic/versions/20261208_nested_down.py",
        content: [
          "from alembic import op",
          "",
          "def upgrade():",
          "    def downgrade():",
          '        op.drop_table("users")',
          "    downgrade()",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "knex-nested-down-inside-up",
        file: "migrations/20261208_nested_down.js",
        content: [
          "export async function up(knex) {",
          "  async function down() {",
          '    await knex.schema.dropTable("users");',
          "  }",
          "  await down();",
          "}",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "rails-nested-self-down-inside-up",
        file: "db/migrate/20261208_nested_down.rb",
        content: [
          "class SmuggleNestedDown < ActiveRecord::Migration[7.1]",
          "  def up; def self.down; drop_table :users; end; self.down; end",
          "end",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "knex-semicolonless-arrow-down-before-up",
        file: "migrations/20261208_arrow_down.js",
        content: [
          "exports.down = (knex) => knex.schema.dropTable('new_tbl')",
          "exports.up = async (knex) => { await knex.schema.dropTable('users') }",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "knex-same-line-down-then-up",
        file: "migrations/20261208_sameline_down_up.js",
        content: [
          'export function down() {} export async function up(knex) { await knex.schema.dropTable("users"); }',
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "rails-same-line-dir-down-then-drop",
        file: "db/migrate/20261208_sameline_dir_down.rb",
        content: [
          "class SmuggleSameLine < ActiveRecord::Migration[7.1]",
          "  def change",
          "    reversible { |dir| dir.down do end; drop_table :users }",
          "  end",
          "end",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "knex-regex-brace-before-nested-down",
        file: "migrations/20261208_regex_nested_down.js",
        content: [
          "export async function up(knex) {",
          "  const re = /}/;",
          "  async function down() {",
          '    await knex.schema.dropTable("users");',
          "  }",
          "  await down();",
          "}",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "rails-heredoc-end-before-nested-down",
        file: "db/migrate/20261208_heredoc_nested_down.rb",
        content: [
          "class SmuggleHeredocEnd < ActiveRecord::Migration[7.1]",
          "  def up",
          "    execute <<~SQL",
          "      select case when 1 = 1 then 1 end",
          "    SQL",
          "    def self.down",
          "      drop_table :users",
          "    end",
          "    self.down",
          "  end",
          "end",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "ts-esm-export-const-down-additive-ok",
        file: "migrations/20261208_const_down.ts",
        content: [
          "export const up = async (knex: any) => {",
          '  await knex.schema.createTable("new_audit_tbl", () => {});',
          "};",
          "export const down = async (knex: any) => {",
          '  await knex.schema.dropTable("new_audit_tbl");',
          "};",
          "",
        ].join("\n"),
        expectExit: 0,
      },
    ];

    for (const tc of cases) {
      const repoDir = join(dir, `repo-${tc.name}`);
      const { mainSha, mainTree } = initRepo(repoDir, { releaseStatus: "released" });
      git(repoDir, ["checkout", "-b", `feat/${tc.name}`]);
      writeTree(repoDir, { [tc.file]: tc.content });
      git(repoDir, ["add", "-A"]);
      git(repoDir, ["commit", "-m", `feat: ${tc.name}`], "2026-12-08T05:10:00Z");
      const headSha = git(repoDir, ["rev-parse", "HEAD"]);

      const p3 = join(dir, `p3-${tc.name}.json`);
      writeFileSync(
        p3,
        JSON.stringify(makePass3Receipt(repoDir, { headSha, baseSha: mainSha, mergeBaseSha: mainSha })),
        "utf8",
      );
      const ledgerPath = join(dir, `ledger-${tc.name}.json`);
      writeFileSync(
        ledgerPath,
        JSON.stringify(
          makeLedger({
            baselineSha: mainSha,
            baselineTree: mainTree,
            migrateSha: headSha,
            deleteSha: headSha,
            releaseStatus: "released",
            stage: "expand",
          }),
        ),
        "utf8",
      );
      const res = runGate([
        "--ledger",
        ledgerPath,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--pass3-receipt",
        p3,
        "--now-utc",
        "2026-12-08T06:00:00Z",
      ]);
      assert.equal(
        res.status,
        tc.expectExit,
        `case "${tc.name}" expected exit ${tc.expectExit}, got ${res.status}: ${res.stdout} ${res.stderr}`,
      );
      if (tc.expectExit === 13) {
        const parsed = JSON.parse(res.stdout);
        assert.ok(
          parsed.violations.some((v) => v.check === "released_destructive_ddl_in_expand"),
          `case "${tc.name}" expected released_destructive_ddl_in_expand, got ${JSON.stringify(parsed.violations)}`,
        );
      }
    }
  });
});

// ---------------------------------------------------------------------------
// W3-10 (Adversarial #13, #14, #15, #16): Inline code spans in AGENTS.md,
// quoted SQL identifiers with hyphens/spaces, exports null targets, and
// staging_only: true on Phase 4 stages
// ---------------------------------------------------------------------------

test("W3-10 (#13 / #14 / #15 / #16): fixes inline-code release_status FP, quoted SQL hyphen/space identifiers, exports null narrowing, and Phase 4 staging_only rejection", () => {
  withTempDir("untangle-w3-10-", (dir) => {
    // (#13a) Inline code span `Release status: released` inside pre-release AGENTS.md must NOT trigger contradiction
    const inlineRepo = join(dir, "repo-inline-code");
    const { mainSha: inMain, mainTree: inTree } = initRepo(inlineRepo, {
      initialFiles: {
        "AGENTS.md":
          "# Demo Repo\n\n## Release status\n\n`pre-release` — Owner changes to `Release status: released` after GA.\n",
      },
    });
    git(inlineRepo, ["checkout", "-b", "refactor/inline-ok"]);
    writeTree(inlineRepo, { "src/app.js": "export function run() { return 2; }\n" });
    git(inlineRepo, ["add", "-A"]);
    git(inlineRepo, ["commit", "-m", "refactor: edit"], "2026-12-08T05:10:00Z");
    const inHead = git(inlineRepo, ["rev-parse", "HEAD"]);
    const inP3 = join(dir, "p3-inline.json");
    writeFileSync(
      inP3,
      JSON.stringify(
        makePass3Receipt(inlineRepo, {
          headSha: inHead,
          baseSha: inMain,
          mergeBaseSha: inMain,
          releaseStatus: "pre-release",
        }),
      ),
      "utf8",
    );
    const inLedger = join(dir, "ledger-inline.json");
    writeFileSync(
      inLedger,
      JSON.stringify(
        makeLedger({
          baselineSha: inMain,
          baselineTree: inTree,
          migrateSha: inHead,
          deleteSha: inHead,
          releaseStatus: "pre-release",
          stage: "in_place_prerelease",
        }),
      ),
      "utf8",
    );
    const rInline = runGate([
      "--ledger",
      inLedger,
      "--batch",
      "BATCH-01",
      "--repo",
      inlineRepo,
      "--pass3-receipt",
      inP3,
      "--now-utc",
      "2026-12-08T06:00:00Z",
    ]);
    assert.equal(
      rInline.status,
      0,
      `(#13a) inline code example in AGENTS.md must not contradict pre-release, got ${rInline.status}: ${rInline.stdout} ${rInline.stderr}`,
    );

    // (#13b) Real prose contradiction outside code spans must still exit 13
    const contraRepo = join(dir, "repo-contra");
    const { mainSha: cMain, mainTree: cTree } = initRepo(contraRepo, {
      initialFiles: {
        "AGENTS.md": "# Demo Repo\n\n## Release status\n\n`pre-release`\n\nRelease status: released\n",
      },
    });
    git(contraRepo, ["checkout", "-b", "refactor/contra"]);
    writeTree(contraRepo, { "src/app.js": "export function run() { return 3; }\n" });
    git(contraRepo, ["add", "-A"]);
    git(contraRepo, ["commit", "-m", "refactor: edit"], "2026-12-08T05:10:00Z");
    const cHead = git(contraRepo, ["rev-parse", "HEAD"]);
    const cP3 = join(dir, "p3-contra.json");
    writeFileSync(
      cP3,
      JSON.stringify(makePass3Receipt(contraRepo, { headSha: cHead, baseSha: cMain, mergeBaseSha: cMain })),
      "utf8",
    );
    const cLedger = join(dir, "ledger-contra.json");
    writeFileSync(
      cLedger,
      JSON.stringify(
        makeLedger({
          baselineSha: cMain,
          baselineTree: cTree,
          migrateSha: cHead,
          deleteSha: cHead,
          releaseStatus: "released",
          stage: "expand",
        }),
      ),
      "utf8",
    );
    const rContra = runGate([
      "--ledger",
      cLedger,
      "--batch",
      "BATCH-01",
      "--repo",
      contraRepo,
      "--pass3-receipt",
      cP3,
      "--now-utc",
      "2026-12-08T06:00:00Z",
    ]);
    assert.equal(rContra.status, 13, `(#13b) genuine prose contradiction must exit 13, got ${rContra.status}: ${rContra.stdout}`);
    assert.ok(JSON.parse(rContra.stdout).violations.some((v) => v.check === "release_status_policy_contradiction"));

    // (#14a) schema.sql dropping a column from quoted hyphenated table "user-accounts" -> exit 13
    const sqlRepo = join(dir, "repo-quoted-sql");
    const { mainSha: sMain, mainTree: sTree } = initRepo(sqlRepo, {
      releaseStatus: "released",
      initialFiles: {
        "schema.sql": 'CREATE TABLE "user-accounts" (id int, "legacy-col" text, "unit price" numeric);\n',
      },
    });
    git(sqlRepo, ["checkout", "-b", "refactor/drop-quoted-col", sMain]);
    writeTree(sqlRepo, {
      "schema.sql": 'CREATE TABLE "user-accounts" (id int, "unit price" numeric);\n',
    });
    git(sqlRepo, ["add", "-A"]);
    git(sqlRepo, ["commit", "-m", "refactor: drop legacy-col"], "2026-12-08T05:10:00Z");
    const sDropHead = git(sqlRepo, ["rev-parse", "HEAD"]);
    const sDropP3 = join(dir, "p3-sdrop.json");
    writeFileSync(
      sDropP3,
      JSON.stringify(makePass3Receipt(sqlRepo, { headSha: sDropHead, baseSha: sMain, mergeBaseSha: sMain })),
      "utf8",
    );
    const sDropLedger = join(dir, "ledger-sdrop.json");
    writeFileSync(
      sDropLedger,
      JSON.stringify(
        makeLedger({
          baselineSha: sMain,
          baselineTree: sTree,
          migrateSha: sDropHead,
          deleteSha: sDropHead,
          releaseStatus: "released",
          stage: "expand",
        }),
      ),
      "utf8",
    );
    const rSDrop = runGate([
      "--ledger",
      sDropLedger,
      "--batch",
      "BATCH-01",
      "--repo",
      sqlRepo,
      "--pass3-receipt",
      sDropP3,
      "--now-utc",
      "2026-12-08T06:00:00Z",
    ]);
    assert.equal(rSDrop.status, 13, `(#14a) schema.sql drop from "user-accounts" must exit 13, got ${rSDrop.status}: ${rSDrop.stdout}`);
    assert.ok(JSON.parse(rSDrop.stdout).violations.some((v) => v.check === "released_destructive_ddl_in_expand"));

    // (#14b) ALTER TABLE "my-schema"."user-accounts" ALTER COLUMN "unit price" SET NOT NULL must be destructive even with migration_judgment_ref
    git(sqlRepo, ["checkout", "-b", "refactor/alter-quoted-notnull", sMain]);
    writeTree(sqlRepo, {
      "migrations/002_notnull.sql":
        'ALTER TABLE "my-schema"."user-accounts" ALTER COLUMN "unit price" SET NOT NULL;\n',
    });
    git(sqlRepo, ["add", "-A"]);
    git(sqlRepo, ["commit", "-m", "refactor: set not null on quoted col"], "2026-12-08T05:15:00Z");
    const sAlterHead = git(sqlRepo, ["rev-parse", "HEAD"]);
    const sAlterP3 = join(dir, "p3-salter.json");
    writeFileSync(
      sAlterP3,
      JSON.stringify(makePass3Receipt(sqlRepo, { headSha: sAlterHead, baseSha: sMain, mergeBaseSha: sMain })),
      "utf8",
    );
    const judgmentPath = join(dir, "judgment.md");
    writeFileSync(judgmentPath, "# Human judgment\nReviewed.\n", "utf8");
    const sAlterLedger = join(dir, "ledger-salter.json");
    writeFileSync(
      sAlterLedger,
      JSON.stringify(
        makeLedger({
          baselineSha: sMain,
          baselineTree: sTree,
          migrateSha: sAlterHead,
          deleteSha: sAlterHead,
          releaseStatus: "released",
          stage: "expand",
          batchOverrides: { migration_judgment_ref: judgmentPath },
        }),
      ),
      "utf8",
    );
    const rSAlter = runGate([
      "--ledger",
      sAlterLedger,
      "--batch",
      "BATCH-01",
      "--repo",
      sqlRepo,
      "--pass3-receipt",
      sAlterP3,
      "--now-utc",
      "2026-12-08T06:00:00Z",
    ]);
    assert.equal(rSAlter.status, 13, `(#14b) quoted ALTER COLUMN SET NOT NULL must exit 13 even with judgment_ref, got ${rSAlter.status}: ${rSAlter.stdout}`);
    assert.ok(JSON.parse(rSAlter.stdout).violations.some((v) => v.check === "released_destructive_ddl_in_expand"));

    // (#15) package.json exports string narrowed to { "default": null } or { "import": ..., "require": null } -> exit 13
    const pkgRepo = join(dir, "repo-pkg-null");
    const { mainSha: pMain, mainTree: pTree } = initRepo(pkgRepo, {
      releaseStatus: "released",
      initialFiles: {
        "package.json": JSON.stringify({ name: "demo", version: "1.0.0", exports: "./dist/index.js" }, null, 2) + "\n",
      },
    });
    for (const [label, exportsVal, expectExit] of [
      ["default-null", { default: null }, 13],
      ["require-null", { import: "./dist/esm.js", require: null }, 13],
      ["default-nested-no-default", { default: { browser: "./dist/browser.js" } }, 13],
      ["default-string-ok", { default: "./dist/index.js" }, 0],
    ]) {
      git(pkgRepo, ["checkout", "-b", `refactor/pkg-${label}`, pMain]);
      writeTree(pkgRepo, {
        "package.json": JSON.stringify({ name: "demo", version: "1.0.0", exports: exportsVal }, null, 2) + "\n",
      });
      git(pkgRepo, ["add", "-A"]);
      git(pkgRepo, ["commit", "-m", `refactor: ${label}`], "2026-12-08T05:15:00Z");
      const pHead = git(pkgRepo, ["rev-parse", "HEAD"]);
      const pP3 = join(dir, `p3-pkg-${label}.json`);
      writeFileSync(
        pP3,
        JSON.stringify(makePass3Receipt(pkgRepo, { headSha: pHead, baseSha: pMain, mergeBaseSha: pMain })),
        "utf8",
      );
      const pLedger = join(dir, `ledger-pkg-${label}.json`);
      writeFileSync(
        pLedger,
        JSON.stringify(
          makeLedger({
            baselineSha: pMain,
            baselineTree: pTree,
            migrateSha: pHead,
            deleteSha: pHead,
            releaseStatus: "released",
            stage: "expand",
          }),
        ),
        "utf8",
      );
      const rPkg = runGate([
        "--ledger",
        pLedger,
        "--batch",
        "BATCH-01",
        "--repo",
        pkgRepo,
        "--pass3-receipt",
        pP3,
        "--now-utc",
        "2026-12-08T06:00:00Z",
      ]);
      assert.equal(rPkg.status, expectExit, `(#15 ${label}) expected exit ${expectExit}, got ${rPkg.status}: ${rPkg.stdout}`);
      if (expectExit === 13) {
        assert.ok(JSON.parse(rPkg.stdout).violations.some((v) => v.check === "released_contract_removal_in_expand"));
      }
    }

    // (#16) staging_only: true on relax_legacy_constraints and stop_legacy_writes receipts must fail closed (exit 13)
    const p4Repo = join(dir, "repo-phase4-staging");
    const { mainSha: p4Main, mainTree: p4Tree } = initRepo(p4Repo, { releaseStatus: "released" });
    git(p4Repo, ["checkout", "-b", "refactor/p4-staging"]);
    writeTree(p4Repo, {
      "migrations/004_relax.sql": "ALTER TABLE orders ALTER COLUMN old_fee DROP NOT NULL;\n",
    });
    git(p4Repo, ["add", "-A"]);
    git(p4Repo, ["commit", "-m", "feat: relax not null"], "2026-12-08T05:10:00Z");
    const p4Head = git(p4Repo, ["rev-parse", "HEAD"]);
    const p4P3 = join(dir, "p3-p4.json");
    writeFileSync(
      p4P3,
      JSON.stringify(makePass3Receipt(p4Repo, { headSha: p4Head, baseSha: p4Main, mergeBaseSha: p4Main })),
      "utf8",
    );

    const stagingOnlyReceipt = join(dir, "deploy-staging-only.json");
    writeFileSync(
      stagingOnlyReceipt,
      JSON.stringify({
        transition_id: "TR-W3-01",
        expand_sha: p4Main,
        target_environment: "production",
        staging_only: true,
        backfill_verified: true,
        backfill_observation: "Verified in staging mirror only",
        switch_verified: true,
        switch_verified_at_utc: "2026-12-08T05:00:00Z",
        switch_observation: "Switched in staging mirror",
        legacy_writers_stopped: true,
        legacy_writers_stopped_observation: "Stopped in staging mirror",
        rollback_point_of_no_return: "2026-12-08T05:05:00Z",
      }),
      "utf8",
    );

    const relaxStgLedger = join(dir, "ledger-relax-stg.json");
    writeFileSync(
      relaxStgLedger,
      JSON.stringify(
        makeLedger({
          baselineSha: p4Main,
          baselineTree: p4Tree,
          migrateSha: p4Head,
          deleteSha: p4Head,
          releaseStatus: "released",
          stage: "relax_legacy_constraints",
          batchOverrides: {
            phase4_proof: {
              transition_id: "TR-W3-01",
              backfill_verified: true,
              switch_verified: true,
              deployment_proof_ref: stagingOnlyReceipt,
            },
          },
        }),
      ),
      "utf8",
    );
    const rRelaxStg = runGate([
      "--ledger",
      relaxStgLedger,
      "--batch",
      "BATCH-01",
      "--repo",
      p4Repo,
      "--pass3-receipt",
      p4P3,
      "--now-utc",
      "2026-12-08T06:00:00Z",
    ]);
    assert.equal(rRelaxStg.status, 13, `(#16a) relax_legacy_constraints with staging_only=true must exit 13, got ${rRelaxStg.status}: ${rRelaxStg.stdout}`);
    assert.ok(
      JSON.parse(rRelaxStg.stdout).violations.some(
        (v) => v.check === "released_relax_constraints_prerequisites_required",
      ),
    );

    // stop_legacy_writes branch (non-DDL app edit stopping legacy dual-write)
    git(p4Repo, ["checkout", "-b", "refactor/p4-stop-staging", p4Main]);
    writeTree(p4Repo, { "src/app.js": "export function run() { return 9; }\n" });
    git(p4Repo, ["add", "-A"]);
    git(p4Repo, ["commit", "-m", "feat: stop legacy writes"], "2026-12-08T05:12:00Z");
    const p4StopHead = git(p4Repo, ["rev-parse", "HEAD"]);
    const p4StopP3 = join(dir, "p3-p4-stop.json");
    writeFileSync(
      p4StopP3,
      JSON.stringify(makePass3Receipt(p4Repo, { headSha: p4StopHead, baseSha: p4Main, mergeBaseSha: p4Main })),
      "utf8",
    );
    const stopStgLedger = join(dir, "ledger-stop-stg.json");
    writeFileSync(
      stopStgLedger,
      JSON.stringify(
        makeLedger({
          baselineSha: p4Main,
          baselineTree: p4Tree,
          migrateSha: p4StopHead,
          deleteSha: p4StopHead,
          releaseStatus: "released",
          stage: "stop_legacy_writes",
          batchOverrides: {
            phase4_proof: {
              transition_id: "TR-W3-01",
              legacy_constraints_relaxed: true,
              legacy_writers_stopped: true,
              rollback_point_of_no_return: "2026-12-08T05:05:00Z",
              deployment_proof_ref: stagingOnlyReceipt,
            },
          },
        }),
      ),
      "utf8",
    );
    const rStopStg = runGate([
      "--ledger",
      stopStgLedger,
      "--batch",
      "BATCH-01",
      "--repo",
      p4Repo,
      "--pass3-receipt",
      p4StopP3,
      "--now-utc",
      "2026-12-08T06:00:00Z",
    ]);
    assert.equal(rStopStg.status, 13, `(#16b) stop_legacy_writes with staging_only=true must exit 13, got ${rStopStg.status}: ${rStopStg.stdout}`);
    assert.ok(
      JSON.parse(rStopStg.stdout).violations.some(
        (v) => v.check === "released_stop_legacy_writes_prerequisites_required",
      ),
    );
  });
});

// ---------------------------------------------------------------------------
// W3-11 (Adversarial Round 2: R2-1..R2-4): JS regex literals inside down() /
// arrow down, Django RunSQL 2nd positional reverse_sql, and Ruby 3.0+ endless
// methods (`def down = ...`)
// ---------------------------------------------------------------------------

test("W3-11 (R2-1..R2-4): handles JS regex literals in down blocks/arrows, Django RunSQL positional reverse_sql, and Ruby 3.0+ endless methods", () => {
  withTempDir("untangle-w3-11-", (dir) => {
    const cases = [
      {
        name: "r2-1-js-regex-open-brace-in-down-block",
        file: "migrations/20261208_r2_1_brace.js",
        content: [
          "export function down() { const r = /\\{/; }",
          "export async function up(knex) { await knex.schema.dropTable('users'); }",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "r2-1-js-regex-charclass-brace-in-down-block",
        file: "migrations/20261208_r2_1_class.js",
        content: [
          "export function down() { return /[{]/; }",
          "export async function up(knex) { await knex.schema.dropTable('users'); }",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "r2-2-js-regex-open-paren-in-arrow-down",
        file: "migrations/20261208_r2_2_arrow.js",
        content: [
          "export const down = () => /\\(/",
          "export async function up(knex) { await knex.schema.dropTable('users'); }",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "r2-3-django-runsql-positional-reverse-sql-ok",
        file: "migrations/0042_runsql_pos.py",
        content: [
          "from django.db import migrations",
          "",
          "class Migration(migrations.Migration):",
          "    operations = [",
          '        migrations.RunSQL("CREATE TABLE new_t (id int);", "DROP TABLE new_t;"),',
          "    ]",
          "",
        ].join("\n"),
        expectExit: 0,
      },
      {
        name: "r2-3-django-runsql-positional-forward-drop-blocked",
        file: "migrations/0043_runsql_pos_drop.py",
        content: [
          "from django.db import migrations",
          "",
          "class Migration(migrations.Migration):",
          "    operations = [",
          '        migrations.RunSQL("DROP TABLE users;", "CREATE TABLE users (id int);"),',
          "    ]",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "r2-3-django-runsql-kwarg-sql-after-reverse-blocked",
        file: "migrations/0044_runsql_kw_drop.py",
        content: [
          "from django.db import migrations",
          "",
          "class Migration(migrations.Migration):",
          "    operations = [",
          '        migrations.RunSQL(reverse_sql="DROP TABLE new_t;", sql="DROP TABLE users;"),',
          "    ]",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "r2-4-ruby-endless-def-down-followed-by-up-drop",
        file: "db/migrate/20261208_r2_4_endless.rb",
        content: [
          "class M < ActiveRecord::Migration[7.1]",
          "  def down = drop_table(:tmp)",
          "  def up",
          "    drop_table :users",
          "  end",
          "end",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "r2-4-ruby-endless-def-down-same-line-drop",
        file: "db/migrate/20261208_r2_4_sameline.rb",
        content: [
          "class M < ActiveRecord::Migration[7.1]",
          "  def down = drop_table(:tmp); drop_table :users",
          "end",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "r2-4-ruby-endless-up-and-down-additive-ok",
        file: "db/migrate/20261208_r2_4_ok.rb",
        content: [
          "class M < ActiveRecord::Migration[7.1]",
          "  def up = add_column(:orders, :new_col, :string)",
          "  def down = remove_column(:orders, :new_col)",
          "end",
          "",
        ].join("\n"),
        expectExit: 0,
      },
      {
        name: "r2-extra-ruby-regex-brace-in-dir-down",
        file: "db/migrate/20261208_r2_rb_regex_brace.rb",
        content: [
          "class M < ActiveRecord::Migration[7.1]",
          "  def change",
          "    reversible do |dir|",
          "      dir.down { r = /\\{/ }",
          "      drop_table :users",
          "    end",
          "  end",
          "end",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "r2-extra-ruby-regex-paren-in-endless-down",
        file: "db/migrate/20261208_r2_rb_regex_endless.rb",
        content: [
          "class M < ActiveRecord::Migration[7.1]",
          "  def down = /\\(/",
          "  def up",
          "    drop_table :users",
          "  end",
          "end",
          "",
        ].join("\n"),
        expectExit: 13,
      },
      {
        name: "r2-extra-js-regex-paren-in-knex-raw",
        file: "migrations/20261208_r2_js_regex_raw.js",
        content: [
          "export async function up(knex) {",
          '  await knex.raw("SELECT 1;".replace(/\\)/, "") + "DROP TABLE users");',
          "}",
          "",
        ].join("\n"),
        expectExit: 13,
      },
    ];

    for (const tc of cases) {
      const repoDir = join(dir, `repo-${tc.name}`);
      const { mainSha, mainTree } = initRepo(repoDir, { releaseStatus: "released" });
      git(repoDir, ["checkout", "-b", `feat/${tc.name}`]);
      writeTree(repoDir, { [tc.file]: tc.content });
      git(repoDir, ["add", "-A"]);
      git(repoDir, ["commit", "-m", `feat: ${tc.name}`], "2026-12-08T05:10:00Z");
      const headSha = git(repoDir, ["rev-parse", "HEAD"]);

      const p3 = join(dir, `p3-${tc.name}.json`);
      writeFileSync(
        p3,
        JSON.stringify(makePass3Receipt(repoDir, { headSha, baseSha: mainSha, mergeBaseSha: mainSha })),
        "utf8",
      );
      const ledgerPath = join(dir, `ledger-${tc.name}.json`);
      writeFileSync(
        ledgerPath,
        JSON.stringify(
          makeLedger({
            baselineSha: mainSha,
            baselineTree: mainTree,
            migrateSha: headSha,
            deleteSha: headSha,
            releaseStatus: "released",
            stage: "expand",
          }),
        ),
        "utf8",
      );
      const res = runGate([
        "--ledger",
        ledgerPath,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--pass3-receipt",
        p3,
        "--now-utc",
        "2026-12-08T06:00:00Z",
      ]);
      assert.equal(
        res.status,
        tc.expectExit,
        `case "${tc.name}" expected exit ${tc.expectExit}, got ${res.status}: ${res.stdout} ${res.stderr}`,
      );
      if (tc.expectExit === 13) {
        const parsed = JSON.parse(res.stdout);
        assert.ok(
          parsed.violations.some((v) => v.check === "released_destructive_ddl_in_expand"),
          `case "${tc.name}" expected released_destructive_ddl_in_expand, got ${JSON.stringify(parsed.violations)}`,
        );
      }
    }
  });
});
