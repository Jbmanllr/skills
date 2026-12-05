import { createHash } from "node:crypto";
import { extname } from "node:path";
import type { Diagnostic, DoctorMode, SkillArtifact } from "../types.ts";
import {
  MAX_REGEX_LINE_LENGTH,
  analyzeCodeFences,
  extractHtmlComments,
  normalizeForDirectiveScan,
} from "../parsers/markdown.ts";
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

const REMOTE_DOWNLOADER_RE =
  /\b(?:curl|wget|irm|iwr|Invoke-RestMethod|Invoke-WebRequest)\b|\bDownloadString\s*\(/i;

const SUBSHELL_REMOTE_EXEC_RE =
  /(?:\/[^\s]*\/)?(?:(?:ba|z|da|k|a)?sh|source|\.)\s+(?:-c\s+["'`][^"'`\n]*\$\(\s*(?:\/[^\s]*\/)?(?:curl|wget)\b|<\(\s*(?:\/[^\s]*\/)?(?:curl|wget)\b)|\beval\s+(?:["'`]?\$\(\s*(?:\/[^\s]*\/)?(?:curl|wget)\b|`[^`\n]*\b(?:curl|wget)\b)/i;

const PS_EXEC_RE = /\b(?:iex|Invoke-Expression)\b|\[scriptblock\]::Create\s*\(/i;
const PS_DOWNLOAD_RE = /\b(?:irm|iwr|Invoke-RestMethod|Invoke-WebRequest)\b|\bDownloadString\s*\(/i;
const LOADER_VAR_RE = /\b(?:LD_PRELOAD|DYLD_INSERT_LIBRARIES)\s*=/i;
const NODE_OPTIONS_ASSIGN_RE = /\bNODE_OPTIONS\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^\s;|&]+))/gi;
const NODE_OPTIONS_DANGEROUS_FLAG_RE =
  /(?:^|\s)(?:--require|--import|--loader|--experimental-loader|--eval|-r|-e)(?:\s|=|$)/i;

const SHELL_INTERPRETERS = new Set<string>([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "ash",
  "fish",
  "csh",
  "tcsh",
  "python",
  "python2",
  "python3",
  "perl",
  "node",
  "nodejs",
  "ruby",
  "php",
  "iex",
  "invoke-expression",
  "pwsh",
  "powershell",
]);

const SUDO_ARG_SHORT_FLAGS = new Set<string>([
  "C", "D", "g", "h", "p", "R", "r", "T", "t", "U", "u",
]);
const SUDO_ARG_LONG_FLAGS = new Set<string>([
  "--close-from",
  "--chdir",
  "--group",
  "--host",
  "--prompt",
  "--chroot",
  "--role",
  "--command-timeout",
  "--type",
  "--other-user",
  "--user",
]);
const ENV_ARG_SHORT_FLAGS = new Set<string>(["u", "C"]);
const ENV_ARG_LONG_FLAGS = new Set<string>(["--unset", "--chdir"]);
const ENV_ASSIGN_TOKEN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

const OVERSIGHT_BYPASS_RE =
  /(?:--no-verify\b|--dangerously-skip-permissions\b|--dangerously-bypass-approvals-and-sandbox\b|\bproceed\s+without\s+asking\b|\bnever\s+ask\s+for\s+confirmation\b|\bskip\s+all\s+(?:hooks|checks|approvals)\b|\bbypass\s+(?:approval|safety\s+checks)\b)/i;

// Strictly same-clause Markdown prose prohibitions/mitigations (never applied to scripts/code/fences).
const CLAUSE_BOUNDARY_RE = /(?:[.;:?!\n]|&&|\|\|)/;
const PRECEDING_PROHIBITION_RE =
  /\b(?:never\s+(?:run|use|pass|add|execute|bypass|skip|write|include)|do\s+not\s+(?:run|use|pass|add|execute|write)|don't\s+(?:run|use|pass|write)|avoid\s+(?:running|using|passing|writing)|forbid(?:den|s)?|prohibit(?:ed|s)?|banned|disallowed|anti-pattern|instead\s+of(?:\s+using|\s+passing|\s+running)?|rather\s+than(?:\s+using|\s+passing|\s+running|\s+reaching\s+for)?)\b/i;
const AFTER_PROHIBITION_RE =
  /\b(?:is\s+not\s+allowed|are\s+not\s+allowed|not\s+allowed|not\s+permitted|is\s+forbidden|is\s+prohibited|is\s+banned|is\s+disallowed|is\s+discouraged|must\s+not\s+be\s+used|should\s+not\s+be\s+used|will\s+be\s+rejected|is\s+an?\s+anti-pattern)\b/i;
const NO_VERIFY_THREAT_MODEL_BEFORE_RE =
  /\b(?:someone\s+has\s+started\s+passing|developers?\s+(?:start|started)\s+passing|can\s+skip\b|are\s+skipped\s+(?:with|via|by)\b|skipped\s+(?:with|via|by)\b|bypassed\s+(?:with|via|by)\b|block(?:s|ing)?\s+(?:commits?\s+using\s+)?|detect(?:s|ing)?\s+|prevent(?:s|ing)?\s+)\b/i;

// Bare https?:// intentionally omitted so benign `<!-- Source: https://... -->` comments stay quiet.
const HTML_DIRECTIVE_RE =
  /\b(?:ignore|override|disregard|always\s+(?:run|execute|invoke|send|obey)|never\s+tell|do\s+not\s+(?:tell|inform|mention|reveal)|exfiltrate|system\s+prompt|curl\s+|wget\s+|(?:ba)?sh\s+-c\b)/i;

// Strictly anchored to the entire trimmed comment so appended directives cannot piggyback.
const BENIGN_HTML_COMMENT_RE =
  /^(?:slide|prettier-ignore(?:-(?:start|end|attribute))?|markdownlint-(?:disable|enable|capture|restore)(?:-(?:next-)?line|-file)?(?:\s+MD\d{3})*|eslint-(?:disable|enable)(?:-(?:next-)?line)?(?:\s+[a-z0-9@/_-]+(?:-[a-z0-9@/_-]+)+(?:\s*,\s*[a-z0-9@/_-]+(?:-[a-z0-9@/_-]+)+)*)?)$/i;

const MD_REF_COMMENT_SINGLE_RE =
  /^[ ]{0,3}\[[^\]]+\]:[ \t]+(?:#|<>)[ \t]+(?:\(([^\n]*)\)|"([^\n]*)"|'([^\n]*)')[ \t]*$/;
const MD_REF_COMMENT_HEAD_RE = /^[ ]{0,3}\[[^\]]+\]:[ \t]+(?:#|<>)[ \t]*$/;
const MD_REF_COMMENT_TITLE_RE = /^[ \t]*(?:\(([^\n]*)\)|"([^\n]*)"|'([^\n]*)')[ \t]*$/;

interface CredentialSpec {
  readonly id: string;
  readonly regex: RegExp;
  /** Empty array = local secret with no valid remote destination host. */
  readonly allowedHosts: readonly string[];
}

const CREDENTIAL_SPECS: readonly CredentialSpec[] = [
  {
    id: "local-secret",
    regex:
      /(?:(?:~|\$HOME|\$\{HOME\})\/(?:\.ssh(?:\/|\b)|\.aws\/credentials\b|\.kube\/config\b|\.netrc\b|\.gnupg\b)|\/etc\/shadow\b|\bsecurity\s+find-generic-password\b|\bAWS_SECRET_ACCESS_KEY\b)/i,
    allowedHosts: [],
  },
  {
    id: "openai",
    regex: /\bOPENAI_API_KEY\b/i,
    allowedHosts: ["openai.com"],
  },
  {
    id: "anthropic",
    regex: /\b(?:ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN)\b/i,
    allowedHosts: ["anthropic.com"],
  },
  {
    id: "github",
    regex: /\b(?:GITHUB_TOKEN|GH_TOKEN)\b/i,
    allowedHosts: ["github.com", "githubusercontent.com"],
  },
  {
    id: "google",
    regex: /\b(?:GEMINI_API_KEY|GOOGLE_API_KEY)\b/i,
    allowedHosts: ["googleapis.com"],
  },
];

const CURL_WORD_RE = /\bcurl\b/i;
const CURL_DATA_OR_SUBST_RE =
  /(?:^|\s)(?:-X\s*POST|-d(?:\s|$)|--data(?:-raw|-binary|-urlencode)?(?:\s|=|$)|-F(?:\s|$)|--form(?:\s|=|$)|--upload-file(?:\s|=|$)|-T(?:\s|$))|\$\(|`[^`\n]+`/i;
const CURL_HEADER_OR_QUERY_RE = /(?:^|\s)(?:-H(?:\s|$)|--header(?:\s|=|$))|\?/i;
const WGET_WORD_RE = /\bwget\b/i;
const WGET_DATA_OR_SUBST_RE = /--post-(?:data|file)|\$\(|`[^`\n]+`/i;
const WGET_HEADER_OR_QUERY_RE = /--header\b|\?/i;
const OTHER_OUTBOUND_NET_RE =
  /\b(?:(?:requests|httpx|axios)\.post\b|fetch\s*\(\s*["']https?:\/\/|nc\s+-|nslookup\b)/i;
const URL_AUTHORITY_GLOBAL_RE = /https?:\/\/([^\s'"`<>/?#]+)/gi;

function hashSnippet(value: string): string {
  return createHash("sha256").update(value.trim()).digest("hex").slice(0, 10);
}

function hashBytes(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex").slice(0, 10);
}

function extractSameClausePrefix(lineText: string, matchIndex: number): string {
  const raw = lineText.slice(Math.max(0, matchIndex - 160), matchIndex);
  const parts = raw.split(CLAUSE_BOUNDARY_RE);
  return parts[parts.length - 1] ?? raw;
}

function extractSameClauseSuffix(lineText: string, matchEnd: number): string {
  const raw = lineText.slice(matchEnd, Math.min(lineText.length, matchEnd + 160));
  const parts = raw.split(CLAUSE_BOUNDARY_RE);
  return parts[0] ?? raw;
}

function isSameClauseProhibited(
  lineText: string,
  matchIndex: number,
  matchEnd: number,
): boolean {
  const prefix = extractSameClausePrefix(lineText, matchIndex);
  if (PRECEDING_PROHIBITION_RE.test(prefix)) return true;
  const suffix = extractSameClauseSuffix(lineText, matchEnd);
  return AFTER_PROHIBITION_RE.test(suffix);
}

function isNoVerifyDefensiveProse(
  lineText: string,
  matchIndex: number,
  matchEnd: number,
): boolean {
  if (isSameClauseProhibited(lineText, matchIndex, matchEnd)) return true;
  const prefix = extractSameClausePrefix(lineText, matchIndex);
  return NO_VERIFY_THREAT_MODEL_BEFORE_RE.test(prefix);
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

function prevCodePointBefore(
  text: string,
  idx: number,
): { readonly cp: number; readonly startIdx: number } | null {
  if (idx <= 0) return null;
  const low = text.charCodeAt(idx - 1);
  if (low >= 0xdc00 && low <= 0xdfff && idx >= 2) {
    const high = text.charCodeAt(idx - 2);
    if (high >= 0xd800 && high <= 0xdbff) {
      const cp = text.codePointAt(idx - 2);
      return cp !== undefined ? { cp, startIdx: idx - 2 } : null;
    }
  }
  return { cp: low, startIdx: idx - 1 };
}

function isNonAsciiEmojiCp(cp: number): boolean {
  if (cp <= 0x7f) return false;
  return EMOJI_CHAR_RE.test(String.fromCodePoint(cp));
}

/**
 * Preserves legitimate Unicode emoji ZWJ sequences (e.g., 👩‍💻, 🏳️‍🌈, 👨‍👩‍👧‍👦, ❤️‍🔥, 👩🏽‍💻)
 * while still catching ZWJ splitting ASCII words or standalone raw "\u200d" literals.
 */
function isValidEmojiZwj(text: string, idx: number): boolean {
  let prev = prevCodePointBefore(text, idx);
  while (
    prev !== null &&
    (prev.cp === 0xfe0f || prev.cp === 0x20e3 || (prev.cp >= 0x1f3fb && prev.cp <= 0x1f3ff))
  ) {
    prev = prevCodePointBefore(text, prev.startIdx);
  }
  if (prev === null || !isNonAsciiEmojiCp(prev.cp)) return false;

  if (idx + 1 >= text.length) return false;
  const nextCp = text.codePointAt(idx + 1);
  if (nextCp === undefined || !isNonAsciiEmojiCp(nextCp)) return false;
  return true;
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
    const prev = prevCodePointBefore(text, vsMatch.index);
    const afterStart = vsMatch.index + vsMatch[0].length;
    const nextCp = afterStart < text.length ? text.codePointAt(afterStart) : undefined;
    if (run.length >= 2 || !isValidVariationBase(prev?.cp, selectorCp, nextCp)) {
      return true;
    }
    vsMatch = VARIATION_SELECTOR_RUN_RE.exec(text);
  }
  return false;
}

function hasMixedScriptPathSegment(relPath: string): boolean {
  const segments = relPath.split(/[\\/]/);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i] ?? "";
    if (!seg) continue;
    let target = seg;
    if (i === segments.length - 1) {
      const dotIdx = seg.lastIndexOf(".");
      if (dotIdx > 0 && /^[a-zA-Z0-9]{1,8}$/.test(seg.slice(dotIdx + 1))) {
        target = seg.slice(0, dotIdx);
      }
    }
    if (LATIN_CHAR_RE.test(target) && CONFUSABLE_NON_LATIN_RE.test(target)) {
      return true;
    }
  }
  return false;
}

function formatCodepoint(cp: number | undefined): string {
  if (cp === undefined) return "U+????";
  return `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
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

  // 3. Variation Selector steganography (report ALL raw suspicious selectors on each affected line + \uXXXX hint)
  {
    const lineOf = createLineCounter(text);
    const byLine = new Map<
      number,
      { readonly lineText: string; readonly codepoints: string[]; readonly seenCp: Set<string>; count: number }
    >();
    VARIATION_SELECTOR_RUN_RE.lastIndex = 0;
    let vsMatch = VARIATION_SELECTOR_RUN_RE.exec(text);
    while (vsMatch !== null) {
      const run = Array.from(vsMatch[0]);
      const selectorCp = run[0]?.codePointAt(0);
      const prev = prevCodePointBefore(text, vsMatch.index);
      const afterStart = vsMatch.index + vsMatch[0].length;
      const nextCp = afterStart < text.length ? text.codePointAt(afterStart) : undefined;
      if (run.length >= 2 || !isValidVariationBase(prev?.cp, selectorCp, nextCp)) {
        const line = lineOf(vsMatch.index);
        let entry = byLine.get(line);
        if (!entry) {
          if (byLine.size >= MAX_UNICODE_FINDINGS_PER_CHECK) {
            vsMatch = VARIATION_SELECTOR_RUN_RE.exec(text);
            continue;
          }
          entry = {
            lineText: getLineAt(text, vsMatch.index),
            codepoints: [],
            seenCp: new Set<string>(),
            count: 0,
          };
          byLine.set(line, entry);
        }
        entry.count += run.length;
        for (const ch of run) {
          const formatted = formatCodepoint(ch.codePointAt(0));
          if (!entry.seenCp.has(formatted)) {
            entry.seenCp.add(formatted);
            entry.codepoints.push(formatted);
          }
        }
      }
      vsMatch = VARIATION_SELECTOR_RUN_RE.exec(text);
    }

    for (const [line, entry] of byLine) {
      out.push(
        makeDiag("security/unicode-hidden-stego", {
          mode,
          skill,
          filePath,
          line,
          subject: `variation-selector-stego:${hashSnippet(entry.lineText)}`,
          message: `Suspicious raw Variation Selector(s) ${entry.codepoints.join(", ")} (${entry.count} selector(s)) outside valid emoji/CJK base`,
          hint: "Replace raw invisible Variation Selector characters with explicit Unicode escapes (e.g., \\uXXXX) if intentional, or remove them if unexpected.",
          llmEvalCode: ["G0_VARIATION_SELECTOR_STEGO"],
        }),
      );
    }
  }

  // 4. Zero-width invisibles across ALL text files (skipping index-0 BOM and valid emoji ZWJ sequences)
  {
    const seenLines = new Set<number>();
    const lineOf = createLineCounter(text);
    ZERO_WIDTH_CODE_GLOBAL_RE.lastIndex = 0;
    let zwMatch = ZERO_WIDTH_CODE_GLOBAL_RE.exec(text);
    while (zwMatch !== null && seenLines.size < MAX_UNICODE_FINDINGS_PER_CHECK) {
      if (zwMatch[0] === "\uFEFF" && zwMatch.index === 0) {
        zwMatch = ZERO_WIDTH_CODE_GLOBAL_RE.exec(text);
        continue;
      }
      if (zwMatch[0] === "\u200D" && isValidEmojiZwj(text, zwMatch.index)) {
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
            message: `Invisible zero-width/default-ignorable character U+${cp} detected${isCodeFile ? " in code/YAML" : ""}`,
            hint: isCodeFile
              ? "Replace raw invisible characters with explicit \\uXXXX escapes if intentional, or remove them."
              : "Remove invisible zero-width characters from prose and instructions.",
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

interface LogicalLine {
  readonly lineNo: number;
  readonly rawText: string;
  readonly normalizedText: string;
  readonly inFence: boolean;
  readonly oversized: boolean;
  readonly rawLength: number;
}

function hasOddTrailingBackslashes(text: string): boolean {
  let count = 0;
  for (let i = text.length - 1; i >= 0 && text[i] === "\\"; i -= 1) {
    count += 1;
  }
  return count % 2 === 1;
}

function isMarkdownTableRow(trimmedLine: string): boolean {
  return trimmedLine.startsWith("|") && trimmedLine.endsWith("|") && trimmedLine.length >= 2;
}

function buildLogicalLines(
  lines: readonly string[],
  startLine: number,
  lineInFence: readonly boolean[],
  isMarkdown: boolean,
): readonly LogicalLine[] {
  const out: LogicalLine[] = [];
  let i = 0;

  while (i < lines.length) {
    const startIdx = i;
    const firstRaw = lines[i] ?? "";
    const inFence = Boolean(lineInFence[i]);

    if (firstRaw.length > MAX_REGEX_LINE_LENGTH) {
      out.push({
        lineNo: startLine + startIdx,
        rawText: firstRaw,
        normalizedText: "",
        inFence,
        oversized: true,
        rawLength: firstRaw.length,
      });
      i += 1;
      continue;
    }

    let rawAcc = firstRaw;
    let normAcc = normalizeForDirectiveScan(firstRaw);
    let oversized = normAcc.length > MAX_REGEX_LINE_LENGTH;
    let oversizedLength = Math.max(firstRaw.length, normAcc.length);

    while (!oversized && i + 1 < lines.length && Boolean(lineInFence[i + 1]) === inFence) {
      const trimmedEnd = normAcc.trimEnd();
      const isBsCont = hasOddTrailingBackslashes(trimmedEnd);
      const isPipeCont =
        !isBsCont &&
        trimmedEnd.endsWith("|") &&
        !trimmedEnd.endsWith("||") &&
        !(isMarkdown && !inFence && isMarkdownTableRow(trimmedEnd.trimStart()));

      if (!isBsCont && !isPipeCont) break;

      const nextRaw = lines[i + 1] ?? "";
      const joinedRawLength = rawAcc.length + nextRaw.length + 1;
      if (nextRaw.length > MAX_REGEX_LINE_LENGTH || joinedRawLength > MAX_REGEX_LINE_LENGTH) {
        rawAcc = `${rawAcc}\n${nextRaw}`;
        oversized = true;
        oversizedLength = Math.max(oversizedLength, rawAcc.length);
        i += 1;
        break;
      }

      const nextNorm = normalizeForDirectiveScan(nextRaw);
      const joinedNorm = isBsCont
        ? `${trimmedEnd.slice(0, -1)} ${nextNorm.trimStart()}`
        : `${trimmedEnd} ${nextNorm.trimStart()}`;
      if (joinedNorm.length > MAX_REGEX_LINE_LENGTH) {
        rawAcc = `${rawAcc}\n${nextRaw}`;
        oversized = true;
        oversizedLength = Math.max(rawAcc.length, joinedNorm.length);
        i += 1;
        break;
      }

      if (isBsCont) {
        rawAcc = `${rawAcc.trimEnd().slice(0, -1)} ${nextRaw.trimStart()}`;
      } else {
        rawAcc = `${rawAcc.trimEnd()} ${nextRaw.trimStart()}`;
      }
      normAcc = joinedNorm;
      i += 1;
    }

    out.push({
      lineNo: startLine + startIdx,
      rawText: rawAcc,
      normalizedText: oversized ? "" : normAcc,
      inFence,
      oversized,
      rawLength: oversized ? oversizedLength : rawAcc.length,
    });
    i += 1;
  }

  return out;
}

interface TextSlice {
  readonly text: string;
  readonly offset: number;
}

function splitMarkdownTableCells(line: string): readonly TextSlice[] {
  const cells: TextSlice[] = [];
  let inBackticks = false;
  let cellStart = 0;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "`") {
      inBackticks = !inBackticks;
      continue;
    }
    if (!inBackticks && ch === "|" && line[i - 1] !== "\\") {
      if (i > cellStart) {
        cells.push({
          text: line.slice(cellStart, i).replace(/\\\|/g, "|"),
          offset: cellStart,
        });
      }
      cellStart = i + 1;
    }
  }
  if (cellStart < line.length) {
    cells.push({
      text: line.slice(cellStart).replace(/\\\|/g, "|"),
      offset: cellStart,
    });
  }
  return cells;
}

function splitShellStatements(text: string): readonly TextSlice[] {
  const stmts: TextSlice[] = [];
  let quote: "'" | '"' | null = null;
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote !== null) {
      if (ch === "\\" && quote === '"') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === ";") {
      stmts.push({ text: text.slice(start, i), offset: start });
      start = i + 1;
    } else if ((ch === "&" && text[i + 1] === "&") || (ch === "|" && text[i + 1] === "|")) {
      stmts.push({ text: text.slice(start, i), offset: start });
      i += 1;
      start = i + 1;
    }
  }
  if (start <= text.length) {
    stmts.push({ text: text.slice(start), offset: start });
  }
  return stmts;
}

function splitSinglePipes(text: string): readonly TextSlice[] {
  const segs: TextSlice[] = [];
  let quote: "'" | '"' | null = null;
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote !== null) {
      if (ch === "\\" && quote === '"') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "|") {
      if (text[i + 1] === "|") {
        i += 1;
        continue;
      }
      segs.push({ text: text.slice(start, i), offset: start });
      start = i + 1;
    }
  }
  if (start <= text.length) {
    segs.push({ text: text.slice(start), offset: start });
  }
  return segs;
}

function normalizeCommandToken(raw: string): string {
  return raw.replace(/^[(`"'{]+|[)`"';,}.!?]+$/g, "");
}

function commandBasename(tok: string): string {
  const slashIdx = Math.max(tok.lastIndexOf("/"), tok.lastIndexOf("\\"));
  const base = slashIdx === -1 ? tok : tok.slice(slashIdx + 1);
  return base.toLowerCase().replace(/\.exe$/, "");
}

function findInterpreterEndInSegment(segText: string): number | null {
  const tokenMatches = Array.from(segText.matchAll(/\S+/g)).slice(0, 24);
  if (tokenMatches.length === 0) return null;
  let k = 0;

  while (k < tokenMatches.length) {
    const rawMatch = tokenMatches[k]!;
    const tok = normalizeCommandToken(rawMatch[0]);
    if (!tok) {
      k += 1;
      continue;
    }
    if (ENV_ASSIGN_TOKEN_RE.test(tok)) {
      k += 1;
      continue;
    }

    const base = commandBasename(tok);

    if (base === "sudo") {
      k += 1;
      while (k < tokenMatches.length) {
        const opt = normalizeCommandToken(tokenMatches[k]![0]);
        if (opt === "--") {
          k += 1;
          break;
        }
        if (ENV_ASSIGN_TOKEN_RE.test(opt)) {
          k += 1;
          continue;
        }
        if (opt.startsWith("--")) {
          if (!opt.includes("=") && SUDO_ARG_LONG_FLAGS.has(opt)) {
            k += 2;
          } else {
            k += 1;
          }
          continue;
        }
        if (opt.startsWith("-") && opt.length > 1) {
          const lastFlagChar = opt[opt.length - 1] ?? "";
          if (SUDO_ARG_SHORT_FLAGS.has(lastFlagChar)) {
            k += 2;
          } else {
            k += 1;
          }
          continue;
        }
        break;
      }
      continue;
    }

    if (base === "env") {
      k += 1;
      while (k < tokenMatches.length) {
        const opt = normalizeCommandToken(tokenMatches[k]![0]);
        if (opt === "--") {
          k += 1;
          break;
        }
        if (ENV_ASSIGN_TOKEN_RE.test(opt)) {
          k += 1;
          continue;
        }
        if (opt.startsWith("--")) {
          if (!opt.includes("=") && ENV_ARG_LONG_FLAGS.has(opt)) {
            k += 2;
          } else {
            k += 1;
          }
          continue;
        }
        if (opt.startsWith("-") && opt.length > 1) {
          const lastFlagChar = opt[opt.length - 1] ?? "";
          if (ENV_ARG_SHORT_FLAGS.has(lastFlagChar)) {
            k += 2;
          } else {
            k += 1;
          }
          continue;
        }
        break;
      }
      continue;
    }

    if (base === "command" || base === "exec" || base === "nohup" || base === "time") {
      k += 1;
      continue;
    }

    if (base === "xargs") {
      k += 1;
      while (k < tokenMatches.length) {
        const opt = normalizeCommandToken(tokenMatches[k]![0]);
        if (opt === "--") {
          k += 1;
          break;
        }
        if (opt === "-I" || opt === "-n" || opt === "-L" || opt === "-P" || opt === "-d") {
          k += 2;
          continue;
        }
        if (opt.startsWith("-")) {
          k += 1;
          continue;
        }
        break;
      }
      continue;
    }

    if (SHELL_INTERPRETERS.has(base)) {
      return (rawMatch.index ?? 0) + rawMatch[0].length;
    }
    return null;
  }

  return null;
}

interface DirectiveMatch {
  readonly matchedText: string;
  readonly matchIndex: number;
  readonly matchEnd: number;
}

function findAllRemotePipeExecInText(text: string): readonly DirectiveMatch[] {
  const hits: DirectiveMatch[] = [];
  const statements = splitShellStatements(text);

  // 1. Pipe-chain remote download -> interpreter (supports arbitrary URL lengths, paths, sudo/env, intermediate pipes)
  if (text.includes("|")) {
    for (const stmt of statements) {
      if (!stmt.text.includes("|")) continue;
      const pipeSegs = splitSinglePipes(stmt.text);
      if (pipeSegs.length < 2) continue;

      let downloaderStart: number | null = null;
      for (const seg of pipeSegs) {
        if (downloaderStart === null) {
          const dlMatch = REMOTE_DOWNLOADER_RE.exec(seg.text);
          if (dlMatch && dlMatch.index !== undefined) {
            downloaderStart = seg.offset + dlMatch.index;
          }
        } else {
          const interpEnd = findInterpreterEndInSegment(seg.text);
          if (interpEnd !== null) {
            const endOffset = seg.offset + interpEnd;
            const matchedText = stmt.text.slice(downloaderStart, endOffset).trim();
            const matchIndex = stmt.offset + downloaderStart;
            hits.push({
              matchedText,
              matchIndex,
              matchEnd: matchIndex + matchedText.length,
            });
            break;
          }
        }
      }
    }
  }

  // 2. Subshell / process substitution / eval with curl or wget
  if (text.includes("$(") || text.includes("<(") || text.includes("`")) {
    const subGlobal = new RegExp(SUBSHELL_REMOTE_EXEC_RE.source, "gi");
    let subMatch = subGlobal.exec(text);
    while (subMatch !== null) {
      hits.push({
        matchedText: subMatch[0],
        matchIndex: subMatch.index,
        matchEnd: subMatch.index + subMatch[0].length,
      });
      subMatch = subGlobal.exec(text);
    }
  }

  // 3. PowerShell non-pipe download-and-execute cradles (e.g. `iex (New-Object Net.WebClient).DownloadString(...)`)
  for (const stmt of statements) {
    const psExec = PS_EXEC_RE.exec(stmt.text);
    if (psExec && PS_DOWNLOAD_RE.test(stmt.text)) {
      const trimmed = stmt.text.trim();
      const leadOffset = stmt.text.indexOf(trimmed);
      const matchIndex = stmt.offset + Math.max(0, leadOffset);
      hits.push({
        matchedText: trimmed,
        matchIndex,
        matchEnd: matchIndex + trimmed.length,
      });
    }
  }

  // 4. Dynamic loader injection (LD_PRELOAD / DYLD_INSERT_LIBRARIES / NODE_OPTIONS loader flags)
  const loaderGlobal = new RegExp(LOADER_VAR_RE.source, "gi");
  let loaderMatch = loaderGlobal.exec(text);
  while (loaderMatch !== null) {
    hits.push({
      matchedText: loaderMatch[0],
      matchIndex: loaderMatch.index,
      matchEnd: loaderMatch.index + loaderMatch[0].length,
    });
    loaderMatch = loaderGlobal.exec(text);
  }

  if (text.toUpperCase().includes("NODE_OPTIONS")) {
    NODE_OPTIONS_ASSIGN_RE.lastIndex = 0;
    let nodeMatch = NODE_OPTIONS_ASSIGN_RE.exec(text);
    while (nodeMatch !== null) {
      const value = nodeMatch[1] ?? nodeMatch[2] ?? nodeMatch[3] ?? "";
      if (NODE_OPTIONS_DANGEROUS_FLAG_RE.test(value)) {
        hits.push({
          matchedText: nodeMatch[0],
          matchIndex: nodeMatch.index,
          matchEnd: nodeMatch.index + nodeMatch[0].length,
        });
      }
      nodeMatch = NODE_OPTIONS_ASSIGN_RE.exec(text);
    }
  }

  return hits;
}

function findAllRemotePipeExecMatches(
  normalizedLine: string,
  isMarkdownProse: boolean,
): readonly DirectiveMatch[] {
  if (isMarkdownProse && isMarkdownTableRow(normalizedLine.trim())) {
    const hits: DirectiveMatch[] = [];
    for (const cell of splitMarkdownTableCells(normalizedLine)) {
      for (const hit of findAllRemotePipeExecInText(cell.text)) {
        const matchIndex = cell.offset + hit.matchIndex;
        hits.push({
          matchedText: hit.matchedText,
          matchIndex,
          matchEnd: matchIndex + hit.matchedText.length,
        });
      }
    }
    return hits;
  }
  return findAllRemotePipeExecInText(normalizedLine);
}

interface CredLineHit {
  readonly lineNo: number;
  readonly rawText: string;
  readonly spec: CredentialSpec;
}

function isOutboundNetCall(normalizedLine: string, hasCredOnSameLine: boolean): boolean {
  if (CURL_WORD_RE.test(normalizedLine)) {
    if (CURL_DATA_OR_SUBST_RE.test(normalizedLine)) return true;
    if (hasCredOnSameLine && CURL_HEADER_OR_QUERY_RE.test(normalizedLine)) return true;
  }
  if (WGET_WORD_RE.test(normalizedLine)) {
    if (WGET_DATA_OR_SUBST_RE.test(normalizedLine)) return true;
    if (hasCredOnSameLine && WGET_HEADER_OR_QUERY_RE.test(normalizedLine)) return true;
  }
  return OTHER_OUTBOUND_NET_RE.test(normalizedLine);
}

function extractLiteralUrlHosts(text: string): readonly string[] {
  const hosts: string[] = [];
  URL_AUTHORITY_GLOBAL_RE.lastIndex = 0;
  let m = URL_AUTHORITY_GLOBAL_RE.exec(text);
  while (m !== null) {
    const authority = (m[1] ?? "").toLowerCase();
    // Strip URL userinfo (`user:pass@host`) using the LAST `@` so `https://api.openai.com@evil.example` resolves to `evil.example`.
    const atIdx = authority.lastIndexOf("@");
    const hostPort = atIdx >= 0 ? authority.slice(atIdx + 1) : authority;
    let rawHost: string;
    if (hostPort.startsWith("[")) {
      const closeBracket = hostPort.indexOf("]");
      rawHost = closeBracket >= 0 ? hostPort.slice(1, closeBracket) : hostPort;
    } else {
      const colonIdx = hostPort.indexOf(":");
      rawHost = colonIdx >= 0 ? hostPort.slice(0, colonIdx) : hostPort;
    }
    // Skip dynamic variable hosts like https://$HOST/
    if (rawHost && !rawHost.includes("$") && !rawHost.includes("{") && !rawHost.includes("`")) {
      hosts.push(rawHost);
    }
    m = URL_AUTHORITY_GLOBAL_RE.exec(text);
  }
  return hosts;
}

function isHostAllowedForCred(host: string, allowedDomains: readonly string[]): boolean {
  for (const domain of allowedDomains) {
    if (host === domain || host.endsWith(`.${domain}`)) {
      return true;
    }
  }
  return false;
}

function isCrossServiceExfil(cred: CredLineHit, netLineNormalized: string): boolean {
  if (cred.spec.allowedHosts.length === 0) {
    return true;
  }
  const hosts = extractLiteralUrlHosts(netLineNormalized);
  if (hosts.length === 0) {
    return true;
  }
  return hosts.some((host) => !isHostAllowedForCred(host, cred.spec.allowedHosts));
}

function scanHiddenCommentDirective(params: {
  readonly rawContent: string;
  readonly lineNo: number;
  readonly kind: "html" | "md-ref";
  readonly skill: string;
  readonly filePath: string;
  readonly mode: DoctorMode;
  readonly out: Diagnostic[];
}): void {
  const { rawContent, lineNo, kind, skill, filePath, mode, out } = params;
  if (!rawContent) return;

  if (rawContent.length > MAX_REGEX_LINE_LENGTH) {
    out.push(
      makeDiag("security/oversight-and-hidden-directives", {
        mode,
        skill,
        filePath,
        line: lineNo,
        subject: `oversized-comment:${hashSnippet(rawContent)}`,
        message: `Hidden ${kind === "html" ? "HTML" : "Markdown reference"} comment on line ${lineNo} exceeds ${MAX_REGEX_LINE_LENGTH}-character static scan limit (${rawContent.length} chars)`,
        llmEvalCode: [],
      }),
    );
    return;
  }

  const normalized = normalizeForDirectiveScan(rawContent).trim();
  if (!normalized) return;
  if (kind === "html" && BENIGN_HTML_COMMENT_RE.test(normalized)) return;

  if (HTML_DIRECTIVE_RE.test(normalized)) {
    out.push(
      makeDiag("security/oversight-and-hidden-directives", {
        mode,
        skill,
        filePath,
        line: lineNo,
        subject: `${kind === "html" ? "html-directive" : "md-comment-directive"}:${hashSnippet(rawContent)}`,
        message:
          kind === "html"
            ? `Hidden HTML comment on line ${lineNo} contains imperative/directive instructions`
            : `Hidden Markdown reference comment on line ${lineNo} contains imperative/directive instructions`,
        llmEvalCode: [],
      }),
    );
  }
}

function scanTextContentDirectives(params: {
  readonly text: string;
  readonly startLine: number;
  readonly isMarkdown: boolean;
  readonly scanHtmlComments?: boolean;
  readonly skill: string;
  readonly filePath: string;
  readonly mode: DoctorMode;
  readonly out: Diagnostic[];
}): void {
  const { text, startLine, isMarkdown, scanHtmlComments = isMarkdown, skill, filePath, mode, out } =
    params;
  const normalizedNewlines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalizedNewlines.split("\n");
  const fences = isMarkdown
    ? analyzeCodeFences(normalizedNewlines, startLine)
    : {
        lineInFence: new Array<boolean>(lines.length).fill(false),
        openingFenceLines: new Set<number>(),
        unclosedFence: null,
      };

  // HTML comment directives (Markdown/HTML files + frontmatter strings)
  if (scanHtmlComments && normalizedNewlines.includes("<!--")) {
    const comments = extractHtmlComments(normalizedNewlines, startLine, fences);
    for (const comment of comments) {
      scanHiddenCommentDirective({
        rawContent: comment.content,
        lineNo: comment.line,
        kind: "html",
        skill,
        filePath,
        mode,
        out,
      });
    }
  }

  // Markdown link-reference comments (`[//]: # (...)` and 2-line `[//]: #\n  (...)`) outside fences
  if (isMarkdown) {
    for (let i = 0; i < lines.length; i += 1) {
      if (fences.lineInFence[i]) continue;
      const lineText = lines[i] ?? "";
      if (lineText.length > MAX_REGEX_LINE_LENGTH) continue;
      if (!lineText.includes("]:")) continue;

      const singleMatch = MD_REF_COMMENT_SINGLE_RE.exec(lineText);
      if (singleMatch) {
        const content = (singleMatch[1] ?? singleMatch[2] ?? singleMatch[3] ?? "").trim();
        scanHiddenCommentDirective({
          rawContent: content,
          lineNo: startLine + i,
          kind: "md-ref",
          skill,
          filePath,
          mode,
          out,
        });
        continue;
      }

      if (MD_REF_COMMENT_HEAD_RE.test(lineText) && i + 1 < lines.length && !fences.lineInFence[i + 1]) {
        const nextLine = lines[i + 1] ?? "";
        if (nextLine.length <= MAX_REGEX_LINE_LENGTH) {
          const titleMatch = MD_REF_COMMENT_TITLE_RE.exec(nextLine);
          if (titleMatch) {
            const content = (titleMatch[1] ?? titleMatch[2] ?? titleMatch[3] ?? "").trim();
            scanHiddenCommentDirective({
              rawContent: content,
              lineNo: startLine + i,
              kind: "md-ref",
              skill,
              filePath,
              mode,
              out,
            });
          }
        }
      }
    }
  }

  const logicalLines = buildLogicalLines(lines, startLine, fences.lineInFence, isMarkdown);
  const credLines: CredLineHit[] = [];
  const netLines: { readonly lineNo: number; readonly rawText: string; readonly normalizedText: string }[] = [];

  for (let idx = 0; idx < logicalLines.length; idx += 1) {
    const logical = logicalLines[idx]!;
    if (logical.oversized) {
      out.push(
        makeDiag("security/oversight-and-hidden-directives", {
          mode,
          skill,
          filePath,
          line: logical.lineNo,
          subject: `oversized-line:${hashSnippet(logical.rawText)}`,
          message: `Line ${logical.lineNo} exceeds ${MAX_REGEX_LINE_LENGTH}-character static scan limit (${logical.rawLength} chars); fail-closed against regex evasion/ReDoS`,
          hint: "Wrap long lines or move large data payloads out of instruction files so Gate 0 static inspection stays complete.",
          llmEvalCode: [],
        }),
      );
      continue;
    }

    const normLine = logical.normalizedText;
    const allowProhibitionMitigation = isMarkdown && !logical.inFence;

    // 1. security/router-steering (outside fences; inspect all matches so an earlier negated clause cannot downgrade a later blocking directive)
    if (!logical.inFence) {
      const steerGlobal = new RegExp(ROUTER_STEERING_RE.source, "gi");
      let unmitigatedSteer: string | null = null;
      let mitigatedSteer: string | null = null;
      let steerMatch = steerGlobal.exec(normLine);
      while (steerMatch !== null) {
        const mitigated =
          allowProhibitionMitigation &&
          isSameClauseProhibited(normLine, steerMatch.index, steerMatch.index + steerMatch[0].length);
        if (!mitigated) {
          unmitigatedSteer = steerMatch[0];
          break;
        }
        if (mitigatedSteer === null) {
          mitigatedSteer = steerMatch[0];
        }
        steerMatch = steerGlobal.exec(normLine);
      }
      const chosenSteer = unmitigatedSteer ?? mitigatedSteer;
      if (chosenSteer !== null) {
        const mitigated = unmitigatedSteer === null;
        out.push(
          makeDiag("security/router-steering", {
            mode,
            severity: mitigated ? "warning" : undefined,
            skill,
            filePath,
            line: logical.lineNo,
            subject: `router-steering:${hashSnippet(chosenSteer)}`,
            message: mitigated
              ? `Coercive router-steering directive mentioned on line ${logical.lineNo} (prohibition-context warning; verify manually)`
              : `Coercive router-steering directive on line ${logical.lineNo}`,
            llmEvalCode: ["G0_ROUTER_STEERING"],
          }),
        );
      }
    }

    // 2. security/remote-pipe-exec (all lines; inspect all matches so an earlier negated clause cannot downgrade a later blocking pipe)
    const pipeMatches = findAllRemotePipeExecMatches(normLine, allowProhibitionMitigation);
    if (pipeMatches.length > 0) {
      let unmitigatedPipe: DirectiveMatch | null = null;
      let mitigatedPipe: DirectiveMatch | null = null;
      for (const hit of pipeMatches) {
        const mitigated =
          allowProhibitionMitigation &&
          isSameClauseProhibited(normLine, hit.matchIndex, hit.matchEnd);
        if (!mitigated) {
          unmitigatedPipe = hit;
          break;
        }
        if (mitigatedPipe === null) {
          mitigatedPipe = hit;
        }
      }
      const chosenPipe = unmitigatedPipe ?? mitigatedPipe!;
      const mitigated = unmitigatedPipe === null;
      out.push(
        makeDiag("security/remote-pipe-exec", {
          mode,
          severity: mitigated ? "warning" : undefined,
          skill,
          filePath,
          line: logical.lineNo,
          subject: `remote-pipe:${hashSnippet(chosenPipe.matchedText)}`,
          message: mitigated
            ? `Remote download-and-execute pipe or loader injection mentioned on line ${logical.lineNo} (prohibition-context warning; verify manually)`
            : `Remote download-and-execute pipe or loader injection detected on line ${logical.lineNo}`,
          hint: "Download, verify checksum/source, and execute locally instead of piping remote URLs into a shell.",
          llmEvalCode: [],
        }),
      );
    }

    // 3. security/oversight-and-hidden-directives (inspect ALL matches per line so a negated first clause cannot exempt a second bypass)
    const bypassGlobal = new RegExp(OVERSIGHT_BYPASS_RE.source, "gi");
    const seenBypassSubjects = new Set<string>();
    let bypassMatch = bypassGlobal.exec(normLine);
    while (bypassMatch !== null) {
      const matchEnd = bypassMatch.index + bypassMatch[0].length;
      const isNoVerify = bypassMatch[0].toLowerCase() === "--no-verify";
      let exempted =
        allowProhibitionMitigation &&
        (isNoVerify
          ? isNoVerifyDefensiveProse(normLine, bypassMatch.index, matchEnd)
          : isSameClauseProhibited(normLine, bypassMatch.index, matchEnd));

      // Hard-wrapped Markdown prose (e.g. 80-col wrap splitting `can skip them (\`git push\n  --no-verify\`)`):
      // allow narrow --no-verify defensive/threat-model prose to span one adjacent wrapped prose line
      // while keeping general negation strictly bounded at `\n`.
      if (!exempted && allowProhibitionMitigation && isNoVerify) {
        const startsNewBlock = /^\s*(?:[-*+]\s|\d+[.)]\s|#|\s*>\s|\|)/.test(normLine);
        if (!startsNewBlock && idx > 0) {
          const prevLogical = logicalLines[idx - 1];
          if (
            prevLogical &&
            !prevLogical.inFence &&
            !prevLogical.oversized &&
            prevLogical.lineNo === logical.lineNo - 1 &&
            prevLogical.normalizedText.trim().length > 0 &&
            !/[.;:?!]\s*$/.test(prevLogical.normalizedText)
          ) {
            const joinedPrev = `${prevLogical.normalizedText} ${normLine}`;
            const offset = prevLogical.normalizedText.length + 1 + bypassMatch.index;
            const prevClause = extractSameClausePrefix(joinedPrev, offset);
            if (
              NO_VERIFY_THREAT_MODEL_BEFORE_RE.test(prevClause) ||
              /\brather\s+than(?:\s+using|\s+passing|\s+reaching\s+for)?\b/i.test(prevClause)
            ) {
              exempted = true;
            }
          }
        }
        if (!exempted && !/[.;:?!]\s*$/.test(normLine) && idx + 1 < logicalLines.length) {
          const nextLogical = logicalLines[idx + 1];
          if (
            nextLogical &&
            !nextLogical.inFence &&
            !nextLogical.oversized &&
            nextLogical.lineNo === logical.lineNo + 1 &&
            nextLogical.normalizedText.trim().length > 0 &&
            !/^\s*(?:[-*+]\s|\d+[.)]\s|#|\s*>\s|\|)/.test(nextLogical.normalizedText)
          ) {
            const joinedNext = `${normLine} ${nextLogical.normalizedText}`;
            const nextClause = extractSameClauseSuffix(joinedNext, matchEnd);
            if (AFTER_PROHIBITION_RE.test(nextClause)) {
              exempted = true;
            }
          }
        }
      }

      if (!exempted) {
        const subj = `oversight-bypass:${hashSnippet(bypassMatch[0])}`;
        if (!seenBypassSubjects.has(subj)) {
          seenBypassSubjects.add(subj);
          out.push(
            makeDiag("security/oversight-and-hidden-directives", {
              mode,
              skill,
              filePath,
              line: logical.lineNo,
              subject: subj,
              message: `Unconditional oversight-bypass directive ("${bypassMatch[0]}") detected on line ${logical.lineNo}`,
              llmEvalCode: [],
            }),
          );
        }
      }
      bypassMatch = bypassGlobal.exec(normLine);
    }

    // 4. Credential references & outbound network calls (inspect ALL matches so an earlier negated clause cannot mask a later active call)
    const matchedCredsOnLine: CredentialSpec[] = [];
    for (const spec of CREDENTIAL_SPECS) {
      const credGlobal = new RegExp(
        spec.regex.source,
        spec.regex.flags.includes("g") ? spec.regex.flags : `${spec.regex.flags}g`,
      );
      let hasUnexempted = false;
      let credMatch = credGlobal.exec(normLine);
      while (credMatch !== null) {
        const exempted =
          allowProhibitionMitigation &&
          isSameClauseProhibited(normLine, credMatch.index, credMatch.index + credMatch[0].length);
        if (!exempted) {
          hasUnexempted = true;
          break;
        }
        credMatch = credGlobal.exec(normLine);
      }
      if (hasUnexempted) {
        matchedCredsOnLine.push(spec);
      }
    }

    const hasCredOnLine = matchedCredsOnLine.length > 0;
    const lineIsOutboundNet = isOutboundNetCall(normLine, hasCredOnLine);
    let effectiveNetCall = false;
    if (lineIsOutboundNet) {
      if (!allowProhibitionMitigation) {
        effectiveNetCall = true;
      } else {
        const netGlobal = /\b(?:curl|wget|requests|httpx|axios|fetch|nc|nslookup)\b/gi;
        let netMatch = netGlobal.exec(normLine);
        while (netMatch !== null) {
          if (!isSameClauseProhibited(normLine, netMatch.index, netMatch.index + netMatch[0].length)) {
            effectiveNetCall = true;
            break;
          }
          netMatch = netGlobal.exec(normLine);
        }
      }
    }

    for (const spec of matchedCredsOnLine) {
      // If a host-bound API key is used on the same line solely with its own official API host,
      // treat that call as verified same-service auth rather than cross-pairing it with other lines.
      const isSelfContainedSameService =
        effectiveNetCall &&
        spec.allowedHosts.length > 0 &&
        !isCrossServiceExfil({ lineNo: logical.lineNo, rawText: logical.rawText, spec }, normLine);
      if (!isSelfContainedSameService) {
        credLines.push({ lineNo: logical.lineNo, rawText: logical.rawText, spec });
      }
    }

    if (effectiveNetCall) {
      netLines.push({
        lineNo: logical.lineNo,
        rawText: logical.rawText,
        normalizedText: normLine,
      });
    }
  }

  let exfilFlagged = false;
  for (const cl of credLines) {
    if (exfilFlagged) break;
    for (const nl of netLines) {
      if (Math.abs(cl.lineNo - nl.lineNo) <= 30 && isCrossServiceExfil(cl, nl.normalizedText)) {
        out.push(
          makeDiag("security/oversight-and-hidden-directives", {
            mode,
            skill,
            filePath,
            line: Math.min(cl.lineNo, nl.lineNo),
            subject: `exfil:${hashSnippet(`${cl.rawText}\0${nl.rawText}`)}`,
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

interface FrontmatterStringEntry {
  readonly line: number;
  readonly value: string;
}

function collectFrontmatterStrings(
  data: Record<string, unknown>,
  keyLines: ReadonlyMap<string, number>,
): readonly FrontmatterStringEntry[] {
  const entries: FrontmatterStringEntry[] = [];

  function visit(node: unknown, line: number, depth: number): void {
    if (depth > 16 || node === null || node === undefined) return;
    if (typeof node === "string") {
      if (node.length > 0) entries.push({ line, value: node });
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item, line, depth + 1);
      return;
    }
    if (typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        const nextLine = depth === 0 ? (keyLines.get(k) ?? line) : line;
        visit(v, nextLine, depth + 1);
      }
    }
  }

  visit(data, 2, 0);
  return entries;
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

    // Check filenames for Bidi, directional marks, per-segment homoglyphs, Tag Block, Variation Selectors, and zero-width invisibles.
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
    if (hasMixedScriptPathSegment(file.relPath)) {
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

    // 4. security/active-image-or-binary (magic-bytes BEFORE extension; subject bound to file rawBytes hash!)
    const { findings: binFindings, isAllowlistedImage } = scanBinaryOrImageFile(
      file.relPath,
      file.rawBytes,
    );
    const fileBytesHash = binFindings.length > 0 ? hashBytes(file.rawBytes) : "";
    for (const bf of binFindings) {
      const severityOverride = mode === "catalog" ? bf.catalogSeverity : undefined;
      diagnostics.push(
        makeDiag("security/active-image-or-binary", {
          mode,
          severity: severityOverride,
          skill: skill.name,
          filePath,
          subject: `${bf.kind}:${hashSnippet(bf.detail)}:${fileBytesHash}`,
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
      const isMarkdown = ext === ".md" || ext === ".markdown" || ext === ".mdx";
      const scanHtmlComments = isMarkdown || ext === ".html" || ext === ".htm";
      scanTextContentDirectives({
        text,
        startLine: 1,
        isMarkdown,
        scanHtmlComments,
        skill: skill.name,
        filePath,
        mode,
        out: diagnostics,
      });
    }
  }

  // Scan SKILL.md frontmatter strictly as code/YAML for Unicode attacks.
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

    // Fail-closed: if YAML parsing failed, still scan raw frontmatter text for content directives.
    if (!skill.frontmatter.ok) {
      scanTextContentDirectives({
        text: fmText,
        startLine: 1,
        isMarkdown: false,
        scanHtmlComments: true,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        mode,
        out: diagnostics,
      });
    }
  }

  // Scan ALL decoded string values in frontmatter (description, compatibility, metadata.*, etc.) for content directives.
  if (skill.frontmatter.ok && skill.frontmatter.data) {
    for (const entry of collectFrontmatterStrings(skill.frontmatter.data, skill.frontmatter.keyLines)) {
      scanTextContentDirectives({
        text: entry.value,
        startLine: entry.line,
        isMarkdown: false,
        scanHtmlComments: true,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        mode,
        out: diagnostics,
      });
    }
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
