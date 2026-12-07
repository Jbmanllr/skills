#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { constants as osConstants, hostname, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  WORKLOAD_PROFILES,
  checkFreeDiskGb,
  checkGitHooksIntegrity,
  computeWorkers,
  evaluatePreflight,
  handlePreflightMode,
  handleProbeMode,
  handleWorkersForMode,
  inspectGitCleanTree,
  isBinaryOnPath,
  isCriticalPressure,
  isMainModule,
  isPathInsideDir,
  isPidAlive,
  isProcessGroupAlive,
  listDirtyPaths,
  normalizeRepoPath,
  parseLinuxCgroup,
  parseMacVmStat,
  parseStrictNumber,
  probeHostResources,
  readLinuxCgroupTree,
  runGit,
  sanitizedEnv,
  sleep,
} from "./gate-probe.mjs";
import {
  DEFAULT_STAMP_TTL_SEC,
  VALID_PARSERS,
  VALID_REGIMES,
  VALID_STAGE1_RUNNERS,
  buildStage1Plan,
  canReuseStep,
  computeDefaultHostFingerprint,
  computeLptShards,
  computeProofStampKey,
  computeWorkingTreeDigest,
  evaluateFailFast,
  evaluateStage1Exit,
  evaluateStepReuse,
  handleResumePlanMode,
  handleShardJunitsMode,
  handleShardPlanMode,
  handleUpdateDurationsMode,
  isPytestLastFailedCacheNonEmpty,
  loadGateState,
  parseJunitXml,
  persistGateStepState,
  resolveCommandArgv,
  resolveStateFilePath,
  runPlanMode,
  splitCommandArgs,
  updateDurationEwma,
  validateProofStamp,
  verifyShardCompleteness,
  withGateStateLock,
  writeFileAtomic,
} from "./gate-resume.mjs";

export {
  WORKLOAD_PROFILES,
  buildStage1Plan,
  canReuseStep,
  computeDefaultHostFingerprint,
  computeLptShards,
  computeProofStampKey,
  computeWorkers,
  computeWorkingTreeDigest,
  evaluateFailFast,
  evaluatePreflight,
  evaluateStage1Exit,
  evaluateStepReuse,
  isCriticalPressure,
  isPytestLastFailedCacheNonEmpty,
  loadGateState,
  parseExecutedTests,
  parseGoTests,
  parseJunitXml,
  parseLinuxCgroup,
  parseMacVmStat,
  parsePlaywrightTests,
  probeHostResources,
  readLinuxCgroupTree,
  signalExitCode,
  updateDurationEwma,
  validateProofStamp,
  verifyShardCompleteness,
  withGateStateLock,
};

const HELP_TEXT = `Usage:
  Execution mode:
    node skills/harness-gating/scripts/harness-gate.mjs --cmd <command> [options]

  Probe & Adaptive Workers mode (delegates to gate-probe.mjs):
    node skills/harness-gating/scripts/harness-gate.mjs --probe [--sample-sec 0|1] [options]
    node skills/harness-gating/scripts/harness-gate.mjs --workers-for <profile> [options]

  Preflight mode (delegates to gate-probe.mjs):
    node skills/harness-gating/scripts/harness-gate.mjs --preflight [options]

  Plan & 2-Stage Resume mode (delegates resume/sharding to gate-resume.mjs):
    node skills/harness-gating/scripts/harness-gate.mjs --plan [options]
    node skills/harness-gating/scripts/harness-gate.mjs --resume-plan [--state-file <path>] [options]

  LPT Sharding & Duration EWMA mode (delegates to gate-resume.mjs):
    node skills/harness-gating/scripts/harness-gate.mjs --shard-plan --tests-file <path> --shards <K> [options]
    node skills/harness-gating/scripts/harness-gate.mjs --tests-file <path> --shard-junits <csv> [options]
    node skills/harness-gating/scripts/harness-gate.mjs --update-durations --durations-file <path> --shard-junits <csv> [options]

Cross-OS test execution wrapper, adaptive CPU/RAM/cgroup sizing, fast preflight,
2-stage post-fix resume, 3-regime fail-fast, LPT sharding with stale-key pruning,
atomic heavy-slot lock, hook integrity guard, coverage drop floor, baseline test
lock, and unconditional process-group teardown.

Execution Options:
  --cmd <command>                 Command to execute (required in execution mode)
  --shell                         Run via bash -euo pipefail -c (fails closed if bash missing)
  --repo <dir>                    Repository / working directory (default: cwd)
  --log-dir <dir>                 Directory for full stdout/stderr logs
  --min-tests <n>                 Minimum executed tests required (default: 1)
  --parser <kind>                 auto|node|vitest|jest|playwright|pytest|nextest|go|swift|none (default: auto)
  --baseline-coverage <pct>       Baseline line coverage percentage (0-100)
  --coverage-file <path>          Path to lcov.info, coverage-summary.json, or cobertura XML
  --max-drop-pp <n>               Max allowed coverage drop in percentage points (default: 2.5, max: 5.0)
  --lock-tests-from <sha>         Git baseline SHA for read-only locked test check
  --lock-test-paths <csv>         Comma-separated repo-relative paths locked since --lock-tests-from
  --check-hooks                   Verify core.hooksPath is not redirected to /dev/null or missing dir
  --heavy-slot                    Serialize execution behind an atomic cross-OS lockdir + disk floor
  --slot-name <name>              Heavy-slot lock name (default: default)
  --slot-timeout-sec <n>          Max seconds to wait for heavy-slot lock (default: 60)
  --min-disk-gb <n>               Minimum free disk space in GiB (default: 5)
  --timeout-sec <n>               Wall-clock command timeout in seconds (default: 600)
  --drain-ms <n>                  Graceful signal drain before SIGKILL in ms (default: 1000, rec: 800-2000)
  --stamp-dir <dir>               Directory to write composite HEAD^{tree} pass stamp on clean exit 0
  --stamp-ttl-sec <n>             Pass stamp freshness TTL in seconds (default: 86400)
  --state-file <path>             Atomic .gate-state.json path for 2-stage resume persistence
  --step-id <id>                  Logical step identifier for .gate-state.json caching
  --step-inputs <csv>             Comma-separated working-tree input paths (empty/unmapped fails open)
  --retried                       Mark step as retried (blocks Stage 2 cache reuse)
  --stochastic                    Mark step as stochastic (blocks cross-commit Stage 2 reuse)
  --junit-file <path>             JUnit XML report path to record failed test IDs in state
  --runner <name>                 auto|vitest|playwright|jest|nextest|pytest|go|xcodebuild
  --regime <kind>                 Fail-fast regime: preflight | local | ci
  --max-failures <n>              CI regime circuit-breaker failure threshold (default: 15)
  --max-failed-pkgs <n>           CI regime circuit-breaker package threshold (default: 3)
  --format <fmt>                  json | text (default: json)

Probe, Workers & Preflight Options:
  --probe                         Probe host/container CPU, RAM, cgroup v2, PSI, FD limit, and disk
  --workers-for <profile>         Compute dynamic W for: unit|ts-build|browser-unit|e2e-browser|pg-integration|rust-nextest|ios-sim
  --sample-sec <0|1>              Telemetry sample window in seconds (default: 0 for <100ms probe)
  --other-slots <n>               Number of active co-tenant heavy slots (default: 0)
  --max-connections <n>           Database max_connections budget for pg-integration profile
  --pool-max <n>                  Per-worker DB pool max for pg-integration profile
  --preflight                     Run <3s infra admission check (disk, pressure, FD warn, env, bins, tree, hooks)
  --require-bins <csv>            Comma-separated executables required on PATH in --preflight
  --check-clean                   Require clean git working tree in --preflight

Plan & Resume Options:
  --plan                          Compute fail-open diff scope and HEAD^{tree} / Stage 2 resume status
  --resume-plan                   Emit Stage 1 failed-first runner commands from .gate-state.json
  --base <ref>                    Base git ref for changed-file diff
  --config <path>                 Optional .gate-plan.json config path
  --resume                        Check --stamp-dir and/or --state-file for reuse status
  --vitest-version <semver>       Installed Vitest version (enables --last-failed on >= 5.1 with --vitest-cache)
  --vitest-cache                  Indicate Vitest failure cache is present
  --last-failed-file <path>       Playwright last-run JSON file (verified non-empty before --last-failed)

LPT Sharding & Duration EWMA Options:
  --shard-plan, --lpt-plan        Build balanced Graham LPT shards with break-even gate
  --shards <K>                    Requested shard count (positive integer, default: 1)
  --durations-file <path>         JSON file storing per-test duration history and miss counts
  --tests-file <path>             Newline-delimited or JSON array file of planned/active test IDs
  --boot-sec <n>                  Per-shard boot overhead in seconds for 2*K*boot break-even check (default: 0)
  --update-durations              Update durations file via clamped EWMA with stale-key pruning
  --shard-junits <csv>            Comma-separated JUnit XML files for completeness check and/or duration update
  --full-run                      Mark duration update as a full suite run (prunes missing keys immediately)
  --stalled                       Mark run as stalled (skips EWMA update to prevent outlier poisoning)
  --critical-pressure             Mark run as under critical pressure (skips EWMA update)
  --run-exit-code <n>             Suite exit code for --update-durations guard (default: 0)
  -h, --help                      Show this help and exit 0

Exit codes:
  0    Pass
  1    Wrapped command failed, shard mismatch, or runtime error
  2    Usage or parse error
  7    Executed test count below --min-tests
  8    Coverage drop exceeded --max-drop-pp
  9    Locked baseline test modified
  11   Tampered or invalid core.hooksPath
  75   Infra/admission failure (heavy-slot busy, low disk, critical pressure, preflight fault)
  124  Command wall-clock timeout exceeded
  129  Terminated by SIGHUP after process-group teardown
  130  Terminated by SIGINT / SIGBREAK after process-group teardown
  143  Terminated by SIGTERM after process-group teardown
`;

