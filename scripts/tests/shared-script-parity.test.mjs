import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  GATE_SCRIPT,
  PASS0_SCRIPT,
  PASS3_SCRIPT,
  REPO_ROOT,
  cleanGitEnv,
  git,
  makeLedger,
  withTempDir,
  writeTree,
} from "./_untangle-test-helpers.mjs";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const VECTORS = JSON.parse(readFileSync(join(THIS_DIR, "shared-script-vectors.json"), "utf8"));

const DIFF_INTAKE_SCRIPT = join(
  REPO_ROOT,
  "skills",
  "evidence-review",
  "scripts",
  "diff-intake-and-route.mjs",
);
const FLOOR_GUARD_SCRIPT = join(
  REPO_ROOT,
  "skills",
  "harness-gating",
  "scripts",
  "floor-guard.mjs",
);
const GATE_PROBE_SCRIPT = join(
  REPO_ROOT,
  "skills",
  "harness-gating",
  "scripts",
  "gate-probe.mjs",
);
const GATE_RESUME_SCRIPT = join(
  REPO_ROOT,
  "skills",
  "harness-gating",
  "scripts",
  "gate-resume.mjs",
);

function runNode(scriptPath, args, { cwd = REPO_ROOT, extraEnv = {} } = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    env: cleanGitEnv(extraEnv),
    encoding: "utf8",
  });
}

function buildMinimalPass3RunDir(runDir, headSha, headTree) {
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, "findings-and-receipts.json"),
    JSON.stringify(
      {
        schema_version: "1.0",
        artifact_type: "findings-and-receipts",
        head_sha: headSha,
        head_tree_oid: headTree,
        findings: [],
        clean_receipts: [],
      },
      null,
      2,
    ),
    "utf8",
  );
  writeFileSync(
    join(runDir, "refutation-report.json"),
    JSON.stringify(
      {
        schema_version: "1.0",
        artifact_type: "refutation-report",
        head_sha: headSha,
        head_tree_oid: headTree,
        refuter_context_isolated: true,
        verdicts: [],
      },
      null,
      2,
    ),
    "utf8",
  );
  writeFileSync(
    join(runDir, "pass0-inventory.json"),
    JSON.stringify(
      {
        schema_version: "1.0",
        artifact_type: "pass0-inventory",
        head_sha: headSha,
        head_tree_oid: headTree,
        files: [],
      },
      null,
      2,
    ),
    "utf8",
  );
  writeFileSync(
    join(runDir, "coverage-ledger.json"),
    JSON.stringify(
      {
        schema_version: "1.0",
        artifact_type: "coverage-ledger",
        head_sha: headSha,
        head_tree_oid: headTree,
        units: [],
      },
      null,
      2,
    ),
    "utf8",
  );
}

