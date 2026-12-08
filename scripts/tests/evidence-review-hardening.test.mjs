import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const SCRIPTS_DIR = join(REPO_ROOT, "skills", "evidence-review", "scripts");
const DIFF_INTAKE_SCRIPT = join(SCRIPTS_DIR, "diff-intake-and-route.mjs");
const PASS0_SCRIPT = join(SCRIPTS_DIR, "pass0-ledger.mjs");
const PASS3_SCRIPT = join(SCRIPTS_DIR, "pass3-verify-gate.mjs");

function cleanGitEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const key of Object.keys(env)) {
    if (
      key === "GIT_DIR" ||
      key === "GIT_WORK_TREE" ||
      key === "GIT_INDEX_FILE" ||
      key === "GIT_COMMON_DIR" ||
      key === "GIT_CONFIG_COUNT" ||
      key === "GIT_CONFIG_PARAMETERS" ||
      key.startsWith("GIT_CONFIG_KEY_") ||
      key.startsWith("GIT_CONFIG_VALUE_")
    ) {
      delete env[key];
    }
  }
  return env;
}

async function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function git(cwd, args, dateIso = "2026-12-08T10:00:00Z") {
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

function initRepo(repoDir, baseFiles) {
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.name", "Test Author"]);
  git(repoDir, ["config", "user.email", "author@example.invalid"]);
  git(repoDir, ["config", "commit.gpgsign", "false"]);
  writeTree(repoDir, baseFiles);
  git(repoDir, ["add", "-A"]);
  git(repoDir, ["commit", "-m", "chore: initial base"], "2026-12-08T10:00:00Z");
  const baseSha = git(repoDir, ["rev-parse", "HEAD"]);
  git(repoDir, ["update-ref", "refs/remotes/origin/main", baseSha]);
  return { baseSha };
}

/**
 * Spawn a CLI script over real OS pipes while delaying consumption of stdout/stderr
 * via `readable` listeners so writes larger than the kernel pipe buffer hit backpressure
 * without Node's child_process `flushStdio` discarding small buffered outputs.
 */
function runWithSlowPipeReader(scriptPath, args, { cwd = REPO_ROOT, initialPauseMs = 120 } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd,
      env: cleanGitEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutEnded = false;
    let stderrEnded = false;
    let exitCode = null;
    let exitSignal = null;
    let exited = false;
    let readingStarted = false;

    const maybeFinish = () => {
      if (exited && stdoutEnded && stderrEnded) {
        resolvePromise({
          status: exitCode,
          signal: exitSignal,
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
        });
      }
    };

    const pump = (stream, bucket) => {
      let chunk;
      while ((chunk = stream.read()) !== null) {
        bucket.push(chunk);
      }
    };

    child.stdout.on("readable", () => {
      if (readingStarted) {
        pump(child.stdout, stdoutChunks);
      }
    });
    child.stderr.on("readable", () => {
      if (readingStarted) {
        pump(child.stderr, stderrChunks);
      }
    });

    child.stdout.on("end", () => {
      stdoutEnded = true;
      maybeFinish();
    });
    child.stderr.on("end", () => {
      stderrEnded = true;
      maybeFinish();
    });

    child.on("error", rejectPromise);
    child.on("exit", (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      maybeFinish();
    });

    setTimeout(() => {
      readingStarted = true;
      pump(child.stdout, stdoutChunks);
      pump(child.stderr, stderrChunks);
    }, initialPauseMs);
  });
}

test("diff-intake-and-route: large (>128 KB) piped JSON report arrives untruncated under slow reader", async () => {
  await withTempDir("er-hard-intake-pipe-", async (dir) => {
    const repoDir = join(dir, "repo");
    const outDir = join(dir, "out");
    initRepo(repoDir, {
      "AGENTS.md": "# Repo\n\n## Release status\n\n`pre-release`\n",
      "README.md": "baseline\n",
    });

    // Empty .js files avoid per-file `git show` subprocesses while producing >200 KB JSON report.
    git(repoDir, ["checkout", "-b", "pr/large-report"]);
    const prFiles = {};
    const fileCount = 700;
    for (let i = 0; i < fileCount; i += 1) {
      const idx = String(i).padStart(4, "0");
      prFiles[`src/module-group-${idx.slice(0, 2)}/component-payload-verification-entry-${idx}.js`] = "";
    }
    writeTree(repoDir, prFiles);
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: add 700 module markers"], "2026-12-08T10:05:00Z");

    const res = await runWithSlowPipeReader(DIFF_INTAKE_SCRIPT, [
      "--repo",
      repoDir,
      "--base",
      "origin/main",
      "--head",
      "HEAD",
      "--out-dir",
      outDir,
      "--format",
      "json",
    ]);

    assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
    const byteLen = Buffer.byteLength(res.stdout, "utf8");
    assert.ok(byteLen > 128 * 1024, `expected >128 KB JSON stdout, got ${byteLen} bytes`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.artifact_type, "intake-route");
    assert.equal(parsed.files.length, fileCount);
    assert.equal(parsed.exit_code, 0);
  });
});

