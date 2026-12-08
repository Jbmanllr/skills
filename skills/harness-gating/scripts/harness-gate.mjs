#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { constants as osConstants, hostname, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  NARROWING_ENV_VARS,
  WORKLOAD_PROFILES,
  checkFreeDiskGb,
  checkGitHooksIntegrity,
  computeWorkers,
  detectActiveNarrowingEnvVars,
  evaluatePreflight,
  flushAndExit,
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
  computeDeclaredEnvDigest,
  computeDefaultHostFingerprint,
  computeLptShards,
  computeProofStampKey,
  computeWorkingTreeDigest,
  evaluateFailFast,
  evaluateStage1Exit,
  evaluateStepReuse,
  extractDeclaredEnvMap,
  handleResumePlanMode,
  handleShardJunitsMode,
  handleShardPlanMode,
  handleUpdateDurationsMode,
  isPlaywrightLastFailedFileNonEmpty,
  isPytestLastFailedCacheNonEmpty,
  loadGateState,
  parseJunitXml,
  persistGateStepState,
  resolveCommandArgv,
  resolveDigestExcludePaths,
  resolveStateFilePath,
  runPlanMode,
  splitCommandArgs,
  supersedeProofStamp,
  updateDurationEwma,
  validateProofStamp,
  verifyShardCompleteness,
  withGateStateLock,
  writeFileAtomic,
} from "./gate-resume.mjs";

export {
  NARROWING_ENV_VARS,
  WORKLOAD_PROFILES,
  acquireHeavySlot,
  buildNormalizedCoveragePolicy,
  buildStage1Plan,
  canReuseStep,
  checkLockedBaselineTests,
  computeDeclaredEnvDigest,
  computeDefaultHostFingerprint,
  computeLptShards,
  computeProofStampKey,
  computeWorkers,
  computeWorkingTreeDigest,
  countJunitRetryElements,
  detectActiveNarrowingEnvVars,
  evaluateFailFast,
  evaluatePreflight,
  evaluateStage1Exit,
  evaluateStepReuse,
  flushAndExit,
  isCriticalPressure,
  isPlaywrightLastFailedFileNonEmpty,
  isPytestLastFailedCacheNonEmpty,
  killProcessTree,
  loadGateState,
  parseCoverageFile,
  parseCtestTests,
  parseExecutedTests,
  parseGoTests,
  parseJunitXml,
  parseLinuxCgroup,
  parseMacVmStat,
  parsePlaywrightTests,
  parsePytestTests,
  parseSwiftTests,
  probeHostResources,
  readLinuxCgroupTree,
  releaseHeavySlot,
  resolveDefaultTmpNamespaceDir,
  signalExitCode,
  supersedeProofStamp,
  updateDurationEwma,
  validateProofStamp,
  verifyRequiredTests,
  verifyShardCompleteness,
  withGateStateLock,
};

const HELP_TEXT = `Usage:
  Execution mode:
    node <skill-dir>/scripts/harness-gate.mjs --cmd <command> [options]

  Probe & Adaptive Workers mode (delegates to gate-probe.mjs):
    node <skill-dir>/scripts/harness-gate.mjs --probe [--sample-sec 0|1] [options]
    node <skill-dir>/scripts/harness-gate.mjs --workers-for <profile> [options]

  Preflight mode (delegates to gate-probe.mjs):
    node <skill-dir>/scripts/harness-gate.mjs --preflight [options]

  Plan & 2-Stage Resume mode (delegates resume/sharding to gate-resume.mjs):
    node <skill-dir>/scripts/harness-gate.mjs --plan [options]
    node <skill-dir>/scripts/harness-gate.mjs --resume-plan [--state-file <path>] [options]

  LPT Sharding & Duration EWMA mode (delegates to gate-resume.mjs):
    node <skill-dir>/scripts/harness-gate.mjs --shard-plan --tests-file <path> --shards <K> [options]
    node <skill-dir>/scripts/harness-gate.mjs --tests-file <path> --shard-junits <csv> [options]
    node <skill-dir>/scripts/harness-gate.mjs --update-durations --durations-file <path> --shard-junits <csv> [options]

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
  --parser <kind>                 auto|node|vitest|jest|playwright|pytest|nextest|go|swift|ctest|none (default: auto)
  --baseline-coverage <pct>       Baseline coverage percentage (0-100)
  --coverage-file <path>          Path to lcov.info, coverage-summary.json, or cobertura XML
  --coverage-metric <kind>        Coverage metric: line | branch (default: line)
  --max-drop-pp <n>               Max allowed coverage drop in percentage points (default: 0.5, --freshbrew: 2.5, max: 5.0)
  --freshbrew                     Use FreshBrew coverage tolerance preset (default --max-drop-pp 2.5)
  --lock-tests-from <sha>         Git baseline SHA for read-only locked test check
  --lock-test-paths <csv>         Comma-separated repo-relative paths or dirs locked since --lock-tests-from
  --check-hooks                   Verify core.hooksPath is not redirected to /dev/null or missing dir
  --allow-narrowed-env            Allow execution when narrowing env vars are set (blocks proof/Stage-2 publication)
  --declared-env <csv>            Comma-separated env var names folded into inputDigest and proofKey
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
  --junit-file <path>             JUnit XML report path to record failed test IDs and executed count
  --require-test-id <csv>         Comma-separated test IDs that must pass in JUnit or structured output
  --require-test-pattern <regex>  Regex that at least one passing test ID in JUnit or structured output must match
  --runner <name>                 auto|vitest|playwright|jest|nextest|pytest|go|xcodebuild|ctest
  --regime <kind>                 Post-run advisory fail-fast regime: preflight | local | ci
  --max-failures <n>              CI regime circuit-breaker failure threshold (default: 15)
  --max-failed-pkgs <n>           CI regime circuit-breaker package threshold (default: 3)
  --format <fmt>                  json | text (default: json)

Probe, Workers & Preflight Options:
  --probe                         Probe host/container CPU, RAM, cgroup v2, PSI, FD limit, and disk
  --workers-for <profile>         Compute dynamic W for: unit|ts-build|browser-unit|e2e-browser|pg-integration|rust-nextest|ios-sim
  --sample-sec <0|1>              Telemetry sample window in seconds (default: 0 for <100ms probe)
  --other-slots <n>               Number of active co-tenant heavy slots (default: 0)
  --max-connections <n>           Database max_connections budget for pg-integration profile
  --pool-max <n>                  Per-worker DB pool max for pg-integration profile (default: 10; requires --max-connections)
  --preflight                     Run <3s infra admission check (disk, pressure, FD warn, env, bins, tree, hooks)
  --require-bins <csv>            Comma-separated executables required on PATH in --preflight
  --check-clean                   Require clean git working tree in --preflight

Plan & Resume Options:
  --plan                          Compute fail-open diff scope and HEAD^{tree} / Stage 2 resume status
  --resume-plan                   Emit Stage 1 failed-first runner commands from .gate-state.json
  --base <ref>                    Base git ref for changed-file diff
  --config <path>                 Optional .gate-plan.json config path
  --config-ref <ref>              Load .gate-plan.json strictly from a trusted git ref (<ref>:<path>)
  --resume                        Check --stamp-dir and/or --state-file for reuse status
  --no-resume                     Disable stamp/state reuse (overrides --resume and skips stamp/state lookup)
  --vitest-version <semver>       Installed Vitest version (enables --last-failed on >= 5.1 with --vitest-cache)
  --vitest-cache                  Indicate Vitest failure cache is present
  --last-failed-file <path>       Playwright last-run JSON file (verified non-empty before --last-failed)
  --pytest-last-failed-file <p>   pytest .pytest_cache/v/cache/lastfailed path (verified non-empty before --lf)
  --playwright-project <name>     Optional Playwright project name to verify against .last-run.json metadata

LPT Sharding & Duration EWMA Options:
  --shard-plan, --lpt-plan        Build balanced Graham LPT shards with break-even gate
  --shards <K>                    Requested shard count (positive integer, default: 1)
  --durations-file <path>         JSON file storing per-test duration history and miss counts
  --tests-file <path>             Newline-delimited or JSON array file of planned/active test IDs
  --boot-sec <n>                  Per-shard boot overhead in seconds for 2*K*boot break-even check (default: 0)
  --update-durations              Update durations file via clamped EWMA with stale-key pruning
  --shard-junits <csv>            Comma-separated JUnit XML files for completeness check and/or duration update
  --shard-exit-codes <csv>        Comma-separated integer shard exit codes matching --shard-junits
  --allow-missing-shard-exits     Opt in to --shard-junits verification without --shard-exit-codes
  --full-run                      Mark duration update as a full suite run (prunes missing keys immediately)
  --stalled                       Mark run as stalled (skips EWMA update to prevent outlier poisoning)
  --critical-pressure             Mark run as under critical pressure (skips EWMA update)
  --run-exit-code <n>             Suite exit code for --update-durations guard (default: 0)
  -h, --help                      Show this help and exit 0

Exit codes:
  0    Pass
  1    Wrapped command failed, shard mismatch, or runtime error
  2    Usage or parse error
  5    pytest NO_TESTS_COLLECTED (widen Stage 1) or cargo-nextest RERUN_TESTS_OUTSTANDING
  7    Executed test count below --min-tests
  8    Coverage drop exceeded --max-drop-pp (or stale coverage file)
  9    Locked baseline test modified
  11   Tampered or invalid core.hooksPath
  75   Infra/admission failure (heavy-slot busy, low disk, critical pressure, narrowing env, preflight fault)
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
  if (typeof baseSha !== "string" || !baseSha.trim()) {
    throw new Error("Invalid --lock-tests-from ref: must be a non-empty git ref");
  }
  const ref = baseSha.trim();
  if (ref.startsWith("-") || /[\s\0]/.test(baseSha)) {
    throw new Error(`Invalid --lock-tests-from ref "${baseSha}": unsafe git ref`);
  }
  const verifyTree = runGit(repoDir, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{tree}`,
  ]);
  if (verifyTree.status !== 0) {
    throw new Error(
      `Invalid --lock-tests-from ref "${baseSha}": ${(verifyTree.stderr || "").trim()}`,
    );
  }
  const resolvedTree = verifyTree.stdout.trim();
  const verifyRef = runGit(repoDir, ["rev-parse", "--verify", "--end-of-options", ref]);
  const baselineSha = verifyRef.status === 0 ? verifyRef.stdout.trim() : resolvedTree;

  const lockedPaths = pathsCsv
    .split(",")
    .map(normalizeRepoPath)
    .filter(Boolean);
  if (lockedPaths.length === 0) {
    throw new Error("--lock-test-paths must contain at least one path");
  }

  const changed = new Set();
  for (const args of [
    [
      "-c",
      "core.quotepath=false",
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      "--end-of-options",
      resolvedTree,
      "HEAD",
      "--",
    ],
    [
      "-c",
      "core.quotepath=false",
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      "--end-of-options",
      resolvedTree,
      "--",
    ],
    ["-c", "core.quotepath=false", "ls-files", "-z", "--others", "--exclude-standard"],
  ]) {
    const res = runGit(repoDir, args);
    if (res.status !== 0) {
      throw new Error(
        `Locked baseline test check failed (git ${args.join(" ")} exited ${res.status}): ${(res.stderr || "").trim()}`,
      );
    }
    for (const rawPath of res.stdout.split("\0")) {
      if (!rawPath) continue;
      const norm = normalizeRepoPath(rawPath);
      if (norm) changed.add(norm);
    }
  }

  const modified = [];
  for (const locked of lockedPaths) {
    const dirPrefix = locked.endsWith("/") ? locked : `${locked}/`;
    for (const ch of changed) {
      if (ch === locked || ch.startsWith(dirPrefix)) {
        modified.push(ch);
      }
    }
  }

  const uniqueModified = [...new Set(modified)].sort();
  return {
    ok: uniqueModified.length === 0,
    baselineSha,
    lockedPaths,
    modified: uniqueModified,
  };
}