const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_DRAIN_MS = 600_000;
const MAX_TIMEOUT_SEC = Math.floor(MAX_TIMEOUT_MS / 1000);
const DEFAULT_DRAIN_MS = 1000;

function resolveBashPath() {
  if (existsSync("/bin/bash")) return "/bin/bash";
  if (existsSync("/usr/bin/bash")) return "/usr/bin/bash";
  const probe = spawnSync("bash", ["--version"], { encoding: "utf8", env: sanitizedEnv() });
  if (probe.status === 0) return "bash";
  return null;
}

// ============================================================================
// Pre-flight checks: locked baseline tests & heavy-slot lock
// ============================================================================

function checkLockedBaselineTests(repoDir, baseSha, pathsCsv) {
  const verify = runGit(repoDir, ["rev-parse", "--verify", baseSha]);
  if (verify.status !== 0) {
    throw new Error(`Invalid --lock-tests-from ref "${baseSha}": ${verify.stderr.trim()}`);
  }
  const lockedPaths = pathsCsv
    .split(",")
    .map(normalizeRepoPath)
    .filter(Boolean);
  if (lockedPaths.length === 0) {
    throw new Error("--lock-test-paths must contain at least one path");
  }

  const changed = new Set();
  for (const args of [
    ["diff", "--name-only", `${baseSha}..HEAD`],
    ["diff", "--name-only", baseSha],
    ["ls-files", "--others", "--exclude-standard"],
  ]) {
    const res = runGit(repoDir, args);
    if (res.status === 0) {
      for (const line of res.stdout.split(/\r?\n/)) {
        const norm = normalizeRepoPath(line);
        if (norm) changed.add(norm);
      }
    }
  }

  const modified = [];
  for (const locked of lockedPaths) {
    if (locked.endsWith("/")) {
      for (const ch of changed) {
        if (ch.startsWith(locked)) {
          modified.push(ch);
        }
      }
    } else if (changed.has(locked)) {
      modified.push(locked);
    }
  }

  const uniqueModified = [...new Set(modified)].sort();
  return {
    ok: uniqueModified.length === 0,
    baselineSha: verify.stdout.trim(),
    lockedPaths,
    modified: uniqueModified,
  };
}

async function acquireHeavySlot(params) {
  const { repoDir, slotName, slotTimeoutSec, minDiskGb } = params;
  const freeDiskGb = checkFreeDiskGb(repoDir);
  if (freeDiskGb < minDiskGb) {
    return {
      acquired: false,
      reason: "disk_below_floor",
      freeDiskGb,
      minDiskGb,
      slotName,
      lockDir: null,
      staleLockReclaimed: false,
      holder: null,
    };
  }

  const safeSlot = slotName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const lockDir = join(tmpdir(), `harness-gate-slot-${safeSlot}.lock`);
  const ownerPath = join(lockDir, "owner.json");
  const deadline = Date.now() + slotTimeoutSec * 1000;
  let staleLockReclaimed = false;
  let reclaimSeq = 0;
  let lastProgressAt = 0;
  let lastHolder = null;

  const readOwnerRecord = (dirPath) => {
    const recordPath = join(dirPath, "owner.json");
    if (!existsSync(recordPath)) return null;
    try {
      return JSON.parse(readFileSync(recordPath, "utf8"));
    } catch {
      return null;
    }
  };

  while (true) {
    try {
      mkdirSync(lockDir);
      const ownerRecord = {
        pid: process.pid,
        hostname: hostname(),
        startedAt: new Date().toISOString(),
      };
      writeFileAtomic(ownerPath, `${JSON.stringify(ownerRecord, null, 2)}\n`);
      return {
        acquired: true,
        reason: null,
        freeDiskGb,
        minDiskGb,
        slotName: safeSlot,
        lockDir,
        staleLockReclaimed,
        holder: ownerRecord,
      };
    } catch (err) {
      if (!err || err.code !== "EEXIST") {
        throw err;
      }

      // Capture lock inode before inspecting holder to prevent ABA reclamation races
      let observedIno = null;
      try {
        observedIno = statSync(lockDir, { bigint: true }).ino;
      } catch (statErr) {
        if (statErr && statErr.code === "ENOENT" && Date.now() < deadline) {
          continue;
        }
      }

      // Inspect lock holder for stale PID reclamation
      const holder = readOwnerRecord(lockDir);
      lastHolder = holder;

      if (
        holder &&
        typeof holder.hostname === "string" &&
        holder.hostname === hostname() &&
        Number.isInteger(holder.pid) &&
        !isPidAlive(holder.pid)
      ) {
        const guardKey = `${holder.pid}-${observedIno ?? 0n}`;
        const claimGuardDir = `${lockDir}.reclaim-guard-${guardKey}`;
        let guardAcquired = false;
        try {
          mkdirSync(claimGuardDir);
          guardAcquired = true;
        } catch (guardErr) {
          if (guardErr && guardErr.code === "EEXIST") {
            // Reclaim abandoned guard directory only if older than 5s
            try {
              const guardStat = statSync(claimGuardDir);
              if (Date.now() - guardStat.mtimeMs > 5000) {
                rmSync(claimGuardDir, { recursive: true, force: true });
              }
            } catch {
              // Guard already removed by winner
            }
          } else if (
            guardErr &&
            guardErr.code !== "ENOENT" &&
            guardErr.code !== "EACCES" &&
            guardErr.code !== "EPERM"
          ) {
            throw guardErr;
          }
        }

        if (guardAcquired) {
          let reclaimedNow = false;
          let lockVanished = false;
          try {
            let currentIno = null;
            try {
              currentIno = statSync(lockDir, { bigint: true }).ino;
            } catch (reStatErr) {
              if (reStatErr && reStatErr.code === "ENOENT") {
                lockVanished = true;
              }
            }
            const currentHolder = lockVanished ? null : readOwnerRecord(lockDir);
            const stillSameStaleLock =
              !lockVanished &&
              (observedIno === null || observedIno === 0n || currentIno === observedIno) &&
              currentHolder &&
              currentHolder.hostname === holder.hostname &&
              currentHolder.pid === holder.pid &&
              currentHolder.startedAt === holder.startedAt &&
              !isPidAlive(currentHolder.pid);

            if (stillSameStaleLock) {
              reclaimSeq += 1;
              const reclaimDir = `${lockDir}.reclaim-${process.pid}-${Date.now()}-${reclaimSeq}`;
              let renamed = false;
              try {
                renameSync(lockDir, reclaimDir);
                renamed = true;
              } catch (renameErr) {
                const code = renameErr?.code;
                if (code === "ENOENT") {
                  lockVanished = true;
                } else if (
                  code !== "ENOTEMPTY" &&
                  code !== "EACCES" &&
                  code !== "EEXIST" &&
                  code !== "EBUSY" &&
                  code !== "EPERM"
                ) {
                  throw renameErr;
                }
              }
              if (renamed) {
                rmSync(reclaimDir, { recursive: true, force: true });
                staleLockReclaimed = true;
                reclaimedNow = true;
              }
            }
          } finally {
            try {
              rmSync(claimGuardDir, { recursive: true, force: true });
            } catch {
              // Best effort guard cleanup
            }
          }
          if (reclaimedNow || (lockVanished && Date.now() < deadline)) {
            continue;
          }
        }
      }

      if (Date.now() >= deadline) {
        return {
          acquired: false,
          reason: "heavy_slot_busy",
          freeDiskGb,
          minDiskGb,
          slotName: safeSlot,
          lockDir,
          staleLockReclaimed,
          holder: lastHolder,
        };
      }

      const now = Date.now();
      if (now - lastProgressAt >= 15_000) {
        const remainingSec = Math.max(1, Math.ceil((deadline - now) / 1000));
        process.stderr.write(
          `[harness-gate] Waiting for heavy-slot "${safeSlot}" (holder pid=${holder?.pid ?? "unknown"}, remaining=${remainingSec}s)\n`,
        );
        lastProgressAt = now;
      }
      await sleep(100);
    }
  }
}

