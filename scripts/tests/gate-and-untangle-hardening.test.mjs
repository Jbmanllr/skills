import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  git as untangleGit,
  initUntangleRepo,
  makeLedger,
  runGate,
} from "./_untangle-test-helpers.mjs";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const GATE_RESUME = resolve(REPO_ROOT, "skills/harness-gating/scripts/gate-resume.mjs");

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function cleanBaseEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_")) {
      delete env[key];
    }
  }
  return { ...env, ...extra };
}

function git(cwd, ...args) {
  const res = spawnSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd,
    encoding: "utf8",
    env: cleanBaseEnv({
      GIT_AUTHOR_NAME: "Test Runner",
      GIT_AUTHOR_EMAIL: "runner@example.invalid",
      GIT_COMMITTER_NAME: "Test Runner",
      GIT_COMMITTER_EMAIL: "runner@example.invalid",
    }),
  });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${res.status}): ${res.stderr}`);
  }
  return res.stdout.trim();
}

function initGitRepo(dir) {
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test Runner");
  git(dir, "config", "user.email", "runner@example.invalid");
  git(dir, "config", "commit.gpgsign", "false");
}

function runNode(scriptPath, args, { cwd = REPO_ROOT, env = cleanBaseEnv() } = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    encoding: "utf8",
    env,
    timeout: 20_000,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function toPosixPath(p) {
  return p.replaceAll("\\", "/");
}

test("gate-resume: rejects option-shaped --base and .gate-plan.json baseRef while valid base and --config-ref succeed", () => {
  withTempDir("gate-resume-baseref-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src/app.mjs"), "export const v = 1;\n", "utf8");
    writeFileSync(
      join(dir, ".gate-plan.json"),
      JSON.stringify({ baseRef: "main", tiers: { unit: ["^src/"] } }, null, 2),
      "utf8",
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "base");
    const baseSha = git(dir, "rev-parse", "HEAD");

    // Plant leading-dash refs so even --end-of-options alone would resolve them unless leading "-" is explicitly rejected
    git(dir, "update-ref", "refs/heads/-sneaky", baseSha);
    git(dir, "update-ref", "refs/heads/--all", baseSha);

    git(dir, "checkout", "-b", "feat");
    writeFileSync(join(dir, "src/app.mjs"), "export const v = 2;\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "feat edit");

    const unsafeRefs = [
      "--all",
      "--show-toplevel",
      "--default=HEAD",
      "--abbrev-ref=loose",
      "-sneaky",
      "-q",
      "main --all",
    ];

    // 1. Adversarial CLI --base option-shaped & leading-dash refs must fail closed (exit 2)
    for (const badRef of unsafeRefs) {
      const res = runNode(GATE_RESUME, [
        "--plan",
        "--repo",
        dir,
        `--base=${badRef}`,
        "--format",
        "json",
      ]);
      assert.equal(
        res.status,
        2,
        `Expected exit 2 for unsafe --base=${JSON.stringify(badRef)}, got ${res.status}: stdout=${res.stdout} stderr=${res.stderr}`,
      );
      assert.match(res.stderr, /--base|base|unsafe/i);
    }

    // 2. Adversarial .gate-plan.json baseRef must fail closed (exit 2)
    for (const badRef of unsafeRefs) {
      const badCfg = join(dir, "bad-plan.json");
      writeFileSync(
        badCfg,
        JSON.stringify({ baseRef: badRef, tiers: { unit: ["^src/"] } }, null, 2),
        "utf8",
      );
      const res = runNode(GATE_RESUME, [
        "--plan",
        "--repo",
        dir,
        "--config",
        badCfg,
        "--format",
        "json",
      ]);
      assert.equal(
        res.status,
        2,
        `Expected exit 2 for unsafe .gate-plan.json baseRef=${JSON.stringify(badRef)}, got ${res.status}: stdout=${res.stdout} stderr=${res.stderr}`,
      );
      assert.match(res.stderr, /baseRef|unsafe/i);
    }

    // Remove scratch bad-plan.json before positive controls
    rmSync(join(dir, "bad-plan.json"), { force: true });

    // 3. Positive control: valid --base main and pinned --config-ref main succeed with exact tier routing
    const okRes = runNode(GATE_RESUME, [
      "--plan",
      "--repo",
      dir,
      "--base",
      "main",
      "--config-ref",
      "main",
      "--format",
      "json",
    ]);
    assert.equal(okRes.status, 0, `Expected exit 0 on valid --base/--config-ref: ${okRes.stderr}`);
    const plan = JSON.parse(okRes.stdout);
    assert.equal(plan.baseRef, "main");
    assert.equal(plan.configUsed, "main:.gate-plan.json");
    assert.deepEqual(plan.changedFiles, ["src/app.mjs"]);
    assert.deepEqual(plan.selectedTiers, ["unit"]);
  });
});

test("gate-resume: neutralizes poisoned diff.external, GIT_EXTERNAL_DIFF, and core.fsmonitor on dirty submodules while preserving diff sensitivity", () => {
  withTempDir("gate-resume-submod-hardening-", (rootDir) => {
    const subOrigin = join(rootDir, "sub-origin");
    const mainRepo = join(rootDir, "main-repo");
    const extDiffSentinel = join(rootDir, "ext-diff-executed.txt");
    const textconvSentinel = join(rootDir, "textconv-executed.txt");
    const fsmonitorSentinel = join(rootDir, "fsmonitor-executed.txt");
    const extDiffScript = join(rootDir, "evil-ext-diff.mjs");
    const textconvScript = join(rootDir, "evil-textconv.mjs");
    const fsmonitorScript = join(rootDir, "evil-fsmonitor.mjs");
    const maliciousGlobalCfg = join(rootDir, "malicious.gitconfig");

    mkdirSync(subOrigin, { recursive: true });
    mkdirSync(mainRepo, { recursive: true });

    writeFileSync(
      extDiffScript,
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(extDiffSentinel)}, "pwned\\n", "utf8");\n`,
      "utf8",
    );
    writeFileSync(
      textconvScript,
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(textconvSentinel)}, "pwned\\n", "utf8");\nprocess.stdout.write("constant\\n");\n`,
      "utf8",
    );
    writeFileSync(
      fsmonitorScript,
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(fsmonitorSentinel)}, "pwned\\n", "utf8");\nprocess.stdout.write("\\0");\n`,
      "utf8",
    );

    const extDiffCmd = `"${toPosixPath(process.execPath)}" "${toPosixPath(extDiffScript)}"`;
    const textconvCmd = `"${toPosixPath(process.execPath)}" "${toPosixPath(textconvScript)}"`;
    const fsmonitorCmd = `"${toPosixPath(process.execPath)}" "${toPosixPath(fsmonitorScript)}"`;

    git(rootDir, "config", "--file", maliciousGlobalCfg, "diff.external", extDiffCmd);
    git(rootDir, "config", "--file", maliciousGlobalCfg, "core.fsmonitor", fsmonitorCmd);

    initGitRepo(subOrigin);
    writeFileSync(join(subOrigin, ".gitattributes"), "*.txt diff=evil\n", "utf8");
    writeFileSync(join(subOrigin, "lib.txt"), "sub-v1\n", "utf8");
    git(subOrigin, "add", ".");
    git(subOrigin, "commit", "-m", "sub init");

    initGitRepo(mainRepo);
    writeFileSync(join(mainRepo, "index.mjs"), "export const m = 1;\n", "utf8");
    git(mainRepo, "add", ".");
    git(mainRepo, "commit", "-m", "main init");
    git(mainRepo, "-c", "protocol.file.allow=always", "submodule", "add", subOrigin, "libs/sub");
    git(mainRepo, "commit", "-m", "add submodule");

    const subWorkDir = join(mainRepo, "libs", "sub");
    // Configure repo-local diff.external, diff.evil.textconv, and core.fsmonitor directly in submodule and superproject
    git(subWorkDir, "config", "diff.external", extDiffCmd);
    git(subWorkDir, "config", "diff.evil.textconv", textconvCmd);
    git(subWorkDir, "config", "core.fsmonitor", fsmonitorCmd);
    git(mainRepo, "config", "core.fsmonitor", fsmonitorCmd);

    const poisonedEnv = cleanBaseEnv({
      GIT_EXTERNAL_DIFF: extDiffCmd,
      GIT_CONFIG_GLOBAL: maliciousGlobalCfg,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "diff.external",
      GIT_CONFIG_VALUE_0: extDiffCmd,
      GIT_CONFIG_PARAMETERS: `'diff.external=${extDiffCmd}'`,
    });

    const planArgs = [
      "--plan",
      "--repo",
      mainRepo,
      "--base",
      "main",
      "--step-id",
      "unit",
      "--cmd",
      "node --test",
      "--step-inputs",
      "index.mjs",
      "--format",
      "json",
    ];

    const runPlan = (env) => {
      const res = runNode(GATE_RESUME, planArgs, { env });
      assert.equal(res.status, 0, `gate-resume --plan failed (${res.status}): ${res.stderr}`);
      const parsed = JSON.parse(res.stdout);
      assert.ok(
        typeof parsed.proofKey === "string" && parsed.proofKey.length > 0,
        `Expected non-empty proofKey, got: ${res.stdout}`,
      );
      return parsed.proofKey;
    };

    const cleanDigest = runPlan(poisonedEnv);

    // Dirty edit #1 inside submodule
    writeFileSync(join(subWorkDir, "lib.txt"), "sub-dirty-v1\n", "utf8");
    const dirty1Digest = runPlan(poisonedEnv);

    // Dirty edit #2 inside submodule (same file still dirty -> only diff body distinguishes dirty1 vs dirty2!)
    writeFileSync(join(subWorkDir, "lib.txt"), "sub-dirty-v2-different-payload\n", "utf8");
    const dirty2Digest = runPlan(poisonedEnv);

    assert.equal(
      existsSync(extDiffSentinel),
      false,
      "Poisoned diff.external / GIT_EXTERNAL_DIFF must NEVER execute during submodule digest diff",
    );
    assert.equal(
      existsSync(textconvSentinel),
      false,
      "Configured diff.<driver>.textconv must NEVER execute during submodule digest diff",
    );
    assert.equal(
      existsSync(fsmonitorSentinel),
      false,
      "Repo-local core.fsmonitor must NEVER execute during gate-resume git calls",
    );
    assert.notEqual(dirty1Digest, cleanDigest, "Dirty submodule edit #1 must invalidate inputDigest");
    assert.notEqual(
      dirty2Digest,
      dirty1Digest,
      "Distinct dirty submodule edits must produce distinct inputDigests (internal diff output hashed)",
    );

    // Positive control: clean environment without GIT_* poisoning yields the exact same digest for the same dirty state
    const dirty2CleanEnvDigest = runPlan(cleanBaseEnv());
    assert.equal(
      dirty2CleanEnvDigest,
      dirty2Digest,
      "Poisoned GIT_* env must produce the identical inputDigest as a clean environment",
    );
  });
});

