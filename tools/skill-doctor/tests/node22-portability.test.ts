import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));

type TokenKind = "ident" | "number" | "string" | "regex" | "punct" | "newline";

interface Token {
  readonly kind: TokenKind;
  readonly value: string;
  readonly line: number;
}

interface Violation {
  readonly file: string;
  readonly line: number;
  readonly rule: "node22/no-inline-regex-modifier" | "node22/no-node24-api" | "node22/no-explicit-resource-using";
  readonly detail: string;
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "in",
  "instanceof",
  "typeof",
  "void",
  "delete",
  "of",
  "new",
  "await",
  "yield",
  "else",
  "do",
  "export",
  "default",
]);

const REGEX_PRECEDING_PUNCTS = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "?",
  "=",
  "!",
  "&",
  "|",
  "^",
  "~",
  "+",
  "-",
  "*",
  "/",
  "%",
  "<",
  ">",
  "=>",
  "&&",
  "||",
  "??",
]);

const CONTROL_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);

const NODE24_DOTTED_APIS: ReadonlyArray<readonly [string, string]> = [
  ["RegExp", "escape"],
  ["Error", "isError"],
  ["Math", "f16round"],
  ["Uint8Array", "fromBase64"],
  ["Uint8Array", "fromHex"],
];

const NODE24_STANDALONE_GLOBALS = new Set(["Float16Array", "SuppressedError", "URLPattern"]);

const DECL_KEYWORDS_BEFORE_IDENT = new Set([
  "function",
  "class",
  "const",
  "let",
  "var",
  "type",
  "interface",
  "enum",
]);

function isIdentStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$";
}

