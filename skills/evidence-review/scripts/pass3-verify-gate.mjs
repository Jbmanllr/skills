#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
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
  --base <ref>                   Base git ref for deletion reconciliation (required in untangle
                                 mode unless merge_base_sha is pinned in run-dir artifacts)
  --expected-delete-sha <sha>    Optional expected candidate commit SHA (untangle handoff)
  --merge-shards                 Merge <run-dir>/shards/*.json into findings-and-receipts.json
  --merge-only                   Merge shards deterministically before Pass 3 refutation and exit
  --namespace-shard-ids          Prefix local shard IDs with <worker_id>: when merging
  --sample-rate <float>          Spot-audit sample rate for non-sec T1 receipts (default: 0.20)
  --seed <string>                Deterministic spot-audit seed (default: HEAD SHA)
  --require-clean-tree           Treat dirty working tree as stale-review (exit 3)
  --format <json|text>           Output format on stdout (default: json)
  -h, --help                     Show this help message and exit 0

Exit codes:
  0  PASS (review protocol closure; check blocking_findings_count for merge authority)
  1  Runtime or git error
  2  Invalid CLI arguments, missing --base in untangle mode, or malformed/missing JSON schema
  3  stale-review (HEAD, HEAD^{tree}, or --expected-delete-sha TOCTOU mismatch)
  5  Invalid/hallucinated anchor, shard ID collision, or 3-verdict / sibling-sweep failure
  6  Incomplete coverage/PR-tier receipts, cross-unit reuse, tier tampering, shallow/unaudited
     clean receipt, or undeclared / RESCUE_REQUIRED / absent-QUARANTINE_TIER2 deletion
`;

const GIT_ENV_EXACT_LEAKS = new Set([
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
]);
const SAFE_GIT_DIFF_PREFIX_ARGS = [
  "-c",
  "core.quotepath=false",
  "-c",
  "diff.external=",
  "-c",
  "diff.noprefix=false",
  "-c",
  "diff.mnemonicPrefix=false",
  "-c",
  "core.fsmonitor=false",
];

const VALID_VERDICTS = new Set(["CONFIRMED_EVIDENCE", "REFUTED_EVIDENCE", "UNVERIFIED_RUNTIME"]);
const VALID_PREMISE_STATUSES = new Set(["CONFIRMED", "REFUTED_STALE_DOC", "REFUTED_FALSE_PREMISE"]);
const VALID_SPOT_AUDIT_STATUSES = new Set(["VALID", "SHALLOW_REJECTED", "INVALID"]);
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
const UNIT_STATUS_RANK = new Map([
  ["UNASSIGNED", 0],
  ["DEFERRED_COLD", 1],
  ["UNVERIFIED_SCOPE", 1],
  ["ASSIGNED", 2],
  ["INSPECTED_CLEAN", 4],
  ["INSPECTED_FINDING", 5],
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
const NON_CODE_DOC_EXTS = new Set([
  ".md",
  ".mdx",
  ".markdown",
  ".rst",
  ".adoc",
  ".asciidoc",
  ".org",
  ".txt",
  ".json",
  ".yml",
  ".yaml",
  ".toml",
  ".lock",
  ".csv",
]);
const KNOWN_CODE_EXTS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".py",
  ".go",
  ".rs",
  ".c",
  ".cc",
  ".cpp",
  ".cxx",
  ".h",
  ".hh",
  ".hpp",
  ".hxx",
  ".java",
  ".kt",
  ".kts",
  ".cs",
  ".rb",
  ".php",
  ".swift",
  ".scala",
]);
const CPP_EXTS = new Set([".c", ".cc", ".cpp", ".cxx", ".h", ".hh", ".hpp", ".hxx"]);
const JS_TS_EXTS = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx"]);
const SUPPORTED_SYMBOL_EXTS = new Set([...JS_TS_EXTS, ...CPP_EXTS, ".py", ".go", ".rs"]);
const CPP_NON_FUNC_KEYWORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "sizeof",
  "alignof",
  "decltype",
  "static_assert",
  "do",
  "case",
  "delete",
  "new",
  "throw",
  "co_await",
  "co_return",
  "co_yield",
  "__attribute__",
  "__declspec",
]);
const TEST_RUNNER_TOOL_RE =
  /\b(?:test|pytest|vitest|jest|mocha|rspec|phpunit|junit|nextest|ctest|playwright|cypress|unittest|gotestsum|ava|tap)\b/i;
const NON_TEST_V0_KINDS = new Set([
  "lint",
  "typecheck",
  "static",
  "build",
  "format",
  "security",
  "audit",
  "sast",
  "schema",
]);

function cleanEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      GIT_ENV_EXACT_LEAKS.has(key) ||
      key.startsWith("GIT_CONFIG_KEY_") ||
      key.startsWith("GIT_CONFIG_VALUE_")
    ) {
      delete env[key];
    }
  }
  return env;
}

function runGit(repoDir, args, { allowFail = false } = {}) {
  const fullArgs = ["-c", "core.fsmonitor=false", ...args];
  try {
    return {
      ok: true,
      stdout: execFileSync("git", fullArgs, {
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

const GIT_OID_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

function isSafeGitRefInput(ref) {
  return typeof ref === "string" && ref.length > 0 && !ref.startsWith("-") && !/[\s\0]/.test(ref);
}

function isGitOid(value) {
  return typeof value === "string" && GIT_OID_RE.test(value);
}

function resolveCommitOid(repoDir, ref) {
  if (!isSafeGitRefInput(ref)) return null;
  const res = runGit(
    repoDir,
    ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`],
    { allowFail: true },
  );
  if (!res.ok) return null;
  const oid = res.stdout.trim();
  return isGitOid(oid) ? oid : null;
}

function resolveTreeOid(repoDir, commitOid) {
  if (!isGitOid(commitOid)) return null;
  const res = runGit(
    repoDir,
    ["rev-parse", "--verify", "--quiet", "--end-of-options", `${commitOid}^{tree}`],
    { allowFail: true },
  );
  if (!res.ok) return null;
  const oid = res.stdout.trim();
  return isGitOid(oid) ? oid : null;
}

function resolveMergeBaseOid(repoDir, revA, revB) {
  if (!isGitOid(revA) || !isGitOid(revB)) return null;
  const res = runGit(repoDir, ["merge-base", "--end-of-options", revA, revB], { allowFail: true });
  if (!res.ok) return null;
  const oid = res.stdout.trim();
  return isGitOid(oid) ? oid : null;
}

function flushStream(stream, text) {
  return new Promise((resolveWrite) => {
    if (!text) {
      resolveWrite();
      return;
    }
    let settled = false;
    let writeDone = false;
    let needsDrain = false;
    const done = (hadError = false) => {
      if (settled) return;
      settled = true;
      stream.removeListener("drain", onDrain);
      if (!hadError) {
        stream.removeListener("error", onError);
      }
      resolveWrite();
    };
    const onError = () => {
      done(true);
    };
    const onDrain = () => {
      if (writeDone) done(false);
    };
    stream.once("error", onError);
    const ok = stream.write(text, "utf8", (err) => {
      writeDone = true;
      if (err) {
        done(true);
        return;
      }
      if (!needsDrain || !stream.writableNeedDrain) {
        done(false);
      }
    });
    if (settled) return;
    if (!ok) {
      needsDrain = true;
      if (writeDone && !stream.writableNeedDrain) {
        done(false);
      } else {
        stream.once("drain", onDrain);
      }
    }
  });
}

function flushAndExit({ stdout = "", stderr = "" }, code) {
  const exitCode = Number.isInteger(code) ? code : 1;
  process.exitCode = exitCode;
  return Promise.all([
    flushStream(process.stdout, stdout),
    flushStream(process.stderr, stderr),
  ]);
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

function toPosix(relPath) {
  return sep === "\\" ? relPath.replaceAll("\\", "/") : relPath;
}

function isSameOrContains(parentPath, childPath) {
  const rel = relative(parentPath, childPath);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function canonicalRealpath(targetPath) {
  let resolved =
    typeof realpathSync.native === "function" ? realpathSync.native(targetPath) : realpathSync(targetPath);
  if (process.platform === "win32") {
    resolved = resolved.replace(/^\\\\\?\\/, "");
    if (/^[A-Z]:/.test(resolved)) {
      resolved = resolved[0].toLowerCase() + resolved.slice(1);
    }
  }
  return resolved;
}

function assertConfinedRunDir(repoDir, runDir) {
  const repoReal = canonicalRealpath(repoDir);
  const runReal = canonicalRealpath(runDir);
  if (!isSameOrContains(repoReal, runReal)) return;

  const relRun = toPosix(relative(repoReal, runReal));
  if (relRun === "") {
    throw { exitCode: 2, message: "--run-dir must not be the repository root itself" };
  }
  const ignRes = runGit(repoDir, ["check-ignore", "-q", "--no-index", "--", relRun], { allowFail: true });
  if (!ignRes.ok) {
    throw {
      exitCode: 2,
      message: `--run-dir inside repository must be gitignored (got "${relRun}")`,
    };
  }
  for (const name of [
    "pass3-gate-receipt.json",
    "findings-and-receipts.json",
    "refutation-report.json",
    "coverage-ledger.json",
  ]) {
    const relTarget = posix.join(relRun, name);
    const trackedRes = runGit(repoDir, ["ls-files", "--error-unmatch", "--", relTarget], {
      allowFail: true,
    });
    if (trackedRes.ok) {
      throw {
        exitCode: 2,
        message: `Refusing to write to git-tracked artifact path "${relTarget}" inside --run-dir`,
      };
    }
  }
}

function invalidateStaleReceipt(runDir) {
  const receiptPath = join(runDir, "pass3-gate-receipt.json");
  if (!existsSync(receiptPath)) return;
  try {
    rmSync(receiptPath, { force: true });
  } catch (err) {
    if (err && err.code === "ENOENT") return;
    throw {
      exitCode: 1,
      message: `Unable to invalidate stale receipt at ${receiptPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function computeMarkdownFenceLineSet(text) {
  const fencedLines = new Set();
  if (!text) return fencedLines;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let openChar = null;
  let openLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const raw = lines[i];
    const openMatch = /^[ ]{0,3}(`{3,}|~{3,})/.exec(raw);
    if (openChar === null) {
      if (openMatch) {
        const marker = openMatch[1];
        const ch = marker[0];
        const rest = raw.slice(openMatch[0].length);
        if (ch === "`" && rest.includes("`")) continue;
        openChar = ch;
        openLen = marker.length;
        fencedLines.add(lineNo);
      }
    } else {
      fencedLines.add(lineNo);
      const closeRe = new RegExp(`^[ ]{0,3}${openChar}{${openLen},}[ \\t]*$`);
      if (closeRe.test(raw)) {
        openChar = null;
        openLen = 0;
      }
    }
  }
  return fencedLines;
}

function stripInlineCodeSpansContainingReleaseStatus(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "`") {
      let tickLen = 1;
      while (i + tickLen < text.length && text[i + tickLen] === "`") tickLen += 1;
      const delim = "`".repeat(tickLen);
      let closeIdx = text.indexOf(delim, i + tickLen);
      while (
        closeIdx !== -1 &&
        ((closeIdx > 0 && text[closeIdx - 1] === "`") || text[closeIdx + tickLen] === "`")
      ) {
        closeIdx = text.indexOf(delim, closeIdx + 1);
      }
      if (closeIdx !== -1 && !text.slice(i + tickLen, closeIdx).includes("\n\n")) {
        const inner = text.slice(i + tickLen, closeIdx);
        const span = text.slice(i, closeIdx + tickLen);
        if (/release\s+status\s*[:—-]/i.test(inner)) {
          out += span.replace(/[^\n]/g, " ");
        } else {
          out += span;
        }
        i = closeIdx + tickLen;
        continue;
      }
      out += delim;
      i += tickLen;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

function detectReleaseStatus(repoDir, refForPolicy) {
  if (!isGitOid(refForPolicy)) {
    return { status: "released", found: false, declared: false, contradictory: false };
  }
  const res = runGit(repoDir, ["show", `${refForPolicy}:AGENTS.md`], { allowFail: true });
  if (!res.ok) {
    return { status: "released", found: false, declared: false, contradictory: false };
  }
  const normalized = res.stdout.replace(/\r\n/g, "\n");
  const fencedLines = computeMarkdownFenceLineSet(normalized);
  const text = normalized
    .split("\n")
    .map((line, idx) => (fencedLines.has(idx + 1) ? "" : line))
    .join("\n");

  const declaredValues = new Set();
  const headingRe = /^#{1,6}\s+release\s+status\b[^\n]*$/gim;
  let hm = headingRe.exec(text);
  while (hm !== null) {
    const after = text.slice(hm.index + hm[0].length);
    const lines = after.split("\n");
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      if (/^#{1,6}\s/.test(trimmed)) break;
      const strippedTrimmed = stripInlineCodeSpansContainingReleaseStatus(trimmed);
      const valMatch =
        /^(?:[-*+]\s*)?[*_`]*\b(pre-release|released)\b[*_`]*\s*(?:[—:.-]|$)/i.exec(trimmed) ??
        /release\s+status\s*[:—-]\s*[*_`]*\b(pre-release|released)\b[*_`]*(?![a-z0-9-])/i.exec(strippedTrimmed);
      if (valMatch) {
        declaredValues.add(valMatch[1].toLowerCase());
      }
      break;
    }
    hm = headingRe.exec(text);
  }
  const inlineScanText = stripInlineCodeSpansContainingReleaseStatus(text);
  for (const m of inlineScanText.matchAll(
    /release\s+status\s*[:—-]\s*[*_`]*\b(pre-release|released)\b[*_`]*(?![a-z0-9-])/gi,
  )) {
    declaredValues.add(m[1].toLowerCase());
  }
  if (declaredValues.size > 1) {
    return { status: null, found: true, declared: true, contradictory: true };
  }
  if (declaredValues.size === 1) {
    const [only] = declaredValues;
    return { status: only, found: true, declared: true, contradictory: false };
  }
  return { status: "released", found: true, declared: false, contradictory: false };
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
  const fileInfoCache = new Map();

  function getBlobInfo(relPath) {
    if (fileInfoCache.has(relPath)) return fileInfoCache.get(relPath);
    if (!isSafeRepoRelPath(relPath)) {
      const info = { ok: false, reason: "unsafe_path", lines: null, text: null };
      fileInfoCache.set(relPath, info);
      return info;
    }

    // H-04: Verify Git tree entry mode & type (reject directories, symlinks 120000, submodules 160000)
    const lsRes = runGit(
      repoDir,
      ["-c", "core.quotepath=false", "ls-tree", "-z", headSha, "--", relPath],
      { allowFail: true },
    );
    if (!lsRes.ok || !lsRes.stdout) {
      const info = { ok: false, reason: "not_found", lines: null, text: null };
      fileInfoCache.set(relPath, info);
      return info;
    }
    const entries = lsRes.stdout.split("\0").filter(Boolean);
    let matchedEntry = null;
    for (const rawEntry of entries) {
      const tabIdx = rawEntry.indexOf("\t");
      if (tabIdx === -1) continue;
      const meta = rawEntry.slice(0, tabIdx).trim().split(/\s+/);
      const entryPath = rawEntry.slice(tabIdx + 1);
      if (entryPath === relPath && meta.length >= 3) {
        matchedEntry = { mode: meta[0], type: meta[1], oid: meta[2] };
        break;
      }
    }
    if (!matchedEntry) {
      const info = { ok: false, reason: "not_found", lines: null, text: null };
      fileInfoCache.set(relPath, info);
      return info;
    }
    if (
      matchedEntry.type !== "blob" ||
      (matchedEntry.mode !== "100644" && matchedEntry.mode !== "100755")
    ) {
      const info = {
        ok: false,
        reason: `non_regular_blob:${matchedEntry.mode}:${matchedEntry.type}`,
        lines: null,
        text: null,
      };
      fileInfoCache.set(relPath, info);
      return info;
    }

    const res = runGit(repoDir, ["show", `${headSha}:${relPath}`], { allowFail: true });
    if (!res.ok) {
      const info = { ok: false, reason: "read_error", lines: null, text: null };
      fileInfoCache.set(relPath, info);
      return info;
    }
    const normalized = res.stdout.replace(/\r\n/g, "\n");
    // Trim a single trailing newline so EOF never invents a phantom empty line,
    // while keeping newline-only files ("\n") anchorable at line 1 (`[""]`).
    const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
    const lines = normalized.length === 0 ? [] : trimmed.split("\n");
    const info = { ok: true, reason: null, lines, text: normalized, oid: matchedEntry.oid, mode: matchedEntry.mode };
    fileInfoCache.set(relPath, info);
    return info;
  }

  function verifyAnchor(anchor, contextLabel) {
    if (!anchor || typeof anchor !== "object") {
      return `${contextLabel}: missing anchor object`;
    }
    const { path: relPath, start_line: startLine, end_line: endLine, verbatim_lines: verbatimLines } = anchor;
    if (typeof relPath !== "string" || relPath.trim() === "") {
      return `${contextLabel}: anchor.path must be a non-empty string`;
    }

    const blob = getBlobInfo(relPath);
    if (!blob.ok) {
      if (blob.reason?.startsWith("non_regular_blob:")) {
        return `${contextLabel}: "${relPath}" is not a regular git blob (${blob.reason}) at pinned HEAD ${headSha.slice(0, 12)}`;
      }
      return `${contextLabel}: file "${relPath}" not found at pinned HEAD ${headSha.slice(0, 12)}`;
    }

    const isEmptyBlobAnchor =
      startLine === 0 &&
      endLine === 0 &&
      Array.isArray(verbatimLines) &&
      verbatimLines.length === 0 &&
      anchor.empty_blob !== false;
    if (isEmptyBlobAnchor) {
      if (blob.text.length !== 0) {
        return `${contextLabel}: empty-blob anchor (0-0) rejected for non-empty file "${relPath}" (${blob.lines.length} lines)`;
      }
      if (anchor.blob_oid !== undefined && anchor.blob_oid !== null && anchor.blob_oid !== blob.oid) {
        return `${contextLabel}: empty-blob anchor blob_oid "${anchor.blob_oid}" !== "${blob.oid}" for "${relPath}"`;
      }
      return null;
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

    const fileLines = blob.lines;
    if (endLine > fileLines.length) {
      return `${contextLabel}: line range ${startLine}-${endLine} exceeds ${relPath} length (${fileLines.length} lines)`;
    }

    const expectedLines = [];
    for (const rawExpected of verbatimLines) {
      if (typeof rawExpected !== "string") {
        return `${contextLabel}: non-string entry in verbatim_lines for ${relPath}:${startLine}-${endLine}`;
      }
      expectedLines.push(rawExpected.replace(/\r$/, ""));
    }
    const blobHasNonWhitespace = blob.text.trim().length > 0;
    if (blobHasNonWhitespace && !expectedLines.some((l) => l.trim().length > 0)) {
      return `${contextLabel}: verbatim_lines must include at least one non-empty line for ${relPath}:${startLine}-${endLine}`;
    }

    // Strict exact span match (end_line - start_line + 1 === verbatim_lines.length) with indentation preservation
    const slice = fileLines.slice(startLine - 1, endLine).map((l) => l.replace(/\r$/, ""));
    if (slice.length !== expectedLines.length) {
      return `${contextLabel}: verbatim_lines length (${expectedLines.length}) must exactly match range ${startLine}-${endLine} (${slice.length} lines) in ${relPath}`;
    }

    for (let j = 0; j < expectedLines.length; j += 1) {
      if (slice[j] !== expectedLines[j]) {
        return `${contextLabel}: contiguous indentation-preserving verbatim mismatch at ${relPath}:${startLine}-${endLine} (line ${startLine + j}: expected "${expectedLines[j].slice(0, 80)}")`;
      }
    }

    return null;
  }

  return { verifyAnchor, getBlobInfo };
}

function prefixIdIfNeeded(prefix, id) {
  if (typeof id !== "string" || id.length === 0) return id;
  return id.startsWith(`${prefix}:`) ? id : `${prefix}:${id}`;
}

function applyLedgerUpdatesMonotonic(ledger, ledgerUpdates, gateErrors) {
  if (!ledger || !Array.isArray(ledger.units) || ledgerUpdates.length === 0) return;
  const unitById = new Map(ledger.units.map((u) => [u.unit_id, u]));
  for (const upd of ledgerUpdates) {
    const target = unitById.get(upd.unit_id);
    if (!target) {
      gateErrors.push(`shard ledger_updates references unknown unit_id "${upd.unit_id}"`);
      continue;
    }
    if (Array.isArray(upd.finding_ids)) {
      const mergedFids = new Set([
        ...(Array.isArray(target.finding_ids) ? target.finding_ids : []),
        ...upd.finding_ids,
      ]);
      target.finding_ids = Array.from(mergedFids);
    }
    if (Array.isArray(upd.clean_receipt_ids)) {
      const mergedRids = new Set([
        ...(Array.isArray(target.clean_receipt_ids) ? target.clean_receipt_ids : []),
        ...upd.clean_receipt_ids,
      ]);
      target.clean_receipt_ids = Array.from(mergedRids);
    }
    if (upd.status && target.status !== "OUT_OF_SCOPE") {
      const currentRank = UNIT_STATUS_RANK.get(target.status) ?? -1;
      const incomingRank = UNIT_STATUS_RANK.get(upd.status) ?? -1;
      if (incomingRank > currentRank) {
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
  const v0RunMap = new Map();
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
    if (shard.ledger_updates !== undefined && !Array.isArray(shard.ledger_updates)) {
      throw { exitCode: 2, message: `shards/${name}: ledger_updates must be an array` };
    }
    if (shard.v0_tool_runs !== undefined && !Array.isArray(shard.v0_tool_runs)) {
      throw { exitCode: 2, message: `shards/${name}: v0_tool_runs must be an array` };
    }

    const rawPremises = Array.isArray(shard.premise_checks) ? shard.premise_checks : [];
    for (let idx = 0; idx < rawPremises.length; idx += 1) {
      const rawPc = rawPremises[idx];
      if (!rawPc || typeof rawPc !== "object" || typeof rawPc.premise_id !== "string" || !rawPc.premise_id.trim()) {
        throw { exitCode: 2, message: `shards/${name}: premise_checks[${idx}] missing required premise_id` };
      }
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

    const shardFindingIdMap = new Map();
    const rawFindings = Array.isArray(shard.findings) ? shard.findings : [];
    for (let idx = 0; idx < rawFindings.length; idx += 1) {
      const rawF = rawFindings[idx];
      if (!rawF || typeof rawF !== "object" || typeof rawF.finding_id !== "string" || !rawF.finding_id.trim()) {
        throw { exitCode: 2, message: `shards/${name}: findings[${idx}] missing required finding_id` };
      }
      const fPrefix =
        typeof rawF.worker_id === "string" && rawF.worker_id.trim() !== ""
          ? rawF.worker_id.trim()
          : workerPrefix;
      const namespacedFid = namespaceShardIds ? prefixIdIfNeeded(fPrefix, rawF.finding_id) : rawF.finding_id;
      shardFindingIdMap.set(rawF.finding_id, namespacedFid);
      const f = namespaceShardIds ? { ...rawF, finding_id: namespacedFid } : rawF;
      const existing = findingMap.get(f.finding_id);
      if (!existing) {
        findingMap.set(f.finding_id, { item: f, shardName: name });
      } else if (canonicalJson(existing.item) !== canonicalJson(f)) {
        collisionErrors.push(
          `shard_merge_collision: finding_id "${f.finding_id}" collided between shards/${existing.shardName} and shards/${name} with distinct content (namespace worker IDs or pass --namespace-shard-ids)`,
        );
      }
    }

    const shardReceiptIdMap = new Map();
    const rawReceipts = Array.isArray(shard.clean_receipts) ? shard.clean_receipts : [];
    for (let idx = 0; idx < rawReceipts.length; idx += 1) {
      const rawCr = rawReceipts[idx];
      if (!rawCr || typeof rawCr !== "object" || typeof rawCr.receipt_id !== "string" || !rawCr.receipt_id.trim()) {
        throw { exitCode: 2, message: `shards/${name}: clean_receipts[${idx}] missing required receipt_id` };
      }
      if (rawCr.spot_audit_status !== undefined && rawCr.spot_audit_status !== null) {
        collisionErrors.push(
          `shards/${name}: clean_receipt "${rawCr.receipt_id}" must not pre-populate spot_audit_status (${JSON.stringify(rawCr.spot_audit_status)}); independent spot-audit verdicts belong exclusively in refutation-report.json#clean_receipt_spot_audits[]`,
        );
      }
      const namespacedRid = namespaceShardIds ? prefixIdIfNeeded(workerPrefix, rawCr.receipt_id) : rawCr.receipt_id;
      shardReceiptIdMap.set(rawCr.receipt_id, namespacedRid);
      const cr = namespaceShardIds ? { ...rawCr, receipt_id: namespacedRid } : rawCr;
      const existing = receiptMap.get(cr.receipt_id);
      if (!existing) {
        receiptMap.set(cr.receipt_id, { item: cr, shardName: name });
      } else if (canonicalJson(existing.item) !== canonicalJson(cr)) {
        collisionErrors.push(
          `shard_merge_collision: receipt_id "${cr.receipt_id}" collided between shards/${existing.shardName} and shards/${name} with distinct content`,
        );
      }
    }

    const rawUpdates = Array.isArray(shard.ledger_updates) ? shard.ledger_updates : [];
    for (let idx = 0; idx < rawUpdates.length; idx += 1) {
      const rawUpd = rawUpdates[idx];
      if (!rawUpd || typeof rawUpd !== "object" || typeof rawUpd.unit_id !== "string" || !rawUpd.unit_id.trim()) {
        throw { exitCode: 2, message: `shards/${name}: ledger_updates[${idx}] missing required unit_id` };
      }
      if (rawUpd.status !== undefined && !VALID_UNIT_STATUSES.has(rawUpd.status)) {
        throw {
          exitCode: 2,
          message: `shards/${name}: ledger_updates[${idx}] has invalid status "${rawUpd.status}"`,
        };
      }
      const upd = namespaceShardIds
        ? {
            ...rawUpd,
            finding_ids: Array.isArray(rawUpd.finding_ids)
              ? rawUpd.finding_ids.map((id) => shardFindingIdMap.get(id) ?? prefixIdIfNeeded(workerPrefix, id))
              : rawUpd.finding_ids,
            clean_receipt_ids: Array.isArray(rawUpd.clean_receipt_ids)
              ? rawUpd.clean_receipt_ids.map((id) => shardReceiptIdMap.get(id) ?? prefixIdIfNeeded(workerPrefix, id))
              : rawUpd.clean_receipt_ids,
          }
        : rawUpd;
      ledgerUpdates.push(upd);
    }

    for (const v0Run of Array.isArray(shard.v0_tool_runs) ? shard.v0_tool_runs : []) {
      const key = canonicalJson(v0Run);
      if (!v0RunMap.has(key)) {
        v0RunMap.set(key, v0Run);
      }
    }
  }

  if (staleErrors.length > 0) {
    return { staleErrors, collisionErrors: [], merged: null, ledgerUpdates: [] };
  }

  // H-05: Never write partial/truncated merged findings-and-receipts.json when collisions occurred!
  if (collisionErrors.length > 0) {
    return { staleErrors: [], collisionErrors, merged: null, ledgerUpdates: [] };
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

  const mergedV0Runs = Array.from(v0RunMap.values());

  const merged = {
    schema_version: "1.0",
    artifact_type: "findings-and-receipts",
    run_id: runId ?? `merged-${liveHeadSha.slice(0, 8)}`,
    head_sha: liveHeadSha,
    head_tree_oid: liveTreeOid,
    v0_tool_runs: mergedV0Runs,
    premise_checks: premiseChecks,
    findings,
    clean_receipts: cleanReceipts,
  };

  writeAtomic(join(runDir, "findings-and-receipts.json"), `${JSON.stringify(merged, null, 2)}\n`);
  return { staleErrors: [], collisionErrors: [], merged, ledgerUpdates };
}

function isCodeToNonCodeRename(oldPath, newPath) {
  const oldExt = extname(oldPath).toLowerCase();
  const newExt = extname(newPath).toLowerCase();
  return (
    (!NON_CODE_DOC_EXTS.has(oldExt) && NON_CODE_DOC_EXTS.has(newExt)) ||
    (KNOWN_CODE_EXTS.has(oldExt) && !KNOWN_CODE_EXTS.has(newExt))
  );
}

function stripCommentsAndMultilineStrings(sourceText, ext, { blankSingleLineStrings = false } = {}) {
  const text = sourceText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const len = text.length;
  const out = [];
  let i = 0;

  if (ext === ".py") {
    while (i < len) {
      const ch = text[i];
      if (ch === "#") {
        while (i < len && text[i] !== "\n") {
          out.push(" ");
          i += 1;
        }
        continue;
      }
      if (text.startsWith('"""', i) || text.startsWith("'''", i)) {
        const quote = text.slice(i, i + 3);
        out.push("   ");
        i += 3;
        while (i < len) {
          if (text[i] === "\\" && i + 1 < len) {
            out.push(text[i + 1] === "\n" ? " \n" : "  ");
            i += 2;
            continue;
          }
          if (text.startsWith(quote, i)) {
            out.push("   ");
            i += 3;
            break;
          }
          out.push(text[i] === "\n" ? "\n" : " ");
          i += 1;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        const quote = ch;
        out.push(quote);
        i += 1;
        let multiline = false;
        while (i < len) {
          if (text[i] === "\\" && i + 1 < len) {
            if (text[i + 1] === "\n") {
              multiline = true;
              out.push(" \n");
            } else {
              out.push(multiline || blankSingleLineStrings ? "  " : `${text[i]}${text[i + 1]}`);
            }
            i += 2;
            continue;
          }
          if (text[i] === "\n") {
            out.push("\n");
            i += 1;
            break;
          }
          if (text[i] === quote) {
            out.push(multiline ? " " : quote);
            i += 1;
            break;
          }
          out.push(multiline || blankSingleLineStrings ? " " : text[i]);
          i += 1;
        }
        continue;
      }
      out.push(ch);
      i += 1;
    }
    return out.join("");
  }

  if (ext === ".rs") {
    while (i < len) {
      const ch = text[i];
      const next = text[i + 1];
      if (ch === "/" && next === "/") {
        while (i < len && text[i] !== "\n") {
          out.push(" ");
          i += 1;
        }
        continue;
      }
      if (ch === "/" && next === "*") {
        let depth = 1;
        out.push("  ");
        i += 2;
        while (i < len && depth > 0) {
          if (text[i] === "/" && text[i + 1] === "*") {
            depth += 1;
            out.push("  ");
            i += 2;
            continue;
          }
          if (text[i] === "*" && text[i + 1] === "/") {
            depth -= 1;
            out.push("  ");
            i += 2;
            continue;
          }
          out.push(text[i] === "\n" ? "\n" : " ");
          i += 1;
        }
        continue;
      }
      // Rust raw strings: r"...", r#"..."#, br#"..."#, cr#"..."#
      const prevCh = i > 0 ? text[i - 1] : "";
      if ((ch === "r" || ch === "b" || ch === "c") && !/[a-zA-Z0-9_]/.test(prevCh)) {
        let j = i;
        if (text[j] === "b" || text[j] === "c") j += 1;
        if (text[j] === "r") {
          j += 1;
          let hashes = 0;
          while (j < len && text[j] === "#") {
            hashes += 1;
            j += 1;
          }
          if (text[j] === '"') {
            j += 1;
            out.push(" ".repeat(j - i));
            i = j;
            const closer = `"${"#".repeat(hashes)}`;
            while (i < len) {
              if (text.startsWith(closer, i)) {
                out.push(" ".repeat(closer.length));
                i += closer.length;
                break;
              }
              out.push(text[i] === "\n" ? "\n" : " ");
              i += 1;
            }
            continue;
          }
        }
      }
      if (ch === '"') {
        out.push('"');
        i += 1;
        let multiline = false;
        while (i < len) {
          if (text[i] === "\\" && i + 1 < len) {
            if (text[i + 1] === "\n") {
              multiline = true;
              out.push(" \n");
            } else {
              out.push(multiline || blankSingleLineStrings ? "  " : `${text[i]}${text[i + 1]}`);
            }
            i += 2;
            continue;
          }
          if (text[i] === "\n") {
            multiline = true;
            out.push("\n");
            i += 1;
            continue;
          }
          if (text[i] === '"') {
            out.push(multiline ? " " : '"');
            i += 1;
            break;
          }
          out.push(multiline || blankSingleLineStrings ? " " : text[i]);
          i += 1;
        }
        continue;
      }
      if (ch === "'") {
        // Distinguish char literals ('a', '\'', '\u{...}') from lifetimes ('a, 'static)
        if (next === "\\") {
          let j = i + 2;
          while (j < len && j < i + 14 && text[j] !== "'" && text[j] !== "\n") j += 1;
          if (j < len && text[j] === "'") {
            out.push(blankSingleLineStrings ? `'${" ".repeat(j - i - 1)}'` : text.slice(i, j + 1));
            i = j + 1;
            continue;
          }
        } else if (next && next !== "\n" && next !== "'" && text[i + 2] === "'") {
          out.push(blankSingleLineStrings ? "' '" : text.slice(i, i + 3));
          i += 3;
          continue;
        }
      }
      out.push(ch);
      i += 1;
    }
    return out.join("");
  }

  if (ext === ".go") {
    while (i < len) {
      const ch = text[i];
      const next = text[i + 1];
      if (ch === "/" && next === "/") {
        while (i < len && text[i] !== "\n") {
          out.push(" ");
          i += 1;
        }
        continue;
      }
      if (ch === "/" && next === "*") {
        out.push("  ");
        i += 2;
        while (i < len) {
          if (text[i] === "*" && text[i + 1] === "/") {
            out.push("  ");
            i += 2;
            break;
          }
          out.push(text[i] === "\n" ? "\n" : " ");
          i += 1;
        }
        continue;
      }
      if (ch === "`") {
        out.push(" ");
        i += 1;
        while (i < len) {
          if (text[i] === "`") {
            out.push(" ");
            i += 1;
            break;
          }
          out.push(text[i] === "\n" ? "\n" : " ");
          i += 1;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        const quote = ch;
        out.push(quote);
        i += 1;
        while (i < len) {
          if (text[i] === "\\" && i + 1 < len) {
            out.push(text[i + 1] === "\n" ? " \n" : blankSingleLineStrings ? "  " : `${text[i]}${text[i + 1]}`);
            i += 2;
            continue;
          }
          if (text[i] === "\n") {
            out.push("\n");
            i += 1;
            break;
          }
          if (text[i] === quote) {
            out.push(quote);
            i += 1;
            break;
          }
          out.push(blankSingleLineStrings ? " " : text[i]);
          i += 1;
        }
        continue;
      }
      out.push(ch);
      i += 1;
    }
    return out.join("");
  }

  if (CPP_EXTS.has(ext)) {
    while (i < len) {
      const ch = text[i];
      const next = text[i + 1];
      if (ch === "/" && next === "/") {
        while (i < len && text[i] !== "\n") {
          out.push(" ");
          i += 1;
        }
        continue;
      }
      if (ch === "/" && next === "*") {
        out.push("  ");
        i += 2;
        while (i < len) {
          if (text[i] === "*" && text[i + 1] === "/") {
            out.push("  ");
            i += 2;
            break;
          }
          out.push(text[i] === "\n" ? "\n" : " ");
          i += 1;
        }
        continue;
      }
      // C++ raw string literal: R"delim(...)delim"
      const prevCh = i > 0 ? text[i - 1] : "";
      if (ch === "R" && next === '"' && !/[a-zA-Z0-9_]/.test(prevCh)) {
        const parenIdx = text.indexOf("(", i + 2);
        if (parenIdx !== -1 && parenIdx - (i + 2) <= 16) {
          const delim = text.slice(i + 2, parenIdx);
          if (!/[\s()\\]/.test(delim)) {
            const closer = `)${delim}"`;
            out.push(" ".repeat(parenIdx + 1 - i));
            i = parenIdx + 1;
            while (i < len) {
              if (text.startsWith(closer, i)) {
                out.push(" ".repeat(closer.length));
                i += closer.length;
                break;
              }
              out.push(text[i] === "\n" ? "\n" : " ");
              i += 1;
            }
            continue;
          }
        }
      }
      if (ch === '"' || ch === "'") {
        const quote = ch;
        out.push(quote);
        i += 1;
        let multiline = false;
        while (i < len) {
          if (text[i] === "\\" && i + 1 < len) {
            if (text[i + 1] === "\n") {
              multiline = true;
              out.push(" \n");
            } else {
              out.push(multiline || blankSingleLineStrings ? "  " : `${text[i]}${text[i + 1]}`);
            }
            i += 2;
            continue;
          }
          if (text[i] === "\n") {
            out.push("\n");
            i += 1;
            break;
          }
          if (text[i] === quote) {
            out.push(multiline ? " " : quote);
            i += 1;
            break;
          }
          out.push(multiline || blankSingleLineStrings ? " " : text[i]);
          i += 1;
        }
        continue;
      }
      out.push(ch);
      i += 1;
    }
    return out.join("");
  }

  // JS/TS and generic C-like files (explicit templateStack handles nested ${...}, quotes, comments, and regexes)
  let lastSigChar = "";
  let lastWord = "";
  const regexAllowedWords = new Set(["return", "throw", "case", "typeof", "void", "delete", "in", "of", "yield", "await"]);
  const templateStack = [];
  const isBlanked = () => templateStack.some((f) => f.multiline);
  const markTemplatesMultiline = () => {
    for (const f of templateStack) f.multiline = true;
  };
  const pushMaybeBlank = (str, blank) => {
    out.push(blank ? str.replace(/[^\n]/g, " ") : str);
  };
  const scanTemplateText = (frame) => {
    while (i < len) {
      if (text[i] === "\\" && i + 1 < len) {
        if (text[i + 1] === "\n") {
          frame.multiline = true;
          markTemplatesMultiline();
          out.push(" \n");
        } else {
          out.push(frame.multiline || blankSingleLineStrings ? "  " : `${text[i]}${text[i + 1]}`);
        }
        i += 2;
        continue;
      }
      if (text[i] === "$" && text[i + 1] === "{") {
        out.push(frame.multiline ? "  " : "${");
        i += 2;
        templateStack.push(frame);
        lastSigChar = "{";
        lastWord = "";
        return;
      }
      if (text[i] === "`") {
        out.push(frame.multiline ? " " : "`");
        i += 1;
        lastSigChar = "`";
        lastWord = "";
        return;
      }
      if (text[i] === "\n") {
        frame.multiline = true;
        markTemplatesMultiline();
        out.push("\n");
        i += 1;
        continue;
      }
      out.push(frame.multiline || blankSingleLineStrings ? " " : text[i]);
      i += 1;
    }
  };

  while (i < len) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "/" && next === "/") {
      while (i < len && text[i] !== "\n") {
        out.push(" ");
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out.push("  ");
      i += 2;
      while (i < len) {
        if (text[i] === "*" && text[i + 1] === "/") {
          out.push("  ");
          i += 2;
          break;
        }
        if (text[i] === "\n") {
          markTemplatesMultiline();
          out.push("\n");
        } else {
          out.push(" ");
        }
        i += 1;
      }
      continue;
    }
    // Single-line JS/TS regex literal guard (prevents /[/*]/ or /}/ from breaking comments or template ${...})
    if (
      ch === "/" &&
      next &&
      next !== "/" &&
      next !== "*" &&
      next !== "\n" &&
      (lastSigChar === "" ||
        "=(,:![&|?{};~^+-*%<>".includes(lastSigChar) ||
        regexAllowedWords.has(lastWord))
    ) {
      let j = i + 1;
      let inClass = false;
      let foundClose = false;
      let closeSlashIdx = -1;
      while (j < len && text[j] !== "\n") {
        if (text[j] === "\\" && j + 1 < len && text[j + 1] !== "\n") {
          j += 2;
          continue;
        }
        if (text[j] === "[") inClass = true;
        else if (text[j] === "]" && inClass) inClass = false;
        else if (text[j] === "/" && !inClass) {
          foundClose = true;
          closeSlashIdx = j;
          j += 1;
          while (j < len && /[a-zA-Z]/.test(text[j])) j += 1;
          break;
        }
        j += 1;
      }
      if (foundClose) {
        if (isBlanked()) {
          pushMaybeBlank(text.slice(i, j), true);
        } else if (blankSingleLineStrings) {
          out.push(`/${" ".repeat(Math.max(0, closeSlashIdx - i - 1))}/${text.slice(closeSlashIdx + 1, j)}`);
        } else {
          out.push(text.slice(i, j));
        }
        i = j;
        lastSigChar = "/";
        lastWord = "";
        continue;
      }
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const baseBlank = isBlanked();
      out.push(baseBlank ? " " : quote);
      i += 1;
      let multiline = false;
      while (i < len) {
        if (text[i] === "\\" && i + 1 < len) {
          if (text[i + 1] === "\n") {
            multiline = true;
            markTemplatesMultiline();
            out.push(" \n");
          } else {
            out.push(multiline || baseBlank || blankSingleLineStrings ? "  " : `${text[i]}${text[i + 1]}`);
          }
          i += 2;
          continue;
        }
        if (text[i] === "\n") {
          markTemplatesMultiline();
          out.push("\n");
          i += 1;
          break;
        }
        if (text[i] === quote) {
          out.push(multiline || baseBlank ? " " : quote);
          i += 1;
          break;
        }
        out.push(multiline || baseBlank || blankSingleLineStrings ? " " : text[i]);
        i += 1;
      }
      lastSigChar = quote;
      lastWord = "";
      continue;
    }
    if (ch === "`") {
      // Keep outer template delimiters intact; blank lines 2+ (and interior text when blankSingleLineStrings=true)
      const frame = { braceDepth: 0, multiline: isBlanked() };
      out.push(frame.multiline ? " " : "`");
      i += 1;
      scanTemplateText(frame);
      continue;
    }
    if (ch === "{" && templateStack.length > 0) {
      templateStack[templateStack.length - 1].braceDepth += 1;
      out.push(isBlanked() ? " " : "{");
      lastSigChar = "{";
      lastWord = "";
      i += 1;
      continue;
    }
    if (ch === "}" && templateStack.length > 0) {
      const top = templateStack[templateStack.length - 1];
      if (top.braceDepth > 0) {
        top.braceDepth -= 1;
        out.push(isBlanked() ? " " : "}");
        lastSigChar = "}";
        lastWord = "";
        i += 1;
        continue;
      }
      const frame = templateStack.pop();
      out.push(frame.multiline || isBlanked() ? " " : "}");
      i += 1;
      scanTemplateText(frame);
      continue;
    }
    if (ch === "\n") {
      markTemplatesMultiline();
      out.push("\n");
      i += 1;
      continue;
    }
    if (/[a-zA-Z0-9_$]/.test(ch)) {
      let j = i;
      while (j < len && /[a-zA-Z0-9_$]/.test(text[j])) j += 1;
      const word = text.slice(i, j);
      pushMaybeBlank(word, isBlanked());
      lastWord = word;
      lastSigChar = word[word.length - 1];
      i = j;
      continue;
    }
    if (!/\s/.test(ch)) {
      lastSigChar = ch;
      lastWord = "";
    }
    out.push(isBlanked() ? " " : ch);
    i += 1;
  }

  return out.join("");
}

function extractDestructuredJsIdentifiers(pattern, exportsSet) {
  const trimmed = pattern.trim();
  if (!trimmed) return;
  const open = trimmed[0];
  const close = open === "{" ? "}" : open === "[" ? "]" : null;
  if (!close || trimmed[trimmed.length - 1] !== close) return;
  const inner = trimmed.slice(1, -1);

  // Split top-level comma-separated elements while respecting nested {}, [], ()
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "{" || ch === "[" || ch === "(") depth += 1;
    else if (ch === "}" || ch === "]" || ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(inner.slice(start));

  for (const rawPart of parts) {
    let seg = rawPart.trim();
    if (!seg) continue;
    if (seg.startsWith("...")) seg = seg.slice(3).trim();
    // Strip top-level default initializer (`= ...`)
    let eqDepth = 0;
    let eqIdx = -1;
    for (let i = 0; i < seg.length; i += 1) {
      const ch = seg[i];
      if (ch === "{" || ch === "[" || ch === "(") eqDepth += 1;
      else if (ch === "}" || ch === "]" || ch === ")") eqDepth = Math.max(0, eqDepth - 1);
      else if (ch === "=" && eqDepth === 0 && seg[i + 1] !== "=") {
        eqIdx = i;
        break;
      }
    }
    if (eqIdx !== -1) seg = seg.slice(0, eqIdx).trim();
    if (!seg) continue;

    if (open === "{") {
      // Find top-level colon separating property key from binding target (`prop: alias` or `prop: { nested }`)
      let cDepth = 0;
      let colonIdx = -1;
      for (let i = 0; i < seg.length; i += 1) {
        const ch = seg[i];
        if (ch === "{" || ch === "[" || ch === "(") cDepth += 1;
        else if (ch === "}" || ch === "]" || ch === ")") cDepth = Math.max(0, cDepth - 1);
        else if (ch === ":" && cDepth === 0) {
          colonIdx = i;
          break;
        }
      }
      const target = colonIdx !== -1 ? seg.slice(colonIdx + 1).trim() : seg;
      if (target.startsWith("{") || target.startsWith("[")) {
        extractDestructuredJsIdentifiers(target, exportsSet);
      } else if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(target)) {
        exportsSet.add(target);
      }
    } else {
      if (seg.startsWith("{") || seg.startsWith("[")) {
        extractDestructuredJsIdentifiers(seg, exportsSet);
      } else if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(seg)) {
        exportsSet.add(seg);
      }
    }
  }
}

function findBalancedBlock(text, openIdx, openCh, closeCh) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i += 1) {
    if (text[i] === openCh) depth += 1;
    else if (text[i] === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractCjsObjectExportKeys(maskedBody, rawBody, exportsSet) {
  let depth = 0;
  let start = 0;
  const spans = [];
  for (let i = 0; i < maskedBody.length; i += 1) {
    const ch = maskedBody[i];
    if (ch === "{" || ch === "[" || ch === "(") depth += 1;
    else if (ch === "}" || ch === "]" || ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      spans.push([start, i]);
      start = i + 1;
    }
  }
  spans.push([start, maskedBody.length]);

  for (const [s, e] of spans) {
    const maskedPart = maskedBody.slice(s, e);
    const rawPart = rawBody.slice(s, e);
    const leadingWs = maskedPart.length - maskedPart.trimStart().length;
    const maskedSeg = maskedPart.trim();
    if (!maskedSeg || maskedSeg.startsWith("...")) continue;
    const identM = /^(?:(?:async|get|set)\s+)?(?:\*\s*)?([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(?::|\(|$)/.exec(maskedSeg);
    if (identM) {
      exportsSet.add(identM[1]);
      continue;
    }
    const quotedM = /^(["'])([^"'\n]+)\1\s*:/.exec(maskedSeg);
    if (quotedM) {
      const keyStart = leadingWs + 1;
      const keyEnd = keyStart + quotedM[2].length;
      const actualKey = rawPart.slice(keyStart, keyEnd);
      if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(actualKey)) {
        exportsSet.add(actualKey);
      }
    }
  }
}

const CPP_PREFIX_TOKENS_RE = /^[a-zA-Z0-9_:<>,*& \t]+$/;
const CPP_PREFIX_FORBIDDEN_LEAD_RE = /^(?:return|delete|throw|case|new|co_return|co_await|co_yield|goto)\b/;

function parseCppFunctionSymbol(decl) {
  const parenIdx = decl.indexOf("(");
  if (parenIdx === -1) return null;
  const semiIdx = decl.indexOf(";");
  if (semiIdx !== -1 && semiIdx < parenIdx) return null;
  const eqIdx = decl.indexOf("=");
  if (eqIdx !== -1 && eqIdx < parenIdx) return null;

  const head = decl.slice(0, parenIdx).trim();
  if (!head) return null;

  // Qualified C++ constructor / destructor without return type: `Billing::Billing(...)` / `ns::Billing::~Billing()`
  if (/^[a-zA-Z_][a-zA-Z0-9_]*(?:::[a-zA-Z_~][a-zA-Z0-9_]*)+$/.test(head)) {
    const tailSeg = head.slice(head.lastIndexOf("::") + 2);
    if (!CPP_NON_FUNC_KEYWORDS.has(tailSeg)) {
      return head;
    }
    return null;
  }

  // Linear O(n) match for `<return-type-and-specifiers> <name-or-Class::method>(`
  const tailM = /([a-zA-Z_][a-zA-Z0-9_]*(?:::[a-zA-Z_~][a-zA-Z0-9_]*)*)$/.exec(head);
  if (!tailM) return null;
  const fnName = tailM[1];
  const lastSeg = fnName.includes("::") ? fnName.slice(fnName.lastIndexOf("::") + 2) : fnName;
  if (CPP_NON_FUNC_KEYWORDS.has(fnName) || CPP_NON_FUNC_KEYWORDS.has(lastSeg)) return null;

  const prefix = head.slice(0, tailM.index).trim();
  if (!prefix) return null;
  if (/\bstatic\b/.test(prefix) || CPP_PREFIX_FORBIDDEN_LEAD_RE.test(prefix)) return null;
  if (!CPP_PREFIX_TOKENS_RE.test(prefix)) return null;
  return fnName;
}

function parseCppExternVarSymbol(decl) {
  if (!decl.startsWith("extern") || !decl.endsWith(";") || decl.includes("(") || decl.includes("=")) {
    return null;
  }
  const restM = /^extern\s+(.+);$/.exec(decl);
  if (!restM) return null;
  const withoutArray = restM[1].replace(/\[[^\]]*\]\s*$/, "").trim();
  const tailM = /([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(withoutArray);
  if (!tailM) return null;
  const varName = tailM[1];
  if (CPP_NON_FUNC_KEYWORDS.has(varName)) return null;
  const prefix = withoutArray.slice(0, tailM.index).trim();
  if (!prefix || /\bstatic\b/.test(prefix) || !CPP_PREFIX_TOKENS_RE.test(prefix)) return null;
  return varName;
}

function extractCppDeclaredSymbols(codeMask, stripped, tests, exportsSet) {
  const codeLines = codeMask.split("\n");
  const rawLines = stripped.split("\n");
  // Track brace scopes: "transparent" for extern "C" { / namespace { (K&R or Allman); "body" for functions/classes/etc.
  const scopeStack = [];
  let bodyDepth = 0;
  let pendingTransparentBlock = false;

  for (let lineIdx = 0; lineIdx < codeLines.length; lineIdx += 1) {
    const codeLine = codeLines[lineIdx];
    const rawLine = rawLines[lineIdx] ?? codeLine;
    const clean = codeLine.trim();
    if (!clean) continue;

    // Extract C/C++ test declarations regardless of namespace nesting
    const gtestM = /^\s*(?:TEST|TEST_F|TEST_P|TYPED_TEST|TYPED_TEST_P)\s*\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*,\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\)/.exec(clean);
    if (gtestM) {
      tests.add(`${gtestM[1]}.${gtestM[2]}`);
    } else {
      const catchM = /^\s*(?:TEST_CASE|SCENARIO)\s*\(\s*"([^"\n]{2,120})"/.exec(codeLine);
      if (catchM) {
        const endQuote = catchM.index + catchM[0].length - 1;
        const startQuote = endQuote - catchM[1].length;
        const actualName = rawLine.slice(startQuote, endQuote);
        if (actualName.length >= 2) tests.add(actualName);
      }
    }

    const startsInlineTransparentBlock =
      /^(?:extern\s+"[^"]*"\s*\{|(?:inline\s+)?namespace(?:\s+[a-zA-Z_][a-zA-Z0-9_:]*)?\s*\{)/.test(clean);
    const isAllmanTransparentHeader =
      bodyDepth === 0 &&
      /^(?:extern\s+"[^"]*"|(?:inline\s+)?namespace(?:\s+[a-zA-Z_][a-zA-Z0-9_:]*)?)\s*$/.test(clean);

    let consumedAllmanOpen = false;
    if (isAllmanTransparentHeader) {
      pendingTransparentBlock = true;
      continue;
    }
    if (pendingTransparentBlock) {
      if (clean.startsWith("{")) {
        consumedAllmanOpen = true;
      }
      pendingTransparentBlock = false;
    }

    if (bodyDepth === 0 && !clean.startsWith("#") && !/^static\b/.test(clean) && !gtestM) {
      // Remove optional leading extern "C" (inline or linkage spec), export attributes/macros, and template header
      let decl = clean
        .replace(/^extern\s+"[^"]*"\s*\{\s*/, "")
        .replace(/^extern\s+"[^"]*"\s+/, "")
        .trim();
      let prevDecl;
      do {
        prevDecl = decl;
        decl = decl
          .replace(/^(?:__attribute__\s*\(\([^)]*\)\)|__declspec\s*\([^)]*\)|\[\[[^\]]*\]\])\s*/, "")
          .trim();
      } while (decl !== prevDecl);
      decl = decl.replace(/^(?:template\s*<[^>]*>\s*)?/, "").trim();

      if (decl && !/^static\b/.test(decl)) {
        const usingM = /^using\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*=/.exec(decl);
        if (usingM) {
          exportsSet.add(usingM[1]);
        } else {
          const typeM =
            /^(?:typedef\s+)?(?:struct|class|union|enum(?:\s+class|\s+struct)?)\s+(?:(?:__attribute__\s*\(\([^)]*\)\)|__declspec\s*\([^)]*\)|[A-Z][A-Z0-9_]*(?:EXPORT|API)[A-Z0-9_]*)\s+)*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?::|\{|;|final\b)/.exec(
              decl,
            );
          if (typeM) {
            exportsSet.add(typeM[1]);
          } else {
            const typedefTailM = /^typedef\b[^;]*?\b([a-zA-Z_][a-zA-Z0-9_]*)\s*;/.exec(decl);
            if (typedefTailM) {
              exportsSet.add(typedefTailM[1]);
            } else {
              const fnSym = parseCppFunctionSymbol(decl);
              if (fnSym) {
                exportsSet.add(fnSym);
              } else {
                const extVarSym = parseCppExternVarSymbol(decl);
                if (extVarSym) {
                  exportsSet.add(extVarSym);
                }
              }
            }
          }
        }
      }
    }

    // Update brace scope stack after inspecting the line
    let transparentUsed = false;
    for (let idx = 0; idx < clean.length; idx += 1) {
      if (clean[idx] === "{") {
        if ((startsInlineTransparentBlock || consumedAllmanOpen) && !transparentUsed && bodyDepth === 0) {
          scopeStack.push("transparent");
          transparentUsed = true;
        } else {
          scopeStack.push("body");
          bodyDepth += 1;
        }
      } else if (clean[idx] === "}") {
        const popped = scopeStack.pop();
        if (popped === "body") {
          bodyDepth = Math.max(0, bodyDepth - 1);
        }
      }
    }
  }
}