test("pass3-verify-gate: large (>128 KB) piped JSON PASS report arrives untruncated under slow reader", async () => {
  await withTempDir("er-hard-pass3-pipe-pass-", async (dir) => {
    const repoDir = join(dir, "repo");
    const runDir = join(dir, "run");
    const { baseSha } = initRepo(repoDir, {
      "AGENTS.md": "# Repo\n\n## Release status\n\n`pre-release`\n",
      "src/core.js": "export function compute(x) { return x + 1; }\n",
    });
    const headSha = baseSha;
    const headTreeOid = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, "pass0-inventory.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "pipe-pass-1",
        head_sha: headSha,
        head_tree_oid: headTreeOid,
        release_status: "pre-release",
        policy_source: { basis: "head_standalone", ref: "HEAD", sha: headSha, defaulted_released: false },
      }),
      "utf8",
    );

    const findingCount = 220;
    const summaryPad = "Detailed grounded evidence summary covering boundary conditions and state invariants. ".repeat(12);
    const findings = [];
    const verdicts = [];
    const findingIds = [];
    for (let i = 1; i <= findingCount; i += 1) {
      const id = `F-${String(i).padStart(4, "0")}`;
      findingIds.push(id);
      findings.push({
        finding_id: id,
        unit_id: "file:src/core.js",
        invariant_id: `INV-${id}`,
        claim_only_summary: `${id}: ${summaryPad}`,
        trigger_trace: {
          precondition: "Caller passes a valid integer argument x to compute(x).",
          observable_failure: "Return value diverges from expected invariant check.",
        },
        anchors: [
          {
            path: "src/core.js",
            start_line: 1,
            end_line: 1,
            verbatim_lines: ["export function compute(x) { return x + 1; }"],
          },
        ],
      });
      verdicts.push({
        finding_id: id,
        verdict: "CONFIRMED_EVIDENCE",
        final_severity: "P3",
        rationale: "Confirmed against line 1 of src/core.js.",
        verifier_anchors: [
          {
            path: "src/core.js",
            start_line: 1,
            end_line: 1,
            verbatim_lines: ["export function compute(x) { return x + 1; }"],
          },
        ],
      });
    }

    writeFileSync(
      join(runDir, "coverage-ledger.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "pipe-pass-1",
        head_sha: headSha,
        head_tree_oid: headTreeOid,
        units: [
          {
            unit_id: "file:src/core.js",
            unit_kind: "file",
            tier: "T1_HOTSPOT",
            status: "INSPECTED_FINDING",
            finding_ids: findingIds,
            clean_receipt_ids: [],
          },
        ],
      }),
      "utf8",
    );

    writeFileSync(
      join(runDir, "findings-and-receipts.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "pipe-pass-1",
        head_sha: headSha,
        head_tree_oid: headTreeOid,
        premise_checks: [],
        findings,
        clean_receipts: [],
      }),
      "utf8",
    );
    writeFileSync(
      join(runDir, "refutation-report.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "pipe-pass-1",
        head_sha: headSha,
        head_tree_oid: headTreeOid,
        refuter_context_isolated: true,
        verdicts,
        dismissal_audit_trail: [],
      }),
      "utf8",
    );

    const res = await runWithSlowPipeReader(PASS3_SCRIPT, [
      "--run-dir",
      runDir,
      "--repo",
      repoDir,
      "--mode",
      "codebase",
      "--format",
      "json",
    ]);

    assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
    const byteLen = Buffer.byteLength(res.stdout, "utf8");
    assert.ok(byteLen > 128 * 1024, `expected >128 KB JSON stdout, got ${byteLen} bytes`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.status, "PASS");
    assert.equal(parsed.findings.length, findingCount);
    assert.equal(parsed.summary.confirmed_total, findingCount);
  });
});

