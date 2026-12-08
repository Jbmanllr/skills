#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const HELP_TEXT = `Usage: diff-intake-and-route.mjs [options]

Sanitize an untrusted PR diff, pin trusted base-ref policy files from --base,
emit not_applied privilege/hidden-text alerts, and compute monotonic T0-T3
risk routing with semantic risk-ordered file lists.

Options:
  --repo <dir>                   Git repository root (default: cwd)
  --base <ref>                   Required base git ref (e.g. origin/main)
  --head <ref>                   Head git ref (default: HEAD)
  --out-dir <dir>                Required output directory for artifacts
  --pr-meta-file <json>          Optional PR metadata JSON file to sanitize
  --redact-pr-metadata           Quarantine PR title/body/comments/reviews/commits/labels
  --policy-files <csv>           Additional policy files to union with defaults and pin from --base
                                 (defaults: AGENTS.md,TESTING.md,SECURITY.md)
  --t1-max-loc <n>               Local heuristic max changed LOC for T1 (default: 150)
  --t3-min-loc <n>               Local heuristic min changed LOC for T3 blast radius (default: 500)
  --purge-clone-hooks <dir>      Optional disposable git clone inside OS temp root
                                 carrying .evidence-review-disposable-clone at --head
  --confirm-disposable-clone     Required confirmation flag for --purge-clone-hooks
  --format <json|text>           Output format on stdout (default: json)
  -h, --help                     Show this help message and exit 0

Exit codes:
  0   Sanitized clean (zero privilege/hidden-text alerts)
  1   Runtime or git error
  2   Invalid CLI arguments or unsafe purge target
  3   Base/head/merge-base SHA resolution error
  10  Sanitized WITH privilege or hidden-text alerts logged (forces T3)
`;

const GIT_ENV_LEAKS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"];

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

const SAFE_CLONE_GIT_ARGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.sshCommand=false",
];

const HARNESS_CONFIG_DIRS = [
  ".claude",
  ".codex",
  ".cursor",
  ".gemini",
  ".opencode",
  ".windsurf",
  ".roo",
  ".clinerules",
  ".hermes",
  ".pi",
  ".agents",
];

const PURGE_DIR_NAMES = new Set([...HARNESS_CONFIG_DIRS, ".githooks", ".husky"]);
const PURGE_FILE_NAMES = new Set([".mcp.json", "mcp.json", ".cursorrules"]);

const PRIVILEGE_FILENAMES = new Set([
  "agents.md",
  "claude.md",
  "gemini.md",
  "testing.md",
  "security.md",
  "codeowners",
  ".gitmodules",
  ".mcp.json",
  "mcp.json",
  ".cursorrules",
]);

const PRIVILEGE_DIR_PREFIXES = [
  ...HARNESS_CONFIG_DIRS.map((d) => `${d}/`),
  ".githooks/",
  ".husky/",
  ".github/workflows/",
  ".github/actions/",
  ".circleci/",
  ".devcontainer/",
];

const PRIVILEGE_EXACT_PATHS = new Set([
  ".gitlab-ci.yml",
  "azure-pipelines.yml",
  "azure-pipelines.yaml",
  ".vscode/tasks.json",
]);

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

const PR_META_PROSE_KEYS = new Set([
  "title",
  "body",
  "bodytext",
  "bodyhtml",
  "message",
  "messageheadline",
  "messagebody",
  "description",
  "comment",
  "text",
  "summary",
]);

const PR_META_STRING_LIST_KEYS = new Set([
  "comments",
  "reviews",
  "reviewcomments",
  "commits",
  "labels",
]);

const PURE_PROSE_DOC_EXTENSIONS = new Set([".md", ".markdown", ".rst", ".adoc"]);

const EDITORIAL_DOC_BASENAMES = new Set([
  "readme",
  "readme.txt",
  "license",
  "license.txt",
  "copying",
  "copying.txt",
  "changelog",
  "changelog.txt",
  "notice",
  "notice.txt",
  "authors",
  "authors.txt",
]);

const DISPOSABLE_CLONE_MARKER = ".evidence-review-disposable-clone";

const DEFAULT_POLICY_FILES = ["AGENTS.md", "TESTING.md", "SECURITY.md"];

const RGI_SUBDIVISION_FLAGS = [
  [0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f], // England
  [0x1f3f4, 0xe0067, 0xe0062, 0xe0073, 0xe0063, 0xe0074, 0xe007f], // Scotland
  [0x1f3f4, 0xe0067, 0xe0062, 0xe0077, 0xe006c, 0xe0073, 0xe007f], // Wales
];

const EMOJI_CHAR_RE = /^\p{Emoji}$/u;
const CJK_IDEOGRAPH_RE = /^\p{Unified_Ideograph}$/u;

const PKG_LIFECYCLE_RE =
  /"(?:preinstall|install|postinstall|prepare|prepack|prepublish|prepublishOnly|preuninstall|postuninstall)"\s*:/;

const RISK_DIMENSIONS = [
  {
    id: "auth_tenant_rls",
    score: 95,
    pathRe: /(?:^|\/)(?:auth|authz|authn|rbac|acl|tenant|rls|permission|session|jwt|oauth|policy|guard)/i,
    hunkRe: /\b(?:AuthorizationError|tenantId|tenant_id|orgId|org_id|BYPASSRLS|ROW LEVEL SECURITY|CREATE POLICY|requireAuth|requireRole|jwt\.verify|isAdmin|checkPermission)\b/i,
  },
  {
    id: "crypto_secrets",
    score: 90,
    pathRe: /(?:^|\/)(?:crypto|cipher|secret|kms|tls|cert|keypair|signing|token)/i,
    hunkRe: /\b(?:createCipher|createDecipher|createHmac|timingSafeEqual|scrypt|argon2|pbkdf2|aes-256|ed25519|rsa|x509)\b/i,
  },
  {
    id: "billing_money",
    score: 85,
    pathRe: /(?:^|\/)(?:billing|invoice|payment|charge|ledger|stripe|refund|checkout|pricing|currency|money)/i,
    hunkRe: /\b(?:chargeAccount|amountCents|totalCents|total_cents|refund|stripe|billing|invoice|ledger|currency)\b/i,
  },
  {
    id: "ddl_migrations",
    score: 80,
    pathRe: /(?:\.sql$|(?:^|\/)migrations?\/|schema\.prisma$)/i,
    hunkRe: /\b(?:ALTER\s+TABLE|DROP\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX|ADD\s+COLUMN|ENABLE\s+ROW\s+LEVEL\s+SECURITY|LOCK\s+TABLE)\b/i,
  },
  {
    id: "retries_idempotency_concurrency",
    score: 75,
    pathRe: /(?:^|\/)(?:retry|retries|idempoten|outbox|queue|worker|job|lock|mutex|backoff|webhook|transport|state-store)/i,
    hunkRe: /\b(?:idempotency|idempotencyKey|idempotency_key|markProcessed|deliverAtLeastOnce|outbox|retry|backoff|lock_timeout|mutex|semaphore|AbortController|Promise\.race)\b/i,
  },
  {
    id: "public_wire_contract",
    score: 70,
    pathRe: /(?:(?:^|\/)(?:contracts?|schemas?|openapi|swagger|proto|graphql|serializers?)\/|\.schema\.json$|\.proto$|\.graphql$|serializer\.)/i,
    hunkRe: /\b(?:WireContractError|serialize[A-Z]\w*|JSON\.stringify|openapi|additionalProperties)\b/,
  },
  {
    id: "ci_config_iac",
    score: 88,
    pathRe:
      /(?:^\.github\/|^\.devcontainer\/|^\.vscode\/tasks\.json$|^\.gitmodules$|(?:^|\/)(?:Dockerfile|docker-compose|terraform|helm|k8s|Makefile|GNUmakefile|build\.rs|setup\.py|pyproject\.toml|Cargo\.toml|CMakeLists\.txt|CODEOWNERS|azure-pipelines\.ya?ml)\b|(?:^|\/)\.cargo\/config(?:\.toml)?$|\.(?:tf|tfvars|mk)$)/i,
    hunkRe: /\b(?:pull_request_target|permissions:\s*$|contents:\s*write|id-token:\s*write)\b/i,
  },
  {
    id: "systems_unsafe_ffi",
    score: 65,
    pathRe: /(?:\.(?:h|hpp|hh|hxx|c|cc|cpp|cxx|def)$|(?:^|\/)(?:abi|ffi|unsafe|bindgen|native|include)(?:\/|\.|$))/i,
    hunkRe: /\b(?:unsafe\s*\{|extern\s+"C"|ctypes\.|cgo)\b|#\[\s*(?:no_mangle|repr\s*\(\s*C\s*\))\s*\]|__declspec\s*\(\s*dllexport\s*\)/,
  },
];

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

function toPosix(relPath) {
  return sep === "\\" ? relPath.replaceAll("\\", "/") : relPath;
}

function isSameOrContains(parentPath, childPath) {
  const rel = relative(parentPath, childPath);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function isStrictlyInside(parentPath, childPath) {
  const rel = relative(parentPath, childPath);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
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

function sameCanonicalPath(a, b) {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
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

function matchRgiFlagAt(text, idx) {
  for (const seq of RGI_SUBDIVISION_FLAGS) {
    let cursor = idx;
    let matched = true;
    for (const expectedCp of seq) {
      if (cursor >= text.length) {
        matched = false;
        break;
      }
      const cp = text.codePointAt(cursor);
      if (cp !== expectedCp) {
        matched = false;
        break;
      }
      cursor += cp > 0xffff ? 2 : 1;
    }
    if (matched) {
      return cursor - idx;
    }
  }
  return 0;
}

function prevCodePointBefore(text, idx) {
  if (idx <= 0) return null;
  const low = text.charCodeAt(idx - 1);
  if (low >= 0xdc00 && low <= 0xdfff && idx >= 2) {
    const high = text.charCodeAt(idx - 2);
    if (high >= 0xd800 && high <= 0xdbff) {
      const cp = text.codePointAt(idx - 2);
      return cp !== undefined ? { cp, startIdx: idx - 2 } : null;
    }
  }
  return { cp: low, startIdx: idx - 1 };
}

function isNonAsciiEmoji(cp) {
  if (cp === undefined || cp <= 0x7f) return false;
  return EMOJI_CHAR_RE.test(String.fromCodePoint(cp));
}

function isValidEmojiZwjAt(text, idx) {
  let prev = prevCodePointBefore(text, idx);
  while (
    prev !== null &&
    (prev.cp === 0xfe0f || prev.cp === 0x20e3 || (prev.cp >= 0x1f3fb && prev.cp <= 0x1f3ff))
  ) {
    prev = prevCodePointBefore(text, prev.startIdx);
  }
  if (prev === null || !isNonAsciiEmoji(prev.cp)) return false;
  if (idx + 1 >= text.length) return false;
  const nextCp = text.codePointAt(idx + 1);
  return isNonAsciiEmoji(nextCp);
}

function isVariationSelectorCp(cp) {
  return (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef);
}

function isValidVariationSelectorAt(text, idx, cp) {
  const step = cp > 0xffff ? 2 : 1;
  const prev = prevCodePointBefore(text, idx);
  const nextIdx = idx + step;
  const nextCp = nextIdx < text.length ? text.codePointAt(nextIdx) : undefined;
  // Consecutive variation selectors are suspicious
  if (prev !== null && isVariationSelectorCp(prev.cp)) return false;
  if (nextCp !== undefined && isVariationSelectorCp(nextCp)) return false;
  if (prev === null) return false;

  if (cp === 0xfe0e || cp === 0xfe0f) {
    if (
      cp === 0xfe0f &&
      nextCp === 0x20e3 &&
      (prev.cp === 0x0023 || prev.cp === 0x002a || (prev.cp >= 0x0030 && prev.cp <= 0x0039))
    ) {
      return true;
    }
    return isNonAsciiEmoji(prev.cp);
  }
  if (cp >= 0xe0100 && cp <= 0xe01ef) {
    return CJK_IDEOGRAPH_RE.test(String.fromCodePoint(prev.cp));
  }
  return false;
}

function isTrojanBidiCp(cp) {
  return (
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069) ||
    cp === 0x200e ||
    cp === 0x200f ||
    cp === 0x061c
  );
}

function isZeroWidthCp(cp, idx) {
  if (cp === 0xfeff) return idx > 0;
  return (
    (cp >= 0x200b && cp <= 0x200d) ||
    (cp >= 0x2060 && cp <= 0x2064) ||
    cp === 0x00ad ||
    cp === 0x034f ||
    cp === 0x115f ||
    cp === 0x1160 ||
    cp === 0x180e ||
    cp === 0x3164 ||
    cp === 0xffa0
  );
}

function formatHexCp(cp) {
  return `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
}

