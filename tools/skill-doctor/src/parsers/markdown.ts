export interface FenceAnalysis {
  readonly lineInFence: readonly boolean[];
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

const FENCE_OPEN_RE = /^(?:[ ]{0,3}|[ ]{0,6}(?:[-*+]|\d+\.)[ ]+)(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^(?:[ ]{0,3}|[ ]{0,6})(`{3,}|~{3,})[ \t]*$/;

/**
 * CommonMark 0.31.2 fence tracker supporting list-indented code fences.
 */
export function analyzeCodeFences(body: string, bodyStartLine = 1): FenceAnalysis {
  const lines = body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const lineInFence: boolean[] = new Array<boolean>(lines.length).fill(false);

  let openChar: "`" | "~" | null = null;
  let openLen = 0;
  let openLine = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (openChar === null) {
      const openMatch = FENCE_OPEN_RE.exec(line);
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
          lineInFence[i] = true;
        }
      }
    } else {
      lineInFence[i] = true;
      const closeMatch = FENCE_CLOSE_RE.exec(line);
      if (closeMatch) {
        const marker = closeMatch[1] ?? "";
        if (marker[0] === openChar && marker.length >= openLen) {
          openChar = null;
          openLen = 0;
          openLine = 0;
        }
      }
    }
  }

  return {
    lineInFence,
    unclosedFence:
      openChar !== null
        ? { line: openLine, marker: openChar.repeat(openLen) }
        : null,
  };
}

/**
 * Strips inline code spans (`...`) from a single prose line so links or regexes
 * don't accidentally match inline code examples.
 */
export function stripInlineCodeSpans(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      let ticks = 1;
      while (i + ticks < line.length && line[i + ticks] === "`") {
        ticks += 1;
      }
      const close = line.indexOf("`".repeat(ticks), i + ticks);
      if (close !== -1) {
        out += " ".repeat(close + ticks - i);
        i = close + ticks;
        continue;
      }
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
    const lineNo = bodyStartLine + i;

    const stripped = stripInlineCodeSpans(rawLine);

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

    // Backticked prose paths (scoped strictly to agentskills.io bundle roots + ../ escapes).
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

  while (cursor < text.length) {
    const start = text.indexOf("<!--", cursor);
    if (start === -1) break;
    const end = text.indexOf("-->", start + 4);
    if (end === -1) break;
    let line = bodyStartLine;
    for (let i = 0; i < start; i += 1) {
      if (text.charCodeAt(i) === 10) line += 1;
    }
    matches.push({
      content: text.slice(start + 4, end).trim(),
      line,
    });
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