function resolveDefaultTmpNamespaceDir(options = {}) {
  const baseTmp = options.baseTmp ?? tmpdir();
  const isPosix = (options.platform ?? process.platform) !== "win32";
  const currentUid =
    typeof options.uid === "number"
      ? options.uid
      : typeof process.getuid === "function"
        ? process.getuid()
        : null;
  const uidLabel = currentUid !== null ? String(currentUid) : "user";
  const nsDir = join(baseTmp, `harness-gate-${uidLabel}`);

  if (!isPosix) {
    mkdirSync(nsDir, { recursive: true, mode: 0o700 });
    return nsDir;
  }

  try {
    mkdirSync(nsDir, { mode: 0o700 });
  } catch (err) {
    if (err && err.code === "ENOENT") {
      mkdirSync(baseTmp, { recursive: true });
      try {
        mkdirSync(nsDir, { mode: 0o700 });
      } catch (retryErr) {
        if (!retryErr || retryErr.code !== "EEXIST") {
          throw retryErr;
        }
      }
    } else if (!err || err.code !== "EEXIST") {
      throw err;
    }
  }

  let st;
  try {
    st = lstatSync(nsDir);
  } catch (err) {
    throw new Error(`Unsafe tmp namespace "${nsDir}": unable to lstat (${err.message})`);
  }

  const isOwnedDir =
    !st.isSymbolicLink() &&
    st.isDirectory() &&
    (currentUid === null || st.uid === currentUid);

  if (isOwnedDir && (st.mode & 0o077) !== 0) {
    try {
      chmodSync(nsDir, 0o700);
      st = lstatSync(nsDir);
    } catch {
      // Re-verified below; fail closed on mismatch
    }
  }

  const verified =
    !st.isSymbolicLink() &&
    st.isDirectory() &&
    (currentUid === null || st.uid === currentUid) &&
    (st.mode & 0o077) === 0;

  if (!verified) {
    throw new Error(
      `Unsafe tmp namespace "${nsDir}": expected non-symlink directory owned by uid ${uidLabel} with mode 0700`,
    );
  }
  return nsDir;
}

