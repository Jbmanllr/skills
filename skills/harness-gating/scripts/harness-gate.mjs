#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const HELP_TEXT = `Usage:
  Execution mode:
    node skills/harness-gating/scripts/harness-gate.mjs --cmd <command> [options]

  Plan mode:
    node skills/harness-gating/scripts/harness-gate.mjs --plan [options]

Cross-OS test execution wrapper, atomic heavy-slot lock, hook integrity guard,
coverage drop floor, baseline test lock, and HEAD^{tree} resumable plan helper.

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
  --min-disk-gb <n>               Minimum free disk space in GiB for --heavy-slot (default: 5)
  --timeout-sec <n>               Wall-clock command timeout in seconds (default: 600)
  --stamp-dir <dir>               Directory to write HEAD^{tree} pass stamp on clean exit 0
  --format <fmt>                  json | text (default: json)

Plan Options:
  --plan                          Compute fail-open diff scope and HEAD^{tree} resume status
  --base <ref>                    Base git ref for changed-file diff
  --config <path>                 Optional .gate-plan.json config path
  --resume                        Check --stamp-dir for an existing clean HEAD^{tree} stamp
  --stamp-dir <dir>               Directory holding HEAD^{tree} stamp files
  --format <fmt>                  json | text (default: json)
  -h, --help                      Show this help and exit 0

Exit codes:
  0    Pass
  1    Wrapped command failed or runtime error
  2    Usage or parse error
  7    Executed test count below --min-tests
  8    Coverage drop exceeded --max-drop-pp
  9    Locked baseline test modified
  11   Tampered or invalid core.hooksPath
  75   Heavy-slot busy or free disk below --min-disk-gb
  124  Command wall-clock timeout exceeded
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

const DEFAULT_DOCS_PATTERNS = [
  /^(?:README|LICENSE|CHANGELOG|CONTRIBUTING|SECURITY|CODE_OF_CONDUCT)(?:\.[a-z0-9]+)?$/i,
  /\.(?:md|mdx|txt|rst|adoc)$/i,
];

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

function listDirtyPaths(repoDir, excludedDirs = []) {
  const statusRes = runGit(repoDir, ["status", "--porcelain"]);
  if (statusRes.status !== 0) return [];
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
  return dirtyPaths;
}