test("pass3-verify-gate: large (>128 KB) piped JSON AND stderr diagnostic loop arrive untruncated on exit 5", async () => {
  await withTempDir("er-hard-pass3-pipe-err-", async (dir) => {
    const repoDir = join(dir, "repo");
    const runDir = join(dir, "run");
    const { baseSha } = initRepo(repoDir, {
      "AGENTS.md": "# Repo\n\n## Release status\n\n`pre-release`\n",
      "src/core.js": "export function compute(x) { return x + 1; }\n",
    });
    const headSha = baseSha;
    const headTreeOid = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, "pass0-inventory.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "pipe-err-1",
        head_sha: headSha,
        head_tree_oid: headTreeOid,
        release_status: "pre-release",
        policy_source: { basis: "head_standalone", ref: "HEAD", sha: headSha, defaulted_released: false },
      }),
      "utf8",
    );
    writeFileSync(
      join(runDir, "coverage-ledger.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "pipe-err-1",
        head_sha: headSha,
        head_tree_oid: headTreeOid,
        units: [],
      }),
      "utf8",
    );

    const errCount = 450;
    const longIdSuffix = "x".repeat(320);
    const findings = [];
    for (let i = 1; i <= errCount; i += 1) {
      findings.push({
        finding_id: `F-${String(i).padStart(4, "0")}-${longIdSuffix}`,
        unit_id: "file:src/core.js",
        invariant_id: "INV-ANCHOR",
        claim_only_summary: "Unanchored claim to force large stdout + stderr diagnostics.",
        anchors: [
          {
            path: "src/core.js",
            start_line: 1,
            end_line: 1,
            verbatim_lines: ["export function nonexistent_mismatch_line() { return 0; }"],
          },
        ],
      });
    }

    writeFileSync(
      join(runDir, "findings-and-receipts.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "pipe-err-1",
        head_sha: headSha,
        head_tree_oid: headTreeOid,
        premise_checks: [],
        findings,
        clean_receipts: [],
      }),
      "utf8",
    );
    writeFileSync(
      join(runDir, "refutation-report.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "pipe-err-1",
        head_sha: headSha,
        head_tree_oid: headTreeOid,
        refuter_context_isolated: true,
        verdicts: [],
        dismissal_audit_trail: [],
      }),
      "utf8",
    );

    const res = await runWithSlowPipeReader(PASS3_SCRIPT, [
      "--run-dir",
      runDir,
      "--repo",
      repoDir,
      "--mode",
      "codebase",
      "--format",
      "json",
    ]);

    assert.equal(res.status, 5, `expected exit 5, got ${res.status}`);
    const stdoutBytes = Buffer.byteLength(res.stdout, "utf8");
    const stderrBytes = Buffer.byteLength(res.stderr, "utf8");
    assert.ok(stdoutBytes > 128 * 1024, `expected >128 KB JSON stdout, got ${stdoutBytes} bytes`);
    assert.ok(stderrBytes > 128 * 1024, `expected >128 KB stderr diagnostics, got ${stderrBytes} bytes`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.status, "INVALID_ANCHOR_OR_VERDICT");
    assert.ok(
      parsed.anchor_and_verdict_errors.length >= errCount,
      `expected >=${errCount} anchor errors, got ${parsed.anchor_and_verdict_errors.length}`,
    );
    const stderrErrorLines = res.stderr
      .trimEnd()
      .split("\n")
      .filter((line) => line.startsWith("ERROR: "));
    assert.equal(
      stderrErrorLines.length,
      parsed.anchor_and_verdict_errors.length + parsed.gate_errors.length,
    );
  });
});

test("pass3-verify-gate: large (>128 KB) shard-collision stdout AND stderr loop arrive untruncated on exit 5", async () => {
  await withTempDir("er-hard-pass3-shard-pipe-", async (dir) => {
    const repoDir = join(dir, "repo");
    const runDir = join(dir, "run");
    const shardsDir = join(runDir, "shards");
    const { baseSha } = initRepo(repoDir, {
      "AGENTS.md": "# Repo\n\n## Release status\n\n`pre-release`\n",
      "src/core.js": "export function compute(x) { return x + 1; }\n",
    });
    const headSha = baseSha;
    const headTreeOid = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    mkdirSync(shardsDir, { recursive: true });
    const collisionCount = 450;
    const longPad = "c".repeat(300);
    const makeFindings = (workerLabel) =>
      Array.from({ length: collisionCount }, (_, idx) => ({
        finding_id: `DUP-${String(idx + 1).padStart(4, "0")}-${longPad}`,
        unit_id: "file:src/core.js",
        invariant_id: "INV-DUP",
        claim_only_summary: `Collision payload from ${workerLabel}`,
        anchors: [
          {
            path: "src/core.js",
            start_line: 1,
            end_line: 1,
            verbatim_lines: ["export function compute(x) { return x + 1; }"],
          },
        ],
      }));

    for (const workerId of ["worker-a", "worker-b"]) {
      writeFileSync(
        join(shardsDir, `${workerId}.json`),
        JSON.stringify({
          schema_version: "1.0",
          worker_id: workerId,
          head_sha: headSha,
          head_tree_oid: headTreeOid,
          findings: makeFindings(workerId),
          clean_receipts: [],
          premise_checks: [],
        }),
        "utf8",
      );
    }

    const res = await runWithSlowPipeReader(PASS3_SCRIPT, [
      "--run-dir",
      runDir,
      "--repo",
      repoDir,
      "--mode",
      "codebase",
      "--merge-shards",
      "--format",
      "json",
    ]);

    assert.equal(res.status, 5, `expected exit 5 on shard collisions, got ${res.status}`);
    const stdoutBytes = Buffer.byteLength(res.stdout, "utf8");
    const stderrBytes = Buffer.byteLength(res.stderr, "utf8");
    assert.ok(stdoutBytes > 128 * 1024, `expected >128 KB JSON stdout, got ${stdoutBytes} bytes`);
    assert.ok(stderrBytes > 128 * 1024, `expected >128 KB stderr diagnostics, got ${stderrBytes} bytes`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.status, "INVALID_ANCHOR_OR_VERDICT");
    assert.equal(parsed.anchor_and_verdict_errors.length, collisionCount);
    const stderrErrorLines = res.stderr
      .trimEnd()
      .split("\n")
      .filter((line) => line.startsWith("ERROR: "));
    assert.equal(stderrErrorLines.length, collisionCount);
  });
});

