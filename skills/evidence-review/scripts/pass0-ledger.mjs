#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, posix, resolve } from "node:path";
import { parseArgs } from "node:util";

const HELP_TEXT = `Usage: pass0-ledger.mjs [options]

Execute deterministic Pass 0 (0 LLM tokens): pin HEAD and HEAD^{tree},
enumerate git-tracked files, classify out-of-scope artifacts, compute hotspots
(with automatic <50-commit cold-start fallback), mine S7 invisible co-change
seams, pack bounded slices, and initialize pass0-inventory.json +
coverage-ledger.json.

Options:
  --repo <dir>                   Git repository root (default: cwd)
  --base <ref>                   Optional base git ref (e.g. origin/main)
  --head-sha <ref>               Optional pinned commit ref/SHA (default: HEAD)
  --out-dir <dir>                Required output directory for artifacts
  --release-status <status>      Override release status: pre-release | released
  --max-slice-tokens <n>         Target max code tokens per slice (default: 25000)
  --hard-slice-cap <n>           Hard single-file cap flagging sub-slicing (default: 32000)
  --churn-days <n>               Lookback window in days anchored to HEAD (default: 90)
  --cochange-min-commits <n>     Minimum co-change commits for S7 seams (default: 5)
  --cochange-min-conf <f>        Minimum directional confidence for S7 (default: 0.35)
  --ignore-revs <file>           Optional git-blame-ignore-revs file
  --import-graph <json>          Optional static import graph JSON file
  --exclude-glob <glob>          Optional repeatable path glob to mark OUT_OF_SCOPE
  --require-clean                Exit 4 if working tree has uncommitted changes
  --format <json|text>           Output format on stdout (default: json)
  -h, --help                     Show this help message and exit 0

Exit codes:
  0  Success
  1  Runtime or git error
  2  Invalid CLI arguments or not a git repository
  4  Dirty working tree when --require-clean is set
`;

const GIT_ENV_LEAKS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"];

const LOCKFILE_NAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "poetry.lock",
  "uv.lock",
  "go.sum",
  "gemfile.lock",
  "composer.lock",
  "pipfile.lock",
]);

const BINARY_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".wasm",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".mp3",
  ".mp4",
  ".mov",
  ".sqlite",
  ".db",
]);

const TRUST_BOUNDARY_RE =
  /(?:^|\/)(?:auth|authz|authn|rbac|acl|tenant|rls|middleware|routes?|controllers?|handlers?|api|billing|invoice|payment|charge|ledger|migrations?|crypto|secrets?|webhooks?|outbox|queue|workers?|jobs?|serializers?|contracts?|schemas?|\.github\/workflows)(?:\/|\.|$)/i;

const ABI_FFI_PATH_RE =
  /(?:\.(?:h|hpp|hh|hxx|c|cc|cpp|cxx|def)$|(?:^|\/)(?:abi|ffi|bindgen|native|include)(?:\/|\.|$))/i;

const ABI_FFI_CONTENT_RE =
  /\bextern\s+"C"|#\[\s*(?:no_mangle|repr\s*\(\s*C\s*\))\s*\]|__declspec\s*\(\s*dllexport\s*\)|__attribute__\s*\(\s*\(\s*visibility\b|\bcgo\b/;

const ENTRYPOINT_RE =
  /(?:^|\/)(?:routes?|controllers?|handlers?|pages|app|cli|server|main|index)\b/i;

const JS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const STATIC_IMPORT_SUPPORTED_EXTS = new Set([...JS_EXTENSIONS, ".py", ".rs"]);
const CAT_FILE_BATCH_MAX_BYTES = 32 * 1024 * 1024;
const CAT_FILE_BATCH_MAX_ITEMS = 500;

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

