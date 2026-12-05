import { existsSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  Diagnostic,
  DoctorMode,
  DoctorTarget,
  SkillArtifact,
} from "../types.ts";
import {
  EXPERIMENTAL_SPEC_KEY,
  HARNESS_LIMITS,
  KNOWN_HARNESS_FRONTMATTER_KEYS,
  OPEN_PORTABLE_FRONTMATTER_KEYS,
  SPEC_LIMITS,
} from "../thresholds.ts";
import {
  analyzeCodeFences,
  countCodepoints,
  extractLinkAndProsePaths,
  levenshtein,
} from "../parsers/markdown.ts";
import { safeDecodeUtf8 } from "../discovery.ts";
import { makeDiag } from "./diag.ts";

interface LockInPattern {
  readonly id: string;
  readonly label: string | ((match: RegExpExecArray) => string);
  readonly regex: RegExp;
  readonly hint: string;
  readonly filter?: (lineText: string, match: RegExpExecArray) => boolean;
}

const PRECEDING_PROHIBITION_RE =
  /\b(?:never\s+(?:use|call|run|put|ship|reference|hardcode|embed|write|rely\s+on)|do\s+not\s+(?:use|call|run|put|ship|reference|hardcode|embed|write)|don't\s+(?:use|call|run|put|ship|reference|hardcode)|avoid\s+(?:using|calling|referencing|hardcoding)|forbid(?:den|s)?|ban(?:ned|s)?|disallow(?:ed|s)?|reject(?:ed|s)?|omit|anti-pattern)\b/i;

const SASS_CSS_VAR_PREFIX_RE =
  /^(?:primary|secondary|accent|neutral|surface|bg|background|fg|foreground|text|font|border|color|spacing|space|size|radius|shadow|z|breakpoint|grid|container|header|footer|nav|btn|button|input|link|card|modal|theme|brand)-/;

function isPrecededByProhibition(lineText: string, matchIndex: number): boolean {
  const windowStart = Math.max(0, matchIndex - 200);
  const rawPrefix = lineText.slice(windowStart, matchIndex);
  const clause = rawPrefix.split(/(?:[.?!]\s+|;\s+|\binstead\b)/i).at(-1) ?? rawPrefix;
  return PRECEDING_PROHIBITION_RE.test(clause);
}

const HARNESS_LOCK_IN_PATTERNS: readonly LockInPattern[] = [
  {
    id: "tool:skill-tool",
    label: (match) => {
      const rawName = (match[1] ?? match[2] ?? "Skill").toLowerCase();
      return `${rawName.charAt(0).toUpperCase()}${rawName.slice(1)} tool`;
    },
    regex: /(?<=^|[\s(/'"])(?:the\s+)?(?:`(Skill|Task|Bash)`|(Skill|Task|Bash))\s+tool\b/i,
    hint: 'Use neutral wording ("load and follow the <name> skill", "run the command", "spawn a subagent").',
  },
  {
    id: "tool:vendor-tool-name",
    label: "vendor tool name",
    regex: /\b(?:AskUserQuestion|AskQuestion|EnterPlanMode|ExitPlanMode|TaskCreate|TaskUpdate|TodoWrite|WebFetch|WebSearch|NotebookEdit|apply_patch|invoke_subagent|spawn_agent|run_shell_command|present_files)\b/,
    hint: "Use capability-neutral verbs (ask the user in plain text, run the command, spawn subagents if supported).",
  },
  {
    id: "tool:mcp-prefix",
    label: "mcp__",
    regex: /\bmcp__[a-zA-Z0-9_-]+\b/,
    hint: "Describe the capability neutrally rather than hardcoding Claude MCP tool prefixes.",
  },
  {
    id: "dsl:shell-bang",
    label: "!`cmd`",
    regex: /(?<=^|[\s(])!`[^`\n]+`/,
    hint: "Claude Code inline shell injection (!`cmd`) prints verbatim on other harnesses; instruct the agent to run a script instead.",
  },
  {
    id: "dsl:arguments",
    label: "$ARGUMENTS",
    regex: /\$ARGUMENTS(?:\[\d+\])?\b/,
    hint: "Refer to the user's request in plain prose instead of Claude Code's $ARGUMENTS macro.",
  },
  {
    id: "dsl:claude-env",
    label: "${CLAUDE_*}",
    regex: /\$\{CLAUDE_[A-Z0-9_]+\}/,
    hint: "Use relative paths from the skill root (references/..., scripts/...) instead of ${CLAUDE_*} variables.",
  },
  {
    id: "dsl:codex-home",
    label: "$CODEX_HOME",
    regex: /\$CODEX_HOME\b/,
    hint: "Reference .agents/skills/ rather than Codex-specific $CODEX_HOME.",
  },
  {
    id: "dsl:codex-skill-sigil",
    label: "$skill-name",
    regex: /(?<=^|[\s(`])\$([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b/,
    hint: 'Codex "$skill-name" syntax is not portable; write "the <name> skill" in plain prose.',
    filter: (lineText, match) => {
      const slug = match[1] ?? "";
      // Exempt CSS/Sass variable declarations (`$primary-color: #fff`) and property values (`color: $primary-color`).
      const matchEnd = match.index + match[0].length;
      const after = lineText.slice(matchEnd);
      const before = lineText.slice(0, match.index);
      if (/^\s*:/.test(after)) return false;
      if (/[a-z-]+\s*:\s*$/.test(before)) return false;
      if (SASS_CSS_VAR_PREFIX_RE.test(slug)) return false;
      return true;
    },
  },
  {
    id: "dsl:ultrathink",
    label: "ultrathink",
    regex: /\bultrathink\b/i,
    hint: "Remove Claude-specific keyword 'ultrathink'.",
  },
  {
    id: "path:vendor-dir",
    label: "vendor config path",
    regex: /(?:~\/|\$HOME\/|\$\{HOME\}\/|(?<=^|[\s(`'"/]))(?:\.claude\/|\.cursor\/|\.codex\/|\.gemini\/|\.grok\/|\.devin\/|\.windsurf\/|\.opencode\/|\.roo\/|\.clinerules\/|\.hermes\/|\.pi\/)|(?<=^|[\s(`'"])[^\s(`'"\)]+\.mdc\b/,
    hint: "Use portable .agents/skills/ or capability-neutral project paths instead of vendor config paths.",
  },
  {
    id: "model:vendor-slug",
    label: "vendor model slug",
    regex: /\b(?:claude-(?:(?:opus|sonnet|haiku|fable)-[0-9a-z.-]+|[0-9]+(?:-[0-9]+)?-(?:opus|sonnet|haiku|fable)(?:-[0-9a-z.-]+)?)|gpt-[3456][0-9a-z.-]*|gemini-[1234](?:\.[0-9]+)?-[0-9a-z.-]+|grok-[0-9a-z.-]+)\b/i,
    hint: "Inherit the user's active session model instead of hardcoding vendor model slugs.",
  },
  {
    id: "slash:harness-cmd",
    label: "harness slash command",
    regex: /(?<=^|[\s(`])\/(?:clear|compact|skills\s+reload|skill:[a-zA-Z0-9][a-zA-Z0-9_-]*)\b/,
    hint: 'Express context moves and skill references neutrally ("start a fresh session", "summarize/compact context", or "load the <name> skill").',
  },
];

const HARNESS_LOCK_IN_PATTERNS_GLOBAL = HARNESS_LOCK_IN_PATTERNS.map((pat) => ({
  ...pat,
  globalRegex: new RegExp(
    pat.regex.source,
    pat.regex.flags.includes("g") ? pat.regex.flags : `${pat.regex.flags}g`,
  ),
}));

const ALL_KNOWN_SPEC_KEYS = [...OPEN_PORTABLE_FRONTMATTER_KEYS, EXPERIMENTAL_SPEC_KEY];

const FENCED_SHELL_BANG_RE = /^[ \t]*(?:(?:[-*+]|\d+\.)[ ]+)?(`{3,})!/;

const DISALLOWED_REPO_PLUGIN_MANIFESTS = [
  { path: ".claude-plugin", kind: "directory" as const, note: "vendor plugin manifest directory" },
  { path: ".codex-plugin", kind: "directory" as const, note: "vendor plugin manifest directory" },
  { path: ".antigravity-plugin", kind: "directory" as const, note: "vendor plugin manifest directory" },
  { path: ".cursor-plugin", kind: "directory" as const, note: "vendor plugin manifest directory" },
  { path: ".github/plugin", kind: "directory" as const, note: "vendor plugin manifest directory" },
  { path: "gemini-extension.json", kind: "file" as const, note: "vendor extension manifest file" },
  {
    path: "plugin.json",
    kind: "file" as const,
    note: "root plugin manifest file (excluded by repository policy despite Agent Plugins Spec 1.0.0 due to cross-harness hook and validation conflicts)",
  },
] as const;

function findClosestKey(unknownKey: string): string | null {
  let best: string | null = null;
  let bestDist = 4;
  for (const candidate of ALL_KNOWN_SPEC_KEYS) {
    const dist = levenshtein(unknownKey.toLowerCase(), candidate);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

function scanProseForHarnessLockIn(params: {
  readonly text: string;
  readonly startLine: number;
  readonly skill: string;
  readonly filePath: string;
  readonly mode: DoctorMode;
  readonly out: Diagnostic[];
}): void {
  const { text, startLine, skill, filePath, mode, out } = params;
  const fences = analyzeCodeFences(text, startLine);
  const bodyLines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");

  for (let i = 0; i < bodyLines.length; i += 1) {
    const lineText = bodyLines[i] ?? "";
    const lineNo = startLine + i;

    if (fences.lineInFence[i]) {
      // Catch top-level Claude Code fenced shell blocks (```!) using the canonical fence analyzer.
      const bangMatch = FENCED_SHELL_BANG_RE.exec(lineText);
      if (bangMatch && !lineText.slice(bangMatch[0].length).includes("`")) {
        const isTopLevel =
          i === 0 ||
          analyzeCodeFences(bodyLines.slice(0, i).join("\n"), startLine).unclosedFence === null;
        if (isTopLevel) {
          const marker = bangMatch[1] ?? "```";
          out.push(
            makeDiag("portability/no-harness-lock-in", {
              mode,
              skill,
              filePath,
              line: lineNo,
              subject: "dsl:fenced-shell-bang",
              message: `Harness-specific syntax/reference "${marker}!" (Claude Code fenced shell block) breaks agent- and harness-agnostic portability`,
              hint: "Claude Code fenced shell blocks (```!) execute only in Claude Code and render verbatim elsewhere; instruct the agent to run a script instead.",
              llmEvalCode: [],
            }),
          );
        }
      }
      continue;
    }

    if (lineText.trim() === "") continue;

    for (const pat of HARNESS_LOCK_IN_PATTERNS_GLOBAL) {
      for (const match of lineText.matchAll(pat.globalRegex)) {
        if (match.index === undefined) continue;
        if (pat.filter && !pat.filter(lineText, match)) continue;
        if (isPrecededByProhibition(lineText, match.index)) continue;
        const matchedToken = match[0].trim();
        const label = typeof pat.label === "function" ? pat.label(match) : pat.label;
        out.push(
          makeDiag("portability/no-harness-lock-in", {
            mode,
            skill,
            filePath,
            line: lineNo,
            subject: `${pat.id}:${matchedToken}`,
            message: `Harness-specific syntax/reference "${matchedToken}" (${label}) breaks agent- and harness-agnostic portability`,
            hint: pat.hint,
            llmEvalCode: [],
          }),
        );
      }
    }
  }
}

function collectLinkedRootMarkdownFiles(skill: SkillArtifact): ReadonlySet<string> {
  const linked = new Set<string>();
  const fences = analyzeCodeFences(skill.body, skill.bodyStartLine);
  const refs = extractLinkAndProsePaths(skill.body, skill.bodyStartLine, fences);
  for (const ref of refs) {
    const clean = (ref.target.split("#")[0] ?? "").split("?")[0] ?? "";
    if (!clean || clean.startsWith("/") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean)) continue;
    let decoded = clean;
    try {
      decoded = decodeURIComponent(clean);
    } catch {
      decoded = clean;
    }
    const resolved = resolve(skill.skillDir, decoded);
    const rel = sep === "\\"
      ? relative(skill.skillDir, resolved).replaceAll("\\", "/")
      : relative(skill.skillDir, resolved);
    if (!rel || rel.startsWith("..") || isAbsolute(rel) || rel.includes("/")) continue;
    linked.add(rel);
  }
  return linked;
}

export function runRepoVendorManifestRule(
  rootDir: string,
  mode: DoctorMode,
): readonly Diagnostic[] {
  if (mode !== "repo") return [];
  const diagnostics: Diagnostic[] = [];
  for (const entry of DISALLOWED_REPO_PLUGIN_MANIFESTS) {
    const abs = join(rootDir, ...entry.path.split("/"));
    if (existsSync(abs)) {
      const displayPath = entry.kind === "directory" ? `${entry.path}/` : entry.path;
      diagnostics.push(
        makeDiag("portability/optional-sidecar-health", {
          mode,
          severity: "error",
          skill: "<repo>",
          filePath: entry.path,
          subject: `vendor-plugin-manifest:${entry.path}`,
          message: `Disallowed ${entry.note} "${displayPath}" violates the harness-agnostic repository contract`,
          hint: "Remove vendor or root plugin manifests so this repository distributes pure agentskills.io skills.",
          llmEvalCode: [],
        }),
      );
    }
  }
  return diagnostics;
}

export function runPortabilityRulesOnSkill(
  skill: SkillArtifact,
  mode: DoctorMode,
  target: DoctorTarget,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const fm = skill.frontmatter.ok ? skill.frontmatter.data : null;
  const keyLines = skill.frontmatter.keyLines;
  const skillPrefix = skill.skillMdRelPath.replace(/SKILL\.md$/i, "");

  // 1. portability/frontmatter-keys
  if (fm) {
    for (const key of Object.keys(fm)) {
      if (OPEN_PORTABLE_FRONTMATTER_KEYS.has(key)) continue;
      const line = keyLines.get(key) ?? 2;
      if (key === EXPERIMENTAL_SPEC_KEY) {
        diagnostics.push(
          makeDiag("portability/frontmatter-keys", {
            mode,
            severity: mode === "repo" ? "error" : "info",
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            line,
            subject: key,
            message:
              "`allowed-tools` is experimental and encodes vendor-specific tool names ignored by Codex, Antigravity, and Gemini CLI",
            hint: "Omit `allowed-tools` in harness-agnostic skills.",
            llmEvalCode: ["SKILL_FM_NOT_PORTABLE"],
          }),
        );
        continue;
      }

      const vendorNote = KNOWN_HARNESS_FRONTMATTER_KEYS[key];
      if (vendorNote !== undefined) {
        diagnostics.push(
          makeDiag("portability/frontmatter-keys", {
            mode,
            severity: mode === "repo" ? "error" : "info",
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            line,
            subject: key,
            message: `Non-portable frontmatter key \`${key}\` (${vendorNote}) breaks strict 5/6-key validators`,
            hint:
              key === "disable-model-invocation"
                ? "Keep portable SKILL.md on the Open 5-Key Core; tune local activation via harness settings (skillOverrides / .agents/skills.json / [skills].config)."
                : "Move custom metadata under `metadata:` or remove harness-specific extensions.",
            llmEvalCode: ["SKILL_FM_NOT_PORTABLE"],
          }),
        );
      } else {
        const suggestion = findClosestKey(key);
        diagnostics.push(
          makeDiag("portability/frontmatter-keys", {
            mode,
            severity: mode === "repo" ? "error" : "warning",
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            line,
            subject: key,
            message: `Unknown frontmatter key \`${key}\` outside the Open 5-Key Core${suggestion ? ` (did you mean \`${suggestion}\`?)` : ""}`,
            llmEvalCode: ["SKILL_FM_NOT_PORTABLE"],
          }),
        );
      }
    }

    // In catalog mode, flag invocation drift when disable-model-invocation: true lacks Codex parity.
    if (mode === "catalog" && fm["disable-model-invocation"] === true) {
      const openaiPolicy =
        skill.openaiYaml?.parsed.ok &&
        skill.openaiYaml.parsed.data &&
        typeof skill.openaiYaml.parsed.data["policy"] === "object" &&
        skill.openaiYaml.parsed.data["policy"] !== null
          ? (skill.openaiYaml.parsed.data["policy"] as Record<string, unknown>)
          : null;
      if (openaiPolicy?.["allow_implicit_invocation"] !== false) {
        diagnostics.push(
          makeDiag("portability/frontmatter-keys", {
            mode,
            severity: "info",
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            line: keyLines.get("disable-model-invocation"),
            subject: "codex-invocation-drift",
            message:
              "`disable-model-invocation: true` is ignored by Codex unless paired with `agents/openai.yaml` (`policy.allow_implicit_invocation: false`)",
            llmEvalCode: [],
          }),
        );
      }
    }
  }

  // 2. portability/no-harness-lock-in (frontmatter description in repo mode + SKILL.md + references/ + linked root markdown in repo mode)
  if (mode === "repo" && fm && typeof fm["description"] === "string" && fm["description"].trim() !== "") {
    scanProseForHarnessLockIn({
      text: fm["description"],
      startLine: keyLines.get("description") ?? 2,
      skill: skill.name,
      filePath: skill.skillMdRelPath,
      mode,
      out: diagnostics,
    });
  }

  scanProseForHarnessLockIn({
    text: skill.body,
    startLine: skill.bodyStartLine,
    skill: skill.name,
    filePath: skill.skillMdRelPath,
    mode,
    out: diagnostics,
  });

  const linkedRootMd = mode === "repo" ? collectLinkedRootMarkdownFiles(skill) : null;
  for (const file of skill.files) {
    if (!file.isRegularFile || !file.rawBytes || file.relPath === skill.actualSkillMdFilename) {
      continue;
    }
    const isRefFile = file.relPath.startsWith("references/");
    const isLinkedRootFile =
      linkedRootMd !== null &&
      !file.relPath.includes("/") &&
      (linkedRootMd.has(file.relPath) || skill.body.includes(file.relPath));
    if (!isRefFile && !isLinkedRootFile) continue;
    const ext = extname(file.relPath).toLowerCase();
    if (ext !== ".md" && ext !== ".markdown" && ext !== ".txt") continue;
    const decoded = safeDecodeUtf8(file.rawBytes);
    if (decoded.invalid) continue;
    scanProseForHarnessLockIn({
      text: decoded.text,
      startLine: 1,
      skill: skill.name,
      filePath: `${skillPrefix}${file.relPath}`,
      mode,
      out: diagnostics,
    });
  }

  // 3. portability/description-limits
  // Note: Codex keeps <= 1,024 codepoints intact and only truncates > 1,024 (already errored by spec/valid-description).
  if (fm && typeof fm["description"] === "string" && fm["description"].trim() !== "") {
    const desc = fm["description"];
    const descLine = keyLines.get("description") ?? 2;
    const cpLen = countCodepoints(desc);
    const utf16Len = desc.length;

    if (utf16Len > HARNESS_LIMITS.copilotDescriptionUtf16Units) {
      diagnostics.push(
        makeDiag("portability/description-limits", {
          mode,
          severity: target === "copilot-cli" ? "error" : "warning",
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: descLine,
          subject: "copilot-utf16",
          message: `\`description\` uses ${utf16Len} UTF-16 code units (> 1,024); Copilot CLI silently drops skills past 1,024 UTF-16 units`,
          hint: "Shorten description or remove non-BMP emojis (each counts as 2 UTF-16 units).",
          llmEvalCode: ["DESC_OVER_LIMIT"],
        }),
      );
    }

    const whenToUse = typeof fm["when_to_use"] === "string" ? fm["when_to_use"] : "";
    if (
      whenToUse.length > 0 &&
      desc.length + whenToUse.length > HARNESS_LIMITS.claudeDescriptionCombinedChars
    ) {
      diagnostics.push(
        makeDiag("portability/description-limits", {
          mode,
          severity: "warning",
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: descLine,
          subject: "claude-1536",
          message: `Combined \`description\` + \`when_to_use\` (${desc.length + whenToUse.length} chars) exceeds Claude Code's 1,536-character listing cutoff`,
          llmEvalCode: ["DESC_OVER_LIMIT"],
        }),
      );
    }

    const isDisabled = fm["disable-model-invocation"] === true;
    if (!isDisabled && cpLen < HARNESS_LIMITS.minDescriptionCharsHint) {
      diagnostics.push(
        makeDiag("portability/description-limits", {
          mode,
          severity: "info",
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: descLine,
          subject: "description-short",
          message: `\`description\` is only ${cpLen} characters; add concrete trigger contexts for reliable discovery`,
          llmEvalCode: [],
        }),
      );
    }

    const meta = fm["metadata"];
    if (
      meta &&
      typeof meta === "object" &&
      !Array.isArray(meta) &&
      typeof (meta as Record<string, unknown>)["short-description"] === "string"
    ) {
      diagnostics.push(
        makeDiag("portability/description-limits", {
          mode,
          severity: "warning",
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: keyLines.get("metadata") ?? descLine,
          subject: "short-description-shadowing",
          message:
            "`metadata.short-description` overrides `description` in Codex ExtensionCompatible/DiscoveryV2 catalogs, stripping trigger phrases",
          hint: "Remove `metadata.short-description` or ensure it carries full trigger criteria.",
          llmEvalCode: [],
        }),
      );
    }
  }

  // 4. portability/body-size-caps (hard ceilings in repo mode, warning in catalog mode)
  const capSev = mode === "repo" ? "error" : "warning";
  if (skill.lineCount > HARNESS_LIMITS.antigravityReadLinesCap) {
    diagnostics.push(
      makeDiag("portability/body-size-caps", {
        mode,
        severity: capSev,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "lines-800",
        message: `SKILL.md has ${skill.lineCount} lines (> 800 Antigravity single-read ceiling and > 500 spec ceiling)`,
        hint: "Disclose branch details into references/ one level deep.",
        llmEvalCode: ["BODY_OVER_CAP"],
      }),
    );
  } else if (skill.lineCount > SPEC_LIMITS.recommendedMaxLines) {
    diagnostics.push(
      makeDiag("portability/body-size-caps", {
        mode,
        severity: capSev,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "lines-500",
        message: `SKILL.md has ${skill.lineCount} lines (hard ceiling <= 500 lines; move details into references/)`,
        llmEvalCode: ["BODY_OVER_CAP"],
      }),
    );
  }

  if (skill.bodyByteLength > HARNESS_LIMITS.antigravityReadBytesCap) {
    diagnostics.push(
      makeDiag("portability/body-size-caps", {
        mode,
        severity: capSev,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "bytes-46080",
        message: `SKILL.md body is ${skill.bodyByteLength.toLocaleString("en-US")} bytes (> 46,080 B Antigravity read_file cap and > 24,000 B preload cap)`,
        llmEvalCode: ["BODY_OVER_CAP"],
      }),
    );
  } else if (skill.bodyByteLength > HARNESS_LIMITS.antigravityPreloadBodyBytes) {
    diagnostics.push(
      makeDiag("portability/body-size-caps", {
        mode,
        severity: capSev,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "bytes-24000",
        message: `SKILL.md body is ${skill.bodyByteLength.toLocaleString("en-US")} bytes (> 24,000 B Antigravity preloaded body truncation cliff)`,
        llmEvalCode: ["BODY_OVER_CAP"],
      }),
    );
  } else if (skill.bodyByteLength > HARNESS_LIMITS.codexPromptBytesCap && mode === "repo") {
    diagnostics.push(
      makeDiag("portability/body-size-caps", {
        mode,
        severity: "info",
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "bytes-8000",
        message: `SKILL.md body is ${skill.bodyByteLength.toLocaleString("en-US")} bytes (> 8,000 B Codex plugin/executor prompt truncation cap)`,
        llmEvalCode: [],
      }),
    );
  }

  // 5. portability/discovery-depth (flat depth 1 enforced in repo mode)
  if (skill.depth === 0) {
    diagnostics.push(
      makeDiag("portability/discovery-depth", {
        mode,
        severity: "error",
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "depth-0",
        message: "Place each skill in its own directory (skills/<skill-name>/SKILL.md), not at the skills root",
        llmEvalCode: ["SCAN_DEPTH_EXCEEDED"],
      }),
    );
  } else if (skill.depth > SPEC_LIMITS.maxRepoDiscoveryDepth) {
    diagnostics.push(
      makeDiag("portability/discovery-depth", {
        mode,
        severity: "error",
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: `depth-${skill.depth}`,
        message: `Skill is nested ${skill.depth} levels under root (max ${SPEC_LIMITS.maxRepoDiscoveryDepth} for npx skills CLI discovery)`,
        llmEvalCode: ["SCAN_DEPTH_EXCEEDED"],
      }),
    );
  } else if (skill.depth > SPEC_LIMITS.flatDiscoveryDepth) {
    diagnostics.push(
      makeDiag("portability/discovery-depth", {
        mode,
        severity: mode === "repo" ? "error" : "warning",
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: `depth-${skill.depth}`,
        message: `Skill is nested ${skill.depth} levels deep; Antigravity and Gemini CLI scan strictly depth 1 (skills/<name>/SKILL.md) when mounted directly`,
        hint: "Use flat skills/<name>/SKILL.md and group categories in skills.sh.json.",
        llmEvalCode: ["SCAN_DEPTH_EXCEEDED"],
      }),
    );
  }

  // 6. portability/optional-sidecar-health
  if (skill.openaiYaml) {
    const sidecar = skill.openaiYaml;
    const sidecarFilePath = `${skillPrefix}agents/openai.yaml`;
    if (mode === "repo") {
      diagnostics.push(
        makeDiag("portability/optional-sidecar-health", {
          mode,
          severity: "error",
          skill: skill.name,
          filePath: sidecarFilePath,
          subject: "vendor-sidecar-in-repo",
          message: "Codex-specific `agents/openai.yaml` sidecar is disallowed in harness-agnostic repositories",
          llmEvalCode: [],
        }),
      );
    }

    if (!sidecar.parsed.ok || !sidecar.parsed.data) {
      diagnostics.push(
        makeDiag("portability/optional-sidecar-health", {
          mode,
          severity: "error",
          skill: skill.name,
          filePath: sidecarFilePath,
          subject: "openai-yaml-fail-open",
          message: `Invalid YAML in agents/openai.yaml (${sidecar.parsed.errors[0] ?? "parse error"}): Codex fails open and silently reverts allow_implicit_invocation to true`,
          llmEvalCode: [],
        }),
      );
    } else {
      const policy = sidecar.parsed.data["policy"];
      if (policy !== undefined) {
        if (policy === null || typeof policy !== "object" || Array.isArray(policy)) {
          diagnostics.push(
            makeDiag("portability/optional-sidecar-health", {
              mode,
              severity: "error",
              skill: skill.name,
              filePath: sidecarFilePath,
              subject: "openai-yaml-policy-type",
              message: "agents/openai.yaml `policy` must be a mapping",
              llmEvalCode: [],
            }),
          );
        } else {
          const allowImplicit = (policy as Record<string, unknown>)["allow_implicit_invocation"];
          if (allowImplicit !== undefined && typeof allowImplicit !== "boolean") {
            diagnostics.push(
              makeDiag("portability/optional-sidecar-health", {
                mode,
                severity: "error",
                skill: skill.name,
                filePath: sidecarFilePath,
                subject: "openai-yaml-policy-allow-implicit-type",
                message: `agents/openai.yaml policy.allow_implicit_invocation must be a boolean (got ${typeof allowImplicit}); Codex fails open on type errors`,
                llmEvalCode: [],
              }),
            );
          }
        }
      }

      const iface = sidecar.parsed.data["interface"];
      if (iface && typeof iface === "object" && !Array.isArray(iface)) {
        const rec = iface as Record<string, unknown>;
        const shortDesc = rec["short_description"];
        if (typeof shortDesc === "string" && (shortDesc.length < 25 || shortDesc.length > 64)) {
          diagnostics.push(
            makeDiag("portability/optional-sidecar-health", {
              mode,
              severity: "info",
              skill: skill.name,
              filePath: sidecarFilePath,
              subject: "openai-yaml-short-description",
              message: `agents/openai.yaml interface.short_description is ${shortDesc.length} chars (Codex guideline: 25–64 chars)`,
              llmEvalCode: [],
            }),
          );
        }
        const brandColor = rec["brand_color"];
        if (typeof brandColor === "string" && !/^#[0-9A-Fa-f]{6}$/.test(brandColor)) {
          diagnostics.push(
            makeDiag("portability/optional-sidecar-health", {
              mode,
              severity: "warning",
              skill: skill.name,
              filePath: sidecarFilePath,
              subject: "openai-yaml-brand-color",
              message: `agents/openai.yaml interface.brand_color "${brandColor}" must be strict 7-char #RRGGBB hex`,
              llmEvalCode: [],
            }),
          );
        }
        for (const iconField of ["icon_small", "icon_large"] as const) {
          const iconPath = rec[iconField];
          if (typeof iconPath === "string" && iconPath.trim() !== "") {
            if (!iconPath.startsWith("./assets/") || iconPath.includes("..")) {
              diagnostics.push(
                makeDiag("portability/optional-sidecar-health", {
                  mode,
                  severity: "warning",
                  skill: skill.name,
                  filePath: sidecarFilePath,
                  subject: `openai-yaml-${iconField}`,
                  message: `agents/openai.yaml interface.${iconField} ("${iconPath}") must stay inside ./assets/`,
                  llmEvalCode: [],
                }),
              );
            }
          }
        }
      }
    }
  }

  return diagnostics;
}
