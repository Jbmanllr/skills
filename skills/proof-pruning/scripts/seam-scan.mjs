#!/usr/bin/env node
/**
 * seam-scan.mjs — Deterministic comment- and string-aware scanner for leaked
 * test-only production seams (NODE_ENV === 'test', VITEST, JEST_WORKER_ID,
 * __TEST__, isTestEnv, Rust #[cfg(test)] pub helpers) and orphan test files
 * excluded from configured test runner globs.
 *
 * Zero dependencies. Node.js >= 22. Non-interactive. No network access.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

const SUPPORTED_EXTENSIONS = Object.freeze([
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
]);

const EXT_TO_LANG = new Map([
  [".js", "js"],
  [".mjs", "js"],
  [".cjs", "js"],
  [".jsx", "js"],
  [".ts", "js"],
  [".mts", "js"],
  [".cts", "js"],
  [".tsx", "js"],
  [".py", "py"],
  [".go", "go"],
  [".rs", "rs"],
]);

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".turbo",
  ".scratch",
  ".pytest_cache",
  ".mypy_cache",
  ".tox",
  ".gradle",
  ".svelte-kit",
  ".nuxt",
  "out",
]);

const ROOT_ONLY_IGNORED_DIRS = new Set([
  "build",
  "dist",
  "target",
  "coverage",
  "vendor",
]);

const TEST_DIR_NAMES = new Set([
  "test",
  "tests",
  "__tests__",
  "spec",
  "specs",
  "e2e",
  "fixtures",
  "test-fixtures",
  "__mocks__",
]);

const NON_CODE_FILENAMES = new Set([
  "license",
  "licence",
  "dockerfile",
  "makefile",
  "procfile",
  "codeowners",
]);

const NON_CODE_ASSET_EXTENSIONS = new Set([
  ".json",
  ".md",
  ".markdown",
  ".txt",
  ".yaml",
  ".yml",
  ".toml",
  ".lock",
  ".css",
  ".scss",
  ".less",
  ".html",
  ".htm",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".map",
  ".csv",
  ".tsv",
  ".sql",
  ".env",
  ".snap",
  ".xml",
  ".jsonc",
  ".jsonl",
  ".ndjson",
  ".rst",
  ".adoc",
  ".pdf",
]);

const ADVISORY_RULES = new Set(["leaked-cfg-test-pub-helper", "import-meta-vitest"]);

const KNOWN_RULES = new Set([
  "prod-test-env-branch",
  "leaked-test-only-export",
  "orphan-test-file",
  "leaked-cfg-test-pub-helper",
  "import-meta-vitest",
]);

const HELP_TEXT = `Usage: node <skill-dir>/scripts/seam-scan.mjs --root <dir> [options]

Scan production source files for leaked test-only seams and discover orphan test files
on disk that are not matched by configured runner globs.

Options:
  --root, --repo <dir> Repository or project root directory (default: current directory).
  --src-dirs <csv>     Comma-separated production source directories relative to --root.
  --test-globs <csv>   Comma-separated glob patterns for configured test files (brace-aware).
  --config <path>      Optional JSON/JS/TS/TOML runner config file (repeatable; resolved vs --root first).
  --allowlist <path>   Optional JSON or line-based allowlist (resolved vs --root first;
                       JSON entries require { file, reason, rule?, line? | maxCount? }).
  --format json|text   Output format on stdout (default: json). Warnings go to stderr.
  -h, --help           Show this help message and exit 0.

Supported source extensions:
  ${SUPPORTED_EXTENSIONS.join(", ")}
  Unrecognized code extensions in scanned source dirs are reported in unsupportedFiles.

Checks:
  prod-test-env-branch        [error]    Production logic branches on test env vars or cfg!(test)
  leaked-test-only-export     [error]    Exported test-only helper symbol in production module
  orphan-test-file            [error]    Test file on disk excluded from configured runner globs
  leaked-cfg-test-pub-helper  [advisory] Heuristic for #[cfg(test)] pub items; check ownership to
                                         distinguish idiomatic Rust unit-test modules/helpers from
                                         leaked production seams (non-blocking)
  import-meta-vitest          [advisory] Heuristic for Vitest in-source testing references; verify
                                         production dead-code elimination and no prod logic coupling

Exit codes:
  0  Clean (0 blocking unallowlisted seams and 0 orphan test files; advisories/warnings may appear)
  1  One or more blocking leaked seams or orphan test files detected
  2  CLI usage error, invalid glob/config/allowlist schema, or unreadable path
`;

function toPosix(p) {
  return sep === "\\" ? p.replaceAll("\\", "/") : p;
}

function splitGlobCsv(raw) {
  const parts = [];
  let current = "";
  let braceDepth = 0;
  let parenDepth = 0;
  let inBracket = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length) {
      current += ch + raw[i + 1];
      i += 1;
      continue;
    }
    if (inBracket) {
      current += ch;
      if (ch === "]") inBracket = false;
      continue;
    }
    if (ch === "[") {
      inBracket = true;
      current += ch;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
      current += ch;
      continue;
    }
    if (ch === "}") {
      if (braceDepth > 0) braceDepth -= 1;
      current += ch;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      current += ch;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) parenDepth -= 1;
      current += ch;
      continue;
    }
    if (ch === "," && braceDepth === 0 && parenDepth === 0) {
      const trimmed = current.trim();
      if (trimmed) parts.push(trimmed);
      current = "";
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

function resolveAgainstRootFirst(inputPath, rootAbs) {
  if (isAbsolute(inputPath)) return inputPath;
  const inRoot = resolve(rootAbs, inputPath);
  if (existsSync(inRoot)) return inRoot;
  const inCwd = resolve(inputPath);
  if (existsSync(inCwd)) return inCwd;
  return inRoot;
}

function parseArgs(argv) {
  let root = ".";
  let srcDirs = [];
  let testGlobs = [];
  let configPaths = [];
  let allowlistPath = null;
  let format = "json";
  let help = false;

  const takeValue = (idx, flag) => {
    const val = argv[idx + 1];
    if (val === undefined || val.startsWith("-") || val.trim() === "") {
      return { err: `Option ${flag} requires a non-empty value.` };
    }
    return { val };
  };

  const takeEqualsValue = (arg, flag) => {
    const val = arg.slice(flag.length + 1);
    if (val.trim() === "") {
      return { err: `Option ${flag} requires a non-empty value.` };
    }
    return { val };
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }
    if (arg === "--root" || arg === "--repo") {
      const r = takeValue(i, arg);
      if (r.err) return { error: r.err };
      root = r.val;
      i += 1;
      continue;
    }
    if (arg.startsWith("--root=")) {
      const r = takeEqualsValue(arg, "--root");
      if (r.err) return { error: r.err };
      root = r.val;
      continue;
    }
    if (arg.startsWith("--repo=")) {
      const r = takeEqualsValue(arg, "--repo");
      if (r.err) return { error: r.err };
      root = r.val;
      continue;
    }
    if (arg === "--src-dirs") {
      const r = takeValue(i, "--src-dirs");
      if (r.err) return { error: r.err };
      const dirs = r.val.split(",").map((s) => s.trim()).filter(Boolean);
      if (dirs.length === 0) return { error: "Option --src-dirs requires at least one directory." };
      srcDirs.push(...dirs);
      i += 1;
      continue;
    }
    if (arg.startsWith("--src-dirs=")) {
      const r = takeEqualsValue(arg, "--src-dirs");
      if (r.err) return { error: r.err };
      const dirs = r.val.split(",").map((s) => s.trim()).filter(Boolean);
      if (dirs.length === 0) return { error: "Option --src-dirs requires at least one directory." };
      srcDirs.push(...dirs);
      continue;
    }
    if (arg === "--test-globs") {
      const r = takeValue(i, "--test-globs");
      if (r.err) return { error: r.err };
      const globs = splitGlobCsv(r.val);
      if (globs.length === 0) return { error: "Option --test-globs requires at least one glob pattern." };
      testGlobs.push(...globs);
      i += 1;
      continue;
    }
    if (arg.startsWith("--test-globs=")) {
      const r = takeEqualsValue(arg, "--test-globs");
      if (r.err) return { error: r.err };
      const globs = splitGlobCsv(r.val);
      if (globs.length === 0) return { error: "Option --test-globs requires at least one glob pattern." };
      testGlobs.push(...globs);
      continue;
    }
    if (arg === "--config") {
      const r = takeValue(i, "--config");
      if (r.err) return { error: r.err };
      configPaths.push(r.val);
      i += 1;
      continue;
    }
    if (arg.startsWith("--config=")) {
      const r = takeEqualsValue(arg, "--config");
      if (r.err) return { error: r.err };
      configPaths.push(r.val);
      continue;
    }
    if (arg === "--allowlist") {
      const r = takeValue(i, "--allowlist");
      if (r.err) return { error: r.err };
      allowlistPath = r.val;
      i += 1;
      continue;
    }
    if (arg.startsWith("--allowlist=")) {
      const r = takeEqualsValue(arg, "--allowlist");
      if (r.err) return { error: r.err };
      allowlistPath = r.val;
      continue;
    }
    if (arg === "--format") {
      const r = takeValue(i, "--format");
      if (r.err) return { error: r.err };
      if (r.val !== "json" && r.val !== "text") {
        return { error: `Invalid --format value "${r.val}". Expected "json" or "text".` };
      }
      format = r.val;
      i += 1;
      continue;
    }
    if (arg.startsWith("--format=")) {
      const r = takeEqualsValue(arg, "--format");
      if (r.err) return { error: r.err };
      if (r.val !== "json" && r.val !== "text") {
        return { error: `Invalid --format value "${r.val}". Expected "json" or "text".` };
      }
      format = r.val;
      continue;
    }
    return { error: `Unknown argument: ${arg}` };
  }

  return { help, root, srcDirs, testGlobs, configPaths, allowlistPath, format, error: null };
}

const NON_TEST_DISCOVERY_DIRS = new Set(["fixtures", "test-fixtures", "__mocks__"]);

function isInsideNonDiscoveryDir(relPosix) {
  const parts = relPosix.split("/");
  return parts.slice(0, -1).some((seg) => NON_TEST_DISCOVERY_DIRS.has(seg.toLowerCase()));
}

function isTestFileName(relPosix, options = {}) {
  const ext = extname(relPosix).toLowerCase();
  if (NON_CODE_ASSET_EXTENSIONS.has(ext)) return false;
  const base = basename(relPosix);
  if (/\.(?:test|spec)\.[a-z0-9]+$/i.test(base)) return true;
  if (/_test\.[a-z0-9]+$/i.test(base)) return true;
  if (/^test_.*\.py$/i.test(base)) return true;
  if (
    options.hasCargoToml &&
    ext === ".rs" &&
    /(?:^|\/)tests\/(?:[^/]+\.rs|[^/]+\/main\.rs)$/i.test(relPosix)
  ) {
    return true;
  }
  if (
    /(?:^|\/)__tests__\/.+\.(?:[cm]?[jt]s|[jt]sx)$/i.test(relPosix) &&
    !/\.d\.[cm]?ts$/i.test(base) &&
    !/\.test-d\.[cm]?tsx?$/i.test(base) &&
    !isInsideNonDiscoveryDir(relPosix)
  ) {
    return true;
  }
  return false;
}

function isNonProdFileName(relPosix, options = {}) {
  const base = basename(relPosix);
  if (base.toLowerCase() === "conftest.py") return true;
  if (/\.test-d\.[cm]?tsx?$/i.test(base)) return true;
  return isTestFileName(relPosix, options);
}

function isInsideTestDir(relPosix) {
  const parts = relPosix.split("/");
  return parts.slice(0, -1).some((seg) => TEST_DIR_NAMES.has(seg.toLowerCase()));
}

function findMatchingDelim(str, startIdx, openCh, closeCh) {
  let depth = 0;
  let inBracket = false;
  for (let i = startIdx; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === "\\" && i + 1 < str.length) {
      i += 1;
      continue;
    }
    if (inBracket) {
      if (ch === "]") inBracket = false;
      continue;
    }
    if (ch === "[" && openCh !== "[") {
      inBracket = true;
      continue;
    }
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelInGroup(str, sepChar) {
  const parts = [];
  let cur = "";
  let braceDepth = 0;
  let parenDepth = 0;
  let inBracket = false;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === "\\" && i + 1 < str.length) {
      cur += ch + str[i + 1];
      i += 1;
      continue;
    }
    if (inBracket) {
      cur += ch;
      if (ch === "]") inBracket = false;
      continue;
    }
    if (ch === "[") {
      inBracket = true;
      cur += ch;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
      cur += ch;
      continue;
    }
    if (ch === "}") {
      if (braceDepth > 0) braceDepth -= 1;
      cur += ch;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      cur += ch;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) parenDepth -= 1;
      cur += ch;
      continue;
    }
    if (ch === sepChar && braceDepth === 0 && parenDepth === 0) {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

function escapeRegExpChar(ch) {
  return ".+^$|()\\{}[]*?".includes(ch) ? `\\${ch}` : ch;
}

function translateGlobPattern(glob) {
  let re = "";
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === "\\" && i + 1 < glob.length) {
      re += escapeRegExpChar(glob[i + 1]);
      i += 2;
      continue;
    }
    // Negated extglob: !(a|b)
    if (ch === "!" && glob[i + 1] === "(") {
      const close = findMatchingDelim(glob, i + 1, "(", ")");
      if (close !== -1) {
        const inner = glob.slice(i + 2, close);
        const alts = splitTopLevelInGroup(inner, "|").map(translateGlobPattern);
        // Find remaining characters in the same path segment so !(foo).test.ts allows foobar.test.ts
        let segEnd = close + 1;
        let bDepth = 0;
        let pDepth = 0;
        let inBr = false;
        while (segEnd < glob.length) {
          const sc = glob[segEnd];
          if (sc === "\\" && segEnd + 1 < glob.length) {
            segEnd += 2;
            continue;
          }
          if (inBr) {
            if (sc === "]") inBr = false;
            segEnd += 1;
            continue;
          }
          if (sc === "[") inBr = true;
          else if (sc === "{") bDepth += 1;
          else if (sc === "}" && bDepth > 0) bDepth -= 1;
          else if (sc === "(") pDepth += 1;
          else if (sc === ")" && pDepth > 0) pDepth -= 1;
          else if (sc === "/" && bDepth === 0 && pDepth === 0) break;
          segEnd += 1;
        }
        const rawSegTail = glob.slice(close + 1, segEnd);
        const segTailRe =
          rawSegTail && !rawSegTail.includes("!(") ? translateGlobPattern(rawSegTail) : "";
        const wholeSegment = (i === 0 || glob[i - 1] === "/") && rawSegTail === "";
        const bodyClass = wholeSegment ? "[^/]+" : "[^/]*";
        re += `(?:(?!(?:${alts.join("|")})${segTailRe}(?=/|$))${bodyClass})`;
        i = close + 1;
        continue;
      }
    }
    // Extglob: ?(...), @(...), +(...), *(...)
    if (
      (ch === "?" || ch === "@" || ch === "+" || (ch === "*" && glob[i + 1] !== "*")) &&
      glob[i + 1] === "("
    ) {
      const close = findMatchingDelim(glob, i + 1, "(", ")");
      if (close !== -1) {
        const inner = glob.slice(i + 2, close);
        const alts = splitTopLevelInGroup(inner, "|").map(translateGlobPattern);
        const quant = ch === "@" ? "" : ch;
        re += `(?:${alts.join("|")})${quant}`;
        i = close + 1;
        continue;
      }
    }
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 3;
        } else {
          re += ".*";
          i += 2;
        }
      } else {
        re += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      re += "[^/]";
      i += 1;
    } else if (ch === "{") {
      const close = findMatchingDelim(glob, i, "{", "}");
      if (close !== -1) {
        const inner = glob.slice(i + 1, close);
        const alts = splitTopLevelInGroup(inner, ",").map(translateGlobPattern);
        re += `(?:${alts.join("|")})`;
        i = close + 1;
      } else {
        re += "\\{";
        i += 1;
      }
    } else if (ch === "[") {
      let j = i + 1;
      let cls = "[";
      if (j < glob.length && (glob[j] === "!" || glob[j] === "^")) {
        cls += "^";
        j += 1;
      }
      if (j < glob.length && glob[j] === "]") {
        cls += "\\]";
        j += 1;
      }
      let closed = false;
      while (j < glob.length) {
        if (glob[j] === "\\" && j + 1 < glob.length) {
          cls += glob[j] + glob[j + 1];
          j += 2;
          continue;
        }
        if (glob[j] === "]") {
          cls += "]";
          j += 1;
          closed = true;
          break;
        }
        cls += glob[j];
        j += 1;
      }
      if (closed) {
        re += cls;
        i = j;
      } else {
        re += "\\[";
        i += 1;
      }
    } else if (".+^$|()\\}]".includes(ch)) {
      re += `\\${ch}`;
      i += 1;
    } else {
      re += ch;
      i += 1;
    }
  }
  return re;
}

function globToRegExp(rawGlob) {
  let glob = toPosix(String(rawGlob).trim());
  glob = glob.replace(/^(?:\.\/|<rootDir>\/)+/, "");
  if (glob.endsWith("/")) glob = `${glob}**`;
  if (!glob) {
    return { regex: null, error: `Empty test glob pattern "${rawGlob}".` };
  }
  const body = translateGlobPattern(glob);
  try {
    return { regex: new RegExp(`^${body}$`), error: null };
  } catch (err) {
    return {
      regex: null,
      error: `Invalid test glob "${rawGlob}" (compiled to /^${body}$/): ${err.message}`,
    };
  }
}

function isNegatedGlobPrefix(pattern) {
  return pattern.startsWith("!") && !pattern.startsWith("!(");
}

function normalizeRootDirRegex(pattern) {
  let raw = String(pattern).trim();
  let anchoredRoot = false;
  if (raw.startsWith("^<rootDir>/")) {
    anchoredRoot = true;
    raw = raw.slice("^<rootDir>/".length);
  } else if (raw.startsWith("<rootDir>/")) {
    anchoredRoot = true;
    raw = raw.slice("<rootDir>/".length);
  }
  return { raw, anchoredRoot };
}

function compileIncludePattern(entry) {
  const { pattern, kind = "glob", flags = "", dirPrefix = "" } = entry;
  if (kind === "jest-regex" || kind === "regex") {
    const { raw, anchoredRoot } = normalizeRootDirRegex(pattern);
    try {
      const re = new RegExp(anchoredRoot ? `^${raw}` : raw, flags);
      return {
        matcher: (rel) => {
          if (dirPrefix && !rel.startsWith(`${dirPrefix}/`)) return false;
          return re.test(rel) || (!anchoredRoot && re.test(`/${rel}`));
        },
        error: null,
      };
    } catch (err) {
      return {
        matcher: null,
        error: `Invalid test regex "${pattern}": ${err.message}`,
      };
    }
  }
  const compiled = globToRegExp(pattern);
  if (compiled.error) return { matcher: null, error: compiled.error };
  return {
    matcher: (rel) => {
      if (dirPrefix && !rel.startsWith(`${dirPrefix}/`)) return false;
      return compiled.regex.test(rel);
    },
    error: null,
  };
}

function compileExcludePattern(entry) {
  const { pattern, kind, flags = "", dirPrefix = "" } = entry;
  if (kind === "jest-regex") {
    const { raw, anchoredRoot } = normalizeRootDirRegex(pattern);
    if (raw.includes("**") || raw.startsWith("*")) {
      const compiled = globToRegExp(raw);
      if (compiled.error) return { matcher: null, error: compiled.error };
      return { matcher: (rel) => compiled.regex.test(rel), error: null };
    }
    try {
      const re = new RegExp(anchoredRoot ? `^${raw}` : raw, flags);
      return {
        matcher: (rel) => re.test(rel) || (!anchoredRoot && re.test(`/${rel}`)),
        error: null,
      };
    } catch (err) {
      return {
        matcher: null,
        error: `Invalid testPathIgnorePatterns regex "${pattern}": ${err.message}`,
      };
    }
  }
  if (kind === "regex") {
    try {
      const re = new RegExp(String(pattern), flags);
      return {
        matcher: (rel) => {
          if (dirPrefix && !rel.startsWith(`${dirPrefix}/`)) return false;
          return re.test(rel) || re.test(`/${rel}`);
        },
        error: null,
      };
    } catch (err) {
      return {
        matcher: null,
        error: `Invalid exclude regex "${pattern}": ${err.message}`,
      };
    }
  }
  const compiled = globToRegExp(pattern);
  if (compiled.error) return { matcher: null, error: compiled.error };
  return { matcher: (rel) => compiled.regex.test(rel), error: null };
}

function stripTomlComments(raw) {
  const src = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const out = [];
  let i = 0;
  const len = src.length;
  while (i < len) {
    const ch = src[i];
    if (ch === "#") {
      while (i < len && src[i] !== "\n") {
        out.push(" ");
        i += 1;
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && src[i + 1] === ch && src[i + 2] === ch) {
      const q = ch;
      out.push(q, q, q);
      i += 3;
      while (i < len && !(src[i] === q && src[i + 1] === q && src[i + 2] === q)) {
        if (q === '"' && src[i] === "\\" && i + 1 < len) {
          out.push(src[i], src[i + 1]);
          i += 2;
          continue;
        }
        out.push(src[i]);
        i += 1;
      }
      if (i + 2 < len) {
        out.push(q, q, q);
        i += 3;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      out.push(q);
      i += 1;
      while (i < len && src[i] !== q && src[i] !== "\n") {
        if (q === '"' && src[i] === "\\" && i + 1 < len) {
          out.push(src[i], src[i + 1]);
          i += 2;
          continue;
        }
        out.push(src[i]);
        i += 1;
      }
      if (i < len && src[i] === q) {
        out.push(q);
        i += 1;
      }
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join("");
}

function readQuotedString(text, startIdx) {
  const q = text[startIdx];
  if (q !== "'" && q !== '"' && q !== "`") return null;
  let i = startIdx + 1;
  let value = "";
  while (i < text.length && text[i] !== q) {
    if (text[i] === "\\" && i + 1 < text.length) {
      const nxt = text[i + 1];
      if (nxt === "n") value += "\n";
      else if (nxt === "t") value += "\t";
      else if (nxt === "r") value += "\r";
      else value += nxt;
      i += 2;
      continue;
    }
    if (q !== "`" && text[i] === "\n") break;
    value += text[i];
    i += 1;
  }
  if (i < text.length && text[i] === q) {
    return { value, endIdx: i + 1 };
  }
  return null;
}

function readRegexLiteral(text, startIdx) {
  if (text[startIdx] !== "/") return null;
  let i = startIdx + 1;
  let inClass = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n") return null;
    if (ch === "\\" && i + 1 < text.length && text[i + 1] !== "\n") {
      i += 2;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      i += 1;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      i += 1;
      continue;
    }
    if (ch === "/") {
      const body = text.slice(startIdx + 1, i);
      let f = i + 1;
      while (f < text.length && /[a-zA-Z]/.test(text[f])) f += 1;
      return { pattern: body, flags: text.slice(i + 1, f), endIdx: f };
    }
    i += 1;
  }
  return null;
}

function readTomlString(text, startIdx) {
  const q = text[startIdx];
  if (q !== "'" && q !== '"') return null;
  const isTriple = text[startIdx + 1] === q && text[startIdx + 2] === q;
  if (isTriple) {
    let i = startIdx + 3;
    if (text[i] === "\n") i += 1;
    let value = "";
    while (i < text.length && !(text[i] === q && text[i + 1] === q && text[i + 2] === q)) {
      if (q === '"' && text[i] === "\\" && i + 1 < text.length) {
        const nxt = text[i + 1];
        if (nxt === "\n" || nxt === " " || nxt === "\t") {
          // TOML line-ending backslash trims whitespace and newlines
          let k = i + 1;
          while (k < text.length && (text[k] === " " || text[k] === "\t")) k += 1;
          if (text[k] === "\n") {
            k += 1;
            while (k < text.length && (text[k] === " " || text[k] === "\t" || text[k] === "\n")) k += 1;
            i = k;
            continue;
          }
        }
        if (nxt === "n") value += "\n";
        else if (nxt === "t") value += "\t";
        else if (nxt === "r") value += "\r";
        else value += nxt;
        i += 2;
        continue;
      }
      value += text[i];
      i += 1;
    }
    if (i + 2 < text.length && text[i] === q && text[i + 1] === q && text[i + 2] === q) {
      return { value, endIdx: i + 3 };
    }
    return null;
  }
  if (q === "'") {
    let i = startIdx + 1;
    let value = "";
    while (i < text.length && text[i] !== "'" && text[i] !== "\n") {
      value += text[i];
      i += 1;
    }
    if (i < text.length && text[i] === "'") {
      return { value, endIdx: i + 1 };
    }
    return null;
  }
  return readQuotedString(text, startIdx);
}

function extractTomlArrayStrings(text, openBracketIdx) {
  if (text[openBracketIdx] !== "[") return { strings: [], endIdx: openBracketIdx };
  const strings = [];
  let depth = 1;
  let i = openBracketIdx + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      const parsed = readTomlString(text, i);
      if (parsed) {
        if (depth === 1 && parsed.value.trim()) {
          strings.push(parsed.value.trim());
        }
        i = parsed.endIdx;
        continue;
      }
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") depth -= 1;
    i += 1;
  }
  return { strings, endIdx: i };
}

function extractJsArrayItems(codeOnly, noComments, openBracketIdx) {
  if (codeOnly[openBracketIdx] !== "[") {
    return { items: [], hasObjects: false, endIdx: openBracketIdx };
  }
  const items = [];
  let hasObjects = false;
  let depth = 1;
  let braceDepth = 0;
  let i = openBracketIdx + 1;
  while (i < codeOnly.length && depth > 0) {
    const ch = codeOnly[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      const parsed = readQuotedString(noComments, i);
      if (parsed) {
        if (depth === 1 && braceDepth === 0 && parsed.value.trim()) {
          items.push({ value: parsed.value.trim(), isRegex: false });
        }
        i = parsed.endIdx;
        continue;
      }
    }
    if (ch === "/" && depth === 1 && braceDepth === 0) {
      const rx = readRegexLiteral(noComments, i);
      if (rx) {
        items.push({ value: rx.pattern, flags: rx.flags, isRegex: true });
        i = rx.endIdx;
        continue;
      }
    }
    if (ch === "{") {
      hasObjects = true;
      braceDepth += 1;
    } else if (ch === "}" && braceDepth > 0) {
      braceDepth -= 1;
    } else if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
    }
    i += 1;
  }
  return { items, hasObjects, endIdx: i };
}

function normalizeTestDir(rawDir) {
  if (!rawDir) return "";
  let clean = toPosix(String(rawDir).trim()).replace(/^(?:\.\/|<rootDir>\/)+/, "");
  clean = clean.replace(/^\/+|\/+$/g, "");
  if (clean === ".") return "";
  return clean;
}

function applyTestDirToGlob(glob, dirPrefix) {
  if (!dirPrefix) return glob;
  const clean = toPosix(glob.trim()).replace(/^(?:\.\/|<rootDir>\/)+/, "");
  if (!clean) return "";
  if (clean.startsWith(`${dirPrefix}/`) || clean.startsWith(`**/${dirPrefix}/`)) {
    return clean;
  }
  if (clean.startsWith("**/")) {
    return `${dirPrefix}/${clean}`;
  }
  if (!clean.includes("/")) {
    return `${dirPrefix}/**/${clean}`;
  }
  return `${dirPrefix}/${clean}`;
}

function normalizePytestPattern(pat) {
  const clean = toPosix(pat.trim());
  if (!clean) return "";
  return clean.includes("/") ? clean : `**/${clean}`;
}

function extractGlobsFromJsConfig(raw) {
  const { noComments, codeOnly } = lexForSeamScan(raw, "js");
  const len = codeOnly.length;

  const isIdentStart = (c) => /[A-Za-z_$]/.test(c);
  const isIdentCont = (c) => /[A-Za-z0-9_$]/.test(c);

  const createScope = () => ({
    includes: [],
    testMatchItems: [],
    excludes: [],
    testIgnoreItems: [],
    testDir: null,
  });

  const rootScope = createScope();
  const projectScopes = [];
  // Each frame: { key, expectKey, parenDepth, bracketDepth, projectsBracketDepth, projectScope }
  const objectStack = [];
  let i = 0;

  const skipWs = () => {
    while (i < len && /\s/.test(codeOnly[i])) i += 1;
  };

  const getKeyPath = () => objectStack.map((f) => f.key).filter(Boolean);

  const getCurrentScope = () => {
    for (let s = objectStack.length - 1; s >= 0; s -= 1) {
      if (objectStack[s].projectScope) return objectStack[s].projectScope;
    }
    return rootScope;
  };

  const recordPropItems = (propName, items, keyPath) => {
    if (keyPath.includes("coverage")) return;
    const scope = getCurrentScope();
    const parentKey = keyPath.length > 0 ? keyPath[keyPath.length - 1] : null;
    if (propName === "testDir") {
      const firstStr = items.find((it) => !it.isRegex && it.value);
      if (firstStr) scope.testDir = normalizeTestDir(firstStr.value);
      return;
    }
    if (propName === "testMatch") {
      for (const it of items) {
        if (!it.isRegex && isNegatedGlobPrefix(it.value)) {
          const neg = it.value.slice(1).trim();
          if (neg) scope.excludes.push({ pattern: neg, kind: "glob" });
        } else {
          scope.testMatchItems.push(it);
        }
      }
      return;
    }
    if (propName === "testRegex") {
      for (const it of items) {
        scope.includes.push({
          pattern: it.value,
          kind: "jest-regex",
          flags: it.flags || "",
        });
      }
      return;
    }
    if (
      propName === "includeGlob" ||
      propName === "includeGlobs" ||
      propName === "testGlobs" ||
      (propName === "include" && parentKey === "test")
    ) {
      for (const it of items) {
        if (it.isRegex) {
          scope.includes.push({ pattern: it.value, kind: "regex", flags: it.flags || "" });
        } else if (isNegatedGlobPrefix(it.value)) {
          const neg = it.value.slice(1).trim();
          if (neg) scope.excludes.push({ pattern: neg, kind: "glob" });
        } else {
          scope.includes.push({ pattern: it.value, kind: "glob" });
        }
      }
      return;
    }
    if (propName === "testPathIgnorePatterns") {
      for (const it of items) {
        scope.excludes.push({
          pattern: it.value,
          kind: "jest-regex",
          flags: it.flags || "",
        });
      }
      return;
    }
    if (propName === "testIgnore") {
      for (const it of items) {
        scope.testIgnoreItems.push(it);
      }
      return;
    }
    if (propName === "exclude" && parentKey === "test") {
      for (const it of items) {
        scope.excludes.push({
          pattern: it.value,
          kind: it.isRegex ? "regex" : "glob",
          flags: it.flags || "",
        });
      }
    }
  };

  while (i < len) {
    skipWs();
    if (i >= len) break;
    const ch = codeOnly[i];
    const top = objectStack.length > 0 ? objectStack[objectStack.length - 1] : null;

    // Property key inside an object literal
    if (top && top.expectKey && top.parenDepth === 0 && top.bracketDepth === 0) {
      let propName = null;
      let afterKeyIdx = i;
      if (ch === "'" || ch === '"') {
        const q = readQuotedString(noComments, i);
        if (q) {
          propName = q.value;
          afterKeyIdx = q.endIdx;
        }
      } else if (isIdentStart(ch)) {
        let j = i + 1;
        while (j < len && isIdentCont(codeOnly[j])) j += 1;
        propName = codeOnly.slice(i, j);
        afterKeyIdx = j;
      }

      if (propName !== null) {
        let k = afterKeyIdx;
        while (k < len && /\s/.test(codeOnly[k])) k += 1;
        if (codeOnly[k] === ":" && codeOnly[k + 1] !== ":") {
          k += 1;
          while (k < len && /\s/.test(codeOnly[k])) k += 1;
          top.expectKey = false;
          const keyPath = getKeyPath();
          if (codeOnly[k] === "{") {
            objectStack.push({
              key: propName,
              expectKey: true,
              parenDepth: 0,
              bracketDepth: 0,
              projectsBracketDepth: null,
              projectScope: null,
            });
            i = k + 1;
            continue;
          }
          if (codeOnly[k] === "[") {
            const arr = extractJsArrayItems(codeOnly, noComments, k);
            recordPropItems(propName, arr.items, keyPath);
            // Walk inside arrays that contain objects (e.g. projects: [{ test: { include: [...] } }])
            if (arr.hasObjects) {
              top.bracketDepth += 1;
              if (propName === "projects" && !keyPath.includes("coverage")) {
                top.projectsBracketDepth = top.bracketDepth;
              }
              i = k + 1;
            } else {
              i = arr.endIdx;
            }
            continue;
          }
          if (codeOnly[k] === "'" || codeOnly[k] === '"' || codeOnly[k] === "`") {
            const strVal = readQuotedString(noComments, k);
            if (strVal) {
              if (strVal.value.trim()) {
                recordPropItems(propName, [{ value: strVal.value.trim(), isRegex: false }], keyPath);
              }
              i = strVal.endIdx;
              continue;
            }
          }
          if (codeOnly[k] === "/") {
            const rx = readRegexLiteral(noComments, k);
            if (rx) {
              recordPropItems(
                propName,
                [{ value: rx.pattern, flags: rx.flags, isRegex: true }],
                keyPath,
              );
              i = rx.endIdx;
              continue;
            }
          }
          i = k;
          continue;
        }
      }
    }

    if (ch === "'" || ch === '"' || ch === "`") {
      const q = readQuotedString(noComments, i);
      i = q ? q.endIdx : i + 1;
      continue;
    }
    if (ch === "{") {
      let projectScope = null;
      if (top && top.projectsBracketDepth !== null && top.bracketDepth === top.projectsBracketDepth) {
        projectScope = createScope();
        projectScopes.push(projectScope);
      }
      objectStack.push({
        key: null,
        expectKey: true,
        parenDepth: 0,
        bracketDepth: 0,
        projectsBracketDepth: null,
        projectScope,
      });
      i += 1;
      continue;
    }
    if (ch === "}") {
      if (objectStack.length > 0) objectStack.pop();
      i += 1;
      continue;
    }
    if (ch === "(") {
      if (top) top.parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ")") {
      if (top && top.parenDepth > 0) top.parenDepth -= 1;
      i += 1;
      continue;
    }
    if (ch === "[") {
      if (top) top.bracketDepth += 1;
      i += 1;
      continue;
    }
    if (ch === "]") {
      if (top && top.bracketDepth > 0) {
        if (top.projectsBracketDepth === top.bracketDepth) {
          top.projectsBracketDepth = null;
        }
        top.bracketDepth -= 1;
      }
      i += 1;
      continue;
    }
    if (ch === ",") {
      if (top && top.parenDepth === 0 && top.bracketDepth === 0) {
        top.expectKey = true;
      }
      i += 1;
      continue;
    }
    i += 1;
  }

  const finalizeScope = (scope, inheritedTestDir = null) => {
    const dirPrefix = scope.testDir !== null ? scope.testDir : inheritedTestDir || "";
    const includes = [...scope.includes];
    const excludes = [...scope.excludes];

    for (const it of scope.testMatchItems) {
      if (it.isRegex) {
        includes.push({ pattern: it.value, kind: "regex", flags: it.flags || "", dirPrefix });
      } else {
        const pat = applyTestDirToGlob(it.value, dirPrefix);
        if (pat) includes.push({ pattern: pat, kind: "glob" });
      }
    }
    // Playwright testDir without explicit testMatch defaults to **/*.{test,spec}.?(c|m)[jt]s?(x) under testDir
    if (includes.length === 0 && scope.testDir !== null) {
      const defGlob = scope.testDir
        ? `${scope.testDir}/**/*.{test,spec}.?(c|m)[jt]s?(x)`
        : "**/*.{test,spec}.?(c|m)[jt]s?(x)";
      includes.push({ pattern: defGlob, kind: "glob" });
    }
    for (const it of scope.testIgnoreItems) {
      if (it.isRegex) {
        excludes.push({ pattern: it.value, kind: "regex", flags: it.flags || "", dirPrefix });
      } else {
        const pat = applyTestDirToGlob(it.value, dirPrefix);
        if (pat) excludes.push({ pattern: pat, kind: "glob" });
      }
    }
    return { includes, excludes };
  };

  const groups = [];
  if (projectScopes.length > 0) {
    const rootFinal = finalizeScope(rootScope, null);
    if (rootFinal.includes.length > 0 && rootScope.testDir === null) {
      groups.push(rootFinal);
    }
    for (const ps of projectScopes) {
      const finalized = finalizeScope(ps, rootScope.testDir);
      if (finalized.includes.length > 0) {
        groups.push(finalized);
      }
    }
    if (groups.length === 0 && rootFinal.includes.length > 0) {
      groups.push(rootFinal);
    }
  } else {
    const rootFinal = finalizeScope(rootScope, null);
    if (rootFinal.includes.length > 0 || rootFinal.excludes.length > 0) {
      groups.push(rootFinal);
    }
  }

  return { groups };
}

