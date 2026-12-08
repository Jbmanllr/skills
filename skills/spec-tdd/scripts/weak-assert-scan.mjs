#!/usr/bin/env node
/**
 * weak-assert-scan.mjs — Deterministic comment- and string-aware scanner for
 * weak test assertions (TOGA zero-assertion tests, weak negative HTTP status
 * checks, broad wildcard matchers, empty catch blocks, tautological assertions,
 * and unmeasured PBT preconditions).
 *
 * Zero dependencies. Node.js >= 22. Non-interactive. No network access.
 */

import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";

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
  "__pycache__",
  ".next",
]);

const ADVISORY_RULES = new Set(["unmeasured-pbt-precondition"]);

const HELP_TEXT = `Usage: node <skill-dir>/scripts/weak-assert-scan.mjs --files <paths...> [--format json|text] [--help]

Scan test files for weak assertion anti-patterns using comment- and string-aware lexing.

Options:
  --files <paths...>   One or more test file (or directory) paths; accepts multiple args,
                       comma-separated lists, or repeated --files flags.
  --format json|text   Output format on stdout (default: json). Warnings go to stderr.
  -h, --help           Show this help message and exit 0.

Supported extensions:
  ${SUPPORTED_EXTENSIONS.join(", ")}
  Unrecognized extensions are reported explicitly in unsupportedFiles (never silently passed).

Checks:
  zero-assertion-test          [error]    Test block executes without any explicit assertion (TOGA prefix trap)
  weak-negative-http-status    [error]    Weak negative status check on status-bearing expression (e.g. expect(res.status).not.toBe(200))
  broad-wildcard-matcher       [error]    Overly broad wildcard matcher (expect.anything(), toBeDefined(), mock.ANY, mock.Anything, matches!(..., _), /.*/)
  empty-catch-in-test          [error]    Empty catch/except/error block swallowing errors inside a test
  tautological-assertion       [error]    Identical-side assertion (JS/TS, Python, Go, Rust) or clean single-binding same-call alias (JS/TS)
  unmeasured-pbt-precondition  [advisory] Lexical heuristic for PBT assume()/fc.pre()/prop_assume!() without discard
                                          measurement or cap; verify runtime discard rate (non-blocking)

Exit codes:
  0  Clean (0 blocking findings; advisory findings may still be reported)
  1  One or more blocking weak-assertion findings detected
  2  CLI usage error or unreadable input path
`;

function parseArgs(argv) {
  const files = [];
  let format = "json";
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }
    if (arg === "--format") {
      const next = argv[i + 1];
      if (!next || (next !== "json" && next !== "text")) {
        return { error: `Invalid --format value "${next ?? ""}". Expected "json" or "text".` };
      }
      format = next;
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
    if (arg === "--files") {
      let consumed = 0;
      while (i + 1 < argv.length && !argv[i + 1].startsWith("-")) {
        i += 1;
        for (const piece of argv[i].split(",")) {
          const trimmed = piece.trim();
          if (trimmed) {
            files.push(trimmed);
            consumed += 1;
          }
        }
      }
      if (consumed === 0) {
        return { error: "Option --files requires at least one file path." };
      }
      continue;
    }
    if (arg.startsWith("--files=")) {
      const raw = arg.slice("--files=".length);
      let consumed = 0;
      for (const piece of raw.split(",")) {
        const trimmed = piece.trim();
        if (trimmed) {
          files.push(trimmed);
          consumed += 1;
        }
      }
      if (consumed === 0) {
        return { error: "Option --files requires at least one file path." };
      }
      continue;
    }
    if (arg === "--") {
      for (let j = i + 1; j < argv.length; j += 1) {
        if (argv[j]) files.push(argv[j]);
      }
      break;
    }
    if (arg.startsWith("-")) {
      return { error: `Unknown option: ${arg}` };
    }
    files.push(arg);
  }

  return { help, format, files, error: null };
}

function collectInputFiles(rawPaths) {
  const expanded = [];
  const seenFiles = new Set();
  const visitedDirs = new Set();

  const addFile = (display, abs) => {
    let real;
    try {
      real = realpathSync(abs);
    } catch (err) {
      return `Input path does not exist or is unreadable: ${display} (${err.code || err.message})`;
    }
    if (seenFiles.has(real)) return null;
    seenFiles.add(real);
    expanded.push({ display, abs });
    return null;
  };

  for (const raw of rawPaths) {
    const abs = resolve(raw);
    let st;
    try {
      st = statSync(abs);
    } catch {
      return { error: `Input path does not exist or is unreadable: ${raw}`, files: [] };
    }
    if (st.isFile()) {
      const addErr = addFile(raw, abs);
      if (addErr) return { error: addErr, files: [] };
    } else if (st.isDirectory()) {
      let rootReal;
      try {
        rootReal = realpathSync(abs);
      } catch (err) {
        return { error: `Input path does not exist or is unreadable: ${raw} (${err.code || err.message})`, files: [] };
      }
      if (visitedDirs.has(rootReal)) continue;
      visitedDirs.add(rootReal);
      const stack = [{ dirAbs: abs, dirDisplay: raw }];
      while (stack.length > 0) {
        const curr = stack.pop();
        let entries;
        try {
          entries = readdirSync(curr.dirAbs, { withFileTypes: true }).sort((a, b) =>
            a.name.localeCompare(b.name),
          );
        } catch (err) {
          return {
            error: `Failed to read directory ${curr.dirDisplay}: ${err.message}`,
            files: [],
          };
        }
        const pendingDirs = [];
        for (const entry of entries) {
          const entryAbs = join(curr.dirAbs, entry.name);
          const entryDisplay = join(curr.dirDisplay, entry.name);
          if (entry.isSymbolicLink()) {
            let targetStat;
            let targetReal;
            try {
              targetStat = statSync(entryAbs);
              targetReal = realpathSync(entryAbs);
            } catch (err) {
              return {
                error: `Broken or unreadable symlink ${entryDisplay}: ${err.code || err.message}`,
                files: [],
              };
            }
            if (targetStat.isDirectory()) {
              if (IGNORED_DIRS.has(entry.name)) continue;
              if (visitedDirs.has(targetReal)) continue;
              visitedDirs.add(targetReal);
              pendingDirs.push({ dirAbs: entryAbs, dirDisplay: entryDisplay });
            } else if (targetStat.isFile()) {
              if (!seenFiles.has(targetReal)) {
                seenFiles.add(targetReal);
                expanded.push({ display: entryDisplay, abs: entryAbs });
              }
            }
          } else if (entry.isDirectory()) {
            if (IGNORED_DIRS.has(entry.name)) continue;
            let dirReal;
            try {
              dirReal = realpathSync(entryAbs);
            } catch (err) {
              return {
                error: `Failed to resolve directory ${entryDisplay}: ${err.message}`,
                files: [],
              };
            }
            if (visitedDirs.has(dirReal)) continue;
            visitedDirs.add(dirReal);
            pendingDirs.push({ dirAbs: entryAbs, dirDisplay: entryDisplay });
          } else if (entry.isFile()) {
            const addErr = addFile(entryDisplay, entryAbs);
            if (addErr) return { error: addErr, files: [] };
          }
        }
        for (let idx = pendingDirs.length - 1; idx >= 0; idx -= 1) {
          stack.push(pendingDirs[idx]);
        }
      }
    } else {
      return { error: `Input path is neither a regular file nor directory: ${raw}`, files: [] };
    }
  }
  return { error: null, files: expanded };
}

function buildLineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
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

const JS_REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "typeof",
  "yield",
  "await",
  "in",
  "of",
  "void",
  "delete",
  "new",
  "else",
  "do",
  "default",
  "instanceof",
]);

const JS_CONTROL_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);

function canStartJsRegex(prevNonSpace, prevIdent) {
  if (!prevNonSpace) return true;
  if (prevNonSpace === "<") return false;
  if (prevNonSpace === "=>") return true;
  if (prevIdent && JS_REGEX_PRECEDING_KEYWORDS.has(prevIdent)) return true;
  if (prevNonSpace.length === 1 && "(,=:[!&|?{};+-*%^~/".includes(prevNonSpace)) return true;
  return false;
}

function canStartJsxTag(prevNonSpace, prevIdent) {
  if (!prevNonSpace) return true;
  if (prevNonSpace === "=>") return true;
  if (prevIdent && JS_REGEX_PRECEDING_KEYWORDS.has(prevIdent)) return true;
  if (prevNonSpace.length === 1 && "(,=:[!&|?{};".includes(prevNonSpace)) return true;
  return false;
}