function isIdentContinue(ch: string): boolean {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function tokenizeJsTs(source: string): Token[] {
  const tokens: Token[] = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  let lastNonNewline: Token | null = null;
  const getLastNonNewline = (): Token | null => lastNonNewline;
  let prevKeywordBeforeParen = false;
  const parenIsControl: boolean[] = [];
  // Track nested template `${ ... }` brace depths so closing `}` resumes template lexing.
  const templateBraceDepths: number[] = [];

  const pushToken = (kind: TokenKind, value: string, tokLine: number): void => {
    const tok: Token = { kind, value, line: tokLine };
    tokens.push(tok);
    if (kind !== "newline") {
      lastNonNewline = tok;
    }
  };

  const canStartRegex = (): boolean => {
    if (!lastNonNewline) return true;
    if (lastNonNewline.kind === "ident") {
      return REGEX_PRECEDING_KEYWORDS.has(lastNonNewline.value);
    }
    if (lastNonNewline.kind === "punct") {
      if (lastNonNewline.value === ")") {
        return prevKeywordBeforeParen;
      }
      return REGEX_PRECEDING_PUNCTS.has(lastNonNewline.value);
    }
    return false;
  };

  const readTemplateSegment = (startIdx: number): number => {
    let idx = startIdx;
    while (idx < len) {
      const c = source[idx] ?? "";
      if (c === "\\") {
        if (source[idx + 1] === "\n") line += 1;
        idx += 2;
        continue;
      }
      if (c === "\n") {
        line += 1;
        idx += 1;
        continue;
      }
      if (c === "`") {
        pushToken("string", "`...`", line);
        return idx + 1;
      }
      if (c === "$" && source[idx + 1] === "{") {
        templateBraceDepths.push(0);
        pushToken("punct", "${", line);
        return idx + 2;
      }
      idx += 1;
    }
    return idx;
  };

  while (i < len) {
    const ch = source[i] ?? "";
    const next = source[i + 1] ?? "";

    // Hashbang on line 1
    if (i === 0 && ch === "#" && next === "!") {
      while (i < len && source[i] !== "\n") i += 1;
      continue;
    }

    if (ch === "\n") {
      pushToken("newline", "\n", line);
      line += 1;
      i += 1;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\v") {
      i += 1;
      continue;
    }

    // Line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && source[i] !== "\n") i += 1;
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") {
          pushToken("newline", "\n", line);
          line += 1;
        }
        i += 1;
      }
      i += 2;
      continue;
    }

    // String literal ('...' or "...")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const startLine = line;
      const start = i;
      i += 1;
      while (i < len && source[i] !== quote) {
        if (source[i] === "\\") {
          if (source[i + 1] === "\n") line += 1;
          i += 2;
          continue;
        }
        if (source[i] === "\n") {
          line += 1;
          break;
        }
        i += 1;
      }
      if (i < len && source[i] === quote) i += 1;
      pushToken("string", source.slice(start, i), startLine);
      continue;
    }

    // Template literal
    if (ch === "`") {
      i = readTemplateSegment(i + 1);
      continue;
    }

    // Regex literal vs division operator
    if (ch === "/" && canStartRegex()) {
      const startLine = line;
      let idx = i + 1;
      let inClass = false;
      let closed = false;
      while (idx < len) {
        const c = source[idx] ?? "";
        if (c === "\n" || c === "\r") break;
        if (c === "\\") {
          idx += 2;
          continue;
        }
        if (c === "[") {
          inClass = true;
          idx += 1;
          continue;
        }
        if (c === "]") {
          inClass = false;
          idx += 1;
          continue;
        }
        if (c === "/" && !inClass) {
          closed = true;
          idx += 1;
          while (idx < len && /[a-z]/i.test(source[idx] ?? "")) idx += 1;
          break;
        }
        idx += 1;
      }
      if (closed) {
        pushToken("regex", source.slice(i, idx), startLine);
        i = idx;
        continue;
      }
    }

    // Identifier
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentContinue(source[i] ?? "")) i += 1;
      pushToken("ident", source.slice(start, i), line);
      continue;
    }

    // Number literal
    if (ch >= "0" && ch <= "9") {
      const start = i;
      i += 1;
      while (i < len && /[0-9a-fA-FxXoObBn._]/.test(source[i] ?? "")) i += 1;
      pushToken("number", source.slice(start, i), line);
      continue;
    }

    // Braces inside template `${ ... }`
    if (ch === "{" && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1]! += 1;
      pushToken("punct", "{", line);
      i += 1;
      continue;
    }
    if (ch === "}" && templateBraceDepths.length > 0) {
      const depth = templateBraceDepths[templateBraceDepths.length - 1]!;
      if (depth === 0) {
        templateBraceDepths.pop();
        pushToken("punct", "}", line);
        i = readTemplateSegment(i + 1);
        continue;
      }
      templateBraceDepths[templateBraceDepths.length - 1] = depth - 1;
      pushToken("punct", "}", line);
      i += 1;
      continue;
    }

    // Track `if (...)` / `while (...)` / `for (...)` control parens for regex-after-`)` disambiguation
    if (ch === "(") {
      const prevTok = getLastNonNewline();
      const isCtrl = prevTok !== null && prevTok.kind === "ident" && CONTROL_PAREN_KEYWORDS.has(prevTok.value);
      parenIsControl.push(isCtrl);
      pushToken("punct", "(", line);
      i += 1;
      continue;
    }
    if (ch === ")") {
      prevKeywordBeforeParen = parenIsControl.pop() ?? false;
      pushToken("punct", ")", line);
      i += 1;
      continue;
    }

    // Multi-char operators relevant to regex disambiguation / arrows
    const two = ch + next;
    if (two === "=>" || two === "&&" || two === "||" || two === "??" || two === "==" || two === "!=" || two === "<=" || two === ">=") {
      pushToken("punct", two, line);
      i += 2;
      continue;
    }

    pushToken("punct", ch, line);
    i += 1;
  }

  return tokens;
}

