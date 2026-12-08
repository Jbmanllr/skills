#!/usr/bin/env node
/**
 * weak-assert-scan.mjs — Deterministic comment- and string-aware scanner for
 * weak test assertions (TOGA zero-assertion tests, weak negative HTTP status
 * checks, broad wildcard matchers, empty catch blocks, tautological assertions,
 * and unmeasured PBT preconditions).
 *
 * Zero dependencies. Node.js >= 22. Non-interactive. No network access.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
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
  broad-wildcard-matcher       [error]    Overly broad wildcard matcher (expect.anything(), toBeDefined(), mock.ANY, /.* /)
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
  for (const raw of rawPaths) {
    const abs = resolve(raw);
    let st;
    try {
      st = statSync(abs);
    } catch {
      return { error: `Input path does not exist or is unreadable: ${raw}`, files: [] };
    }
    if (st.isFile()) {
      expanded.push({ display: raw, abs });
    } else if (st.isDirectory()) {
      const stack = [{ dirAbs: abs, dirDisplay: raw }];
      while (stack.length > 0) {
        const curr = stack.pop();
        const entries = readdirSync(curr.dirAbs, { withFileTypes: true }).sort((a, b) =>
          a.name.localeCompare(b.name),
        );
        for (const entry of entries) {
          if (entry.isDirectory()) {
            if (IGNORED_DIRS.has(entry.name)) continue;
            stack.push({
              dirAbs: join(curr.dirAbs, entry.name),
              dirDisplay: join(curr.dirDisplay, entry.name),
            });
          } else if (entry.isFile()) {
            expanded.push({
              display: join(curr.dirDisplay, entry.name),
              abs: join(curr.dirAbs, entry.name),
            });
          }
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
  if ("(,=:[!&|?{};+-*%^~".includes(prevNonSpace)) return true;
  return false;
}

function classifySource(rawSource, lang) {
  const source = rawSource.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const len = source.length;
  const codeChars = new Array(len);
  const noCommentChars = new Array(len);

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
    const templateBraceStack = [];
    const parenStack = [];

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
            prevNonSpace = "{";
            prevIdent = "";
            break;
          }
          blankString(i);
          i += 1;
        }
        if (i < len && source[i] === "`") {
          i += 1;
          prevNonSpace = "`";
          prevIdent = "";
        }
        continue;
      }
      if (ch === "{" && templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1] += 1;
        prevNonSpace = "{";
        prevIdent = "";
        i += 1;
        continue;
      }
      if (ch === "}" && templateBraceStack.length > 0) {
        const depth = templateBraceStack[templateBraceStack.length - 1];
        if (depth === 0) {
          templateBraceStack.pop();
          i += 1;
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
              prevNonSpace = "{";
              prevIdent = "";
              break;
            }
            blankString(i);
            i += 1;
          }
          if (i < len && source[i] === "`") {
            i += 1;
            prevNonSpace = "`";
            prevIdent = "";
          }
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1] = depth - 1;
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
          prevNonSpace = "/";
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
    while (i < len) {
      const ch = source[i];
      if (ch === "#") {
        while (i < len && source[i] !== "\n") {
          blankComment(i);
          i += 1;
        }
        continue;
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

  return {
    source,
    codeMask: codeChars.join(""),
    noComments: noCommentChars.join(""),
    lineOf: buildLineIndex(source),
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

function normalizeExpr(rawNoComments) {
  let out = "";
  let quote = null;
  let pendingSpace = false;

  for (let i = 0; i < rawNoComments.length; i += 1) {
    const ch = rawNoComments[i];
    if (quote !== null) {
      out += ch;
      if (ch === "\\" && i + 1 < rawNoComments.length) {
        out += rawNoComments[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      if (pendingSpace && out.length > 0 && /[A-Za-z0-9_$]/.test(out[out.length - 1])) {
        out += " ";
      }
      pendingSpace = false;
      quote = ch;
      out += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      pendingSpace = true;
      continue;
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
  }
  return out.trim();
}

const JS_NON_EXPECT_ASSERT_RE =
  /\b(?:assert\s*(?:\(|\.)|assertEquals|assertStrictEquals|assertThrows|assertRejects|assertMatch|assertObjectMatch|assertArrayIncludes|assertExists|assertNotEquals|assertAlmostEquals)\b|\bfail\s*\(|\.(?:should|throws|rejects)\b|\b(?:t\.(?:assert|is|not|deepEqual|notDeepEqual|throws|throwsAsync|truthy|falsy|pass|fail)|fc\.assert)\b/;

function hasJsAssertion(maskedBody) {
  if (JS_NON_EXPECT_ASSERT_RE.test(maskedBody)) return true;
  if (/\bexpect\.(?:assertions|hasAssertions)\s*\(/.test(maskedBody)) return true;
  const expectCallRe = /\bexpect(?:\.(?:soft|poll))?\s*\(/g;
  let m;
  while ((m = expectCallRe.exec(maskedBody)) !== null) {
    const openIdx = maskedBody.indexOf("(", m.index);
    const closeIdx = findMatchingDelim(maskedBody, openIdx, "(", ")");
    if (closeIdx === -1) continue;
    if (/^\s*\.\s*[A-Za-z_$][\w$]*/.test(maskedBody.slice(closeIdx + 1))) {
      return true;
    }
  }
  return false;
}

