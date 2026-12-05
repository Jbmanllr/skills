import { HARNESS_LIMITS } from "../thresholds.ts";

/**
 * Maximum single-line character length scanned by regex-based extractors and
 * line-level directive scanners to prevent quadratic ReDoS backtracking.
 * Canonical threshold owned by `thresholds.ts` (`HARNESS_LIMITS.maxRegexLineLength`).
 */
export const MAX_REGEX_LINE_LENGTH = HARNESS_LIMITS.maxRegexLineLength;

export interface FenceAnalysis {
  readonly lineInFence: readonly boolean[];
  /** 0-based line indices where a top-level (outer) code fence opens. */
  readonly openingFenceLines: ReadonlySet<number>;
  readonly unclosedFence: {
    readonly line: number;
    readonly marker: string;
  } | null;
}

export interface MarkdownLinkRef {
  readonly target: string;
  readonly line: number;
  readonly kind: "markdown-link" | "reference-def" | "backtick-path";
}

export interface HtmlCommentMatch {
  readonly content: string;
  readonly line: number;
}

const LIST_MARKER_RE = /^([-*+]|\d{1,9}[.)])(?:([ \t]+)|$)/;
const FENCE_OPEN_MARKER_RE = /^(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_MARKER_RE = /^(`{3,}|~{3,})[ \t]*$/;

function measureLeadingIndent(
  line: string,
  startIdx = 0,
  startCol = 0,
): { readonly cols: number; readonly idx: number } {
  let cols = startCol;
  let idx = startIdx;
  while (idx < line.length) {
    const ch = line[idx];
    if (ch === " ") {
      cols += 1;
      idx += 1;
    } else if (ch === "\t") {
      cols += 4 - (cols % 4);
      idx += 1;
    } else {
      break;
    }
  }
  return { cols, idx };
}

/**
 * CommonMark 0.31.2 fence tracker supporting 4-space and nested list-indented code fences.
 */
export function analyzeCodeFences(body: string, bodyStartLine = 1): FenceAnalysis {
  const lines = body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const lineInFence: boolean[] = new Array<boolean>(lines.length).fill(false);
  const openingFenceLines = new Set<number>();

  const listIndents: number[] = [];
  let openChar: "`" | "~" | null = null;
  let openLen = 0;
  let openLine = 0;
  let openBaseIndent = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (openChar === null) {
      const lead = measureLeadingIndent(line);
      if (lead.idx >= line.length) {
        // Blank lines preserve active list-item indentation context.
        continue;
      }

      let curCols = lead.cols;
      let curIdx = lead.idx;

      while (listIndents.length > 0 && curCols < listIndents[listIndents.length - 1]!) {
        listIndents.pop();
      }

      let baseIndent = listIndents.length > 0 ? listIndents[listIndents.length - 1]! : 0;

      // Consume one or more CommonMark list markers on this line (e.g. `1. `, `- `, `  - `).
      while (curCols <= baseIndent + 3 && curIdx < line.length) {
        const listMatch = LIST_MARKER_RE.exec(line.slice(curIdx));
        if (!listMatch) break;
        const marker = listMatch[1] ?? "";
        const ws = listMatch[2] ?? "";
        const markerEndIdx = curIdx + marker.length;
        const markerEndCol = curCols + marker.length;
        if (ws.length === 0) {
          // Empty list item (`-` or `1.` at EOL): CommonMark content indent is marker + 1.
          baseIndent = markerEndCol + 1;
          listIndents.push(baseIndent);
          curIdx = markerEndIdx;
          curCols = markerEndCol;
          break;
        }
        const afterWs = measureLeadingIndent(line, markerEndIdx, markerEndCol);
        const wsWidth = afterWs.cols - markerEndCol;
        // CommonMark 5.2: 5+ spaces after list marker starts an indented code block with content offset +1.
        baseIndent = wsWidth >= 5 ? markerEndCol + 1 : afterWs.cols;
        listIndents.push(baseIndent);
        curIdx = afterWs.idx;
        curCols = afterWs.cols;
      }

      if (curCols <= baseIndent + 3 && curIdx < line.length) {
        const openMatch = FENCE_OPEN_MARKER_RE.exec(line.slice(curIdx));
        if (openMatch) {
          const marker = openMatch[1] ?? "";
          const info = openMatch[2] ?? "";
          const markerChar = marker[0];
          // CommonMark: backtick info strings cannot contain backticks.
          if (markerChar === "`" && info.includes("`")) {
            continue;
          }
          if (markerChar === "`" || markerChar === "~") {
            openChar = markerChar;
            openLen = marker.length;
            openLine = bodyStartLine + i;
            openBaseIndent = baseIndent;
            lineInFence[i] = true;
            openingFenceLines.add(i);
          }
        }
      }
    } else {
      lineInFence[i] = true;
      const lead = measureLeadingIndent(line);
      if (lead.cols <= openBaseIndent + 3 && lead.idx < line.length) {
        const closeMatch = FENCE_CLOSE_MARKER_RE.exec(line.slice(lead.idx));
        if (closeMatch) {
          const marker = closeMatch[1] ?? "";
          if (marker[0] === openChar && marker.length >= openLen) {
            openChar = null;
            openLen = 0;
            openLine = 0;
            openBaseIndent = 0;
          }
        }
      }
    }
  }

  return {
    lineInFence,
    openingFenceLines,
    unclosedFence:
      openChar !== null
        ? { line: openLine, marker: openChar.repeat(openLen) }
        : null,
  };
}

