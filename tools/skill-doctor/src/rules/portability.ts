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
  levenshtein,
} from "../parsers/markdown.ts";
import { getRuleDescriptor } from "./registry.ts";

function makeDiag(
  ruleId: string,
  params: {
    readonly severity?: "error" | "warning" | "info";
    readonly mode: DoctorMode;
    readonly skill: string;
    readonly filePath: string;
    readonly line?: number;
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
    subject: params.subject,
    message: params.message,
    hint: params.hint,
    llmEvalCode: desc.llmEvalCode,
    autofix: desc.autofix,
  };
}

interface LockInPattern {
  readonly id: string;
  readonly label: string;
  readonly regex: RegExp;
  readonly hint: string;
}

const PROHIBITION_LINE_RE =
  /\b(?:never|do not|don't|avoid|forbid|forbidden|ban|banned|disallow|disallowed|reject|do not use|anti-pattern|do not put|do not ship|instead of)\b/i;

const HARNESS_LOCK_IN_PATTERNS: readonly LockInPattern[] = [
  {
    id: "tool:skill-tool",
    label: "Skill tool",
    regex: /\b(?:the\s+)?`?Skill`?\s+tool\b/i,
    hint: 'Use neutral wording: "load and follow the <name> skill if installed".',
  },
  {
    id: "tool:ask-user-question",
    label: "AskUserQuestion",
    regex: /\b(?:AskUserQuestion|AskQuestion|EnterPlanMode|TaskCreate|TaskUpdate|TodoWrite|invoke_subagent|spawn_agent|run_shell_command|present_files)\b/,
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
    regex: /(?:^|[\s(])!`[^`\n]+`/,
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
    regex: /(?:^|[\s(`])\$([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b/,
    hint: 'Codex "$skill-name" syntax is not portable; write "the <name> skill" in plain prose.',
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
    regex: /(?:^|[\s(`~])(?:\.claude\/|\.cursor\/|\.codex\/|~\/\.gemini\/|[^\s]+\.mdc\b)/,
    hint: "Use portable .agents/skills/ or capability-neutral project paths instead of vendor config paths.",
  },
  {
    id: "model:vendor-slug",
    label: "vendor model slug",
    regex: /\b(?:claude-(?:opus|sonnet|haiku|fable)-[0-9a-z.-]+|gpt-[45][0-9a-z.-]*|gemini-[234][0-9a-z.-]*|grok-[0-9a-z.-]+)\b/i,
    hint: "Inherit the user's active session model instead of hardcoding vendor model slugs.",
  },
  {
    id: "slash:harness-cmd",
    label: "harness slash command",
    regex: /(?:^|[\s(`])\/(?:clear|compact|skills\s+reload)\b/,
    hint: 'Express context moves neutrally ("start a fresh session" or "summarize/compact context").',
  },
];

const ALL_KNOWN_SPEC_KEYS = [...OPEN_PORTABLE_FRONTMATTER_KEYS, EXPERIMENTAL_SPEC_KEY];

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

export function runPortabilityRulesOnSkill(
  skill: SkillArtifact,
  mode: DoctorMode,
  target: DoctorTarget,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const fm = skill.frontmatter.ok ? skill.frontmatter.data : null;
  const keyLines = skill.frontmatter.keyLines;

  // 1. portability/frontmatter-keys
  if (fm) {
    for (const key of Object.keys(fm)) {
      if (OPEN_PORTABLE_FRONTMATTER_KEYS.has(key)) continue;
      const line = keyLines.get(key) ?? 2;
      if (key === EXPERIMENTAL_SPEC_KEY) {
        diagnostics.push(
          makeDiag("portability/frontmatter-keys", {
            mode,
            severity: mode === "repo" ? "warning" : "info",
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            line,
            subject: key,
            message:
              "`allowed-tools` is experimental and encodes vendor-specific tool names ignored by Codex, Antigravity, and Gemini CLI",
            hint: "Omit `allowed-tools` in harness-agnostic skills.",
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
          }),
        );
      } else {
        const suggestion = findClosestKey(key);
        diagnostics.push(
          makeDiag("portability/frontmatter-keys", {
            mode,
            severity: "warning",
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            line,
            subject: key,
            message: `Unknown frontmatter key \`${key}\` outside the Open 5-Key Core${suggestion ? ` (did you mean \`${suggestion}\`?)` : ""}`,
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
          }),
        );
      }
    }
  }

  // 2. portability/no-harness-lock-in
  const fences = analyzeCodeFences(skill.body, skill.bodyStartLine);
  const bodyLines = skill.body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  for (let i = 0; i < bodyLines.length; i += 1) {
    if (fences.lineInFence[i]) continue;
    const lineText = bodyLines[i] ?? "";
    if (lineText.trim() === "" || PROHIBITION_LINE_RE.test(lineText)) continue;
    const lineNo = skill.bodyStartLine + i;

    for (const pat of HARNESS_LOCK_IN_PATTERNS) {
      const match = pat.regex.exec(lineText);
      if (!match) continue;
      const matchedToken = match[0].trim();
      diagnostics.push(
        makeDiag("portability/no-harness-lock-in", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: lineNo,
          subject: `${pat.id}:${matchedToken}`,
          message: `Harness-specific syntax/reference "${matchedToken}" (${pat.label}) breaks agent- and harness-agnostic portability`,
          hint: pat.hint,
        }),
      );
    }
  }

  // 3. portability/description-limits
  if (fm && typeof fm["description"] === "string" && fm["description"].trim() !== "") {
    const desc = fm["description"];
    const descLine = keyLines.get("description") ?? 2;
    const cpLen = countCodepoints(desc);
    const utf16Len = desc.length;

    if (
      cpLen > HARNESS_LIMITS.codexDescriptionNoTruncateCodepoints &&
      cpLen <= SPEC_LIMITS.maxDescriptionCodepoints
    ) {
      diagnostics.push(
        makeDiag("portability/description-limits", {
          mode,
          severity: "warning",
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: descLine,
          subject: "codex-1021",
          message: `\`description\` has ${cpLen} codepoints; Codex CLI truncates descriptions past 1,021 codepoints ("...")`,
        }),
      );
    }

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
        }),
      );
    }
  }

  // 4. portability/body-size-caps
  if (skill.lineCount > HARNESS_LIMITS.antigravityReadLinesCap) {
    diagnostics.push(
      makeDiag("portability/body-size-caps", {
        mode,
        severity: "warning",
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "lines-800",
        message: `SKILL.md has ${skill.lineCount} lines (> 800 Antigravity single-read ceiling and > 500 spec guideline)`,
        hint: "Disclose branch details into references/ one level deep.",
      }),
    );
  } else if (skill.lineCount > SPEC_LIMITS.recommendedMaxLines) {
    diagnostics.push(
      makeDiag("portability/body-size-caps", {
        mode,
        severity: "warning",
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "lines-500",
        message: `SKILL.md has ${skill.lineCount} lines (recommended <= 500 lines; move details into references/)`,
      }),
    );
  }

  if (skill.bodyByteLength > HARNESS_LIMITS.antigravityReadBytesCap) {
    diagnostics.push(
      makeDiag("portability/body-size-caps", {
        mode,
        severity: "warning",
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "bytes-46080",
        message: `SKILL.md body is ${skill.bodyByteLength.toLocaleString("en-US")} bytes (> 46,080 B Antigravity read_file cap and > 24,000 B preload cap)`,
      }),
    );
  } else if (skill.bodyByteLength > HARNESS_LIMITS.antigravityPreloadBodyBytes) {
    diagnostics.push(
      makeDiag("portability/body-size-caps", {
        mode,
        severity: "warning",
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "bytes-24000",
        message: `SKILL.md body is ${skill.bodyByteLength.toLocaleString("en-US")} bytes (> 24,000 B Antigravity preloaded body truncation cliff)`,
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
      }),
    );
  }

  // 5. portability/discovery-depth
  if (skill.depth === 0) {
    diagnostics.push(
      makeDiag("portability/discovery-depth", {
        mode,
        severity: "error",
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "depth-0",
        message: "Place each skill in its own directory (skills/<skill-name>/SKILL.md), not at the skills root",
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
      }),
    );
  } else if (skill.depth > SPEC_LIMITS.flatDiscoveryDepth) {
    diagnostics.push(
      makeDiag("portability/discovery-depth", {
        mode,
        severity: "warning",
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: `depth-${skill.depth}`,
        message: `Skill is nested ${skill.depth} levels deep; Antigravity and Gemini CLI scan strictly depth 1 (skills/<name>/SKILL.md) when mounted directly`,
        hint: "Use flat skills/<name>/SKILL.md and group categories in skills.sh.json.",
      }),
    );
  }

  // 6. portability/optional-sidecar-health
  if (skill.openaiYaml) {
    const sidecar = skill.openaiYaml;
    const sidecarFilePath = `${skill.skillMdRelPath.replace(/SKILL\.md$/i, "")}agents/openai.yaml`;
    if (mode === "repo") {
      diagnostics.push(
        makeDiag("portability/optional-sidecar-health", {
          mode,
          severity: "warning",
          skill: skill.name,
          filePath: sidecarFilePath,
          subject: "vendor-sidecar-in-repo",
          message: "Codex-specific `agents/openai.yaml` sidecar present in harness-agnostic repo",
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
        }),
      );
    } else {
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
            }),
          );
        }
        for (const iconField of ["icon_small", "icon_large"] as const) {
          const iconPath = rec[iconField];
          if (
            typeof iconPath === "string" &&
            !iconPath.startsWith("./assets/") &&
            !iconPath.startsWith("assets/")
          ) {
            diagnostics.push(
              makeDiag("portability/optional-sidecar-health", {
                mode,
                severity: "warning",
                skill: skill.name,
                filePath: sidecarFilePath,
                subject: `openai-yaml-${iconField}`,
                message: `agents/openai.yaml interface.${iconField} ("${iconPath}") should stay relative under ./assets/`,
              }),
            );
          }
        }
      }
    }
  }

  return diagnostics;
}