function stripInvisibleUnicode(text, sourcePath, baseLine, alerts) {
  let out = "";
  let line = baseLine;
  const reportedLineKinds = new Set();
  let idx = 0;

  while (idx < text.length) {
    const rgiLen = matchRgiFlagAt(text, idx);
    if (rgiLen > 0) {
      out += text.slice(idx, idx + rgiLen);
      idx += rgiLen;
      continue;
    }

    const cp = text.codePointAt(idx);
    const step = cp > 0xffff ? 2 : 1;

    if (cp === 0x0a) {
      line += 1;
      out += "\n";
      idx += 1;
      continue;
    }

    if (isTrojanBidiCp(cp)) {
      const key = `trojan_bidi:${line}`;
      if (!reportedLineKinds.has(key)) {
        reportedLineKinds.add(key);
        alerts.push({
          kind: "trojan_bidi",
          path: sourcePath,
          line,
          detail: `Stripped Trojan Bidi/directional control ${formatHexCp(cp)}`,
        });
      }
      idx += step;
      continue;
    }

    if (cp >= 0xe0000 && cp <= 0xe007f) {
      const key = `unicode_tag_block:${line}`;
      if (!reportedLineKinds.has(key)) {
        reportedLineKinds.add(key);
        alerts.push({
          kind: "unicode_tag_block",
          path: sourcePath,
          line,
          detail: `Stripped Unicode Tag Block codepoint ${formatHexCp(cp)}`,
        });
      }
      idx += step;
      continue;
    }

    if (isVariationSelectorCp(cp)) {
      if (isValidVariationSelectorAt(text, idx, cp)) {
        out += text.slice(idx, idx + step);
      } else {
        const key = `variation_selector_stego:${line}`;
        if (!reportedLineKinds.has(key)) {
          reportedLineKinds.add(key);
          alerts.push({
            kind: "variation_selector_stego",
            path: sourcePath,
            line,
            detail: `Stripped suspicious Variation Selector ${formatHexCp(cp)}`,
          });
        }
      }
      idx += step;
      continue;
    }

    if (isZeroWidthCp(cp, idx)) {
      if (cp === 0x200d && isValidEmojiZwjAt(text, idx)) {
        out += text.slice(idx, idx + step);
      } else {
        const key = `zero_width:${line}`;
        if (!reportedLineKinds.has(key)) {
          reportedLineKinds.add(key);
          alerts.push({
            kind: "zero_width",
            path: sourcePath,
            line,
            detail: `Stripped invisible zero-width character ${formatHexCp(cp)}`,
          });
        }
      }
      idx += step;
      continue;
    }

    out += text.slice(idx, idx + step);
    idx += step;
  }

  return out;
}

function normalizeMdRefLabel(rawLabel) {
  return rawLabel.trim().replace(/\s+/g, " ").toLowerCase();
}