function extractDeclaredSymbolsFromBlob(relPath, blobText) {
  const ext = extname(relPath).toLowerCase();
  const tests = new Set();
  const exportsSet = new Set();
  if (NON_CODE_DOC_EXTS.has(ext) || typeof blobText !== "string") {
    return { tests, exportsSet };
  }

  const stripped = stripCommentsAndMultilineStrings(blobText, ext);
  const codeMask = stripCommentsAndMultilineStrings(blobText, ext, { blankSingleLineStrings: true });

  if (CPP_EXTS.has(ext)) {
    extractCppDeclaredSymbols(codeMask, stripped, tests, exportsSet);
    return { tests, exportsSet };
  }

  const codeLines = codeMask.split("\n");
  const rawLines = stripped.split("\n");

  let prevRustTestAttr = false;
  for (let lineIdx = 0; lineIdx < codeLines.length; lineIdx += 1) {
    const clean = codeLines[lineIdx];
    const rawLine = rawLines[lineIdx] ?? clean;
    if (!clean.trim()) continue;

    if (ext === ".rs") {
      if (/^\s*#\[\s*(?:[\w:]+::)?test(?:\s*\([^)]*\))?\s*\]/.test(clean)) {
        prevRustTestAttr = true;
        continue;
      }
      if (prevRustTestAttr) {
        const fnM = /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?(?:async\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:<|\()/.exec(clean);
        if (fnM) {
          tests.add(fnM[1]);
          prevRustTestAttr = false;
          continue;
        }
        if (!/^\s*#\[/.test(clean)) {
          prevRustTestAttr = false;
        }
      }
      const pubM =
        /^\s*pub(?:\s*\([^)]*\))?\s+(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?(?:fn|struct|enum|trait|type|const|static)\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/.exec(
          clean,
        );
      if (pubM) exportsSet.add(pubM[1]);
      continue;
    }

    if (ext === ".py") {
      const pyTestM = /^\s*(?:async\s+)?def\s+(test_[a-zA-Z0-9_]+)\s*\(/.exec(clean);
      if (pyTestM) {
        tests.add(pyTestM[1]);
        continue;
      }
      const pyDefM = /^(?:async\s+)?def\s+([a-zA-Z][a-zA-Z0-9_]*)\s*\(/.exec(clean);
      if (pyDefM && !pyDefM[1].startsWith("_")) {
        exportsSet.add(pyDefM[1]);
        continue;
      }
      const pyClassM = /^class\s+([a-zA-Z][a-zA-Z0-9_]*)\b/.exec(clean);
      if (pyClassM && !pyClassM[1].startsWith("_")) {
        exportsSet.add(pyClassM[1]);
      }
      continue;
    }

    if (ext === ".go") {
      const goTestM = /^\s*func\s+(Test[a-zA-Z0-9_]+)\s*\(/.exec(clean);
      if (goTestM) {
        tests.add(goTestM[1]);
        continue;
      }
      const goExpM =
        /^\s*func\s+(?:\([^)]+\)\s+)?([A-Z][a-zA-Z0-9_]*)\s*(?:\[|\()|^\s*type\s+([A-Z][a-zA-Z0-9_]*)\b/.exec(clean);
      if (goExpM) {
        exportsSet.add(goExpM[1] ?? goExpM[2]);
      }
      continue;
    }

    // JS/TS and generic files — match syntax on codeMask (single-line strings blanked), read test name span from rawLine
    const testM =
      /(?:^|[;\s])(?:test|it)(?:\.(?:only|skip|concurrent|todo))?\(\s*(["'`])([^"'`\n]{3,120})\1/.exec(clean) ??
      /(?:^|[;\s])(?:test|it)\.each\b[\s\S]*?\(\s*(["'`])([^"'`\n]{3,120})\1/.exec(clean);
    if (testM) {
      const endQuoteIdx = testM.index + testM[0].length - 1;
      const startQuoteIdx = endQuoteIdx - testM[2].length;
      const actualTestName = rawLine.slice(startQuoteIdx, endQuoteIdx);
      if (actualTestName.length >= 3) {
        tests.add(actualTestName);
      }
      continue;
    }

    const expDeclM =
      /^\s*export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|class|const|let|var|type|interface|enum|namespace)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)/.exec(
        clean,
      );
    if (expDeclM) {
      exportsSet.add(expDeclM[1]);
      continue;
    }
  }

  // Whole-blob JS/TS & CommonJS multi-line export forms matched on codeMask (immune to string-literal smuggling)
  if (JS_TS_EXTS.has(ext) || !SUPPORTED_SYMBOL_EXTS.has(ext)) {
    // 1. Named & type export lists: `export { a, type B as C }` / `export type { Foo, Bar as Baz }` (single or multiline)
    for (const m of codeMask.matchAll(/(?:^|\n)[ \t]*export[ \t]+(?:type[ \t]+)?\{([^}]+)\}/g)) {
      for (const spec of m[1].split(",")) {
        const cleanedSpec = spec.trim().replace(/^type\s+/, "");
        if (!cleanedSpec) continue;
        const parts = cleanedSpec.split(/\s+as\s+/i);
        const sym = (parts[1] ?? parts[0] ?? "").trim();
        if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(sym)) exportsSet.add(sym);
      }
    }

    // 2. Namespace re-export: `export * as ns from "..."`
    for (const m of codeMask.matchAll(/(?:^|\n)[ \t]*export[ \t]+\*[ \t]+as[ \t]+([a-zA-Z_$][a-zA-Z0-9_$]*)\b/g)) {
      exportsSet.add(m[1]);
    }

    // 3. Destructured exports: `export const { a, b: alias } = ...` / `export const [x, y] = ...`
    for (const m of codeMask.matchAll(/(?:^|\n)[ \t]*export[ \t]+(?:const|let|var)[ \t]+([{\[])/g)) {
      const openIdx = m.index + m[0].length - 1;
      const openCh = m[1];
      const closeCh = openCh === "{" ? "}" : "]";
      const closeIdx = findBalancedBlock(codeMask, openIdx, openCh, closeCh);
      if (closeIdx !== -1) {
        extractDestructuredJsIdentifiers(codeMask.slice(openIdx, closeIdx + 1), exportsSet);
      }
    }

    // 4. CommonJS property exports: `module.exports.foo = ...` / `exports.foo = ...`
    for (const m of codeMask.matchAll(/(?:^|[;\n])[ \t]*(?:module\.)?exports\.([a-zA-Z_$][a-zA-Z0-9_$]*)[ \t]*=/g)) {
      exportsSet.add(m[1]);
    }

    // 5. CommonJS Object.defineProperty(exports / module.exports, "foo", ...)
    for (const m of codeMask.matchAll(
      /\bObject\.defineProperty\s*\(\s*(?:module\.)?exports\s*,\s*(["'])([^"'\n]+)\1/g,
    )) {
      const symEnd = m.index + m[0].length - 1;
      const symStart = symEnd - m[2].length;
      const actualSym = stripped.slice(symStart, symEnd);
      if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(actualSym)) {
        exportsSet.add(actualSym);
      }
    }

    // 6. CommonJS object / named assignment: `module.exports = { ... }` / `module.exports = function foo` / `class Foo`
    for (const m of codeMask.matchAll(
      /(?:^|[;\n])[ \t]*module\.exports[ \t]*=[ \t]*(\{|(?:async[ \t]+)?function\*?[ \t]+[a-zA-Z_$][a-zA-Z0-9_$]*|class[ \t]+[a-zA-Z_$][a-zA-Z0-9_$]*)/g,
    )) {
      if (m[1] === "{") {
        const openIdx = m.index + m[0].length - 1;
        const closeIdx = findBalancedBlock(codeMask, openIdx, "{", "}");
        if (closeIdx !== -1) {
          extractCjsObjectExportKeys(
            codeMask.slice(openIdx + 1, closeIdx),
            stripped.slice(openIdx + 1, closeIdx),
            exportsSet,
          );
        }
      } else {
        const nameM = /(?:function\*?|class)[ \t]+([a-zA-Z_$][a-zA-Z0-9_$]*)/.exec(m[1]);
        if (nameM) exportsSet.add(nameM[1]);
      }
    }
  }

  return { tests, exportsSet };
}

function batchTreeEntriesAtRev(repoDir, rev, paths) {
  const result = new Map();
  if (!isGitOid(rev)) return result;
  const uniquePaths = Array.from(new Set(paths.filter(Boolean)));
  for (let offset = 0; offset < uniquePaths.length; offset += 200) {
    const chunk = uniquePaths.slice(offset, offset + 200);
    const res = runGit(repoDir, ["-c", "core.quotepath=false", "ls-tree", "-z", rev, "--", ...chunk], {
      allowFail: true,
    });
    if (!res.ok) continue;
    for (const rec of res.stdout.split("\0")) {
      if (!rec) continue;
      const tabIdx = rec.indexOf("\t");
      if (tabIdx === -1) continue;
      const meta = rec.slice(0, tabIdx).split(/\s+/);
      const path = rec.slice(tabIdx + 1);
      if (meta.length >= 3) {
        result.set(path, { mode: meta[0], type: meta[1], oid: meta[2] });
      }
    }
  }
  return result;
}

function readRegularBlobByEntry(repoDir, entry) {
  if (!entry || entry.type !== "blob" || (entry.mode !== "100644" && entry.mode !== "100755")) {
    return null;
  }
  const res = runGit(repoDir, ["cat-file", "-p", entry.oid], { allowFail: true });
  if (!res.ok) return null;
  // Skip binary payloads (NUL byte in leading 8 KB)
  if (res.stdout.slice(0, 8000).includes("\0")) return null;
  return res.stdout;
}

function collectPinnedGitDeletions(repoDir, diffBaseSha, liveHeadSha) {
  const statusRes = runGit(
    repoDir,
    [
      ...SAFE_GIT_DIFF_PREFIX_ARGS,
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--name-status",
      "-z",
      "-M",
      diffBaseSha,
      liveHeadSha,
    ],
    { allowFail: true },
  );
  if (!statusRes.ok) {
    throw {
      exitCode: 1,
      message: `git diff --name-status failed between ${diffBaseSha} and ${liveHeadSha}: ${statusRes.stderr}`,
    };
  }

  const deletedFiles = [];
  const modifiedCodePairs = [];
  const addedCodeFiles = [];
  const typeChangedCodeFiles = [];

  const tokens = statusRes.stdout.split("\0");
  let idx = 0;
  while (idx < tokens.length) {
    const status = tokens[idx];
    if (!status) break;
    idx += 1;

    if (status.startsWith("R") || status.startsWith("C")) {
      const oldPath = tokens[idx++] ?? "";
      const newPath = tokens[idx++] ?? "";
      if (!oldPath || !newPath) continue;
      if (status.startsWith("R")) {
        if (isCodeToNonCodeRename(oldPath, newPath)) {
          // Code-to-doc/non-code rename removes the executable module from the live codebase
          deletedFiles.push(oldPath);
        } else if (!NON_CODE_DOC_EXTS.has(extname(oldPath).toLowerCase())) {
          modifiedCodePairs.push({ oldPath, newPath, renamed: true });
        }
      } else if (!NON_CODE_DOC_EXTS.has(extname(newPath).toLowerCase())) {
        addedCodeFiles.push(newPath);
      }
      continue;
    }

    const relPath = tokens[idx++] ?? "";
    if (!relPath) continue;
    if (status === "D") {
      deletedFiles.push(relPath);
    } else if (status === "M") {
      if (!NON_CODE_DOC_EXTS.has(extname(relPath).toLowerCase())) {
        modifiedCodePairs.push({ oldPath: relPath, newPath: relPath, renamed: false });
      }
    } else if (status === "A") {
      if (!NON_CODE_DOC_EXTS.has(extname(relPath).toLowerCase())) {
        addedCodeFiles.push(relPath);
      }
    } else if (status === "T") {
      if (!NON_CODE_DOC_EXTS.has(extname(relPath).toLowerCase())) {
        typeChangedCodeFiles.push(relPath);
      }
    }
  }

  const basePathsToFetch = [
    ...modifiedCodePairs.map((p) => p.oldPath),
    ...typeChangedCodeFiles,
  ];
  const headPathsToFetch = [
    ...modifiedCodePairs.map((p) => p.newPath),
    ...addedCodeFiles,
    ...typeChangedCodeFiles,
  ];
  const baseTreeMap = batchTreeEntriesAtRev(repoDir, diffBaseSha, basePathsToFetch);
  const headTreeMap = batchTreeEntriesAtRev(repoDir, liveHeadSha, headPathsToFetch);

  for (const relPath of typeChangedCodeFiles) {
    const baseEntry = baseTreeMap.get(relPath);
    const headEntry = headTreeMap.get(relPath);
    const wasRegular = baseEntry?.type === "blob" && (baseEntry.mode === "100644" || baseEntry.mode === "100755");
    const isRegular = headEntry?.type === "blob" && (headEntry.mode === "100644" || headEntry.mode === "100755");
    if (wasRegular && !isRegular) {
      deletedFiles.push(relPath);
    }
  }

  // P0-03(b): Key exports and tests strictly by module/file pair (no cross-file global namesake subtraction).
  const deletedSymbols = [];
  for (const pair of modifiedCodePairs) {
    const baseBlob = readRegularBlobByEntry(repoDir, baseTreeMap.get(pair.oldPath));
    const headBlob = readRegularBlobByEntry(repoDir, headTreeMap.get(pair.newPath));
    const baseDecls = extractDeclaredSymbolsFromBlob(pair.oldPath, baseBlob);
    const headDecls = extractDeclaredSymbolsFromBlob(pair.newPath, headBlob);

    const seenSyms = new Set();
    for (const sym of baseDecls.tests) {
      if (!headDecls.tests.has(sym) && !seenSyms.has(sym)) {
        seenSyms.add(sym);
        deletedSymbols.push({
          path: pair.newPath,
          oldPath: pair.renamed ? pair.oldPath : null,
          symbol: sym,
          id: `${pair.newPath}::${sym}`,
        });
      }
    }
    for (const sym of baseDecls.exportsSet) {
      if (!headDecls.exportsSet.has(sym) && !seenSyms.has(sym)) {
        seenSyms.add(sym);
        deletedSymbols.push({
          path: pair.newPath,
          oldPath: pair.renamed ? pair.oldPath : null,
          symbol: sym,
          id: `${pair.newPath}::${sym}`,
        });
      }
    }
  }

  return { deletedFiles, deletedSymbols };
}

function isDeletionCovered(targetPath, targetSymbol, deletionAudit, oldPath = null) {
  for (const del of deletionAudit) {
    if (!del || typeof del !== "object") continue;
    const item = typeof del.deleted_item === "string" ? del.deleted_item.trim() : "";
    const delPath = typeof del.path === "string" ? del.path.trim() : "";
    if (targetSymbol) {
      // P0-03(c): File-level entries MUST NEVER silence symbol-level deletions in a modified file.
      // Bare symbol names require an explicit matching delPath.
      const pathMatches = !delPath || delPath === targetPath || (oldPath && delPath === oldPath);
      const explicitPathMatches = delPath === targetPath || (oldPath && delPath === oldPath);
      const isExactSymbolMatch =
        (pathMatches &&
          (item === `${targetPath}::${targetSymbol}` ||
            item === `${targetPath}:${targetSymbol}` ||
            (oldPath && (item === `${oldPath}::${targetSymbol}` || item === `${oldPath}:${targetSymbol}`)))) ||
        (explicitPathMatches && item === targetSymbol);
      if (isExactSymbolMatch) {
        return true;
      }
    } else {
      // C-02(d): Never allow a file::sym entry to cover a wholly deleted file!
      if (item.includes("::") || (item.includes(":") && item !== targetPath)) {
        continue;
      }
      const isWholeFileMatch =
        (delPath === targetPath && (item === "" || item === targetPath)) ||
        (!delPath && item === targetPath);
      if (isWholeFileMatch) {
        return true;
      }
    }
  }
  return false;
}

function parseQuarantineTarget(del) {
  const rawItem = typeof del?.deleted_item === "string" ? del.deleted_item.trim() : "";
  const delPath = typeof del?.path === "string" ? del.path.trim() : "";
  let targetFile = delPath;
  let targetSym = null;

  if (rawItem.includes("::")) {
    const sepIdx = rawItem.indexOf("::");
    const left = rawItem.slice(0, sepIdx).trim();
    const right = rawItem.slice(sepIdx + 2).trim();
    if (targetFile && left !== targetFile) {
      // Explicit path + qualified symbol name (e.g., path: "src/native.cpp", deleted_item: "Billing::charge")
      targetSym = rawItem;
    } else {
      if (!targetFile) targetFile = left;
      targetSym = right || null;
    }
  } else if (rawItem.includes(":") && rawItem !== delPath) {
    const sepIdx = rawItem.lastIndexOf(":");
    const left = rawItem.slice(0, sepIdx).trim();
    const right = rawItem.slice(sepIdx + 1).trim();
    if (left && right && (!targetFile || left === targetFile)) {
      if (!targetFile) targetFile = left;
      targetSym = right;
    } else if (targetFile) {
      targetSym = rawItem;
    } else {
      targetFile = rawItem;
    }
  } else if (targetFile && rawItem && rawItem !== targetFile) {
    // Bare symbol name paired with explicit path (e.g., deleted_item: "legacyAuth", path: "src/auth.ts")
    targetSym = rawItem;
  } else if (!targetFile) {
    targetFile = rawItem;
  }

  return { rawItem, targetFile, targetSym };
}

function evaluateNonFunctionalGates(inventory, findingsDoc, refuteDoc, liveHeadSha) {
  const sources = [inventory?.v0_tool_runs, findingsDoc?.v0_tool_runs, refuteDoc?.v0_tool_runs];
  const seen = new Set();
  const runs = [];
  for (const src of sources) {
    if (Array.isArray(src) && src.length > 0) {
      for (const item of src) {
        const key = canonicalJson(item);
        if (!seen.has(key)) {
          seen.add(key);
          runs.push(item);
        }
      }
    }
  }
  if (runs.length === 0) {
    return { status: "NOT_RECORDED", passed: null, count: 0 };
  }

  let applicableCount = 0;
  let allOk = true;

  for (const r of runs) {
    if (!r || typeof r !== "object") {
      allOk = false;
      continue;
    }
    if (r.status === "NOT_APPLICABLE") {
      if (typeof r.reason !== "string" || r.reason.trim().length === 0) {
        allOk = false;
      }
      if (typeof r.head_sha === "string" && r.head_sha.trim() !== "" && r.head_sha.trim() !== liveHeadSha) {
        allOk = false;
      }
      continue;
    }
    applicableCount += 1;

    // P0-05 / ER-08: Applicable V0 runs MUST bind non-empty head_sha === liveHeadSha and a named tool
    if (typeof r.head_sha !== "string" || r.head_sha.trim() === "" || r.head_sha.trim() !== liveHeadSha) {
      allOk = false;
      continue;
    }
    const toolName = String(r.tool ?? r.name ?? "").trim();
    if (!toolName) {
      allOk = false;
      continue;
    }

    if (r.status !== undefined && r.status !== "PASS") {
      allOk = false;
      continue;
    }
    if (typeof r.exit_code !== "number" || r.exit_code !== 0) {
      allOk = false;
      continue;
    }

    const normalizedKind = typeof r.kind === "string" ? r.kind.trim().toLowerCase() : "";
    const isExplicitStaticKind = NON_TEST_V0_KINDS.has(normalizedKind);
    const isTestRunner =
      normalizedKind === "test" ||
      (!isExplicitStaticKind && (r.executed_tests !== undefined || TEST_RUNNER_TOOL_RE.test(toolName)));
    if (isTestRunner) {
      if (
        typeof r.executed_tests !== "number" ||
        !Number.isInteger(r.executed_tests) ||
        r.executed_tests < 1
      ) {
        allOk = false;
      }
    } else if (
      r.executed_tests !== undefined &&
      r.executed_tests !== null &&
      (typeof r.executed_tests !== "number" || !Number.isInteger(r.executed_tests) || r.executed_tests < 0)
    ) {
      allOk = false;
    }
  }

  if (!allOk) {
    return { status: "FAILED", passed: false, count: runs.length };
  }
  if (applicableCount === 0) {
    return { status: "NOT_RECORDED", passed: null, count: runs.length };
  }
  return { status: "PASSED", passed: true, count: runs.length };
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

function collectReceiptAnchorPaths(cr) {
  const paths = [];
  if (cr?.guard_anchor?.path) paths.push(cr.guard_anchor.path);
  if (cr?.secondary_guard_anchor?.path) paths.push(cr.secondary_guard_anchor.path);
  if (Array.isArray(cr?.bilateral_anchors)) {
    for (const a of cr.bilateral_anchors) {
      if (a?.path) paths.push(a.path);
    }
  }
  return paths;
}

function resolveExpectedUnitScope(u, inventory) {
  const scope = {
    sideA: Array.isArray(u.side_a) ? u.side_a : [],
    sideB: Array.isArray(u.side_b) ? u.side_b : [],
    files: Array.isArray(u.files) ? u.files : [],
    entryPoint: typeof u.entry_point === "string" ? u.entry_point : null,
    seamClass: typeof u.seam_class === "string" ? u.seam_class : null,
  };

  if (inventory && typeof inventory === "object") {
    if (u.unit_kind === "seam" && inventory.seam_manifest && typeof inventory.seam_manifest === "object") {
      const targetSeamId = u.unit_id.startsWith("seam:") ? u.unit_id.slice(5) : u.unit_id;
      for (const [seamClass, list] of Object.entries(inventory.seam_manifest)) {
        if (seamClass === "ABI_FFI_native_boundary" || !Array.isArray(list)) continue;
        const found = list.find((item) => item?.seam_id === targetSeamId);
        if (found) {
          scope.seamClass = seamClass;
          scope.sideA = Array.isArray(found.side_a) ? found.side_a : found.file_a ? [found.file_a] : [];
          scope.sideB = Array.isArray(found.side_b) ? found.side_b : found.file_b ? [found.file_b] : [];
          scope.files = Array.from(new Set([...scope.sideA, ...scope.sideB]));
          break;
        }
      }
    } else if (
      u.unit_kind === "specialist" &&
      Array.isArray(inventory.seam_manifest?.ABI_FFI_native_boundary)
    ) {
      const found = inventory.seam_manifest.ABI_FFI_native_boundary.find(
        (item) => (item?.specialist_unit_id ?? "specialist:ABI-FFI-01") === u.unit_id,
      );
      if (found) {
        scope.sideA = Array.isArray(found.headers) ? found.headers : [];
        scope.sideB = Array.isArray(found.implementations) ? found.implementations : [];
        scope.files = Array.isArray(found.files) ? found.files : Array.from(new Set([...scope.sideA, ...scope.sideB]));
      }
    } else if (u.unit_kind === "journey" && Array.isArray(inventory.vertical_journeys_suggested)) {
      const targetJid = u.unit_id.startsWith("journey:") ? u.unit_id.slice(8) : u.unit_id;
      const found = inventory.vertical_journeys_suggested.find((vj) => vj?.journey_id === targetJid);
      if (found?.entry_point) {
        scope.entryPoint = found.entry_point;
        if (scope.files.length === 0) scope.files = [found.entry_point];
      }
    }
  }
  return scope;
}

function checkUnitAnchorCoverage(u, anchorPaths, scope, gateErrors, label) {
  const pathSet = new Set(anchorPaths.filter(Boolean));
  if (u.unit_kind === "file") {
    const unitFilePath = u.unit_id.startsWith("file:") ? u.unit_id.slice(5) : null;
    if (unitFilePath && !pathSet.has(unitFilePath)) {
      gateErrors.push(`coverage-ledger unit ${u.unit_id}: ${label} has no verified anchor in "${unitFilePath}"`);
      return false;
    }
    return true;
  }

  if (u.unit_kind === "seam") {
    let ok = true;
    if (scope.sideA.length > 0 && scope.sideB.length > 0) {
      const hasA = scope.sideA.some((p) => pathSet.has(p));
      const hasB = scope.sideB.some((p) => pathSet.has(p));
      if (!hasA || !hasB) {
        ok = false;
        gateErrors.push(
          `coverage-ledger unit ${u.unit_id}: bilateral seam ${label} must anchor on BOTH sides (side_a covered=${hasA}, side_b covered=${hasB})`,
        );
      }
    } else if (scope.files.length > 0 && !scope.files.some((p) => pathSet.has(p))) {
      ok = false;
      gateErrors.push(
        `coverage-ledger unit ${u.unit_id}: seam ${label} has no verified anchor inside seam scope`,
      );
    }
    return ok;
  }

  if (u.unit_kind === "specialist") {
    let ok = true;
    if (scope.files.length > 0 && !scope.files.some((p) => pathSet.has(p))) {
      ok = false;
      gateErrors.push(
        `coverage-ledger unit ${u.unit_id}: specialist ${label} has no verified anchor inside specialist scope`,
      );
    }
    if (scope.sideA.length > 0 && scope.sideB.length > 0) {
      const hasHeaders = scope.sideA.some((p) => pathSet.has(p));
      const hasImpls = scope.sideB.some((p) => pathSet.has(p));
      if (!hasHeaders || !hasImpls) {
        ok = false;
        gateErrors.push(
          `coverage-ledger unit ${u.unit_id}: bilateral specialist ${label} must anchor on both headers (side_a=${hasHeaders}) and implementations (side_b=${hasImpls})`,
        );
      }
    }
    return ok;
  }

  if (u.unit_kind === "journey") {
    const allowedPaths = Array.from(
      new Set([...(scope.entryPoint ? [scope.entryPoint] : []), ...scope.files]),
    );
    if (allowedPaths.length > 0 && !allowedPaths.some((p) => pathSet.has(p))) {
      gateErrors.push(
        `coverage-ledger unit ${u.unit_id}: journey ${label} must anchor in journey entry_point/scope (${allowedPaths.join(", ")})`,
      );
      return false;
    }
    return true;
  }

  return true;
}

function collectLiveDiffPaths(repoDir, diffBaseSha, liveHeadSha) {
  const statusRes = runGit(
    repoDir,
    [
      ...SAFE_GIT_DIFF_PREFIX_ARGS,
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--name-status",
      "-z",
      "-M",
      diffBaseSha,
      liveHeadSha,
    ],
    { allowFail: true },
  );
  if (!statusRes.ok) {
    throw {
      exitCode: 1,
      message: `git diff --name-status failed between ${diffBaseSha} and ${liveHeadSha}: ${statusRes.stderr}`,
    };
  }
  const paths = new Set();
  const tokens = statusRes.stdout.split("\0");
  let idx = 0;
  while (idx < tokens.length) {
    const status = tokens[idx];
    if (!status) break;
    idx += 1;
    if (status.startsWith("R") || status.startsWith("C")) {
      const oldPath = tokens[idx++] ?? "";
      const newPath = tokens[idx++] ?? "";
      if (newPath) paths.add(toPosix(newPath));
      else if (oldPath) paths.add(toPosix(oldPath));
    } else {
      const relPath = tokens[idx++] ?? "";
      if (relPath) paths.add(toPosix(relPath));
    }
  }
  return paths;
}

function countLiveTrackedEntries(repoDir, liveTreeOid) {
  const res = runGit(repoDir, ["-c", "core.quotepath=false", "ls-tree", "-r", "-z", "--full-tree", liveTreeOid], {
    allowFail: true,
  });
  if (!res.ok) return 0;
  return res.stdout.split("\0").filter(Boolean).length;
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
        "merge-only": { type: "boolean", default: false },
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
    return flushAndExit({ stderr: `ERROR: ${err.message}\n` }, 2);
  }

  const opts = parsed.values;
  if (opts.help) {
    return flushAndExit({ stdout: HELP_TEXT }, 0);
  }

  if (!opts["run-dir"]) {
    return flushAndExit({ stderr: "ERROR: --run-dir <dir> is required.\n" }, 2);
  }
  const runDir = resolve(opts["run-dir"]);
  const repoDir = resolve(opts.repo ?? process.cwd());
  if (!existsSync(runDir) || !statSync(runDir).isDirectory()) {
    return flushAndExit({ stderr: `ERROR: --run-dir does not exist: ${runDir}\n` }, 2);
  }

  const insideRes = runGit(repoDir, ["rev-parse", "--is-inside-work-tree"], { allowFail: true });
  if (!insideRes.ok || insideRes.stdout.trim() !== "true") {
    return flushAndExit({ stderr: `ERROR: Not a git repository: ${repoDir}\n` }, 2);
  }

  assertConfinedRunDir(repoDir, runDir);

  // P0-05 / A03 / ER-06: Always invalidate any pre-existing pass3-gate-receipt.json immediately
  // (including during --merge-only and before option validation) so no failure or merge mutation
  // can ever leave a stale PASS receipt on disk!
  invalidateStaleReceipt(runDir);

  if (!["pr", "codebase", "untangle"].includes(opts.mode)) {
    return flushAndExit(
      { stderr: `ERROR: Invalid --mode "${opts.mode}". Expected pr, codebase, or untangle.\n` },
      2,
    );
  }
  if (opts.format !== "json" && opts.format !== "text") {
    return flushAndExit(
      { stderr: `ERROR: Invalid --format "${opts.format}". Expected json or text.\n` },
      2,
    );
  }
  const sampleRate = Number.parseFloat(opts["sample-rate"]);
  if (!Number.isFinite(sampleRate) || sampleRate < 0 || sampleRate > 1) {
    return flushAndExit(
      { stderr: `ERROR: Invalid --sample-rate "${opts["sample-rate"]}". Expected 0..1.\n` },
      2,
    );
  }

  const liveHeadSha = resolveCommitOid(repoDir, "HEAD");
  const liveTreeOid = liveHeadSha ? resolveTreeOid(repoDir, liveHeadSha) : null;
  if (!liveHeadSha || !liveTreeOid) {
    return flushAndExit({ stderr: "ERROR: Unable to resolve live HEAD or HEAD^{tree}.\n" }, 2);
  }

  if (opts["expected-delete-sha"] !== undefined) {
    if (!isSafeGitRefInput(opts["expected-delete-sha"])) {
      return flushAndExit(
        {
          stderr: `ERROR: Invalid --expected-delete-sha ref "${opts["expected-delete-sha"]}": must be non-empty and must not start with "-" or contain whitespace/NUL.\n`,
        },
        2,
      );
    }
    const resolvedExp = resolveCommitOid(repoDir, opts["expected-delete-sha"]) ?? opts["expected-delete-sha"];
    if (resolvedExp !== liveHeadSha) {
      const out = {
        schema_version: "1.0",
        status: "STALE_REVIEW",
        exit_code: 3,
        errors: [
          `--expected-delete-sha (${opts["expected-delete-sha"]}) does not match live HEAD (${liveHeadSha})`,
        ],
      };
      const stdoutText =
        opts.format === "json"
          ? `${JSON.stringify(out, null, 2)}\n`
          : `STALE_REVIEW: --expected-delete-sha (${opts["expected-delete-sha"]}) !== live HEAD (${liveHeadSha})\n`;
      return flushAndExit({ stdout: stdoutText }, 3);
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
      const stdoutText =
        opts.format === "json"
          ? `${JSON.stringify(out, null, 2)}\n`
          : "STALE_REVIEW: Working tree is dirty (--require-clean-tree set)\n";
      return flushAndExit({ stdout: stdoutText }, 3);
    }
  }

  const invPath = join(runDir, "pass0-inventory.json");
  const ledgerPath = join(runDir, "coverage-ledger.json");
  const findingsPath = join(runDir, "findings-and-receipts.json");
  const refutePath = join(runDir, "refutation-report.json");
  const intakePath = join(runDir, "intake-route.json");

  let ledgerUpdates = [];
  if (opts["merge-shards"] || opts["merge-only"]) {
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
      const stdoutText =
        opts.format === "json"
          ? `${JSON.stringify(out, null, 2)}\n`
          : `STALE_REVIEW: ${mergeRes.staleErrors.length} shard(s) drifted from HEAD/tree\n`;
      return flushAndExit({ stdout: stdoutText }, 3);
    }
    if (mergeRes.collisionErrors.length > 0) {
      const out = {
        schema_version: "1.0",
        status: "INVALID_ANCHOR_OR_VERDICT",
        exit_code: 5,
        head_sha: liveHeadSha,
        head_tree_oid: liveTreeOid,
        anchor_and_verdict_errors: mergeRes.collisionErrors,
        gate_errors: [],
      };
      const stdoutText =
        opts.format === "json"
          ? `${JSON.stringify(out, null, 2)}\n`
          : `INVALID_ANCHOR_OR_VERDICT: ${mergeRes.collisionErrors.length} shard collision(s)\n`;
      const stderrText = mergeRes.collisionErrors.map((err) => `ERROR: ${err}\n`).join("");
      return flushAndExit({ stdout: stdoutText, stderr: stderrText }, 5);
    }
    ledgerUpdates = mergeRes.ledgerUpdates;

    if (opts["merge-only"]) {
      const mergeGateErrors = [];
      if (existsSync(ledgerPath)) {
        const ledgerForMerge = readJsonStrict(ledgerPath, "coverage-ledger.json");
        const drift = checkToctou(ledgerForMerge, "coverage-ledger.json", liveHeadSha, liveTreeOid);
        if (drift) {
          const out = {
            schema_version: "1.0",
            status: "STALE_REVIEW",
            exit_code: 3,
            stale_artifacts: [drift],
          };
          const stdoutText =
            opts.format === "json"
              ? `${JSON.stringify(out, null, 2)}\n`
              : "STALE_REVIEW: coverage-ledger.json drifted from HEAD/tree\n";
          return flushAndExit({ stdout: stdoutText }, 3);
        }
        applyLedgerUpdatesMonotonic(ledgerForMerge, ledgerUpdates, mergeGateErrors);
        if (mergeGateErrors.length > 0) {
          throw { exitCode: 2, message: mergeGateErrors.join("; ") };
        }
        writeAtomic(ledgerPath, `${JSON.stringify(ledgerForMerge, null, 2)}\n`);
      }
      const mergeSummary = {
        schema_version: "1.0",
        status: "MERGED",
        exit_code: 0,
        head_sha: liveHeadSha,
        head_tree_oid: liveTreeOid,
        findings_path: findingsPath,
        findings_count: mergeRes.merged.findings.length,
        clean_receipts_count: mergeRes.merged.clean_receipts.length,
        premise_checks_count: mergeRes.merged.premise_checks.length,
        v0_tool_runs_count: mergeRes.merged.v0_tool_runs.length,
      };
      const stdoutText =
        opts.format === "json"
          ? `${JSON.stringify(mergeSummary, null, 2)}\n`
          : `MERGED findings=${mergeSummary.findings_count} clean_receipts=${mergeSummary.clean_receipts_count} v0_tool_runs=${mergeSummary.v0_tool_runs_count}\n`;
      return flushAndExit({ stdout: stdoutText }, 0);
    }
  }

  if (!existsSync(findingsPath)) {
    throw { exitCode: 2, message: `Missing required artifact: ${findingsPath}` };
  }
  if (opts.mode === "pr" && !existsSync(intakePath)) {
    throw { exitCode: 2, message: `Missing required intake-route.json for mode="pr"` };
  }
  if ((opts.mode === "codebase" || opts.mode === "untangle") && !existsSync(invPath)) {
    throw { exitCode: 2, message: `Missing required pass0-inventory.json for mode="${opts.mode}"` };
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
  if (findingsDoc.v0_tool_runs !== undefined && !Array.isArray(findingsDoc.v0_tool_runs)) {
    throw { exitCode: 2, message: "findings-and-receipts.json: v0_tool_runs must be an array" };
  }
  if (ledger && !Array.isArray(ledger.units)) {
    throw { exitCode: 2, message: "coverage-ledger.json: units must be an array" };
  }
  if (inventory) {
    if (inventory.hotspots !== undefined && !Array.isArray(inventory.hotspots)) {
      throw { exitCode: 2, message: "pass0-inventory.json: hotspots must be an array" };
    }
    if (inventory.slices !== undefined && !Array.isArray(inventory.slices)) {
      throw { exitCode: 2, message: "pass0-inventory.json: slices must be an array" };
    }
    if (inventory.base_sha !== undefined && inventory.base_sha !== null && !isGitOid(inventory.base_sha)) {
      throw { exitCode: 2, message: `pass0-inventory.json: invalid base_sha ${JSON.stringify(inventory.base_sha)}` };
    }
    if (
      inventory.merge_base_sha !== undefined &&
      inventory.merge_base_sha !== null &&
      !isGitOid(inventory.merge_base_sha)
    ) {
      throw {
        exitCode: 2,
        message: `pass0-inventory.json: invalid merge_base_sha ${JSON.stringify(inventory.merge_base_sha)}`,
      };
    }
  }
  if (intakeDoc) {
    if (!VALID_PR_TIERS.has(intakeDoc.tier)) {
      throw { exitCode: 2, message: `intake-route.json: invalid tier ${JSON.stringify(intakeDoc.tier)}` };
    }
    if (!Array.isArray(intakeDoc.files)) {
      throw { exitCode: 2, message: "intake-route.json: files must be an array" };
    }
    if (intakeDoc.base_sha !== undefined && intakeDoc.base_sha !== null && !isGitOid(intakeDoc.base_sha)) {
      throw { exitCode: 2, message: `intake-route.json: invalid base_sha ${JSON.stringify(intakeDoc.base_sha)}` };
    }
    if (
      intakeDoc.merge_base_sha !== undefined &&
      intakeDoc.merge_base_sha !== null &&
      !isGitOid(intakeDoc.merge_base_sha)
    ) {
      throw {
        exitCode: 2,
        message: `intake-route.json: invalid merge_base_sha ${JSON.stringify(intakeDoc.merge_base_sha)}`,
      };
    }
    if (opts.mode === "pr") {
      if (typeof intakeDoc.base_sha !== "string" || intakeDoc.base_sha.trim() === "") {
        throw { exitCode: 2, message: "intake-route.json: missing required base_sha for mode=\"pr\"" };
      }
      if (typeof intakeDoc.merge_base_sha !== "string" || intakeDoc.merge_base_sha.trim() === "") {
        throw { exitCode: 2, message: "intake-route.json: missing required merge_base_sha for mode=\"pr\"" };
      }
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
    if (
      refuteDoc.clean_receipt_spot_audits !== undefined &&
      !Array.isArray(refuteDoc.clean_receipt_spot_audits)
    ) {
      throw {
        exitCode: 2,
        message: "refutation-report.json: clean_receipt_spot_audits must be an array",
      };
    }
  }

  // Reconcile run_id consistency across ALL present artifacts that declare one (L-02 / ER-08)
  const runIdEntries = [
    ["pass0-inventory.json", inventory?.run_id],
    ["coverage-ledger.json", ledger?.run_id],
    ["findings-and-receipts.json", findingsDoc?.run_id],
    ["refutation-report.json", refuteDoc?.run_id],
    ["intake-route.json", intakeDoc?.run_id],
  ].filter(([, val]) => typeof val === "string" && val.trim() !== "");
  let resolvedRunId = runIdEntries.length > 0 ? runIdEntries[0][1] : `run-${liveHeadSha.slice(0, 8)}`;
  for (let i = 1; i < runIdEntries.length; i += 1) {
    const [label, val] = runIdEntries[i];
    // Allow synthetic merged-<sha> fallback when shards omitted run_id
    if (val !== resolvedRunId && !val.startsWith(`merged-${liveHeadSha.slice(0, 8)}`)) {
      if (resolvedRunId.startsWith(`merged-${liveHeadSha.slice(0, 8)}`)) {
        resolvedRunId = val;
      } else {
        throw {
          exitCode: 2,
          message: `run_id mismatch between ${runIdEntries[0][0]} ("${resolvedRunId}") and ${label} ("${val}")`,
        };
      }
    }
  }

  // Resolve base_sha & merge_base_sha early so --mode untangle fails closed with exit 2 if missing!
  let resolvedBaseSha = null;
  let diffBaseSha = null;
  if (opts.base !== undefined) {
    if (!isSafeGitRefInput(opts.base)) {
      throw {
        exitCode: 2,
        message: `Invalid --base ref "${opts.base}": must be non-empty and must not start with "-" or contain whitespace/NUL`,
      };
    }
    resolvedBaseSha = resolveCommitOid(repoDir, opts.base);
    if (!resolvedBaseSha) {
      throw { exitCode: 2, message: `Unable to resolve --base ref "${opts.base}"` };
    }
    diffBaseSha = resolveMergeBaseOid(repoDir, resolvedBaseSha, liveHeadSha);
    if (!diffBaseSha) {
      throw {
        exitCode: 2,
        message: `Unable to compute merge-base between --base "${opts.base}" (${resolvedBaseSha}) and HEAD (${liveHeadSha})`,
      };
    }
  } else {
    resolvedBaseSha = intakeDoc?.base_sha ?? inventory?.base_sha ?? null;
    diffBaseSha = intakeDoc?.merge_base_sha ?? inventory?.merge_base_sha ?? null;
    if (!diffBaseSha && resolvedBaseSha) {
      diffBaseSha = resolveMergeBaseOid(repoDir, resolvedBaseSha, liveHeadSha);
    }
  }

  // C-02 / A02: --mode untangle MUST have an explicit --base or pinned merge_base_sha!
  if (opts.mode === "untangle" && !diffBaseSha) {
    throw {
      exitCode: 2,
      message:
        '--mode untangle requires --base <ref> (or merge_base_sha pinned in run-dir artifacts) for Law T4 deletion reconciliation',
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

  // P0-04: In --mode pr, strictly reconcile intake-route.json base_sha, merge_base_sha, and files[] against live git diff!
  if (opts.mode === "pr" && intakeDoc && staleArtifacts.length === 0) {
    if (opts.base) {
      if (intakeDoc.base_sha !== resolvedBaseSha || intakeDoc.merge_base_sha !== diffBaseSha) {
        staleArtifacts.push({
          artifact: "intake-route.json",
          reason: "base_or_merge_base_mismatch",
          expected_base_sha: resolvedBaseSha,
          actual_base_sha: intakeDoc.base_sha ?? null,
          expected_merge_base_sha: diffBaseSha,
          actual_merge_base_sha: intakeDoc.merge_base_sha ?? null,
        });
      }
    } else if (intakeDoc.base_sha) {
      const liveMb = resolveMergeBaseOid(repoDir, intakeDoc.base_sha, liveHeadSha);
      if (!liveMb || liveMb !== intakeDoc.merge_base_sha) {
        staleArtifacts.push({
          artifact: "intake-route.json",
          reason: "merge_base_drift",
          expected_merge_base_sha: liveMb,
          actual_merge_base_sha: intakeDoc.merge_base_sha ?? null,
        });
      }
    }

    if (staleArtifacts.length === 0 && diffBaseSha) {
      const liveDiffPaths = collectLiveDiffPaths(repoDir, diffBaseSha, liveHeadSha);
      const intakePaths = new Set(intakeDoc.files.map((f) => (typeof f?.path === "string" ? f.path : "")).filter(Boolean));
      const missingInIntake = Array.from(liveDiffPaths).filter((p) => !intakePaths.has(p)).sort();
      const extraInIntake = Array.from(intakePaths).filter((p) => !liveDiffPaths.has(p)).sort();
      if (missingInIntake.length > 0 || extraInIntake.length > 0) {
        staleArtifacts.push({
          artifact: "intake-route.json",
          reason: "diff_files_mismatch",
          missing_in_intake: missingInIntake,
          extra_in_intake: extraInIntake,
        });
      }
    }
  }

  if (staleArtifacts.length > 0) {
    const out = {
      schema_version: "1.0",
      status: "STALE_REVIEW",
      exit_code: 3,
      stale_artifacts: staleArtifacts,
    };
    const stdoutText =
      opts.format === "json"
        ? `${JSON.stringify(out, null, 2)}\n`
        : `STALE_REVIEW: ${staleArtifacts.map((s) => s.artifact).join(", ")} mismatch live HEAD/tree/base diff\n`;
    return flushAndExit({ stdout: stdoutText }, 3);
  }

  // ER-01: In --mode pr, fail closed if pass0-inventory.json conflicts with intake-route.json's base-pinned policy!
  if (opts.mode === "pr" && intakeDoc && inventory) {
    if (
      inventory.release_status &&
      intakeDoc.release_status &&
      inventory.release_status !== intakeDoc.release_status
    ) {
      throw {
        exitCode: 2,
        message: `Conflicting release_status in PR mode: intake-route.json pinned "${intakeDoc.release_status}" (${intakeDoc.policy_source?.sha ?? intakeDoc.base_sha}) vs pass0-inventory.json "${inventory.release_status}" (${inventory.policy_source?.sha ?? "unknown"})`,
      };
    }
    if (
      inventory.base_sha &&
      intakeDoc.base_sha &&
      inventory.base_sha !== intakeDoc.base_sha
    ) {
      throw {
        exitCode: 2,
        message: `Conflicting base_sha in PR mode: intake-route.json "${intakeDoc.base_sha}" vs pass0-inventory.json "${inventory.base_sha}"`,
      };
    }
  }

  const { verifyAnchor, getBlobInfo } = createDiskAnchorVerifier(repoDir, liveHeadSha);
  const anchorAndVerdictErrors = [];
  const gateErrors = [];
  let anchorsRejected = 0;

  // Apply shard ledger updates with strict monotonic status rank lattice
  applyLedgerUpdatesMonotonic(ledger, ledgerUpdates, gateErrors);

  const premiseChecks = Array.isArray(findingsDoc.premise_checks) ? findingsDoc.premise_checks : [];
  const findings = Array.isArray(findingsDoc.findings) ? findingsDoc.findings : [];
  const cleanReceipts = Array.isArray(findingsDoc.clean_receipts) ? findingsDoc.clean_receipts : [];

  // 2. Verbatim disk anchor verification + required finding fields (ER09 / L-02 / M-04)
  for (const pc of premiseChecks) {
    if (!VALID_PREMISE_STATUSES.has(pc?.status)) {
      anchorAndVerdictErrors.push(
        `premise_checks[${pc?.premise_id ?? "?"}]: missing or invalid status ${JSON.stringify(pc?.status ?? null)} (expected CONFIRMED, REFUTED_STALE_DOC, or REFUTED_FALSE_PREMISE)`,
      );
    }
    const err = verifyAnchor(pc?.live_code_anchor, `premise_checks[${pc?.premise_id ?? "?"}]`);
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
    if (receiptById.has(cr.receipt_id)) {
      anchorAndVerdictErrors.push(
        `clean_receipt ${cr.receipt_id}: duplicate receipt_id in findings-and-receipts.json`,
      );
      continue;
    }
    receiptById.set(cr.receipt_id, cr);
    // P0-02: Reject pre-filled spot_audit_status in finder shards / findings-and-receipts.json!
    if (cr.spot_audit_status !== undefined && cr.spot_audit_status !== null) {
      anchorAndVerdictErrors.push(
        `clean_receipt ${cr.receipt_id}: pre-filled spot_audit_status (${JSON.stringify(cr.spot_audit_status)}) is forbidden in finder shards; independent spot-audit verdicts belong exclusively in refutation-report.json#clean_receipt_spot_audits[]`,
      );
    }
    const err = verifyAnchor(cr.guard_anchor, `clean_receipt ${cr.receipt_id} guard_anchor`);
    if (err) {
      anchorsRejected += 1;
      anchorAndVerdictErrors.push(err);
    }
    if (cr.secondary_guard_anchor !== undefined && cr.secondary_guard_anchor !== null) {
      const secErr = verifyAnchor(
        cr.secondary_guard_anchor,
        `clean_receipt ${cr.receipt_id} secondary_guard_anchor`,
      );
      if (secErr) {
        anchorsRejected += 1;
        anchorAndVerdictErrors.push(secErr);
      }
    }
    if (Array.isArray(cr.bilateral_anchors)) {
      for (let bi = 0; bi < cr.bilateral_anchors.length; bi += 1) {
        const biErr = verifyAnchor(
          cr.bilateral_anchors[bi],
          `clean_receipt ${cr.receipt_id} bilateral_anchors[${bi}]`,
        );
        if (biErr) {
          anchorsRejected += 1;
          anchorAndVerdictErrors.push(biErr);
        }
      }
    }
    if (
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
      if (v.blocking !== undefined && typeof v.blocking !== "boolean") {
        anchorAndVerdictErrors.push(
          `verdict ${v.finding_id}: UNVERIFIED_RUNTIME blocking field must be a boolean when provided`,
        );
      }
      unverifiedRuntimeProbes.push({
        finding_id: v.finding_id,
        reason: v.unverified_runtime_reason ?? null,
        recommended_dynamic_probe: v.recommended_dynamic_probe ?? null,
        expected_outcome:
          typeof v.expected_outcome === "string" && v.expected_outcome.trim().length > 0
            ? v.expected_outcome.trim()
            : v.recommended_dynamic_probe ?? null,
        blocking: typeof v.blocking === "boolean" ? v.blocking : true,
        anchors: Array.isArray(v.verifier_anchors) ? v.verifier_anchors : [],
        head_sha: liveHeadSha,
        owner_required:
          typeof v.owner_required === "string" && v.owner_required.trim().length > 0
            ? v.owner_required.trim()
            : "H1",
      });
    }

    if (v.sibling_sweep && typeof v.sibling_sweep === "object") {
      const ss = v.sibling_sweep;
      if (typeof ss.depth === "number" && (!Number.isInteger(ss.depth) || ss.depth < 0 || ss.depth > 1)) {
        anchorAndVerdictErrors.push(`verdict ${v.finding_id}: sibling_sweep.depth (${ss.depth}) must be integer 0 or 1`);
      }
      if (typeof ss.max_siblings === "number" && ss.max_siblings > 5) {
        anchorAndVerdictErrors.push(
          `verdict ${v.finding_id}: sibling_sweep.max_siblings (${ss.max_siblings}) exceeds max 5`,
        );
      }
      if (Array.isArray(ss.confirmed_siblings)) {
        if (
          ss.confirmed_siblings.length > 0 &&
          !(v.verdict === "CONFIRMED_EVIDENCE" && (v.final_severity === "P0" || v.final_severity === "P1"))
        ) {
          anchorAndVerdictErrors.push(
            `verdict ${v.finding_id}: sibling_sweep.confirmed_siblings is only valid on CONFIRMED_EVIDENCE P0/P1 verdicts (got ${v.verdict}/${v.final_severity ?? "null"})`,
          );
        }
        if (ss.confirmed_siblings.length > 5) {
          anchorAndVerdictErrors.push(
            `verdict ${v.finding_id}: sibling_sweep.confirmed_siblings (${ss.confirmed_siblings.length}) exceeds max 5`,
          );
        }
        // H-04: Validate anchors inside sibling_sweep.confirmed_siblings[]!
        for (let si = 0; si < ss.confirmed_siblings.length; si += 1) {
          const sib = ss.confirmed_siblings[si];
          const sibAnchors = [];
          if (sib && typeof sib === "object") {
            if (Array.isArray(sib.anchors) && sib.anchors.length > 0) {
              sibAnchors.push(...sib.anchors);
            } else if (sib.anchor && typeof sib.anchor === "object") {
              sibAnchors.push(sib.anchor);
            } else if ("path" in sib && "start_line" in sib) {
              sibAnchors.push(sib);
            }
          }
          if (sibAnchors.length === 0) {
            anchorsRejected += 1;
            anchorAndVerdictErrors.push(
              `verdict ${v.finding_id}: sibling_sweep.confirmed_siblings[${si}] requires at least 1 verifiable anchor`,
            );
          } else {
            for (let ai = 0; ai < sibAnchors.length; ai += 1) {
              const sibErr = verifyAnchor(
                sibAnchors[ai],
                `verdict ${v.finding_id} confirmed_siblings[${si}][${ai}]`,
              );
              if (sibErr) {
                anchorsRejected += 1;
                anchorAndVerdictErrors.push(sibErr);
              }
            }
          }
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
  // Derive strata from trusted ledger / intake-route rather than trusting worker-supplied flags (ER02 / C-03)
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

    let isHighPriority = MANDATORY_TIERS.has(cr.tier);
    let isSecOrConc = cr.security_or_concurrency === true;

    if (trustedUnit) {
      if (MANDATORY_TIERS.has(trustedUnit.tier)) {
        isHighPriority = true;
      }
      const lenses = new Set([
        ...(Array.isArray(trustedUnit.assigned_lenses) ? trustedUnit.assigned_lenses : []),
        ...(trustedUnit.assigned_lens ? [trustedUnit.assigned_lens] : []),
      ]);
      const unitScope = resolveExpectedUnitScope(trustedUnit, inventory);
      const highRiskSeamClass =
        trustedUnit.unit_kind === "seam" &&
        (unitScope.seamClass === "S2_auth_tenant_rls" ||
          unitScope.seamClass === "S4_async_outbox_webhooks" ||
          unitScope.seamClass === "S5_resilience_timeouts_budgets" ||
          /^seam:SEAM-(?:S2|S4|S5|ABI)/i.test(trustedUnit.unit_id) ||
          unitScope.files.some((p) => TRUST_BOUNDARY_RE.test(p)));
      const highRiskJourney =
        trustedUnit.unit_kind === "journey" &&
        ((unitScope.entryPoint && TRUST_BOUNDARY_RE.test(unitScope.entryPoint)) ||
          unitScope.files.some((p) => TRUST_BOUNDARY_RE.test(p)));

      if (
        trustedUnit.unit_kind === "specialist" ||
        highRiskSeamClass ||
        highRiskJourney ||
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

  // P0-02: Independent spot-audit verdicts MUST come exclusively from refutation-report.json#clean_receipt_spot_audits[]
  const spotAuditEntries = Array.isArray(refuteDoc?.clean_receipt_spot_audits)
    ? refuteDoc.clean_receipt_spot_audits
    : [];
  const spotAuditByReceiptId = new Map();
  for (let si = 0; si < spotAuditEntries.length; si += 1) {
    const entry = spotAuditEntries[si];
    if (!entry || typeof entry !== "object" || typeof entry.receipt_id !== "string" || !entry.receipt_id.trim()) {
      anchorAndVerdictErrors.push(`clean_receipt_spot_audits[${si}]: missing required receipt_id`);
      continue;
    }
    const rid = entry.receipt_id.trim();
    if (spotAuditByReceiptId.has(rid)) {
      anchorAndVerdictErrors.push(
        `clean_receipt_spot_audits[${rid}]: duplicate receipt_id in refutation-report.json`,
      );
      continue;
    }
    if (!receiptById.has(rid)) {
      anchorAndVerdictErrors.push(
        `clean_receipt_spot_audits[${rid}]: unknown receipt_id not present in findings-and-receipts.json`,
      );
      continue;
    }
    if (!VALID_SPOT_AUDIT_STATUSES.has(entry.spot_audit_status)) {
      anchorAndVerdictErrors.push(
        `clean_receipt_spot_audits[${rid}]: invalid spot_audit_status ${JSON.stringify(entry.spot_audit_status ?? null)} (expected VALID, SHALLOW_REJECTED, or INVALID)`,
      );
      continue;
    }
    if (Array.isArray(entry.verifier_anchors)) {
      for (let ai = 0; ai < entry.verifier_anchors.length; ai += 1) {
        const aErr = verifyAnchor(
          entry.verifier_anchors[ai],
          `clean_receipt_spot_audits[${rid}].verifier_anchors[${ai}]`,
        );
        if (aErr) {
          anchorsRejected += 1;
          anchorAndVerdictErrors.push(aErr);
        }
      }
    }
    spotAuditByReceiptId.set(rid, entry);
    if (entry.spot_audit_status === "SHALLOW_REJECTED" || entry.spot_audit_status === "INVALID") {
      shallowReceiptIds.add(rid);
      gateErrors.push(
        `clean_receipt ${rid}: independent spot-audit rejected receipt (status="${entry.spot_audit_status}")`,
      );
    }
  }

  if (selectedForSpotAudit.length > 0 && !refuteDoc) {
    gateErrors.push(
      `refutation-report.json with clean_receipt_spot_audits[] is required when ${selectedForSpotAudit.length} clean receipt(s) are selected for mandatory spot-audit`,
    );
  }

  for (const cr of selectedForSpotAudit) {
    const independentAudit = spotAuditByReceiptId.get(cr.receipt_id);
    if (independentAudit?.spot_audit_status === "VALID" && !shallowReceiptIds.has(cr.receipt_id)) {
      spotAuditedValidCount += 1;
    } else {
      spotAuditRequired.push(cr.receipt_id);
      if (!independentAudit || independentAudit.spot_audit_status !== "SHALLOW_REJECTED" && independentAudit.spot_audit_status !== "INVALID") {
        gateErrors.push(
          `clean_receipt ${cr.receipt_id}: selected for mandatory spot-audit (status="${independentAudit?.spot_audit_status ?? "MISSING"}" in refutation-report.json#clean_receipt_spot_audits[])`,
        );
      }
    }
  }

  // 5. Deletion Preservation Audit (Law T4) — reconcile against pinned Git diff!
  let deletionsRescued = 0;
  let invalidDeletionVerdicts = 0;
  let unretainedQuarantines = 0;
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
    if (del.verdict === "QUARANTINE_TIER2") {
      if (isShallowText(del.preservation_evidence)) {
        gateErrors.push(
          `deletion_preservation_audit[${del.deleted_item ?? del.path ?? "?"}]: QUARANTINE_TIER2 requires substantive preservation_evidence (deprecation/telemetry plan)`,
        );
      }
      // P0-03(a) / ER-02: Parse path::sym, path:sym, and bare sym + path uniformly and verify
      // retained symbol via declared-symbol extraction (NEVER matching comments like `// removed`).
      const { rawItem, targetFile, targetSym } = parseQuarantineTarget(del);
      const liveBlob = targetFile ? getBlobInfo(targetFile) : { ok: false, text: null };
      if (!liveBlob.ok) {
        unretainedQuarantines += 1;
        gateErrors.push(
          `deletion_preservation_audit: QUARANTINE_TIER2 target "${targetFile || rawItem}" is already absent at HEAD (quarantined surface must remain retained and deprecated)`,
        );
      } else if (targetSym) {
        const ext = extname(targetFile).toLowerCase();
        let symPresent = false;
        if (SUPPORTED_SYMBOL_EXTS.has(ext)) {
          const decls = extractDeclaredSymbolsFromBlob(targetFile, liveBlob.text ?? "");
          symPresent = decls.exportsSet.has(targetSym) || decls.tests.has(targetSym);
        } else {
          const strippedText = stripCommentsAndMultilineStrings(liveBlob.text ?? "", ext, {
            blankSingleLineStrings: true,
          });
          const escSym = targetSym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          symPresent = new RegExp(`\\b${escSym}\\b`).test(strippedText);
        }
        if (!symPresent) {
          unretainedQuarantines += 1;
          gateErrors.push(
            `deletion_preservation_audit: QUARANTINE_TIER2 symbol "${rawItem}" is not retained as an active declaration in "${targetFile}" at HEAD`,
          );
        }
      }
    }
  }

  const undeclaredDeletions = [];
  const isCleanT0Pr =
    opts.mode === "pr" &&
    intakeDoc?.tier === "T0" &&
    intakeDoc?.fast_exit_eligible === true &&
    (!Array.isArray(intakeDoc?.untrusted_diff_alerts) || intakeDoc.untrusted_diff_alerts.length === 0);

  let preservationEvaluated = false;
  if (diffBaseSha && !isCleanT0Pr) {
    preservationEvaluated = true;
    if (diffBaseSha !== liveHeadSha) {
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
        if (!isDeletionCovered(delSym.path, delSym.symbol, deletionAudit, delSym.oldPath)) {
          undeclaredDeletions.push(delSym.id);
          gateErrors.push(
            `deletion_preservation_audit: undeclared removed symbol/test "${delSym.id}" missing preservation verdict`,
          );
        }
      }
    }
  }

  // 6. Hard Coverage Ledger Gate & PR-Tier Completeness Gate (exit 6)
  let gateSummary = null;
  let requiredUnitsTotal = 0;
  let requiredUnitsInspected = 0;
  const combinedUnverifiedManifest = [];

  if (ledger && Array.isArray(ledger.units)) {
    // Reconcile pass0-inventory expected mandatory units AND their tiers/kinds against coverage-ledger (C-03(d))
    if (inventory) {
      const ledgerUnitMap = new Map(ledger.units.map((u) => [u.unit_id, u]));
      for (const h of Array.isArray(inventory.hotspots) ? inventory.hotspots : []) {
        if (!h?.path) continue;
        const expectedId = `file:${h.path}`;
        const lu = ledgerUnitMap.get(expectedId);
        if (!lu) {
          gateErrors.push(`coverage-ledger missing pass0-inventory hotspot unit "${expectedId}"`);
        } else if (lu.tier !== "T1_HOTSPOT" || lu.unit_kind !== "file") {
          gateErrors.push(
            `coverage-ledger unit "${expectedId}" tier/kind tampered (expected T1_HOTSPOT/file, got ${lu.tier}/${lu.unit_kind})`,
          );
        }
      }
      if (inventory.seam_manifest && typeof inventory.seam_manifest === "object") {
        for (const [k, list] of Object.entries(inventory.seam_manifest)) {
          if (!Array.isArray(list)) continue;
          for (const item of list) {
            const isAbi = k === "ABI_FFI_native_boundary";
            const expectedId = isAbi
              ? item?.specialist_unit_id ?? "specialist:ABI-FFI-01"
              : item?.seam_id
                ? `seam:${item.seam_id}`
                : null;
            if (!expectedId) continue;
            const lu = ledgerUnitMap.get(expectedId);
            const expTier = isAbi ? "SPECIALIST_MANDATORY" : "SEAM_MANDATORY";
            const expKind = isAbi ? "specialist" : "seam";
            if (!lu) {
              gateErrors.push(`coverage-ledger missing pass0-inventory mandatory unit "${expectedId}"`);
            } else if (lu.tier !== expTier || lu.unit_kind !== expKind) {
              gateErrors.push(
                `coverage-ledger unit "${expectedId}" tier/kind tampered (expected ${expTier}/${expKind}, got ${lu.tier}/${lu.unit_kind})`,
              );
            }
          }
        }
      }
      for (const vj of Array.isArray(inventory.vertical_journeys_suggested)
        ? inventory.vertical_journeys_suggested
        : []) {
        if (!vj?.journey_id) continue;
        const expectedId = `journey:${vj.journey_id}`;
        const lu = ledgerUnitMap.get(expectedId);
        if (!lu) {
          gateErrors.push(`coverage-ledger missing pass0-inventory journey unit "${expectedId}"`);
        } else if (lu.tier !== "JOURNEY_MANDATORY" || lu.unit_kind !== "journey") {
          gateErrors.push(
            `coverage-ledger unit "${expectedId}" tier/kind tampered (expected JOURNEY_MANDATORY/journey, got ${lu.tier}/${lu.unit_kind})`,
          );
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
    let inScopeUnitsCount = 0;

    const receiptOwnerById = new Map();
    const existingManifestById = new Map(
      (Array.isArray(ledger.unverified_scope_manifest) ? ledger.unverified_scope_manifest : []).map(
        (m) => [m.unit_id, m],
      ),
    );
    const updatedManifest = [];

    function validateBoundCleanReceiptsForUnit(u, rids, scope) {
      if (rids.length === 0 || !rids.every((rid) => receiptById.has(rid) && !shallowReceiptIds.has(rid))) {
        return { ok: false, reason: "missing_or_shallow" };
      }
      let boundOk = true;
      const anchorPaths = [];
      const unitFilePath =
        u.unit_kind === "file" && typeof u.unit_id === "string" && u.unit_id.startsWith("file:")
          ? u.unit_id.slice(5)
          : null;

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
        anchorPaths.push(...collectReceiptAnchorPaths(cr));
      }

      if (boundOk && !checkUnitAnchorCoverage(u, anchorPaths, scope, gateErrors, "clean_receipts")) {
        boundOk = false;
      }
      return { ok: boundOk, reason: boundOk ? null : "binding_failed" };
    }

    for (const u of ledger.units) {
      if (!VALID_UNIT_STATUSES.has(u.status)) {
        gateErrors.push(`coverage-ledger unit ${u.unit_id}: invalid status "${u.status}"`);
        continue;
      }

      if (u.tier !== "OUT_OF_SCOPE") inScopeUnitsCount += 1;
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

      const unitScope = resolveExpectedUnitScope(u, inventory);

      let unitValidlyInspected = false;
      if (u.status === "INSPECTED_FINDING") {
        const fids = Array.isArray(u.finding_ids) ? u.finding_ids : [];
        if (fids.length === 0 || !fids.every((fid) => findingById.has(fid))) {
          gateErrors.push(
            `coverage-ledger unit ${u.unit_id}: INSPECTED_FINDING requires valid finding_ids present on disk`,
          );
        } else {
          let boundOk = true;
          const findingAnchorPaths = [];
          let nonRefutedFindingsCount = 0;

          for (const fid of fids) {
            const f = findingById.get(fid);
            if (f.unit_id && f.unit_id !== u.unit_id) {
              boundOk = false;
              gateErrors.push(
                `coverage-ledger unit ${u.unit_id}: finding ${fid} belongs to "${f.unit_id}", not "${u.unit_id}"`,
              );
              continue;
            }
            if (Array.isArray(f.anchors)) {
              for (const a of f.anchors) {
                if (a?.path) findingAnchorPaths.push(a.path);
              }
            }
            const v = verdictByFinding.get(fid);
            if (v && Array.isArray(v.verifier_anchors)) {
              for (const a of v.verifier_anchors) {
                if (a?.path) findingAnchorPaths.push(a.path);
              }
            }
            if (!v || v.verdict !== "REFUTED_EVIDENCE") {
              nonRefutedFindingsCount += 1;
            }
          }

          if (boundOk && !checkUnitAnchorCoverage(u, findingAnchorPaths, unitScope, gateErrors, "findings")) {
            boundOk = false;
          }

          // C-03(c): If ALL findings credited to this unit were REFUTED_EVIDENCE, require a valid bound clean_receipt!
          if (boundOk && nonRefutedFindingsCount === 0) {
            const rids = Array.isArray(u.clean_receipt_ids) ? u.clean_receipt_ids : [];
            const crRes = validateBoundCleanReceiptsForUnit(u, rids, unitScope);
            if (!crRes.ok) {
              boundOk = false;
              gateErrors.push(
                `coverage-ledger unit ${u.unit_id}: all findings were REFUTED_EVIDENCE; requires a valid bound clean_receipt to close unit`,
              );
            }
          }

          if (boundOk) unitValidlyInspected = true;
        }
      } else if (u.status === "INSPECTED_CLEAN") {
        const rids = Array.isArray(u.clean_receipt_ids) ? u.clean_receipt_ids : [];
        const crRes = validateBoundCleanReceiptsForUnit(u, rids, unitScope);
        if (!crRes.ok) {
          if (crRes.reason === "missing_or_shallow") {
            gateErrors.push(
              `coverage-ledger unit ${u.unit_id}: INSPECTED_CLEAN requires valid non-shallow clean_receipt_ids on disk`,
            );
          }
        } else {
          unitValidlyInspected = true;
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

    // A01 / ER-10 / P0-04: Reject closure on a non-empty codebase with 0 mandatory/inspected units or 0 in-scope units
    if (opts.mode === "codebase" || opts.mode === "untangle") {
      if (
        inScopeUnitsCount > 0 &&
        requiredUnitsTotal === 0 &&
        !ledger.units.some((u) => u.status === "INSPECTED_CLEAN" || u.status === "INSPECTED_FINDING")
      ) {
        gateErrors.push(
          `coverage-ledger has ${inScopeUnitsCount} in-scope unit(s) but 0 mandatory/inspected units; cannot close with empty inspection`,
        );
      }
      if (inScopeUnitsCount === 0) {
        const liveTrackedCount = countLiveTrackedEntries(repoDir, liveTreeOid);
        if (liveTrackedCount > 0) {
          gateErrors.push(
            `coverage-ledger has 0 in-scope units (${ledger.units.length} total) on a non-empty repository (${liveTrackedCount} tracked file(s) at HEAD^{tree}); cannot emit 0/0 PASS`,
          );
        }
      }
      if (inventory && Array.isArray(inventory.slices)) {
        const ledgerUnitIds = new Set(ledger.units.map((u) => u.unit_id));
        for (const sl of inventory.slices) {
          if (!sl || !Array.isArray(sl.files)) continue;
          for (const slFile of sl.files) {
            const expectedId = `file:${slFile}`;
            if (!ledgerUnitIds.has(expectedId)) {
              gateErrors.push(`coverage-ledger missing pass0-inventory slice file unit "${expectedId}"`);
            }
          }
        }
      }
    }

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
    combinedUnverifiedManifest.push(...updatedManifest);
  }

  // PR-mode completeness gate (ER01 / ER-04): NEVER return PASS for T3 or uninspected changed files!
  let prGateSummary = null;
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
      // H-07 / ER-04: Large >20-file T3 PRs enforce a monotonic minimum inspection floor across non-doc files
      // even when 1+ runtime file is also present (adding a runtime file never drops the required floor!).
      if (prFiles.length > 20) {
        const nonDeletedNonDoc = prFiles.filter((f) => f.status !== "D" && !f.is_docs_only);
        if (nonDeletedNonDoc.length > 0) {
          const minRequired = Math.min(
            nonDeletedNonDoc.length,
            Math.max(5, Math.ceil(nonDeletedNonDoc.length * 0.25)),
          );
          if (requiredPrFiles.length < minRequired) {
            const seenReq = new Set(requiredPrFiles.map((f) => f.path));
            for (const cand of nonDeletedNonDoc) {
              if (requiredPrFiles.length >= minRequired) break;
              if (!seenReq.has(cand.path)) {
                seenReq.add(cand.path);
                requiredPrFiles.push(cand);
              }
            }
          }
        }
      }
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
    const inspectedPrPaths = new Set();
    let prInspected = 0;

    function isPrFileInspected(prFile) {
      const targetUnitId = `file:${prFile.path}`;
      const hasActiveFinding = findings.some((f) => {
        const v = verdictByFinding.get(f.finding_id);
        if (v && v.verdict === "REFUTED_EVIDENCE") return false;
        return (
          Array.isArray(f.anchors) &&
          f.anchors.some((a) => a?.path === prFile.path) &&
          (!f.unit_id || f.unit_id === targetUnitId || !f.unit_id.startsWith("file:"))
        );
      });
      if (hasActiveFinding) return true;
      const matchingReceipt = cleanReceipts.find(
        (cr) =>
          !shallowReceiptIds.has(cr.receipt_id) &&
          !usedPrReceiptIds.has(cr.receipt_id) &&
          cr.guard_anchor?.path === prFile.path &&
          (!cr.unit_id || cr.unit_id === targetUnitId),
      );
      if (matchingReceipt) {
        usedPrReceiptIds.add(matchingReceipt.receipt_id);
        return true;
      }
      return false;
    }

    for (const rf of requiredPrFiles) {
      if (isPrFileInspected(rf)) {
        inspectedPrPaths.add(rf.path);
        prInspected += 1;
      } else {
        gateErrors.push(
          `PR mode (${intakeDoc.tier}): required changed file "${rf.path}" lacks a grounded finding or bound clean_receipt`,
        );
      }
    }

    // Track any remaining changed PR files not inspected in unverified_scope_manifest (ER-04 / ER-09)
    const existingManifestIds = new Set(combinedUnverifiedManifest.map((m) => m.unit_id));
    for (const pf of prFiles) {
      if (pf.status === "D") continue;
      if (inspectedPrPaths.has(pf.path)) continue;
      if (isCleanT0Pr) continue;
      if (isPrFileInspected(pf)) {
        inspectedPrPaths.add(pf.path);
        continue;
      }
      const uid = `file:${pf.path}`;
      if (!existingManifestIds.has(uid)) {
        existingManifestIds.add(uid);
        combinedUnverifiedManifest.push({
          unit_id: uid,
          status: "UNVERIFIED_SCOPE",
          reason: `Changed PR file not inspected in PR ${intakeDoc.tier} pass`,
        });
      }
    }

    const prPassed =
      anchorAndVerdictErrors.length === 0 &&
      gateErrors.length === 0 &&
      prInspected === requiredPrFiles.length;
    prGateSummary = {
      pr_tier: intakeDoc.tier,
      changed_files_total: prFiles.length,
      required_files_total: requiredPrFiles.length,
      required_files_inspected: prInspected,
      uninspected_changed_files: prFiles.filter((f) => f.status !== "D" && !inspectedPrPaths.has(f.path)).length,
      gate_status: prPassed ? "PASS" : "BLOCKED",
    };

    if (!gateSummary) {
      requiredUnitsTotal = requiredPrFiles.length;
      requiredUnitsInspected = prInspected;
      gateSummary = prGateSummary;
    }
  }

  // P0-05: Validate and resolve refuter_context_isolated & refutation_mode (fail exit 6 in untangle if false!)
  const needsIndependentVerifier =
    findings.length > 0 ||
    selectedForSpotAudit.length > 0 ||
    (preservationEvaluated && deletionAudit.length > 0);
  let resolvedRefuterContextIsolated = null;
  let resolvedRefutationMode = "no_candidates";

  if (refuteDoc) {
    const rawIso = refuteDoc.refuter_context_isolated;
    if (rawIso !== undefined && rawIso !== null && typeof rawIso !== "boolean") {
      anchorAndVerdictErrors.push(
        `refutation-report.json: refuter_context_isolated must be boolean or null (got ${JSON.stringify(rawIso)})`,
      );
    } else if (rawIso === true) {
      resolvedRefuterContextIsolated = true;
      resolvedRefutationMode =
        typeof refuteDoc.refutation_mode === "string" && refuteDoc.refutation_mode.trim().length > 0
          ? refuteDoc.refutation_mode.trim()
          : "independent_fresh_context";
    } else if (rawIso === false) {
      resolvedRefuterContextIsolated = false;
      resolvedRefutationMode =
        typeof refuteDoc.refutation_mode === "string" && refuteDoc.refutation_mode.trim().length > 0
          ? refuteDoc.refutation_mode.trim()
          : "single_context_unisolated";
      if (opts.mode === "untangle") {
        gateErrors.push(
          "untangle mode requires independent fresh-context verification (refutation-report.json#refuter_context_isolated is false)",
        );
      }
    } else {
      // rawIso is undefined or null
      resolvedRefuterContextIsolated = null;
      if (opts.mode === "untangle") {
        resolvedRefutationMode =
          typeof refuteDoc.refutation_mode === "string" && refuteDoc.refutation_mode.trim().length > 0
            ? refuteDoc.refutation_mode.trim()
            : "unspecified_isolation";
        gateErrors.push(
          "untangle mode requires explicit refuter_context_isolated: true in refutation-report.json",
        );
      } else if (needsIndependentVerifier) {
        resolvedRefutationMode =
          typeof refuteDoc.refutation_mode === "string" && refuteDoc.refutation_mode.trim().length > 0
            ? refuteDoc.refutation_mode.trim()
            : "unspecified_isolation";
        anchorAndVerdictErrors.push(
          "refutation-report.json: refuter_context_isolated must be an explicit boolean (true or false) when findings, spot-audits, or deletion audits are present",
        );
      } else {
        resolvedRefutationMode =
          typeof refuteDoc.refutation_mode === "string" && refuteDoc.refutation_mode.trim().length > 0
            ? refuteDoc.refutation_mode.trim()
            : "no_candidates";
      }
    }
  } else {
    resolvedRefuterContextIsolated = null;
    resolvedRefutationMode = "no_candidates";
    if (opts.mode === "untangle") {
      gateErrors.push(
        "untangle mode requires refutation-report.json with refuter_context_isolated: true",
      );
    }
  }

  // 7. Write deterministic_counters into refutation-report.json & emit canonical handoff receipt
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
  } else if (exitCode === 0 && findings.length === 0 && selectedForSpotAudit.length === 0) {
    // ER-09: Represent absence of an independent refuter honestly (refuter_context_isolated: null, refutation_mode: "no_candidates")
    const minimalRefute = {
      schema_version: "1.0",
      artifact_type: "refutation-report",
      run_id: resolvedRunId,
      head_sha: liveHeadSha,
      head_tree_oid: liveTreeOid,
      refuter_context_isolated: null,
      refutation_mode: "no_candidates",
      verdicts: [],
      dismissal_audit_trail: [],
      deletion_preservation_audit: [],
      clean_receipt_spot_audits: [],
      deterministic_counters: deterministicCounters,
    };
    writeAtomic(refutePath, `${JSON.stringify(minimalRefute, null, 2)}\n`);
  }

  const blockingFindingsCount = confirmedBySev.P0 + confirmedBySev.P1;
  const hasPreservationError =
    invalidDeletionVerdicts > 0 ||
    deletionsRescued > 0 ||
    unretainedQuarantines > 0 ||
    undeclaredDeletions.length > 0 ||
    gateErrors.some(
      (e) => e.startsWith("deletion_preservation_audit:") || e.startsWith("deletion_preservation_audit["),
    );

  let preservationStatus;
  let preservationPassed;
  if (hasPreservationError) {
    preservationStatus = "FAILED";
    preservationPassed = false;
  } else if (isCleanT0Pr) {
    preservationStatus = "NOT_APPLICABLE_T0";
    preservationPassed = true;
  } else if (preservationEvaluated) {
    preservationStatus = "PASSED";
    preservationPassed = true;
  } else {
    preservationStatus = "NOT_EVALUATED";
    preservationPassed = null;
  }

  const nonFuncGates = evaluateNonFunctionalGates(inventory, findingsDoc, refuteDoc, liveHeadSha);

  // Resolve release_status & policy_source canonically for downstream ops-readiness / untangle-evolve consumers
  // ER-01: In PR mode, intake-route.json (pinned to trusted base_ref) takes strict precedence over standalone Pass 0!
  let resolvedReleaseStatus =
    opts.mode === "pr"
      ? intakeDoc?.release_status ?? inventory?.release_status ?? null
      : inventory?.release_status ?? intakeDoc?.release_status ?? null;
  let resolvedPolicySource =
    opts.mode === "pr"
      ? intakeDoc?.policy_source ?? inventory?.policy_source ?? ledger?.policy_source ?? null
      : inventory?.policy_source ?? ledger?.policy_source ?? intakeDoc?.policy_source ?? null;
  if (!resolvedReleaseStatus || !resolvedPolicySource) {
    const policyRefSha = resolvedBaseSha ?? liveHeadSha;
    const detected = detectReleaseStatus(repoDir, policyRefSha);
    if (!resolvedReleaseStatus && detected.contradictory) {
      invalidateStaleReceipt(runDir);
      throw {
        exitCode: 2,
        message: `Contradictory release_status declarations in AGENTS.md at ${policyRefSha}.`,
      };
    }
    if (!resolvedReleaseStatus) {
      resolvedReleaseStatus = detected.status;
    }
    if (!resolvedPolicySource) {
      resolvedPolicySource = {
        basis: resolvedBaseSha ? "base_ref" : "head_standalone",
        ref: opts.base ?? intakeDoc?.base_ref ?? inventory?.base_ref ?? "HEAD",
        sha: policyRefSha,
        merge_base_sha: diffBaseSha,
        path: detected.found ? "AGENTS.md" : null,
        defaulted_released: !detected.declared,
      };
    }
  }

  const migrationCompletenessPassed =
    opts.mode === "untangle"
      ? preservationPassed === true &&
        undeclaredDeletions.length === 0 &&
        deletionsRescued === 0 &&
        unretainedQuarantines === 0 &&
        requiredUnitsInspected === requiredUnitsTotal &&
        resolvedRefuterContextIsolated === true &&
        exitCode === 0
      : null;

  const receiptFindings = findings.map((f) => {
    const v = verdictByFinding.get(f.finding_id);
    return {
      finding_id: f.finding_id,
      unit_id: f.unit_id ?? null,
      invariant_id: f.invariant_id ?? null,
      verdict: v?.verdict ?? null,
      final_severity: v?.final_severity ?? null,
      claim_only_summary: f.claim_only_summary ?? null,
      anchors: Array.isArray(f.anchors) ? f.anchors : [],
      verifier_anchors: Array.isArray(v?.verifier_anchors) ? v.verifier_anchors : [],
    };
  });

  const output = {
    schema_version: "1.0",
    artifact_type: "pass3-gate-receipt",
    run_id: resolvedRunId,
    status,
    exit_code: exitCode,
    mode: opts.mode,
    head_sha: liveHeadSha,
    head_tree_oid: liveTreeOid,
    reviewed_sha: liveHeadSha,
    base_sha: resolvedBaseSha,
    merge_base_sha: diffBaseSha,
    release_status: resolvedReleaseStatus,
    policy_source: resolvedPolicySource,
    refuter_context_isolated: resolvedRefuterContextIsolated,
    refutation_mode: resolvedRefutationMode,
    unverified_scope_manifest: combinedUnverifiedManifest,
    preservation_passed: preservationPassed,
    preservation_status: preservationStatus,
    migration_completeness_passed: migrationCompletenessPassed,
    blocking_findings_count: blockingFindingsCount,
    findings: receiptFindings,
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
    ...(prGateSummary && gateSummary !== prGateSummary ? { pr_gate_summary: prGateSummary } : {}),
    spot_audit_required: spotAuditRequired,
    undeclared_deletions: undeclaredDeletions,
    anchor_and_verdict_errors: anchorAndVerdictErrors,
    gate_errors: gateErrors,
  };

  // A03 / ER-08: Persist pass3-gate-receipt.json ONLY on exitCode === 0; on any non-zero failure, ensure no stale PASS receipt remains!
  if (exitCode === 0) {
    writeAtomic(join(runDir, "pass3-gate-receipt.json"), `${JSON.stringify(output, null, 2)}\n`);
  } else {
    invalidateStaleReceipt(runDir);
  }

  const stdoutText =
    opts.format === "json"
      ? `${JSON.stringify(output, null, 2)}\n`
      : `status=${status} confirmed=${confirmedCount} blocking=${blockingFindingsCount} refuted=${refutedCount} unverified_runtime=${unverifiedRuntimeCount} preservation_status=${preservationStatus} preservation_passed=${preservationPassed} anchor_errors=${anchorAndVerdictErrors.length} gate_errors=${gateErrors.length}\n`;

  const stderrText =
    exitCode !== 0
      ? [...anchorAndVerdictErrors, ...gateErrors].map((err) => `ERROR: ${err}\n`).join("")
      : "";

  return flushAndExit({ stdout: stdoutText, stderr: stderrText }, exitCode);
}

try {
  main();
} catch (err) {
  if (err && typeof err === "object" && typeof err.exitCode === "number") {
    flushAndExit({ stderr: `ERROR: ${err.message}\n` }, err.exitCode);
  } else {
    flushAndExit({ stderr: `ERROR: ${err instanceof Error ? err.message : String(err)}\n` }, 1);
  }
}