function findMatchingAngle(text, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if ((ch === "-" || ch === "=") && text[i + 1] === ">") {
      i += 1;
      continue;
    }
    if (ch === "<") depth += 1;
    else if (ch === ">") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function isJsxOpeningTagStart(source, idx) {
  const len = source.length;
  if (source[idx] !== "<") return false;
  if (source[idx + 1] === ">") return true;
  if (!/[A-Za-z_$]/.test(source[idx + 1] ?? "")) return false;
  let j = idx + 1;
  while (j < len && /[\w$.:-]/.test(source[j])) j += 1;
  if (source[j] === "<") {
    const closeAngle = findMatchingAngle(source, j);
    if (closeAngle === -1) return false;
    j = closeAngle + 1;
  }
  if (source[j] === ">") return true;
  if (source[j] === "/" && source[j + 1] === ">") return true;
  if (!/\s/.test(source[j] ?? "")) return false;

  let k = j;
  while (k < len && /\s/.test(source[k])) k += 1;
  if (source.startsWith("extends", k) && /[\s{[(]/.test(source[k + 7] ?? "")) return false;
  if (source[k] === "=" || source[k] === ",") return false;

  let steps = 0;
  while (k < len && steps < 4096) {
    steps += 1;
    const ch = source[k];
    if (ch === ">") return true;
    if (ch === "/" && source[k + 1] === ">") return true;
    if (/\s/.test(ch)) {
      k += 1;
      continue;
    }
    if (ch === "/" && source[k + 1] === "/") {
      while (k < len && source[k] !== "\n") k += 1;
      continue;
    }
    if (ch === "/" && source[k + 1] === "*") {
      k += 2;
      while (k < len && !(source[k] === "*" && source[k + 1] === "/")) k += 1;
      if (k < len) k += 2;
      continue;
    }
    if (ch === "{") {
      let d = 1;
      const tplDepths = [];
      k += 1;
      while (k < len && d > 0) {
        const c = source[k];
        if (c === "'" || c === '"') {
          const q = c;
          k += 1;
          while (k < len && source[k] !== q && source[k] !== "\n") {
            if (source[k] === "\\") k += 2;
            else k += 1;
          }
          if (k < len && source[k] === q) k += 1;
          continue;
        }
        if (c === "`") {
          k += 1;
          while (k < len && source[k] !== "`") {
            if (source[k] === "\\") k += 2;
            else if (source[k] === "$" && source[k + 1] === "{") {
              tplDepths.push(d);
              d += 1;
              k += 2;
              break;
            } else k += 1;
          }
          if (k < len && source[k] === "`") k += 1;
          continue;
        }
        if (c === "/" && source[k + 1] === "/") {
          while (k < len && source[k] !== "\n") k += 1;
          continue;
        }
        if (c === "/" && source[k + 1] === "*") {
          k += 2;
          while (k < len && !(source[k] === "*" && source[k + 1] === "/")) k += 1;
          if (k < len) k += 2;
          continue;
        }
        if (c === "{") {
          d += 1;
          k += 1;
          continue;
        }
        if (c === "}") {
          d -= 1;
          k += 1;
          if (tplDepths.length > 0 && tplDepths[tplDepths.length - 1] === d) {
            tplDepths.pop();
            while (k < len && source[k] !== "`") {
              if (source[k] === "\\") k += 2;
              else if (source[k] === "$" && source[k + 1] === "{") {
                tplDepths.push(d);
                d += 1;
                k += 2;
                break;
              } else k += 1;
            }
            if (k < len && source[k] === "`") k += 1;
          }
          continue;
        }
        k += 1;
      }
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      while (k < len && /[\w$:-]/.test(source[k])) k += 1;
      while (k < len && /\s/.test(source[k])) k += 1;
      if (source[k] === "=") {
        k += 1;
        while (k < len && /\s/.test(source[k])) k += 1;
        if (source[k] === '"' || source[k] === "'") {
          const q = source[k];
          k += 1;
          while (k < len && source[k] !== q) {
            if (source[k] === "\\") k += 2;
            else k += 1;
          }
          if (k < len) k += 1;
          continue;
        }
        if (source[k] === "{") continue;
        return false;
      }
      continue;
    }
    return false;
  }
  return false;
}

function classifySource(rawSource, lang, options = {}) {
  const isJsx = Boolean(options.isJsx);
  const withoutBom = rawSource.startsWith("\uFEFF") ? rawSource.slice(1) : rawSource;
  const source = withoutBom.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const len = source.length;
  const codeChars = new Array(len);
  const noCommentChars = new Array(len);
  const pyMultilineNewlines = [];

  for (let i = 0; i < len; i += 1) {
    codeChars[i] = source[i];
    noCommentChars[i] = source[i];
  }

  const blankComment = (idx) => {
    if (source[idx] !== "\n") {
      codeChars[idx] = " ";
      noCommentChars[idx] = " ";
    }
  };
  const blankString = (idx) => {
    if (source[idx] !== "\n") {
      codeChars[idx] = " ";
    }
  };

  if (lang === "js") {
    let i = 0;
    let prevNonSpace = "";
    let prevIdent = "";
    const modeStack = [];
    const parenStack = [];

    const scanTemplateText = () => {
      while (i < len && source[i] !== "`") {
        if (source[i] === "\\" && i + 1 < len) {
          blankString(i);
          blankString(i + 1);
          i += 2;
          continue;
        }
        if (source[i] === "$" && source[i + 1] === "{") {
          modeStack.push({ kind: "tpl-expr", braceDepth: 0 });
          i += 2;
          prevNonSpace = "{";
          prevIdent = "";
          return;
        }
        blankString(i);
        i += 1;
      }
      if (i < len && source[i] === "`") {
        i += 1;
        prevNonSpace = "`";
        prevIdent = "";
      }
    };

    const enterJsxOpenTag = () => {
      if (source[i + 1] === ">") {
        i += 2;
        modeStack.push({ kind: "jsx-elem" });
        return;
      }
      i += 1; // skip '<'
      while (i < len && /[\w$.:-]/.test(source[i])) i += 1;
      if (source[i] === "<") {
        const closeAngle = findMatchingAngle(source, i);
        if (closeAngle !== -1) i = closeAngle + 1;
      }
      modeStack.push({ kind: "jsx-tag" });
    };

    while (i < len) {
      const ch = source[i];
      const next = source[i + 1];
      const topMode = modeStack.length > 0 ? modeStack[modeStack.length - 1] : null;

      if (topMode && topMode.kind === "jsx-tag") {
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
          const quote = ch;
          i += 1;
          while (i < len && source[i] !== quote) {
            if (source[i] === "\\" && i + 1 < len) {
              blankString(i);
              blankString(i + 1);
              i += 2;
              continue;
            }
            blankString(i);
            i += 1;
          }
          if (i < len && source[i] === quote) i += 1;
          continue;
        }
        if (ch === "{") {
          modeStack.push({ kind: "jsx-expr", braceDepth: 0 });
          prevNonSpace = "{";
          prevIdent = "";
          i += 1;
          continue;
        }
        if (ch === "/" && next === ">") {
          i += 2;
          modeStack.pop();
          prevNonSpace = ">";
          prevIdent = "";
          continue;
        }
        if (ch === ">") {
          i += 1;
          topMode.kind = "jsx-elem";
          continue;
        }
        i += 1;
        continue;
      }

      if (topMode && topMode.kind === "jsx-elem") {
        if (ch === "<" && next === "/") {
          const jsxClose = /^<\/(?:[A-Za-z_$][\w$.:-]*\s*)?>/.exec(source.slice(i, i + 128));
          if (jsxClose) {
            i += jsxClose[0].length;
            modeStack.pop();
            prevNonSpace = ">";
            prevIdent = "";
            continue;
          }
        }
        if (ch === "<" && isJsxOpeningTagStart(source, i)) {
          enterJsxOpenTag();
          continue;
        }
        if (ch === "{") {
          modeStack.push({ kind: "jsx-expr", braceDepth: 0 });
          prevNonSpace = "{";
          prevIdent = "";
          i += 1;
          continue;
        }
        blankString(i);
        i += 1;
        continue;
      }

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
      // Match JSX opening tags/fragments in .jsx/.tsx at expression-start positions
      if (isJsx && ch === "<" && canStartJsxTag(prevNonSpace, prevIdent) && isJsxOpeningTagStart(source, i)) {
        enterJsxOpenTag();
        continue;
      }
      // Match JSX closing tags (</Button>, </Foo.Bar>, </>) before regex scanning
      if (ch === "<" && next === "/") {
        const jsxClose = /^<\/(?:[A-Za-z_$][\w$.:-]*\s*)?>/.exec(source.slice(i, i + 128));
        if (jsxClose) {
          i += jsxClose[0].length;
          prevNonSpace = ">";
          prevIdent = "";
          continue;
        }
      }
      // Track arrow token `=>` so `() => /regex/` permits regex while bare `>` does not
      if (ch === "=" && next === ">") {
        i += 2;
        prevNonSpace = "=>";
        prevIdent = "";
        continue;
      }
      // Track two-character `++`/`--` tokens so postfix `n++ / 2` never starts a regex literal
      if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
        i += 2;
        prevNonSpace = ch + next;
        prevIdent = "";
        continue;
      }
      if (ch === "'" || ch === '"') {
        const quote = ch;
        i += 1;
        while (i < len && source[i] !== quote) {
          if (source[i] === "\\" && i + 1 < len) {
            blankString(i);
            blankString(i + 1);
            i += 2;
            continue;
          }
          if (source[i] === "\n") break;
          blankString(i);
          i += 1;
        }
        if (i < len && source[i] === quote) i += 1;
        prevNonSpace = quote;
        prevIdent = "";
        continue;
      }
      if (ch === "`") {
        i += 1;
        scanTemplateText();
        continue;
      }
      if (ch === "{" && topMode && (topMode.kind === "tpl-expr" || topMode.kind === "jsx-expr")) {
        topMode.braceDepth += 1;
        prevNonSpace = "{";
        prevIdent = "";
        i += 1;
        continue;
      }
      if (ch === "}" && topMode && (topMode.kind === "tpl-expr" || topMode.kind === "jsx-expr")) {
        if (topMode.braceDepth === 0) {
          const popped = modeStack.pop();
          i += 1;
          if (popped.kind === "tpl-expr") {
            scanTemplateText();
          } else {
            prevNonSpace = "}";
            prevIdent = "";
          }
          continue;
        }
        topMode.braceDepth -= 1;
        prevNonSpace = "}";
        prevIdent = "";
        i += 1;
        continue;
      }
      // Track full identifier tokens so JS keywords (`return`, `await`, etc.) permit regex literals
      if (/[A-Za-z_$]/.test(ch)) {
        let j = i + 1;
        while (j < len && /[\w$]/.test(source[j])) j += 1;
        const word = source.slice(i, j);
        prevIdent = prevNonSpace === "." ? "" : word;
        prevNonSpace = source[j - 1];
        i = j;
        continue;
      }
      // Avoid mislexing JSX self-closing `/>` immediately after `{expr}` as regex start
      if (ch === "/" && next === ">" && prevNonSpace === "}") {
        i += 2;
        prevNonSpace = ">";
        prevIdent = "";
        continue;
      }
      if (ch === "/" && next !== "/" && next !== "*" && canStartJsRegex(prevNonSpace, prevIdent)) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < len && source[j] !== "\n") {
          if (source[j] === "\\") {
            j += 2;
            continue;
          }
          if (source[j] === "[") inClass = true;
          else if (source[j] === "]") inClass = false;
          else if (source[j] === "/" && !inClass) {
            closed = true;
            break;
          }
          j += 1;
        }
        if (closed) {
          for (let k = i + 1; k < j; k += 1) blankString(k);
          i = j + 1;
          while (i < len && /[a-zA-Z]/.test(source[i])) i += 1;
          prevNonSpace = "regex";
          prevIdent = "";
          continue;
        }
      }

      if (ch === "(") {
        parenStack.push(JS_CONTROL_PAREN_KEYWORDS.has(prevIdent));
        prevNonSpace = "(";
        prevIdent = "";
        i += 1;
        continue;
      }
      if (ch === ")") {
        const isControlClose = parenStack.length > 0 && parenStack.pop() === true;
        prevNonSpace = isControlClose ? ";" : ")";
        prevIdent = "";
        i += 1;
        continue;
      }

      if (!/\s/.test(ch)) {
        prevNonSpace = ch;
        prevIdent = "";
      }
      i += 1;
    }
  } else if (lang === "py") {
    let i = 0;
    const fstringStack = [];

    const scanPythonFStringBody = (quote, triple) => {
      while (i < len) {
        if (triple) {
          if (source[i] === quote && source[i + 1] === quote && source[i + 2] === quote) {
            i += 3;
            return;
          }
        } else {
          if (source[i] === quote) {
            i += 1;
            return;
          }
          if (source[i] === "\n") return;
        }
        if (source[i] === "\\" && i + 1 < len) {
          if (source[i + 1] === "\n") pyMultilineNewlines.push(i + 1);
          blankString(i);
          blankString(i + 1);
          i += 2;
          continue;
        }
        if (source[i] === "{") {
          if (source[i + 1] === "{") {
            blankString(i);
            blankString(i + 1);
            i += 2;
            continue;
          }
          fstringStack.push({
            quote,
            triple,
            isFormatNested: false,
            parenDepth: 0,
            bracketDepth: 0,
            braceDepth: 0,
          });
          i += 1;
          return;
        }
        if (source[i] === "}" && source[i + 1] === "}") {
          blankString(i);
          blankString(i + 1);
          i += 2;
          continue;
        }
        if (source[i] === "\n") pyMultilineNewlines.push(i);
        blankString(i);
        i += 1;
      }
    };

    const scanPythonFormatSpec = (frame) => {
      while (i < len) {
        if (source[i] === "}") {
          i += 1;
          scanPythonFStringBody(frame.quote, frame.triple);
          return;
        }
        if (source[i] === "{") {
          fstringStack.push(frame);
          fstringStack.push({
            quote: frame.quote,
            triple: frame.triple,
            isFormatNested: true,
            parenDepth: 0,
            bracketDepth: 0,
            braceDepth: 0,
          });
          i += 1;
          return;
        }
        if (source[i] === "\\" && i + 1 < len) {
          if (source[i + 1] === "\n") pyMultilineNewlines.push(i + 1);
          blankString(i);
          blankString(i + 1);
          i += 2;
          continue;
        }
        if (source[i] === "\n") {
          if (!frame.triple) return;
          pyMultilineNewlines.push(i);
        }
        blankString(i);
        i += 1;
      }
    };

    while (i < len) {
      const ch = source[i];
      if (ch === "#") {
        while (i < len && source[i] !== "\n") {
          blankComment(i);
          i += 1;
        }
        continue;
      }
      if (ch === "\n") {
        if (fstringStack.length > 0) pyMultilineNewlines.push(i);
        i += 1;
        continue;
      }

      // Detect Python f-string prefix (`f`, `rf`, `fr`, case-insensitive) before quote
      if (
        (ch === "f" || ch === "F" || ch === "r" || ch === "R") &&
        (i === 0 || !/\w/.test(source[i - 1]))
      ) {
        let qIdx = -1;
        if (ch === "f" || ch === "F") {
          if (source[i + 1] === "'" || source[i + 1] === '"') {
            qIdx = i + 1;
          } else if (
            (source[i + 1] === "r" || source[i + 1] === "R") &&
            (source[i + 2] === "'" || source[i + 2] === '"')
          ) {
            qIdx = i + 2;
          }
        } else if (
          (source[i + 1] === "f" || source[i + 1] === "F") &&
          (source[i + 2] === "'" || source[i + 2] === '"')
        ) {
          qIdx = i + 2;
        }
        if (qIdx !== -1) {
          const q = source[qIdx];
          const triple = source[qIdx + 1] === q && source[qIdx + 2] === q;
          i = qIdx + (triple ? 3 : 1);
          scanPythonFStringBody(q, triple);
          continue;
        }
      }

      if (fstringStack.length > 0) {
        const top = fstringStack[fstringStack.length - 1];
        if (ch === "(") {
          top.parenDepth += 1;
          i += 1;
          continue;
        }
        if (ch === ")") {
          top.parenDepth = Math.max(0, top.parenDepth - 1);
          i += 1;
          continue;
        }
        if (ch === "[") {
          top.bracketDepth += 1;
          i += 1;
          continue;
        }
        if (ch === "]") {
          top.bracketDepth = Math.max(0, top.bracketDepth - 1);
          i += 1;
          continue;
        }
        if (ch === "{") {
          top.braceDepth += 1;
          i += 1;
          continue;
        }
        if (
          ch === ":" &&
          !top.isFormatNested &&
          top.parenDepth === 0 &&
          top.bracketDepth === 0 &&
          top.braceDepth === 0 &&
          source[i + 1] !== "="
        ) {
          const frame = fstringStack.pop();
          blankString(i);
          i += 1;
          scanPythonFormatSpec(frame);
          continue;
        }
        if (ch === "}") {
          if (top.braceDepth > 0) {
            top.braceDepth -= 1;
            i += 1;
            continue;
          }
          const frame = fstringStack.pop();
          i += 1;
          if (frame.isFormatNested) {
            const parentFrame = fstringStack.pop();
            if (parentFrame) scanPythonFormatSpec(parentFrame);
          } else {
            scanPythonFStringBody(frame.quote, frame.triple);
          }
          continue;
        }
      }

      if (
        (ch === "'" || ch === '"') &&
        source[i + 1] === ch &&
        source[i + 2] === ch
      ) {
        const q = ch;
        i += 3;
        while (i < len && !(source[i] === q && source[i + 1] === q && source[i + 2] === q)) {
          if (source[i] === "\\" && i + 1 < len) {
            if (source[i + 1] === "\n") pyMultilineNewlines.push(i + 1);
            blankString(i);
            blankString(i + 1);
            i += 2;
            continue;
          }
          if (source[i] === "\n") pyMultilineNewlines.push(i);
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
      if (ch === "`") {
        i += 1;
        while (i < len && source[i] !== "`") {
          blankString(i);
          i += 1;
        }
        if (i < len) i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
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
      // Rust raw strings: r"...", r#"..."#, br#"..."#
      if (ch === "r" || (ch === "b" && next === "r")) {
        let j = ch === "b" ? i + 2 : i + 1;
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
      // Distinguish Rust char literal (including escapes like '\'' and '\u{...}') from lifetimes ('a / 'static)
      if (ch === "'") {
        if (source[i + 1] === "\\") {
          const escMatch = /^\\(?:['"\\nrt0]|x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\})'/.exec(
            source.slice(i + 1, i + 20),
          );
          if (escMatch) {
            const closeQuoteIdx = i + escMatch[0].length;
            for (let k = i + 1; k < closeQuoteIdx; k += 1) blankString(k);
            i = closeQuoteIdx + 1;
            continue;
          }
        } else if (i + 1 < len && source[i + 1] !== "\n" && source[i + 1] !== "'") {
          const cp = source.codePointAt(i + 1);
          const charLen = cp !== undefined && cp > 0xffff ? 2 : 1;
          if (i + 1 + charLen < len && source[i + 1 + charLen] === "'") {
            for (let k = i + 1; k < i + 1 + charLen; k += 1) blankString(k);
            i = i + 2 + charLen;
            continue;
          }
        }
      }
      i += 1;
    }
  }

  const lineOf = buildLineIndex(source);
  const pyMultilineLines = new Set();
  for (const nlOffset of pyMultilineNewlines) {
    pyMultilineLines.add(lineOf(nlOffset));
  }

  return {
    source,
    codeMask: codeChars.join(""),
    noComments: noCommentChars.join(""),
    lineOf,
    pyMultilineLines,
  };
}

function findMatchingDelim(codeMask, openIdx, openCh, closeCh) {
  let depth = 0;
  for (let i = openIdx; i < codeMask.length; i += 1) {
    const ch = codeMask[i];
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelArgs(codeMask, noComments, startIdx, endIdx) {
  const args = [];
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let segStart = startIdx;

  for (let i = startIdx; i < endIdx; i += 1) {
    const ch = codeMask[i];
    if (ch === "(") depthParen += 1;
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
    else if (ch === "{") depthBrace += 1;
    else if (ch === "}") depthBrace = Math.max(0, depthBrace - 1);
    else if (ch === "[") depthBracket += 1;
    else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === "," && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      args.push({
        start: segStart,
        end: i,
        masked: codeMask.slice(segStart, i).trim(),
        raw: noComments.slice(segStart, i).trim(),
      });
      segStart = i + 1;
    }
  }
  const tailMasked = codeMask.slice(segStart, endIdx).trim();
  const tailRaw = noComments.slice(segStart, endIdx).trim();
  if (tailMasked.length > 0 || args.length > 0) {
    args.push({ start: segStart, end: endIdx, masked: tailMasked, raw: tailRaw });
  }
  return args;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchRustCharLiteralLen(text, idx) {
  const len = text.length;
  if (text[idx] !== "'") return 0;
  if (text[idx + 1] === "\\") {
    const escMatch = /^\\(?:['"\\nrt0]|x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\})'/.exec(
      text.slice(idx + 1, idx + 20),
    );
    if (escMatch) return 1 + escMatch[0].length;
    return 0;
  }
  if (idx + 1 < len && text[idx + 1] !== "\n" && text[idx + 1] !== "'") {
    const cp = text.codePointAt(idx + 1);
    const charLen = cp !== undefined && cp > 0xffff ? 2 : 1;
    if (idx + 1 + charLen < len && text[idx + 1 + charLen] === "'") {
      return 2 + charLen;
    }
  }
  return 0;
}

function normalizeExpr(rawNoComments, lang = "js") {
  let out = "";
  let quote = null;
  let pendingSpace = false;
  let prevNonSpace = "";
  let prevIdent = "";
  const parenStack = [];

  for (let i = 0; i < rawNoComments.length; i += 1) {
    const ch = rawNoComments[i];
    const next = rawNoComments[i + 1];
    if (quote !== null) {
      out += ch;
      if (ch === "\\" && i + 1 < rawNoComments.length) {
        out += rawNoComments[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
        prevNonSpace = ch;
        prevIdent = "";
      }
      continue;
    }
    if (lang === "rs" && ch === "'") {
      const charLitLen = matchRustCharLiteralLen(rawNoComments, i);
      if (charLitLen > 0) {
        if (pendingSpace && out.length > 0 && /[A-Za-z0-9_$]/.test(out[out.length - 1])) {
          out += " ";
        }
        pendingSpace = false;
        out += rawNoComments.slice(i, i + charLitLen);
        i += charLitLen - 1;
        prevNonSpace = "'";
        prevIdent = "";
        continue;
      }
      const lifetimeM = /^'[A-Za-z_]\w*/.exec(rawNoComments.slice(i));
      if (lifetimeM) {
        pendingSpace = true;
        i += lifetimeM[0].length - 1;
        continue;
      }
    }
    if (ch === "'" || ch === '"' || (lang !== "rs" && ch === "`")) {
      if (pendingSpace && out.length > 0 && /[A-Za-z0-9_$]/.test(out[out.length - 1])) {
        out += " ";
      }
      pendingSpace = false;
      quote = ch;
      out += ch;
      continue;
    }
    if (lang === "js" && ch === "/" && next !== "/" && next !== "*" && canStartJsRegex(prevNonSpace, prevIdent)) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < rawNoComments.length && rawNoComments[j] !== "\n") {
        if (rawNoComments[j] === "\\") {
          j += 2;
          continue;
        }
        if (rawNoComments[j] === "[") inClass = true;
        else if (rawNoComments[j] === "]") inClass = false;
        else if (rawNoComments[j] === "/" && !inClass) {
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed) {
        if (pendingSpace && out.length > 0 && /[A-Za-z0-9_$]/.test(out[out.length - 1])) {
          out += " ";
        }
        pendingSpace = false;
        let end = j + 1;
        while (end < rawNoComments.length && /[a-zA-Z]/.test(rawNoComments[end])) end += 1;
        out += rawNoComments.slice(i, end);
        i = end - 1;
        prevNonSpace = "regex";
        prevIdent = "";
        continue;
      }
    }
    if (/\s/.test(ch)) {
      pendingSpace = true;
      continue;
    }
    if (lang === "js") {
      if (ch === "=" && next === ">") {
        pendingSpace = false;
        out += "=>";
        i += 1;
        prevNonSpace = "=>";
        prevIdent = "";
        continue;
      }
      if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
        pendingSpace = false;
        out += ch + next;
        i += 1;
        prevNonSpace = ch + next;
        prevIdent = "";
        continue;
      }
      if (/[A-Za-z_$]/.test(ch)) {
        if (pendingSpace && out.length > 0 && /[A-Za-z0-9_$]/.test(out[out.length - 1])) {
          out += " ";
        }
        pendingSpace = false;
        let j = i + 1;
        while (j < rawNoComments.length && /[\w$]/.test(rawNoComments[j])) j += 1;
        const word = rawNoComments.slice(i, j);
        out += word;
        prevIdent = prevNonSpace === "." ? "" : word;
        prevNonSpace = rawNoComments[j - 1];
        i = j - 1;
        continue;
      }
      if (ch === "(") {
        parenStack.push(JS_CONTROL_PAREN_KEYWORDS.has(prevIdent));
        pendingSpace = false;
        out += ch;
        prevNonSpace = "(";
        prevIdent = "";
        continue;
      }
      if (ch === ")") {
        const isControlClose = parenStack.length > 0 && parenStack.pop() === true;
        pendingSpace = false;
        out += ch;
        prevNonSpace = isControlClose ? ";" : ")";
        prevIdent = "";
        continue;
      }
    }
    if (
      pendingSpace &&
      out.length > 0 &&
      /[A-Za-z0-9_$]/.test(out[out.length - 1]) &&
      /[A-Za-z0-9_$]/.test(ch)
    ) {
      out += " ";
    }
    pendingSpace = false;
    out += ch;
    prevNonSpace = ch;
    prevIdent = "";
  }
  return out.trim();
}

const NODE_ASSERT_FNS = new Set([
  "ok",
  "equal",
  "notEqual",
  "strictEqual",
  "notStrictEqual",
  "deepEqual",
  "notDeepEqual",
  "deepStrictEqual",
  "notDeepStrictEqual",
  "throws",
  "doesNotThrow",
  "rejects",
  "doesNotReject",
  "match",
  "doesNotMatch",
  "fail",
  "ifError",
]);

const NODE_ASSERT_EQ_FNS = new Set(["equal", "strictEqual", "deepEqual", "deepStrictEqual"]);
const NODE_ASSERT_NEQ_FNS = new Set(["notEqual", "notStrictEqual"]);

function collectImportedNodeAssertNames(codeMask, noComments) {
  const assertFns = new Set();
  const assertEqFns = new Set();
  const assertNeqFns = new Set();
  const assertNs = new Set();

  const registerNamed = (origName, localName) => {
    if (!NODE_ASSERT_FNS.has(origName) || !localName) return;
    assertFns.add(localName);
    if (NODE_ASSERT_EQ_FNS.has(origName)) assertEqFns.add(localName);
    if (NODE_ASSERT_NEQ_FNS.has(origName)) assertNeqFns.add(localName);
  };

  // ESM named imports: import { strictEqual, ok as assertOk } from 'node:assert/strict'
  const esmNamedRe =
    /\bimport\s+(?:([A-Za-z_$][\w$]*)\s*,\s*)?\{([^}]+)\}\s*from\s*['"](?:node:)?assert(?:\/strict)?['"]/g;
  let m;
  while ((m = esmNamedRe.exec(noComments)) !== null) {
    if (codeMask[m.index] === " ") continue;
    if (m[1]) assertNs.add(m[1]);
    for (const part of m[2].split(",")) {
      const cleaned = part.trim();
      if (!cleaned || cleaned.startsWith("type ")) continue;
      const asMatch = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(cleaned);
      if (asMatch) registerNamed(asMatch[1], asMatch[2] ?? asMatch[1]);
    }
  }

  // ESM default / namespace imports: import a from 'node:assert/strict'
  const esmDefaultRe =
    /\bimport\s+(?:\*\s+as\s+)?([A-Za-z_$][\w$]*)\s*from\s*['"](?:node:)?assert(?:\/strict)?['"]/g;
  while ((m = esmDefaultRe.exec(noComments)) !== null) {
    if (codeMask[m.index] === " ") continue;
    if (m[1] && m[1] !== "type") assertNs.add(m[1]);
  }

  // CJS destructured require: const { strictEqual, ok: assertOk } = require('node:assert/strict')
  const cjsNamedRe =
    /\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*require\s*\(\s*['"](?:node:)?assert(?:\/strict)?['"]\s*\)/g;
  while ((m = cjsNamedRe.exec(noComments)) !== null) {
    if (codeMask[m.index] === " ") continue;
    for (const part of m[1].split(",")) {
      const cleaned = part.trim();
      if (!cleaned) continue;
      const kv = /^([A-Za-z_$][\w$]*)(?:\s*:\s*([A-Za-z_$][\w$]*))?$/.exec(cleaned);
      if (kv) registerNamed(kv[1], kv[2] ?? kv[1]);
    }
  }

  // CJS default require: const a = require('node:assert/strict')
  const cjsDefaultRe =
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*['"](?:node:)?assert(?:\/strict)?['"]\s*\)/g;
  while ((m = cjsDefaultRe.exec(noComments)) !== null) {
    if (codeMask[m.index] === " ") continue;
    if (m[1]) assertNs.add(m[1]);
  }

  return { assertFns, assertEqFns, assertNeqFns, assertNs };
}

const JS_NON_EXPECT_ASSERT_RE =
  /\b(?:assert(?:\.strict)?\s*\(|assert(?:\.strict)?\s*\.\s*[A-Za-z_$][\w$]*\s*\(|assertEquals|assertStrictEquals|assertThrows|assertRejects|assertMatch|assertObjectMatch|assertArrayIncludes|assertExists|assertNotEquals|assertAlmostEquals)\b|\bfail\s*\(|\.(?:should|throws|rejects)\b|\b(?:t\.(?:assert|is|not|deepEqual|notDeepEqual|throws|throwsAsync|truthy|falsy|pass|fail)|fc\.assert)\b/;

function hasJsAssertion(maskedBody, importedAsserts = null) {
  if (JS_NON_EXPECT_ASSERT_RE.test(maskedBody)) return true;

  if (importedAsserts) {
    for (const fnName of importedAsserts.assertFns) {
      if (new RegExp(`(?<![.\\w$])${escapeRegExp(fnName)}\\s*\\(`).test(maskedBody)) return true;
    }
    for (const nsName of importedAsserts.assertNs) {
      const esc = escapeRegExp(nsName);
      if (new RegExp(`(?<![.\\w$])${esc}(?:\\.strict)?\\s*(?:\\(|\\.\\s*[A-Za-z_$][\\w$]*\\s*\\()`).test(maskedBody)) {
        return true;
      }
    }
  }

  // Vitest/Jest expect.hasAssertions(), expect.unreachable(), expect.fail()
  if (/(?<!\.)\bexpect\.(?:hasAssertions|unreachable|fail)\s*\(/.test(maskedBody)) return true;

  // expect.assertions(n) satisfies assertion presence only when n is non-empty and not literal 0
  const expectAssertionsRe = /(?<!\.)\bexpect\.assertions\s*\(/g;
  let m;
  while ((m = expectAssertionsRe.exec(maskedBody)) !== null) {
    const openIdx = maskedBody.indexOf("(", m.index);
    const closeIdx = findMatchingDelim(maskedBody, openIdx, "(", ")");
    if (closeIdx === -1) continue;
    const arg = maskedBody.slice(openIdx + 1, closeIdx).trim();
    if (arg && !/^(?:0+(?:\.0+)?|0n)$/.test(arg)) return true;
  }

  // Supertest chained `.expect(204)` / `.expect(200, ...)`
  const supertestExpectRe = /\.\s*expect\s*\(/g;
  while ((m = supertestExpectRe.exec(maskedBody)) !== null) {
    const openIdx = maskedBody.indexOf("(", m.index);
    const closeIdx = findMatchingDelim(maskedBody, openIdx, "(", ")");
    if (closeIdx === -1) continue;
    if (maskedBody.slice(openIdx + 1, closeIdx).trim().length > 0) return true;
  }

  // Standalone expect(...) / expect.soft(...) / expect.poll(...) requires an actual chained matcher call `(`
  const expectCallRe = /(?<!\.)\bexpect(?:\.(?:soft|poll))?\s*\(/g;
  while ((m = expectCallRe.exec(maskedBody)) !== null) {
    const openIdx = maskedBody.indexOf("(", m.index);
    const closeIdx = findMatchingDelim(maskedBody, openIdx, "(", ")");
    if (closeIdx === -1) continue;
    let cursor = closeIdx + 1;
    while (cursor < maskedBody.length) {
      const propM = /^\s*\.\s*([A-Za-z_$][\w$]*)/.exec(maskedBody.slice(cursor));
      if (!propM) break;
      cursor += propM[0].length;
      while (cursor < maskedBody.length && /\s/.test(maskedBody[cursor])) cursor += 1;
      if (maskedBody[cursor] === "<") {
        const closeAngle = findMatchingAngle(maskedBody, cursor);
        if (closeAngle !== -1) {
          cursor = closeAngle + 1;
          while (cursor < maskedBody.length && /\s/.test(maskedBody[cursor])) cursor += 1;
        }
      }
      if (maskedBody[cursor] === "(") return true;
    }
  }
  return false;
}

const JS_PBT_MEASURED_RE = /\b(?:maxSkipsPerRun|fc\.statistics|numSkips)\b/;

function formatJsTestName(args, cbArg) {
  const first = args[0];
  if (!first || first === cbArg || !first.raw) return "anonymous";
  const collapsed = first.raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return "anonymous";
  const maxLen = 60;
  if (collapsed.length <= maxLen) return collapsed;
  const firstCh = collapsed[0];
  const lastCh = collapsed[collapsed.length - 1];
  if (firstCh === "'" || firstCh === '"' || firstCh === "`") {
    if (lastCh === firstCh && collapsed.length >= 2) {
      const inner = collapsed
        .slice(1, -1)
        .slice(0, maxLen - 5)
        .replace(/\\+$/, "");
      return `${firstCh}${inner}...${firstCh}`;
    }
    const prefix = collapsed.slice(0, maxLen - 4).replace(/\\+$/, "");
    let unescapedQuotes = 0;
    for (let i = 1; i < prefix.length; i += 1) {
      if (prefix[i] === "\\") {
        i += 1;
        continue;
      }
      if (prefix[i] === firstCh) unescapedQuotes += 1;
    }
    if (unescapedQuotes % 2 === 0) {
      return `${prefix}${firstCh}...`;
    }
  }
  return `${collapsed.slice(0, maxLen - 3)}...`;
}

function locateJsFunctionBodyStart(region) {
  const funcHead = /^\s*(?:async\s+)?function\b/.exec(region);
  if (funcHead) {
    let scan = funcHead[0].length;
    while (scan < region.length && /\s/.test(region[scan])) scan += 1;
    if (region[scan] === "*") {
      scan += 1;
      while (scan < region.length && /\s/.test(region[scan])) scan += 1;
    }
    if (/[A-Za-z_$]/.test(region[scan] ?? "")) {
      while (scan < region.length && /[\w$]/.test(region[scan])) scan += 1;
      while (scan < region.length && /\s/.test(region[scan])) scan += 1;
    }
    if (region[scan] === "<") {
      const closeAngle = findMatchingAngle(region, scan);
      if (closeAngle === -1) return -1;
      scan = closeAngle + 1;
      while (scan < region.length && /\s/.test(region[scan])) scan += 1;
    }
    if (region[scan] !== "(") return -1;
    const closeParen = findMatchingDelim(region, scan, "(", ")");
    if (closeParen === -1) return -1;
    scan = closeParen + 1;
    while (scan < region.length && /\s/.test(region[scan])) scan += 1;
    if (region[scan] === "{") return scan;
    // Skip optional TypeScript return type `: ReturnType` (balanced delimiters + inline object type)
    if (region[scan] === ":") {
      scan += 1;
      let p = 0;
      let k = 0;
      let a = 0;
      while (scan < region.length) {
        const ch = region[scan];
        if (ch === "=" && region[scan + 1] === ">") {
          scan += 2;
          continue;
        }
        if (ch === "(") p += 1;
        else if (ch === ")") p = Math.max(0, p - 1);
        else if (ch === "[") k += 1;
        else if (ch === "]") k = Math.max(0, k - 1);
        else if (p === 0 && k === 0 && ch === "<") a += 1;
        else if (p === 0 && k === 0 && ch === ">") a = Math.max(0, a - 1);
        else if (ch === "{" && p === 0 && k === 0 && a === 0) {
          const closeBrace = findMatchingDelim(region, scan, "{", "}");
          if (closeBrace !== -1) {
            let after = closeBrace + 1;
            while (after < region.length && /\s/.test(region[after])) after += 1;
            if (region[after] === "{" || region[after] === "|" || region[after] === "&" || region[after] === "[") {
              scan = closeBrace + 1;
              continue;
            }
          }
          return scan;
        }
        scan += 1;
      }
    }
    return -1;
  }

  // Arrow function: find top-level `=>` at balanced paren/brace/bracket/angle depth 0
  let p = 0;
  let b = 0;
  let k = 0;
  let a = 0;
  for (let i = 0; i < region.length; i += 1) {
    const ch = region[i];
    if (ch === "=" && region[i + 1] === ">") {
      if (p === 0 && b === 0 && k === 0 && a === 0) {
        return i + 2;
      }
      i += 1;
      continue;
    }
    if (ch === "(") p += 1;
    else if (ch === ")") p = Math.max(0, p - 1);
    else if (ch === "{") b += 1;
    else if (ch === "}") b = Math.max(0, b - 1);
    else if (ch === "[") k += 1;
    else if (ch === "]") k = Math.max(0, k - 1);
    else if (p === 0 && b === 0 && k === 0 && ch === "<") a += 1;
    else if (p === 0 && b === 0 && k === 0 && ch === ">") a = Math.max(0, a - 1);
  }
  return -1;
}

function extractJsCallbackBlock(codeMask, noComments, lineOf, callStart, openParen, closeParen) {
  const args = splitTopLevelArgs(codeMask, noComments, openParen + 1, closeParen);
  const cbArg = [...args].reverse().find((a) => /=>|\bfunction\b/.test(a.masked));
  if (!cbArg) return null;

  const bodyRegionMasked = codeMask.slice(cbArg.start, cbArg.end);
  let bodyStart = cbArg.start;
  let bodyEnd = cbArg.end;
  const afterSig = locateJsFunctionBodyStart(bodyRegionMasked);

  if (afterSig !== -1) {
    let scan = afterSig;
    while (scan < bodyRegionMasked.length && /\s/.test(bodyRegionMasked[scan])) scan += 1;
    if (bodyRegionMasked[scan] === "{") {
      const absOpen = cbArg.start + scan;
      const absClose = findMatchingDelim(codeMask, absOpen, "{", "}");
      if (absClose !== -1) {
        bodyStart = absOpen + 1;
        bodyEnd = absClose;
      }
    } else {
      bodyStart = cbArg.start + scan;
      bodyEnd = cbArg.end;
    }
  }

  return {
    name: formatJsTestName(args, cbArg),
    line: lineOf(openParen),
    callStart,
    callEnd: closeParen + 1,
    bodyStart,
    bodyEnd,
    maskedBody: codeMask.slice(bodyStart, bodyEnd),
    rawBody: noComments.slice(bodyStart, bodyEnd),
  };
}

function findMatchingTemplateEnd(codeMask, openTickIdx) {
  let i = openTickIdx + 1;
  let braceDepth = 0;
  while (i < codeMask.length) {
    const ch = codeMask[i];
    if (braceDepth === 0) {
      if (ch === "$" && codeMask[i + 1] === "{") {
        braceDepth = 1;
        i += 2;
        continue;
      }
      if (ch === "`") return i;
    } else {
      if (ch === "{") braceDepth += 1;
      else if (ch === "}") braceDepth -= 1;
    }
    i += 1;
  }
  return -1;
}

function extractDenoObjectTestBlock(codeMask, noComments, lineOf, callStart, openParen, closeParen) {
  const args = splitTopLevelArgs(codeMask, noComments, openParen + 1, closeParen);
  if (args.length !== 1 || !args[0].masked.startsWith("{")) return null;
  const objOpen = codeMask.indexOf("{", args[0].start);
  if (objOpen === -1 || objOpen >= closeParen) return null;
  const objClose = findMatchingDelim(codeMask, objOpen, "{", "}");
  if (objClose === -1 || objClose > closeParen) return null;

  const props = splitTopLevelArgs(codeMask, noComments, objOpen + 1, objClose);
  let testName = "anonymous";
  let bodyStart = -1;
  let bodyEnd = -1;

  for (const prop of props) {
    const propMasked = prop.masked;
    if (!propMasked) continue;
    if (/^name\s*:/.test(propMasked)) {
      const colonIdx = prop.raw.indexOf(":");
      if (colonIdx !== -1) {
        const val = prop.raw.slice(colonIdx + 1).trim();
        if (val) testName = formatJsTestName([{ raw: val }], null);
      }
      continue;
    }
    if (propMasked === "name") {
      testName = "name";
      continue;
    }

    const region = codeMask.slice(prop.start, prop.end);
    // Method shorthand: `fn() { ... }` or `async fn(t) { ... }`
    const methodM = /^\s*(?:async\s+)?fn\s*(?:<[^>]*>\s*)?\(/.exec(region);
    if (methodM) {
      const fnOpenParen = methodM[0].length - 1;
      const fnCloseParen = findMatchingDelim(region, fnOpenParen, "(", ")");
      if (fnCloseParen === -1) continue;
      let scan = fnCloseParen + 1;
      while (scan < region.length && /\s/.test(region[scan])) scan += 1;
      if (region[scan] === ":") {
        // Reuse return-type skipping logic via a synthetic function header
        const afterColon = region.slice(scan);
        const bodyRel = locateJsFunctionBodyStart(`function()${afterColon}`);
        if (bodyRel !== -1) {
          scan += bodyRel - "function()".length;
        }
      }
      if (region[scan] === "{") {
        const absOpen = prop.start + scan;
        const absClose = findMatchingDelim(codeMask, absOpen, "{", "}");
        if (absClose !== -1 && absClose <= objClose) {
          bodyStart = absOpen + 1;
          bodyEnd = absClose;
        }
      }
      continue;
    }

    // Property value: `fn: () => { ... }` or `fn: async function() { ... }`
    const propFnM = /^\s*fn\s*:/.exec(region);
    if (propFnM) {
      const valOffset = propFnM[0].length;
      const valRegion = region.slice(valOffset);
      const afterSig = locateJsFunctionBodyStart(valRegion);
      if (afterSig !== -1) {
        let scan = afterSig;
        while (scan < valRegion.length && /\s/.test(valRegion[scan])) scan += 1;
        if (valRegion[scan] === "{") {
          const absOpen = prop.start + valOffset + scan;
          const absClose = findMatchingDelim(codeMask, absOpen, "{", "}");
          if (absClose !== -1 && absClose <= objClose) {
            bodyStart = absOpen + 1;
            bodyEnd = absClose;
          }
        } else {
          bodyStart = prop.start + valOffset + scan;
          bodyEnd = prop.end;
        }
      }
    }
  }

  if (bodyStart === -1 || bodyEnd === -1) return null;
  return {
    name: testName,
    line: lineOf(callStart),
    callStart,
    callEnd: closeParen + 1,
    bodyStart,
    bodyEnd,
    maskedBody: codeMask.slice(bodyStart, bodyEnd),
    rawBody: noComments.slice(bodyStart, bodyEnd),
  };
}

function extractJsTestBlocks(codeMask, noComments, lineOf) {
  const blocks = [];
  const seenBodies = new Set();

  // Standard test/it/Deno.test and node:test t.test(...) with arbitrarily chained modifiers
  const testCallRe =
    /(?:^|[^.\w$])((?:test|it)(?:\.(?:only|concurrent|sequential))*|Deno\.test|t\.test(?:\.(?:only|concurrent|sequential))*)\s*\(/g;
  let m;
  while ((m = testCallRe.exec(codeMask)) !== null) {
    const identStart = m.index + m[0].indexOf(m[1]);
    const openParen = codeMask.indexOf("(", identStart);
    if (openParen === -1) continue;
    const closeParen = findMatchingDelim(codeMask, openParen, "(", ")");
    if (closeParen === -1) continue;

    const blk =
      m[1] === "Deno.test"
        ? extractDenoObjectTestBlock(codeMask, noComments, lineOf, identStart, openParen, closeParen) ??
          extractJsCallbackBlock(codeMask, noComments, lineOf, identStart, openParen, closeParen)
        : extractJsCallbackBlock(codeMask, noComments, lineOf, identStart, openParen, closeParen);
    if (blk) {
      const key = `${blk.bodyStart}:${blk.bodyEnd}`;
      if (!seenBodies.has(key)) {
        seenBodies.add(key);
        blocks.push(blk);
      }
    }
  }

  // Parameterized test.each<T>(...)(name, fn) / it.each(...)(name, fn) / test.each`...`(name, fn)
  const eachCallRe =
    /(?:^|[^.\w$])((?:test|it)(?:\.(?:only|concurrent|sequential))*\.(?:each|for))\b/g;
  while ((m = eachCallRe.exec(codeMask)) !== null) {
    const identStart = m.index + m[0].indexOf(m[1]);
    let scan = m.index + m[0].length;
    while (scan < codeMask.length && /\s/.test(codeMask[scan])) scan += 1;
    if (codeMask[scan] === "<") {
      const closeAngle = findMatchingAngle(codeMask, scan);
      if (closeAngle === -1) continue;
      scan = closeAngle + 1;
      while (scan < codeMask.length && /\s/.test(codeMask[scan])) scan += 1;
    }
    const delim = codeMask[scan];
    if (delim !== "(" && delim !== "`") continue;
    const firstOpen = scan;
    const firstClose =
      delim === "("
        ? findMatchingDelim(codeMask, firstOpen, "(", ")")
        : findMatchingTemplateEnd(codeMask, firstOpen);
    if (firstClose === -1) continue;

    scan = firstClose + 1;
    while (scan < codeMask.length && /\s/.test(codeMask[scan])) scan += 1;
    if (codeMask[scan] !== "(") continue;
    const secondOpen = scan;
    const secondClose = findMatchingDelim(codeMask, secondOpen, "(", ")");
    if (secondClose === -1) continue;

    const blk = extractJsCallbackBlock(codeMask, noComments, lineOf, identStart, secondOpen, secondClose);
    if (blk) {
      blk.line = lineOf(identStart);
      const key = `${blk.bodyStart}:${blk.bodyEnd}`;
      if (!seenBodies.has(key)) {
        seenBodies.add(key);
        blocks.push(blk);
      }
    }
  }

  blocks.sort((a, b) => a.bodyStart - b.bodyStart || b.bodyEnd - a.bodyEnd);

  // Blank nested subtest call ranges in parent blocks to avoid double-reporting or cross-subtest binding collisions
  for (const parent of blocks) {
    const nested = blocks.filter(
      (other) => other !== parent && other.callStart >= parent.bodyStart && other.callEnd <= parent.bodyEnd,
    );
    parent.hasNestedSubtests = nested.length > 0;
    if (nested.length === 0) {
      parent.ownMaskedBody = parent.maskedBody;
      continue;
    }
    const chars = parent.maskedBody.split("");
    for (const child of nested) {
      const relStart = Math.max(0, child.callStart - parent.bodyStart);
      const relEnd = Math.min(chars.length, child.callEnd - parent.bodyStart);
      for (let i = relStart; i < relEnd; i += 1) {
        if (chars[i] !== "\n") chars[i] = " ";
      }
    }
    parent.ownMaskedBody = chars.join("");
  }

  return blocks;
}

const STATUS_BEARING_RE =
  /(?:\b\w*[Ss]tatus\w*\b|\b(?:res|resp|response)\s*(?:\?\.)?\.(?:status(?:Code|_code)?|code)\b|\bhttp\.Status\w+\b|\bStatusCode::\w+\b|\bHTTPStatus\.\w+\b)/;

const STATUS_BRACKET_MASK_RE = /\b(?:res|resp|response)\s*(?:\?\.)?\[/;
const STATUS_BRACKET_RAW_RE =
  /\b(?:res|resp|response)\s*(?:\?\.)?\[\s*['"]status(?:Code|_code)?['"]\s*\]/;

const HTTP_STATUS_CONST_RE =
  /^(?:http\.Status\w+|StatusCode::\w+|HTTPStatus\.\w+|HttpStatus\.\w+|status\.HTTP_\d+_\w+)$/;

const HTTP_STATUS_VALUE_RE =
  /^(?:[1-5]\d\d|http\.Status\w+|StatusCode::\w+|HTTPStatus\.\w+|HttpStatus\.\w+|status\.HTTP_\d+_\w+)$/;

function isStatusBearingExpr(maskedExpr, rawExpr = "") {
  if (STATUS_BEARING_RE.test(maskedExpr)) return true;
  if (rawExpr && STATUS_BRACKET_MASK_RE.test(maskedExpr) && STATUS_BRACKET_RAW_RE.test(rawExpr)) {
    return true;
  }
  return false;
}

function isStatusBearingHttpComparison(lhsMask, rhsMask, lhsRaw = "", rhsRaw = "") {
  const a = lhsMask.trim();
  const b = rhsMask.trim();
  if (!a || !b) return false;
  const aIsCode = HTTP_STATUS_VALUE_RE.test(a);
  const bIsCode = HTTP_STATUS_VALUE_RE.test(b);
  const aIsConst = HTTP_STATUS_CONST_RE.test(a);
  const bIsConst = HTTP_STATUS_CONST_RE.test(b);
  return (
    (bIsCode && (isStatusBearingExpr(a, lhsRaw) || bIsConst)) ||
    (aIsCode && (isStatusBearingExpr(b, rhsRaw) || aIsConst))
  );
}

const JS_CONTROL_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "with",
  "function",
  "return",
  "typeof",
  "void",
  "throw",
]);

const JS_MUTATING_METHODS = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
  "set",
  "add",
  "delete",
  "clear",
  "append",
  "prepend",
  "remove",
  "insert",
  "update",
  "reset",
  "write",
  "end",
  "close",
  "emit",
  "dispatch",
]);

function hasNonAssertionCall(maskedSegment) {
  const callRe = /(?<![\w$])((?:\??\.)?[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*)\s*\(/g;
  let m;
  while ((m = callRe.exec(maskedSegment)) !== null) {
    const callee = m[1];
    if (JS_CONTROL_KEYWORDS.has(callee)) continue;
    const openIdx = maskedSegment.indexOf("(", m.index);
    const closeIdx = findMatchingDelim(maskedSegment, openIdx, "(", ")");
    if (closeIdx === -1) return true;
    const isPureAssertionHead =
      callee === "expect" ||
      callee === "expect.soft" ||
      callee === "assert" ||
      callee.startsWith("assert.") ||
      callee.startsWith("t.assert");
    if (isPureAssertionHead) {
      // Inspect inside assertion arguments for any non-assertion calls
      if (hasNonAssertionCall(maskedSegment.slice(openIdx + 1, closeIdx))) {
        return true;
      }
      // Skip chained expect matchers (e.g. .not.toBe(...)), still inspecting matcher args
      if (callee === "expect" || callee === "expect.soft") {
        let cursor = closeIdx + 1;
        while (cursor < maskedSegment.length) {
          const chainM = /^\s*\.\s*([A-Za-z_$][\w$]*)/.exec(maskedSegment.slice(cursor));
          if (!chainM) break;
          cursor += chainM[0].length;
          const afterProp = /^\s*\(/.exec(maskedSegment.slice(cursor));
          if (afterProp) {
            const mOpen = cursor + afterProp[0].length - 1;
            const mClose = findMatchingDelim(maskedSegment, mOpen, "(", ")");
            if (mClose === -1) return true;
            if (hasNonAssertionCall(maskedSegment.slice(mOpen + 1, mClose))) {
              return true;
            }
            cursor = mClose + 1;
          }
        }
        callRe.lastIndex = cursor;
      } else {
        callRe.lastIndex = closeIdx + 1;
      }
      continue;
    }
    return true;
  }
  return false;
}

function hasInterveningSideEffect(maskedSegment) {
  if (!maskedSegment || !maskedSegment.trim()) return false;
  if (/\b(?:await|yield|delete|new)\b/.test(maskedSegment)) return true;
  if (/\+\+|--/.test(maskedSegment)) return true;
  if (hasNonAssertionCall(maskedSegment)) return true;
  // Detect any assignment (`=`, `+=`, etc.) outside `const`/`let`/`var` initializers
  const strippedDecls = maskedSegment.replace(
    /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*(?:!?\s*:(?:=>|[^=;\n])+)?=/g,
    " ",
  );
  if (/(?<![=!<>])=(?![=>])/.test(strippedDecls)) return true;
  return false;
}

const JS_RHS_LINE_END_CONT_RE =
  /(?:(?<!\+)\+|(?<!-)-|\*|\/|%|&&|\|\||\?\?|\?|:|\.|,|<<|>>>?|<=|>=|===?|!==?|\^|&|\|)$|\b(?:await|yield|typeof|void|delete|new|in|of|instanceof|as|satisfies)$/;
const JS_RHS_NEXT_LINE_CONT_RE =
  /^(?:\?\.|\.(?!\.)|\?\?|\?|:(?!:)|&&|\|\||\+(?!\+)|-(?!-)|\*|\/(?!\/|\*)|%|<<|>>>?|<=|>=|===?|!==?|<|>|\^|&|\||(?:as|satisfies|instanceof|in)\b)/;

function shouldContinueJsRhsAcrossNewline(maskedBody, rhsStart, newlineIdx) {
  const before = maskedBody.slice(rhsStart, newlineIdx).trimEnd();
  if (!before) return true;
  if (JS_RHS_LINE_END_CONT_RE.test(before)) return true;
  let nextIdx = newlineIdx + 1;
  while (nextIdx < maskedBody.length && /\s/.test(maskedBody[nextIdx])) nextIdx += 1;
  if (nextIdx >= maskedBody.length) return false;
  return JS_RHS_NEXT_LINE_CONT_RE.test(maskedBody.slice(nextIdx, nextIdx + 24));
}

function collectJsSingleBindings(maskedBody, rawBody) {
  const bindings = new Map();
  const counts = new Map();
  const declRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = declRe.exec(maskedBody)) !== null) {
    const id = m[1];
    const declStart = m.index;
    let scan = m.index + m[0].length;
    while (scan < maskedBody.length && /\s/.test(maskedBody[scan])) scan += 1;
    if (maskedBody[scan] === "!") {
      scan += 1;
      while (scan < maskedBody.length && /\s/.test(maskedBody[scan])) scan += 1;
    }
    // Skip optional TypeScript type annotation `: Type` with balanced delimiters
    if (maskedBody[scan] === ":") {
      scan += 1;
      let tp = 0;
      let tb = 0;
      let tk = 0;
      let ta = 0;
      while (scan < maskedBody.length) {
        const ch = maskedBody[scan];
        const next = maskedBody[scan + 1];
        if (ch === "=" && next === ">") {
          scan += 2;
          continue;
        }
        if (ch === "(") tp += 1;
        else if (ch === ")") tp = Math.max(0, tp - 1);
        else if (ch === "{") tb += 1;
        else if (ch === "}") tb = Math.max(0, tb - 1);
        else if (ch === "[") tk += 1;
        else if (ch === "]") tk = Math.max(0, tk - 1);
        else if (ch === "<") ta += 1;
        else if (ch === ">") ta = Math.max(0, ta - 1);
        else if (tp === 0 && tb === 0 && tk === 0 && ta === 0) {
          if (ch === "=" && next !== "=" && next !== ">") break;
          if (ch === ";" || ch === "\n") break;
        }
        scan += 1;
      }
    }
    if (maskedBody[scan] !== "=" || maskedBody[scan + 1] === "=" || maskedBody[scan + 1] === ">") {
      continue;
    }
    const rhsStart = scan + 1;
    // Find end of statement (semicolon or newline at nesting depth 0)
    let p = 0;
    let b = 0;
    let k = 0;
    let rhsEnd = maskedBody.length;
    for (let i = rhsStart; i < maskedBody.length; i += 1) {
      const ch = maskedBody[i];
      if (ch === "(") p += 1;
      else if (ch === ")") p = Math.max(0, p - 1);
      else if (ch === "{") b += 1;
      else if (ch === "}") b = Math.max(0, b - 1);
      else if (ch === "[") k += 1;
      else if (ch === "]") k = Math.max(0, k - 1);
      else if (ch === ";" && p === 0 && b === 0 && k === 0) {
        rhsEnd = i;
        break;
      } else if (ch === "\n" && p === 0 && b === 0 && k === 0) {
        if (!shouldContinueJsRhsAcrossNewline(maskedBody, rhsStart, i)) {
          rhsEnd = i;
          break;
        }
      }
    }
    const stmtEnd = rhsEnd < maskedBody.length && maskedBody[rhsEnd] === ";" ? rhsEnd + 1 : rhsEnd;
    const maskedRhs = maskedBody.slice(rhsStart, rhsEnd);
    const normRhs = normalizeExpr(rawBody.slice(rhsStart, rhsEnd));
    counts.set(id, (counts.get(id) ?? 0) + 1);
    if (normRhs && (maskedRhs.includes("(") || /[+\-*/%]/.test(maskedRhs))) {
      bindings.set(id, { normRhs, declStart, stmtEnd });
    } else {
      bindings.delete(id);
    }
  }
  // Drop any variable that is reassigned or mutated via property/index assignment or method call
  for (const id of [...bindings.keys()]) {
    if ((counts.get(id) ?? 0) > 1) {
      bindings.delete(id);
      continue;
    }
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const idStart = /^[A-Za-z0-9_]/.test(id) ? "\\b" : "(?<![\\w$])";
    const idEnd = /[A-Za-z0-9_]$/.test(id) ? "\\b" : "(?![\\w$])";
    const assignRe = new RegExp(
      `(?:(?<!\\b(?:const|let|var)\\s+)(?<!\\.)${idStart}${escapedId}${idEnd}\\s*(?:(?:\\+|-|\\*\\*?|/|%|<<|>>>?|&|\\^|\\||\\?\\?|\\|\\||&&)?=(?![=>])|\\+\\+|--)|(?:\\+\\+|--)\\s*${idStart}${escapedId}${idEnd})`,
      "g",
    );
    if (assignRe.test(maskedBody)) {
      bindings.delete(id);
      continue;
    }
    const propMutRe = new RegExp(
      `(?:(?<!\\.)${idStart}${escapedId}${idEnd}(?:\\.[A-Za-z_$][\\w$]*|\\[[^\\]]*\\])+\\s*(?:(?:\\+|-|\\*\\*?|/|%|<<|>>>?|&|\\^|\\||\\?\\?|\\|\\||&&)?=(?![=>])|\\+\\+|--)|(?:\\+\\+|--)\\s*${idStart}${escapedId}${idEnd}(?:\\.[A-Za-z_$][\\w$]*|\\[[^\\]]*\\])+|\\bdelete\\s+${idStart}${escapedId}${idEnd}(?:\\.|\\[)|\\bObject\\.assign\\s*\\(\\s*${idStart}${escapedId}${idEnd}\\b)`,
    );
    if (propMutRe.test(maskedBody)) {
      bindings.delete(id);
      continue;
    }
    const methodRe = new RegExp(
      `(?<!\\.)${idStart}${escapedId}${idEnd}\\.([A-Za-z_$][\\w$]*)\\s*\\(`,
      "g",
    );
    let mm;
    let mutatedByMethod = false;
    while ((mm = methodRe.exec(maskedBody)) !== null) {
      const methodName = mm[1];
      const beforeMethod = maskedBody.slice(0, mm.index);
      const isStatementCall = /(?:^|[;{}\n])[ \t]*$/.test(beforeMethod);
      if (JS_MUTATING_METHODS.has(methodName) || isStatementCall) {
        mutatedByMethod = true;
        break;
      }
    }
    if (mutatedByMethod) {
      bindings.delete(id);
    }
  }
  return bindings;
}

function hasJsDirectCallExpr(maskedExpr) {
  if (!maskedExpr) return false;
  return /(?:[A-Za-z0-9_$\]\)]|[A-Za-z_$][\w$]*\s*<[^<>]+>)\s*\(/.test(maskedExpr);
}

function isTautologicalPair(lhsRaw, rhsRaw, bindings, maskedBody = "", assertStart = -1, options = {}) {
  const lang = options.lang ?? "js";
  const lhs = normalizeExpr(lhsRaw, lang);
  const rhs = normalizeExpr(rhsRaw, lang);
  if (!lhs || !rhs) return false;
  if (lhs === rhs) {
    if (options.skipDirectCallExpr && options.lhsMask && hasJsDirectCallExpr(options.lhsMask)) {
      return false;
    }
    return true;
  }
  if (bindings) {
    const bL = bindings.get(lhs);
    const bR = bindings.get(rhs);
    if (bL && bR) {
      if (bL.normRhs !== bR.normRhs) return false;
      const first = bL.declStart < bR.declStart ? bL : bR;
      const second = bL.declStart < bR.declStart ? bR : bL;
      if (assertStart !== -1 && (first.stmtEnd > assertStart || second.stmtEnd > assertStart)) {
        return false;
      }
      if (maskedBody && hasInterveningSideEffect(maskedBody.slice(first.stmtEnd, second.declStart))) {
        return false;
      }
      if (maskedBody && assertStart !== -1 && hasInterveningSideEffect(maskedBody.slice(second.stmtEnd, assertStart))) {
        return false;
      }
      return true;
    }
    if (bL && !bR) {
      if (bL.normRhs !== rhs) return false;
      if (assertStart !== -1 && bL.stmtEnd > assertStart) return false;
      if (maskedBody && assertStart !== -1 && hasInterveningSideEffect(maskedBody.slice(bL.stmtEnd, assertStart))) {
        return false;
      }
      return true;
    }
    if (!bL && bR) {
      if (lhs !== bR.normRhs) return false;
      if (assertStart !== -1 && bR.stmtEnd > assertStart) return false;
      if (maskedBody && assertStart !== -1 && hasInterveningSideEffect(maskedBody.slice(bR.stmtEnd, assertStart))) {
        return false;
      }
      return true;
    }
  }
  return false;
}

function unwrapOuterParensPair(maskText, rawText) {
  let m = maskText.trim();
  let r = rawText.trim();
  while (m.startsWith("(") && findMatchingDelim(m, 0, "(", ")") === m.length - 1) {
    m = m.slice(1, -1).trim();
    if (r.startsWith("(") && r.endsWith(")")) {
      r = r.slice(1, -1).trim();
    }
  }
  return { masked: m, raw: r };
}

function scanJsFile(file, ctx, findings) {
  const { codeMask, noComments, lineOf } = ctx;
  const importedAsserts = collectImportedNodeAssertNames(codeMask, noComments);
  const blocks = extractJsTestBlocks(codeMask, noComments, lineOf);

  // 1. Zero-assertion tests + block-scoped alias tautologies & unmeasured PBT preconditions
  for (const blk of blocks) {
    const scanMask = blk.ownMaskedBody ?? blk.maskedBody;
    if (!blk.hasNestedSubtests && !hasJsAssertion(scanMask, importedAsserts)) {
      findings.push({
        file,
        line: blk.line,
        rule: "zero-assertion-test",
        message: `Test block (${blk.name}) contains no explicit assertion (TOGA bare-prefix trap).`,
      });
    }

    const bindings = collectJsSingleBindings(scanMask, blk.rawBody);

    // Check expect(lhs)[.resolves].toBe|toEqual|toStrictEqual(rhs) and expect.soft(...) inside block
    const expectRe = /(?<!\.)\bexpect(?:\.soft)?\s*\(/g;
    let em;
    while ((em = expectRe.exec(scanMask)) !== null) {
      const openIdx = scanMask.indexOf("(", em.index);
      const closeIdx = findMatchingDelim(scanMask, openIdx, "(", ")");
      if (closeIdx === -1) continue;
      const lhsMask = scanMask.slice(openIdx + 1, closeIdx);
      const lhsRaw = blk.rawBody.slice(openIdx + 1, closeIdx);
      const after = scanMask.slice(closeIdx + 1);
      const matcherMatch = /^\s*(?:\.resolves\s*)?\.(toBe|toEqual|toStrictEqual)\s*\(/.exec(after);
      if (matcherMatch) {
        const mOpen = closeIdx + 1 + matcherMatch[0].length - 1;
        const mClose = findMatchingDelim(scanMask, mOpen, "(", ")");
        if (mClose !== -1) {
          const rhsRaw = blk.rawBody.slice(mOpen + 1, mClose);
          if (
            isTautologicalPair(lhsRaw, rhsRaw, bindings, scanMask, em.index, {
              lang: "js",
              skipDirectCallExpr: true,
              lhsMask,
            })
          ) {
            findings.push({
              file,
              line: lineOf(blk.bodyStart + em.index),
              rule: "tautological-assertion",
              message: `Tautological assertion compares identical expression or call origin (${normalizeExpr(lhsRaw, "js")} vs ${normalizeExpr(rhsRaw, "js")}).`,
            });
          }
        }
      }
    }

    // Check assert.equal / strictEqual / deepEqual / deepStrictEqual (and imported named variants) inside block
    const assertEqPatterns = ["\\bassert(?:\\.strict)?\\.(?:strict|deep|deepStrict)?[Ee]qual\\s*\\("];
    for (const fnName of importedAsserts.assertEqFns) {
      assertEqPatterns.push(`(?<![.\\w$])${escapeRegExp(fnName)}\\s*\\(`);
    }
    const assertEqRe = new RegExp(assertEqPatterns.join("|"), "g");
    let am;
    while ((am = assertEqRe.exec(scanMask)) !== null) {
      const openIdx = scanMask.indexOf("(", am.index);
      const closeIdx = findMatchingDelim(scanMask, openIdx, "(", ")");
      if (closeIdx === -1) continue;
      const args = splitTopLevelArgs(scanMask, blk.rawBody, openIdx + 1, closeIdx);
      if (
        args.length >= 2 &&
        isTautologicalPair(args[0].raw, args[1].raw, bindings, scanMask, am.index, {
          lang: "js",
          skipDirectCallExpr: true,
          lhsMask: args[0].masked,
        })
      ) {
        findings.push({
          file,
          line: lineOf(blk.bodyStart + am.index),
          rule: "tautological-assertion",
          message: `Tautological assertion compares identical expression or call origin (${normalizeExpr(args[0].raw, "js")} vs ${normalizeExpr(args[1].raw, "js")}).`,
        });
      }
    }

    // Unmeasured PBT preconditions (fc.pre / assume) inside block (advisory lexical heuristic)
    const preRe = /\b(?:fc\.pre|assume)\s*\(/g;
    let pm;
    while ((pm = preRe.exec(scanMask)) !== null) {
      if (!JS_PBT_MEASURED_RE.test(scanMask)) {
        findings.push({
          file,
          line: lineOf(blk.bodyStart + pm.index),
          rule: "unmeasured-pbt-precondition",
          severity: "advisory",
          message:
            "Advisory heuristic: unmeasured PBT precondition (fc.pre/assume) without discard measurement or maxSkipsPerRun bound; verify runtime discard rate.",
        });
      }
    }
  }

  // 2. Weak negative HTTP status checks (scoped to status-bearing expressions)
  const seenHttpLines = new Set();
  const pushWeakHttp = (offset, snippet) => {
    const line = lineOf(offset);
    if (seenHttpLines.has(line)) return;
    seenHttpLines.add(line);
    findings.push({
      file,
      line,
      rule: "weak-negative-http-status",
      message: `Weak negative status assertion ("${snippet.trim()}") passes 500/unexpected errors; assert the exact expected status code.`,
    });
  };

  // expect(<status-bearing>).not.(toBe|toEqual|toStrictEqual)(<http-code>)
  const jsExpectHttpRe = /(?<!\.)\bexpect(?:\.soft)?\s*\(/g;
  let hm;
  while ((hm = jsExpectHttpRe.exec(codeMask)) !== null) {
    const openIdx = codeMask.indexOf("(", hm.index);
    const closeIdx = findMatchingDelim(codeMask, openIdx, "(", ")");
    if (closeIdx === -1) continue;
    const lhsMask = codeMask.slice(openIdx + 1, closeIdx);
    const lhsRaw = noComments.slice(openIdx + 1, closeIdx);
    const after = codeMask.slice(closeIdx + 1);
    const notMatch = /^\s*(?:\.resolves)?\s*\.not\.(?:toBe|toEqual|toStrictEqual)\s*\(/.exec(after);
    if (!notMatch) continue;
    const mOpen = closeIdx + 1 + notMatch[0].length - 1;
    const mClose = findMatchingDelim(codeMask, mOpen, "(", ")");
    if (mClose === -1) continue;
    const rhsMask = codeMask.slice(mOpen + 1, mClose);
    const rhsRaw = noComments.slice(mOpen + 1, mClose);
    if (isStatusBearingHttpComparison(lhsMask, rhsMask, lhsRaw, rhsRaw)) {
      pushWeakHttp(hm.index, noComments.slice(hm.index, mClose + 1));
    }
  }

  // assert.notEqual / assert.notStrictEqual (and imported named variants)
  const assertNotEqPatterns = ["\\bassert(?:\\.strict)?\\.not(?:Strict)?Equal\\s*\\("];
  for (const fnName of importedAsserts.assertNeqFns) {
    assertNotEqPatterns.push(`(?<![.\\w$])${escapeRegExp(fnName)}\\s*\\(`);
  }
  const jsAssertNotEqRe = new RegExp(assertNotEqPatterns.join("|"), "g");
  while ((hm = jsAssertNotEqRe.exec(codeMask)) !== null) {
    const openIdx = codeMask.indexOf("(", hm.index);
    const closeIdx = findMatchingDelim(codeMask, openIdx, "(", ")");
    if (closeIdx === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, openIdx + 1, closeIdx);
    if (args.length >= 2 && isStatusBearingHttpComparison(args[0].masked, args[1].masked, args[0].raw, args[1].raw)) {
      pushWeakHttp(hm.index, noComments.slice(hm.index, closeIdx + 1));
    }
  }

  // assert(<status-bearing> !== <http-code>) / assert(!(res.status === 200)) / assert.ok(...)
  const jsAssertCondRe = /\bassert(?:\.strict)?(?:\.ok)?\s*\(/g;
  while ((hm = jsAssertCondRe.exec(codeMask)) !== null) {
    const openIdx = codeMask.indexOf("(", hm.index);
    const closeIdx = findMatchingDelim(codeMask, openIdx, "(", ")");
    if (closeIdx === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, openIdx + 1, closeIdx);
    if (args.length < 1) continue;
    const unwrapped = unwrapOuterParensPair(args[0].masked, args[0].raw);
    const neq = /^(.+?)\s*!==?\s*(.+)$/.exec(unwrapped.masked);
    const neqRaw = /^(.+?)\s*!==?\s*(.+)$/.exec(unwrapped.raw);
    if (neq && isStatusBearingHttpComparison(neq[1], neq[2], neqRaw ? neqRaw[1] : "", neqRaw ? neqRaw[2] : "")) {
      pushWeakHttp(hm.index, noComments.slice(hm.index, closeIdx + 1));
      continue;
    }
    if (unwrapped.masked.startsWith("!")) {
      const inner = unwrapOuterParensPair(unwrapped.masked.slice(1), unwrapped.raw.slice(1));
      const eq = /^(.+?)\s*===?\s*(.+)$/.exec(inner.masked);
      const eqRaw = /^(.+?)\s*===?\s*(.+)$/.exec(inner.raw);
      if (eq && isStatusBearingHttpComparison(eq[1], eq[2], eqRaw ? eqRaw[1] : "", eqRaw ? eqRaw[2] : "")) {
        pushWeakHttp(hm.index, noComments.slice(hm.index, closeIdx + 1));
      }
    }
  }

  // 3. Broad wildcard matchers
  const wildcardPatterns = [
    { re: /\bexpect\.anything\s*\(\s*\)/g, label: "expect.anything()" },
    { re: /\bexpect\.any\s*\(\s*(?:Object|Function|Array)\s*\)/g, label: "expect.any(Object|Function|Array)" },
    { re: /(?<!\.not\s*)\.(?:toBeDefined|toBeTruthy)\s*\(\s*\)/g, label: "toBeDefined()/toBeTruthy()" },
    { re: /\.(?:toMatch)\s*\(\s*\/\.\*\/[a-z]*\s*\)/g, label: "toMatch(/.*/)" },
    { re: /\.(?:toMatch)\s*\(\s*\/\.\+\/[a-z]*\s*\)/g, label: "toMatch(/.+/)" },
  ];
  for (const { re, label } of wildcardPatterns) {
    let m;
    while ((m = re.exec(noComments)) !== null) {
      // Confirm match position is not inside a string literal by checking codeMask at match start
      if (codeMask[m.index] === " ") continue;
      findings.push({
        file,
        line: lineOf(m.index),
        rule: "broad-wildcard-matcher",
        message: `Overly broad wildcard matcher (${label}) weakens oracle specificity.`,
      });
    }
  }

  // 4. Empty catch blocks inside test file
  const emptyCatchRe = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
  let cm;
  while ((cm = emptyCatchRe.exec(codeMask)) !== null) {
    findings.push({
      file,
      line: lineOf(cm.index),
      rule: "empty-catch-in-test",
      message: "Empty catch block inside test silently swallows exceptions.",
    });
  }
  const emptyPromiseCatchRe = /\.catch\s*\(\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*(?:\{\s*\}|undefined|null|void\s+0)\s*\)/g;
  while ((cm = emptyPromiseCatchRe.exec(codeMask)) !== null) {
    findings.push({
      file,
      line: lineOf(cm.index),
      rule: "empty-catch-in-test",
      message: "Empty promise .catch() handler inside test silently swallows rejections.",
    });
  }
}

function collectPythonLeadingDecorators(linesMask, defLineIdx, baseIndent) {
  const committed = [];
  let tentative = [];
  let depth = 0;

  for (let d = defLineIdx - 1; d >= 0; d -= 1) {
    const lineM = linesMask[d];
    const trimmed = lineM.trim();
    if (trimmed.length === 0) {
      tentative.push(lineM);
      continue;
    }

    let delta = 0;
    for (let k = 0; k < lineM.length; k += 1) {
      const ch = lineM[k];
      if (ch === ")" || ch === "]" || ch === "}") delta += 1;
      else if (ch === "(" || ch === "[" || ch === "{") delta -= 1;
    }

    const indent = /^([ \t]*)/.exec(lineM)[1].length;
    if (depth === 0) {
      if (delta === 0 && indent === baseIndent && trimmed.startsWith("@")) {
        committed.push(...tentative, lineM);
        tentative = [];
        continue;
      }
      if (delta > 0) {
        depth += delta;
        tentative.push(lineM);
        continue;
      }
      break;
    }

    depth += delta;
    tentative.push(lineM);
    if (depth < 0) break;
    if (depth === 0) {
      if (indent === baseIndent && trimmed.startsWith("@")) {
        committed.push(...tentative);
        tentative = [];
        continue;
      }
      break;
    }
  }

  return committed.reverse().join("\n");
}

function buildPythonEffectiveAssertMask(bodyLines, pyMultilineLines) {
  const nestedDefs = [];
  let idx = 0;
  while (idx < bodyLines.length) {
    const entry = bodyLines[idx];
    const lineIdx = entry.line - 1;
    if (pyMultilineLines.has(lineIdx)) {
      idx += 1;
      continue;
    }
    const nestedM = /^([ \t]*)(?:async\s+)?def\s+(\w+)\s*\(/.exec(entry.mask);
    if (!nestedM) {
      idx += 1;
      continue;
    }
    const nestedIndent = nestedM[1].length;
    const nestedName = nestedM[2];

    let headerEndIdx = idx;
    let p = 0;
    let b = 0;
    let k = 0;
    let seenClose = false;
    let foundColon = false;
    for (let h = idx; h < bodyLines.length; h += 1) {
      const mLine = bodyLines[h].mask;
      const startCol = h === idx ? nestedM[0].length - 1 : 0;
      for (let c = startCol; c < mLine.length; c += 1) {
        const ch = mLine[c];
        if (ch === "(") p += 1;
        else if (ch === ")") {
          p = Math.max(0, p - 1);
          if (p === 0) seenClose = true;
        } else if (ch === "[") k += 1;
        else if (ch === "]") k = Math.max(0, k - 1);
        else if (ch === "{") b += 1;
        else if (ch === "}") b = Math.max(0, b - 1);
        else if (ch === ":" && seenClose && p === 0 && k === 0 && b === 0) {
          headerEndIdx = h;
          foundColon = true;
          break;
        }
      }
      if (foundColon) break;
    }

    let endIdx = headerEndIdx + 1;
    while (endIdx < bodyLines.length) {
      const cand = bodyLines[endIdx];
      const trimmed = cand.mask.trim();
      if (trimmed.length === 0 || pyMultilineLines.has(cand.line - 1)) {
        endIdx += 1;
        continue;
      }
      const candIndent = /^([ \t]*)/.exec(cand.mask)[1].length;
      if (candIndent <= nestedIndent) break;
      endIdx += 1;
    }

    nestedDefs.push({
      name: nestedName,
      startIdx: idx,
      endIdx,
      mask: bodyLines
        .slice(idx, endIdx)
        .map((e) => e.mask)
        .join("\n"),
    });
    idx = endIdx;
  }

  if (nestedDefs.length === 0) {
    return bodyLines.map((e) => e.mask).join("\n");
  }

  const outerParts = [];
  let cursor = 0;
  for (const nd of nestedDefs) {
    for (let i = cursor; i < nd.startIdx; i += 1) {
      outerParts.push(bodyLines[i].mask);
    }
    cursor = nd.endIdx;
  }
  for (let i = cursor; i < bodyLines.length; i += 1) {
    outerParts.push(bodyLines[i].mask);
  }
  const outerMask = outerParts.join("\n");

  // Fixed-point reachability: only credit nested helpers actually called from outer test (or transitively)
  const calledIndices = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    const activeMask =
      outerMask +
      "\n" +
      [...calledIndices].map((ci) => nestedDefs[ci].mask).join("\n");
    for (let ni = 0; ni < nestedDefs.length; ni += 1) {
      if (calledIndices.has(ni)) continue;
      const callRe = new RegExp(`(?<!\\bdef\\s+)\\b${escapeRegExp(nestedDefs[ni].name)}\\s*\\(`);
      if (callRe.test(activeMask)) {
        calledIndices.add(ni);
        changed = true;
      }
    }
  }

  const effectiveParts = [outerMask];
  for (const ci of calledIndices) {
    effectiveParts.push(nestedDefs[ci].mask);
  }
  return effectiveParts.join("\n");
}

function collectPythonAssertStatements(bodyLines) {
  const stmts = [];
  for (let i = 0; i < bodyLines.length; i += 1) {
    if (!/^\s*assert(?:\s+|(?=\())/.test(bodyLines[i].mask)) continue;
    const startLine = bodyLines[i].line;
    const maskParts = [];
    const rawParts = [];
    let p = 0;
    let b = 0;
    let k = 0;
    let j = i;
    while (j < bodyLines.length) {
      const mLine = bodyLines[j].mask;
      maskParts.push(mLine);
      rawParts.push(bodyLines[j].raw);
      for (let c = 0; c < mLine.length; c += 1) {
        const ch = mLine[c];
        if (ch === "(") p += 1;
        else if (ch === ")") p = Math.max(0, p - 1);
        else if (ch === "[") k += 1;
        else if (ch === "]") k = Math.max(0, k - 1);
        else if (ch === "{") b += 1;
        else if (ch === "}") b = Math.max(0, b - 1);
      }
      const continues = p > 0 || b > 0 || k > 0 || mLine.trimEnd().endsWith("\\");
      if (!continues) break;
      j += 1;
    }
    stmts.push({
      line: startLine,
      mask: maskParts.join("\n"),
      raw: rawParts.join("\n"),
    });
    i = j;
  }
  return stmts;
}

function scanPythonFile(file, ctx, findings) {
  const { codeMask, noComments, lineOf, pyMultilineLines } = ctx;
  const linesMask = codeMask.split("\n");
  const linesRaw = noComments.split("\n");

  // Extract `def test_...` blocks by tracking multiline header delimiters, then indentation
  for (let i = 0; i < linesMask.length; i += 1) {
    if (pyMultilineLines.has(i)) continue;
    const defMatch = /^([ \t]*)(?:async\s+)?def\s+(test_\w+)\s*\(/.exec(linesMask[i]);
    if (!defMatch) continue;
    const baseIndent = defMatch[1].length;
    const fnName = defMatch[2];

    let headerEndLine = i;
    let headerColonCol = -1;
    let parenDepth = 0;
    let bracketDepth = 0;
    let braceDepth = 0;
    let seenParamClose = false;

    for (let h = i; h < linesMask.length; h += 1) {
      const lineM = linesMask[h];
      const startCol = h === i ? defMatch[0].length - 1 : 0;
      for (let c = startCol; c < lineM.length; c += 1) {
        const ch = lineM[c];
        if (ch === "(") parenDepth += 1;
        else if (ch === ")") {
          parenDepth = Math.max(0, parenDepth - 1);
          if (parenDepth === 0) seenParamClose = true;
        } else if (ch === "[") bracketDepth += 1;
        else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
        else if (ch === "{") braceDepth += 1;
        else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
        else if (ch === ":" && seenParamClose && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
          headerEndLine = h;
          headerColonCol = c;
          break;
        }
      }
      if (headerColonCol !== -1) break;
    }
    if (headerColonCol === -1) continue;

    const decoratorMask = collectPythonLeadingDecorators(linesMask, i, baseIndent);

    const bodyLines = [];
    const inlineMask = linesMask[headerEndLine].slice(headerColonCol + 1);
    const inlineRaw = linesRaw[headerEndLine].slice(headerColonCol + 1);
    if (inlineMask.trim().length > 0) {
      bodyLines.push({ line: headerEndLine + 1, mask: inlineMask, raw: inlineRaw });
    }

    let j = headerEndLine + 1;
    while (j < linesMask.length) {
      const lineM = linesMask[j];
      const trimmed = lineM.trim();
      if (trimmed.length === 0 || pyMultilineLines.has(j)) {
        bodyLines.push({ line: j + 1, mask: lineM, raw: linesRaw[j] });
        j += 1;
        continue;
      }
      const indent = /^([ \t]*)/.exec(lineM)[1].length;
      if (indent <= baseIndent) break;
      bodyLines.push({ line: j + 1, mask: lineM, raw: linesRaw[j] });
      j += 1;
    }

    const joinedMask = bodyLines.map((b) => b.mask).join("\n");
    const effectiveAssertMask = buildPythonEffectiveAssertMask(bodyLines, pyMultilineLines);
    const hasAssert =
      /\bassert\b|\bpytest\.(?:raises|warns|fail)\b|\bself\.assert\w+\b|\bself\.fail\s*\(|\bassert_\w+\b|\bexpect\s*\(/.test(
        effectiveAssertMask,
      );
    const isSkipped =
      /\bpytest\.skip\s*\(/.test(effectiveAssertMask) ||
      /@\s*(?:pytest\.mark\.skip|unittest\.skip)(?!\w)/.test(decoratorMask);
    if (!hasAssert && !isSkipped) {
      findings.push({
        file,
        line: i + 1,
        rule: "zero-assertion-test",
        message: `Python test "${fnName}" contains no explicit assertion (TOGA bare-prefix trap).`,
      });
    }

    // Unmeasured Hypothesis assume() inside test function (advisory lexical heuristic)
    if (/\bassume\s*\(/.test(joinedMask)) {
      const hasEventOrTarget = /\b(?:event|target)\s*\(/.test(joinedMask);
      const suppressesFilterCheck =
        /\bsuppress_health_check\b/.test(decoratorMask) &&
        /\b(?:filter_too_much|all\s*\(\s*\))\b/.test(decoratorMask);
      if (!hasEventOrTarget || suppressesFilterCheck) {
        const assumeEntry = bodyLines.find((b) => /\bassume\s*\(/.test(b.mask));
        findings.push({
          file,
          line: assumeEntry ? assumeEntry.line : i + 1,
          rule: "unmeasured-pbt-precondition",
          severity: "advisory",
          message: `Advisory heuristic: unmeasured assume() in "${fnName}" without event()/target() discard tracking (or with HealthCheck.filter_too_much suppressed); verify runtime discard rate.`,
        });
      }
    }

    // Python tautological assert x == x (including parenthesized & multiline assert)
    for (const stmt of collectPythonAssertStatements(bodyLines)) {
      const parsedEq = parsePythonAssertEq(stmt.mask, stmt.raw);
      if (!parsedEq) continue;
      if (isTautologicalPair(parsedEq.lhsRaw, parsedEq.rhsRaw, null, "", -1, { lang: "py" })) {
        findings.push({
          file,
          line: stmt.line,
          rule: "tautological-assertion",
          message: `Tautological assertion (${normalizeExpr(parsedEq.lhsRaw, "py")} == ${normalizeExpr(parsedEq.rhsRaw, "py")}).`,
        });
      }
    }
  }

  // Python unittest self.assertEqual(x, x) tautologies
  const pyAssertEqRe =
    /\bself\.assert(?:Equal|Equals|Is|DictEqual|ListEqual|SetEqual|TupleEqual|SequenceEqual|CountEqual|MultiLineEqual)\s*\(/g;
  let m;
  while ((m = pyAssertEqRe.exec(codeMask)) !== null) {
    const open = codeMask.indexOf("(", m.index);
    const close = findMatchingDelim(codeMask, open, "(", ")");
    if (close === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, open + 1, close);
    if (args.length >= 2 && isTautologicalPair(args[0].raw, args[1].raw, null, "", -1, { lang: "py" })) {
      findings.push({
        file,
        line: lineOf(m.index),
        rule: "tautological-assertion",
        message: `Tautological assertion (${normalizeExpr(args[0].raw, "py")} vs ${normalizeExpr(args[1].raw, "py")}).`,
      });
    }
  }

  // Weak negative HTTP status (scoped to status-bearing expressions)
  const seenPyHttpLines = new Set();
  const pushPyWeakHttp = (line) => {
    if (seenPyHttpLines.has(line)) return;
    seenPyHttpLines.add(line);
    findings.push({
      file,
      line,
      rule: "weak-negative-http-status",
      message: "Weak negative status assertion passes unexpected error codes; assert exact expected status.",
    });
  };
  for (let idx = 0; idx < linesMask.length; idx += 1) {
    const assertNeq = /^\s*assert\s+(.+?)\s*!=\s*([^,\n]+)/.exec(linesMask[idx]);
    const assertNeqRaw = /^\s*assert\s+(.+?)\s*!=\s*([^,\n]+)/.exec(linesRaw[idx]);
    if (
      assertNeq &&
      isStatusBearingHttpComparison(
        assertNeq[1],
        assertNeq[2],
        assertNeqRaw ? assertNeqRaw[1] : "",
        assertNeqRaw ? assertNeqRaw[2] : "",
      )
    ) {
      pushPyWeakHttp(idx + 1);
    }
  }
  const pyAssertNotEqRe = /\bassertNotEqual\s*\(/g;
  while ((m = pyAssertNotEqRe.exec(codeMask)) !== null) {
    const open = codeMask.indexOf("(", m.index);
    const close = findMatchingDelim(codeMask, open, "(", ")");
    if (close === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, open + 1, close);
    if (args.length >= 2 && isStatusBearingHttpComparison(args[0].masked, args[1].masked, args[0].raw, args[1].raw)) {
      pushPyWeakHttp(lineOf(m.index));
    }
  }

  // Broad wildcard matchers (mock.ANY)
  const pyAnyRe = /\b(?:unittest\.mock\.ANY|mock\.ANY)\b|==\s*ANY\b/g;
  while ((m = pyAnyRe.exec(codeMask)) !== null) {
    findings.push({
      file,
      line: lineOf(m.index),
      rule: "broad-wildcard-matcher",
      message: "Overly broad wildcard matcher (ANY) weakens oracle specificity.",
    });
  }

  // Empty except: pass / ...
  const pyExceptRe =
    /\bexcept(?:\s+[^:\n]+)?:\s*(?:(?:\n[ \t]*)*\n[ \t]+)?(?:\bpass\b|\.\.\.)(?=[ \t]*(?:\n|$|;))/g;
  while ((m = pyExceptRe.exec(codeMask)) !== null) {
    findings.push({
      file,
      line: lineOf(m.index),
      rule: "empty-catch-in-test",
      message: "Empty except block (pass/...) inside test silently swallows exceptions.",
    });
  }
}

function parsePythonAssertEq(stmtMask, stmtRaw) {
  const head = /^\s*assert(?:\s+|(?=\())/.exec(stmtMask);
  if (!head) return null;
  const rawAfter = stmtRaw.slice(head[0].length);
  const maskAfter = stmtMask.slice(head[0].length);

  // Split off optional top-level `, message` before unwrapping outer parens
  let p = 0;
  let b = 0;
  let k = 0;
  let exprEnd = maskAfter.length;
  for (let i = 0; i < maskAfter.length; i += 1) {
    const ch = maskAfter[i];
    if (ch === "(") p += 1;
    else if (ch === ")") p = Math.max(0, p - 1);
    else if (ch === "[") k += 1;
    else if (ch === "]") k = Math.max(0, k - 1);
    else if (ch === "{") b += 1;
    else if (ch === "}") b = Math.max(0, b - 1);
    else if (ch === "," && p === 0 && b === 0 && k === 0) {
      exprEnd = i;
      break;
    }
  }

  let exprMask = maskAfter.slice(0, exprEnd).trim();
  let exprRaw = rawAfter.slice(0, exprEnd).trim();
  while (exprMask.startsWith("(") && findMatchingDelim(exprMask, 0, "(", ")") === exprMask.length - 1) {
    exprMask = exprMask.slice(1, -1).trim();
    if (exprRaw.startsWith("(") && exprRaw.endsWith(")")) {
      exprRaw = exprRaw.slice(1, -1).trim();
    }
  }

  p = 0;
  b = 0;
  k = 0;
  const eqPositions = [];
  for (let i = 0; i < exprMask.length; i += 1) {
    const ch = exprMask[i];
    if (ch === "(") p += 1;
    else if (ch === ")") p = Math.max(0, p - 1);
    else if (ch === "[") k += 1;
    else if (ch === "]") k = Math.max(0, k - 1);
    else if (ch === "{") b += 1;
    else if (ch === "}") b = Math.max(0, b - 1);
    else if (p === 0 && b === 0 && k === 0) {
      if (
        ch === "=" &&
        exprMask[i + 1] === "=" &&
        exprMask[i - 1] !== "=" &&
        exprMask[i - 1] !== "!" &&
        exprMask[i - 1] !== "<" &&
        exprMask[i - 1] !== ">" &&
        exprMask[i + 2] !== "="
      ) {
        eqPositions.push(i);
        i += 1;
      }
    }
  }

  if (eqPositions.length !== 1) return null;
  const eqIdx = eqPositions[0];
  // Avoid misparsing compound boolean expressions like `assert a == b and c == d`
  let topLevelBool = "";
  p = 0;
  b = 0;
  k = 0;
  for (let i = 0; i < exprMask.length; i += 1) {
    const ch = exprMask[i];
    if (ch === "(") p += 1;
    else if (ch === ")") p = Math.max(0, p - 1);
    else if (ch === "[") k += 1;
    else if (ch === "]") k = Math.max(0, k - 1);
    else if (ch === "{") b += 1;
    else if (ch === "}") b = Math.max(0, b - 1);
    else if (p === 0 && b === 0 && k === 0) topLevelBool += ch;
  }
  if (/\b(?:and|or)\b/.test(topLevelBool)) return null;

  const lhsRaw = exprRaw.slice(0, eqIdx).trim();
  const rhsRaw = exprRaw.slice(eqIdx + 2).trim();
  if (!lhsRaw || !rhsRaw) return null;
  return { lhsRaw, rhsRaw };
}

const GO_EXTERNAL_ASSERT_RE = /\b(?:assert\.|require\.|cmp\.Diff)\b/;

function hasGoTestingCall(mask, tParams, methodsPattern) {
  if (!tParams || tParams.size === 0) return false;
  const names = [...tParams].map(escapeRegExp).join("|");
  return new RegExp(`(?<![.\\w])(?:${names})\\.(?:${methodsPattern})\\s*\\(`).test(mask);
}

function hasCheckedGoReflectDeepEqual(bodyMask) {
  const ifDeepRe = /\bif\s+[^{\n]*\breflect\.DeepEqual\s*\(/g;
  let m;
  while ((m = ifDeepRe.exec(bodyMask)) !== null) {
    const openBrace = bodyMask.indexOf("{", m.index + m[0].length);
    if (openBrace === -1) continue;
    const closeBrace = findMatchingDelim(bodyMask, openBrace, "{", "}");
    if (closeBrace === -1) continue;
    if (bodyMask.slice(openBrace + 1, closeBrace).trim().length > 0) return true;
  }
  return false;
}

function collectGoTestingParamScopes(codeMask) {
  const scopes = [];
  const fnRe = /\bfunc\b/g;
  let m;
  while ((m = fnRe.exec(codeMask)) !== null) {
    let scan = m.index + m[0].length;
    while (scan < codeMask.length && /\s/.test(codeMask[scan])) scan += 1;
    // Skip optional method receiver `(r *Recv)`
    if (codeMask[scan] === "(") {
      const maybeClose = findMatchingDelim(codeMask, scan, "(", ")");
      if (maybeClose === -1) continue;
      let after = maybeClose + 1;
      while (after < codeMask.length && /\s/.test(codeMask[after])) after += 1;
      if (/[A-Za-z_]/.test(codeMask[after] ?? "")) {
        scan = after;
      }
    }
    if (/[A-Za-z_]/.test(codeMask[scan] ?? "")) {
      while (scan < codeMask.length && /\w/.test(codeMask[scan])) scan += 1;
      while (scan < codeMask.length && /\s/.test(codeMask[scan])) scan += 1;
      if (codeMask[scan] === "[") {
        const closeBracket = findMatchingDelim(codeMask, scan, "[", "]");
        if (closeBracket === -1) continue;
        scan = closeBracket + 1;
        while (scan < codeMask.length && /\s/.test(codeMask[scan])) scan += 1;
      }
    }
    if (codeMask[scan] !== "(") continue;
    const closeParen = findMatchingDelim(codeMask, scan, "(", ")");
    if (closeParen === -1) continue;
    const paramsText = codeMask.slice(scan + 1, closeParen);
    const tParamMatches = [...paramsText.matchAll(/\b([A-Za-z_]\w*)\s+(?:\*testing\.[TB]|testing\.TB)\b/g)];
    if (tParamMatches.length === 0) continue;

    // Locate body `{`
    let braceScan = closeParen + 1;
    let openBrace = -1;
    while (braceScan < codeMask.length && codeMask[braceScan] !== "\n") {
      if (codeMask[braceScan] === "{") {
        openBrace = braceScan;
        break;
      }
      braceScan += 1;
    }
    if (openBrace === -1) continue;
    const closeBrace = findMatchingDelim(codeMask, openBrace, "{", "}");
    if (closeBrace === -1) continue;

    const params = tParamMatches.map((pm) => pm[1]).filter((n) => n && n !== "_");
    if (params.length > 0) {
      scopes.push({ openBrace, closeBrace, params });
    }
  }
  return scopes;
}

function checkGoTestScope(file, label, line, openBrace, closeBrace, tParams, codeMask, noComments, lineOf, findings) {
  const bodyMask = codeMask.slice(openBrace + 1, closeBrace);
  const inlineSubtests = [];
  let hasExternalRunDelegate = false;

  // Extract inline `t.Run(name, func(...) { ... })` subtests bound to active *testing.T params
  if (tParams.size > 0) {
    const names = [...tParams].map(escapeRegExp).join("|");
    const runRe = new RegExp(`(?<![.\\w])(?:${names})\\.Run\\s*\\(`, "g");
    let rm;
    while ((rm = runRe.exec(bodyMask)) !== null) {
      const absRunStart = openBrace + 1 + rm.index;
      const openParen = codeMask.indexOf("(", absRunStart);
      if (openParen === -1 || openParen >= closeBrace) continue;
      const closeParen = findMatchingDelim(codeMask, openParen, "(", ")");
      if (closeParen === -1 || closeParen > closeBrace) continue;
      const args = splitTopLevelArgs(codeMask, noComments, openParen + 1, closeParen);
      if (args.length < 2) continue;
      const fnArg = args[1];
      const fnRegion = codeMask.slice(fnArg.start, fnArg.end);
      const fnMatch = /\bfunc\s*\(\s*(?:([A-Za-z_]\w*)\s+)?\*testing\.T\s*\)\s*\{/.exec(fnRegion);
      if (fnMatch) {
        const subOpen = fnArg.start + fnMatch.index + fnMatch[0].length - 1;
        const subClose = findMatchingDelim(codeMask, subOpen, "{", "}");
        if (subClose !== -1 && subClose <= closeParen) {
          const subName = args[0].raw.replace(/\s+/g, " ").trim() || "subtest";
          const subParams = new Set(tParams);
          if (fnMatch[1] && fnMatch[1] !== "_") subParams.add(fnMatch[1]);
          inlineSubtests.push({
            name: `${label}/${subName}`,
            line: lineOf(absRunStart),
            openBrace: subOpen,
            closeBrace: subClose,
            tParams: subParams,
          });
          // Jump past this inline subtest so nested t.Run inside it is handled recursively
          runRe.lastIndex = Math.max(runRe.lastIndex, closeParen + 1 - (openBrace + 1));
          continue;
        }
      }
      hasExternalRunDelegate = true;
    }
  }

  for (const sub of inlineSubtests) {
    checkGoTestScope(file, sub.name, sub.line, sub.openBrace, sub.closeBrace, sub.tParams, codeMask, noComments, lineOf, findings);
  }

  if (inlineSubtests.length === 0 && !hasExternalRunDelegate) {
    const hasAssert =
      hasGoTestingCall(bodyMask, tParams, "Error|Errorf|Fatal|Fatalf|Fail|FailNow") ||
      GO_EXTERNAL_ASSERT_RE.test(bodyMask) ||
      hasCheckedGoReflectDeepEqual(bodyMask);
    const hasSkip = hasGoTestingCall(bodyMask, tParams, "Skip|Skipf|SkipNow");
    if (!hasAssert && !hasSkip) {
      findings.push({
        file,
        line,
        rule: "zero-assertion-test",
        message: `Go test "${label}" contains no explicit assertion or t.Error/t.Fatal call.`,
      });
    }
  }
}

function scanGoFile(file, ctx, findings) {
  const { codeMask, noComments, lineOf } = ctx;
  const testingParamScopes = collectGoTestingParamScopes(codeMask);

  // Test functions: func TestXxx(t *testing.T) { ... } and nested t.Run(...) subtests
  const goTestRe = /\bfunc\s+(Test\w+)\s*\(\s*(?:([A-Za-z_]\w*)\s+)?\*testing\.T\s*\)\s*\{/g;
  let m;
  while ((m = goTestRe.exec(codeMask)) !== null) {
    const fnName = m[1];
    const tParams = new Set();
    if (m[2] && m[2] !== "_") tParams.add(m[2]);
    const openBrace = codeMask.indexOf("{", m.index);
    const closeBrace = findMatchingDelim(codeMask, openBrace, "{", "}");
    if (closeBrace === -1) continue;
    checkGoTestScope(file, fnName, lineOf(m.index), openBrace, closeBrace, tParams, codeMask, noComments, lineOf, findings);
  }

  // Tautological assert.Equal(t, x, x) / require.Equal(t, x, x)
  const goEqRe = /\b(?:assert|require)\.Equal\s*\(/g;
  while ((m = goEqRe.exec(codeMask)) !== null) {
    const open = codeMask.indexOf("(", m.index);
    const close = findMatchingDelim(codeMask, open, "(", ")");
    if (close === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, open + 1, close);
    if (args.length >= 3 && isTautologicalPair(args[1].raw, args[2].raw, null, "", -1, { lang: "go" })) {
      findings.push({
        file,
        line: lineOf(m.index),
        rule: "tautological-assertion",
        message: `Tautological Go assertion (${normalizeExpr(args[1].raw, "go")} vs ${normalizeExpr(args[2].raw, "go")}).`,
      });
    }
  }

  // Weak negative HTTP status (scoped to status-bearing expressions; Go `if ...StatusCode == 200` only when block calls bound t.Error/t.Fatal/t.Fail)
  const goNotEqRe = /\b(?:assert|require)\.NotEqual\s*\(/g;
  while ((m = goNotEqRe.exec(codeMask)) !== null) {
    const open = codeMask.indexOf("(", m.index);
    const close = findMatchingDelim(codeMask, open, "(", ")");
    if (close === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, open + 1, close);
    if (args.length >= 3 && isStatusBearingHttpComparison(args[1].masked, args[2].masked, args[1].raw, args[2].raw)) {
      findings.push({
        file,
        line: lineOf(m.index),
        rule: "weak-negative-http-status",
        message: "Weak negative HTTP status check passes 500/unexpected errors; assert exact status.",
      });
    }
  }
  const goIfStatusRe = /\bif\s+([^{\n]+)\{/g;
  while ((m = goIfStatusRe.exec(codeMask)) !== null) {
    const cond = m[1];
    const eq = /^(.+?)\s*==\s*(.+)$/.exec(cond.trim());
    if (!eq || !isStatusBearingHttpComparison(eq[1], eq[2])) continue;
    const openBrace = m.index + m[0].length - 1;
    const closeBrace = findMatchingDelim(codeMask, openBrace, "{", "}");
    if (closeBrace === -1) continue;
    const blockMask = codeMask.slice(openBrace + 1, closeBrace);
    let depth = 0;
    let topLevel = "";
    for (let i = 0; i < blockMask.length; i += 1) {
      const ch = blockMask[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") depth = Math.max(0, depth - 1);
      else if (depth === 0) topLevel += ch;
    }
    const enclosingParams = new Set();
    for (const sc of testingParamScopes) {
      if (m.index > sc.openBrace && m.index < sc.closeBrace) {
        for (const pName of sc.params) enclosingParams.add(pName);
      }
    }
    if (
      hasGoTestingCall(topLevel, enclosingParams, "Error|Errorf|Fatal|Fatalf|Fail|FailNow") ||
      /\b(?:assert|require)\.Fail(?:f|Now)?\s*\(/.test(topLevel)
    ) {
      findings.push({
        file,
        line: lineOf(m.index),
        rule: "weak-negative-http-status",
        message: "Weak negative HTTP status check passes 500/unexpected errors; assert exact status.",
      });
    }
  }

  // Broad wildcard matchers
  const goAnyRe = /\b(?:mock\.Anything|gomock\.Any\s*\(\s*\))\b/g;
  while ((m = goAnyRe.exec(codeMask)) !== null) {
    findings.push({
      file,
      line: lineOf(m.index),
      rule: "broad-wildcard-matcher",
      message: "Overly broad wildcard matcher weakens Go test oracle.",
    });
  }

  // Empty error branch in test (`if err != nil {}` or `if err := ...; err != nil {}`)
  const goEmptyErrRe = /(?:\bif\s+|;\s*)\berr\s*!=\s*nil\s*\{\s*\}/g;
  while ((m = goEmptyErrRe.exec(codeMask)) !== null) {
    findings.push({
      file,
      line: lineOf(m.index),
      rule: "empty-catch-in-test",
      message: "Empty `if err != nil {}` block silently swallows error in test.",
    });
  }
}

function rustEnclosingMatchPanicsOnOk(codeMask, armOffset) {
  let depth = 0;
  let openBrace = -1;
  for (let i = armOffset - 1; i >= 0; i -= 1) {
    const ch = codeMask[i];
    if (ch === "}") depth += 1;
    else if (ch === "{") {
      if (depth === 0) {
        openBrace = i;
        break;
      }
      depth -= 1;
    }
  }
  if (openBrace === -1) return false;
  const closeBrace = findMatchingDelim(codeMask, openBrace, "{", "}");
  if (closeBrace === -1) return false;
  const matchBody = codeMask.slice(openBrace + 1, closeBrace);
  const okRe = /\bOk\s*\(/g;
  let om;
  while ((om = okRe.exec(matchBody)) !== null) {
    const okOpen = matchBody.indexOf("(", om.index);
    const okClose = findMatchingDelim(matchBody, okOpen, "(", ")");
    if (okClose === -1) continue;
    const afterOk = matchBody.slice(okClose + 1);
    const arrowM = /^(?:\s+if\s+[^=>]+)?\s*=>\s*/.exec(afterOk);
    if (!arrowM) continue;
    const rhsStart = okClose + 1 + arrowM[0].length;
    let rhsEnd = matchBody.length;
    if (matchBody[rhsStart] === "{") {
      const bClose = findMatchingDelim(matchBody, rhsStart, "{", "}");
      if (bClose !== -1) rhsEnd = bClose + 1;
    } else {
      let p = 0;
      let b = 0;
      let k = 0;
      for (let j = rhsStart; j < matchBody.length; j += 1) {
        const ch = matchBody[j];
        if (ch === "(") p += 1;
        else if (ch === ")") p = Math.max(0, p - 1);
        else if (ch === "{") b += 1;
        else if (ch === "}") b = Math.max(0, b - 1);
        else if (ch === "[") k += 1;
        else if (ch === "]") k = Math.max(0, k - 1);
        else if (ch === "," && p === 0 && b === 0 && k === 0) {
          rhsEnd = j;
          break;
        }
      }
    }
    const armRhs = matchBody.slice(rhsStart, rhsEnd);
    if (/\b(?:panic|unreachable)\s*!|\bassert!\s*\(\s*false\b/.test(armRhs)) {
      return true;
    }
  }
  return false;
}

function collectRustLeadingAttributes(codeMask, fnKeywordIdx) {
  // Walk backwards past optional modifiers (`pub`, `pub(...)`, `async`, `unsafe`, `const`, `extern "..."`)
  let pos = fnKeywordIdx - 1;
  let changed = true;
  while (changed) {
    changed = false;
    while (pos >= 0 && /\s/.test(codeMask[pos])) pos -= 1;
    if (pos < 0) break;
    if (codeMask[pos] === ")") {
      // Handle `pub(crate)` / `pub(super)`
      let depth = 0;
      let open = -1;
      for (let k = pos; k >= 0; k -= 1) {
        if (codeMask[k] === ")") depth += 1;
        else if (codeMask[k] === "(") {
          depth -= 1;
          if (depth === 0) {
            open = k;
            break;
          }
        }
      }
      if (open !== -1) {
        const before = codeMask.slice(Math.max(0, open - 12), open);
        if (/\bpub\s*$/.test(before)) {
          pos = open - 1;
          while (pos >= 0 && /\s/.test(codeMask[pos])) pos -= 1;
          pos -= 3; // `pub`
          changed = true;
          continue;
        }
      }
    }
    if (codeMask[pos] === '"') {
      // Handle `extern "C"` (blanked string quotes remain in codeMask)
      const qOpen = codeMask.lastIndexOf('"', pos - 1);
      if (qOpen !== -1) {
        const before = codeMask.slice(Math.max(0, qOpen - 12), qOpen);
        if (/\bextern\s*$/.test(before)) {
          pos = qOpen - 1;
          while (pos >= 0 && /\s/.test(codeMask[pos])) pos -= 1;
          pos -= 6; // `extern`
          changed = true;
          continue;
        }
      }
    }
    const modM = /\b(?:pub|async|unsafe|const|extern)$/.exec(codeMask.slice(Math.max(0, pos - 10), pos + 1));
    if (modM) {
      pos -= modM[0].length;
      changed = true;
    }
  }

  // Collect contiguous outer attributes `#[...]` above the function
  const attrs = [];
  let attrStart = fnKeywordIdx;
  while (pos >= 0) {
    while (pos >= 0 && /\s/.test(codeMask[pos])) pos -= 1;
    if (pos < 0 || codeMask[pos] !== "]") break;
    let depth = 0;
    let openBracket = -1;
    for (let k = pos; k >= 0; k -= 1) {
      if (codeMask[k] === "]") depth += 1;
      else if (codeMask[k] === "[") {
        depth -= 1;
        if (depth === 0) {
          openBracket = k;
          break;
        }
      }
    }
    if (openBracket <= 0 || codeMask[openBracket - 1] !== "#") break;
    const start = openBracket - 1;
    attrs.push({ text: codeMask.slice(start, pos + 1), start, end: pos + 1 });
    attrStart = start;
    pos = start - 1;
  }
  attrs.reverse();
  return { attrs, attrStart };
}

function matchingCloseDelim(openCh) {
  if (openCh === "[") return "]";
  if (openCh === "{") return "}";
  return ")";
}

function extractRustFunctions(codeMask) {
  const fns = [];
  const fnRe = /\bfn\s+(\w+)\b/g;
  let m;
  while ((m = fnRe.exec(codeMask)) !== null) {
    const fnName = m[1];
    let scan = m.index + m[0].length;
    while (scan < codeMask.length && /\s/.test(codeMask[scan])) scan += 1;
    // Skip optional generic parameter list `<...>` while ignoring `->` inside Fn(...) -> T bounds
    if (codeMask[scan] === "<") {
      const closeAngle = findMatchingAngle(codeMask, scan);
      if (closeAngle === -1) continue;
      scan = closeAngle + 1;
      while (scan < codeMask.length && /\s/.test(codeMask[scan])) scan += 1;
    }
    if (codeMask[scan] !== "(") continue;
    const closeParen = findMatchingDelim(codeMask, scan, "(", ")");
    if (closeParen === -1) continue;

    // Scan to opening `{` before `;`
    let braceScan = closeParen + 1;
    let openBrace = -1;
    while (braceScan < codeMask.length) {
      const ch = codeMask[braceScan];
      if (ch === "{") {
        openBrace = braceScan;
        break;
      }
      if (ch === ";") break;
      braceScan += 1;
    }
    if (openBrace === -1) continue;
    const closeBrace = findMatchingDelim(codeMask, openBrace, "{", "}");
    if (closeBrace === -1) continue;

    const { attrs, attrStart } = collectRustLeadingAttributes(codeMask, m.index);
    fns.push({
      fnName,
      fnStart: m.index,
      attrStart,
      attrs,
      sigTail: codeMask.slice(closeParen + 1, openBrace),
      openBrace,
      closeBrace,
    });
  }
  return fns;
}

function scanRustFile(file, ctx, findings) {
  const { codeMask, noComments, lineOf } = ctx;
  const rustFns = extractRustFunctions(codeMask);

  // #[test] / #[tokio::test] blocks with full contiguous leading attribute blocks
  for (const fn of rustFns) {
    const testAttr = fn.attrs.find((a) => /^#\[\s*(?:[\w:]+::)?test(?:\s*\(|[\s\]])/.test(a.text));
    if (!testAttr) continue;
    const hasShouldPanic = fn.attrs.some((a) => /^#\[\s*should_panic(?:\s*\(|[\s\]])/.test(a.text));
    const isIgnored = fn.attrs.some((a) => /^#\[\s*ignore(?:\s*=|\s*\(|[\s\]])/.test(a.text));
    if (hasShouldPanic || isIgnored) continue;

    const bodyMask = codeMask.slice(fn.openBrace + 1, fn.closeBrace);
    const retType = fn.sigTail.split(/\bwhere\b/)[0];
    const returnsResult = /->[\s\S]*\b\w*Result\b/.test(retType);
    const signalsResultErr =
      returnsResult &&
      (/(?<=[A-Za-z0-9_\)\]\}])\?(?![A-Za-z_])/.test(bodyMask) || /\bErr\s*\(/.test(bodyMask));

    const hasAssert =
      /\b(?:(?:debug_|prop_)?assert(?:_\w+)?|expect_that|assert_that|panic)!(?=\s*[\(\[\{])/.test(
        bodyMask,
      ) ||
      /\b(?:unwrap_err|expect_err)\b/.test(bodyMask) ||
      signalsResultErr;
    if (!hasAssert) {
      findings.push({
        file,
        line: lineOf(testAttr.start),
        rule: "zero-assertion-test",
        message: `Rust test "${fn.fnName}" contains no explicit assert macro or #[should_panic] oracle.`,
      });
    }
  }

  // Tautological assert_eq!(x, x) / assert_eq![x, x] / assert_eq!{x, x}
  const rsEqRe = /\b(?:(?:debug_|prop_)?assert_eq)!\s*([\(\[\{])/g;
  let m;
  while ((m = rsEqRe.exec(codeMask)) !== null) {
    const open = m.index + m[0].length - 1;
    const close = findMatchingDelim(codeMask, open, m[1], matchingCloseDelim(m[1]));
    if (close === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, open + 1, close);
    if (args.length >= 2 && isTautologicalPair(args[0].raw, args[1].raw, null, "", -1, { lang: "rs" })) {
      findings.push({
        file,
        line: lineOf(m.index),
        rule: "tautological-assertion",
        message: `Tautological assert_eq! (${normalizeExpr(args[0].raw, "rs")} vs ${normalizeExpr(args[1].raw, "rs")}).`,
      });
    }
  }

  // Weak negative HTTP status (scoped to status-bearing expressions with balanced delimiters)
  const rsNotEqRe = /\b(?:(?:debug_|prop_)?assert_ne)!\s*([\(\[\{])/g;
  while ((m = rsNotEqRe.exec(codeMask)) !== null) {
    const open = m.index + m[0].length - 1;
    const close = findMatchingDelim(codeMask, open, m[1], matchingCloseDelim(m[1]));
    if (close === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, open + 1, close);
    if (args.length >= 2 && isStatusBearingHttpComparison(args[0].masked, args[1].masked, args[0].raw, args[1].raw)) {
      findings.push({
        file,
        line: lineOf(m.index),
        rule: "weak-negative-http-status",
        message: "Weak negative HTTP status check passes 500/unexpected errors; assert exact status.",
      });
    }
  }

  // Broad wildcard matches!(expr, _) / matches![expr, _] / matches!{expr, _}
  const rsWildRe = /\bmatches!\s*([\(\[\{])/g;
  while ((m = rsWildRe.exec(codeMask)) !== null) {
    const open = m.index + m[0].length - 1;
    const close = findMatchingDelim(codeMask, open, m[1], matchingCloseDelim(m[1]));
    if (close === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, open + 1, close);
    if (args.length >= 2 && args[1].masked.trim() === "_") {
      findings.push({
        file,
        line: lineOf(m.index),
        rule: "broad-wildcard-matcher",
        message: "Overly broad wildcard matches!(..., _) always evaluates true.",
      });
    }
  }

  // Empty Err(_) / Err(_unused) => {} (skip when enclosing match panics on Ok(...))
  const rsEmptyErrRe = /\bErr\s*\(\s*(?:_|_\w+)\s*\)\s*=>\s*(?:\{\s*\}|\(\s*\))/g;
  while ((m = rsEmptyErrRe.exec(codeMask)) !== null) {
    if (rustEnclosingMatchPanicsOnOk(codeMask, m.index)) continue;
    findings.push({
      file,
      line: lineOf(m.index),
      rule: "empty-catch-in-test",
      message: "Empty Err(...) match arm silently swallows errors in test.",
    });
  }

  // Extract proptest! macro blocks to scope prop_assume! checks per test/proptest! block
  const proptestBlocks = [];
  const proptestRe = /\bproptest!\s*([\{\(\[])/g;
  while ((m = proptestRe.exec(codeMask)) !== null) {
    const open = m.index + m[0].length - 1;
    const openCh = m[1];
    const closeCh = openCh === "{" ? "}" : openCh === "(" ? ")" : "]";
    const close = findMatchingDelim(codeMask, open, openCh, closeCh);
    if (close === -1) continue;
    // Build block-level config text with nested fn bodies blanked out so sibling fns don't leak local configs
    const chars = codeMask.slice(open + 1, close).split("");
    for (const fn of rustFns) {
      if (fn.openBrace > open && fn.closeBrace < close) {
        const relStart = fn.openBrace - (open + 1);
        const relEnd = fn.closeBrace + 1 - (open + 1);
        for (let k = relStart; k < relEnd; k += 1) {
          if (chars[k] !== "\n") chars[k] = " ";
        }
      }
    }
    proptestBlocks.push({ open, close, headerConfigMask: chars.join("") });
  }

  // Unmeasured prop_assume! scoped per enclosing test / proptest! block (advisory lexical heuristic)
  const rsAssumeRe = /\bprop_assume!\s*[\(\[\{]/g;
  while ((m = rsAssumeRe.exec(codeMask)) !== null) {
    const pos = m.index;
    const enclosingFns = rustFns
      .filter((fn) => pos > fn.openBrace && pos < fn.closeBrace)
      .sort((a, b) => a.closeBrace - a.openBrace - (b.closeBrace - b.openBrace));
    const innerFn = enclosingFns[0] ?? null;

    const enclosingProptests = proptestBlocks
      .filter((pb) => pos > pb.open && pos < pb.close)
      .sort((a, b) => a.close - a.open - (b.close - b.open));
    const innerProptest = enclosingProptests[0] ?? null;

    let scopedMask = "";
    if (innerFn) {
      scopedMask += codeMask.slice(innerFn.attrStart, innerFn.closeBrace + 1);
    }
    if (innerProptest) {
      scopedMask += "\n" + innerProptest.headerConfigMask;
    }
    if (!innerFn && !innerProptest) {
      // Fallback to immediately enclosing brace block
      let depth = 0;
      let openBrace = -1;
      for (let i = pos - 1; i >= 0; i -= 1) {
        if (codeMask[i] === "}") depth += 1;
        else if (codeMask[i] === "{") {
          if (depth === 0) {
            openBrace = i;
            break;
          }
          depth -= 1;
        }
      }
      if (openBrace !== -1) {
        const closeBrace = findMatchingDelim(codeMask, openBrace, "{", "}");
        if (closeBrace !== -1) scopedMask = codeMask.slice(openBrace + 1, closeBrace);
      }
    }

    if (!/\b(?:max_global_rejects|max_local_rejects)\b/.test(scopedMask)) {
      findings.push({
        file,
        line: lineOf(pos),
        rule: "unmeasured-pbt-precondition",
        severity: "advisory",
        message:
          "Advisory heuristic: unmeasured prop_assume!() without explicit reject budget configuration; verify runtime discard rate.",
      });
    }
  }
}

function formatTextReport(result) {
  const lines = [];
  if (result.summary.blockingCount === 0 && result.summary.advisoryCount === 0) {
    lines.push(
      `PASS: 0 weak-assertion findings across ${result.scannedFiles.length} scanned file(s).`,
    );
  } else if (result.summary.blockingCount === 0) {
    lines.push(
      `PASS (${result.summary.advisoryCount} advisory heuristic finding(s)) across ${result.scannedFiles.length} scanned file(s):`,
    );
    for (const f of result.findings) {
      lines.push(`  ${f.file}:${f.line} [${f.severity}] [${f.rule}] ${f.message}`);
    }
  } else {
    lines.push(
      `FAIL: ${result.summary.blockingCount} blocking and ${result.summary.advisoryCount} advisory finding(s) across ${result.scannedFiles.length} scanned file(s):`,
    );
    for (const f of result.findings) {
      lines.push(`  ${f.file}:${f.line} [${f.severity}] [${f.rule}] ${f.message}`);
    }
  }
  if (result.unsupportedFiles.length > 0) {
    lines.push(
      `WARN: ${result.unsupportedFiles.length} unsupported file(s) not scanned (supported: ${result.supportedExtensions.join(", ")}):`,
    );
    for (const u of result.unsupportedFiles) {
      lines.push(`  ${u.file} (${u.extension || "no extension"}) — ${u.reason}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function flushAndExit(text, code, stream = process.stdout) {
  process.exitCode = code;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    stream.removeListener("error", onError);
  };
  const onError = () => {
    finish();
  };
  stream.once("error", onError);
  let writeDone = false;
  let needsDrain = false;
  const ok = stream.write(text, "utf8", () => {
    writeDone = true;
    if (!needsDrain) {
      finish();
    }
  });
  if (!ok) {
    needsDrain = true;
    if (writeDone) {
      finish();
    } else {
      stream.once("drain", finish);
    }
  }
}

function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    flushAndExit(`ERROR: ${parsed.error}\nRun with --help for usage.\n`, 2, process.stderr);
    return;
  }
  if (parsed.help) {
    flushAndExit(HELP_TEXT, 0, process.stdout);
    return;
  }
  if (parsed.files.length === 0) {
    flushAndExit("ERROR: No input files specified. Pass --files <paths...>.\n", 2, process.stderr);
    return;
  }

  const collected = collectInputFiles(parsed.files);
  if (collected.error) {
    flushAndExit(`ERROR: ${collected.error}\n`, 2, process.stderr);
    return;
  }

  const scannedFiles = [];
  const unsupportedFiles = [];
  const findings = [];

  for (const item of collected.files) {
    const ext = extname(item.abs).toLowerCase();
    const lang = EXT_TO_LANG.get(ext);
    if (!lang) {
      unsupportedFiles.push({
        file: item.display,
        extension: ext,
        reason: `Extension "${ext || "(none)"}" is outside supported extensions (${SUPPORTED_EXTENSIONS.join(", ")})`,
      });
      continue;
    }

    let raw;
    try {
      raw = readFileSync(item.abs, "utf8");
    } catch (err) {
      flushAndExit(`ERROR: Failed to read ${item.display}: ${err.message}\n`, 2, process.stderr);
      return;
    }

    scannedFiles.push(item.display);
    const ctx = classifySource(raw, lang, { isJsx: ext === ".jsx" || ext === ".tsx" });
    if (lang === "js") scanJsFile(item.display, ctx, findings);
    else if (lang === "py") scanPythonFile(item.display, ctx, findings);
    else if (lang === "go") scanGoFile(item.display, ctx, findings);
    else if (lang === "rs") scanRustFile(item.display, ctx, findings);
  }

  for (const f of findings) {
    if (!f.severity) {
      f.severity = ADVISORY_RULES.has(f.rule) ? "advisory" : "error";
    }
  }

  findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));

  const blockingCount = findings.filter((f) => f.severity !== "advisory").length;
  const advisoryCount = findings.length - blockingCount;

  if (unsupportedFiles.length > 0) {
    process.stderr.write(
      `WARN: ${unsupportedFiles.length} unsupported file(s) skipped (not silently passed): ${unsupportedFiles.map((u) => u.file).join(", ")}\n`,
    );
  }

  const result = {
    ok: blockingCount === 0,
    supportedExtensions: SUPPORTED_EXTENSIONS,
    scannedFiles,
    unsupportedFiles,
    findings,
    summary: {
      scannedCount: scannedFiles.length,
      unsupportedCount: unsupportedFiles.length,
      findingCount: findings.length,
      blockingCount,
      advisoryCount,
    },
  };

  const output =
    parsed.format === "json" ? `${JSON.stringify(result, null, 2)}\n` : formatTextReport(result);
  flushAndExit(output, blockingCount > 0 ? 1 : 0, process.stdout);
}

main();