function unescapeStringLiteral(rawToken: string): string {
  if (rawToken.length < 2) return "";
  const inner = rawToken.slice(1, -1);
  let out = "";
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i] ?? "";
    if (ch === "\\" && i + 1 < inner.length) {
      const next = inner[i + 1] ?? "";
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else out += next;
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

function extractRegexBody(rawRegexToken: string): string {
  const lastSlash = rawRegexToken.lastIndexOf("/");
  if (lastSlash <= 0) return "";
  return rawRegexToken.slice(1, lastSlash);
}

function hasInlineRegexModifier(pattern: string): boolean {
  let inClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i] ?? "";
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      continue;
    }
    if (ch === "]") {
      inClass = false;
      continue;
    }
    if (!inClass && ch === "(" && pattern[i + 1] === "?") {
      let j = i + 2;
      let sawFlag = false;
      while (j < pattern.length && /[ims-]/.test(pattern[j] ?? "")) {
        sawFlag = true;
        j += 1;
      }
      if (sawFlag && pattern[j] === ":") {
        return true;
      }
    }
  }
  return false;
}

export function scanNode22Portability(source: string, fileLabel: string): Violation[] {
  const tokens = tokenizeJsTs(source);
  const violations: Violation[] = [];

  const prevNonNewline = (idx: number): Token | null => {
    for (let k = idx - 1; k >= 0; k -= 1) {
      if (tokens[k]!.kind !== "newline") return tokens[k]!;
    }
    return null;
  };

  const nextNonNewline = (idx: number): Token | null => {
    for (let k = idx + 1; k < tokens.length; k += 1) {
      if (tokens[k]!.kind !== "newline") return tokens[k]!;
    }
    return null;
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;

    // Rule 1a: Regex literal with ES2025 inline modifier (?[ims-]+:...)
    if (tok.kind === "regex") {
      const body = extractRegexBody(tok.value);
      if (hasInlineRegexModifier(body)) {
        violations.push({
          file: fileLabel,
          line: tok.line,
          rule: "node22/no-inline-regex-modifier",
          detail: `Regex literal uses Node 24+ inline modifier: ${tok.value}`,
        });
      }
      continue;
    }

    if (tok.kind !== "ident") continue;

    const prev = prevNonNewline(i);
    const next = nextNonNewline(i);

    // Rule 1b: Static `new RegExp("...")` or `RegExp("...")` with inline modifier
    if (tok.value === "RegExp" && prev?.value !== ".") {
      let openIdx = i + 1;
      while (openIdx < tokens.length && tokens[openIdx]!.kind === "newline") openIdx += 1;
      if (tokens[openIdx]?.kind === "punct" && tokens[openIdx]!.value === "(") {
        let argIdx = openIdx + 1;
        while (argIdx < tokens.length && tokens[argIdx]!.kind === "newline") argIdx += 1;
        const firstArg = tokens[argIdx];
        if (firstArg?.kind === "string" && (firstArg.value.startsWith('"') || firstArg.value.startsWith("'"))) {
          const decoded = unescapeStringLiteral(firstArg.value);
          if (hasInlineRegexModifier(decoded)) {
            violations.push({
              file: fileLabel,
              line: tok.line,
              rule: "node22/no-inline-regex-modifier",
              detail: `RegExp(${firstArg.value}) uses Node 24+ inline modifier`,
            });
          }
        }
      }
    }

    // Rule 2a: Node 24+ dotted APIs (absent on Node 22.22.0)
    if (prev?.value !== ".") {
      for (const [obj, prop] of NODE24_DOTTED_APIS) {
        if (tok.value === obj && next?.kind === "punct" && next.value === ".") {
          let dotIdx = i + 1;
          while (dotIdx < tokens.length && tokens[dotIdx]!.kind === "newline") dotIdx += 1;
          const propTok = nextNonNewline(dotIdx);
          if (propTok?.kind === "ident" && propTok.value === prop) {
            violations.push({
              file: fileLabel,
              line: tok.line,
              rule: "node22/no-node24-api",
              detail: `${obj}.${prop} is unavailable on Node 22`,
            });
          }
        }
      }
    }

    // Rule 2b: Node 24+ standalone globals (absent on Node 22.22.0)
    if (
      NODE24_STANDALONE_GLOBALS.has(tok.value) &&
      prev?.value !== "." &&
      !(prev?.kind === "ident" && DECL_KEYWORDS_BEFORE_IDENT.has(prev.value)) &&
      next?.value !== ":"
    ) {
      violations.push({
        file: fileLabel,
        line: tok.line,
        rule: "node22/no-node24-api",
        detail: `${tok.value} is unavailable on Node 22`,
      });
    }

    // Rule 3: Explicit resource management `using x = ...` / `await using x = ...` / `for (using x of ...)`
    if (tok.value === "using") {
      const immediatePrev = i > 0 ? tokens[i - 1]! : null;
      let isStmtBoundary = false;
      if (immediatePrev === null || immediatePrev.kind === "newline") {
        isStmtBoundary = true;
      } else if (
        immediatePrev.kind === "punct" &&
        (immediatePrev.value === ";" || immediatePrev.value === "{" || immediatePrev.value === "}")
      ) {
        isStmtBoundary = true;
      } else if (immediatePrev.kind === "punct" && immediatePrev.value === "(") {
        const beforeParen = prevNonNewline(i - 1);
        isStmtBoundary = beforeParen?.kind === "ident" && beforeParen.value === "for";
      } else if (immediatePrev.kind === "ident" && immediatePrev.value === "await") {
        const beforeAwait = i >= 2 ? tokens[i - 2]! : null;
        if (
          beforeAwait === null ||
          beforeAwait.kind === "newline" ||
          (beforeAwait.kind === "punct" &&
            (beforeAwait.value === ";" || beforeAwait.value === "{" || beforeAwait.value === "}" || beforeAwait.value === "("))
        ) {
          isStmtBoundary = true;
        }
      }

      if (isStmtBoundary) {
        const bindingTok = tokens[i + 1];
        if (bindingTok && bindingTok.kind === "ident" && bindingTok.line === tok.line) {
          // Scan same-line tokens after identifier (allowing optional TS `: Type` annotation) for `=` or `of`
          let k = i + 2;
          let foundAssignOrOf = false;
          while (k < tokens.length && tokens[k]!.line === tok.line) {
            const t = tokens[k]!;
            if ((t.kind === "punct" && t.value === "=") || (t.kind === "ident" && t.value === "of")) {
              foundAssignOrOf = true;
              break;
            }
            if (t.kind === "punct" && (t.value === ";" || t.value === "(" || t.value === ")")) {
              break;
            }
            k += 1;
          }
          if (foundAssignOrOf) {
            violations.push({
              file: fileLabel,
              line: tok.line,
              rule: "node22/no-explicit-resource-using",
              detail: `Explicit resource management "using ${bindingTok.value}" requires Node 24+`,
            });
          }
        }
      }
    }
  }

  return violations;
}