test("pass0-ledger: piped JSON stdout and --help flush cleanly under slow reader", async () => {
  await withTempDir("er-hard-pass0-pipe-", async (dir) => {
    const repoDir = join(dir, "repo");
    const outDir = join(dir, "out");
    initRepo(repoDir, {
      "AGENTS.md": "# Repo\n\n## Release status\n\n`pre-release`\n",
      "src/app.js": "export const answer = 42;\n",
    });

    const helpRes = await runWithSlowPipeReader(PASS0_SCRIPT, ["--help"]);
    assert.equal(helpRes.status, 0, helpRes.stderr);
    assert.match(helpRes.stdout, /Usage: pass0-ledger\.mjs/);

    const res = await runWithSlowPipeReader(PASS0_SCRIPT, [
      "--repo",
      repoDir,
      "--out-dir",
      outDir,
      "--format",
      "json",
    ]);
    assert.equal(res.status, 0, res.stderr);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.release_status, "pre-release");
    assert.equal(parsed.counts.tracked_files, 2);
  });
});

function runSync(scriptPath, args, { cwd = REPO_ROOT } = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    env: cleanGitEnv(),
    encoding: "utf8",
  });
}

const OPTION_SHAPED_REFS = [
  "--show-toplevel",
  "--all",
  "--default=HEAD",
  "--is-inside-work-tree",
  "-n",
  "--abbrev-ref=strict",
];

