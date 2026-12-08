#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { accessSync, constants as fsConstants, existsSync, readFileSync, realpathSync, statSync, statfsSync } from "node:fs";
import { availableParallelism, cpus, freemem, loadavg, totalmem } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HELP_TEXT = `Usage:
  node <skill-dir>/scripts/gate-probe.mjs --probe [--sample-sec 0|1] [options]
  node <skill-dir>/scripts/gate-probe.mjs --workers-for <profile> [options]
  node <skill-dir>/scripts/gate-probe.mjs --preflight [options]

Host/container CPU, RAM, cgroup v2, PSI, FD limit, and disk telemetry probe,
adaptive worker sizing across 7 workload profiles, and <3s preflight admission check.

Options:
  --probe                         Probe host/container CPU, RAM, cgroup v2, PSI, FD limit, and disk
  --workers-for <profile>         Compute dynamic W for: unit|ts-build|browser-unit|e2e-browser|pg-integration|rust-nextest|ios-sim
  --preflight                     Run <3s infra admission check (disk, pressure, FD warn, env, bins, tree, hooks)
  --repo <dir>                    Repository / working directory (default: cwd)
  --sample-sec <0|1>              Telemetry sample window in seconds (default: 0 for <100ms probe)
  --other-slots <n>               Number of active co-tenant heavy slots (default: 0)
  --max-connections <n>           Database max_connections budget for pg-integration profile
  --pool-max <n>                  Per-worker DB pool max for pg-integration profile (default: 10; requires --max-connections)
  --min-disk-gb <n>               Minimum free disk space in GiB (default: 5)
  --require-bins <csv>            Comma-separated executables required on PATH in --preflight
  --check-clean                   Require clean git working tree in --preflight
  --check-hooks                   Verify core.hooksPath is not redirected to /dev/null or missing dir
  --format <fmt>                  json | text (default: json)
  -h, --help                      Show this help and exit 0

Exit codes:
  0    Pass / admitted
  2    Usage or argument error
  11   Tampered or invalid core.hooksPath
  75   Infra/admission failure (low disk, critical pressure, preflight fault, memory refusal)
`;

export const ENV_KEYS_TO_STRIP = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_EXTERNAL_DIFF",
  "GIT_DIFF_OPTS",
  "GIT_PAGER",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_ASKPASS",
  "GIT_EXEC_PATH",
  "GIT_TEMPLATE_DIR",
  "NODE_TEST_CONTEXT",
];

export function parseStrictNumber(raw, opts = {}) {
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

export function sanitizedEnv() {
  const env = { ...process.env };
  for (const key of ENV_KEYS_TO_STRIP) {
    delete env[key];
  }
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_CONFIG_KEY_") || key.startsWith("GIT_CONFIG_VALUE_")) {
      delete env[key];
    }
  }
  return env;
}

export function runGit(repoDir, args) {
  return spawnSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd: repoDir,
    encoding: "utf8",
    env: sanitizedEnv(),
    maxBuffer: 16 * 1024 * 1024,
  });
}

export function sleep(ms) {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

export function flushAndExit(text, code = 0) {
  const exitCode = Number.isInteger(code) ? code : 1;
  process.exitCode = exitCode;
  const payload = typeof text === "string" ? text : String(text ?? "");
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    process.stdout.off("error", onError);
    process.exit(exitCode);
  };
  const onError = () => {
    finish();
  };
  process.stdout.once("error", onError);
  if (payload.length === 0) {
    finish();
    return;
  }
  process.stdout.write(payload, "utf8", finish);
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === "EPERM";
  }
}

export function isProcessGroupAlive(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return err && err.code === "EPERM";
  }
}