test("shared parity (Category 1): AGENTS.md release_status parsing agrees across all 4 policy-aware scripts", () => {
  withTempDir("shared-parity-release-", (dir) => {
    const repoDir = join(dir, "repo");
    mkdirSync(repoDir, { recursive: true });
    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.name", "Test Author"]);
    git(repoDir, ["config", "user.email", "author@example.invalid"]);
    git(repoDir, ["config", "commit.gpgsign", "false"]);

    // Commit each canonical AGENTS.md vector sequentially on main and create a branch vec-<id>
    // so every vector branch is an ancestor of the downstream baseline -> migrate -> delete chain.
    let minute = 0;
    for (const vec of VECTORS.release_status_vectors) {
      minute += 1;
      writeTree(repoDir, {
        "AGENTS.md": vec.agents_md,
        "src/app.js": `export const v = ${JSON.stringify(vec.id)};\n`,
      });
      git(repoDir, ["add", "-A"]);
      git(
        repoDir,
        ["commit", "-m", `chore: vector ${vec.id}`],
        `2026-12-07T14:${String(minute).padStart(2, "0")}:00Z`,
      );
      git(repoDir, ["branch", `vec-${vec.id}`]);
    }

    // Add characterization baseline + migrate + delete commits for untangle-transition-gate.mjs
    writeTree(repoDir, {
      "src/pricing/legacy.js": "export function legacyCalcFee(cents) { return Math.round(cents * 0.05); }\n",
      "src/checkout/handler.js": "import { legacyCalcFee } from '../pricing/legacy.js';\nexport const fee = (c) => legacyCalcFee(c);\n",
      "test/characterization/pricing.test.js": "export const expected = 5;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "test: characterization baseline"], "2026-12-07T15:30:00Z");
    const baselineSha = git(repoDir, ["rev-parse", "HEAD"]);
    const baselineTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    git(repoDir, ["checkout", "-b", "refactor/ut-01-pricing"]);
    writeTree(repoDir, {
      "src/pricing/canonical.js": "export function calcFee(cents) { return Math.round(cents * 0.05); }\n",
      "src/checkout/handler.js": "import { calcFee } from '../pricing/canonical.js';\nexport const fee = (c) => calcFee(c);\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: migrate callers"], "2026-12-07T16:10:00Z");
    const migrateSha = git(repoDir, ["rev-parse", "HEAD"]);

    git(repoDir, ["rm", "src/pricing/legacy.js"]);
    git(repoDir, ["commit", "-m", "refactor: remove legacyCalcFee"], "2026-12-07T16:20:00Z");
    const deleteSha = git(repoDir, ["rev-parse", "HEAD"]);
    const deleteTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    for (const vec of VECTORS.release_status_vectors) {
      const ref = `vec-${vec.id}`;

      // 1. diff-intake-and-route.mjs
      const intakeOut = join(dir, `intake-${vec.id}`);
      const intakeRes = runNode(DIFF_INTAKE_SCRIPT, [
        "--repo",
        repoDir,
        "--base",
        ref,
        "--head",
        deleteSha,
        "--out-dir",
        intakeOut,
        "--format",
        "json",
      ]);
      if (vec.expected_contradictory) {
        assert.equal(
          intakeRes.status,
          2,
          `[diff-intake-and-route] ${vec.id}: expected exit 2 on contradictory AGENTS.md, got ${intakeRes.status}: ${intakeRes.stdout} ${intakeRes.stderr}`,
        );
        assert.match(intakeRes.stderr, /contradictory/i);
      } else {
        assert.ok(
          intakeRes.status === 0 || intakeRes.status === 10,
          `[diff-intake-and-route] ${vec.id}: expected exit 0 or 10, got ${intakeRes.status}: ${intakeRes.stderr}`,
        );
        const data = JSON.parse(intakeRes.stdout);
        assert.equal(data.release_status, vec.expected_status, `[diff-intake-and-route] ${vec.id} release_status`);
        assert.equal(
          data.policy_source.defaulted_released,
          vec.expected_defaulted,
          `[diff-intake-and-route] ${vec.id} defaulted_released`,
        );
      }

      // 2. pass0-ledger.mjs
      const pass0Out = join(dir, `pass0-${vec.id}`);
      const pass0Res = runNode(PASS0_SCRIPT, [
        "--repo",
        repoDir,
        "--base",
        ref,
        "--head-sha",
        deleteSha,
        "--out-dir",
        pass0Out,
        "--format",
        "json",
      ]);
      if (vec.expected_contradictory) {
        assert.equal(
          pass0Res.status,
          2,
          `[pass0-ledger] ${vec.id}: expected exit 2 on contradictory AGENTS.md, got ${pass0Res.status}: ${pass0Res.stdout} ${pass0Res.stderr}`,
        );
        assert.match(pass0Res.stderr, /contradictory/i);
      } else {
        assert.equal(
          pass0Res.status,
          0,
          `[pass0-ledger] ${vec.id}: expected exit 0, got ${pass0Res.status}: ${pass0Res.stderr}`,
        );
        const data = JSON.parse(pass0Res.stdout);
        assert.equal(data.release_status, vec.expected_status, `[pass0-ledger] ${vec.id} release_status`);
        assert.equal(
          data.policy_source.defaulted_released,
          vec.expected_defaulted,
          `[pass0-ledger] ${vec.id} defaulted_released`,
        );
      }

      // 3. pass3-verify-gate.mjs (standalone fallback without intake/inventory release_status)
      const pass3Dir = join(dir, `pass3-${vec.id}`);
      buildMinimalPass3RunDir(pass3Dir, deleteSha, deleteTree);
      const pass3Res = runNode(PASS3_SCRIPT, [
        "--repo",
        repoDir,
        "--run-dir",
        pass3Dir,
        "--mode",
        "codebase",
        "--base",
        ref,
        "--format",
        "json",
      ]);
      if (vec.expected_contradictory) {
        assert.equal(
          pass3Res.status,
          2,
          `[pass3-verify-gate] ${vec.id}: expected exit 2 on contradictory AGENTS.md, got ${pass3Res.status}: ${pass3Res.stdout} ${pass3Res.stderr}`,
        );
        assert.match(pass3Res.stderr, /contradictory/i);
      } else {
        assert.ok(
          pass3Res.status === 0 || pass3Res.status === 6,
          `[pass3-verify-gate] ${vec.id}: expected exit 0 or 6, got ${pass3Res.status}: ${pass3Res.stderr}`,
        );
        const data = JSON.parse(pass3Res.stdout);
        assert.equal(data.release_status, vec.expected_status, `[pass3-verify-gate] ${vec.id} release_status`);
        assert.equal(
          data.policy_source.defaulted_released,
          vec.expected_defaulted,
          `[pass3-verify-gate] ${vec.id} defaulted_released`,
        );
      }

      // 4. untangle-transition-gate.mjs (assert canonical policy resolves identically)
      const ledgerPath = join(dir, `ledger-${vec.id}.json`);
      const ledgerStatus = vec.expected_status ?? "released";
      const ledger = makeLedger({
        repoDir,
        baselineSha,
        baselineTree,
        migrateSha,
        deleteSha,
        releaseStatus: ledgerStatus,
        stage: ledgerStatus === "pre-release" ? "in_place_prerelease" : "contract",
        overrides: { base_branch: ref },
      });
      writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), "utf8");
      const untangleRes = runNode(GATE_SCRIPT, [
        "--repo",
        repoDir,
        "--ledger",
        ledgerPath,
        "--batch",
        "BATCH-01",
        "--now-utc",
        "2026-12-07T18:00:00Z",
        "--format",
        "json",
      ]);
      const untangleData = JSON.parse(untangleRes.stdout);
      const checks = new Set((untangleData.violations ?? []).map((v) => v.check));
      if (vec.expected_contradictory) {
        assert.equal(
          untangleRes.status,
          13,
          `[untangle-transition-gate] ${vec.id}: expected exit 13 on contradictory AGENTS.md, got ${untangleRes.status}`,
        );
        assert.ok(
          checks.has("release_status_policy_contradiction"),
          `[untangle-transition-gate] ${vec.id}: expected release_status_policy_contradiction violation`,
        );
      } else {
        assert.equal(
          checks.has("release_status_policy_contradiction"),
          false,
          `[untangle-transition-gate] ${vec.id}: unexpected contradiction violation`,
        );
        assert.equal(
          checks.has("release_status_policy_mismatch"),
          false,
          `[untangle-transition-gate] ${vec.id}: ledger status "${ledgerStatus}" disagreed with canonical policy: ${JSON.stringify(untangleData.violations)}`,
        );
      }
    }
  });
});

