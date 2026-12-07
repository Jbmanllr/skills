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
import { basename, extname, join, relative, resolve, sep } from "node:path";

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
]);

const ADVISORY_RULES = new Set(["leaked-cfg-test-pub-helper"]);

const HELP_TEXT = `Usage: node seam-scan.mjs --root <dir> [options]

Scan production source files for leaked test-only seams and discover orphan test files
on disk that are not matched by configured runner globs.

Options:
  --root <dir>         Repository or project root directory (default: current directory).
  --src-dirs <csv>     Comma-separated production source directories relative to --root.
  --test-globs <csv>   Comma-separated glob patterns for configured test files.
  --config <path>      Optional JSON/JS/TOML runner config file to read test globs from.
  --allowlist <path>   Optional JSON or line-based allowlist for approved temporary seams.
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

Exit codes:
  0  Clean (0 blocking unallowlisted seams and 0 orphan test files; advisory heuristics may still be reported)
  1  One or more blocking leaked seams or orphan test files detected
  2  CLI usage error or invalid/unreadable path
`;

function toPosix(p) {
  return sep === "\\" ? p.replaceAll("\\", "/") : p;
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
    if (val === undefined || val.startsWith("-")) {
      return { err: `Option ${flag} requires a value.` };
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
      root = arg.slice("--root=".length);
      continue;
    }
    if (arg === "--src-dirs") {
      const r = takeValue(i, "--src-dirs");
      if (r.err) return { error: r.err };
      srcDirs.push(...r.val.split(",").map((s) => s.trim()).filter(Boolean));
      i += 1;
      continue;
    }
    if (arg.startsWith("--src-dirs=")) {
      srcDirs.push(...arg.slice("--src-dirs=".length).split(",").map((s) => s.trim()).filter(Boolean));
      continue;
    }
    if (arg === "--test-globs") {
      const r = takeValue(i, "--test-globs");
      if (r.err) return { error: r.err };
      testGlobs.push(...r.val.split(",").map((s) => s.trim()).filter(Boolean));
      i += 1;
      continue;
    }
    if (arg.startsWith("--test-globs=")) {
      testGlobs.push(...arg.slice("--test-globs=".length).split(",").map((s) => s.trim()).filter(Boolean));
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
      configPath = arg.slice("--config=".length);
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
      allowlistPath = arg.slice("--allowlist=".length);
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
      const val = arg.slice("--format=".length);
      if (val !== "json" && val !== "text") {
        return { error: `Invalid --format value "${val}". Expected "json" or "text".` };
      }
      format = val;
      continue;
    }
    return { error: `Unknown argument: ${arg}` };
  }

  return { help, root, srcDirs, testGlobs, configPath, allowlistPath, format, error: null };
}

function isTestFileName(relPosix) {
  const base = basename(relPosix);
  if (/\.(?:test|spec)\.[a-z0-9]+$/i.test(base)) return true;
  if (/_test\.[a-z0-9]+$/i.test(base)) return true;
  if (/^test_.*\.py$/i.test(base)) return true;
  return false;
}

function isInsideTestDir(relPosix) {
  const parts = relPosix.split("/");
  return parts.slice(0, -1).some((seg) => TEST_DIR_NAMES.has(seg.toLowerCase()));
}

function globToRegExp(rawGlob) {
  const glob = toPosix(rawGlob.trim()).replace(/^\.\//, "");
  let re = "^";
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i];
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
      const close = glob.indexOf("}", i + 1);
      if (close !== -1) {
        const alts = glob
          .slice(i + 1, close)
          .split(",")
          .map((s) => s.replace(/[.+^$|()\\[\]]/g, "\\$&"));
        re += `(?:${alts.join("|")})`;
        i = close + 1;
      } else {
        re += "\\{";
        i += 1;
      }
    } else if (ch === "[") {
      const close = glob.indexOf("]", i + 1);
      if (close !== -1) {
        re += glob.slice(i, close + 1);
        i = close + 1;
      } else {
        re += "\\[";
        i += 1;
      }
    } else if (".+^$|()\\".includes(ch)) {
      re += `\\${ch}`;
      i += 1;
    } else {
      re += ch;
      i += 1;
    }
  }
  re += "$";
  return new RegExp(re);
}