/**
 * Strips inline code spans (`...`) from a single prose line so links or regexes
 * don't accidentally match inline code examples. Runs in O(N) time even with
 * pathological unmatched backticks.
 */
export function stripInlineCodeSpans(line: string): string {
  if (!line.includes("`")) return line;
  let out = "";
  let i = 0;
  const unmatchedTickLengths = new Set<number>();
  while (i < line.length) {
    if (line[i] === "`") {
      let ticks = 1;
      while (i + ticks < line.length && line[i + ticks] === "`") {
        ticks += 1;
      }
      if (!unmatchedTickLengths.has(ticks)) {
        const close = line.indexOf("`".repeat(ticks), i + ticks);
        if (close !== -1) {
          out += " ".repeat(close + ticks - i);
          i = close + ticks;
          continue;
        }
        unmatchedTickLengths.add(ticks);
      }
      out += line.slice(i, i + ticks);
      i += ticks;
      continue;
    }
    out += line[i] ?? "";
    i += 1;
  }
  return out;
}

const INLINE_LINK_RE = /!?\[[^\]]*\]\(([^)\s]+(?:\s+"[^"]*")?)\)/g;
const ANGLE_LINK_RE = /!?\[[^\]]*\]\(<([^>\n]+)>\)/g;
const REF_DEF_RE = /^[ ]{0,3}\[[^\]]+\]:[ \t]+(?:<([^>\n]+)>|([^\s>]+))/;
const BACKTICK_SPAN_RE = /`([^`\n]+)`/g;
// Only standard agentskills.io bundle subdirectories (not target-project folders like docs/ or playbooks/).
const SKILL_PATH_TOKEN_RE = /^(?:\.\.?\/)?(?:references|scripts|assets|agents)\/[^\s`'",;)]+$/;
const RELATIVE_ESCAPE_TOKEN_RE = /^\.\.\/[a-zA-Z0-9._/-]+$/;
const TARGET_PROJECT_CREATION_RE =
  /\b(?:create|mkdir|add|write|generate|scaffold|initialize|put|place|store|save|copy|output|check\s+if)\b/i;

function cleanLinkTarget(raw: string, preserveSpaces = false): string {
  if (preserveSpaces) {
    return raw.trim().replace(/^<|>$/g, "");
  }
  const trimmed = raw.trim().split(/\s+/)[0] ?? "";
  return trimmed.replace(/^<|>$/g, "");
}

