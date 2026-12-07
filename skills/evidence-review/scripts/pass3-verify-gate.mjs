#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const HELP_TEXT = `Usage: pass3-verify-gate.mjs [options]

Execute 0-LLM-token deterministic Pass-3 grounding, anti-TOCTOU HEAD/tree
verification, shard merging, contiguous verbatim disk anchor validation,
3-verdict invariant enforcement, Parnas active clean-receipt spot-audit gating,
hard coverage ledger & PR-tier completeness gating, deletion preservation
reconciliation, and deterministic counter / handoff receipt calculation.

Options:
  --run-dir <dir>                Required run artifact directory
  --repo <dir>                   Git repository root (default: cwd)
  --mode <pr|codebase|untangle>  Gate mode (default: codebase)
  --base <ref>                   Optional base git ref for deletion reconciliation
  --expected-delete-sha <sha>    Optional expected candidate commit SHA (untangle handoff)
  --merge-shards                 Merge <run-dir>/shards/*.json into findings-and-receipts.json
  --namespace-shard-ids          Prefix local shard IDs with <worker_id>: when merging
  --sample-rate <float>          Spot-audit sample rate for non-sec T1 receipts (default: 0.20)
  --seed <string>                Deterministic spot-audit seed (default: HEAD SHA)
  --require-clean-tree           Treat dirty working tree as stale-review (exit 3)
  --format <json|text>           Output format on stdout (default: json)
  -h, --help                     Show this help message and exit 0

Exit codes:
  0  PASS (review protocol closure; check blocking_findings_count for merge authority)
  1  Runtime or git error
  2  Invalid CLI arguments or malformed/missing required JSON schema
  3  stale-review (HEAD, HEAD^{tree}, or --expected-delete-sha TOCTOU mismatch)
  5  Invalid/hallucinated anchor, shard ID collision, or 3-verdict / sibling-sweep failure
  6  Incomplete coverage/PR-tier receipts, cross-unit reuse, shallow/unaudited clean receipt,
     or undeclared / RESCUE_REQUIRED deletion
`;

const GIT_ENV_LEAKS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"];

const VALID_VERDICTS = new Set(["CONFIRMED_EVIDENCE", "REFUTED_EVIDENCE", "UNVERIFIED_RUNTIME"]);
const VALID_SEVERITIES = new Set(["P0", "P1", "P2", "P3"]);
const VALID_PR_TIERS = new Set(["T0", "T1", "T2", "T3"]);
const VALID_UNIT_STATUSES = new Set([
  "UNASSIGNED",
  "ASSIGNED",
  "INSPECTED_FINDING",
  "INSPECTED_CLEAN",
  "DEFERRED_COLD",
  "OUT_OF_SCOPE",
  "UNVERIFIED_SCOPE",
]);
const MANDATORY_TIERS = new Set([
  "T1_HOTSPOT",
  "SEAM_MANDATORY",
  "JOURNEY_MANDATORY",
  "SPECIALIST_MANDATORY",
]);
const VALID_DELETION_VERDICTS = new Set(["SAFE_DELETE", "RESCUE_REQUIRED", "QUARANTINE_TIER2"]);
const SHALLOW_CLEAN_RE =
  /^(?:lgtm|looks?\s+good(?:\s+to\s+me)?|no\s+issues?(?:\s+found)?|clean|ok|okay|none|n\/a|pass(?:ed)?|all\s+good)\.?$/i;
const TRUST_BOUNDARY_RE =
  /(?:^|\/)(?:auth|authz|authn|rbac|acl|tenant|rls|middleware|routes?|controllers?|handlers?|api|billing|invoice|payment|charge|ledger|migrations?|crypto|secrets?|webhooks?|outbox|queue|workers?|jobs?|serializers?|contracts?|schemas?|\.github\/workflows)(?:\/|\.|$)/i;
const PURE_DOC_EXTS = new Set([".md", ".markdown", ".rst", ".adoc"]);

function cleanEnv() {
  const env = { ...process.env };
  for (const key of GIT_ENV_LEAKS) {
    delete env[key];
  }
  return env;
}

function runGit(repoDir, args, { allowFail = false } = {}) {
  try {
    return {
      ok: true,
      stdout: execFileSync("git", args, {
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
    throw err;
  }
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

function readJsonStrict(filePath, label) {
  let raw;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (err) {
    throw { exitCode: 2, message: `Unable to read ${label} (${filePath}): ${err.message}` };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw { exitCode: 2, message: `Malformed JSON in ${label} (${filePath}): ${err.message}` };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw { exitCode: 2, message: `${label} root must be a JSON object` };
  }
  if (data.schema_version !== "1.0") {
    throw {
      exitCode: 2,
      message: `${label} schema_version must be "1.0" (got ${JSON.stringify(data.schema_version)})`,
    };
  }
  return data;
}

function checkToctou(obj, label, liveHeadSha, liveTreeOid) {
  if (obj.head_sha !== liveHeadSha || obj.head_tree_oid !== liveTreeOid) {
    return {
      artifact: label,
      expected_head_sha: liveHeadSha,
      actual_head_sha: obj.head_sha ?? null,
      expected_head_tree_oid: liveTreeOid,
      actual_head_tree_oid: obj.head_tree_oid ?? null,
    };
  }
  return null;
}

function isSafeRepoRelPath(relPath) {
  if (typeof relPath !== "string" || relPath.length === 0) return false;
  if (relPath.startsWith("/") || relPath.includes("\\") || relPath.includes("\0")) return false;
  const segments = relPath.split("/");
  return segments.every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

function createDiskAnchorVerifier(repoDir, headSha) {
  const fileLinesCache = new Map();

  function getFileLines(relPath) {
    if (fileLinesCache.has(relPath)) return fileLinesCache.get(relPath);
    if (!isSafeRepoRelPath(relPath)) {
      fileLinesCache.set(relPath, null);
      return null;
    }
    const res = runGit(repoDir, ["show", `${headSha}:${relPath}`], { allowFail: true });
    if (!res.ok) {
      fileLinesCache.set(relPath, null);
      return null;
    }
    const lines = res.stdout.replace(/\r\n/g, "\n").split("\n");
    fileLinesCache.set(relPath, lines);
    return lines;
  }

  return function verifyAnchor(anchor, contextLabel) {
    if (!anchor || typeof anchor !== "object") {
      return `${contextLabel}: missing anchor object`;
    }
    const { path: relPath, start_line: startLine, end_line: endLine, verbatim_lines: verbatimLines } = anchor;
    if (typeof relPath !== "string" || relPath.trim() === "") {
      return `${contextLabel}: anchor.path must be a non-empty string`;
    }
    if (
      !Number.isInteger(startLine) ||
      !Number.isInteger(endLine) ||
      startLine < 1 ||
      endLine < startLine
    ) {
      return `${contextLabel}: invalid line range ${startLine}-${endLine} for ${relPath}`;
    }
    if (!Array.isArray(verbatimLines) || verbatimLines.length === 0) {
      return `${contextLabel}: anchor.verbatim_lines must be a non-empty array for ${relPath}:${startLine}-${endLine}`;
    }

    const fileLines = getFileLines(relPath);
    if (fileLines === null) {
      return `${contextLabel}: file "${relPath}" not found at pinned HEAD ${headSha.slice(0, 12)}`;
    }
    if (endLine > fileLines.length) {
      return `${contextLabel}: line range ${startLine}-${endLine} exceeds ${relPath} length (${fileLines.length} lines)`;
    }

    // Strict contiguous, indentation-preserving line slice match (CRLF normalized only)
    const slice = fileLines.slice(startLine - 1, endLine).map((l) => l.replace(/\r$/, ""));
    const expectedLines = [];
    for (const rawExpected of verbatimLines) {
      if (typeof rawExpected !== "string") {
        return `${contextLabel}: non-string entry in verbatim_lines for ${relPath}:${startLine}-${endLine}`;
      }
      expectedLines.push(rawExpected.replace(/\r$/, ""));
    }
    if (expectedLines.length > slice.length) {
      return `${contextLabel}: verbatim_lines length (${expectedLines.length}) exceeds range ${startLine}-${endLine} (${slice.length} lines) in ${relPath}`;
    }

    let matchedContiguous = false;
    for (let offset = 0; offset <= slice.length - expectedLines.length; offset += 1) {
      let allEqual = true;
      for (let j = 0; j < expectedLines.length; j += 1) {
        if (slice[offset + j] !== expectedLines[j]) {
          allEqual = false;
          break;
        }
      }
      if (allEqual) {
        matchedContiguous = true;
        break;
      }
    }
    if (!matchedContiguous) {
      return `${contextLabel}: contiguous indentation-preserving verbatim mismatch at ${relPath}:${startLine}-${endLine} ("${expectedLines[0].slice(0, 80)}")`;
    }

    return null;
  };
}

function prefixIdIfNeeded(prefix, id) {
  if (typeof id !== "string" || id.length === 0) return id;
  return id.startsWith(`${prefix}:`) ? id : `${prefix}:${id}`;
}

function mergeWorkerShards(runDir, liveHeadSha, liveTreeOid, { namespaceShardIds = false } = {}) {
  const shardsDir = join(runDir, "shards");
  if (!existsSync(shardsDir) || !statSync(shardsDir).isDirectory()) {
    throw { exitCode: 2, message: `--merge-shards specified, but ${shardsDir} does not exist` };
  }

  const shardFiles = readdirSync(shardsDir)
    .filter((name) => name.endsWith(".json"))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const staleErrors = [];
  const collisionErrors = [];
  const premiseMap = new Map();
  const findingMap = new Map();
  const receiptMap = new Map();
  const ledgerUpdates = [];
  let runId = null;

  for (const name of shardFiles) {
    const abs = join(shardsDir, name);
    const shard = readJsonStrict(abs, `shards/${name}`);
    const drift = checkToctou(shard, `shards/${name}`, liveHeadSha, liveTreeOid);
    if (drift) {
      staleErrors.push(drift);
      continue;
    }
    if (typeof shard.run_id === "string" && shard.run_id.trim() !== "") {
      if (runId === null) {
        runId = shard.run_id;
      } else if (shard.run_id !== runId) {
        throw {
          exitCode: 2,
          message: `shards/${name}: run_id "${shard.run_id}" conflicts with earlier shard run_id "${runId}"`,
        };
      }
    }

    const workerPrefix =
      typeof shard.worker_id === "string" && shard.worker_id.trim() !== ""
        ? shard.worker_id.trim()
        : basename(name, ".json");

    if (shard.premise_checks !== undefined && !Array.isArray(shard.premise_checks)) {
      throw { exitCode: 2, message: `shards/${name}: premise_checks must be an array` };
    }
    if (shard.findings !== undefined && !Array.isArray(shard.findings)) {
      throw { exitCode: 2, message: `shards/${name}: findings must be an array` };
    }
    if (shard.clean_receipts !== undefined && !Array.isArray(shard.clean_receipts)) {
      throw { exitCode: 2, message: `shards/${name}: clean_receipts must be an array` };
    }

    for (const rawPc of Array.isArray(shard.premise_checks) ? shard.premise_checks : []) {
      if (!rawPc?.premise_id) continue;
      const pc = namespaceShardIds
        ? { ...rawPc, premise_id: prefixIdIfNeeded(workerPrefix, rawPc.premise_id) }
        : rawPc;
      const existing = premiseMap.get(pc.premise_id);
      if (!existing) {
        premiseMap.set(pc.premise_id, { item: pc, shardName: name });
      } else if (canonicalJson(existing.item) !== canonicalJson(pc)) {
        collisionErrors.push(
          `shard_merge_collision: premise_id "${pc.premise_id}" collided between shards/${existing.shardName} and shards/${name}`,
        );
      }
    }

    for (const rawF of Array.isArray(shard.findings) ? shard.findings : []) {
      if (!rawF?.finding_id) continue;
      const fPrefix =
        typeof rawF.worker_id === "string" && rawF.worker_id.trim() !== ""
          ? rawF.worker_id.trim()
          : workerPrefix;
      const f = namespaceShardIds
        ? { ...rawF, finding_id: prefixIdIfNeeded(fPrefix, rawF.finding_id) }
        : rawF;
      const existing = findingMap.get(f.finding_id);
      if (!existing) {
        findingMap.set(f.finding_id, { item: f, shardName: name });
      } else if (canonicalJson(existing.item) !== canonicalJson(f)) {
        collisionErrors.push(
          `shard_merge_collision: finding_id "${f.finding_id}" collided between shards/${existing.shardName} and shards/${name} with distinct content (namespace worker IDs or pass --namespace-shard-ids)`,
        );
      }
    }

    for (const rawCr of Array.isArray(shard.clean_receipts) ? shard.clean_receipts : []) {
      if (!rawCr?.receipt_id) continue;
      const cr = namespaceShardIds
        ? { ...rawCr, receipt_id: prefixIdIfNeeded(workerPrefix, rawCr.receipt_id) }
        : rawCr;
      const existing = receiptMap.get(cr.receipt_id);
      if (!existing) {
        receiptMap.set(cr.receipt_id, { item: cr, shardName: name });
      } else if (canonicalJson(existing.item) !== canonicalJson(cr)) {
        collisionErrors.push(
          `shard_merge_collision: receipt_id "${cr.receipt_id}" collided between shards/${existing.shardName} and shards/${name} with distinct content`,
        );
      }
    }

    for (const rawUpd of Array.isArray(shard.ledger_updates) ? shard.ledger_updates : []) {
      if (!rawUpd?.unit_id) continue;
      const upd = namespaceShardIds
        ? {
            ...rawUpd,
            finding_ids: Array.isArray(rawUpd.finding_ids)
              ? rawUpd.finding_ids.map((id) => prefixIdIfNeeded(workerPrefix, id))
              : rawUpd.finding_ids,
            clean_receipt_ids: Array.isArray(rawUpd.clean_receipt_ids)
              ? rawUpd.clean_receipt_ids.map((id) => prefixIdIfNeeded(workerPrefix, id))
              : rawUpd.clean_receipt_ids,
          }
        : rawUpd;
      ledgerUpdates.push(upd);
    }
  }

  if (staleErrors.length > 0) {
    return { staleErrors, collisionErrors: [], merged: null, ledgerUpdates: [] };
  }

  const findings = Array.from(findingMap.values())
    .map((e) => e.item)
    .sort((a, b) => {
      const pathA = a.anchors?.[0]?.path ?? "";
      const pathB = b.anchors?.[0]?.path ?? "";
      if (pathA !== pathB) return pathA < pathB ? -1 : 1;
      const lineA = a.anchors?.[0]?.start_line ?? 0;
      const lineB = b.anchors?.[0]?.start_line ?? 0;
      if (lineA !== lineB) return lineA - lineB;
      return String(a.finding_id).localeCompare(String(b.finding_id));
    });

  const cleanReceipts = Array.from(receiptMap.values())
    .map((e) => e.item)
    .sort((a, b) => {
      const pathA = a.guard_anchor?.path ?? "";
      const pathB = b.guard_anchor?.path ?? "";
      if (pathA !== pathB) return pathA < pathB ? -1 : 1;
      const lineA = a.guard_anchor?.start_line ?? 0;
      const lineB = b.guard_anchor?.start_line ?? 0;
      if (lineA !== lineB) return lineA - lineB;
      return String(a.receipt_id).localeCompare(String(b.receipt_id));
    });

  const premiseChecks = Array.from(premiseMap.values())
    .map((e) => e.item)
    .sort((a, b) => String(a.premise_id).localeCompare(String(b.premise_id)));

  const merged = {
    schema_version: "1.0",
    artifact_type: "findings-and-receipts",
    run_id: runId ?? `merged-${liveHeadSha.slice(0, 8)}`,
    head_sha: liveHeadSha,
    head_tree_oid: liveTreeOid,
    premise_checks: premiseChecks,
    findings,
    clean_receipts: cleanReceipts,
  };

  writeAtomic(join(runDir, "findings-and-receipts.json"), `${JSON.stringify(merged, null, 2)}\n`);
  return { staleErrors: [], collisionErrors, merged, ledgerUpdates };
}

function collectPinnedGitDeletions(repoDir, diffBaseSha, liveHeadSha) {
  const deletedFilesRes = runGit(
    repoDir,
    ["-c", "core.quotepath=false", "diff", "--diff-filter=D", "--name-only", "-z", diffBaseSha, liveHeadSha],
    { allowFail: true },
  );
  const deletedFiles = deletedFilesRes.ok
    ? deletedFilesRes.stdout.split("\0").filter(Boolean)
    : [];

  // Also detect removed exported functions/classes or removed test cases in modified non-doc files
  const patchRes = runGit(
    repoDir,
    ["-c", "core.quotepath=false", "diff", "--diff-filter=M", "--unified=0", diffBaseSha, liveHeadSha],
    { allowFail: true },
  );
  const deletedSymbols = [];
  if (patchRes.ok && patchRes.stdout) {
    const addedByFile = new Map();
    const removedByFile = new Map();
    let currentFile = null;
    for (const line of patchRes.stdout.replace(/\r\n/g, "\n").split("\n")) {
      if (line.startsWith("+++ b/")) {
        currentFile = line.slice(6);
        if (!addedByFile.has(currentFile)) addedByFile.set(currentFile, []);
        if (!removedByFile.has(currentFile)) removedByFile.set(currentFile, []);
        continue;
      }
      if (!currentFile) continue;
      if (line.startsWith("+") && !line.startsWith("+++")) {
        addedByFile.get(currentFile).push(line.slice(1));
      } else if (line.startsWith("-") && !line.startsWith("---")) {
        removedByFile.get(currentFile).push(line.slice(1));
      }
    }

    const allAddedText = Array.from(addedByFile.values()).flat().join("\n");
    for (const [relPath, removedLines] of removedByFile.entries()) {
      if (PURE_DOC_EXTS.has(extname(relPath).toLowerCase())) continue;
      const seenSyms = new Set();
      for (const rem of removedLines) {
        const testMatch =
          /(?:^|\s)(?:test|it)\(\s*["']([^"']{3,120})["']/.exec(rem) ??
          /^\s*def\s+(test_[a-zA-Z0-9_]+)\s*\(/.exec(rem) ??
          /^\s*func\s+(Test[a-zA-Z0-9_]+)\s*\(/.exec(rem);
        if (testMatch) {
          const sym = testMatch[1];
          if (!allAddedText.includes(sym) && !seenSyms.has(sym)) {
            seenSyms.add(sym);
            deletedSymbols.push({ path: relPath, symbol: sym, id: `${relPath}::${sym}` });
          }
          continue;
        }
        const exportMatch =
          /^\s*export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)/.exec(
            rem,
          );
        if (exportMatch) {
          const sym = exportMatch[1];
          const re = new RegExp(`\\b${sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
          if (!re.test(allAddedText) && !seenSyms.has(sym)) {
            seenSyms.add(sym);
            deletedSymbols.push({ path: relPath, symbol: sym, id: `${relPath}::${sym}` });
          }
        }
      }
    }
  }

  return { deletedFiles, deletedSymbols };
}

function isDeletionCovered(targetPath, targetSymbol, deletionAudit) {
  for (const del of deletionAudit) {
    if (!del || typeof del !== "object") continue;
    const item = typeof del.deleted_item === "string" ? del.deleted_item.trim() : "";
    const delPath = typeof del.path === "string" ? del.path.trim() : "";
    if (targetSymbol) {
      const pathCompatible = !delPath || delPath === targetPath;
      const isExactSymbolMatch =
        pathCompatible &&
        (item === `${targetPath}::${targetSymbol}` ||
          item === `${targetPath}:${targetSymbol}` ||
          item === targetSymbol);
      const isExplicitFileLevel =
        (delPath === targetPath && (item === "" || item === targetPath)) ||
        (!delPath && item === targetPath);
      if (isExactSymbolMatch || isExplicitFileLevel) {
        return true;
      }
    } else if (
      delPath === targetPath ||
      item === targetPath ||
      item.startsWith(`${targetPath}::`) ||
      item.startsWith(`${targetPath}:`)
    ) {
      return true;
    }
  }
  return false;
}

function evaluateNonFunctionalGates(inventory, findingsDoc, refuteDoc) {
  const sources = [inventory?.v0_tool_runs, findingsDoc?.v0_tool_runs, refuteDoc?.v0_tool_runs];
  const runs = [];
  for (const src of sources) {
    if (Array.isArray(src) && src.length > 0) {
      runs.push(...src);
    }
  }
  if (runs.length === 0) {
    return { status: "NOT_RECORDED", passed: null, count: 0 };
  }
  const allOk = runs.every((r) => {
    if (!r || typeof r !== "object") return false;
    if (r.status === "NOT_APPLICABLE" && typeof r.reason === "string" && r.reason.trim().length > 0) {
      return true;
    }
    if (r.status === "FAIL") return false;
    if (typeof r.exit_code === "number") return r.exit_code === 0;
    return r.status === "PASS";
  });
  return { status: allOk ? "PASSED" : "FAILED", passed: allOk, count: runs.length };
}

function isShallowText(value) {
  if (typeof value !== "string") return true;
  const trimmed = value.trim();
  if (trimmed.length < 10) return true;
  return SHALLOW_CLEAN_RE.test(trimmed);
}

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      options: {
        "run-dir": { type: "string" },
        repo: { type: "string" },
        mode: { type: "string", default: "codebase" },
        base: { type: "string" },
        "expected-delete-sha": { type: "string" },
        "merge-shards": { type: "boolean", default: false },
        "namespace-shard-ids": { type: "boolean", default: false },
        "sample-rate": { type: "string", default: "0.20" },
        seed: { type: "string" },
        "require-clean-tree": { type: "boolean", default: false },
        format: { type: "string", default: "json" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    });
  } catch (err) {
    process.stderr.write(`ERROR: ${err.message}\n`);
    process.exit(2);
  }

  const opts = parsed.values;
  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }

  if (!opts["run-dir"]) {
    process.stderr.write("ERROR: --run-dir <dir> is required.\n");
    process.exit(2);
  }
  if (!["pr", "codebase", "untangle"].includes(opts.mode)) {
    process.stderr.write(`ERROR: Invalid --mode "${opts.mode}". Expected pr, codebase, or untangle.\n`);
    process.exit(2);
  }
  if (opts.format !== "json" && opts.format !== "text") {
    process.stderr.write(`ERROR: Invalid --format "${opts.format}". Expected json or text.\n`);
    process.exit(2);
  }
  const sampleRate = Number.parseFloat(opts["sample-rate"]);
  if (!Number.isFinite(sampleRate) || sampleRate < 0 || sampleRate > 1) {
    process.stderr.write(`ERROR: Invalid --sample-rate "${opts["sample-rate"]}". Expected 0..1.\n`);
    process.exit(2);
  }

  const runDir = resolve(opts["run-dir"]);
  const repoDir = resolve(opts.repo ?? process.cwd());
  if (!existsSync(runDir) || !statSync(runDir).isDirectory()) {
    process.stderr.write(`ERROR: --run-dir does not exist: ${runDir}\n`);
    process.exit(2);
  }

  const insideRes = runGit(repoDir, ["rev-parse", "--is-inside-work-tree"], { allowFail: true });
  if (!insideRes.ok || insideRes.stdout.trim() !== "true") {
    process.stderr.write(`ERROR: Not a git repository: ${repoDir}\n`);
    process.exit(2);
  }

  const headRes = runGit(repoDir, ["rev-parse", "--verify", "HEAD^{commit}"], { allowFail: true });
  const treeRes = runGit(repoDir, ["rev-parse", "--verify", "HEAD^{tree}"], { allowFail: true });
  if (!headRes.ok || !treeRes.ok) {
    process.stderr.write("ERROR: Unable to resolve live HEAD or HEAD^{tree}.\n");
    process.exit(2);
  }
  const liveHeadSha = headRes.stdout.trim();
  const liveTreeOid = treeRes.stdout.trim();

  if (opts["expected-delete-sha"]) {
    const expRes = runGit(repoDir, ["rev-parse", "--verify", `${opts["expected-delete-sha"]}^{commit}`], {
      allowFail: true,
    });
    const resolvedExp = expRes.ok ? expRes.stdout.trim() : opts["expected-delete-sha"];
    if (resolvedExp !== liveHeadSha) {
      const out = {
        schema_version: "1.0",
        status: "STALE_REVIEW",
        exit_code: 3,
        errors: [
          `--expected-delete-sha (${opts["expected-delete-sha"]}) does not match live HEAD (${liveHeadSha})`,
        ],
      };
      if (opts.format === "json") {
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
      } else {
        process.stdout.write(
          `STALE_REVIEW: --expected-delete-sha (${opts["expected-delete-sha"]}) !== live HEAD (${liveHeadSha})\n`,
        );
      }
      process.exit(3);
    }
  }

  if (opts["require-clean-tree"]) {
    const porcelain = runGit(repoDir, ["status", "--porcelain"]).stdout.trim();
    if (porcelain.length > 0) {
      const out = {
        schema_version: "1.0",
        status: "STALE_REVIEW",
        exit_code: 3,
        errors: ["Working tree is dirty (--require-clean-tree set)"],
      };
      if (opts.format === "json") {
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
      } else {
        process.stdout.write("STALE_REVIEW: Working tree is dirty (--require-clean-tree set)\n");
      }
      process.exit(3);
    }
  }

  let ledgerUpdates = [];
  let shardCollisionErrors = [];
  if (opts["merge-shards"]) {
    const mergeRes = mergeWorkerShards(runDir, liveHeadSha, liveTreeOid, {
      namespaceShardIds: opts["namespace-shard-ids"],
    });
    if (mergeRes.staleErrors.length > 0) {
      const out = {
        schema_version: "1.0",
        status: "STALE_REVIEW",
        exit_code: 3,
        stale_artifacts: mergeRes.staleErrors,
      };
      if (opts.format === "json") {
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
      } else {
        process.stdout.write(`STALE_REVIEW: ${mergeRes.staleErrors.length} shard(s) drifted from HEAD/tree\n`);
      }
      process.exit(3);
    }
    ledgerUpdates = mergeRes.ledgerUpdates;
    shardCollisionErrors = mergeRes.collisionErrors;
  }

  const invPath = join(runDir, "pass0-inventory.json");
  const ledgerPath = join(runDir, "coverage-ledger.json");
  const findingsPath = join(runDir, "findings-and-receipts.json");
  const refutePath = join(runDir, "refutation-report.json");
  const intakePath = join(runDir, "intake-route.json");

  if (!existsSync(findingsPath)) {
    throw { exitCode: 2, message: `Missing required artifact: ${findingsPath}` };
  }
  if (opts.mode === "pr" && !existsSync(intakePath)) {
    throw { exitCode: 2, message: `Missing required intake-route.json for mode="pr"` };
  }
  if ((opts.mode === "codebase" || opts.mode === "untangle") && !existsSync(ledgerPath)) {
    throw { exitCode: 2, message: `Missing required coverage-ledger.json for mode="${opts.mode}"` };
  }

  const inventory = existsSync(invPath) ? readJsonStrict(invPath, "pass0-inventory.json") : null;
  const ledger = existsSync(ledgerPath) ? readJsonStrict(ledgerPath, "coverage-ledger.json") : null;
  const findingsDoc = readJsonStrict(findingsPath, "findings-and-receipts.json");
  const refuteDoc = existsSync(refutePath) ? readJsonStrict(refutePath, "refutation-report.json") : null;
  const intakeDoc = existsSync(intakePath) ? readJsonStrict(intakePath, "intake-route.json") : null;

  // Strict per-mode structural schema validation (exit 2)
  if (findingsDoc.premise_checks !== undefined && !Array.isArray(findingsDoc.premise_checks)) {
    throw { exitCode: 2, message: "findings-and-receipts.json: premise_checks must be an array" };
  }
  if (findingsDoc.findings !== undefined && !Array.isArray(findingsDoc.findings)) {
    throw { exitCode: 2, message: "findings-and-receipts.json: findings must be an array" };
  }
  if (findingsDoc.clean_receipts !== undefined && !Array.isArray(findingsDoc.clean_receipts)) {
    throw { exitCode: 2, message: "findings-and-receipts.json: clean_receipts must be an array" };
  }
  if (ledger && !Array.isArray(ledger.units)) {
    throw { exitCode: 2, message: "coverage-ledger.json: units must be an array" };
  }
  if (intakeDoc) {
    if (!VALID_PR_TIERS.has(intakeDoc.tier)) {
      throw { exitCode: 2, message: `intake-route.json: invalid tier ${JSON.stringify(intakeDoc.tier)}` };
    }
    if (!Array.isArray(intakeDoc.files)) {
      throw { exitCode: 2, message: "intake-route.json: files must be an array" };
    }
  }
  if (refuteDoc) {
    if (refuteDoc.verdicts !== undefined && !Array.isArray(refuteDoc.verdicts)) {
      throw { exitCode: 2, message: "refutation-report.json: verdicts must be an array" };
    }
    if (
      refuteDoc.deletion_preservation_audit !== undefined &&
      !Array.isArray(refuteDoc.deletion_preservation_audit)
    ) {
      throw {
        exitCode: 2,
        message: "refutation-report.json: deletion_preservation_audit must be an array",
      };
    }
  }
  if (inventory?.run_id && ledger?.run_id && inventory.run_id !== ledger.run_id) {
    throw {
      exitCode: 2,
      message: `run_id mismatch between pass0-inventory.json ("${inventory.run_id}") and coverage-ledger.json ("${ledger.run_id}")`,
    };
  }

  // 1. Anti-TOCTOU parity lock across ALL present artifacts (exit 3 immediately!)
  const staleArtifacts = [];
  for (const [label, doc] of [
    ["pass0-inventory.json", inventory],
    ["coverage-ledger.json", ledger],
    ["findings-and-receipts.json", findingsDoc],
    ["refutation-report.json", refuteDoc],
    ["intake-route.json", intakeDoc],
  ]) {
    if (!doc) continue;
    const drift = checkToctou(doc, label, liveHeadSha, liveTreeOid);
    if (drift) staleArtifacts.push(drift);
  }
  if (staleArtifacts.length > 0) {
    const out = {
      schema_version: "1.0",
      status: "STALE_REVIEW",
      exit_code: 3,
      stale_artifacts: staleArtifacts,
    };
    if (opts.format === "json") {
      process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    } else {
      process.stdout.write(
        `STALE_REVIEW: ${staleArtifacts.map((s) => s.artifact).join(", ")} mismatch live HEAD/tree\n`,
      );
    }
    process.exit(3);
  }

  const verifyAnchor = createDiskAnchorVerifier(repoDir, liveHeadSha);
  const anchorAndVerdictErrors = [...shardCollisionErrors];
  const gateErrors = [];
  let anchorsRejected = 0;

  // Apply shard ledger updates by set union (never overwriting prior lens findings/receipts)
  if (ledger && ledgerUpdates.length > 0 && Array.isArray(ledger.units)) {
    const unitById = new Map(ledger.units.map((u) => [u.unit_id, u]));
    for (const upd of ledgerUpdates) {
      const target = unitById.get(upd.unit_id);
      if (!target) {
        gateErrors.push(`shard ledger_updates references unknown unit_id "${upd.unit_id}"`);
        continue;
      }
      if (Array.isArray(upd.finding_ids)) {
        const mergedFids = new Set([...(Array.isArray(target.finding_ids) ? target.finding_ids : []), ...upd.finding_ids]);
        target.finding_ids = Array.from(mergedFids);
      }
      if (Array.isArray(upd.clean_receipt_ids)) {
        const mergedRids = new Set([
          ...(Array.isArray(target.clean_receipt_ids) ? target.clean_receipt_ids : []),
          ...upd.clean_receipt_ids,
        ]);
        target.clean_receipt_ids = Array.from(mergedRids);
      }
      if (upd.status) {
        // Monotonic merge: INSPECTED_FINDING takes precedence over INSPECTED_CLEAN across lenses
        if (target.status !== "INSPECTED_FINDING" || upd.status === "INSPECTED_FINDING") {
          target.status = upd.status;
        }
      }
      if (upd.lines_read !== undefined) target.lines_read = upd.lines_read;
      if (upd.assigned_lens !== undefined) {
        const lenses = new Set([
          ...(Array.isArray(target.assigned_lenses) ? target.assigned_lenses : []),
          ...(target.assigned_lens ? [target.assigned_lens] : []),
          upd.assigned_lens,
        ]);
        target.assigned_lens = upd.assigned_lens;
        target.assigned_lenses = Array.from(lenses);
      }
      if (upd.reason !== undefined) target.reason = upd.reason;
      if (upd.updated_by_worker !== undefined) target.updated_by_worker = upd.updated_by_worker;
    }
  }

  const premiseChecks = Array.isArray(findingsDoc.premise_checks) ? findingsDoc.premise_checks : [];
  const findings = Array.isArray(findingsDoc.findings) ? findingsDoc.findings : [];
  const cleanReceipts = Array.isArray(findingsDoc.clean_receipts) ? findingsDoc.clean_receipts : [];

  // 2. Verbatim disk anchor verification + required finding fields (ER09)
  for (const pc of premiseChecks) {
    const err = verifyAnchor(pc.live_code_anchor, `premise_checks[${pc.premise_id ?? "?"}]`);
    if (err) {
      anchorsRejected += 1;
      anchorAndVerdictErrors.push(err);
    }
  }

  const findingById = new Map();
  for (const f of findings) {
    if (!f?.finding_id) {
      anchorAndVerdictErrors.push("findings[] entry missing finding_id");
      continue;
    }
    if (findingById.has(f.finding_id)) {
      anchorAndVerdictErrors.push(
        `finding ${f.finding_id}: duplicate finding_id in findings-and-receipts.json`,
      );
      continue;
    }
    findingById.set(f.finding_id, f);

    if (typeof f.claim_only_summary !== "string" || f.claim_only_summary.trim().length < 10) {
      anchorAndVerdictErrors.push(
        `finding ${f.finding_id}: requires substantive claim_only_summary (>= 10 chars)`,
      );
    }
    if (typeof f.invariant_id !== "string" || f.invariant_id.trim().length === 0) {
      anchorAndVerdictErrors.push(`finding ${f.finding_id}: requires non-empty invariant_id`);
    }
    const validTrace =
      (typeof f.trigger_trace === "string" && f.trigger_trace.trim().length >= 10) ||
      (f.trigger_trace &&
        typeof f.trigger_trace === "object" &&
        typeof f.trigger_trace.precondition === "string" &&
        f.trigger_trace.precondition.trim().length > 0 &&
        typeof f.trigger_trace.observable_failure === "string" &&
        f.trigger_trace.observable_failure.trim().length > 0);
    if (!validTrace) {
      anchorAndVerdictErrors.push(
        `finding ${f.finding_id}: requires structured trigger_trace (precondition + observable_failure)`,
      );
    }

    if (!Array.isArray(f.anchors) || f.anchors.length === 0) {
      anchorsRejected += 1;
      anchorAndVerdictErrors.push(`finding ${f.finding_id}: must include at least 1 anchor`);
      continue;
    }
    for (let i = 0; i < f.anchors.length; i += 1) {
      const err = verifyAnchor(f.anchors[i], `finding ${f.finding_id} anchor[${i}]`);
      if (err) {
        anchorsRejected += 1;
        anchorAndVerdictErrors.push(err);
      }
    }
  }

  const receiptById = new Map();
  const shallowReceiptIds = new Set();
  for (const cr of cleanReceipts) {
    if (!cr?.receipt_id) {
      gateErrors.push("clean_receipts[] entry missing receipt_id");
      continue;
    }
    receiptById.set(cr.receipt_id, cr);
    const err = verifyAnchor(cr.guard_anchor, `clean_receipt ${cr.receipt_id} guard_anchor`);
    if (err) {
      anchorsRejected += 1;
      anchorAndVerdictErrors.push(err);
    }
    if (
      cr.spot_audit_status === "SHALLOW_REJECTED" ||
      isShallowText(cr.adversarial_scenario_checked) ||
      isShallowText(cr.why_guard_holds)
    ) {
      shallowReceiptIds.add(cr.receipt_id);
      gateErrors.push(
        `clean_receipt ${cr.receipt_id}: shallow or bare clean sign-off rejected (requires substantive adversarial_scenario_checked and why_guard_holds)`,
      );
    }
  }

  // 3. 3-Verdict & sibling-sweep invariants
  const verdicts = Array.isArray(refuteDoc?.verdicts) ? refuteDoc.verdicts : [];
  const dismissalTrail = Array.isArray(refuteDoc?.dismissal_audit_trail)
    ? refuteDoc.dismissal_audit_trail
    : [];
  const deletionAudit = Array.isArray(refuteDoc?.deletion_preservation_audit)
    ? refuteDoc.deletion_preservation_audit
    : [];

  if (findings.length > 0 && !refuteDoc) {
    anchorAndVerdictErrors.push("refutation-report.json is required when findings[] is non-empty");
  }

  const dismissalByFinding = new Map();
  for (const d of dismissalTrail) {
    if (d?.finding_id) dismissalByFinding.set(d.finding_id, d);
    if (Array.isArray(d?.verifier_anchors)) {
      for (let i = 0; i < d.verifier_anchors.length; i += 1) {
        const err = verifyAnchor(d.verifier_anchors[i], `dismissal_audit_trail[${d.finding_id ?? "?"}][${i}]`);
        if (err) {
          anchorsRejected += 1;
          anchorAndVerdictErrors.push(err);
        }
      }
    }
  }

  const verdictByFinding = new Map();
  const seenVerdictIds = new Set();
  const confirmedBySev = { P0: 0, P1: 0, P2: 0, P3: 0 };
  const unverifiedRuntimeProbes = [];
  let confirmedCount = 0;
  let refutedCount = 0;
  let unverifiedRuntimeCount = 0;
  let siblingsConfirmed = 0;
  const prChangedPathSet = new Set(
    Array.isArray(intakeDoc?.files) ? intakeDoc.files.map((f) => f.path) : [],
  );

  for (const v of verdicts) {
    if (typeof v?.finding_id !== "string" || v.finding_id.trim() === "") {
      anchorAndVerdictErrors.push("verdicts[] entry missing finding_id");
      continue;
    }
    if (seenVerdictIds.has(v.finding_id)) {
      anchorAndVerdictErrors.push(
        `verdict ${v.finding_id}: duplicate finding_id in refutation-report.json verdicts[]`,
      );
      continue;
    }
    seenVerdictIds.add(v.finding_id);
    if (!findingById.has(v.finding_id)) {
      anchorAndVerdictErrors.push(
        `verdict ${v.finding_id}: unknown finding_id not present in findings-and-receipts.json`,
      );
      continue;
    }
    verdictByFinding.set(v.finding_id, v);

    if (!VALID_VERDICTS.has(v.verdict)) {
      anchorAndVerdictErrors.push(`verdict ${v.finding_id}: invalid verdict "${v.verdict}"`);
      continue;
    }

    if (!Array.isArray(v.verifier_anchors) || v.verifier_anchors.length === 0) {
      anchorsRejected += 1;
      anchorAndVerdictErrors.push(`verdict ${v.finding_id}: must include >=1 verifier_anchors`);
    } else {
      for (let i = 0; i < v.verifier_anchors.length; i += 1) {
        const err = verifyAnchor(v.verifier_anchors[i], `verdict ${v.finding_id} verifier_anchor[${i}]`);
        if (err) {
          anchorsRejected += 1;
          anchorAndVerdictErrors.push(err);
        }
      }
    }

    if (v.verdict === "CONFIRMED_EVIDENCE") {
      confirmedCount += 1;
      if (!VALID_SEVERITIES.has(v.final_severity)) {
        anchorAndVerdictErrors.push(
          `verdict ${v.finding_id}: CONFIRMED_EVIDENCE requires final_severity in P0..P3 (got ${JSON.stringify(v.final_severity)})`,
        );
      } else {
        confirmedBySev[v.final_severity] += 1;
      }
      // ER09: in PR mode, a confirmed defect must anchor in a changed file or state an explicit causal_link_to_diff
      if (opts.mode === "pr" && prChangedPathSet.size > 0) {
        const findingObj = findingById.get(v.finding_id);
        const allAnchors = [
          ...(Array.isArray(findingObj?.anchors) ? findingObj.anchors : []),
          ...(Array.isArray(v.verifier_anchors) ? v.verifier_anchors : []),
        ];
        const touchesDiff = allAnchors.some((a) => a && prChangedPathSet.has(a.path));
        const hasCausalLink =
          typeof findingObj?.causal_link_to_diff === "string" &&
          findingObj.causal_link_to_diff.trim().length >= 10;
        if (!touchesDiff && !hasCausalLink) {
          anchorAndVerdictErrors.push(
            `verdict ${v.finding_id}: PR finding in unchanged file requires anchor in diff or non-empty causal_link_to_diff`,
          );
        }
      }
    } else {
      if (v.final_severity !== null) {
        anchorAndVerdictErrors.push(
          `verdict ${v.finding_id}: ${v.verdict} MUST set final_severity === null (got ${JSON.stringify(v.final_severity)})`,
        );
      }
    }

    if (v.verdict === "REFUTED_EVIDENCE") {
      refutedCount += 1;
      if (typeof v.neutralizing_evidence !== "string" || v.neutralizing_evidence.trim().length === 0) {
        anchorAndVerdictErrors.push(`verdict ${v.finding_id}: REFUTED_EVIDENCE requires non-empty neutralizing_evidence`);
      }
      const dismissal = dismissalByFinding.get(v.finding_id);
      if (!dismissal || typeof dismissal.refutation_reason !== "string" || dismissal.refutation_reason.trim().length === 0) {
        anchorAndVerdictErrors.push(`verdict ${v.finding_id}: REFUTED_EVIDENCE requires matching dismissal_audit_trail[] record`);
      }
    }

    if (v.verdict === "UNVERIFIED_RUNTIME") {
      unverifiedRuntimeCount += 1;
      if (typeof v.unverified_runtime_reason !== "string" || v.unverified_runtime_reason.trim().length === 0) {
        anchorAndVerdictErrors.push(
          `verdict ${v.finding_id}: UNVERIFIED_RUNTIME requires non-empty unverified_runtime_reason`,
        );
      }
      if (typeof v.recommended_dynamic_probe !== "string" || v.recommended_dynamic_probe.trim().length === 0) {
        anchorAndVerdictErrors.push(
          `verdict ${v.finding_id}: UNVERIFIED_RUNTIME requires non-empty recommended_dynamic_probe`,
        );
      }
      unverifiedRuntimeProbes.push({
        finding_id: v.finding_id,
        reason: v.unverified_runtime_reason ?? null,
        recommended_dynamic_probe: v.recommended_dynamic_probe ?? null,
        anchors: Array.isArray(v.verifier_anchors) ? v.verifier_anchors : [],
        head_sha: liveHeadSha,
        owner_required: "H1",
      });
    }

    if (v.sibling_sweep && typeof v.sibling_sweep === "object") {
      const ss = v.sibling_sweep;
      if (typeof ss.depth === "number" && ss.depth > 1) {
        anchorAndVerdictErrors.push(`verdict ${v.finding_id}: sibling_sweep.depth (${ss.depth}) exceeds max 1`);
      }
      if (typeof ss.max_siblings === "number" && ss.max_siblings > 5) {
        anchorAndVerdictErrors.push(
          `verdict ${v.finding_id}: sibling_sweep.max_siblings (${ss.max_siblings}) exceeds max 5`,
        );
      }
      if (Array.isArray(ss.confirmed_siblings)) {
        if (ss.confirmed_siblings.length > 5) {
          anchorAndVerdictErrors.push(
            `verdict ${v.finding_id}: sibling_sweep.confirmed_siblings (${ss.confirmed_siblings.length}) exceeds max 5`,
          );
        }
        siblingsConfirmed += ss.confirmed_siblings.length;
      }
    }
  }

  for (const fid of findingById.keys()) {
    if (!verdictByFinding.has(fid)) {
      anchorAndVerdictErrors.push(`finding ${fid}: missing Pass-3 verdict in refutation-report.json`);
    }
  }

  // 4. Deterministic SHA-seeded Parnas clean-receipt spot-audit sampling
  // Derive strata from trusted ledger / intake-route rather than trusting worker-supplied flags (ER02)
  const seed = opts.seed ?? liveHeadSha;
  const ledgerUnitById = new Map(
    (ledger && Array.isArray(ledger.units) ? ledger.units : []).map((u) => [u.unit_id, u]),
  );
  const intakeFileByPath = new Map(
    (intakeDoc && Array.isArray(intakeDoc.files) ? intakeDoc.files : []).map((f) => [f.path, f]),
  );

  function classifyReceiptStratum(cr) {
    const trustedUnit = cr.unit_id ? ledgerUnitById.get(cr.unit_id) : null;
    const anchorPath = cr.guard_anchor?.path ?? "";
    const intakeFile = anchorPath ? intakeFileByPath.get(anchorPath) : null;

    let isHighPriority = cr.tier === "T1_HOTSPOT" || cr.tier === "SPECIALIST_MANDATORY";
    let isSecOrConc = cr.security_or_concurrency === true;

    if (trustedUnit) {
      if (trustedUnit.tier === "T1_HOTSPOT" || trustedUnit.tier === "SPECIALIST_MANDATORY") {
        isHighPriority = true;
      }
      const lenses = new Set([
        ...(Array.isArray(trustedUnit.assigned_lenses) ? trustedUnit.assigned_lenses : []),
        ...(trustedUnit.assigned_lens ? [trustedUnit.assigned_lens] : []),
      ]);
      if (
        trustedUnit.unit_kind === "specialist" ||
        lenses.has("security-diff") ||
        lenses.has("L1-L2-systems") ||
        lenses.has("abi-ffi") ||
        (trustedUnit.unit_kind === "file" && TRUST_BOUNDARY_RE.test(trustedUnit.unit_id.slice(5)))
      ) {
        isSecOrConc = true;
      }
    } else if (opts.mode === "pr" && intakeDoc?.tier === "T3") {
      isHighPriority = true;
      if (
        (intakeFile && (intakeFile.risk_score >= 65 || (intakeFile.risk_reasons?.length ?? 0) > 0)) ||
        TRUST_BOUNDARY_RE.test(anchorPath)
      ) {
        isSecOrConc = true;
      }
    }

    return { isHighPriority, isSecOrConc };
  }

  const t1SecReceipts = cleanReceipts.filter((cr) => {
    const st = classifyReceiptStratum(cr);
    return st.isHighPriority && st.isSecOrConc;
  });
  const t1OtherReceipts = cleanReceipts
    .filter((cr) => {
      const st = classifyReceiptStratum(cr);
      return st.isHighPriority && !st.isSecOrConc;
    })
    .sort((a, b) =>
      sha256Hex(`${seed}:${a.receipt_id}`).localeCompare(sha256Hex(`${seed}:${b.receipt_id}`)),
    );
  const sampleCount =
    sampleRate > 0 && t1OtherReceipts.length > 0
      ? Math.min(t1OtherReceipts.length, Math.ceil(t1OtherReceipts.length * sampleRate))
      : 0;
  const selectedForSpotAudit = [...t1SecReceipts, ...t1OtherReceipts.slice(0, sampleCount)];
  const spotAuditRequired = [];
  let spotAuditedValidCount = 0;

  for (const cr of selectedForSpotAudit) {
    if (cr.spot_audit_status === "VALID" && !shallowReceiptIds.has(cr.receipt_id)) {
      spotAuditedValidCount += 1;
    } else {
      spotAuditRequired.push(cr.receipt_id);
      gateErrors.push(
        `clean_receipt ${cr.receipt_id}: selected for mandatory spot-audit (status="${cr.spot_audit_status ?? "MISSING"}")`,
      );
    }
  }

  // 5. Deletion Preservation Audit (Law T4) — reconcile against pinned Git diff!
  let deletionsRescued = 0;
  let invalidDeletionVerdicts = 0;
  for (const del of deletionAudit) {
    if (!VALID_DELETION_VERDICTS.has(del?.verdict)) {
      invalidDeletionVerdicts += 1;
      anchorAndVerdictErrors.push(
        `deletion_preservation_audit[${del?.deleted_item ?? "?"}]: invalid verdict "${del?.verdict}"`,
      );
      continue;
    }
    if (del.verdict === "SAFE_DELETE" && isShallowText(del.preservation_evidence)) {
      gateErrors.push(
        `deletion_preservation_audit[${del.deleted_item ?? del.path ?? "?"}]: SAFE_DELETE requires substantive preservation_evidence`,
      );
    }
    if (del.verdict === "RESCUE_REQUIRED") {
      deletionsRescued += 1;
      gateErrors.push(
        `deletion_preservation_audit: RESCUE_REQUIRED for "${del.deleted_item}" (${del.preservation_evidence ?? "contract not preserved"})`,
      );
    }
  }

  let diffBaseSha = null;
  if (opts.base) {
    const bRes = runGit(repoDir, ["rev-parse", "--verify", `${opts.base}^{commit}`], { allowFail: true });
    if (!bRes.ok) {
      throw { exitCode: 2, message: `Unable to resolve --base ref "${opts.base}"` };
    }
    const mbRes = runGit(repoDir, ["merge-base", bRes.stdout.trim(), liveHeadSha], { allowFail: true });
    diffBaseSha = mbRes.ok ? mbRes.stdout.trim() : bRes.stdout.trim();
  } else {
    diffBaseSha = intakeDoc?.merge_base_sha ?? inventory?.merge_base_sha ?? inventory?.base_sha ?? null;
  }

  const undeclaredDeletions = [];
  const isCleanT0Pr =
    opts.mode === "pr" &&
    intakeDoc?.tier === "T0" &&
    intakeDoc?.fast_exit_eligible === true &&
    (!Array.isArray(intakeDoc?.untrusted_diff_alerts) || intakeDoc.untrusted_diff_alerts.length === 0);

  if (diffBaseSha && diffBaseSha !== liveHeadSha && !isCleanT0Pr) {
    const { deletedFiles, deletedSymbols } = collectPinnedGitDeletions(repoDir, diffBaseSha, liveHeadSha);
    for (const delFile of deletedFiles) {
      if (!isDeletionCovered(delFile, null, deletionAudit)) {
        undeclaredDeletions.push(delFile);
        gateErrors.push(
          `deletion_preservation_audit: undeclared deleted file "${delFile}" missing preservation verdict`,
        );
      }
    }
    for (const delSym of deletedSymbols) {
      if (!isDeletionCovered(delSym.path, delSym.symbol, deletionAudit)) {
        undeclaredDeletions.push(delSym.id);
        gateErrors.push(
          `deletion_preservation_audit: undeclared removed symbol/test "${delSym.id}" missing preservation verdict`,
        );
      }
    }
  }

  // 6. Hard Coverage Ledger Gate & PR-Tier Completeness Gate (exit 6)
  let gateSummary = null;
  let requiredUnitsTotal = 0;
  let requiredUnitsInspected = 0;

  if (ledger && Array.isArray(ledger.units)) {
    // Reconcile pass0-inventory expected mandatory units against coverage-ledger when inventory is present
    if (inventory) {
      const ledgerIdSet = new Set(ledger.units.map((u) => u.unit_id));
      for (const h of Array.isArray(inventory.hotspots) ? inventory.hotspots : []) {
        if (h?.path && !ledgerIdSet.has(`file:${h.path}`)) {
          gateErrors.push(`coverage-ledger missing pass0-inventory hotspot unit "file:${h.path}"`);
        }
      }
      if (inventory.seam_manifest && typeof inventory.seam_manifest === "object") {
        for (const [k, list] of Object.entries(inventory.seam_manifest)) {
          if (!Array.isArray(list)) continue;
          for (const item of list) {
            const expectedId =
              k === "ABI_FFI_native_boundary"
                ? item?.specialist_unit_id ?? "specialist:ABI-FFI-01"
                : item?.seam_id
                  ? `seam:${item.seam_id}`
                  : null;
            if (expectedId && !ledgerIdSet.has(expectedId)) {
              gateErrors.push(`coverage-ledger missing pass0-inventory mandatory unit "${expectedId}"`);
            }
          }
        }
      }
      for (const vj of Array.isArray(inventory.vertical_journeys_suggested)
        ? inventory.vertical_journeys_suggested
        : []) {
        if (vj?.journey_id && !ledgerIdSet.has(`journey:${vj.journey_id}`)) {
          gateErrors.push(`coverage-ledger missing pass0-inventory journey unit "journey:${vj.journey_id}"`);
        }
      }
    }

    let t1Total = 0;
    let t1Inspected = 0;
    let seamsTotal = 0;
    let seamsInspected = 0;
    let journeysTotal = 0;
    let journeysInspected = 0;
    let specialistsTotal = 0;
    let specialistsInspected = 0;
    let deferredCold = 0;
    let outOfScope = 0;
    let unverifiedScope = 0;

    const receiptOwnerById = new Map();
    const existingManifestById = new Map(
      (Array.isArray(ledger.unverified_scope_manifest) ? ledger.unverified_scope_manifest : []).map(
        (m) => [m.unit_id, m],
      ),
    );
    const updatedManifest = [];

    for (const u of ledger.units) {
      if (!VALID_UNIT_STATUSES.has(u.status)) {
        gateErrors.push(`coverage-ledger unit ${u.unit_id}: invalid status "${u.status}"`);
        continue;
      }

      if (u.tier === "T1_HOTSPOT") t1Total += 1;
      if (u.tier === "SEAM_MANDATORY") seamsTotal += 1;
      if (u.tier === "JOURNEY_MANDATORY") journeysTotal += 1;
      if (u.tier === "SPECIALIST_MANDATORY") specialistsTotal += 1;

      if (u.status === "DEFERRED_COLD") {
        deferredCold += 1;
        if (u.tier !== "T3_COLD") {
          gateErrors.push(`coverage-ledger unit ${u.unit_id}: DEFERRED_COLD forbidden on tier ${u.tier}`);
        }
      } else if (u.status === "OUT_OF_SCOPE") {
        outOfScope += 1;
      } else if (u.status === "UNVERIFIED_SCOPE") {
        unverifiedScope += 1;
      }

      const unitFilePath =
        u.unit_kind === "file" && typeof u.unit_id === "string" && u.unit_id.startsWith("file:")
          ? u.unit_id.slice(5)
          : null;

      let unitValidlyInspected = false;
      if (u.status === "INSPECTED_FINDING") {
        const fids = Array.isArray(u.finding_ids) ? u.finding_ids : [];
        if (fids.length === 0 || !fids.every((fid) => findingById.has(fid))) {
          gateErrors.push(
            `coverage-ledger unit ${u.unit_id}: INSPECTED_FINDING requires valid finding_ids present on disk`,
          );
        } else {
          let boundOk = true;
          for (const fid of fids) {
            const f = findingById.get(fid);
            if (f.unit_id && f.unit_id !== u.unit_id && u.unit_kind === "file") {
              boundOk = false;
              gateErrors.push(
                `coverage-ledger unit ${u.unit_id}: finding ${fid} belongs to "${f.unit_id}", not "${u.unit_id}"`,
              );
            } else if (
              unitFilePath &&
              !(Array.isArray(f.anchors) && f.anchors.some((a) => a?.path === unitFilePath))
            ) {
              boundOk = false;
              gateErrors.push(
                `coverage-ledger unit ${u.unit_id}: finding ${fid} has no anchor in "${unitFilePath}"`,
              );
            }
          }
          if (boundOk) unitValidlyInspected = true;
        }
      } else if (u.status === "INSPECTED_CLEAN") {
        const rids = Array.isArray(u.clean_receipt_ids) ? u.clean_receipt_ids : [];
        if (
          rids.length === 0 ||
          !rids.every((rid) => receiptById.has(rid) && !shallowReceiptIds.has(rid))
        ) {
          gateErrors.push(
            `coverage-ledger unit ${u.unit_id}: INSPECTED_CLEAN requires valid non-shallow clean_receipt_ids on disk`,
          );
        } else {
          let boundOk = true;
          for (const rid of rids) {
            const cr = receiptById.get(rid);
            const prevOwner = receiptOwnerById.get(rid);
            if (prevOwner && prevOwner !== u.unit_id) {
              boundOk = false;
              gateErrors.push(
                `coverage-ledger unit ${u.unit_id}: clean_receipt ${rid} already credited to "${prevOwner}" (1-to-1 unit binding violation)`,
              );
              continue;
            }
            receiptOwnerById.set(rid, u.unit_id);

            if (!cr.unit_id || cr.unit_id !== u.unit_id) {
              boundOk = false;
              gateErrors.push(
                `coverage-ledger unit ${u.unit_id}: clean_receipt ${rid} declares unit_id "${cr.unit_id ?? "MISSING"}" !== "${u.unit_id}"`,
              );
              continue;
            }
            if (unitFilePath && cr.guard_anchor?.path !== unitFilePath) {
              boundOk = false;
              gateErrors.push(
                `coverage-ledger unit ${u.unit_id}: clean_receipt ${rid} guard_anchor.path "${cr.guard_anchor?.path ?? "MISSING"}" !== "${unitFilePath}"`,
              );
              continue;
            }
            if (
              u.unit_kind === "specialist" &&
              Array.isArray(u.files) &&
              u.files.length > 0 &&
              !u.files.includes(cr.guard_anchor?.path)
            ) {
              boundOk = false;
              gateErrors.push(
                `coverage-ledger unit ${u.unit_id}: clean_receipt ${rid} guard_anchor.path "${cr.guard_anchor?.path ?? "MISSING"}" is not in specialist scope`,
              );
            }
          }
          if (boundOk) unitValidlyInspected = true;
        }
      }

      if (unitValidlyInspected) {
        if (u.tier === "T1_HOTSPOT") t1Inspected += 1;
        if (u.tier === "SEAM_MANDATORY") seamsInspected += 1;
        if (u.tier === "JOURNEY_MANDATORY") journeysInspected += 1;
        if (u.tier === "SPECIALIST_MANDATORY") specialistsInspected += 1;
      } else {
        if (MANDATORY_TIERS.has(u.tier)) {
          gateErrors.push(
            `coverage-ledger unit ${u.unit_id} (${u.tier}): uninspected status "${u.status}" blocks DONE`,
          );
        }
        updatedManifest.push({
          unit_id: u.unit_id,
          status: u.status,
          reason:
            u.reason ??
            existingManifestById.get(u.unit_id)?.reason ??
            `Not inspected (${u.status})`,
        });
      }
    }

    requiredUnitsTotal = t1Total + seamsTotal + journeysTotal + specialistsTotal;
    requiredUnitsInspected = t1Inspected + seamsInspected + journeysInspected + specialistsInspected;

    const ledgerPassed =
      anchorAndVerdictErrors.length === 0 &&
      gateErrors.length === 0 &&
      t1Inspected === t1Total &&
      seamsInspected === seamsTotal &&
      journeysInspected === journeysTotal &&
      specialistsInspected === specialistsTotal;

    gateSummary = {
      t1_total: t1Total,
      t1_inspected: t1Inspected,
      seams_total: seamsTotal,
      seams_inspected: seamsInspected,
      journeys_total: journeysTotal,
      journeys_inspected: journeysInspected,
      specialists_total: specialistsTotal,
      specialists_inspected: specialistsInspected,
      deferred_cold: deferredCold,
      out_of_scope: outOfScope,
      unverified_scope: unverifiedScope,
      gate_status: ledgerPassed ? "PASS" : "BLOCKED",
    };

    ledger.unverified_scope_manifest = updatedManifest;
    ledger.gate_summary = gateSummary;
    writeAtomic(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
  }

  // PR-mode completeness gate (ER01): NEVER return PASS for T3 or uninspected changed files!
  if (opts.mode === "pr" && intakeDoc) {
    const prFiles = intakeDoc.files;
    let requiredPrFiles = [];
    if (isCleanT0Pr) {
      requiredPrFiles = [];
    } else if (intakeDoc.tier === "T0") {
      requiredPrFiles = prFiles.filter((f) => f.status !== "D" && f.fenced_code_changed);
    } else if (intakeDoc.tier === "T3") {
      requiredPrFiles = prFiles.filter(
        (f) =>
          f.status !== "D" &&
          (f.risk_score >= 40 || (f.risk_reasons?.length ?? 0) > 0 || prFiles.length <= 20),
      );
    } else {
      requiredPrFiles = prFiles.filter((f) => f.status !== "D" && (!f.is_docs_only || f.fenced_code_changed));
    }

    if (
      intakeDoc.tier === "T3" &&
      prFiles.length > 0 &&
      findings.length === 0 &&
      cleanReceipts.length === 0 &&
      deletionAudit.length === 0
    ) {
      gateErrors.push(
        "PR mode T3: zero-coverage PASS is forbidden (no findings, clean_receipts, or deletion preservation verdicts recorded)",
      );
    }

    const usedPrReceiptIds = new Set();
    let prInspected = 0;
    for (const rf of requiredPrFiles) {
      const targetUnitId = `file:${rf.path}`;
      const hasBoundFinding = findings.some(
        (f) =>
          Array.isArray(f.anchors) &&
          f.anchors.some((a) => a?.path === rf.path) &&
          (!f.unit_id || f.unit_id === targetUnitId || !f.unit_id.startsWith("file:")),
      );
      const matchingReceipt = cleanReceipts.find(
        (cr) =>
          !shallowReceiptIds.has(cr.receipt_id) &&
          !usedPrReceiptIds.has(cr.receipt_id) &&
          cr.guard_anchor?.path === rf.path &&
          (!cr.unit_id || cr.unit_id === targetUnitId),
      );
      if (hasBoundFinding) {
        prInspected += 1;
      } else if (matchingReceipt) {
        usedPrReceiptIds.add(matchingReceipt.receipt_id);
        prInspected += 1;
      } else {
        gateErrors.push(
          `PR mode (${intakeDoc.tier}): required changed file "${rf.path}" lacks a grounded finding or bound clean_receipt`,
        );
      }
    }

    if (!gateSummary) {
      requiredUnitsTotal = requiredPrFiles.length;
      requiredUnitsInspected = prInspected;
      const prPassed =
        anchorAndVerdictErrors.length === 0 &&
        gateErrors.length === 0 &&
        prInspected === requiredPrFiles.length;
      gateSummary = {
        pr_tier: intakeDoc.tier,
        required_files_total: requiredPrFiles.length,
        required_files_inspected: prInspected,
        gate_status: prPassed ? "PASS" : "BLOCKED",
      };
    }
  }

  // 7. Write deterministic_counters into refutation-report.json & emit machine-consumable handoff receipt
  const deterministicCounters = {
    computed_by: "pass3-verify-gate.mjs",
    candidates_total: findings.length,
    anchors_rejected_stale_or_invalid: anchorsRejected,
    confirmed_evidence: confirmedCount,
    confirmed_by_severity: confirmedBySev,
    refuted_evidence: refutedCount,
    unverified_runtime: unverifiedRuntimeCount,
    siblings_confirmed: siblingsConfirmed,
    deletions_rescued: deletionsRescued,
    undeclared_deletions: undeclaredDeletions.length,
    clean_receipts_spot_audited: spotAuditedValidCount,
    clean_receipts_rejected_shallow: shallowReceiptIds.size,
  };

  let exitCode = 0;
  let status = "PASS";
  if (anchorAndVerdictErrors.length > 0) {
    exitCode = 5;
    status = "INVALID_ANCHOR_OR_VERDICT";
  } else if (gateErrors.length > 0) {
    exitCode = 6;
    status = "BLOCKED_LEDGER_OR_RECEIPT";
  }

  if (refuteDoc) {
    refuteDoc.deterministic_counters = deterministicCounters;
    writeAtomic(refutePath, `${JSON.stringify(refuteDoc, null, 2)}\n`);
  } else if (exitCode === 0 && findings.length === 0) {
    // Run 1 #16: persist minimal refutation-report.json on clean zero-candidate PASS
    const minimalRefute = {
      schema_version: "1.0",
      artifact_type: "refutation-report",
      run_id: findingsDoc.run_id ?? `clean-${liveHeadSha.slice(0, 8)}`,
      head_sha: liveHeadSha,
      head_tree_oid: liveTreeOid,
      refuter_context_isolated: true,
      verdicts: [],
      dismissal_audit_trail: [],
      deletion_preservation_audit: [],
      deterministic_counters: deterministicCounters,
    };
    writeAtomic(refutePath, `${JSON.stringify(minimalRefute, null, 2)}\n`);
  }

  const blockingFindingsCount = confirmedBySev.P0 + confirmedBySev.P1;
  const preservationPassed =
    invalidDeletionVerdicts === 0 &&
    deletionsRescued === 0 &&
    undeclaredDeletions.length === 0 &&
    !gateErrors.some((e) => e.startsWith("deletion_preservation_audit:"));
  const nonFuncGates = evaluateNonFunctionalGates(inventory, findingsDoc, refuteDoc);

  const output = {
    schema_version: "1.0",
    artifact_type: "pass3-gate-receipt",
    status,
    exit_code: exitCode,
    mode: opts.mode,
    head_sha: liveHeadSha,
    head_tree_oid: liveTreeOid,
    reviewed_sha: liveHeadSha,
    preservation_passed: preservationPassed,
    blocking_findings_count: blockingFindingsCount,
    unverified_runtime_probes: unverifiedRuntimeProbes,
    non_functional_gates_status: nonFuncGates.status,
    non_functional_gates_passed: nonFuncGates.passed,
    summary: {
      blocking_findings: blockingFindingsCount,
      confirmed_total: confirmedCount,
      refuted_total: refutedCount,
      unverified_runtime_total: unverifiedRuntimeCount,
      deletions_rescued: deletionsRescued,
      undeclared_deletions: undeclaredDeletions.length,
      required_units_total: requiredUnitsTotal,
      required_units_inspected: requiredUnitsInspected,
    },
    deterministic_counters: deterministicCounters,
    gate_summary: gateSummary,
    spot_audit_required: spotAuditRequired,
    undeclared_deletions: undeclaredDeletions,
    anchor_and_verdict_errors: anchorAndVerdictErrors,
    gate_errors: gateErrors,
  };

  writeAtomic(join(runDir, "pass3-gate-receipt.json"), `${JSON.stringify(output, null, 2)}\n`);

  if (opts.format === "json") {
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  } else {
    process.stdout.write(
      `status=${status} confirmed=${confirmedCount} blocking=${blockingFindingsCount} refuted=${refutedCount} unverified_runtime=${unverifiedRuntimeCount} preservation_passed=${preservationPassed} anchor_errors=${anchorAndVerdictErrors.length} gate_errors=${gateErrors.length}\n`,
    );
  }

  if (exitCode !== 0) {
    for (const err of [...anchorAndVerdictErrors, ...gateErrors]) {
      process.stderr.write(`ERROR: ${err}\n`);
    }
  }

  process.exit(exitCode);
}

try {
  main();
} catch (err) {
  if (err && typeof err === "object" && typeof err.exitCode === "number") {
    process.stderr.write(`ERROR: ${err.message}\n`);
    process.exit(err.exitCode);
  }
  process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