function extractGlobsFromConfig(absConfigPath) {
  let raw;
  try {
    raw = readFileSync(absConfigPath, "utf8");
  } catch (err) {
    return { error: `Failed to read --config "${absConfigPath}": ${err.message}`, globs: [] };
  }

  const ext = extname(absConfigPath).toLowerCase();
  const globs = [];

  if (ext === ".json") {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { error: `Invalid JSON in --config "${absConfigPath}": ${err.message}`, globs: [] };
    }
    const pushValue = (val) => {
      if (typeof val === "string" && val.trim()) globs.push(val.trim());
      else if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === "string" && item.trim()) globs.push(item.trim());
        }
      }
    };
    if (parsed && typeof parsed === "object") {
      pushValue(parsed.includeGlob);
      pushValue(parsed.includeGlobs);
      pushValue(parsed.testMatch);
      pushValue(parsed.testGlobs);
      pushValue(parsed.include);
      pushValue(parsed.specs);
      if (parsed.test && typeof parsed.test === "object") {
        pushValue(parsed.test.include);
        pushValue(parsed.test.includeGlob);
      }
      if (parsed.jest && typeof parsed.jest === "object") {
        pushValue(parsed.jest.testMatch);
      }
    }
    return { error: null, globs };
  }

  // Fallback extraction for JS/TS/TOML runner configs (`include: [...]`, `testMatch: [...]`, `python_files = [...]`)
  const arrayFieldRe =
    /\b(?:include|includeGlob|includeGlobs|testMatch|python_files)\s*[:=]\s*\[([^\]]+)\]/g;
  let m;
  while ((m = arrayFieldRe.exec(raw)) !== null) {
    for (const s of m[1].matchAll(/['"]([^'"]+)['"]/g)) {
      if (s[1]) globs.push(s[1].trim());
    }
  }
  const singleFieldRe = /\b(?:includeGlob|python_files)\s*[:=]\s*['"]([^'"]+)['"]/g;
  while ((m = singleFieldRe.exec(raw)) !== null) {
    if (m[1]) globs.push(m[1].trim());
  }
  return { error: null, globs };
}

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
    const items = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.entries)
        ? parsed.entries
        : Array.isArray(parsed?.allowlist)
          ? parsed.allowlist
          : null;
    if (!items) {
      return {
        error: `Allowlist JSON must be an array or an object with an "entries" array.`,
        entries: [],
      };
    }
    const entries = items
      .map((item) => {
        if (typeof item === "string") {
          return { file: toPosix(item.trim()).replace(/^\.\//, ""), rule: null, line: null, reason: "" };
        }
        if (item && typeof item === "object" && typeof item.file === "string") {
          return {
            file: toPosix(item.file.trim()).replace(/^\.\//, ""),
            rule: typeof item.rule === "string" ? item.rule : null,
            line: typeof item.line === "number" ? item.line : null,
            reason: typeof item.reason === "string" ? item.reason : "",
          };
        }
        return null;
      })
      .filter(Boolean);
    return { error: null, entries };
  }

  // Plain-text allowlist: `path/to/file`, `path/to/file:rule-id`, or `path/to/file:42`
  const entries = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const colonIdx = line.lastIndexOf(":");
    if (colonIdx > 0) {
      const left = toPosix(line.slice(0, colonIdx).trim()).replace(/^\.\//, "");
      const right = line.slice(colonIdx + 1).trim();
      if (/^\d+$/.test(right)) {
        entries.push({ file: left, rule: null, line: Number(right), reason: "" });
      } else {
        entries.push({ file: left, rule: right, line: null, reason: "" });
      }
    } else {
      entries.push({ file: toPosix(line).replace(/^\.\//, ""), rule: null, line: null, reason: "" });
    }
  }
  return { error: null, entries };
}

function matchesAllowlist(finding, allowlist) {
  for (const entry of allowlist) {
    if (entry.file !== finding.file) continue;
    if (entry.rule !== null && entry.rule !== finding.rule) continue;
    if (entry.line !== null && entry.line !== finding.line) continue;
    return entry;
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

/**
 * Strips comments completely (`noComments`) while recording a `codeOnlyMask` where
 * string contents are blanked so we can verify whether a match's identifier token
 * lives in actual code (not inside a comment or string literal!).
 */
function lexForSeamScan(rawSource, lang) {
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

  if (lang === "js" || lang === "go") {
    let i = 0;
    const templateBraceStack = [];
    const scanJsTemplateChunk = () => {
      while (i < len && source[i] !== "`") {
        if (source[i] === "\\" && i + 1 < len) {
          blankString(i);
          blankString(i + 1);
          i += 2;
          continue;
        }
        if (source[i] === "$" && source[i + 1] === "{") {
          templateBraceStack.push(0);
          i += 2;
          return;
        }
        blankString(i);
        i += 1;
      }
      if (i < len && source[i] === "`") i += 1;
    };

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
        if (lang === "js") {
          scanJsTemplateChunk();
        } else {
          while (i < len && source[i] !== "`") {
            blankString(i);
            i += 1;
          }
          if (i < len) i += 1;
        }
        continue;
      }
      if (lang === "js" && ch === "{" && templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1] += 1;
        i += 1;
        continue;
      }
      if (lang === "js" && ch === "}" && templateBraceStack.length > 0) {
        const depth = templateBraceStack[templateBraceStack.length - 1];
        if (depth === 0) {
          templateBraceStack.pop();
          i += 1;
          scanJsTemplateChunk();
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1] = depth - 1;
        i += 1;
        continue;
      }
      i += 1;
    }
  } else if (lang === "py") {
    let i = 0;
    while (i < len) {
      const ch = source[i];
      if (ch === "#") {
        while (i < len && source[i] !== "\n") {
          blankComment(i);
          i += 1;
        }
        continue;
      }
      if ((ch === "'" || ch === '"') && source[i + 1] === ch && source[i + 2] === ch) {
        const q = ch;
        i += 3;
        while (i < len && !(source[i] === q && source[i + 1] === q && source[i + 2] === q)) {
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
        if (source[i + 1] === "\\") {
          let j = i + 2;
          while (j < len && source[j] !== "'" && source[j] !== "\n" && j - i <= 12) j += 1;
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

function scanProdFile(relPosix, lang, rawSource, findings) {
  const { noComments, codeOnly, lineOf } = lexForSeamScan(rawSource, lang);
  const seenKey = new Set();

  const pushFinding = (line, rule, message, severity = ADVISORY_RULES.has(rule) ? "advisory" : "error") => {
    const key = `${line}:${rule}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    findings.push({ file: relPosix, line, rule, severity, message });
  };

  if (lang === "js") {
    const envPatterns = [
      {
        re: /\b(?:process\.env\.|import\.meta\.env\.)NODE_ENV\s*(?:===?|!==?)\s*['"]test['"]/g,
        msg: "Production branch checks NODE_ENV === 'test' instead of injecting a clean boundary seam.",
      },
      {
        re: /['"]test['"]\s*(?:===?|!==?)\s*(?:process\.env\.|import\.meta\.env\.)NODE_ENV\b/g,
        msg: "Production branch checks NODE_ENV === 'test' instead of injecting a clean boundary seam.",
      },
      {
        re: /\bDeno\.env\.get\s*\(\s*['"]NODE_ENV['"]\s*\)\s*(?:===?|!==?)\s*['"]test['"]/g,
        msg: "Production branch checks NODE_ENV === 'test' instead of injecting a clean boundary seam.",
      },
      {
        re: /\bprocess\.env\.(?:VITEST|JEST_WORKER_ID|NODE_TEST_CONTEXT|PLAYWRIGHT_TEST|CYPRESS)\b/g,
        msg: "Production code branches on test runner environment variable.",
      },
      {
        re: /\bimport\.meta\.vitest\b/g,
        msg: "Production code references import.meta.vitest directly.",
      },
      {
        re: /\b(?:globalThis|global|window)\.__TEST__\b|\btypeof\s+__TEST__\b|\bif\s*\([^)]*\b__TEST__\b/g,
        msg: "Production code branches on __TEST__ global flag.",
      },
      {
        re: /\b(?:isTestEnv|isTestMode|inTestEnv)\s*\(|\bif\s*\([^)]*\b(?:isTestEnv|isTestMode|inTestEnv|IS_TEST_ENV)\b/g,
        msg: "Production code branches on test-environment predicate (isTestEnv/isTestMode).",
      },
    ];

    for (const { re, msg } of envPatterns) {
      let m;
      while ((m = re.exec(noComments)) !== null) {
        // Verify that the non-quote lead or identifier lives in real code, not inside a string literal
        const probeOffset = m[0][0] === "'" || m[0][0] === '"' ? m.index + m[0].length - 1 : m.index;
        if (!isTokenInCode(codeOnly, probeOffset)) continue;
        pushFinding(lineOf(m.index), "prod-test-env-branch", msg);
      }
    }

    const helperRe =
      /\bexport\s+(?:async\s+)?(?:function|const|let)\s+(?:__test\w*|resetForTest\w*|setTest\w*|injectForTest\w*|testOnly\w*)\b/g;
    let hm;
    while ((hm = helperRe.exec(codeOnly)) !== null) {
      pushFinding(
        lineOf(hm.index),
        "leaked-test-only-export",
        "Exported test-only helper symbol in production module.",
      );
    }
  } else if (lang === "py") {
    const pyPatterns = [
      {
        re: /\b(?:os\.environ\.get|os\.getenv)\s*\(\s*['"](?:PYTEST_CURRENT_TEST|NODE_ENV|APP_ENV|TESTING)['"]/g,
        msg: "Production Python code reads test-environment variable.",
      },
      {
        re: /['"]pytest['"]\s+in\s+sys\.modules\b/g,
        msg: "Production Python code checks whether pytest is loaded in sys.modules.",
      },
      {
        re: /\bif\s+[^\n]*\b(?:is_test_env|IS_TEST_ENV|__TEST__)\b/g,
        msg: "Production Python code branches on test-environment flag.",
      },
    ];
    for (const { re, msg } of pyPatterns) {
      let m;
      while ((m = re.exec(noComments)) !== null) {
        const probeOffset = m[0][0] === "'" || m[0][0] === '"' ? m.index + m[0].length - 1 : m.index;
        if (!isTokenInCode(codeOnly, probeOffset)) continue;
        pushFinding(lineOf(m.index), "prod-test-env-branch", msg);
      }
    }
  } else if (lang === "go") {
    const goPatterns = [
      {
        re: /\btesting\.Testing\s*\(\s*\)/g,
        msg: "Production Go code calls testing.Testing() directly.",
      },
      {
        re: /\bflag\.Lookup\s*\(\s*"test\.v"\s*\)/g,
        msg: 'Production Go code probes flag.Lookup("test.v") to alter behavior under test.',
      },
      {
        re: /\bif\s+[^\n]*\b(?:isTestEnv|IsTestEnv)\b/g,
        msg: "Production Go code branches on test-environment flag.",
      },
    ];
    for (const { re, msg } of goPatterns) {
      let m;
      while ((m = re.exec(noComments)) !== null) {
        if (!isTokenInCode(codeOnly, m.index)) continue;
        pushFinding(lineOf(m.index), "prod-test-env-branch", msg);
      }
    }
  } else if (lang === "rs") {
    // Detect #[cfg(test)] pub fn|struct|mod|const|type as an advisory heuristic
    // (requires ownership check to distinguish idiomatic Rust unit-test helpers/modules from leaked prod seams)
    const cfgPubRe =
      /#\[\s*cfg\s*\(\s*(?:test|any\s*\([^)]*\btest\b[^)]*\))\s*\)\s*\]\s*(?:#\[[^\]]*\]\s*)*pub(?:\s*\([^)]*\))?\s+(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|mod|const|static|type)\s+(\w+)/g;
    let m;
    while ((m = cfgPubRe.exec(codeOnly)) !== null) {
      pushFinding(
        lineOf(m.index),
        "leaked-cfg-test-pub-helper",
        `Advisory heuristic: public item "${m[1]}" exposed under #[cfg(test)]; verify ownership to distinguish idiomatic Rust unit-test modules/helpers from leaked production seams.`,
        "advisory",
      );
    }

    const cfgMacroRe = /\bcfg!\s*\(\s*test\s*\)/g;
    while ((m = cfgMacroRe.exec(codeOnly)) !== null) {
      pushFinding(
        lineOf(m.index),
        "prod-test-env-branch",
        "Production Rust logic branches on cfg!(test) instead of injecting a boundary trait.",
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
  if (result.allowlistedFindings.length > 0) {
    lines.push(`INFO: ${result.allowlistedFindings.length} allowlisted seam(s) recorded.`);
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
    const absAllow = resolve(parsed.allowlistPath);
    const loaded = loadAllowlist(absAllow);
    if (loaded.error) {
      process.stderr.write(`ERROR: ${loaded.error}\n`);
      process.exit(2);
    }
    allowlist = loaded.entries;
  }

  const configuredGlobs = [...parsed.testGlobs];
  if (parsed.configPath) {
    const absCfg = existsSync(resolve(parsed.configPath))
      ? resolve(parsed.configPath)
      : resolve(rootAbs, parsed.configPath);
    const extracted = extractGlobsFromConfig(absCfg);
    if (extracted.error) {
      process.stderr.write(`ERROR: ${extracted.error}\n`);
      process.exit(2);
    }
    configuredGlobs.push(...extracted.globs);
  }

  // Collect all files under root for orphan discovery and auto src discovery
  const allRootFiles = [];
  walkTree(rootAbs, rootAbs, allRootFiles);

  // Collect source files to scan
  let candidateSourceFiles = [];
  if (parsed.srcDirs.length > 0) {
    for (const relSrc of parsed.srcDirs) {
      const absSrc = resolve(rootAbs, relSrc);
      try {
        const st = statSync(absSrc);
        if (st.isDirectory()) {
          walkTree(absSrc, rootAbs, candidateSourceFiles);
        } else if (st.isFile()) {
          candidateSourceFiles.push({ abs: absSrc, relPosix: toPosix(relative(rootAbs, absSrc)) });
        }
      } catch {
        process.stderr.write(`ERROR: --src-dirs entry does not exist: ${relSrc}\n`);
        process.exit(2);
      }
    }
    candidateSourceFiles = candidateSourceFiles.filter((f) => !isTestFileName(f.relPosix));
  } else {
    candidateSourceFiles = allRootFiles.filter(
      (f) => !isTestFileName(f.relPosix) && !isInsideTestDir(f.relPosix),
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
    scanProdFile(item.relPosix, lang, text, rawFindings);
  }

  // Orphan test discovery (when --test-globs or --config supplies globs)
  const discoveredTestFiles = allRootFiles
    .filter((f) => isTestFileName(f.relPosix))
    .map((f) => f.relPosix)
    .sort();

  let orphanCheckSkipped = false;
  const orphanTestFiles = [];
  if (configuredGlobs.length > 0) {
    const matchers = configuredGlobs.map(globToRegExp);
    for (const tf of discoveredTestFiles) {
      if (!matchers.some((re) => re.test(tf))) {
        orphanTestFiles.push(tf);
        rawFindings.push({
          file: tf,
          line: 1,
          rule: "orphan-test-file",
          severity: "error",
          message: `Test file "${tf}" on disk does not match any configured test glob (${configuredGlobs.join(", ")}).`,
        });
      }
    }
  } else {
    orphanCheckSkipped = true;
  }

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

  findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));

  const blockingCount = findings.filter((f) => f.severity !== "advisory").length;
  const advisoryCount = findings.length - blockingCount;

  if (unsupportedFiles.length > 0) {
    process.stderr.write(
      `WARN: ${unsupportedFiles.length} unsupported source file(s) skipped (not silently passed): ${unsupportedFiles.map((u) => u.file).join(", ")}\n`,
    );
  }

  const result = {
    ok: blockingCount === 0,
    root: rootAbs,
    supportedExtensions: SUPPORTED_EXTENSIONS,
    configuredTestGlobs: configuredGlobs,
    orphanCheckSkipped,
    scannedSourceFiles,
    discoveredTestFiles,
    orphanTestFiles,
    unsupportedFiles,
    findings,
    allowlistedFindings,
    summary: {
      scannedSourceCount: scannedSourceFiles.length,
      discoveredTestCount: discoveredTestFiles.length,
      orphanCount: orphanTestFiles.length,
      unsupportedCount: unsupportedFiles.length,
      findingCount: findings.length,
      blockingCount,
      advisoryCount,
      allowlistedCount: allowlistedFindings.length,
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