test("shared parity (Category 2): poisoned GIT_DIR / GIT_CONFIG_* / GIT_EXTERNAL_DIFF env is scrubbed across all 7 git-calling scripts", () => {
  withTempDir("shared-parity-gitenv-", (dir) => {
    // Decoy repo used to poison GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE
    const decoyDir = join(dir, "decoy");
    mkdirSync(decoyDir, { recursive: true });
    git(decoyDir, ["init", "-b", "main"]);
    git(decoyDir, ["config", "user.name", "Decoy"]);
    git(decoyDir, ["config", "user.email", "decoy@example.invalid"]);
    git(decoyDir, ["config", "commit.gpgsign", "false"]);
    writeTree(decoyDir, { "README.md": "decoy\n" });
    git(decoyDir, ["add", "-A"]);
    git(decoyDir, ["commit", "-m", "chore: decoy"]);

    // Malicious excludesFile hiding everything ("*") and malicious global gitconfig
    const maliciousExcludes = join(dir, "malicious.gitignore");
    writeFileSync(maliciousExcludes, "*\n", "utf8");
    const maliciousGlobalCfg = join(dir, "malicious.gitconfig");
    writeFileSync(
      maliciousGlobalCfg,
      `[diff]\n\texternal = true\n[core]\n\texcludesFile = ${maliciousExcludes.replaceAll("\\", "/")}\n`,
      "utf8",
    );

    const poisonedEnv = {
      GIT_DIR: join(decoyDir, ".git"),
      GIT_WORK_TREE: decoyDir,
      GIT_INDEX_FILE: join(decoyDir, ".git", "index"),
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "diff.external",
      GIT_CONFIG_VALUE_0: "true",
      GIT_CONFIG_KEY_1: "core.excludesFile",
      GIT_CONFIG_VALUE_1: maliciousExcludes,
      GIT_CONFIG_PARAMETERS: "'diff.external=true'",
      GIT_CONFIG_GLOBAL: maliciousGlobalCfg,
      GIT_EXTERNAL_DIFF: "true",
    };

    // Real target repo with:
    // - baseline -> migrate -> delete chain (for untangle + diff-intake + pass0 + pass3)
    // - a commit adding test.skip() (for floor-guard.mjs)
    // - an untracked file (for gate-resume.mjs & gate-probe.mjs)
    const repoDir = join(dir, "repo");
    mkdirSync(repoDir, { recursive: true });
    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.name", "Test Author"]);
    git(repoDir, ["config", "user.email", "author@example.invalid"]);
    git(repoDir, ["config", "commit.gpgsign", "false"]);

    writeTree(repoDir, {
      "AGENTS.md": "# Repo\n\n## Release status\n\n`pre-release`\n",
      "src/pricing/legacy.js": "export function legacyCalcFee(cents) { return Math.round(cents * 0.05); }\n",
      "src/checkout/handler.js": "import { legacyCalcFee } from '../pricing/legacy.js';\nexport const fee = (c) => legacyCalcFee(c);\n",
      "test/characterization/pricing.test.js": "export const expected = 5;\n",
      "src/a.js": "export const a = 1;\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "test: baseline"], "2026-12-07T15:30:00Z");
    const baselineSha = git(repoDir, ["rev-parse", "HEAD"]);
    const baselineTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    git(repoDir, ["checkout", "-b", "refactor/ut-01-pricing"]);
    writeTree(repoDir, {
      "src/pricing/canonical.js": "export function calcFee(cents) { return Math.round(cents * 0.05); }\n",
      "src/checkout/handler.js": "import { calcFee } from '../pricing/canonical.js';\nexport const fee = (c) => calcFee(c);\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "refactor: migrate"], "2026-12-07T16:10:00Z");
    const migrateSha = git(repoDir, ["rev-parse", "HEAD"]);

    git(repoDir, ["rm", "src/pricing/legacy.js"]);
    git(repoDir, ["commit", "-m", "refactor: delete legacy"], "2026-12-07T16:20:00Z");
    const deleteSha = git(repoDir, ["rev-parse", "HEAD"]);
    const deleteTree = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    // 1. diff-intake-and-route.mjs: must still see real diff files and HEAD SHA (not decoy / empty diff.external)
    const intakeRes = runNode(
      DIFF_INTAKE_SCRIPT,
      [
        "--repo",
        repoDir,
        "--base",
        "main",
        "--head",
        deleteSha,
        "--out-dir",
        join(dir, "out-intake"),
        "--format",
        "json",
      ],
      { extraEnv: poisonedEnv },
    );
    assert.ok(
      intakeRes.status === 0 || intakeRes.status === 10,
      `[diff-intake-and-route] poisoned env failed (${intakeRes.status}): ${intakeRes.stderr}`,
    );
    const intakeData = JSON.parse(intakeRes.stdout);
    assert.equal(intakeData.head_sha, deleteSha);
    assert.ok((intakeData.files ?? []).length >= 2, "diff.external poisoning must not empty diff inventory");

    // 2. pass0-ledger.mjs: must resolve real HEAD SHA and tracked files
    const pass0Res = runNode(
      PASS0_SCRIPT,
      [
        "--repo",
        repoDir,
        "--base",
        "main",
        "--head-sha",
        deleteSha,
        "--out-dir",
        join(dir, "out-pass0"),
        "--format",
        "json",
      ],
      { extraEnv: poisonedEnv },
    );
    assert.equal(pass0Res.status, 0, `[pass0-ledger] poisoned env failed: ${pass0Res.stderr}`);
    const pass0Data = JSON.parse(pass0Res.stdout);
    assert.equal(pass0Data.head_sha, deleteSha);

    // 3. pass3-verify-gate.mjs: must verify against real repo HEAD SHA (not decoy)
    const pass3Dir = join(dir, "out-pass3");
    buildMinimalPass3RunDir(pass3Dir, deleteSha, deleteTree);
    const pass3Res = runNode(
      PASS3_SCRIPT,
      [
        "--repo",
        repoDir,
        "--run-dir",
        pass3Dir,
        "--mode",
        "codebase",
        "--base",
        "main",
        "--format",
        "json",
      ],
      { extraEnv: poisonedEnv },
    );
    assert.equal(
      pass3Res.status,
      6,
      `[pass3-verify-gate] poisoned env should see real repo & undeclared deletion (exit 6), got ${pass3Res.status}: ${pass3Res.stderr}`,
    );
    const pass3Data = JSON.parse(pass3Res.stdout);
    assert.equal(pass3Data.head_sha, deleteSha);
    assert.ok(
      (pass3Data.undeclared_deletions ?? []).some((d) =>
        (typeof d === "string" ? d : d.path ?? "").includes("src/pricing/legacy.js"),
      ),
      `[pass3-verify-gate] poisoned diff.external hid deletion of src/pricing/legacy.js: ${JSON.stringify(pass3Data.undeclared_deletions)}`,
    );

    // 4. untangle-transition-gate.mjs: must pass against real repo even with poisoned GIT_CONFIG_* / GIT_EXTERNAL_DIFF
    const ledgerPath = join(dir, "ledger-poison.json");
    writeFileSync(
      ledgerPath,
      JSON.stringify(
        makeLedger({
          repoDir,
          baselineSha,
          baselineTree,
          migrateSha,
          deleteSha,
          releaseStatus: "pre-release",
        }),
        null,
        2,
      ),
      "utf8",
    );
    const untangleRes = runNode(
      GATE_SCRIPT,
      [
        "--repo",
        repoDir,
        "--ledger",
        ledgerPath,
        "--batch",
        "BATCH-01",
        "--now-utc",
        "2026-12-07T18:00:00Z",
        "--format",
        "json",
      ],
      { extraEnv: poisonedEnv },
    );
    assert.equal(
      untangleRes.status,
      0,
      `[untangle-transition-gate] poisoned env failed (${untangleRes.status}): ${untangleRes.stdout} ${untangleRes.stderr}`,
    );

    // Now add a commit introducing test.skip() + an untracked file to test floor-guard, gate-probe, gate-resume
    writeTree(repoDir, {
      "test/skip.test.js": 'test.skip("bypass attempt", () => {});\n',
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "test: introduce skip"], "2026-12-07T16:30:00Z");

    // 5. floor-guard.mjs: MUST still detect the added test.skip() (exit 1) despite diff.external=true!
    const ctrfPath = join(dir, "ctrf.json");
    writeFileSync(ctrfPath, JSON.stringify({ results: { tests: [{ name: "a", status: "passed" }] } }), "utf8");
    const floorRes = runNode(
      FLOOR_GUARD_SCRIPT,
      [
        "--repo",
        repoDir,
        "--base",
        "main",
        "--base-report",
        ctrfPath,
        "--head-report",
        ctrfPath,
        "--format",
        "json",
      ],
      { extraEnv: poisonedEnv },
    );
    assert.equal(
      floorRes.status,
      1,
      `[floor-guard] poisoned diff.external bypassed skip detection! status=${floorRes.status} stdout=${floorRes.stdout} stderr=${floorRes.stderr}`,
    );
    const floorData = JSON.parse(floorRes.stdout);
    assert.ok(
      (floorData.tier2?.findings?.length ?? 0) >= 1,
      `[floor-guard] expected >=1 skip finding under poisoned env, got: ${floorRes.stdout}`,
    );

    // Create an untracked file to verify core.excludesFile=* cannot hide it from gate-probe & gate-resume
    writeTree(repoDir, { "src/new-untracked.ts": "export const u = 1;\n" });

    // 6. gate-probe.mjs --preflight --check-clean: must report dirty tree including src/new-untracked.ts (not decoy clean tree / hidden by excludesFile)
    const probeRes = runNode(
      GATE_PROBE_SCRIPT,
      ["--preflight", "--check-clean", "--min-disk-gb", "0", "--repo", repoDir, "--format", "json"],
      { extraEnv: poisonedEnv },
    );
    assert.equal(
      probeRes.status,
      75,
      `[gate-probe] core.excludesFile=* bypassed --check-clean (expected exit 75, got ${probeRes.status}): ${probeRes.stdout} ${probeRes.stderr}`,
    );
    const probeData = JSON.parse(probeRes.stdout);
    assert.equal(probeData.ok, false, "[gate-probe] core.excludesFile=* hid untracked file!");
    assert.ok(
      (probeData.dirtyPaths ?? []).some((p) => p.includes("new-untracked.ts")),
      `[gate-probe] expected src/new-untracked.ts in dirtyPaths, got: ${JSON.stringify(probeData)}`,
    );

    // 7. gate-resume.mjs --plan: must include src/new-untracked.ts in changedFiles despite core.excludesFile=* & diff.external=true
    const resumeRes = runNode(
      GATE_RESUME_SCRIPT,
      ["--plan", "--repo", repoDir, "--base", "main", "--format", "json"],
      { extraEnv: poisonedEnv },
    );
    assert.equal(resumeRes.status, 0, `[gate-resume] poisoned env failed: ${resumeRes.stderr}`);
    const resumeData = JSON.parse(resumeRes.stdout);
    assert.ok(
      (resumeData.changedFiles ?? []).includes("src/new-untracked.ts"),
      `[gate-resume] core.excludesFile=* dropped src/new-untracked.ts from changedFiles: ${JSON.stringify(resumeData.changedFiles)}`,
    );
    assert.ok(
      (resumeData.changedFiles ?? []).includes("test/skip.test.js"),
      `[gate-resume] diff.external=true dropped committed test/skip.test.js from changedFiles: ${JSON.stringify(resumeData.changedFiles)}`,
    );
  });
});