function runGitBuffer(repoDir, args, { input = undefined } = {}) {
  return execFileSync("git", args, {
    cwd: repoDir,
    env: cleanEnv(),
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: [input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
  });
}

function readGitBlobsInBatches(repoDir, candidates, onBlob) {
  let idx = 0;
  while (idx < candidates.length) {
    const batch = [];
    let estBytes = 0;
    while (
      idx < candidates.length &&
      batch.length < CAT_FILE_BATCH_MAX_ITEMS &&
      (batch.length === 0 || estBytes + candidates[idx].size + 128 <= CAT_FILE_BATCH_MAX_BYTES)
    ) {
      batch.push(candidates[idx]);
      estBytes += candidates[idx].size + 128;
      idx += 1;
    }

    const input = `${batch.map((item) => item.oid).join("\n")}\n`;
    const buf = runGitBuffer(repoDir, ["cat-file", "--batch"], { input });

    let offset = 0;
    for (const item of batch) {
      const nl = buf.indexOf(0x0a, offset);
      if (nl === -1) {
        throw new Error(`Unexpected truncated git cat-file --batch header for ${item.path}`);
      }
      const header = buf.subarray(offset, nl).toString("utf8");
      const parts = header.split(" ");
      if (parts.length < 3 || parts[0] !== item.oid || parts[1] !== "blob") {
        throw new Error(`Unable to read committed blob ${item.oid} (${item.path}): ${header}`);
      }
      const byteLen = Number.parseInt(parts[2], 10);
      const contentStart = nl + 1;
      const contentEnd = contentStart + byteLen;
      if (!Number.isFinite(byteLen) || byteLen < 0 || contentEnd > buf.length) {
        throw new Error(`Unexpected truncated git cat-file --batch body for ${item.path}`);
      }
      onBlob(item, buf.subarray(contentStart, contentEnd));
      offset = contentEnd + 1;
    }
  }
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

function globToRegex(glob) {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "___DOUBLE_STAR___")
    .replace(/\*/g, "[^/]*")
    .replace(/___DOUBLE_STAR___/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`);
}

function detectReleaseStatus(repoDir, refForPolicy) {
  const res = runGit(repoDir, ["show", `${refForPolicy}:AGENTS.md`], { allowFail: true });
  if (!res.ok) {
    return { status: "released", found: false, declared: false, contradictory: false };
  }
  const text = res.stdout.replace(/\r\n/g, "\n");
  const declaredValues = new Set();

  // 1. Inline declaration: "Release status: pre-release" / "Release status — released"
  for (const m of text.matchAll(/release\s+status\s*[:—-]\s*`?(pre-release|released)`?(?![a-z0-9-])/gi)) {
    declaredValues.add(m[1].toLowerCase());
  }

  // 2. Markdown heading section: "## Release status\n\n`pre-release`" (with or without explanation/dash)
  const headingRe = /^#{1,6}\s+release\s+status\b[^\n]*$/gim;
  let hm = headingRe.exec(text);
  while (hm !== null) {
    const after = text.slice(hm.index + hm[0].length);
    const lines = after.split("\n");
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("#")) break;
      const valMatch = /^(?:[-*]\s*)?`?(pre-release|released)`?(?:\s*[—:.-]|\s*$)/i.exec(trimmed);
      if (valMatch) {
        declaredValues.add(valMatch[1].toLowerCase());
      }
      break;
    }
    hm = headingRe.exec(text);
  }

  // 3. Standalone lead line: "`pre-release` — ..."
  for (const m of text.matchAll(/^`?(pre-release|released)`?\s*[—-]/gim)) {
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

function classifyOutOfScope(relPath, rawBuf, excludeRegexes) {
  const lower = relPath.toLowerCase();
  const base = basename(lower);
  const ext = extname(lower);

  if (LOCKFILE_NAMES.has(base) || base.endsWith(".lock")) {
    return "LOCKFILE";
  }
  if (
    lower.startsWith("vendor/") ||
    lower.includes("/vendor/") ||
    lower.startsWith("node_modules/") ||
    lower.includes("/node_modules/") ||
    lower.startsWith("third_party/") ||
    lower.includes("/third_party/")
  ) {
    return "VENDORED";
  }
  if (
    lower.startsWith("dist/") ||
    lower.includes("/dist/") ||
    lower.startsWith("build/") ||
    lower.includes("/build/") ||
    lower.startsWith(".next/") ||
    lower.includes("/.next/") ||
    lower.startsWith("coverage/") ||
    lower.includes("/coverage/") ||
    base.includes(".min.") ||
    base.includes(".generated.") ||
    base.endsWith(".pb.go")
  ) {
    return "GENERATED";
  }
  if (BINARY_EXTS.has(ext)) {
    return "BINARY";
  }
  if (rawBuf && rawBuf.subarray(0, 4096).includes(0x00)) {
    return "BINARY";
  }
  for (const re of excludeRegexes) {
    if (re.test(relPath)) {
      return "EXCLUDED_GLOB";
    }
  }
  return null;
}

function computeComplexityDeficit(text, loc) {
  if (loc <= 0) return 0;
  const controlMatches =
    text.match(/\b(?:if|else|switch|case|for|while|catch|try|await|throw|return)\b|\?\s*[^:?]+\s*:|&&|\|\|/g) ??
    [];
  const density = controlMatches.length / Math.max(loc, 1);
  const sizeFactor = Math.min(1, loc / 400);
  const score = Math.min(1, Number((0.45 * sizeFactor + 0.55 * Math.min(1, density / 0.6)).toFixed(2)));
  return score;
}

function resolveJsImport(fromFile, spec, fileSet) {
  if (!spec.startsWith(".")) return null;
  const base = posix.normalize(posix.join(posix.dirname(fromFile), spec));
  if (fileSet.has(base)) return base;
  for (const ext of JS_EXTENSIONS) {
    if (fileSet.has(`${base}${ext}`)) return `${base}${ext}`;
  }
  // Support TS ESM imports referencing .js when file on disk is .ts
  if (base.endsWith(".js") || base.endsWith(".mjs") || base.endsWith(".cjs")) {
    const stem = base.replace(/\.(?:m|c)?js$/, "");
    for (const ext of JS_EXTENSIONS) {
      if (fileSet.has(`${stem}${ext}`)) return `${stem}${ext}`;
    }
  }
  for (const ext of JS_EXTENSIONS) {
    if (fileSet.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
  }
  return null;
}

function extractStaticImports(relPath, text, fileSet) {
  const ext = extname(relPath).toLowerCase();
  const targets = new Set();

  if (JS_EXTENSIONS.includes(ext)) {
    const re =
      /(?:import\s+(?:[\s\S]*?\s+from\s+)?|export\s+[\s\S]*?\s+from\s+|require\s*\(\s*|import\s*\(\s*)["']([^"'\n]+)["']/g;
    let m = re.exec(text);
    while (m !== null) {
      const resolved = resolveJsImport(relPath, m[1], fileSet);
      if (resolved && resolved !== relPath) targets.add(resolved);
      m = re.exec(text);
    }
  } else if (ext === ".py") {
    const re = /^\s*(?:from\s+([a-zA-Z0-9_.]+)\s+import|import\s+([a-zA-Z0-9_.]+))/gm;
    let m = re.exec(text);
    while (m !== null) {
      const mod = (m[1] ?? m[2] ?? "").replace(/^\.+/, "").replaceAll(".", "/");
      if (mod) {
        for (const cand of [`${mod}.py`, `${mod}/__init__.py`]) {
          if (fileSet.has(cand) && cand !== relPath) targets.add(cand);
        }
      }
      m = re.exec(text);
    }
  } else if (ext === ".rs") {
    const modRe = /^\s*(?:pub\s+)?mod\s+([a-zA-Z0-9_]+)\s*;/gm;
    let m = modRe.exec(text);
    while (m !== null) {
      const dir = posix.dirname(relPath);
      for (const cand of [posix.join(dir, `${m[1]}.rs`), posix.join(dir, m[1], "mod.rs")]) {
        const norm = posix.normalize(cand);
        if (fileSet.has(norm) && norm !== relPath) targets.add(norm);
      }
      m = modRe.exec(text);
    }
  }

  return Array.from(targets);
}

function findCyclicCoreNodes(nodes, adjMap) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const stack = [];
  const onStack = new Set();
  const cyclic = new Set();

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adjMap.get(v) ?? []) {
      if (w === v) cyclic.add(v);
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp = [];
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length >= 2) {
        for (const n of comp) cyclic.add(n);
      }
    }
  }

  for (const node of nodes) {
    if (!indices.has(node)) strongConnect(node);
  }
  return cyclic;
}

function parseIgnoreRevs(repoDir, headSha, explicitFile) {
  const ignored = new Set();
  let content = null;
  if (explicitFile) {
    const abs = resolve(explicitFile);
    if (existsSync(abs)) {
      content = readFileSync(abs, "utf8");
    }
  } else {
    const showRes = runGit(repoDir, ["show", `${headSha}:.git-blame-ignore-revs`], { allowFail: true });
    if (showRes.ok) {
      content = showRes.stdout;
    }
  }
  if (!content) return ignored;
  for (const rawLine of content.split(/\r?\n/)) {
    const clean = rawLine.replace(/#.*$/, "").trim();
    if (/^[0-9a-f]{7,64}$/i.test(clean)) {
      ignored.add(clean.toLowerCase());
    }
  }
  return ignored;
}

function loadExternalImportGraph(graphPath, adjMap, fileSet) {
  if (!graphPath) return;
  const raw = JSON.parse(readFileSync(resolve(graphPath), "utf8"));
  if (Array.isArray(raw?.edges)) {
    for (const pair of raw.edges) {
      if (Array.isArray(pair) && pair.length >= 2 && fileSet.has(pair[0]) && fileSet.has(pair[1])) {
        if (!adjMap.has(pair[0])) adjMap.set(pair[0], new Set());
        adjMap.get(pair[0]).add(pair[1]);
      }
    }
  } else if (raw && typeof raw === "object") {
    for (const [from, tos] of Object.entries(raw)) {
      if (!fileSet.has(from) || !Array.isArray(tos)) continue;
      if (!adjMap.has(from)) adjMap.set(from, new Set());
      for (const to of tos) {
        if (typeof to === "string" && fileSet.has(to)) adjMap.get(from).add(to);
      }
    }
  }
}

function parseGitHistory(repoDir, headSha, sinceEpoch, ignoredShas, inScopeSet) {
  const logRes = runGit(
    repoDir,
    [
      "-c",
      "core.quotepath=false",
      "log",
      "--no-renames",
      `--since=@${sinceEpoch}`,
      "--pretty=format:COMMIT\t%H\t%ae",
      "--numstat",
      headSha,
    ],
    { allowFail: true },
  );

  const fileChurn = new Map();
  const pairCounts = new Map();
  let windowCommitCount = 0;
  if (!logRes.ok || !logRes.stdout) {
    return { fileChurn, pairCounts, windowCommitCount };
  }

  let currentSha = null;
  let currentAuthor = "";
  let skipCommit = false;
  let commitFiles = [];

  function flushCommit() {
    if (!currentSha || skipCommit) return;
    windowCommitCount += 1;
    const unique = Array.from(new Set(commitFiles)).filter((f) => inScopeSet.has(f)).sort();
    if (unique.length >= 2 && unique.length <= 30) {
      for (let i = 0; i < unique.length; i += 1) {
        for (let j = i + 1; j < unique.length; j += 1) {
          const key = `${unique[i]}\0${unique[j]}`;
          pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
        }
      }
    }
  }

  for (const line of logRes.stdout.split("\n")) {
    if (line.startsWith("COMMIT\t")) {
      flushCommit();
      const parts = line.split("\t");
      currentSha = (parts[1] ?? "").toLowerCase();
      currentAuthor = (parts[2] ?? "").toLowerCase();
      skipCommit =
        ignoredShas.has(currentSha) ||
        Array.from(ignoredShas).some((prefix) => currentSha.startsWith(prefix));
      commitFiles = [];
      continue;
    }
    if (skipCommit || !line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const added = parts[0] === "-" ? 0 : Number.parseInt(parts[0], 10) || 0;
    const deleted = parts[1] === "-" ? 0 : Number.parseInt(parts[1], 10) || 0;
    const filePath = parts.slice(2).join("\t");
    if (!inScopeSet.has(filePath)) continue;

    commitFiles.push(filePath);
    let entry = fileChurn.get(filePath);
    if (!entry) {
      entry = { commits: 0, added: 0, deleted: 0, authors: new Map() };
      fileChurn.set(filePath, entry);
    }
    entry.commits += 1;
    entry.added += added;
    entry.deleted += deleted;
    entry.authors.set(currentAuthor, (entry.authors.get(currentAuthor) ?? 0) + 1);
  }
  flushCommit();

  return { fileChurn, pairCounts, windowCommitCount };
}

function computePinnedDiffStats(repoDir, mergeBaseSha, headSha) {
  const numstatRaw = runGit(repoDir, [
    "-c",
    "core.quotepath=false",
    "diff",
    "--numstat",
    "-z",
    mergeBaseSha,
    headSha,
  ]).stdout;
  const tokens = numstatRaw.split("\0");
  let addedTotal = 0;
  let deletedTotal = 0;
  const changedFiles = [];

  for (let i = 0; i < tokens.length; ) {
    const token = tokens[i];
    if (!token) break;
    const parts = token.split("\t");
    if (parts.length < 3) {
      i += 1;
      continue;
    }
    const added = parts[0] === "-" ? 0 : Number.parseInt(parts[0], 10) || 0;
    const deleted = parts[1] === "-" ? 0 : Number.parseInt(parts[1], 10) || 0;
    let relPath;
    if (parts[2] === "") {
      relPath = tokens[i + 2] ?? "";
      i += 3;
    } else {
      relPath = parts.slice(2).join("\t");
      i += 1;
    }
    addedTotal += added;
    deletedTotal += deleted;
    if (relPath) changedFiles.push({ path: relPath, added, deleted });
  }

  return {
    merge_base_sha: mergeBaseSha,
    head_sha: headSha,
    files_changed: changedFiles.length,
    total_added_lines: addedTotal,
    total_deleted_lines: deletedTotal,
    changed_files: changedFiles,
  };
}

function subsystemOf(relPath) {
  const parts = relPath.split("/");
  if (parts.length === 1) return "root";
  if (parts.length === 2) return parts[0];
  return `${parts[0]}-${parts[1]}`;
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "root";
}

function buildSeamManifest(fileInfos, s7Pairs) {
  const manifest = {
    S1_client_api: [],
    S2_auth_tenant_rls: [],
    S3_domain_storage_ddl: [],
    S4_async_outbox_webhooks: [],
    S5_resilience_timeouts_budgets: [],
    S6_config_secrets_iac_runtime: [],
    S7_invisible_cochange: s7Pairs,
    ABI_FFI_native_boundary: [],
  };

  const clientFiles = fileInfos.filter((f) => /(?:^|\/)(?:web|ui|client|frontend|consumers?)\//i.test(f.path));
  const apiFiles = fileInfos.filter((f) => /(?:^|\/)(?:api|routes?|contracts?|schemas?|serializers?)\//i.test(f.path));
  if (clientFiles.length > 0 && apiFiles.length > 0) {
    const sideA = clientFiles.slice(0, 6);
    const sideB = apiFiles.slice(0, 6);
    manifest.S1_client_api.push({
      seam_id: "SEAM-S1-01",
      side_a: sideA.map((f) => f.path),
      side_b: sideB.map((f) => f.path),
      est_code_tokens: [...sideA, ...sideB].reduce((acc, f) => acc + f.estTokens, 0),
    });
  }

  const authFiles = fileInfos.filter((f) => /(?:auth|rbac|acl|tenant|permission|middleware)/i.test(f.path));
  const rlsFiles = fileInfos.filter((f) => /(?:rls|policy|migrations?|\.sql$)/i.test(f.path));
  if (authFiles.length > 0) {
    const sideA = authFiles.slice(0, 6);
    const sideB = (rlsFiles.length > 0 ? rlsFiles : fileInfos.filter((f) => /(?:service|handler|route)/i.test(f.path)))
      .filter((f) => !sideA.some((a) => a.path === f.path))
      .slice(0, 6);
    if (sideB.length > 0) {
      manifest.S2_auth_tenant_rls.push({
        seam_id: "SEAM-S2-01",
        side_a: sideA.map((f) => f.path),
        side_b: sideB.map((f) => f.path),
        est_code_tokens: [...sideA, ...sideB].reduce((acc, f) => acc + f.estTokens, 0),
      });
    }
  }

  const ddlFiles = fileInfos.filter((f) => /(?:\.sql$|migrations?\/|schema\.prisma$|store|repo|db)/i.test(f.path));
  const domainFiles = fileInfos.filter((f) => /(?:service|domain|billing|invoice|order|pricing)/i.test(f.path));
  if (ddlFiles.length > 0 && domainFiles.length > 0) {
    const sideA = domainFiles.slice(0, 6);
    const sideB = ddlFiles.filter((f) => !sideA.some((a) => a.path === f.path)).slice(0, 6);
    if (sideB.length > 0) {
      manifest.S3_domain_storage_ddl.push({
        seam_id: "SEAM-S3-01",
        side_a: sideA.map((f) => f.path),
        side_b: sideB.map((f) => f.path),
        est_code_tokens: [...sideA, ...sideB].reduce((acc, f) => acc + f.estTokens, 0),
      });
    }
  }

  const asyncSideA = fileInfos.filter((f) => /(?:job|worker|queue|outbox|webhook|transport|event)/i.test(f.path));
  const asyncSideB = fileInfos.filter((f) => /(?:ledger|state-store|store|billing|payment|idempoten)/i.test(f.path));
  if (asyncSideA.length > 0 && asyncSideB.length > 0) {
    const sideA = asyncSideA.slice(0, 6);
    const sideB = asyncSideB.filter((f) => !sideA.some((a) => a.path === f.path)).slice(0, 6);
    if (sideB.length > 0) {
      manifest.S4_async_outbox_webhooks.push({
        seam_id: "SEAM-S4-01",
        side_a: sideA.map((f) => f.path),
        side_b: sideB.map((f) => f.path),
        est_code_tokens: [...sideA, ...sideB].reduce((acc, f) => acc + f.estTokens, 0),
      });
    }
  }

  const resilienceFiles = fileInfos.filter((f) => /(?:retry|timeout|backoff|circuit|rate-limit|client|http)/i.test(f.path));
  if (resilienceFiles.length >= 2) {
    const mid = Math.ceil(resilienceFiles.length / 2);
    const sideA = resilienceFiles.slice(0, Math.min(mid, 5));
    const sideB = resilienceFiles.slice(mid, mid + 5);
    manifest.S5_resilience_timeouts_budgets.push({
      seam_id: "SEAM-S5-01",
      side_a: sideA.map((f) => f.path),
      side_b: sideB.map((f) => f.path),
      est_code_tokens: [...sideA, ...sideB].reduce((acc, f) => acc + f.estTokens, 0),
    });
  }

  const iacFiles = fileInfos.filter((f) => /(?:\.github\/workflows\/|dockerfile|\.tf$|helm|k8s|config)/i.test(f.path));
  if (iacFiles.length > 0) {
    const sideA = iacFiles.slice(0, 6);
    const sideB = fileInfos
      .filter((f) => ENTRYPOINT_RE.test(f.path) && !sideA.some((a) => a.path === f.path))
      .slice(0, 4);
    if (sideB.length > 0) {
      manifest.S6_config_secrets_iac_runtime.push({
        seam_id: "SEAM-S6-01",
        side_a: sideA.map((f) => f.path),
        side_b: sideB.map((f) => f.path),
        est_code_tokens: [...sideA, ...sideB].reduce((acc, f) => acc + f.estTokens, 0),
      });
    }
  }

  const abiFiles = fileInfos.filter((f) => f.isAbiFfi);
  if (abiFiles.length > 0) {
    const headers = abiFiles.filter((f) => /\.(?:h|hpp|hh|hxx|def)$/i.test(f.path));
    const impls = abiFiles.filter((f) => !/\.(?:h|hpp|hh|hxx|def)$/i.test(f.path));
    const bounded = abiFiles.slice(0, 12);
    manifest.ABI_FFI_native_boundary.push({
      seam_id: "SEAM-ABI-01",
      specialist_unit_id: "specialist:ABI-FFI-01",
      headers: headers.slice(0, 6).map((f) => f.path),
      implementations: impls.slice(0, 6).map((f) => f.path),
      files: bounded.map((f) => f.path),
      est_code_tokens: bounded.reduce((acc, f) => acc + f.estTokens, 0),
    });
  }

  return manifest;
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      options: {
        repo: { type: "string" },
        base: { type: "string" },
        "head-sha": { type: "string" },
        head: { type: "string" },
        "out-dir": { type: "string" },
        "release-status": { type: "string" },
        "max-slice-tokens": { type: "string", default: "25000" },
        "hard-slice-cap": { type: "string", default: "32000" },
        "churn-days": { type: "string", default: "90" },
        "cochange-min-commits": { type: "string", default: "5" },
        "cochange-min-conf": { type: "string", default: "0.35" },
        "ignore-revs": { type: "string" },
        "import-graph": { type: "string" },
        "exclude-glob": { type: "string", multiple: true },
        "require-clean": { type: "boolean", default: false },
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

  if (!opts["out-dir"]) {
    process.stderr.write("ERROR: --out-dir <dir> is required.\n");
    process.exit(2);
  }
  if (opts.format !== "json" && opts.format !== "text") {
    process.stderr.write(`ERROR: Invalid --format "${opts.format}". Expected json or text.\n`);
    process.exit(2);
  }
  if (
    opts["release-status"] !== undefined &&
    opts["release-status"] !== "pre-release" &&
    opts["release-status"] !== "released"
  ) {
    process.stderr.write(
      `ERROR: Invalid --release-status "${opts["release-status"]}". Expected pre-release or released.\n`,
    );
    process.exit(2);
  }

  const maxSliceTokens = Number.parseInt(opts["max-slice-tokens"], 10);
  const hardSliceCap = Number.parseInt(opts["hard-slice-cap"], 10);
  const churnDays = Number.parseInt(opts["churn-days"], 10);
  const cochangeMinCommits = Number.parseInt(opts["cochange-min-commits"], 10);
  const cochangeMinConf = Number.parseFloat(opts["cochange-min-conf"]);

  if (
    !Number.isFinite(maxSliceTokens) ||
    maxSliceTokens <= 0 ||
    !Number.isFinite(hardSliceCap) ||
    hardSliceCap < maxSliceTokens ||
    !Number.isFinite(churnDays) ||
    churnDays <= 0 ||
    !Number.isFinite(cochangeMinCommits) ||
    cochangeMinCommits < 1 ||
    !Number.isFinite(cochangeMinConf) ||
    cochangeMinConf <= 0 ||
    cochangeMinConf > 1
  ) {
    process.stderr.write("ERROR: Invalid numeric threshold option.\n");
    process.exit(2);
  }

  const repoDir = resolve(opts.repo ?? process.cwd());
  const outDir = resolve(opts["out-dir"]);
  if (!existsSync(repoDir) || !statSync(repoDir).isDirectory()) {
    process.stderr.write(`ERROR: --repo directory does not exist: ${repoDir}\n`);
    process.exit(2);
  }

  const insideRes = runGit(repoDir, ["rev-parse", "--is-inside-work-tree"], { allowFail: true });
  if (!insideRes.ok || insideRes.stdout.trim() !== "true") {
    process.stderr.write(`ERROR: Not a git repository: ${repoDir}\n`);
    process.exit(2);
  }

  if (opts["require-clean"]) {
    const porcelain = runGit(repoDir, ["status", "--porcelain"]).stdout.trim();
    if (porcelain.length > 0) {
      process.stderr.write("ERROR: Working tree is dirty (--require-clean set).\n");
      process.exit(4);
    }
  }

  const requestedHeadRef = opts["head-sha"] ?? opts.head ?? "HEAD";
  const headRes = runGit(repoDir, ["rev-parse", "--verify", `${requestedHeadRef}^{commit}`], {
    allowFail: true,
  });
  if (!headRes.ok) {
    process.stderr.write(`ERROR: Unable to resolve pinned commit "${requestedHeadRef}".\n`);
    process.exit(2);
  }
  const headSha = headRes.stdout.trim();
  const treeRes = runGit(repoDir, ["rev-parse", "--verify", `${headSha}^{tree}`], { allowFail: true });
  if (!treeRes.ok) {
    process.stderr.write(`ERROR: Unable to resolve tree for pinned commit ${headSha}.\n`);
    process.exit(2);
  }
  const headTreeOid = treeRes.stdout.trim();

  let baseRef = opts.base ?? null;
  let baseSha = null;
  let mergeBaseSha = null;
  let diffStats = null;
  if (baseRef) {
    const bRes = runGit(repoDir, ["rev-parse", "--verify", `${baseRef}^{commit}`], { allowFail: true });
    if (!bRes.ok) {
      process.stderr.write(`ERROR: Unable to resolve --base ref "${baseRef}".\n`);
      process.exit(2);
    }
    baseSha = bRes.stdout.trim();
    const mbRes = runGit(repoDir, ["merge-base", baseSha, headSha], { allowFail: true });
    if (!mbRes.ok || !mbRes.stdout.trim()) {
      process.stderr.write(
        `ERROR: Unable to determine merge-base between --base "${baseRef}" (${baseSha}) and ${headSha}.\n`,
      );
      process.exit(2);
    }
    mergeBaseSha = mbRes.stdout.trim();
    diffStats = computePinnedDiffStats(repoDir, mergeBaseSha, headSha);
  }

  let releaseStatus;
  let policySource;
  if (opts["release-status"]) {
    releaseStatus = opts["release-status"];
    policySource = {
      basis: "cli_override",
      ref: baseRef ?? requestedHeadRef,
      sha: baseSha ?? headSha,
      merge_base_sha: mergeBaseSha,
      path: null,
      defaulted_released: false,
    };
  } else {
    // Read trusted policy from origin/<base> (baseSha) when --base is supplied, else pinned headSha
    const policyRefSha = baseSha ?? headSha;
    const detected = detectReleaseStatus(repoDir, policyRefSha);
    if (detected.contradictory) {
      process.stderr.write(
        `ERROR: Contradictory release_status declarations in AGENTS.md at ${policyRefSha}.\n`,
      );
      process.exit(2);
    }
    releaseStatus = detected.status;
    policySource = {
      basis: baseSha ? "base_ref" : "head_standalone",
      ref: baseRef ?? requestedHeadRef,
      sha: policyRefSha,
      merge_base_sha: mergeBaseSha,
      path: detected.found ? "AGENTS.md" : null,
      defaulted_released: !detected.declared,
    };
  }

  const repoCommitCountRaw = runGit(repoDir, ["rev-list", "--count", headSha]).stdout.trim();
  const repoCommitCount = Number.parseInt(repoCommitCountRaw, 10) || 0;

  const headEpochRaw = runGit(repoDir, ["show", "-s", "--format=%ct", headSha]).stdout.trim();
  const headEpoch = Number.parseInt(headEpochRaw, 10) || Math.floor(Date.now() / 1000);
  const sinceEpoch = Math.max(0, headEpoch - churnDays * 86400);

  // Enumerate committed tree strictly from pinned headTreeOid (zero working-tree / index reads!)
  const lsTreeRaw = runGit(repoDir, [
    "-c",
    "core.quotepath=false",
    "ls-tree",
    "-r",
    "-z",
    "-l",
    "--full-tree",
    headTreeOid,
  ]).stdout;
  const excludeRegexes = (opts["exclude-glob"] ?? []).map(globToRegex);

  const trackedEntries = [];
  for (const rawEntry of lsTreeRaw.split("\0")) {
    if (!rawEntry) continue;
    const tabIdx = rawEntry.indexOf("\t");
    if (tabIdx === -1) continue;
    const meta = rawEntry.slice(0, tabIdx).trim().split(/\s+/);
    if (meta.length < 4) continue;
    const [mode, type, oid, sizeStr] = meta;
    const relPath = rawEntry.slice(tabIdx + 1);
    const size = sizeStr === "-" ? 0 : Number.parseInt(sizeStr, 10) || 0;
    trackedEntries.push({ mode, type, oid, size, path: relPath });
  }
  trackedEntries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const inScopeFiles = [];
  const outOfScopeFiles = [];
  const blobCandidates = [];

  for (const entry of trackedEntries) {
    if (entry.mode === "120000") {
      outOfScopeFiles.push({ path: entry.path, reason: "SYMLINK" });
      continue;
    }
    if (entry.mode === "160000" || entry.type === "commit") {
      outOfScopeFiles.push({ path: entry.path, reason: "GITLINK_SUBMODULE" });
      continue;
    }
    if (entry.type !== "blob" || (entry.mode !== "100644" && entry.mode !== "100755")) {
      outOfScopeFiles.push({ path: entry.path, reason: "NON_REGULAR_OBJECT" });
      continue;
    }
    const pathOnlyReason = classifyOutOfScope(entry.path, null, excludeRegexes);
    if (pathOnlyReason) {
      outOfScopeFiles.push({ path: entry.path, reason: pathOnlyReason });
      continue;
    }
    blobCandidates.push(entry);
  }

  readGitBlobsInBatches(repoDir, blobCandidates, (entry, rawBuf) => {
    const oosReason = classifyOutOfScope(entry.path, rawBuf, excludeRegexes);
    if (oosReason) {
      outOfScopeFiles.push({ path: entry.path, reason: oosReason });
      return;
    }
    const text = rawBuf.toString("utf8");
    const loc = text.length === 0 ? 0 : text.replace(/\r\n/g, "\n").split("\n").length;
    const estTokens = Math.max(1, Math.ceil(rawBuf.length / 3.5));
    const complexityDeficit = computeComplexityDeficit(text, loc);
    const trustBoundary = TRUST_BOUNDARY_RE.test(entry.path);
    const isAbiFfi = ABI_FFI_PATH_RE.test(entry.path) || ABI_FFI_CONTENT_RE.test(text);
    inScopeFiles.push({
      path: entry.path,
      text,
      bytes: rawBuf.length,
      loc,
      estTokens,
      complexityDeficit,
      trustBoundary,
      isAbiFfi,
    });
  });

  const trackedFiles = trackedEntries.map((e) => e.path);
  const inScopeSet = new Set(inScopeFiles.map((f) => f.path));

  // Build static import graph + Tarjan SCC for cyclic core
  const adjMap = new Map();
  const fanInMap = new Map();
  for (const f of inScopeFiles) {
    const targets = extractStaticImports(f.path, f.text, inScopeSet);
    adjMap.set(f.path, new Set(targets));
  }
  loadExternalImportGraph(opts["import-graph"], adjMap, inScopeSet);
  for (const [, targets] of adjMap.entries()) {
    for (const target of targets) {
      fanInMap.set(target, (fanInMap.get(target) ?? 0) + 1);
    }
  }
  const cyclicCore = findCyclicCoreNodes(
    inScopeFiles.map((f) => f.path),
    adjMap,
  );

  // History churn + invisible co-change mining bounded to pinned headSha
  const ignoredShas = parseIgnoreRevs(repoDir, headSha, opts["ignore-revs"]);
  const { fileChurn, pairCounts, windowCommitCount } = parseGitHistory(
    repoDir,
    headSha,
    sinceEpoch,
    ignoredShas,
    inScopeSet,
  );
  const commitCount = windowCommitCount;
  const coldStartMode = windowCommitCount < 50;
  const hasExternalImportGraph = Boolean(opts["import-graph"]);

  const infoByPath = new Map(inScopeFiles.map((f) => [f.path, f]));
  const s7Pairs = [];
  let s7Idx = 0;
  for (const [pairKey, coCount] of pairCounts.entries()) {
    if (coCount < cochangeMinCommits) continue;
    const [fileA, fileB] = pairKey.split("\0");
    const hasStaticEdge =
      (adjMap.get(fileA)?.has(fileB) ?? false) || (adjMap.get(fileB)?.has(fileA) ?? false);
    if (hasStaticEdge) continue;

    const countA = fileChurn.get(fileA)?.commits ?? coCount;
    const countB = fileChurn.get(fileB)?.commits ?? coCount;
    const conf = Number((coCount / Math.max(1, Math.min(countA, countB))).toFixed(2));
    if (conf < cochangeMinConf) continue;

    const langSupported =
      hasExternalImportGraph ||
      (STATIC_IMPORT_SUPPORTED_EXTS.has(extname(fileA).toLowerCase()) &&
        STATIC_IMPORT_SUPPORTED_EXTS.has(extname(fileB).toLowerCase()));

    s7Idx += 1;
    const estTokens = (infoByPath.get(fileA)?.estTokens ?? 0) + (infoByPath.get(fileB)?.estTokens ?? 0);
    s7Pairs.push({
      seam_id: `SEAM-S7-${String(s7Idx).padStart(2, "0")}`,
      file_a: fileA,
      file_b: fileB,
      co_change_commits: coCount,
      confidence: conf,
      static_import_edge: langSupported ? false : "unknown",
      est_code_tokens: estTokens,
    });
  }
  s7Pairs.sort((a, b) => b.co_change_commits - a.co_change_commits || b.confidence - a.confidence);
  s7Pairs.forEach((p, idx) => {
    p.seam_id = `SEAM-S7-${String(idx + 1).padStart(2, "0")}`;
  });

  // Score and tier every in-scope file
  const scoredFiles = inScopeFiles.map((f) => {
    const ch = fileChurn.get(f.path) ?? { commits: 0, added: 0, deleted: 0, authors: new Map() };
    const relativeChurn = Number(((ch.added + ch.deleted) / Math.max(f.loc, 1)).toFixed(2));
    const totalAuthorCommits = Array.from(ch.authors.values()).reduce((a, b) => a + b, 0);
    let minorContributors = 0;
    for (const c of ch.authors.values()) {
      if (totalAuthorCommits > 0 && c / totalAuthorCommits < 0.05) minorContributors += 1;
    }
    const minorRatio =
      ch.authors.size > 0 ? Number((minorContributors / ch.authors.size).toFixed(2)) : 0;
    const inCyclic = cyclicCore.has(f.path);
    const fanIn = fanInMap.get(f.path) ?? 0;

    let priorityScore;
    let coldStartReason = null;
    if (coldStartMode) {
      const reasons = [];
      if (f.trustBoundary) reasons.push("trust_boundary_ingress");
      if (inCyclic) reasons.push("in_cyclic_core");
      if (fanIn >= 2) reasons.push(`high_fan_in:${fanIn}`);
      if (f.complexityDeficit >= 0.5) reasons.push("high_complexity");
      if (ch.commits >= 2) reasons.push(`recent_commits:${ch.commits}`);
      coldStartReason = reasons.length > 0 ? reasons.join(",") : null;
      priorityScore =
        (f.trustBoundary ? 4.0 : 0) +
        (inCyclic ? 2.5 : 0) +
        Math.min(3.0, fanIn * 0.75) +
        f.complexityDeficit * 2.0 +
        Math.min(2.0, ch.commits * 0.35);
    } else {
      priorityScore =
        (relativeChurn + ch.commits * 0.15) * (1 + f.complexityDeficit) +
        (f.trustBoundary ? 2.5 : 0) +
        (inCyclic ? 2.0 : 0);
    }

    return {
      ...f,
      commits90d: ch.commits,
      relativeChurn,
      minorRatio,
      inCyclic,
      fanIn,
      priorityScore,
      coldStartReason,
      tier: "T2_ACTIVE",
      sliceId: null,
    };
  });

  const totalInScopeLoc = inScopeFiles.reduce((acc, f) => acc + f.loc, 0);
  const scaleProfile =
    totalInScopeLoc < 15000 ? "small" : totalInScopeLoc <= 150000 ? "medium" : "large";
  const t1SelectionRatio = scaleProfile === "large" ? 0.15 : 0.25;

  scoredFiles.sort((a, b) => b.priorityScore - a.priorityScore || a.path.localeCompare(b.path));
  const t1TargetCount = Math.max(1, Math.ceil(scoredFiles.length * t1SelectionRatio));
  for (let i = 0; i < scoredFiles.length; i += 1) {
    const f = scoredFiles[i];
    if (f.trustBoundary || f.inCyclic || f.isAbiFfi || (i < t1TargetCount && f.priorityScore > 0.5)) {
      f.tier = "T1_HOTSPOT";
    } else if (f.commits90d === 0 && !f.trustBoundary && !f.inCyclic && !f.isAbiFfi && f.fanIn === 0) {
      f.tier = "T3_COLD";
    } else {
      f.tier = "T2_ACTIVE";
    }
  }

  // Bin-pack slices strictly <= maxSliceTokens
  const groups = new Map();
  for (const f of scoredFiles) {
    const sub = subsystemOf(f.path);
    const key = `${f.tier}::${sub}`;
    if (!groups.has(key)) groups.set(key, { tier: f.tier, sub, files: [] });
    groups.get(key).files.push(f);
  }

  const tierOrder = { T1_HOTSPOT: 0, T2_ACTIVE: 1, T3_COLD: 2 };
  const sortedGroups = Array.from(groups.values()).sort(
    (a, b) => tierOrder[a.tier] - tierOrder[b.tier] || a.sub.localeCompare(b.sub),
  );

  const slices = [];
  let sliceCounter = 0;

  function emitSlice(tier, sub, files, oversized) {
    sliceCounter += 1;
    const sliceId = `SL-${String(sliceCounter).padStart(2, "0")}-${slugify(sub)}`;
    const totalLoc = files.reduce((acc, f) => acc + f.loc, 0);
    const estCodeTokens = files.reduce((acc, f) => acc + f.estTokens, 0);
    const maxChurn = Math.max(...files.map((f) => f.relativeChurn));
    const maxComplex = Math.max(...files.map((f) => f.complexityDeficit));
    const hasCyclic = files.some((f) => f.inCyclic);
    const hasTrust = files.some((f) => f.trustBoundary);
    const maxMinor = Math.max(...files.map((f) => f.minorRatio));

    const lenses = ["L3-L4-arch-design"];
    if (hasTrust || files.some((f) => /(?:job|worker|queue|retry|lock|outbox|ledger|store|db)/i.test(f.path))) {
      lenses.unshift("L1-L2-systems");
    }
    if (hasTrust) {
      lenses.push("security-diff");
    }
    if (files.some((f) => f.isAbiFfi)) {
      lenses.push("abi-ffi");
    }

    for (const f of files) {
      f.sliceId = sliceId;
    }

    slices.push({
      slice_id: sliceId,
      tier,
      files: files.map((f) => f.path),
      file_count: files.length,
      total_loc: totalLoc,
      est_code_tokens: estCodeTokens,
      oversized_subslice_required: oversized,
      recommended_lenses: lenses,
      order_shuffled_passes: tier === "T1_HOTSPOT" && hasTrust ? 2 : 1,
      risk_signals: {
        relative_churn_90d: maxChurn,
        complexity_health_deficit: maxComplex,
        in_cyclic_core: hasCyclic,
        trust_boundary_ingress: hasTrust,
        minor_contributor_ratio: maxMinor,
      },
    });
  }

  for (const grp of sortedGroups) {
    let bucket = [];
    let bucketTokens = 0;
    for (const f of grp.files) {
      if (f.estTokens > hardSliceCap) {
        if (bucket.length > 0) {
          emitSlice(grp.tier, grp.sub, bucket, false);
          bucket = [];
          bucketTokens = 0;
        }
        emitSlice(grp.tier, grp.sub, [f], true);
        continue;
      }
      if (f.estTokens > maxSliceTokens) {
        if (bucket.length > 0) {
          emitSlice(grp.tier, grp.sub, bucket, false);
          bucket = [];
          bucketTokens = 0;
        }
        emitSlice(grp.tier, grp.sub, [f], false);
        continue;
      }
      if (bucket.length > 0 && bucketTokens + f.estTokens > maxSliceTokens) {
        emitSlice(grp.tier, grp.sub, bucket, false);
        bucket = [];
        bucketTokens = 0;
      }
      bucket.push(f);
      bucketTokens += f.estTokens;
    }
    if (bucket.length > 0) {
      emitSlice(grp.tier, grp.sub, bucket, false);
    }
  }

  const hotspots = scoredFiles
    .filter((f) => f.tier === "T1_HOTSPOT")
    .map((f) => ({
      path: f.path,
      tier: f.tier,
      slice_id: f.sliceId,
      commits_90d: f.commits90d,
      relative_churn: f.relativeChurn,
      loc: f.loc,
      in_cyclic_core: f.inCyclic,
      cold_start_reason: f.coldStartReason,
    }));

  const verticalJourneys = scoredFiles
    .filter((f) => ENTRYPOINT_RE.test(f.path))
    .slice(0, 7)
    .map((f, idx) => ({
      journey_id: `VJ-${String(idx + 1).padStart(2, "0")}`,
      name: `Entry flow via ${f.path}`,
      entry_point: f.path,
      trace_evidence_ref: null,
    }));

  const seamManifest = buildSeamManifest(scoredFiles, s7Pairs);

  // Merge untrusted_diff_alerts from intake-route.json if present for same head_sha
  let untrustedDiffAlerts = [];
  const existingIntakePath = join(outDir, "intake-route.json");
  if (existsSync(existingIntakePath)) {
    try {
      const intake = JSON.parse(readFileSync(existingIntakePath, "utf8"));
      if (intake?.head_sha === headSha && Array.isArray(intake.untrusted_diff_alerts)) {
        untrustedDiffAlerts = intake.untrusted_diff_alerts;
      }
    } catch {
      // Ignore unrelated/corrupt intake file
    }
  }

  const now = new Date();
  const stamp = now.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const runId = `${stamp}-${headSha.slice(0, 8)}`;

  const inventory = {
    schema_version: "1.0",
    artifact_type: "pass0-inventory",
    run_id: runId,
    generated_at_utc: now.toISOString(),
    repo_root_basename: basename(repoDir),
    head_sha: headSha,
    head_tree_oid: headTreeOid,
    base_ref: baseRef,
    base_sha: baseSha,
    merge_base_sha: mergeBaseSha,
    release_status: releaseStatus,
    policy_source: policySource,
    diff_stats: diffStats,
    repo_stats: {
      tracked_files: trackedFiles.length,
      in_scope_files: inScopeFiles.length,
      out_of_scope_files: outOfScopeFiles.length,
      total_in_scope_loc: totalInScopeLoc,
      commit_count_analyzed: commitCount,
      total_repo_commits: repoCommitCount,
      cold_start_mode: coldStartMode,
      scale_profile: scaleProfile,
      t1_selection_ratio: t1SelectionRatio,
      import_graph_coverage: hasExternalImportGraph ? "external_graph" : "builtin_js_ts_py_rs",
    },
    v0_tool_runs: [],
    untrusted_diff_alerts: untrustedDiffAlerts,
    slices,
    hotspots,
    vertical_journeys_suggested: verticalJourneys,
    seam_manifest: seamManifest,
  };

  // Build coverage-ledger.json
  const units = [];
  for (const f of scoredFiles) {
    units.push({
      unit_id: `file:${f.path}`,
      unit_kind: "file",
      tier: f.tier,
      slice_id: f.sliceId,
      assigned_lens: null,
      status: "UNASSIGNED",
      lines_read: `0/${f.loc}`,
      finding_ids: [],
      clean_receipt_ids: [],
      reason: null,
      updated_by_worker: null,
    });
  }

  const unverifiedScopeManifest = [];
  for (const oos of outOfScopeFiles) {
    const unitId = `file:${oos.path}`;
    units.push({
      unit_id: unitId,
      unit_kind: "file",
      tier: "OUT_OF_SCOPE",
      slice_id: null,
      assigned_lens: null,
      status: "OUT_OF_SCOPE",
      lines_read: "0/0",
      finding_ids: [],
      clean_receipt_ids: [],
      reason: oos.reason,
      updated_by_worker: "pass0-ledger.mjs",
    });
    unverifiedScopeManifest.push({
      unit_id: unitId,
      status: "OUT_OF_SCOPE",
      reason: oos.reason,
    });
  }

  let seamsTotal = 0;
  let specialistsTotal = 0;
  for (const [seamClass, seamList] of Object.entries(seamManifest)) {
    if (seamClass === "ABI_FFI_native_boundary") {
      for (const abi of seamList) {
        specialistsTotal += 1;
        units.push({
          unit_id: abi.specialist_unit_id,
          unit_kind: "specialist",
          tier: "SPECIALIST_MANDATORY",
          specialist_domain: "abi_ffi",
          files: abi.files,
          slice_id: null,
          assigned_lens: "abi-ffi",
          status: "UNASSIGNED",
          lines_read: null,
          finding_ids: [],
          clean_receipt_ids: [],
          reason: null,
          updated_by_worker: null,
        });
      }
      continue;
    }
    for (const seam of seamList) {
      seamsTotal += 1;
      units.push({
        unit_id: `seam:${seam.seam_id}`,
        unit_kind: "seam",
        tier: "SEAM_MANDATORY",
        slice_id: null,
        assigned_lens: null,
        status: "UNASSIGNED",
        lines_read: null,
        finding_ids: [],
        clean_receipt_ids: [],
        reason: null,
        updated_by_worker: null,
      });
    }
  }

  for (const vj of verticalJourneys) {
    units.push({
      unit_id: `journey:${vj.journey_id}`,
      unit_kind: "journey",
      tier: "JOURNEY_MANDATORY",
      slice_id: null,
      assigned_lens: null,
      status: "UNASSIGNED",
      lines_read: null,
      finding_ids: [],
      clean_receipt_ids: [],
      reason: null,
      updated_by_worker: null,
    });
  }

  const t1Total = scoredFiles.filter((f) => f.tier === "T1_HOTSPOT").length;
  const journeysTotal = verticalJourneys.length;

  const ledger = {
    schema_version: "1.0",
    artifact_type: "coverage-ledger",
    run_id: runId,
    head_sha: headSha,
    head_tree_oid: headTreeOid,
    policy_source: policySource,
    units,
    unverified_scope_manifest: unverifiedScopeManifest,
    gate_summary: {
      t1_total: t1Total,
      t1_inspected: 0,
      seams_total: seamsTotal,
      seams_inspected: 0,
      journeys_total: journeysTotal,
      journeys_inspected: 0,
      specialists_total: specialistsTotal,
      specialists_inspected: 0,
      deferred_cold: 0,
      out_of_scope: outOfScopeFiles.length,
      unverified_scope: 0,
      gate_status:
        t1Total === 0 && seamsTotal === 0 && journeysTotal === 0 && specialistsTotal === 0
          ? "PASS"
          : "BLOCKED",
    },
  };

  const inventoryPath = join(outDir, "pass0-inventory.json");
  const ledgerPath = join(outDir, "coverage-ledger.json");
  writeAtomic(inventoryPath, `${JSON.stringify(inventory, null, 2)}\n`);
  writeAtomic(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);

  const summary = {
    schema_version: "1.0",
    run_id: runId,
    head_sha: headSha,
    head_tree_oid: headTreeOid,
    release_status: releaseStatus,
    policy_source: policySource,
    scale_profile: scaleProfile,
    cold_start_mode: coldStartMode,
    inventory_path: inventoryPath,
    coverage_ledger_path: ledgerPath,
    counts: {
      tracked_files: trackedFiles.length,
      in_scope_files: inScopeFiles.length,
      out_of_scope_files: outOfScopeFiles.length,
      slices: slices.length,
      t1_hotspots: t1Total,
      seams_total: seamsTotal,
      specialists_total: specialistsTotal,
      s7_invisible_cochange: s7Pairs.length,
      journeys_total: journeysTotal,
    },
  };

  if (opts.format === "json") {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    process.stdout.write(
      `run=${runId} scale=${scaleProfile} cold_start=${coldStartMode} release=${releaseStatus} slices=${slices.length} t1=${t1Total} seams=${seamsTotal} s7=${s7Pairs.length}\n`,
    );
  }
}

try {
  main();
} catch (err) {
  process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
