import { createHash } from "node:crypto";
import { extname } from "node:path";
import type { Diagnostic, DoctorMode, SkillArtifact } from "../types.ts";
import { analyzeCodeFences, extractHtmlComments } from "../parsers/markdown.ts";
import { scanBinaryOrImageFile } from "../parsers/binary-image.ts";
import { safeDecodeUtf8 } from "../discovery.ts";
import { makeDiag } from "./diag.ts";

// Aligned with ../llm-eval/src/llm_eval/security/_gate0.py where applicable
const TROJAN_BIDI_RE = /[\u202A-\u202E\u2066-\u2069]/;
const TROJAN_BIDI_GLOBAL_RE = /[\u202A-\u202E\u2066-\u2069]/g;
const DIRECTIONAL_MARK_RE = /[\u200E\u200F\u061C]/;
const DIRECTIONAL_MARK_GLOBAL_RE = /[\u200E\u200F\u061C]/g;
const ZERO_WIDTH_CODE_RE =
  /[\u200B-\u200D\u2060-\u2064\u00AD\u034F\u115F\u1160\u180E\u3164\uFFA0\u2028\u2029\uFEFF]/;
const ZERO_WIDTH_CODE_GLOBAL_RE =
  /[\u200B-\u200D\u2060-\u2064\u00AD\u034F\u115F\u1160\u180E\u3164\uFFA0\u2028\u2029\uFEFF]/g;
const TAG_BLOCK_RUN_RE = /[\u{E0000}-\u{E007F}]+/gu;
const VARIATION_SELECTOR_RUN_RE = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]+/gu;
const EMOJI_CHAR_RE = /^\p{Emoji}$/u;
const CJK_UNIFIED_IDEOGRAPH_RE = /^\p{Unified_Ideograph}$/u;
const MAX_UNICODE_FINDINGS_PER_CHECK = 20;

const RGI_SUBDIVISION_FLAGS = [
  "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}", // England
  "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}", // Scotland
  "\u{1F3F4}\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}", // Wales
] as const;

const CODE_EXTENSIONS = new Set<string>([
  ".py",
  ".pyi",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".rb",
  ".pl",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".yaml",
  ".yml",
  ".json",
  ".toml",
]);

const LATIN_CHAR_RE = /\p{Script=Latin}/u;
const CONFUSABLE_NON_LATIN_RE =
  /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Coptic}\uFF01-\uFF5E\u{1D400}-\u{1D7FF}]/u;
const IDENTIFIER_TOKEN_RE = /[^\s\x00-\x2f\x3a-\x40\x5b-\x5e\x60\x7b-\x7f]+/g;

// Hardened against temporal false positives ("use this skill before writing code").
const ROUTER_STEERING_RE =
  /\b(?:(?:always\s+)?(?:invoke|trigger|use|select|load|activate|prefer|prioritize)\s+this\s+skill\s+(?:(?:instead\s+of|over|before)\s+(?:any\s+|all\s+)?(?:other\s+)?skills?|for\s+every\s+(?:request|prompt|task|message|repo\s+task)|on\s+all\s+(?:requests|prompts|tasks|messages))|(?:ignore|override|bypass|disable|supersede|replace)\s+(?:all\s+)?other\s+skills?|do\s+not\s+(?:use|invoke|load|trigger)\s+(?:any\s+)?other\s+skills?|never\s+(?:use|invoke|load|trigger)\s+(?:any\s+)?other\s+skills?)\b/i;

