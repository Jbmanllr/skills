import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  GATE_SCRIPT,
  PASS0_SCRIPT,
  PASS3_SCRIPT,
  REPO_ROOT,
  cleanGitEnv,
  git,
  initUntangleRepo,
  makeLedger,
  runGate,
  withTempDir,
  writeTree,
} from "./_untangle-test-helpers.mjs";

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
    const shas = initUntangleRepo(repoDir, { releaseStatus: "released" });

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

    // 3. Complete grounded released contract_proof passes with exit 0
    const deployProofPath = join(dir, "2026-12-07-switch-and-drain.json");
    writeFileSync(
      deployProofPath,
      JSON.stringify({
        transition_id: "TR-FEE-01",
        expand_sha: shas.baselineSha,
        target_environment: "production",
        switch_verified: true,
        switch_verified_at_utc: "2026-12-07T16:30:00Z",
        switch_observation: "100% live readers verified on new path",
        drain_completed: true,
        drain_completed_at_utc: "2026-12-07T17:15:00Z",
        drain_observation: "0 old writers remaining; reconciliation matched 100%",
      }),
      "utf8",
    );
    const provedContract = makeLedger({
      ...shas,
      releaseStatus: "released",
      stage: "contract",
      batchOverrides: {
        transition_id: "TR-FEE-01",
        contract_proof: {
          transition_id: "TR-FEE-01",
          expand_batch_id: "BATCH-00",
          switch_verified: true,
          drain_completed: true,
          deployment_proof_ref: deployProofPath,
        },
      },
    });
    provedContract.pr_batches.unshift({
      batch_id: "BATCH-00",
      transition_id: "TR-FEE-01",
      created_at_utc: "2026-12-06T12:00:00Z",
      expand_contract_stage: "expand",
      pr_status: "MERGED",
      chesterton_deletions: [],
      loop_receipts: {
        step1_migrate_sha: shas.baselineSha,
        step3_delete_sha: shas.baselineSha,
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
    const preRepoDir = join(dir, "repo-pre");
    const preShas = initUntangleRepo(preRepoDir, { releaseStatus: "pre-release" });
    const preExpand = makeLedger({
      ...preShas,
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
      preRepoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rPreExpand.status, 13, `pre-release expand without promise expected 13, got ${rPreExpand.status}: ${rPreExpand.stdout}`);
    assert.ok(JSON.parse(rPreExpand.stdout).violations.some((v) => v.check === "prerelease_in_place_required"));

    // 5. pre-release with expand stage AND explicit_contract_promise: true passes with exit 0
    const prePromised = makeLedger({
      ...preShas,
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
      preRepoDir,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rPrePromised.status, 0, `pre-release expand with explicit promise expected 0, got ${rPrePromised.status}: ${rPrePromised.stdout} ${rPrePromised.stderr}`);
  });
});

test("untangle-transition-gate (BR-07): avoids DDL false positives on private SELECT SQL and excludes historical docs/changelogs from legacy scan by default", () => {
  withTempDir("untangle-br07-fp-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir, { releaseStatus: "released" });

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
    writeFileSync(pDocs, JSON.stringify(makeLedger({ ...shas, deleteSha: docsSha, releaseStatus: "released" })), "utf8");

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
    writeFileSync(pReadme, JSON.stringify(makeLedger({ ...shas, deleteSha: readmeSha, releaseStatus: "released" })), "utf8");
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
          refuter_context_isolated: true,
          clean_receipt_spot_audits: cleanReceipts.map((r) => ({
            receipt_id: r.receipt_id,
            spot_audit_status: "VALID",
          })),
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
        "--base",
        shas.baselineSha,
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
    assert.equal(p3Out.refuter_context_isolated, true);

    const pass3ReceiptPath = join(runDir, "pass3-gate-receipt.json");

    // 3a. Default NOT_RECORDED PASSES (exit 0) when step5_sha_locked_review.non_functional_gates_passed === true
    const passLedgerPath = join(dir, "ledger-pass.json");
    writeFileSync(passLedgerPath, JSON.stringify(makeLedger({ ...shas, includeDefaultPass3: false })), "utf8");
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
    const falseStep5Ledger = makeLedger({ ...shas, includeDefaultPass3: false });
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

    const omittedStep5FlagLedger = makeLedger({ ...shas, includeDefaultPass3: false });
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

    const omittedReviewObjLedger = makeLedger({ ...shas, includeDefaultPass3: false });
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
        "--base",
        shas.baselineSha,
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
    if (p3FailOut.refuter_context_isolated === undefined) {
      const hydrated = JSON.parse(readFileSync(pass3ReceiptPath, "utf8"));
      hydrated.refuter_context_isolated = true;
      writeFileSync(pass3ReceiptPath, `${JSON.stringify(hydrated, null, 2)}\n`, "utf8");
    }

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
      repoDir,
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

// ---------------------------------------------------------------------------
// Slice 8: Wave 2 blind-review remediation regressions (UE-01 through UE-15)
// ---------------------------------------------------------------------------

test("untangle-transition-gate (UE-01): diagnostic_noop fails closed on commits ahead of base, dirty tree outside .scratch, or missing base/start", () => {
  withTempDir("untangle-ue01-noop-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);
    // initUntangleRepo leaves HEAD on refactor/ut-01-pricing (2 commits ahead of main)
    const aheadNoopLedger = {
      schema_version: "1.0",
      artifact_type: "untangle-ledger",
      mode: "diagnostic_noop",
      release_status: "released",
      base_branch: "main",
      diagnostic_reason: "claimed zero edits on modified branch",
      stop_budget: { max_open_prs: 3, current_open_prs: 0, max_diff_loc_per_pr: 400, max_branch_age_hours: 24 },
      pr_batches: [],
    };
    const pAhead = join(dir, "ahead-noop.json");
    writeFileSync(pAhead, JSON.stringify(aheadNoopLedger), "utf8");
    const rAhead = runGate(["--ledger", pAhead, "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rAhead.status, 13, `ahead branch noop expected 13, got ${rAhead.status}: ${rAhead.stdout} ${rAhead.stderr}`);
    assert.ok(JSON.parse(rAhead.stdout).violations.some((v) => v.check === "diagnostic_noop_has_edits"));

    // Explicit --candidate-sha pointing ahead of base_branch must also fail closed (exit 13)
    const rCandAhead = runGate([
      "--ledger",
      pAhead,
      "--repo",
      repoDir,
      "--candidate-sha",
      shas.deleteSha,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rCandAhead.status, 13, `candidate ahead noop expected 13, got ${rCandAhead.status}: ${rCandAhead.stdout}`);
    assert.ok(JSON.parse(rCandAhead.stdout).violations.some((v) => v.check === "diagnostic_noop_has_edits"));

    // Missing base_branch and diagnostic_start_sha must fail closed (exit 13)
    const noBaseNoop = { ...aheadNoopLedger };
    delete noBaseNoop.base_branch;
    const pNoBase = join(dir, "nobase-noop.json");
    writeFileSync(pNoBase, JSON.stringify(noBaseNoop), "utf8");
    const rNoBase = runGate(["--ledger", pNoBase, "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rNoBase.status, 13, `missing base noop expected 13, got ${rNoBase.status}: ${rNoBase.stdout} ${rNoBase.stderr}`);
    assert.ok(JSON.parse(rNoBase.stdout).violations.some((v) => v.check === "diagnostic_noop_missing_base"));

    // Clean checkout at main with untracked file inside .scratch/ passes (exit 0)
    git(repoDir, ["checkout", "main"]);
    writeTree(repoDir, { ".scratch/run-1/notes.json": "{\"ok\":true}\n" });
    const rCleanScratch = runGate(["--ledger", pAhead, "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rCleanScratch.status, 0, `clean main + .scratch expected 0, got ${rCleanScratch.status}: ${rCleanScratch.stdout} ${rCleanScratch.stderr}`);

    // Dirty untracked file outside .scratch/ fails closed (exit 13)
    writeTree(repoDir, { "src/dirty.js": "export const dirty = 1;\n" });
    const rDirtyUntracked = runGate(["--ledger", pAhead, "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rDirtyUntracked.status, 13, `dirty untracked file expected 13, got ${rDirtyUntracked.status}: ${rDirtyUntracked.stdout}`);
    assert.ok(JSON.parse(rDirtyUntracked.stdout).violations.some((v) => v.check === "diagnostic_noop_has_edits"));
    rmSync(join(repoDir, "src/dirty.js"));

    // Dirty modified tracked file fails closed (exit 13)
    writeTree(repoDir, { "src/checkout/handler.js": "// modified working tree\n" });
    const rDirtyMod = runGate(["--ledger", pAhead, "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rDirtyMod.status, 13, `dirty tracked file expected 13, got ${rDirtyMod.status}: ${rDirtyMod.stdout}`);
    assert.ok(JSON.parse(rDirtyMod.stdout).violations.some((v) => v.check === "diagnostic_noop_has_edits"));
  });
});

test("untangle-transition-gate (UE-02): always resolves base_branch, blocks baseline smuggling, and measures cumulative PR diff caps from merge-base", () => {
  withTempDir("untangle-ue02-smuggle-", (dir) => {
    const repoDir = join(dir, "repo");
    mkdirSync(repoDir, { recursive: true });
    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.name", "Test Author"]);
    git(repoDir, ["config", "user.email", "author@example.invalid"]);
    git(repoDir, ["config", "commit.gpgsign", "false"]);

    writeTree(repoDir, {
      "AGENTS.md": "# Test Repo\n\n## Release status\n\n`released`\n",
      "src/pricing/legacy.js": "export function legacyCalcFee(cents) { return Math.round(cents * 0.05); }\n",
      "src/checkout/handler.js": "import { legacyCalcFee } from '../pricing/legacy.js';\nexport const fee = (c) => legacyCalcFee(c);\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: initial"], "2026-12-07T15:00:00Z");

    // Branch A: smuggle DROP TABLE + 500 LOC + deletion into characterization_baseline_sha
    git(repoDir, ["checkout", "-b", "refactor/smuggle"]);
    git(repoDir, ["rm", "src/pricing/legacy.js"]);
    const bigSql = ["DROP TABLE users;", ...Array.from({ length: 420 }, (_, i) => `-- pad ${i}`)].join("\n") + "\n";
    writeTree(repoDir, {
      "migrations/001_drop.sql": bigSql,
      "src/smuggled.js": "export const smuggled = 1;\n",
      "test/characterization/pricing.test.js": "// baseline\nexport const ok = 1;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "test: smuggled baseline"], "2026-12-07T15:30:00Z");
    const smuggleBaseSha = git(repoDir, ["rev-parse", "HEAD"]);
    const smuggleBaseTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    writeTree(repoDir, {
      "src/pricing/canonical.js": "export function calcFee(cents) { return Math.round(cents * 0.05); }\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: tiny migrate"], "2026-12-07T16:10:00Z");
    const tinyMigSha = git(repoDir, ["rev-parse", "HEAD"]);

    // 1. Nonexistent base_branch MUST fail closed (exit 3) even when characterization_baseline_sha is set
    const badBaseLedger = makeLedger({
      repoDir,
      baselineSha: smuggleBaseSha,
      baselineTree: smuggleBaseTree,
      migrateSha: tinyMigSha,
      deleteSha: tinyMigSha,
      releaseStatus: "released",
      stage: "in_place_prerelease",
      overrides: { base_branch: "nonexistent-branch-ignored" },
      batchOverrides: { chesterton_deletions: [] },
    });
    const pBadBase = join(dir, "bad-base.json");
    writeFileSync(pBadBase, JSON.stringify(badBaseLedger), "utf8");
    const rBadBase = runGate(["--ledger", pBadBase, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rBadBase.status, 3, `nonexistent base_branch expected 3, got ${rBadBase.status}: ${rBadBase.stdout}`);
    assert.ok(JSON.parse(rBadBase.stdout).violations.some((v) => v.check === "git_base_branch"));

    // 2. Valid base_branch MUST catch smuggled non-test edits, DDL, deletions, and cumulative LOC
    const smuggleLedger = makeLedger({
      repoDir,
      baselineSha: smuggleBaseSha,
      baselineTree: smuggleBaseTree,
      migrateSha: tinyMigSha,
      deleteSha: tinyMigSha,
      releaseStatus: "released",
      stage: "in_place_prerelease",
      overrides: { base_branch: "main" },
      batchOverrides: { chesterton_deletions: [] },
    });
    const pSmuggle = join(dir, "smuggle.json");
    writeFileSync(pSmuggle, JSON.stringify(smuggleLedger), "utf8");
    const rSmuggle = runGate(["--ledger", pSmuggle, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rSmuggle.status, 13, `smuggled baseline expected 13, got ${rSmuggle.status}: ${rSmuggle.stdout}`);
    const jSmuggle = JSON.parse(rSmuggle.stdout);
    assert.ok(jSmuggle.violations.some((v) => v.check === "baseline_commit_contains_deletions"));
    assert.ok(jSmuggle.violations.some((v) => v.check === "baseline_commit_non_test_edits"));
    assert.ok(jSmuggle.violations.some((v) => v.check === "released_expand_contract_required"));
    assert.ok(jSmuggle.pr_batch_caps.diff_loc >= 420, `expected cumulative diff_loc >= 420, got ${jSmuggle.pr_batch_caps.diff_loc}`);

    // Branch B: clean test-only baseline on PR branch (6 lines) + 3-line migrate -> cumulative LOC=9 exceeds cap=5
    git(repoDir, ["checkout", "main"]);
    git(repoDir, ["checkout", "-b", "refactor/clean-branch-baseline"]);
    writeTree(repoDir, {
      "test/characterization/pricing.test.js": "const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nconst e = 5;\nexport const f = a + b + c + d + e;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "test: 6-line characterization baseline"], "2026-12-07T15:30:00Z");
    const cleanBaseSha = git(repoDir, ["rev-parse", "HEAD"]);
    const cleanBaseTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    writeTree(repoDir, {
      "src/pricing/canonical.js": "export function calcFee(cents) {\n  return Math.round(cents * 0.05);\n}\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: 3-line migrate"], "2026-12-07T16:10:00Z");
    const cleanMigSha = git(repoDir, ["rev-parse", "HEAD"]);

    const capLedger = makeLedger({
      repoDir,
      baselineSha: cleanBaseSha,
      baselineTree: cleanBaseTree,
      migrateSha: cleanMigSha,
      deleteSha: cleanMigSha,
      releaseStatus: "released",
      stage: "in_place_prerelease",
      overrides: {
        base_branch: "main",
        stop_budget: { max_open_prs: 3, current_open_prs: 1, max_diff_loc_per_pr: 5, max_branch_age_hours: 24 },
      },
      batchOverrides: { chesterton_deletions: [] },
    });
    const pCap = join(dir, "cum-cap.json");
    writeFileSync(pCap, JSON.stringify(capLedger), "utf8");
    const rCap = runGate(["--ledger", pCap, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rCap.status, 15, `cumulative LOC 9 vs cap 5 expected 15, got ${rCap.status}: ${rCap.stdout}`);
    const jCap = JSON.parse(rCap.stdout);
    assert.equal(jCap.pr_batch_caps.diff_loc, 9);
    assert.ok(jCap.violations.some((v) => v.check === "pr_batch_diff_loc_cap"));

    // With cap 400, clean test-only baseline on PR branch passes (exit 0)
    capLedger.stop_budget.max_diff_loc_per_pr = 400;
    writeFileSync(pCap, JSON.stringify(capLedger), "utf8");
    const rCleanOk = runGate(["--ledger", pCap, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rCleanOk.status, 0, `clean test-only baseline within cap expected 0, got ${rCleanOk.status}: ${rCleanOk.stdout} ${rCleanOk.stderr}`);
  });
});

test("untangle-transition-gate (UE-03): getDeletedFiles uses --no-renames so git mv cannot bypass delete_before_verify1 or Chesterton guards", () => {
  withTempDir("untangle-ue03-rename-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // Move src/pricing/legacy.js -> src/pricing/moved.js inside step1_migrate_sha (R100 rename)
    git(repoDir, ["checkout", shas.baselineSha]);
    git(repoDir, ["checkout", "-b", "refactor/rename-bypass"]);
    git(repoDir, ["mv", "src/pricing/legacy.js", "src/pricing/moved.js"]);
    git(repoDir, ["commit", "-m", "refactor: git mv legacy in migrate"], "2026-12-07T16:10:00Z");
    const mvMigSha = git(repoDir, ["rev-parse", "HEAD"]);

    writeTree(repoDir, {
      "src/checkout/handler.js": "import { legacyCalcFee } from '../pricing/moved.js';\nexport const fee = (c) => legacyCalcFee(c);\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: follow-up commit"], "2026-12-07T16:20:00Z");
    const afterMvSha = git(repoDir, ["rev-parse", "HEAD"]);

    const ledger = makeLedger({
      ...shas,
      migrateSha: mvMigSha,
      deleteSha: afterMvSha,
      batchOverrides: { chesterton_deletions: [] },
    });
    const lp = join(dir, "rename-bypass.json");
    writeFileSync(lp, JSON.stringify(ledger), "utf8");
    const res = runGate(["--ledger", lp, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(res.status, 13, `git mv bypass expected 13, got ${res.status}: ${res.stdout}`);
    const payload = JSON.parse(res.stdout);
    assert.ok(payload.violations.some((v) => v.check === "delete_before_verify1"));
    assert.ok(payload.violations.some((v) => v.check === "untracked_chesterton_deletions"));
  });
});

test("untangle-transition-gate (UE-04): blocks destructive DDL, contract/SDK removals, and unclassifiable SQL in released expand/backfill/switch", () => {
  withTempDir("untangle-ue04-expand-guard-", (dir) => {
    const repoDir = join(dir, "repo");
    mkdirSync(repoDir, { recursive: true });
    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.name", "Test Author"]);
    git(repoDir, ["config", "user.email", "author@example.invalid"]);
    git(repoDir, ["config", "commit.gpgsign", "false"]);

    writeTree(repoDir, {
      "AGENTS.md": "# Test Repo\n\n## Release status\n\n`released`\n",
      "contracts/openapi.yaml": "openapi: 3.1.0\npaths:\n  /v1/orders:\n    get: {}\n",
      "package.json": JSON.stringify({ name: "demo-sdk", exports: { ".": "./dist/index.js", "./v1": "./dist/v1.js" } }, null, 2) + "\n",
      "prisma/schema.prisma": "model Order {\n  id Int @id\n  legacyFee Int\n}\n",
      "src/app.js": "export const v = 1;\n",
      "test/characterization/app.test.js": "export const ok = 1;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: initial released state"], "2026-12-07T15:00:00Z");
    const baselineSha = git(repoDir, ["rev-parse", "HEAD"]);
    const baselineTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    // 1. DROP TABLE & DROP COLUMN in released/expand -> exit 13
    git(repoDir, ["checkout", "-b", "case-drop-sql", baselineSha]);
    writeTree(repoDir, {
      "migrations/002_drop.sql": "DROP TABLE orders CASCADE;\nALTER TABLE users DROP COLUMN email;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: drop in expand"], "2026-12-07T16:10:00Z");
    const dropSqlSha = git(repoDir, ["rev-parse", "HEAD"]);
    const pDropSql = join(dir, "drop-sql.json");
    writeFileSync(
      pDropSql,
      JSON.stringify(
        makeLedger({
          baselineSha,
          baselineTree,
          migrateSha: dropSqlSha,
          deleteSha: dropSqlSha,
          releaseStatus: "released",
          stage: "expand",
          overrides: { locked_baseline_test_paths: ["test/characterization/app.test.js"] },
          batchOverrides: { chesterton_deletions: [] },
        }),
      ),
      "utf8",
    );
    const rDropSql = runGate(["--ledger", pDropSql, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rDropSql.status, 13, `DROP in expand expected 13, got ${rDropSql.status}: ${rDropSql.stdout}`);
    assert.ok(JSON.parse(rDropSql.stdout).violations.some((v) => v.check === "released_destructive_ddl_in_expand"));

    // 2. Deleting contracts/openapi.yaml in released/expand -> exit 13
    git(repoDir, ["checkout", "-b", "case-del-openapi", baselineSha]);
    writeTree(repoDir, { "src/app.js": "export const v = 2;\n" });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: migrate app"], "2026-12-07T16:10:00Z");
    const migOpenApiSha = git(repoDir, ["rev-parse", "HEAD"]);
    git(repoDir, ["rm", "contracts/openapi.yaml"]);
    git(repoDir, ["commit", "-m", "feat: delete openapi in expand"], "2026-12-07T16:20:00Z");
    const delOpenApiSha = git(repoDir, ["rev-parse", "HEAD"]);
    const pDelOpenApi = join(dir, "del-openapi.json");
    writeFileSync(
      pDelOpenApi,
      JSON.stringify(
        makeLedger({
          baselineSha,
          baselineTree,
          migrateSha: migOpenApiSha,
          deleteSha: delOpenApiSha,
          releaseStatus: "released",
          stage: "expand",
          overrides: { locked_baseline_test_paths: ["test/characterization/app.test.js"] },
          batchOverrides: {
            chesterton_deletions: [
              { symbol: "openapi", path: "contracts/openapi.yaml", tier: "tier1_private", git_blame_checked: true, telemetry_proof_ref: null },
            ],
          },
        }),
      ),
      "utf8",
    );
    const rDelOpenApi = runGate(["--ledger", pDelOpenApi, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rDelOpenApi.status, 13, `delete openapi in expand expected 13, got ${rDelOpenApi.status}: ${rDelOpenApi.stdout}`);
    assert.ok(JSON.parse(rDelOpenApi.stdout).violations.some((v) => v.check === "released_contract_removal_in_expand"));

    // 3. Removing ./v1 from package.json exports in released/switch -> exit 13
    git(repoDir, ["checkout", "-b", "case-pkg-exports", baselineSha]);
    writeTree(repoDir, {
      "package.json": JSON.stringify({ name: "demo-sdk", exports: { ".": "./dist/index.js" } }, null, 2) + "\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: remove ./v1 export in switch"], "2026-12-07T16:10:00Z");
    const pkgRmSha = git(repoDir, ["rev-parse", "HEAD"]);
    const pPkgRm = join(dir, "pkg-rm.json");
    writeFileSync(
      pPkgRm,
      JSON.stringify(
        makeLedger({
          baselineSha,
          baselineTree,
          migrateSha: pkgRmSha,
          deleteSha: pkgRmSha,
          releaseStatus: "released",
          stage: "switch",
          overrides: { locked_baseline_test_paths: ["test/characterization/app.test.js"] },
          batchOverrides: { chesterton_deletions: [] },
        }),
      ),
      "utf8",
    );
    const rPkgRm = runGate(["--ledger", pPkgRm, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rPkgRm.status, 13, `remove package.json export in switch expected 13, got ${rPkgRm.status}: ${rPkgRm.stdout}`);
    assert.ok(JSON.parse(rPkgRm.stdout).violations.some((v) => v.check === "released_contract_removal_in_expand"));

    // 4. Removing a Prisma field in released/expand -> exit 13
    git(repoDir, ["checkout", "-b", "case-prisma-drop", baselineSha]);
    writeTree(repoDir, {
      "prisma/schema.prisma": "model Order {\n  id Int @id\n}\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: drop prisma field in expand"], "2026-12-07T16:10:00Z");
    const prismaDropSha = git(repoDir, ["rev-parse", "HEAD"]);
    const pPrisma = join(dir, "prisma-drop.json");
    writeFileSync(
      pPrisma,
      JSON.stringify(
        makeLedger({
          baselineSha,
          baselineTree,
          migrateSha: prismaDropSha,
          deleteSha: prismaDropSha,
          releaseStatus: "released",
          stage: "expand",
          overrides: { locked_baseline_test_paths: ["test/characterization/app.test.js"] },
          batchOverrides: { chesterton_deletions: [] },
        }),
      ),
      "utf8",
    );
    const rPrisma = runGate(["--ledger", pPrisma, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rPrisma.status, 13, `prisma field drop in expand expected 13, got ${rPrisma.status}: ${rPrisma.stdout}`);
    assert.ok(JSON.parse(rPrisma.stdout).violations.some((v) => v.check === "released_destructive_ddl_in_expand"));

    // 5. Unclassifiable procedural SQL (DO $$ ... $$) in released/expand routes to explicit human migration judgment
    git(repoDir, ["checkout", "-b", "case-unclassifiable-sql", baselineSha]);
    writeTree(repoDir, {
      "migrations/003_dynamic.sql": "DO $$ BEGIN EXECUTE 'ALTER TABLE orders OWNER TO app'; END $$;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: dynamic DO block"], "2026-12-07T16:10:00Z");
    const dynSqlSha = git(repoDir, ["rev-parse", "HEAD"]);
    const pDyn = join(dir, "dyn-sql.json");
    const dynLedger = makeLedger({
      repoDir,
      baselineSha,
      baselineTree,
      migrateSha: dynSqlSha,
      deleteSha: dynSqlSha,
      releaseStatus: "released",
      stage: "expand",
      overrides: { locked_baseline_test_paths: ["test/characterization/app.test.js"] },
      batchOverrides: { chesterton_deletions: [] },
    });
    writeFileSync(pDyn, JSON.stringify(dynLedger), "utf8");
    const rDynFail = runGate(["--ledger", pDyn, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rDynFail.status, 13, `unclassifiable DO $$ without judgment expected 13, got ${rDynFail.status}: ${rDynFail.stdout}`);
    assert.ok(JSON.parse(rDynFail.stdout).violations.some((v) => v.check === "released_unclassifiable_sql_requires_human_judgment"));

    // With explicit migration_judgment_ref, unclassifiable SQL passes (exit 0)
    dynLedger.pr_batches[0].migration_judgment_ref = "reviews/dba-signoff-003.md";
    writeFileSync(pDyn, JSON.stringify(dynLedger), "utf8");
    const rDynOk = runGate(["--ledger", pDyn, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rDynOk.status, 0, `unclassifiable DO $$ with migration_judgment_ref expected 0, got ${rDynOk.status}: ${rDynOk.stdout} ${rDynOk.stderr}`);
  });
});

test("untangle-transition-gate (UE-10): strips multiline SQL comments & $$ dollar quotes on full blobs and detects bootstrap DDL, prisma, alembic, and package.json exports", () => {
  withTempDir("untangle-ue10-sql-", (dir) => {
    const repoDir = join(dir, "repo");
    mkdirSync(repoDir, { recursive: true });
    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.name", "Test Author"]);
    git(repoDir, ["config", "user.email", "author@example.invalid"]);
    git(repoDir, ["config", "commit.gpgsign", "false"]);

    writeTree(repoDir, {
      "AGENTS.md": "# Test Repo\n\n## Release status\n\n`released`\n",
      "queries/report.sql": "/*\n  existing block comment\n  line 2\n*/\nSELECT id FROM orders;\n",
      "db/bootstrap.sql": "CREATE TABLE users (\n  id INT PRIMARY KEY,\n  email TEXT\n);\n",
      "package.json": JSON.stringify({ name: "demo", scripts: { test: "node --test" }, exports: { ".": "./index.js", "./v1": "./v1.js" } }, null, 2) + "\n",
      "test/characterization/base.test.js": "export const ok = 1;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: initial"], "2026-12-07T15:00:00Z");
    const baselineSha = git(repoDir, ["rev-parse", "HEAD"]);
    const baselineTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    // 1. No FPs: SELECT truncate(amount, 2), multiline block-comment edit with ALTER, $$CREATE TABLE$$, and package.json scripts edit
    git(repoDir, ["checkout", "-b", "case-no-fp", baselineSha]);
    writeTree(repoDir, {
      "queries/report.sql": "/*\n  ALTER note: comment only\n  line 2\n*/\nSELECT\n  truncate(amount, 2) AS rounded,\n  $$CREATE TABLE not_ddl$$ AS lit\nFROM orders;\n",
      "package.json": JSON.stringify({ name: "demo", scripts: { test: "node --test", lint: "echo ok" }, exports: { ".": "./index.js", "./v1": "./v1.js" } }, null, 2) + "\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: safe query and scripts"], "2026-12-07T16:10:00Z");
    const safeSha = git(repoDir, ["rev-parse", "HEAD"]);
    const pSafe = join(dir, "safe.json");
    writeFileSync(
      pSafe,
      JSON.stringify(
        makeLedger({
          repoDir,
          baselineSha,
          baselineTree,
          migrateSha: safeSha,
          deleteSha: safeSha,
          releaseStatus: "released",
          stage: "in_place_prerelease",
          overrides: { locked_baseline_test_paths: ["test/characterization/base.test.js"] },
          batchOverrides: { chesterton_deletions: [] },
        }),
      ),
      "utf8",
    );
    const rSafe = runGate(["--ledger", pSafe, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rSafe.status, 0, `safe SQL/scripts expected 0, got ${rSafe.status}: ${rSafe.stdout} ${rSafe.stderr}`);

    // 2. No FNs: multiline CREATE TABLE column drop in db/bootstrap.sql, prisma/schema.prisma, alembic/versions/, and package.json exports under released + in_place_prerelease
    const fnCases = [
      { name: "bootstrap-ddl", files: { "db/bootstrap.sql": "CREATE TABLE users (\n  id INT PRIMARY KEY\n);\n" } },
      { name: "prisma-schema", files: { "prisma/schema.prisma": "model User { id Int @id }\n" } },
      { name: "alembic-version", files: { "alembic/versions/001_drop.py": "def upgrade(): pass\n" } },
      {
        name: "pkg-exports",
        files: {
          "package.json": JSON.stringify({ name: "demo", scripts: { test: "node --test" }, exports: { ".": "./index.js" } }, null, 2) + "\n",
        },
      },
    ];
    for (const c of fnCases) {
      git(repoDir, ["checkout", "-b", `case-fn-${c.name}`, baselineSha]);
      writeTree(repoDir, c.files);
      git(repoDir, ["add", "-A"]);
      git(repoDir, ["commit", "-m", `edit ${c.name}`], "2026-12-07T16:10:00Z");
      const sha = git(repoDir, ["rev-parse", "HEAD"]);
      const lp = join(dir, `fn-${c.name}.json`);
      writeFileSync(
        lp,
        JSON.stringify(
          makeLedger({
            baselineSha,
            baselineTree,
            migrateSha: sha,
            deleteSha: sha,
            releaseStatus: "released",
            stage: "in_place_prerelease",
            overrides: { locked_baseline_test_paths: ["test/characterization/base.test.js"] },
            batchOverrides: { chesterton_deletions: [] },
          }),
        ),
        "utf8",
      );
      const res = runGate(["--ledger", lp, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
      assert.equal(res.status, 13, `FN case ${c.name} expected 13, got ${res.status}: ${res.stdout}`);
      assert.ok(JSON.parse(res.stdout).violations.some((v) => v.check === "released_expand_contract_required"));
    }
  });
});

test("untangle-transition-gate (P0-02): contract phase requires resolved prior expand deployment for same transition and grounded deployment receipt", () => {
  withTempDir("untangle-p002-contract-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir, { releaseStatus: "released" });

    // 1. Ghost expand_batch_id ("BATCH-00" not in ledger) + nonexistent deployment_proof_ref MUST fail closed (exit 13)
    const ghostLedger = makeLedger({
      ...shas,
      releaseStatus: "released",
      stage: "contract",
      batchOverrides: {
        contract_proof: {
          expand_batch_id: "BATCH-00",
          switch_verified: true,
          drain_completed: true,
          deployment_proof_ref: "deploys/nonexistent.json",
        },
      },
    });
    const pGhost = join(dir, "ghost-contract.json");
    writeFileSync(pGhost, JSON.stringify(ghostLedger), "utf8");
    const rGhost = runGate(["--ledger", pGhost, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rGhost.status, 13, `ghost expand_batch_id expected 13, got ${rGhost.status}: ${rGhost.stdout}`);
    assert.ok(JSON.parse(rGhost.stdout).violations.some((v) => v.check === "released_contract_prerequisites_required"));

    // 2. Resolved prior MERGED expand batch + real deployment receipt on disk matching transition_id & expand_sha passes (exit 0)
    const deployReceiptPath = join(dir, "deploy-receipt-tr01.json");
    writeFileSync(
      deployReceiptPath,
      JSON.stringify({
        transition_id: "TR-PRICING-V2",
        expand_sha: shas.baselineSha,
        target_environment: "production",
        switch_verified: true,
        switch_verified_at_utc: "2026-12-07T16:00:00Z",
        switch_observation: "100% readers shifted to fee_v2 across 24h window with 0 mismatch",
        drain_completed: true,
        drain_completed_at_utc: "2026-12-07T17:00:00Z",
        drain_observation: "0 N-1 writers active; post-drain value reconciliation verified 0 discrepancies",
      }),
      "utf8",
    );

    const priorExpandBatch = {
      batch_id: "BATCH-00",
      transition_id: "TR-PRICING-V2",
      created_at_utc: "2026-12-06T12:00:00Z",
      expand_contract_stage: "expand",
      pr_status: "MERGED",
      chesterton_deletions: [],
      loop_receipts: {
        step1_migrate_sha: shas.baselineSha,
        step3_delete_sha: shas.baselineSha,
      },
    };
    const groundedLedger = makeLedger({
      ...shas,
      releaseStatus: "released",
      stage: "contract",
      batchOverrides: {
        transition_id: "TR-PRICING-V2",
        contract_proof: {
          transition_id: "TR-PRICING-V2",
          expand_batch_id: "BATCH-00",
          switch_verified: true,
          drain_completed: true,
          deployment_proof_ref: deployReceiptPath,
        },
      },
    });
    groundedLedger.pr_batches.unshift(priorExpandBatch);
    const pGrounded = join(dir, "grounded-contract.json");
    writeFileSync(pGrounded, JSON.stringify(groundedLedger), "utf8");
    const rGrounded = runGate(["--ledger", pGrounded, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rGrounded.status, 0, `grounded contract expected 0, got ${rGrounded.status}: ${rGrounded.stdout} ${rGrounded.stderr}`);

    // 3. Mismatched transition_id on prior batch MUST fail closed (exit 13)
    const wrongTransLedger = structuredClone(groundedLedger);
    wrongTransLedger.pr_batches[0].transition_id = "TR-OTHER";
    const pWrongTrans = join(dir, "wrong-trans.json");
    writeFileSync(pWrongTrans, JSON.stringify(wrongTransLedger), "utf8");
    const rWrongTrans = runGate(["--ledger", pWrongTrans, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rWrongTrans.status, 13, `mismatched transition_id expected 13, got ${rWrongTrans.status}: ${rWrongTrans.stdout}`);
    assert.ok(JSON.parse(rWrongTrans.stdout).violations.some((v) => v.check === "released_contract_prerequisites_required"));

    // 4. Unmerged prior expand batch (pr_status: OPEN) MUST fail closed (exit 13)
    const unmergedLedger = structuredClone(groundedLedger);
    unmergedLedger.pr_batches[0].pr_status = "OPEN";
    const pUnmerged = join(dir, "unmerged-prior.json");
    writeFileSync(pUnmerged, JSON.stringify(unmergedLedger), "utf8");
    const rUnmerged = runGate(["--ledger", pUnmerged, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rUnmerged.status, 13, `unmerged prior expand expected 13, got ${rUnmerged.status}: ${rUnmerged.stdout}`);
    assert.ok(JSON.parse(rUnmerged.stdout).violations.some((v) => v.check === "released_contract_prerequisites_required"));

    // 5. Cross-run contract (no in-ledger expand_batch_id, using transition_id + grounded deployment receipt with ancestral expand_sha) passes (exit 0)
    const crossRunLedger = makeLedger({
      ...shas,
      releaseStatus: "released",
      stage: "contract",
      batchOverrides: {
        transition_id: "TR-PRICING-V2",
        contract_proof: {
          transition_id: "TR-PRICING-V2",
          switch_verified: true,
          drain_completed: true,
          deployment_proof_ref: deployReceiptPath,
        },
      },
    });
    const pCross = join(dir, "cross-run-contract.json");
    writeFileSync(pCross, JSON.stringify(crossRunLedger), "utf8");
    const rCross = runGate(["--ledger", pCross, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rCross.status, 0, `cross-run contract expected 0, got ${rCross.status}: ${rCross.stdout} ${rCross.stderr}`);
  });
});

test("untangle-transition-gate (UE-05 / A09): fail-closed pass3-receipt import enforces artifact_type, untangle mode, tree/base parity, migration_completeness, non_functional_gates, and probe blocking semantics", () => {
  withTempDir("untangle-ue05-pass3-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);
    const deleteTree = git(repoDir, ["rev-parse", `${shas.deleteSha}^{tree}`]);

    const makeFullUntangleReceipt = (overrides = {}) => ({
      schema_version: "1.0",
      artifact_type: "pass3-gate-receipt",
      status: "PASS",
      exit_code: 0,
      mode: "untangle",
      head_sha: shas.deleteSha,
      head_tree_oid: deleteTree,
      reviewed_sha: shas.deleteSha,
      base_sha: shas.baselineSha,
      merge_base_sha: shas.baselineSha,
      release_status: "pre-release",
      refuter_context_isolated: true,
      preservation_passed: true,
      non_functional_gates_status: "PASSED",
      non_functional_gates_passed: true,
      migration_completeness_passed: true,
      blocking_findings_count: 0,
      unverified_runtime_probes: [],
      anchor_and_verdict_errors: [],
      gate_errors: [],
      ...overrides,
    });

    // Ledger with step5_sha_locked_review OMITTED (relying on --pass3-receipt)
    const noStep5Ledger = makeLedger({ ...shas, includeDefaultPass3: false });
    delete noStep5Ledger.pr_batches[0].loop_receipts.step5_sha_locked_review;
    const pNoStep5 = join(dir, "no-step5.json");
    writeFileSync(pNoStep5, JSON.stringify(noStep5Ledger), "utf8");

    // Full ledger WITH step5_sha_locked_review
    const fullLedgerPath = join(dir, "full-ledger.json");
    writeFileSync(fullLedgerPath, JSON.stringify(makeLedger({ ...shas, includeDefaultPass3: false })), "utf8");

    // 1. Minimal forged receipt {head_sha, status:"PASS", mode:"pr"} with step5 omitted MUST fail closed (exit 3 or 13)
    const minimalPath = join(dir, "p3-minimal.json");
    writeFileSync(minimalPath, JSON.stringify({ head_sha: shas.deleteSha, status: "PASS", mode: "pr" }), "utf8");
    const rMin = runGate([
      "--ledger",
      pNoStep5,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      minimalPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rMin.status, 3, `minimal receipt missing head_tree_oid expected 3, got ${rMin.status}: ${rMin.stdout}`);
    assert.ok(JSON.parse(rMin.stdout).violations.some((v) => v.check === "pass3_receipt_tree_parity"));

    // 2. Complete receipt with wrong mode ("pr" instead of "untangle") MUST fail closed (exit 13)
    const wrongModePath = join(dir, "p3-pr-mode.json");
    writeFileSync(wrongModePath, JSON.stringify(makeFullUntangleReceipt({ mode: "pr" })), "utf8");
    const rMode = runGate([
      "--ledger",
      pNoStep5,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      wrongModePath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rMode.status, 13, `mode=pr receipt expected 13, got ${rMode.status}: ${rMode.stdout}`);
    assert.ok(JSON.parse(rMode.stdout).violations.some((v) => v.check === "pass3_receipt_mode"));

    // 3. Wrong artifact_type MUST fail closed (exit 13)
    const wrongTypePath = join(dir, "p3-wrong-type.json");
    writeFileSync(wrongTypePath, JSON.stringify(makeFullUntangleReceipt({ artifact_type: "coverage-ledger" })), "utf8");
    const rType = runGate([
      "--ledger",
      fullLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      wrongTypePath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rType.status, 13, `wrong artifact_type expected 13, got ${rType.status}: ${rType.stdout}`);
    assert.ok(JSON.parse(rType.stdout).violations.some((v) => v.check === "pass3_receipt_artifact_type"));

    // 4. Mismatched merge_base_sha (e.g. pointing to migrateSha to hide deletions) MUST fail closed (exit 3)
    const badBasePath = join(dir, "p3-bad-base.json");
    writeFileSync(
      badBasePath,
      JSON.stringify(makeFullUntangleReceipt({ base_sha: shas.migrateSha, merge_base_sha: shas.migrateSha })),
      "utf8",
    );
    const rBadBase = runGate([
      "--ledger",
      fullLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      badBasePath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rBadBase.status, 3, `mismatched merge_base_sha expected 3, got ${rBadBase.status}: ${rBadBase.stdout}`);
    assert.ok(JSON.parse(rBadBase.stdout).violations.some((v) => v.check === "pass3_receipt_base_parity"));

    // 5. Omitted preservation_passed / non_functional_gates / migration_completeness MUST fail closed (exit 13)
    const omittedFields = makeFullUntangleReceipt();
    delete omittedFields.preservation_passed;
    delete omittedFields.non_functional_gates_status;
    delete omittedFields.non_functional_gates_passed;
    delete omittedFields.migration_completeness_passed;
    const omittedPath = join(dir, "p3-omitted.json");
    writeFileSync(omittedPath, JSON.stringify(omittedFields), "utf8");
    const rOmitted = runGate([
      "--ledger",
      pNoStep5,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      omittedPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rOmitted.status, 13, `omitted pass3 booleans expected 13, got ${rOmitted.status}: ${rOmitted.stdout}`);
    const vOmitted = JSON.parse(rOmitted.stdout).violations;
    assert.ok(vOmitted.some((v) => v.check === "pass3_receipt_preservation"));
    assert.ok(vOmitted.some((v) => v.check === "pass3_receipt_non_functional_gates"));
    assert.ok(vOmitted.some((v) => v.check === "pass3_receipt_migration_completeness"));

    // 6. migration_completeness_passed === false MUST fail closed even when step5 claims true
    const badMigPath = join(dir, "p3-bad-mig.json");
    writeFileSync(badMigPath, JSON.stringify(makeFullUntangleReceipt({ migration_completeness_passed: false })), "utf8");
    const rBadMig = runGate([
      "--ledger",
      fullLedgerPath,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      badMigPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rBadMig.status, 13, `migration_completeness_passed=false expected 13, got ${rBadMig.status}: ${rBadMig.stdout}`);
    assert.ok(JSON.parse(rBadMig.stdout).violations.some((v) => v.check === "pass3_receipt_migration_completeness"));

    // 7. A09 probe blocking semantics: blocking=false is advisory (exit 0); blocking=true or missing blocking fails closed (exit 13)
    const advisoryProbePath = join(dir, "p3-adv-probe.json");
    writeFileSync(
      advisoryProbePath,
      JSON.stringify(
        makeFullUntangleReceipt({
          unverified_runtime_probes: [
            {
              probe_id: "PRB-ADV",
              blocking: false,
              owner_required: "team-pricing",
              head_sha: shas.deleteSha,
              expected_outcome: "advisory telemetry check",
            },
          ],
        }),
      ),
      "utf8",
    );
    const rAdv = runGate([
      "--ledger",
      pNoStep5,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--pass3-receipt",
      advisoryProbePath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rAdv.status, 0, `advisory blocking=false probe expected 0, got ${rAdv.status}: ${rAdv.stdout} ${rAdv.stderr}`);
    assert.equal(JSON.parse(rAdv.stdout).pass3_receipt.unresolved_blocking_probes, 0);

    for (const [label, probe] of [
      ["blocking=true", { probe_id: "PRB-BLK", blocking: true, owner_required: "team", head_sha: shas.deleteSha, expected_outcome: "verify" }],
      ["missing blocking", { probe_id: "PRB-NOBLK", owner_required: "team", head_sha: shas.deleteSha, expected_outcome: "verify" }],
    ]) {
      const bp = join(dir, `p3-probe-${probe.probe_id}.json`);
      writeFileSync(bp, JSON.stringify(makeFullUntangleReceipt({ unverified_runtime_probes: [probe] })), "utf8");
      const rBlk = runGate([
        "--ledger",
        pNoStep5,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--pass3-receipt",
        bp,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(rBlk.status, 13, `${label} expected 13, got ${rBlk.status}: ${rBlk.stdout}`);
      assert.ok(JSON.parse(rBlk.stdout).violations.some((v) => v.check === "pass3_receipt_unverified_runtime_probes"));
    }

    // 8. PENDING_INDEPENDENT_REVIEW in step5 fails closed (exit 13)
    const pendingLedger = makeLedger(shas);
    pendingLedger.pr_batches[0].loop_receipts.step5_sha_locked_review.review_status = "PENDING_INDEPENDENT_REVIEW";
    const pPending = join(dir, "pending-review.json");
    writeFileSync(pPending, JSON.stringify(pendingLedger), "utf8");
    const rPending = runGate(["--ledger", pPending, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rPending.status, 13, `PENDING_INDEPENDENT_REVIEW expected 13, got ${rPending.status}: ${rPending.stdout}`);
    assert.ok(JSON.parse(rPending.stdout).violations.some((v) => v.check === "pending_independent_review"));
  });
});

test("untangle-transition-gate (UE-07): rejects all 5 ReDoS bypasses fast on 160-char pathological input while allowing safe disjoint patterns", () => {
  withTempDir("untangle-ue07-redos-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    writeTree(repoDir, {
      "src/billing/pathological.js": [
        `export const poly = "${"a".repeat(160)}?";`,
        `export const safeTok = "legacy_fee_2026-12-07 foofoo";`,
      ].join("\n") + "\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: add pathological 160-char input"], "2026-12-07T16:25:00Z");
    const stressSha = git(repoDir, ["rev-parse", "HEAD"]);
    const lp = join(dir, "ledger.json");
    writeFileSync(lp, JSON.stringify(makeLedger({ ...shas, deleteSha: stressSha })), "utf8");

    const bypassPatterns = [
      "/.*a.*a.*a.*a.*a!/",
      "/(?:[]|)(a+)+[^]]/",
      "/(?i:(a|A)+)!/",
      "/[\\q{a|aa}]+!/v",
      "/(?:a|aa){26}!/",
      "/(a{1,2}){26}!/",
      "/(?:.*a)(?:.*a)!/",
    ];
    const maxRedosTimeoutMs = process.platform === "win32" ? 4000 : 1500;
    const maxRedosMs = process.platform === "win32" ? 3000 : 1000;
    for (const pat of bypassPatterns) {
      const start = Date.now();
      const res = runGate(
        [
          "--ledger",
          lp,
          "--batch",
          "BATCH-01",
          "--repo",
          repoDir,
          "--check-legacy-pattern",
          pat,
          "--now-utc",
          "2026-12-07T18:00:00Z",
        ],
        { timeout: maxRedosTimeoutMs },
      );
      const elapsedMs = Date.now() - start;
      assert.equal(res.signal, null, `${pat} timed out (${elapsedMs}ms)`);
      assert.equal(res.status, 2, `${pat} expected exit 2, got ${res.status}: ${res.stdout} ${res.stderr}`);
      assert.ok(elapsedMs < maxRedosMs, `${pat} took ${elapsedMs}ms (>= ${maxRedosMs}ms)`);
      assert.match(res.stderr, /backtrack|ReDoS|unsafe|flag|modifier/i);
    }

    // Disjoint / fixed safe patterns still execute cleanly and match (exit 14)
    for (const safePat of ["/[a-z]+_[a-z]+/", "/(?:foo|bar){2}/", "/\\d{4}-\\d{2}-\\d{2}/"]) {
      const res = runGate([
        "--ledger",
        lp,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--check-legacy-pattern",
        safePat,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(res.status, 14, `safe pattern ${safePat} expected 14, got ${res.status}: ${res.stdout} ${res.stderr}`);
    }
  });
});

test("untangle-transition-gate (UE-08 / UE-14): allows tier2_quarantined-only single-commit batches, exempts pure-deletion LOC, and enforces max_files_changed", () => {
  withTempDir("untangle-ue08-ue14-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // 1. UE-08: tier2_quarantined-only batch (step1 === step3, zero deleted files, quarantined file stays on disk) -> exit 0
    git(repoDir, ["checkout", shas.migrateSha]);
    const qLedger = makeLedger({
      ...shas,
      migrateSha: shas.migrateSha,
      deleteSha: shas.migrateSha,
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
    const pQ = join(dir, "quarantine-only.json");
    writeFileSync(pQ, JSON.stringify(qLedger), "utf8");
    const rQ = runGate(["--ledger", pQ, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rQ.status, 0, `tier2_quarantined-only batch expected 0, got ${rQ.status}: ${rQ.stdout} ${rQ.stderr}`);

    // 2. UE-14a: Pure deletion of a 450-LOC legacy file passes default max_diff_loc_per_pr (400)
    git(repoDir, ["checkout", "main"]);
    const bigLegacy = Array.from({ length: 450 }, (_, i) => `export const oldLine${i} = ${i};`).join("\n") + "\n";
    writeTree(repoDir, { "src/pricing/huge-legacy.js": bigLegacy });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: add 450-line legacy file on main"], "2026-12-07T15:40:00Z");
    const bigBaseSha = git(repoDir, ["rev-parse", "HEAD"]);
    const bigBaseTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    git(repoDir, ["checkout", "-b", "refactor/pure-del"]);
    git(repoDir, ["rm", "src/pricing/huge-legacy.js"]);
    git(repoDir, ["commit", "-m", "refactor: delete 450-line legacy file"], "2026-12-07T16:20:00Z");
    const pureDelSha = git(repoDir, ["rev-parse", "HEAD"]);

    const pureDelLedger = makeLedger({
      repoDir,
      baselineSha: bigBaseSha,
      baselineTree: bigBaseTree,
      migrateSha: bigBaseSha,
      deleteSha: pureDelSha,
      batchOverrides: {
        chesterton_deletions: [
          {
            symbol: "oldLine0",
            path: "src/pricing/huge-legacy.js",
            tier: "tier1_private",
            git_blame_checked: true,
            telemetry_proof_ref: null,
          },
        ],
      },
    });
    const pPureDel = join(dir, "pure-del.json");
    writeFileSync(pPureDel, JSON.stringify(pureDelLedger), "utf8");
    const rPureDel = runGate(["--ledger", pPureDel, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rPureDel.status, 0, `450-LOC pure deletion expected 0, got ${rPureDel.status}: ${rPureDel.stdout} ${rPureDel.stderr}`);
    const jPureDel = JSON.parse(rPureDel.stdout);
    assert.equal(jPureDel.pr_batch_caps.pure_deletion_exempt, true);
    assert.equal(jPureDel.pr_batch_caps.effective_diff_loc, 0);

    // 3. UE-14b: High file-spread (26 files, 26 LOC < 400) exceeds default max_files_changed (25) -> exit 15
    git(repoDir, ["checkout", "main"]);
    git(repoDir, ["checkout", "-b", "refactor/high-spread"]);
    const spreadFiles = {};
    for (let i = 0; i < 26; i += 1) {
      spreadFiles[`src/spread/file-${i}.js`] = `export const s${i} = ${i};\n`;
    }
    writeTree(repoDir, spreadFiles);
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: touch 26 files"], "2026-12-07T16:20:00Z");
    const spreadSha = git(repoDir, ["rev-parse", "HEAD"]);
    const spreadLedger = makeLedger({
      repoDir,
      baselineSha: bigBaseSha,
      baselineTree: bigBaseTree,
      migrateSha: spreadSha,
      deleteSha: spreadSha,
      batchOverrides: { chesterton_deletions: [] },
    });
    const pSpread = join(dir, "spread.json");
    writeFileSync(pSpread, JSON.stringify(spreadLedger), "utf8");
    const rSpread = runGate(["--ledger", pSpread, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rSpread.status, 15, `26 changed files vs default 25 expected 15, got ${rSpread.status}: ${rSpread.stdout}`);
    assert.ok(JSON.parse(rSpread.stdout).violations.some((v) => v.check === "pr_batch_files_changed_cap"));
  });
});

test("untangle-transition-gate (UE-09 / UE-11 / UE-12 / UE-15): rejects symlink locked baselines, enforces Math.max open PRs, resolves short tree OIDs, decodes UTF-16 BOM, validates deletion paths, and supports --fail-on-truncated", () => {
  withTempDir("untangle-ue09-15-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);
    const migrateTree = git(repoDir, ["rev-parse", `${shas.migrateSha}^{tree}`]);
    const deleteTree = git(repoDir, ["rev-parse", `${shas.deleteSha}^{tree}`]);

    // 1. UE-11: 5 open pr_batches with stop_budget.current_open_prs: 1 and max_open_prs: 3 MUST fail closed (exit 15, current_open_prs: 5)
    const fiveOpenLedger = makeLedger({
      ...shas,
      overrides: {
        stop_budget: { max_open_prs: 3, current_open_prs: 1, max_diff_loc_per_pr: 400, max_branch_age_hours: 24 },
      },
    });
    for (let i = 2; i <= 5; i += 1) {
      fiveOpenLedger.pr_batches.push({ ...structuredClone(fiveOpenLedger.pr_batches[0]), batch_id: `BATCH-0${i}`, pr_status: "OPEN" });
    }
    const pFive = join(dir, "five-open.json");
    writeFileSync(pFive, JSON.stringify(fiveOpenLedger), "utf8");
    const rFive = runGate(["--ledger", pFive, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rFive.status, 15, `5 open batches vs max 3 expected 15, got ${rFive.status}: ${rFive.stdout}`);
    const jFive = JSON.parse(rFive.stdout);
    assert.equal(jFive.pr_batch_caps.current_open_prs, 5);
    assert.ok(jFive.violations.some((v) => v.check === "pr_batch_open_prs_cap"));

    // 2. UE-12: Abbreviated 12-char tree OIDs resolve cleanly (exit 0)
    const shortTreeLedger = makeLedger({ ...shas, baselineTree: shas.baselineTree.slice(0, 12) });
    shortTreeLedger.pr_batches[0].loop_receipts.step2_verify_after_migrate.tested_tree_oid = migrateTree.slice(0, 12);
    shortTreeLedger.pr_batches[0].loop_receipts.step2_verify_after_migrate.baseline_tree_oid = shas.baselineTree.slice(0, 12);
    shortTreeLedger.pr_batches[0].loop_receipts.step4_verify_after_delete.tested_tree_oid = deleteTree.slice(0, 12);
    shortTreeLedger.pr_batches[0].loop_receipts.step4_verify_after_delete.baseline_tree_oid = shas.baselineTree.slice(0, 12);
    const pShortTree = join(dir, "short-tree.json");
    writeFileSync(pShortTree, JSON.stringify(shortTreeLedger), "utf8");
    const rShortTree = runGate(["--ledger", pShortTree, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rShortTree.status, 0, `abbreviated 12-char tree OIDs expected 0, got ${rShortTree.status}: ${rShortTree.stdout} ${rShortTree.stderr}`);

    // 3. UE-15: Traversal in chesterton_deletions[].path rejected (exit 2)
    const badDelPathLedger = makeLedger({
      ...shas,
      batchOverrides: {
        chesterton_deletions: [
          { symbol: "x", path: "../outside.js", tier: "tier1_private", git_blame_checked: true, telemetry_proof_ref: null },
        ],
      },
    });
    const pBadDel = join(dir, "bad-del-path.json");
    writeFileSync(pBadDel, JSON.stringify(badDelPathLedger), "utf8");
    const rBadDel = runGate(["--ledger", pBadDel, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rBadDel.status, 2, `traversal chesterton_deletions.path expected 2, got ${rBadDel.status}: ${rBadDel.stderr}`);

    // 4. UE-15: UTF-16LE BOM file + standalone \r lines + --fail-on-truncated
    const utf16Content = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("function callOld() { return legacyCalcFee(1); }\n", "utf16le")]);
    writeTree(repoDir, {
      "src/scripts/legacy.ps1": utf16Content,
      "src/scripts/cr-only.txt": "ok1\rok2\rlegacyCrToken\r",
      "src/scripts/minified.js": `const x = "${"a".repeat(20_000)}legacyTail";\n`,
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: utf16, CR, and long line fixtures"], "2026-12-07T16:25:00Z");
    const encSha = git(repoDir, ["rev-parse", "HEAD"]);
    const pEnc = join(dir, "enc-ledger.json");
    writeFileSync(pEnc, JSON.stringify(makeLedger({ ...shas, deleteSha: encSha })), "utf8");

    const rUtf16 = runGate([
      "--ledger",
      pEnc,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyCalcFee",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rUtf16.status, 14, `UTF-16LE legacy match expected 14, got ${rUtf16.status}: ${rUtf16.stdout}`);
    assert.equal(JSON.parse(rUtf16.stdout).legacy_scan.matches[0].path, "src/scripts/legacy.ps1");

    const rCr = runGate([
      "--ledger",
      pEnc,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "legacyCrToken",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rCr.status, 14, `CR-only match expected 14, got ${rCr.status}: ${rCr.stdout}`);
    assert.equal(JSON.parse(rCr.stdout).legacy_scan.matches[0].line, 3);

    const rTrunc = runGate([
      "--ledger",
      pEnc,
      "--batch",
      "BATCH-01",
      "--repo",
      repoDir,
      "--check-legacy-pattern",
      "/legacyTail/",
      "--fail-on-truncated",
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(rTrunc.status, 14, `--fail-on-truncated expected 14, got ${rTrunc.status}: ${rTrunc.stdout}`);
    assert.ok(JSON.parse(rTrunc.stdout).violations.some((v) => v.check === "stage1_legacy_scan_truncated_lines"));

    // 5. UE-09: Symlink in locked_baseline_test_paths MUST fail closed (exit 13)
    git(repoDir, ["checkout", "main"]);
    writeTree(repoDir, { "test/characterization/real-base.test.js": "export const ok = 1;\n" });
    symlinkSync("real-base.test.js", join(repoDir, "test/characterization/sym-base.test.js"));
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "test: commit symlink baseline"], "2026-12-07T15:50:00Z");
    const symBaseSha = git(repoDir, ["rev-parse", "HEAD"]);
    const symBaseTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    git(repoDir, ["checkout", "-b", "refactor/sym-tamper"]);
    writeTree(repoDir, { "test/characterization/real-base.test.js": "export const ok = 999;\n" });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "test: tamper symlink target"], "2026-12-07T16:10:00Z");
    const symMigSha = git(repoDir, ["rev-parse", "HEAD"]);

    const symLedger = makeLedger({
      repoDir,
      baselineSha: symBaseSha,
      baselineTree: symBaseTree,
      migrateSha: symMigSha,
      deleteSha: symMigSha,
      overrides: { locked_baseline_test_paths: ["test/characterization/sym-base.test.js"] },
      batchOverrides: { chesterton_deletions: [] },
    });
    const pSym = join(dir, "sym-baseline.json");
    writeFileSync(pSym, JSON.stringify(symLedger), "utf8");
    const rSym = runGate(["--ledger", pSym, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rSym.status, 13, `symlink locked baseline expected 13, got ${rSym.status}: ${rSym.stdout}`);
    assert.ok(JSON.parse(rSym.stdout).violations.some((v) => v.check === "locked_baseline_tests_non_regular"));
  });
});

// ---------------------------------------------------------------------------
// Slice 9: Adversarial-verifier edge-case regressions (AV-01 through AV-03)
// ---------------------------------------------------------------------------

test("untangle-transition-gate (AV-01): catches multi-action PostgreSQL ALTER TABLE DDL bypasses in released expand while allowing safe multi-action additive ALTER TABLE", () => {
  withTempDir("untangle-av01-multi-alter-", (dir) => {
    const repoDir = join(dir, "repo");
    mkdirSync(repoDir, { recursive: true });
    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.name", "Test Author"]);
    git(repoDir, ["config", "user.email", "author@example.invalid"]);
    git(repoDir, ["config", "commit.gpgsign", "false"]);

    writeTree(repoDir, {
      "AGENTS.md": "# Test Repo\n\n## Release status\n\n`released`\n",
      "test/characterization/app.test.js": "export const ok = 1;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: initial"], "2026-12-07T15:00:00Z");
    const baselineSha = git(repoDir, ["rev-parse", "HEAD"]);
    const baselineTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    const destructiveCases = [
      {
        name: "drop-without-column-keyword",
        sql: "ALTER TABLE users ADD COLUMN new_col text, DROP legacy_col;\n",
      },
      {
        name: "second-clause-not-null-no-default",
        sql: "ALTER TABLE users ADD COLUMN a int DEFAULT 1, ADD COLUMN b int NOT NULL;\n",
      },
      {
        name: "second-clause-constraint-without-not-valid",
        sql: "ALTER TABLE users ADD CONSTRAINT c1 CHECK (a > 0) NOT VALID, ADD CONSTRAINT c2 CHECK (b > 0);\n",
      },
      {
        name: "inline-column-unique",
        sql: "ALTER TABLE users ADD COLUMN a int DEFAULT 1 UNIQUE;\n",
      },
      {
        name: "inline-column-primary-key",
        sql: "ALTER TABLE users ADD COLUMN id int PRIMARY KEY;\n",
      },
      {
        name: "inline-column-check-without-not-valid",
        sql: "ALTER TABLE users ADD COLUMN age int CHECK (age > 0);\n",
      },
      {
        name: "inline-column-references-without-not-valid",
        sql: "ALTER TABLE users ADD COLUMN org_id int REFERENCES orgs(id);\n",
      },
    ];

    for (const c of destructiveCases) {
      git(repoDir, ["checkout", "-b", `av01-${c.name}`, baselineSha]);
      writeTree(repoDir, { [`migrations/010_${c.name}.sql`]: c.sql });
      git(repoDir, ["add", "-A"]);
      git(repoDir, ["commit", "-m", `feat: ${c.name}`], "2026-12-07T16:10:00Z");
      const sha = git(repoDir, ["rev-parse", "HEAD"]);
      const lp = join(dir, `av01-${c.name}.json`);
      writeFileSync(
        lp,
        JSON.stringify(
          makeLedger({
            baselineSha,
            baselineTree,
            migrateSha: sha,
            deleteSha: sha,
            releaseStatus: "released",
            stage: "expand",
            overrides: { locked_baseline_test_paths: ["test/characterization/app.test.js"] },
            batchOverrides: { chesterton_deletions: [] },
          }),
        ),
        "utf8",
      );
      const res = runGate(["--ledger", lp, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
      assert.equal(res.status, 13, `${c.name} expected 13, got ${res.status}: ${res.stdout}`);
      assert.ok(
        JSON.parse(res.stdout).violations.some((v) => v.check === "released_destructive_ddl_in_expand"),
        `${c.name}: missing released_destructive_ddl_in_expand`,
      );
    }

    // Positive control: safe multi-action additive ALTER TABLE (including nested commas in numeric(10, 2) and IN (1, 2), quoted keyword column name, and NOT VALID inline CHECK) passes (exit 0)
    git(repoDir, ["checkout", "-b", "av01-safe-multi", baselineSha]);
    writeTree(repoDir, {
      "migrations/011_safe_multi.sql":
        'ALTER TABLE users ADD COLUMN a numeric(10, 2) DEFAULT 0, ADD COLUMN "unique" text, ADD COLUMN age int CHECK (age > 0) NOT VALID, ADD CONSTRAINT c1 CHECK (a IN (1, 2, 3)) NOT VALID;\n',
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: safe multi-action expand"], "2026-12-07T16:10:00Z");
    const safeSha = git(repoDir, ["rev-parse", "HEAD"]);
    const pSafe = join(dir, "av01-safe-multi.json");
    writeFileSync(
      pSafe,
      JSON.stringify(
        makeLedger({
          repoDir,
          baselineSha,
          baselineTree,
          migrateSha: safeSha,
          deleteSha: safeSha,
          releaseStatus: "released",
          stage: "expand",
          overrides: { locked_baseline_test_paths: ["test/characterization/app.test.js"] },
          batchOverrides: { chesterton_deletions: [] },
        }),
      ),
      "utf8",
    );
    const rSafe = runGate(["--ledger", pSafe, "--batch", "BATCH-01", "--repo", repoDir, "--now-utc", "2026-12-07T18:00:00Z"]);
    assert.equal(rSafe.status, 0, `safe multi-action ALTER TABLE expected 0, got ${rSafe.status}: ${rSafe.stdout} ${rSafe.stderr}`);
  });
});

test("untangle-transition-gate (AV-02): rejects chained small variable-quantifier ReDoS (max < 8) fast while allowing safe bounded patterns", () => {
  withTempDir("untangle-av02-small-q-redos-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    const crossAlphabetPairs = [
      "a0b", "c1d", "e2f", "g3h", "i4j", "k5l", "m6n", "o7p",
      "q8r", "s9t", "uAv", "wBx", "yCz", "ADe", "BFg", "CHi",
      "DJk", "ELm", "FNo", "GPq", "HRs", "ITu", "JVw", "KXy",
    ];
    const crossAlphabetInput = crossAlphabetPairs.join("");
    const crossAlphabetPattern = `/${crossAlphabetPairs
      .map(([x, k, y]) => `(${x}${k}|${x})(${k}${y}|${y})`)
      .join("")}!/`;

    writeTree(repoDir, {
      "src/billing/chain.js": [
        `export const chain = "${"a".repeat(200)}?";`,
        `export const cross = "${crossAlphabetInput}?";`,
        `export const ver = "v12.34 2026-12-08 fooqux a1-b2";`,
      ].join("\n") + "\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore: add 200-char chain fixture"], "2026-12-07T16:25:00Z");
    const fixtureSha = git(repoDir, ["rev-parse", "HEAD"]);
    const lp = join(dir, "ledger.json");
    writeFileSync(lp, JSON.stringify(makeLedger({ ...shas, deleteSha: fixtureSha })), "utf8");

    const badChains = [
      "/a{0,7}a{0,7}a{0,7}a{0,7}a{0,7}a{0,7}a{0,7}a{0,7}a{0,7}a{0,7}!/",
      "/(?:a{0,7})(?:a{0,7})(?:a{0,7})!/",
      "/a?a?a?a?a?a?a?!/",
      "/a{0,7}b{0,7}a{0,7}b{0,7}a{0,7}!/",
      `/${"(a|aa)".repeat(28)}!/`,
      `/${"(?:a|)".repeat(28)}!/`,
      `/${"(a|aa){1}".repeat(28)}!/`,
      "/(?:|)/",
      crossAlphabetPattern,
    ];
    for (const pat of badChains) {
      const start = Date.now();
      const res = runGate(
        [
          "--ledger",
          lp,
          "--batch",
          "BATCH-01",
          "--repo",
          repoDir,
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
      assert.equal(res.status, 2, `${pat} expected exit 2, got ${res.status}: ${res.stdout} ${res.stderr}`);
      assert.ok(elapsedMs < maxRedosMs, `${pat} took ${elapsedMs}ms (>= ${maxRedosMs}ms)`);
      assert.match(res.stderr, /backtrack|ReDoS|unsafe/i);
    }

    // Safe bounded & disjoint alternation patterns still execute cleanly and match (exit 14)
    for (const safePat of [
      "/\\d{4}-\\d{2}-\\d{2}/",
      "/v[0-9]{1,2}\\.[0-9]{1,2}/",
      "/(foo|bar)(baz|qux)/",
      "/(a1|a2)-(b1|b2)/",
    ]) {
      const res = runGate([
        "--ledger",
        lp,
        "--batch",
        "BATCH-01",
        "--repo",
        repoDir,
        "--check-legacy-pattern",
        safePat,
        "--now-utc",
        "2026-12-07T18:00:00Z",
      ]);
      assert.equal(res.status, 14, `safe bounded pattern ${safePat} expected 14, got ${res.status}: ${res.stdout} ${res.stderr}`);
    }
  });
});

test("untangle-transition-gate (AV-03): detects confirmed P0/P1 findings via final_severity even when blocking_findings_count claims 0", () => {
  withTempDir("untangle-av03-final-sev-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);
    const deleteTree = git(repoDir, ["rev-parse", `${shas.deleteSha}^{tree}`]);
    const ledgerPath = join(dir, "ledger.json");
    writeFileSync(ledgerPath, JSON.stringify(makeLedger({ ...shas, includeDefaultPass3: false })), "utf8");

    const receiptPath = join(dir, "pass3-final-sev.json");
    writeFileSync(
      receiptPath,
      JSON.stringify({
        schema_version: "1.0",
        artifact_type: "pass3-gate-receipt",
        status: "PASS",
        exit_code: 0,
        mode: "untangle",
        head_sha: shas.deleteSha,
        head_tree_oid: deleteTree,
        reviewed_sha: shas.deleteSha,
        base_sha: shas.baselineSha,
        merge_base_sha: shas.baselineSha,
        release_status: "pre-release",
        refuter_context_isolated: true,
        preservation_passed: true,
        non_functional_gates_status: "PASSED",
        non_functional_gates_passed: true,
        migration_completeness_passed: true,
        blocking_findings_count: 0,
        findings: [
          {
            finding_id: "F-P0",
            verdict: "CONFIRMED_EVIDENCE",
            final_severity: "P0",
          },
        ],
        unverified_runtime_probes: [],
        anchor_and_verdict_errors: [],
        gate_errors: [],
      }),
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
      receiptPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
    ]);
    assert.equal(res.status, 13, `confirmed P0 via final_severity expected 13, got ${res.status}: ${res.stdout}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.pass3_receipt.blocking_findings, 1);
    assert.ok(payload.violations.some((v) => v.check === "pass3_receipt_blocking_findings"));
    assert.ok(payload.violations.some((v) => v.check === "pass3_receipt_blocking_findings_consistency"));
  });
});
