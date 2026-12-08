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
import { fileURLToPath } from "node:url";

export const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
export const GATE_SCRIPT = join(
  REPO_ROOT,
  "skills",
  "untangle-evolve",
  "scripts",
  "untangle-transition-gate.mjs",
);
export const PASS0_SCRIPT = join(
  REPO_ROOT,
  "skills",
  "evidence-review",
  "scripts",
  "pass0-ledger.mjs",
);
export const PASS3_SCRIPT = join(
  REPO_ROOT,
  "skills",
  "evidence-review",
  "scripts",
  "pass3-verify-gate.mjs",
);

export function cleanGitEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) {
    delete env[key];
  }
  return env;
}

export function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function git(cwd, args, dateIso = "2026-12-07T16:00:00Z") {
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

export function writeTree(rootDir, files) {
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

export function runGate(args, { cwd = REPO_ROOT, extraEnv = {}, timeout } = {}) {
  return spawnSync(process.execPath, [GATE_SCRIPT, ...args], {
    cwd,
    env: cleanGitEnv(extraEnv),
    encoding: "utf8",
    timeout,
  });
}

export function initUntangleRepo(repoDir, { releaseStatus = "pre-release" } = {}) {
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.name", "Test Author"]);
  git(repoDir, ["config", "user.email", "author@example.invalid"]);
  git(repoDir, ["config", "commit.gpgsign", "false"]);

  writeTree(repoDir, {
    "AGENTS.md": `# Test Repo\n\n## Release status\n\n\`${releaseStatus}\`\n`,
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

  return { repoDir, baselineSha, baselineTree, migrateSha, deleteSha };
}

function tryResolveTree(repoDir, sha) {
  if (!repoDir || typeof sha !== "string" || !/^[0-9a-f]{7,64}$/i.test(sha)) return null;
  try {
    return git(repoDir, ["rev-parse", "--verify", `${sha}^{tree}`]);
  } catch {
    return null;
  }
}

function tryResolveMergeBase(repoDir, baseBranch, headSha) {
  if (!repoDir || !baseBranch || typeof headSha !== "string" || !/^[0-9a-f]{7,64}$/i.test(headSha)) {
    return null;
  }
  try {
    return git(repoDir, ["merge-base", baseBranch, headSha]);
  } catch {
    return null;
  }
}

export function makeLedger({
  repoDir = null,
  baselineSha,
  baselineTree,
  migrateSha,
  deleteSha,
  releaseStatus = "pre-release",
  stage = "in_place_prerelease",
  includeDefaultPass3 = true,
  overrides = {},
  batchOverrides = {},
}) {
  const effectiveBaseBranch = overrides.base_branch ?? "main";
  const targetSha = batchOverrides.loop_receipts?.candidate_sha ?? deleteSha;
  let defaultPass3 = undefined;
  if (
    includeDefaultPass3 &&
    repoDir &&
    !("pass3_receipt" in batchOverrides) &&
    batchOverrides.mode !== "diagnostic_noop"
  ) {
    const headTree = tryResolveTree(repoDir, targetSha);
    if (headTree) {
      const mbSha = tryResolveMergeBase(repoDir, effectiveBaseBranch, targetSha) ?? baselineSha;
      defaultPass3 = {
        schema_version: "1.0",
        artifact_type: "pass3-gate-receipt",
        status: "PASS",
        exit_code: 0,
        mode: "untangle",
        head_sha: targetSha,
        head_tree_oid: headTree,
        reviewed_sha: targetSha,
        ...(mbSha && /^[0-9a-f]{7,64}$/i.test(mbSha) ? { base_sha: mbSha, merge_base_sha: mbSha } : {}),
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
      };
    }
  }
  const baseBatch = {
    batch_id: "BATCH-01",
    task_id: "UT-01",
    worktree_branch: "refactor/ut-01-pricing",
    created_at_utc: "2026-12-07T16:00:00Z",
    expand_contract_stage: stage,
    ...(defaultPass3 ? { pass3_receipt: defaultPass3 } : {}),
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