function collectFilesRecursive(dir: string, matcher: RegExp, out: string[]): void {
  if (!existsSync(dir)) return;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
      collectFilesRecursive(abs, matcher, out);
    } else if (entry.isFile() && matcher.test(entry.name)) {
      out.push(abs);
    }
  }
}

test("node22-portability self-test: flags Node 24+ regex modifiers, APIs, and `using` declarations while preserving zero FPs on comments, strings, identifiers, and Node 22 APIs", () => {
  const positiveSamples: Array<{ label: string; code: string; rule: Violation["rule"] }> = [
    { label: "inline-flag-literal", code: "const re = /(?i:abc)/;\n", rule: "node22/no-inline-regex-modifier" },
    { label: "inline-flag-negated", code: "const re = /(?-m:^foo)/m;\n", rule: "node22/no-inline-regex-modifier" },
    { label: "inline-flag-ctor", code: 'const re = new RegExp("(?i:foo)");\n', rule: "node22/no-inline-regex-modifier" },
    { label: "regexp-escape", code: "const safe = RegExp.escape(input);\n", rule: "node22/no-node24-api" },
    { label: "error-iserror", code: "if (Error.isError(err)) throw err;\n", rule: "node22/no-node24-api" },
    { label: "math-f16round", code: "const x = Math.f16round(1.5);\n", rule: "node22/no-node24-api" },
    { label: "uint8-base64", code: 'const b = Uint8Array.fromBase64("YWJj");\n', rule: "node22/no-node24-api" },
    { label: "uint8-hex", code: 'const b = Uint8Array.fromHex("deadbeef");\n', rule: "node22/no-node24-api" },
    { label: "float16array", code: "const buf = new Float16Array(4);\n", rule: "node22/no-node24-api" },
    { label: "suppressed-error", code: "throw new SuppressedError(a, b);\n", rule: "node22/no-node24-api" },
    { label: "url-pattern", code: 'const p = new URLPattern({ pathname: "/x" });\n', rule: "node22/no-node24-api" },
    { label: "using-decl", code: "function f() {\n  using handle = open();\n}\n", rule: "node22/no-explicit-resource-using" },
    { label: "await-using-decl", code: "async function f() {\n  await using conn = connect();\n}\n", rule: "node22/no-explicit-resource-using" },
    { label: "for-using", code: "for (using item of items) { work(item); }\n", rule: "node22/no-explicit-resource-using" },
  ];

  for (const sample of positiveSamples) {
    const found = scanNode22Portability(sample.code, `${sample.label}.mjs`);
    assert.ok(
      found.some((v) => v.rule === sample.rule),
      `Expected ${sample.rule} for "${sample.label}", got: ${JSON.stringify(found)}`,
    );
  }

  const negativeControl = [
    "// Comments mentioning (?i:foo), RegExp.escape(), Float16Array, and using x = open() must be ignored.",
    "/* Block comment: /(?i:bar)/ and await using db = connect() */",
    'const help = "inline modifiers (?i:...) are rejected; call RegExp.escape only on Node 24";',
    'const bypassPatterns = ["/(?i:(a|A)+)!/", "/[\\q{a|aa}]+!/v"];',
    "const using = 42;",
    "const obj = { using: true, URLPattern: 'doc-key' };",
    "const ratio = a / b / c;",
    "const escapedClass = /[?(i:)]/;",
    "const nonCapturing = /(?:foo|bar)/i;",
    "const validNode22 = [Array.fromAsync, Object.groupBy, Promise.withResolvers, Symbol.dispose];",
    "export function fn(usingArg) { return obj.using + usingArg; }",
    "const tpl = `Help text using x = 1 and (?i:foo) ${nonCapturing.source}`;",
    "",
  ].join("\n");

  const fpFindings = scanNode22Portability(negativeControl, "negative-control.mjs");
  assert.deepEqual(fpFindings, [], `Expected 0 false positives on negative control, got: ${JSON.stringify(fpFindings)}`);
});