test("option-shaped CLI refs fail closed across diff-intake-and-route, pass0-ledger, and pass3-verify-gate without leaking git flag output", async () => {
  await withTempDir("er-hard-opt-refs-", async (dir) => {
    const repoDir = join(dir, "repo");
    const runDir = join(dir, "run");
    const { baseSha } = initRepo(repoDir, {
      "AGENTS.md": "# Repo\n\n## Release status\n\n`pre-release`\n",
      "src/app.js": "export const value = 1;\n",
    });
    const headTreeOid = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, "pass0-inventory.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "opt-ref-1",
        head_sha: baseSha,
        head_tree_oid: headTreeOid,
        release_status: "pre-release",
        policy_source: { basis: "head_standalone", ref: "HEAD", sha: baseSha, defaulted_released: false },
      }),
      "utf8",
    );
    writeFileSync(
      join(runDir, "coverage-ledger.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "opt-ref-1",
        head_sha: baseSha,
        head_tree_oid: headTreeOid,
        units: [],
      }),
      "utf8",
    );
    writeFileSync(
      join(runDir, "findings-and-receipts.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "opt-ref-1",
        head_sha: baseSha,
        head_tree_oid: headTreeOid,
        premise_checks: [],
        findings: [],
        clean_receipts: [],
      }),
      "utf8",
    );
    writeFileSync(
      join(runDir, "refutation-report.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "opt-ref-1",
        head_sha: baseSha,
        head_tree_oid: headTreeOid,
        refuter_context_isolated: true,
        verdicts: [],
      }),
      "utf8",
    );

    const assertRejectedOptionRef = (label, res) => {
      assert.equal(
        res.status,
        2,
        `[${label}] expected exit 2 on option-shaped ref, got ${res.status}: stdout=${res.stdout} stderr=${res.stderr}`,
      );
      assert.equal(res.stdout, "", `[${label}] stdout must stay empty on rejected option-shaped ref`);
      assert.match(res.stderr, /invalid .*ref/i, `[${label}] expected invalid ref error on stderr, got: ${res.stderr}`);
      assert.equal(
        res.stderr.includes(repoDir),
        false,
        `[${label}] must not leak --show-toplevel repo path in stderr`,
      );
      assert.equal(
        /unknown mode for --abbrev-ref/i.test(res.stderr),
        false,
        `[${label}] must not let git parse ref as option flag`,
      );
    };

    for (const badRef of OPTION_SHAPED_REFS) {
      // 1. diff-intake-and-route: --base and --head
      assertRejectedOptionRef(
        `diff-intake --base=${badRef}`,
        runSync(DIFF_INTAKE_SCRIPT, [
          "--repo",
          repoDir,
          `--base=${badRef}`,
          "--head",
          "HEAD",
          "--out-dir",
          join(dir, "out-intake-base"),
          "--format",
          "json",
        ]),
      );
      assertRejectedOptionRef(
        `diff-intake --head=${badRef}`,
        runSync(DIFF_INTAKE_SCRIPT, [
          "--repo",
          repoDir,
          "--base",
          "origin/main",
          `--head=${badRef}`,
          "--out-dir",
          join(dir, "out-intake-head"),
          "--format",
          "json",
        ]),
      );

      // 2. pass0-ledger: --base, --head-sha, and --head
      assertRejectedOptionRef(
        `pass0 --base=${badRef}`,
        runSync(PASS0_SCRIPT, [
          "--repo",
          repoDir,
          `--base=${badRef}`,
          "--out-dir",
          join(dir, "out-pass0-base"),
          "--format",
          "json",
        ]),
      );
      assertRejectedOptionRef(
        `pass0 --head-sha=${badRef}`,
        runSync(PASS0_SCRIPT, [
          "--repo",
          repoDir,
          `--head-sha=${badRef}`,
          "--out-dir",
          join(dir, "out-pass0-headsha"),
          "--format",
          "json",
        ]),
      );
      assertRejectedOptionRef(
        `pass0 --head=${badRef}`,
        runSync(PASS0_SCRIPT, [
          "--repo",
          repoDir,
          `--head=${badRef}`,
          "--out-dir",
          join(dir, "out-pass0-head"),
          "--format",
          "json",
        ]),
      );

      // 3. pass3-verify-gate: --base and --expected-delete-sha
      assertRejectedOptionRef(
        `pass3 --base=${badRef}`,
        runSync(PASS3_SCRIPT, [
          "--run-dir",
          runDir,
          "--repo",
          repoDir,
          "--mode",
          "codebase",
          `--base=${badRef}`,
          "--format",
          "json",
        ]),
      );
      assertRejectedOptionRef(
        `pass3 --expected-delete-sha=${badRef}`,
        runSync(PASS3_SCRIPT, [
          "--run-dir",
          runDir,
          "--repo",
          repoDir,
          "--mode",
          "codebase",
          `--expected-delete-sha=${badRef}`,
          "--format",
          "json",
        ]),
      );
    }
  });
});

