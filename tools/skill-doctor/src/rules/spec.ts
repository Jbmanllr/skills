import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Diagnostic, DoctorMode, SkillArtifact } from "../types.ts";
import {
  RESERVED_NAME_SUBSTRINGS,
  RESERVED_SKILL_NAMES,
  SPEC_LIMITS,
} from "../thresholds.ts";
import { countCodepoints, formatCutoffExcerpt } from "../parsers/markdown.ts";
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
  const defaultSev = params.mode === "repo" ? desc.defaultSeverity.repo : desc.defaultSeverity.catalog;
  const severity = params.severity ?? (defaultSev === "disabled" ? "info" : defaultSev);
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

function unquoteYamlScalar(raw: string): string {
  if (
    (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) ||
    (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2)
  ) {
    return raw.slice(1, -1);
  }
  return raw;
}

export function runSpecRulesOnSkill(
  skill: SkillArtifact,
  mode: DoctorMode,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  // 1. spec/utf8-bom
  if (skill.hasBom) {
    diagnostics.push(
      makeDiag("spec/utf8-bom", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        line: 1,
        subject: "utf8-bom",
        message: "SKILL.md begins with a UTF-8 BOM (EF BB BF), which breaks Codex frontmatter parsing",
        hint: "Strip the leading BOM (safe-fixable via --fix).",
      }),
    );
  }

  // 2. spec/file-integrity
  if (skill.invalidUtf8) {
    diagnostics.push(
      makeDiag("spec/file-integrity", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "invalid-utf8",
        message: "SKILL.md is not valid UTF-8",
      }),
    );
  }
  if (skill.hasNul) {
    diagnostics.push(
      makeDiag("spec/file-integrity", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "nul-byte",
        message: "SKILL.md contains NUL (0x00) bytes",
      }),
    );
  }
  if (skill.actualSkillMdFilename !== "SKILL.md") {
    diagnostics.push(
      makeDiag("spec/file-integrity", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "filename-casing",
        message: `Skill manifest must use exact filename "SKILL.md" (found "${skill.actualSkillMdFilename}")`,
      }),
    );
  }
  if (skill.skillMdIsSymlink) {
    diagnostics.push(
      makeDiag("spec/file-integrity", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: "skill-md-symlink",
        message: "SKILL.md is a symlink; Codex silently skips symlinked SKILL.md files",
        hint: "Store SKILL.md as a regular file (symlink the parent skill directory instead if needed).",
      }),
    );
  }

  // 3. spec/strict-yaml
  if (skill.hasCrlf) {
    diagnostics.push(
      makeDiag("spec/strict-yaml", {
        mode,
        severity: "warning",
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        line: 1,
        subject: "crlf",
        message: "SKILL.md uses CRLF (\\r\\n) line endings; several validators require LF",
        hint: "Convert line endings to LF (safe-fixable via --fix).",
      }),
    );
  }

  if (!skill.frontmatter.ok || !skill.frontmatter.data) {
    for (const err of skill.frontmatter.errors) {
      diagnostics.push(
        makeDiag("spec/strict-yaml", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: 1,
          subject: "yaml-parse",
          message: `invalid YAML frontmatter: ${err}`,
          hint: 'Quote YAML values containing ": " or indicator characters and avoid tabs, duplicate keys, anchors, or aliases.',
        }),
      );
    }
    return diagnostics;
  }

  const fm = skill.frontmatter.data;
  const keyLines = skill.frontmatter.keyLines;

  // 4. spec/valid-name
  const nameLine = keyLines.get("name") ?? 2;
  const rawNameValue = fm["name"];
  const rawScalarText = skill.frontmatter.rawScalarMap.get("name");
  if (typeof rawNameValue !== "string" || rawNameValue.trim() === "") {
    diagnostics.push(
      makeDiag("spec/valid-name", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        line: nameLine,
        subject: "missing-name",
        message:
          rawNameValue === undefined
            ? "Missing required `name` field in frontmatter"
            : `Frontmatter \`name\` must be a non-empty string (parsed as ${typeof rawNameValue}${rawScalarText ? ` from raw scalar "${rawScalarText}"` : ""})`,
      }),
    );
  } else {
    const cleanName = rawNameValue;
    if (rawScalarText !== undefined && unquoteYamlScalar(rawScalarText) !== cleanName) {
      diagnostics.push(
        makeDiag("spec/valid-name", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: nameLine,
          subject: "scalar-coercion",
          message: `Frontmatter \`name\` raw text "${rawScalarText}" differs from parsed value "${cleanName}"`,
        }),
      );
    }
    if (countCodepoints(cleanName) > SPEC_LIMITS.maxNameLength) {
      diagnostics.push(
        makeDiag("spec/valid-name", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: nameLine,
          subject: "name-length",
          message: `\`name\` exceeds ${SPEC_LIMITS.maxNameLength} characters`,
        }),
      );
    }
    if (!SPEC_LIMITS.namePattern.test(cleanName)) {
      diagnostics.push(
        makeDiag("spec/valid-name", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: nameLine,
          subject: "name-pattern",
          message: `\`name\` "${cleanName}" must be lowercase alphanumeric with single hyphens (no leading, trailing, or consecutive hyphens)`,
        }),
      );
    }
    if (skill.depth > 0 && cleanName !== skill.dirName) {
      diagnostics.push(
        makeDiag("spec/valid-name", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: nameLine,
          subject: "dir-mismatch",
          message: `\`name\` "${cleanName}" must match parent directory "${skill.dirName}"`,
        }),
      );
    }
    if (
      mode === "repo" &&
      (RESERVED_SKILL_NAMES.has(cleanName) ||
        RESERVED_NAME_SUBSTRINGS.some((sub) => cleanName.includes(sub)))
    ) {
      diagnostics.push(
        makeDiag("spec/valid-name", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: nameLine,
          subject: `reserved:${cleanName}`,
          message: `\`name\` "${cleanName}" uses a reserved or built-in colliding slug`,
          hint: "Choose a distinct, vendor-neutral slug (e.g. skill-audit instead of skill-doctor).",
        }),
      );
    }
  }

  // 5. spec/valid-description
  const descLine = keyLines.get("description") ?? 2;
  const rawDesc = fm["description"];
  if (typeof rawDesc !== "string" || rawDesc.trim() === "") {
    diagnostics.push(
      makeDiag("spec/valid-description", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        line: descLine,
        subject: "missing-description",
        message: "Missing required non-empty `description` string in frontmatter",
      }),
    );
  } else {
    const descCodepoints = countCodepoints(rawDesc);
    if (descCodepoints > SPEC_LIMITS.maxDescriptionCodepoints) {
      diagnostics.push(
        makeDiag("spec/valid-description", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: descLine,
          subject: "description-length",
          message: `\`description\` exceeds ${SPEC_LIMITS.maxDescriptionCodepoints} characters (${descCodepoints} chars): "${formatCutoffExcerpt(rawDesc, SPEC_LIMITS.maxDescriptionCodepoints)}"`,
        }),
      );
    }
    if (rawDesc.includes("<") || rawDesc.includes(">")) {
      diagnostics.push(
        makeDiag("spec/valid-description", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: descLine,
          subject: "angle-brackets",
          message: "`description` contains '<' or '>' characters, which break claude.ai/Skills API XML listing validation",
          hint: "Replace angle-bracket placeholders with [brackets] or plain prose.",
        }),
      );
    }
  }

  // 6. spec/fields-and-config (per-skill fields)
  if ("license" in fm) {
    const lic = fm["license"];
    if (typeof lic !== "string" || lic.trim() === "") {
      diagnostics.push(
        makeDiag("spec/fields-and-config", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: keyLines.get("license"),
          subject: "license-type",
          message: "`license` must be a non-empty string",
        }),
      );
    }
  }

  if ("compatibility" in fm) {
    const compat = fm["compatibility"];
    if (typeof compat !== "string" || compat.trim() === "") {
      diagnostics.push(
        makeDiag("spec/fields-and-config", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: keyLines.get("compatibility"),
          subject: "compatibility-type",
          message: "`compatibility` must be a non-empty string",
        }),
      );
    } else if (countCodepoints(compat) > SPEC_LIMITS.maxCompatibilityLength) {
      diagnostics.push(
        makeDiag("spec/fields-and-config", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: keyLines.get("compatibility"),
          subject: "compatibility-length",
          message: `\`compatibility\` exceeds ${SPEC_LIMITS.maxCompatibilityLength} characters (${countCodepoints(compat)} chars): "${formatCutoffExcerpt(compat, SPEC_LIMITS.maxCompatibilityLength)}"`,
        }),
      );
    }
  }

  if ("metadata" in fm) {
    const meta = fm["metadata"];
    const metaLine = keyLines.get("metadata");
    if (meta === null || typeof meta !== "object" || Array.isArray(meta)) {
      diagnostics.push(
        makeDiag("spec/fields-and-config", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: metaLine,
          subject: "metadata-type",
          message: "`metadata` must be a flat key-value mapping",
        }),
      );
    } else {
      for (const [k, v] of Object.entries(meta)) {
        if (k === "internal") {
          if (typeof v !== "boolean") {
            diagnostics.push(
              makeDiag("spec/fields-and-config", {
                mode,
                skill: skill.name,
                filePath: skill.skillMdRelPath,
                line: metaLine,
                subject: "metadata.internal",
                message: `\`metadata.internal\` must be a YAML boolean (\`true\` / \`false\`), got ${typeof v}`,
                hint: "Use unquoted `internal: true` so `npx skills add` skips WIP/internal skills.",
              }),
            );
          }
          continue;
        }
        if (v === null || typeof v === "object") {
          diagnostics.push(
            makeDiag("spec/fields-and-config", {
              mode,
              skill: skill.name,
              filePath: skill.skillMdRelPath,
              line: metaLine,
              subject: `metadata.${k}`,
              message: `\`metadata.${k}\` must be a flat scalar string value (nested objects/arrays fail strict agentskills.io validators)`,
            }),
          );
        }
      }
    }
  }

  if ("allowed-tools" in fm) {
    const allowed = fm["allowed-tools"];
    const toolsLine = keyLines.get("allowed-tools");
    const isValidString = typeof allowed === "string" && allowed.trim().length > 0;
    const isValidArray =
      Array.isArray(allowed) &&
      allowed.length > 0 &&
      allowed.every((item) => typeof item === "string" && item.trim().length > 0);
    if (!isValidString && !isValidArray) {
      diagnostics.push(
        makeDiag("spec/fields-and-config", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: toolsLine,
          subject: "allowed-tools-type",
          message: "`allowed-tools` must be a non-empty space-separated string",
        }),
      );
    } else {
      const tokens = isValidString
        ? allowed.trim().split(/[\s,]+/)
        : (allowed as string[]).map((s) => s.trim());
      if (tokens.some((t) => t === "*" || t === "all" || t === "Bash" || t === "Bash(*)")) {
        diagnostics.push(
          makeDiag("spec/fields-and-config", {
            mode,
            severity: "warning",
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            line: toolsLine,
            subject: "allowed-tools-wildcard",
            message: "`allowed-tools` grants an unbounded wildcard or unrestricted Bash tool",
          }),
        );
      }
    }
  }

  return diagnostics;
}