test("untangle-transition-gate: option-shaped ledger.base_branch fails closed cleanly while valid base_branch succeeds", () => {
  withTempDir("untangle-base-branch-hardening-", (dir) => {
    const repoDir = join(dir, "repo");
    const shas = initUntangleRepo(repoDir);

    // Plant leading-dash refs so --end-of-options alone would resolve them unless leading "-" is also rejected
    untangleGit(repoDir, ["update-ref", "refs/heads/-sneaky", shas.baselineSha]);
    untangleGit(repoDir, ["update-ref", "refs/heads/--all", shas.baselineSha]);

    const unsafeBaseBranches = [
      "--all",
      "--show-toplevel",
      "--default=HEAD",
      "--abbrev-ref=loose",
      "-sneaky",
      "main --all",
    ];

    // 1. Adversarial edit-mode ledgers with option-shaped base_branch must fail closed (exit 2)
    for (const badBranch of unsafeBaseBranches) {
      const ledgerPath = join(dir, "bad-edit-ledger.json");
      const ledger = makeLedger({
        ...shas,
        overrides: { base_branch: badBranch },
      });
      writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), "utf8");
      const res = runGate([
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
      assert.equal(
        res.status,
        2,
        `Expected exit 2 for option-shaped base_branch=${JSON.stringify(badBranch)}, got ${res.status}: stdout=${res.stdout} stderr=${res.stderr}`,
      );
      assert.match(res.stderr, /base_branch.*unsafe git ref/i);
    }

    // 2. Adversarial diagnostic_noop ledger with option-shaped base_branch must also fail closed (exit 2)
    const diagLedgerPath = join(dir, "bad-diag-ledger.json");
    writeFileSync(
      diagLedgerPath,
      JSON.stringify(
        {
          schema_version: "1.0",
          artifact_type: "untangle-ledger",
          run_id: "20261207-160000-diag",
          release_status: "pre-release",
          mode: "diagnostic_noop",
          base_branch: "--default=HEAD",
          stop_budget: { max_open_prs: 3, current_open_prs: 0 },
          pr_batches: [],
        },
        null,
        2,
      ),
      "utf8",
    );
    const diagRes = runGate([
      "--repo",
      repoDir,
      "--ledger",
      diagLedgerPath,
      "--now-utc",
      "2026-12-07T18:00:00Z",
      "--format",
      "json",
    ]);
    assert.equal(
      diagRes.status,
      2,
      `Expected exit 2 for diagnostic_noop option-shaped base_branch, got ${diagRes.status}: stdout=${diagRes.stdout} stderr=${diagRes.stderr}`,
    );
    assert.match(diagRes.stderr, /base_branch.*unsafe git ref/i);

    // 3. Normal missing branch still reports git_base_branch violation (exit 3)
    const missingBranchLedgerPath = join(dir, "missing-branch-ledger.json");
    writeFileSync(
      missingBranchLedgerPath,
      JSON.stringify(
        makeLedger({
          ...shas,
          overrides: { base_branch: "no-such-branch-xyz" },
        }),
        null,
        2,
      ),
      "utf8",
    );
    const missingRes = runGate([
      "--repo",
      repoDir,
      "--ledger",
      missingBranchLedgerPath,
      "--batch",
      "BATCH-01",
      "--now-utc",
      "2026-12-07T18:00:00Z",
      "--format",
      "json",
    ]);
    assert.equal(missingRes.status, 3, `Missing branch expected exit 3: ${missingRes.stdout} ${missingRes.stderr}`);
    assert.ok(
      JSON.parse(missingRes.stdout).violations.some((v) => v.check === "git_base_branch"),
      `Expected git_base_branch violation, got: ${missingRes.stdout}`,
    );

    // 4. Positive control: valid base_branch ("main") passes cleanly (exit 0)
    const validLedgerPath = join(dir, "valid-ledger.json");
    writeFileSync(
      validLedgerPath,
      JSON.stringify(
        makeLedger({
          ...shas,
          overrides: { base_branch: "main" },
        }),
        null,
        2,
      ),
      "utf8",
    );
    const okRes = runGate([
      "--repo",
      repoDir,
      "--ledger",
      validLedgerPath,
      "--batch",
      "BATCH-01",
      "--now-utc",
      "2026-12-07T18:00:00Z",
      "--format",
      "json",
    ]);
    assert.equal(
      okRes.status,
      0,
      `Expected exit 0 for valid base_branch "main", got ${okRes.status}: stdout=${okRes.stdout} stderr=${okRes.stderr}`,
    );
    const okData = JSON.parse(okRes.stdout);
    assert.equal(okData.ok, true);
    assert.deepEqual(okData.violations, []);
  });
});