test("node22-portability repo scan: zero Node 24+ syntax or API regressions across all repo JS/TS scripts and tests", () => {
  const files: string[] = [];
  collectFilesRecursive(join(REPO_ROOT, "skills"), /\.mjs$/, files);
  collectFilesRecursive(join(REPO_ROOT, "scripts"), /\.(?:mjs|ts)$/, files);
  collectFilesRecursive(join(REPO_ROOT, "docs", "engineering-wiki", "_protocol", "scripts"), /\.mjs$/, files);
  collectFilesRecursive(join(REPO_ROOT, "tools", "skill-doctor", "src"), /\.ts$/, files);

  assert.ok(files.length >= 40, `Expected >=40 JS/TS files scanned, got ${files.length}`);

  const allViolations: Violation[] = [];
  for (const absPath of files) {
    const relPath = relative(REPO_ROOT, absPath).replaceAll("\\", "/");
    const source = readFileSync(absPath, "utf8");
    allViolations.push(...scanNode22Portability(source, relPath));
  }

  assert.deepEqual(
    allViolations,
    [],
    `Found Node 24+ portability violation(s) incompatible with Node 22:\n${allViolations
      .map((v) => `  - [${v.rule}] ${v.file}:${v.line}: ${v.detail}`)
      .join("\n")}`,
  );
});
