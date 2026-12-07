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

const HELP_TEXT = `Usage: node weak-assert-scan.mjs --files <paths...> [--format json|text] [--help]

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
  weak-negative-http-status    [error]    Weak negative status check (e.g. not.toBe(200), notEqual(..., 200), != 200)
  broad-wildcard-matcher       [error]    Overly broad wildcard matcher (expect.anything(), toBeDefined(), mock.ANY, /.* /)
  empty-catch-in-test          [error]    Empty catch/except block swallowing errors inside a test
  tautological-assertion       [error]    Identical-side or identical-call-alias assertion (expect(x).toBe(x))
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

function canStartJsRegex(prevNonSpace) {
  if (!prevNonSpace) return true;
  if ("(,=:[!&|?{};+-*%^~<>".includes(prevNonSpace)) return true;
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
    const templateBraceStack = [];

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
            break;
          }
          blankString(i);
          i += 1;
        }
        if (i < len && source[i] === "`") {
          i += 1;
          prevNonSpace = "`";
        }
        continue;
      }
      if (ch === "{" && templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1] += 1;
        prevNonSpace = "{";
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
              break;
            }
            blankString(i);
            i += 1;
          }
          if (i < len && source[i] === "`") {
            i += 1;
            prevNonSpace = "`";
          }
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1] = depth - 1;
        prevNonSpace = "}";
        i += 1;
        continue;
      }
      if (ch === "/" && next !== "/" && next !== "*" && canStartJsRegex(prevNonSpace)) {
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
          continue;
        }
      }

      if (!/\s/.test(ch)) prevNonSpace = ch;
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
      // Distinguish Rust char literal from lifetime ('a / 'static)
      if (ch === "'") {
        if (source[i + 1] === "\\") {
          let j = i + 2;
          while (j < len && source[j] !== "'" && source[j] !== "\n" && j - i <= 12) {
            j += 1;
          }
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

const JS_ASSERT_RE =
  /\b(?:expect|assert|assertEquals|assertStrictEquals|assertThrows|assertRejects|assertMatch|assertObjectMatch|assertArrayIncludes|should|fail|rejects|throws)\b|\b(?:t\.(?:assert|is|not|deepEqual|notDeepEqual|throws|throwsAsync|truthy|falsy|pass|fail)|fc\.assert)\b/;

const JS_PBT_MEASURED_RE =
  /\b(?:maxSkipsPerRun|statistics|fc\.statistics|skipCount|endOnFailure|verbose|collect|classify)\b/;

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

function extractJsTestBlocks(codeMask, noComments, lineOf) {
  const blocks = [];
  const testCallRe = /(?:^|[^.\w$])(?:(?:test|it)(?:\.(?:only|concurrent|sequential))?|Deno\.test)\s*\(/g;
  let m;
  while ((m = testCallRe.exec(codeMask)) !== null) {
    const openParen = codeMask.indexOf("(", m.index);
    if (openParen === -1) continue;
    const closeParen = findMatchingDelim(codeMask, openParen, "(", ")");
    if (closeParen === -1) continue;

    // Skip .todo() or .skip() declarations with no active callback
    const prefix = codeMask.slice(m.index, openParen);
    if (/\.(?:todo|skip)\s*$/.test(prefix)) continue;

    const args = splitTopLevelArgs(codeMask, noComments, openParen + 1, closeParen);
    const cbArg = [...args].reverse().find((a) => /=>|\bfunction\b/.test(a.masked));
    if (!cbArg) continue;

    // Locate body inside callback argument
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

    const nameArg = formatJsTestName(args, cbArg);
    blocks.push({
      name: nameArg,
      line: lineOf(openParen),
      bodyStart,
      bodyEnd,
      maskedBody: codeMask.slice(bodyStart, bodyEnd),
      rawBody: noComments.slice(bodyStart, bodyEnd),
    });
  }
  return blocks;
}

function collectJsSingleBindings(maskedBody, rawBody) {
  const bindings = new Map();
  const counts = new Map();
  const declRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g;
  let m;
  while ((m = declRe.exec(maskedBody)) !== null) {
    const id = m[1];
    const rhsStart = m.index + m[0].length;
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
    const maskedRhs = maskedBody.slice(rhsStart, rhsEnd);
    const normRhs = normalizeExpr(rawBody.slice(rhsStart, rhsEnd));
    counts.set(id, (counts.get(id) ?? 0) + 1);
    if (normRhs && (maskedRhs.includes("(") || /[+\-*/%]/.test(maskedRhs))) {
      bindings.set(id, normRhs);
    } else {
      bindings.delete(id);
    }
  }
  // Drop any variable that appears in a reassignment (`id = ...`, compound assignment, or `++`/`--`)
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
    const matches = maskedBody.match(assignRe);
    if (matches && matches.length >= 1) {
      bindings.delete(id);
    }
  }
  return bindings;
}

function isTautologicalPair(lhsRaw, rhsRaw, bindings) {
  const lhs = normalizeExpr(lhsRaw);
  const rhs = normalizeExpr(rhsRaw);
  if (!lhs || !rhs) return false;
  if (lhs === rhs) return true;
  if (bindings) {
    const lhsAliased = bindings.has(lhs);
    const rhsAliased = bindings.has(rhs);
    if (lhsAliased || rhsAliased) {
      const resolvedLhs = bindings.get(lhs) ?? lhs;
      const resolvedRhs = bindings.get(rhs) ?? rhs;
      if (resolvedLhs === resolvedRhs) {
        return true;
      }
    }
  }
  return false;
}

function scanJsFile(file, ctx, findings) {
  const { codeMask, noComments, lineOf } = ctx;
  const blocks = extractJsTestBlocks(codeMask, noComments, lineOf);

  // 1. Zero-assertion tests + block-scoped alias tautologies & unmeasured PBT preconditions
  for (const blk of blocks) {
    if (!JS_ASSERT_RE.test(blk.maskedBody)) {
      findings.push({
        file,
        line: blk.line,
        rule: "zero-assertion-test",
        message: `Test block (${blk.name}) contains no explicit assertion (TOGA bare-prefix trap).`,
      });
    }

    const bindings = collectJsSingleBindings(blk.maskedBody, blk.rawBody);

    // Check expect(lhs).toBe|toEqual|toStrictEqual(rhs) inside block
    const expectRe = /\bexpect\s*\(/g;
    let em;
    while ((em = expectRe.exec(blk.maskedBody)) !== null) {
      const openIdx = blk.maskedBody.indexOf("(", em.index);
      const closeIdx = findMatchingDelim(blk.maskedBody, openIdx, "(", ")");
      if (closeIdx === -1) continue;
      const lhsRaw = blk.rawBody.slice(openIdx + 1, closeIdx);
      const after = blk.maskedBody.slice(closeIdx + 1);
      const matcherMatch = /^\s*\.(toBe|toEqual|toStrictEqual)\s*\(/.exec(after);
      if (matcherMatch) {
        const mOpen = closeIdx + 1 + matcherMatch[0].length - 1;
        const mClose = findMatchingDelim(blk.maskedBody, mOpen, "(", ")");
        if (mClose !== -1) {
          const rhsRaw = blk.rawBody.slice(mOpen + 1, mClose);
          if (isTautologicalPair(lhsRaw, rhsRaw, bindings)) {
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
    while ((am = assertEqRe.exec(blk.maskedBody)) !== null) {
      const openIdx = blk.maskedBody.indexOf("(", am.index);
      const closeIdx = findMatchingDelim(blk.maskedBody, openIdx, "(", ")");
      if (closeIdx === -1) continue;
      const args = splitTopLevelArgs(blk.maskedBody, blk.rawBody, openIdx + 1, closeIdx);
      if (args.length >= 2 && isTautologicalPair(args[0].raw, args[1].raw, bindings)) {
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
    while ((pm = preRe.exec(blk.maskedBody)) !== null) {
      if (!JS_PBT_MEASURED_RE.test(blk.maskedBody)) {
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

  // 2. Weak negative HTTP status checks
  const weakHttpPatterns = [
    /\.not\.(?:toBe|toEqual|toStrictEqual)\s*\(\s*(?:200|201|204)\s*\)/g,
    /\bexpect\s*\([^)]*(?:status|statusCode|code)[^)]*\)\s*\.not\.(?:toBe|toEqual|toStrictEqual)\s*\(\s*[1-5]\d\d\s*\)/g,
    /\bassert\.not(?:Strict)?Equal\s*\([^,)]+,\s*(?:200|201|204)\s*\)/g,
    /\bassert\s*\([^)]*(?:status|statusCode|code)[^)]*!==?\s*(?:200|201|204)\s*\)/g,
  ];
  const seenHttpLines = new Set();
  for (const re of weakHttpPatterns) {
    let m;
    while ((m = re.exec(codeMask)) !== null) {
      const line = lineOf(m.index);
      if (seenHttpLines.has(line)) continue;
      seenHttpLines.add(line);
      findings.push({
        file,
        line,
        rule: "weak-negative-http-status",
        message: `Weak negative status assertion ("${noComments.slice(m.index, m.index + m[0].length).trim()}") passes 500/unexpected errors; assert the exact expected status code.`,
      });
    }
  }

  // 3. Broad wildcard matchers
  const wildcardPatterns = [
    { re: /\bexpect\.anything\s*\(\s*\)/g, label: "expect.anything()" },
    { re: /\bexpect\.any\s*\(\s*(?:Object|Function|Array)\s*\)/g, label: "expect.any(Object|Function|Array)" },
    { re: /\.(?:toBeDefined|toBeTruthy)\s*\(\s*\)/g, label: "toBeDefined()/toBeTruthy()" },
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

function scanPythonFile(file, ctx, findings) {
  const { codeMask, noComments, lineOf } = ctx;
  const linesMask = codeMask.split("\n");
  const linesRaw = noComments.split("\n");

  // Extract `def test_...` blocks by indentation
  for (let i = 0; i < linesMask.length; i += 1) {
    const defMatch = /^([ \t]*)(?:async\s+)?def\s+(test_\w+)\s*\(/.exec(linesMask[i]);
    if (!defMatch) continue;
    const baseIndent = defMatch[1].length;
    const fnName = defMatch[2];
    const bodyLinesMask = [];
    const bodyLinesRaw = [];
    let j = i + 1;
    while (j < linesMask.length) {
      const lineM = linesMask[j];
      const trimmed = lineM.trim();
      if (trimmed.length === 0) {
        bodyLinesMask.push(lineM);
        bodyLinesRaw.push(linesRaw[j]);
        j += 1;
        continue;
      }
      const indent = /^([ \t]*)/.exec(lineM)[1].length;
      if (indent <= baseIndent) break;
      bodyLinesMask.push(lineM);
      bodyLinesRaw.push(linesRaw[j]);
      j += 1;
    }

    const joinedMask = bodyLinesMask.join("\n");
    const joinedRaw = bodyLinesRaw.join("\n");
    const hasAssert =
      /\bassert\b|\bpytest\.(?:raises|warns|fail)\b|\bself\.assert\w+\b|\bassert_\w+\b|\bexpect\s*\(/.test(
        joinedMask,
      );
    const isSkipped = /\bpytest\.skip\s*\(/.test(joinedMask);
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
      const hasMeasure = /\b(?:event|target|note|HealthCheck|max_examples)\b/.test(joinedMask);
      if (!hasMeasure) {
        const relLine = bodyLinesMask.findIndex((l) => /\bassume\s*\(/.test(l));
        findings.push({
          file,
          line: i + 2 + Math.max(0, relLine),
          rule: "unmeasured-pbt-precondition",
          severity: "advisory",
          message: `Advisory heuristic: unmeasured assume() in "${fnName}" without event()/target() discard tracking; verify runtime discard rate.`,
        });
      }
    }

    // Python tautological assert x == x (match syntax on masked code, compare unmasked operands)
    for (let k = 0; k < bodyLinesMask.length; k += 1) {
      const eqM = /^\s*assert\s+(.+?)\s*==\s*(.+?)(?:,|$)/d.exec(bodyLinesMask[k]);
      if (!eqM || !eqM.indices) continue;
      const lhsRaw = bodyLinesRaw[k].slice(eqM.indices[1][0], eqM.indices[1][1]);
      const rhsRaw = bodyLinesRaw[k].slice(eqM.indices[2][0], eqM.indices[2][1]);
      if (isTautologicalPair(lhsRaw, rhsRaw, null)) {
        findings.push({
          file,
          line: i + 2 + k,
          rule: "tautological-assertion",
          message: `Tautological assertion (${normalizeExpr(lhsRaw)} == ${normalizeExpr(rhsRaw)}).`,
        });
      }
    }
  }

  // Weak negative HTTP status
  const pyHttpRe = /\bassert\s+[^\n]*(?:status|status_code|code)[^\n]*!=\s*[1-5]\d\d\b|\bassert\s+[^\n]*!=\s*200\b|\bassertNotEqual\s*\([^,)]+,\s*200\s*\)/g;
  let m;
  while ((m = pyHttpRe.exec(codeMask)) !== null) {
    findings.push({
      file,
      line: lineOf(m.index),
      rule: "weak-negative-http-status",
      message: "Weak negative status assertion passes unexpected error codes; assert exact expected status.",
    });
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
  const pyExceptRe = /\bexcept(?:\s+[^:\n]+)?:\s*(?:\n[ \t]+)?(?:pass|\.\.\.)\b/g;
  while ((m = pyExceptRe.exec(codeMask)) !== null) {
    findings.push({
      file,
      line: lineOf(m.index),
      rule: "empty-catch-in-test",
      message: "Empty except block (pass/...) inside test silently swallows exceptions.",
    });
  }
}

function scanGoFile(file, ctx, findings) {
  const { codeMask, noComments, lineOf } = ctx;

  // Test functions: func TestXxx(t *testing.T) { ... }
  const goTestRe = /\bfunc\s+(Test\w+)\s*\([^)]*\*testing\.T\s*\)\s*\{/g;
  let m;
  while ((m = goTestRe.exec(codeMask)) !== null) {
    const fnName = m[1];
    const openBrace = codeMask.indexOf("{", m.index);
    const closeBrace = findMatchingDelim(codeMask, openBrace, "{", "}");
    if (closeBrace === -1) continue;
    const bodyMask = codeMask.slice(openBrace + 1, closeBrace);
    const hasAssert =
      /\b(?:t\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow|Run)|assert\.|require\.|cmp\.Diff|reflect\.DeepEqual)\b/.test(
        bodyMask,
      );
    if (!hasAssert) {
      findings.push({
        file,
        line: lineOf(m.index),
        rule: "zero-assertion-test",
        message: `Go test "${fnName}" contains no explicit assertion or t.Error/t.Fatal call.`,
      });
    }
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

  // Weak negative HTTP status
  const goHttpRe = /\b(?:assert|require)\.NotEqual\s*\([^)]*,\s*200\b|\bif\s+[^\n]*StatusCode\s*==\s*200\b/g;
  while ((m = goHttpRe.exec(codeMask)) !== null) {
    findings.push({
      file,
      line: lineOf(m.index),
      rule: "weak-negative-http-status",
      message: "Weak negative HTTP 200 check passes 500/unexpected errors; assert exact status.",
    });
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

  // Empty error branch in test
  const goEmptyErrRe = /\bif\s+err\s*!=\s*nil\s*\{\s*\}/g;
  while ((m = goEmptyErrRe.exec(codeMask)) !== null) {
    findings.push({
      file,
      line: lineOf(m.index),
      rule: "empty-catch-in-test",
      message: "Empty `if err != nil {}` block silently swallows error in test.",
    });
  }
}

function scanRustFile(file, ctx, findings) {
  const { codeMask, noComments, lineOf } = ctx;

  // #[test] / #[tokio::test] blocks
  const rsTestRe = /#\[\s*(?:[\w:]+::)?test(?:\([^)]*\))?\s*\]([\s\S]{0,240}?)\b(?:async\s+)?fn\s+(\w+)\s*\([^)]*\)[^{;]*\{/g;
  let m;
  while ((m = rsTestRe.exec(codeMask)) !== null) {
    const attrsBetween = m[1] ?? "";
    const fnName = m[2];
    const openBrace = m.index + m[0].length - 1;
    const closeBrace = findMatchingDelim(codeMask, openBrace, "{", "}");
    if (closeBrace === -1) continue;
    const bodyMask = codeMask.slice(openBrace + 1, closeBrace);
    const hasShouldPanic = /#\[\s*should_panic\b/.test(attrsBetween);
    const hasAssert =
      hasShouldPanic ||
      /\b(?:assert|assert_eq|assert_ne|assert_matches|debug_assert\w*|prop_assert\w*|panic)!(?=\s*[\(\[\{])/.test(
        bodyMask,
      ) ||
      /\b(?:unwrap_err|expect_err)\b/.test(bodyMask);
    if (!hasAssert) {
      findings.push({
        file,
        line: lineOf(m.index),
        rule: "zero-assertion-test",
        message: `Rust test "${fnName}" contains no explicit assert macro or #[should_panic] oracle.`,
      });
    }
  }

  // Tautological assert_eq!(x, x)
  const rsEqRe = /\bassert_eq!\s*\(/g;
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

  // Weak negative HTTP status
  const rsHttpRe = /\bassert_ne!\s*\([^)]*,\s*(?:200|StatusCode::OK)\b/g;
  while ((m = rsHttpRe.exec(codeMask)) !== null) {
    findings.push({
      file,
      line: lineOf(m.index),
      rule: "weak-negative-http-status",
      message: "Weak negative HTTP 200 check passes 500/unexpected errors; assert exact status.",
    });
  }

  // Broad wildcard matches!(x, _)
  const rsWildRe = /\bmatches!\s*\([^,]+,\s*_\s*\)/g;
  while ((m = rsWildRe.exec(codeMask)) !== null) {
    findings.push({
      file,
      line: lineOf(m.index),
      rule: "broad-wildcard-matcher",
      message: "Overly broad wildcard matches!(..., _) always evaluates true.",
    });
  }

  // Empty Err(_) => {}
  const rsEmptyErrRe = /\bErr\s*\([^)]*\)\s*=>\s*(?:\{\s*\}|\(\s*\))/g;
  while ((m = rsEmptyErrRe.exec(codeMask)) !== null) {
    findings.push({
      file,
      line: lineOf(m.index),
      rule: "empty-catch-in-test",
      message: "Empty Err(...) match arm silently swallows errors in test.",
    });
  }

  // Unmeasured prop_assume! (advisory lexical heuristic)
  const rsAssumeRe = /\bprop_assume!\s*\(/g;
  while ((m = rsAssumeRe.exec(codeMask)) !== null) {
    if (!/\b(?:max_global_rejects|max_local_rejects)\b/.test(codeMask)) {
      findings.push({
        file,
        line: lineOf(m.index),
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