test("merge-base flag-injection via tampered artifact base_sha (--octopus / --fork-point) fails closed in pass3-verify-gate and pass0-ledger", async () => {
  await withTempDir("er-hard-mb-inject-", async (dir) => {
    const repoDir = join(dir, "repo");
    initRepo(repoDir, {
      "AGENTS.md": "# Repo\n\n## Release status\n\n`pre-release`\n",
      "src/keep.js": "export const keep = 1;\n",
      "src/legacy-guard.js": "export function enforcePolicy(x) { return x > 0; }\n",
    });

    // PR deletes src/legacy-guard.js without declaring it.
    git(repoDir, ["checkout", "-b", "pr/delete-guard"]);
    git(repoDir, ["rm", "src/legacy-guard.js"]);
    git(repoDir, ["commit", "-m", "refactor: delete legacy guard"], "2026-12-08T10:10:00Z");
    const headSha = git(repoDir, ["rev-parse", "HEAD"]);
    const headTreeOid = git(repoDir, ["rev-parse", "HEAD^{tree}"]);

    for (const injectedFlag of ["--octopus", "--fork-point", "--all"]) {
      // 1. pass3-verify-gate --mode pr with tampered intake-route.json base_sha=<flag> & merge_base_sha=headSha
      const prRunDir = join(dir, `pr-run-${injectedFlag.replaceAll("-", "")}`);
      mkdirSync(prRunDir, { recursive: true });
      writeFileSync(
        join(prRunDir, "intake-route.json"),
        JSON.stringify({
          schema_version: "1.0",
          run_id: "mb-pr-1",
          head_sha: headSha,
          head_tree_oid: headTreeOid,
          base_ref: "origin/main",
          base_sha: injectedFlag,
          merge_base_sha: headSha,
          tier: "T0",
          files: [],
          release_status: "pre-release",
          policy_source: { basis: "base_ref", ref: "origin/main", sha: headSha, defaulted_released: false },
        }),
        "utf8",
      );
      writeFileSync(
        join(prRunDir, "findings-and-receipts.json"),
        JSON.stringify({
          schema_version: "1.0",
          run_id: "mb-pr-1",
          head_sha: headSha,
          head_tree_oid: headTreeOid,
          premise_checks: [],
          findings: [],
          clean_receipts: [],
        }),
        "utf8",
      );
      writeFileSync(
        join(prRunDir, "refutation-report.json"),
        JSON.stringify({
          schema_version: "1.0",
          run_id: "mb-pr-1",
          head_sha: headSha,
          head_tree_oid: headTreeOid,
          refuter_context_isolated: true,
          verdicts: [],
        }),
        "utf8",
      );

      const prRes = runSync(PASS3_SCRIPT, [
        "--run-dir",
        prRunDir,
        "--repo",
        repoDir,
        "--mode",
        "pr",
        "--format",
        "json",
      ]);
      assert.equal(
        prRes.status,
        2,
        `[pass3 pr ${injectedFlag}] tampered base_sha must fail closed with exit 2, got ${prRes.status}: stdout=${prRes.stdout} stderr=${prRes.stderr}`,
      );
      assert.equal(
        existsSync(join(prRunDir, "pass3-gate-receipt.json")),
        false,
        `[pass3 pr ${injectedFlag}] must not write pass3-gate-receipt.json`,
      );

      // 2. pass3-verify-gate --mode untangle with tampered pass0-inventory.json base_sha=<flag> (no merge_base_sha)
      const untangleRunDir = join(dir, `untangle-run-${injectedFlag.replaceAll("-", "")}`);
      mkdirSync(untangleRunDir, { recursive: true });
      writeFileSync(
        join(untangleRunDir, "pass0-inventory.json"),
        JSON.stringify({
          schema_version: "1.0",
          run_id: "mb-ut-1",
          head_sha: headSha,
          head_tree_oid: headTreeOid,
          base_sha: injectedFlag,
          release_status: "pre-release",
          policy_source: { basis: "base_ref", ref: "origin/main", sha: headSha, defaulted_released: false },
        }),
        "utf8",
      );
      writeFileSync(
        join(untangleRunDir, "coverage-ledger.json"),
        JSON.stringify({
          schema_version: "1.0",
          run_id: "mb-ut-1",
          head_sha: headSha,
          head_tree_oid: headTreeOid,
          units: [],
        }),
        "utf8",
      );
      writeFileSync(
        join(untangleRunDir, "findings-and-receipts.json"),
        JSON.stringify({
          schema_version: "1.0",
          run_id: "mb-ut-1",
          head_sha: headSha,
          head_tree_oid: headTreeOid,
          premise_checks: [],
          findings: [],
          clean_receipts: [],
        }),
        "utf8",
      );
      writeFileSync(
        join(untangleRunDir, "refutation-report.json"),
        JSON.stringify({
          schema_version: "1.0",
          run_id: "mb-ut-1",
          head_sha: headSha,
          head_tree_oid: headTreeOid,
          refuter_context_isolated: true,
          verdicts: [],
        }),
        "utf8",
      );

      const utRes = runSync(PASS3_SCRIPT, [
        "--run-dir",
        untangleRunDir,
        "--repo",
        repoDir,
        "--mode",
        "untangle",
        "--format",
        "json",
      ]);
      assert.equal(
        utRes.status,
        2,
        `[pass3 untangle ${injectedFlag}] tampered inventory base_sha must fail closed with exit 2, got ${utRes.status}: stdout=${utRes.stdout} stderr=${utRes.stderr}`,
      );
      assert.equal(
        existsSync(join(untangleRunDir, "pass3-gate-receipt.json")),
        false,
        `[pass3 untangle ${injectedFlag}] must not write pass3-gate-receipt.json`,
      );

      // 3. pass0-ledger with tampered intake-route.json base_sha=<flag> (no merge_base_sha)
      const p0OutDir = join(dir, `pass0-run-${injectedFlag.replaceAll("-", "")}`);
      mkdirSync(p0OutDir, { recursive: true });
      const badIntakePath = join(p0OutDir, "intake-route.json");
      writeFileSync(
        badIntakePath,
        JSON.stringify({
          schema_version: "1.0",
          head_sha: headSha,
          head_tree_oid: headTreeOid,
          base_ref: "origin/main",
          base_sha: injectedFlag,
        }),
        "utf8",
      );
      const p0Res = runSync(PASS0_SCRIPT, [
        "--repo",
        repoDir,
        "--intake",
        badIntakePath,
        "--out-dir",
        p0OutDir,
        "--format",
        "json",
      ]);
      assert.equal(
        p0Res.status,
        2,
        `[pass0 ${injectedFlag}] tampered intake base_sha must fail closed with exit 2, got ${p0Res.status}: stdout=${p0Res.stdout} stderr=${p0Res.stderr}`,
      );
    }
  });
});