const JS_PBT_MEASURED_RE = /\b(?:maxSkipsPerRun|fc\.statistics|skipCount)\b/;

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

function extractJsCallbackBlock(codeMask, noComments, lineOf, callStart, openParen, closeParen) {
  const args = splitTopLevelArgs(codeMask, noComments, openParen + 1, closeParen);
  const cbArg = [...args].reverse().find((a) => /=>|\bfunction\b/.test(a.masked));
  if (!cbArg) return null;

  const bodyRegionMasked = codeMask.slice(cbArg.start, cbArg.end);
  let bodyStart = cbArg.start;
  let bodyEnd = cbArg.end;
  const arrowIdx = bodyRegionMasked.indexOf("=>");
  const funcIdx = bodyRegionMasked.indexOf("function");
  const afterSig =
    funcIdx !== -1 && (arrowIdx === -1 || funcIdx < arrowIdx)
      ? bodyRegionMasked.indexOf("{", funcIdx)
      : arrowIdx !== -1
        ? arrowIdx + 2
        : -1;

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

function extractJsTestBlocks(codeMask, noComments, lineOf) {
  const blocks = [];
  const seenBodies = new Set();

  // Standard test/it/Deno.test and node:test t.test(...)
  const testCallRe =
    /(?:^|[^.\w$])((?:test|it)(?:\.(?:only|concurrent|sequential))?|Deno\.test|t\.test(?:\.(?:only|concurrent|sequential))?)\s*\(/g;
  let m;
  while ((m = testCallRe.exec(codeMask)) !== null) {
    const identStart = m.index + m[0].indexOf(m[1]);
    const openParen = codeMask.indexOf("(", identStart);
    if (openParen === -1) continue;
    const closeParen = findMatchingDelim(codeMask, openParen, "(", ")");
    if (closeParen === -1) continue;

    const prefix = codeMask.slice(identStart, openParen);
    if (/\.(?:todo|skip)\s*$/.test(prefix)) continue;

    const blk = extractJsCallbackBlock(codeMask, noComments, lineOf, identStart, openParen, closeParen);
    if (blk) {
      const key = `${blk.bodyStart}:${blk.bodyEnd}`;
      if (!seenBodies.has(key)) {
        seenBodies.add(key);
        blocks.push(blk);
      }
    }
  }

  // Parameterized test.each(...)(name, fn) / it.each(...)(name, fn) / test.each`...`(name, fn)
  const eachCallRe =
    /(?:^|[^.\w$])((?:test|it)(?:\.(?:only|concurrent|sequential))?\.(?:each|for))\s*([(`])/g;
  while ((m = eachCallRe.exec(codeMask)) !== null) {
    const identStart = m.index + m[0].indexOf(m[1]);
    const delim = m[2];
    const firstOpen = m.index + m[0].length - 1;
    const firstClose =
      delim === "("
        ? findMatchingDelim(codeMask, firstOpen, "(", ")")
        : findMatchingTemplateEnd(codeMask, firstOpen);
    if (firstClose === -1) continue;

    let scan = firstClose + 1;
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
  /(?:\b\w*[Ss]tatus\w*\b|\b(?:res|resp|response)\b|http\.Status\w+|StatusCode::\w+|HTTPStatus\.\w+)/;

const HTTP_STATUS_CONST_RE =
  /^(?:http\.Status\w+|StatusCode::\w+|HTTPStatus\.\w+|HttpStatus\.\w+|status\.HTTP_\d+_\w+)$/;

const HTTP_STATUS_VALUE_RE =
  /^(?:[1-5]\d\d|http\.Status\w+|StatusCode::\w+|HTTPStatus\.\w+|HttpStatus\.\w+|status\.HTTP_\d+_\w+)$/;

function isStatusBearingHttpComparison(lhs, rhs) {
  const a = lhs.trim();
  const b = rhs.trim();
  if (!a || !b) return false;
  const aIsCode = HTTP_STATUS_VALUE_RE.test(a);
  const bIsCode = HTTP_STATUS_VALUE_RE.test(b);
  const aIsConst = HTTP_STATUS_CONST_RE.test(a);
  const bIsConst = HTTP_STATUS_CONST_RE.test(b);
  return (
    (bIsCode && (STATUS_BEARING_RE.test(a) || bIsConst)) ||
    (aIsCode && (STATUS_BEARING_RE.test(b) || aIsConst))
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
  const callRe = /(?<![.\w$])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(/g;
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
      else if ((ch === ";" || ch === "\n") && p === 0 && b === 0 && k === 0) {
        rhsEnd = i;
        break;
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

function isTautologicalPair(lhsRaw, rhsRaw, bindings, maskedBody = "", assertStart = -1) {
  const lhs = normalizeExpr(lhsRaw);
  const rhs = normalizeExpr(rhsRaw);
  if (!lhs || !rhs) return false;
  if (lhs === rhs) return true;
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

function scanJsFile(file, ctx, findings) {
  const { codeMask, noComments, lineOf } = ctx;
  const blocks = extractJsTestBlocks(codeMask, noComments, lineOf);

  // 1. Zero-assertion tests + block-scoped alias tautologies & unmeasured PBT preconditions
  for (const blk of blocks) {
    const scanMask = blk.ownMaskedBody ?? blk.maskedBody;
    if (!blk.hasNestedSubtests && !hasJsAssertion(scanMask)) {
      findings.push({
        file,
        line: blk.line,
        rule: "zero-assertion-test",
        message: `Test block (${blk.name}) contains no explicit assertion (TOGA bare-prefix trap).`,
      });
    }

    const bindings = collectJsSingleBindings(scanMask, blk.rawBody);

    // Check expect(lhs).toBe|toEqual|toStrictEqual(rhs) inside block
    const expectRe = /\bexpect\s*\(/g;
    let em;
    while ((em = expectRe.exec(scanMask)) !== null) {
      const openIdx = scanMask.indexOf("(", em.index);
      const closeIdx = findMatchingDelim(scanMask, openIdx, "(", ")");
      if (closeIdx === -1) continue;
      const lhsRaw = blk.rawBody.slice(openIdx + 1, closeIdx);
      const after = scanMask.slice(closeIdx + 1);
      const matcherMatch = /^\s*\.(toBe|toEqual|toStrictEqual)\s*\(/.exec(after);
      if (matcherMatch) {
        const mOpen = closeIdx + 1 + matcherMatch[0].length - 1;
        const mClose = findMatchingDelim(scanMask, mOpen, "(", ")");
        if (mClose !== -1) {
          const rhsRaw = blk.rawBody.slice(mOpen + 1, mClose);
          if (isTautologicalPair(lhsRaw, rhsRaw, bindings, scanMask, em.index)) {
            findings.push({
              file,
              line: lineOf(blk.bodyStart + em.index),
              rule: "tautological-assertion",
              message: `Tautological assertion compares identical expression or call origin (${normalizeExpr(lhsRaw)} vs ${normalizeExpr(rhsRaw)}).`,
            });
          }
        }
      }
    }

    // Check assert.equal / strictEqual / deepEqual / deepStrictEqual inside block
    const assertEqRe = /\bassert\.(?:strict|deep|deepStrict)?[Ee]qual\s*\(/g;
    let am;
    while ((am = assertEqRe.exec(scanMask)) !== null) {
      const openIdx = scanMask.indexOf("(", am.index);
      const closeIdx = findMatchingDelim(scanMask, openIdx, "(", ")");
      if (closeIdx === -1) continue;
      const args = splitTopLevelArgs(scanMask, blk.rawBody, openIdx + 1, closeIdx);
      if (args.length >= 2 && isTautologicalPair(args[0].raw, args[1].raw, bindings, scanMask, am.index)) {
        findings.push({
          file,
          line: lineOf(blk.bodyStart + am.index),
          rule: "tautological-assertion",
          message: `Tautological assertion compares identical expression or call origin (${normalizeExpr(args[0].raw)} vs ${normalizeExpr(args[1].raw)}).`,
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
  const jsExpectHttpRe = /\bexpect(?:\.soft)?\s*\(/g;
  let hm;
  while ((hm = jsExpectHttpRe.exec(codeMask)) !== null) {
    const openIdx = codeMask.indexOf("(", hm.index);
    const closeIdx = findMatchingDelim(codeMask, openIdx, "(", ")");
    if (closeIdx === -1) continue;
    const lhsMask = codeMask.slice(openIdx + 1, closeIdx);
    const after = codeMask.slice(closeIdx + 1);
    const notMatch = /^\s*(?:\.resolves)?\s*\.not\.(?:toBe|toEqual|toStrictEqual)\s*\(/.exec(after);
    if (!notMatch) continue;
    const mOpen = closeIdx + 1 + notMatch[0].length - 1;
    const mClose = findMatchingDelim(codeMask, mOpen, "(", ")");
    if (mClose === -1) continue;
    const rhsMask = codeMask.slice(mOpen + 1, mClose);
    if (isStatusBearingHttpComparison(lhsMask, rhsMask)) {
      pushWeakHttp(hm.index, noComments.slice(hm.index, mClose + 1));
    }
  }

  // assert.notEqual / assert.notStrictEqual(<status-bearing>, <http-code>)
  const jsAssertNotEqRe = /\bassert\.not(?:Strict)?Equal\s*\(/g;
  while ((hm = jsAssertNotEqRe.exec(codeMask)) !== null) {
    const openIdx = codeMask.indexOf("(", hm.index);
    const closeIdx = findMatchingDelim(codeMask, openIdx, "(", ")");
    if (closeIdx === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, openIdx + 1, closeIdx);
    if (args.length >= 2 && isStatusBearingHttpComparison(args[0].masked, args[1].masked)) {
      pushWeakHttp(hm.index, noComments.slice(hm.index, closeIdx + 1));
    }
  }

  // assert(<status-bearing> !== <http-code>) / assert.ok(...)
  const jsAssertCondRe = /\bassert(?:\.ok)?\s*\(/g;
  while ((hm = jsAssertCondRe.exec(codeMask)) !== null) {
    const openIdx = codeMask.indexOf("(", hm.index);
    const closeIdx = findMatchingDelim(codeMask, openIdx, "(", ")");
    if (closeIdx === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, openIdx + 1, closeIdx);
    if (args.length < 1) continue;
    const neq = /^(.+?)\s*!==?\s*(.+)$/.exec(args[0].masked);
    if (neq && isStatusBearingHttpComparison(neq[1], neq[2])) {
      pushWeakHttp(hm.index, noComments.slice(hm.index, closeIdx + 1));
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

function scanPythonFile(file, ctx, findings) {
  const { codeMask, noComments, lineOf } = ctx;
  const linesMask = codeMask.split("\n");
  const linesRaw = noComments.split("\n");

  // Extract `def test_...` blocks by tracking multiline header delimiters, then indentation
  for (let i = 0; i < linesMask.length; i += 1) {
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
      if (trimmed.length === 0) {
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
    const hasAssert =
      /\bassert\b|\bpytest\.(?:raises|warns|fail)\b|\bself\.assert\w+\b|\bassert_\w+\b|\bexpect\s*\(/.test(
        joinedMask,
      );
    const isSkipped =
      /\bpytest\.skip\s*\(/.test(joinedMask) ||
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
      const hasSettingsControl =
        /@\s*(?:hypothesis\.)?settings\s*\(/.test(decoratorMask) &&
        /\bmax_examples\s*=/.test(decoratorMask) &&
        !suppressesFilterCheck;
      if (!hasEventOrTarget && !hasSettingsControl) {
        const assumeEntry = bodyLines.find((b) => /\bassume\s*\(/.test(b.mask));
        findings.push({
          file,
          line: assumeEntry ? assumeEntry.line : i + 1,
          rule: "unmeasured-pbt-precondition",
          severity: "advisory",
          message: `Advisory heuristic: unmeasured assume() in "${fnName}" without event()/target() discard tracking; verify runtime discard rate.`,
        });
      }
    }

    // Python tautological assert x == x using balanced delimiters before top-level comma
    for (const entry of bodyLines) {
      const parsedEq = parsePythonAssertEq(entry.mask, entry.raw);
      if (!parsedEq) continue;
      if (isTautologicalPair(parsedEq.lhsRaw, parsedEq.rhsRaw, null)) {
        findings.push({
          file,
          line: entry.line,
          rule: "tautological-assertion",
          message: `Tautological assertion (${normalizeExpr(parsedEq.lhsRaw)} == ${normalizeExpr(parsedEq.rhsRaw)}).`,
        });
      }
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
    if (assertNeq && isStatusBearingHttpComparison(assertNeq[1], assertNeq[2])) {
      pushPyWeakHttp(idx + 1);
    }
  }
  const pyAssertNotEqRe = /\bassertNotEqual\s*\(/g;
  let m;
  while ((m = pyAssertNotEqRe.exec(codeMask)) !== null) {
    const open = codeMask.indexOf("(", m.index);
    const close = findMatchingDelim(codeMask, open, "(", ")");
    if (close === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, open + 1, close);
    if (args.length >= 2 && isStatusBearingHttpComparison(args[0].masked, args[1].masked)) {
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

function parsePythonAssertEq(lineMask, lineRaw) {
  const head = /^\s*assert\s+/.exec(lineMask);
  if (!head) return null;
  const start = head[0].length;
  let p = 0;
  let b = 0;
  let k = 0;
  let exprEnd = lineMask.length;
  const eqPositions = [];

  for (let i = start; i < lineMask.length; i += 1) {
    const ch = lineMask[i];
    if (ch === "(") p += 1;
    else if (ch === ")") p = Math.max(0, p - 1);
    else if (ch === "[") k += 1;
    else if (ch === "]") k = Math.max(0, k - 1);
    else if (ch === "{") b += 1;
    else if (ch === "}") b = Math.max(0, b - 1);
    else if (p === 0 && b === 0 && k === 0) {
      if (ch === ",") {
        exprEnd = i;
        break;
      }
      if (
        ch === "=" &&
        lineMask[i + 1] === "=" &&
        lineMask[i - 1] !== "=" &&
        lineMask[i - 1] !== "!" &&
        lineMask[i - 1] !== "<" &&
        lineMask[i - 1] !== ">" &&
        lineMask[i + 2] !== "="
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
  for (let i = start; i < exprEnd; i += 1) {
    const ch = lineMask[i];
    if (ch === "(") p += 1;
    else if (ch === ")") p = Math.max(0, p - 1);
    else if (ch === "[") k += 1;
    else if (ch === "]") k = Math.max(0, k - 1);
    else if (ch === "{") b += 1;
    else if (ch === "}") b = Math.max(0, b - 1);
    else if (p === 0 && b === 0 && k === 0) topLevelBool += ch;
  }
  if (/\b(?:and|or)\b/.test(topLevelBool)) return null;

  const lhsRaw = lineRaw.slice(start, eqIdx).trim();
  const rhsRaw = lineRaw.slice(eqIdx + 2, exprEnd).trim();
  if (!lhsRaw || !rhsRaw) return null;
  return { lhsRaw, rhsRaw };
}

const GO_ASSERT_RE =
  /\b(?:[A-Za-z_]\w*\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)|assert\.|require\.|cmp\.Diff|reflect\.DeepEqual)\b/;
const GO_SKIP_RE = /\b[A-Za-z_]\w*\.(?:Skip|Skipf|SkipNow)\s*\(/;

function checkGoTestScope(file, label, line, openBrace, closeBrace, codeMask, noComments, lineOf, findings) {
  const bodyMask = codeMask.slice(openBrace + 1, closeBrace);
  // Extract inline `t.Run(name, func(...) { ... })` subtests directly inside this scope
  const runRe = /\b[A-Za-z_]\w*\.Run\s*\(/g;
  const inlineSubtests = [];
  let hasExternalRunDelegate = false;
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
    const fnMatch = /\bfunc\s*\([^)]*\*testing\.T\s*\)\s*\{/.exec(fnArg.masked);
    if (fnMatch) {
      const subOpen = fnArg.start + fnMatch.index + fnMatch[0].length - 1;
      const subClose = findMatchingDelim(codeMask, subOpen, "{", "}");
      if (subClose !== -1 && subClose <= closeParen) {
        const subName = args[0].raw.replace(/\s+/g, " ").trim() || "subtest";
        inlineSubtests.push({
          name: `${label}/${subName}`,
          line: lineOf(absRunStart),
          openBrace: subOpen,
          closeBrace: subClose,
        });
        // Jump past this inline subtest so nested t.Run inside it is handled recursively
        runRe.lastIndex = Math.max(runRe.lastIndex, closeParen + 1 - (openBrace + 1));
        continue;
      }
    }
    hasExternalRunDelegate = true;
  }

  for (const sub of inlineSubtests) {
    checkGoTestScope(file, sub.name, sub.line, sub.openBrace, sub.closeBrace, codeMask, noComments, lineOf, findings);
  }

  if (inlineSubtests.length === 0 && !hasExternalRunDelegate) {
    if (!GO_ASSERT_RE.test(bodyMask) && !GO_SKIP_RE.test(bodyMask)) {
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

  // Test functions: func TestXxx(t *testing.T) { ... } and nested t.Run(...) subtests
  const goTestRe = /\bfunc\s+(Test\w+)\s*\([^)]*\*testing\.T\s*\)\s*\{/g;
  let m;
  while ((m = goTestRe.exec(codeMask)) !== null) {
    const fnName = m[1];
    const openBrace = codeMask.indexOf("{", m.index);
    const closeBrace = findMatchingDelim(codeMask, openBrace, "{", "}");
    if (closeBrace === -1) continue;
    checkGoTestScope(file, fnName, lineOf(m.index), openBrace, closeBrace, codeMask, noComments, lineOf, findings);
  }

  // Tautological assert.Equal(t, x, x) / require.Equal(t, x, x)
  const goEqRe = /\b(?:assert|require)\.Equal\s*\(/g;
  while ((m = goEqRe.exec(codeMask)) !== null) {
    const open = codeMask.indexOf("(", m.index);
    const close = findMatchingDelim(codeMask, open, "(", ")");
    if (close === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, open + 1, close);
    if (args.length >= 3 && isTautologicalPair(args[1].raw, args[2].raw, null)) {
      findings.push({
        file,
        line: lineOf(m.index),
        rule: "tautological-assertion",
        message: `Tautological Go assertion (${normalizeExpr(args[1].raw)} vs ${normalizeExpr(args[2].raw)}).`,
      });
    }
  }

  // Weak negative HTTP status (scoped to status-bearing expressions; Go `if ...StatusCode == 200` only when block calls t.Error/t.Fatal/t.Fail)
  const goNotEqRe = /\b(?:assert|require)\.NotEqual\s*\(/g;
  while ((m = goNotEqRe.exec(codeMask)) !== null) {
    const open = codeMask.indexOf("(", m.index);
    const close = findMatchingDelim(codeMask, open, "(", ")");
    if (close === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, open + 1, close);
    if (args.length >= 3 && isStatusBearingHttpComparison(args[1].masked, args[2].masked)) {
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
    if (/\b(?:[A-Za-z_]\w*\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)|(?:assert|require)\.Fail(?:f|Now)?)\s*\(/.test(topLevel)) {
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

function extractRustFunctions(codeMask) {
  const fns = [];
  const fnRe = /\bfn\s+(\w+)\b/g;
  let m;
  while ((m = fnRe.exec(codeMask)) !== null) {
    const fnName = m[1];
    let scan = m.index + m[0].length;
    while (scan < codeMask.length && /\s/.test(codeMask[scan])) scan += 1;
    // Skip optional generic parameter list `<...>`
    if (codeMask[scan] === "<") {
      const closeAngle = findMatchingDelim(codeMask, scan, "<", ">");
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
    const hasAssert =
      /\b(?:assert|assert_eq|assert_ne|assert_matches|debug_assert\w*|prop_assert\w*|panic)!(?=\s*[\(\[\{])/.test(
        bodyMask,
      ) || /\b(?:unwrap_err|expect_err)\b/.test(bodyMask);
    if (!hasAssert) {
      findings.push({
        file,
        line: lineOf(testAttr.start),
        rule: "zero-assertion-test",
        message: `Rust test "${fn.fnName}" contains no explicit assert macro or #[should_panic] oracle.`,
      });
    }
  }

  // Tautological assert_eq!(x, x)
  const rsEqRe = /\bassert_eq!\s*\(/g;
  let m;
  while ((m = rsEqRe.exec(codeMask)) !== null) {
    const open = codeMask.indexOf("(", m.index);
    const close = findMatchingDelim(codeMask, open, "(", ")");
    if (close === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, open + 1, close);
    if (args.length >= 2 && isTautologicalPair(args[0].raw, args[1].raw, null)) {
      findings.push({
        file,
        line: lineOf(m.index),
        rule: "tautological-assertion",
        message: `Tautological assert_eq! (${normalizeExpr(args[0].raw)} vs ${normalizeExpr(args[1].raw)}).`,
      });
    }
  }

  // Weak negative HTTP status (scoped to status-bearing expressions with balanced parens)
  const rsNotEqRe = /\bassert_ne!\s*\(/g;
  while ((m = rsNotEqRe.exec(codeMask)) !== null) {
    const open = codeMask.indexOf("(", m.index);
    const close = findMatchingDelim(codeMask, open, "(", ")");
    if (close === -1) continue;
    const args = splitTopLevelArgs(codeMask, noComments, open + 1, close);
    if (args.length >= 2 && isStatusBearingHttpComparison(args[0].masked, args[1].masked)) {
      findings.push({
        file,
        line: lineOf(m.index),
        rule: "weak-negative-http-status",
        message: "Weak negative HTTP status check passes 500/unexpected errors; assert exact status.",
      });
    }
  }

  // Broad wildcard matches!(expr, _) with balanced delimiters
  const rsWildRe = /\bmatches!\s*\(/g;
  while ((m = rsWildRe.exec(codeMask)) !== null) {
    const open = codeMask.indexOf("(", m.index);
    const close = findMatchingDelim(codeMask, open, "(", ")");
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
  const rsAssumeRe = /\bprop_assume!\s*\(/g;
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
  if (parsed.files.length === 0) {
    process.stderr.write("ERROR: No input files specified. Pass --files <paths...>.\n");
    process.exit(2);
  }

  const collected = collectInputFiles(parsed.files);
  if (collected.error) {
    process.stderr.write(`ERROR: ${collected.error}\n`);
    process.exit(2);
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
      process.stderr.write(`ERROR: Failed to read ${item.display}: ${err.message}\n`);
      process.exit(2);
    }

    scannedFiles.push(item.display);
    const ctx = classifySource(raw, lang);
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

  if (parsed.format === "json") {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(formatTextReport(result));
  }

  process.exit(blockingCount > 0 ? 1 : 0);
}

main();