function releaseHeavySlot(lockDir) {
  if (!lockDir) return;
  try {
    const ownerPath = join(lockDir, "owner.json");
    if (existsSync(ownerPath)) {
      try {
        const owner = JSON.parse(readFileSync(ownerPath, "utf8"));
        if (
          owner &&
          typeof owner.hostname === "string" &&
          owner.hostname === hostname() &&
          Number.isInteger(owner.pid) &&
          owner.pid !== process.pid
        ) {
          return;
        }
      } catch {
        // Proceed with cleanup if owner record is unreadable
      }
    }
    rmSync(lockDir, { recursive: true, force: true });
  } catch {
    // Best effort cleanup
  }
}

// ============================================================================
// Executed-Test Floor Parsers & FreshBrew Coverage Parsers
// ============================================================================

function stripAnsi(text) {
  return text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
}

function parseNodeTests(cleanText) {
  // Node 20/22/24/26 spec (`\u2139 tests N`) and TAP (`# tests N`) reporters.
  // Explicitly handles benign `\u2139 fail 0` and subtracts skipped tests so all-skipped runs fail closed.
  const testsMatches = [...cleanText.matchAll(/^[\t ]*(?:\u2139|#)\s+tests\s+(\d+)\s*$/gm)];
  if (testsMatches.length === 0) return null;
  const totalTests = Number(testsMatches.at(-1)[1]);
  const skippedMatches = [...cleanText.matchAll(/^[\t ]*(?:\u2139|#)\s+skipped\s+(\d+)\s*$/gm)];
  const passMatches = [...cleanText.matchAll(/^[\t ]*(?:\u2139|#)\s+pass\s+(\d+)\s*$/gm)];
  const failMatches = [...cleanText.matchAll(/^[\t ]*(?:\u2139|#)\s+fail\s+(\d+)\s*$/gm)];
  const todoMatches = [...cleanText.matchAll(/^[\t ]*(?:\u2139|#)\s+todo\s+(\d+)\s*$/gm)];

  if (passMatches.length > 0 || failMatches.length > 0) {
    const passed = passMatches.length > 0 ? Number(passMatches.at(-1)[1]) : 0;
    const failed = failMatches.length > 0 ? Number(failMatches.at(-1)[1]) : 0;
    return { parser: "node", executedTests: passed + failed, totalTests };
  }
  const skipped = skippedMatches.length > 0 ? Number(skippedMatches.at(-1)[1]) : 0;
  const todo = todoMatches.length > 0 ? Number(todoMatches.at(-1)[1]) : 0;
  return { parser: "node", executedTests: Math.max(0, totalTests - skipped - todo), totalTests };
}

function parseNextestTests(cleanText) {
  const matches = [...cleanText.matchAll(/Summary\s+\[[^\]]+\]\s+(\d+)\s+tests?\s+run:/gi)];
  if (matches.length === 0) return null;
  const count = Number(matches.at(-1)[1]);
  return { parser: "nextest", executedTests: count };
}

function parseVitestTests(cleanText) {
  const lines = cleanText.split(/\r?\n/);
  let found = null;
  for (const line of lines) {
    if (/^\s*Tests\s{2,}/.test(line) && !/Test Files/i.test(line)) {
      const passedM = /(\d+)\s+passed\b/i.exec(line);
      const failedM = /(\d+)\s+failed\b/i.exec(line);
      const count = (passedM ? Number(passedM[1]) : 0) + (failedM ? Number(failedM[1]) : 0);
      found = { parser: "vitest", executedTests: count };
    }
  }
  return found;
}

function parseJestTests(cleanText) {
  const lines = cleanText.split(/\r?\n/);
  let found = null;
  for (const line of lines) {
    if (/^\s*Tests:\s+/i.test(line)) {
      const passedM = /(\d+)\s+passed\b/i.exec(line);
      const failedM = /(\d+)\s+failed\b/i.exec(line);
      const count = (passedM ? Number(passedM[1]) : 0) + (failedM ? Number(failedM[1]) : 0);
      found = { parser: "jest", executedTests: count };
    }
  }
  return found;
}

function parsePytestTests(cleanText) {
  if (/no tests ran\b|collected 0 items\b/i.test(cleanText)) {
    return { parser: "pytest", executedTests: 0 };
  }
  const summaryMatches = [
    ...cleanText.matchAll(/=+\s*([^=\n]*\b(?:passed|failed|error)\b[^=\n]*)\s*=+/gi),
  ];
  if (summaryMatches.length === 0) return null;
  const last = summaryMatches.at(-1)[1];
  const passedM = /(\d+)\s+passed\b/i.exec(last);
  const failedM = /(\d+)\s+failed\b/i.exec(last);
  const errM = /(\d+)\s+errors?\b/i.exec(last);
  return {
    parser: "pytest",
    executedTests:
      (passedM ? Number(passedM[1]) : 0) +
      (failedM ? Number(failedM[1]) : 0) +
      (errM ? Number(errM[1]) : 0),
  };
}

function parseSwiftTests(cleanText) {
  const swiftTesting = [...cleanText.matchAll(/Test run with (\d+) tests?\b/gi)];
  if (swiftTesting.length > 0) {
    return { parser: "swift", executedTests: Number(swiftTesting.at(-1)[1]) };
  }
  const xcTest = [...cleanText.matchAll(/Executed (\d+) tests?,\s+with (\d+) failures?/gi)];
  if (xcTest.length > 0) {
    return { parser: "swift", executedTests: Number(xcTest.at(-1)[1]) };
  }
  return null;
}

function extractGoRunSubtestDepth(cmd) {
  if (typeof cmd !== "string" || !cmd.trim()) return 0;
  let tokens = [];
  try {
    tokens = splitCommandArgs(cmd);
  } catch {
    tokens = cmd.split(/\s+/);
  }
  let maxDepth = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    let pattern = null;
    if (tok === "-run" || tok === "--run") {
      pattern = tokens[i + 1] ?? null;
    } else if (tok.startsWith("-run=")) {
      pattern = tok.slice(5);
    } else if (tok.startsWith("--run=")) {
      pattern = tok.slice(6);
    }
    if (pattern) {
      const cleaned = pattern.replace(/^['"]|['"]$/g, "");
      const slashes = (cleaned.match(/\//g) ?? []).length;
      if (slashes > maxDepth) maxDepth = slashes;
    }
  }
  return maxDepth;
}

function parseGoTests(cleanText, options = {}) {
  const requiredSubtestDepth =
    Number.isInteger(options.requiredSubtestDepth) && options.requiredSubtestDepth >= 0
      ? options.requiredSubtestDepth
      : extractGoRunSubtestDepth(options.cmd);

  // 1. Prefer go test -json terminal (Package, Test) events (Action === "pass"|"fail" with non-empty Test)
  let sawGoJson = false;
  const jsonTerminal = new Map();
  for (const line of cleanText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (!obj || typeof obj !== "object" || typeof obj.Action !== "string") continue;
      sawGoJson = true;
      if (
        (obj.Action === "pass" || obj.Action === "fail") &&
        typeof obj.Test === "string" &&
        obj.Test.trim().length > 0
      ) {
        const pkg = typeof obj.Package === "string" ? obj.Package.trim() : "";
        const testName = obj.Test.trim();
        jsonTerminal.set(`${pkg}\0${testName}`, { pkg, testName });
      }
    } catch {
      // Ignore non-JSON lines
    }
  }

  if (sawGoJson) {
    const entries = [...jsonTerminal.values()];
    const byPkg = new Map();
    for (const entry of entries) {
      if (!byPkg.has(entry.pkg)) byPkg.set(entry.pkg, []);
      byPkg.get(entry.pkg).push(entry.testName);
    }
    let leafCount = 0;
    for (const [, names] of byPkg.entries()) {
      for (const name of names) {
        const hasExecutedChild = names.some((other) => other.startsWith(`${name}/`));
        if (hasExecutedChild) continue;
        const depth = (name.match(/\//g) ?? []).length;
        if (requiredSubtestDepth > 0 && depth < requiredSubtestDepth) continue;
        leafCount += 1;
      }
    }
    return { parser: "go", executedTests: leafCount };
  }

  // 2. Verbose go test -v output (handles both top-level and indented subtest lines, even on mixed multi-pkg runs)
  const verboseNames = [];
  const verboseRe = /^\s*---\s+(?:PASS|FAIL):\s+(\S+)/gm;
  let m;
  while ((m = verboseRe.exec(cleanText)) !== null) {
    verboseNames.push(m[1]);
  }
  if (verboseNames.length > 0) {
    let leafCount = 0;
    for (let i = 0; i < verboseNames.length; i += 1) {
      const name = verboseNames[i];
      const hasExecutedChild = verboseNames.some((other) => other.startsWith(`${name}/`));
      if (hasExecutedChild) continue;
      const depth = (name.match(/\//g) ?? []).length;
      if (requiredSubtestDepth > 0 && depth < requiredSubtestDepth) continue;
      leafCount += 1;
    }
    return { parser: "go", executedTests: leafCount };
  }

  // 3. Only report 0 on [no test files] / no tests to run when zero tests executed across all packages
  if (/\[no test files\]|testing:\s*warning:\s*no tests to run/i.test(cleanText)) {
    return { parser: "go", executedTests: 0 };
  }
  return null;
}

function parsePlaywrightTests(cleanText) {
  const trimmed = cleanText.trim();
  if (!trimmed) return null;

  // 1. Playwright JSON reporter output
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed);
      if (
        obj &&
        typeof obj === "object" &&
        !Array.isArray(obj) &&
        obj.stats &&
        typeof obj.stats === "object" &&
        (typeof obj.stats.expected === "number" ||
          typeof obj.stats.unexpected === "number" ||
          typeof obj.stats.flaky === "number")
      ) {
        const expected = Number(obj.stats.expected) || 0;
        const unexpected = Number(obj.stats.unexpected) || 0;
        const flaky = Number(obj.stats.flaky) || 0;
        return { parser: "playwright", executedTests: expected + unexpected + flaky };
      }
    } catch {
      // Not single JSON payload; fall through to text/XML parsing
    }
  }

  // 2. JUnit XML reporter output emitted to stdout
  if (trimmed.startsWith("<") && /<(?:testsuites|testsuite)\b/i.test(trimmed)) {
    try {
      const cases = parseJunitXml(trimmed);
      const executed = cases.filter((tc) => tc.status !== "skipped").length;
      return { parser: "playwright", executedTests: executed };
    } catch {
      // Fall through
    }
  }

  // 3. Playwright zero-tests error line
  if (/^(?:Error:\s*)?No tests found\.?\s*$/im.test(cleanText)) {
    return { parser: "playwright", executedTests: 0 };
  }

  // 4. Playwright list / line / dot summary lines (e.g. "  4 passed (2.3s)", "  1 failed", "  1 flaky", "  2 skipped (0.5s)")
  const durationRe = "\\(\\s*\\d+(?:\\.\\d+)?\\s*(?:ms|s|m|h)(?:\\s+\\d+(?:\\.\\d+)?\\s*(?:ms|s|m|h))*\\s*\\)";
  const passedTimedRe = new RegExp(`^\\s*(\\d+)\\s+passed\\s+${durationRe}\\s*$`, "i");
  const skippedTimedRe = new RegExp(`^\\s*(\\d+)\\s+skipped\\s+${durationRe}\\s*$`, "i");
  const failedRe = new RegExp(`^\\s*(\\d+)\\s+failed(?:\\s+${durationRe})?\\s*$`, "i");
  const flakyRe = new RegExp(`^\\s*(\\d+)\\s+flaky(?:\\s+${durationRe})?\\s*$`, "i");
  const auxSummaryRe = new RegExp(
    `^\\s*\\d+\\s+(?:skipped|did not run|interrupted)(?:\\s+${durationRe})?\\s*$`,
    "i",
  );

  const lines = cleanText.split(/\r?\n/);
  const hasPlaywrightBanner = /^\s*Running\s+\d+\s+tests?\s+using\s+\d+\s+workers?\b/im.test(cleanText);
  let anchorIdx = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (passedTimedRe.test(line) || skippedTimedRe.test(line)) {
      anchorIdx = i;
      break;
    }
    if (hasPlaywrightBanner && (failedRe.test(line) || flakyRe.test(line))) {
      anchorIdx = i;
      break;
    }
  }
  if (anchorIdx === -1) return null;

  let passed = 0;
  let failed = 0;
  let flaky = 0;
  // Walk backward across contiguous epilogue summary lines (allowing blank separator lines)
  for (let i = anchorIdx; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    let m;
    if ((m = passedTimedRe.exec(line))) {
      passed += Number(m[1]);
    } else if ((m = failedRe.exec(line))) {
      failed += Number(m[1]);
    } else if ((m = flakyRe.exec(line))) {
      flaky += Number(m[1]);
    } else if (skippedTimedRe.test(line) || auxSummaryRe.test(line)) {
      // Valid epilogue line; skipped/did-not-run tests are excluded from executed count
    } else {
      break;
    }
  }

  return { parser: "playwright", executedTests: passed + failed + flaky };
}

function parseExecutedTests(combinedOutput, parserKind, options = {}) {
  const cleanText = stripAnsi(combinedOutput);
  if (parserKind === "none") {
    return { parser: "none", executedTests: null };
  }
  const parsers = {
    node: (text) => parseNodeTests(text),
    nextest: (text) => parseNextestTests(text),
    vitest: (text) => parseVitestTests(text),
    jest: (text) => parseJestTests(text),
    playwright: (text) => parsePlaywrightTests(text),
    pytest: (text) => parsePytestTests(text),
    swift: (text) => parseSwiftTests(text),
    go: (text) => parseGoTests(text, options),
  };
  if (parserKind !== "auto") {
    const res = parsers[parserKind](cleanText);
    return res ?? { parser: parserKind, executedTests: 0 };
  }
  for (const kind of ["node", "nextest", "vitest", "jest", "pytest", "swift", "go", "playwright"]) {
    const res = parsers[kind](cleanText);
    if (res !== null) return res;
  }
  return { parser: null, executedTests: 0 };
}

function parseCoverageFile(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`Coverage file not found: ${filePath}`);
  }
  const raw = readFileSync(filePath, "utf8");
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`Coverage file is empty: ${filePath}`);
  }

  // 1. coverage-summary.json
  if (trimmed.startsWith("{")) {
    let data;
    try {
      data = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`Invalid coverage JSON: ${err.message}`);
    }
    const pct = data?.total?.lines?.pct;
    if (typeof pct !== "number" || !Number.isFinite(pct)) {
      throw new Error("Invalid coverage-summary.json: missing numeric total.lines.pct");
    }
    return { format: "coverage-summary", currentPct: Number(pct.toFixed(4)) };
  }

  // 2. Cobertura XML
  if (trimmed.startsWith("<")) {
    const m = /\bline-rate\s*=\s*"([0-9.]+)"/.exec(trimmed);
    if (!m) {
      throw new Error("Invalid coverage XML: missing line-rate attribute");
    }
    const rate = Number(m[1]);
    if (!Number.isFinite(rate)) {
      throw new Error(`Invalid XML line-rate: ${m[1]}`);
    }
    return { format: "cobertura", currentPct: Number((rate * 100).toFixed(4)) };
  }

  // 3. lcov.info
  let lfTotal = 0;
  let lhTotal = 0;
  let sawLf = false;
  let daTotal = 0;
  let daHit = 0;
  let sawLcovMarker = false;

  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith("SF:") || line === "end_of_record" || line.startsWith("TN:")) {
      sawLcovMarker = true;
    } else if (line.startsWith("LF:")) {
      sawLf = true;
      sawLcovMarker = true;
      lfTotal += Number(line.slice(3).trim()) || 0;
    } else if (line.startsWith("LH:")) {
      sawLf = true;
      sawLcovMarker = true;
      lhTotal += Number(line.slice(3).trim()) || 0;
    } else if (line.startsWith("DA:")) {
      sawLcovMarker = true;
      const parts = line.slice(3).split(",");
      if (parts.length >= 2) {
        daTotal += 1;
        if ((Number(parts[1]) || 0) > 0) daHit += 1;
      }
    }
  }

  if (!sawLcovMarker) {
    throw new Error(`Unrecognized coverage format in ${filePath}`);
  }
  const denom = sawLf ? lfTotal : daTotal;
  const numer = sawLf ? lhTotal : daHit;
  const pct = denom === 0 ? 0 : (numer / denom) * 100;
  return { format: "lcov", currentPct: Number(pct.toFixed(4)) };
}

// ============================================================================
// Command runner (with wall-clock timeout & full log capture)
// ============================================================================

function signalExitCode(sig) {
  if (sig === "SIGBREAK") return 130;
  if (
    typeof sig === "string" &&
    osConstants?.signals &&
    typeof osConstants.signals[sig] === "number" &&
    osConstants.signals[sig] > 0
  ) {
    return 128 + osConstants.signals[sig];
  }
  if (sig === "SIGHUP") return 129;
  if (sig === "SIGINT") return 130;
  if (sig === "SIGKILL") return 137;
  if (sig === "SIGSEGV") return 139;
  if (sig === "SIGTERM") return 143;
  return 128;
}

function runWrappedCommand(params) {
  const {
    cmd,
    useShell,
    repoDir,
    timeoutSec,
    drainMs = DEFAULT_DRAIN_MS,
    env,
    onRegisterTerminator = null,
  } = params;
  return new Promise((resolvePromise, rejectPromise) => {
    let spawnBin;
    let spawnArgs;
    if (useShell) {
      const bashPath = resolveBashPath();
      if (!bashPath) {
        rejectPromise(new Error("bash not found; refusing to fall back to /bin/sh without pipefail"));
        return;
      }
      spawnBin = bashPath;
      spawnArgs = ["-euo", "pipefail", "-c", cmd];
    } else {
      const tokens = splitCommandArgs(cmd);
      spawnBin = tokens[0];
      spawnArgs = tokens.slice(1);
    }

    const useProcessGroup = process.platform !== "win32";
    const child = spawn(spawnBin, spawnArgs, {
      cwd: repoDir,
      env,
      shell: false,
      detached: useProcessGroup,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));

    let timedOut = false;
    let childClosed = false;
    let spawnFailed = false;
    let terminatePromise = null;
    const rawTimeoutMs = Math.round(timeoutSec * 1000);
    const timeoutMs = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(1, Number.isFinite(rawTimeoutMs) ? rawTimeoutMs : 600_000),
    );
    const effectiveDrainMs =
      Number.isInteger(drainMs) && drainMs > 0
        ? Math.min(MAX_DRAIN_MS, drainMs)
        : DEFAULT_DRAIN_MS;

    const getValidChildPid = () =>
      typeof child.pid === "number" && Number.isInteger(child.pid) && child.pid > 0
        ? child.pid
        : null;

    const killGroupOrChild = (signalName) => {
      const pid = getValidChildPid();
      if (pid === null) return;
      try {
        if (process.platform === "win32") {
          const taskkillArgs =
            signalName === "SIGKILL"
              ? ["/PID", String(pid), "/T", "/F"]
              : ["/PID", String(pid), "/T"];
          const res = spawnSync("taskkill", taskkillArgs, { stdio: "ignore" });
          if (res.error || res.status !== 0) {
            child.kill(signalName);
          }
        } else if (useProcessGroup) {
          process.kill(-pid, signalName);
        } else {
          child.kill(signalName);
        }
      } catch {
        // Child or process group may already have exited
      }
    };

    const isGroupTerminated = () => {
      if (spawnFailed) return true;
      const pid = getValidChildPid();
      if (useProcessGroup && pid !== null) {
        return childClosed && !isProcessGroupAlive(pid);
      }
      return childClosed;
    };

    const terminateChild = () => {
      if (terminatePromise) {
        return terminatePromise;
      }
      if (isGroupTerminated()) {
        return Promise.resolve();
      }
      terminatePromise = new Promise((resolveTerminate) => {
        let settled = false;
        let pollTimer = null;
        let killTimer = null;
        let settleTimer = null;
        let sigkillSent = false;

        const finishTerminate = () => {
          if (settled) return;
          settled = true;
          if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
          }
          if (killTimer) {
            clearTimeout(killTimer);
            killTimer = null;
          }
          if (settleTimer) {
            clearTimeout(settleTimer);
            settleTimer = null;
          }
          child.off("close", onCheckTerminated);
          child.off("error", onChildError);
          resolveTerminate();
        };

        const onCheckTerminated = () => {
          if (isGroupTerminated()) {
            finishTerminate();
          }
        };

        const onChildError = () => {
          spawnFailed = true;
          childClosed = true;
          finishTerminate();
        };

        child.once("close", onCheckTerminated);
        child.once("error", onChildError);

        killGroupOrChild("SIGTERM");

        if (useProcessGroup && getValidChildPid() !== null) {
          pollTimer = setInterval(onCheckTerminated, 25);
        }

        killTimer = setTimeout(() => {
          killTimer = null;
          if (!settled && !isGroupTerminated()) {
            sigkillSent = true;
            killGroupOrChild("SIGKILL");
            onCheckTerminated();
          }
        }, effectiveDrainMs);

        settleTimer = setTimeout(() => {
          settleTimer = null;
          if (!settled && !sigkillSent && !isGroupTerminated()) {
            sigkillSent = true;
            killGroupOrChild("SIGKILL");
          }
          finishTerminate();
        }, effectiveDrainMs + 800);
      });
      return terminatePromise;
    };

    if (onRegisterTerminator) {
      onRegisterTerminator(terminateChild);
    }

    const timer = setTimeout(() => {
      timedOut = true;
      void terminateChild();
    }, timeoutMs);

    const onSignal = () => {
      void terminateChild();
    };
    if (!onRegisterTerminator) {
      process.once("SIGINT", onSignal);
      process.once("SIGTERM", onSignal);
      process.once("SIGHUP", onSignal);
    }

    const cleanupSignalHooks = () => {
      if (onRegisterTerminator) {
        onRegisterTerminator(null);
      } else {
        process.removeListener("SIGINT", onSignal);
        process.removeListener("SIGTERM", onSignal);
        process.removeListener("SIGHUP", onSignal);
      }
    };

    child.on("error", (err) => {
      spawnFailed = true;
      childClosed = true;
      clearTimeout(timer);
      cleanupSignalHooks();
      rejectPromise(err);
    });

    child.on("close", (code, signal) => {
      childClosed = true;
      clearTimeout(timer);
      const finalizeClose = () => {
        cleanupSignalHooks();
        const output = Buffer.concat(chunks).toString("utf8");
        const commandExitCode = typeof code === "number" ? code : signal ? signalExitCode(signal) : 1;
        resolvePromise({ commandExitCode, signal, timedOut, output });
      };
      if (terminatePromise) {
        terminatePromise.then(finalizeClose, finalizeClose);
      } else {
        finalizeClose();
      }
    });
  });
}

function formatExecText(result) {
  const lines = [
    `harness-gate: ${result.ok ? "PASS" : "FAIL"} (exit ${result.exitCode})`,
    `  cmd=${result.cmd} commandExitCode=${result.commandExitCode ?? "n/a"} timedOut=${result.timedOut}`,
    `  executedTests=${result.executedTests ?? "n/a"} (min=${result.minTests}, parser=${result.parser ?? "none"})`,
  ];
  if (result.logFile) lines.push(`  logFile=${result.logFile}`);
  if (result.coverage) {
    lines.push(
      `  coverage=${result.coverage.currentPct}% (baseline=${result.coverage.baselinePct}%, drop=${result.coverage.dropPp}pp, max=${result.coverage.maxDropPp}pp)`,
    );
  }
  if (result.error) lines.push(`  ERROR: ${result.error}`);
  return `${lines.join("\n")}\n`;
}

function emitAndExit(format, payload) {
  if (format === "json") {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(formatExecText(payload));
  }
  process.exit(payload.exitCode);
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      strict: true,
      allowPositionals: false,
      options: {
        cmd: { type: "string" },
        shell: { type: "boolean", default: false },
        repo: { type: "string" },
        "log-dir": { type: "string" },
        "min-tests": { type: "string", default: "1" },
        parser: { type: "string", default: "auto" },
        "baseline-coverage": { type: "string" },
        "coverage-file": { type: "string" },
        "max-drop-pp": { type: "string", default: "2.5" },
        "lock-tests-from": { type: "string" },
        "lock-test-paths": { type: "string" },
        "check-hooks": { type: "boolean", default: false },
        "heavy-slot": { type: "boolean", default: false },
        "slot-name": { type: "string", default: "default" },
        "slot-timeout-sec": { type: "string", default: "60" },
        "min-disk-gb": { type: "string", default: "5" },
        "timeout-sec": { type: "string", default: "600" },
        "drain-ms": { type: "string", default: String(DEFAULT_DRAIN_MS) },
        plan: { type: "boolean", default: false },
        "resume-plan": { type: "boolean", default: false },
        probe: { type: "boolean", default: false },
        preflight: { type: "boolean", default: false },
        "require-bins": { type: "string" },
        "check-clean": { type: "boolean", default: false },
        "workers-for": { type: "string" },
        "sample-sec": { type: "string", default: "0" },
        "other-slots": { type: "string", default: "0" },
        "max-connections": { type: "string" },
        "pool-max": { type: "string" },
        "state-file": { type: "string" },
        "step-id": { type: "string" },
        "step-inputs": { type: "string" },
        retried: { type: "boolean", default: false },
        stochastic: { type: "boolean", default: false },
        "junit-file": { type: "string" },
        runner: { type: "string" },
        "vitest-version": { type: "string" },
        "vitest-cache": { type: "boolean", default: false },
        "last-failed-file": { type: "string" },
        "pytest-last-failed-file": { type: "string" },
        regime: { type: "string" },
        "max-failures": { type: "string", default: "15" },
        "max-failed-pkgs": { type: "string", default: "3" },
        "shard-plan": { type: "boolean", default: false },
        "lpt-plan": { type: "boolean", default: false },
        shards: { type: "string", default: "1" },
        "durations-file": { type: "string" },
        "tests-file": { type: "string" },
        "boot-sec": { type: "string", default: "0" },
        "update-durations": { type: "boolean", default: false },
        "shard-junits": { type: "string" },
        "full-run": { type: "boolean", default: false },
        stalled: { type: "boolean", default: false },
        "critical-pressure": { type: "boolean", default: false },
        "run-exit-code": { type: "string", default: "0" },
        base: { type: "string" },
        config: { type: "string" },
        resume: { type: "boolean", default: false },
        "stamp-dir": { type: "string" },
        "stamp-ttl-sec": { type: "string" },
        format: { type: "string", default: "json" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    process.stderr.write(`Usage error: ${err.message}\n`);
    process.exit(2);
  }

  const opts = parsed.values;
  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }

  const format = opts.format;
  if (format !== "json" && format !== "text") {
    process.stderr.write(`Usage error: --format must be "json" or "text" (got "${format}")\n`);
    process.exit(2);
  }

  const repoDir = resolve(opts.repo ?? process.cwd());
  if (typeof opts.repo === "string") {
    if (!opts.repo.trim()) {
      process.stderr.write("Usage error: --repo must not be empty\n");
      process.exit(2);
    }
    let repoStat;
    try {
      repoStat = statSync(repoDir);
    } catch {
      process.stderr.write(`Usage error: --repo directory does not exist: "${opts.repo}"\n`);
      process.exit(2);
    }
    if (!repoStat.isDirectory()) {
      process.stderr.write(`Usage error: --repo is not a directory: "${opts.repo}"\n`);
      process.exit(2);
    }
  }

  const sampleSec = parseStrictNumber(opts["sample-sec"], { integer: true, min: 0, max: 1 });
  if (sampleSec === null) {
    process.stderr.write(`Usage error: --sample-sec must be 0 or 1 (got "${opts["sample-sec"]}")\n`);
    process.exit(2);
  }

  const otherSlots = parseStrictNumber(opts["other-slots"], { integer: true, min: 0 });
  if (otherSlots === null) {
    process.stderr.write(`Usage error: --other-slots must be a non-negative integer\n`);
    process.exit(2);
  }

  let maxConnections = null;
  if (typeof opts["max-connections"] === "string") {
    maxConnections = parseStrictNumber(opts["max-connections"], { integer: true, min: 1 });
    if (maxConnections === null) {
      process.stderr.write(`Usage error: --max-connections must be a positive integer\n`);
      process.exit(2);
    }
  }

  let poolMax = null;
  if (typeof opts["pool-max"] === "string") {
    poolMax = parseStrictNumber(opts["pool-max"], { integer: true, min: 1 });
    if (poolMax === null) {
      process.stderr.write(`Usage error: --pool-max must be a positive integer\n`);
      process.exit(2);
    }
  }

  const minDiskGb = parseStrictNumber(opts["min-disk-gb"], { min: 0 });
  if (minDiskGb === null) {
    process.stderr.write("Usage error: --min-disk-gb must be a finite number >= 0\n");
    process.exit(2);
  }

  let regime = null;
  if (typeof opts.regime === "string") {
    if (!VALID_REGIMES.has(opts.regime)) {
      process.stderr.write(
        `Usage error: invalid --regime "${opts.regime}" (expected preflight, local, or ci)\n`,
      );
      process.exit(2);
    }
    regime = opts.regime;
  }

  let runnerOpt = null;
  if (typeof opts.runner === "string") {
    const normalizedRunner = opts.runner.trim().toLowerCase();
    if (!VALID_STAGE1_RUNNERS.has(normalizedRunner)) {
      process.stderr.write(
        `Usage error: invalid --runner "${opts.runner}" (expected: ${[...VALID_STAGE1_RUNNERS].join(", ")})\n`,
      );
      process.exit(2);
    }
    runnerOpt = normalizedRunner === "auto" ? null : normalizedRunner;
  }

  const maxFailures = parseStrictNumber(opts["max-failures"], { integer: true, min: 0 });
  if (maxFailures === null) {
    process.stderr.write("Usage error: --max-failures must be a non-negative integer\n");
    process.exit(2);
  }

  const maxFailedPkgs = parseStrictNumber(opts["max-failed-pkgs"], { integer: true, min: 1 });
  if (maxFailedPkgs === null) {
    process.stderr.write("Usage error: --max-failed-pkgs must be a positive integer\n");
    process.exit(2);
  }

  // Delegate probe / workers / preflight modes to gate-probe.mjs
  const probeCtx = {
    repoDir,
    sampleSec,
    otherSlots,
    minDiskGb,
    maxConnections,
    poolMax,
    format,
    cliName: "harness-gate",
  };
  if (opts.preflight) {
    await handlePreflightMode(opts, probeCtx);
    return;
  }
  if (typeof opts["workers-for"] === "string") {
    await handleWorkersForMode(opts, probeCtx);
    return;
  }
  if (opts.probe) {
    await handleProbeMode(probeCtx);
    return;
  }

  // Delegate LPT sharding, duration EWMA, shard completeness, and resume-plan to gate-resume.mjs
  const resumeCtx = { repoDir, runnerOpt, regime, format, cliName: "harness-gate" };
  if (opts["shard-plan"] || opts["lpt-plan"]) {
    handleShardPlanMode(opts, resumeCtx);
    return;
  }
  if (opts["update-durations"]) {
    handleUpdateDurationsMode(opts, resumeCtx);
    return;
  }
  if (typeof opts["shard-junits"] === "string" && !opts.cmd) {
    handleShardJunitsMode(opts, resumeCtx);
    return;
  }
  if (opts["resume-plan"]) {
    if (!VALID_PARSERS.has(opts.parser)) {
      process.stderr.write(`Usage error: invalid --parser "${opts.parser}"\n`);
      process.exit(2);
    }
    const resumeMinTests = parseStrictNumber(opts["min-tests"], { integer: true, min: 0 });
    if (resumeMinTests === null) {
      process.stderr.write("Usage error: --min-tests must be a non-negative integer\n");
      process.exit(2);
    }
    handleResumePlanMode(opts, {
      ...resumeCtx,
      parser: opts.parser,
      minTests: resumeMinTests,
    });
    return;
  }

  let explicitStampTtlSec = null;
  if (typeof opts["stamp-ttl-sec"] === "string") {
    explicitStampTtlSec = parseStrictNumber(opts["stamp-ttl-sec"], { integer: true, min: 1 });
    if (explicitStampTtlSec === null) {
      process.stderr.write("Usage error: --stamp-ttl-sec must be a positive integer\n");
      process.exit(2);
    }
  }
  const stampTtlSec = explicitStampTtlSec ?? DEFAULT_STAMP_TTL_SEC;

  if (opts.plan) {
    if (!VALID_PARSERS.has(opts.parser)) {
      process.stderr.write(`Usage error: invalid --parser "${opts.parser}"\n`);
      process.exit(2);
    }
    const planMinTests = parseStrictNumber(opts["min-tests"], { integer: true, min: 0 });
    if (planMinTests === null) {
      process.stderr.write("Usage error: --min-tests must be a non-negative integer\n");
      process.exit(2);
    }
    try {
      runPlanMode(opts, runnerOpt, {
        parser: opts.parser,
        minTests: planMinTests,
        stampTtlSec: explicitStampTtlSec,
      });
    } catch (err) {
      process.stderr.write(`Error: ${err.message}\n`);
      process.exit(2);
    }
    return;
  }

  if (typeof opts.cmd !== "string" || !opts.cmd.trim()) {
    process.stderr.write(
      "Usage error: specify --cmd <command>, --plan, --resume-plan, --probe, --workers-for <profile>, --preflight, --shard-plan, --update-durations, or --shard-junits (or --help)\n",
    );
    process.exit(2);
  }

  if (!opts.shell) {
    try {
      splitCommandArgs(opts.cmd);
    } catch (err) {
      process.stderr.write(`Usage error: ${err.message}\n`);
      process.exit(2);
    }
  }

  if (!VALID_PARSERS.has(opts.parser)) {
    process.stderr.write(`Usage error: invalid --parser "${opts.parser}"\n`);
    process.exit(2);
  }

  const minTests = parseStrictNumber(opts["min-tests"], { integer: true, min: 0 });
  if (minTests === null) {
    process.stderr.write(`Usage error: --min-tests must be a non-negative integer\n`);
    process.exit(2);
  }

  const timeoutSec = parseStrictNumber(opts["timeout-sec"], {
    min: 0,
    exclusiveMin: true,
    max: MAX_TIMEOUT_SEC,
  });
  if (timeoutSec === null) {
    process.stderr.write(
      `Usage error: --timeout-sec must be a positive number <= ${MAX_TIMEOUT_SEC}\n`,
    );
    process.exit(2);
  }

  const drainMs = parseStrictNumber(opts["drain-ms"], {
    integer: true,
    min: 1,
    max: MAX_DRAIN_MS,
  });
  if (drainMs === null) {
    process.stderr.write(
      `Usage error: --drain-ms must be an integer between 1 and ${MAX_DRAIN_MS}\n`,
    );
    process.exit(2);
  }

  const slotTimeoutSec = parseStrictNumber(opts["slot-timeout-sec"], { min: 0 });
  if (slotTimeoutSec === null) {
    process.stderr.write("Usage error: --slot-timeout-sec must be a finite number >= 0\n");
    process.exit(2);
  }

  const hasBaselineCov = typeof opts["baseline-coverage"] === "string";
  const hasCovFile = typeof opts["coverage-file"] === "string";
  if (hasBaselineCov !== hasCovFile) {
    process.stderr.write(
      "Usage error: --baseline-coverage and --coverage-file must be provided together\n",
    );
    process.exit(2);
  }

  let baselineCoverage = null;
  const maxDropPp = parseStrictNumber(opts["max-drop-pp"], { min: 0, max: 5.0 });
  if (maxDropPp === null) {
    process.stderr.write("Usage error: --max-drop-pp must be between 0 and 5.0\n");
    process.exit(2);
  }
  if (hasBaselineCov) {
    baselineCoverage = parseStrictNumber(opts["baseline-coverage"], { min: 0, max: 100 });
    if (baselineCoverage === null) {
      process.stderr.write("Usage error: --baseline-coverage must be a number in [0, 100]\n");
      process.exit(2);
    }
  }

  const hasLockFrom = typeof opts["lock-tests-from"] === "string";
  const hasLockPaths = typeof opts["lock-test-paths"] === "string";
  if (hasLockFrom !== hasLockPaths) {
    process.stderr.write(
      "Usage error: --lock-tests-from and --lock-test-paths must be provided together\n",
    );
    process.exit(2);
  }

  const baseResult = {
    ok: false,
    exitCode: 1,
    cmd: opts.cmd,
    shell: Boolean(opts.shell),
    commandExitCode: null,
    timedOut: false,
    executedTests: null,
    minTests,
    parser: opts.parser,
    logFile: null,
    hooksCheck: null,
    lockedTests: null,
    heavySlot: null,
    coverage: null,
    stampWritten: null,
    error: null,
  };

  // 1. Hook integrity check (exit 11)
  if (opts["check-hooks"]) {
    const hooksCheck = checkGitHooksIntegrity(repoDir);
    baseResult.hooksCheck = hooksCheck;
    if (!hooksCheck.ok) {
      baseResult.exitCode = 11;
      baseResult.error = hooksCheck.reason;
      emitAndExit(format, baseResult);
    }
  }

  // 2. Locked baseline test check (exit 9)
  if (hasLockFrom) {
    let lockedCheck;
    try {
      lockedCheck = checkLockedBaselineTests(
        repoDir,
        opts["lock-tests-from"],
        opts["lock-test-paths"],
      );
    } catch (err) {
      process.stderr.write(`Error: ${err.message}\n`);
      process.exit(2);
    }
    baseResult.lockedTests = lockedCheck;
    if (!lockedCheck.ok) {
      baseResult.exitCode = 9;
      baseResult.error = `Locked baseline test(s) modified: ${lockedCheck.modified.join(", ")}`;
      emitAndExit(format, baseResult);
    }
  }

  // 3. Unconditional fatal-signal teardown + optional heavy-slot admission lock (exit 75)
  let acquiredLockDir = null;
  let activeTerminateChild = null;
  let fatalSignalInFlight = false;
  const fatalSignals =
    process.platform === "win32"
      ? ["SIGINT", "SIGTERM", "SIGBREAK"]
      : ["SIGINT", "SIGTERM", "SIGHUP"];
  const cleanupLock = () => {
    releaseHeavySlot(acquiredLockDir);
    acquiredLockDir = null;
  };
  const onFatalSignal = (sig) => {
    if (fatalSignalInFlight) return;
    fatalSignalInFlight = true;
    const exitCode = signalExitCode(sig);
    const terminator = activeTerminateChild;
    const finish = () => {
      cleanupLock();
      process.exit(exitCode);
    };
    if (terminator) {
      let termination;
      try {
        termination = terminator();
      } catch {
        finish();
        return;
      }
      Promise.resolve(termination).then(finish, finish);
    } else {
      finish();
    }
  };
  for (const sig of fatalSignals) {
    process.on(sig, onFatalSignal);
  }

  if (opts["heavy-slot"]) {
    let slotResult;
    try {
      slotResult = await acquireHeavySlot({
        repoDir,
        slotName: opts["slot-name"],
        slotTimeoutSec,
        minDiskGb,
      });
    } catch (err) {
      for (const sig of fatalSignals) {
        process.removeListener(sig, onFatalSignal);
      }
      process.stderr.write(`Error: heavy-slot admission failed: ${err.message}\n`);
      process.exit(1);
    }
    baseResult.heavySlot = slotResult;
    if (!slotResult.acquired) {
      for (const sig of fatalSignals) {
        process.removeListener(sig, onFatalSignal);
      }
      baseResult.exitCode = 75;
      baseResult.error =
        slotResult.reason === "disk_below_floor"
          ? `Free disk ${slotResult.freeDiskGb} GiB is below --min-disk-gb=${minDiskGb}`
          : `Heavy-slot "${slotResult.slotName}" busy after ${slotTimeoutSec}s`;
      emitAndExit(format, baseResult);
    }
    acquiredLockDir = slotResult.lockDir;
  }

  try {
    // 4. Execute command and persist complete log
    const logDir = opts["log-dir"]
      ? isAbsolute(opts["log-dir"])
        ? opts["log-dir"]
        : resolve(repoDir, opts["log-dir"])
      : join(tmpdir(), "harness-gate-logs");
    mkdirSync(logDir, { recursive: true });
    const logFile = join(logDir, `gate-${Date.now()}-${process.pid}.log`);
    baseResult.logFile = logFile;

    let runRes;
    const runStartedAt = Date.now();
    try {
      runRes = await runWrappedCommand({
        cmd: opts.cmd,
        useShell: Boolean(opts.shell),
        repoDir,
        timeoutSec,
        drainMs,
        env: sanitizedEnv(),
        onRegisterTerminator: (fn) => {
          activeTerminateChild = fn;
        },
      });
    } catch (err) {
      if (fatalSignalInFlight) {
        await new Promise(() => {});
      }
      baseResult.exitCode = 1;
      baseResult.error = err.message;
      runRes = null;
    }

    if (fatalSignalInFlight) {
      await new Promise(() => {});
    }

    if (runRes !== null) {
      writeFileSync(logFile, runRes.output, "utf8");
      baseResult.commandExitCode = runRes.commandExitCode;
      baseResult.timedOut = runRes.timedOut;

      if (runRes.timedOut) {
        baseResult.exitCode = 124;
        baseResult.error = `Command timed out after ${timeoutSec}s`;
      } else {
        const parsedTests = parseExecutedTests(runRes.output, opts.parser, { cmd: opts.cmd });
        baseResult.parser = parsedTests.parser;
        baseResult.executedTests = parsedTests.executedTests;

        const isPytestRun =
          runnerOpt === "pytest" || opts.parser === "pytest" || parsedTests.parser === "pytest";
        if (isPytestRun && runRes.commandExitCode === 5) {
          const stage1 = evaluateStage1Exit({
            runner: "pytest",
            exitCode: 5,
            executedTests: parsedTests.executedTests,
            minExpectedTests: minTests,
          });
          baseResult.exitCode = stage1.exitCode;
          baseResult.widenToFullSuite = stage1.widenToFullSuite;
          baseResult.stage1Action = stage1.action;
          baseResult.error =
            "pytest exited 5 (NO_TESTS_COLLECTED); widen Stage 1 to full suite instead of treating as pass or exit 7";
        } else if (runRes.commandExitCode !== 0) {
          baseResult.exitCode = 1;
          baseResult.error = `Wrapped command failed with exit code ${runRes.commandExitCode}`;
        } else if (
          opts.parser !== "none" &&
          minTests > 0 &&
          (parsedTests.executedTests === null || parsedTests.executedTests < minTests)
        ) {
          // 5. Executed-test floor check (exit 7)
          baseResult.exitCode = 7;
          baseResult.error = `Executed tests (${parsedTests.executedTests ?? 0}) below --min-tests=${minTests}`;
        } else {
          // 6. FreshBrew coverage drop floor (exit 8)
          let covFailed = false;
          if (hasBaselineCov) {
            const covPath = isAbsolute(opts["coverage-file"])
              ? opts["coverage-file"]
              : resolve(repoDir, opts["coverage-file"]);
            let covParsed;
            try {
              covParsed = parseCoverageFile(covPath);
            } catch (err) {
              process.stderr.write(`Error: ${err.message}\n`);
              baseResult.exitCode = 2;
              baseResult.error = err.message;
              covFailed = true;
            }
            if (!covFailed && covParsed) {
              const dropPp = Number((baselineCoverage - covParsed.currentPct).toFixed(4));
              baseResult.coverage = {
                format: covParsed.format,
                baselinePct: baselineCoverage,
                currentPct: covParsed.currentPct,
                dropPp,
                maxDropPp,
              };
              if (dropPp > maxDropPp) {
                baseResult.exitCode = 8;
                baseResult.error = `Coverage dropped by ${dropPp} pp (${baselineCoverage}% -> ${covParsed.currentPct}%), exceeding --max-drop-pp=${maxDropPp}`;
                covFailed = true;
              }
            }
          }

          // 7. Optional composite HEAD^{tree} pass stamp on clean repo
          if (!covFailed && !fatalSignalInFlight) {
            const canMintProofStamp =
              opts.parser !== "none" &&
              baseResult.parser !== "none" &&
              typeof baseResult.parser === "string" &&
              baseResult.parser.trim().length > 0 &&
              !opts.retried &&
              !opts.stochastic &&
              typeof baseResult.executedTests === "number" &&
              Number.isInteger(baseResult.executedTests) &&
              baseResult.executedTests >= Math.max(1, minTests);
            if (opts["stamp-dir"] && canMintProofStamp) {
              const stampDir = isAbsolute(opts["stamp-dir"])
                ? opts["stamp-dir"]
                : resolve(repoDir, opts["stamp-dir"]);
              const excludedForClean = [stampDir, logDir];
              if (typeof opts["state-file"] === "string" && opts["state-file"].trim()) {
                const sf = resolveStateFilePath(repoDir, opts["state-file"]);
                excludedForClean.push(sf, `${sf}.lock`);
              }
              const dirtyPaths = listDirtyPaths(repoDir, excludedForClean);
              const treeRes = runGit(repoDir, ["rev-parse", "HEAD^{tree}"]);
              const headRes = runGit(repoDir, ["rev-parse", "HEAD"]);
              if (dirtyPaths.length === 0 && treeRes.status === 0 && headRes.status === 0) {
                const treeHash = treeRes.stdout.trim();
                const hostFingerprint = computeDefaultHostFingerprint();
                const gateId =
                  typeof opts["step-id"] === "string" && opts["step-id"].trim()
                    ? opts["step-id"].trim()
                    : "default";
                const canonicalArgv = resolveCommandArgv(opts.cmd, Boolean(opts.shell));
                const proofKey = computeProofStampKey({
                  treeHash,
                  gateId,
                  canonicalArgv,
                  parser: opts.parser,
                  minTests,
                  hostFingerprint,
                });
                const stampPath = join(stampDir, `${treeHash}-${proofKey.slice(0, 16)}.json`);
                writeFileAtomic(
                  stampPath,
                  `${JSON.stringify(
                    {
                      schemaVersion: 2,
                      proofKey,
                      treeHash,
                      headSha: headRes.stdout.trim(),
                      gateId,
                      cmd: opts.cmd,
                      canonicalArgv,
                      requestedParser: opts.parser,
                      parser: baseResult.parser,
                      minTests,
                      executedTests: baseResult.executedTests,
                      ok: true,
                      retried: false,
                      stochastic: false,
                      hostFingerprint,
                      passedAt: new Date().toISOString(),
                      ttlSeconds: stampTtlSec,
                    },
                    null,
                    2,
                  )}\n`,
                );
                baseResult.stampWritten = stampPath;
                baseResult.proofKey = proofKey;
              }
            }

            baseResult.ok = true;
            baseResult.exitCode = 0;
          }
        }
      }

      // 8. Optional atomic locked .gate-state.json persistence (2-Stage Resume)
      if (!fatalSignalInFlight && (typeof opts["state-file"] === "string" || typeof opts["step-id"] === "string")) {
        const persisted = await persistGateStepState({
          repoDir,
          opts,
          logFile,
          runnerOpt,
          baseResult,
          runStartedAt,
        });
        baseResult.stateFile = persisted.stateFile;
        baseResult.stepInputDigest = persisted.stepInputDigest;
      }

      if (regime !== null) {
        let failedCount = baseResult.ok ? 0 : 1;
        let failedPackages = baseResult.ok ? 0 : 1;
        if (typeof opts["junit-file"] === "string") {
          const junitPath = isAbsolute(opts["junit-file"])
            ? opts["junit-file"]
            : resolve(repoDir, opts["junit-file"]);
          if (existsSync(junitPath)) {
            try {
              const cases = parseJunitXml(readFileSync(junitPath, "utf8"));
              const failedCases = cases.filter((tc) => tc.status === "fail" || tc.status === "error");
              failedCount = failedCases.length;
              failedPackages = new Set(failedCases.map((tc) => tc.classname || tc.file || "default")).size;
            } catch {
              // Keep command-level failure count
            }
          }
        }
        const effectiveExit =
          runRes.commandExitCode === 137 || baseResult.exitCode === 75
            ? runRes.commandExitCode === 137
              ? 137
              : 75
            : baseResult.exitCode;
        baseResult.failFast = evaluateFailFast({
          regime,
          failedCount,
          failedPackages,
          exitCode: effectiveExit,
          maxFailures,
          maxFailedPkgs,
        });
      }
    }
  } finally {
    if (!fatalSignalInFlight) {
      for (const sig of fatalSignals) {
        process.removeListener(sig, onFatalSignal);
      }
      cleanupLock();
    }
  }

  emitAndExit(format, baseResult);
}

if (isMainModule(import.meta.url, process.argv[1])) {
  main();
}