test("idiomatic valid refs (branches, hyphenated branches, tags, full/short SHAs, HEAD~1) succeed cleanly across all 3 scripts", async () => {
  await withTempDir("er-hard-valid-refs-", async (dir) => {
    const repoDir = join(dir, "repo");
    const { baseSha } = initRepo(repoDir, {
      "AGENTS.md": "# Repo\n\n## Release status\n\n`pre-release`\n",
      "src/app.js": "export function run() { return 1; }\n",
    });

    // Create hyphenated branch, lightweight tag, and annotated tag on base commit
    git(repoDir, ["branch", "release/base-v1"]);
    git(repoDir, ["tag", "v1.0.0-light"]);
    git(repoDir, ["tag", "-a", "v1.0.0-ann", "-m", "Annotated release tag"]);

    // Create PR commit on hyphenated feature branch
    git(repoDir, ["checkout", "-b", "feat/hardening-check"]);
    writeTree(repoDir, {
      "src/app.js": "export function run() { return 2; }\n",
    });
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: update return value"], "2026-12-08T10:15:00Z");
    const headSha = git(repoDir, ["rev-parse", "HEAD"]);
    const headTreeOid = git(repoDir, ["rev-parse", "HEAD^{tree}"]);
    const shortBaseSha = baseSha.slice(0, 10);
    const shortHeadSha = headSha.slice(0, 10);

    const validBaseRefs = [
      "origin/main",
      "release/base-v1",
      "v1.0.0-light",
      "v1.0.0-ann",
      baseSha,
      shortBaseSha,
      "HEAD~1",
    ];
    const validHeadRefs = ["HEAD", "feat/hardening-check", headSha, shortHeadSha];

    // 1. diff-intake-and-route positive controls
    for (let i = 0; i < validBaseRefs.length; i += 1) {
      const baseRef = validBaseRefs[i];
      const headRef = validHeadRefs[i % validHeadRefs.length];
      const outDir = join(dir, `intake-ok-${i}`);
      const res = runSync(DIFF_INTAKE_SCRIPT, [
        "--repo",
        repoDir,
        "--base",
        baseRef,
        "--head",
        headRef,
        "--out-dir",
        outDir,
        "--format",
        "json",
      ]);
      assert.equal(
        res.status,
        0,
        `[diff-intake base=${baseRef} head=${headRef}] expected exit 0, got ${res.status}: ${res.stderr}`,
      );
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.base_sha, baseSha);
      assert.equal(parsed.head_sha, headSha);
      assert.equal(parsed.merge_base_sha, baseSha);
      assert.equal(parsed.files.length, 1);
      assert.equal(parsed.files[0].path, "src/app.js");
    }

    // 2. pass0-ledger positive controls (annotated tag --base + short SHA --head-sha)
    const p0Out = join(dir, "pass0-ok");
    const p0Res = runSync(PASS0_SCRIPT, [
      "--repo",
      repoDir,
      "--base",
      "v1.0.0-ann",
      "--head-sha",
      shortHeadSha,
      "--out-dir",
      p0Out,
      "--format",
      "json",
    ]);
    assert.equal(p0Res.status, 0, `[pass0 valid refs] expected exit 0, got ${p0Res.status}: ${p0Res.stderr}`);
    const p0Parsed = JSON.parse(p0Res.stdout);
    assert.equal(p0Parsed.head_sha, headSha);
    assert.equal(p0Parsed.release_status, "pre-release");

    // 3. pass3-verify-gate positive controls (branch/tag --base + short SHA --expected-delete-sha)
    const p3Dir = join(dir, "pass3-ok");
    mkdirSync(p3Dir, { recursive: true });
    writeFileSync(
      join(p3Dir, "pass0-inventory.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "valid-ref-1",
        head_sha: headSha,
        head_tree_oid: headTreeOid,
        release_status: "pre-release",
        policy_source: { basis: "base_ref", ref: "release/base-v1", sha: baseSha, defaulted_released: false },
      }),
      "utf8",
    );
    writeFileSync(
      join(p3Dir, "coverage-ledger.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "valid-ref-1",
        head_sha: headSha,
        head_tree_oid: headTreeOid,
        units: [
          {
            unit_id: "file:src/app.js",
            unit_kind: "file",
            tier: "T1_HOTSPOT",
            status: "INSPECTED_CLEAN",
            finding_ids: [],
            clean_receipt_ids: ["CR-APP-1"],
          },
        ],
      }),
      "utf8",
    );
    writeFileSync(
      join(p3Dir, "findings-and-receipts.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "valid-ref-1",
        head_sha: headSha,
        head_tree_oid: headTreeOid,
        premise_checks: [],
        findings: [],
        clean_receipts: [
          {
            receipt_id: "CR-APP-1",
            unit_id: "file:src/app.js",
            tier: "T1_HOTSPOT",
            security_or_concurrency: false,
            invariant_id: "RETURN-VALUE-CHECK",
            guard_anchor: {
              path: "src/app.js",
              start_line: 1,
              end_line: 1,
              verbatim_lines: ["export function run() { return 2; }"],
            },
            adversarial_scenario_checked: "Caller invokes run() and expects updated return value 2.",
            why_guard_holds: "src/app.js line 1 explicitly returns 2 with no hidden fallback path.",
            runtime_assumptions: [],
          },
        ],
      }),
      "utf8",
    );
    writeFileSync(
      join(p3Dir, "refutation-report.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "valid-ref-1",
        head_sha: headSha,
        head_tree_oid: headTreeOid,
        refuter_context_isolated: true,
        verdicts: [],
        clean_receipt_spot_audits: [{ receipt_id: "CR-APP-1", spot_audit_status: "VALID" }],
      }),
      "utf8",
    );

    for (const [baseRef, expRef] of [
      ["release/base-v1", shortHeadSha],
      ["v1.0.0-ann", headSha],
      [shortBaseSha, "feat/hardening-check"],
    ]) {
      const p3Res = runSync(PASS3_SCRIPT, [
        "--run-dir",
        p3Dir,
        "--repo",
        repoDir,
        "--mode",
        "codebase",
        "--base",
        baseRef,
        "--expected-delete-sha",
        expRef,
        "--format",
        "json",
      ]);
      assert.equal(
        p3Res.status,
        0,
        `[pass3 base=${baseRef} exp=${expRef}] expected exit 0, got ${p3Res.status}: ${p3Res.stdout} ${p3Res.stderr}`,
      );
      const p3Parsed = JSON.parse(p3Res.stdout);
      assert.equal(p3Parsed.status, "PASS");
      assert.equal(p3Parsed.base_sha, baseSha);
      assert.equal(p3Parsed.merge_base_sha, baseSha);
      assert.equal(p3Parsed.head_sha, headSha);
    }
  });
});