async function acquireHeavySlot(params) {
  const { repoDir, slotName, slotTimeoutSec, minDiskGb, orphanStaleMs = 5000 } = params;
  const freeDiskGb = checkFreeDiskGb(repoDir);
  if (freeDiskGb < minDiskGb) {
    return {
      acquired: false,
      reason: "disk_below_floor",
      freeDiskGb,
      minDiskGb,
      slotName,
      lockDir: null,
      token: null,
      acquiredIno: null,
      staleLockReclaimed: false,
      holder: null,
    };
  }

  const safeSlot = slotName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const lockDir = join(resolveDefaultTmpNamespaceDir(), `harness-gate-slot-${safeSlot}.lock`);
  const ownerPath = join(lockDir, "owner.json");
  const token = `${process.pid}-${Date.now()}-${randomBytes(8).toString("hex")}`;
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
      mkdirSync(lockDir, { mode: 0o700 });
      let acquiredIno = null;
      try {
        acquiredIno = statSync(lockDir, { bigint: true }).ino.toString();
      } catch {
        acquiredIno = null;
      }
      const ownerRecord = {
        pid: process.pid,
        hostname: hostname(),
        token,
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
        token,
        acquiredIno,
        staleLockReclaimed,
        holder: ownerRecord,
      };
    } catch (err) {
      if (!err || err.code !== "EEXIST") {
        throw err;
      }

      // Capture lock inode & age before inspecting holder to prevent ABA reclamation races
      let observedStat = null;
      let observedIno = null;
      try {
        observedStat = statSync(lockDir, { bigint: true });
        observedIno = observedStat.ino;
      } catch (statErr) {
        if (statErr && statErr.code === "ENOENT" && Date.now() < deadline) {
          continue;
        }
      }

      // Inspect lock holder for dead local PID or orphan empty lockdir reclamation
      const holder = readOwnerRecord(lockDir);
      lastHolder = holder;
      const lockAgeMs = observedStat ? Date.now() - Number(observedStat.mtimeMs) : 0;

      const isDeadLocalHolder =
        holder !== null &&
        typeof holder.hostname === "string" &&
        holder.hostname === hostname() &&
        Number.isInteger(holder.pid) &&
        !isPidAlive(holder.pid);
      const isOrphanEmptyLock = holder === null && observedStat !== null && lockAgeMs > orphanStaleMs;

      if (isDeadLocalHolder || isOrphanEmptyLock) {
        const guardKey = `${holder?.pid ?? "orphan"}-${observedIno ?? 0n}`;
        const claimGuardDir = `${lockDir}.reclaim-guard-${guardKey}`;
        let guardAcquired = false;
        try {
          mkdirSync(claimGuardDir, { mode: 0o700 });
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
            let currentStat = null;
            let currentIno = null;
            try {
              currentStat = statSync(lockDir, { bigint: true });
              currentIno = currentStat.ino;
            } catch (reStatErr) {
              if (reStatErr && reStatErr.code === "ENOENT") {
                lockVanished = true;
              }
            }
            const currentHolder = lockVanished ? null : readOwnerRecord(lockDir);
            const inodeMatches =
              observedIno === null || observedIno === 0n || currentIno === observedIno;
            const stillSameDeadHolder =
              !lockVanished &&
              isDeadLocalHolder &&
              inodeMatches &&
              currentHolder &&
              currentHolder.hostname === holder.hostname &&
              currentHolder.pid === holder.pid &&
              currentHolder.startedAt === holder.startedAt &&
              currentHolder.token === holder.token &&
              !isPidAlive(currentHolder.pid);
            const stillOrphanEmpty =
              !lockVanished &&
              isOrphanEmptyLock &&
              inodeMatches &&
              currentHolder === null &&
              currentStat !== null &&
              Date.now() - Number(currentStat.mtimeMs) > orphanStaleMs;

            if (stillSameDeadHolder || stillOrphanEmpty) {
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
          token: null,
          acquiredIno: null,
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

function releaseHeavySlot(lockDir, expectedToken = null, expectedIno = null) {
  if (!lockDir) return false;
  try {
    if (!existsSync(lockDir)) return false;
    if (expectedIno !== null && expectedIno !== undefined) {
      try {
        const currentIno = statSync(lockDir, { bigint: true }).ino.toString();
        if (currentIno !== String(expectedIno)) {
          return false;
        }
      } catch {
        return false;
      }
    }
    const ownerPath = join(lockDir, "owner.json");
    if (!existsSync(ownerPath)) {
      if (expectedToken) {
        return false;
      }
    } else {
      let owner;
      try {
        owner = JSON.parse(readFileSync(ownerPath, "utf8"));
      } catch {
        if (expectedToken) return false;
        owner = null;
      }
      if (owner) {
        if (
          typeof owner.hostname === "string" &&
          owner.hostname === hostname() &&
          Number.isInteger(owner.pid) &&
          owner.pid !== process.pid
        ) {
          return false;
        }
        if (expectedToken && owner.token !== expectedToken) {
          return false;
        }
      }
    }
    rmSync(lockDir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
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

function parsePytestSummaryCounts(summaryLine) {
  const passedM = /(\d+)\s+passed\b/i.exec(summaryLine);
  const failedM = /(\d+)\s+failed\b/i.exec(summaryLine);
  const errM = /(\d+)\s+errors?\b/i.exec(summaryLine);
  const xfailM = /(\d+)\s+xfailed\b/i.exec(summaryLine);
  const xpassM = /(\d+)\s+xpassed\b/i.exec(summaryLine);
  const xfailedCount = xfailM ? Number(xfailM[1]) : 0;
  return {
    parser: "pytest",
    executedTests:
      (passedM ? Number(passedM[1]) : 0) +
      (failedM ? Number(failedM[1]) : 0) +
      (errM ? Number(errM[1]) : 0) +
      (xpassM ? Number(xpassM[1]) : 0),
    xfailedCount,
  };
}

function parsePytestTests(cleanText) {
  const summaryMatches = [
    ...cleanText.matchAll(
      /=+\s*([^=\n]*\b\d+\s+(?:passed|failed|errors?|xfailed|xpassed|skipped)\b[^=\n]*)\s*=+/gi,
    ),
  ];
  if (summaryMatches.length > 0) {
    return parsePytestSummaryCounts(summaryMatches.at(-1)[1]);
  }
  const quietMatches = [
    ...cleanText.matchAll(
      /^\s*(\d+\s+(?:passed|failed|errors?|xfailed|xpassed|skipped|deselected)(?:,\s*\d+\s+(?:passed|failed|errors?|xfailed|xpassed|skipped|deselected|warnings?|reruns?))*\s+in\s+\d+(?:\.\d+)?s(?:\s*\([^)]+\))?)\s*$/gim,
    ),
  ];
  if (quietMatches.length > 0) {
    return parsePytestSummaryCounts(quietMatches.at(-1)[1]);
  }
  if (
    /=+\s*[^=\n]*\bno tests ran\b[^=\n]*=+/i.test(cleanText) ||
    /^\s*(?:collected 0 items\b|no tests ran\b)/im.test(cleanText)
  ) {
    return { parser: "pytest", executedTests: 0, xfailedCount: 0 };
  }
  return null;
}

function parseCtestTests(cleanText) {
  const matches = [
    ...cleanText.matchAll(
      /\b\d+%\s+tests?\s+passed,\s+(\d+)\s+tests?\s+failed\s+out\s+of\s+(\d+)\b/gi,
    ),
  ];
  if (matches.length > 0) {
    const lastMatch = matches.at(-1);
    const total = Number(lastMatch[2]);
    const blockStart =
      matches.length >= 2
        ? matches[matches.length - 2].index + matches[matches.length - 2][0].length
        : 0;
    const runBlock = cleanText.slice(blockStart);

    let explicitSkipped = 0;
    for (const sm of runBlock.matchAll(/\b(?:Tests?\s+skipped\s*:\s*(\d+)|(\d+)\s+tests?\s+skipped)\b/gi)) {
      const n = Number(sm[1] ?? sm[2]);
      if (Number.isFinite(n) && n > explicitSkipped) explicitSkipped = n;
    }

    let perTestSkipped = 0;
    for (const line of runBlock.split(/\r?\n/)) {
      if (!/^\s*(?:\d+\/\d+\s+)?Test\s+#\d+:/i.test(line)) continue;
      if (/\b(?:Passed|Failed)\s+\d+(?:\.\d+)?\s*sec\s*$/i.test(line)) continue;
      if (
        /\*{3}\s*(?:Skipped|Not\s+Run)\b/i.test(line) ||
        /\((?:Skipped|Not\s+Run|Disabled)\)/i.test(line) ||
        /\b(?:Skipped|Not\s+Run)\s+\d+(?:\.\d+)?\s*sec\s*$/i.test(line)
      ) {
        perTestSkipped += 1;
      }
    }

    let listSummarySkipped = 0;
    for (const line of runBlock.split(/\r?\n/)) {
      if (/^\s*\d+\s+-\s+[^\n]*\((?:Skipped|Not\s+Run|Disabled)\)\s*$/i.test(line)) {
        listSummarySkipped += 1;
      }
    }

    const skipped = Math.max(explicitSkipped, perTestSkipped, listSummarySkipped);
    return { parser: "ctest", executedTests: Math.max(0, total - skipped) };
  }
  if (/\bNo tests were found!*/i.test(cleanText)) {
    return { parser: "ctest", executedTests: 0 };
  }
  return null;
}

function parseSwiftTests(cleanText) {
  const swiftTesting = [...cleanText.matchAll(/Test run with (\d+) tests?([^\n]*)/gi)];
  if (swiftTesting.length > 0) {
    const last = swiftTesting.at(-1);
    const total = Number(last[1]);
    const rest = last[2] ?? "";
    if (/\bskipped\b/i.test(rest)) {
      return { parser: "swift", executedTests: 0 };
    }
    let skippedCount = 0;
    for (const line of cleanText.split(/\r?\n/)) {
      if (/\b(?:passed|failed)\s+after\b/i.test(line)) continue;
      if (/^\s*(?:✘|×|✗|◇|⚠)\s+Test\b[^\n]*\bskipped(?:\s*[:(]|\s+after\b|\s*$)/i.test(line)) {
        skippedCount += 1;
      }
    }
    return { parser: "swift", executedTests: Math.max(0, total - skippedCount) };
  }
  const xcTest = [
    ...cleanText.matchAll(
      /Executed (\d+) tests?,\s+with (?:(\d+) tests? skipped and )?(\d+) failures?/gi,
    ),
  ];
  if (xcTest.length > 0) {
    const last = xcTest.at(-1);
    const total = Number(last[1]);
    const skipped = last[2] ? Number(last[2]) : 0;
    return { parser: "swift", executedTests: Math.max(0, total - skipped) };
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

const GO_TEST_ACTIONS = new Set([
  "start",
  "run",
  "pause",
  "cont",
  "pass",
  "bench",
  "fail",
  "output",
  "skip",
]);

function isGoTestJsonEvent(obj) {
  if (
    !obj ||
    typeof obj !== "object" ||
    Array.isArray(obj) ||
    typeof obj.Action !== "string" ||
    !GO_TEST_ACTIONS.has(obj.Action)
  ) {
    return false;
  }
  return (
    (typeof obj.Package === "string" && obj.Package.trim().length > 0) ||
    (typeof obj.Time === "string" && obj.Time.trim().length > 0) ||
    (typeof obj.Test === "string" && obj.Test.trim().length > 0)
  );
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
      if (!isGoTestJsonEvent(obj)) continue;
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

function tryParsePlaywrightJson(trimmed) {
  const lastBraceIdx = trimmed.lastIndexOf("}");
  if (lastBraceIdx === -1) return null;

  const trySlice = (startIdx, endIdx) => {
    try {
      const obj = JSON.parse(trimmed.slice(startIdx, endIdx + 1));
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
        const passingTestIds = collectPlaywrightJsonPassingIds(obj.suites);
        return {
          parser: "playwright",
          executedTests: expected + unexpected + flaky,
          flaky,
          retried: flaky > 0,
          ...(passingTestIds.length > 0 ? { passingTestIds } : {}),
        };
      }
    } catch {
      return null;
    }
    return null;
  };

  // Collect candidate closing brace positions (lastIndexOf("}") first, then earlier line-ending "}" for trailing teardown logs containing braces)
  const endCandidates = [lastBraceIdx];
  const closeLineRe = /^[ \t]*\}[ \t]*$/gm;
  const lineEndIndices = [];
  let cm;
  while ((cm = closeLineRe.exec(trimmed)) !== null) {
    const idx = cm.index + cm[0].lastIndexOf("}");
    if (idx !== lastBraceIdx) {
      lineEndIndices.push(idx);
    }
  }
  for (let i = lineEndIndices.length - 1; i >= 0 && endCandidates.length < 16; i -= 1) {
    endCandidates.push(lineEndIndices[i]);
  }

  const startCandidates = [];
  if (trimmed.startsWith("{")) startCandidates.push(0);
  const braceStartRe = /^[ \t]*\{/gm;
  let m;
  while ((m = braceStartRe.exec(trimmed)) !== null && startCandidates.length < 64) {
    const braceIdx = m.index + m[0].length - 1;
    if (braceIdx !== 0 || !trimmed.startsWith("{")) {
      startCandidates.push(braceIdx);
    }
  }

  let attempts = 0;
  for (const endIdx of endCandidates) {
    for (const startIdx of startCandidates) {
      if (startIdx >= endIdx) continue;
      if (attempts >= 64) return null;
      attempts += 1;
      const candidate = trySlice(startIdx, endIdx);
      if (candidate) return candidate;
    }
  }
  return null;
}

const JUNIT_RETRY_ELEMENT_NAMES = new Set([
  "flakyfailure",
  "flakyerror",
  "rerunfailure",
  "rerunerror",
]);

function countJunitRetryElements(rawText) {
  if (typeof rawText !== "string" || !rawText) return 0;
  const len = rawText.length;
  let pos = 0;
  let skipElement = null;
  let count = 0;

  while (pos < len) {
    const lt = rawText.indexOf("<", pos);
    if (lt === -1) break;

    if (rawText.startsWith("<!--", lt)) {
      const endComment = rawText.indexOf("-->", lt + 4);
      if (endComment === -1) break;
      pos = endComment + 3;
      continue;
    }

    if (rawText.startsWith("<![CDATA[", lt)) {
      const endCdata = rawText.indexOf("]]>", lt + 9);
      if (endCdata === -1) break;
      pos = endCdata + 3;
      continue;
    }

    if (skipElement !== null) {
      if (rawText[lt + 1] === "/") {
        let nameEnd = lt + 2;
        while (nameEnd < len) {
          const c = rawText.charCodeAt(nameEnd);
          if (c <= 32 || c === 62) break;
          nameEnd += 1;
        }
        if (rawText.slice(lt + 2, nameEnd).toLowerCase() === skipElement) {
          const closeGt = rawText.indexOf(">", nameEnd);
          if (closeGt === -1) break;
          skipElement = null;
          pos = closeGt + 1;
          continue;
        }
      }
      pos = lt + 1;
      continue;
    }

    if (rawText.startsWith("<?", lt)) {
      const endPi = rawText.indexOf("?>", lt + 2);
      if (endPi === -1) break;
      pos = endPi + 2;
      continue;
    }

    if (rawText.startsWith("<!", lt)) {
      let i = lt + 2;
      let bracketDepth = 0;
      let inQuote = null;
      let declEnd = -1;
      while (i < len) {
        const ch = rawText[i];
        if (inQuote !== null) {
          if (ch === inQuote) inQuote = null;
        } else if (ch === '"' || ch === "'") {
          inQuote = ch;
        } else if (ch === "[") {
          bracketDepth += 1;
        } else if (ch === "]" && bracketDepth > 0) {
          bracketDepth -= 1;
        } else if (ch === ">" && bracketDepth === 0) {
          declEnd = i;
          break;
        }
        i += 1;
      }
      if (declEnd === -1) break;
      pos = declEnd + 1;
      continue;
    }

    if (rawText[lt + 1] === "/") {
      const closeGt = rawText.indexOf(">", lt + 2);
      if (closeGt === -1) break;
      pos = closeGt + 1;
      continue;
    }

    let nameEnd = lt + 1;
    while (nameEnd < len) {
      const c = rawText.charCodeAt(nameEnd);
      if (c <= 32 || c === 47 || c === 62) break;
      nameEnd += 1;
    }
    const lowerName = rawText.slice(lt + 1, nameEnd).toLowerCase();
    if (!lowerName) {
      pos = lt + 1;
      continue;
    }

    let tagEnd = -1;
    let inQuote = null;
    let lastNonSpaceOutsideQuote = "";
    for (let i = nameEnd; i < len; i += 1) {
      const ch = rawText[i];
      if (inQuote !== null) {
        if (ch === inQuote) {
          inQuote = null;
          lastNonSpaceOutsideQuote = ch;
        }
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === ">") {
        tagEnd = i;
        break;
      } else if (rawText.charCodeAt(i) > 32) {
        lastNonSpaceOutsideQuote = ch;
      }
    }
    if (tagEnd === -1) break;

    const selfClosing = lastNonSpaceOutsideQuote === "/";
    if (lowerName === "system-out" || lowerName === "system-err") {
      if (!selfClosing) skipElement = lowerName;
    } else if (JUNIT_RETRY_ELEMENT_NAMES.has(lowerName)) {
      count += 1;
    }
    pos = tagEnd + 1;
  }

  return count;
}

function parsePlaywrightTests(cleanText) {
  const trimmed = cleanText.trim();
  if (!trimmed) return null;

  // 1. Playwright JSON reporter output (including after leading dotenv/setup banners)
  const jsonParsed = tryParsePlaywrightJson(trimmed);
  if (jsonParsed) return jsonParsed;

  // 2. JUnit XML reporter output emitted to stdout
  if (trimmed.startsWith("<") && /<(?:testsuites|testsuite)\b/i.test(trimmed)) {
    try {
      const cases = parseJunitXml(trimmed);
      const passed = cases.filter((tc) => tc.status === "pass").length;
      const failed = cases.filter((tc) => tc.status === "fail" || tc.status === "error").length;
      const flaky = countJunitRetryElements(trimmed);
      return {
        parser: "playwright",
        executedTests: passed,
        failed,
        flaky,
        retried: flaky > 0,
        fromJunit: true,
        testCases: cases,
      };
    } catch {
      // Fall through
    }
  }

  // 3. Playwright zero-tests error line
  if (/^(?:Error:\s*)?No tests found\.?\s*$/im.test(cleanText)) {
    return { parser: "playwright", executedTests: 0, flaky: 0, retried: false };
  }

  // 4. Playwright list / line / dot summary lines (e.g. "  4 passed (2.3s)", "  1 failed", "  1 flaky", "  2 skipped (0.5s)")
  const durationRe = "\\(\\s*\\d+(?:\\.\\d+)?\\s*(?:ms|s|m|h)(?:\\s+\\d+(?:\\.\\d+)?\\s*(?:ms|s|m|h))*\\s*\\)";
  const passedTimedRe = new RegExp(`^\\s*(\\d+)\\s+passed\\s+${durationRe}\\s*$`, "i");
  const skippedTimedRe = new RegExp(`^\\s*(\\d+)\\s+skipped\\s+${durationRe}\\s*$`, "i");
  const flakyTimedRe = new RegExp(`^\\s*(\\d+)\\s+flaky\\s+${durationRe}\\s*$`, "i");
  const failedTimedRe = new RegExp(`^\\s*(\\d+)\\s+failed\\s+${durationRe}\\s*$`, "i");
  const failedRe = new RegExp(`^\\s*(\\d+)\\s+failed(?:\\s+${durationRe})?\\s*$`, "i");
  const flakyRe = new RegExp(`^\\s*(\\d+)\\s+flaky(?:\\s+${durationRe})?\\s*$`, "i");
  const auxSummaryRe = new RegExp(
    `^\\s*\\d+\\s+(?:skipped|did not run|interrupted|timed out)(?:\\s+${durationRe})?\\s*$`,
    "i",
  );
  const nonTitleDetailRe = /^\s*(?:Error:|Expected:|Received:|Call log:|at\s+|\d+\)\s+)/;

  const lines = cleanText.split(/\r?\n/);
  const hasPlaywrightBanner = /^\s*Running\s+\d+\s+tests?\s+using\s+\d+\s+workers?\b/im.test(cleanText);
  let anchorIdx = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (
      passedTimedRe.test(line) ||
      skippedTimedRe.test(line) ||
      flakyTimedRe.test(line) ||
      failedTimedRe.test(line)
    ) {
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
  let skippedListingLines = 0;
  // Walk backward across epilogue summary lines, allowing indented test titles under flaky/failed headings
  for (let i = anchorIdx; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    let m;
    if ((m = passedTimedRe.exec(line))) {
      passed += Number(m[1]);
      skippedListingLines = 0;
    } else if ((m = failedRe.exec(line))) {
      failed += Number(m[1]);
      skippedListingLines = 0;
    } else if ((m = flakyRe.exec(line))) {
      flaky += Number(m[1]);
      skippedListingLines = 0;
    } else if (skippedTimedRe.test(line) || auxSummaryRe.test(line)) {
      skippedListingLines = 0;
    } else if (
      /^\s{4,}\S/.test(line) &&
      !nonTitleDetailRe.test(line) &&
      skippedListingLines < 500
    ) {
      skippedListingLines += 1;
    } else {
      break;
    }
  }

  return {
    parser: "playwright",
    executedTests: passed + failed + flaky,
    flaky,
    retried: flaky > 0,
  };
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
    ctest: (text) => parseCtestTests(text),
    go: (text) => parseGoTests(text, options),
  };
  if (parserKind !== "auto") {
    const res = parsers[parserKind](cleanText);
    return res ?? { parser: parserKind, executedTests: 0 };
  }
  for (const kind of ["node", "nextest", "vitest", "jest", "go", "ctest", "swift", "pytest", "playwright"]) {
    const res = parsers[kind](cleanText);
    if (res !== null) return res;
  }
  return { parser: null, executedTests: 0 };
}

function parseCoverageFile(filePath, options = {}) {
  const metric = options?.metric ?? "line";
  if (metric !== "line" && metric !== "branch") {
    throw new Error(`Invalid coverage metric "${metric}" (expected "line" or "branch")`);
  }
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
    const key = metric === "branch" ? "branches" : "lines";
    const pct = data?.total?.[key]?.pct;
    if (typeof pct !== "number" || !Number.isFinite(pct)) {
      throw new Error(`Invalid coverage-summary.json: missing numeric total.${key}.pct`);
    }
    return { format: "coverage-summary", metric, currentPct: Number(pct.toFixed(4)) };
  }

  // 2. Cobertura XML
  if (trimmed.startsWith("<")) {
    const rootTagMatch = /<coverage\b[^>]*>/i.exec(trimmed);
    if (!rootTagMatch) {
      throw new Error(`Invalid coverage XML: missing <coverage> root element`);
    }
    const scope = rootTagMatch[0];
    const attrName = metric === "branch" ? "branch-rate" : "line-rate";
    const attrRe = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([0-9.]+)"|'([0-9.]+)')`, "i");
    const m = attrRe.exec(scope);
    if (!m) {
      throw new Error(`Invalid coverage XML: missing ${attrName} attribute on <coverage>`);
    }
    const rawRate = m[1] ?? m[2];
    const rate = Number(rawRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
      throw new Error(`Invalid XML ${attrName}: ${rawRate}`);
    }
    return { format: "cobertura", metric, currentPct: Number((rate * 100).toFixed(4)) };
  }

  // 3. lcov.info (accumulate LF/LH vs DA and BRF/BRH vs BRDA per end_of_record block)
  let totalLinesFound = 0;
  let totalLinesHit = 0;
  let totalBranchesFound = 0;
  let totalBranchesHit = 0;
  let sawBranchData = false;
  let sawLcovMarker = false;

  let recHasLf = false;
  let recHasLh = false;
  let recLf = 0;
  let recLh = 0;
  let recDaTotal = 0;
  let recDaHit = 0;
  let recHasBrf = false;
  let recHasBrh = false;
  let recBrf = 0;
  let recBrh = 0;
  let recBrdaTotal = 0;
  let recBrdaHit = 0;
  let recDirty = false;

  const parseLcovCount = (rawVal, label) => {
    const parsed = parseStrictNumber(rawVal, { integer: true, min: 0 });
    if (parsed === null) {
      throw new Error(`Invalid lcov.info: non-numeric or negative ${label} (${rawVal}) in ${filePath}`);
    }
    return parsed;
  };

  const flushRecord = () => {
    if (!recDirty) return;
    if (recHasLh && !recHasLf) {
      throw new Error(`Invalid lcov.info: LH without explicit LF in ${filePath}`);
    }
    if (recHasLf) {
      if (recLh > recLf) {
        throw new Error(`Invalid lcov.info: LH (${recLh}) exceeds LF (${recLf}) in ${filePath}`);
      }
      totalLinesFound += recLf;
      totalLinesHit += recLh;
    } else {
      totalLinesFound += recDaTotal;
      totalLinesHit += recDaHit;
    }
    if (recHasBrh && !recHasBrf) {
      throw new Error(`Invalid lcov.info: BRH without explicit BRF in ${filePath}`);
    }
    if (recHasBrf) {
      if (recBrh > recBrf) {
        throw new Error(`Invalid lcov.info: BRH (${recBrh}) exceeds BRF (${recBrf}) in ${filePath}`);
      }
      sawBranchData = true;
      totalBranchesFound += recBrf;
      totalBranchesHit += recBrh;
    } else if (recBrdaTotal > 0) {
      sawBranchData = true;
      totalBranchesFound += recBrdaTotal;
      totalBranchesHit += recBrdaHit;
    }
    recHasLf = false;
    recHasLh = false;
    recLf = 0;
    recLh = 0;
    recDaTotal = 0;
    recDaHit = 0;
    recHasBrf = false;
    recHasBrh = false;
    recBrf = 0;
    recBrh = 0;
    recBrdaTotal = 0;
    recBrdaHit = 0;
    recDirty = false;
  };

  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith("SF:")) {
      if (recDirty) flushRecord();
      sawLcovMarker = true;
    } else if (line.startsWith("TN:")) {
      sawLcovMarker = true;
    } else if (line === "end_of_record") {
      sawLcovMarker = true;
      flushRecord();
    } else if (line.startsWith("LF:")) {
      sawLcovMarker = true;
      recHasLf = true;
      recDirty = true;
      recLf += parseLcovCount(line.slice(3), "LF");
    } else if (line.startsWith("LH:")) {
      sawLcovMarker = true;
      recHasLh = true;
      recDirty = true;
      recLh += parseLcovCount(line.slice(3), "LH");
    } else if (line.startsWith("DA:")) {
      sawLcovMarker = true;
      recDirty = true;
      const parts = line.slice(3).split(",");
      if (parts.length >= 2) {
        recDaTotal += 1;
        if ((Number(parts[1]) || 0) > 0) recDaHit += 1;
      }
    } else if (line.startsWith("BRF:")) {
      sawLcovMarker = true;
      recHasBrf = true;
      recDirty = true;
      recBrf += parseLcovCount(line.slice(4), "BRF");
    } else if (line.startsWith("BRH:")) {
      sawLcovMarker = true;
      recHasBrh = true;
      recDirty = true;
      recBrh += parseLcovCount(line.slice(4), "BRH");
    } else if (line.startsWith("BRDA:")) {
      sawLcovMarker = true;
      recDirty = true;
      const parts = line.slice(5).split(",");
      if (parts.length >= 4) {
        recBrdaTotal += 1;
        const taken = parts[3].trim();
        if (taken !== "-" && (Number(taken) || 0) > 0) {
          recBrdaHit += 1;
        }
      }
    }
  }
  flushRecord();

  if (!sawLcovMarker) {
    throw new Error(`Unrecognized coverage format in ${filePath}`);
  }
  if (metric === "branch") {
    if (!sawBranchData) {
      throw new Error(`Invalid lcov.info: branch coverage (BRF/BRH or BRDA) is absent in ${filePath}`);
    }
    const pct = totalBranchesFound === 0 ? 0 : (totalBranchesHit / totalBranchesFound) * 100;
    return { format: "lcov", metric, currentPct: Number(pct.toFixed(4)) };
  }
  const pct = totalLinesFound === 0 ? 0 : (totalLinesHit / totalLinesFound) * 100;
  return { format: "lcov", metric, currentPct: Number(pct.toFixed(4)) };
}

function buildNormalizedCoveragePolicy(opts) {
  if (typeof opts?.["baseline-coverage"] !== "string") {
    return null;
  }
  const coverageMetric = String(opts["coverage-metric"] ?? "line").trim().toLowerCase();
  if (coverageMetric !== "line" && coverageMetric !== "branch") {
    throw new Error(`--coverage-metric must be "line" or "branch" (got "${coverageMetric}")`);
  }
  const baselineCoverage = parseStrictNumber(opts["baseline-coverage"], { min: 0, max: 100 });
  if (baselineCoverage === null) {
    throw new Error("--baseline-coverage must be a number in [0, 100]");
  }
  const freshbrew = Boolean(opts.freshbrew);
  const rawMaxDropPp =
    typeof opts["max-drop-pp"] === "string"
      ? opts["max-drop-pp"]
      : freshbrew
        ? "2.5"
        : "0.5";
  const maxDropPp = parseStrictNumber(rawMaxDropPp, { min: 0, max: 5.0 });
  if (maxDropPp === null) {
    throw new Error("--max-drop-pp must be between 0 and 5.0");
  }
  return {
    baselineCoverage,
    coverageMetric,
    maxDropPp,
    freshbrew,
  };
}

function collectPlaywrightJsonPassingIds(suites, prefix = [], out = []) {
  if (!Array.isArray(suites)) return out;
  for (const suite of suites) {
    if (!suite || typeof suite !== "object") continue;
    const title = typeof suite.title === "string" && suite.title.trim() ? suite.title.trim() : "";
    const nextPrefix = title ? [...prefix, title] : prefix;
    if (Array.isArray(suite.specs)) {
      for (const spec of suite.specs) {
        if (!spec || typeof spec !== "object") continue;
        const specTitle =
          typeof spec.title === "string" && spec.title.trim() ? spec.title.trim() : "";
        const specFile =
          typeof spec.file === "string" && spec.file.trim()
            ? spec.file.trim()
            : typeof suite.file === "string" && suite.file.trim()
              ? suite.file.trim()
              : "";
        const testsArr = Array.isArray(spec.tests) ? spec.tests : [];
        const hasPassing = testsArr.some(
          (t) =>
            t &&
            (t.status === "expected" ||
              t.status === "flaky" ||
              (Array.isArray(t.results) && t.results.some((r) => r && r.status === "passed"))),
        );
        if (hasPassing && specTitle) {
          const fullTitle = [...nextPrefix, specTitle].join(" › ");
          if (specFile) out.push(`${specFile}::${specTitle}`);
          out.push(fullTitle);
          if (fullTitle !== specTitle) out.push(specTitle);
        }
      }
    }
    if (Array.isArray(suite.suites)) {
      collectPlaywrightJsonPassingIds(suite.suites, nextPrefix, out);
    }
  }
  return out;
}

function collectPassingTestIds({ parsedJunitCases = null, parsedTests = null, cleanOutput = "" }) {
  const ids = new Set();
  if (Array.isArray(parsedJunitCases)) {
    for (const tc of parsedJunitCases) {
      if (tc && tc.status === "pass" && typeof tc.id === "string" && tc.id) {
        ids.add(tc.id);
      }
    }
  }
  if (Array.isArray(parsedTests?.testCases)) {
    for (const tc of parsedTests.testCases) {
      if (tc && tc.status === "pass" && typeof tc.id === "string" && tc.id) {
        ids.add(tc.id);
      }
    }
  }
  if (Array.isArray(parsedTests?.passingTestIds)) {
    for (const id of parsedTests.passingTestIds) {
      if (typeof id === "string" && id) ids.add(id);
    }
  }
  if (typeof cleanOutput === "string" && cleanOutput) {
    // Go test -json passing events
    for (const line of cleanOutput.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith("{")) {
        try {
          const obj = JSON.parse(trimmed);
          if (
            isGoTestJsonEvent(obj) &&
            obj.Action === "pass" &&
            typeof obj.Test === "string" &&
            obj.Test.trim().length > 0
          ) {
            const pkg = typeof obj.Package === "string" ? obj.Package.trim() : "";
            const testName = obj.Test.trim();
            ids.add(pkg ? `${pkg}::${testName}` : testName);
          }
        } catch {
          // Ignore non-JSON lines
        }
      }
    }
    // Go test -v passing lines
    for (const m of cleanOutput.matchAll(/^\s*---\s+PASS:\s+(\S+)/gm)) {
      ids.add(m[1]);
    }
    // Node TAP passing lines (exclude # SKIP / # TODO)
    for (const m of cleanOutput.matchAll(/^\s*ok\s+\d+\s+-\s+(.+?)\s*$/gm)) {
      const label = m[1].trim();
      if (!/#\s*(?:SKIP|TODO)\b/i.test(label) && label) {
        ids.add(label);
      }
    }
    // Node spec passing lines
    for (const m of cleanOutput.matchAll(/^\s*(?:✔|✓)\s+(.+?)\s+\(\d+(?:\.\d+)?(?:ms|s)\)\s*$/gm)) {
      const label = m[1].trim();
      if (label) ids.add(label);
    }
  }
  return [...ids];
}

function verifyRequiredTests({ passingTestIds = [], requiredIds = [], requiredPattern = null }) {
  const passList = Array.isArray(passingTestIds) ? passingTestIds : [];
  const reqList = Array.isArray(requiredIds) ? requiredIds.filter(Boolean) : [];
  const missingIds = [];
  for (const reqId of reqList) {
    const matched = passList.some((id) =>
      reqId.includes("::") ? id === reqId : id === reqId || id.endsWith(`::${reqId}`),
    );
    if (!matched) {
      missingIds.push(reqId);
    }
  }
  const patternMatched =
    requiredPattern instanceof RegExp ? passList.some((id) => requiredPattern.test(id)) : null;
  const ok = missingIds.length === 0 && (requiredPattern instanceof RegExp ? patternMatched : true);
  return {
    ok,
    requiredIds: reqList,
    missingIds,
    requiredPattern: requiredPattern instanceof RegExp ? requiredPattern.source : null,
    patternMatched,
    passingTestCount: passList.length,
  };
}

function captureFileFingerprint(filePath) {
  if (!filePath || !existsSync(filePath)) {
    return { existed: false, mtimeMs: null, ctimeMs: null, size: null, ino: null };
  }
  try {
    const st = statSync(filePath, { bigint: true });
    return {
      existed: true,
      mtimeMs: st.mtimeNs,
      ctimeMs: st.ctimeNs,
      size: st.size,
      ino: st.ino,
    };
  } catch {
    return { existed: false, mtimeMs: null, ctimeMs: null, size: null, ino: null };
  }
}

function isFileModifiedDuringRun(preFp, postFp) {
  if (!postFp || !postFp.existed) return false;
  if (!preFp || !preFp.existed) return true;
  return (
    postFp.mtimeMs !== preFp.mtimeMs ||
    postFp.ctimeMs !== preFp.ctimeMs ||
    postFp.size !== preFp.size ||
    postFp.ino !== preFp.ino
  );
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

const MAX_TAIL_BYTES = 16 * 1024 * 1024;

function closeWriteStream(stream) {
  if (!stream) return Promise.resolve();
  return new Promise((resolveStream) => {
    if (stream.writableFinished || stream.closed || stream.destroyed) {
      resolveStream();
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(fallbackTimer);
      resolveStream();
    };
    const fallbackTimer = setTimeout(done, 1000);
    if (typeof fallbackTimer.unref === "function") {
      fallbackTimer.unref();
    }
    stream.once("close", done);
    stream.once("finish", done);
    stream.once("error", done);
    try {
      stream.end();
    } catch {
      done();
    }
  });
}

function killProcessTree(params) {
  const {
    pid,
    platform = process.platform,
    useProcessGroup = platform !== "win32",
    signalName = "SIGTERM",
    spawnSyncFn = spawnSync,
    killFn = process.kill,
    childKillFn = null,
  } = params ?? {};

  if (!Number.isInteger(pid) || pid <= 0) {
    return {
      teardownMode: platform === "win32" ? "windows_taskkill_force" : "posix_process_group",
      ok: false,
      verified: false,
    };
  }

  if (platform === "win32") {
    try {
      const res = spawnSyncFn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      const ok = Boolean(res && !res.error && (res.status === 0 || res.status === 128));
      return {
        teardownMode: "windows_taskkill_force",
        ok,
        status: res?.status ?? null,
        verified: ok,
      };
    } catch {
      return {
        teardownMode: "windows_taskkill_force",
        ok: false,
        status: null,
        verified: false,
      };
    }
  }

  try {
    if (useProcessGroup) {
      killFn(-pid, signalName);
      return { teardownMode: "posix_process_group", ok: true, verified: true };
    }
    if (typeof childKillFn === "function") {
      childKillFn(signalName);
    } else {
      killFn(pid, signalName);
    }
    return { teardownMode: "direct_child", ok: true, verified: true };
  } catch (err) {
    const alreadyGone = Boolean(err && err.code === "ESRCH");
    return {
      teardownMode: useProcessGroup ? "posix_process_group" : "direct_child",
      ok: alreadyGone,
      verified: alreadyGone,
    };
  }
}

function runWrappedCommand(params) {
  const {
    cmd,
    useShell,
    repoDir,
    timeoutSec,
    drainMs = DEFAULT_DRAIN_MS,
    env,
    logFile = null,
    maxTailBytes = MAX_TAIL_BYTES,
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

    const logStream = logFile ? createWriteStream(logFile, { flags: "w" }) : null;
    if (logStream) {
      logStream.on("error", () => {
        // Avoid uncaught stream error if log path becomes unwritable
      });
    }

    const useProcessGroup = process.platform !== "win32";
    const teardownMode =
      process.platform === "win32"
        ? "windows_taskkill_force"
        : useProcessGroup
          ? "posix_process_group"
          : "direct_child";
    const child = spawn(spawnBin, spawnArgs, {
      cwd: repoDir,
      env,
      shell: false,
      detached: useProcessGroup,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const tailChunks = [];
    let tailBytes = 0;
    let outputTruncated = false;
    const capBytes = Math.max(1024, Number(maxTailBytes) || MAX_TAIL_BYTES);
    const appendChunk = (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (logStream && !logStream.destroyed && !logStream.writableEnded) {
        logStream.write(buf);
      }
      if (buf.length >= capBytes) {
        tailChunks.length = 0;
        tailChunks.push(buf.subarray(buf.length - capBytes));
        tailBytes = capBytes;
        outputTruncated = true;
        return;
      }
      tailChunks.push(buf);
      tailBytes += buf.length;
      while (tailBytes > capBytes && tailChunks.length > 0) {
        const excess = tailBytes - capBytes;
        const head = tailChunks[0];
        if (head.length <= excess) {
          tailChunks.shift();
          tailBytes -= head.length;
        } else {
          tailChunks[0] = head.subarray(excess);
          tailBytes -= excess;
        }
        outputTruncated = true;
      }
    };
    child.stdout.on("data", appendChunk);
    child.stderr.on("data", appendChunk);

    let timedOut = false;
    let childExited = false;
    let childExitCode = null;
    let childExitSignal = null;
    let childClosed = false;
    let resolved = false;
    let spawnFailed = false;
    let leakedDescendantsSwept = false;
    let windowsTaskkillAttempted = false;
    let windowsTaskkillSucceeded = false;
    let postExitDrainTimer = null;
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

    const destroyStalledStdio = () => {
      try {
        if (child.stdout && !child.stdout.destroyed) child.stdout.destroy();
      } catch {
        // Ignore stream destroy error
      }
      try {
        if (child.stderr && !child.stderr.destroyed) child.stderr.destroy();
      } catch {
        // Ignore stream destroy error
      }
      try {
        if (typeof child.unref === "function") child.unref();
      } catch {
        // Ignore unref error
      }
    };

    const killGroupOrChild = (signalName) => {
      const pid = getValidChildPid();
      if (pid === null) return { ok: true, verified: true };
      const res = killProcessTree({
        pid,
        platform: process.platform,
        useProcessGroup,
        signalName,
        childKillFn: (sig) => child.kill(sig),
      });
      if (process.platform === "win32") {
        windowsTaskkillAttempted = true;
        if (res.ok) windowsTaskkillSucceeded = true;
      }
      return res;
    };

    const isGroupTerminated = () => {
      if (spawnFailed) return true;
      const pid = getValidChildPid();
      if (process.platform === "win32") {
        return (childClosed || childExited) && windowsTaskkillSucceeded;
      }
      if (useProcessGroup && pid !== null) {
        return (childClosed || childExited) && !isProcessGroupAlive(pid);
      }
      return childClosed || childExited;
    };

    const computeTeardownVerified = () => {
      if (spawnFailed) return true;
      const pid = getValidChildPid();
      if (process.platform === "win32") {
        const pidDead = pid === null ? true : !isPidAlive(pid);
        return windowsTaskkillAttempted ? windowsTaskkillSucceeded && pidDead : pidDead;
      }
      if (useProcessGroup && pid !== null) {
        return !isProcessGroupAlive(pid);
      }
      return pid === null ? true : !isPidAlive(pid);
    };

    const terminateChild = () => {
      if (terminatePromise) {
        return terminatePromise;
      }
      if (isGroupTerminated()) {
        return closeWriteStream(logStream);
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
          child.off("exit", onCheckTerminated);
          child.off("error", onChildError);
          closeWriteStream(logStream).then(resolveTerminate, resolveTerminate);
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
        child.once("exit", onCheckTerminated);
        child.once("error", onChildError);

        if (process.platform === "win32") {
          killGroupOrChild("SIGKILL");
          onCheckTerminated();
        } else {
          killGroupOrChild("SIGTERM");
        }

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
          if (childExited && !childClosed) {
            destroyStalledStdio();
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
      void terminateChild().then(() => {
        if (!resolved && !childClosed) {
          destroyStalledStdio();
          finalizeRun(childExited ? childExitCode : null, childExited ? childExitSignal : "SIGKILL");
        }
      });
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

    const clearAllTimers = () => {
      clearTimeout(timer);
      if (postExitDrainTimer) {
        clearTimeout(postExitDrainTimer);
        postExitDrainTimer = null;
      }
    };

    const finalizeRun = (code, signal) => {
      if (resolved) return;
      resolved = true;
      clearAllTimers();
      cleanupSignalHooks();
      const deliver = () => {
        const output = Buffer.concat(tailChunks).toString("utf8");
        const commandExitCode =
          typeof code === "number" ? code : signal ? signalExitCode(signal) : 1;
        resolvePromise({
          commandExitCode,
          signal,
          timedOut,
          output,
          outputTruncated,
          teardownMode,
          leakedDescendantsSwept,
          teardownVerified: computeTeardownVerified(),
        });
      };
      closeWriteStream(logStream).then(deliver, deliver);
    };

    child.on("error", (err) => {
      spawnFailed = true;
      childClosed = true;
      clearAllTimers();
      cleanupSignalHooks();
      closeWriteStream(logStream).then(
        () => rejectPromise(err),
        () => rejectPromise(err),
      );
    });

    child.on("exit", (code, signal) => {
      childExited = true;
      childExitCode = code;
      childExitSignal = signal;
      clearTimeout(timer);
      if (childClosed || resolved) return;

      if (terminatePromise) {
        terminatePromise.then(() => {
          if (resolved || childClosed) return;
          setTimeout(() => {
            if (!resolved && !childClosed) {
              destroyStalledStdio();
              finalizeRun(childExitCode, childExitSignal);
            }
          }, 20);
        });
        return;
      }

      const stdioGraceMs = Math.min(200, effectiveDrainMs);
      postExitDrainTimer = setTimeout(() => {
        postExitDrainTimer = null;
        if (childClosed || resolved) return;
        const pid = getValidChildPid();
        const hasLiveGroup =
          (useProcessGroup && pid !== null && isProcessGroupAlive(pid)) ||
          (process.platform === "win32" && pid !== null);
        if (hasLiveGroup) {
          leakedDescendantsSwept = true;
          process.stderr.write(
            `[harness-gate] Warning: sweeping leaked descendant process(es) holding stdio in process group -${pid} after child exit\n`,
          );
          terminateChild().then(() => {
            if (resolved) return;
            setTimeout(() => {
              if (!resolved) {
                if (!childClosed) destroyStalledStdio();
                finalizeRun(childExitCode, childExitSignal);
              }
            }, 20);
          });
        } else {
          destroyStalledStdio();
          finalizeRun(childExitCode, childExitSignal);
        }
      }, stdioGraceMs);
    });

    child.on("close", (code, signal) => {
      childClosed = true;
      clearAllTimers();
      const effectiveCode = childExited ? childExitCode : code;
      const effectiveSignal = childExited ? childExitSignal : signal;
      if (resolved) return;
      if (terminatePromise) {
        terminatePromise.then(
          () => finalizeRun(effectiveCode, effectiveSignal),
          () => finalizeRun(effectiveCode, effectiveSignal),
        );
      } else {
        const pid = getValidChildPid();
        if (useProcessGroup && pid !== null && isProcessGroupAlive(pid)) {
          leakedDescendantsSwept = true;
          process.stderr.write(
            `[harness-gate] Warning: sweeping leaked descendant process(es) in process group -${pid} after child exit\n`,
          );
          terminateChild().then(
            () => finalizeRun(effectiveCode, effectiveSignal),
            () => finalizeRun(effectiveCode, effectiveSignal),
          );
        } else {
          finalizeRun(effectiveCode, effectiveSignal);
        }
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
  const out = format === "json" ? `${JSON.stringify(payload, null, 2)}\n` : formatExecText(payload);
  return flushAndExit(out, payload.exitCode);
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
        "coverage-metric": { type: "string", default: "line" },
        "max-drop-pp": { type: "string" },
        freshbrew: { type: "boolean", default: false },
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
        "declared-env": { type: "string" },
        "allow-narrowed-env": { type: "boolean", default: false },
        retried: { type: "boolean", default: false },
        stochastic: { type: "boolean", default: false },
        "junit-file": { type: "string" },
        "require-test-id": { type: "string" },
        "require-test-pattern": { type: "string" },
        runner: { type: "string" },
        "vitest-version": { type: "string" },
        "vitest-cache": { type: "boolean", default: false },
        "last-failed-file": { type: "string" },
        "playwright-project": { type: "string" },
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
        "shard-exit-codes": { type: "string" },
        "allow-missing-shard-exits": { type: "boolean", default: false },
        "full-run": { type: "boolean", default: false },
        stalled: { type: "boolean", default: false },
        "critical-pressure": { type: "boolean", default: false },
        "run-exit-code": { type: "string", default: "0" },
        base: { type: "string" },
        config: { type: "string" },
        "config-ref": { type: "string" },
        resume: { type: "boolean", default: false },
        "no-resume": { type: "boolean", default: false },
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
    return flushAndExit(HELP_TEXT, 0);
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
  let explicitStampTtlSec = null;
  if (typeof opts["stamp-ttl-sec"] === "string") {
    explicitStampTtlSec = parseStrictNumber(opts["stamp-ttl-sec"], { integer: true, min: 1 });
    if (explicitStampTtlSec === null) {
      process.stderr.write("Usage error: --stamp-ttl-sec must be a positive integer\n");
      process.exit(2);
    }
  }
  const stampTtlSec = explicitStampTtlSec ?? DEFAULT_STAMP_TTL_SEC;

  const coverageMetric = String(opts["coverage-metric"] ?? "line").trim().toLowerCase();
  if (coverageMetric !== "line" && coverageMetric !== "branch") {
    process.stderr.write(
      `Usage error: --coverage-metric must be "line" or "branch" (got "${coverageMetric}")\n`,
    );
    process.exit(2);
  }
  const rawMaxDropPp =
    typeof opts["max-drop-pp"] === "string"
      ? opts["max-drop-pp"]
      : opts.freshbrew
        ? "2.5"
        : "0.5";
  const maxDropPp = parseStrictNumber(rawMaxDropPp, { min: 0, max: 5.0 });
  if (maxDropPp === null) {
    process.stderr.write("Usage error: --max-drop-pp must be between 0 and 5.0\n");
    process.exit(2);
  }

  let normalizedCoveragePolicy = null;
  if (typeof opts["baseline-coverage"] === "string") {
    try {
      normalizedCoveragePolicy = buildNormalizedCoveragePolicy(opts);
    } catch (err) {
      process.stderr.write(`Usage error: ${err.message}\n`);
      process.exit(2);
    }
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
      stampTtlSec: explicitStampTtlSec,
      coveragePolicy: normalizedCoveragePolicy,
    });
    return;
  }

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
        coveragePolicy: normalizedCoveragePolicy,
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

  let requiredTestIds = [];
  if (typeof opts["require-test-id"] === "string") {
    requiredTestIds = opts["require-test-id"]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (requiredTestIds.length === 0) {
      process.stderr.write("Usage error: --require-test-id must contain at least one test ID\n");
      process.exit(2);
    }
  }

  let requiredTestPattern = null;
  if (typeof opts["require-test-pattern"] === "string") {
    if (!opts["require-test-pattern"].trim()) {
      process.stderr.write("Usage error: --require-test-pattern must not be empty\n");
      process.exit(2);
    }
    try {
      requiredTestPattern = new RegExp(opts["require-test-pattern"]);
    } catch (err) {
      process.stderr.write(`Usage error: invalid --require-test-pattern: ${err.message}\n`);
      process.exit(2);
    }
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
    retried: Boolean(opts.retried),
    logFile: null,
    hooksCheck: null,
    lockedTests: null,
    heavySlot: null,
    coverage: null,
    stampWritten: null,
    stampSkippedReason: null,
    teardownMode: null,
    leakedDescendantsSwept: false,
    teardownVerified: null,
    narrowingEnvVars: [],
    reason: null,
    error: null,
  };

  // 0. Narrowing env protection (exit 75 unless --allow-narrowed-env)
  const activeNarrowingEnv = detectActiveNarrowingEnvVars(process.env);
  baseResult.narrowingEnvVars = activeNarrowingEnv;
  if (activeNarrowingEnv.length > 0 && !opts["allow-narrowed-env"]) {
    baseResult.exitCode = 75;
    baseResult.reason = "narrowing_env_active";
    baseResult.error = `Narrowing env var(s) active (${activeNarrowingEnv.join(", ")}); unset them or pass --allow-narrowed-env`;
    return emitAndExit(format, baseResult);
  }

  // 1. Hook integrity check (exit 11)
  if (opts["check-hooks"]) {
    const hooksCheck = checkGitHooksIntegrity(repoDir);
    baseResult.hooksCheck = hooksCheck;
    if (!hooksCheck.ok) {
      baseResult.exitCode = 11;
      baseResult.error = hooksCheck.reason;
      return emitAndExit(format, baseResult);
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
      return emitAndExit(format, baseResult);
    }
  }

  // 3. Unconditional fatal-signal teardown + optional heavy-slot admission lock (exit 75)
  let acquiredLockDir = null;
  let acquiredLockToken = null;
  let acquiredLockIno = null;
  let activeTerminateChild = null;
  let fatalSignalInFlight = false;
  const fatalSignals =
    process.platform === "win32"
      ? ["SIGINT", "SIGTERM", "SIGBREAK"]
      : ["SIGINT", "SIGTERM", "SIGHUP"];
  const cleanupLock = () => {
    releaseHeavySlot(acquiredLockDir, acquiredLockToken, acquiredLockIno);
    acquiredLockDir = null;
    acquiredLockToken = null;
    acquiredLockIno = null;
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
      return emitAndExit(format, baseResult);
    }
    acquiredLockDir = slotResult.lockDir;
    acquiredLockToken = slotResult.token;
    acquiredLockIno = slotResult.acquiredIno;
  }

  try {
    // 4. Execute command and persist complete log
    let logDir;
    if (opts["log-dir"]) {
      logDir = isAbsolute(opts["log-dir"])
        ? opts["log-dir"]
        : resolve(repoDir, opts["log-dir"]);
    } else {
      try {
        logDir = join(resolveDefaultTmpNamespaceDir(), "logs");
      } catch {
        logDir = mkdtempSync(join(tmpdir(), "harness-gate-logs-"));
      }
    }
    mkdirSync(logDir, { recursive: true, mode: 0o700 });
    const logFile = join(logDir, `gate-${Date.now()}-${process.pid}.log`);
    baseResult.logFile = logFile;

    // Pre-run TOCTOU snapshot for proof stamp & Stage-2 state publication
    const stampDirResolved = opts["stamp-dir"]
      ? isAbsolute(opts["stamp-dir"])
        ? opts["stamp-dir"]
        : resolve(repoDir, opts["stamp-dir"])
      : null;
    const stateFileResolved =
      typeof opts["state-file"] === "string" || typeof opts["step-id"] === "string"
        ? resolveStateFilePath(repoDir, opts["state-file"])
        : null;
    const gateId =
      typeof opts["step-id"] === "string" && opts["step-id"].trim()
        ? opts["step-id"].trim()
        : "default";
    const canonicalArgv = resolveCommandArgv(opts.cmd, Boolean(opts.shell));
    const hostFingerprint = computeDefaultHostFingerprint();
    const stepInputs =
      typeof opts["step-inputs"] === "string"
        ? opts["step-inputs"]
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    const declaredEnvMap = extractDeclaredEnvMap(opts["declared-env"], process.env);
    const declaredEnvDigest = computeDeclaredEnvDigest(opts["declared-env"], process.env);
    const coveragePolicy = normalizedCoveragePolicy;

    const covPathResolved = hasBaselineCov
      ? isAbsolute(opts["coverage-file"])
        ? opts["coverage-file"]
        : resolve(repoDir, opts["coverage-file"])
      : null;
    const junitPathResolved =
      typeof opts["junit-file"] === "string" && opts["junit-file"].trim()
        ? isAbsolute(opts["junit-file"])
          ? opts["junit-file"]
          : resolve(repoDir, opts["junit-file"])
        : null;
    const preCovFp = covPathResolved ? captureFileFingerprint(covPathResolved) : null;
    const preJunitFp = junitPathResolved ? captureFileFingerprint(junitPathResolved) : null;

    let canonicalRepoDir = repoDir;
    try {
      canonicalRepoDir = realpathSync(repoDir);
    } catch {
      // Keep resolved repoDir
    }
    const isGitTrackedReportPath = (absPath) => {
      if (!absPath) return false;
      const inLex = isPathInsideDir(absPath, repoDir);
      let candidate = absPath;
      let base = repoDir;
      if (!inLex) {
        try {
          candidate = realpathSync(absPath);
        } catch {
          candidate = resolve(absPath);
        }
        if (!isPathInsideDir(candidate, canonicalRepoDir)) return false;
        base = canonicalRepoDir;
      }
      const rel = normalizeRepoPath(relative(base, candidate));
      if (!rel || rel.startsWith("../")) return false;
      return runGit(repoDir, ["ls-files", "--error-unmatch", "--", rel]).status === 0;
    };

    const excludedForClean = [];
    if (stampDirResolved) excludedForClean.push(stampDirResolved);
    excludedForClean.push(logDir);
    if (stateFileResolved) excludedForClean.push(stateFileResolved, `${stateFileResolved}.lock`);
    if (junitPathResolved && !isGitTrackedReportPath(junitPathResolved)) {
      excludedForClean.push(junitPathResolved);
    }
    if (covPathResolved && !isGitTrackedReportPath(covPathResolved)) {
      excludedForClean.push(covPathResolved);
    }
    const digestExcludes = resolveDigestExcludePaths(
      repoDir,
      opts,
      stateFileResolved,
      stampDirResolved ?? logDir,
    );
    if (!digestExcludes.includes(logDir)) {
      digestExcludes.push(logDir);
    }
    if (
      junitPathResolved &&
      !isGitTrackedReportPath(junitPathResolved) &&
      !digestExcludes.includes(junitPathResolved)
    ) {
      digestExcludes.push(junitPathResolved);
    }
    if (
      covPathResolved &&
      !isGitTrackedReportPath(covPathResolved) &&
      !digestExcludes.includes(covPathResolved)
    ) {
      digestExcludes.push(covPathResolved);
    }

    const needsProofOrState = Boolean(stampDirResolved || stateFileResolved);
    let preClean = null;
    let preTreeHash = null;
    let preHeadSha = null;
    let preDigestInfo = null;
    if (needsProofOrState) {
      preClean = inspectGitCleanTree(repoDir, excludedForClean);
      const preTreeRes = runGit(repoDir, ["rev-parse", "HEAD^{tree}"]);
      const preHeadRes = runGit(repoDir, ["rev-parse", "HEAD"]);
      preTreeHash = preTreeRes.status === 0 ? preTreeRes.stdout.trim() : null;
      preHeadSha = preHeadRes.status === 0 ? preHeadRes.stdout.trim() : null;
      preDigestInfo = computeWorkingTreeDigest({
        repoDir,
        stepId: gateId,
        argv: canonicalArgv,
        hostFingerprint,
        inputPaths: stepInputs,
        declaredEnv: declaredEnvMap,
        excludePaths: digestExcludes,
      });
    }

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
        logFile,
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
      baseResult.commandExitCode = runRes.commandExitCode;
      baseResult.timedOut = runRes.timedOut;
      baseResult.teardownMode = runRes.teardownMode;
      baseResult.leakedDescendantsSwept = Boolean(runRes.leakedDescendantsSwept);
      baseResult.teardownVerified = runRes.teardownVerified;

      // Evaluate JUnit freshness & parse when --junit-file was specified
      let junitFresh = true;
      let junitStale = false;
      let junitMissing = false;
      let parsedJunitCases = null;
      let junitParseError = null;
      let junitFailedCount = 0;
      let junitFlakyCount = 0;
      if (junitPathResolved) {
        const postJunitFp = captureFileFingerprint(junitPathResolved);
        if (postJunitFp.existed) {
          if (!isFileModifiedDuringRun(preJunitFp, postJunitFp)) {
            junitFresh = false;
            junitStale = true;
            baseResult.junitStale = true;
          } else {
            try {
              const rawJunitXml = readFileSync(junitPathResolved, "utf8");
              parsedJunitCases = parseJunitXml(rawJunitXml);
              junitFailedCount = parsedJunitCases.filter(
                (tc) => tc.status === "fail" || tc.status === "error",
              ).length;
              junitFlakyCount = countJunitRetryElements(rawJunitXml);
            } catch (err) {
              junitParseError = err.message;
            }
          }
        } else {
          junitFresh = false;
          junitMissing = true;
          baseResult.junitMissing = true;
        }
      }

      if (runRes.timedOut) {
        baseResult.exitCode = 124;
        baseResult.error = `Command timed out after ${timeoutSec}s`;
      } else {
        const parsedTests = parseExecutedTests(runRes.output, opts.parser, { cmd: opts.cmd });
        baseResult.parser = parsedTests.parser;
        baseResult.executedTests = parsedTests.executedTests;
        baseResult.retried =
          Boolean(opts.retried) || Boolean(parsedTests.retried) || junitFlakyCount > 0;
        const observedFlaky = Math.max(parsedTests.flaky ?? 0, junitFlakyCount);
        if (observedFlaky > 0) {
          baseResult.flakyCount = observedFlaky;
        }

        if (opts.parser !== "none" && parsedJunitCases !== null) {
          const junitExecuted = parsedJunitCases.filter((tc) => tc.status === "pass").length;
          if (parsedTests.parser === null || opts.parser === "auto") {
            baseResult.executedTests = junitExecuted;
            if (parsedTests.parser === null) {
              baseResult.parser = "junit";
            }
          }
        }

        const effectiveJunitFailedCount =
          junitPathResolved
            ? junitFailedCount
            : parsedTests.fromJunit && (parsedTests.failed ?? 0) > 0
              ? parsedTests.failed
              : 0;
        if (effectiveJunitFailedCount > 0) {
          baseResult.junitFailedCount = effectiveJunitFailedCount;
        }

        const isPytestRun =
          runnerOpt === "pytest" || opts.parser === "pytest" || parsedTests.parser === "pytest";
        const cmdInvokesNextest =
          /(?:^|[\s/\\"'`])(?:cargo[- ]+nextest|nextest)(?:$|[\s"'`])/i.test(opts.cmd);
        const isNextestRun =
          !isPytestRun &&
          (runnerOpt === "nextest" ||
            opts.parser === "nextest" ||
            parsedTests.parser === "nextest" ||
            cmdInvokesNextest);
        const hasRequiredTestChecks =
          requiredTestIds.length > 0 || requiredTestPattern !== null;
        const requiredTestsCheck =
          hasRequiredTestChecks &&
          runRes.commandExitCode === 0 &&
          !junitMissing &&
          !junitStale &&
          junitParseError === null &&
          effectiveJunitFailedCount === 0
            ? verifyRequiredTests({
                passingTestIds: collectPassingTestIds({
                  parsedJunitCases,
                  parsedTests,
                  cleanOutput: stripAnsi(runRes.output),
                }),
                requiredIds: requiredTestIds,
                requiredPattern: requiredTestPattern,
              })
            : null;
        if (requiredTestsCheck !== null) {
          baseResult.requiredTests = requiredTestsCheck;
        }

        if (isPytestRun && runRes.commandExitCode === 5) {
          const stage1 = evaluateStage1Exit({
            runner: "pytest",
            exitCode: 5,
            executedTests: baseResult.executedTests,
            minExpectedTests: minTests,
          });
          baseResult.exitCode = stage1.exitCode;
          baseResult.widenToFullSuite = stage1.widenToFullSuite;
          baseResult.stage1Action = stage1.action;
          baseResult.error =
            "pytest exited 5 (NO_TESTS_COLLECTED); widen Stage 1 to full suite instead of treating as pass or exit 7";
        } else if (isNextestRun && runRes.commandExitCode === 5) {
          baseResult.exitCode = 5;
          baseResult.ok = false;
          baseResult.reason = "nextest_rerun_tests_outstanding_exit_5";
          baseResult.action = "continue_outstanding";
          baseResult.stage1Action = "continue_outstanding";
          baseResult.widenToFullSuite = false;
          baseResult.error =
            "cargo-nextest exited 5 (RERUN_TESTS_OUTSTANDING); rerun passed subset has outstanding tests remaining";
        } else if (runRes.commandExitCode !== 0) {
          baseResult.exitCode = 1;
          baseResult.error = `Wrapped command failed with exit code ${runRes.commandExitCode}`;
        } else if (junitMissing) {
          baseResult.exitCode = 1;
          baseResult.reason = "missing_junit_file";
          baseResult.error = `missing_junit_file: JUnit file was not created during this run (${junitPathResolved})`;
        } else if (junitStale) {
          baseResult.exitCode = 1;
          baseResult.reason = "stale_junit_file";
          baseResult.error = `stale_junit_file: JUnit file was not modified during this run (${junitPathResolved})`;
        } else if (junitParseError !== null) {
          baseResult.exitCode = 1;
          baseResult.reason = "invalid_junit_file";
          baseResult.error = `Invalid JUnit XML in ${junitPathResolved}: ${junitParseError}`;
        } else if (effectiveJunitFailedCount > 0) {
          baseResult.exitCode = 1;
          baseResult.reason = "junit_failed_testcases";
          baseResult.error = `junit_failed_testcases: JUnit report contains ${effectiveJunitFailedCount} failed/errored testcase(s) despite exit 0${junitPathResolved ? ` (${junitPathResolved})` : ""}`;
        } else if (requiredTestsCheck !== null && !requiredTestsCheck.ok) {
          baseResult.exitCode = 1;
          baseResult.reason = "required_test_not_passed";
          const details = [];
          if (requiredTestsCheck.missingIds.length > 0) {
            details.push(`missing required test ID(s): ${requiredTestsCheck.missingIds.join(", ")}`);
          }
          if (requiredTestsCheck.requiredPattern && !requiredTestsCheck.patternMatched) {
            details.push(`no passing test ID matched /${requiredTestsCheck.requiredPattern}/`);
          }
          baseResult.error = `required_test_not_passed: ${details.join("; ")}`;
        } else if (
          opts.parser !== "none" &&
          minTests > 0 &&
          (baseResult.executedTests === null || baseResult.executedTests < minTests)
        ) {
          // 5. Executed-test floor check (exit 7)
          baseResult.exitCode = 7;
          baseResult.error = `Executed tests (${baseResult.executedTests ?? 0}) below --min-tests=${minTests}`;
        } else {
          // 6. Coverage drop floor (exit 8)
          let covFailed = false;
          if (hasBaselineCov) {
            const postCovFp = captureFileFingerprint(covPathResolved);
            if (!postCovFp.existed) {
              const msg = `Coverage file not found: ${covPathResolved}`;
              process.stderr.write(`Error: ${msg}\n`);
              baseResult.exitCode = 2;
              baseResult.error = msg;
              covFailed = true;
            } else if (!isFileModifiedDuringRun(preCovFp, postCovFp)) {
              baseResult.exitCode = 8;
              baseResult.reason = "stale_coverage_file";
              baseResult.coverage = {
                ok: false,
                stale: true,
                reason: "stale_coverage_file",
                metric: coverageMetric,
                baselinePct: baselineCoverage,
                maxDropPp,
                file: covPathResolved,
              };
              baseResult.error = `stale_coverage_file: coverage file was not modified during this run (${covPathResolved})`;
              covFailed = true;
            } else {
              let covParsed;
              try {
                covParsed = parseCoverageFile(covPathResolved, { metric: coverageMetric });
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
                  metric: covParsed.metric,
                  baselinePct: baselineCoverage,
                  currentPct: covParsed.currentPct,
                  dropPp,
                  maxDropPp,
                };
                if (dropPp > maxDropPp) {
                  baseResult.exitCode = 8;
                  baseResult.error = `Coverage (${covParsed.metric}) dropped by ${dropPp} pp (${baselineCoverage}% -> ${covParsed.currentPct}%), exceeding --max-drop-pp=${maxDropPp}`;
                  covFailed = true;
                }
              }
            }
          }

          if (!covFailed && !fatalSignalInFlight) {
            baseResult.ok = true;
            baseResult.exitCode = 0;
          }
        }
      }

      // 7. Post-run TOCTOU check, composite pass stamp minting, or failure supersession
      let postClean = null;
      let postTreeHash = null;
      let postHeadSha = null;
      let postDigestInfo = null;
      let gitStatusFailed = false;
      let inFlightTreeDrift = false;
      if (needsProofOrState && !fatalSignalInFlight) {
        postClean = inspectGitCleanTree(repoDir, excludedForClean);
        const postTreeRes = runGit(repoDir, ["rev-parse", "HEAD^{tree}"]);
        const postHeadRes = runGit(repoDir, ["rev-parse", "HEAD"]);
        postTreeHash = postTreeRes.status === 0 ? postTreeRes.stdout.trim() : null;
        postHeadSha = postHeadRes.status === 0 ? postHeadRes.stdout.trim() : null;
        postDigestInfo = computeWorkingTreeDigest({
          repoDir,
          stepId: gateId,
          argv: canonicalArgv,
          hostFingerprint,
          inputPaths: stepInputs,
          declaredEnv: declaredEnvMap,
          excludePaths: digestExcludes,
        });
        gitStatusFailed =
          preClean?.reason === "git_status_failed" || postClean?.reason === "git_status_failed";
        inFlightTreeDrift =
          (preTreeHash !== null && postTreeHash !== preTreeHash) ||
          (preDigestInfo !== null &&
            postDigestInfo !== null &&
            postDigestInfo.digest !== preDigestInfo.digest) ||
          (preClean?.ok === true &&
            postClean?.ok === false &&
            postClean?.reason !== "git_status_failed");
      }

      const effectiveTreeHash = preTreeHash ?? postTreeHash;
      const effectiveHeadSha = preHeadSha ?? postHeadSha;
      const effectiveProofKey =
        stampDirResolved && effectiveTreeHash
          ? computeProofStampKey({
              treeHash: effectiveTreeHash,
              gateId,
              canonicalArgv,
              parser: opts.parser,
              minTests,
              hostFingerprint,
              inputDigest: preDigestInfo?.digest ?? null,
              declaredEnvDigest,
              coveragePolicy,
            })
          : null;
      const effectiveStampPath =
        stampDirResolved && effectiveTreeHash && effectiveProofKey
          ? join(stampDirResolved, `${effectiveTreeHash}-${effectiveProofKey.slice(0, 16)}.json`)
          : null;

      if (!fatalSignalInFlight && stampDirResolved) {
        if (baseResult.ok) {
          const narrowingBlocked =
            Boolean(opts["allow-narrowed-env"]) || activeNarrowingEnv.length > 0;
          const canMintProofStamp =
            opts.parser !== "none" &&
            baseResult.parser !== "none" &&
            typeof baseResult.parser === "string" &&
            baseResult.parser.trim().length > 0 &&
            !baseResult.retried &&
            !opts.stochastic &&
            !narrowingBlocked &&
            typeof baseResult.executedTests === "number" &&
            Number.isInteger(baseResult.executedTests) &&
            baseResult.executedTests >= Math.max(1, minTests);

          if (narrowingBlocked) {
            baseResult.stampSkippedReason = "narrowing_env_allowed";
          } else if (baseResult.retried) {
            baseResult.stampSkippedReason = "retried_run_not_reusable";
          } else if (opts.stochastic) {
            baseResult.stampSkippedReason = "step_stochastic";
          } else if (gitStatusFailed) {
            baseResult.stampSkippedReason = "git_status_failed";
          } else if (inFlightTreeDrift) {
            baseResult.stampSkippedReason = "in_flight_tree_drift";
          } else if (!preClean?.ok || !postClean?.ok) {
            baseResult.stampSkippedReason =
              preClean?.reason || postClean?.reason || "dirty_working_tree";
          } else if (
            canMintProofStamp &&
            effectiveTreeHash &&
            effectiveHeadSha &&
            effectiveProofKey &&
            effectiveStampPath
          ) {
            writeFileAtomic(
              effectiveStampPath,
              `${JSON.stringify(
                {
                  schemaVersion: 2,
                  outcome: "pass",
                  proofKey: effectiveProofKey,
                  treeHash: effectiveTreeHash,
                  headSha: effectiveHeadSha,
                  gateId,
                  cmd: opts.cmd,
                  canonicalArgv,
                  requestedParser: opts.parser,
                  parser: baseResult.parser,
                  minTests,
                  executedTests: baseResult.executedTests,
                  inputDigest: preDigestInfo?.digest ?? null,
                  declaredEnvDigest,
                  coveragePolicy,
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
            baseResult.stampWritten = effectiveStampPath;
            baseResult.proofKey = effectiveProofKey;
          }
        } else if (effectiveStampPath && effectiveProofKey) {
          supersedeProofStamp(effectiveStampPath, {
            proofKey: effectiveProofKey,
            treeHash: effectiveTreeHash,
            headSha: effectiveHeadSha,
            gateId,
            exitCode: baseResult.exitCode,
            cmd: opts.cmd,
            reason: baseResult.error,
          });
          baseResult.stampSuperseded = effectiveStampPath;
        }
      }

      // 8. Optional atomic locked .gate-state.json persistence (2-Stage Resume)
      if (!fatalSignalInFlight && stateFileResolved) {
        const narrowingBlocked =
          Boolean(opts["allow-narrowed-env"]) || activeNarrowingEnv.length > 0;
        const withholdStage2Pass =
          baseResult.ok && (gitStatusFailed || inFlightTreeDrift || narrowingBlocked);
        if (withholdStage2Pass) {
          baseResult.stateSkippedReason = gitStatusFailed
            ? "git_status_failed"
            : inFlightTreeDrift
              ? "in_flight_tree_drift"
              : "narrowing_env_allowed";
          if (!baseResult.stampSkippedReason) {
            baseResult.stampSkippedReason = baseResult.stateSkippedReason;
          }
        } else {
          const persisted = await persistGateStepState({
            repoDir,
            opts,
            logFile,
            runnerOpt,
            baseResult,
            runStartedAt,
            stampTtlSec: explicitStampTtlSec,
            coveragePolicy,
            junitFresh,
            precomputedDigestInfo: postDigestInfo,
          });
          baseResult.stateFile = persisted.stateFile;
          baseResult.stepInputDigest = persisted.stepInputDigest;
        }
      }

      if (regime !== null) {
        let failedCount = baseResult.ok ? 0 : 1;
        let failedPackages = baseResult.ok ? 0 : 1;
        if (parsedJunitCases !== null) {
          const failedCases = parsedJunitCases.filter(
            (tc) => tc.status === "fail" || tc.status === "error",
          );
          failedCount = failedCases.length;
          failedPackages = new Set(
            failedCases.map((tc) => tc.classname || tc.file || "default"),
          ).size;
        }
        const effectiveExit =
          runRes.commandExitCode === 137 || baseResult.exitCode === 75
            ? runRes.commandExitCode === 137
              ? 137
              : 75
            : baseResult.exitCode;
        baseResult.failFast = {
          ...evaluateFailFast({
            regime,
            failedCount,
            failedPackages,
            exitCode: effectiveExit,
            maxFailures,
            maxFailedPkgs,
          }),
          mode: "post_run_advisory",
          note: "Post-run advisory evaluation; live mid-run circuit breaking requires native runner fail-fast flags or an external orchestrator",
        };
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

  return emitAndExit(format, baseResult);
}

if (isMainModule(import.meta.url, process.argv[1])) {
  main();
}
