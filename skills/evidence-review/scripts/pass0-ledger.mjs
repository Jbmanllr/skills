#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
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
  --intake <file>                Optional intake-route.json (auto-loaded from --out-dir if present)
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

const SAFE_GIT_DIFF_ARGS = [
  "-c",
  "core.quotepath=false",
  "-c",
  "diff.external=",
  "-c",
  "core.fsmonitor=false",
];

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

const ABI_FFI_NATIVE_EXTS = new Set([
  ".h",
  ".hpp",
  ".hh",
  ".hxx",
  ".c",
  ".cc",
  ".cpp",
  ".cxx",
  ".def",
]);

const ABI_FFI_PATH_HINT_RE = /(?:^|\/)(?:abi|ffi|bindgen|native|include)(?:\/|\.|$)/i;

const ABI_FFI_SOURCE_EXTS = new Set([
  ".rs",
  ".go",
  ".c",
  ".cc",
  ".cpp",
  ".cxx",
  ".h",
  ".hpp",
  ".hh",
  ".hxx",
  ".def",
  ".py",
  ".zig",
  ".swift",
  ".m",
  ".mm",
  ".cs",
  ".java",
  ".kt",
]);

const ABI_FFI_CONTENT_RE =
  /\bextern\s+"(?:C|C-unwind|system|system-unwind|stdcall|cdecl|fastcall|win64|sysv64)"|#\[\s*(?:unsafe\s*\(\s*)?(?:no_mangle|export_name\b|link_section\b)|#\[\s*repr\s*\(\s*C\b|__declspec\s*\(\s*dllexport\s*\)|__attribute__\s*\(\s*\(\s*visibility\b|\bimport\s+"C"|\bimport\s*\([^)]*"C"|^\/\/\s*#cgo\b|\bcgo\b|\b(?:import\s+(?:ctypes|cffi)|from\s+(?:ctypes|cffi)\b|ctypes\.|cffi\.)/m;

const ENTRYPOINT_RE =
  /(?:^|\/)(?:routes?|controllers?|handlers?|pages|app|cli|server|main|index)\b/i;

const JS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const STATIC_IMPORT_SUPPORTED_EXTS = new Set([...JS_EXTENSIONS, ".py", ".rs"]);
const CAT_FILE_BATCH_MAX_BYTES = 32 * 1024 * 1024;
const CAT_FILE_BATCH_MAX_ITEMS = 500;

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

function runGitBuffer(repoDir, args, { input = undefined } = {}) {
  return execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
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

function canonicalizeMaybeMissing(targetPath) {
  const abs = resolve(targetPath);
  const tail = [];
  let cur = abs;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) return abs;
    tail.unshift(basename(cur));
    cur = parent;
  }
  return join(canonicalRealpath(cur), ...tail);
}