export function runSkillsShConfigRule(
  rootDir: string,
  knownSkillNames: ReadonlySet<string>,
  mode: DoctorMode,
): readonly Diagnostic[] {
  if (mode !== "repo") return [];
  const configPath = join(rootDir, "skills.sh.json");
  if (!existsSync(configPath)) return [];

  const diagnostics: Diagnostic[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    diagnostics.push(
      makeDiag("spec/fields-and-config", {
        mode,
        skill: "skills.sh.json",
        filePath: "skills.sh.json",
        subject: "skills-sh-json-parse",
        message: `skills.sh.json: invalid JSON (${msg})`,
      }),
    );
    return diagnostics;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    diagnostics.push(
      makeDiag("spec/fields-and-config", {
        mode,
        skill: "skills.sh.json",
        filePath: "skills.sh.json",
        subject: "skills-sh-json-root",
        message: "skills.sh.json: root must be a JSON object",
      }),
    );
    return diagnostics;
  }

  const record = parsed as Record<string, unknown>;
  const groupings = record["groupings"];
  const paths = record["paths"];
  const hasGroupings = Array.isArray(groupings) && groupings.length > 0;
  const hasPaths = Array.isArray(paths) && paths.length > 0;

  if (!hasGroupings && !hasPaths) {
    diagnostics.push(
      makeDiag("spec/fields-and-config", {
        mode,
        skill: "skills.sh.json",
        filePath: "skills.sh.json",
        subject: "skills-sh-json-empty",
        message: "skills.sh.json: must define at least one non-empty `groupings` or `paths` entry",
      }),
    );
  }

  if (groupings !== undefined) {
    if (!Array.isArray(groupings)) {
      diagnostics.push(
        makeDiag("spec/fields-and-config", {
          mode,
          skill: "skills.sh.json",
          filePath: "skills.sh.json",
          subject: "skills-sh-json-groupings",
          message: "skills.sh.json: `groupings` must be an array",
        }),
      );
    } else {
      for (const [idx, group] of groupings.entries()) {
        if (!group || typeof group !== "object" || Array.isArray(group)) {
          diagnostics.push(
            makeDiag("spec/fields-and-config", {
              mode,
              skill: "skills.sh.json",
              filePath: "skills.sh.json",
              subject: `groupings[${idx}]`,
              message: `skills.sh.json: groupings[${idx}] must be an object`,
            }),
          );
          continue;
        }
        const g = group as Record<string, unknown>;
        if (typeof g["title"] !== "string" || g["title"].trim() === "") {
          diagnostics.push(
            makeDiag("spec/fields-and-config", {
              mode,
              skill: "skills.sh.json",
              filePath: "skills.sh.json",
              subject: `groupings[${idx}].title`,
              message: `skills.sh.json: groupings[${idx}] missing \`title\``,
            }),
          );
        }
        const slugs = g["skills"];
        if (!Array.isArray(slugs) || slugs.length === 0) {
          diagnostics.push(
            makeDiag("spec/fields-and-config", {
              mode,
              skill: "skills.sh.json",
              filePath: "skills.sh.json",
              subject: `groupings[${idx}].skills`,
              message: `skills.sh.json: groupings[${idx}] must have a non-empty \`skills\` array`,
            }),
          );
          continue;
        }
        for (const slug of slugs) {
          if (typeof slug !== "string" || !knownSkillNames.has(slug)) {
            diagnostics.push(
              makeDiag("spec/fields-and-config", {
                mode,
                skill: "skills.sh.json",
                filePath: "skills.sh.json",
                subject: `groupings[${idx}]:${String(slug)}`,
                message: `skills.sh.json: groupings[${idx}] references unknown skill "${String(slug)}"`,
              }),
            );
          }
        }
      }
    }
  }

  return diagnostics;
}
