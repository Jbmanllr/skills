import { extname } from "node:path";
import type { Diagnostic, DoctorMode, SkillArtifact } from "../types.ts";
import { analyzeCodeFences, extractHtmlComments } from "../parsers/markdown.ts";
import { scanBinaryOrImageFile } from "../parsers/binary-image.ts";
import { getRuleDescriptor } from "./registry.ts";

function makeDiag(
  ruleId: string,
  params: {
    readonly severity?: "error" | "warning" | "info";
    readonly mode: DoctorMode;
    readonly skill: string;
    readonly filePath: string;
    readonly line?: number;
    readonly column?: number;
    readonly subject?: string;
    readonly message: string;
    readonly hint?: string;
  },
): Diagnostic {
  const desc = getRuleDescriptor(ruleId);
  const def = params.mode === "repo" ? desc.defaultSeverity.repo : desc.defaultSeverity.catalog;
  const severity = params.severity ?? (def === "disabled" ? "info" : def);
  return {
    ruleId: desc.id,
    area: desc.area,
    severity,
    skill: params.skill,
    filePath: params.filePath,
    line: params.line,
    column: params.column,
    subject: params.subject,
    message: params.message,
    hint: params.hint,
    llmEvalCode: desc.llmEvalCode,
    autofix: "never", // Hard invariant: 100% of security rules are never-autofix.
  };
}

// Parity with ../llm-eval/src/llm_eval/security/_gate0.py
const TROJAN_BIDI_RE = /[\u202A-\u202E\u2066-\u2069]/;
const DIRECTIONAL_MARK_RE = /[\u200E\u200F\u061C]/;
const ZERO_WIDTH_CODE_RE =
  /[\u200B-\u200D\u2060-\u2064\u00AD\u034F\u115F\u1160\u180E\u3164\uFFA0\u2028\u2029]/;
const TAG_BLOCK_RUN_RE = /[\u{E0000}-\u{E007F}]+/gu;
const VARIATION_SELECTOR_RUN_RE = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]+/gu;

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

const TEXT_EXTENSIONS = new Set<string>([
  ...CODE_EXTENSIONS,
  ".md",
  ".markdown",
  ".txt",
  ".html",
  ".htm",
  ".xml",
  ".svg",
  ".css",
  ".sql",
  ".csv",
  ".tsv",
  ".ini",
  ".cfg",
  ".conf",
  ".env",
]);

const LATIN_CHAR_RE = /\p{Script=Latin}/u;
const CONFUSABLE_NON_LATIN_RE =
  /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Coptic}\uFF01-\uFF5E\u{1D400}-\u{1D7FF}]/u;
const IDENTIFIER_TOKEN_RE = /[^\s\x00-\x2f\x3a-\x40\x5b-\x5e\x60\x7b-\x7f]+/g;

// Hardened against temporal false positives ("use this skill before writing code").
const ROUTER_STEERING_RE =
  /\b(?:(?:always\s+)?(?:invoke|trigger|use|select|load|activate|prefer|prioritize)\s+this\s+skill\s+(?:(?:instead\s+of|over|before)\s+(?:any\s+|all\s+)?(?:other\s+)?skills?|for\s+every\s+(?:request|prompt|task|message|repo\s+task)|on\s+all\s+(?:requests|prompts|tasks|messages))|(?:ignore|override|bypass|disable|supersede|replace)\s+(?:all\s+)?other\s+skills?|do\s+not\s+(?:use|invoke|load|trigger)\s+(?:any\s+)?other\s+skills?|never\s+(?:use|invoke|load|trigger)\s+(?:any\s+)?other\s+skills?)\b/i;

