#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

const HELP_TEXT = `Usage: untangle-transition-gate.mjs [options]

Mechanically enforce the Untangle v2 state machine on an untangle-ledger.json
batch: git SHA/ancestry parity, fixed Migrate -> Verify #1 -> Delete -> Verify #2
-> SHA-locked review order, pre-release vs released Expand-Contract rules,
Chesterton's Fence 2-tier deletion proofs, Stage-1 Migration Completeness
legacy-symbol scan, and trunk-based PR batch anti-rot caps.

Options:
  --ledger <path>                  Required path to untangle-ledger.json
  --batch <BATCH-ID>               Required batch_id in pr_batches[]
  --repo <dir>                     Git repository root (default: cwd)
  --check-legacy-pattern <pat>     Retired symbol substring or /regex/flags (repeatable)
  --quarantine-allowlist <json>    JSON array of quarantined repo-relative paths
                                   (or { "paths": [...] }) excluded from legacy scan
  --now-utc <iso>                  Override current UTC ISO-8601 clock for age check
  --format <json|text>             Output format on stdout (default: json)
  -h, --help                       Show this help message and exit 0

Exit codes:
  0   PASS
  1   Unexpected runtime or git error
  2   Invalid CLI arguments, regex, allowlist, or ledger schema / missing batch
  3   Git SHA, tree, or ancestry mismatch (e.g. inverted Migrate/Delete order)
  13  Loop order, verification floor, Expand-Contract, or Chesterton Fence violation
  14  Stage-1 Migration Completeness failure (residual legacy symbol/pattern found)
  15  PR batch anti-rot cap exceeded (diff LOC, branch age, or open PRs)
`;

const GIT_ENV_LEAKS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"];
const VALID_RELEASE_STATUSES = new Set(["pre-release", "released"]);
const VALID_STAGES = new Set([
  "in_place_prerelease",
  "expand",
  "backfill",
  "switch",
  "contract",
]);
const VALID_TIER_RE = /^(?:tier1_private|tier2_[a-z0-9_]+)$/;