export function normalizeRepoPath(p) {
  return p.trim().replaceAll("\\", "/").replace(/^\.\//, "");
}

export function isPathInsideDir(candidateAbs, dirAbs) {
  const normCandidate = resolve(candidateAbs);
  const normDir = resolve(dirAbs);
  if (normCandidate === normDir) return true;
  const prefix = normDir.endsWith("/") || normDir.endsWith("\\") ? normDir : `${normDir}/`;
  return normCandidate.replaceAll("\\", "/").startsWith(prefix.replaceAll("\\", "/"));
}

export function isMainModule(metaUrl, argv1) {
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

export function checkFreeDiskGb(repoDir) {
  const st = statfsSync(repoDir);
  const availBytes = Number(st.bavail) * Number(st.bsize);
  return Number((availBytes / 1024 ** 3).toFixed(3));
}

export function checkGitHooksIntegrity(repoDir) {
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

  const resolvedRaw = isAbsolute(hooksPath) ? hooksPath : null;
  let expandedHooksPath = hooksPath;
  if (!resolvedRaw) {
    const pathProbe = runGit(repoDir, ["config", "--type=path", "--get", "core.hooksPath"]);
    if (pathProbe.status === 0 && pathProbe.stdout.trim()) {
      expandedHooksPath = pathProbe.stdout.trim();
    }
  }

  let resolveBase = repoDir;
  if (!isAbsolute(expandedHooksPath)) {
    const topRes = runGit(repoDir, ["rev-parse", "--show-toplevel"]);
    if (topRes.status === 0 && topRes.stdout.trim()) {
      resolveBase = topRes.stdout.trim();
    }
  }
  const resolvedHooksDir = isAbsolute(expandedHooksPath)
    ? expandedHooksPath
    : resolve(resolveBase, expandedHooksPath);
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

function canonicalizePathBestEffort(absPath) {
  const resolved = resolve(absPath);
  try {
    return realpathSync(resolved);
  } catch {
    const parent = dirname(resolved);
    if (parent !== resolved) {
      try {
        return join(realpathSync(parent), resolved.slice(parent.length).replace(/^[/\\]+/, ""));
      } catch {
        return resolved;
      }
    }
    return resolved;
  }
}

export function inspectGitCleanTree(repoDir, excludedDirs = []) {
  const inside = runGit(repoDir, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.status !== 0 || inside.stdout.trim() !== "true") {
    return { isGitRepo: false, ok: false, reason: "not_a_git_repository", dirtyPaths: [] };
  }
  const statusRes = runGit(repoDir, ["-c", "core.quotepath=false", "status", "--porcelain", "-uall"]);
  if (statusRes.status !== 0) {
    return { isGitRepo: true, ok: false, reason: "git_status_failed", dirtyPaths: [] };
  }
  const canonExcluded = excludedDirs.map((exDir) => canonicalizePathBestEffort(exDir));
  const dirtySet = new Set();
  const dirtyPaths = [];
  for (const line of statusRes.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const rawPath = line.slice(3).trim();
    const arrowIdx = rawPath.indexOf(" -> ");
    const candidatePaths =
      arrowIdx >= 0 ? [rawPath.slice(0, arrowIdx), rawPath.slice(arrowIdx + 4)] : [rawPath];
    for (const candidatePath of candidatePaths) {
      const norm = normalizeRepoPath(candidatePath.trim().replace(/^"|"$/g, ""));
      if (!norm) continue;
      const absPath = resolve(repoDir, norm);
      const canonAbs = canonicalizePathBestEffort(absPath);
      if (
        excludedDirs.some((exDir) => isPathInsideDir(absPath, exDir)) ||
        canonExcluded.some((exDir) => isPathInsideDir(canonAbs, exDir))
      ) {
        continue;
      }
      if (!dirtySet.has(norm)) {
        dirtySet.add(norm);
        dirtyPaths.push(norm);
      }
    }
  }
  return {
    isGitRepo: true,
    ok: dirtyPaths.length === 0,
    reason: dirtyPaths.length === 0 ? null : "dirty_working_tree",
    dirtyPaths,
  };
}

export function listDirtyPaths(repoDir, excludedDirs = []) {
  return inspectGitCleanTree(repoDir, excludedDirs).dirtyPaths;
}

// ============================================================================
// Adaptive Host / Container Telemetry Probe & Dynamic Worker Sizing
// ============================================================================

export const WORKLOAD_PROFILES = {
  unit: {
    cpuW: 0.5,
    ramWGb: 0.35,
    extraReserveGb: 0,
    knob: "--maxWorkers=W / -n W / -p W",
    computeCap: ({ cEff }) => Math.min(12, Math.max(Math.min(2, cEff), Math.floor(0.65 * cEff))),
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
        return Math.min(4, Math.floor((0.7 * maxConnections) / effectivePool));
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

  // XNU File-backed pages already include Pages speculative; avoid double-counting speculative.
  const headroomPages = pagesFree + pagesPurgeable + fileBackedPages;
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

function parseNonNegativeLimitBytes(raw) {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "max" || !/^\d+$/.test(trimmed)) return null;
  const val = Number(trimmed);
  return Number.isFinite(val) && val >= 0 ? val : null;
}

function parsePositiveLimitBytes(raw) {
  const val = parseNonNegativeLimitBytes(raw);
  return val !== null && val > 0 ? val : null;
}

function parseNonNegativeIntBytes(raw) {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && Number.isInteger(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return null;
  const val = Number(trimmed);
  return Number.isFinite(val) && val >= 0 ? val : null;
}

function parseInactiveFileBytes(memoryStat) {
  if (typeof memoryStat !== "string") return 0;
  const inactM = /^inactive_file\s+(\d+)/m.exec(memoryStat);
  return inactM ? Number(inactM[1]) : 0;
}

export function computeLinuxEstimatedIdleCpus(cEff, load1, hostNproc) {
  const safeCeff = Math.max(1, Number(cEff) || 1);
  const safeLoad1 = Number.isFinite(load1) && load1 >= 0 ? load1 : 0;
  const safeHostNproc = Math.max(1, Number(hostNproc) || 1);
  return Number((safeCeff * Math.max(0, 1 - safeLoad1 / safeHostNproc)).toFixed(3));
}

const CRITICAL_DEGRADED_REASONS = new Set([
  "sysctl_unavailable",
  "vm_stat_unavailable",
  "vm_stat_sample_unavailable",
  "iostat_unavailable",
  "proc_meminfo_unavailable",
  "cgroup_unavailable",
  "cgroup_v2_unavailable",
  "cgroup_memory_current_unavailable",
  "proc_stat_unavailable",
  "proc_vmstat_unavailable",
]);

export function isTelemetryDegraded(degradedReasons) {
  if (!Array.isArray(degradedReasons) || degradedReasons.length === 0) return false;
  return degradedReasons.some((reason) => CRITICAL_DEGRADED_REASONS.has(reason));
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
    v1MemoryLimit = null,
    v1MemoryUsage = null,
    v1MemoryStat = null,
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
  let cgroupV1MemoryPath = null;
  if (typeof procSelfCgroup === "string") {
    const v2Line = /^0::(.*)$/m.exec(procSelfCgroup);
    if (v2Line) {
      cgroupPath = v2Line[1].trim() || "/";
    }
    const v1MemLine = /^\d+:[^:\n]*\bmemory\b[^:\n]*:(.+)$/m.exec(procSelfCgroup);
    if (v1MemLine) {
      cgroupV1MemoryPath = v1MemLine[1].trim() || "/";
    } else if (!v2Line) {
      const anyV1Line = /^\d+:[^:\n]+:(.+)$/m.exec(procSelfCgroup);
      if (anyV1Line) {
        cgroupV1MemoryPath = anyV1Line[1].trim() || "/";
      }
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
  const constrainedLevels = [];
  const leafLimitCandidates = [];
  const leafMaxB = parseNonNegativeLimitBytes(memoryMax);
  const leafHighB = parseNonNegativeLimitBytes(memoryHigh);
  if (leafMaxB !== null) leafLimitCandidates.push(leafMaxB);
  if (leafHighB !== null) leafLimitCandidates.push(leafHighB);
  const leafLimitBytes = leafLimitCandidates.length > 0 ? Math.min(...leafLimitCandidates) : null;

  const memoryCurrentBytes = parseNonNegativeIntBytes(memoryCurrent);
  const leafInactiveFile = parseInactiveFileBytes(memoryStat);

  if (detectedV2) {
    if (leafLimitBytes !== null) {
      cgMemLimits.push(leafLimitBytes);
      constrainedLevels.push({
        limitBytes: leafLimitBytes,
        hasExplicitCurrentKey: true,
        isRootAncestor: false,
        currentBytes: memoryCurrentBytes,
        inactiveFileBytes: leafInactiveFile,
        isLeaf: true,
      });
    }
    const ancestorEntries = Array.isArray(ancestorMemoryLimits) ? ancestorMemoryLimits : [];
    for (const entry of ancestorEntries) {
      if (!entry || typeof entry !== "object") continue;
      const levelLimitCandidates = [];
      const explicitLimitB = parseNonNegativeLimitBytes(entry.limit);
      const maxB = parseNonNegativeLimitBytes(entry.memoryMax);
      const highB = parseNonNegativeLimitBytes(entry.memoryHigh);
      if (explicitLimitB !== null) levelLimitCandidates.push(explicitLimitB);
      if (maxB !== null) levelLimitCandidates.push(maxB);
      if (highB !== null) levelLimitCandidates.push(highB);
      if (levelLimitCandidates.length === 0) continue;
      const levelLimitBytes = Math.min(...levelLimitCandidates);
      cgMemLimits.push(levelLimitBytes);
      const hasMemoryCurrentKey = Object.prototype.hasOwnProperty.call(entry, "memoryCurrent");
      const hasCurrentKey = Object.prototype.hasOwnProperty.call(entry, "current");
      const hasExplicitCurrentKey = hasMemoryCurrentKey || hasCurrentKey;
      const rawLevelCurrent = hasMemoryCurrentKey ? entry.memoryCurrent : entry.current;
      const rawLevelStat = entry.memoryStat !== undefined ? entry.memoryStat : entry.stat;
      constrainedLevels.push({
        limitBytes: levelLimitBytes,
        hasExplicitCurrentKey,
        isRootAncestor: entry.isRoot === true,
        currentBytes: parseNonNegativeIntBytes(rawLevelCurrent),
        inactiveFileBytes: parseInactiveFileBytes(rawLevelStat),
        isLeaf: false,
      });
    }
  }

  const isNonRootCgroupV1 =
    !detectedV2 && typeof cgroupV1MemoryPath === "string" && cgroupV1MemoryPath !== "/";
  const V1_UNLIMITED_SENTINEL = 1e15;
  const parsedV1Limit = isNonRootCgroupV1 ? parseNonNegativeLimitBytes(v1MemoryLimit) : null;
  const finiteV1Limit =
    parsedV1Limit !== null && parsedV1Limit < V1_UNLIMITED_SENTINEL ? parsedV1Limit : null;
  const parsedV1Usage = isNonRootCgroupV1 ? parseNonNegativeIntBytes(v1MemoryUsage) : null;
  const v1InactiveFile = isNonRootCgroupV1 ? parseInactiveFileBytes(v1MemoryStat) : 0;

  if (!detectedV2 && finiteV1Limit !== null) {
    cgMemLimits.push(finiteV1Limit);
  }

  const mCgLimitBytes = cgMemLimits.length > 0 ? Math.min(...cgMemLimits) : null;
  const effMemCandidates = [];
  if (Number.isFinite(memTotalBytes) && memTotalBytes > 0) effMemCandidates.push(memTotalBytes);
  if (mCgLimitBytes !== null) effMemCandidates.push(mCgLimitBytes);
  const mEffBytes = effMemCandidates.length > 0 ? Math.min(...effMemCandidates) : 0;
  const mEffGb = Number((mEffBytes / 1024 ** 3).toFixed(4));

  let mHeadroomGb;
  let cgroupMemoryCurrentUnavailable = false;
  if (detectedV2 && mCgLimitBytes !== null) {
    const levelHeadrooms = [];
    let missingCurrent = false;
    for (const level of constrainedLevels) {
      if (level.limitBytes === 0) {
        levelHeadrooms.push(0);
      } else if (level.currentBytes !== null) {
        const netUsed = Math.max(0, level.currentBytes - level.inactiveFileBytes);
        levelHeadrooms.push(Math.max(0, level.limitBytes - netUsed));
      } else if (
        !level.isLeaf &&
        (!level.hasExplicitCurrentKey || level.isRootAncestor) &&
        memoryCurrentBytes !== null
      ) {
        // Kernel root cgroup (which lacks memory.current) and legacy fixtures omitting the key fall back to leaf usage
        const netUsed = Math.max(0, memoryCurrentBytes - leafInactiveFile);
        levelHeadrooms.push(Math.max(0, level.limitBytes - netUsed));
      } else {
        missingCurrent = true;
      }
    }
    cgroupMemoryCurrentUnavailable = missingCurrent;
    if (missingCurrent || levelHeadrooms.length === 0) {
      mHeadroomGb = null;
    } else {
      const cgHeadroom = Math.min(...levelHeadrooms);
      const headroomBytes =
        Number.isFinite(memAvailBytes) && memAvailBytes >= 0
          ? Math.min(memAvailBytes, cgHeadroom)
          : cgHeadroom;
      mHeadroomGb = Number((headroomBytes / 1024 ** 3).toFixed(4));
    }
  } else if (isNonRootCgroupV1) {
    if (finiteV1Limit !== null && (finiteV1Limit === 0 || parsedV1Usage !== null)) {
      const netUsed = parsedV1Usage !== null ? Math.max(0, parsedV1Usage - v1InactiveFile) : 0;
      const v1Headroom = finiteV1Limit === 0 ? 0 : Math.max(0, finiteV1Limit - netUsed);
      const headroomBytes =
        Number.isFinite(memAvailBytes) && memAvailBytes >= 0
          ? Math.min(memAvailBytes, v1Headroom)
          : v1Headroom;
      mHeadroomGb = Number((headroomBytes / 1024 ** 3).toFixed(4));
    } else {
      // Non-root cgroup v1 container without readable container limit/usage: never blindly trust host MemAvailable
      mHeadroomGb = null;
    }
  } else {
    const headroomBytes = Number.isFinite(memAvailBytes) && memAvailBytes >= 0 ? memAvailBytes : 0;
    mHeadroomGb = Number((headroomBytes / 1024 ** 3).toFixed(4));
  }

  const memPsi = parsePsiMetrics(memoryPressure);
  const cpuPsi = parsePsiMetrics(cpuPressure);

  return {
    cgroupVersion: detectedV2 ? "v2" : "fallback",
    cgroupPath: cgroupPath ?? cgroupV1MemoryPath,
    cEff,
    mEffGb,
    mHeadroomGb,
    mCgLimitGb: mCgLimitBytes !== null ? Number((mCgLimitBytes / 1024 ** 3).toFixed(4)) : null,
    memoryCurrentBytes,
    cgroupMemoryCurrentUnavailable,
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
  let v1MemoryLimit = null;
  let v1MemoryUsage = null;
  let v1MemoryStat = null;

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
        memoryCurrent: readTextIfExists(join(ancDir, "memory.current")),
        memoryStat: readTextIfExists(join(ancDir, "memory.stat")),
        isRoot: i === 0,
      });
    }
  } else if (!isV2 && typeof procSelfCgroup === "string") {
    const v1MemLine = /^\d+:[^:\n]*\bmemory\b[^:\n]*:(.+)$/m.exec(procSelfCgroup);
    const rel = v1MemLine ? v1MemLine[1].trim().replace(/^\/+/, "") : "";
    if (rel) {
      const v1Dir = join(rootDir, "memory", rel);
      const directV1Dir = join(rootDir, "memory");
      const targetDir = existsSync(v1Dir) ? v1Dir : existsSync(directV1Dir) ? directV1Dir : null;
      if (targetDir) {
        v1MemoryLimit = readTextIfExists(join(targetDir, "memory.limit_in_bytes"));
        v1MemoryUsage = readTextIfExists(join(targetDir, "memory.usage_in_bytes"));
        v1MemoryStat = readTextIfExists(join(targetDir, "memory.stat"));
      }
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
    v1MemoryLimit,
    v1MemoryUsage,
    v1MemoryStat,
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

export async function probeHostResources({ repoDir, sampleSec = 0 }) {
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
    const degradedReasons = [];
    if (sysRes.status !== 0) {
      degradedReasons.push("sysctl_unavailable");
    }
    if (!vm0) {
      degradedReasons.push("vm_stat_unavailable");
    }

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
        } else {
          degradedReasons.push("vm_stat_sample_unavailable");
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
        } else {
          degradedReasons.push("iostat_unavailable");
        }
      }

      return {
        platform: "darwin",
        degraded: isTelemetryDegraded(degradedReasons),
        degradedReasons,
        sampledSec: sampleSec,
        cEff,
        mEffGb,
        mHeadroomGb,
        mHeadroomUnknown: false,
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
      degradedReasons,
      sampledSec: sampleSec,
      cEff: fallbackCeff,
      mEffGb: fallbackMeffGb,
      mHeadroomGb: vm0 ? vm0.mHeadroomGb : null,
      mHeadroomUnknown: !vm0,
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
      v1MemoryLimit: cgTree.v1MemoryLimit,
      v1MemoryUsage: cgTree.v1MemoryUsage,
      v1MemoryStat: cgTree.v1MemoryStat,
      memoryPressure: cgTree.memoryPressure ?? readTextIfExists("/proc/pressure/memory"),
      cpuPressure: cgTree.cpuPressure ?? readTextIfExists("/proc/pressure/cpu"),
    });

    const degradedReasons = [];
    if (procMeminfo === null) {
      degradedReasons.push("proc_meminfo_unavailable");
    }
    if (procSelfCgroup === null) {
      degradedReasons.push("cgroup_unavailable");
    } else if (!cgTree.isV2) {
      degradedReasons.push("cgroup_v2_unavailable");
    }
    if (
      cgTree.isV2 &&
      cg.mCgLimitGb !== null &&
      (cg.memoryCurrentBytes === null || cg.cgroupMemoryCurrentUnavailable)
    ) {
      degradedReasons.push("cgroup_memory_current_unavailable");
    }

    const hostNproc = Math.max(1, Array.isArray(cpus()) ? cpus().length : fallbackCeff);
    let cIdle = computeLinuxEstimatedIdleCpus(cg.cEff, load1, hostNproc);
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
      } else {
        degradedReasons.push("proc_stat_unavailable");
      }
      if (swap0 !== null && swap1 !== null) {
        swapoutsDelta = Math.max(0, swap1 - swap0);
      } else {
        degradedReasons.push("proc_vmstat_unavailable");
      }
    }

    return {
      platform: "linux",
      degraded: isTelemetryDegraded(degradedReasons),
      degradedReasons,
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
    degradedReasons: [],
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

export function isCriticalPressure(probe) {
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
  const mHeadroomUnknown = probe?.mHeadroomGb === null || probe?.mHeadroomGb === undefined;
  const mHeadroomGb = mHeadroomUnknown ? null : Math.max(0, Number(probe.mHeadroomGb) || 0);
  const freeDiskGb = Number.isFinite(probe?.freeDiskGb) ? probe.freeDiskGb : Infinity;
  const swapoutsDelta = Number(probe?.swapoutsDelta) || 0;
  const cIdle =
    typeof probe?.cIdle === "number" && Number.isFinite(probe.cIdle) ? probe.cIdle : cEff;

  const cReserve = cEff >= 4 ? Math.max(1, Math.round(0.12 * cEff)) : 0;
  const cCotenant = Math.max(0, otherSlots) * Math.max(1, Math.round(0.12 * cEff));
  const mReserveGb = Number((Math.max(1.5, 0.12 * mEffGb) + spec.extraReserveGb).toFixed(4));

  const cBudget = Math.max(1, cEff - cReserve - cCotenant);
  const cAvail = Math.max(1, Math.min(cBudget, Math.max(1, Math.round(cIdle))));
  const mAvailGb = mHeadroomUnknown
    ? null
    : Number(Math.max(0, mHeadroomGb - mReserveGb).toFixed(4));
  const rawCap = spec.computeCap({
    cEff,
    cAvail,
    mAvailGb: mAvailGb ?? 0,
    maxConnections,
    poolMax,
  });
  let dbPoolInfeasible = false;
  if (profile === "pg-integration" && Number.isFinite(maxConnections) && maxConnections > 0) {
    const effectivePool = Number.isFinite(poolMax) && poolMax > 0 ? poolMax : 10;
    const rawDbCap = Math.floor((0.7 * maxConnections) / effectivePool);
    if (rawDbCap < 1) {
      dbPoolInfeasible = true;
    }
  }
  const wCap = dbPoolInfeasible ? 0 : Math.max(1, rawCap);
  const warnings = [];
  if (
    profile === "pg-integration" &&
    Number.isFinite(poolMax) &&
    poolMax > 0 &&
    !(Number.isFinite(maxConnections) && maxConnections > 0)
  ) {
    warnings.push("pool_max_ignored_without_max_connections");
  }

  // Hard refusal checks (exit 75)
  let refusalReason = null;
  if (freeDiskGb < minDiskGb) {
    refusalReason = "disk_below_floor";
  } else if (dbPoolInfeasible) {
    refusalReason = "db_pool_infeasible";
  } else if (!mHeadroomUnknown && mHeadroomGb < spec.ramWGb + 0.5) {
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
      ...(warnings.length > 0 ? { warnings } : {}),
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
  const wMem = mHeadroomUnknown ? 1 : Math.floor(mAvailGb / spec.ramWGb);
  let workers = Math.max(1, Math.min(wCap, wCpu, wMem));

  const forcedSerialReasons = [];
  if (mHeadroomUnknown) {
    forcedSerialReasons.push("memory_headroom_unavailable");
  }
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
  if (!mHeadroomUnknown && mAvailGb < 2 * spec.ramWGb) {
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
    ...(warnings.length > 0 ? { warnings } : {}),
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

export const NARROWING_ENV_VARS = [
  "PYTEST_ADDOPTS",
  "VITEST_TEST_NAME_PATTERN",
  "PLAYWRIGHT_GREP",
  "NEXTEST_FILTER",
  "JEST_TEST_NAME_PATTERN",
];

export function detectActiveNarrowingEnvVars(envObj = process.env) {
  const active = [];
  if (!envObj || typeof envObj !== "object") return active;
  for (const key of NARROWING_ENV_VARS) {
    const val = typeof envObj[key] === "string" ? envObj[key].trim() : "";
    if (val.length > 0) {
      active.push(key);
    }
  }
  active.sort();
  return active;
}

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

export function isBinaryOnPath(binName, env = process.env, repoDir = process.cwd()) {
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
      const candidate = join(
        dir,
        ext && !binName.toLowerCase().endsWith(ext.toLowerCase()) ? `${binName}${ext}` : binName,
      );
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

  const narrowingEnvVars = detectActiveNarrowingEnvVars(env);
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
// CLI Mode Handlers (shared between gate-probe.mjs and harness-gate.mjs)
// ============================================================================

export async function handlePreflightMode(opts, ctx) {
  const { repoDir, sampleSec, minDiskGb, format, cliName = "gate-probe" } = ctx;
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
    return flushAndExit(`${JSON.stringify(payload, null, 2)}\n`, preflight.exitCode);
  }
  const summary = [
    `${cliName} --preflight: ${preflight.ok ? "PASS" : "FAIL"} (exit ${preflight.exitCode})`,
    `  disk=${probe.freeDiskGb}GiB (min=${minDiskGb}GiB) warnings=${preflight.warnings.length} failures=${preflight.failures.length}`,
  ];
  for (const w of preflight.warnings) summary.push(`  WARN: ${w}`);
  for (const f of preflight.failures) summary.push(`  FAIL: ${f}`);
  return flushAndExit(`${summary.join("\n")}\n`, preflight.exitCode);
}

export async function handleWorkersForMode(opts, ctx) {
  const {
    repoDir,
    sampleSec,
    otherSlots,
    minDiskGb,
    maxConnections,
    poolMax,
    format,
    cliName = "gate-probe",
  } = ctx;
  if (!Object.prototype.hasOwnProperty.call(WORKLOAD_PROFILES, opts["workers-for"])) {
    process.stderr.write(
      `Usage error: invalid --workers-for profile "${opts["workers-for"]}" (expected: ${Object.keys(WORKLOAD_PROFILES).join(", ")})\n`,
    );
    process.exit(2);
  }
  if (opts["workers-for"] === "pg-integration" && poolMax !== null && maxConnections === null) {
    process.stderr.write(
      `Warning: --pool-max (${poolMax}) has no effect without --max-connections\n`,
    );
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
    return flushAndExit(`${JSON.stringify(payload, null, 2)}\n`, sizing.exitCode);
  }
  return flushAndExit(
    `${cliName} --workers-for ${sizing.profile}: ${sizing.admitted ? `W=${sizing.workers}` : `REFUSED (${sizing.refusalReason})`} (exit ${sizing.exitCode})\n`,
    sizing.exitCode,
  );
}

export async function handleProbeMode(ctx) {
  const { repoDir, sampleSec, format, cliName = "gate-probe" } = ctx;
  const probe = await probeHostResources({ repoDir, sampleSec });
  const payload = { ok: true, exitCode: 0, ...probe };
  if (format === "json") {
    return flushAndExit(`${JSON.stringify(payload, null, 2)}\n`, 0);
  }
  return flushAndExit(
    `${cliName} --probe: platform=${probe.platform} cEff=${probe.cEff} mEffGb=${probe.mEffGb} mHeadroomGb=${probe.mHeadroomGb} cIdle=${probe.cIdle} freeDiskGb=${probe.freeDiskGb}\n`,
    0,
  );
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      strict: true,
      allowPositionals: false,
      options: {
        probe: { type: "boolean", default: false },
        preflight: { type: "boolean", default: false },
        "workers-for": { type: "string" },
        repo: { type: "string" },
        "sample-sec": { type: "string", default: "0" },
        "other-slots": { type: "string", default: "0" },
        "max-connections": { type: "string" },
        "pool-max": { type: "string" },
        "min-disk-gb": { type: "string", default: "5" },
        "require-bins": { type: "string" },
        "check-clean": { type: "boolean", default: false },
        "check-hooks": { type: "boolean", default: false },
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
    process.stderr.write("Usage error: --other-slots must be a non-negative integer\n");
    process.exit(2);
  }

  let maxConnections = null;
  if (typeof opts["max-connections"] === "string") {
    maxConnections = parseStrictNumber(opts["max-connections"], { integer: true, min: 1 });
    if (maxConnections === null) {
      process.stderr.write("Usage error: --max-connections must be a positive integer\n");
      process.exit(2);
    }
  }

  let poolMax = null;
  if (typeof opts["pool-max"] === "string") {
    poolMax = parseStrictNumber(opts["pool-max"], { integer: true, min: 1 });
    if (poolMax === null) {
      process.stderr.write("Usage error: --pool-max must be a positive integer\n");
      process.exit(2);
    }
  }

  const minDiskGb = parseStrictNumber(opts["min-disk-gb"], { min: 0 });
  if (minDiskGb === null) {
    process.stderr.write("Usage error: --min-disk-gb must be a finite number >= 0\n");
    process.exit(2);
  }

  const ctx = {
    repoDir,
    sampleSec,
    otherSlots,
    minDiskGb,
    maxConnections,
    poolMax,
    format,
    cliName: "gate-probe",
  };

  if (opts.preflight) {
    await handlePreflightMode(opts, ctx);
    return;
  }
  if (typeof opts["workers-for"] === "string") {
    await handleWorkersForMode(opts, ctx);
    return;
  }
  if (opts.probe) {
    await handleProbeMode(ctx);
    return;
  }

  process.stderr.write(
    "Usage error: specify --probe, --workers-for <profile>, or --preflight (or --help)\n",
  );
  process.exit(2);
}

if (isMainModule(import.meta.url, process.argv[1])) {
  main();
}