function extractGlobsFromTomlConfig(raw) {
  const clean = stripTomlComments(raw);
  const pythonFiles = [];
  const testpaths = [];
  const excludes = [];
  let section = "";
  let i = 0;
  const len = clean.length;

  const isPytestSection = (sec) =>
    sec === "" || sec === "pytest" || sec === "tool.pytest" || sec.startsWith("tool.pytest.");

  const recordTomlKeyTokens = (key, tokens) => {
    if (!isPytestSection(section)) return;
    if (key === "python_files") {
      for (const tok of tokens) {
        if (tok.trim()) pythonFiles.push(tok.trim());
      }
    } else if (key === "testpaths") {
      for (const tok of tokens) {
        const cleanDir = toPosix(tok.trim()).replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
        if (cleanDir) testpaths.push(cleanDir);
      }
    } else if (key === "exclude") {
      for (const tok of tokens) {
        if (tok.trim()) excludes.push({ pattern: tok.trim(), kind: "glob" });
      }
    } else if (key === "norecursedirs") {
      for (const tok of tokens) {
        const cleanDir = toPosix(tok.trim()).replace(/^\/+|\/+$/g, "");
        if (cleanDir) {
          excludes.push({
            pattern: cleanDir.includes("/") ? `${cleanDir}/**` : `**/${cleanDir}/**`,
            kind: "glob",
          });
        }
      }
    }
  };

  while (i < len) {
    // Move to line start content
    while (i < len && (clean[i] === " " || clean[i] === "\t" || clean[i] === "\n")) i += 1;
    if (i >= len) break;

    // Section header [tool.pytest.ini_options]
    if (clean[i] === "[") {
      const close = clean.indexOf("]", i + 1);
      const nl = clean.indexOf("\n", i + 1);
      if (close !== -1 && (nl === -1 || close < nl)) {
        section = clean
          .slice(i + 1, close)
          .replace(/^\[|\]$/g, "")
          .trim();
        i = close + 1;
        continue;
      }
    }

    // Key = value
    const lineEnd = clean.indexOf("\n", i);
    const keyMatch = /^([A-Za-z0-9_-]+)\s*=\s*/.exec(clean.slice(i, lineEnd === -1 ? len : lineEnd));
    if (keyMatch) {
      const key = keyMatch[1];
      let valIdx = i + keyMatch[0].length;
      while (valIdx < len && (clean[valIdx] === " " || clean[valIdx] === "\t")) valIdx += 1;

      if (clean[valIdx] === "[") {
        const arr = extractTomlArrayStrings(clean, valIdx);
        recordTomlKeyTokens(key, arr.strings);
        i = arr.endIdx;
        continue;
      }

      if (clean[valIdx] === '"' || clean[valIdx] === "'") {
        const q = readTomlString(clean, valIdx);
        if (q) {
          recordTomlKeyTokens(key, q.value.trim().split(/\s+/).filter(Boolean));
          i = q.endIdx;
          continue;
        }
      }
    }

    i = lineEnd === -1 ? len : lineEnd + 1;
  }

  const includes = [];
  if (testpaths.length > 0) {
    const effectiveFiles = pythonFiles.length > 0 ? pythonFiles : ["test_*.py", "*_test.py"];
    for (const tp of testpaths) {
      for (const fp of effectiveFiles) {
        const cleanFp = toPosix(fp).replace(/^\.\//, "");
        if (!cleanFp) continue;
        if (tp === ".") {
          const norm = normalizePytestPattern(cleanFp);
          if (norm) includes.push({ pattern: norm, kind: "glob" });
        } else if (cleanFp.startsWith(`${tp}/`)) {
          includes.push({ pattern: cleanFp, kind: "glob" });
        } else if (cleanFp.includes("/")) {
          includes.push({ pattern: `${tp}/${cleanFp}`, kind: "glob" });
        } else {
          includes.push({ pattern: `${tp}/**/${cleanFp}`, kind: "glob" });
        }
      }
    }
  } else {
    for (const fp of pythonFiles) {
      const norm = normalizePytestPattern(fp);
      if (norm) includes.push({ pattern: norm, kind: "glob" });
    }
  }

  return { groups: includes.length > 0 || excludes.length > 0 ? [{ includes, excludes }] : [] };
}

function extractGlobsFromConfig(absConfigPath) {
  let raw;
  try {
    raw = readFileSync(absConfigPath, "utf8");
  } catch (err) {
    return {
      error: `Failed to read --config "${absConfigPath}": ${err.message}`,
      groups: [],
    };
  }

  const ext = extname(absConfigPath).toLowerCase();

  if (ext === ".json") {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return {
        error: `Invalid JSON in --config "${absConfigPath}": ${err.message}`,
        groups: [],
      };
    }
    const pushStrings = (val, target) => {
      if (typeof val === "string" && val.trim()) target.push(val.trim());
      else if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === "string" && item.trim()) target.push(item.trim());
        }
      }
    };
    const extractJsonObjGroup = (obj, inheritedTestDir = "") => {
      const includes = [];
      const excludes = [];
      const dirPrefix =
        typeof obj.testDir === "string" ? normalizeTestDir(obj.testDir) : inheritedTestDir;
      const addGlobs = (val, applyDir = false) => {
        const tmp = [];
        pushStrings(val, tmp);
        for (const pat of tmp) {
          if (isNegatedGlobPrefix(pat)) {
            const neg = pat.slice(1).trim();
            if (neg) excludes.push({ pattern: neg, kind: "glob" });
          } else {
            const finalPat = applyDir ? applyTestDirToGlob(pat, dirPrefix) : pat;
            if (finalPat) includes.push({ pattern: finalPat, kind: "glob" });
          }
        }
      };
      const addRegexIncludes = (val) => {
        const tmp = [];
        pushStrings(val, tmp);
        for (const pat of tmp) includes.push({ pattern: pat, kind: "jest-regex", dirPrefix });
      };
      const addExcludes = (val, kind, applyDir = false) => {
        const tmp = [];
        pushStrings(val, tmp);
        for (const pat of tmp) {
          const finalPat = applyDir && kind === "glob" ? applyTestDirToGlob(pat, dirPrefix) : pat;
          if (finalPat) excludes.push({ pattern: finalPat, kind });
        }
      };
      addGlobs(obj.includeGlob);
      addGlobs(obj.includeGlobs);
      addGlobs(obj.testMatch, Boolean(dirPrefix));
      addGlobs(obj.testGlobs);
      addGlobs(obj.include);
      addGlobs(obj.specs);
      addRegexIncludes(obj.testRegex);
      addExcludes(obj.exclude, "glob");
      addExcludes(obj.testIgnore, "glob", Boolean(dirPrefix));
      addExcludes(obj.testPathIgnorePatterns, "jest-regex");
      if (obj.test && typeof obj.test === "object") {
        addGlobs(obj.test.include);
        addGlobs(obj.test.includeGlob);
        addGlobs(obj.test.testMatch, Boolean(dirPrefix));
        addRegexIncludes(obj.test.testRegex);
        addExcludes(obj.test.exclude, "glob");
        addExcludes(obj.test.testIgnore, "glob", Boolean(dirPrefix));
        addExcludes(obj.test.testPathIgnorePatterns, "jest-regex");
      }
      if (obj.jest && typeof obj.jest === "object") {
        addGlobs(obj.jest.testMatch);
        addRegexIncludes(obj.jest.testRegex);
        addExcludes(obj.jest.testPathIgnorePatterns, "jest-regex");
      }
      if (includes.length === 0 && typeof obj.testDir === "string") {
        const defGlob = dirPrefix
          ? `${dirPrefix}/**/*.{test,spec}.?(c|m)[jt]s?(x)`
          : "**/*.{test,spec}.?(c|m)[jt]s?(x)";
        includes.push({ pattern: defGlob, kind: "glob" });
      }
      return { includes, excludes, dirPrefix };
    };

    const groups = [];
    if (parsed && typeof parsed === "object") {
      const rootGrp = extractJsonObjGroup(parsed);
      if (Array.isArray(parsed.projects) && parsed.projects.some((p) => p && typeof p === "object")) {
        if (rootGrp.includes.length > 0 && typeof parsed.testDir !== "string") {
          groups.push({ includes: rootGrp.includes, excludes: rootGrp.excludes });
        }
        for (const p of parsed.projects) {
          if (p && typeof p === "object") {
            const pg = extractJsonObjGroup(p, rootGrp.dirPrefix);
            if (pg.includes.length > 0) {
              groups.push({ includes: pg.includes, excludes: pg.excludes });
            }
          }
        }
        if (groups.length === 0 && rootGrp.includes.length > 0) {
          groups.push({ includes: rootGrp.includes, excludes: rootGrp.excludes });
        }
      } else if (rootGrp.includes.length > 0 || rootGrp.excludes.length > 0) {
        groups.push({ includes: rootGrp.includes, excludes: rootGrp.excludes });
      }
    }
    return { error: null, groups };
  }

  if (ext === ".toml") {
    const res = extractGlobsFromTomlConfig(raw);
    return { error: null, groups: res.groups };
  }

  const res = extractGlobsFromJsConfig(raw);
  return { error: null, groups: res.groups };
}