function assertConfinedOutDir(repoDir, outDir, outputFilenames) {
  const repoReal = canonicalRealpath(repoDir);
  const outCanonical = canonicalizeMaybeMissing(outDir);
  if (!isSameOrContains(repoReal, outCanonical)) return;

  const relOut = toPosix(relative(repoReal, outCanonical));
  if (relOut === "") {
    throw { exitCode: 2, message: "--out-dir must not be the repository root itself." };
  }
  const ignRes = runGit(repoDir, ["check-ignore", "-q", "--no-index", "--", relOut], { allowFail: true });
  if (!ignRes.ok) {
    throw {
      exitCode: 2,
      message: `--out-dir inside repository must be gitignored (got "${relOut}").`,
    };
  }
  for (const name of outputFilenames) {
    const relTarget = posix.join(relOut, name);
    const trackedRes = runGit(repoDir, ["ls-files", "--error-unmatch", "--", relTarget], {
      allowFail: true,
    });
    if (trackedRes.ok) {
      throw {
        exitCode: 2,
        message: `Refusing to overwrite git-tracked artifact path "${relTarget}" inside --out-dir.`,
      };
    }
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

function globToRegex(glob) {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "___DOUBLE_STAR___")
    .replace(/\*/g, "[^/]*")
    .replace(/___DOUBLE_STAR___/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`);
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

  // 1. Markdown heading section: "## Release status" (accepts plain, backticked, bold/italic)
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

  // 2. Inline declaration outside fenced code blocks & inline backtick examples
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

function stripCStyleComments(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        out += text[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i < text.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      out += q;
      i += 1;
      while (i < text.length && text[i] !== q) {
        if (text[i] === "\\" && i + 1 < text.length) {
          out += text[i] + text[i + 1];
          i += 2;
          continue;
        }
        if (q !== "`" && text[i] === "\n") break;
        out += text[i];
        i += 1;
      }
      if (i < text.length && text[i] === q) {
        out += q;
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function stripPythonComments(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "#") {
      while (i < text.length && text[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && text[i + 1] === ch && text[i + 2] === ch) {
      const q = ch;
      out += q + q + q;
      i += 3;
      while (i < text.length && !(text[i] === q && text[i + 1] === q && text[i + 2] === q)) {
        if (text[i] === "\\" && i + 1 < text.length) {
          out += text[i] + text[i + 1];
          i += 2;
          continue;
        }
        out += text[i];
        i += 1;
      }
      if (i + 2 < text.length) {
        out += q + q + q;
        i += 3;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      out += q;
      i += 1;
      while (i < text.length && text[i] !== q && text[i] !== "\n") {
        if (text[i] === "\\" && i + 1 < text.length) {
          out += text[i] + text[i + 1];
          i += 2;
          continue;
        }
        out += text[i];
        i += 1;
      }
      if (i < text.length && text[i] === q) {
        out += q;
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function resolvePythonCandidates(baseDir, modParts, fileSet, relPath, targets) {
  if (modParts.length === 0) return;
  const joined = baseDir && baseDir !== "." ? posix.join(baseDir, ...modParts) : posix.join(...modParts);
  const norm = posix.normalize(joined);
  for (const cand of [`${norm}.py`, `${norm}/__init__.py`]) {
    if (fileSet.has(cand) && cand !== relPath) {
      targets.add(cand);
    }
  }
}

function inferRustCrateSrcRoot(relPath, fileSet) {
  let cur = posix.dirname(relPath);
  while (cur && cur !== ".") {
    if (fileSet.has(posix.join(cur, "lib.rs")) || fileSet.has(posix.join(cur, "main.rs"))) {
      return cur;
    }
    const parent = posix.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  if (fileSet.has("lib.rs") || fileSet.has("main.rs")) return ".";

  // Fallback when lib.rs/main.rs isn't present in a minimal crate fixture: nearest ancestor "src" dir
  const segs = relPath.split("/");
  for (let idx = segs.length - 2; idx >= 0; idx -= 1) {
    if (segs[idx] === "src") {
      return segs.slice(0, idx + 1).join("/");
    }
  }
  return posix.dirname(relPath);
}

function expandRustUseTree(tree) {
  const trimmed = tree.trim();
  if (!trimmed) return [];
  const braceIdx = trimmed.indexOf("{");
  if (braceIdx === -1) {
    const clean = trimmed.replace(/\s+as\s+[A-Za-z0-9_]+$/i, "").trim();
    return clean ? [clean] : [];
  }
  const closeIdx = trimmed.lastIndexOf("}");
  if (closeIdx <= braceIdx) return [];
  const prefix = trimmed.slice(0, braceIdx).trim();
  const inner = trimmed.slice(braceIdx + 1, closeIdx);
  const results = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    if (ch === "," && depth === 0) {
      for (const item of expandRustUseTree(cur)) {
        results.push(item === "self" ? prefix.replace(/::$/, "") : `${prefix}${item}`);
      }
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) {
    for (const item of expandRustUseTree(cur)) {
      results.push(item === "self" ? prefix.replace(/::$/, "") : `${prefix}${item}`);
    }
  }
  return results;
}

function resolveRustModulePath(baseDir, segs, fileSet, relPath, targets) {
  for (let len = segs.length; len >= 1; len -= 1) {
    const sub = segs.slice(0, len);
    const joined = baseDir && baseDir !== "." ? posix.join(baseDir, ...sub) : posix.join(...sub);
    const norm = posix.normalize(joined);
    for (const cand of [`${norm}.rs`, `${norm}/mod.rs`]) {
      if (fileSet.has(cand) && cand !== relPath) {
        targets.add(cand);
        return;
      }
    }
  }
}

function extractStaticImports(relPath, text, fileSet) {
  const ext = extname(relPath).toLowerCase();
  const targets = new Set();

  if (JS_EXTENSIONS.includes(ext)) {
    const clean = stripCStyleComments(text);
    const re =
      /(?:import\s+(?:(?:type\s+)?(?:[A-Za-z0-9_$*,\s]+|\{[^;{}]*\})\s+from\s+)?|export\s+(?:type\s+)?(?:\*(?:\s+as\s+[A-Za-z0-9_$]+)?|\{[^;{}]*\})\s+from\s+|require\s*\(\s*|import\s*\(\s*)["']([^"'\n]+)["']/g;
    let m = re.exec(clean);
    while (m !== null) {
      const resolved = resolveJsImport(relPath, m[1], fileSet);
      if (resolved && resolved !== relPath) targets.add(resolved);
      m = re.exec(clean);
    }
  } else if (ext === ".py") {
    const clean = stripPythonComments(text);
    const fromRe = /^\s*from\s+(\.*)((?:[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*)?)\s+import\s+([^\n;#]+)/gm;
    let m = fromRe.exec(clean);
    while (m !== null) {
      const dots = m[1] ?? "";
      const modStr = m[2] ?? "";
      const importedRaw = (m[3] ?? "").replace(/[()]/g, "");
      const importedNames = importedRaw
        .split(",")
        .map((s) => s.trim().split(/\s+as\s+/i)[0]?.trim())
        .filter((s) => s && s !== "*");

      if (dots.length > 0) {
        let baseDir = posix.dirname(relPath);
        let hopsUp = dots.length - 1;
        while (hopsUp > 0 && baseDir && baseDir !== ".") {
          baseDir = posix.dirname(baseDir);
          hopsUp -= 1;
        }
        const modParts = modStr ? modStr.split(".") : [];
        if (modParts.length > 0) {
          resolvePythonCandidates(baseDir, modParts, fileSet, relPath, targets);
          for (const imp of importedNames) {
            resolvePythonCandidates(baseDir, [...modParts, imp], fileSet, relPath, targets);
          }
        } else {
          for (const imp of importedNames) {
            resolvePythonCandidates(baseDir, [imp], fileSet, relPath, targets);
          }
        }
      } else if (modStr) {
        const modParts = modStr.split(".");
        for (const rootDir of [".", "src", "lib"]) {
          resolvePythonCandidates(rootDir, modParts, fileSet, relPath, targets);
          for (const imp of importedNames) {
            resolvePythonCandidates(rootDir, [...modParts, imp], fileSet, relPath, targets);
          }
        }
      }
      m = fromRe.exec(clean);
    }

    const importRe = /^\s*import\s+([a-zA-Z0-9_.,\s]+?)(?:\s+as\s+[a-zA-Z0-9_]+)?\s*$/gm;
    let im = importRe.exec(clean);
    while (im !== null) {
      for (const rawMod of im[1].split(",")) {
        const modStr = rawMod.trim().split(/\s+as\s+/i)[0]?.trim();
        if (!modStr) continue;
        const modParts = modStr.split(".");
        for (const rootDir of [".", "src", "lib"]) {
          resolvePythonCandidates(rootDir, modParts, fileSet, relPath, targets);
        }
      }
      im = importRe.exec(clean);
    }
  } else if (ext === ".rs") {
    const clean = stripCStyleComments(text);
    const dir = posix.dirname(relPath);
    const baseName = posix.basename(relPath, ".rs");
    const isModRoot = baseName === "lib" || baseName === "main" || baseName === "mod";
    const childDir = isModRoot ? dir : posix.join(dir, baseName);
    const crateSrcRoot = inferRustCrateSrcRoot(relPath, fileSet);

    const modRe = /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+([a-zA-Z0-9_]+)\s*;/gm;
    let m = modRe.exec(clean);
    while (m !== null) {
      for (const searchDir of [dir, childDir]) {
        for (const cand of [posix.join(searchDir, `${m[1]}.rs`), posix.join(searchDir, m[1], "mod.rs")]) {
          const norm = posix.normalize(cand);
          if (fileSet.has(norm) && norm !== relPath) targets.add(norm);
        }
      }
      m = modRe.exec(clean);
    }

    const useRe = /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?use\s+([^;]+);/gm;
    let um = useRe.exec(clean);
    while (um !== null) {
      for (const expanded of expandRustUseTree(um[1])) {
        const parts = expanded.split("::").map((s) => s.trim()).filter(Boolean);
        if (parts.length < 2) continue;
        if (parts[0] === "crate") {
          resolveRustModulePath(crateSrcRoot, parts.slice(1), fileSet, relPath, targets);
        } else if (parts[0] === "super") {
          let superDir = isModRoot ? posix.dirname(dir) : dir;
          let idx = 1;
          while (parts[idx] === "super" && superDir && superDir !== ".") {
            superDir = posix.dirname(superDir);
            idx += 1;
          }
          resolveRustModulePath(superDir, parts.slice(idx), fileSet, relPath, targets);
        } else if (parts[0] === "self") {
          resolveRustModulePath(childDir, parts.slice(1), fileSet, relPath, targets);
        }
      }
      um = useRe.exec(clean);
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
      ...SAFE_GIT_DIFF_ARGS,
      "log",
      "--no-merges",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--no-renames",
      `--since=@${sinceEpoch}`,
      "--pretty=tformat:COMMIT\t%H\t%ae",
      "--numstat",
      "-z",
      headSha,
    ],
    { allowFail: true },
  );

  const fileChurn = new Map();
  const pairCounts = new Map();
  let windowCommitCount = 0;
  if (!logRes.ok) {
    return {
      fileChurn,
      pairCounts,
      windowCommitCount,
      historyReadError: logRes.stderr.trim() || "git log --numstat failed",
    };
  }
  if (!logRes.stdout) {
    return { fileChurn, pairCounts, windowCommitCount, historyReadError: null };
  }

  let currentSha = null;
  let currentAuthor = "";
  let skipCommit = false;
  let commitFiles = [];

  function flushCommit() {
    if (!currentSha || skipCommit) return;
    const unique = Array.from(new Set(commitFiles)).filter((f) => inScopeSet.has(f)).sort();
    if (unique.length === 0) return;
    windowCommitCount += 1;
    if (unique.length >= 2 && unique.length <= 30) {
      for (let i = 0; i < unique.length; i += 1) {
        for (let j = i + 1; j < unique.length; j += 1) {
          const key = `${unique[i]}\0${unique[j]}`;
          pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
        }
      }
    }
  }

  function recordNumstat(rec) {
    if (skipCommit || !rec) return;
    const parts = rec.split("\t");
    if (parts.length < 3) return;
    const added = parts[0] === "-" ? 0 : Number.parseInt(parts[0], 10) || 0;
    const deleted = parts[1] === "-" ? 0 : Number.parseInt(parts[1], 10) || 0;
    const filePath = toPosix(parts.slice(2).join("\t"));
    if (!inScopeSet.has(filePath)) return;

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

  // With `git log --pretty=tformat:COMMIT\t%H\t%ae --numstat -z`:
  // NUL separates each commit+numstat entry; a commit header is followed by `\n` before its first numstat entry.
  for (const rawTok of logRes.stdout.split("\0")) {
    const tok = rawTok.replace(/^\n+/, "");
    if (!tok) continue;
    if (tok.startsWith("COMMIT\t")) {
      const nlIdx = tok.indexOf("\n");
      const headerLine = nlIdx === -1 ? tok : tok.slice(0, nlIdx);
      const tail = nlIdx === -1 ? "" : tok.slice(nlIdx + 1).replace(/^\n+/, "");
      flushCommit();
      const parts = headerLine.split("\t");
      currentSha = (parts[1] ?? "").toLowerCase();
      currentAuthor = (parts[2] ?? "").toLowerCase();
      skipCommit =
        ignoredShas.has(currentSha) ||
        Array.from(ignoredShas).some((prefix) => currentSha.startsWith(prefix));
      commitFiles = [];
      if (tail) {
        recordNumstat(tail);
      }
      continue;
    }
    recordNumstat(tok);
  }
  flushCommit();

  return { fileChurn, pairCounts, windowCommitCount, historyReadError: null };
}

function computePinnedDiffStats(repoDir, mergeBaseSha, headSha) {
  const numstatRaw = runGit(repoDir, [
    ...SAFE_GIT_DIFF_ARGS,
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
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

function packBilateralSeams(prefix, sideAAll, sideBAll, maxSliceTokens) {
  // C05 / H-06: Partition overlapping files cleanly without starving either side!
  const setA = new Set(sideAAll.map((f) => f.path));
  const setB = new Set(sideBAll.map((f) => f.path));
  const onlyA = sideAAll.filter((f) => !setB.has(f.path));
  const onlyB = sideBAll.filter((f) => !setA.has(f.path));
  const both = sideAAll.filter((f) => setB.has(f.path));

  let effA;
  let effB;
  if (onlyA.length > 0 && onlyB.length > 0) {
    effA = onlyA;
    effB = [...onlyB, ...both];
  } else if (onlyA.length > 0 && both.length > 0) {
    effA = onlyA;
    effB = both;
  } else if (onlyB.length > 0 && both.length > 0) {
    effA = both;
    effB = onlyB;
  } else if (both.length >= 2) {
    const mid = Math.ceil(both.length / 2);
    effA = both.slice(0, mid);
    effB = both.slice(mid);
  } else {
    return [];
  }

  const seams = [];
  let idxA = 0;
  let idxB = 0;
  let partNum = 0;

  while (idxA < effA.length || idxB < effB.length) {
    partNum += 1;
    const chunkA = [];
    const chunkB = [];
    let tokens = 0;

    // Seed with at least 1 file from each side (wrapping if one side is shorter)
    const firstA = effA[idxA < effA.length ? idxA : effA.length - 1];
    const firstB = effB[idxB < effB.length ? idxB : effB.length - 1];
    chunkA.push(firstA);
    chunkB.push(firstB);
    tokens = firstA.estTokens + firstB.estTokens;
    if (idxA < effA.length) idxA += 1;
    if (idxB < effB.length) idxB += 1;

    const oversized = tokens > maxSliceTokens;
    if (!oversized) {
      while (chunkA.length < 6 || chunkB.length < 6) {
        let added = false;
        if (idxA < effA.length && chunkA.length < 6 && tokens + effA[idxA].estTokens <= maxSliceTokens) {
          chunkA.push(effA[idxA]);
          tokens += effA[idxA].estTokens;
          idxA += 1;
          added = true;
        }
        if (
          idxB < effB.length &&
          chunkB.length < 6 &&
          tokens + effB[idxB].estTokens <= maxSliceTokens
        ) {
          chunkB.push(effB[idxB]);
          tokens += effB[idxB].estTokens;
          idxB += 1;
          added = true;
        }
        if (!added) break;
      }
    }

    seams.push({
      seam_id: `${prefix}-${String(partNum).padStart(2, "0")}`,
      side_a: chunkA.map((f) => f.path),
      side_b: chunkB.map((f) => f.path),
      est_code_tokens: tokens,
      oversized_subslice_required: oversized,
    });

    if (idxA >= effA.length && idxB >= effB.length) break;
    if (partNum >= 20) break;
  }

  return seams;
}

function buildSeamManifest(fileInfos, s7Pairs, maxSliceTokens) {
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
  manifest.S1_client_api = packBilateralSeams("SEAM-S1", clientFiles, apiFiles, maxSliceTokens);

  const rlsFiles = fileInfos.filter((f) => /(?:rls|policy|migrations?|\.sql$)/i.test(f.path));
  const authFiles = fileInfos.filter(
    (f) =>
      /(?:auth|rbac|acl|tenant|permission|middleware)/i.test(f.path) &&
      !/(?:\.sql$|(?:^|\/)migrations?\/)/i.test(f.path),
  );
  if (authFiles.length > 0) {
    const sideB = rlsFiles.length > 0 ? rlsFiles : fileInfos.filter((f) => /(?:service|handler|route)/i.test(f.path));
    manifest.S2_auth_tenant_rls = packBilateralSeams("SEAM-S2", authFiles, sideB, maxSliceTokens);
  }

  const ddlFiles = fileInfos.filter((f) => /(?:\.sql$|migrations?\/|schema\.prisma$|store|repo|db)/i.test(f.path));
  const domainFiles = fileInfos.filter((f) => /(?:service|domain|billing|invoice|order|pricing)/i.test(f.path));
  manifest.S3_domain_storage_ddl = packBilateralSeams("SEAM-S3", domainFiles, ddlFiles, maxSliceTokens);

  const asyncSideA = fileInfos.filter((f) => /(?:job|worker|queue|outbox|webhook|transport|event)/i.test(f.path));
  const asyncSideB = fileInfos.filter((f) => /(?:ledger|state-store|store|billing|payment|idempoten)/i.test(f.path));
  manifest.S4_async_outbox_webhooks = packBilateralSeams("SEAM-S4", asyncSideA, asyncSideB, maxSliceTokens);

  // S5: Separate outer callers/gateways/routes/jobs (side_a) from inner HTTP/RPC/retry/timeout clients (side_b)
  const s5InnerClients = fileInfos.filter((f) =>
    /(?:retry|timeout|backoff|circuit|rate-limit|client|http|fetch|grpc|rpc|transport|pool)/i.test(f.path),
  );
  if (s5InnerClients.length > 0) {
    const innerSet = new Set(s5InnerClients.map((f) => f.path));
    const s5OuterCallers = fileInfos.filter(
      (f) =>
        !innerSet.has(f.path) &&
        /(?:^|\/)(?:routes?|controllers?|handlers?|gateway|api|scheduler|jobs?|workers?|server|app|service|cli)/i.test(
          f.path,
        ),
    );
    if (s5OuterCallers.length > 0) {
      manifest.S5_resilience_timeouts_budgets = packBilateralSeams(
        "SEAM-S5",
        s5OuterCallers,
        s5InnerClients,
        maxSliceTokens,
      );
    } else if (s5InnerClients.length >= 2) {
      const mid = Math.ceil(s5InnerClients.length / 2);
      manifest.S5_resilience_timeouts_budgets = packBilateralSeams(
        "SEAM-S5",
        s5InnerClients.slice(0, mid),
        s5InnerClients.slice(mid),
        maxSliceTokens,
      );
    }
  }

  const iacFiles = fileInfos.filter((f) => /(?:\.github\/workflows\/|dockerfile|\.tf$|helm|k8s|config)/i.test(f.path));
  if (iacFiles.length > 0) {
    const runtimeEntries = fileInfos.filter((f) => ENTRYPOINT_RE.test(f.path));
    manifest.S6_config_secrets_iac_runtime = packBilateralSeams(
      "SEAM-S6",
      iacFiles,
      runtimeEntries,
      maxSliceTokens,
    );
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
        intake: { type: "string" },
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
    return flushAndExit({ stderr: `ERROR: ${err.message}\n` }, 2);
  }

  const opts = parsed.values;
  if (opts.help) {
    return flushAndExit({ stdout: HELP_TEXT }, 0);
  }

  if (!opts["out-dir"]) {
    return flushAndExit({ stderr: "ERROR: --out-dir <dir> is required.\n" }, 2);
  }
  if (opts.format !== "json" && opts.format !== "text") {
    return flushAndExit(
      { stderr: `ERROR: Invalid --format "${opts.format}". Expected json or text.\n` },
      2,
    );
  }
  if (
    opts["release-status"] !== undefined &&
    opts["release-status"] !== "pre-release" &&
    opts["release-status"] !== "released"
  ) {
    return flushAndExit(
      { stderr: `ERROR: Invalid --release-status "${opts["release-status"]}". Expected pre-release or released.\n` },
      2,
    );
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
    return flushAndExit({ stderr: "ERROR: Invalid numeric threshold option.\n" }, 2);
  }

  const repoDir = resolve(opts.repo ?? process.cwd());
  const outDir = resolve(opts["out-dir"]);
  if (!existsSync(repoDir) || !statSync(repoDir).isDirectory()) {
    return flushAndExit({ stderr: `ERROR: --repo directory does not exist: ${repoDir}\n` }, 2);
  }

  const insideRes = runGit(repoDir, ["rev-parse", "--is-inside-work-tree"], { allowFail: true });
  if (!insideRes.ok || insideRes.stdout.trim() !== "true") {
    return flushAndExit({ stderr: `ERROR: Not a git repository: ${repoDir}\n` }, 2);
  }

  assertConfinedOutDir(repoDir, outDir, ["pass0-inventory.json", "coverage-ledger.json"]);

  if (opts["require-clean"]) {
    const porcelain = runGit(repoDir, ["status", "--porcelain"]).stdout.trim();
    if (porcelain.length > 0) {
      return flushAndExit({ stderr: "ERROR: Working tree is dirty (--require-clean set).\n" }, 4);
    }
  }

  const requestedHeadRef = opts["head-sha"] ?? opts.head ?? "HEAD";
  if (!isSafeGitRefInput(requestedHeadRef)) {
    const flagName = opts["head-sha"] !== undefined ? "--head-sha" : "--head";
    return flushAndExit(
      {
        stderr: `ERROR: Invalid ${flagName} ref "${requestedHeadRef}": must be non-empty and must not start with "-" or contain whitespace/NUL.\n`,
      },
      2,
    );
  }
  const headSha = resolveCommitOid(repoDir, requestedHeadRef);
  if (!headSha) {
    return flushAndExit({ stderr: `ERROR: Unable to resolve pinned commit "${requestedHeadRef}".\n` }, 2);
  }
  const headTreeOid = resolveTreeOid(repoDir, headSha);
  if (!headTreeOid) {
    return flushAndExit({ stderr: `ERROR: Unable to resolve tree for pinned commit ${headSha}.\n` }, 2);
  }

  // Propagate intake-route.json policy_source & baseline provenance BEFORE policy resolution (ER-01 / C05)
  const intakePath = opts.intake ? resolve(opts.intake) : join(outDir, "intake-route.json");
  let intakeDoc = null;
  if (opts.intake && !existsSync(intakePath)) {
    return flushAndExit({ stderr: `ERROR: --intake file does not exist: ${intakePath}\n` }, 2);
  }
  if (existsSync(intakePath)) {
    try {
      const parsedIntake = JSON.parse(readFileSync(intakePath, "utf8"));
      if (
        parsedIntake &&
        typeof parsedIntake === "object" &&
        parsedIntake.head_sha === headSha &&
        (!parsedIntake.head_tree_oid || parsedIntake.head_tree_oid === headTreeOid)
      ) {
        intakeDoc = parsedIntake;
      } else if (opts.intake) {
        return flushAndExit(
          {
            stderr: `ERROR: --intake head_sha/tree (${parsedIntake?.head_sha ?? "missing"}) does not match pinned HEAD (${headSha}).\n`,
          },
          2,
        );
      }
    } catch (err) {
      if (opts.intake) {
        return flushAndExit(
          { stderr: `ERROR: Malformed JSON in --intake (${intakePath}): ${err.message}\n` },
          2,
        );
      }
    }
  }

  let baseRef = opts.base ?? null;
  let baseSha = null;
  let mergeBaseSha = null;
  let diffStats = null;
  if (opts.base !== undefined) {
    if (!isSafeGitRefInput(opts.base)) {
      return flushAndExit(
        {
          stderr: `ERROR: Invalid --base ref "${opts.base}": must be non-empty and must not start with "-" or contain whitespace/NUL.\n`,
        },
        2,
      );
    }
    baseSha = resolveCommitOid(repoDir, baseRef);
    if (!baseSha) {
      return flushAndExit({ stderr: `ERROR: Unable to resolve --base ref "${baseRef}".\n` }, 2);
    }
    mergeBaseSha = resolveMergeBaseOid(repoDir, baseSha, headSha);
    if (!mergeBaseSha) {
      return flushAndExit(
        { stderr: `ERROR: Unable to determine merge-base between --base "${baseRef}" (${baseSha}) and ${headSha}.\n` },
        2,
      );
    }
    if (intakeDoc && intakeDoc.base_sha && intakeDoc.base_sha !== baseSha) {
      return flushAndExit(
        {
          stderr: `ERROR: --base "${baseRef}" (${baseSha}) conflicts with intake-route.json base_sha (${intakeDoc.base_sha}).\n`,
        },
        2,
      );
    }
    if (intakeDoc && intakeDoc.merge_base_sha && intakeDoc.merge_base_sha !== mergeBaseSha) {
      return flushAndExit(
        {
          stderr: `ERROR: merge-base (${mergeBaseSha}) conflicts with intake-route.json merge_base_sha (${intakeDoc.merge_base_sha}).\n`,
        },
        2,
      );
    }
    diffStats = computePinnedDiffStats(repoDir, mergeBaseSha, headSha);
  } else if (intakeDoc && typeof intakeDoc.base_sha === "string" && intakeDoc.base_sha.trim()) {
    const candidateBaseSha = intakeDoc.base_sha.trim();
    if (!isGitOid(candidateBaseSha)) {
      return flushAndExit(
        {
          stderr: `ERROR: Invalid base_sha "${candidateBaseSha}" in intake-route.json (expected full git commit OID).\n`,
        },
        2,
      );
    }
    baseRef = typeof intakeDoc.base_ref === "string" && intakeDoc.base_ref.trim() ? intakeDoc.base_ref : candidateBaseSha;
    baseSha = candidateBaseSha;
    if (typeof intakeDoc.merge_base_sha === "string" && intakeDoc.merge_base_sha.trim()) {
      const candidateMbSha = intakeDoc.merge_base_sha.trim();
      if (!isGitOid(candidateMbSha)) {
        return flushAndExit(
          {
            stderr: `ERROR: Invalid merge_base_sha "${candidateMbSha}" in intake-route.json (expected full git commit OID).\n`,
          },
          2,
        );
      }
      mergeBaseSha = candidateMbSha;
    } else {
      mergeBaseSha = resolveMergeBaseOid(repoDir, baseSha, headSha);
    }
    if (mergeBaseSha) {
      diffStats = computePinnedDiffStats(repoDir, mergeBaseSha, headSha);
    }
  }

  let releaseStatus;
  let policySource;
  if (
    intakeDoc &&
    (intakeDoc.release_status === "pre-release" || intakeDoc.release_status === "released") &&
    intakeDoc.policy_source &&
    typeof intakeDoc.policy_source === "object"
  ) {
    if (opts["release-status"] && opts["release-status"] !== intakeDoc.release_status) {
      return flushAndExit(
        {
          stderr: `ERROR: --release-status "${opts["release-status"]}" conflicts with base-pinned intake-route.json release_status "${intakeDoc.release_status}".\n`,
        },
        2,
      );
    }
    releaseStatus = intakeDoc.release_status;
    policySource = {
      ...intakeDoc.policy_source,
      propagated_from_intake: true,
    };
  } else {
    const policyRefSha = baseSha ?? headSha;
    const detected = detectReleaseStatus(repoDir, policyRefSha);
    if (opts["release-status"]) {
      releaseStatus = opts["release-status"];
      policySource = {
        basis: "cli_override",
        ref: baseRef ?? requestedHeadRef,
        sha: policyRefSha,
        merge_base_sha: mergeBaseSha,
        path: detected.found ? "AGENTS.md" : null,
        declared_status: detected.declared ? detected.status : null,
        override_differs_from_declared: detected.declared && detected.status !== releaseStatus,
        defaulted_released: false,
      };
    } else {
      if (detected.contradictory) {
        return flushAndExit(
          { stderr: `ERROR: Contradictory release_status declarations in AGENTS.md at ${policyRefSha}.\n` },
          2,
        );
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
    const entryExt = extname(entry.path).toLowerCase();
    const isAbiFfi =
      ABI_FFI_NATIVE_EXTS.has(entryExt) ||
      (ABI_FFI_SOURCE_EXTS.has(entryExt) &&
        (ABI_FFI_PATH_HINT_RE.test(entry.path) || ABI_FFI_CONTENT_RE.test(text)));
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
  const { fileChurn, pairCounts, windowCommitCount, historyReadError } = parseGitHistory(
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
    const rawConf = coCount / Math.max(1, Math.min(countA, countB));
    if (rawConf < cochangeMinConf) continue;
    const conf = Number(rawConf.toFixed(2));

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
    const uniqueAuthors90d = ch.authors.size;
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
      minorContributors,
      uniqueAuthors90d,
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
  const t1TargetCount = scoredFiles.length > 0 ? Math.max(1, Math.ceil(scoredFiles.length * t1SelectionRatio)) : 0;
  for (let i = 0; i < scoredFiles.length; i += 1) {
    const f = scoredFiles[i];
    if (f.trustBoundary || f.inCyclic || f.isAbiFfi || i < t1TargetCount) {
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
    const maxMinorCount = Math.max(...files.map((f) => f.minorContributors));
    const maxUniqueAuthors = Math.max(...files.map((f) => f.uniqueAuthors90d));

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
        minor_contributor_count: maxMinorCount,
        unique_authors_90d: maxUniqueAuthors,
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

  const seamManifest = buildSeamManifest(scoredFiles, s7Pairs, maxSliceTokens);

  // Merge untrusted_diff_alerts from intakeDoc if present for same head_sha
  const untrustedDiffAlerts =
    intakeDoc && Array.isArray(intakeDoc.untrusted_diff_alerts) ? intakeDoc.untrusted_diff_alerts : [];

  const now = new Date();
  const stamp = now.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const runId =
    typeof intakeDoc?.run_id === "string" && intakeDoc.run_id.trim() !== ""
      ? intakeDoc.run_id.trim()
      : `${stamp}-${headSha.slice(0, 8)}`;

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
      ...(historyReadError ? { history_read_error: historyReadError } : {}),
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
          headers: abi.headers,
          implementations: abi.implementations,
          side_a: abi.headers,
          side_b: abi.implementations,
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
      const sideA = Array.isArray(seam.side_a) ? seam.side_a : seam.file_a ? [seam.file_a] : [];
      const sideB = Array.isArray(seam.side_b) ? seam.side_b : seam.file_b ? [seam.file_b] : [];
      const seamFiles = Array.from(new Set([...sideA, ...sideB]));
      units.push({
        unit_id: `seam:${seam.seam_id}`,
        unit_kind: "seam",
        tier: "SEAM_MANDATORY",
        seam_class: seamClass,
        side_a: sideA,
        side_b: sideB,
        files: seamFiles,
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
      entry_point: vj.entry_point,
      files: [vj.entry_point],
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

  const stdoutText =
    opts.format === "json"
      ? `${JSON.stringify(summary, null, 2)}\n`
      : `run=${runId} scale=${scaleProfile} cold_start=${coldStartMode} release=${releaseStatus} slices=${slices.length} t1=${t1Total} seams=${seamsTotal} s7=${s7Pairs.length}\n`;

  return flushAndExit({ stdout: stdoutText }, 0);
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