function runPlanMode(opts) {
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

function runWrappedCommand(params) {
  const { cmd, useShell, repoDir, timeoutSec, env, onRegisterTerminator = null } = params;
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
    let terminatePromise = null;
    let killTimer = null;
    let settleTimer = null;
    const timeoutMs = Math.max(1, Math.round(timeoutSec * 1000));

    const killGroupOrChild = (signalName) => {
      try {
        if (useProcessGroup && child.pid) {
          process.kill(-child.pid, signalName);
        } else {
          child.kill(signalName);
        }
      } catch {
        // Child or process group may already have exited
      }
    };

    const terminateChild = () => {
      if (childClosed) {
        return Promise.resolve();
      }
      if (terminatePromise) {
        return terminatePromise;
      }
      terminatePromise = new Promise((resolveTerminate) => {
        const finishTerminate = () => {
          if (killTimer) {
            clearTimeout(killTimer);
            killTimer = null;
          }
          if (settleTimer) {
            clearTimeout(settleTimer);
            settleTimer = null;
          }
          resolveTerminate();
        };

        child.once("close", finishTerminate);
        child.once("error", finishTerminate);

        killGroupOrChild("SIGTERM");

        killTimer = setTimeout(() => {
          killTimer = null;
          if (!childClosed) {
            killGroupOrChild("SIGKILL");
          }
        }, 400);

        settleTimer = setTimeout(() => {
          settleTimer = null;
          finishTerminate();
        }, 1200);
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
    }

    const cleanupListeners = () => {
      childClosed = true;
      clearTimeout(timer);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      if (settleTimer) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
      if (onRegisterTerminator) {
        onRegisterTerminator(null);
      } else {
        process.removeListener("SIGINT", onSignal);
        process.removeListener("SIGTERM", onSignal);
      }
    };

    child.on("error", (err) => {
      cleanupListeners();
      rejectPromise(err);
    });

    child.on("close", (code, signal) => {
      cleanupListeners();
      const output = Buffer.concat(chunks).toString("utf8");
      const commandExitCode = typeof code === "number" ? code : signal ? 128 : 1;
      resolvePromise({ commandExitCode, signal, timedOut, output });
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
        plan: { type: "boolean", default: false },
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

  if (opts.plan) {
    try {
      runPlanMode(opts);
    } catch (err) {
      process.stderr.write(`Error: ${err.message}\n`);
      process.exit(2);
    }
    return;
  }

  if (typeof opts.cmd !== "string" || !opts.cmd.trim()) {
    process.stderr.write("Usage error: specify either --cmd <command> or --plan (or --help)\n");
    process.exit(2);
  }

  if (!VALID_PARSERS.has(opts.parser)) {
    process.stderr.write(`Usage error: invalid --parser "${opts.parser}"\n`);
    process.exit(2);
  }

  const minTests = Number(opts["min-tests"]);
  if (!Number.isInteger(minTests) || minTests < 0) {
    process.stderr.write(`Usage error: --min-tests must be a non-negative integer\n`);
    process.exit(2);
  }

  const timeoutSec = Number(opts["timeout-sec"]);
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) {
    process.stderr.write("Usage error: --timeout-sec must be a positive number\n");
    process.exit(2);
  }

  const slotTimeoutSec = Number(opts["slot-timeout-sec"]);
  if (!Number.isFinite(slotTimeoutSec) || slotTimeoutSec < 0) {
    process.stderr.write("Usage error: --slot-timeout-sec must be >= 0\n");
    process.exit(2);
  }

  const minDiskGb = Number(opts["min-disk-gb"]);
  if (!Number.isFinite(minDiskGb) || minDiskGb < 0) {
    process.stderr.write("Usage error: --min-disk-gb must be >= 0\n");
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
  const maxDropPp = Number(opts["max-drop-pp"]);
  if (!Number.isFinite(maxDropPp) || maxDropPp < 0 || maxDropPp > 5.0) {
    process.stderr.write("Usage error: --max-drop-pp must be between 0 and 5.0\n");
    process.exit(2);
  }
  if (hasBaselineCov) {
    baselineCoverage = Number(opts["baseline-coverage"]);
    if (!Number.isFinite(baselineCoverage) || baselineCoverage < 0 || baselineCoverage > 100) {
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

  const repoDir = resolve(opts.repo ?? process.cwd());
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

  // 3. Heavy-slot admission lock & disk check (exit 75)
  let acquiredLockDir = null;
  let activeTerminateChild = null;
  let fatalSignalInFlight = false;
  const cleanupLock = () => {
    releaseHeavySlot(acquiredLockDir);
    acquiredLockDir = null;
  };
  const onFatalSignal = (sig) => {
    if (fatalSignalInFlight) return;
    fatalSignalInFlight = true;
    const exitCode = sig === "SIGINT" ? 130 : 143;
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
      process.stderr.write(`Error: heavy-slot admission failed: ${err.message}\n`);
      process.exit(1);
    }
    baseResult.heavySlot = slotResult;
    if (!slotResult.acquired) {
      baseResult.exitCode = 75;
      baseResult.error =
        slotResult.reason === "disk_below_floor"
          ? `Free disk ${slotResult.freeDiskGb} GiB is below --min-disk-gb=${minDiskGb}`
          : `Heavy-slot "${slotResult.slotName}" busy after ${slotTimeoutSec}s`;
      emitAndExit(format, baseResult);
    }
    acquiredLockDir = slotResult.lockDir;
    process.on("SIGINT", onFatalSignal);
    process.on("SIGTERM", onFatalSignal);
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
    try {
      runRes = await runWrappedCommand({
        cmd: opts.cmd,
        useShell: Boolean(opts.shell),
        repoDir,
        timeoutSec,
        env: sanitizedEnv(),
        onRegisterTerminator: opts["heavy-slot"]
          ? (fn) => {
              activeTerminateChild = fn;
            }
          : null,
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
    }
  } finally {
    if (!fatalSignalInFlight) {
      process.removeListener("SIGINT", onFatalSignal);
      process.removeListener("SIGTERM", onFatalSignal);
      cleanupLock();
    }
  }

  emitAndExit(format, baseResult);
}

main();