const ALLOWED_ALLOWLIST_KEYS = new Set(["file", "rule", "line", "maxCount", "reason"]);

function loadAllowlist(absAllowlistPath) {
  let raw;
  try {
    raw = readFileSync(absAllowlistPath, "utf8");
  } catch (err) {
    return { error: `Failed to read --allowlist "${absAllowlistPath}": ${err.message}`, entries: [] };
  }

  const trimmed = raw.trim();
  if (!trimmed) return { error: null, entries: [] };

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      return { error: `Invalid JSON in --allowlist "${absAllowlistPath}": ${err.message}`, entries: [] };
    }
    let items = null;
    if (Array.isArray(parsed)) {
      items = parsed;
    } else if (parsed && typeof parsed === "object") {
      const topKeys = Object.keys(parsed);
      const badTopKeys = topKeys.filter((k) => k !== "entries" && k !== "allowlist");
      if (badTopKeys.length > 0) {
        return {
          error: `Allowlist JSON contains unknown top-level key(s): ${badTopKeys.join(", ")}. Expected "entries" or "allowlist".`,
          entries: [],
        };
      }
      if (Array.isArray(parsed.entries)) items = parsed.entries;
      else if (Array.isArray(parsed.allowlist)) items = parsed.allowlist;
    }
    if (!items) {
      return {
        error: `Allowlist JSON must be an array or an object with an "entries" array.`,
        entries: [],
      };
    }
    const entries = [];
    for (let idx = 0; idx < items.length; idx += 1) {
      const item = items[idx];
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return {
          error: `Allowlist entry #${idx + 1} must be an object with { file, reason, rule?, line? | maxCount? }.`,
          entries: [],
        };
      }
      const unknownKeys = Object.keys(item).filter((k) => !ALLOWED_ALLOWLIST_KEYS.has(k));
      if (unknownKeys.length > 0) {
        return {
          error: `Allowlist entry #${idx + 1} contains unknown key(s): ${unknownKeys.join(", ")}. Allowed keys: file, rule, line, maxCount, reason.`,
          entries: [],
        };
      }
      if (typeof item.file !== "string" || item.file.trim() === "") {
        return {
          error: `Allowlist entry #${idx + 1} requires a non-empty string "file".`,
          entries: [],
        };
      }
      if (typeof item.reason !== "string" || item.reason.trim() === "") {
        return {
          error: `Allowlist entry #${idx + 1} ("${item.file}") requires a non-empty string "reason".`,
          entries: [],
        };
      }
      let rule = null;
      if (item.rule !== undefined && item.rule !== null) {
        if (typeof item.rule !== "string" || item.rule.trim() === "") {
          return {
            error: `Allowlist entry #${idx + 1} ("${item.file}") has invalid "rule": expected a non-empty rule ID string.`,
            entries: [],
          };
        }
        rule = item.rule.trim();
        if (!KNOWN_RULES.has(rule)) {
          return {
            error: `Allowlist entry #${idx + 1} ("${item.file}") has unknown rule "${rule}". Known rules: ${[...KNOWN_RULES].join(", ")}.`,
            entries: [],
          };
        }
      }
      let line = null;
      if (item.line !== undefined && item.line !== null) {
        if (!Number.isInteger(item.line) || item.line < 1) {
          return {
            error: `Allowlist entry #${idx + 1} ("${item.file}") has invalid "line": expected a positive integer.`,
            entries: [],
          };
        }
        line = item.line;
      }
      let maxCount = null;
      if (item.maxCount !== undefined && item.maxCount !== null) {
        if (!Number.isInteger(item.maxCount) || item.maxCount < 1) {
          return {
            error: `Allowlist entry #${idx + 1} ("${item.file}") has invalid "maxCount": expected a positive integer.`,
            entries: [],
          };
        }
        maxCount = item.maxCount;
      }
      if (line !== null && maxCount !== null) {
        return {
          error: `Allowlist entry #${idx + 1} ("${item.file}") cannot specify both "line" and "maxCount" (use either "line" or "maxCount").`,
          entries: [],
        };
      }
      const effectiveMaxCount = line !== null ? Infinity : (maxCount ?? 1);
      entries.push({
        file: item.file.trim().replaceAll("\\", "/").replace(/^\.\//, ""),
        rule,
        line,
        maxCount: line !== null ? null : effectiveMaxCount,
        effectiveMaxCount,
        reason: item.reason.trim(),
        matchedCount: 0,
      });
    }
    return { error: null, entries };
  }

  // Plain-text allowlist: `path/to/file[:line|:rule-id] # <non-empty reason>`
  const entries = [];
  const rawLines = raw.split(/\r?\n/);
  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const trimmedLine = rawLines[idx].trim();
    if (!trimmedLine || trimmedLine.startsWith("#")) continue;
    const hashIdx = trimmedLine.indexOf("#");
    if (hashIdx === -1) {
      return {
        error: `Allowlist line ${idx + 1} requires a non-empty "# <reason>" suffix (or use JSON format).`,
        entries: [],
      };
    }
    const spec = trimmedLine.slice(0, hashIdx).trim();
    const reason = trimmedLine.slice(hashIdx + 1).trim();
    if (!spec || !reason) {
      return {
        error: `Allowlist line ${idx + 1} requires both a file target and a non-empty "# <reason>".`,
        entries: [],
      };
    }
    const colonIdx = spec.lastIndexOf(":");
    let file = spec;
    let rule = null;
    let line = null;
    if (colonIdx > 0) {
      const left = spec.slice(0, colonIdx).trim().replaceAll("\\", "/").replace(/^\.\//, "");
      const right = spec.slice(colonIdx + 1).trim();
      if (/^\d+$/.test(right)) {
        const lineNum = Number(right);
        if (lineNum < 1) {
          return { error: `Allowlist line ${idx + 1} has invalid line number "${right}".`, entries: [] };
        }
        file = left;
        line = lineNum;
      } else {
        if (!KNOWN_RULES.has(right)) {
          return { error: `Allowlist line ${idx + 1} has unknown rule "${right}".`, entries: [] };
        }
        file = left;
        rule = right;
      }
    } else {
      file = spec.replaceAll("\\", "/").replace(/^\.\//, "");
    }
    const effectiveMaxCount = line !== null ? Infinity : 1;
    entries.push({
      file,
      rule,
      line,
      maxCount: line !== null ? null : 1,
      effectiveMaxCount,
      reason,
      matchedCount: 0,
    });
  }
  return { error: null, entries };
}

function matchesAllowlist(finding, allowlist) {
  // Prefer exact line-pinned entries before file-level maxCount entries
  for (const requireLinePin of [true, false]) {
    for (const entry of allowlist) {
      if ((entry.line !== null) !== requireLinePin) continue;
      if (entry.file !== finding.file) continue;
      if (entry.rule !== null && entry.rule !== finding.rule) continue;
      if (entry.line !== null && entry.line !== finding.line) continue;
      if (entry.matchedCount >= entry.effectiveMaxCount) continue;
      entry.matchedCount += 1;
      return entry;
    }
  }
  return null;
}

function buildLineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= offset) lo = mid + 1;
      else hi = mid - 1;
    }
    return Math.max(1, hi + 1);
  };
}

const REGEX_BEFORE_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "typeof",
  "void",
  "delete",
  "in",
  "of",
  "instanceof",
  "new",
  "yield",
  "await",
  "else",
  "do",
  "default",
  "break",
  "continue",
  "debugger",
]);

const EXPR_BEFORE_BRACE_KEYWORDS = new Set([
  "return",
  "throw",
  "yield",
  "await",
  "in",
  "of",
  "instanceof",
  "typeof",
  "void",
  "delete",
  "new",
  "default",
]);

