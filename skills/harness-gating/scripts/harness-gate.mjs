#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import {
  availableParallelism,
  freemem,
  hostname,
  loadavg,
  tmpdir,
  totalmem,
} from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HELP_TEXT = `Usage:
  Execution mode:
    node skills/harness-gating/scripts/harness-gate.mjs --cmd <command> [options]

  Probe & Adaptive Workers mode:
    node skills/harness-gating/scripts/harness-gate.mjs --probe [--sample-sec 0|1] [options]
    node skills/harness-gating/scripts/harness-gate.mjs --workers-for <profile> [options]

  Preflight mode:
    node skills/harness-gating/scripts/harness-gate.mjs --preflight [options]

  Plan & 2-Stage Resume mode:
    node skills/harness-gating/scripts/harness-gate.mjs --plan [options]
    node skills/harness-gating/scripts/harness-gate.mjs --resume-plan [--state-file <path>] [options]

  LPT Sharding & Duration EWMA mode:
    node skills/harness-gating/scripts/harness-gate.mjs --shard-plan --tests-file <path> --shards <K> [options]
    node skills/harness-gating/scripts/harness-gate.mjs --tests-file <path> --shard-junits <csv> [options]
    node skills/harness-gating/scripts/harness-gate.mjs --update-durations --durations-file <path> --shard-junits <csv> [options]

Cross-OS test execution wrapper, adaptive CPU/RAM/cgroup sizing, fast preflight,
2-stage post-fix resume, 3-regime fail-fast, LPT sharding with TF-11 pruning,
atomic heavy-slot lock, hook integrity guard, coverage drop floor, baseline test
lock, and unconditional process-group teardown.

Execution Options:
  --cmd <command>                 Command to execute (required in execution mode)
  --shell                         Run via bash -euo pipefail -c (fails closed if bash missing)
  --repo <dir>                    Repository / working directory (default: cwd)
  --log-dir <dir>                 Directory for full stdout/stderr logs
  --min-tests <n>                 Minimum executed tests required (default: 1)
  --parser <kind>                 auto|node|vitest|jest|pytest|nextest|go|swift|none (default: auto)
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
  --stamp-dir <dir>               Directory to write HEAD^{tree} pass stamp on clean exit 0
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
  --shard-plan                    Build balanced Graham LPT shards with break-even gate
  --shards <K>                    Requested shard count (positive integer, default: 1)
  --durations-file <path>         JSON file storing per-test duration history and miss counts
  --tests-file <path>             Newline-delimited or JSON array file of planned/active test IDs
  --boot-sec <n>                  Per-shard boot overhead in seconds for 2*K*boot break-even check (default: 0)
  --update-durations              Update durations file via clamped EWMA with TF-11 stale key pruning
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

const ENV_KEYS_TO_STRIP = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "NODE_TEST_CONTEXT",
];

const VALID_PARSERS = new Set([
  "auto",
  "node",
  "vitest",
  "jest",
  "pytest",
  "nextest",
  "go",
  "swift",
  "none",
]);

const VALID_STAGE1_RUNNERS = new Set([
  "auto",
  "vitest",
  "playwright",
  "jest",
  "nextest",
  "pytest",
  "go",
  "xcodebuild",
]);

const DEFAULT_DOCS_PATTERNS = [
  /^(?:README|LICENSE|CHANGELOG|CONTRIBUTING|SECURITY|CODE_OF_CONDUCT)(?:\.[a-z0-9]+)?$/i,
  /\.(?:md|mdx|txt|rst|adoc)$/i,
];

const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_DRAIN_MS = 600_000;
const MAX_TIMEOUT_SEC = Math.floor(MAX_TIMEOUT_MS / 1000);

function parseStrictNumber(raw, opts = {}) {
  const { integer = false, min = -Infinity, max = Infinity, exclusiveMin = false } = opts;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return null;
  if (integer && !Number.isInteger(value)) return null;
  if (exclusiveMin ? value <= min : value < min) return null;
  if (value > max) return null;
  return value;
}

function sanitizedEnv() {
  const env = { ...process.env };
  for (const key of ENV_KEYS_TO_STRIP) {
    delete env[key];
  }
  return env;
}

function runGit(repoDir, args) {
  return spawnSync("git", args, {
    cwd: repoDir,
    encoding: "utf8",
    env: sanitizedEnv(),
    maxBuffer: 16 * 1024 * 1024,
  });
}

function writeFileAtomic(targetPath, content) {
  const dir = resolve(targetPath, "..");
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, content, "utf8");
  renameSync(tmpPath, targetPath);
}

function sleep(ms) {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

function splitCommandArgs(command) {
  const tokens = [];
  let current = "";
  let inToken = false;
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote !== null) {
      if (ch === "\\" && quote === '"' && i + 1 < command.length) {
        const next = command[i + 1];
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          current += next;
          i += 1;
          continue;
        }
      }
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === "\\" && i + 1 < command.length) {
      current += command[i + 1];
      inToken = true;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }
  if (quote !== null) {
    throw new Error("Unterminated quote in --cmd");
  }
  if (inToken) {
    tokens.push(current);
  }
  if (tokens.length === 0) {
    throw new Error("--cmd must not be empty");
  }
  return tokens;
}

function resolveBashPath() {
  if (existsSync("/bin/bash")) return "/bin/bash";
  if (existsSync("/usr/bin/bash")) return "/usr/bin/bash";
  const probe = spawnSync("bash", ["--version"], { encoding: "utf8", env: sanitizedEnv() });
  if (probe.status === 0) return "bash";
  return null;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === "EPERM";
  }
}

function isProcessGroupAlive(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return err && err.code === "EPERM";
  }
}

// ============================================================================
// Adaptive Host / Container Telemetry Probe & Dynamic Worker Sizing (CAP-15v2)
// ============================================================================

const WORKLOAD_PROFILES = {
  unit: {
    cpuW: 0.5,
    ramWGb: 0.35,
    extraReserveGb: 0,
    knob: "--maxWorkers=W / -n W / -p W",
    computeCap: ({ cEff }) => (cEff <= 2 ? Math.max(1, cEff) : Math.min(12, Math.floor(0.65 * cEff))),
  },
  "ts-build": {
    cpuW: 1.0,
    ramWGb: 2.0,
    extraReserveGb: 0,
    knob: "turbo --concurrency=W",
    computeCap: ({ mAvailGb }) => Math.max(1, Math.min(4, Math.floor(mAvailGb / 2.0))),
  },
  "browser-unit": {
    cpuW: 1.2,
    ramWGb: 1.25,
    extraReserveGb: 0,
    knob: "--maxWorkers=W",
    computeCap: ({ cEff }) => Math.max(1, Math.min(6, Math.floor(cEff / 2))),
  },
  "e2e-browser": {
    cpuW: 1.5,
    ramWGb: 2.0,
    extraReserveGb: 0,
    knob: "playwright --workers=W",
    computeCap: ({ cEff }) => Math.max(1, Math.min(8, Math.floor(cEff / 2))),
  },
  "pg-integration": {
    cpuW: 1.5,
    ramWGb: 2.5,
    extraReserveGb: 0,
    knob: "-j W + template_*",
    computeCap: ({ maxConnections, poolMax }) => {
      if (Number.isFinite(maxConnections) && maxConnections > 0) {
        const effectivePool = Number.isFinite(poolMax) && poolMax > 0 ? poolMax : 10;
        return Math.max(1, Math.min(4, Math.floor((0.7 * maxConnections) / effectivePool)));
      }
      return 4;
    },
  },
  "rust-nextest": {
    cpuW: 1.0,
    ramWGb: 1.0,
    extraReserveGb: 0,
    knob: "CARGO_BUILD_JOBS=W / nextest -j W",
    computeCap: ({ cAvail }) => Math.max(1, cAvail),
  },
  "ios-sim": {
    cpuW: 2.5,
    ramWGb: 7.0,
    extraReserveGb: 4.0,
    knob: "GATE_SIMULATORS=W (test-without-building)",
    computeCap: () => 3,
  },
};

export function parseMacVmStat(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) return null;
  const pageSizeMatch = /page size of\s+(\d+)\s+bytes/i.exec(rawText);
  const freeMatch = /^Pages free:\s+(\d+)/m.exec(rawText);
  if (!pageSizeMatch && !freeMatch) return null;

  const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 4096;
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null;

  const readField = (re) => {
    const m = re.exec(rawText);
    return m ? Number(m[1]) : 0;
  };
  const pagesFree = readField(/^Pages free:\s+(\d+)/m);
  const pagesSpeculative = readField(/^Pages speculative:\s+(\d+)/m);
  const pagesPurgeable = readField(/^Pages purgeable:\s+(\d+)/m);
  const fileBackedPages = readField(/^File-backed pages:\s+(\d+)/m);
  const swapouts = readField(/^Swapouts:\s+(\d+)/m);

  const headroomPages = pagesFree + pagesSpeculative + pagesPurgeable + fileBackedPages;
  const mHeadroomGb = Number(((headroomPages * pageSize) / 1024 ** 3).toFixed(4));

  return {
    pageSize,
    pagesFree,
    pagesSpeculative,
    pagesPurgeable,
    fileBackedPages,
    headroomPages,
    mHeadroomGb,
    swapouts,
  };
}

function countLinuxCpuset(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let total = 0;
  for (const part of trimmed.split(",")) {
    const seg = part.trim();
    if (!seg) continue;
    const dashIdx = seg.indexOf("-");
    if (dashIdx >= 0) {
      const start = Number(seg.slice(0, dashIdx));
      const end = Number(seg.slice(dashIdx + 1));
      if (!Number.isInteger(start) || !Number.isInteger(end) || end < start || start < 0) {
        return null;
      }
      total += end - start + 1;
    } else {
      const single = Number(seg);
      if (!Number.isInteger(single) || single < 0) return null;
      total += 1;
    }
  }
  return total > 0 ? total : null;
}

function parseLinuxCpuMax(raw) {
  if (typeof raw !== "string") return null;
  const parts = raw.trim().split(/\s+/);
  if (parts.length < 2 || parts[0] === "max") return null;
  const quota = Number(parts[0]);
  const period = Number(parts[1]);
  if (!Number.isFinite(quota) || !Number.isFinite(period) || quota <= 0 || period <= 0) {
    return null;
  }
  return Math.max(1, Math.floor(quota / period));
}

function parsePositiveLimitBytes(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "max" || !/^\d+$/.test(trimmed)) return null;
  const val = Number(trimmed);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function parseNonNegativeIntBytes(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return null;
  const val = Number(trimmed);
  return Number.isFinite(val) && val >= 0 ? val : null;
}

function parsePsiMetrics(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    return { some: "unavailable", full: "unavailable" };
  }
  const someM = /^some\b[^\n]*\bavg10=(\d+(?:\.\d+)?)/m.exec(raw);
  const fullM = /^full\b[^\n]*\bavg10=(\d+(?:\.\d+)?)/m.exec(raw);
  return {
    some: someM ? Number(someM[1]) : "unavailable",
    full: fullM ? Number(fullM[1]) : "unavailable",
  };
}

export function parseLinuxCgroup(input) {
  const {
    hostNproc = 1,
    hostMemTotalBytes = null,
    hostMemAvailableBytes = null,
    procMeminfo = null,
    procSelfCgroup = null,
    isV2 = null,
    cgroupControllers = null,
    cpusetEffective = null,
    cpuMax = null,
    ancestorCpuMax = [],
    memoryMax = null,
    memoryHigh = null,
    ancestorMemoryLimits = [],
    memoryCurrent = null,
    memoryStat = null,
    memoryPressure = null,
    cpuPressure = null,
  } = input ?? {};

  let memTotalBytes = hostMemTotalBytes;
  let memAvailBytes = hostMemAvailableBytes;
  if (typeof procMeminfo === "string" && procMeminfo.trim()) {
    const totalM = /^MemTotal:\s+(\d+)\s*kB/m.exec(procMeminfo);
    const availM = /^MemAvailable:\s+(\d+)\s*kB/m.exec(procMeminfo);
    if (totalM) memTotalBytes = Number(totalM[1]) * 1024;
    if (availM) memAvailBytes = Number(availM[1]) * 1024;
  }

  let cgroupPath = null;
  if (typeof procSelfCgroup === "string") {
    const v2Line = /^0::(.*)$/m.exec(procSelfCgroup);
    if (v2Line) {
      cgroupPath = v2Line[1].trim() || "/";
    }
  }

  const detectedV2 =
    typeof isV2 === "boolean"
      ? isV2
      : typeof cgroupControllers === "string" && cgroupControllers.trim().length > 0;

  const cpuCandidates = [Math.max(1, Number(hostNproc) || 1)];
  if (detectedV2) {
    const cpusetCount = countLinuxCpuset(cpusetEffective);
    if (cpusetCount !== null) cpuCandidates.push(cpusetCount);
    const allCpuMax = [cpuMax, ...(Array.isArray(ancestorCpuMax) ? ancestorCpuMax : [])];
    for (const entry of allCpuMax) {
      const quotaCpus = parseLinuxCpuMax(entry);
      if (quotaCpus !== null) cpuCandidates.push(quotaCpus);
    }
  }
  const cEff = Math.max(1, Math.min(...cpuCandidates));

  const cgMemLimits = [];
  if (detectedV2) {
    const allMemEntries = [
      { memoryMax, memoryHigh },
      ...(Array.isArray(ancestorMemoryLimits) ? ancestorMemoryLimits : []),
    ];
    for (const entry of allMemEntries) {
      if (!entry || typeof entry !== "object") continue;
      const maxB = parsePositiveLimitBytes(entry.memoryMax);
      const highB = parsePositiveLimitBytes(entry.memoryHigh);
      if (maxB !== null) cgMemLimits.push(maxB);
      if (highB !== null) cgMemLimits.push(highB);
    }
  }

  const mCgLimitBytes = cgMemLimits.length > 0 ? Math.min(...cgMemLimits) : null;
  const effMemCandidates = [];
  if (Number.isFinite(memTotalBytes) && memTotalBytes > 0) effMemCandidates.push(memTotalBytes);
  if (mCgLimitBytes !== null) effMemCandidates.push(mCgLimitBytes);
  const mEffBytes = effMemCandidates.length > 0 ? Math.min(...effMemCandidates) : 0;
  const mEffGb = Number((mEffBytes / 1024 ** 3).toFixed(4));

  const memoryCurrentBytes = parseNonNegativeIntBytes(memoryCurrent);
  let mHeadroomGb;
  if (detectedV2 && mCgLimitBytes !== null) {
    if (memoryCurrentBytes === null) {
      mHeadroomGb = null;
    } else {
      let inactiveFile = 0;
      if (typeof memoryStat === "string") {
        const inactM = /^inactive_file\s+(\d+)/m.exec(memoryStat);
        if (inactM) inactiveFile = Number(inactM[1]);
      }
      const netUsed = Math.max(0, memoryCurrentBytes - inactiveFile);
      const cgHeadroom = Math.max(0, mCgLimitBytes - netUsed);
      const headroomBytes =
        Number.isFinite(memAvailBytes) && memAvailBytes >= 0
          ? Math.min(memAvailBytes, cgHeadroom)
          : cgHeadroom;
      mHeadroomGb = Number((headroomBytes / 1024 ** 3).toFixed(4));
    }
  } else {
    const headroomBytes = Number.isFinite(memAvailBytes) && memAvailBytes >= 0 ? memAvailBytes : 0;
    mHeadroomGb = Number((headroomBytes / 1024 ** 3).toFixed(4));
  }

  const memPsi = parsePsiMetrics(memoryPressure);
  const cpuPsi = parsePsiMetrics(cpuPressure);

  return {
    cgroupVersion: detectedV2 ? "v2" : "fallback",
    cgroupPath,
    cEff,
    mEffGb,
    mHeadroomGb,
    mCgLimitGb: mCgLimitBytes !== null ? Number((mCgLimitBytes / 1024 ** 3).toFixed(4)) : null,
    memoryCurrentBytes,
    psiMemSome: memPsi.some,
    psiMemFull: memPsi.full,
    psiCpuSome: cpuPsi.some,
  };
}

export function readLinuxCgroupTree(cgroupRoot, procSelfCgroup) {
  const rootDir = resolve(cgroupRoot || "/sys/fs/cgroup");
  const rootControllers = readTextIfExists(join(rootDir, "cgroup.controllers"));
  const isV2 = rootControllers !== null && rootControllers.trim().length > 0;
  const ancestorCpuMax = [];
  const ancestorMemoryLimits = [];
  let leafDir = rootDir;

  if (isV2 && typeof procSelfCgroup === "string") {
    const m = /^0::(.*)$/m.exec(procSelfCgroup);
    const rel = m ? m[1].trim().replace(/^\/+/, "") : "";
    const parts = rel ? rel.split("/").filter(Boolean) : [];
    const dirs = [rootDir];
    let cur = rootDir;
    for (const part of parts) {
      const next = join(cur, part);
      if (!existsSync(next)) break;
      dirs.push(next);
      cur = next;
    }
    leafDir = dirs[dirs.length - 1];
    // Include cgroup root and every intermediate directory above leafDir
    for (let i = 0; i < dirs.length - 1; i += 1) {
      const ancDir = dirs[i];
      const aCpu = readTextIfExists(join(ancDir, "cpu.max"));
      if (aCpu) ancestorCpuMax.push(aCpu);
      ancestorMemoryLimits.push({
        memoryMax: readTextIfExists(join(ancDir, "memory.max")),
        memoryHigh: readTextIfExists(join(ancDir, "memory.high")),
      });
    }
  }

  return {
    isV2,
    cgroupControllers: rootControllers,
    leafDir,
    cpusetEffective: isV2 ? readTextIfExists(join(leafDir, "cpuset.cpus.effective")) : null,
    cpuMax: isV2 ? readTextIfExists(join(leafDir, "cpu.max")) : null,
    ancestorCpuMax,
    memoryMax: isV2 ? readTextIfExists(join(leafDir, "memory.max")) : null,
    memoryHigh: isV2 ? readTextIfExists(join(leafDir, "memory.high")) : null,
    ancestorMemoryLimits,
    memoryCurrent: isV2 ? readTextIfExists(join(leafDir, "memory.current")) : null,
    memoryStat: isV2 ? readTextIfExists(join(leafDir, "memory.stat")) : null,
    memoryPressure: isV2 ? readTextIfExists(join(leafDir, "memory.pressure")) : null,
    cpuPressure: isV2 ? readTextIfExists(join(leafDir, "cpu.pressure")) : null,
  };
}

function readTextIfExists(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function probeFdLimits() {
  if (process.platform === "win32") {
    return { soft: null, hard: null, lowWarning: false };
  }
  const res = spawnSync("sh", ["-c", "ulimit -Sn; ulimit -Hn"], {
    encoding: "utf8",
    env: sanitizedEnv(),
  });
  if (res.status !== 0) {
    return { soft: null, hard: null, lowWarning: false };
  }
  const lines = res.stdout.trim().split(/\r?\n/);
  const parseLimit = (raw) => {
    if (!raw) return null;
    const t = raw.trim().toLowerCase();
    if (t === "unlimited") return "unlimited";
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  };
  const soft = parseLimit(lines[0]);
  const hard = parseLimit(lines[1]);
  const lowWarning = typeof soft === "number" && soft < 8192;
  return { soft, hard, lowWarning };
}

function parseLinuxProcStatCpu(raw) {
  if (typeof raw !== "string") return null;
  const line = /^cpu\s+(.+)$/m.exec(raw);
  if (!line) return null;
  const nums = line[1].trim().split(/\s+/).map(Number);
  if (nums.length < 4 || nums.some((n) => !Number.isFinite(n))) return null;
  const idle = nums[3] + (nums[4] ?? 0);
  const total = nums.reduce((acc, v) => acc + v, 0);
  return { idle, total };
}

function parseLinuxPswpout(raw) {
  if (typeof raw !== "string") return null;
  const m = /^pswpout\s+(\d+)/m.exec(raw);
  return m ? Number(m[1]) : null;
}

async function probeHostResources({ repoDir, sampleSec = 0 }) {
  const freeDiskGb = checkFreeDiskGb(repoDir);
  const fdLimit = probeFdLimits();
  const load1 = Number((loadavg()[0] ?? 0).toFixed(3));
  const fallbackCeff = Math.max(1, typeof availableParallelism === "function" ? availableParallelism() : 1);
  const fallbackMeffGb = Number((totalmem() / 1024 ** 3).toFixed(4));
  const fallbackHeadroomGb = Number((freemem() / 1024 ** 3).toFixed(4));
  const fallbackCidle = Number(Math.max(0, fallbackCeff - load1).toFixed(3));

  if (process.platform === "darwin") {
    const sysRes = spawnSync(
      "sysctl",
      ["-n", "hw.ncpu", "hw.memsize", "kern.memorystatus_vm_pressure_level"],
      { encoding: "utf8", env: sanitizedEnv() },
    );
    const vmEnv = { ...sanitizedEnv(), LC_ALL: "C" };
    const vm0Res = spawnSync("vm_stat", [], { encoding: "utf8", env: vmEnv });
    const vm0 = vm0Res.status === 0 ? parseMacVmStat(vm0Res.stdout) : null;

    if (sysRes.status === 0 && vm0) {
      const sysLines = sysRes.stdout.trim().split(/\r?\n/);
      const cEff = Math.max(1, Number(sysLines[0]) || fallbackCeff);
      const memBytes = Number(sysLines[1]) || totalmem();
      const mEffGb = Number((memBytes / 1024 ** 3).toFixed(4));
      const pressureLevel = Number(sysLines[2]) || 1;
      let mHeadroomGb = vm0.mHeadroomGb;
      let swapoutsDelta = 0;
      let cIdle = Number(Math.max(0, cEff - load1).toFixed(3));

      if (sampleSec === 1) {
        const ioRes = spawnSync("iostat", ["-n0", "-c", "2", "-w", "1"], {
          encoding: "utf8",
          env: vmEnv,
        });
        const vm1Res = spawnSync("vm_stat", [], { encoding: "utf8", env: vmEnv });
        const vm1 = vm1Res.status === 0 ? parseMacVmStat(vm1Res.stdout) : null;
        if (vm1) {
          mHeadroomGb = vm1.mHeadroomGb;
          swapoutsDelta = Math.max(0, vm1.swapouts - vm0.swapouts);
        }
        if (ioRes.status === 0) {
          const numericLines = ioRes.stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => /^\d+/.test(l));
          const lastLine = numericLines.at(-1);
          if (lastLine) {
            const cols = lastLine.split(/\s+/);
            const idlePct = Number(cols[2]);
            if (Number.isFinite(idlePct)) {
              cIdle = Number(((idlePct / 100) * cEff).toFixed(3));
            }
          }
        }
      }

      return {
        platform: "darwin",
        degraded: false,
        sampledSec: sampleSec,
        cEff,
        mEffGb,
        mHeadroomGb,
        cIdle,
        load1,
        pressureLevel,
        swapoutsDelta,
        freeDiskGb,
        fdLimit,
      };
    }

    return {
      platform: "darwin",
      degraded: true,
      sampledSec: sampleSec,
      cEff: fallbackCeff,
      mEffGb: fallbackMeffGb,
      mHeadroomGb: fallbackHeadroomGb,
      cIdle: fallbackCidle,
      load1,
      pressureLevel: 1,
      swapoutsDelta: 0,
      freeDiskGb,
      fdLimit,
    };
  }

  if (process.platform === "linux") {
    const procMeminfo = readTextIfExists("/proc/meminfo");
    const procSelfCgroup = readTextIfExists("/proc/self/cgroup");
    const cgTree = readLinuxCgroupTree("/sys/fs/cgroup", procSelfCgroup);

    const cg = parseLinuxCgroup({
      hostNproc: fallbackCeff,
      hostMemTotalBytes: totalmem(),
      hostMemAvailableBytes: freemem(),
      procMeminfo,
      procSelfCgroup,
      isV2: cgTree.isV2,
      cgroupControllers: cgTree.cgroupControllers,
      cpusetEffective: cgTree.cpusetEffective,
      cpuMax: cgTree.cpuMax,
      ancestorCpuMax: cgTree.ancestorCpuMax,
      memoryMax: cgTree.memoryMax,
      memoryHigh: cgTree.memoryHigh,
      ancestorMemoryLimits: cgTree.ancestorMemoryLimits,
      memoryCurrent: cgTree.memoryCurrent,
      memoryStat: cgTree.memoryStat,
      memoryPressure: cgTree.memoryPressure ?? readTextIfExists("/proc/pressure/memory"),
      cpuPressure: cgTree.cpuPressure ?? readTextIfExists("/proc/pressure/cpu"),
    });

    let cIdle = Number(Math.max(0, cg.cEff - load1).toFixed(3));
    let swapoutsDelta = 0;
    if (sampleSec === 1) {
      const cpu0 = parseLinuxProcStatCpu(readTextIfExists("/proc/stat"));
      const swap0 = parseLinuxPswpout(readTextIfExists("/proc/vmstat"));
      await sleep(1000);
      const cpu1 = parseLinuxProcStatCpu(readTextIfExists("/proc/stat"));
      const swap1 = parseLinuxPswpout(readTextIfExists("/proc/vmstat"));
      if (cpu0 && cpu1 && cpu1.total > cpu0.total) {
        const idleFrac = Math.max(0, Math.min(1, (cpu1.idle - cpu0.idle) / (cpu1.total - cpu0.total)));
        cIdle = Number((idleFrac * cg.cEff).toFixed(3));
      }
      if (swap0 !== null && swap1 !== null) {
        swapoutsDelta = Math.max(0, swap1 - swap0);
      }
    }

    return {
      platform: "linux",
      degraded: procMeminfo === null,
      sampledSec: sampleSec,
      cgroupVersion: cg.cgroupVersion,
      cgroupPath: cg.cgroupPath,
      cEff: cg.cEff,
      mEffGb: cg.mEffGb,
      mHeadroomGb: cg.mHeadroomGb,
      mCgLimitGb: cg.mCgLimitGb,
      cIdle,
      load1,
      psiMemSome: cg.psiMemSome,
      psiMemFull: cg.psiMemFull,
      psiCpuSome: cg.psiCpuSome,
      swapoutsDelta,
      freeDiskGb,
      fdLimit,
    };
  }

  return {
    platform: process.platform,
    degraded: false,
    sampledSec: sampleSec,
    cEff: fallbackCeff,
    mEffGb: fallbackMeffGb,
    mHeadroomGb: fallbackHeadroomGb,
    cIdle: fallbackCidle,
    load1,
    swapoutsDelta: 0,
    freeDiskGb,
    fdLimit,
  };
}

function isCriticalPressure(probe) {
  if (!probe || typeof probe !== "object") return false;
  if (probe.platform === "darwin" && Number(probe.pressureLevel) >= 4) {
    return true;
  }
  if (
    probe.platform === "linux" &&
    typeof probe.psiMemFull === "number" &&
    Number.isFinite(probe.psiMemFull) &&
    probe.psiMemFull >= 10
  ) {
    return true;
  }
  return false;
}

export function computeWorkers(probe, options = {}) {
  const {
    profile = "unit",
    otherSlots = 0,
    minDiskGb = 5,
    maxConnections = null,
    poolMax = null,
  } = options;

  const spec = WORKLOAD_PROFILES[profile];
  if (!spec) {
    throw new Error(
      `Unknown workload profile "${profile}" (expected one of: ${Object.keys(WORKLOAD_PROFILES).join(", ")})`,
    );
  }

  const cEff = Math.max(1, Number(probe?.cEff) || 1);
  const mEffGb = Math.max(0, Number(probe?.mEffGb) || 0);
  const mHeadroomGb = Math.max(0, Number(probe?.mHeadroomGb) || 0);
  const freeDiskGb = Number.isFinite(probe?.freeDiskGb) ? probe.freeDiskGb : Infinity;
  const swapoutsDelta = Number(probe?.swapoutsDelta) || 0;
  const cIdle =
    typeof probe?.cIdle === "number" && Number.isFinite(probe.cIdle) ? probe.cIdle : cEff;

  const cReserve = cEff >= 4 ? Math.max(1, Math.round(0.12 * cEff)) : 0;
  const cCotenant = Math.max(0, otherSlots) * Math.max(1, Math.round(0.12 * cEff));
  const mReserveGb = Number((Math.max(1.5, 0.12 * mEffGb) + spec.extraReserveGb).toFixed(4));

  const cBudget = Math.max(1, cEff - cReserve - cCotenant);
  const cAvail = Math.max(1, Math.min(cBudget, Math.max(1, Math.round(cIdle))));
  const mAvailGb = Number(Math.max(0, mHeadroomGb - mReserveGb).toFixed(4));
  const wCap = Math.max(1, spec.computeCap({ cEff, cAvail, mAvailGb, maxConnections, poolMax }));

  // Hard refusal checks (exit 75)
  let refusalReason = null;
  if (freeDiskGb < minDiskGb) {
    refusalReason = "disk_below_floor";
  } else if (mHeadroomGb < spec.ramWGb + 0.5) {
    refusalReason = "memory_headroom_critical";
  } else if (isCriticalPressure(probe)) {
    refusalReason = "critical_memory_pressure";
  }

  if (refusalReason !== null) {
    return {
      ok: false,
      admitted: false,
      exitCode: 75,
      refusalReason,
      profile,
      knob: spec.knob,
      workers: 0,
      forcedSerial: false,
      forcedSerialReasons: [],
      cEff,
      cReserve,
      cCotenant,
      cAvail,
      mEffGb,
      mHeadroomGb,
      mReserveGb,
      mAvailGb,
      wCap,
    };
  }

  const wCpu = Math.floor(cAvail / spec.cpuW);
  const wMem = Math.floor(mAvailGb / spec.ramWGb);
  let workers = Math.max(1, Math.min(wCap, wCpu, wMem));

  const forcedSerialReasons = [];
  if (probe?.platform === "darwin" && Number(probe?.pressureLevel) >= 2) {
    forcedSerialReasons.push("darwin_memory_pressure_warn");
  }
  if (swapoutsDelta > 0) {
    forcedSerialReasons.push("active_swapouts");
  }
  if (cIdle < 0.35 * cEff) {
    forcedSerialReasons.push("low_idle_cpu_ratio");
  }
  if (probe?.platform === "linux") {
    if (typeof probe.psiMemSome === "number" && probe.psiMemSome >= 15) {
      forcedSerialReasons.push("linux_psi_mem_some");
    }
    if (typeof probe.psiMemFull === "number" && probe.psiMemFull >= 2) {
      forcedSerialReasons.push("linux_psi_mem_full");
    }
    if (typeof probe.psiCpuSome === "number" && probe.psiCpuSome >= 30) {
      forcedSerialReasons.push("linux_psi_cpu_some");
    }
  }
  if (mAvailGb < 2 * spec.ramWGb) {
    forcedSerialReasons.push("memory_headroom_single_worker");
  }
  if (probe?.degraded) {
    if (profile === "unit") {
      workers = Math.min(workers, 2);
    } else {
      forcedSerialReasons.push("degraded_probe");
    }
  }

  const forcedSerial = forcedSerialReasons.length > 0;
  if (forcedSerial) {
    workers = 1;
  }

  return {
    ok: true,
    admitted: true,
    exitCode: 0,
    refusalReason: null,
    profile,
    knob: spec.knob,
    workers,
    forcedSerial,
    forcedSerialReasons,
    cEff,
    cReserve,
    cCotenant,
    cAvail,
    mEffGb,
    mHeadroomGb,
    mReserveGb,
    mAvailGb,
    wCap,
  };
}

const NARROWING_ENV_VARS = [
  "PYTEST_ADDOPTS",
  "VITEST_TEST_NAME_PATTERN",
  "PLAYWRIGHT_GREP",
  "NEXTEST_FILTER",
  "JEST_TEST_NAME_PATTERN",
];

function isExecutableFile(candidatePath) {
  try {
    if (!statSync(candidatePath).isFile()) return false;
    if (process.platform === "win32") return true;
    accessSync(candidatePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isBinaryOnPath(binName, env = process.env, repoDir = process.cwd()) {
  if (!binName) return false;
  const hasSep = binName.includes("/") || binName.includes("\\");
  if (hasSep) {
    const candidate = isAbsolute(binName) ? binName : resolve(repoDir, binName);
    return isExecutableFile(candidate);
  }
  const pathRaw = env.PATH ?? env.Path ?? "";
  const dirs = pathRaw.split(delimiter).filter(Boolean);
  const exts =
    process.platform === "win32"
      ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .map((e) => e.trim())
          .filter(Boolean)
      : [""];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, ext && !binName.toLowerCase().endsWith(ext.toLowerCase()) ? `${binName}${ext}` : binName);
      if (isExecutableFile(candidate)) return true;
    }
  }
  return false;
}

export function evaluatePreflight(params) {
  const {
    probe,
    minDiskGb = 5,
    env = {},
    missingBins = [],
    dirtyPaths = [],
    checkClean = false,
    isGitRepo = true,
    cleanTreeReason = null,
    hooksCheck = null,
  } = params ?? {};

  const failures = [];
  const warnings = [];
  const checks = {};

  const freeDiskGb = Number.isFinite(probe?.freeDiskGb) ? probe.freeDiskGb : Infinity;
  const diskOk = freeDiskGb >= minDiskGb;
  checks.disk = { ok: diskOk, freeDiskGb, minDiskGb };
  if (!diskOk) {
    failures.push(`disk_below_floor: ${freeDiskGb} GiB < ${minDiskGb} GiB`);
  }

  const criticalPressure = isCriticalPressure(probe);
  checks.pressure = {
    ok: !criticalPressure,
    platform: probe?.platform ?? null,
    pressureLevel: probe?.pressureLevel ?? null,
    psiMemFull: probe?.psiMemFull ?? null,
  };
  if (criticalPressure) {
    failures.push("critical_memory_pressure");
  }

  const fdSoft = probe?.fdLimit?.soft ?? null;
  const fdLow = typeof fdSoft === "number" && fdSoft < 8192;
  checks.fdLimit = { ok: true, soft: fdSoft, hard: probe?.fdLimit?.hard ?? null, lowWarning: fdLow };
  if (fdLow) {
    warnings.push(`fd_soft_limit_low: soft FD limit ${fdSoft} < 8192`);
  }

  const narrowingEnvVars = [];
  for (const key of NARROWING_ENV_VARS) {
    const val = env && typeof env[key] === "string" ? env[key].trim() : "";
    if (val.length > 0) {
      narrowingEnvVars.push(key);
    }
  }
  narrowingEnvVars.sort();
  checks.narrowingEnv = { ok: narrowingEnvVars.length === 0, offending: narrowingEnvVars };
  if (narrowingEnvVars.length > 0) {
    failures.push(`narrowing_env_vars_set: ${narrowingEnvVars.join(", ")}`);
  }

  const sortedMissingBins = [...new Set(missingBins.filter(Boolean))].sort();
  checks.requireBins = { ok: sortedMissingBins.length === 0, missing: sortedMissingBins };
  if (sortedMissingBins.length > 0) {
    failures.push(`missing_required_bins: ${sortedMissingBins.join(", ")}`);
  }

  const cleanList = Array.isArray(dirtyPaths) ? [...dirtyPaths].sort() : [];
  if (checkClean) {
    if (!isGitRepo) {
      const reason = cleanTreeReason || "not_a_git_repository";
      checks.cleanTree = { ok: false, reason, dirtyPaths: [] };
      failures.push(reason);
    } else if (cleanTreeReason && cleanTreeReason !== "dirty_working_tree") {
      checks.cleanTree = { ok: false, reason: cleanTreeReason, dirtyPaths: cleanList };
      failures.push(cleanTreeReason);
    } else {
      const cleanOk = cleanList.length === 0;
      checks.cleanTree = { ok: cleanOk, dirtyPaths: cleanList };
      if (!cleanOk) {
        failures.push(`dirty_working_tree: ${cleanList.length} modified/untracked path(s)`);
      }
    }
  }

  let hooksFailed = false;
  if (hooksCheck !== null && hooksCheck !== undefined) {
    checks.hooks = hooksCheck;
    if (!hooksCheck.ok) {
      hooksFailed = true;
      failures.push(`hooks_tampered: ${hooksCheck.reason ?? "invalid core.hooksPath"}`);
    }
  }

  const exitCode = hooksFailed ? 11 : failures.length > 0 ? 75 : 0;
  return {
    ok: exitCode === 0,
    exitCode,
    checks,
    failures,
    warnings,
    narrowingEnvVars,
    missingBins: sortedMissingBins,
    dirtyPaths: cleanList,
    hooksCheck: hooksCheck ?? null,
  };
}

// ============================================================================
// Linear Zero-ReDoS JUnit XML Parser & 2-Stage Post-Fix Resume (CAP-41)
// ============================================================================

function decodeXmlEntities(value) {
  return String(value).replace(/&(?:quot|apos|lt|gt|amp|#x[0-9a-fA-F]+|#[0-9]+);/g, (entity) => {
    if (entity === "&quot;") return '"';
    if (entity === "&apos;") return "'";
    if (entity === "&lt;") return "<";
    if (entity === "&gt;") return ">";
    if (entity === "&amp;") return "&";
    const cp = entity.startsWith("&#x")
      ? parseInt(entity.slice(3, -1), 16)
      : parseInt(entity.slice(2, -1), 10);
    return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : entity;
  });
}

function parseXmlAttributesLinear(attrText) {
  const attrs = {};
  const len = attrText.length;
  let i = 0;
  while (i < len) {
    while (i < len && attrText.charCodeAt(i) <= 32) i += 1;
    if (i >= len) break;
    const nameStart = i;
    while (i < len) {
      const c = attrText.charCodeAt(i);
      if (c <= 32 || c === 61 || c === 47 || c === 62) break;
      i += 1;
    }
    const name = attrText.slice(nameStart, i);
    while (i < len && attrText.charCodeAt(i) <= 32) i += 1;
    if (!name || i >= len || attrText.charCodeAt(i) !== 61) {
      while (i < len && attrText.charCodeAt(i) > 32) i += 1;
      continue;
    }
    i += 1; // skip '='
    while (i < len && attrText.charCodeAt(i) <= 32) i += 1;
    if (i >= len) break;
    const quote = attrText[i];
    if (quote === '"' || quote === "'") {
      i += 1;
      const valStart = i;
      const endQuote = attrText.indexOf(quote, i);
      if (endQuote === -1) {
        attrs[name] = decodeXmlEntities(attrText.slice(valStart));
        break;
      }
      attrs[name] = decodeXmlEntities(attrText.slice(valStart, endQuote));
      i = endQuote + 1;
    } else {
      const valStart = i;
      while (i < len && attrText.charCodeAt(i) > 32) i += 1;
      attrs[name] = decodeXmlEntities(attrText.slice(valStart, i));
    }
  }
  return attrs;
}

function finalizeParsedTestcase(attrs, status, failureParts) {
  const name = (attrs.name ?? "").trim();
  if (!name) return null;
  const classname = (attrs.classname ?? "").trim();
  const id = classname ? `${classname}::${name}` : name;
  const rawTime = attrs.time !== undefined && String(attrs.time).trim() !== "" ? Number(attrs.time) : NaN;
  const timeSec = Number.isFinite(rawTime) && rawTime >= 0 ? rawTime : null;
  const failurePayload = failureParts.join("\n").trim();
  const errorHash =
    status === "fail" || status === "error"
      ? createHash("sha256").update(failurePayload).digest("hex").slice(0, 8)
      : null;
  return {
    id,
    name,
    classname,
    file: (attrs.file ?? "").trim() || null,
    timeSec,
    status,
    errorHash,
  };
}

function parseJunitXml(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("JUnit XML is empty");
  }

  const cases = [];
  const len = rawText.length;
  let pos = 0;
  let hasRootMarker = false;
  let skipElement = null;
  let currentCase = null;
  let activeFailureTag = null;

  while (pos < len) {
    const lt = rawText.indexOf("<", pos);
    if (lt === -1) {
      if (currentCase !== null && activeFailureTag !== null) {
        currentCase.failureParts.push(rawText.slice(pos));
      }
      break;
    }

    if (skipElement === null && currentCase !== null && activeFailureTag !== null && lt > pos) {
      currentCase.failureParts.push(rawText.slice(pos, lt));
    }

    // 1. XML comment <!-- ... -->
    if (rawText.startsWith("<!--", lt)) {
      const endComment = rawText.indexOf("-->", lt + 4);
      if (endComment === -1) {
        throw new Error("Malformed JUnit XML: unterminated comment");
      }
      pos = endComment + 3;
      continue;
    }

    // 2. CDATA section <![CDATA[ ... ]]>
    if (rawText.startsWith("<![CDATA[", lt)) {
      const endCdata = rawText.indexOf("]]>", lt + 9);
      if (endCdata === -1) {
        throw new Error("Malformed JUnit XML: unterminated CDATA section");
      }
      if (skipElement === null && currentCase !== null && activeFailureTag !== null) {
        currentCase.failureParts.push(rawText.slice(lt + 9, endCdata));
      }
      pos = endCdata + 3;
      continue;
    }

    // 3. While inside <system-out> or <system-err>, ignore everything until its matching closing tag
    if (skipElement !== null) {
      if (rawText[lt + 1] === "/") {
        let nameEnd = lt + 2;
        while (nameEnd < len) {
          const c = rawText.charCodeAt(nameEnd);
          if (c <= 32 || c === 62) break;
          nameEnd += 1;
        }
        const closeName = rawText.slice(lt + 2, nameEnd).toLowerCase();
        if (closeName === skipElement) {
          const closeGt = rawText.indexOf(">", nameEnd);
          if (closeGt === -1) {
            throw new Error(`Malformed JUnit XML: unterminated </${skipElement}> tag`);
          }
          skipElement = null;
          pos = closeGt + 1;
          continue;
        }
      }
      pos = lt + 1;
      continue;
    }

    // 4. Processing instruction <? ... ?>
    if (rawText.startsWith("<?", lt)) {
      const endPi = rawText.indexOf("?>", lt + 2);
      if (endPi === -1) {
        throw new Error("Malformed JUnit XML: unterminated processing instruction");
      }
      pos = endPi + 2;
      continue;
    }

    // 5. DOCTYPE / declaration <! ... >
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
      if (declEnd === -1) {
        throw new Error("Malformed JUnit XML: unterminated declaration");
      }
      pos = declEnd + 1;
      continue;
    }

    // 6. Closing tag </name>
    if (rawText[lt + 1] === "/") {
      let nameEnd = lt + 2;
      while (nameEnd < len) {
        const c = rawText.charCodeAt(nameEnd);
        if (c <= 32 || c === 62) break;
        nameEnd += 1;
      }
      const closeName = rawText.slice(lt + 2, nameEnd).toLowerCase();
      const closeGt = rawText.indexOf(">", nameEnd);
      if (closeGt === -1) {
        throw new Error(`Malformed JUnit XML: unterminated </${closeName}> tag`);
      }
      if (activeFailureTag !== null && closeName === activeFailureTag) {
        activeFailureTag = null;
      } else if (closeName === "testcase" && currentCase !== null) {
        const tc = finalizeParsedTestcase(
          currentCase.attrs,
          currentCase.status,
          currentCase.failureParts,
        );
        if (tc) cases.push(tc);
        currentCase = null;
        activeFailureTag = null;
      }
      pos = closeGt + 1;
      continue;
    }

    // 7. Opening or self-closing tag <name ... [/]>
    let nameEnd = lt + 1;
    while (nameEnd < len) {
      const c = rawText.charCodeAt(nameEnd);
      if (c <= 32 || c === 47 || c === 62) break;
      nameEnd += 1;
    }
    const tagName = rawText.slice(lt + 1, nameEnd);
    if (!tagName) {
      pos = lt + 1;
      continue;
    }
    const lowerName = tagName.toLowerCase();

    // Linear scan to closing '>' while respecting quoted attribute values
    let tagEnd = -1;
    let inQuote = null;
    let lastNonSpaceOutsideQuote = "";
    let lastNonSpaceIdx = -1;
    for (let i = nameEnd; i < len; i += 1) {
      const ch = rawText[i];
      if (inQuote !== null) {
        if (ch === inQuote) {
          inQuote = null;
          lastNonSpaceOutsideQuote = ch;
          lastNonSpaceIdx = i;
        }
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === ">") {
        tagEnd = i;
        break;
      } else if (rawText.charCodeAt(i) > 32) {
        lastNonSpaceOutsideQuote = ch;
        lastNonSpaceIdx = i;
      }
    }
    if (tagEnd === -1) {
      throw new Error(`Malformed JUnit XML: unterminated <${tagName}> tag`);
    }

    const selfClosing = lastNonSpaceOutsideQuote === "/";
    const attrsEnd = selfClosing && lastNonSpaceIdx >= nameEnd ? lastNonSpaceIdx : tagEnd;
    const attrsRaw = rawText.slice(nameEnd, attrsEnd);

    if (lowerName === "testsuites" || lowerName === "testsuite" || lowerName === "testcase") {
      hasRootMarker = true;
    }

    if (lowerName === "system-out" || lowerName === "system-err") {
      if (!selfClosing) {
        skipElement = lowerName;
      }
    } else if (lowerName === "testcase") {
      if (currentCase !== null) {
        throw new Error("Malformed JUnit XML: unclosed <testcase> element");
      }
      const attrs = parseXmlAttributesLinear(attrsRaw);
      if (selfClosing) {
        const tc = finalizeParsedTestcase(attrs, "pass", []);
        if (tc) cases.push(tc);
      } else {
        currentCase = { attrs, status: "pass", failureParts: [] };
      }
    } else if (currentCase !== null && activeFailureTag === null) {
      if (lowerName === "failure") {
        currentCase.status = "fail";
        if (attrsRaw.trim()) currentCase.failureParts.push(attrsRaw.trim());
        if (!selfClosing) activeFailureTag = "failure";
      } else if (lowerName === "error") {
        if (currentCase.status !== "fail") currentCase.status = "error";
        if (attrsRaw.trim()) currentCase.failureParts.push(attrsRaw.trim());
        if (!selfClosing) activeFailureTag = "error";
      } else if (lowerName === "skipped") {
        if (currentCase.status === "pass") currentCase.status = "skipped";
      }
    }

    pos = tagEnd + 1;
  }

  if (skipElement !== null) {
    throw new Error(`Malformed JUnit XML: unclosed <${skipElement}> element`);
  }
  if (currentCase !== null) {
    throw new Error("Malformed JUnit XML: unclosed <testcase> element");
  }
  if (!hasRootMarker) {
    throw new Error("Invalid JUnit XML: missing <testsuites>, <testsuite>, or <testcase> element");
  }

  return cases;
}

function escapeRegexLiteral(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isVitest51OrNewer(versionStr) {
  if (typeof versionStr !== "string") return false;
  const m = /(\d+)\.(\d+)/.exec(versionStr.trim());
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > 5 || (major === 5 && minor >= 1);
}

function isPlaywrightLastFailedFileNonEmpty(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) return false;
  if (!existsSync(filePath)) return false;
  try {
    const raw = readFileSync(filePath, "utf8").trim();
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return Array.isArray(parsed.failedTests) && parsed.failedTests.length > 0;
    }
    return false;
  } catch {
    return false;
  }
}

function looksLikeJsTestFilePath(candidate) {
  if (typeof candidate !== "string") return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  if (trimmed.includes("/") || trimmed.includes("\\")) return true;
  return /\.(?:[cm]?[jt]sx?)$/i.test(trimmed);
}

function looksLikeTestFilePath(candidate) {
  if (typeof candidate !== "string") return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  if (trimmed.includes("/") || trimmed.includes("\\")) return true;
  return /\.(?:[cm]?[jt]sx?|py|rs|go|swift)$/i.test(trimmed);
}

function splitXcodebuildTargetSuite(prefix) {
  const trimmed = String(prefix ?? "").trim();
  if (!trimmed) return [];
  if (trimmed.includes("/")) {
    const parts = trimmed.split("/").filter(Boolean);
    if (parts.length === 1 && parts[0].includes(".")) {
      return parts[0].split(".").filter(Boolean);
    }
    return parts;
  }
  if (trimmed.includes(".")) {
    return trimmed.split(".").filter(Boolean);
  }
  return [trimmed];
}

function parseXcodebuildSegments(entry) {
  const rawId = typeof entry.testId === "string" ? entry.testId.trim() : "";
  if (rawId) {
    const colonIdx = rawId.indexOf("::");
    if (colonIdx >= 0) {
      const left = rawId.slice(0, colonIdx).trim();
      const right = rawId.slice(colonIdx + 2).trim();
      const leftSegs = splitXcodebuildTargetSuite(left);
      return right ? [...leftSegs, right] : leftSegs;
    }
    if (rawId.includes("/")) {
      const slashSegs = rawId.split("/").filter(Boolean);
      if (slashSegs.length === 2 && slashSegs[0].includes(".")) {
        return [...slashSegs[0].split(".").filter(Boolean), slashSegs[1]];
      }
      return slashSegs;
    }
    if (rawId.includes(".")) {
      const parenIdx = rawId.indexOf("(");
      if (parenIdx >= 0) {
        const beforeParen = rawId.slice(0, parenIdx);
        const dotSegs = beforeParen.split(".").filter(Boolean);
        if (dotSegs.length > 0) {
          dotSegs[dotSegs.length - 1] += rawId.slice(parenIdx);
          return dotSegs;
        }
      }
      return rawId.split(".").filter(Boolean);
    }
    return [rawId];
  }
  const classname = typeof entry.classname === "string" ? entry.classname.trim() : "";
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  const segs = splitXcodebuildTargetSuite(classname);
  if (name) segs.push(name);
  return segs;
}

function extractFileAndName(entry) {
  const testId = typeof entry.testId === "string" ? entry.testId.trim() : "";
  const sepIdx = testId.indexOf("::");
  const file =
    (typeof entry.file === "string" && entry.file.trim()) ||
    (typeof entry.classname === "string" && entry.classname.trim()) ||
    (sepIdx > 0 ? testId.slice(0, sepIdx).trim() : "");
  const name =
    (typeof entry.name === "string" && entry.name.trim()) ||
    (sepIdx >= 0 ? testId.slice(sepIdx + 2).trim() : testId);
  return { file, name, testId };
}

function escapeNextestLiteral(val) {
  return String(val).replaceAll("\\", "\\\\").replaceAll(")", "\\)").replaceAll(",", "\\,");
}

export function buildStage1Plan(params) {
  const {
    failedTests = [],
    runner: runnerOverride = null,
    vitestVersion = null,
    vitestCachePresent = false,
    playwrightLastFailedFile = null,
    playwrightLastFailedNonEmpty = false,
    pytestCachePresent = false,
    maxArgBytes = 32_768,
  } = params ?? {};

  const items = Array.isArray(failedTests) ? failedTests.filter((t) => t && typeof t === "object") : [];
  if (items.length === 0) {
    if (String(runnerOverride || "").trim().toLowerCase() === "pytest" && pytestCachePresent) {
      return {
        hasFailedTests: true,
        totalFailedTests: 0,
        minExpectedTests: 0,
        plans: [
          {
            runner: "pytest",
            mode: "native-last-failed",
            commands: [["pytest", "--lf", "--lfnf=none", "-x"]],
            failedTestCount: 0,
            minExpectedTests: 0,
            warnings: [],
          },
        ],
      };
    }
    return {
      hasFailedTests: false,
      totalFailedTests: 0,
      minExpectedTests: 0,
      plans: [],
    };
  }

  const byRunner = new Map();
  for (const item of items) {
    const r = String(runnerOverride || item.runner || "vitest").toLowerCase();
    if (!byRunner.has(r)) byRunner.set(r, []);
    byRunner.get(r).push(item);
  }

  const plans = [];
  let totalMinExpected = 0;

  for (const [runner, group] of byRunner.entries()) {
    const warnings = [];
    let mode = "exact-id";
    let commands = [];
    let minExpectedTests = group.length;

    if (runner === "vitest") {
      if (isVitest51OrNewer(vitestVersion) && vitestCachePresent) {
        mode = "native-last-failed";
        commands = [["vitest", "run", "--last-failed", "--bail=1"]];
      } else {
        const files = [];
        const fileSet = new Set();
        const names = [];
        const nameSet = new Set();
        for (const t of group) {
          const { file, name } = extractFileAndName(t);
          if (looksLikeJsTestFilePath(file) && !fileSet.has(file)) {
            fileSet.add(file);
            files.push(file);
          }
          if (name && !nameSet.has(name)) {
            nameSet.add(name);
            names.push(escapeRegexLiteral(name));
          }
        }
        const argv = ["vitest", "run", ...files];
        if (names.length > 0) {
          argv.push("-t", names.join("|"));
        }
        argv.push("--bail=1");
        commands = [argv];
      }
    } else if (runner === "playwright") {
      const verifiedNonEmpty =
        typeof playwrightLastFailedFile === "string" &&
        playwrightLastFailedFile.trim().length > 0 &&
        (playwrightLastFailedNonEmpty || isPlaywrightLastFailedFileNonEmpty(playwrightLastFailedFile));
      if (verifiedNonEmpty) {
        mode = "native-last-failed";
        commands = [
          [
            "playwright",
            "test",
            "--last-failed",
            "--last-failed-file",
            playwrightLastFailedFile,
            "--max-failures=1",
          ],
        ];
      } else {
        const files = [];
        const fileSet = new Set();
        const names = [];
        const nameSet = new Set();
        for (const t of group) {
          const { file, name } = extractFileAndName(t);
          if (looksLikeJsTestFilePath(file) && !fileSet.has(file)) {
            fileSet.add(file);
            files.push(file);
          }
          if (name && !nameSet.has(name)) {
            nameSet.add(name);
            names.push(escapeRegexLiteral(name));
          }
        }
        const argv = ["playwright", "test", ...files];
        if (names.length > 0) {
          argv.push("--grep", names.join("|"));
        }
        argv.push("-x");
        commands = [argv];
      }
    } else if (runner === "jest") {
      // Never use --onlyFailures (empty cache runs the full suite)
      const files = [];
      const fileSet = new Set();
      const names = [];
      const nameSet = new Set();
      for (const t of group) {
        const { file, name } = extractFileAndName(t);
        if (looksLikeJsTestFilePath(file) && !fileSet.has(file)) {
          fileSet.add(file);
          files.push(file);
        }
        if (name && !nameSet.has(name)) {
          nameSet.add(name);
          names.push(escapeRegexLiteral(name));
        }
      }
      const argv = ["jest", ...files];
      if (names.length > 0) {
        argv.push("-t", names.join("|"));
      }
      argv.push("--bail=1");
      commands = [argv];
    } else if (runner === "nextest") {
      // Default Stage 1 to JUnit -E filtersets (never -R latest in Stage 1)
      mode = "junit-filterset";
      const clauses = [];
      for (const t of group) {
        const { file, name } = extractFileAndName(t);
        const binaryId = (typeof t.binaryId === "string" && t.binaryId.trim()) || file;
        if (!name) continue;
        const clause = binaryId
          ? `(binary_id(=${escapeNextestLiteral(binaryId)}) & test(=${escapeNextestLiteral(name)}))`
          : `test(=${escapeNextestLiteral(name)})`;
        clauses.push(clause);
      }
      const limit = Math.max(64, Number(maxArgBytes) || 32_768);
      let currentBatch = [];
      let currentLen = 0;
      const flushBatch = () => {
        if (currentBatch.length === 0) return;
        commands.push(["cargo", "nextest", "run", "-E", currentBatch.join(" | "), "--fail-fast"]);
        currentBatch = [];
        currentLen = 0;
      };
      for (const clause of clauses) {
        const addedLen = currentBatch.length === 0 ? clause.length : clause.length + 3;
        if (currentBatch.length > 0 && currentLen + addedLen > limit) {
          flushBatch();
        }
        currentBatch.push(clause);
        currentLen += currentBatch.length === 1 ? clause.length : clause.length + 3;
      }
      flushBatch();
    } else if (runner === "pytest") {
      const nodeIds = [];
      const seenNodes = new Set();
      const kNames = [];
      const seenK = new Set();
      for (const t of group) {
        const tid = typeof t.testId === "string" ? t.testId.trim() : "";
        const rawFile = typeof t.file === "string" ? t.file.trim() : "";
        const { name } = extractFileAndName(t);
        const tidFilePart = tid.includes("::") ? tid.slice(0, tid.indexOf("::")).trim() : tid;

        let validNodeId = "";
        if (rawFile && /\.py$/i.test(rawFile)) {
          validNodeId = tid.startsWith(`${rawFile}::`)
            ? tid
            : name
              ? `${rawFile}::${name}`
              : rawFile;
        } else if (tidFilePart && /\.py$/i.test(tidFilePart)) {
          validNodeId = tid;
        }

        if (validNodeId) {
          if (!seenNodes.has(validNodeId)) {
            seenNodes.add(validNodeId);
            nodeIds.push(validNodeId);
          }
        } else if (name && !seenK.has(name)) {
          seenK.add(name);
          kNames.push(name);
        }
      }
      if (nodeIds.length > 0 && kNames.length === 0) {
        commands = [["pytest", ...nodeIds, "-x"]];
      } else if (nodeIds.length > 0 && kNames.length > 0) {
        commands = [
          ["pytest", ...nodeIds, "-x"],
          ["pytest", "-k", kNames.join(" or "), "-x"],
        ];
      } else if (kNames.length > 0) {
        mode = "keyword-filter";
        commands = [["pytest", "-k", kNames.join(" or "), "-x"]];
      } else if (pytestCachePresent) {
        mode = "native-last-failed";
        commands = [["pytest", "--lf", "--lfnf=none", "-x"]];
      } else {
        minExpectedTests = 0;
        commands = [];
        warnings.push("no_valid_pytest_targets_or_cache");
      }
    } else if (runner === "go") {
      // Group slash-free top-level tests with | per package; emit per-subtest ^A$/^B$ commands
      const byPkg = new Map();
      for (const t of group) {
        const { file, name } = extractFileAndName(t);
        const pkg = (typeof t.packageName === "string" && t.packageName.trim()) || file || "./...";
        if (!name) continue;
        if (!byPkg.has(pkg)) byPkg.set(pkg, { topLevel: [], subtests: [] });
        const bucket = byPkg.get(pkg);
        if (name.includes("/")) {
          if (!bucket.subtests.includes(name)) bucket.subtests.push(name);
        } else if (!bucket.topLevel.includes(name)) {
          bucket.topLevel.push(name);
        }
      }
      for (const [pkg, bucket] of byPkg.entries()) {
        if (bucket.topLevel.length === 1) {
          commands.push([
            "go",
            "test",
            "-count=1",
            "-failfast",
            pkg,
            "-run",
            `^${escapeRegexLiteral(bucket.topLevel[0])}$`,
          ]);
        } else if (bucket.topLevel.length > 1) {
          commands.push([
            "go",
            "test",
            "-count=1",
            "-failfast",
            pkg,
            "-run",
            `^(${bucket.topLevel.map(escapeRegexLiteral).join("|")})$`,
          ]);
        }
        for (const sub of bucket.subtests) {
          const subPattern = sub
            .split("/")
            .map((seg) => `^${escapeRegexLiteral(seg)}$`)
            .join("/");
          commands.push(["go", "test", "-count=1", "-failfast", pkg, "-run", subPattern]);
        }
      }
    } else if (runner === "xcodebuild") {
      const specs = [];
      const seen = new Set();
      let usedSuiteFallback = false;
      for (const t of group) {
        const segments = parseXcodebuildSegments(t);
        if (segments.length === 0) continue;
        let spec;
        if (segments.length >= 3) {
          const methodPart = segments.slice(2).join("/");
          if (methodPart.includes("(") || methodPart.includes(")")) {
            spec = `${segments[0]}/${segments[1]}`;
            usedSuiteFallback = true;
          } else {
            spec = `${segments[0]}/${segments[1]}/${methodPart}`;
          }
        } else if (segments.length === 2) {
          if (segments[1].includes("(") || segments[1].includes(")")) {
            spec = segments[0];
            usedSuiteFallback = true;
          } else {
            spec = `${segments[0]}/${segments[1]}`;
          }
        } else {
          spec = segments[0];
        }
        if (spec && !seen.has(spec)) {
          seen.add(spec);
          specs.push(spec);
        }
      }
      if (usedSuiteFallback) {
        mode = "suite-fallback";
        warnings.push("parameterized_swift_test_suite_fallback");
      }
      if (specs.length === 0) {
        minExpectedTests = 0;
        commands = [];
        warnings.push("no_valid_xcodebuild_test_ids");
      } else {
        commands = [
          ["xcodebuild", "test-without-building", ...specs.map((s) => `-only-testing:${s}`)],
        ];
      }
    } else {
      warnings.push(`unsupported_stage1_runner: ${runner}`);
    }

    totalMinExpected += minExpectedTests;
    plans.push({
      runner,
      mode,
      commands,
      failedTestCount: group.length,
      minExpectedTests,
      warnings,
    });
  }

  return {
    hasFailedTests: plans.some((p) => p.commands.length > 0),
    totalFailedTests: items.length,
    minExpectedTests: totalMinExpected,
    plans,
  };
}

const GLOBAL_INVALIDATION_BASENAMES = new Set([
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "turbo.json",
  "pyproject.toml",
  "poetry.lock",
  "uv.lock",
  "pipfile.lock",
  "cargo.toml",
  "cargo.lock",
  "go.mod",
  "go.sum",
  "package.resolved",
  "project.yml",
  "quarantine.toml",
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
  "dockerfile",
  "pytest.ini",
  "conftest.py",
  "nextest.toml",
]);

const DIGEST_SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".scratch",
  "dist",
  "target",
  ".next",
  ".venv",
  "venv",
  "DerivedData",
  "build",
  "coverage",
  ".turbo",
  ".cache",
]);

const GIT_ALWAYS_SKIP_DIRS = new Set([".git", "node_modules", ".scratch"]);
const HASH_CHUNK_SIZE = 64 * 1024;

function isGlobalInvalidationPath(relPosix) {
  const norm = normalizeRepoPath(relPosix);
  if (norm === ".config/nextest.toml") return true;
  const base = basename(norm).toLowerCase();
  if (GLOBAL_INVALIDATION_BASENAMES.has(base)) return true;
  if (/^tsconfig(?:\.[^/]+)?\.json$/i.test(base)) return true;
  if (/^dockerfile(?:\.[^/]+)?$/i.test(base)) return true;
  if (/^docker-compose(?:\.[^/]+)?\.ya?ml$/i.test(base)) return true;
  if (/^\.env(?:\.[^/]+)?$/i.test(base)) return true;
  if (/^(?:vitest|jest|playwright|next)\.config\.[^/]+$/i.test(base)) return true;
  return false;
}

function canonicalizeMaybeNonexistent(absPath) {
  const resolved = resolve(absPath);
  try {
    return realpathSync(resolved);
  } catch {
    const parent = dirname(resolved);
    if (parent !== resolved) {
      try {
        return join(realpathSync(parent), basename(resolved));
      } catch {
        return resolved;
      }
    }
    return resolved;
  }
}

function isExcludedAbs(absPath, excludedAbsList) {
  for (const ex of excludedAbsList) {
    if (isPathInsideDir(absPath, ex)) return true;
  }
  return false;
}

function shouldSkipDigestFilename(name) {
  return name === ".gate-state.json" || name.endsWith(".tmp");
}

function hasSkippedDirSegment(relPosix, skipSet) {
  const parts = relPosix.split("/");
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (skipSet.has(parts[i])) return true;
  }
  return false;
}

function hashFileInto(hash, absPath, chunkBuf) {
  const fd = openSync(absPath, "r");
  try {
    while (true) {
      const bytesRead = readSync(fd, chunkBuf, 0, chunkBuf.length, null);
      if (bytesRead <= 0) break;
      hash.update(bytesRead === chunkBuf.length ? chunkBuf : chunkBuf.subarray(0, bytesRead));
    }
  } finally {
    closeSync(fd);
  }
}

function collectDirImmediateGlobals(repoDir, dirAbs, collector, excludedAbsList) {
  if (isExcludedAbs(dirAbs, excludedAbsList)) return;
  let entries;
  try {
    entries = readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (shouldSkipDigestFilename(entry.name)) continue;
    const abs = join(dirAbs, entry.name);
    if (isExcludedAbs(abs, excludedAbsList)) continue;
    const rel = normalizeRepoPath(relative(repoDir, abs));
    if (!rel || rel.startsWith("../")) continue;
    if (!isGlobalInvalidationPath(rel)) continue;
    if (entry.isFile()) {
      collector.add(rel);
    } else if (entry.isSymbolicLink()) {
      try {
        if (statSync(abs).isFile()) {
          collector.add(rel);
        }
      } catch {
        // Broken symlink; ignore safely
      }
    }
  }
}

function listGitWorkingTreeFiles(repoDir, excludedAbsList) {
  const inside = runGit(repoDir, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.status !== 0 || inside.stdout.trim() !== "true") {
    return null;
  }
  const res = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: repoDir,
    encoding: "utf8",
    env: sanitizedEnv(),
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    return null;
  }
  const files = new Set();
  for (const raw of res.stdout.split("\0")) {
    if (!raw) continue;
    const rel = normalizeRepoPath(raw);
    if (!rel || rel.startsWith("../")) continue;
    if (shouldSkipDigestFilename(basename(rel))) continue;
    if (hasSkippedDirSegment(rel, GIT_ALWAYS_SKIP_DIRS)) continue;
    const abs = resolve(repoDir, rel);
    if (isExcludedAbs(abs, excludedAbsList)) continue;
    try {
      if (statSync(abs).isFile()) {
        files.add(rel);
      }
    } catch {
      // Deleted tracked file or dangling symlink
    }
  }
  return files;
}

function walkWorkingTreeFiles(repoDir, currentDir, collector, options = {}) {
  const {
    excludedAbsList = [],
    filterRel = null,
    visitedRealDirs = new Set([repoDir]),
  } = options;
  let entries;
  try {
    entries = readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = join(currentDir, entry.name);
    if (isExcludedAbs(abs, excludedAbsList)) continue;
    const rel = normalizeRepoPath(relative(repoDir, abs));
    if (!rel || rel.startsWith("../")) continue;
    if (entry.isDirectory()) {
      if (DIGEST_SKIP_DIRS.has(entry.name)) continue;
      let realDir = abs;
      try {
        realDir = realpathSync(abs);
      } catch {
        continue;
      }
      if (visitedRealDirs.has(realDir)) continue;
      visitedRealDirs.add(realDir);
      walkWorkingTreeFiles(repoDir, abs, collector, {
        excludedAbsList,
        filterRel,
        visitedRealDirs,
      });
    } else if (entry.isFile()) {
      if (shouldSkipDigestFilename(entry.name)) continue;
      if (!filterRel || filterRel(rel)) {
        collector.add(rel);
      }
    } else if (entry.isSymbolicLink()) {
      if (shouldSkipDigestFilename(entry.name)) continue;
      let targetStat;
      try {
        targetStat = statSync(abs);
      } catch {
        continue;
      }
      if (targetStat.isFile()) {
        if (!filterRel || filterRel(rel)) {
          collector.add(rel);
        }
      } else if (targetStat.isDirectory() && !DIGEST_SKIP_DIRS.has(entry.name)) {
        let realTarget;
        try {
          realTarget = realpathSync(abs);
        } catch {
          continue;
        }
        if (isPathInsideDir(realTarget, repoDir) && !visitedRealDirs.has(realTarget)) {
          visitedRealDirs.add(realTarget);
          walkWorkingTreeFiles(repoDir, abs, collector, {
            excludedAbsList,
            filterRel,
            visitedRealDirs,
          });
        }
      }
    }
  }
}

function resolveDigestExcludePaths(repoDir, opts, stateFile, extraExclude = null) {
  const excludes = [];
  if (stateFile) excludes.push(stateFile);
  if (typeof opts["log-dir"] === "string" && opts["log-dir"].trim()) {
    excludes.push(
      isAbsolute(opts["log-dir"]) ? opts["log-dir"] : resolve(repoDir, opts["log-dir"]),
    );
  }
  if (typeof opts["stamp-dir"] === "string" && opts["stamp-dir"].trim()) {
    excludes.push(
      isAbsolute(opts["stamp-dir"]) ? opts["stamp-dir"] : resolve(repoDir, opts["stamp-dir"]),
    );
  } else {
    excludes.push(resolve(repoDir, ".scratch", "harness-gate-stamps"));
  }
  if (extraExclude) excludes.push(extraExclude);
  return excludes;
}

export function computeWorkingTreeDigest(params) {
  const {
    repoDir: rawRepoDir,
    stepId = "",
    argv = [],
    hostFingerprint = "",
    inputPaths = [],
    declaredEnv = {},
    excludePaths = [],
  } = params ?? {};

  let repoDir = resolve(rawRepoDir ?? process.cwd());
  try {
    repoDir = realpathSync(repoDir);
  } catch {
    // Keep resolved path
  }
  const excludedAbsList = [];
  const excludedSeen = new Set();
  for (const p of Array.isArray(excludePaths) ? excludePaths : []) {
    if (!p) continue;
    const rawAbs = isAbsolute(p) ? resolve(p) : resolve(repoDir, p);
    const canonAbs = canonicalizeMaybeNonexistent(rawAbs);
    if (canonAbs === repoDir) continue;
    if (!excludedSeen.has(canonAbs)) {
      excludedSeen.add(canonAbs);
      excludedAbsList.push(canonAbs);
    }
  }

  const gitFiles = listGitWorkingTreeFiles(repoDir, excludedAbsList);

  // Always fold global invalidation files across repo working tree (incl. gitignored & symlinked .env*)
  const globalSet = new Set();
  if (gitFiles !== null) {
    const manifestDirs = new Set([repoDir]);
    const dotConfigDir = join(repoDir, ".config");
    if (existsSync(dotConfigDir)) {
      manifestDirs.add(dotConfigDir);
    }
    for (const rel of gitFiles) {
      if (isGlobalInvalidationPath(rel)) {
        globalSet.add(rel);
        const parent = dirname(resolve(repoDir, rel));
        if (isPathInsideDir(parent, repoDir)) {
          manifestDirs.add(parent);
        }
      }
    }
    for (const dirAbs of manifestDirs) {
      collectDirImmediateGlobals(repoDir, dirAbs, globalSet, excludedAbsList);
    }
  } else {
    walkWorkingTreeFiles(repoDir, repoDir, globalSet, {
      excludedAbsList,
      filterRel: isGlobalInvalidationPath,
      visitedRealDirs: new Set([repoDir]),
    });
  }

  const normalizedInputs = Array.isArray(inputPaths)
    ? inputPaths.map((p) => String(p).trim()).filter(Boolean)
    : [];

  let failOpen = normalizedInputs.length === 0;
  const scopedSet = new Set();

  if (!failOpen) {
    for (const rawInput of normalizedInputs) {
      const lexInput = isAbsolute(rawInput)
        ? canonicalizeMaybeNonexistent(rawInput)
        : resolve(repoDir, rawInput);
      if (!isPathInsideDir(lexInput, repoDir) || !existsSync(lexInput)) {
        failOpen = true;
        break;
      }
      let lst;
      try {
        lst = lstatSync(lexInput);
      } catch {
        failOpen = true;
        break;
      }
      let targetStat = lst;
      if (lst.isSymbolicLink()) {
        try {
          targetStat = statSync(lexInput);
        } catch {
          failOpen = true;
          break;
        }
      }
      const relInput = normalizeRepoPath(relative(repoDir, lexInput));
      if (targetStat.isFile()) {
        if (!isExcludedAbs(lexInput, excludedAbsList) && relInput) {
          scopedSet.add(relInput);
        }
      } else if (targetStat.isDirectory()) {
        if (lst.isSymbolicLink()) {
          let realDir;
          try {
            realDir = realpathSync(lexInput);
          } catch {
            failOpen = true;
            break;
          }
          if (!isPathInsideDir(realDir, repoDir)) {
            failOpen = true;
            break;
          }
        }
        collectDirImmediateGlobals(repoDir, lexInput, globalSet, excludedAbsList);
        if (gitFiles !== null) {
          const isIgnoredDir =
            relInput !== "" &&
            runGit(repoDir, ["check-ignore", "-q", "--", relInput]).status === 0;
          if (isIgnoredDir) {
            walkWorkingTreeFiles(repoDir, lexInput, scopedSet, {
              excludedAbsList,
              visitedRealDirs: new Set([repoDir]),
            });
          } else {
            const prefix = relInput ? `${relInput}/` : "";
            for (const rel of gitFiles) {
              if (!prefix || rel.startsWith(prefix)) {
                scopedSet.add(rel);
              }
            }
          }
        } else {
          walkWorkingTreeFiles(repoDir, lexInput, scopedSet, {
            excludedAbsList,
            visitedRealDirs: new Set([repoDir]),
          });
        }
      } else {
        failOpen = true;
        break;
      }
    }
  }

  const finalSet = new Set(globalSet);
  if (failOpen) {
    if (gitFiles !== null) {
      for (const rel of gitFiles) {
        finalSet.add(rel);
      }
    } else {
      walkWorkingTreeFiles(repoDir, repoDir, finalSet, {
        excludedAbsList,
        visitedRealDirs: new Set([repoDir]),
      });
    }
  } else {
    for (const rel of scopedSet) {
      finalSet.add(rel);
    }
  }

  const filesHashed = [...finalSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const globalFilesIncluded = [...globalSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const hash = createHash("sha256");
  hash.update("gate-step-v1\0");
  hash.update(`${stepId}\0`);
  hash.update(`${JSON.stringify(Array.isArray(argv) ? argv : [String(argv)])}\0`);
  hash.update(`${hostFingerprint}\0`);

  const envKeys =
    declaredEnv && typeof declaredEnv === "object"
      ? Object.keys(declaredEnv).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      : [];
  for (const k of envKeys) {
    hash.update(`${k}=${String(declaredEnv[k] ?? "")}\0`);
  }
  hash.update("\0");

  const chunkBuf = Buffer.allocUnsafe(HASH_CHUNK_SIZE);
  for (const rel of filesHashed) {
    const abs = resolve(repoDir, rel);
    hash.update(`${rel}\0`);
    hashFileInto(hash, abs, chunkBuf);
    hash.update("\0");
  }

  return {
    digest: hash.digest("hex"),
    failOpen,
    fileCount: filesHashed.length,
    globalFilesIncluded,
    filesHashed,
  };
}

export function canReuseStep(record, options) {
  if (!record || typeof record !== "object") return false;
  const { inputDigest, hostFingerprint, nowMs = Date.now(), ttlSeconds = null } = options ?? {};
  if (record.status !== "pass") return false;
  if (record.exitCode !== 0) return false;
  if (typeof record.inputDigest !== "string" || !record.inputDigest || record.inputDigest !== inputDigest) {
    return false;
  }
  if (record.retried !== false) return false;
  if (record.stochastic !== false) return false;
  if (typeof record.hostFingerprint !== "string" || record.hostFingerprint !== hostFingerprint) {
    return false;
  }
  const cachedAtMs = Date.parse(record.cachedAt);
  if (!Number.isFinite(cachedAtMs)) return false;
  let effectiveTtl;
  if (ttlSeconds !== null && ttlSeconds !== undefined) {
    effectiveTtl = typeof ttlSeconds === "number" ? ttlSeconds : NaN;
  } else if (record.ttlSeconds !== null && record.ttlSeconds !== undefined) {
    effectiveTtl = typeof record.ttlSeconds === "number" ? record.ttlSeconds : NaN;
  } else {
    effectiveTtl = 86400;
  }
  if (!Number.isFinite(effectiveTtl) || effectiveTtl <= 0) return false;
  const ageMs = nowMs - cachedAtMs;
  if (!Number.isFinite(ageMs) || ageMs < -60_000 || ageMs > effectiveTtl * 1000) return false;
  return true;
}

function computeDefaultHostFingerprint() {
  const nodeMajor = process.versions.node.split(".")[0] ?? "22";
  return `${process.platform}-${process.arch}|node${nodeMajor}`;
}

function resolveStateFilePath(repoDir, explicitStateFile) {
  if (typeof explicitStateFile === "string" && explicitStateFile.trim()) {
    return isAbsolute(explicitStateFile) ? explicitStateFile : resolve(repoDir, explicitStateFile);
  }
  let canonicalRepo = repoDir;
  try {
    canonicalRepo = realpathSync(repoDir);
  } catch {
    // Keep resolved path
  }
  const repoHash = createHash("sha256").update(canonicalRepo).digest("hex").slice(0, 16);
  const commonRes = runGit(repoDir, ["rev-parse", "--git-common-dir"]);
  if (commonRes.status === 0 && commonRes.stdout.trim()) {
    const rawCommon = commonRes.stdout.trim();
    const commonDir = isAbsolute(rawCommon) ? rawCommon : resolve(repoDir, rawCommon);
    return join(commonDir, "gate-state", `${repoHash}.json`);
  }
  return join(tmpdir(), "harness-gate-state", `${repoHash}.json`);
}

function loadGateState(stateFile, hostFingerprint) {
  const empty = {
    schemaVersion: 1,
    hostFingerprint,
    lastTreeOid: null,
    updatedAt: new Date().toISOString(),
    ttlSeconds: 86400,
    failedTests: [],
    steps: {},
  };
  if (!existsSync(stateFile)) return empty;
  try {
    const parsed = JSON.parse(readFileSync(stateFile, "utf8"));
    if (!parsed || typeof parsed !== "object" || parsed.schemaVersion !== 1) {
      return empty;
    }
    return {
      schemaVersion: 1,
      hostFingerprint: typeof parsed.hostFingerprint === "string" ? parsed.hostFingerprint : hostFingerprint,
      lastTreeOid: typeof parsed.lastTreeOid === "string" ? parsed.lastTreeOid : null,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : empty.updatedAt,
      ttlSeconds: Number.isFinite(parsed.ttlSeconds) ? parsed.ttlSeconds : 86400,
      failedTests: Array.isArray(parsed.failedTests) ? parsed.failedTests : [],
      steps: parsed.steps && typeof parsed.steps === "object" && !Array.isArray(parsed.steps) ? parsed.steps : {},
    };
  } catch {
    return empty;
  }
}

const VALID_REGIMES = new Set(["preflight", "local", "ci"]);

export function evaluateFailFast(params) {
  const {
    regime,
    failedCount = 0,
    failedPackages = 0,
    exitCode = 0,
    maxFailures = 15,
    maxFailedPkgs = 3,
  } = params ?? {};

  if (!VALID_REGIMES.has(regime)) {
    throw new Error(`Invalid regime "${regime}" (expected preflight, local, or ci)`);
  }

  const isInfraExit = exitCode === 75 || exitCode === 137;

  if (regime === "preflight") {
    if (isInfraExit) {
      return { halt: true, reason: "preflight_infra_fault", preserveGreenRecords: true };
    }
    if (exitCode !== 0 || failedCount > 0) {
      return { halt: true, reason: "preflight_failed", preserveGreenRecords: true };
    }
    return { halt: false, reason: null, preserveGreenRecords: true };
  }

  if (regime === "local") {
    if (isInfraExit) {
      return { halt: true, reason: "infra_fault", preserveGreenRecords: true };
    }
    if (failedCount >= 1 || exitCode !== 0) {
      return { halt: true, reason: "first_failure", preserveGreenRecords: true };
    }
    return { halt: false, reason: null, preserveGreenRecords: true };
  }

  // regime === "ci"
  if (isInfraExit) {
    return { halt: true, reason: "ci_infra_fault", preserveGreenRecords: true };
  }
  if (failedCount > maxFailures) {
    return { halt: true, reason: "max_failures_exceeded", preserveGreenRecords: true };
  }
  if (failedPackages >= maxFailedPkgs) {
    return { halt: true, reason: "max_failed_packages_reached", preserveGreenRecords: true };
  }
  return { halt: false, reason: null, preserveGreenRecords: true };
}

function resolveCommandArgv(cmd, useShell) {
  if (typeof cmd !== "string" || !cmd.trim()) return [];
  return useShell ? ["bash", "-euo", "pipefail", "-c", cmd] : splitCommandArgs(cmd);
}

// ============================================================================
// LPT Sharding, TF-11 Stale Pruning, Clamped EWMA & Shard Completeness (CAP-42)
// ============================================================================

function normalizeDurationsStore(raw) {
  const durations = {};
  const missedFullRuns = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { durations, missedFullRuns };
  }
  const sourceDurations =
    raw.durations && typeof raw.durations === "object" && !Array.isArray(raw.durations)
      ? raw.durations
      : raw;
  const sourceMissed =
    raw.missedFullRuns && typeof raw.missedFullRuns === "object" && !Array.isArray(raw.missedFullRuns)
      ? raw.missedFullRuns
      : {};

  for (const [key, val] of Object.entries(sourceDurations)) {
    if (key === "missedFullRuns" || key === "schemaVersion" || key === "updatedAt") continue;
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
      durations[key] = val;
    } else if (val && typeof val === "object" && typeof val.durationSec === "number" && Number.isFinite(val.durationSec) && val.durationSec >= 0) {
      durations[key] = val.durationSec;
      if (Number.isInteger(val.missedFullRuns) && val.missedFullRuns > 0) {
        missedFullRuns[key] = val.missedFullRuns;
      }
    }
  }
  for (const [key, count] of Object.entries(sourceMissed)) {
    if (Number.isInteger(count) && count > 0 && Object.prototype.hasOwnProperty.call(durations, key)) {
      missedFullRuns[key] = count;
    }
  }
  return { durations, missedFullRuns };
}

function computeP75(values) {
  if (!Array.isArray(values) || values.length === 0) return 1.0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.75 * sorted.length) - 1));
  return sorted[idx];
}

export function computeLptShards(params) {
  const { tests = [], durations: rawDurations = {}, shards = 1, bootSec = 0 } = params ?? {};
  const requestedShards = Math.max(1, Math.floor(Number(shards) || 1));
  const safeBootSec = Number.isFinite(bootSec) && bootSec >= 0 ? bootSec : 0;

  const uniqueTests = [];
  const seen = new Set();
  for (const rawId of Array.isArray(tests) ? tests : []) {
    const id = String(rawId ?? "").trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      uniqueTests.push(id);
    }
  }

  const { durations } = normalizeDurationsStore(rawDurations);
  const knownPositiveValues = Object.values(durations).filter(
    (v) => typeof v === "number" && Number.isFinite(v) && v > 0,
  );
  const defaultDuration = knownPositiveValues.length > 0 ? computeP75(knownPositiveValues) : 1.0;

  const weighted = uniqueTests.map((id) => ({
    id,
    duration:
      Object.hasOwn(durations, id) &&
      typeof durations[id] === "number" &&
      Number.isFinite(durations[id]) &&
      durations[id] >= 0
        ? durations[id]
        : defaultDuration,
  }));

  const totalDuration = weighted.reduce((acc, item) => acc + item.duration, 0);
  const minBreakEvenDuration = 2 * requestedShards * safeBootSec;
  const breakEvenMet = requestedShards <= 1 || safeBootSec <= 0 || totalDuration >= minBreakEvenDuration;
  const effectiveShards = breakEvenMet
    ? Math.max(1, Math.min(requestedShards, Math.max(1, weighted.length)))
    : 1;

  // Graham LPT: sort descending by estimated duration (deterministic tie-break by ID)
  weighted.sort((a, b) => {
    if (b.duration !== a.duration) return b.duration - a.duration;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const buckets = Array.from({ length: effectiveShards }, (_, index) => ({
    index,
    totalDuration: 0,
    tests: [],
  }));

  for (const item of weighted) {
    let best = buckets[0];
    for (let i = 1; i < buckets.length; i += 1) {
      if (buckets[i].totalDuration < best.totalDuration) {
        best = buckets[i];
      }
    }
    best.tests.push(item.id);
    best.totalDuration += item.duration;
  }

  const makespan = buckets.reduce((max, b) => Math.max(max, b.totalDuration), 0);

  return {
    requestedShards,
    effectiveShards,
    bootSec: safeBootSec,
    totalDuration: Number(totalDuration.toFixed(4)),
    minBreakEvenDuration: Number(minBreakEvenDuration.toFixed(4)),
    breakEvenMet,
    defaultDuration: Number(defaultDuration.toFixed(4)),
    makespan: Number(makespan.toFixed(4)),
    shards: buckets.map((b) => ({
      index: b.index,
      totalDuration: Number(b.totalDuration.toFixed(4)),
      testCount: b.tests.length,
      tests: b.tests,
    })),
  };
}

export function updateDurationEwma(params) {
  const {
    existing = {},
    observed = {},
    activeTests = null,
    exitCode = 0,
    stalled = false,
    criticalPressure = false,
    fullRun = false,
    pruneAfterMissedFullRuns = 1,
  } = params ?? {};

  const store = normalizeDurationsStore(existing);
  const durations = { ...store.durations };
  const missedFullRuns = { ...store.missedFullRuns };

  if (exitCode !== 0 || stalled || criticalPressure) {
    const skippedReason =
      exitCode !== 0
        ? `non_zero_exit_${exitCode}`
        : stalled
          ? "run_stalled"
          : "critical_pressure";
    return {
      updated: false,
      skippedReason,
      durations,
      missedFullRuns,
      prunedKeys: [],
    };
  }

  const observedKeys = new Set();
  if (observed && typeof observed === "object" && !Array.isArray(observed)) {
    for (const [id, rawVal] of Object.entries(observed)) {
      const obs = Number(rawVal);
      if (!Number.isFinite(obs) || obs < 0) continue;
      observedKeys.add(id);
      const old = durations[id];
      if (typeof old === "number" && Number.isFinite(old) && old > 0) {
        const clamped = Math.min(Math.max(obs, 0.25 * old), 3.0 * old);
        durations[id] = Number((0.3 * clamped + 0.7 * old).toFixed(4));
      } else {
        durations[id] = Number(obs.toFixed(4));
      }
      delete missedFullRuns[id];
    }
  }

  const prunedKeys = [];
  if (fullRun) {
    const activeSet = new Set(
      Array.isArray(activeTests)
        ? activeTests.map((t) => String(t).trim()).filter(Boolean)
        : observedKeys,
    );
    const pruneThreshold =
      Number.isInteger(pruneAfterMissedFullRuns) && pruneAfterMissedFullRuns > 1
        ? pruneAfterMissedFullRuns
        : 1;
    for (const key of Object.keys(durations)) {
      if (!activeSet.has(key)) {
        if (pruneThreshold <= 1) {
          delete durations[key];
          delete missedFullRuns[key];
          prunedKeys.push(key);
        } else {
          const nextMiss = (missedFullRuns[key] ?? 0) + 1;
          if (nextMiss >= pruneThreshold) {
            delete durations[key];
            delete missedFullRuns[key];
            prunedKeys.push(key);
          } else {
            missedFullRuns[key] = nextMiss;
          }
        }
      } else {
        delete missedFullRuns[key];
      }
    }
  } else if (Array.isArray(activeTests)) {
    const activeSet = new Set(activeTests.map((t) => String(t).trim()).filter(Boolean));
    for (const key of Object.keys(durations)) {
      const presentNow = observedKeys.has(key) || activeSet.has(key);
      if (presentNow) {
        delete missedFullRuns[key];
      } else {
        const nextMiss = (missedFullRuns[key] ?? 0) + 1;
        if (nextMiss >= 3) {
          delete durations[key];
          delete missedFullRuns[key];
          prunedKeys.push(key);
        } else {
          missedFullRuns[key] = nextMiss;
        }
      }
    }
  }

  prunedKeys.sort();
  return {
    updated: true,
    skippedReason: null,
    durations,
    missedFullRuns,
    prunedKeys,
  };
}

export function verifyShardCompleteness(params) {
  const { plannedTests = [], junitFiles = [] } = params ?? {};
  const plannedSet = new Set(
    (Array.isArray(plannedTests) ? plannedTests : [])
      .map((t) => String(t ?? "").trim())
      .filter(Boolean),
  );

  const seenCounts = new Map();
  const observedDurations = {};
  const unreadableFiles = [];

  for (const filePath of Array.isArray(junitFiles) ? junitFiles : []) {
    if (typeof filePath !== "string" || !filePath.trim()) continue;
    if (!existsSync(filePath)) {
      unreadableFiles.push(filePath);
      continue;
    }
    try {
      const raw = readFileSync(filePath, "utf8");
      const cases = parseJunitXml(raw);
      for (const tc of cases) {
        if (tc.status === "skipped") continue;
        seenCounts.set(tc.id, (seenCounts.get(tc.id) ?? 0) + 1);
        if (tc.timeSec !== null) {
          observedDurations[tc.id] = tc.timeSec;
        }
      }
    } catch {
      unreadableFiles.push(filePath);
    }
  }

  const notRun = [...plannedSet].filter((id) => !seenCounts.has(id)).sort();
  const runTwice = [...seenCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([id]) => id)
    .sort();
  const notSelected = [...seenCounts.keys()].filter((id) => !plannedSet.has(id)).sort();
  const ok =
    unreadableFiles.length === 0 &&
    notRun.length === 0 &&
    runTwice.length === 0 &&
    notSelected.length === 0;

  return {
    ok,
    plannedCount: plannedSet.size,
    observedCount: seenCounts.size,
    notRun,
    runTwice,
    notSelected,
    unreadableFiles,
    observedDurations,
  };
}

function readTestsListFile(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`Tests file not found: ${filePath}`);
  }
  const raw = readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  if (raw.startsWith("[")) {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error(`Tests JSON file must be an array of strings: ${filePath}`);
    }
    return parsed.map((v) => String(v).trim()).filter(Boolean);
  }
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

// ============================================================================
// Pre-flight checks: hooks, locked baseline tests, heavy-slot lock & disk
// ============================================================================

function checkGitHooksIntegrity(repoDir) {
  const probe = runGit(repoDir, ["config", "--show-origin", "--get", "core.hooksPath"]);
  if (probe.status === 1 && probe.stdout.trim() === "") {
    return { ok: true, configured: false, hooksPath: null, origin: null, reason: null };
  }
  if (probe.status !== 0) {
    return {
      ok: false,
      configured: false,
      hooksPath: null,
      origin: null,
      reason: `git config core.hooksPath probe failed: ${probe.stderr.trim() || `exit ${probe.status}`}`,
    };
  }
  const raw = probe.stdout.trim();
  const tabIdx = raw.indexOf("\t");
  const origin = tabIdx >= 0 ? raw.slice(0, tabIdx).trim() : null;
  const hooksPath = (tabIdx >= 0 ? raw.slice(tabIdx + 1) : raw).trim();
  const lower = hooksPath.toLowerCase();

  if (!hooksPath || hooksPath === "/dev/null" || lower === "nul") {
    return {
      ok: false,
      configured: true,
      hooksPath,
      origin,
      reason: `core.hooksPath is redirected to "${hooksPath || "(empty)"}"`,
    };
  }

  const resolvedHooksDir = isAbsolute(hooksPath) ? hooksPath : resolve(repoDir, hooksPath);
  if (!existsSync(resolvedHooksDir)) {
    return {
      ok: false,
      configured: true,
      hooksPath,
      origin,
      reason: `core.hooksPath target directory does not exist: "${hooksPath}"`,
    };
  }
  try {
    if (!statSync(resolvedHooksDir).isDirectory()) {
      return {
        ok: false,
        configured: true,
        hooksPath,
        origin,
        reason: `core.hooksPath target is not a directory: "${hooksPath}"`,
      };
    }
  } catch (err) {
    return {
      ok: false,
      configured: true,
      hooksPath,
      origin,
      reason: `Unable to stat core.hooksPath target "${hooksPath}": ${err.message}`,
    };
  }

  return { ok: true, configured: true, hooksPath, origin, reason: null };
}

function normalizeRepoPath(p) {
  return p.trim().replaceAll("\\", "/").replace(/^\.\//, "");
}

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

function checkFreeDiskGb(repoDir) {
  const st = statfsSync(repoDir);
  const availBytes = Number(st.bavail) * Number(st.bsize);
  return Number((availBytes / 1024 ** 3).toFixed(3));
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

function parseGoTests(cleanText) {
  if (/\[no test files\]|testing:\s*warning:\s*no tests to run/i.test(cleanText)) {
    return { parser: "go", executedTests: 0 };
  }
  const passFailLines = cleanText.match(/^---\s+(?:PASS|FAIL):\s+\S+/gm);
  if (passFailLines && passFailLines.length > 0) {
    return { parser: "go", executedTests: passFailLines.length };
  }
  let jsonCount = 0;
  for (const line of cleanText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (
        obj &&
        (obj.Action === "pass" || obj.Action === "fail") &&
        typeof obj.Test === "string" &&
        obj.Test.length > 0
      ) {
        jsonCount += 1;
      }
    } catch {
      // Ignore non-JSON lines
    }
  }
  if (jsonCount > 0) {
    return { parser: "go", executedTests: jsonCount };
  }
  return null;
}

function parseExecutedTests(combinedOutput, parserKind) {
  const cleanText = stripAnsi(combinedOutput);
  if (parserKind === "none") {
    return { parser: "none", executedTests: null };
  }
  const parsers = {
    node: parseNodeTests,
    nextest: parseNextestTests,
    vitest: parseVitestTests,
    jest: parseJestTests,
    pytest: parsePytestTests,
    swift: parseSwiftTests,
    go: parseGoTests,
  };
  if (parserKind !== "auto") {
    const res = parsers[parserKind](cleanText);
    return res ?? { parser: parserKind, executedTests: 0 };
  }
  for (const kind of ["node", "nextest", "vitest", "jest", "pytest", "swift", "go"]) {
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
// Plan mode (--plan)
// ============================================================================

function loadGatePlanConfig(repoDir, explicitPath) {
  const target = explicitPath
    ? isAbsolute(explicitPath)
      ? explicitPath
      : resolve(repoDir, explicitPath)
    : resolve(repoDir, ".gate-plan.json");

  if (!existsSync(target)) {
    if (explicitPath) {
      throw new Error(`Config file not found: ${explicitPath}`);
    }
    return { config: null, configUsed: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(target, "utf8"));
  } catch (err) {
    throw new Error(`Invalid JSON in ${target}: ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Gate plan config must be a JSON object: ${target}`);
  }
  return { config: parsed, configUsed: target };
}

function detectBaseRef(repoDir, explicitBase, configBase) {
  const candidates = [];
  if (explicitBase) candidates.push(explicitBase);
  if (typeof configBase === "string" && configBase.trim()) candidates.push(configBase.trim());
  if (!explicitBase && !configBase) {
    candidates.push("origin/main", "main", "origin/master", "master", "HEAD~1");
  }
  for (const ref of candidates) {
    const probe = runGit(repoDir, ["rev-parse", "--verify", "--quiet", ref]);
    if (probe.status === 0) {
      return ref;
    }
  }
  if (explicitBase) {
    throw new Error(`Unable to resolve --base ref "${explicitBase}"`);
  }
  return null;
}

function isDocsPath(filePath, docsPatterns) {
  const norm = normalizeRepoPath(filePath);
  // Fail-open: never classify executable scripts or workflow/config files as docs-only
  if (/\.(?:[cm]?[jt]sx?|py|rs|go|swift|sh|bash|zsh|json|ya?ml|toml|sql)$/i.test(norm)) {
    return false;
  }
  return docsPatterns.some((re) => re.test(norm));
}

function isPathInsideDir(candidateAbs, dirAbs) {
  const normCandidate = resolve(candidateAbs);
  const normDir = resolve(dirAbs);
  if (normCandidate === normDir) return true;
  const prefix = normDir.endsWith("/") || normDir.endsWith("\\") ? normDir : `${normDir}/`;
  return normCandidate.replaceAll("\\", "/").startsWith(prefix.replaceAll("\\", "/"));
}

function inspectGitCleanTree(repoDir, excludedDirs = []) {
  const inside = runGit(repoDir, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.status !== 0 || inside.stdout.trim() !== "true") {
    return { isGitRepo: false, ok: false, reason: "not_a_git_repository", dirtyPaths: [] };
  }
  const statusRes = runGit(repoDir, ["status", "--porcelain"]);
  if (statusRes.status !== 0) {
    return { isGitRepo: true, ok: false, reason: "git_status_failed", dirtyPaths: [] };
  }
  const dirtyPaths = [];
  for (const line of statusRes.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const rawPath = line.slice(3).trim();
    const arrowIdx = rawPath.indexOf(" -> ");
    const finalPath = arrowIdx >= 0 ? rawPath.slice(arrowIdx + 4) : rawPath;
    const norm = normalizeRepoPath(finalPath.replace(/^"|"$/g, ""));
    if (!norm) continue;
    const absPath = resolve(repoDir, norm);
    if (excludedDirs.some((exDir) => isPathInsideDir(absPath, exDir))) {
      continue;
    }
    dirtyPaths.push(norm);
  }
  return {
    isGitRepo: true,
    ok: dirtyPaths.length === 0,
    reason: dirtyPaths.length === 0 ? null : "dirty_working_tree",
    dirtyPaths,
  };
}

function listDirtyPaths(repoDir, excludedDirs = []) {
  return inspectGitCleanTree(repoDir, excludedDirs).dirtyPaths;
}

function runPlanMode(opts, runnerOpt = null) {
  const repoDir = resolve(opts.repo ?? process.cwd());
  const format = opts.format;
  const { config, configUsed } = loadGatePlanConfig(repoDir, opts.config ?? null);

  const headRes = runGit(repoDir, ["rev-parse", "HEAD"]);
  const treeRes = runGit(repoDir, ["rev-parse", "HEAD^{tree}"]);
  if (headRes.status !== 0 || treeRes.status !== 0) {
    throw new Error(`Not a valid git repository with commits: ${repoDir}`);
  }
  const headSha = headRes.stdout.trim();
  const treeHash = treeRes.stdout.trim();

  const stampDir = opts["stamp-dir"]
    ? isAbsolute(opts["stamp-dir"])
      ? opts["stamp-dir"]
      : resolve(repoDir, opts["stamp-dir"])
    : resolve(repoDir, ".scratch", "harness-gate-stamps");

  const baseRef = detectBaseRef(repoDir, opts.base ?? null, config?.baseRef ?? null);
  const changedSet = new Set();

  if (baseRef) {
    let diffRes = runGit(repoDir, ["diff", "--name-only", `${baseRef}...HEAD`]);
    if (diffRes.status !== 0) {
      diffRes = runGit(repoDir, ["diff", "--name-only", `${baseRef}..HEAD`]);
    }
    if (diffRes.status === 0) {
      for (const line of diffRes.stdout.split(/\r?\n/)) {
        const norm = normalizeRepoPath(line);
        if (norm) changedSet.add(norm);
      }
    }
  }

  const dirtyPaths = listDirtyPaths(repoDir, [stampDir]);
  const dirty = dirtyPaths.length > 0;
  for (const norm of dirtyPaths) {
    changedSet.add(norm);
  }

  const changedFiles = [...changedSet].sort();

  const docsPatterns =
    Array.isArray(config?.docsPatterns) && config.docsPatterns.length > 0
      ? config.docsPatterns.map((p) => new RegExp(p))
      : DEFAULT_DOCS_PATTERNS;

  const docsOnly =
    changedFiles.length > 0 && changedFiles.every((filePath) => isDocsPath(filePath, docsPatterns));

  let selectedTiers = [];
  if (config && config.tiers && typeof config.tiers === "object" && !Array.isArray(config.tiers)) {
    const allTierNames = Object.keys(config.tiers);
    const matchedTiers = new Set();
    let hasUnmatched = changedFiles.length === 0 || baseRef === null;

    for (const filePath of changedFiles) {
      let fileMatched = false;
      for (const [tierName, patterns] of Object.entries(config.tiers)) {
        if (!Array.isArray(patterns)) continue;
        if (patterns.some((p) => new RegExp(p).test(filePath))) {
          matchedTiers.add(tierName);
          fileMatched = true;
        }
      }
      if (!fileMatched) hasUnmatched = true;
    }

    selectedTiers = hasUnmatched ? allTierNames : allTierNames.filter((t) => matchedTiers.has(t));
  }

  const stampPath = join(stampDir, `${treeHash}.json`);
  const resumeHit = Boolean(opts.resume && !dirty && existsSync(stampPath));

  const payload = {
    ok: true,
    exitCode: 0,
    baseRef,
    headSha,
    treeHash,
    dirty,
    changedFiles,
    docsOnly,
    resumeHit,
    stampPath,
    selectedTiers,
    configUsed,
  };

  if (opts.resume && (typeof opts["state-file"] === "string" || typeof opts["step-id"] === "string")) {
    const hostFingerprint = computeDefaultHostFingerprint();
    const stateFile = resolveStateFilePath(repoDir, opts["state-file"]);
    const state = loadGateState(stateFile, hostFingerprint);
    payload.stateFile = stateFile;
    payload.stage1Plan = buildStage1Plan({
      failedTests: state.failedTests,
      runner: runnerOpt,
      vitestVersion: opts["vitest-version"] ?? null,
      vitestCachePresent: Boolean(opts["vitest-cache"]),
      playwrightLastFailedFile: opts["last-failed-file"] ?? null,
    });
    if (typeof opts["step-id"] === "string" && opts["step-id"].trim()) {
      const stepId = opts["step-id"].trim();
      const inputPaths =
        typeof opts["step-inputs"] === "string"
          ? opts["step-inputs"]
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      const argv = resolveCommandArgv(opts.cmd, Boolean(opts.shell));
      const digestInfo = computeWorkingTreeDigest({
        repoDir,
        stepId,
        argv,
        hostFingerprint,
        inputPaths,
        excludePaths: resolveDigestExcludePaths(repoDir, opts, stateFile, stampDir),
      });
      const existingRecord = state.steps[stepId] ?? null;
      const reusable = canReuseStep(existingRecord, {
        inputDigest: digestInfo.digest,
        hostFingerprint,
      });
      payload.stepReuse = {
        stepId,
        reusable,
        inputDigest: digestInfo.digest,
        failOpen: digestInfo.failOpen,
        cachedRecord: existingRecord,
      };
    }
  }

  if (format === "json") {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(
      [
        `harness-gate --plan: base=${baseRef ?? "none"} tree=${treeHash} dirty=${dirty}`,
        `  changedFiles=${changedFiles.length} docsOnly=${docsOnly} resumeHit=${resumeHit}`,
        `  stampPath=${stampPath}`,
      ].join("\n") + "\n",
    );
  }
  process.exit(0);
}

// ============================================================================
// Command runner (with wall-clock timeout & full log capture)
// ============================================================================

const DEFAULT_DRAIN_MS = 1000;

function isMainModule(metaUrl, argv1) {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(resolve(argv1));
  } catch {
    try {
      return resolve(fileURLToPath(metaUrl)) === resolve(argv1);
    } catch {
      return false;
    }
  }
}

function signalExitCode(sig) {
  if (sig === "SIGHUP") return 129;
  if (sig === "SIGINT" || sig === "SIGBREAK") return 130;
  return 143;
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
        const commandExitCode = typeof code === "number" ? code : signal ? 128 : 1;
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
        regime: { type: "string" },
        "max-failures": { type: "string", default: "15" },
        "max-failed-pkgs": { type: "string", default: "3" },
        "shard-plan": { type: "boolean", default: false },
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

  if (opts.preflight) {
    const probe = await probeHostResources({ repoDir, sampleSec });
    const reqBins =
      typeof opts["require-bins"] === "string"
        ? opts["require-bins"]
            .split(",")
            .map((b) => b.trim())
            .filter(Boolean)
        : [];
    const missingBins = reqBins.filter((bin) => !isBinaryOnPath(bin, process.env, repoDir));
    const cleanTree = opts["check-clean"] ? inspectGitCleanTree(repoDir) : null;
    const hooksCheck = opts["check-hooks"] ? checkGitHooksIntegrity(repoDir) : null;
    const preflight = evaluatePreflight({
      probe,
      minDiskGb,
      env: process.env,
      missingBins,
      dirtyPaths: cleanTree ? cleanTree.dirtyPaths : [],
      checkClean: Boolean(opts["check-clean"]),
      isGitRepo: cleanTree ? cleanTree.isGitRepo : true,
      cleanTreeReason: cleanTree ? cleanTree.reason : null,
      hooksCheck,
    });
    const payload = { ...preflight, probe };
    if (format === "json") {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      const summary = [
        `harness-gate --preflight: ${preflight.ok ? "PASS" : "FAIL"} (exit ${preflight.exitCode})`,
        `  disk=${probe.freeDiskGb}GiB (min=${minDiskGb}GiB) warnings=${preflight.warnings.length} failures=${preflight.failures.length}`,
      ];
      for (const w of preflight.warnings) summary.push(`  WARN: ${w}`);
      for (const f of preflight.failures) summary.push(`  FAIL: ${f}`);
      process.stdout.write(`${summary.join("\n")}\n`);
    }
    process.exit(preflight.exitCode);
  }

  if (typeof opts["workers-for"] === "string") {
    if (!Object.prototype.hasOwnProperty.call(WORKLOAD_PROFILES, opts["workers-for"])) {
      process.stderr.write(
        `Usage error: invalid --workers-for profile "${opts["workers-for"]}" (expected: ${Object.keys(WORKLOAD_PROFILES).join(", ")})\n`,
      );
      process.exit(2);
    }
    const probe = await probeHostResources({ repoDir, sampleSec });
    const sizing = computeWorkers(probe, {
      profile: opts["workers-for"],
      otherSlots,
      minDiskGb,
      maxConnections,
      poolMax,
    });
    const payload = { ...sizing, probe };
    if (format === "json") {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      process.stdout.write(
        `harness-gate --workers-for ${sizing.profile}: ${sizing.admitted ? `W=${sizing.workers}` : `REFUSED (${sizing.refusalReason})`} (exit ${sizing.exitCode})\n`,
      );
    }
    process.exit(sizing.exitCode);
  }

  if (opts.probe) {
    const probe = await probeHostResources({ repoDir, sampleSec });
    const payload = { ok: true, exitCode: 0, ...probe };
    if (format === "json") {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      process.stdout.write(
        `harness-gate --probe: platform=${probe.platform} cEff=${probe.cEff} mEffGb=${probe.mEffGb} mHeadroomGb=${probe.mHeadroomGb} cIdle=${probe.cIdle} freeDiskGb=${probe.freeDiskGb}\n`,
      );
    }
    process.exit(0);
  }

  if (opts["shard-plan"]) {
    const shardsCount = parseStrictNumber(opts.shards, { integer: true, min: 1 });
    if (shardsCount === null) {
      process.stderr.write("Usage error: --shards must be a positive integer\n");
      process.exit(2);
    }
    const bootSec = parseStrictNumber(opts["boot-sec"], { min: 0 });
    if (bootSec === null) {
      process.stderr.write("Usage error: --boot-sec must be a finite number >= 0\n");
      process.exit(2);
    }
    if (typeof opts["tests-file"] !== "string" || !opts["tests-file"].trim()) {
      process.stderr.write("Usage error: --shard-plan requires --tests-file <path>\n");
      process.exit(2);
    }
    const testsFile = isAbsolute(opts["tests-file"])
      ? opts["tests-file"]
      : resolve(repoDir, opts["tests-file"]);
    let tests;
    let durations = {};
    try {
      tests = readTestsListFile(testsFile);
      if (typeof opts["durations-file"] === "string" && opts["durations-file"].trim()) {
        const durFile = isAbsolute(opts["durations-file"])
          ? opts["durations-file"]
          : resolve(repoDir, opts["durations-file"]);
        if (existsSync(durFile)) {
          durations = JSON.parse(readFileSync(durFile, "utf8"));
        }
      }
    } catch (err) {
      process.stderr.write(`Error: ${err.message}\n`);
      process.exit(2);
    }
    const plan = computeLptShards({ tests, durations, shards: shardsCount, bootSec });
    const payload = { ok: true, exitCode: 0, ...plan };
    if (format === "json") {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      process.stdout.write(
        `harness-gate --shard-plan: requested=${plan.requestedShards} effective=${plan.effectiveShards} breakEvenMet=${plan.breakEvenMet} makespan=${plan.makespan}s\n`,
      );
    }
    process.exit(0);
  }

  if (opts["update-durations"]) {
    if (typeof opts["durations-file"] !== "string" || !opts["durations-file"].trim()) {
      process.stderr.write("Usage error: --update-durations requires --durations-file <path>\n");
      process.exit(2);
    }
    const durFile = isAbsolute(opts["durations-file"])
      ? opts["durations-file"]
      : resolve(repoDir, opts["durations-file"]);
    const runExitCode = parseStrictNumber(opts["run-exit-code"], { integer: true });
    if (runExitCode === null) {
      process.stderr.write("Usage error: --run-exit-code must be an integer\n");
      process.exit(2);
    }
    const junitFiles = [];
    if (typeof opts["shard-junits"] === "string") {
      for (const rawP of opts["shard-junits"].split(",")) {
        const p = rawP.trim();
        if (p) junitFiles.push(isAbsolute(p) ? p : resolve(repoDir, p));
      }
    }
    if (typeof opts["junit-file"] === "string" && opts["junit-file"].trim()) {
      const p = opts["junit-file"].trim();
      junitFiles.push(isAbsolute(p) ? p : resolve(repoDir, p));
    }
    if (junitFiles.length === 0) {
      process.stderr.write(
        "Usage error: --update-durations requires --shard-junits <csv> or --junit-file <path>\n",
      );
      process.exit(2);
    }

    let existing = {};
    if (existsSync(durFile)) {
      try {
        existing = JSON.parse(readFileSync(durFile, "utf8"));
      } catch (err) {
        process.stderr.write(`Error: invalid durations JSON in ${durFile}: ${err.message}\n`);
        process.exit(2);
      }
    }

    let activeTests = null;
    if (typeof opts["tests-file"] === "string" && opts["tests-file"].trim()) {
      const testsFile = isAbsolute(opts["tests-file"])
        ? opts["tests-file"]
        : resolve(repoDir, opts["tests-file"]);
      try {
        activeTests = readTestsListFile(testsFile);
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        process.exit(2);
      }
    }

    const observed = {};
    const unreadableFiles = [];
    for (const jf of junitFiles) {
      if (!existsSync(jf)) {
        unreadableFiles.push(jf);
        continue;
      }
      try {
        const cases = parseJunitXml(readFileSync(jf, "utf8"));
        for (const tc of cases) {
          if (tc.status === "skipped") continue;
          if (tc.timeSec !== null) {
            observed[tc.id] = tc.timeSec;
          }
        }
      } catch {
        unreadableFiles.push(jf);
      }
    }
    if (unreadableFiles.length > 0) {
      const payload = { ok: false, exitCode: 1, unreadableFiles };
      if (format === "json") {
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        process.stdout.write(`harness-gate --update-durations: FAIL unreadable JUnit files: ${unreadableFiles.join(", ")}\n`);
      }
      process.exit(1);
    }

    const updated = updateDurationEwma({
      existing,
      observed,
      activeTests,
      exitCode: runExitCode,
      stalled: Boolean(opts.stalled),
      criticalPressure: Boolean(opts["critical-pressure"]),
      fullRun: Boolean(opts["full-run"]),
    });
    if (updated.updated) {
      writeFileAtomic(
        durFile,
        `${JSON.stringify(
          {
            schemaVersion: 1,
            updatedAt: new Date().toISOString(),
            durations: updated.durations,
            missedFullRuns: updated.missedFullRuns,
          },
          null,
          2,
        )}\n`,
      );
    }
    const payload = { ok: true, exitCode: 0, durationsFile: durFile, ...updated };
    if (format === "json") {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      process.stdout.write(
        `harness-gate --update-durations: updated=${updated.updated} pruned=${updated.prunedKeys.length} file=${durFile}\n`,
      );
    }
    process.exit(0);
  }

  if (typeof opts["shard-junits"] === "string" && !opts.cmd) {
    if (typeof opts["tests-file"] !== "string" || !opts["tests-file"].trim()) {
      process.stderr.write("Usage error: --shard-junits verification requires --tests-file <path>\n");
      process.exit(2);
    }
    const testsFile = isAbsolute(opts["tests-file"])
      ? opts["tests-file"]
      : resolve(repoDir, opts["tests-file"]);
    let plannedTests;
    try {
      plannedTests = readTestsListFile(testsFile);
    } catch (err) {
      process.stderr.write(`Error: ${err.message}\n`);
      process.exit(2);
    }
    const junitFiles = opts["shard-junits"]
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => (isAbsolute(p) ? p : resolve(repoDir, p)));
    const check = verifyShardCompleteness({ plannedTests, junitFiles });
    const exitCode = check.ok ? 0 : 1;
    const payload = { ...check, exitCode };
    if (format === "json") {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      process.stdout.write(
        `harness-gate --shard-junits: ${check.ok ? "PASS" : "FAIL"} planned=${check.plannedCount} observed=${check.observedCount} notRun=${check.notRun.length} runTwice=${check.runTwice.length} notSelected=${check.notSelected.length} unreadable=${check.unreadableFiles.length}\n`,
      );
    }
    process.exit(exitCode);
  }

  if (opts["resume-plan"]) {
    const hostFingerprint = computeDefaultHostFingerprint();
    const stateFile = resolveStateFilePath(repoDir, opts["state-file"]);
    const state = loadGateState(stateFile, hostFingerprint);
    const stage1Plan = buildStage1Plan({
      failedTests: state.failedTests,
      runner: runnerOpt,
      vitestVersion: opts["vitest-version"] ?? null,
      vitestCachePresent: Boolean(opts["vitest-cache"]),
      playwrightLastFailedFile: opts["last-failed-file"] ?? null,
    });
    let stepReuse = null;
    if (typeof opts["step-id"] === "string" && opts["step-id"].trim()) {
      const stepId = opts["step-id"].trim();
      const inputPaths =
        typeof opts["step-inputs"] === "string"
          ? opts["step-inputs"]
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      let argv;
      try {
        argv = resolveCommandArgv(opts.cmd, Boolean(opts.shell));
      } catch (err) {
        process.stderr.write(`Usage error: ${err.message}\n`);
        process.exit(2);
      }
      const digestInfo = computeWorkingTreeDigest({
        repoDir,
        stepId,
        argv,
        hostFingerprint,
        inputPaths,
        excludePaths: resolveDigestExcludePaths(repoDir, opts, stateFile),
      });
      const existingRecord = state.steps[stepId] ?? null;
      stepReuse = {
        stepId,
        reusable: canReuseStep(existingRecord, {
          inputDigest: digestInfo.digest,
          hostFingerprint,
        }),
        inputDigest: digestInfo.digest,
        failOpen: digestInfo.failOpen,
        cachedRecord: existingRecord,
      };
    }
    const payload = {
      ok: true,
      exitCode: 0,
      stateFile,
      hostFingerprint,
      stage1Plan,
      stepReuse,
    };
    if (format === "json") {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      process.stdout.write(
        `harness-gate --resume-plan: stateFile=${stateFile} failedTests=${stage1Plan.totalFailedTests} plans=${stage1Plan.plans.length}\n`,
      );
    }
    process.exit(0);
  }

  if (opts.plan) {
    try {
      runPlanMode(opts, runnerOpt);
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
        const parsedTests = parseExecutedTests(runRes.output, opts.parser);
        baseResult.parser = parsedTests.parser;
        baseResult.executedTests = parsedTests.executedTests;

        if (runRes.commandExitCode !== 0) {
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

          // 7. Optional HEAD^{tree} pass stamp on clean repo
          if (!covFailed) {
            if (opts["stamp-dir"]) {
              const stampDir = isAbsolute(opts["stamp-dir"])
                ? opts["stamp-dir"]
                : resolve(repoDir, opts["stamp-dir"]);
              const dirtyPaths = listDirtyPaths(repoDir, [stampDir, logDir]);
              const treeRes = runGit(repoDir, ["rev-parse", "HEAD^{tree}"]);
              const headRes = runGit(repoDir, ["rev-parse", "HEAD"]);
              if (dirtyPaths.length === 0 && treeRes.status === 0 && headRes.status === 0) {
                const treeHash = treeRes.stdout.trim();
                const stampPath = join(stampDir, `${treeHash}.json`);
                writeFileAtomic(
                  stampPath,
                  `${JSON.stringify(
                    {
                      treeHash,
                      headSha: headRes.stdout.trim(),
                      passedAt: new Date().toISOString(),
                      cmd: opts.cmd,
                      executedTests: baseResult.executedTests,
                    },
                    null,
                    2,
                  )}\n`,
                );
                baseResult.stampWritten = stampPath;
              }
            }

            baseResult.ok = true;
            baseResult.exitCode = 0;
          }
        }
      }

      // 8. Optional atomic .gate-state.json persistence (2-Stage Resume)
      if (typeof opts["state-file"] === "string" || typeof opts["step-id"] === "string") {
        const hostFingerprint = computeDefaultHostFingerprint();
        const stateFile = resolveStateFilePath(repoDir, opts["state-file"]);
        const state = loadGateState(stateFile, hostFingerprint);
        const stepId =
          typeof opts["step-id"] === "string" && opts["step-id"].trim()
            ? opts["step-id"].trim()
            : "default";
        const inputPaths =
          typeof opts["step-inputs"] === "string"
            ? opts["step-inputs"]
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
            : [];
        const argv = resolveCommandArgv(opts.cmd, Boolean(opts.shell));
        const digestInfo = computeWorkingTreeDigest({
          repoDir,
          stepId,
          argv,
          hostFingerprint,
          inputPaths,
          excludePaths: resolveDigestExcludePaths(repoDir, opts, stateFile, logFile),
        });
        const treeRes = runGit(repoDir, ["rev-parse", "HEAD^{tree}"]);
        const nowIso = new Date().toISOString();
        state.hostFingerprint = hostFingerprint;
        state.lastTreeOid = treeRes.status === 0 ? treeRes.stdout.trim() : null;
        state.updatedAt = nowIso;
        state.steps[stepId] = {
          inputDigest: digestInfo.digest,
          status: baseResult.ok ? "pass" : "fail",
          exitCode: baseResult.exitCode,
          durationMs: Math.max(0, Date.now() - runStartedAt),
          retried: Boolean(opts.retried),
          stochastic: Boolean(opts.stochastic),
          cachedAt: nowIso,
          ttlSeconds: state.ttlSeconds ?? 86400,
          hostFingerprint,
        };

        // Replace failedTests entries belonging to this stepId
        const remainingFailed = state.failedTests.filter((t) => t && t.stepId !== stepId);
        if (!baseResult.ok && typeof opts["junit-file"] === "string") {
          const junitPath = isAbsolute(opts["junit-file"])
            ? opts["junit-file"]
            : resolve(repoDir, opts["junit-file"]);
          if (existsSync(junitPath)) {
            try {
              const cases = parseJunitXml(readFileSync(junitPath, "utf8"));
              const runnerName =
                runnerOpt ||
                (baseResult.parser && baseResult.parser !== "auto" && baseResult.parser !== "none"
                  ? baseResult.parser
                  : "vitest");
              for (const tc of cases) {
                if (tc.status === "fail" || tc.status === "error") {
                  remainingFailed.push({
                    stepId,
                    runner: runnerName,
                    testId: tc.id,
                    file: tc.file ?? (looksLikeTestFilePath(tc.classname) ? tc.classname : null),
                    classname: tc.classname || null,
                    name: tc.name,
                    errorHash: tc.errorHash,
                  });
                }
              }
            } catch {
              // Unreadable JUnit does not crash state persistence
            }
          }
        }
        state.failedTests = remainingFailed;
        writeFileAtomic(stateFile, `${JSON.stringify(state, null, 2)}\n`);
        baseResult.stateFile = stateFile;
        baseResult.stepInputDigest = digestInfo.digest;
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