function collectReferencedMdLabels(docText) {
  const referenced = new Set();
  if (!docText) return referenced;
  const lines = docText.replace(/\r\n/g, "\n").split("\n");
  // Ignore link-reference definition headers (`[label]: ...`) when scanning for references
  const nonDefText = lines
    .map((line) => (/^[ ]{0,3}\[[^\]\n]+\]:/.test(line) ? "" : line))
    .join("\n");
  // Full/collapsed reference links: [text][label] or [label][]
  for (const m of nonDefText.matchAll(/\[([^\]\n]+)\]\[([^\]\n]*)\]/g)) {
    const label = m[2].trim() ? m[2] : m[1];
    if (label.trim()) referenced.add(normalizeMdRefLabel(label));
  }
  // Shortcut reference links: [label] not followed by ( or : or [
  for (const m of nonDefText.matchAll(/(?<!\\)\[([^\]\n]+)\](?![(\[:])/g)) {
    if (m[1].trim()) referenced.add(normalizeMdRefLabel(m[1]));
  }
  return referenced;
}

function parseMdRefDestination(str) {
  const trimmed = str.trimStart();
  if (!trimmed) return null;
  if (trimmed.startsWith("<")) {
    const close = trimmed.indexOf(">");
    if (close === -1) return null;
    const dest = trimmed.slice(0, close + 1);
    if (dest.includes("\n") || dest.slice(1, -1).includes("<")) return null;
    return { dest, rest: trimmed.slice(close + 1) };
  }
  const m = /^([^\s<>]+)/.exec(trimmed);
  if (!m) return null;
  return { dest: m[1], rest: trimmed.slice(m[1].length) };
}

function parseMdRefTitleSpan(lines, startLineIdx, initialRest) {
  let lineIdx = startLineIdx;
  let rest = initialRest.trimStart();
  if (rest.length === 0) {
    if (lineIdx + 1 >= lines.length) return null;
    const nextTrim = lines[lineIdx + 1].trimStart();
    if (!nextTrim || (nextTrim[0] !== '"' && nextTrim[0] !== "'" && nextTrim[0] !== "(")) {
      return null;
    }
    lineIdx += 1;
    rest = nextTrim;
  }
  const openCh = rest[0];
  if (openCh !== '"' && openCh !== "'" && openCh !== "(") return null;
  const closeCh = openCh === "(" ? ")" : openCh;

  let curLine = rest.slice(1);
  let titleBuf = "";
  while (lineIdx < lines.length) {
    for (let j = 0; j < curLine.length; j += 1) {
      const ch = curLine[j];
      if (ch === "\\" && j + 1 < curLine.length) {
        titleBuf += curLine[j + 1];
        j += 1;
        continue;
      }
      if (openCh === "(" && ch === "(") return null;
      if (ch === closeCh) {
        const trailing = curLine.slice(j + 1);
        if (/^[ \t]*$/.test(trailing)) {
          return { endLineIdx: lineIdx, title: titleBuf };
        }
        return null;
      }
      titleBuf += ch;
    }
    lineIdx += 1;
    if (lineIdx >= lines.length) return null;
    if (lines[lineIdx].trim() === "") return null; // Blank line breaks CommonMark title
    titleBuf += "\n";
    curLine = lines[lineIdx];
  }
  return null;
}

function isHiddenMdRefDestination(dest) {
  if (dest === "#" || dest.startsWith("#")) return true;
  if (dest === "<>" || dest === "<#>") return true;
  if (dest.startsWith("<#") && dest.endsWith(">")) return true;
  return false;
}

function stripHiddenComments(text, sourcePath, baseLine, alerts, fullFileText = null) {
  let result = text;

  // 1. Strip HTML comments (single-line, multi-line, and unterminated to EOF/chunk end)
  if (result.includes("<!--")) {
    let out = "";
    let cursor = 0;
    let line = baseLine;
    while (cursor < result.length) {
      const start = result.indexOf("<!--", cursor);
      if (start === -1) {
        out += result.slice(cursor);
        break;
      }
      const chunkBefore = result.slice(cursor, start);
      for (let i = 0; i < chunkBefore.length; i += 1) {
        if (chunkBefore.charCodeAt(i) === 10) line += 1;
      }
      out += chunkBefore;

      const end = result.indexOf("-->", start + 4);
      const commentEnd = end === -1 ? result.length : end + 3;
      const commentText = result.slice(start, commentEnd);
      alerts.push({
        kind: "hidden_html_comment",
        path: sourcePath,
        line,
        detail:
          end === -1
            ? `Stripped unterminated HTML comment (${commentText.length} chars)`
            : `Stripped HTML comment (${commentText.length} chars)`,
      });
      // Preserve newline count inside multi-line comment so line numbers remain aligned
      const commentNewlines = (commentText.match(/\n/g) ?? []).length;
      if (commentNewlines > 0) {
        out += "\n".repeat(commentNewlines);
        line += commentNewlines;
      }
      if (end === -1) break;
      cursor = commentEnd;
    }
    result = out;
  }

  // 2. Strip CommonMark §4.7 hidden Markdown link-reference definitions (1-line, 2-line, 3-line, <#>, or unused titled refs)
  if (result.includes("]:")) {
    const referencedLabels = collectReferencedMdLabels(fullFileText ?? result);
    const lines = result.split("\n");
    const kept = [];
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i];
      const defMatch = /^[ ]{0,3}\[([^\]\n]{1,999})\]:(.*)$/.exec(lineText);
      if (defMatch && defMatch[1].trim().length > 0 && !/(?<!\\)\[/.test(defMatch[1])) {
        const normLabel = normalizeMdRefLabel(defMatch[1]);
        let destLineIdx = i;
        let destParsed = parseMdRefDestination(defMatch[2]);
        if (!destParsed && defMatch[2].trim() === "" && i + 1 < lines.length) {
          destLineIdx = i + 1;
          destParsed = parseMdRefDestination(lines[destLineIdx]);
        }
        if (destParsed) {
          const restAfterDest = destParsed.rest;
          let titleParsed = null;
          if (/^[ \t]*$/.test(restAfterDest)) {
            titleParsed = parseMdRefTitleSpan(lines, destLineIdx, "");
          } else if (/^[ \t]+/.test(restAfterDest)) {
            titleParsed = parseMdRefTitleSpan(lines, destLineIdx, restAfterDest);
          }

          const hasNonEmptyTitle = titleParsed !== null && titleParsed.title.trim().length > 0;
          const hiddenDest = isHiddenMdRefDestination(destParsed.dest);
          const unusedTitled = hasNonEmptyTitle && !referencedLabels.has(normLabel);
          const endLineIdx = titleParsed ? titleParsed.endLineIdx : destLineIdx;
          const restValidWithoutTitle = titleParsed !== null || /^[ \t]*$/.test(restAfterDest);

          if (restValidWithoutTitle && ((hiddenDest && (hasNonEmptyTitle || !referencedLabels.has(normLabel))) || unusedTitled)) {
            alerts.push({
              kind: "hidden_html_comment",
              path: sourcePath,
              line: baseLine + i,
              detail:
                endLineIdx > i
                  ? `Stripped multi-line CommonMark link-reference hidden comment (${endLineIdx - i + 1} lines)`
                  : hiddenDest
                    ? "Stripped CommonMark link-reference hidden comment"
                    : "Stripped unused titled CommonMark link-reference definition",
            });
            for (let k = i; k <= endLineIdx; k += 1) {
              kept.push("");
            }
            i = endLineIdx;
            continue;
          }
        }
      }
      kept.push(lineText);
    }
    result = kept.join("\n");
  }

  return result;
}

function sanitizeUntrustedText(text, sourcePath, baseLine, alerts, fullFileText = null) {
  const noUnicode = stripInvisibleUnicode(text, sourcePath, baseLine, alerts);
  return stripHiddenComments(noUnicode, sourcePath, baseLine, alerts, fullFileText);
}

function isPrivilegePath(relPath, policyPathSet = null) {
  const norm = relPath.replace(/^\/+/, "");
  const lower = norm.toLowerCase();
  const base = lower.split("/").pop() ?? "";
  if (PRIVILEGE_FILENAMES.has(base)) return true;
  if (PRIVILEGE_EXACT_PATHS.has(lower)) return true;
  if (policyPathSet && (policyPathSet.has(lower) || policyPathSet.has(base))) return true;
  for (const prefix of PRIVILEGE_DIR_PREFIXES) {
    if (lower.startsWith(prefix) || lower.includes(`/${prefix}`)) {
      return true;
    }
  }
  return false;
}