function skipJsTemplateLiteral(source, startIdx) {
  const len = source.length;
  let i = startIdx + 1;
  while (i < len) {
    const ch = source[i];
    if (ch === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === "`") return i + 1;
    if (ch === "$" && source[i + 1] === "{") {
      i += 2;
      let depth = 1;
      while (i < len && depth > 0) {
        const c = source[i];
        const nxt = source[i + 1];
        if (c === "/" && nxt === "/") {
          while (i < len && source[i] !== "\n") i += 1;
          continue;
        }
        if (c === "/" && nxt === "*") {
          i += 2;
          while (i < len && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
          if (i < len) i += 2;
          continue;
        }
        if (c === "'" || c === '"') {
          const q = c;
          i += 1;
          while (i < len && source[i] !== q && source[i] !== "\n") {
            if (source[i] === "\\" && i + 1 < len) {
              i += 2;
              continue;
            }
            i += 1;
          }
          if (i < len && source[i] === q) i += 1;
          continue;
        }
        if (c === "`") {
          i = skipJsTemplateLiteral(source, i);
          continue;
        }
        if (c === "{") depth += 1;
        else if (c === "}") depth -= 1;
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return len;
}

function skipTsTypeArguments(source, openAngleIdx) {
  const len = source.length;
  if (source[openAngleIdx] !== "<") return -1;
  let angleDepth = 1;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let i = openAngleIdx + 1;
  while (i < len && angleDepth > 0) {
    const ch = source[i];
    const nxt = source[i + 1];
    if (ch === "/" && nxt === "/") {
      while (i < len && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && nxt === "*") {
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      if (i < len) i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const q = ch;
      i += 1;
      while (i < len && source[i] !== q && source[i] !== "\n") {
        if (source[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        i += 1;
      }
      if (i < len && source[i] === q) i += 1;
      continue;
    }
    if (ch === "`") {
      i = skipJsTemplateLiteral(source, i);
      continue;
    }
    if (ch === "=" && nxt === ">") {
      i += 2;
      continue;
    }
    if (ch === "{") braceDepth += 1;
    else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
    else if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;
    else if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
      if (ch === ";") return -1;
      if (ch === "<") angleDepth += 1;
      else if (ch === ">") {
        angleDepth -= 1;
        if (angleDepth === 0) return i + 1;
      }
    }
    i += 1;
  }
  return -1;
}

function hasClosingJsxTag(source, tagName, fromIdx) {
  const needle = `</${tagName}`;
  let pos = source.indexOf(needle, fromIdx);
  while (pos !== -1) {
    let k = pos + needle.length;
    while (k < source.length && /\s/.test(source[k])) k += 1;
    if (source[k] === ">") return true;
    pos = source.indexOf(needle, pos + 1);
  }
  return false;
}

function tryMatchJsxOpenStart(source, idx, inJsxChildren) {
  const len = source.length;
  if (source[idx] !== "<") return null;
  if (source[idx + 1] === ">") {
    return { tagName: "", isFragment: true, tagHeadEnd: idx + 2, typeArgsStart: idx + 2 };
  }
  const nameMatch = /^<([A-Za-z_$][\w$.:-]*)/.exec(source.slice(idx, idx + 128));
  if (!nameMatch) return null;
  const tagName = nameMatch[1];
  const afterName = idx + nameMatch[0].length;
  let afterTypeArgs = afterName;
  if (source[afterName] === "<") {
    const typeArgsEnd = skipTsTypeArguments(source, afterName);
    if (typeArgsEnd === -1) return null;
    afterTypeArgs = typeArgsEnd;
  }
  const nextCh = source[afterTypeArgs];
  if (nextCh !== ">" && nextCh !== "/" && !/\s/.test(nextCh || "")) return null;

  let p = afterTypeArgs;
  while (p < len && /\s/.test(source[p])) p += 1;
  // Reject TypeScript generic arrows/params (`<T extends Foo>`, `<T = string>`, `<T, U>`)
  if (/^extends(?![\w$])/.test(source.slice(p, p + 12))) return null;
  if (source[p] === "=" || source[p] === ",") return null;

  // Verify a balanced closing `>` or `/>` exists without stray `;` or `,` at brace depth 0
  let j = afterTypeArgs;
  let braceDepth = 0;
  let gtIdx = -1;
  while (j < len) {
    const ch = source[j];
    const nxt = source[j + 1];
    if (ch === "/" && nxt === "/") {
      while (j < len && source[j] !== "\n") j += 1;
      continue;
    }
    if (ch === "/" && nxt === "*") {
      j += 2;
      while (j < len && !(source[j] === "*" && source[j + 1] === "/")) j += 1;
      if (j < len) j += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const q = ch;
      j += 1;
      if (braceDepth === 0) {
        // Per JSX spec, backslash does NOT escape quotes inside JSX string attributes
        while (j < len && source[j] !== q) j += 1;
      } else {
        while (j < len && source[j] !== q && source[j] !== "\n") {
          if (source[j] === "\\" && j + 1 < len) {
            j += 2;
            continue;
          }
          j += 1;
        }
      }
      if (j < len && source[j] === q) j += 1;
      continue;
    }
    if (braceDepth > 0 && ch === "`") {
      j = skipJsTemplateLiteral(source, j);
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
      j += 1;
      continue;
    }
    if (ch === "}") {
      if (braceDepth > 0) braceDepth -= 1;
      j += 1;
      continue;
    }
    if (braceDepth === 0) {
      if (ch === ";" || ch === ",") return null;
      if (ch === ">") {
        gtIdx = j;
        break;
      }
    }
    j += 1;
  }
  if (gtIdx === -1) return null;
  const selfClosing = source[gtIdx - 1] === "/";
  if (!inJsxChildren && !selfClosing) {
    if (!hasClosingJsxTag(source, tagName, gtIdx + 1)) return null;
  }
  return { tagName, isFragment: false, tagHeadEnd: afterTypeArgs, typeArgsStart: afterName };
}

/**
 * Strips comments completely (`noComments`) while recording a `codeOnlyMask` where
 * string/regex/JSX-text contents are blanked so we can verify whether a match's
 * identifier token lives in actual code (not inside a comment, string, regex, or JSX text).
 */
function lexForSeamScan(rawSource, lang, ext = "") {
  const source = rawSource.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const len = source.length;
  const noComments = new Array(len);
  const codeOnly = new Array(len);
  for (let i = 0; i < len; i += 1) {
    noComments[i] = source[i];
    codeOnly[i] = source[i];
  }

  const blankComment = (idx) => {
    if (source[idx] !== "\n") {
      noComments[idx] = " ";
      codeOnly[idx] = " ";
    }
  };
  const blankString = (idx) => {
    if (source[idx] !== "\n") {
      codeOnly[idx] = " ";
    }
  };

  if (lang === "js") {
    const stack = [{ kind: "code", braceKinds: [] }];
    let prevKind = "start"; // "start" | "punct" | "ident" | "close" | "literal"
    const CONTROL_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);
    const parenStack = [];
    let prevChar = "";
    let prevWord = "";
    let prevWasArrow = false;
    let hadNewlineSincePrev = false;

    const resetPrev = () => {
      prevKind = "start";
      prevChar = "";
      prevWord = "";
      prevWasArrow = false;
      hadNewlineSincePrev = false;
    };

    const blankCommentsAndStringsInRange = (startIdx, endIdx) => {
      let k = startIdx;
      while (k < endIdx) {
        const c = source[k];
        const nxt = source[k + 1];
        if (c === "/" && nxt === "/") {
          while (k < endIdx && source[k] !== "\n") {
            blankComment(k);
            k += 1;
          }
          continue;
        }
        if (c === "/" && nxt === "*") {
          blankComment(k);
          blankComment(k + 1);
          k += 2;
          while (k < endIdx && !(source[k] === "*" && source[k + 1] === "/")) {
            blankComment(k);
            k += 1;
          }
          if (k + 1 < endIdx) {
            blankComment(k);
            blankComment(k + 1);
            k += 2;
          }
          continue;
        }
        if (c === "'" || c === '"') {
          const q = c;
          k += 1;
          while (k < endIdx && source[k] !== q && source[k] !== "\n") {
            if (source[k] === "\\" && k + 1 < endIdx) {
              blankString(k);
              blankString(k + 1);
              k += 2;
              continue;
            }
            blankString(k);
            k += 1;
          }
          if (k < endIdx && source[k] === q) k += 1;
          continue;
        }
        k += 1;
      }
    };

    const canStartExpr = () => {
      if (prevKind === "start") return true;
      if (prevKind === "ident") return REGEX_BEFORE_KEYWORDS.has(prevWord);
      if (prevKind === "punct") {
        if (prevChar === "<") return false;
        if (prevChar === ">") return prevWasArrow;
        return true;
      }
      if (prevKind === "close" && prevChar === "}" && hadNewlineSincePrev) {
        return true;
      }
      return false;
    };

    let i = 0;
    while (i < len) {
      const top = stack[stack.length - 1];
      const ch = source[i];
      const next = source[i + 1];

      if (top.kind === "template") {
        if (ch === "\\" && i + 1 < len) {
          blankString(i);
          blankString(i + 1);
          i += 2;
          continue;
        }
        if (ch === "$" && next === "{") {
          stack.push({ kind: "code", braceKinds: [] });
          resetPrev();
          i += 2;
          continue;
        }
        if (ch === "`") {
          stack.pop();
          prevKind = "literal";
          prevChar = "";
          prevWord = "";
          prevWasArrow = false;
          hadNewlineSincePrev = false;
          i += 1;
          continue;
        }
        blankString(i);
        i += 1;
        continue;
      }

      if (top.kind === "jsx-tag") {
        if (ch === "/" && next === "/") {
          while (i < len && source[i] !== "\n") {
            blankComment(i);
            i += 1;
          }
          continue;
        }
        if (ch === "/" && next === "*") {
          blankComment(i);
          blankComment(i + 1);
          i += 2;
          while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
            blankComment(i);
            i += 1;
          }
          if (i < len) {
            blankComment(i);
            blankComment(i + 1);
            i += 2;
          }
          continue;
        }
        if (ch === "'" || ch === '"') {
          // Per JSX spec, backslash does NOT escape quotes in JSX quoted string attributes
          const q = ch;
          i += 1;
          while (i < len && source[i] !== q) {
            blankString(i);
            i += 1;
          }
          if (i < len && source[i] === q) i += 1;
          continue;
        }
        if (ch === "{") {
          stack.push({ kind: "code", braceKinds: [] });
          resetPrev();
          i += 1;
          continue;
        }
        if (ch === "/" && next === ">") {
          stack.pop();
          prevKind = "close";
          prevChar = ">";
          prevWord = "";
          prevWasArrow = false;
          hadNewlineSincePrev = false;
          i += 2;
          continue;
        }
        if (ch === ">") {
          top.kind = "jsx-children";
          i += 1;
          continue;
        }
        i += 1;
        continue;
      }

      if (top.kind === "jsx-children") {
        if (ch === "{") {
          stack.push({ kind: "code", braceKinds: [] });
          resetPrev();
          i += 1;
          continue;
        }
        if (ch === "<" && next === "/") {
          const closeGt = source.indexOf(">", i + 2);
          if (closeGt !== -1) {
            stack.pop();
            prevKind = "close";
            prevChar = ">";
            prevWord = "";
            prevWasArrow = false;
            hadNewlineSincePrev = false;
            i = closeGt + 1;
            continue;
          }
        }
        if (ch === "<") {
          const jsxStart = tryMatchJsxOpenStart(source, i, true);
          if (jsxStart) {
            if (jsxStart.isFragment) {
              stack.push({ kind: "jsx-children", tagName: "" });
            } else {
              if (jsxStart.tagHeadEnd > jsxStart.typeArgsStart) {
                blankCommentsAndStringsInRange(jsxStart.typeArgsStart, jsxStart.tagHeadEnd);
              }
              stack.push({ kind: "jsx-tag", tagName: jsxStart.tagName });
            }
            i = jsxStart.tagHeadEnd;
            continue;
          }
        }
        blankString(i);
        i += 1;
        continue;
      }

      // top.kind === "code"
      if (ch === "/" && next === "/") {
        while (i < len && source[i] !== "\n") {
          blankComment(i);
          i += 1;
        }
        continue;
      }
      if (ch === "/" && next === "*") {
        blankComment(i);
        blankComment(i + 1);
        i += 2;
        while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
          if (source[i] === "\n") hadNewlineSincePrev = true;
          blankComment(i);
          i += 1;
        }
        if (i < len) {
          blankComment(i);
          blankComment(i + 1);
          i += 2;
        }
        continue;
      }
      if (ch === "'" || ch === '"') {
        const q = ch;
        i += 1;
        while (i < len && source[i] !== q && source[i] !== "\n") {
          if (source[i] === "\\" && i + 1 < len) {
            blankString(i);
            blankString(i + 1);
            i += 2;
            continue;
          }
          blankString(i);
          i += 1;
        }
        if (i < len && source[i] === q) i += 1;
        prevKind = "literal";
        prevChar = "";
        prevWord = "";
        prevWasArrow = false;
        hadNewlineSincePrev = false;
        continue;
      }
      if (ch === "`") {
        stack.push({ kind: "template" });
        hadNewlineSincePrev = false;
        i += 1;
        continue;
      }
      // JS/TS regex literal disambiguation
      if (ch === "/" && canStartExpr()) {
        let j = i + 1;
        let inClass = false;
        let closedAt = -1;
        while (j < len) {
          const rch = source[j];
          if (rch === "\n") break;
          if (rch === "\\" && j + 1 < len && source[j + 1] !== "\n") {
            j += 2;
            continue;
          }
          if (inClass) {
            if (rch === "]") inClass = false;
            j += 1;
            continue;
          }
          if (rch === "[") {
            inClass = true;
            j += 1;
            continue;
          }
          if (rch === "/") {
            closedAt = j;
            break;
          }
          j += 1;
        }
        if (closedAt !== -1) {
          for (let k = i + 1; k < closedAt; k += 1) blankString(k);
          i = closedAt + 1;
          while (i < len && /[a-zA-Z]/.test(source[i])) i += 1;
          prevKind = "literal";
          prevChar = "";
          prevWord = "";
          prevWasArrow = false;
          hadNewlineSincePrev = false;
          continue;
        }
      }
      // JSX opening tag in expression position
      if (ch === "<" && canStartExpr()) {
        const jsxStart = tryMatchJsxOpenStart(source, i, false);
        if (jsxStart) {
          if (jsxStart.isFragment) {
            stack.push({ kind: "jsx-children", tagName: "" });
          } else {
            if (jsxStart.tagHeadEnd > jsxStart.typeArgsStart) {
              blankCommentsAndStringsInRange(jsxStart.typeArgsStart, jsxStart.tagHeadEnd);
            }
            stack.push({ kind: "jsx-tag", tagName: jsxStart.tagName });
          }
          i = jsxStart.tagHeadEnd;
          continue;
        }
      }
      if (ch === "{") {
        const enclosingBrace = top.braceKinds.length > 0 ? top.braceKinds[top.braceKinds.length - 1] : "block";
        const isExprBrace =
          (prevKind === "punct" &&
            !prevWasArrow &&
            prevChar !== ";" &&
            prevChar !== "{" &&
            prevChar !== "}" &&
            (prevChar !== ":" || enclosingBrace === "expr" || parenStack.length > 0)) ||
          (prevKind === "ident" && EXPR_BEFORE_BRACE_KEYWORDS.has(prevWord));
        top.braceKinds.push(isExprBrace ? "expr" : "block");
        prevKind = "punct";
        prevChar = "{";
        prevWord = "";
        prevWasArrow = false;
        hadNewlineSincePrev = false;
        i += 1;
        continue;
      }
      if (ch === "}") {
        if (stack.length > 1 && top.braceKinds.length === 0) {
          stack.pop();
          i += 1;
          continue;
        }
        const closedKind = top.braceKinds.length > 0 ? top.braceKinds.pop() : "block";
        if (closedKind === "block") {
          prevKind = "start";
          prevChar = "";
        } else {
          prevKind = "close";
          prevChar = "}";
        }
        prevWord = "";
        prevWasArrow = false;
        hadNewlineSincePrev = false;
        i += 1;
        continue;
      }
      if (ch === "=" && next === ">") {
        prevKind = "punct";
        prevChar = ">";
        prevWord = "";
        prevWasArrow = true;
        hadNewlineSincePrev = false;
        i += 2;
        continue;
      }
      if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
        prevKind = "close";
        prevChar = "";
        prevWord = "";
        prevWasArrow = false;
        hadNewlineSincePrev = false;
        i += 2;
        continue;
      }
      if (/\s/.test(ch)) {
        if (ch === "\n") hadNewlineSincePrev = true;
        i += 1;
        continue;
      }
      if (/[A-Za-z_$]/.test(ch)) {
        let j = i + 1;
        while (j < len && /[A-Za-z0-9_$]/.test(source[j])) j += 1;
        const isMemberProp = prevKind === "punct" && prevChar === ".";
        prevKind = "ident";
        prevWord = isMemberProp ? "" : source.slice(i, j);
        prevChar = "";
        prevWasArrow = false;
        hadNewlineSincePrev = false;
        i = j;
        continue;
      }
      if (/[0-9]/.test(ch)) {
        let j = i + 1;
        while (j < len && /[0-9a-zA-Z._]/.test(source[j])) j += 1;
        prevKind = "literal";
        prevWord = "";
        prevChar = "";
        prevWasArrow = false;
        hadNewlineSincePrev = false;
        i = j;
        continue;
      }
      if (ch === "(") {
        parenStack.push(prevKind === "ident" && CONTROL_PAREN_KEYWORDS.has(prevWord));
        prevKind = "punct";
        prevChar = "(";
        prevWord = "";
        prevWasArrow = false;
        hadNewlineSincePrev = false;
        i += 1;
        continue;
      }
      if (ch === ")" || ch === "]") {
        const isControlClose = ch === ")" && parenStack.length > 0 && parenStack.pop() === true;
        if (isControlClose) {
          prevKind = "start";
          prevChar = "";
        } else {
          prevKind = "close";
          prevChar = ch;
        }
        prevWord = "";
        prevWasArrow = false;
        hadNewlineSincePrev = false;
        i += 1;
        continue;
      }
      prevKind = "punct";
      prevChar = ch;
      prevWord = "";
      prevWasArrow = false;
      hadNewlineSincePrev = false;
      i += 1;
    }
  } else if (lang === "go") {
    let i = 0;
    while (i < len) {
      const ch = source[i];
      const next = source[i + 1];
      if (ch === "/" && next === "/") {
        while (i < len && source[i] !== "\n") {
          blankComment(i);
          i += 1;
        }
        continue;
      }
      if (ch === "/" && next === "*") {
        blankComment(i);
        blankComment(i + 1);
        i += 2;
        while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
          blankComment(i);
          i += 1;
        }
        if (i < len) {
          blankComment(i);
          blankComment(i + 1);
          i += 2;
        }
        continue;
      }
      if (ch === "'" || ch === '"') {
        const q = ch;
        i += 1;
        while (i < len && source[i] !== q && source[i] !== "\n") {
          if (source[i] === "\\" && i + 1 < len) {
            blankString(i);
            blankString(i + 1);
            i += 2;
            continue;
          }
          blankString(i);
          i += 1;
        }
        if (i < len && source[i] === q) i += 1;
        continue;
      }
      if (ch === "`") {
        i += 1;
        while (i < len && source[i] !== "`") {
          blankString(i);
          i += 1;
        }
        if (i < len) i += 1;
        continue;
      }
      i += 1;
    }
  } else if (lang === "py") {
    const pyStack = [{ kind: "code", braceDepth: 0 }];
    let i = 0;
    while (i < len) {
      const top = pyStack[pyStack.length - 1];
      const ch = source[i];

      if (top.kind === "fstring") {
        if (top.triple) {
          if (ch === top.quote && source[i + 1] === top.quote && source[i + 2] === top.quote) {
            pyStack.pop();
            i += 3;
            continue;
          }
        } else {
          if (ch === top.quote) {
            pyStack.pop();
            i += 1;
            continue;
          }
          if (ch === "\n") {
            pyStack.pop();
            i += 1;
            continue;
          }
        }
        if (ch === "\\" && i + 1 < len) {
          blankString(i);
          blankString(i + 1);
          i += 2;
          continue;
        }
        if ((ch === "{" && source[i + 1] === "{") || (ch === "}" && source[i + 1] === "}")) {
          blankString(i);
          blankString(i + 1);
          i += 2;
          continue;
        }
        if (ch === "{") {
          pyStack.push({ kind: "fstring-expr", braceDepth: 0, parenDepth: 0, bracketDepth: 0 });
          i += 1;
          continue;
        }
        blankString(i);
        i += 1;
        continue;
      }

      if (top.kind === "fstring-format") {
        if (ch === "}") {
          pyStack.pop();
          i += 1;
          continue;
        }
        if (ch === "{") {
          pyStack.push({ kind: "fstring-expr", braceDepth: 0, parenDepth: 0, bracketDepth: 0 });
          i += 1;
          continue;
        }
        blankString(i);
        i += 1;
        continue;
      }

      // top.kind === "code" or "fstring-expr"
      if (top.kind === "fstring-expr") {
        if (ch === ":" && top.braceDepth === 0 && top.parenDepth === 0 && top.bracketDepth === 0 && source[i + 1] !== "=") {
          top.kind = "fstring-format";
          blankString(i);
          i += 1;
          continue;
        }
        if (ch === "(") {
          top.parenDepth += 1;
          i += 1;
          continue;
        }
        if (ch === ")" && top.parenDepth > 0) {
          top.parenDepth -= 1;
          i += 1;
          continue;
        }
        if (ch === "[") {
          top.bracketDepth += 1;
          i += 1;
          continue;
        }
        if (ch === "]" && top.bracketDepth > 0) {
          top.bracketDepth -= 1;
          i += 1;
          continue;
        }
      }
      if (ch === "#") {
        while (i < len && source[i] !== "\n") {
          blankComment(i);
          i += 1;
        }
        continue;
      }
      if (ch === "{" && pyStack.length > 1) {
        top.braceDepth += 1;
        i += 1;
        continue;
      }
      if (ch === "}" && pyStack.length > 1) {
        if (top.braceDepth === 0) {
          pyStack.pop();
          i += 1;
          continue;
        }
        top.braceDepth -= 1;
        i += 1;
        continue;
      }
      // Check optional string prefix (r/R/b/B/u/U/f/F, 0-2 chars) not attached to an identifier
      const prev = i > 0 ? source[i - 1] : "";
      let prefixLen = 0;
      let isFString = false;
      if (!/[A-Za-z0-9_]/.test(prev)) {
        let p = i;
        while (p < len && p - i < 2 && /[rRbBuUfF]/.test(source[p])) p += 1;
        if (p > i && (source[p] === "'" || source[p] === '"')) {
          const pref = source.slice(i, p);
          isFString = /[fF]/.test(pref);
          prefixLen = p - i;
        }
      }
      const qIdx = i + prefixLen;
      const qCh = source[qIdx];
      if (qCh === "'" || qCh === '"') {
        const isTriple = source[qIdx + 1] === qCh && source[qIdx + 2] === qCh;
        if (isFString) {
          pyStack.push({ kind: "fstring", quote: qCh, triple: isTriple });
          i = qIdx + (isTriple ? 3 : 1);
          continue;
        }
        if (isTriple) {
          i = qIdx + 3;
          while (i < len && !(source[i] === qCh && source[i + 1] === qCh && source[i + 2] === qCh)) {
            if (source[i] === "\\" && i + 1 < len) {
              blankString(i);
              blankString(i + 1);
              i += 2;
              continue;
            }
            blankString(i);
            i += 1;
          }
          if (i + 2 < len) i += 3;
          continue;
        }
        i = qIdx + 1;
        while (i < len && source[i] !== qCh && source[i] !== "\n") {
          if (source[i] === "\\" && i + 1 < len) {
            blankString(i);
            blankString(i + 1);
            i += 2;
            continue;
          }
          blankString(i);
          i += 1;
        }
        if (i < len && source[i] === qCh) i += 1;
        continue;
      }
      i += 1;
    }
  } else if (lang === "rs") {
    let i = 0;
    while (i < len) {
      const ch = source[i];
      const next = source[i + 1];
      if (ch === "/" && next === "/") {
        while (i < len && source[i] !== "\n") {
          blankComment(i);
          i += 1;
        }
        continue;
      }
      if (ch === "/" && next === "*") {
        let depth = 1;
        blankComment(i);
        blankComment(i + 1);
        i += 2;
        while (i < len && depth > 0) {
          if (source[i] === "/" && source[i + 1] === "*") {
            depth += 1;
            blankComment(i);
            blankComment(i + 1);
            i += 2;
          } else if (source[i] === "*" && source[i + 1] === "/") {
            depth -= 1;
            blankComment(i);
            blankComment(i + 1);
            i += 2;
          } else {
            blankComment(i);
            i += 1;
          }
        }
        continue;
      }
      // Rust raw strings: r"...", r#"..."#, r##"..."##, br#"..."#, cr#"..."#
      const prev = i > 0 ? source[i - 1] : "";
      if (
        (ch === "r" || ((ch === "b" || ch === "c") && next === "r")) &&
        !/[A-Za-z0-9_]/.test(prev)
      ) {
        let j = ch === "r" ? i + 1 : i + 2;
        let hashes = 0;
        while (j < len && source[j] === "#") {
          hashes += 1;
          j += 1;
        }
        if (source[j] === '"') {
          i = j + 1;
          const endSeq = '"' + "#".repeat(hashes);
          while (i < len && !source.startsWith(endSeq, i)) {
            blankString(i);
            i += 1;
          }
          if (i < len) i += endSeq.length;
          continue;
        }
      }
      if (ch === '"') {
        i += 1;
        while (i < len && source[i] !== '"') {
          if (source[i] === "\\" && i + 1 < len) {
            blankString(i);
            blankString(i + 1);
            i += 2;
            continue;
          }
          blankString(i);
          i += 1;
        }
        if (i < len) i += 1;
        continue;
      }
      if (ch === "'") {
        if (source[i + 1] === "\\" && i + 2 < len && source[i + 2] !== "\n") {
          let j = i + 3;
          while (j < len && source[j] !== "'" && source[j] !== "\n" && j - i <= 14) j += 1;
          if (j < len && source[j] === "'") {
            for (let k = i + 1; k < j; k += 1) blankString(k);
            i = j + 1;
            continue;
          }
        } else if (i + 2 < len && source[i + 1] !== "\n" && source[i + 2] === "'") {
          blankString(i + 1);
          i += 3;
          continue;
        }
      }
      i += 1;
    }
  }

  return {
    noComments: noComments.join(""),
    codeOnly: codeOnly.join(""),
    lineOf: buildLineIndex(source),
  };
}

function isTokenInCode(codeOnly, idx) {
  return idx >= 0 && idx < codeOnly.length && codeOnly[idx] !== " ";
}

function findBalancedClose(text, openIdx, openCh, closeCh) {
  let depth = 0;
  const isAngle = openCh === "<" && closeCh === ">";
  for (let i = openIdx; i < text.length; i += 1) {
    if (isAngle && i > openIdx) {
      const ch = text[i];
      const nxt = text[i + 1];
      if ((ch === "-" || ch === "=") && nxt === ">") {
        i += 1;
        continue;
      }
      if ((ch === ">" || ch === "<") && nxt === "=") {
        i += 1;
        continue;
      }
    }
    if (text[i] === openCh) depth += 1;
    else if (text[i] === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseRustCfgPredicate(inner) {
  const tokens = [];
  let i = 0;
  const len = inner.length;
  while (i < len) {
    const ch = inner[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "," || ch === "=") {
      tokens.push({ type: ch, value: ch });
      i += 1;
      continue;
    }
    // Raw string literal r"...", r#"..."# (contents may be blanked spaces in codeOnly)
    if (
      (ch === "r" || ((ch === "b" || ch === "c") && inner[i + 1] === "r")) &&
      (i === 0 || !/[A-Za-z0-9_]/.test(inner[i - 1]))
    ) {
      let j = ch === "r" ? i + 1 : i + 2;
      let hashes = 0;
      while (j < len && inner[j] === "#") {
        hashes += 1;
        j += 1;
      }
      if (inner[j] === '"') {
        const endSeq = `"${"#".repeat(hashes)}`;
        const endPos = inner.indexOf(endSeq, j + 1);
        if (endPos === -1) return null;
        tokens.push({ type: "string", value: inner.slice(i, endPos + endSeq.length) });
        i = endPos + endSeq.length;
        continue;
      }
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < len && inner[j] !== '"') {
        if (inner[j] === "\\" && j + 1 < len) {
          j += 2;
          continue;
        }
        j += 1;
      }
      if (j >= len) return null;
      tokens.push({ type: "string", value: inner.slice(i, j + 1) });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_:]/.test(inner[j])) j += 1;
      tokens.push({ type: "ident", value: inner.slice(i, j) });
      i = j;
      continue;
    }
    return null;
  }

  let pos = 0;
  const parseExpr = () => {
    const tok = tokens[pos];
    if (!tok || tok.type !== "ident") return null;
    pos += 1;
    if ((tok.value === "not" || tok.value === "all" || tok.value === "any") && tokens[pos]?.type === "(") {
      pos += 1;
      const args = [];
      while (pos < tokens.length && tokens[pos].type !== ")") {
        const arg = parseExpr();
        if (!arg) return null;
        args.push(arg);
        if (tokens[pos]?.type === ",") {
          pos += 1;
        } else {
          break;
        }
      }
      if (tokens[pos]?.type !== ")") return null;
      pos += 1;
      if (tok.value === "not") {
        if (args.length !== 1) return null;
        return { kind: "not", arg: args[0] };
      }
      return { kind: tok.value, args };
    }
    if (tokens[pos]?.type === "=") {
      pos += 1;
      const val = tokens[pos];
      if (!val || (val.type !== "string" && val.type !== "ident")) return null;
      pos += 1;
      return { kind: "kv", key: tok.value, value: val.value };
    }
    return { kind: "flag", name: tok.value };
  };

  const ast = parseExpr();
  if (!ast || pos !== tokens.length) return null;
  return ast;
}

function cfgMentionsTest(node) {
  if (!node) return false;
  if (node.kind === "flag") return node.name === "test";
  if (node.kind === "kv") return false;
  if (node.kind === "not") return cfgMentionsTest(node.arg);
  if (node.kind === "all" || node.kind === "any") return node.args.some(cfgMentionsTest);
  return false;
}

function evalCfgWithTest(node, testVal) {
  if (!node) return "unknown";
  if (node.kind === "flag") {
    return node.name === "test" ? (testVal ? "true" : "false") : "unknown";
  }
  if (node.kind === "kv") return "unknown";
  if (node.kind === "not") {
    const inner = evalCfgWithTest(node.arg, testVal);
    if (inner === "true") return "false";
    if (inner === "false") return "true";
    return "unknown";
  }
  if (node.kind === "all") {
    let allTrue = true;
    for (const child of node.args) {
      const v = evalCfgWithTest(child, testVal);
      if (v === "false") return "false";
      if (v !== "true") allTrue = false;
    }
    return allTrue ? "true" : "unknown";
  }
  if (node.kind === "any") {
    let allFalse = true;
    for (const child of node.args) {
      const v = evalCfgWithTest(child, testVal);
      if (v === "true") return "true";
      if (v !== "false") allFalse = false;
    }
    return allFalse ? "false" : "unknown";
  }
  return "unknown";
}

function isStrictlyTestOnlyCfg(node) {
  return (
    Boolean(node) &&
    cfgMentionsTest(node) &&
    evalCfgWithTest(node, false) === "false" &&
    evalCfgWithTest(node, true) !== "false"
  );
}

function hasNegatedTest(node, negated = false) {
  if (!node) return false;
  if (node.kind === "flag") return node.name === "test" && negated;
  if (node.kind === "not") return hasNegatedTest(node.arg, !negated);
  if (node.kind === "all" || node.kind === "any") {
    return node.args.some((child) => hasNegatedTest(child, negated));
  }
  return false;
}

function isProdNotTestCfg(node) {
  return (
    Boolean(node) &&
    hasNegatedTest(node, false) &&
    evalCfgWithTest(node, false) !== "false" &&
    evalCfgWithTest(node, true) !== "true"
  );
}

function isCfgActiveInTest(node) {
  return Boolean(node) && cfgMentionsTest(node) && evalCfgWithTest(node, true) !== "false";
}

function skipRustFollowingAttrs(code, startIdx) {
  let p = startIdx;
  const len = code.length;
  while (p < len) {
    while (p < len && /\s/.test(code[p])) p += 1;
    if (code[p] === "#" && code[p + 1] === "[") {
      const endBracket = findBalancedClose(code, p + 1, "[", "]");
      if (endBracket === -1) break;
      p = endBracket + 1;
      continue;
    }
    break;
  }
  return p;
}

function findRustBlockBody(code, startIdx) {
  let p = startIdx;
  const len = code.length;
  while (p < len) {
    const ch = code[p];
    if (ch === ";") return null;
    if (ch === "{") {
      const braceEnd = findBalancedClose(code, p, "{", "}");
      if (braceEnd === -1) return null;
      return { braceStart: p, braceEnd };
    }
    if (ch === "<") {
      const end = findBalancedClose(code, p, "<", ">");
      p = end === -1 ? p + 1 : end + 1;
      continue;
    }
    if (ch === "(") {
      const end = findBalancedClose(code, p, "(", ")");
      p = end === -1 ? p + 1 : end + 1;
      continue;
    }
    if (ch === "[") {
      const end = findBalancedClose(code, p, "[", "]");
      p = end === -1 ? p + 1 : end + 1;
      continue;
    }
    p += 1;
  }
  return null;
}

function blankInlinePrivateRustTestMods(codeOnly) {
  const chars = Array.from(codeOnly);
  const cfgRe = /#\[\s*cfg\s*\(/g;
  let m;
  while ((m = cfgRe.exec(codeOnly)) !== null) {
    if (chars[m.index] === " ") continue;
    const openParen = m.index + m[0].length - 1;
    const closeParen = findBalancedClose(codeOnly, openParen, "(", ")");
    if (closeParen === -1) continue;
    let afterParen = closeParen + 1;
    while (afterParen < codeOnly.length && /\s/.test(codeOnly[afterParen])) afterParen += 1;
    if (codeOnly[afterParen] !== "]") continue;

    const ast = parseRustCfgPredicate(codeOnly.slice(openParen + 1, closeParen));
    if (!isStrictlyTestOnlyCfg(ast)) continue;

    const itemIdx = skipRustFollowingAttrs(codeOnly, afterParen + 1);
    const modMatch = /^(?!pub\b)mod\s+\w+\s*\{/.exec(codeOnly.slice(itemIdx, itemIdx + 128));
    if (!modMatch) continue;
    const braceStart = itemIdx + modMatch[0].length - 1;
    const braceEnd = findBalancedClose(codeOnly, braceStart, "{", "}");
    if (braceEnd === -1) continue;
    for (let k = m.index; k <= braceEnd; k += 1) {
      if (chars[k] !== "\n") chars[k] = " ";
    }
    cfgRe.lastIndex = braceEnd + 1;
  }
  return chars.join("");
}

function hasPrecedingRustCfgTestAttr(code, itemStartIdx) {
  // Walk back through arbitrarily long whitespace/blanked doc comments and preceding attributes
  let p = itemStartIdx - 1;
  while (p >= 0) {
    while (p >= 0 && /\s/.test(code[p])) p -= 1;
    if (p < 0 || code[p] !== "]") break;
    let depth = 1;
    let q = p - 1;
    while (q >= 0 && depth > 0) {
      if (code[q] === "]") depth += 1;
      else if (code[q] === "[") depth -= 1;
      q -= 1;
    }
    if (q >= 0 && code[q] === "#") {
      const attr = code.slice(q, p + 1);
      if (/^#\[\s*(?:[\w:]+::)?test(?:\s*\([\s\S]*\))?\s*\]$/.test(attr)) {
        return true;
      }
      const cfgMatch = /^#\[\s*cfg\s*\(([\s\S]*)\)\s*\]$/.exec(attr);
      if (cfgMatch) {
        const ast = parseRustCfgPredicate(cfgMatch[1]);
        if (isStrictlyTestOnlyCfg(ast)) return true;
      }
      p = q - 1;
    } else {
      break;
    }
  }
  return false;
}

function buildBraceScopes(codeOnly) {
  const root = { start: 0, end: codeOnly.length, parent: null };
  const scopes = [root];
  const stack = [root];
  for (let i = 0; i < codeOnly.length; i += 1) {
    if (codeOnly[i] === "{") {
      const node = { start: i, end: codeOnly.length, parent: stack[stack.length - 1] };
      scopes.push(node);
      stack.push(node);
    } else if (codeOnly[i] === "}" && stack.length > 1) {
      const closed = stack.pop();
      closed.end = i;
    }
  }
  return {
    enclosingScope(offset) {
      let best = root;
      for (const s of scopes) {
        if (s.start <= offset && offset <= s.end) {
          if (s.start >= best.start && s.end <= best.end) {
            best = s;
          }
        }
      }
      return best;
    },
  };
}

function isPrecededByDot(codeOnly, idx) {
  let k = idx - 1;
  while (k >= 0 && /\s/.test(codeOnly[k])) k -= 1;
  return k >= 0 && codeOnly[k] === ".";
}

function isJsTestExportName(name) {
  return (
    /^(?:__test\w*|resetForTest\w*|setForTest\w*|setTestOnly\w*|setTestDouble\w*|setTestMock\w*|injectForTest\w*|testOnly\w*)$/i.test(
      name,
    ) || /^[A-Za-z_$][\w$]*(?:ForTest|FOR_TEST)$/.test(name)
  );
}

function scanProdFile(relPosix, lang, rawSource, findings, ext = "") {
  const { noComments, codeOnly, lineOf } = lexForSeamScan(rawSource, lang, ext);
  const seenSpans = [];
  const localFindings = [];

  const pushFinding = (
    startOffset,
    endOffset,
    rule,
    message,
    severity = ADVISORY_RULES.has(rule) ? "advisory" : "error",
  ) => {
    const start = Math.max(0, startOffset);
    const end = Math.max(start + 1, endOffset);
    // Deduplicate overlapping matches for the same rule, while preserving distinct same-line seams
    if (seenSpans.some((s) => s.rule === rule && s.start < end && start < s.end)) {
      return;
    }
    seenSpans.push({ start, end, rule });
    localFindings.push({
      start,
      finding: { file: relPosix, line: lineOf(start), rule, severity, message },
    });
  };

  if (lang === "js") {
    // Patterns containing string literals (run on noComments, verify code-side anchor in codeOnly)
    const envObj =
      "(?:(?:process|Bun)(?:\\?\\.|\\.)env|import\\.meta(?:\\?\\.|\\.)env)";
    const envKeyAccess =
      `(?:(?:process|Bun)(?:\\?\\.|\\.)env(?:(?:\\?\\.|\\.)NODE_ENV|(?:\\?\\.)?\\[\\s*['"]NODE_ENV['"]\\s*\\])|import\\.meta(?:\\?\\.|\\.)env(?:(?:\\?\\.|\\.)(?:NODE_ENV|MODE)|(?:\\?\\.)?\\[\\s*['"](?:NODE_ENV|MODE)['"]\\s*\\])|Deno\\.env\\.get\\s*\\(\\s*['"]NODE_ENV['"]\\s*\\))`;

    const jsStringAwareEnvPatterns = [
      {
        re: new RegExp(`\\b(${envKeyAccess})\\s*(?:===?|!==?)\\s*['"]test['"]`, "g"),
        probeGroup: 1,
        msg: "Production branch checks NODE_ENV/MODE === 'test' instead of injecting a clean boundary seam.",
      },
      {
        re: new RegExp(`['"]test['"]\\s*(?:===?|!==?)\\s*(${envKeyAccess})`, "g"),
        probeGroup: 1,
        msg: "Production branch checks NODE_ENV/MODE === 'test' instead of injecting a clean boundary seam.",
      },
      {
        re: new RegExp(
          `\\b(${envObj})(?:\\?\\.)?\\[\\s*['"](?:VITEST|JEST_WORKER_ID|NODE_TEST_CONTEXT|PLAYWRIGHT_TEST|CYPRESS)['"]\\s*\\]`,
          "g",
        ),
        probeGroup: 1,
        msg: "Production code branches on test runner environment variable.",
      },
      {
        re: /\b(Deno)\.env\.get\s*\(\s*['"](?:VITEST|JEST_WORKER_ID|NODE_TEST_CONTEXT|PLAYWRIGHT_TEST|CYPRESS)['"]\s*\)/g,
        probeGroup: 1,
        msg: "Production code branches on test runner environment variable.",
      },
      {
        re: new RegExp(
          `['"](?:VITEST|JEST_WORKER_ID|NODE_TEST_CONTEXT|PLAYWRIGHT_TEST|CYPRESS)['"]\\s+in\\s+(${envObj})\\b`,
          "g",
        ),
        probeGroup: 1,
        msg: "Production code branches on test runner environment variable via 'in' check.",
      },
      {
        re: /['"]__TEST__['"]\s+in\s+(globalThis|global|window)\b/g,
        probeGroup: 1,
        msg: "Production code branches on __TEST__ global flag via 'in' check.",
      },
    ];

    for (const { re, probeGroup, msg } of jsStringAwareEnvPatterns) {
      let m;
      while ((m = re.exec(noComments)) !== null) {
        const anchorText = m[probeGroup];
        const anchorIdx = m.index + m[0].indexOf(anchorText);
        if (!isTokenInCode(codeOnly, anchorIdx)) continue;
        pushFinding(m.index, m.index + m[0].length, "prod-test-env-branch", msg);
      }
    }

    // Lexically scoped destructured / aliased env vars (including TS type annotations)
    const braceScopes = buildBraceScopes(codeOnly);
    const envAliasBindings = new Map(); // name -> Array<{ declEnd, scopeEnd }>
    const addAliasBinding = (name, declStart, declEnd) => {
      const scope = braceScopes.enclosingScope(declStart);
      if (!envAliasBindings.has(name)) envAliasBindings.set(name, []);
      envAliasBindings.get(name).push({ declEnd, scopeEnd: scope.end });
    };
    const isAliasInScopeAt = (name, offset) => {
      const list = envAliasBindings.get(name);
      if (!list) return false;
      return list.some((b) => b.declEnd <= offset && offset <= b.scopeEnd);
    };

    const destructRe = new RegExp(
      `\\b(?:const|let|var)\\s*\\{([^}]+)\\}(?:\\s*:\\s*[^=;]+)?\\s*=\\s*${envObj}\\b`,
      "g",
    );
    let dm;
    while ((dm = destructRe.exec(codeOnly)) !== null) {
      const bodyStart = dm.index + dm[0].indexOf("{") + 1;
      let specOffset = 0;
      for (const spec of dm[1].split(",")) {
        const cleanSpec = spec.trim();
        const runnerSpec = /^(?:VITEST|JEST_WORKER_ID|NODE_TEST_CONTEXT|PLAYWRIGHT_TEST|CYPRESS)\b/.exec(
          cleanSpec,
        );
        if (runnerSpec) {
          const tokStart = bodyStart + specOffset + Math.max(0, spec.indexOf(runnerSpec[0]));
          pushFinding(
            tokStart,
            tokStart + runnerSpec[0].length,
            "prod-test-env-branch",
            "Production code destructures test runner environment variable.",
          );
          specOffset += spec.length + 1;
          continue;
        }
        const envSpec = /^(?:NODE_ENV|MODE)(?:\s*:\s*([A-Za-z_$][\w$]*))?(?:\s*=.*)?$/.exec(
          cleanSpec,
        );
        if (envSpec) {
          const aliasName = envSpec[1] || cleanSpec.split(/[\s=:]/)[0];
          addAliasBinding(aliasName, dm.index, dm.index + dm[0].length);
        }
        specOffset += spec.length + 1;
      }
    }
    const directAliasRe = new RegExp(
      `\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)(?:\\s*:\\s*[^=;\\n]+)?\\s*=\\s*${envKeyAccess}`,
      "g",
    );
    while ((dm = directAliasRe.exec(noComments)) !== null) {
      const aliasOffset = dm.index + dm[0].indexOf(dm[1]);
      if (isTokenInCode(codeOnly, aliasOffset)) {
        addAliasBinding(dm[1], dm.index, dm.index + dm[0].length);
      }
    }
    for (const alias of envAliasBindings.keys()) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const cmpRe = new RegExp(
        `(?:(?<!\\.)\\b(${escaped})\\s*(?:===?|!==?)\\s*['"]test['"]|['"]test['"]\\s*(?:===?|!==?)\\s*(?<!\\.)\\b(${escaped})\\b)`,
        "g",
      );
      let cm;
      while ((cm = cmpRe.exec(noComments)) !== null) {
        const tok = cm[1] || cm[2];
        const tokIdx = cm.index + (cm[1] ? cm[0].indexOf(tok) : cm[0].lastIndexOf(tok));
        if (!isTokenInCode(codeOnly, tokIdx)) continue;
        if (isPrecededByDot(codeOnly, tokIdx)) continue;
        if (!isAliasInScopeAt(alias, tokIdx)) continue;
        pushFinding(
          cm.index,
          cm.index + cm[0].length,
          "prod-test-env-branch",
          `Production branch compares ${alias} (from env) against 'test' instead of injecting a boundary seam.`,
        );
      }
    }

    // Switch statements on NODE_ENV / MODE or an in-scope env alias containing `case 'test':`
    const envKeyExactRe = new RegExp(`^${envKeyAccess}$`);
    const switchRe = /\bswitch\s*\(/g;
    let swm;
    while ((swm = switchRe.exec(codeOnly)) !== null) {
      const openParen = swm.index + swm[0].length - 1;
      const closeParen = findBalancedClose(codeOnly, openParen, "(", ")");
      if (closeParen === -1) continue;
      const discRaw = noComments.slice(openParen + 1, closeParen).trim();
      const discStart = openParen + 1 + noComments.slice(openParen + 1, closeParen).indexOf(discRaw);
      if (!discRaw || !isTokenInCode(codeOnly, discStart)) continue;
      let isEnvSwitch = envKeyExactRe.test(discRaw);
      if (!isEnvSwitch && /^[A-Za-z_$][\w$]*$/.test(discRaw)) {
        isEnvSwitch = !isPrecededByDot(codeOnly, discStart) && isAliasInScopeAt(discRaw, discStart);
      }
      if (!isEnvSwitch) continue;
      let bIdx = closeParen + 1;
      while (bIdx < codeOnly.length && /\s/.test(codeOnly[bIdx])) bIdx += 1;
      if (codeOnly[bIdx] !== "{") continue;
      const bodyEnd = findBalancedClose(codeOnly, bIdx, "{", "}");
      if (bodyEnd === -1) continue;
      const caseRe = /\bcase\s+['"]test['"]\s*:/g;
      const bodyNoComments = noComments.slice(bIdx + 1, bodyEnd);
      let csm;
      while ((csm = caseRe.exec(bodyNoComments)) !== null) {
        const absIdx = bIdx + 1 + csm.index;
        if (!isTokenInCode(codeOnly, absIdx)) continue;
        let depth = 0;
        for (let k = bIdx + 1; k < absIdx; k += 1) {
          if (codeOnly[k] === "{") depth += 1;
          else if (codeOnly[k] === "}" && depth > 0) depth -= 1;
        }
        if (depth === 0) {
          pushFinding(
            absIdx,
            absIdx + csm[0].length,
            "prod-test-env-branch",
            "Production switch statement branches on NODE_ENV/MODE === 'test' instead of injecting a boundary seam.",
          );
        }
      }
    }

    // Pure code-token patterns (run directly on codeOnly -> 0 FP on string literals!)
    const jsCodeOnlyPatterns = [
      {
        re: /\b(?:(?:process|Bun)(?:\?\.|\.)env|import\.meta(?:\?\.|\.)env)(?:\?\.|\.)(?:VITEST|JEST_WORKER_ID|NODE_TEST_CONTEXT|PLAYWRIGHT_TEST|CYPRESS)\b/g,
        rule: "prod-test-env-branch",
        msg: "Production code branches on test runner environment variable.",
      },
      {
        re: /\bimport\.meta\.vitest\b/g,
        rule: "import-meta-vitest",
        msg: "Advisory heuristic: production file references import.meta.vitest; verify production dead-code elimination and ensure it is only an idiomatic in-source test block.",
      },
      {
        re: /\b(?:globalThis|global|window)\.__TEST__\b|\btypeof\s+__TEST__\b/g,
        rule: "prod-test-env-branch",
        msg: "Production code branches on __TEST__ global flag.",
      },
      {
        re: /\b(?:isTestEnv|isTestMode|inTestEnv)\s*\(/g,
        rule: "prod-test-env-branch",
        msg: "Production code branches on test-environment predicate (isTestEnv/isTestMode).",
      },
    ];

    for (const { re, rule, msg } of jsCodeOnlyPatterns) {
      let m;
      while ((m = re.exec(codeOnly)) !== null) {
        pushFinding(m.index, m.index + m[0].length, rule, msg);
      }
    }

    // Balanced-paren `if (...)` scanner on codeOnly (supports nested parens, 0 FP on strings!)
    const ifRe = /\bif\s*\(/g;
    let ifm;
    while ((ifm = ifRe.exec(codeOnly)) !== null) {
      const openIdx = ifm.index + ifm[0].length - 1;
      const closeIdx = findBalancedClose(codeOnly, openIdx, "(", ")");
      if (closeIdx === -1) continue;
      const cond = codeOnly.slice(openIdx + 1, closeIdx);
      const testFlagRe = /\b(__TEST__|isTestEnv|isTestMode|inTestEnv|IS_TEST_ENV)\b/g;
      let testFlagMatch;
      while ((testFlagMatch = testFlagRe.exec(cond)) !== null) {
        const tokIdx = openIdx + 1 + testFlagMatch.index;
        const msg =
          testFlagMatch[1] === "__TEST__"
            ? "Production code branches on __TEST__ global flag."
            : "Production code branches on test-environment predicate (isTestEnv/isTestMode/IS_TEST_ENV).";
        pushFinding(tokIdx, tokIdx + testFlagMatch[0].length, "prod-test-env-branch", msg);
      }
    }

    // Ternary branches on test flags: `isTestEnv ? a : b` (rejects TS optional `isTestEnv?: boolean`)
    const ternaryFlagRe = /\b(__TEST__|isTestEnv|isTestMode|inTestEnv|IS_TEST_ENV)\b/g;
    let tfm;
    while ((tfm = ternaryFlagRe.exec(codeOnly)) !== null) {
      if (isPrecededByDot(codeOnly, tfm.index)) continue;
      let p = tfm.index + tfm[0].length;
      while (p < codeOnly.length && /\s/.test(codeOnly[p])) p += 1;
      if (codeOnly[p] === "(") continue;
      let foundTernaryQ = -1;
      let pDepth = 0;
      let bDepth = 0;
      while (p < codeOnly.length) {
        const c = codeOnly[p];
        if (c === ";" || c === "{" || c === "}" || c === ",") break;
        if (c === "(") {
          pDepth += 1;
          p += 1;
          continue;
        }
        if (c === ")") {
          if (pDepth > 0) pDepth -= 1;
          p += 1;
          continue;
        }
        if (c === "[") {
          bDepth += 1;
          p += 1;
          continue;
        }
        if (c === "]") {
          if (bDepth > 0) bDepth -= 1;
          p += 1;
          continue;
        }
        if (c === "?" && pDepth === 0 && bDepth === 0) {
          const nxt = codeOnly[p + 1];
          if (nxt !== "." && nxt !== "?" && nxt !== ":") {
            foundTernaryQ = p;
          }
          break;
        }
        p += 1;
      }
      if (foundTernaryQ !== -1) {
        const msg =
          tfm[1] === "__TEST__"
            ? "Production code branches on __TEST__ global flag."
            : "Production code branches on test-environment predicate (isTestEnv/isTestMode/IS_TEST_ENV).";
        pushFinding(tfm.index, tfm.index + tfm[0].length, "prod-test-env-branch", msg);
      }
    }

    // Leaked test-only exports: ESM declarations, named export lists, and CommonJS exports
    const helperDeclRe =
      /\bexport\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)\b/g;
    let hm;
    while ((hm = helperDeclRe.exec(codeOnly)) !== null) {
      if (isJsTestExportName(hm[1])) {
        pushFinding(
          hm.index,
          hm.index + hm[0].length,
          "leaked-test-only-export",
          `Exported test-only helper symbol "${hm[1]}" in production module.`,
        );
      }
    }
    const namedExportRe = /\bexport\s*\{([^}]+)\}/g;
    while ((hm = namedExportRe.exec(codeOnly)) !== null) {
      const bodyStart = hm.index + hm[0].indexOf("{") + 1;
      const parts = hm[1].split(",");
      let offset = 0;
      for (const part of parts) {
        const clean = part.replace(/\btype\s+/g, "").trim();
        const asMatch = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(clean);
        if (asMatch) {
          const matchedSym = isJsTestExportName(asMatch[1])
            ? asMatch[1]
            : asMatch[2] && isJsTestExportName(asMatch[2])
              ? asMatch[2]
              : null;
          if (matchedSym) {
            const symPos = bodyStart + offset + Math.max(0, part.indexOf(matchedSym));
            pushFinding(
              symPos,
              symPos + matchedSym.length,
              "leaked-test-only-export",
              `Exported test-only helper symbol "${matchedSym}" in production module.`,
            );
          }
        }
        offset += part.length + 1;
      }
    }
    // CommonJS: exports.resetForTest = ... / module.exports.resetForTest = ...
    const cjsPropExportRe = /\b(?:module\s*\.\s*)?exports\s*\.\s*([A-Za-z_$][\w$]*)\s*=/g;
    while ((hm = cjsPropExportRe.exec(codeOnly)) !== null) {
      if (isJsTestExportName(hm[1])) {
        pushFinding(
          hm.index,
          hm.index + hm[0].length,
          "leaked-test-only-export",
          `Exported CommonJS test-only helper symbol "${hm[1]}" in production module.`,
        );
      }
    }
    // CommonJS: module.exports = { resetForTest, clearCacheForTest: fn }
    const cjsObjExportRe = /\bmodule\s*\.\s*exports\s*=\s*\{/g;
    while ((hm = cjsObjExportRe.exec(codeOnly)) !== null) {
      const braceOpen = hm.index + hm[0].length - 1;
      const braceClose = findBalancedClose(codeOnly, braceOpen, "{", "}");
      if (braceClose === -1) continue;
      const body = codeOnly.slice(braceOpen + 1, braceClose);
      let entryStart = 0;
      let depth = 0;
      const entries = [];
      for (let k = 0; k <= body.length; k += 1) {
        const c = body[k];
        if (c === "{" || c === "(" || c === "[") depth += 1;
        else if ((c === "}" || c === ")" || c === "]") && depth > 0) depth -= 1;
        else if ((c === "," && depth === 0) || k === body.length) {
          entries.push({ text: body.slice(entryStart, k), offset: entryStart });
          entryStart = k + 1;
        }
      }
      for (const ent of entries) {
        const keyMatch = /^\s*([A-Za-z_$][\w$]*)\s*(?:$|:|\()/.exec(ent.text);
        if (keyMatch && isJsTestExportName(keyMatch[1])) {
          const symPos = braceOpen + 1 + ent.offset + ent.text.indexOf(keyMatch[1]);
          pushFinding(
            symPos,
            symPos + keyMatch[1].length,
            "leaked-test-only-export",
            `Exported CommonJS test-only helper symbol "${keyMatch[1]}" in production module.`,
          );
        }
      }
    }
  } else if (lang === "py") {
    // Detect `from os import getenv, environ` (including `as` aliases and multiline parenthesized imports)
    const pyGetenvAliases = new Set();
    const pyEnvironAliases = new Set();
    const fromOsImportRe = /\bfrom\s+os\s+import\s+(?:\(([\s\S]*?)\)|([^\n;]+))/g;
    let fim;
    while ((fim = fromOsImportRe.exec(codeOnly)) !== null) {
      const importList = fim[1] ?? fim[2] ?? "";
      for (const item of importList.split(",")) {
        const clean = item.trim();
        const m = /^(getenv|environ)(?:\s+as\s+([A-Za-z_]\w*))?$/.exec(clean);
        if (!m) continue;
        const localName = m[2] || m[1];
        if (m[1] === "getenv") pyGetenvAliases.add(localName);
        else pyEnvironAliases.add(localName);
      }
    }

    const pyStringAwarePatterns = [
      {
        re: /\b(os)\.(?:environ\.get|getenv)\s*\(\s*['"](?:PYTEST_CURRENT_TEST|TESTING)['"]/g,
        probeGroup: 1,
        msg: "Production Python code reads test-runner environment variable.",
      },
      {
        re: /\b(os)\.environ\s*\[\s*['"](?:PYTEST_CURRENT_TEST|TESTING)['"]\s*\]/g,
        probeGroup: 1,
        msg: "Production Python code reads test-runner environment variable.",
      },
      {
        re: /['"](?:PYTEST_CURRENT_TEST|TESTING)['"]\s+(?:not\s+)?in\s+(os)\.environ\b/g,
        probeGroup: 1,
        msg: "Production Python code checks PYTEST_CURRENT_TEST/TESTING in os.environ.",
      },
      {
        re: /\b(os)\.(?:(?:environ\.get|getenv)\s*\(\s*['"](?:APP_ENV|NODE_ENV)['"][^)\n]*\)|environ\s*\[\s*['"](?:APP_ENV|NODE_ENV)['"]\s*\])(?:\.lower\(\))?\s*(?:==|!=)\s*['"]test(?:ing)?['"]/g,
        probeGroup: 1,
        msg: "Production Python branch compares APP_ENV/NODE_ENV against 'test'.",
      },
      {
        re: /['"]test(?:ing)?['"]\s*(?:==|!=)\s*(os)\.(?:(?:environ\.get|getenv)\s*\(\s*['"](?:APP_ENV|NODE_ENV)['"][^)\n]*\)|environ\s*\[\s*['"](?:APP_ENV|NODE_ENV)['"]\s*\])(?:\.lower\(\))?/g,
        probeGroup: 1,
        msg: "Production Python branch compares APP_ENV/NODE_ENV against 'test'.",
      },
      {
        re: /['"]pytest['"]\s+in\s+(sys)\.modules\b/g,
        probeGroup: 1,
        msg: "Production Python code checks whether pytest is loaded in sys.modules.",
      },
    ];
    for (const g of pyGetenvAliases) {
      const esc = g.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      pyStringAwarePatterns.push(
        {
          re: new RegExp(`(?<!\\.)\\b(${esc})\\s*\\(\\s*['"](?:PYTEST_CURRENT_TEST|TESTING)['"]`, "g"),
          probeGroup: 1,
          msg: "Production Python code reads test-runner environment variable via imported os.getenv.",
        },
        {
          re: new RegExp(
            `(?<!\\.)\\b(${esc})\\s*\\(\\s*['"](?:APP_ENV|NODE_ENV)['"][^)\\n]*\\)(?:\\.lower\\(\\))?\\s*(?:==|!=)\\s*['"]test(?:ing)?['"]`,
            "g",
          ),
          probeGroup: 1,
          msg: "Production Python branch compares APP_ENV/NODE_ENV against 'test'.",
        },
        {
          re: new RegExp(
            `['"]test(?:ing)?['"]\\s*(?:==|!=)\\s*(?<!\\.)\\b(${esc})\\s*\\(\\s*['"](?:APP_ENV|NODE_ENV)['"][^)\\n]*\\)(?:\\.lower\\(\\))?`,
            "g",
          ),
          probeGroup: 1,
          msg: "Production Python branch compares APP_ENV/NODE_ENV against 'test'.",
        },
      );
    }
    for (const e of pyEnvironAliases) {
      const esc = e.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      pyStringAwarePatterns.push(
        {
          re: new RegExp(`(?<!\\.)\\b(${esc})\\.get\\s*\\(\\s*['"](?:PYTEST_CURRENT_TEST|TESTING)['"]`, "g"),
          probeGroup: 1,
          msg: "Production Python code reads test-runner environment variable via imported os.environ.",
        },
        {
          re: new RegExp(`(?<!\\.)\\b(${esc})\\s*\\[\\s*['"](?:PYTEST_CURRENT_TEST|TESTING)['"]\\s*\\]`, "g"),
          probeGroup: 1,
          msg: "Production Python code reads test-runner environment variable via imported os.environ.",
        },
        {
          re: new RegExp(`['"](?:PYTEST_CURRENT_TEST|TESTING)['"]\\s+(?:not\\s+)?in\\s+(?<!\\.)\\b(${esc})\\b`, "g"),
          probeGroup: 1,
          msg: "Production Python code checks PYTEST_CURRENT_TEST/TESTING in imported os.environ.",
        },
        {
          re: new RegExp(
            `(?<!\\.)\\b(${esc})(?:\\.get\\s*\\(\\s*['"](?:APP_ENV|NODE_ENV)['"][^)\\n]*\\)|\\s*\\[\\s*['"](?:APP_ENV|NODE_ENV)['"]\\s*\\])(?:\\.lower\\(\\))?\\s*(?:==|!=)\\s*['"]test(?:ing)?['"]`,
            "g",
          ),
          probeGroup: 1,
          msg: "Production Python branch compares APP_ENV/NODE_ENV against 'test'.",
        },
        {
          re: new RegExp(
            `['"]test(?:ing)?['"]\\s*(?:==|!=)\\s*(?<!\\.)\\b(${esc})(?:\\.get\\s*\\(\\s*['"](?:APP_ENV|NODE_ENV)['"][^)\\n]*\\)|\\s*\\[\\s*['"](?:APP_ENV|NODE_ENV)['"]\\s*\\])(?:\\.lower\\(\\))?`,
            "g",
          ),
          probeGroup: 1,
          msg: "Production Python branch compares APP_ENV/NODE_ENV against 'test'.",
        },
      );
    }

    for (const { re, probeGroup, msg } of pyStringAwarePatterns) {
      let m;
      while ((m = re.exec(noComments)) !== null) {
        const anchorText = m[probeGroup];
        const anchorIdx = m.index + m[0].indexOf(anchorText);
        if (!isTokenInCode(codeOnly, anchorIdx)) continue;
        pushFinding(m.index, m.index + m[0].length, "prod-test-env-branch", msg);
      }
    }

    // Scan Python `if` / `elif` (including multiline parenthesized conditions and line continuations)
    const pyIfRe = /\b(?:if|elif)\b/g;
    let pif;
    while ((pif = pyIfRe.exec(codeOnly)) !== null) {
      const condStart = pif.index + pif[0].length;
      let p = condStart;
      let pDepth = 0;
      let bDepth = 0;
      let cDepth = 0;
      let prevNonSpace = "";
      while (p < codeOnly.length) {
        const ch = codeOnly[p];
        if (ch === "(") pDepth += 1;
        else if (ch === ")" && pDepth > 0) pDepth -= 1;
        else if (ch === "[") bDepth += 1;
        else if (ch === "]" && bDepth > 0) bDepth -= 1;
        else if (ch === "{") cDepth += 1;
        else if (ch === "}" && cDepth > 0) cDepth -= 1;
        else if (ch === ":" && pDepth === 0 && bDepth === 0 && cDepth === 0) break;
        else if (ch === "\n" && pDepth === 0 && bDepth === 0 && cDepth === 0 && prevNonSpace !== "\\") break;
        if (ch !== " " && ch !== "\t" && ch !== "\r") prevNonSpace = ch;
        p += 1;
      }
      const cond = codeOnly.slice(condStart, p);
      const flagRe = /\b(is_test_env|IS_TEST_ENV|__TEST__)\b/g;
      let fm;
      while ((fm = flagRe.exec(cond)) !== null) {
        const tokStart = condStart + fm.index;
        pushFinding(
          tokStart,
          tokStart + fm[0].length,
          "prod-test-env-branch",
          "Production Python code branches on test-environment flag.",
        );
      }
    }

    const pyCallRe = /\b(?:is_test_env|is_test_mode)\s*\(/g;
    let pcm;
    while ((pcm = pyCallRe.exec(codeOnly)) !== null) {
      pushFinding(
        pcm.index,
        pcm.index + pcm[0].length,
        "prod-test-env-branch",
        "Production Python code calls test-environment predicate.",
      );
    }

    const pyExportRe =
      /\b(?:async\s+)?def\s+(__test\w*|reset_for_test\w*|set_for_test\w*|set_test_only\w*|set_test_double\w*|set_test_mock\w*|inject_for_test\w*|test_only_\w*|[A-Za-z_]\w*_for_test)\s*\(/gi;
    let pm;
    while ((pm = pyExportRe.exec(codeOnly)) !== null) {
      pushFinding(
        pm.index,
        pm.index + pm[0].length,
        "leaked-test-only-export",
        `Exported Python test-only helper "${pm[1]}" in production module.`,
      );
    }
  } else if (lang === "go") {
    const goStringAwarePatterns = [
      {
        re: /\b(flag)\.Lookup\s*\(\s*"test\.v"\s*\)/g,
        probeGroup: 1,
        msg: 'Production Go code probes flag.Lookup("test.v") to alter behavior under test.',
      },
      {
        re: /\b(os)\.Getenv\s*\(\s*"(?:APP_ENV|NODE_ENV|GO_ENV)"\s*\)\s*(?:==|!=)\s*"test(?:ing)?"/g,
        probeGroup: 1,
        msg: 'Production Go branch compares os.Getenv("APP_ENV") against "test".',
      },
      {
        re: /"test(?:ing)?"\s*(?:==|!=)\s*(os)\.Getenv\s*\(\s*"(?:APP_ENV|NODE_ENV|GO_ENV)"\s*\)/g,
        probeGroup: 1,
        msg: 'Production Go branch compares os.Getenv("APP_ENV") against "test".',
      },
      {
        re: /\b(strings)\.EqualFold\s*\(\s*os\.Getenv\s*\(\s*"(?:APP_ENV|NODE_ENV|GO_ENV)"\s*\)\s*,\s*"test(?:ing)?"\s*\)/g,
        probeGroup: 1,
        msg: 'Production Go branch compares os.Getenv("APP_ENV") against "test".',
      },
    ];
    for (const { re, probeGroup, msg } of goStringAwarePatterns) {
      let m;
      while ((m = re.exec(noComments)) !== null) {
        const anchorText = m[probeGroup];
        const anchorIdx = m.index + m[0].indexOf(anchorText);
        if (!isTokenInCode(codeOnly, anchorIdx)) continue;
        pushFinding(m.index, m.index + m[0].length, "prod-test-env-branch", msg);
      }
    }

    // Run identifier/flag patterns on codeOnly (0 FP on `if rule == "isTestEnv" {`)
    const goCodeOnlyPatterns = [
      {
        re: /\btesting\.Testing\s*\(\s*\)/g,
        msg: "Production Go code calls testing.Testing() directly.",
      },
      {
        re: /\btesting\.Short\s*\(\s*\)/g,
        msg: "Production Go code calls testing.Short() directly.",
      },
      {
        re: /\bif\s+[^\n]*\b(?:isTestEnv|IsTestEnv)\b/g,
        msg: "Production Go code branches on test-environment flag.",
      },
    ];
    for (const { re, msg } of goCodeOnlyPatterns) {
      let m;
      while ((m = re.exec(codeOnly)) !== null) {
        pushFinding(m.index, m.index + m[0].length, "prod-test-env-branch", msg);
      }
    }

    const goExportSymPat =
      "(ResetForTest\\w*|SetForTest\\w*|SetTestOnly\\w*|SetTestDouble\\w*|SetTestMock\\w*|InjectForTest\\w*|TestOnly\\w*|[A-Z]\\w*ForTest)";
    const goExportRe = new RegExp(
      `\\bfunc\\s+(?:\\([^)]*\\)\\s+)?${goExportSymPat}\\s*(?:\\[[^\\]]*\\]\\s*)?\\(`,
      "g",
    );
    let gm;
    while ((gm = goExportRe.exec(codeOnly)) !== null) {
      pushFinding(
        gm.index,
        gm.index + gm[0].length,
        "leaked-test-only-export",
        `Exported Go test-only helper "${gm[1]}" in production package.`,
      );
    }
    const goVarExportRe = new RegExp(`\\bvar\\s+${goExportSymPat}\\b`, "g");
    while ((gm = goVarExportRe.exec(codeOnly)) !== null) {
      pushFinding(
        gm.index,
        gm.index + gm[0].length,
        "leaked-test-only-export",
        `Exported Go test-only variable "${gm[1]}" in production package.`,
      );
    }
    // Grouped var ( ResetForTest = ... )
    const goVarBlockRe = /\bvar\s*\(/g;
    const goVarLineRe = new RegExp(`^\\s*${goExportSymPat}\\b`, "gm");
    while ((gm = goVarBlockRe.exec(codeOnly)) !== null) {
      const openIdx = gm.index + gm[0].length - 1;
      const closeIdx = findBalancedClose(codeOnly, openIdx, "(", ")");
      if (closeIdx === -1) continue;
      const block = codeOnly.slice(openIdx + 1, closeIdx);
      let vm;
      goVarLineRe.lastIndex = 0;
      while ((vm = goVarLineRe.exec(block)) !== null) {
        const tokStart = openIdx + 1 + vm.index;
        pushFinding(
          tokStart,
          tokStart + vm[0].length,
          "leaked-test-only-export",
          `Exported Go test-only variable "${vm[1]}" in production package.`,
        );
      }
    }
  } else if (lang === "rs") {
    const prodRustCode = blankInlinePrivateRustTestMods(codeOnly);
    const scopedChars = Array.from(prodRustCode);
    const blankRange = (start, end) => {
      for (let k = start; k <= end; k += 1) {
        if (scopedChars[k] !== "\n") scopedChars[k] = " ";
      }
    };

    const pubItemHeadRe =
      /^pub(?:\s*\([^)]*\))?\s+(?:default\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+(?:"[^"]*"\s+)?)?(fn|struct|enum|trait|mod|const|static|type)\s+(\w+)/;
    const pubMemberRe =
      /\bpub(?:\s*\([^)]*\))?\s+(?:default\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+(?:"[^"]*"\s+)?)?(?:fn|const|type)\s+(\w+)/;
    const cfgAttrRe = /#(!?)\s*\[\s*cfg\s*\(/g;
    let m;
    while ((m = cfgAttrRe.exec(prodRustCode)) !== null) {
      if (scopedChars[m.index] === " ") continue;
      const isInnerAttr = m[1] === "!";
      const openParen = m.index + m[0].length - 1;
      const closeParen = findBalancedClose(prodRustCode, openParen, "(", ")");
      if (closeParen === -1) continue;
      let afterParen = closeParen + 1;
      while (afterParen < prodRustCode.length && /\s/.test(prodRustCode[afterParen])) afterParen += 1;
      if (prodRustCode[afterParen] !== "]") continue;

      const inner = prodRustCode.slice(openParen + 1, closeParen);
      const ast = parseRustCfgPredicate(inner);
      if (!ast || !cfgMentionsTest(ast)) continue;

      if (isProdNotTestCfg(ast)) {
        pushFinding(
          m.index,
          afterParen + 1,
          "prod-test-env-branch",
          "Production Rust item is gated on #[cfg(not(test))] instead of injecting a boundary trait.",
        );
        continue;
      }

      if (isInnerAttr) continue;

      const itemIdx = skipRustFollowingAttrs(prodRustCode, afterParen + 1);
      const itemHead = prodRustCode.slice(itemIdx, itemIdx + 256);

      // Strictly test-only #[cfg(test)] impl blocks
      if (isStrictlyTestOnlyCfg(ast) && /^(?:unsafe\s+)?impl\b/.test(itemHead)) {
        const body = findRustBlockBody(prodRustCode, itemIdx);
        if (body) {
          const bodySlice = prodRustCode.slice(body.braceStart + 1, body.braceEnd);
          const pubMember = pubMemberRe.exec(bodySlice);
          if (pubMember) {
            pushFinding(
              m.index,
              afterParen + 1,
              "leaked-cfg-test-pub-helper",
              `Advisory heuristic: #[cfg(test)] impl exposes public helper "${pubMember[1]}"; verify ownership to distinguish idiomatic Rust unit-test helpers from leaked production seams.`,
              "advisory",
            );
          }
          blankRange(body.braceStart, body.braceEnd);
        }
        continue;
      }

      // Public items under test-active cfg (test, all(..., test), any(test, ...))
      const pubMatch = pubItemHeadRe.exec(itemHead);
      if (pubMatch && isCfgActiveInTest(ast)) {
        const itemKind = pubMatch[1];
        const itemName = pubMatch[2];
        pushFinding(
          m.index,
          afterParen + 1,
          "leaked-cfg-test-pub-helper",
          `Advisory heuristic: public item "${itemName}" exposed under #[cfg(test)]; verify ownership to distinguish idiomatic Rust unit-test modules/helpers from leaked production seams.`,
          "advisory",
        );
        if (isStrictlyTestOnlyCfg(ast) && (itemKind === "mod" || itemKind === "fn")) {
          const body = findRustBlockBody(prodRustCode, itemIdx);
          if (body) blankRange(body.braceStart, body.braceEnd);
        }
        continue;
      }

      // Strictly test-only private fn helper at module level: blank its body so cfg!(test) inside doesn't FP
      if (
        isStrictlyTestOnlyCfg(ast) &&
        /^(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+(?:"[^"]*"\s+)?)?fn\s+\w+/.test(itemHead)
      ) {
        const body = findRustBlockBody(prodRustCode, itemIdx);
        if (body) blankRange(body.braceStart, body.braceEnd);
      }
    }

    const scopedRustCode = scopedChars.join("");

    // Detect cfg!(test), cfg!(not(test)), cfg!(any(..., test, ...)) in production code
    const cfgMacroOpenRe = /\bcfg!\s*\(/g;
    while ((m = cfgMacroOpenRe.exec(scopedRustCode)) !== null) {
      const openIdx = m.index + m[0].length - 1;
      const closeIdx = findBalancedClose(scopedRustCode, openIdx, "(", ")");
      if (closeIdx === -1) continue;
      const inner = scopedRustCode.slice(openIdx + 1, closeIdx);
      const ast = parseRustCfgPredicate(inner);
      if (ast ? cfgMentionsTest(ast) : /\btest\b/.test(inner)) {
        pushFinding(
          m.index,
          closeIdx + 1,
          "prod-test-env-branch",
          "Production Rust logic branches on cfg!(...test...) instead of injecting a boundary trait.",
        );
      }
    }

    // Detect statement-level #[cfg(test)] / #[cfg(not(test))] inside production function bodies
    const rustFnRe =
      /(?:pub(?:\s*\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?(?:extern\s+(?:"[^"]*"\s+)?)?\bfn\s+\w+/g;
    while ((m = rustFnRe.exec(scopedRustCode)) !== null) {
      if (hasPrecedingRustCfgTestAttr(scopedRustCode, m.index)) continue;
      let p = m.index + m[0].length;
      const rlen = scopedRustCode.length;
      while (p < rlen && /\s/.test(scopedRustCode[p])) p += 1;
      if (scopedRustCode[p] === "<") {
        const endGen = findBalancedClose(scopedRustCode, p, "<", ">");
        if (endGen !== -1) p = endGen + 1;
      }
      while (p < rlen && /\s/.test(scopedRustCode[p])) p += 1;
      if (scopedRustCode[p] !== "(") continue;
      const endParams = findBalancedClose(scopedRustCode, p, "(", ")");
      if (endParams === -1) continue;
      p = endParams + 1;

      let bodyStart = -1;
      while (p < rlen) {
        const c = scopedRustCode[p];
        if (c === ";") break;
        if (c === "{") {
          bodyStart = p;
          break;
        }
        if (c === "(") {
          const end = findBalancedClose(scopedRustCode, p, "(", ")");
          p = end === -1 ? p + 1 : end + 1;
          continue;
        }
        if (c === "[") {
          const end = findBalancedClose(scopedRustCode, p, "[", "]");
          p = end === -1 ? p + 1 : end + 1;
          continue;
        }
        p += 1;
      }
      if (bodyStart === -1) continue;
      const bodyEnd = findBalancedClose(scopedRustCode, bodyStart, "{", "}");
      if (bodyEnd === -1) continue;

      const bodySlice = scopedRustCode.slice(bodyStart + 1, bodyEnd);
      const stmtCfgRe = /#\[\s*cfg\s*\(/g;
      let sm;
      while ((sm = stmtCfgRe.exec(bodySlice)) !== null) {
        const openIdx = sm.index + sm[0].length - 1;
        const closeIdx = findBalancedClose(bodySlice, openIdx, "(", ")");
        if (closeIdx === -1) continue;
        const inner = bodySlice.slice(openIdx + 1, closeIdx);
        const ast = parseRustCfgPredicate(inner);
        if (ast ? cfgMentionsTest(ast) : /\btest\b/.test(inner)) {
          pushFinding(
            bodyStart + 1 + sm.index,
            bodyStart + 1 + closeIdx + 1,
            "prod-test-env-branch",
            "Production Rust function body contains statement-level #[cfg(test)]/#[cfg(not(test))] branch.",
          );
        }
      }
    }

    // Unconditional Rust pub test-only helper exports
    const rustExportRe =
      /\bpub(?:\s*\([^)]*\))?\s+(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?(?:extern\s+(?:"[^"]*"\s+)?)?fn\s+(__test\w*|reset_for_test\w*|set_for_test\w*|set_test_only\w*|set_test_double\w*|set_test_mock\w*|inject_for_test\w*|test_only_\w*|[a-z_]\w*_for_test)\b/g;
    while ((m = rustExportRe.exec(scopedRustCode)) !== null) {
      if (hasPrecedingRustCfgTestAttr(scopedRustCode, m.index)) continue;
      pushFinding(
        m.index,
        m.index + m[0].length,
        "leaked-test-only-export",
        `Exported Rust test-only helper "${m[1]}" in production module.`,
      );
    }
  }

  localFindings.sort((a, b) => a.start - b.start);
  for (const item of localFindings) {
    findings.push(item.finding);
  }
}

function walkTree(dirAbs, rootAbs, out, options = {}) {
  const { skipRootOnlyAtDir = rootAbs, relBaseAbs = rootAbs } = options;
  const entries = readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (skipRootOnlyAtDir !== null && dirAbs === skipRootOnlyAtDir && ROOT_ONLY_IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      walkTree(join(dirAbs, entry.name), rootAbs, out, options);
    } else if (entry.isFile()) {
      const abs = join(dirAbs, entry.name);
      const relPosix = toPosix(relative(rootAbs, abs));
      const relToSrc = toPosix(relative(relBaseAbs, abs));
      out.push({ abs, relPosix, relToSrc });
    }
  }
}

function formatTextReport(result) {
  const lines = [];
  if (result.summary.blockingCount === 0 && result.summary.advisoryCount === 0) {
    lines.push(
      `PASS: 0 leaked seam or orphan test findings (${result.scannedSourceFiles.length} source files scanned, ${result.allowlistedFindings.length} allowlisted).`,
    );
  } else if (result.summary.blockingCount === 0) {
    lines.push(
      `PASS (${result.summary.advisoryCount} advisory heuristic finding(s); ${result.scannedSourceFiles.length} source files scanned, ${result.allowlistedFindings.length} allowlisted):`,
    );
    for (const f of result.findings) {
      const loc = f.line ? `${f.file}:${f.line}` : f.file;
      lines.push(`  ${loc} [${f.severity}] [${f.rule}] ${f.message}`);
    }
  } else {
    lines.push(
      `FAIL: ${result.summary.blockingCount} blocking and ${result.summary.advisoryCount} advisory finding(s) detected:`,
    );
    for (const f of result.findings) {
      const loc = f.line ? `${f.file}:${f.line}` : f.file;
      lines.push(`  ${loc} [${f.severity}] [${f.rule}] ${f.message}`);
    }
  }
  if (result.orphanCheckSkipped) {
    lines.push(
      `WARN: orphan test check skipped (no --test-globs or --config provided; ${result.discoveredTestFiles.length} discovered test file(s) unchecked).`,
    );
  }
  if (result.allowlistedFindings.length > 0) {
    lines.push(`INFO: ${result.allowlistedFindings.length} allowlisted seam(s) recorded.`);
  }
  if (result.staleAllowlistEntries && result.staleAllowlistEntries.length > 0) {
    lines.push(
      `WARN: ${result.staleAllowlistEntries.length} stale allowlist entry(ies) matched 0 findings (remove unused entries):`,
    );
    for (const s of result.staleAllowlistEntries) {
      const loc = s.line ? `${s.file}:${s.line}` : s.file;
      const ruleTag = s.rule ? ` [${s.rule}]` : "";
      lines.push(`  ${loc}${ruleTag} — ${s.reason}`);
    }
  }
  if (result.underutilizedAllowlistEntries && result.underutilizedAllowlistEntries.length > 0) {
    lines.push(
      `WARN: ${result.underutilizedAllowlistEntries.length} underutilized allowlist entry(ies) matched fewer findings than maxCount (tighten maxCount):`,
    );
    for (const u of result.underutilizedAllowlistEntries) {
      const loc = u.line ? `${u.file}:${u.line}` : u.file;
      const ruleTag = u.rule ? ` [${u.rule}]` : "";
      lines.push(`  ${loc}${ruleTag} (matched ${u.matchedCount}/${u.maxCount}) — ${u.reason}`);
    }
  }
  if (result.unsupportedFiles.length > 0) {
    lines.push(
      `WARN: ${result.unsupportedFiles.length} unsupported source file(s) not scanned (supported: ${result.supportedExtensions.join(", ")}):`,
    );
    for (const u of result.unsupportedFiles) {
      lines.push(`  ${u.file} (${u.extension || "no extension"}) — ${u.reason}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function failUsage(message) {
  process.stderr.write(message);
  process.exitCode = 2;
}

function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    failUsage(`ERROR: ${parsed.error}\nRun with --help for usage.\n`);
    return;
  }
  if (parsed.help) {
    process.exitCode = 0;
    process.stdout.write(HELP_TEXT);
    return;
  }

  const rootAbs = resolve(parsed.root);
  try {
    if (!statSync(rootAbs).isDirectory()) {
      failUsage(`ERROR: --root is not a directory: ${parsed.root}\n`);
      return;
    }
  } catch {
    failUsage(`ERROR: --root directory does not exist: ${parsed.root}\n`);
    return;
  }

  let allowlist = [];
  if (parsed.allowlistPath) {
    const absAllow = resolveAgainstRootFirst(parsed.allowlistPath, rootAbs);
    const loaded = loadAllowlist(absAllow);
    if (loaded.error) {
      failUsage(`ERROR: ${loaded.error}\n`);
      return;
    }
    allowlist = loaded.entries;
  }

  const coverageGroups = [];
  const cliIncludes = [];
  const cliExcludes = [];
  for (const g of parsed.testGlobs) {
    if (isNegatedGlobPrefix(g)) {
      const negated = g.slice(1).trim();
      if (negated) cliExcludes.push({ pattern: negated, kind: "glob" });
    } else {
      cliIncludes.push({ pattern: g, kind: "glob" });
    }
  }
  if (cliIncludes.length > 0) {
    coverageGroups.push({ includes: cliIncludes, excludes: cliExcludes });
  }

  for (const cfgPath of parsed.configPaths) {
    const absCfg = resolveAgainstRootFirst(cfgPath, rootAbs);
    const extracted = extractGlobsFromConfig(absCfg);
    if (extracted.error) {
      failUsage(`ERROR: ${extracted.error}\n`);
      return;
    }
    const totalIncludes = extracted.groups.reduce((sum, grp) => sum + grp.includes.length, 0);
    if (totalIncludes === 0) {
      failUsage(
        `ERROR: --config "${cfgPath}" yielded 0 test globs. Check config syntax or pass --test-globs explicitly.\n`,
      );
      return;
    }
    for (const grp of extracted.groups) {
      if (grp.includes.length > 0) {
        coverageGroups.push({
          includes: grp.includes,
          excludes:
            cliIncludes.length === 0 && cliExcludes.length > 0
              ? [...grp.excludes, ...cliExcludes]
              : grp.excludes,
        });
      }
    }
  }
  const configuredGlobs = coverageGroups.flatMap((grp) => grp.includes.map((inc) => inc.pattern));
  const configuredExcludeEntries = coverageGroups.flatMap((grp) => grp.excludes);

  // Collect all files under root for orphan discovery and auto src discovery
  const allRootFiles = [];
  walkTree(rootAbs, rootAbs, allRootFiles);
  const testDetectOpts = {
    hasCargoToml: allRootFiles.some((f) => basename(f.relPosix) === "Cargo.toml"),
  };

  // Collect source files to scan (always exclude test files/dirs relative to each src root and deduplicate paths)
  let candidateSourceFiles = [];
  if (parsed.srcDirs.length > 0) {
    const rawCandidates = [];
    for (const relSrc of parsed.srcDirs) {
      const absSrc = resolve(rootAbs, relSrc);
      try {
        const st = statSync(absSrc);
        if (st.isDirectory()) {
          walkTree(absSrc, rootAbs, rawCandidates, {
            skipRootOnlyAtDir: absSrc === rootAbs ? rootAbs : null,
            relBaseAbs: absSrc,
          });
        } else if (st.isFile()) {
          rawCandidates.push({
            abs: absSrc,
            relPosix: toPosix(relative(rootAbs, absSrc)),
            relToSrc: basename(absSrc),
          });
        }
      } catch {
        failUsage(`ERROR: --src-dirs entry does not exist: ${relSrc}\n`);
        return;
      }
    }
    const seenPaths = new Set();
    for (const f of rawCandidates) {
      if (seenPaths.has(f.relPosix)) continue;
      if (isNonProdFileName(f.relPosix, testDetectOpts) || isInsideTestDir(f.relToSrc)) continue;
      seenPaths.add(f.relPosix);
      candidateSourceFiles.push(f);
    }
    candidateSourceFiles.sort((a, b) => a.relPosix.localeCompare(b.relPosix));
  } else {
    candidateSourceFiles = allRootFiles.filter(
      (f) => !isNonProdFileName(f.relPosix, testDetectOpts) && !isInsideTestDir(f.relPosix),
    );
  }

  const scannedSourceFiles = [];
  const unsupportedFiles = [];
  const rawFindings = [];

  for (const item of candidateSourceFiles) {
    const ext = extname(item.relPosix).toLowerCase();
    const base = basename(item.relPosix);
    const lang = EXT_TO_LANG.get(ext);
    if (!lang) {
      if (
        !NON_CODE_ASSET_EXTENSIONS.has(ext) &&
        !NON_CODE_FILENAMES.has(base.toLowerCase()) &&
        !base.startsWith(".")
      ) {
        unsupportedFiles.push({
          file: item.relPosix,
          extension: ext,
          reason: `Extension "${ext || "(none)"}" is outside supported extensions (${SUPPORTED_EXTENSIONS.join(", ")})`,
        });
      }
      continue;
    }

    let text;
    try {
      text = readFileSync(item.abs, "utf8");
    } catch (err) {
      failUsage(`ERROR: Failed to read ${item.relPosix}: ${err.message}\n`);
      return;
    }
    scannedSourceFiles.push(item.relPosix);
    scanProdFile(item.relPosix, lang, text, rawFindings, ext);
  }

  // Orphan test discovery (when --test-globs or --config supplies globs)
  const discoveredTestFiles = allRootFiles
    .filter((f) => isTestFileName(f.relPosix, testDetectOpts) && !isInsideNonDiscoveryDir(f.relPosix))
    .map((f) => f.relPosix)
    .sort();

  let orphanCheckSkipped = false;
  if (coverageGroups.length > 0) {
    const compiledGroups = [];
    for (const grp of coverageGroups) {
      const includeMatchers = [];
      for (const inc of grp.includes) {
        const compiled = compileIncludePattern(inc);
        if (compiled.error) {
          failUsage(`ERROR: ${compiled.error}\n`);
          return;
        }
        includeMatchers.push(compiled.matcher);
      }
      const excludeMatchers = [];
      for (const exc of grp.excludes) {
        const compiled = compileExcludePattern(exc);
        if (compiled.error) {
          failUsage(`ERROR: ${compiled.error}\n`);
          return;
        }
        excludeMatchers.push(compiled.matcher);
      }
      compiledGroups.push({
        includeMatchers,
        excludeMatchers,
        excludePatterns: grp.excludes.map((e) => e.pattern),
      });
    }

    for (const tf of discoveredTestFiles) {
      let includedByAny = false;
      let coveredByAny = false;
      const blockingExcludes = [];
      for (const grp of compiledGroups) {
        const inc = grp.includeMatchers.some((fn) => fn(tf));
        if (!inc) continue;
        includedByAny = true;
        const exc = grp.excludeMatchers.some((fn) => fn(tf));
        if (!exc) {
          coveredByAny = true;
          break;
        }
        blockingExcludes.push(...grp.excludePatterns);
      }
      if (!coveredByAny) {
        const message = includedByAny
          ? `Test file "${tf}" matches include globs but is excluded by configured exclude/ignore patterns (${blockingExcludes.join(", ")}).`
          : `Test file "${tf}" on disk does not match any configured test glob (${configuredGlobs.join(", ")}).`;
        rawFindings.push({
          file: tf,
          line: 1,
          rule: "orphan-test-file",
          severity: "error",
          message,
        });
      }
    }
  } else {
    orphanCheckSkipped = true;
    process.stderr.write(
      `WARN: orphan test check skipped (no --test-globs or --config provided; ${discoveredTestFiles.length} test file(s) on disk not checked).\n`,
    );
  }

  rawFindings.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule),
  );

  const findings = [];
  const allowlistedFindings = [];
  for (const f of rawFindings) {
    const entry = matchesAllowlist(f, allowlist);
    if (entry) {
      allowlistedFindings.push({ ...f, allowlistReason: entry.reason });
    } else {
      findings.push(f);
    }
  }

  const orphanTestFiles = findings
    .filter((f) => f.rule === "orphan-test-file")
    .map((f) => f.file)
    .sort();

  const staleAllowlistEntries = allowlist
    .filter((e) => e.matchedCount === 0)
    .map(({ file, rule, line, maxCount, reason }) => ({ file, rule, line, maxCount, reason }));

  const underutilizedAllowlistEntries = allowlist
    .filter((e) => e.maxCount !== null && e.matchedCount > 0 && e.matchedCount < e.maxCount)
    .map(({ file, rule, line, maxCount, matchedCount, reason }) => ({
      file,
      rule,
      line,
      maxCount,
      matchedCount,
      reason,
    }));

  findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));

  const blockingCount = findings.filter((f) => f.severity !== "advisory").length;
  const advisoryCount = findings.length - blockingCount;

  if (unsupportedFiles.length > 0) {
    process.stderr.write(
      `WARN: ${unsupportedFiles.length} unsupported source file(s) skipped (not silently passed): ${unsupportedFiles.map((u) => u.file).join(", ")}\n`,
    );
  }
  if (staleAllowlistEntries.length > 0) {
    process.stderr.write(
      `WARN: ${staleAllowlistEntries.length} stale allowlist entry(ies) matched 0 findings.\n`,
    );
  }
  if (underutilizedAllowlistEntries.length > 0) {
    process.stderr.write(
      `WARN: ${underutilizedAllowlistEntries.length} underutilized allowlist entry(ies) matched fewer findings than maxCount.\n`,
    );
  }

  const result = {
    ok: blockingCount === 0,
    root: rootAbs,
    supportedExtensions: SUPPORTED_EXTENSIONS,
    configuredTestGlobs: configuredGlobs,
    configuredExcludePatterns: configuredExcludeEntries.map((e) => e.pattern),
    orphanCheckSkipped,
    scannedSourceFiles,
    discoveredTestFiles,
    orphanTestFiles,
    unsupportedFiles,
    findings,
    allowlistedFindings,
    staleAllowlistEntries,
    underutilizedAllowlistEntries,
    summary: {
      scannedSourceCount: scannedSourceFiles.length,
      discoveredTestCount: discoveredTestFiles.length,
      orphanCount: orphanTestFiles.length,
      unsupportedCount: unsupportedFiles.length,
      findingCount: findings.length,
      blockingCount,
      advisoryCount,
      allowlistedCount: allowlistedFindings.length,
      staleAllowlistCount: staleAllowlistEntries.length,
      underutilizedAllowlistCount: underutilizedAllowlistEntries.length,
    },
  };

  const output =
    parsed.format === "json"
      ? `${JSON.stringify(result, null, 2)}\n`
      : formatTextReport(result);
  process.exitCode = blockingCount > 0 ? 1 : 0;
  process.stdout.write(output);
}

main();