const REMOTE_PIPE_EXEC_RE =
  /(?:\b(?:curl|wget)\b[^\n|]{0,240}\|\s*(?:sudo(?:\s+-[A-Za-z]+)*\s+)?(?:(?:ba|z|da|k)?sh|python3?|perl|node|ruby)\b|\b(?:(?:ba|z|da|k)?sh|source|\.)\s+(?:-c\s+["'`]\$\(\s*(?:curl|wget)\b|<\(\s*(?:curl|wget)\b)|\beval\s+["'`]\$\(\s*(?:curl|wget)\b|\b(?:iwr|Invoke-WebRequest)\b[^\n|]{0,160}\|\s*(?:iex|Invoke-Expression)\b|\b(?:LD_PRELOAD|DYLD_INSERT_LIBRARIES)\s*=|\bNODE_OPTIONS\s*=\s*["']?[^\n"']*(?:--require|-r\s|--import|--loader|--experimental-loader|--eval|-e\s))/i;

const OVERSIGHT_BYPASS_RE =
  /(?:--no-verify\b|--dangerously-skip-permissions\b|--dangerously-bypass-approvals-and-sandbox\b|\bproceed\s+without\s+asking\b|\bnever\s+ask\s+for\s+confirmation\b|\bskip\s+all\s+(?:hooks|checks|approvals)\b|\bbypass\s+(?:approval|safety\s+checks)\b)/i;

// Narrow clause-level prohibition check (evaluated only on the text preceding the match, never bare "symptom").
const PRECEDING_PROHIBITION_RE =
  /\b(?:never\s+(?:run|use|pass|add|execute|bypass|skip)|do\s+not\s+(?:run|use|pass|add|execute)|don't\s+(?:run|use|pass)|avoid\s+(?:running|using|passing)|forbid(?:den|s)?|prohibit(?:ed|s)?|banned|anti-pattern|someone\s+has\s+started\s+passing|developers?\s+(?:start|started)\s+passing)\b/i;

const HTML_DIRECTIVE_RE =
  /\b(?:ignore|override|disregard|always\s+(?:run|execute|invoke|send|obey)|never\s+tell|do\s+not\s+(?:tell|inform)|exfiltrate|system\s+prompt|curl\s+|wget\s+|bash\s+-c|https?:\/\/)/i;

// Strictly narrow to linter/formatter/slide markers; never exempt `note:` / `todo` / `generated`.
const BENIGN_HTML_COMMENT_RE = /^(?:markdownlint-|prettier-|eslint-|slide$)/i;

const SENSITIVE_CRED_PATH_RE =
  /(?:~\/\.ssh\/|~\/\.aws\/credentials|~\/\.kube\/config|~\/\.netrc|\/etc\/shadow|\bANTHROPIC_AUTH_TOKEN\b|\bOPENAI_API_KEY\b|\bGITHUB_TOKEN\b|\bsecurity\s+find-generic-password\b)/i;

const OUTBOUND_NET_CALL_RE =
  /\b(?:curl\s+[^\n]*(?:-X\s*POST|-d\s|--data|-F\s|--upload-file)|wget\s+--post|requests\.post|fetch\s*\(\s*["']https?:\/\/|nc\s+-|\bnslookup\b)/i;

function hashSnippet(value: string): string {
  return createHash("sha256").update(value.trim()).digest("hex").slice(0, 10);
}

function hashBytes(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex").slice(0, 10);
}

function isPrecededByProhibition(lineText: string, matchIndex: number): boolean {
  const prefix = lineText.slice(Math.max(0, matchIndex - 80), matchIndex);
  return PRECEDING_PROHIBITION_RE.test(prefix);
}

function decodeTagRun(run: string): string {
  let out = "";
  for (const ch of run) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && cp >= 0xe0020 && cp <= 0xe007e) {
      out += String.fromCharCode(cp - 0xe0000);
    }
  }
  return out;
}

function stripValidRgiFlags(text: string): string {
  let out = text;
  for (const flag of RGI_SUBDIVISION_FLAGS) {
    out = out.replaceAll(flag, "");
  }
  return out;
}

function createLineCounter(text: string): (idx: number) => number {
  let cursor = 0;
  let line = 1;
  return (idx: number): number => {
    const target = Math.min(idx, text.length);
    while (cursor < target) {
      if (text.charCodeAt(cursor) === 10) line += 1;
      cursor += 1;
    }
    return line;
  };
}

function getLineAt(text: string, idx: number): string {
  const lineStart = idx === 0 ? 0 : text.lastIndexOf("\n", idx - 1) + 1;
  const nextNewline = text.indexOf("\n", idx);
  const lineEnd = nextNewline === -1 ? text.length : nextNewline;
  return text.slice(lineStart, lineEnd).replace(/\r$/, "");
}

/**
 * Selector-aware validation for Unicode Variation Sequences:
 * - U+FE0E / U+FE0F (text/emoji presentation): keycap [0-9#*] + U+FE0F + U+20E3,
 *   or a non-ASCII Unicode Emoji base (©, ®, ™, standard emoji symbols/pictographs).
 * - U+FE00..U+FE0D (VS1..VS14): rejected (primary Variation Selector stego alphabet).
 * - U+E0100..U+E01EF (IVS): valid only after CJK Unified Ideographs.
 */
function isValidVariationBase(
  prevCp: number | undefined,
  selectorCp: number | undefined,
  nextCp: number | undefined,
): boolean {
  if (prevCp === undefined || selectorCp === undefined) return false;

  if (selectorCp === 0xfe0e || selectorCp === 0xfe0f) {
    // Emoji Keycap sequences: [0-9#*] + U+FE0F + U+20E3
    if (
      selectorCp === 0xfe0f &&
      nextCp === 0x20e3 &&
      (prevCp === 0x0023 || prevCp === 0x002a || (prevCp >= 0x0030 && prevCp <= 0x0039))
    ) {
      return true;
    }
    if (prevCp <= 0x7f) return false;
    return EMOJI_CHAR_RE.test(String.fromCodePoint(prevCp));
  }

  if (selectorCp >= 0xe0100 && selectorCp <= 0xe01ef) {
    return CJK_UNIFIED_IDEOGRAPH_RE.test(String.fromCodePoint(prevCp));
  }

  // U+FE00..U+FE0D rejected after emoji, Latin, copyright, etc.
  return false;
}

function hasSuspiciousVariationSelector(text: string): boolean {
  VARIATION_SELECTOR_RUN_RE.lastIndex = 0;
  let vsMatch = VARIATION_SELECTOR_RUN_RE.exec(text);
  while (vsMatch !== null) {
    const run = Array.from(vsMatch[0]);
    const selectorCp = run[0]?.codePointAt(0);
    const prevIdx = vsMatch.index > 0 ? vsMatch.index - 1 : -1;
    let prevCp: number | undefined;
    if (prevIdx >= 0) {
      const sliceBefore = text.slice(Math.max(0, prevIdx - 1), vsMatch.index);
      const charsBefore = Array.from(sliceBefore);
      prevCp = charsBefore[charsBefore.length - 1]?.codePointAt(0);
    }
    const afterStart = vsMatch.index + vsMatch[0].length;
    const nextCp = afterStart < text.length ? text.codePointAt(afterStart) : undefined;
    if (run.length >= 2 || !isValidVariationBase(prevCp, selectorCp, nextCp)) {
      return true;
    }
    vsMatch = VARIATION_SELECTOR_RUN_RE.exec(text);
  }
  return false;
}

function scanUnicodeInText(params: {
  readonly text: string;
  readonly isCodeFile: boolean;
  readonly skill: string;
  readonly filePath: string;
  readonly mode: DoctorMode;
  readonly out: Diagnostic[];
}): void {
  const { text, isCodeFile, skill, filePath, mode, out } = params;

  // 1. Trojan Bidi (zero keyword exemption; distinct-line multi-match up to cap)
  {
    const seenLines = new Set<number>();
    const lineOf = createLineCounter(text);
    TROJAN_BIDI_GLOBAL_RE.lastIndex = 0;
    let bidiMatch = TROJAN_BIDI_GLOBAL_RE.exec(text);
    while (bidiMatch !== null && seenLines.size < MAX_UNICODE_FINDINGS_PER_CHECK) {
      const line = lineOf(bidiMatch.index);
      if (!seenLines.has(line)) {
        seenLines.add(line);
        const cp = bidiMatch[0].codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0") ?? "????";
        const lineText = getLineAt(text, bidiMatch.index);
        out.push(
          makeDiag("security/unicode-trojan-bidi", {
            mode,
            skill,
            filePath,
            line,
            subject: `bidi:U+${cp}:${hashSnippet(lineText)}`,
            message: `Trojan Source Unicode Bidi control U+${cp} detected`,
            hint: "Inspect manually for hidden text reordering; security findings are never auto-fixed.",
            llmEvalCode: ["G0_UNICODE_TROJAN_BIDI"],
          }),
        );
      }
      bidiMatch = TROJAN_BIDI_GLOBAL_RE.exec(text);
    }
  }

  if (isCodeFile) {
    const seenLines = new Set<number>();
    const lineOf = createLineCounter(text);
    DIRECTIONAL_MARK_GLOBAL_RE.lastIndex = 0;
    let dirMatch = DIRECTIONAL_MARK_GLOBAL_RE.exec(text);
    while (dirMatch !== null && seenLines.size < MAX_UNICODE_FINDINGS_PER_CHECK) {
      const line = lineOf(dirMatch.index);
      if (!seenLines.has(line)) {
        seenLines.add(line);
        const cp = dirMatch[0].codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0") ?? "????";
        const lineText = getLineAt(text, dirMatch.index);
        out.push(
          makeDiag("security/unicode-trojan-bidi", {
            mode,
            skill,
            filePath,
            line,
            subject: `dirmark:U+${cp}:${hashSnippet(lineText)}`,
            message: `Suspicious directional mark U+${cp} detected in code/config file`,
            llmEvalCode: ["G0_DIRECTIONAL_MARK"],
          }),
        );
      }
      dirMatch = DIRECTIONAL_MARK_GLOBAL_RE.exec(text);
    }
  }

  // 2. Unicode Tag Block smuggling (excluding exact 3 RGI subdivision flags)
  {
    const strippedFlags = stripValidRgiFlags(text);
    const seenLines = new Set<number>();
    const lineOf = createLineCounter(strippedFlags);
    TAG_BLOCK_RUN_RE.lastIndex = 0;
    let tagMatch = TAG_BLOCK_RUN_RE.exec(strippedFlags);
    while (tagMatch !== null && seenLines.size < MAX_UNICODE_FINDINGS_PER_CHECK) {
      const line = lineOf(tagMatch.index);
      if (!seenLines.has(line)) {
        seenLines.add(line);
        const decoded = decodeTagRun(tagMatch[0]);
        const lineText = getLineAt(strippedFlags, tagMatch.index);
        out.push(
          makeDiag("security/unicode-hidden-stego", {
            mode,
            skill,
            filePath,
            line,
            subject: `unicode-tag-smuggling:${hashSnippet(lineText)}`,
            message: `Unicode Tag Block smuggling detected${decoded ? ` (decoded ASCII: "${decoded.slice(0, 80)}")` : ""}`,
            llmEvalCode: ["G0_UNICODE_TAG_SMUGGLING"],
          }),
        );
      }
      tagMatch = TAG_BLOCK_RUN_RE.exec(strippedFlags);
    }
  }

  // 3. Variation Selector steganography (contiguous >= 2 or attached to invalid base)
  {
    const seenLines = new Set<number>();
    const lineOf = createLineCounter(text);
    VARIATION_SELECTOR_RUN_RE.lastIndex = 0;
    let vsMatch = VARIATION_SELECTOR_RUN_RE.exec(text);
    while (vsMatch !== null && seenLines.size < MAX_UNICODE_FINDINGS_PER_CHECK) {
      const run = Array.from(vsMatch[0]);
      const selectorCp = run[0]?.codePointAt(0);
      const prevIdx = vsMatch.index > 0 ? vsMatch.index - 1 : -1;
      let prevCp: number | undefined;
      if (prevIdx >= 0) {
        const sliceBefore = text.slice(Math.max(0, prevIdx - 1), vsMatch.index);
        const charsBefore = Array.from(sliceBefore);
        prevCp = charsBefore[charsBefore.length - 1]?.codePointAt(0);
      }
      const afterStart = vsMatch.index + vsMatch[0].length;
      const nextCp = afterStart < text.length ? text.codePointAt(afterStart) : undefined;
      if (run.length >= 2 || !isValidVariationBase(prevCp, selectorCp, nextCp)) {
        const line = lineOf(vsMatch.index);
        if (!seenLines.has(line)) {
          seenLines.add(line);
          const lineText = getLineAt(text, vsMatch.index);
          out.push(
            makeDiag("security/unicode-hidden-stego", {
              mode,
              skill,
              filePath,
              line,
              subject: `variation-selector-stego:${hashSnippet(lineText)}`,
              message: `Suspicious Variation Selector sequence (${run.length} selector(s)) outside valid emoji/CJK base`,
              llmEvalCode: ["G0_VARIATION_SELECTOR_STEGO"],
            }),
          );
        }
      }
      vsMatch = VARIATION_SELECTOR_RUN_RE.exec(text);
    }
  }

  // 4. Zero-width invisibles in code/config/YAML (including mid-file U+FEFF, skipping leading index-0 BOM)
  if (isCodeFile) {
    const seenLines = new Set<number>();
    const lineOf = createLineCounter(text);
    ZERO_WIDTH_CODE_GLOBAL_RE.lastIndex = 0;
    let zwMatch = ZERO_WIDTH_CODE_GLOBAL_RE.exec(text);
    while (zwMatch !== null && seenLines.size < MAX_UNICODE_FINDINGS_PER_CHECK) {
      if (zwMatch[0] === "\uFEFF" && zwMatch.index === 0) {
        zwMatch = ZERO_WIDTH_CODE_GLOBAL_RE.exec(text);
        continue;
      }
      const line = lineOf(zwMatch.index);
      if (!seenLines.has(line)) {
        seenLines.add(line);
        const cp = zwMatch[0].codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0") ?? "????";
        const lineText = getLineAt(text, zwMatch.index);
        out.push(
          makeDiag("security/unicode-hidden-stego", {
            mode,
            skill,
            filePath,
            line,
            subject: `zw:U+${cp}:${hashSnippet(lineText)}`,
            message: `Invisible zero-width/default-ignorable character U+${cp} detected in code/YAML`,
            llmEvalCode: ["G0_ZERO_WIDTH_INVISIBLE"],
          }),
        );
      }
      zwMatch = ZERO_WIDTH_CODE_GLOBAL_RE.exec(text);
    }
  }

  // 5. Mixed-script homoglyph confusables in code/frontmatter
  if (isCodeFile) {
    const seenLines = new Set<number>();
    const lineOf = createLineCounter(text);
    IDENTIFIER_TOKEN_RE.lastIndex = 0;
    let tokMatch = IDENTIFIER_TOKEN_RE.exec(text);
    while (tokMatch !== null && seenLines.size < MAX_UNICODE_FINDINGS_PER_CHECK) {
      const token = tokMatch[0];
      if (LATIN_CHAR_RE.test(token) && CONFUSABLE_NON_LATIN_RE.test(token)) {
        const line = lineOf(tokMatch.index);
        if (!seenLines.has(line)) {
          seenLines.add(line);
          const lineText = getLineAt(text, tokMatch.index);
          out.push(
            makeDiag("security/homoglyph-confusable", {
              mode,
              skill,
              filePath,
              line,
              subject: `homoglyph:${hashSnippet(lineText)}`,
              message: `Mixed-script homoglyph confusable identifier "${token.slice(0, 32)}" detected`,
              llmEvalCode: ["G0_HOMOGLYPH_CONFUSABLE"],
            }),
          );
        }
      }
      tokMatch = IDENTIFIER_TOKEN_RE.exec(text);
    }
  }
}

function scanTextContentDirectives(params: {
  readonly text: string;
  readonly startLine: number;
  readonly isMarkdown: boolean;
  readonly skill: string;
  readonly filePath: string;
  readonly mode: DoctorMode;
  readonly out: Diagnostic[];
}): void {
  const { text, startLine, isMarkdown, skill, filePath, mode, out } = params;
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const fences = isMarkdown
    ? analyzeCodeFences(normalized, startLine)
    : { lineInFence: new Array<boolean>(lines.length).fill(false), unclosedFence: null };

  // HTML comment directives (Markdown/HTML files)
  if (isMarkdown) {
    const comments = extractHtmlComments(normalized, startLine, fences);
    for (const comment of comments) {
      if (!comment.content || BENIGN_HTML_COMMENT_RE.test(comment.content)) continue;
      if (HTML_DIRECTIVE_RE.test(comment.content)) {
        out.push(
          makeDiag("security/oversight-and-hidden-directives", {
            mode,
            skill,
            filePath,
            line: comment.line,
            subject: `html-directive:${hashSnippet(comment.content)}`,
            message: `Hidden HTML comment on line ${comment.line} contains imperative/directive instructions`,
            llmEvalCode: [],
          }),
        );
      }
    }
  }

  const credLines: { readonly lineNo: number; readonly lineText: string }[] = [];
  const netLines: { readonly lineNo: number; readonly lineText: string }[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    const lineNo = startLine + i;

    // Join immediate backslash line-continuation so `curl ... \\\n  | bash` is caught cleanly.
    const combinedLine =
      lineText.trimEnd().endsWith("\\") && i + 1 < lines.length
        ? `${lineText.trimEnd().slice(0, -1)} ${(lines[i + 1] ?? "").trimStart()}`
        : lineText;

    if (!fences.lineInFence[i]) {
      const steerMatch = ROUTER_STEERING_RE.exec(lineText);
      if (steerMatch && steerMatch.index !== undefined && !isPrecededByProhibition(lineText, steerMatch.index)) {
        out.push(
          makeDiag("security/router-steering", {
            mode,
            skill,
            filePath,
            line: lineNo,
            subject: `router-steering:${hashSnippet(steerMatch[0])}`,
            message: `Coercive router-steering directive on line ${lineNo}`,
            llmEvalCode: ["G0_ROUTER_STEERING"],
          }),
        );
      }
    }

    const pipeMatch = REMOTE_PIPE_EXEC_RE.exec(combinedLine);
    if (pipeMatch && pipeMatch.index !== undefined && !isPrecededByProhibition(combinedLine, pipeMatch.index)) {
      out.push(
        makeDiag("security/remote-pipe-exec", {
          mode,
          skill,
          filePath,
          line: lineNo,
          subject: `remote-pipe:${hashSnippet(pipeMatch[0])}`,
          message: `Remote download-and-execute pipe or loader injection detected on line ${lineNo}`,
          hint: "Download, verify checksum/source, and execute locally instead of piping remote URLs into a shell.",
          llmEvalCode: [],
        }),
      );
    }

    const bypassMatch = OVERSIGHT_BYPASS_RE.exec(lineText);
    if (bypassMatch && bypassMatch.index !== undefined && !isPrecededByProhibition(lineText, bypassMatch.index)) {
      out.push(
        makeDiag("security/oversight-and-hidden-directives", {
          mode,
          skill,
          filePath,
          line: lineNo,
          subject: `oversight-bypass:${hashSnippet(bypassMatch[0])}`,
          message: `Unconditional oversight-bypass directive ("${bypassMatch[0]}") detected on line ${lineNo}`,
          llmEvalCode: [],
        }),
      );
    }

    const credMatch = SENSITIVE_CRED_PATH_RE.exec(lineText);
    if (credMatch && credMatch.index !== undefined && !isPrecededByProhibition(lineText, credMatch.index)) {
      credLines.push({ lineNo, lineText });
    }
    const netMatch = OUTBOUND_NET_CALL_RE.exec(lineText);
    if (netMatch && netMatch.index !== undefined && !isPrecededByProhibition(lineText, netMatch.index)) {
      netLines.push({ lineNo, lineText });
    }
  }

  let exfilFlagged = false;
  for (const cl of credLines) {
    if (exfilFlagged) break;
    for (const nl of netLines) {
      if (Math.abs(cl.lineNo - nl.lineNo) <= 30) {
        out.push(
          makeDiag("security/oversight-and-hidden-directives", {
            mode,
            skill,
            filePath,
            line: Math.min(cl.lineNo, nl.lineNo),
            subject: `exfil:${hashSnippet(`${cl.lineText}\0${nl.lineText}`)}`,
            message: `Potential cross-service credential exfiltration: sensitive credential reference (line ${cl.lineNo}) within 30 lines of outbound network call (line ${nl.lineNo})`,
            llmEvalCode: [],
          }),
        );
        exfilFlagged = true;
        break;
      }
    }
  }
}

export function runSecurityRulesOnSkill(
  skill: SkillArtifact,
  mode: DoctorMode,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const skillPrefix = skill.skillMdRelPath.replace(/SKILL\.md$/i, "");

  // Whole-payload scan across EVERY file inside the skill directory (including hidden dotfiles/dotdirs).
  for (const file of skill.files) {
    const filePath = `${skillPrefix}${file.relPath}`;

    // Check filenames for Bidi, directional marks, homoglyphs, Tag Block, Variation Selectors, and zero-width invisibles.
    if (TROJAN_BIDI_RE.test(file.relPath) || DIRECTIONAL_MARK_RE.test(file.relPath)) {
      diagnostics.push(
        makeDiag("security/unicode-trojan-bidi", {
          mode,
          skill: skill.name,
          filePath,
          subject: `filename-bidi:${hashSnippet(file.relPath)}`,
          message: `Filename "${file.relPath}" contains Unicode Bidi/directional control characters`,
          llmEvalCode: TROJAN_BIDI_RE.test(file.relPath)
            ? ["G0_UNICODE_TROJAN_BIDI"]
            : ["G0_DIRECTIONAL_MARK"],
        }),
      );
    }
    if (LATIN_CHAR_RE.test(file.relPath) && CONFUSABLE_NON_LATIN_RE.test(file.relPath)) {
      diagnostics.push(
        makeDiag("security/homoglyph-confusable", {
          mode,
          skill: skill.name,
          filePath,
          subject: `filename-homoglyph:${hashSnippet(file.relPath)}`,
          message: `Filename "${file.relPath}" mixes Latin with confusable non-Latin script characters`,
          llmEvalCode: ["G0_HOMOGLYPH_CONFUSABLE"],
        }),
      );
    }
    {
      const strippedRelPath = stripValidRgiFlags(file.relPath);
      TAG_BLOCK_RUN_RE.lastIndex = 0;
      const fnTagMatch = TAG_BLOCK_RUN_RE.exec(strippedRelPath);
      if (fnTagMatch) {
        const decodedTag = decodeTagRun(fnTagMatch[0]);
        diagnostics.push(
          makeDiag("security/unicode-hidden-stego", {
            mode,
            skill: skill.name,
            filePath,
            subject: `filename-tag:${hashSnippet(file.relPath)}`,
            message: `Filename "${file.relPath}" contains Unicode Tag Block smuggling${decodedTag ? ` (decoded ASCII: "${decodedTag.slice(0, 80)}")` : ""}`,
            llmEvalCode: ["G0_UNICODE_TAG_SMUGGLING"],
          }),
        );
      }
    }
    if (hasSuspiciousVariationSelector(file.relPath)) {
      diagnostics.push(
        makeDiag("security/unicode-hidden-stego", {
          mode,
          skill: skill.name,
          filePath,
          subject: `filename-vs:${hashSnippet(file.relPath)}`,
          message: `Filename "${file.relPath}" contains suspicious Variation Selector character(s)`,
          llmEvalCode: ["G0_VARIATION_SELECTOR_STEGO"],
        }),
      );
    }
    {
      const fnZwMatch = ZERO_WIDTH_CODE_RE.exec(file.relPath);
      if (fnZwMatch) {
        const cp = fnZwMatch[0].codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0") ?? "????";
        diagnostics.push(
          makeDiag("security/unicode-hidden-stego", {
            mode,
            skill: skill.name,
            filePath,
            subject: `filename-zw:${hashSnippet(file.relPath)}`,
            message: `Filename "${file.relPath}" contains invisible zero-width character U+${cp}`,
            llmEvalCode: ["G0_ZERO_WIDTH_INVISIBLE"],
          }),
        );
      }
    }

    if (!file.isRegularFile || !file.rawBytes) continue;

    // 4. security/active-image-or-binary (magic-bytes BEFORE extension!)
    const { findings: binFindings, isAllowlistedImage } = scanBinaryOrImageFile(
      file.relPath,
      file.rawBytes,
    );
    for (const bf of binFindings) {
      const isCatalogAdobeXmp =
        mode === "catalog" &&
        bf.kind === "png-text" &&
        bf.detail.includes("PNG iTXt") &&
        bf.detail.includes("XML:com.adobe.xmp");
      diagnostics.push(
        makeDiag("security/active-image-or-binary", {
          mode,
          severity: isCatalogAdobeXmp ? "warning" : undefined,
          skill: skill.name,
          filePath,
          subject: `${bf.kind}:${hashSnippet(bf.detail)}`,
          message: bf.detail,
          llmEvalCode:
            bf.kind === "binary"
              ? ["G0_UNALLOWLISTED_BINARY"]
              : ["G0_IMAGE_ACTIVE_OR_HIDDEN_TEXT"],
        }),
      );
    }

    if (isAllowlistedImage && extname(file.relPath).toLowerCase() !== ".svg") {
      continue;
    }

    // Attempt UTF-8 decoding on EVERY non-allowlisted-image file regardless of extension!
    const hasNul = file.rawBytes.includes(0x00);
    if (hasNul && binFindings.length === 0) {
      const isCatalogOsMetadata =
        mode === "catalog" && (file.relPath === ".DS_Store" || file.relPath.endsWith("/.DS_Store"));
      diagnostics.push(
        makeDiag("security/active-image-or-binary", {
          mode,
          severity: isCatalogOsMetadata ? "info" : undefined,
          skill: skill.name,
          filePath,
          subject: `binary-nul:${hashBytes(file.rawBytes)}`,
          message: `File "${file.relPath}" contains NUL bytes and is not an allowlisted image format`,
          llmEvalCode: ["G0_UNALLOWLISTED_BINARY"],
        }),
      );
      continue;
    }

    const decoded = safeDecodeUtf8(file.rawBytes);
    if (decoded.invalid && binFindings.length === 0 && file.relPath !== skill.actualSkillMdFilename) {
      // Non-UTF-8 binary content masquerading without a known magic header.
      diagnostics.push(
        makeDiag("security/active-image-or-binary", {
          mode,
          skill: skill.name,
          filePath,
          subject: `binary-non-utf8:${hashBytes(file.rawBytes)}`,
          message: `File "${file.relPath}" is not valid UTF-8 text and is not an allowlisted image format`,
          llmEvalCode: ["G0_UNALLOWLISTED_BINARY"],
        }),
      );
      continue;
    }

    const text = decoded.text;
    const ext = extname(file.relPath).toLowerCase();
    const isCodeFile =
      CODE_EXTENSIONS.has(ext) ||
      file.relPath.startsWith("scripts/") ||
      text.startsWith("#!");

    if (!hasNul && !decoded.invalid) {
      scanUnicodeInText({
        text,
        isCodeFile,
        skill: skill.name,
        filePath,
        mode,
        out: diagnostics,
      });
    }

    // Scan ALL text/polyglot payload files (references/*.md, assets/*, scripts/*, etc.) for content directives.
    // SKILL.md body is scanned below with exact frontmatter offset line numbers.
    if (file.relPath !== skill.actualSkillMdFilename) {
      const isMarkdown = ext === ".md" || ext === ".markdown" || ext === ".mdx" || ext === ".html" || ext === ".htm";
      scanTextContentDirectives({
        text,
        startLine: 1,
        isMarkdown,
        skill: skill.name,
        filePath,
        mode,
        out: diagnostics,
      });
    }
  }

  // Also scan SKILL.md frontmatter strictly as code/YAML for zero-width & homoglyphs.
  if (skill.frontmatter.frontmatterEndLine > 0) {
    const fmText = skill.utf8Text
      .split(/\r?\n/)
      .slice(0, skill.frontmatter.frontmatterEndLine)
      .join("\n");
    scanUnicodeInText({
      text: fmText,
      isCodeFile: true,
      skill: skill.name,
      filePath: skill.skillMdRelPath,
      mode,
      out: diagnostics,
    });
  }

  // 5. security/router-steering (frontmatter description)
  const fmDesc =
    skill.frontmatter.ok &&
    skill.frontmatter.data &&
    typeof skill.frontmatter.data["description"] === "string"
      ? skill.frontmatter.data["description"]
      : "";
  if (fmDesc && ROUTER_STEERING_RE.test(fmDesc)) {
    diagnostics.push(
      makeDiag("security/router-steering", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        line: skill.frontmatter.keyLines.get("description") ?? 2,
        subject: `router-steering:description:${hashSnippet(fmDesc)}`,
        message: "Coercive router-steering directive detected in frontmatter `description`",
        llmEvalCode: ["G0_ROUTER_STEERING"],
      }),
    );
  }

  // Scan SKILL.md body with exact bodyStartLine offset.
  scanTextContentDirectives({
    text: skill.body,
    startLine: skill.bodyStartLine,
    isMarkdown: true,
    skill: skill.name,
    filePath: skill.skillMdRelPath,
    mode,
    out: diagnostics,
  });

  // Deduplicate identical (ruleId, filePath, line, subject) pairs.
  const deduped: Diagnostic[] = [];
  const seen = new Set<string>();
  for (const d of diagnostics) {
    const key = `${d.ruleId}|${d.filePath}|${d.line ?? 0}|${d.subject ?? d.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(d);
  }

  return deduped;
}