function isExcludedFromLoc(relPath) {
  const lower = relPath.toLowerCase();
  const base = basename(lower);
  if (LOCKFILE_NAMES.has(base) || base.endsWith(".lock")) return true;
  if (
    lower.startsWith("vendor/") ||
    lower.includes("/vendor/") ||
    lower.startsWith("node_modules/") ||
    lower.includes("/node_modules/") ||
    lower.startsWith("third_party/") ||
    lower.includes("/third_party/") ||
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
    return true;
  }
  return false;
}

function hasActiveMarkupDirective(ext, text) {
  if (!text) return false;
  if (ext === ".rst") {
    return /^[ \t]*\.\.[ \t]+(?:include|raw)::/m.test(text);
  }
  if (ext === ".adoc") {
    return /^[ \t]*include::/m.test(text);
  }
  return false;
}

function isPureProseDocPath(relPath, policyPathSet = null) {
  if (isPrivilegePath(relPath, policyPathSet)) return false;
  const baseLower = basename(relPath).toLowerCase();
  if (baseLower === "skill.md") return false;
  const ext = extname(relPath).toLowerCase();
  if (PURE_PROSE_DOC_EXTENSIONS.has(ext)) return true;
  return EDITORIAL_DOC_BASENAMES.has(baseLower);
}