export function extractLinkAndProsePaths(
  body: string,
  bodyStartLine: number,
  fences: FenceAnalysis,
): readonly MarkdownLinkRef[] {
  const lines = body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const refs: MarkdownLinkRef[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    if (fences.lineInFence[i]) continue;
    const rawLine = lines[i] ?? "";
    if (rawLine.length > MAX_REGEX_LINE_LENGTH) continue;
    const lineNo = bodyStartLine + i;

    const stripped = stripInlineCodeSpans(rawLine);

    if (stripped.includes("]:")) {
      const refMatch = REF_DEF_RE.exec(stripped);
      if (refMatch) {
        const angleTarget = refMatch[1];
        const plainTarget = refMatch[2];
        if (angleTarget) {
          refs.push({
            target: cleanLinkTarget(angleTarget, true),
            line: lineNo,
            kind: "reference-def",
          });
        } else if (plainTarget) {
          refs.push({
            target: cleanLinkTarget(plainTarget, false),
            line: lineNo,
            kind: "reference-def",
          });
        }
      }
    }

    if (stripped.includes("](<") && stripped.includes(">)")) {
      ANGLE_LINK_RE.lastIndex = 0;
      let angleMatch = ANGLE_LINK_RE.exec(stripped);
      while (angleMatch !== null) {
        if (angleMatch[1]) {
          refs.push({
            target: cleanLinkTarget(angleMatch[1], true),
            line: lineNo,
            kind: "markdown-link",
          });
        }
        angleMatch = ANGLE_LINK_RE.exec(stripped);
      }
    }

    if (stripped.includes("](") && stripped.includes(")")) {
      INLINE_LINK_RE.lastIndex = 0;
      let inlineMatch = INLINE_LINK_RE.exec(stripped);
      while (inlineMatch !== null) {
        const rawTarget = inlineMatch[1] ?? "";
        if (!rawTarget.startsWith("<")) {
          refs.push({
            target: cleanLinkTarget(rawTarget, false),
            line: lineNo,
            kind: "markdown-link",
          });
        }
        inlineMatch = INLINE_LINK_RE.exec(stripped);
      }
    }

    // Backticked prose paths (scoped strictly to agentskills.io bundle roots + ../ escapes).
    if (rawLine.includes("`")) {
      BACKTICK_SPAN_RE.lastIndex = 0;
      let tickMatch = BACKTICK_SPAN_RE.exec(rawLine);
      while (tickMatch !== null) {
        const token = (tickMatch[1] ?? "").trim();
        const preceding = rawLine.slice(Math.max(0, tickMatch.index - 60), tickMatch.index);
        const isDirMentionInCreationProse =
          token.endsWith("/") && TARGET_PROJECT_CREATION_RE.test(preceding);
        if (
          !token.includes(" ") &&
          !isDirMentionInCreationProse &&
          (SKILL_PATH_TOKEN_RE.test(token) || RELATIVE_ESCAPE_TOKEN_RE.test(token))
        ) {
          refs.push({
            target: token,
            line: lineNo,
            kind: "backtick-path",
          });
        }
        tickMatch = BACKTICK_SPAN_RE.exec(rawLine);
      }
    }
  }

  return refs;
}

export function extractHtmlComments(
  body: string,
  bodyStartLine: number,
  fences: FenceAnalysis,
): readonly HtmlCommentMatch[] {
  const lines = body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const visibleLines = lines.map((line, i) => (fences.lineInFence[i] ? "" : line));
  const text = visibleLines.join("\n");
  const matches: HtmlCommentMatch[] = [];
  let cursor = 0;
  let lineCursor = 0;
  let lineNo = bodyStartLine;

  while (cursor < text.length) {
    const start = text.indexOf("<!--", cursor);
    if (start === -1) break;
    while (lineCursor < start) {
      if (text.charCodeAt(lineCursor) === 10) lineNo += 1;
      lineCursor += 1;
    }
    const end = text.indexOf("-->", start + 4);
    const contentEnd = end === -1 ? text.length : end;
    matches.push({
      content: text.slice(start + 4, contentEnd).trim(),
      line: lineNo,
    });
    if (end === -1) break;
    cursor = end + 3;
  }

  return matches;
}

/**
 * Formats a cutoff excerpt (`...<40 chars>|HERE|<40 chars>...`) inspired by skills_lint.dart.
 */