test("diff-intake-and-route: early stdout pipe close (EPIPE) does not crash with unhandled exception", async () => {
  await withTempDir("er-hard-epipe-", async (dir) => {
    const repoDir = join(dir, "repo");
    const outDir = join(dir, "out");
    initRepo(repoDir, {
      "AGENTS.md": "# Repo\n\n## Release status\n\n`pre-release`\n",
      "README.md": "baseline\n",
    });

    git(repoDir, ["checkout", "-b", "pr/epipe-large"]);
    const prFiles = {};
    for (let i = 0; i < 650; i += 1) {
      const idx = String(i).padStart(4, "0");
      prFiles[`src/epipe-group-${idx.slice(0, 2)}/component-epipe-probe-${idx}.js`] = "";
    }
    writeTree(repoDir, prFiles);
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: large epipe probe"], "2026-12-08T10:20:00Z");

    const res = await new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(
        process.execPath,
        [
          DIFF_INTAKE_SCRIPT,
          "--repo",
          repoDir,
          "--base",
          "origin/main",
          "--head",
          "HEAD",
          "--out-dir",
          outDir,
          "--format",
          "json",
        ],
        {
          cwd: REPO_ROOT,
          env: cleanGitEnv(),
          stdio: ["ignore", "pipe", "pipe"],
        },
      );

      const stderrChunks = [];
      let closedEarly = false;
      child.stdout.on("data", () => {
        if (!closedEarly) {
          closedEarly = true;
          child.stdout.destroy();
        }
      });
      child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
      child.on("error", rejectPromise);
      child.on("close", (code, signal) => {
        resolvePromise({
          status: code,
          signal,
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
        });
      });
    });

    assert.equal(res.status, 0, `expected graceful exit 0 on EPIPE, got ${res.status} (signal=${res.signal}): ${res.stderr}`);
    assert.equal(res.stderr, "", `expected zero uncaught EPIPE stack trace on stderr, got: ${res.stderr}`);
  });
});