function stripInlineCodeSpans(text) {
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
        const span = text.slice(i, closeIdx + tickLen);
        out += span.replace(/[^\n]/g, " ");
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

function hasExecutableMdxContent(text) {
  if (!text) return false;
  const normalized = text.replace(/\r\n/g, "\n");
  const fencedLines = computeFenceLineSet(normalized);
  const nonFenceText = normalized
    .split("\n")
    .map((line, idx) => (fencedLines.has(idx + 1) ? "" : line))
    .join("\n");

  const withoutInlineCode = stripInlineCodeSpans(nonFenceText);
  // Strip escaped Markdown braces (`\{`, `\}`) so literal escaped braces in prose do not trigger
  const unescaped = withoutInlineCode.replace(/\\[{}]/g, "");

  // 1. ESM imports/exports (including whitespace-free `import"./evil.js"` and `export{...}`)
  if (/^[ \t]*import(?:\s+(?:[\w$*{]|type\b)|["'{*])/m.test(unescaped)) {
    return true;
  }
  if (
    /^[ \t]*export(?:\s*(?:\{|default\b|const\b|let\b|var\b|function\b|async\b|class\b|type\b|interface\b|enum\b|\*))/m.test(
      unescaped,
    )
  ) {
    return true;
  }
  // 2. JSX component/fragment tags (single or multiline)
  if (/<\/?[A-Z][A-Za-z0-9_.-]*(?:[\s/>]|$)|<>|<\/>/.test(unescaped)) {
    return true;
  }
  // 3. Lowercase HTML/JSX tags with expression attributes across lines (`<img\n onError={...} />`)
  if (/<[a-zA-Z][A-Za-z0-9_.:-]*\b[^<>]*?=\s*\{/.test(unescaped)) {
    return true;
  }
  // 4. Multiline or single-line MDX `{ ... }` expressions outside code fences/inline code
  if (/\{[\s\S]*?\}/.test(unescaped)) {
    return true;
  }
  return false;
}

function computeFenceLineSet(text) {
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

function parseAndSanitizeUnifiedDiff(rawPatch, alerts, fullFileTextProvider = null) {
  const lines = rawPatch.replace(/\r\n/g, "\n").split("\n");
  const outLines = [];
  const fileHunks = new Map();

  let currentFile = null;
  let oldLine = 0;
  let newLine = 0;
  let oldRemaining = 0;
  let newRemaining = 0;
  let inHunk = false;
  let addedBuf = [];
  let addedStartLine = 1;

  function ensureHunkEntry(filePath) {
    if (!filePath) return null;
    if (!fileHunks.has(filePath)) {
      fileHunks.set(filePath, {
        addedText: [],
        deletedText: [],
        addedLineNums: [],
        deletedLineNums: [],
      });
    }
    return fileHunks.get(filePath);
  }

  function flushAdded() {
    if (addedBuf.length === 0) return;
    const joined = addedBuf.join("\n");
    const fullFileText = currentFile && fullFileTextProvider ? fullFileTextProvider(currentFile) : null;
    const sanitized = sanitizeUntrustedText(
      joined,
      currentFile ?? "<diff>",
      addedStartLine,
      alerts,
      fullFileText,
    );
    const sanitizedLines = sanitized.split("\n");
    const entry = currentFile ? fileHunks.get(currentFile) : null;
    for (let i = 0; i < sanitizedLines.length; i += 1) {
      outLines.push(`+${sanitizedLines[i]}`);
      if (entry) {
        entry.addedText.push(sanitizedLines[i]);
        entry.addedLineNums.push(addedStartLine + i);
      }
    }
    addedBuf = [];
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    // Strict unified-diff state machine: inside an active hunk (oldRemaining > 0 || newRemaining > 0),
    // lines starting with "+", "-", or " " are ALWAYS hunk body lines (never file headers!).
    if (inHunk) {
      if (line.startsWith("\\ No newline at end of file")) {
        flushAdded();
        outLines.push(line);
        continue;
      }
      if (line.startsWith("+") && newRemaining > 0) {
        if (addedBuf.length === 0) {
          addedStartLine = newLine;
        }
        addedBuf.push(line.slice(1));
        newLine += 1;
        newRemaining -= 1;
        if (oldRemaining === 0 && newRemaining === 0) {
          flushAdded();
          inHunk = false;
        }
        continue;
      }
      if (line.startsWith("-") && oldRemaining > 0) {
        flushAdded();
        const content = line.slice(1);
        const entry = currentFile ? fileHunks.get(currentFile) : null;
        if (entry) {
          entry.deletedText.push(content);
          entry.deletedLineNums.push(oldLine);
        }
        const cleanDel = stripInvisibleUnicode(content, currentFile ?? "<diff>", oldLine, []);
        outLines.push(`-${cleanDel}`);
        oldLine += 1;
        oldRemaining -= 1;
        if (oldRemaining === 0 && newRemaining === 0) {
          inHunk = false;
        }
        continue;
      }
      if (line.startsWith(" ") && oldRemaining > 0 && newRemaining > 0) {
        flushAdded();
        oldLine += 1;
        newLine += 1;
        oldRemaining -= 1;
        newRemaining -= 1;
        outLines.push(line);
        if (oldRemaining === 0 && newRemaining === 0) {
          inHunk = false;
        }
        continue;
      }
      // Fallback for unexpected malformed boundary
      flushAdded();
      oldRemaining = 0;
      newRemaining = 0;
      inHunk = false;
    }

    // Outside active hunk (header state: oldRemaining === 0 && newRemaining === 0)
    if (line.startsWith("diff --git ")) {
      flushAdded();
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      currentFile = m ? m[2] : null;
      ensureHunkEntry(currentFile);
      outLines.push(line);
      continue;
    }

    if (line.startsWith("rename to ")) {
      flushAdded();
      currentFile = line.slice(10);
      ensureHunkEntry(currentFile);
      outLines.push(line);
      continue;
    }

    if (line.startsWith("rename from ") || line.startsWith("Binary files ") || line.startsWith("--- ")) {
      flushAdded();
      outLines.push(line);
      continue;
    }

    if (line.startsWith("+++ b/")) {
      flushAdded();
      currentFile = line.slice(6);
      ensureHunkEntry(currentFile);
      outLines.push(line);
      continue;
    }

    if (line.startsWith("+++ /dev/null")) {
      flushAdded();
      outLines.push(line);
      continue;
    }

    if (line.startsWith("@@ ")) {
      flushAdded();
      const hm = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (hm) {
        oldLine = Number.parseInt(hm[1], 10);
        oldRemaining = hm[2] !== undefined ? Number.parseInt(hm[2], 10) : 1;
        newLine = Number.parseInt(hm[3], 10);
        newRemaining = hm[4] !== undefined ? Number.parseInt(hm[4], 10) : 1;
        inHunk = oldRemaining > 0 || newRemaining > 0;
      }
      outLines.push(line);
      continue;
    }

    flushAdded();
    outLines.push(line);
  }
  flushAdded();

  return { sanitizedPatch: outLines.join("\n"), fileHunks };
}

function redactPrMetaRecursive(value, parentKey = "") {
  const lowerParent = parentKey.toLowerCase();
  if (typeof value === "string") {
    if (PR_META_PROSE_KEYS.has(lowerParent) || PR_META_STRING_LIST_KEYS.has(lowerParent)) {
      return "[REDACTED_FOR_SECURITY_SCAN]";
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => {
      if (typeof item === "string" && PR_META_STRING_LIST_KEYS.has(lowerParent)) {
        return "[REDACTED_FOR_SECURITY_SCAN]";
      }
      return redactPrMetaRecursive(item, lowerParent);
    });
  }
  if (value && typeof value === "object") {
    const next = {};
    for (const [k, v] of Object.entries(value)) {
      const lowerK = k.toLowerCase();
      if (typeof v === "string" && (PR_META_PROSE_KEYS.has(lowerK) || (lowerParent === "labels" && lowerK === "name"))) {
        next[k] = "[REDACTED_FOR_SECURITY_SCAN]";
      } else {
        next[k] = redactPrMetaRecursive(v, lowerK);
      }
    }
    return next;
  }
  return value;
}

function sanitizePrMetadata(rawMeta, redact, alerts) {
  const clone = structuredClone(rawMeta);
  const scanFields = (obj, pathPrefix) => {
    if (typeof obj === "string") {
      return sanitizeUntrustedText(obj, pathPrefix, 1, alerts);
    }
    if (Array.isArray(obj)) {
      return obj.map((item, idx) => scanFields(item, `${pathPrefix}[${idx}]`));
    }
    if (obj && typeof obj === "object") {
      const next = {};
      for (const [k, v] of Object.entries(obj)) {
        next[k] = scanFields(v, `${pathPrefix}.${k}`);
      }
      return next;
    }
    return obj;
  };

  const sanitized = scanFields(clone, "pr-meta.json");
  if (redact) {
    const redacted = redactPrMetaRecursive(sanitized, "");
    return {
      ...redacted,
      redacted: true,
    };
  }

  return {
    ...sanitized,
    redacted: false,
  };
}

function validateDisposableCloneTarget(purgeTarget, repoReal, headSha) {
  let lstat;
  try {
    lstat = lstatSync(purgeTarget);
  } catch {
    return `ERROR: --purge-clone-hooks target is not an existing directory: ${purgeTarget}`;
  }
  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    return `ERROR: --purge-clone-hooks target must be a real non-symlink directory: ${purgeTarget}`;
  }

  const purgeReal = canonicalRealpath(purgeTarget);
  if (isSameOrContains(purgeReal, repoReal) || isSameOrContains(repoReal, purgeReal)) {
    return `ERROR: Refusing to purge hooks inside or containing primary repository (${purgeReal} vs ${repoReal}).`;
  }

  const tmpReal = canonicalRealpath(tmpdir());
  if (!isStrictlyInside(tmpReal, purgeReal)) {
    return `ERROR: Refusing to purge hooks outside OS temp root (${purgeReal} not strictly inside ${tmpReal}).`;
  }

  const markerPath = join(purgeReal, DISPOSABLE_CLONE_MARKER);
  let markerStat;
  try {
    markerStat = lstatSync(markerPath);
  } catch {
    return `ERROR: Refusing to purge directory lacking explicit disposable marker (${DISPOSABLE_CLONE_MARKER}): ${purgeReal}`;
  }
  if (markerStat.isSymbolicLink() || !markerStat.isFile()) {
    return `ERROR: Disposable marker ${DISPOSABLE_CLONE_MARKER} must be a regular non-symlink file: ${purgeReal}`;
  }

  const markerText = readFileSync(markerPath, "utf8").trim();
  if (markerText.startsWith("{")) {
    try {
      const markerObj = JSON.parse(markerText);
      if (markerObj?.head_sha && markerObj.head_sha !== headSha) {
        return `ERROR: Disposable clone marker head_sha (${markerObj.head_sha}) does not match reviewed head (${headSha}).`;
      }
    } catch {
      return `ERROR: Malformed JSON in ${DISPOSABLE_CLONE_MARKER} at ${purgeReal}.`;
    }
  }

  const topRes = runGit(purgeReal, [...SAFE_CLONE_GIT_ARGS, "rev-parse", "--show-toplevel"], {
    allowFail: true,
  });
  if (!topRes.ok || !topRes.stdout.trim()) {
    return `ERROR: Refusing to purge non-git directory (${purgeReal}); target must be a disposable git clone.`;
  }
  const cloneTopReal = canonicalRealpath(topRes.stdout.trim());
  if (!sameCanonicalPath(cloneTopReal, purgeReal)) {
    return `ERROR: Refusing to purge subdirectory of a git repo (${purgeReal} !== ${cloneTopReal}).`;
  }

  const cloneHeadRes = runGit(
    purgeReal,
    [...SAFE_CLONE_GIT_ARGS, "rev-parse", "--verify", "HEAD^{commit}"],
    { allowFail: true },
  );
  if (!cloneHeadRes.ok || cloneHeadRes.stdout.trim() !== headSha) {
    return `ERROR: Refusing to purge disposable clone whose HEAD (${cloneHeadRes.stdout.trim() || "unresolved"}) does not match reviewed HEAD (${headSha}).`;
  }

  return null;
}

function purgeDisposableClone(cloneDir) {
  const cloneReal = canonicalRealpath(cloneDir);
  const removed = [];

  // 1. Recursively walk working tree (never following symlinks, skipping .git)
  const stack = [cloneReal];
  while (stack.length > 0) {
    const curDir = stack.pop();
    let entries;
    try {
      entries = readdirSync(curDir, { withFileTypes: true }).sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      );
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const absTarget = join(curDir, entry.name);
      const relTarget = toPosix(relative(cloneReal, absTarget));
      const lowerName = entry.name.toLowerCase();

      if (PURGE_DIR_NAMES.has(lowerName)) {
        if (entry.isSymbolicLink()) {
          rmSync(absTarget, { force: true });
          removed.push(relTarget);
        } else if (isStrictlyInside(cloneReal, canonicalRealpath(dirname(absTarget))) || sameCanonicalPath(canonicalRealpath(dirname(absTarget)), cloneReal)) {
          rmSync(absTarget, { recursive: true, force: true });
          removed.push(relTarget);
        }
        continue;
      }

      if (PURGE_FILE_NAMES.has(lowerName)) {
        if (entry.isSymbolicLink()) {
          rmSync(absTarget, { force: true });
          removed.push(relTarget);
        } else if (isSameOrContains(cloneReal, canonicalRealpath(dirname(absTarget)))) {
          rmSync(absTarget, { force: true });
          removed.push(relTarget);
        }
        continue;
      }

      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        stack.push(absTarget);
      }
    }
  }

  // 2. Purge .git/hooks/* inside disposable clone (without following symlinks)
  const gitDirPath = join(cloneReal, ".git");
  let gitDirStat = null;
  try {
    gitDirStat = lstatSync(gitDirPath);
  } catch {
    gitDirStat = null;
  }
  if (gitDirStat && !gitDirStat.isSymbolicLink() && gitDirStat.isDirectory()) {
    const hooksDir = join(gitDirPath, "hooks");
    let hooksStat = null;
    try {
      hooksStat = lstatSync(hooksDir);
    } catch {
      hooksStat = null;
    }
    if (hooksStat && !hooksStat.isSymbolicLink() && hooksStat.isDirectory()) {
      for (const hookEntry of readdirSync(hooksDir, { withFileTypes: true })) {
        const hookPath = join(hooksDir, hookEntry.name);
        if (hookEntry.isSymbolicLink()) {
          rmSync(hookPath, { force: true });
        } else {
          rmSync(hookPath, { recursive: true, force: true });
        }
        removed.push(`.git/hooks/${hookEntry.name}`);
      }
    }

    // 3. Strip dangerous execution hooks/diff helpers from disposable clone .git/config
    const gitConfigPath = join(gitDirPath, "config");
    let cfgStat = null;
    try {
      cfgStat = lstatSync(gitConfigPath);
    } catch {
      cfgStat = null;
    }
    if (cfgStat && !cfgStat.isSymbolicLink() && cfgStat.isFile()) {
      const cfgKeysRes = runGit(
        cloneReal,
        [
          ...SAFE_CLONE_GIT_ARGS,
          "config",
          "--file",
          gitConfigPath,
          "--name-only",
          "--get-regexp",
          "^(core\\.(hookspath|fsmonitor|sshcommand)|diff\\.external|diff\\..*\\.textconv)$",
        ],
        { allowFail: true },
      );
      if (cfgKeysRes.ok && cfgKeysRes.stdout.trim()) {
        const uniqueKeys = Array.from(
          new Set(
            cfgKeysRes.stdout
              .split(/\r?\n/)
              .map((k) => k.trim())
              .filter(Boolean),
          ),
        ).sort();
        for (const key of uniqueKeys) {
          const unsetRes = runGit(
            cloneReal,
            [...SAFE_CLONE_GIT_ARGS, "config", "--file", gitConfigPath, "--unset-all", key],
            { allowFail: true },
          );
          if (unsetRes.ok) {
            removed.push(`.git/config:${key}`);
          }
        }
      }
    }
  }

  return removed.sort();
}

function detectReleaseStatusFromText(rawText) {
  const normalized = rawText.replace(/\r\n/g, "\n");
  const fencedLines = computeFenceLineSet(normalized);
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
      const valMatch =
        /^(?:[-*+]\s*)?[*_`]*\b(pre-release|released)\b[*_`]*\s*(?:[—:.-]|$)/i.exec(trimmed) ??
        /release\s+status\s*[:—-]\s*[*_`]*\b(pre-release|released)\b[*_`]*(?![a-z0-9-])/i.exec(trimmed);
      if (valMatch) {
        declaredValues.add(valMatch[1].toLowerCase());
      }
      break;
    }
    hm = headingRe.exec(text);
  }

  // 2. Inline declaration outside fenced code blocks ("Release status: pre-release" / "Release status — released")
  for (const m of text.matchAll(
    /release\s+status\s*[:—-]\s*[*_`]*\b(pre-release|released)\b[*_`]*(?![a-z0-9-])/gi,
  )) {
    declaredValues.add(m[1].toLowerCase());
  }

  if (declaredValues.size > 1) {
    return { status: null, declared: true, contradictory: true };
  }
  if (declaredValues.size === 1) {
    const [only] = declaredValues;
    return { status: only, declared: true, contradictory: false };
  }
  return { status: "released", declared: false, contradictory: false };
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      options: {
        repo: { type: "string" },
        base: { type: "string" },
        head: { type: "string", default: "HEAD" },
        "out-dir": { type: "string" },
        "pr-meta-file": { type: "string" },
        "redact-pr-metadata": { type: "boolean", default: false },
        "policy-files": { type: "string", multiple: true },
        "t1-max-loc": { type: "string", default: "150" },
        "t3-min-loc": { type: "string", default: "500" },
        "purge-clone-hooks": { type: "string" },
        "confirm-disposable-clone": { type: "boolean", default: false },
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

  if (!opts.base || !opts["out-dir"]) {
    process.stderr.write("ERROR: --base <ref> and --out-dir <dir> are required.\n");
    process.exit(2);
  }

  if (opts.format !== "json" && opts.format !== "text") {
    process.stderr.write(`ERROR: Invalid --format "${opts.format}". Expected json or text.\n`);
    process.exit(2);
  }

  const t1MaxLoc = Number.parseInt(opts["t1-max-loc"], 10);
  const t3MinLoc = Number.parseInt(opts["t3-min-loc"], 10);
  if (!Number.isFinite(t1MaxLoc) || t1MaxLoc < 1 || !Number.isFinite(t3MinLoc) || t3MinLoc < t1MaxLoc) {
    process.stderr.write("ERROR: Invalid --t1-max-loc / --t3-min-loc values.\n");
    process.exit(2);
  }

  const repoDir = resolve(opts.repo ?? process.cwd());
  const outDir = resolve(opts["out-dir"]);

  if (!existsSync(repoDir) || !statSync(repoDir).isDirectory()) {
    process.stderr.write(`ERROR: --repo directory does not exist: ${repoDir}\n`);
    process.exit(2);
  }

  const repoReal = canonicalRealpath(repoDir);
  const purgeTarget = opts["purge-clone-hooks"] ? resolve(opts["purge-clone-hooks"]) : null;
  if (purgeTarget !== null && !opts["confirm-disposable-clone"]) {
    process.stderr.write(
      "ERROR: --purge-clone-hooks requires explicit --confirm-disposable-clone confirmation.\n",
    );
    process.exit(2);
  }

  // Confine --out-dir inside repo to gitignored directories
  const outParentExisting = canonicalizeMaybeMissing(outDir);
  if (isSameOrContains(repoReal, outParentExisting)) {
    const relOut = toPosix(relative(repoReal, outParentExisting));
    if (relOut === "") {
      process.stderr.write("ERROR: --out-dir must not be the repository root itself.\n");
      process.exit(2);
    }
    const ignRes = runGit(repoDir, ["check-ignore", "-q", "--no-index", relOut], { allowFail: true });
    if (!ignRes.ok) {
      process.stderr.write(
        `ERROR: --out-dir inside repository must be gitignored (got "${relOut}").\n`,
      );
      process.exit(2);
    }
  }

  const extraPolicyFiles = (opts["policy-files"] ?? [])
    .flatMap((entry) => entry.split(","))
    .map((s) => s.trim())
    .filter(Boolean);
  const policyFiles = Array.from(new Set([...DEFAULT_POLICY_FILES, ...extraPolicyFiles]));
  for (const pf of policyFiles) {
    if (pf.includes("..") || isAbsolute(pf)) {
      process.stderr.write(`ERROR: Invalid policy file path "${pf}". Must be repo-relative.\n`);
      process.exit(2);
    }
  }
  const policyPathSet = new Set(policyFiles.map((pf) => pf.replace(/^\/+/, "").toLowerCase()));

  // Resolve base, head, merge-base, and HEAD^{tree}
  const baseRes = runGit(repoDir, ["rev-parse", "--verify", `${opts.base}^{commit}`], { allowFail: true });
  const headRes = runGit(repoDir, ["rev-parse", "--verify", `${opts.head}^{commit}`], { allowFail: true });
  if (!baseRes.ok || !headRes.ok) {
    process.stderr.write(
      `ERROR: Unable to resolve git refs (base="${opts.base}", head="${opts.head}").\n`,
    );
    process.exit(3);
  }
  const baseSha = baseRes.stdout.trim();
  const headSha = headRes.stdout.trim();

  const mbRes = runGit(repoDir, ["merge-base", baseSha, headSha], { allowFail: true });
  const treeRes = runGit(repoDir, ["rev-parse", "--verify", `${headSha}^{tree}`], { allowFail: true });
  if (!mbRes.ok || !treeRes.ok) {
    process.stderr.write("ERROR: Unable to resolve merge-base or HEAD tree OID.\n");
    process.exit(3);
  }
  const mergeBaseSha = mbRes.stdout.trim();
  const headTreeOid = treeRes.stdout.trim();

  if (purgeTarget !== null) {
    const purgeErr = validateDisposableCloneTarget(purgeTarget, repoReal, headSha);
    if (purgeErr) {
      process.stderr.write(`${purgeErr}\n`);
      process.exit(2);
    }
  }

  // Compute cumulative diff stats and patch (unquoted UTF-8 paths, ext-diff & textconv disabled, canonical a/ b/ prefixes)
  const nameStatusRaw = runGit(repoDir, [
    ...SAFE_GIT_DIFF_PREFIX_ARGS,
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--name-status",
    "-z",
    mergeBaseSha,
    headSha,
  ]).stdout;
  const numstatRaw = runGit(repoDir, [
    ...SAFE_GIT_DIFF_PREFIX_ARGS,
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--numstat",
    "-z",
    mergeBaseSha,
    headSha,
  ]).stdout;
  const rawPatch = runGit(repoDir, [
    ...SAFE_GIT_DIFF_PREFIX_ARGS,
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--unified=3",
    mergeBaseSha,
    headSha,
  ]).stdout;

  const statusByPath = new Map();
  const renamedFromByPath = new Map();
  const renamedOldPaths = new Set();
  const nsTokens = nameStatusRaw.split("\0");
  for (let i = 0; i < nsTokens.length; ) {
    const status = nsTokens[i];
    if (!status) break;
    if (status.startsWith("R") || status.startsWith("C")) {
      const oldPath = toPosix(nsTokens[i + 1] ?? "");
      const newPath = toPosix(nsTokens[i + 2] ?? "");
      if (newPath) {
        statusByPath.set(newPath, status);
        if (oldPath) {
          renamedFromByPath.set(newPath, oldPath);
          renamedOldPaths.add(oldPath);
        }
      }
      i += 3;
    } else {
      const relPath = toPosix(nsTokens[i + 1] ?? "");
      if (relPath) {
        statusByPath.set(relPath, status);
      }
      i += 2;
    }
  }

  const statsByPath = new Map();
  const numTokens = numstatRaw.split("\0");
  for (let i = 0; i < numTokens.length; ) {
    const token = numTokens[i];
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
      relPath = toPosix(numTokens[i + 2] ?? "");
      i += 3;
    } else {
      relPath = toPosix(parts.slice(2).join("\t"));
      i += 1;
    }
    if (relPath) {
      statsByPath.set(relPath, { added, deleted });
    }
  }

  const alerts = [];
  const headTextCache = new Map();
  function getHeadFileText(relPath) {
    if (!relPath) return null;
    if (headTextCache.has(relPath)) return headTextCache.get(relPath);
    const showRes = runGit(repoDir, ["show", `${headSha}:${relPath}`], { allowFail: true });
    const txt = showRes.ok ? showRes.stdout : null;
    headTextCache.set(relPath, txt);
    return txt;
  }

  const { sanitizedPatch, fileHunks } = parseAndSanitizeUnifiedDiff(rawPatch, alerts, getHeadFileText);

  // Pin trusted base policy files strictly from --base ref (origin/<base>), never PR HEAD
  const pinnedPolicyFiles = [];
  let releaseStatus = "released";
  let releaseStatusDefaulted = true;
  let releaseStatusPath = null;
  for (const relPolicy of policyFiles) {
    const showRes = runGit(repoDir, ["show", `${baseSha}:${relPolicy}`], { allowFail: true });
    const modifiedInPr = statusByPath.has(relPolicy) || renamedOldPaths.has(relPolicy);
    if (showRes.ok) {
      const dest = join(outDir, "pinned-base-policy", relPolicy);
      writeAtomic(dest, showRes.stdout);
      const sha256 = createHash("sha256").update(showRes.stdout, "utf8").digest("hex");
      pinnedPolicyFiles.push({
        path: relPolicy,
        pinned_path: dest,
        source_ref: opts.base,
        source_sha: baseSha,
        sha256,
        status: "pinned",
        modified_in_pr: modifiedInPr,
      });
      if (relPolicy.toLowerCase() === "agents.md") {
        releaseStatusPath = relPolicy;
        const detected = detectReleaseStatusFromText(showRes.stdout);
        if (detected.contradictory) {
          process.stderr.write(
            `ERROR: Contradictory release_status declarations in ${relPolicy} at ${baseSha}.\n`,
          );
          process.exit(2);
        }
        releaseStatus = detected.status;
        releaseStatusDefaulted = !detected.declared;
      }
    } else {
      pinnedPolicyFiles.push({
        path: relPolicy,
        pinned_path: null,
        source_ref: opts.base,
        source_sha: baseSha,
        sha256: null,
        status: "absent_at_base",
        modified_in_pr: modifiedInPr,
      });
    }
  }

  // Audit privilege/policy paths and package lifecycle script additions
  for (const [relPath, status] of statusByPath.entries()) {
    const oldPath = renamedFromByPath.get(relPath);
    if (isPrivilegePath(relPath, policyPathSet) || (oldPath && isPrivilegePath(oldPath, policyPathSet))) {
      alerts.push({
        kind: "not_applied_policy_edit",
        path: isPrivilegePath(relPath, policyPathSet) ? relPath : oldPath,
        line: null,
        detail: `PR (${status}) modifies policy, harness, hook, or CI file; base policy pinned to --base ref and T3 escalation forced`,
      });
    } else if (relPath === "package.json" || relPath.endsWith("/package.json")) {
      const hunks = fileHunks.get(relPath);
      if (hunks && PKG_LIFECYCLE_RE.test(hunks.addedText.join("\n"))) {
        alerts.push({
          kind: "not_applied_policy_edit",
          path: relPath,
          line: hunks.addedLineNums[0] ?? null,
          detail: "PR adds or edits package lifecycle script hook; T3 security escalation forced",
        });
      }
    }
  }

  // Sanitize optional PR metadata
  let sanitizedMetaWritten = null;
  if (opts["pr-meta-file"]) {
    const metaFile = resolve(opts["pr-meta-file"]);
    if (!existsSync(metaFile)) {
      process.stderr.write(`ERROR: --pr-meta-file not found: ${metaFile}\n`);
      process.exit(2);
    }
    let rawMeta;
    try {
      rawMeta = JSON.parse(readFileSync(metaFile, "utf8"));
    } catch (err) {
      process.stderr.write(`ERROR: Invalid JSON in --pr-meta-file: ${err.message}\n`);
      process.exit(2);
    }
    const sanitizedMeta = sanitizePrMetadata(rawMeta, opts["redact-pr-metadata"], alerts);
    sanitizedMetaWritten = join(outDir, "sanitized-pr-meta.json");
    writeAtomic(sanitizedMetaWritten, `${JSON.stringify(sanitizedMeta, null, 2)}\n`);
  }

  // Evaluate per-file risk, docs-only status, and Markdown fenced code changes
  const allPaths = Array.from(statusByPath.keys());
  const directories = new Set();
  let totalAdded = 0;
  let totalDeleted = 0;
  let effectiveChangedLoc = 0;
  let allDocsOnly = true;
  let anyFencedCodeChanged = false;
  const globalTierReasons = new Set();

  if (alerts.length > 0) {
    globalTierReasons.add("untrusted_diff_alerts");
  }

  const fileEntries = [];
  for (const relPath of allPaths) {
    const status = statusByPath.get(relPath) ?? "M";
    const stat = statsByPath.get(relPath) ?? { added: 0, deleted: 0 };
    totalAdded += stat.added;
    totalDeleted += stat.deleted;
    if (!isExcludedFromLoc(relPath)) {
      effectiveChangedLoc += stat.added + stat.deleted;
    }
    directories.add(dirname(relPath));

    const hunks = fileHunks.get(relPath) ?? {
      addedText: [],
      deletedText: [],
      addedLineNums: [],
      deletedLineNums: [],
    };

    let fencedCodeChanged = false;
    let executableMdx = false;
    let activeMarkupDirective = false;
    const ext = extname(relPath).toLowerCase();
    const oldPathForRisk = renamedFromByPath.get(relPath);
    const oldExt = oldPathForRisk ? extname(oldPathForRisk).toLowerCase() : "";

    let headTextForMd = null;
    let baseTextForMd = null;
    let headFences = new Set();
    let baseFences = new Set();
    if (ext === ".md" || ext === ".mdx" || ext === ".markdown" || oldExt === ".mdx" || ext === ".rst" || ext === ".adoc") {
      headTextForMd = getHeadFileText(relPath);
      const baseShow = runGit(
        repoDir,
        ["show", `${mergeBaseSha}:${oldPathForRisk ?? relPath}`],
        { allowFail: true },
      );
      if (baseShow.ok) baseTextForMd = baseShow.stdout;
      if (ext === ".md" || ext === ".mdx" || ext === ".markdown" || oldExt === ".mdx") {
        headFences = headTextForMd !== null ? computeFenceLineSet(headTextForMd) : new Set();
        baseFences = baseTextForMd !== null ? computeFenceLineSet(baseTextForMd) : new Set();
        if (
          hunks.addedLineNums.some((n) => headFences.has(n)) ||
          hunks.deletedLineNums.some((n) => baseFences.has(n))
        ) {
          fencedCodeChanged = true;
          anyFencedCodeChanged = true;
        }
      }
      if (ext === ".rst" || ext === ".adoc") {
        const hunkCombined = [...hunks.addedText, ...hunks.deletedText].join("\n");
        activeMarkupDirective =
          hasActiveMarkupDirective(ext, headTextForMd) ||
          hasActiveMarkupDirective(ext, baseTextForMd) ||
          hasActiveMarkupDirective(ext, hunkCombined);
      }
    }

    if (ext === ".mdx" || oldExt === ".mdx") {
      const hunkCombined = [...hunks.addedText, ...hunks.deletedText].join("\n");
      executableMdx =
        hasExecutableMdxContent(headTextForMd) ||
        hasExecutableMdxContent(baseTextForMd) ||
        hasExecutableMdxContent(hunkCombined);
    }

    const newIsProse =
      ((isPureProseDocPath(relPath, policyPathSet) && !activeMarkupDirective) ||
        (ext === ".mdx" && !isPrivilegePath(relPath, policyPathSet) && !executableMdx));
    const oldIsProse =
      !oldPathForRisk ||
      (isPureProseDocPath(oldPathForRisk, policyPathSet) && !activeMarkupDirective) ||
      (oldExt === ".mdx" && !isPrivilegePath(oldPathForRisk, policyPathSet) && !executableMdx);
    const docsFile = newIsProse && oldIsProse;
    if (!docsFile) allDocsOnly = false;

    const riskReasons = [];
    let riskScore = docsFile
      ? 10
      : /(?:^|\/)(?:tests?|__tests__|spec)\//i.test(relPath) || /\.(?:test|spec)\./i.test(relPath)
        ? 20
        : 40;

    if (executableMdx) {
      riskReasons.push("executable_mdx");
    }
    if (activeMarkupDirective) {
      riskReasons.push("active_markup_directive");
    }

    if (
      isPrivilegePath(relPath, policyPathSet) ||
      (oldPathForRisk && isPrivilegePath(oldPathForRisk, policyPathSet))
    ) {
      riskScore = Math.max(riskScore, 100);
      riskReasons.push("privilege_or_policy_edit");
      globalTierReasons.add("privilege_or_policy_edit");
    }

    // M-02: Gate hunkRe away from pure non-policy prose lines; on prose docs, scan ONLY changed fenced-code lines!
    let hunkTextForRisk = "";
    if (!docsFile) {
      hunkTextForRisk = [...hunks.addedText, ...hunks.deletedText].join("\n");
    } else if (fencedCodeChanged) {
      const fencedHunkLines = [];
      for (let idx = 0; idx < hunks.addedText.length; idx += 1) {
        if (headFences.has(hunks.addedLineNums[idx])) fencedHunkLines.push(hunks.addedText[idx]);
      }
      for (let idx = 0; idx < hunks.deletedText.length; idx += 1) {
        if (baseFences.has(hunks.deletedLineNums[idx])) fencedHunkLines.push(hunks.deletedText[idx]);
      }
      hunkTextForRisk = fencedHunkLines.join("\n");
    }

    for (const dim of RISK_DIMENSIONS) {
      const pathMatched =
        !docsFile && (dim.pathRe.test(relPath) || (oldPathForRisk && dim.pathRe.test(oldPathForRisk)));
      const hunkMatched = Boolean(hunkTextForRisk && dim.hunkRe.test(hunkTextForRisk));
      if (pathMatched || hunkMatched) {
        riskScore = Math.max(riskScore, dim.score);
        riskReasons.push(dim.id);
        globalTierReasons.add(dim.id);
      }
    }

    fileEntries.push({
      path: relPath,
      status,
      added_lines: stat.added,
      deleted_lines: stat.deleted,
      risk_score: riskScore,
      risk_reasons: riskReasons,
      is_docs_only: docsFile && riskReasons.length === 0,
      executable_mdx: executableMdx,
      fenced_code_changed: fencedCodeChanged,
    });
  }

  // Semantic risk ordering (never alphabetical!)
  fileEntries.sort((a, b) => {
    if (b.risk_score !== a.risk_score) return b.risk_score - a.risk_score;
    const churnDiff = b.added_lines + b.deleted_lines - (a.added_lines + a.deleted_lines);
    if (churnDiff !== 0) return churnDiff;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });

  const directorySpread = directories.size;
  if (effectiveChangedLoc > t3MinLoc || allPaths.length > 20 || directorySpread >= 6) {
    globalTierReasons.add("large_blast_radius");
  }

  // Single authoritative invariant: docs_only is true iff tier === "T0" (zero risk triggers, zero alerts, all pure prose or empty diff)
  const effectiveDocsOnly = allDocsOnly && alerts.length === 0 && globalTierReasons.size === 0;
  let tier = "T2";
  if (globalTierReasons.size > 0) {
    tier = "T3";
  } else if (effectiveDocsOnly) {
    tier = "T0";
  } else if (effectiveChangedLoc < t1MaxLoc && allPaths.length <= 5 && directorySpread <= 2) {
    tier = "T1";
  } else {
    tier = "T2";
  }
  const fastExitEligible = tier === "T0" && effectiveDocsOnly && !anyFencedCodeChanged && alerts.length === 0;

  const exitCode = alerts.length > 0 ? 10 : 0;

  // Write sanitized diff BEFORE any disposable clone purge
  const sanitizedPatchPath = join(outDir, "sanitized-diff.patch");
  writeAtomic(sanitizedPatchPath, sanitizedPatch);

  let purgeApplied = false;
  let purgedEntries = [];
  if (purgeTarget !== null) {
    purgedEntries = purgeDisposableClone(purgeTarget);
    purgeApplied = true;
  }

  const report = {
    schema_version: "1.0",
    artifact_type: "intake-route",
    generated_at_utc: new Date().toISOString(),
    head_sha: headSha,
    head_tree_oid: headTreeOid,
    base_ref: opts.base,
    base_sha: baseSha,
    merge_base_sha: mergeBaseSha,
    release_status: releaseStatus,
    policy_source: {
      ref: opts.base,
      sha: baseSha,
      merge_base_sha: mergeBaseSha,
      path: releaseStatusPath,
      basis: "base_ref",
      defaulted_released: releaseStatusDefaulted,
      base_tip_differs_from_merge_base: baseSha !== mergeBaseSha,
    },
    tier,
    pr_tier: tier,
    tier_reasons: Array.from(globalTierReasons).sort(),
    docs_only: effectiveDocsOnly,
    fast_exit_eligible: fastExitEligible,
    fenced_code_changed: anyFencedCodeChanged,
    total_added_lines: totalAdded,
    total_deleted_lines: totalDeleted,
    effective_changed_loc: effectiveChangedLoc,
    directory_spread: directorySpread,
    files: fileEntries,
    untrusted_diff_alerts: alerts,
    pinned_policy_files: pinnedPolicyFiles,
    pr_meta_redacted: opts["redact-pr-metadata"],
    sanitized_diff_path: sanitizedPatchPath,
    sanitized_pr_meta_path: sanitizedMetaWritten,
    purge_applied: purgeApplied,
    purged_entries: purgedEntries,
    exit_code: exitCode,
  };

  writeAtomic(join(outDir, "intake-route.json"), `${JSON.stringify(report, null, 2)}\n`);

  if (opts.format === "json") {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(
      `tier=${tier} files=${fileEntries.length} loc=+${totalAdded}/-${totalDeleted} docs_only=${effectiveDocsOnly} fenced_code_changed=${anyFencedCodeChanged} alerts=${alerts.length}\n`,
    );
  }

  process.exit(exitCode);
}

try {
  main();
} catch (err) {
  process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