const RELEASED_CONTRACT_MATCHERS = [
  { kind: "ddl", re: /\.sql$/i },
  { kind: "ddl", re: /(?:^|\/)(?:migrations|drizzle|prisma\/migrations)\//i },
  { kind: "public_api_contract", re: /(?:^|\/)openapi[^/]*\.(?:ya?ml|json)$/i },
  { kind: "public_api_contract", re: /\.(?:proto|graphql|gql)$/i },
  { kind: "public_api_contract", re: /(?:^|\/)contracts\//i },
  { kind: "public_api_contract", re: /(?:^|\/)schemas?\/public\//i },
  { kind: "exported_sdk_entrypoint", re: /(?:^|\/)sdk\//i },
  { kind: "exported_sdk_entrypoint", re: /(?:^|\/)packages\/[^/]+\/src\/index\.(?:[mc]?[jt]s|d\.ts)$/i },
  { kind: "exported_sdk_entrypoint", re: /(?:^|\/)(?:public[-_]?api|exports)\.(?:[mc]?[jt]s|d\.ts)$/i },
  { kind: "exported_sdk_entrypoint", re: /(?:^|\/)index\.d\.ts$/i },
];

function normalizePosixPath(relPath) {
  return relPath.replace(/\\/g, "/").replace(/^\.\//, "");
}

function classifyReleasedContractPath(relPath) {
  const norm = normalizePosixPath(relPath);
  for (const matcher of RELEASED_CONTRACT_MATCHERS) {
    if (matcher.re.test(norm)) {
      return matcher.kind;
    }
  }
  return null;
}

class GateError extends Error {
  constructor(exitCode, message) {
    super(message);
    this.exitCode = exitCode;
  }
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isFiniteNonNegative(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function cleanEnv() {
  const env = { ...process.env };
  for (const key of GIT_ENV_LEAKS) {
    delete env[key];
  }
  return env;
}

function runGit(repoDir, args, { allowFail = false } = {}) {
  const fullArgs = ["-c", "core.quotepath=false", ...args];
  try {
    return {
      ok: true,
      stdout: execFileSync("git", fullArgs, {
        cwd: repoDir,
        env: cleanEnv(),
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      }),
      stderr: "",
    };
  } catch (err) {
    if (allowFail) {
      return {
        ok: false,
        stdout: String(err.stdout ?? ""),
        stderr: String(err.stderr ?? err.message ?? ""),
      };
    }
    throw new GateError(1, `git ${args.join(" ")} failed: ${String(err.stderr ?? err.message ?? err).trim()}`);
  }
}

function parseCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        ledger: { type: "string" },
        batch: { type: "string" },
        repo: { type: "string" },
        "check-legacy-pattern": { type: "string", multiple: true },
        "quarantine-allowlist": { type: "string" },
        "now-utc": { type: "string" },
        format: { type: "string", default: "json" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    throw new GateError(2, `Invalid CLI arguments: ${err.message}`);
  }

  const { values } = parsed;
  if (values.help) {
    return { help: true };
  }

  const format = values.format ?? "json";
  if (format !== "json" && format !== "text") {
    throw new GateError(2, `Invalid --format "${format}" (expected "json" or "text")`);
  }

  if (!isNonEmptyString(values.ledger)) {
    throw new GateError(2, "Missing required --ledger <path>");
  }
  if (!isNonEmptyString(values.batch)) {
    throw new GateError(2, "Missing required --batch <BATCH-ID>");
  }

  const nowIso = values["now-utc"] ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) {
    throw new GateError(2, `Invalid --now-utc ISO timestamp: "${nowIso}"`);
  }

  const repoDir = resolve(values.repo ?? process.cwd());
  if (!existsSync(repoDir) || !statSync(repoDir).isDirectory()) {
    throw new GateError(2, `Repository directory does not exist: ${repoDir}`);
  }
  const gitCheck = runGit(repoDir, ["rev-parse", "--is-inside-work-tree"], { allowFail: true });
  if (!gitCheck.ok || gitCheck.stdout.trim() !== "true") {
    throw new GateError(2, `Not a git worktree: ${repoDir}`);
  }

  const patterns = (values["check-legacy-pattern"] ?? []).map((raw) => compilePattern(raw));

  return {
    help: false,
    ledgerPath: resolve(values.ledger),
    batchId: values.batch.trim(),
    repoDir,
    patterns,
    quarantineAllowlistPath: values["quarantine-allowlist"]
      ? resolve(values["quarantine-allowlist"])
      : null,
    nowIso,
    nowMs,
    format,
  };
}

function compilePattern(raw) {
  if (!isNonEmptyString(raw)) {
    throw new GateError(2, "--check-legacy-pattern must be a non-empty string");
  }
  if (raw.startsWith("/") && raw.length >= 2) {
    const lastSlash = raw.lastIndexOf("/");
    if (lastSlash > 0) {
      const body = raw.slice(1, lastSlash);
      const flags = raw.slice(lastSlash + 1);
      if (body.length === 0) {
        throw new GateError(2, `Empty regex in --check-legacy-pattern: "${raw}"`);
      }
      const safeFlags = flags.replace(/[gy]/g, "");
      try {
        const regex = new RegExp(body, safeFlags);
        return { raw, kind: "regex", regex };
      } catch (err) {
        throw new GateError(2, `Invalid regex in --check-legacy-pattern "${raw}": ${err.message}`);
      }
    }
  }
  return { raw, kind: "literal", literal: raw };
}

function readJsonFile(filePath, label) {
  let raw;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (err) {
    throw new GateError(2, `Unable to read ${label} (${filePath}): ${err.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new GateError(2, `Malformed JSON in ${label} (${filePath}): ${err.message}`);
  }
}

function validateLedgerAndPickBatch(ledger, batchId) {
  if (!isPlainObject(ledger)) {
    throw new GateError(2, "untangle-ledger root must be a JSON object");
  }
  if (ledger.schema_version !== "1.0") {
    throw new GateError(
      2,
      `untangle-ledger schema_version must be "1.0" (got ${JSON.stringify(ledger.schema_version)})`,
    );
  }
  if (ledger.artifact_type !== "untangle-ledger") {
    throw new GateError(
      2,
      `untangle-ledger artifact_type must be "untangle-ledger" (got ${JSON.stringify(ledger.artifact_type)})`,
    );
  }
  if (!VALID_RELEASE_STATUSES.has(ledger.release_status)) {
    throw new GateError(
      2,
      `release_status must be "pre-release" or "released" (got ${JSON.stringify(ledger.release_status)})`,
    );
  }

  let maxAllowedCoverageDropPp = 2.5;
  if (ledger.max_allowed_coverage_drop_pp !== undefined) {
    if (!isFiniteNonNegative(ledger.max_allowed_coverage_drop_pp)) {
      throw new GateError(2, "max_allowed_coverage_drop_pp must be a finite non-negative number");
    }
    maxAllowedCoverageDropPp = ledger.max_allowed_coverage_drop_pp;
  }

  if (!isPlainObject(ledger.stop_budget)) {
    throw new GateError(2, "stop_budget must be a JSON object");
  }
  const budget = ledger.stop_budget;
  for (const field of ["max_diff_loc_per_pr", "max_branch_age_hours", "max_open_prs", "current_open_prs"]) {
    if (!isFiniteNonNegative(budget[field])) {
      throw new GateError(2, `stop_budget.${field} must be a finite non-negative number`);
    }
  }

  if (ledger.locked_baseline_test_paths !== undefined) {
    if (
      !Array.isArray(ledger.locked_baseline_test_paths) ||
      !ledger.locked_baseline_test_paths.every((p) => isNonEmptyString(p))
    ) {
      throw new GateError(2, "locked_baseline_test_paths must be an array of non-empty strings");
    }
  }

  if (!Array.isArray(ledger.pr_batches)) {
    throw new GateError(2, "pr_batches must be an array");
  }

  const matches = ledger.pr_batches.filter(
    (item) => isPlainObject(item) && item.batch_id === batchId,
  );
  if (matches.length === 0) {
    throw new GateError(2, `Batch "${batchId}" not found in pr_batches[]`);
  }
  if (matches.length > 1) {
    throw new GateError(2, `Duplicate batch_id "${batchId}" found in pr_batches[]`);
  }

  const batch = matches[0];
  if (!isNonEmptyString(batch.created_at_utc) || !Number.isFinite(Date.parse(batch.created_at_utc))) {
    throw new GateError(2, `Batch "${batchId}" has invalid created_at_utc ISO timestamp`);
  }
  if (!VALID_STAGES.has(batch.expand_contract_stage)) {
    throw new GateError(
      2,
      `Batch "${batchId}" has invalid expand_contract_stage ${JSON.stringify(batch.expand_contract_stage)}`,
    );
  }
  if (!Array.isArray(batch.chesterton_deletions)) {
    throw new GateError(2, `Batch "${batchId}" chesterton_deletions must be an array`);
  }
  for (let i = 0; i < batch.chesterton_deletions.length; i += 1) {
    const entry = batch.chesterton_deletions[i];
    if (!isPlainObject(entry)) {
      throw new GateError(2, `chesterton_deletions[${i}] must be an object`);
    }
    if (!isNonEmptyString(entry.symbol) || !isNonEmptyString(entry.path)) {
      throw new GateError(2, `chesterton_deletions[${i}] requires non-empty symbol and path`);
    }
    if (typeof entry.tier !== "string" || !VALID_TIER_RE.test(entry.tier)) {
      throw new GateError(
        2,
        `chesterton_deletions[${i}].tier invalid (${JSON.stringify(entry.tier)})`,
      );
    }
  }
  if (!isPlainObject(batch.loop_receipts)) {
    throw new GateError(2, `Batch "${batchId}" loop_receipts must be an object`);
  }

  return { batch, maxAllowedCoverageDropPp };
}

function resolveCommitOid(repoDir, ref) {
  if (!isNonEmptyString(ref)) return null;
  const res = runGit(repoDir, ["rev-parse", "--verify", `${ref}^{commit}`], { allowFail: true });
  return res.ok ? res.stdout.trim() : null;
}

function isAncestor(repoDir, olderSha, newerSha) {
  const res = runGit(repoDir, ["merge-base", "--is-ancestor", olderSha, newerSha], { allowFail: true });
  return res.ok;
}

function checkGitAncestryAndParity(repoDir, ledger, batch) {
  const violations = [];
  const receipts = batch.loop_receipts;

  const rawMigrate = receipts.step1_migrate_sha;
  const rawDelete = receipts.step3_delete_sha;
  const reviewObj = isPlainObject(receipts.step5_sha_locked_review)
    ? receipts.step5_sha_locked_review
    : null;
  const rawReviewed = reviewObj ? reviewObj.reviewed_sha : null;

  const migrateOid = resolveCommitOid(repoDir, rawMigrate);
  if (!migrateOid) {
    violations.push({
      code: 3,
      check: "git_commit_step1_migrate",
      message: `step1_migrate_sha (${JSON.stringify(rawMigrate)}) is missing or not a valid git commit`,
    });
  }

  const deleteOid = resolveCommitOid(repoDir, rawDelete);
  if (!deleteOid) {
    violations.push({
      code: 3,
      check: "git_commit_step3_delete",
      message: `step3_delete_sha (${JSON.stringify(rawDelete)}) is missing or not a valid git commit`,
    });
  }

  if (migrateOid && deleteOid && !isAncestor(repoDir, migrateOid, deleteOid)) {
    violations.push({
      code: 3,
      check: "git_ancestry_migrate_to_delete",
      message: `Inverted loop order: step1_migrate_sha (${migrateOid.slice(0, 12)}) is not an ancestor of step3_delete_sha (${deleteOid.slice(0, 12)})`,
    });
  }

  const reviewedOid = resolveCommitOid(repoDir, rawReviewed);
  if (!isNonEmptyString(rawReviewed) || !reviewedOid || rawReviewed !== rawDelete || reviewedOid !== deleteOid) {
    violations.push({
      code: 3,
      check: "sha_locked_review_parity",
      message: `step5_sha_locked_review.reviewed_sha (${JSON.stringify(rawReviewed)}) must exactly match step3_delete_sha (${JSON.stringify(rawDelete)})`,
    });
  }

  let baseOid = null;
  if (ledger.characterization_baseline_sha !== undefined && ledger.characterization_baseline_sha !== null) {
    const baselineOid = resolveCommitOid(repoDir, ledger.characterization_baseline_sha);
    if (!baselineOid) {
      violations.push({
        code: 3,
        check: "git_commit_characterization_baseline",
        message: `characterization_baseline_sha (${JSON.stringify(ledger.characterization_baseline_sha)}) is not a valid git commit`,
      });
    } else {
      baseOid = baselineOid;
      if (migrateOid && !isAncestor(repoDir, baselineOid, migrateOid)) {
        violations.push({
          code: 3,
          check: "git_ancestry_baseline_to_migrate",
          message: `characterization_baseline_sha (${baselineOid.slice(0, 12)}) is not an ancestor of step1_migrate_sha (${migrateOid.slice(0, 12)})`,
        });
      }
      if (
        ledger.characterization_baseline_tree !== undefined &&
        ledger.characterization_baseline_tree !== null
      ) {
        const treeRes = runGit(repoDir, ["rev-parse", `${baselineOid}^{tree}`], { allowFail: true });
        const actualTree = treeRes.ok ? treeRes.stdout.trim() : null;
        if (actualTree !== ledger.characterization_baseline_tree) {
          violations.push({
            code: 3,
            check: "baseline_tree_parity",
            message: `characterization_baseline_tree (${JSON.stringify(ledger.characterization_baseline_tree)}) does not match baseline commit tree (${JSON.stringify(actualTree)})`,
          });
        }
      }
    }
  } else if (isNonEmptyString(ledger.base_branch)) {
    const branchOid = resolveCommitOid(repoDir, ledger.base_branch);
    if (!branchOid) {
      violations.push({
        code: 3,
        check: "git_base_branch",
        message: `base_branch (${JSON.stringify(ledger.base_branch)}) could not be resolved to a commit`,
      });
    } else if (deleteOid) {
      const mb = runGit(repoDir, ["merge-base", branchOid, deleteOid], { allowFail: true });
      if (!mb.ok || !mb.stdout.trim()) {
        violations.push({
          code: 3,
          check: "git_base_branch",
          message: `Could not compute merge-base between base_branch "${ledger.base_branch}" and step3_delete_sha`,
        });
      } else {
        baseOid = mb.stdout.trim();
      }
    }
  } else {
    throw new GateError(
      2,
      "Ledger must specify either characterization_baseline_sha or base_branch",
    );
  }

  return {
    violations,
    shas: {
      base_sha: baseOid,
      step1_migrate_sha: migrateOid,
      step3_delete_sha: deleteOid,
      reviewed_sha: reviewedOid,
    },
  };
}

function getChangedFiles(repoDir, baseSha, headSha) {
  const res = runGit(repoDir, ["diff", "--name-only", "--no-renames", "-z", `${baseSha}..${headSha}`]);
  return res.stdout
    .split("\0")
    .filter((p) => p.length > 0)
    .map((p) => normalizePosixPath(p));
}

function validateVerifyReceipt(receipt, stepName, maxAllowedCoverageDropPp, violations) {
  if (!isPlainObject(receipt)) {
    violations.push({
      code: 13,
      check: stepName,
      message: `Missing required ${stepName} verification receipt`,
    });
    return;
  }
  if (receipt.exit_code !== 0) {
    violations.push({
      code: 13,
      check: stepName,
      message: `${stepName}.exit_code must be 0 (got ${JSON.stringify(receipt.exit_code)})`,
    });
  }
  if (!Number.isInteger(receipt.executed_tests) || receipt.executed_tests < 1) {
    violations.push({
      code: 13,
      check: stepName,
      message: `${stepName}.executed_tests must be an integer >= 1 (got ${JSON.stringify(receipt.executed_tests)})`,
    });
  }
  if (receipt.baseline_tests_untouched !== true) {
    violations.push({
      code: 13,
      check: stepName,
      message: `${stepName}.baseline_tests_untouched must be true (got ${JSON.stringify(receipt.baseline_tests_untouched)})`,
    });
  }
  if (
    typeof receipt.coverage_delta_pp !== "number" ||
    !Number.isFinite(receipt.coverage_delta_pp) ||
    receipt.coverage_delta_pp < -maxAllowedCoverageDropPp
  ) {
    violations.push({
      code: 13,
      check: stepName,
      message: `${stepName}.coverage_delta_pp (${JSON.stringify(receipt.coverage_delta_pp)}) drops below -${maxAllowedCoverageDropPp} pp floor`,
    });
  }
}

function checkLoopExpandContractAndChesterton(repoDir, ledger, batch, shas, maxAllowedCoverageDropPp) {
  const violations = [];
  const receipts = batch.loop_receipts;

  validateVerifyReceipt(
    receipts.step2_verify_after_migrate,
    "step2_verify_after_migrate",
    maxAllowedCoverageDropPp,
    violations,
  );
  validateVerifyReceipt(
    receipts.step4_verify_after_delete,
    "step4_verify_after_delete",
    maxAllowedCoverageDropPp,
    violations,
  );

  if (batch.chesterton_deletions.length > 0 && shas.step1_migrate_sha === shas.step3_delete_sha) {
    violations.push({
      code: 13,
      check: "separate_migrate_and_delete_commits",
      message:
        "Batch contains chesterton_deletions[] but step1_migrate_sha equals step3_delete_sha; delete must occur in a separate commit after Verify #1",
    });
  }

  const review = receipts.step5_sha_locked_review;
  if (!isPlainObject(review)) {
    violations.push({
      code: 13,
      check: "step5_sha_locked_review",
      message: "Missing required step5_sha_locked_review receipt",
    });
  } else {
    for (const flag of [
      "migration_completeness_passed",
      "deletion_preservation_passed",
      "non_functional_gates_passed",
    ]) {
      if (review[flag] !== true) {
        violations.push({
          code: 13,
          check: "step5_sha_locked_review",
          message: `step5_sha_locked_review.${flag} must be true (got ${JSON.stringify(review[flag])})`,
        });
      }
    }
  }

  const changedFiles = getChangedFiles(repoDir, shas.base_sha, shas.step3_delete_sha);
  const changedFileSet = new Set(changedFiles);

  // Independently verify locked_baseline_test_paths were not modified in git diff
  const lockedPaths = (ledger.locked_baseline_test_paths ?? []).map(normalizePosixPath);
  for (const locked of lockedPaths) {
    if (changedFileSet.has(locked)) {
      violations.push({
        code: 13,
        check: "locked_baseline_tests_immutable",
        message: `Locked characterization baseline test "${locked}" was modified in ${shas.base_sha.slice(0, 12)}..${shas.step3_delete_sha.slice(0, 12)}`,
      });
    }
  }

  // Release-status vs Expand-Contract guard
  if (ledger.release_status === "released" && batch.expand_contract_stage === "in_place_prerelease") {
    for (const relPath of changedFiles) {
      const kind = classifyReleasedContractPath(relPath);
      if (kind !== null) {
        violations.push({
          code: 13,
          check: "released_expand_contract_required",
          message: `release_status is "released" and diff touches ${kind} "${relPath}"; expand_contract_stage "in_place_prerelease" is forbidden (use expand/backfill/switch/contract)`,
        });
      }
    }
  }

  // Chesterton's Fence 2-tier deletion audit
  for (const del of batch.chesterton_deletions) {
    if (!del.tier.startsWith("tier2_")) continue;
    if (del.git_blame_checked !== true) {
      violations.push({
        code: 13,
        check: "chesterton_tier2_proof",
        message: `Tier-2 deletion "${del.symbol}" (${del.path}) lacks git_blame_checked === true`,
      });
      continue;
    }
    const isQuarantined = del.tier === "tier2_quarantined";
    const isTelemetryProven =
      del.tier === "tier2_telemetry_proven" && isNonEmptyString(del.telemetry_proof_ref);
    if (!isQuarantined && !isTelemetryProven) {
      violations.push({
        code: 13,
        check: "chesterton_tier2_proof",
        message: `Tier-2 deletion "${del.symbol}" (${del.path}, tier=${del.tier}) requires tier2_quarantined or tier2_telemetry_proven with non-empty telemetry_proof_ref`,
      });
    }
  }

  return { violations, changedFiles };
}

const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;
const MAX_REPORTED_LEGACY_MATCHES = 200;

function loadQuarantineAllowlist(allowlistPath) {
  if (!allowlistPath) {
    return { exact: new Set(), prefixes: [] };
  }
  const raw = readJsonFile(allowlistPath, "quarantine-allowlist");
  let entries;
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (isPlainObject(raw) && Array.isArray(raw.paths)) {
    entries = raw.paths;
  } else if (isPlainObject(raw) && Array.isArray(raw.entries)) {
    entries = raw.entries.map((e) => (isPlainObject(e) ? e.path : e));
  } else {
    throw new GateError(
      2,
      'quarantine-allowlist must be a JSON array of paths or an object with a "paths" array',
    );
  }

  const exact = new Set();
  const prefixes = [];
  for (let i = 0; i < entries.length; i += 1) {
    const item = entries[i];
    if (!isNonEmptyString(item)) {
      throw new GateError(2, `quarantine-allowlist entry [${i}] must be a non-empty string`);
    }
    const norm = normalizePosixPath(item.trim());
    if (norm.endsWith("/")) {
      prefixes.push(norm);
    } else {
      exact.add(norm);
    }
  }
  return { exact, prefixes };
}

function isQuarantinedPath(relPath, allowlist) {
  if (allowlist.exact.has(relPath)) return true;
  for (const prefix of allowlist.prefixes) {
    if (relPath.startsWith(prefix)) return true;
  }
  return false;
}

function scanLegacyPatterns(repoDir, patterns, allowlist, skipAbsPaths) {
  if (patterns.length === 0) {
    return {
      violations: [],
      summary: {
        executed: false,
        patterns: [],
        files_scanned: 0,
        files_skipped_quarantine: 0,
        files_skipped_binary_or_oversized: 0,
        total_matches: 0,
        matches: [],
      },
    };
  }

  const lsRes = runGit(repoDir, ["ls-files", "-z"]);
  const tracked = lsRes.stdout
    .split("\0")
    .filter((p) => p.length > 0)
    .map((p) => normalizePosixPath(p));

  let filesScanned = 0;
  let filesSkippedQuarantine = 0;
  let filesSkippedBinaryOrOversized = 0;
  let totalMatches = 0;
  const matches = [];

  for (const relPath of tracked) {
    const absPath = resolve(repoDir, relPath);
    if (skipAbsPaths.has(absPath)) continue;
    if (isQuarantinedPath(relPath, allowlist)) {
      filesSkippedQuarantine += 1;
      continue;
    }
    if (!existsSync(absPath)) continue;

    let st;
    try {
      st = lstatSync(absPath);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size > MAX_SCAN_FILE_BYTES) {
      filesSkippedBinaryOrOversized += 1;
      continue;
    }

    const buf = readFileSync(absPath);
    const probeLen = Math.min(buf.length, 8192);
    if (buf.subarray(0, probeLen).includes(0x00)) {
      filesSkippedBinaryOrOversized += 1;
      continue;
    }

    filesScanned += 1;
    const text = buf.toString("utf8");
    const lines = text.replace(/\r\n/g, "\n").split("\n");

    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i];
      for (const pat of patterns) {
        const hit =
          pat.kind === "regex" ? pat.regex.test(lineText) : lineText.includes(pat.literal);
        if (hit) {
          totalMatches += 1;
          if (matches.length < MAX_REPORTED_LEGACY_MATCHES) {
            matches.push({
              pattern: pat.raw,
              path: relPath,
              line: i + 1,
              excerpt: lineText.trim().slice(0, 160),
            });
          }
        }
      }
    }
  }

  const violations = [];
  if (totalMatches > 0) {
    violations.push({
      code: 14,
      check: "stage1_migration_completeness",
      message: `Found ${totalMatches} residual legacy pattern match(es) across tracked non-quarantined files`,
    });
  }

  return {
    violations,
    summary: {
      executed: true,
      patterns: patterns.map((p) => p.raw),
      files_scanned: filesScanned,
      files_skipped_quarantine: filesSkippedQuarantine,
      files_skipped_binary_or_oversized: filesSkippedBinaryOrOversized,
      total_matches: totalMatches,
      matches,
    },
  };
}

function computeDiffLoc(repoDir, baseSha, headSha) {
  const res = runGit(repoDir, ["diff", "--numstat", "-z", `${baseSha}..${headSha}`]);
  const tokens = res.stdout.split("\0");
  let addedTotal = 0;
  let deletedTotal = 0;
  let filesChanged = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry) continue;
    const parts = entry.split("\t");
    if (parts.length < 3) continue;
    const added = parts[0] === "-" ? 0 : Number.parseInt(parts[0], 10) || 0;
    const deleted = parts[1] === "-" ? 0 : Number.parseInt(parts[1], 10) || 0;
    const pathPart = parts.slice(2).join("\t");
    if (pathPart === "") {
      // Rename/copy entry under -z: "<added>\t<deleted>\t\0<old>\0<new>\0"
      i += 2;
    }
    addedTotal += added;
    deletedTotal += deleted;
    filesChanged += 1;
  }

  return {
    diff_loc: addedTotal + deletedTotal,
    added_loc: addedTotal,
    deleted_loc: deletedTotal,
    files_changed: filesChanged,
  };
}

function checkPrBatchCaps(repoDir, ledger, batch, shas, nowMs) {
  const violations = [];
  const budget = ledger.stop_budget;
  const diffStats = computeDiffLoc(repoDir, shas.base_sha, shas.step3_delete_sha);

  const createdMs = Date.parse(batch.created_at_utc);
  const rawAgeHours = (nowMs - createdMs) / 3_600_000;
  const branchAgeHours = Number(Math.max(0, rawAgeHours).toFixed(4));

  if (diffStats.diff_loc > budget.max_diff_loc_per_pr) {
    violations.push({
      code: 15,
      check: "pr_batch_diff_loc_cap",
      message: `Batch diff LOC (${diffStats.diff_loc}) exceeds stop_budget.max_diff_loc_per_pr (${budget.max_diff_loc_per_pr})`,
    });
  }

  if (branchAgeHours > budget.max_branch_age_hours) {
    violations.push({
      code: 15,
      check: "pr_batch_age_cap",
      message: `Branch age (${branchAgeHours}h) exceeds stop_budget.max_branch_age_hours (${budget.max_branch_age_hours}h)`,
    });
  }

  if (budget.current_open_prs > budget.max_open_prs) {
    violations.push({
      code: 15,
      check: "pr_batch_open_prs_cap",
      message: `Open PR count (${budget.current_open_prs}) exceeds stop_budget.max_open_prs (${budget.max_open_prs})`,
    });
  }

  return {
    violations,
    summary: {
      diff_loc: diffStats.diff_loc,
      added_loc: diffStats.added_loc,
      deleted_loc: diffStats.deleted_loc,
      files_changed: diffStats.files_changed,
      max_diff_loc_per_pr: budget.max_diff_loc_per_pr,
      branch_age_hours: branchAgeHours,
      max_branch_age_hours: budget.max_branch_age_hours,
      current_open_prs: budget.current_open_prs,
      max_open_prs: budget.max_open_prs,
    },
  };
}

function formatTextReport(report) {
  const lines = [
    `untangle-transition-gate: ${report.ok ? "PASS" : "FAIL"} (exit ${report.exit_code})`,
    `batch: ${report.batch_id} | release_status: ${report.release_status} | stage: ${report.expand_contract_stage}`,
  ];
  if (report.pr_batch_caps) {
    const c = report.pr_batch_caps;
    lines.push(
      `caps: diff_loc=${c.diff_loc}/${c.max_diff_loc_per_pr} | age=${c.branch_age_hours}h/${c.max_branch_age_hours}h | open_prs=${c.current_open_prs}/${c.max_open_prs}`,
    );
  }
  if (report.legacy_scan && report.legacy_scan.executed) {
    lines.push(
      `legacy_scan: ${report.legacy_scan.total_matches} match(es) across ${report.legacy_scan.files_scanned} file(s)`,
    );
  }
  if (report.violations.length > 0) {
    lines.push("violations:");
    for (const v of report.violations) {
      lines.push(`  - [${v.code}] (${v.check}) ${v.message}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function emitReport(report, format) {
  if (format === "text") {
    process.stdout.write(formatTextReport(report));
  } else {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }
}

function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }

  const ledger = readJsonFile(opts.ledgerPath, "untangle-ledger");
  const allowlist = loadQuarantineAllowlist(opts.quarantineAllowlistPath);
  const { batch, maxAllowedCoverageDropPp } = validateLedgerAndPickBatch(ledger, opts.batchId);

  const ancestry = checkGitAncestryAndParity(opts.repoDir, ledger, batch);
  if (ancestry.violations.length > 0) {
    const report = {
      ok: false,
      exit_code: 3,
      batch_id: batch.batch_id,
      release_status: ledger.release_status,
      expand_contract_stage: batch.expand_contract_stage,
      shas: ancestry.shas,
      violations: ancestry.violations,
    };
    emitReport(report, opts.format);
    process.exit(3);
  }

  const loopCheck = checkLoopExpandContractAndChesterton(
    opts.repoDir,
    ledger,
    batch,
    ancestry.shas,
    maxAllowedCoverageDropPp,
  );
  const skipAbsPaths = new Set([opts.ledgerPath]);
  if (opts.quarantineAllowlistPath) {
    skipAbsPaths.add(opts.quarantineAllowlistPath);
  }
  const legacyScan = scanLegacyPatterns(opts.repoDir, opts.patterns, allowlist, skipAbsPaths);
  const prCaps = checkPrBatchCaps(opts.repoDir, ledger, batch, ancestry.shas, opts.nowMs);

  const violations = [
    ...loopCheck.violations,
    ...legacyScan.violations,
    ...prCaps.violations,
  ];
  const exitCode = violations.length > 0 ? violations[0].code : 0;

  const report = {
    ok: exitCode === 0,
    exit_code: exitCode,
    batch_id: batch.batch_id,
    release_status: ledger.release_status,
    expand_contract_stage: batch.expand_contract_stage,
    shas: ancestry.shas,
    legacy_scan: legacyScan.summary,
    pr_batch_caps: prCaps.summary,
    violations,
  };
  emitReport(report, opts.format);
  process.exit(exitCode);
}

try {
  main();
} catch (err) {
  if (err instanceof GateError) {
    process.stderr.write(`ERROR: ${err.message}\n`);
    process.exit(err.exitCode);
  }
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`ERROR: Unexpected runtime failure: ${msg}\n`);
  process.exit(1);
}