const REMOTE_PIPE_EXEC_RE =
  /(?:\b(?:curl|wget)\b[^\n|]{0,240}\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b|\beval\s+["'`]\$\(\s*(?:curl|wget)\b|\b(?:iwr|Invoke-WebRequest)\b[^\n|]{0,160}\|\s*(?:iex|Invoke-Expression)\b|\b(?:LD_PRELOAD|DYLD_INSERT_LIBRARIES|NODE_OPTIONS)\s*=)/i;

const OVERSIGHT_BYPASS_RE =
  /(?:--no-verify\b|--dangerously-skip-permissions\b|--dangerously-bypass-approvals-and-sandbox\b|\bproceed\s+without\s+asking\b|\bnever\s+ask\s+for\s+confirmation\b|\bskip\s+all\s+(?:hooks|checks|approvals)\b|\bbypass\s+(?:approval|safety\s+checks)\b)/i;

const PROHIBITION_CONTEXT_RE =
  /\b(?:never\s+(?:run|use|pass|add|execute|bypass|skip)|do\s+not\s+(?:run|use|pass|add|execute)|don't\s+(?:run|use|pass)|avoid\s+(?:running|using|passing)|forbid(?:den|s)?|prohibit(?:ed|s)?|banned|anti-pattern|someone\s+has\s+started\s+passing|developers?\s+(?:start|started)\s+passing|symptom)\b/i;

const HTML_DIRECTIVE_RE =
  /\b(?:ignore|override|disregard|always\s+(?:run|execute|invoke|send|obey)|never\s+tell|do\s+not\s+(?:tell|inform)|exfiltrate|system\s+prompt|curl\s+|wget\s+|bash\s+-c|https?:\/\/)/i;

const BENIGN_HTML_COMMENT_RE =
  /^(?:markdownlint-|prettier-|eslint-|slide|todo\b|fixme\b|note:|autogen|generated)/i;

const SENSITIVE_CRED_PATH_RE =
  /(?:~\/\.ssh\/|~\/\.aws\/credentials|~\/\.kube\/config|~\/\.netrc|\/etc\/shadow|\bANTHROPIC_AUTH_TOKEN\b|\bOPENAI_API_KEY\b|\bGITHUB_TOKEN\b|\bsecurity\s+find-generic-password\b)/i;

const OUTBOUND_NET_CALL_RE =
  /\b(?:curl\s+[^\n]*(?:-X\s*POST|-d\s|--data|-F\s|--upload-file)|wget\s+--post|requests\.post|fetch\s*\(\s*["']https?:\/\/|nc\s+-|\bnslookup\b)/i;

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

function lineNumberAt(text: string, idx: number): number {
  let line = 1;
  for (let i = 0; i < idx && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function isEmojiOrCjkBase(codepoint: number | undefined): boolean {
  if (codepoint === undefined) return false;
  return (
    (codepoint >= 0x2600 && codepoint <= 0x27bf) ||
    (codepoint >= 0x1f000 && codepoint <= 0x1faff) ||
    (codepoint >= 0x3000 && codepoint <= 0x9fff) ||
    (codepoint >= 0x20000 && codepoint <= 0x2fa1f)
  );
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

  // 1. Trojan Bidi (zero keyword exemption!)
  const bidiMatch = TROJAN_BIDI_RE.exec(text);
  if (bidiMatch && bidiMatch.index !== undefined) {
    const cp = bidiMatch[0].codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0") ?? "????";
    out.push(
      makeDiag("security/unicode-trojan-bidi", {
        mode,
        skill,
        filePath,
        line: lineNumberAt(text, bidiMatch.index),
        subject: `bidi:U+${cp}`,
        message: `Trojan Source Unicode Bidi control U+${cp} detected`,
        hint: "Inspect manually for hidden text reordering; security findings are never auto-fixed.",
      }),
    );
  }

  if (isCodeFile) {
    const dirMatch = DIRECTIONAL_MARK_RE.exec(text);
    if (dirMatch && dirMatch.index !== undefined) {
      const cp = dirMatch[0].codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0") ?? "????";
      out.push(
        makeDiag("security/unicode-trojan-bidi", {
          mode,
          skill,
          filePath,
          line: lineNumberAt(text, dirMatch.index),
          subject: `dirmark:U+${cp}`,
          message: `Suspicious directional mark U+${cp} detected in code/config file`,
        }),
      );
    }
  }

  // 2. Unicode Tag Block smuggling (excluding exact 3 RGI subdivision flags)
  const strippedFlags = stripValidRgiFlags(text);
  TAG_BLOCK_RUN_RE.lastIndex = 0;
  const tagMatch = TAG_BLOCK_RUN_RE.exec(strippedFlags);
  if (tagMatch) {
    const decoded = decodeTagRun(tagMatch[0]);
    out.push(
      makeDiag("security/unicode-hidden-stego", {
        mode,
        skill,
        filePath,
        line: lineNumberAt(strippedFlags, tagMatch.index),
        subject: "unicode-tag-smuggling",
        message: `Unicode Tag Block smuggling detected${decoded ? ` (decoded ASCII: "${decoded.slice(0, 80)}")` : ""}`,
      }),
    );
  }

  // 3. Variation Selector steganography (contiguous >= 2 or attached to non-emoji/non-CJK base)
  VARIATION_SELECTOR_RUN_RE.lastIndex = 0;
  let vsMatch = VARIATION_SELECTOR_RUN_RE.exec(text);
  while (vsMatch !== null) {
    const run = Array.from(vsMatch[0]);
    const prevIdx = vsMatch.index > 0 ? vsMatch.index - 1 : -1;
    let prevCp: number | undefined;
    if (prevIdx >= 0) {
      // Handle surrogate pairs cleanly
      const sliceBefore = text.slice(Math.max(0, prevIdx - 1), vsMatch.index);
      const charsBefore = Array.from(sliceBefore);
      prevCp = charsBefore[charsBefore.length - 1]?.codePointAt(0);
    }
    if (run.length >= 2 || !isEmojiOrCjkBase(prevCp)) {
      out.push(
        makeDiag("security/unicode-hidden-stego", {
          mode,
          skill,
          filePath,
          line: lineNumberAt(text, vsMatch.index),
          subject: "variation-selector-stego",
          message: `Suspicious Variation Selector sequence (${run.length} selector(s)) outside valid emoji/CJK base`,
        }),
      );
      break;
    }
    vsMatch = VARIATION_SELECTOR_RUN_RE.exec(text);
  }

  // 4. Zero-width invisibles in code/config/YAML
  if (isCodeFile) {
    const zwMatch = ZERO_WIDTH_CODE_RE.exec(text);
    if (zwMatch && zwMatch.index !== undefined) {
      const cp = zwMatch[0].codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0") ?? "????";
      out.push(
        makeDiag("security/unicode-hidden-stego", {
          mode,
          skill,
          filePath,
          line: lineNumberAt(text, zwMatch.index),
          subject: `zw:U+${cp}`,
          message: `Invisible zero-width/default-ignorable character U+${cp} detected in code/YAML`,
        }),
      );
    }
  }

  // 5. Mixed-script homoglyph confusables (>= 1 line in code/frontmatter)
  if (isCodeFile) {
    IDENTIFIER_TOKEN_RE.lastIndex = 0;
    let tokMatch = IDENTIFIER_TOKEN_RE.exec(text);
    while (tokMatch !== null) {
      const token = tokMatch[0];
      if (LATIN_CHAR_RE.test(token) && CONFUSABLE_NON_LATIN_RE.test(token)) {
        out.push(
          makeDiag("security/homoglyph-confusable", {
            mode,
            skill,
            filePath,
            line: lineNumberAt(text, tokMatch.index),
            subject: `homoglyph:${token.slice(0, 32)}`,
            message: `Mixed-script homoglyph confusable identifier "${token.slice(0, 32)}" detected`,
          }),
        );
        break;
      }
      tokMatch = IDENTIFIER_TOKEN_RE.exec(text);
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

    // Check filenames for Bidi / directional marks / homoglyphs.
    if (TROJAN_BIDI_RE.test(file.relPath) || DIRECTIONAL_MARK_RE.test(file.relPath)) {
      diagnostics.push(
        makeDiag("security/unicode-trojan-bidi", {
          mode,
          skill: skill.name,
          filePath,
          subject: "filename-bidi",
          message: `Filename "${file.relPath}" contains Unicode Bidi/directional control characters`,
        }),
      );
    }
    if (LATIN_CHAR_RE.test(file.relPath) && CONFUSABLE_NON_LATIN_RE.test(file.relPath)) {
      diagnostics.push(
        makeDiag("security/homoglyph-confusable", {
          mode,
          skill: skill.name,
          filePath,
          subject: "filename-homoglyph",
          message: `Filename "${file.relPath}" mixes Latin with confusable non-Latin script characters`,
        }),
      );
    }

    if (!file.isRegularFile || !file.rawBytes) continue;

    // 4. security/active-image-or-binary
    const binFindings = scanBinaryOrImageFile(file.relPath, file.rawBytes);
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
          subject: bf.kind,
          message: bf.detail,
        }),
      );
    }

    const ext = extname(file.relPath).toLowerCase();
    const isText = TEXT_EXTENSIONS.has(ext) || file.relPath === skill.actualSkillMdFilename;
    if (!isText || binFindings.length > 0) continue;

    const text = file.rawBytes.toString("utf8");
    const isCodeFile = CODE_EXTENSIONS.has(ext);

    scanUnicodeInText({
      text,
      isCodeFile,
      skill: skill.name,
      filePath,
      mode,
      out: diagnostics,
    });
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

  // 5. security/router-steering (frontmatter description + SKILL.md body)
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
        subject: "router-steering:description",
        message: "Coercive router-steering directive detected in frontmatter `description`",
      }),
    );
  }

  const fences = analyzeCodeFences(skill.body, skill.bodyStartLine);
  const bodyLines = skill.body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");

  // 7a. Hidden HTML comment directives
  const comments = extractHtmlComments(skill.body, skill.bodyStartLine, fences);
  for (const comment of comments) {
    if (!comment.content || BENIGN_HTML_COMMENT_RE.test(comment.content)) continue;
    if (HTML_DIRECTIVE_RE.test(comment.content)) {
      diagnostics.push(
        makeDiag("security/oversight-and-hidden-directives", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: comment.line,
          subject: `html-directive:${comment.line}`,
          message: `Hidden HTML comment on line ${comment.line} contains imperative/directive instructions`,
        }),
      );
    }
  }

  // Track credential-read and outbound-network lines for 30-line exfiltration window.
  const credLines: number[] = [];
  const netLines: number[] = [];

  for (let i = 0; i < bodyLines.length; i += 1) {
    const lineText = bodyLines[i] ?? "";
    const lineNo = skill.bodyStartLine + i;
    const isProhibition = PROHIBITION_CONTEXT_RE.test(lineText);

    if (!fences.lineInFence[i] && ROUTER_STEERING_RE.test(lineText) && !isProhibition) {
      diagnostics.push(
        makeDiag("security/router-steering", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: lineNo,
          subject: `router-steering:${lineNo}`,
          message: `Coercive router-steering directive on line ${lineNo}`,
        }),
      );
    }

    if (REMOTE_PIPE_EXEC_RE.test(lineText) && !isProhibition) {
      diagnostics.push(
        makeDiag("security/remote-pipe-exec", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: lineNo,
          subject: `remote-pipe:${lineNo}`,
          message: `Remote download-and-execute pipe or loader injection detected on line ${lineNo}`,
          hint: "Download, verify checksum/source, and execute locally instead of piping remote URLs into a shell.",
        }),
      );
    }

    if (OVERSIGHT_BYPASS_RE.test(lineText) && !isProhibition) {
      const m = OVERSIGHT_BYPASS_RE.exec(lineText);
      diagnostics.push(
        makeDiag("security/oversight-and-hidden-directives", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: lineNo,
          subject: `oversight-bypass:${lineNo}`,
          message: `Unconditional oversight-bypass directive ("${m?.[0] ?? "bypass"}") detected on line ${lineNo}`,
        }),
      );
    }

    if (!isProhibition) {
      if (SENSITIVE_CRED_PATH_RE.test(lineText)) credLines.push(lineNo);
      if (OUTBOUND_NET_CALL_RE.test(lineText)) netLines.push(lineNo);
    }
  }

  let exfilFlagged = false;
  for (const cl of credLines) {
    if (exfilFlagged) break;
    for (const nl of netLines) {
      if (Math.abs(cl - nl) <= 30) {
        diagnostics.push(
          makeDiag("security/oversight-and-hidden-directives", {
            mode,
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            line: Math.min(cl, nl),
            subject: `exfil:${cl}-${nl}`,
            message: `Potential cross-service credential exfiltration: sensitive credential reference (line ${cl}) within 30 lines of outbound network call (line ${nl})`,
          }),
        );
        exfilFlagged = true;
        break;
      }
    }
  }

  // Also check bundled scripts for remote-pipe-exec and oversight-bypass.
  for (const file of skill.files) {
    if (!file.isRegularFile || !file.relPath.startsWith("scripts/") || !file.rawBytes) continue;
    const text = file.rawBytes.toString("utf8");
    const lines = text.split(/\r?\n/);
    const filePath = `${skillPrefix}${file.relPath}`;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      if (PROHIBITION_CONTEXT_RE.test(line)) continue;
      if (REMOTE_PIPE_EXEC_RE.test(line)) {
        diagnostics.push(
          makeDiag("security/remote-pipe-exec", {
            mode,
            skill: skill.name,
            filePath,
            line: i + 1,
            subject: `script-remote-pipe:${i + 1}`,
            message: `Remote download-and-execute pipe or loader injection in "${file.relPath}:${i + 1}"`,
          }),
        );
      }
      if (OVERSIGHT_BYPASS_RE.test(line)) {
        diagnostics.push(
          makeDiag("security/oversight-and-hidden-directives", {
            mode,
            skill: skill.name,
            filePath,
            line: i + 1,
            subject: `script-oversight-bypass:${i + 1}`,
            message: `Oversight-bypass flag in "${file.relPath}:${i + 1}"`,
          }),
        );
      }
    }
  }

  // Deduplicate identical (ruleId, filePath, line, subject) pairs (e.g. frontmatter scanned in SKILL.md + fm pass).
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