export function formatCutoffExcerpt(text: string, limitCodepoints: number): string {
  const cps = Array.from(text);
  const windowSize = 40;
  const start = Math.max(0, limitCodepoints - windowSize);
  const end = Math.min(cps.length, limitCodepoints + windowSize);
  const before = cps.slice(start, limitCodepoints).join("");
  const after = cps.slice(limitCodepoints, end).join("");
  const prefix = start > 0 ? "..." : "";
  const suffix = end < cps.length ? "..." : "";
  return `${prefix}${before}|HERE|${after}${suffix}`;
}

export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n] ?? 0;
}

export function countCodepoints(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

const PURE_PRINTABLE_ASCII_RE = /^[\x09\x0a\x0d\x20-\x7e]*$/;
const DEFAULT_IGNORABLE_STRIP_RE =
  /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

// UTS #39 single-character Cyrillic/Greek/Armenian Latin-skeleton confusables + Unicode hyphen confusables.
const CONFUSABLE_TO_ASCII: Readonly<Record<string, string>> = {
  // Cyrillic uppercase
  "\u0410": "A", "\u0412": "B", "\u0421": "C", "\u0415": "E", "\u041D": "H",
  "\u0406": "I", "\u0408": "J", "\u041A": "K", "\u041C": "M", "\u041E": "O",
  "\u0420": "P", "\u0405": "S", "\u0422": "T", "\u0425": "X", "\u0423": "Y",
  // Cyrillic lowercase
  "\u0430": "a", "\u0441": "c", "\u0435": "e", "\u0456": "i", "\u0458": "j",
  "\u043E": "o", "\u0440": "p", "\u0455": "s", "\u0445": "x", "\u0443": "y",
  "\u0501": "d", "\u0261": "g", "\u04BB": "h", "\u04CF": "l", "\u0578": "n",
  "\u0475": "v", "\u051D": "w",
  // Greek uppercase
  "\u0391": "A", "\u0392": "B", "\u0395": "E", "\u0396": "Z", "\u0397": "H",
  "\u0399": "I", "\u039A": "K", "\u039C": "M", "\u039D": "N", "\u039F": "O",
  "\u03A1": "P", "\u03A4": "T", "\u03A5": "Y", "\u03A7": "X",
  // Greek lowercase
  "\u03B1": "a", "\u03B5": "e", "\u03B9": "i", "\u03BA": "k", "\u03BD": "v",
  "\u03BF": "o", "\u03C1": "p", "\u03C2": "c", "\u03C4": "t", "\u03C5": "u",
  "\u03C7": "x",
  // Unicode hyphen / minus confusables (excluding prose en/em dashes U+2013/U+2014)
  "\u2010": "-", "\u2011": "-", "\u2212": "-",
};

const CONFUSABLE_FOLD_RE =
  /[\u0261\u0391\u0392\u0395-\u0397\u0399\u039A\u039C\u039D\u039F\u03A1\u03A4\u03A5\u03A7\u03B1\u03B5\u03B9\u03BA\u03BD\u03BF\u03C1\u03C2\u03C4\u03C5\u03C7\u0405\u0406\u0408\u0410\u0412\u0415\u041A\u041C\u041D\u041E\u0420\u0421\u0422\u0423\u0425\u0430\u0435\u043E\u0440\u0441\u0443\u0445\u0455\u0456\u0458\u0475\u04BB\u04CF\u0501\u051D\u0578\u2010\u2011\u2212]/g;

/**
 * Canonical directive-scan normalization: strips default-ignorable / zero-width
 * characters, applies NFKC normalization, and folds Cyrillic/Greek/Armenian
 * Latin-skeleton homoglyphs so split/obfuscated security payloads cannot evade
 * static detection. Preserves newlines verbatim for exact line accounting.
 */
export function normalizeForDirectiveScan(text: string): string {
  if (PURE_PRINTABLE_ASCII_RE.test(text)) return text;
  const stripped = text
    .replace(DEFAULT_IGNORABLE_STRIP_RE, "")
    .normalize("NFKC")
    .replace(DEFAULT_IGNORABLE_STRIP_RE, "");
  return stripped.replace(CONFUSABLE_FOLD_RE, (ch) => CONFUSABLE_TO_ASCII[ch] ?? ch);
}
