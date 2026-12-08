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
  "dist",
  "build",
  "coverage",
  "target",
  ".venv",
  "venv",
  "__pycache__",
  "vendor",
  ".next",
  ".turbo",
  ".scratch",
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
  --root <dir>         Repository or project root directory (default: current directory).
  --src-dirs <csv>     Comma-separated production source directories relative to --root.
  --test-globs <csv>   Comma-separated glob patterns for configured test files (brace-aware).
  --config <path>      Optional JSON/JS/TS/TOML runner config file (resolved vs --root first).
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
  let configPath = null;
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
    if (arg === "--root") {
      const r = takeValue(i, "--root");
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
      configPath = r.val;
      i += 1;
      continue;
    }
    if (arg.startsWith("--config=")) {
      const r = takeEqualsValue(arg, "--config");
      if (r.err) return { error: r.err };
      configPath = r.val;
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

  return { help, root, srcDirs, testGlobs, configPath, allowlistPath, format, error: null };
}

function isTestFileName(relPosix, options = {}) {
  const ext = extname(relPosix).toLowerCase();
  if (NON_CODE_ASSET_EXTENSIONS.has(ext)) return false;
  const base = basename(relPosix);
  if (/\.(?:test|spec)\.[a-z0-9]+$/i.test(base)) return true;
  if (/_test\.[a-z0-9]+$/i.test(base)) return true;
  if (/^test_.*\.py$/i.test(base)) return true;
  if (options.hasCargoToml && ext === ".rs" && /(?:^|\/)tests\/[^/]+\.rs$/i.test(relPosix)) {
    return true;
  }
  return false;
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

function compileExcludePattern(entry) {
  const { pattern, kind } = entry;
  if (kind === "jest-regex") {
    let raw = String(pattern).trim();
    const anchoredRoot = raw.startsWith("<rootDir>/");
    if (anchoredRoot) {
      raw = raw.slice("<rootDir>/".length);
    }
    if (raw.includes("**") || raw.startsWith("*")) {
      const compiled = globToRegExp(pattern);
      if (compiled.error) return { matcher: null, error: compiled.error };
      return { matcher: (rel) => compiled.regex.test(rel), error: null };
    }
    try {
      const re = new RegExp(anchoredRoot ? `^${raw}` : raw);
      return {
        matcher: (rel) => re.test(rel) || re.test(`/${rel}`),
        error: null,
      };
    } catch (err) {
      return {
        matcher: null,
        error: `Invalid testPathIgnorePatterns regex "${pattern}": ${err.message}`,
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

function extractBracketedArrayStrings(text, openBracketIdx) {
  if (text[openBracketIdx] !== "[") return { strings: [], endIdx: openBracketIdx };
  const strings = [];
  let depth = 1;
  let i = openBracketIdx + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      const parsed = readQuotedString(text, i);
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

function normalizePytestPattern(pat) {
  const clean = toPosix(pat.trim());
  if (!clean) return "";
  return clean.includes("/") ? clean : `**/${clean}`;
}

function extractGlobsFromJsConfig(raw) {
  const { noComments } = lexForSeamScan(raw, "js");
  const globs = [];
  const excludes = [];
  const len = noComments.length;

  const isIdentStart = (c) => /[A-Za-z_$]/.test(c);
  const isIdentCont = (c) => /[A-Za-z0-9_$]/.test(c);

  const objectStack = []; // each item: { key: string | null, expectKey: boolean, parenDepth: number, bracketDepth: number }
  let i = 0;

  const skipWs = () => {
    while (i < len && /\s/.test(noComments[i])) i += 1;
  };

  const getKeyPath = () => objectStack.map((f) => f.key).filter(Boolean);

  const recordPropValues = (propName, values, keyPath) => {
    if (keyPath.includes("coverage")) return;
    const parentKey = keyPath.length > 0 ? keyPath[keyPath.length - 1] : null;
    if (
      propName === "testMatch" ||
      propName === "includeGlob" ||
      propName === "includeGlobs" ||
      propName === "testGlobs"
    ) {
      globs.push(...values);
    } else if (propName === "include" && parentKey === "test") {
      globs.push(...values);
    } else if (propName === "testPathIgnorePatterns") {
      for (const v of values) excludes.push({ pattern: v, kind: "jest-regex" });
    } else if (propName === "testIgnore") {
      for (const v of values) excludes.push({ pattern: v, kind: "glob" });
    } else if (propName === "exclude" && parentKey === "test") {
      for (const v of values) excludes.push({ pattern: v, kind: "glob" });
    }
  };

  while (i < len) {
    skipWs();
    if (i >= len) break;
    const ch = noComments[i];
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
        while (j < len && isIdentCont(noComments[j])) j += 1;
        propName = noComments.slice(i, j);
        afterKeyIdx = j;
      }

      if (propName !== null) {
        let k = afterKeyIdx;
        while (k < len && /\s/.test(noComments[k])) k += 1;
        if (noComments[k] === ":" && noComments[k + 1] !== ":") {
          k += 1;
          while (k < len && /\s/.test(noComments[k])) k += 1;
          top.expectKey = false;
          const keyPath = getKeyPath();
          if (noComments[k] === "{") {
            objectStack.push({ key: propName, expectKey: true, parenDepth: 0, bracketDepth: 0 });
            i = k + 1;
            continue;
          }
          if (noComments[k] === "[") {
            const arr = extractBracketedArrayStrings(noComments, k);
            recordPropValues(propName, arr.strings, keyPath);
            // If array contains objects (e.g., projects: [{ test: { include: [...] } }]), still walk inside
            const slice = noComments.slice(k + 1, arr.endIdx - 1);
            if (slice.includes("{")) {
              top.bracketDepth += 1;
              i = k + 1;
            } else {
              i = arr.endIdx;
            }
            continue;
          }
          if (noComments[k] === "'" || noComments[k] === '"' || noComments[k] === "`") {
            const strVal = readQuotedString(noComments, k);
            if (strVal) {
              if (strVal.value.trim()) {
                recordPropValues(propName, [strVal.value.trim()], keyPath);
              }
              i = strVal.endIdx;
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
      objectStack.push({ key: null, expectKey: true, parenDepth: 0, bracketDepth: 0 });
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
      if (top && top.bracketDepth > 0) top.bracketDepth -= 1;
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

  return { globs, excludes };
}

function extractGlobsFromTomlConfig(raw) {
  const clean = stripTomlComments(raw);
  const globs = [];
  const excludes = [];
  let section = "";
  let i = 0;
  const len = clean.length;

  const isPytestSection = (sec) =>
    sec === "" || sec === "pytest" || sec === "tool.pytest" || sec.startsWith("tool.pytest.");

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
        const arr = extractBracketedArrayStrings(clean, valIdx);
        if (isPytestSection(section)) {
          if (key === "python_files") {
            for (const s of arr.strings) {
              const norm = normalizePytestPattern(s);
              if (norm) globs.push(norm);
            }
          } else if (key === "exclude") {
            for (const s of arr.strings) excludes.push({ pattern: s, kind: "glob" });
          } else if (key === "norecursedirs") {
            for (const s of arr.strings) {
              const cleanDir = toPosix(s.trim()).replace(/^\/+|\/+$/g, "");
              if (cleanDir) {
                excludes.push({
                  pattern: cleanDir.includes("/") ? `${cleanDir}/**` : `**/${cleanDir}/**`,
                  kind: "glob",
                });
              }
            }
          }
        }
        i = arr.endIdx;
        continue;
      }

      if (clean[valIdx] === '"' || clean[valIdx] === "'") {
        const q = readQuotedString(clean, valIdx);
        if (q) {
          if (isPytestSection(section)) {
            if (key === "python_files") {
              for (const tok of q.value.trim().split(/\s+/).filter(Boolean)) {
                const norm = normalizePytestPattern(tok);
                if (norm) globs.push(norm);
              }
            } else if (key === "exclude") {
              for (const tok of q.value.trim().split(/\s+/).filter(Boolean)) {
                excludes.push({ pattern: tok, kind: "glob" });
              }
            } else if (key === "norecursedirs") {
              for (const tok of q.value.trim().split(/\s+/).filter(Boolean)) {
                const cleanDir = toPosix(tok).replace(/^\/+|\/+$/g, "");
                if (cleanDir) {
                  excludes.push({
                    pattern: cleanDir.includes("/") ? `${cleanDir}/**` : `**/${cleanDir}/**`,
                    kind: "glob",
                  });
                }
              }
            }
          }
          i = q.endIdx;
          continue;
        }
      }
    }

    i = lineEnd === -1 ? len : lineEnd + 1;
  }

  return { globs, excludes };
}

function extractGlobsFromConfig(absConfigPath) {
  let raw;
  try {
    raw = readFileSync(absConfigPath, "utf8");
  } catch (err) {
    return {
      error: `Failed to read --config "${absConfigPath}": ${err.message}`,
      globs: [],
      excludes: [],
    };
  }

  const ext = extname(absConfigPath).toLowerCase();
  const globs = [];
  const excludes = [];

  if (ext === ".json") {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return {
        error: `Invalid JSON in --config "${absConfigPath}": ${err.message}`,
        globs: [],
        excludes: [],
      };
    }
    const pushValue = (val, target) => {
      if (typeof val === "string" && val.trim()) target.push(val.trim());
      else if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === "string" && item.trim()) target.push(item.trim());
        }
      }
    };
    const pushExcludes = (val, kind) => {
      const tmp = [];
      pushValue(val, tmp);
      for (const pattern of tmp) excludes.push({ pattern, kind });
    };
    if (parsed && typeof parsed === "object") {
      pushValue(parsed.includeGlob, globs);
      pushValue(parsed.includeGlobs, globs);
      pushValue(parsed.testMatch, globs);
      pushValue(parsed.testGlobs, globs);
      pushValue(parsed.include, globs);
      pushValue(parsed.specs, globs);
      pushExcludes(parsed.exclude, "glob");
      pushExcludes(parsed.testIgnore, "glob");
      pushExcludes(parsed.testPathIgnorePatterns, "jest-regex");
      if (parsed.test && typeof parsed.test === "object") {
        pushValue(parsed.test.include, globs);
        pushValue(parsed.test.includeGlob, globs);
        pushValue(parsed.test.testMatch, globs);
        pushExcludes(parsed.test.exclude, "glob");
        pushExcludes(parsed.test.testIgnore, "glob");
        pushExcludes(parsed.test.testPathIgnorePatterns, "jest-regex");
      }
      if (parsed.jest && typeof parsed.jest === "object") {
        pushValue(parsed.jest.testMatch, globs);
        pushExcludes(parsed.jest.testPathIgnorePatterns, "jest-regex");
      }
    }
    return { error: null, globs, excludes };
  }

  if (ext === ".toml") {
    const res = extractGlobsFromTomlConfig(raw);
    return { error: null, globs: res.globs, excludes: res.excludes };
  }

  const res = extractGlobsFromJsConfig(raw);
  return { error: null, globs: res.globs, excludes: res.excludes };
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
      const effectiveMaxCount = line !== null ? (maxCount ?? Infinity) : (maxCount ?? 1);
      entries.push({
        file: toPosix(item.file.trim()).replace(/^\.\//, ""),
        rule,
        line,
        maxCount: line !== null ? maxCount : effectiveMaxCount,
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
      const left = toPosix(spec.slice(0, colonIdx).trim()).replace(/^\.\//, "");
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
      file = toPosix(spec).replace(/^\.\//, "");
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
]);

function tryMatchJsxOpenStart(source, idx, inJsxChildren, isJsx) {
  const len = source.length;
  if (source[idx] !== "<") return null;
  if (source[idx + 1] === ">") {
    return { tagName: "", isFragment: true, tagHeadEnd: idx + 2 };
  }
  const nameMatch = /^<([A-Za-z_$][\w$.:-]*)/.exec(source.slice(idx, idx + 128));
  if (!nameMatch) return null;
  const tagName = nameMatch[1];
  const afterName = idx + nameMatch[0].length;
  const nextCh = source[afterName];
  if (nextCh !== ">" && nextCh !== "/" && !/\s/.test(nextCh || "")) return null;

  let p = afterName;
  while (p < len && /\s/.test(source[p])) p += 1;
  // Reject TypeScript generic arrow `<T extends Foo>(...) => ...`
  if (/^extends(?![\w$])/.test(source.slice(p, p + 12))) return null;

  // Verify a balanced closing `>` or `/>` exists without stray `;` at brace depth 0
  let j = afterName;
  let braceDepth = 0;
  let gtIdx = -1;
  while (j < len) {
    const ch = source[j];
    if (ch === "'" || ch === '"') {
      const q = ch;
      j += 1;
      while (j < len && source[j] !== q && source[j] !== "\n") {
        if (source[j] === "\\" && j + 1 < len) {
          j += 2;
          continue;
        }
        j += 1;
      }
      if (j < len) j += 1;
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
      if (ch === ";") return null;
      if (ch === ">") {
        gtIdx = j;
        break;
      }
    }
    j += 1;
  }
  if (gtIdx === -1) return null;
  const selfClosing = source[gtIdx - 1] === "/";
  if (!isJsx && !inJsxChildren && !selfClosing) {
    if (source.indexOf(`</${tagName}>`, gtIdx + 1) === -1) return null;
  }
  return { tagName, isFragment: false, tagHeadEnd: afterName };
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
    const isJsx = ext === ".jsx" || ext === ".tsx";
    const stack = [{ kind: "code", braceDepth: 0 }];
    let prevKind = "start"; // "start" | "punct" | "ident" | "close" | "literal"
    const CONTROL_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);
    const parenStack = [];
    let prevChar = "";
    let prevWord = "";
    let prevWasArrow = false;

    const resetPrev = () => {
      prevKind = "start";
      prevChar = "";
      prevWord = "";
      prevWasArrow = false;
    };

    const canStartExpr = () => {
      if (prevKind === "start") return true;
      if (prevKind === "ident") return REGEX_BEFORE_KEYWORDS.has(prevWord);
      if (prevKind === "punct") {
        if (prevChar === "<") return false;
        if (prevChar === ">") return prevWasArrow;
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
          stack.push({ kind: "code", braceDepth: 0 });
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
        if (ch === "{") {
          stack.push({ kind: "code", braceDepth: 0 });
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
          stack.push({ kind: "code", braceDepth: 0 });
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
            i = closeGt + 1;
            continue;
          }
        }
        if (ch === "<") {
          const jsxStart = tryMatchJsxOpenStart(source, i, true, isJsx);
          if (jsxStart) {
            if (jsxStart.isFragment) {
              stack.push({ kind: "jsx-children", tagName: "" });
            } else {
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
        continue;
      }
      if (ch === "`") {
        stack.push({ kind: "template" });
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
          continue;
        }
      }
      // JSX opening tag in expression position
      if (ch === "<" && canStartExpr()) {
        const jsxStart = tryMatchJsxOpenStart(source, i, false, isJsx);
        if (jsxStart) {
          if (jsxStart.isFragment) {
            stack.push({ kind: "jsx-children", tagName: "" });
          } else {
            stack.push({ kind: "jsx-tag", tagName: jsxStart.tagName });
          }
          i = jsxStart.tagHeadEnd;
          continue;
        }
      }
      if (ch === "{") {
        if (stack.length > 1) top.braceDepth += 1;
        prevKind = "punct";
        prevChar = "{";
        prevWord = "";
        prevWasArrow = false;
        i += 1;
        continue;
      }
      if (ch === "}") {
        if (stack.length > 1) {
          if (top.braceDepth === 0) {
            stack.pop();
            i += 1;
            continue;
          }
          top.braceDepth -= 1;
        }
        prevKind = "close";
        prevChar = "}";
        prevWord = "";
        prevWasArrow = false;
        i += 1;
        continue;
      }
      if (ch === "=" && next === ">") {
        prevKind = "punct";
        prevChar = ">";
        prevWord = "";
        prevWasArrow = true;
        i += 2;
        continue;
      }
      if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
        prevKind = "close";
        prevChar = "";
        prevWord = "";
        prevWasArrow = false;
        i += 2;
        continue;
      }
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (/[A-Za-z_$]/.test(ch)) {
        let j = i + 1;
        while (j < len && /[A-Za-z0-9_$]/.test(source[j])) j += 1;
        prevKind = "ident";
        prevWord = source.slice(i, j);
        prevChar = "";
        prevWasArrow = false;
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
        i = j;
        continue;
      }
      if (ch === "(") {
        parenStack.push(prevKind === "ident" && CONTROL_PAREN_KEYWORDS.has(prevWord));
        prevKind = "punct";
        prevChar = "(";
        prevWord = "";
        prevWasArrow = false;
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
        i += 1;
        continue;
      }
      prevKind = "punct";
      prevChar = ch;
      prevWord = "";
      prevWasArrow = false;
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
          pyStack.push({ kind: "code", braceDepth: 0 });
          i += 1;
          continue;
        }
        blankString(i);
        i += 1;
        continue;
      }

      // top.kind === "code"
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
  for (let i = openIdx; i < text.length; i += 1) {
    if (text[i] === openCh) depth += 1;
    else if (text[i] === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function blankInlinePrivateRustTestMods(codeOnly) {
  const chars = Array.from(codeOnly);
  const modRe =
    /#\[\s*cfg\s*\(\s*(?:test|(?:any|all)\s*\([^)]*\btest\b[^)]*\))\s*\)\s*\]\s*(?:#\[[^\]]*\]\s*)*(?!pub\b)mod\s+\w+\s*\{/g;
  let m;
  while ((m = modRe.exec(codeOnly)) !== null) {
    const braceStart = m.index + m[0].length - 1;
    const braceEnd = findBalancedClose(codeOnly, braceStart, "{", "}");
    if (braceEnd === -1) continue;
    for (let k = m.index; k <= braceEnd; k += 1) {
      if (chars[k] !== "\n") chars[k] = " ";
    }
    modRe.lastIndex = braceEnd + 1;
  }
  return chars.join("");
}

function hasPrecedingRustCfgTestAttr(code, itemStartIdx) {
  // Inspect immediately preceding attributes (skipping whitespace and qualifiers)
  const prefix = code.slice(Math.max(0, itemStartIdx - 320), itemStartIdx);
  const attrs = [];
  let p = prefix.length - 1;
  while (p >= 0) {
    while (p >= 0 && /\s/.test(prefix[p])) p -= 1;
    if (p < 0 || prefix[p] !== "]") break;
    let depth = 1;
    let q = p - 1;
    while (q >= 0 && depth > 0) {
      if (prefix[q] === "]") depth += 1;
      else if (prefix[q] === "[") depth -= 1;
      q -= 1;
    }
    if (q >= 0 && prefix[q] === "#") {
      attrs.push(prefix.slice(q, p + 1));
      p = q - 1;
    } else {
      break;
    }
  }
  return attrs.some(
    (attr) =>
      /^#\[\s*test\s*\]$/.test(attr) ||
      /^#\[\s*cfg\s*\([\s\S]*\btest\b[\s\S]*\)\s*\]$/.test(attr),
  );
}

function scanProdFile(relPosix, lang, rawSource, findings, ext = "") {
  const { noComments, codeOnly, lineOf } = lexForSeamScan(rawSource, lang, ext);
  const seenKey = new Set();

  const pushFinding = (line, rule, message, severity = ADVISORY_RULES.has(rule) ? "advisory" : "error") => {
    const key = `${line}:${rule}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    findings.push({ file: relPosix, line, rule, severity, message });
  };

  if (lang === "js") {
    // Patterns containing string literals (run on noComments, verify code-side anchor in codeOnly)
    const envObj =
      "(?:(?:process|Bun)(?:\\?\\.|\\.)env|import\\.meta(?:\\?\\.|\\.)env)";
    const envKeyAccess =
      `(?:(?:process|Bun)(?:\\?\\.|\\.)env(?:(?:\\?\\.|\\.)NODE_ENV|(?:\\?\\.)?\\[\\s*['"]NODE_ENV['"]\\s*\\])|import\\.meta(?:\\?\\.|\\.)env(?:(?:\\?\\.|\\.)(?:NODE_ENV|MODE)|(?:\\?\\.)?\\[\\s*['"](?:NODE_ENV|MODE)['"]\\s*\\]))`;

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
        re: /\b(Deno)\.env\.get\s*\(\s*['"]NODE_ENV['"]\s*\)\s*(?:===?|!==?)\s*['"]test['"]/g,
        probeGroup: 1,
        msg: "Production branch checks NODE_ENV === 'test' instead of injecting a clean boundary seam.",
      },
      {
        re: /['"]test['"]\s*(?:===?|!==?)\s*(Deno)\.env\.get\s*\(\s*['"]NODE_ENV['"]\s*\)/g,
        probeGroup: 1,
        msg: "Production branch checks NODE_ENV === 'test' instead of injecting a clean boundary seam.",
      },
      {
        re: /\b(process|Bun)(?:\?\.|\.)env(?:\?\.)?\[\s*['"](?:VITEST|JEST_WORKER_ID|NODE_TEST_CONTEXT|PLAYWRIGHT_TEST|CYPRESS)['"]\s*\]/g,
        probeGroup: 1,
        msg: "Production code branches on test runner environment variable.",
      },
      {
        re: /\b(Deno)\.env\.get\s*\(\s*['"](?:VITEST|JEST_WORKER_ID|NODE_TEST_CONTEXT|PLAYWRIGHT_TEST|CYPRESS)['"]\s*\)/g,
        probeGroup: 1,
        msg: "Production code branches on test runner environment variable.",
      },
    ];

    for (const { re, probeGroup, msg } of jsStringAwareEnvPatterns) {
      let m;
      while ((m = re.exec(noComments)) !== null) {
        const anchorText = m[probeGroup];
        const anchorIdx = m.index + m[0].indexOf(anchorText);
        if (!isTokenInCode(codeOnly, anchorIdx)) continue;
        pushFinding(lineOf(m.index), "prod-test-env-branch", msg);
      }
    }

    // Destructured / aliased env vars: `const { NODE_ENV } = process.env` / `const { NODE_ENV: env } = process.env`
    const envAliases = new Set();
    const destructRe = new RegExp(`\\b(?:const|let|var)\\s*\\{([^}]+)\\}\\s*=\\s*${envObj}\\b`, "g");
    let dm;
    while ((dm = destructRe.exec(codeOnly)) !== null) {
      for (const spec of dm[1].split(",")) {
        const cleanSpec = spec.trim();
        const runnerSpec = /^(?:VITEST|JEST_WORKER_ID|NODE_TEST_CONTEXT|PLAYWRIGHT_TEST|CYPRESS)\b/.exec(
          cleanSpec,
        );
        if (runnerSpec) {
          pushFinding(
            lineOf(dm.index),
            "prod-test-env-branch",
            "Production code destructures test runner environment variable.",
          );
          continue;
        }
        const envSpec = /^(?:NODE_ENV|MODE)(?:\s*:\s*([A-Za-z_$][\w$]*))?(?:\s*=.*)?$/.exec(
          cleanSpec,
        );
        if (envSpec) {
          envAliases.add(envSpec[1] || cleanSpec.split(/[\s=:]/)[0]);
        }
      }
    }
    const directAliasRe = new RegExp(`\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${envKeyAccess}`, "g");
    while ((dm = directAliasRe.exec(noComments)) !== null) {
      const aliasOffset = dm.index + dm[0].indexOf(dm[1]);
      if (isTokenInCode(codeOnly, aliasOffset)) {
        envAliases.add(dm[1]);
      }
    }
    for (const alias of envAliases) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const cmpRe = new RegExp(
        `(?:\\b(${escaped})\\s*(?:===?|!==?)\\s*['"]test['"]|['"]test['"]\\s*(?:===?|!==?)\\s*\\b(${escaped})\\b)`,
        "g",
      );
      let cm;
      while ((cm = cmpRe.exec(noComments)) !== null) {
        const tok = cm[1] || cm[2];
        const tokIdx = cm.index + (cm[1] ? cm[0].indexOf(tok) : cm[0].lastIndexOf(tok));
        if (!isTokenInCode(codeOnly, tokIdx)) continue;
        pushFinding(
          lineOf(cm.index),
          "prod-test-env-branch",
          `Production branch compares ${alias} (from env) against 'test' instead of injecting a boundary seam.`,
        );
      }
    }

    // Pure code-token patterns (run directly on codeOnly -> 0 FP on string literals!)
    const jsCodeOnlyPatterns = [
      {
        re: /\b(?:process|Bun)(?:\?\.|\.)env(?:\?\.|\.)(?:VITEST|JEST_WORKER_ID|NODE_TEST_CONTEXT|PLAYWRIGHT_TEST|CYPRESS)\b/g,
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
        pushFinding(lineOf(m.index), rule, msg);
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
      const testFlagMatch = /\b(__TEST__|isTestEnv|isTestMode|inTestEnv|IS_TEST_ENV)\b/.exec(cond);
      if (testFlagMatch) {
        const tokIdx = openIdx + 1 + testFlagMatch.index;
        const msg =
          testFlagMatch[1] === "__TEST__"
            ? "Production code branches on __TEST__ global flag."
            : "Production code branches on test-environment predicate (isTestEnv/isTestMode/IS_TEST_ENV).";
        pushFinding(lineOf(tokIdx), "prod-test-env-branch", msg);
      }
    }

    // Leaked test-only exports: declarations & named export lists `export { resetForTest }`
    const testExportNameRe =
      /^(?:__test\w*|resetForTest\w*|setForTest\w*|setTest\w*|injectForTest\w*|testOnly\w*)$/i;
    const helperDeclRe =
      /\bexport\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)\b/g;
    let hm;
    while ((hm = helperDeclRe.exec(codeOnly)) !== null) {
      if (testExportNameRe.test(hm[1])) {
        pushFinding(
          lineOf(hm.index),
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
          const matchedSym = testExportNameRe.test(asMatch[1])
            ? asMatch[1]
            : asMatch[2] && testExportNameRe.test(asMatch[2])
              ? asMatch[2]
              : null;
          if (matchedSym) {
            const symPos = bodyStart + offset + Math.max(0, part.indexOf(matchedSym));
            pushFinding(
              lineOf(symPos),
              "leaked-test-only-export",
              `Exported test-only helper symbol "${matchedSym}" in production module.`,
            );
          }
        }
        offset += part.length + 1;
      }
    }
  } else if (lang === "py") {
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
    for (const { re, probeGroup, msg } of pyStringAwarePatterns) {
      let m;
      while ((m = re.exec(noComments)) !== null) {
        const anchorText = m[probeGroup];
        const anchorIdx = m.index + m[0].indexOf(anchorText);
        if (!isTokenInCode(codeOnly, anchorIdx)) continue;
        pushFinding(lineOf(m.index), "prod-test-env-branch", msg);
      }
    }

    // Run code-only flag/predicate checks on codeOnly (0 FP on `if rule == "IS_TEST_ENV":`)
    const pyCodeOnlyPatterns = [
      {
        re: /\bif\s+[^\n]*\b(?:is_test_env|IS_TEST_ENV|__TEST__)\b/g,
        msg: "Production Python code branches on test-environment flag.",
      },
      {
        re: /\b(?:is_test_env|is_test_mode)\s*\(/g,
        msg: "Production Python code calls test-environment predicate.",
      },
    ];
    for (const { re, msg } of pyCodeOnlyPatterns) {
      let m;
      while ((m = re.exec(codeOnly)) !== null) {
        pushFinding(lineOf(m.index), "prod-test-env-branch", msg);
      }
    }

    const pyExportRe =
      /\b(?:async\s+)?def\s+(__test\w*|reset_for_test\w*|set_for_test\w*|set_test_\w*|inject_for_test\w*|test_only_\w*)\s*\(/gi;
    let pm;
    while ((pm = pyExportRe.exec(codeOnly)) !== null) {
      pushFinding(
        lineOf(pm.index),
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
    ];
    for (const { re, probeGroup, msg } of goStringAwarePatterns) {
      let m;
      while ((m = re.exec(noComments)) !== null) {
        const anchorText = m[probeGroup];
        const anchorIdx = m.index + m[0].indexOf(anchorText);
        if (!isTokenInCode(codeOnly, anchorIdx)) continue;
        pushFinding(lineOf(m.index), "prod-test-env-branch", msg);
      }
    }

    // Run identifier/flag patterns on codeOnly (0 FP on `if rule == "isTestEnv" {`)
    const goCodeOnlyPatterns = [
      {
        re: /\btesting\.Testing\s*\(\s*\)/g,
        msg: "Production Go code calls testing.Testing() directly.",
      },
      {
        re: /\bif\s+[^\n]*\b(?:isTestEnv|IsTestEnv)\b/g,
        msg: "Production Go code branches on test-environment flag.",
      },
    ];
    for (const { re, msg } of goCodeOnlyPatterns) {
      let m;
      while ((m = re.exec(codeOnly)) !== null) {
        pushFinding(lineOf(m.index), "prod-test-env-branch", msg);
      }
    }

    const goExportRe =
      /\bfunc\s+(?:\([^)]*\)\s+)?(ResetForTest\w*|SetForTest\w*|SetTest\w*|InjectForTest\w*|TestOnly\w*)\s*(?:\[[^\]]*\]\s*)?\(/g;
    let gm;
    while ((gm = goExportRe.exec(codeOnly)) !== null) {
      pushFinding(
        lineOf(gm.index),
        "leaked-test-only-export",
        `Exported Go test-only helper "${gm[1]}" in production package.`,
      );
    }
  } else if (lang === "rs") {
    const prodRustCode = blankInlinePrivateRustTestMods(codeOnly);

    // Detect #[cfg(test)] pub fn|struct|mod|const|type as an advisory heuristic
    const cfgPubRe =
      /#\[\s*cfg\s*\(\s*(?:test|any\s*\([^)]*\btest\b[^)]*\))\s*\)\s*\]\s*(?:#\[[^\]]*\]\s*)*pub(?:\s*\([^)]*\))?\s+(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|mod|const|static|type)\s+(\w+)/g;
    let m;
    while ((m = cfgPubRe.exec(prodRustCode)) !== null) {
      pushFinding(
        lineOf(m.index),
        "leaked-cfg-test-pub-helper",
        `Advisory heuristic: public item "${m[1]}" exposed under #[cfg(test)]; verify ownership to distinguish idiomatic Rust unit-test modules/helpers from leaked production seams.`,
        "advisory",
      );
    }

    // Detect cfg!(test), cfg!(not(test)), cfg!(any(..., test, ...)) in production code
    const cfgMacroOpenRe = /\bcfg!\s*\(/g;
    while ((m = cfgMacroOpenRe.exec(prodRustCode)) !== null) {
      const openIdx = m.index + m[0].length - 1;
      const closeIdx = findBalancedClose(prodRustCode, openIdx, "(", ")");
      if (closeIdx === -1) continue;
      const inner = prodRustCode.slice(openIdx + 1, closeIdx);
      if (/\btest\b/.test(inner)) {
        pushFinding(
          lineOf(m.index),
          "prod-test-env-branch",
          "Production Rust logic branches on cfg!(...test...) instead of injecting a boundary trait.",
        );
      }
    }

    // Detect statement-level #[cfg(test)] / #[cfg(not(test))] inside production function bodies
    const rustFnRe =
      /(?:pub(?:\s*\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?(?:extern\s+(?:"[^"]*"\s+)?)?\bfn\s+\w+/g;
    while ((m = rustFnRe.exec(prodRustCode)) !== null) {
      if (hasPrecedingRustCfgTestAttr(prodRustCode, m.index)) continue;
      let p = m.index + m[0].length;
      const rlen = prodRustCode.length;
      // Skip optional generics `<...>`
      while (p < rlen && /\s/.test(prodRustCode[p])) p += 1;
      if (prodRustCode[p] === "<") {
        const endGen = findBalancedClose(prodRustCode, p, "<", ">");
        if (endGen !== -1) p = endGen + 1;
      }
      while (p < rlen && /\s/.test(prodRustCode[p])) p += 1;
      if (prodRustCode[p] !== "(") continue;
      const endParams = findBalancedClose(prodRustCode, p, "(", ")");
      if (endParams === -1) continue;
      p = endParams + 1;

      // Scan return type and optional `where` clause until `{` or `;`
      let bodyStart = -1;
      while (p < rlen) {
        const c = prodRustCode[p];
        if (c === ";") break;
        if (c === "{") {
          bodyStart = p;
          break;
        }
        if (c === "(") {
          const end = findBalancedClose(prodRustCode, p, "(", ")");
          p = end === -1 ? p + 1 : end + 1;
          continue;
        }
        if (c === "[") {
          const end = findBalancedClose(prodRustCode, p, "[", "]");
          p = end === -1 ? p + 1 : end + 1;
          continue;
        }
        p += 1;
      }
      if (bodyStart === -1) continue;
      const bodyEnd = findBalancedClose(prodRustCode, bodyStart, "{", "}");
      if (bodyEnd === -1) continue;

      const bodySlice = prodRustCode.slice(bodyStart + 1, bodyEnd);
      const stmtCfgRe = /#\[\s*cfg\s*\(/g;
      let sm;
      while ((sm = stmtCfgRe.exec(bodySlice)) !== null) {
        const openIdx = sm.index + sm[0].length - 1;
        const closeIdx = findBalancedClose(bodySlice, openIdx, "(", ")");
        if (closeIdx === -1) continue;
        const inner = bodySlice.slice(openIdx + 1, closeIdx);
        if (/\btest\b/.test(inner)) {
          pushFinding(
            lineOf(bodyStart + 1 + sm.index),
            "prod-test-env-branch",
            "Production Rust function body contains statement-level #[cfg(test)]/#[cfg(not(test))] branch.",
          );
        }
      }
    }

    // Unconditional Rust pub test-only helper exports
    const rustExportRe =
      /\bpub(?:\s*\([^)]*\))?\s+(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+(__test\w*|reset_for_test\w*|set_for_test\w*|set_test_\w*|inject_for_test\w*|test_only_\w*)\b/g;
    while ((m = rustExportRe.exec(prodRustCode)) !== null) {
      if (hasPrecedingRustCfgTestAttr(prodRustCode, m.index)) continue;
      pushFinding(
        lineOf(m.index),
        "leaked-test-only-export",
        `Exported Rust test-only helper "${m[1]}" in production module.`,
      );
    }
  }
}

function walkTree(dirAbs, rootAbs, out) {
  const entries = readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walkTree(join(dirAbs, entry.name), rootAbs, out);
    } else if (entry.isFile()) {
      const abs = join(dirAbs, entry.name);
      const relPosix = toPosix(relative(rootAbs, abs));
      out.push({ abs, relPosix });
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

function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    process.stderr.write(`ERROR: ${parsed.error}\nRun with --help for usage.\n`);
    process.exit(2);
  }
  if (parsed.help) {
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }

  const rootAbs = resolve(parsed.root);
  try {
    if (!statSync(rootAbs).isDirectory()) {
      process.stderr.write(`ERROR: --root is not a directory: ${parsed.root}\n`);
      process.exit(2);
    }
  } catch {
    process.stderr.write(`ERROR: --root directory does not exist: ${parsed.root}\n`);
    process.exit(2);
  }

  let allowlist = [];
  if (parsed.allowlistPath) {
    const absAllow = resolveAgainstRootFirst(parsed.allowlistPath, rootAbs);
    const loaded = loadAllowlist(absAllow);
    if (loaded.error) {
      process.stderr.write(`ERROR: ${loaded.error}\n`);
      process.exit(2);
    }
    allowlist = loaded.entries;
  }

  const rawIncludeGlobs = [];
  const configuredExcludeEntries = [];
  for (const g of parsed.testGlobs) {
    if (g.startsWith("!")) {
      const negated = g.slice(1).trim();
      if (negated) configuredExcludeEntries.push({ pattern: negated, kind: "glob" });
    } else {
      rawIncludeGlobs.push(g);
    }
  }

  if (parsed.configPath) {
    const absCfg = resolveAgainstRootFirst(parsed.configPath, rootAbs);
    const extracted = extractGlobsFromConfig(absCfg);
    if (extracted.error) {
      process.stderr.write(`ERROR: ${extracted.error}\n`);
      process.exit(2);
    }
    if (extracted.globs.length === 0) {
      process.stderr.write(
        `ERROR: --config "${parsed.configPath}" yielded 0 test globs. Check config syntax or pass --test-globs explicitly.\n`,
      );
      process.exit(2);
    }
    for (const g of extracted.globs) {
      if (g.startsWith("!")) {
        const negated = g.slice(1).trim();
        if (negated) configuredExcludeEntries.push({ pattern: negated, kind: "glob" });
      } else {
        rawIncludeGlobs.push(g);
      }
    }
    configuredExcludeEntries.push(...extracted.excludes);
  }
  const configuredGlobs = rawIncludeGlobs;

  // Collect all files under root for orphan discovery and auto src discovery
  const allRootFiles = [];
  walkTree(rootAbs, rootAbs, allRootFiles);
  const testDetectOpts = {
    hasCargoToml: allRootFiles.some((f) => basename(f.relPosix) === "Cargo.toml"),
  };

  // Collect source files to scan (always exclude test files/dirs and deduplicate paths)
  let candidateSourceFiles = [];
  if (parsed.srcDirs.length > 0) {
    const rawCandidates = [];
    for (const relSrc of parsed.srcDirs) {
      const absSrc = resolve(rootAbs, relSrc);
      try {
        const st = statSync(absSrc);
        if (st.isDirectory()) {
          walkTree(absSrc, rootAbs, rawCandidates);
        } else if (st.isFile()) {
          rawCandidates.push({ abs: absSrc, relPosix: toPosix(relative(rootAbs, absSrc)) });
        }
      } catch {
        process.stderr.write(`ERROR: --src-dirs entry does not exist: ${relSrc}\n`);
        process.exit(2);
      }
    }
    const seenPaths = new Set();
    for (const f of rawCandidates) {
      if (seenPaths.has(f.relPosix)) continue;
      if (isTestFileName(f.relPosix, testDetectOpts) || isInsideTestDir(f.relPosix)) continue;
      seenPaths.add(f.relPosix);
      candidateSourceFiles.push(f);
    }
    candidateSourceFiles.sort((a, b) => a.relPosix.localeCompare(b.relPosix));
  } else {
    candidateSourceFiles = allRootFiles.filter(
      (f) => !isTestFileName(f.relPosix, testDetectOpts) && !isInsideTestDir(f.relPosix),
    );
  }

  const scannedSourceFiles = [];
  const unsupportedFiles = [];
  const rawFindings = [];

  for (const item of candidateSourceFiles) {
    const ext = extname(item.relPosix).toLowerCase();
    const lang = EXT_TO_LANG.get(ext);
    if (!lang) {
      if (!NON_CODE_ASSET_EXTENSIONS.has(ext) && !basename(item.relPosix).startsWith(".")) {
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
      process.stderr.write(`ERROR: Failed to read ${item.relPosix}: ${err.message}\n`);
      process.exit(2);
    }
    scannedSourceFiles.push(item.relPosix);
    scanProdFile(item.relPosix, lang, text, rawFindings, ext);
  }

  // Orphan test discovery (when --test-globs or --config supplies globs)
  const discoveredTestFiles = allRootFiles
    .filter((f) => isTestFileName(f.relPosix, testDetectOpts))
    .map((f) => f.relPosix)
    .sort();

  let orphanCheckSkipped = false;
  const orphanTestFiles = [];
  if (configuredGlobs.length > 0) {
    const includeMatchers = [];
    for (const g of configuredGlobs) {
      const compiled = globToRegExp(g);
      if (compiled.error) {
        process.stderr.write(`ERROR: ${compiled.error}\n`);
        process.exit(2);
      }
      includeMatchers.push(compiled.regex);
    }
    const excludeMatchers = [];
    for (const entry of configuredExcludeEntries) {
      const compiled = compileExcludePattern(entry);
      if (compiled.error) {
        process.stderr.write(`ERROR: ${compiled.error}\n`);
        process.exit(2);
      }
      excludeMatchers.push(compiled.matcher);
    }

    for (const tf of discoveredTestFiles) {
      const included = includeMatchers.some((re) => re.test(tf));
      const excluded = excludeMatchers.some((fn) => fn(tf));
      if (!included || excluded) {
        orphanTestFiles.push(tf);
        const message =
          included && excluded
            ? `Test file "${tf}" matches include globs but is excluded by configured exclude/ignore patterns (${configuredExcludeEntries.map((e) => e.pattern).join(", ")}).`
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

  const staleAllowlistEntries = allowlist
    .filter((e) => e.matchedCount === 0)
    .map(({ file, rule, line, maxCount, reason }) => ({ file, rule, line, maxCount, reason }));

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
    },
  };

  if (parsed.format === "json") {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(formatTextReport(result));
  }

  process.exit(blockingCount > 0 ? 1 : 0);
}

main();
