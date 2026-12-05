import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Diagnostic, DoctorMode, SkillArtifact } from "../types.ts";
import {
  HARNESS_LIMITS,
  RESERVED_NAME_SUBSTRINGS,
  RESERVED_SKILL_NAMES,
  SPEC_LIMITS,
} from "../thresholds.ts";
import { countCodepoints, formatCutoffExcerpt } from "../parsers/markdown.ts";
import { makeDiag } from "./diag.ts";

const YAML_11_BOOL_SCALARS = new Set(["yes", "no", "on", "off", "y", "n"]);
const SKILLS_SH_ALLOWED_KEYS = new Set(["$schema", "schema", "notGrouped", "groupings", "paths"]);
const SKILLS_SH_GROUP_ALLOWED_KEYS = new Set(["title", "description", "skills"]);
const SKILLS_SH_PATH_RE = /^\.\/[^\\]+$/;

function hashBytes10(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex").slice(0, 10);
}

function hashText10(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 10);
}

function safeReadlink(absPath: string): string {
  try {
    return readlinkSync(absPath);
  } catch {
    return "";
  }
}

function hashSymlinkOrPath(absPath: string, relLabel: string): string {
  const target = safeReadlink(absPath);
  return hashText10(target ? `symlink:${relLabel}->${target}` : `symlink:${relLabel}`);
}

function hashStatOrPath(absPath: string, relLabel: string, detail = ""): string {
  try {
    const st = lstatSync(absPath);
    const fileType = st.mode & 0o170000;
    const linkTarget = st.isSymbolicLink() ? safeReadlink(absPath) : "";
    return hashText10(`stat:${relLabel}:${fileType}:${st.size}:${linkTarget}:${detail}`);
  } catch {
    return hashText10(`nostat:${relLabel}:${detail}`);
  }
}

function isOutsideRelativePath(rel: string): boolean {
  return rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith("../") || isAbsolute(rel);
}

function resolveContainedSkillsShPath(rootDir: string, entry: string): string | null {
  const abs = resolve(rootDir, entry);
  const lexRel = relative(rootDir, abs);
  if (lexRel === "" || isOutsideRelativePath(lexRel)) {
    return null;
  }

  let canonicalRoot: string;
  try {
    canonicalRoot = realpathSync(rootDir);
  } catch {
    canonicalRoot = resolve(rootDir);
  }

  // Enforce canonical realpath containment so symlinked paths inside the repo cannot escape it.
  let entryExistsOrIsLink = false;
  try {
    lstatSync(abs);
    entryExistsOrIsLink = true;
  } catch {
    entryExistsOrIsLink = false;
  }

  if (entryExistsOrIsLink) {
    let realTarget: string;
    try {
      realTarget = realpathSync(abs);
    } catch {
      // Broken or cyclic symlink: fail closed.
      return null;
    }
    const realRel = relative(canonicalRoot, realTarget);
    if (realRel === "" || isOutsideRelativePath(realRel)) {
      return null;
    }
    return abs;
  }

  // Path does not exist yet: walk up to deepest existing ancestor and verify it stays inside canonicalRoot.
  let probe = dirname(abs);
  while (true) {
    if (existsSync(probe)) {
      try {
        const realProbe = realpathSync(probe);
        const probeRel = relative(canonicalRoot, realProbe);
        if (isOutsideRelativePath(probeRel)) {
          return null;
        }
        return abs;
      } catch {
        return null;
      }
    }
    const parent = dirname(probe);
    if (parent === probe) return null;
    probe = parent;
  }
}

function isQuotedYamlScalar(raw: string): boolean {
  return (
    (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) ||
    (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2)
  );
}

function unquoteYamlScalar(raw: string): string {
  return isQuotedYamlScalar(raw) ? raw.slice(1, -1) : raw;
}

export function runSpecRulesOnSkill(
  skill: SkillArtifact,
  mode: DoctorMode,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const skillPrefix = skill.skillMdRelPath.replace(/SKILL\.md$/i, "");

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
        llmEvalCode: ["BOM_OR_STRICT_YAML"],
      }),
    );
  }

  // 2. spec/file-integrity (SKILL.md + whole-payload Gate 0 coverage & symlink checks)
  // Every subject is bound to a 10-hex SHA-256 content/target/stat hash so `--allow-security-baseline`
  // can never mask a swapped payload at the same path.
  if (skill.skillMdTooLarge) {
    diagnostics.push(
      makeDiag("spec/file-integrity", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: `skill-md-oversize:${hashStatOrPath(skill.skillMdAbsPath, skill.skillMdRelPath)}`,
        message: `SKILL.md exceeds ${HARNESS_LIMITS.maxSkillMdReadBytes.toLocaleString("en-US")} byte safety read limit and could not be scanned completely`,
        llmEvalCode: ["G0_INVALID_MANIFEST"],
      }),
    );
  }
  if (skill.skillMdReadError !== null) {
    diagnostics.push(
      makeDiag("spec/file-integrity", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: `skill-md-unreadable:${hashStatOrPath(skill.skillMdAbsPath, skill.skillMdRelPath, skill.skillMdReadError)}`,
        message: `SKILL.md could not be read: ${skill.skillMdReadError}`,
        llmEvalCode: ["G0_INVALID_MANIFEST"],
      }),
    );
  }
  if (skill.invalidUtf8) {
    diagnostics.push(
      makeDiag("spec/file-integrity", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: `invalid-utf8:${hashBytes10(skill.rawBytes)}`,
        message: "SKILL.md is not valid UTF-8",
        llmEvalCode: ["G0_INVALID_MANIFEST"],
      }),
    );
  }
  if (skill.hasNul) {
    diagnostics.push(
      makeDiag("spec/file-integrity", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: `nul-byte:${hashBytes10(skill.rawBytes)}`,
        message: "SKILL.md contains NUL (0x00) bytes",
        llmEvalCode: ["G0_INVALID_MANIFEST"],
      }),
    );
  }
  if (skill.actualSkillMdFilename !== "SKILL.md") {
    const casingHash =
      skill.rawBytes.length > 0
        ? hashBytes10(skill.rawBytes)
        : hashStatOrPath(skill.skillMdAbsPath, skill.skillMdRelPath, skill.actualSkillMdFilename);
    diagnostics.push(
      makeDiag("spec/file-integrity", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: `filename-casing:${skill.actualSkillMdFilename}:${casingHash}`,
        message: `Skill manifest must use exact filename "SKILL.md" (found "${skill.actualSkillMdFilename}")`,
        llmEvalCode: ["G0_INVALID_MANIFEST"],
      }),
    );
  }
  if (skill.skillMdIsSymlink) {
    diagnostics.push(
      makeDiag("spec/file-integrity", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: `skill-md-symlink:${hashSymlinkOrPath(skill.skillMdAbsPath, skill.skillMdRelPath)}`,
        message: "SKILL.md is a symlink; Codex silently skips symlinked SKILL.md files",
        hint: "Store SKILL.md as a regular file (symlink the parent skill directory instead if needed).",
        llmEvalCode: ["SKILL_MD_SYMLINK", "G0_SYMLINK_OR_SPECIAL"],
      }),
    );
  }
  if (skill.dirIsSymlink && mode === "repo") {
    diagnostics.push(
      makeDiag("spec/file-integrity", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        subject: `skill-dir-symlink:${hashSymlinkOrPath(skill.skillDir, skill.skillMdRelPath)}`,
        message: "Skill directory is a symlink inside repository; store authored skills as regular directories",
        llmEvalCode: ["G0_SYMLINK_OR_SPECIAL"],
      }),
    );
  }

  // Whole-payload coverage: never silently skip symlinks, special files, oversize files, or unreadable files.
  for (const file of skill.files) {
    if (file.relPath === skill.actualSkillMdFilename) continue;
    if (!file.readSkipReason) continue;
    const filePath = `${skillPrefix}${file.relPath}`;
    if (file.readSkipReason === "symlink") {
      diagnostics.push(
        makeDiag("spec/file-integrity", {
          mode,
          skill: skill.name,
          filePath,
          subject: `payload-symlink:${file.relPath}:${hashSymlinkOrPath(file.absPath, file.relPath)}`,
          message: `Symlink "${file.relPath}" inside skill payload is forbidden (can escape skill root or evade static Gate 0 scanning)`,
          llmEvalCode: ["G0_SYMLINK_OR_SPECIAL"],
        }),
      );
    } else if (file.readSkipReason === "special-file") {
      diagnostics.push(
        makeDiag("spec/file-integrity", {
          mode,
          skill: skill.name,
          filePath,
          subject: `payload-special:${file.relPath}:${hashStatOrPath(file.absPath, file.relPath)}`,
          message: `Non-regular special file "${file.relPath}" inside skill payload cannot be scanned safely`,
          llmEvalCode: ["G0_SYMLINK_OR_SPECIAL"],
        }),
      );
    } else if (file.readSkipReason === "oversize") {
      diagnostics.push(
        makeDiag("spec/file-integrity", {
          mode,
          skill: skill.name,
          filePath,
          subject: `payload-oversize:${file.relPath}:${hashStatOrPath(file.absPath, file.relPath, String(file.sizeBytes))}`,
          message: `Payload file "${file.relPath}" (${file.sizeBytes.toLocaleString("en-US")} bytes) exceeds ${HARNESS_LIMITS.maxGate0ReadBytes.toLocaleString("en-US")}-byte Gate 0 scan limit (incomplete security coverage)`,
          hint: "Remove large artifacts from skill bundles so Gate 0 can inspect 100% of payload bytes.",
          llmEvalCode: [],
        }),
      );
    } else if (file.readSkipReason === "read-error") {
      diagnostics.push(
        makeDiag("spec/file-integrity", {
          mode,
          skill: skill.name,
          filePath,
          subject: `payload-unreadable:${file.relPath}:${hashStatOrPath(file.absPath, file.relPath)}`,
          message: `Payload file "${file.relPath}" could not be read for Gate 0 security inspection`,
          llmEvalCode: [],
        }),
      );
    } else if (file.readSkipReason === "forbidden-dir") {
      diagnostics.push(
        makeDiag("spec/file-integrity", {
          mode,
          skill: skill.name,
          filePath,
          subject: `payload-forbidden-dir:${file.relPath}:${hashStatOrPath(file.absPath, file.relPath)}`,
          message: `Forbidden directory "${file.relPath}/" inside skill payload (nested .git and node_modules directories are disallowed to prevent Gate 0 evasion)`,
          hint: "Remove nested .git or node_modules directories from inside the skill directory.",
          llmEvalCode: ["G0_SYMLINK_OR_SPECIAL"],
        }),
      );
    }
  }

  if (skill.skillMdTooLarge || skill.skillMdReadError !== null) {
    return diagnostics;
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
        llmEvalCode: [],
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
          llmEvalCode: ["BOM_OR_STRICT_YAML", "G0_INVALID_MANIFEST"],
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
        llmEvalCode: ["G0_INVALID_MANIFEST"],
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
          llmEvalCode: ["G0_INVALID_MANIFEST"],
        }),
      );
    }
    if (
      rawScalarText !== undefined &&
      !isQuotedYamlScalar(rawScalarText) &&
      YAML_11_BOOL_SCALARS.has(rawScalarText.toLowerCase())
    ) {
      diagnostics.push(
        makeDiag("spec/valid-name", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: nameLine,
          subject: "yaml11-bool-name",
          message: `Unquoted \`name: ${rawScalarText}\` is coerced to a boolean by YAML 1.1 parsers (PyYAML / llm-eval)`,
          hint: `Quote the value (name: "${cleanName}") or choose a non-boolean slug.`,
          llmEvalCode: ["G0_INVALID_MANIFEST"],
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
          llmEvalCode: [],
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
          llmEvalCode: [],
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
          llmEvalCode: ["NAME_DIR_MISMATCH"],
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
          llmEvalCode: [],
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
        llmEvalCode: ["G0_INVALID_MANIFEST"],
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
          llmEvalCode: ["DESC_OVER_LIMIT"],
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
          llmEvalCode: [],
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
          llmEvalCode: [],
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
          llmEvalCode: [],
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
          llmEvalCode: [],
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
          message: "`metadata` must be a flat key-value string mapping",
          llmEvalCode: ["G0_INVALID_MANIFEST"],
        }),
      );
    } else {
      for (const [k, v] of Object.entries(meta)) {
        if (k === "internal") {
          const validString = v === "true" || v === "false" || v === "1" || v === "0";
          const isBool = typeof v === "boolean";
          if (!validString) {
            if (isBool && mode === "catalog") {
              diagnostics.push(
                makeDiag("spec/fields-and-config", {
                  mode,
                  severity: "info",
                  skill: skill.name,
                  filePath: skill.skillMdRelPath,
                  line: metaLine,
                  subject: "metadata.internal",
                  message: '`metadata.internal` uses a YAML boolean; prefer quoted `"true"` / `"false"` for strict agentskills.io string-map compliance',
                  llmEvalCode: [],
                }),
              );
            } else {
              diagnostics.push(
                makeDiag("spec/fields-and-config", {
                  mode,
                  skill: skill.name,
                  filePath: skill.skillMdRelPath,
                  line: metaLine,
                  subject: "metadata.internal",
                  message: `\`metadata.internal\` must be a quoted string ("true" / "false") per agentskills.io string-map spec and vercel-labs/skills, got ${typeof v}`,
                  hint: 'Use quoted `internal: "true"` (accepted by both agentskills.io and `npx skills add`).',
                  llmEvalCode: [],
                }),
              );
            }
          }
          continue;
        }
        if (typeof v !== "string") {
          diagnostics.push(
            makeDiag("spec/fields-and-config", {
              mode,
              skill: skill.name,
              filePath: skill.skillMdRelPath,
              line: metaLine,
              subject: `metadata.${k}`,
              message: `\`metadata.${k}\` must be a string value per agentskills.io specification (got ${v === null ? "null" : Array.isArray(v) ? "array" : typeof v})`,
              hint:
                v !== null && typeof v === "object"
                  ? "Flatten nested metadata objects or arrays into flat string key-value pairs."
                  : `Quote non-string scalars (e.g. ${k}: "${String(v)}").`,
              llmEvalCode: [],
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
          llmEvalCode: [],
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
            llmEvalCode: [],
          }),
        );
      }
    }
  }

  return diagnostics;
}

export function extractValidSkillsShPaths(rootDir: string): readonly string[] {
  const configPath = join(rootDir, "skills.sh.json");
  if (!existsSync(configPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    const paths = parsed["paths"];
    if (!Array.isArray(paths)) return [];
    const valid: string[] = [];
    for (const p of paths) {
      if (typeof p !== "string" || !SKILLS_SH_PATH_RE.test(p)) continue;
      const contained = resolveContainedSkillsShPath(rootDir, p);
      if (contained === null) continue;
      valid.push(contained);
    }
    return valid;
  } catch {
    return [];
  }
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
        llmEvalCode: [],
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
        llmEvalCode: [],
      }),
    );
    return diagnostics;
  }

  const record = parsed as Record<string, unknown>;

  for (const key of Object.keys(record)) {
    if (!SKILLS_SH_ALLOWED_KEYS.has(key)) {
      diagnostics.push(
        makeDiag("spec/fields-and-config", {
          mode,
          skill: "skills.sh.json",
          filePath: "skills.sh.json",
          subject: `skills-sh-json-key:${key}`,
          message: `skills.sh.json: unknown top-level property "${key}" (not allowed by skills.sh schema)`,
          llmEvalCode: [],
        }),
      );
    }
  }

  for (const schemaKey of ["$schema", "schema"] as const) {
    if (schemaKey in record) {
      const val = record[schemaKey];
      if (typeof val !== "string" || val.trim() === "") {
        diagnostics.push(
          makeDiag("spec/fields-and-config", {
            mode,
            skill: "skills.sh.json",
            filePath: "skills.sh.json",
            subject: `skills-sh-json-${schemaKey}`,
            message: `skills.sh.json: \`${schemaKey}\` must be a non-empty string (got ${JSON.stringify(val)})`,
            llmEvalCode: [],
          }),
        );
      }
    }
  }

  if ("notGrouped" in record) {
    const ng = record["notGrouped"];
    if (ng !== "top" && ng !== "bottom") {
      diagnostics.push(
        makeDiag("spec/fields-and-config", {
          mode,
          skill: "skills.sh.json",
          filePath: "skills.sh.json",
          subject: "skills-sh-json-notGrouped",
          message: `skills.sh.json: \`notGrouped\` must be "top" or "bottom" (got ${JSON.stringify(ng)})`,
          llmEvalCode: [],
        }),
      );
    }
  }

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
        llmEvalCode: [],
      }),
    );
  }

  if (paths !== undefined) {
    if (!Array.isArray(paths) || paths.length === 0) {
      diagnostics.push(
        makeDiag("spec/fields-and-config", {
          mode,
          skill: "skills.sh.json",
          filePath: "skills.sh.json",
          subject: "skills-sh-json-paths",
          message: "skills.sh.json: `paths` must be a non-empty array of ./relative paths",
          llmEvalCode: [],
        }),
      );
    } else {
      const seenPaths = new Set<string>();
      for (const [idx, entry] of paths.entries()) {
        if (typeof entry !== "string" || !SKILLS_SH_PATH_RE.test(entry)) {
          diagnostics.push(
            makeDiag("spec/fields-and-config", {
              mode,
              skill: "skills.sh.json",
              filePath: "skills.sh.json",
              subject: `paths[${idx}]`,
              message: `skills.sh.json: paths[${idx}] must be a string matching "^\\./[^\\\\]+$" (got ${JSON.stringify(entry)})`,
              llmEvalCode: [],
            }),
          );
          continue;
        }
        const contained = resolveContainedSkillsShPath(rootDir, entry);
        if (contained === null) {
          diagnostics.push(
            makeDiag("spec/fields-and-config", {
              mode,
              skill: "skills.sh.json",
              filePath: "skills.sh.json",
              subject: `paths[${idx}]`,
              message: `skills.sh.json: paths[${idx}] ("${entry}") must resolve canonically inside the repository (no symlink escapes or repository root)`,
              llmEvalCode: [],
            }),
          );
          continue;
        }
        if (seenPaths.has(entry)) {
          diagnostics.push(
            makeDiag("spec/fields-and-config", {
              mode,
              skill: "skills.sh.json",
              filePath: "skills.sh.json",
              subject: `paths-dup:${entry}`,
              message: `skills.sh.json: duplicate path "${entry}" in \`paths\``,
              llmEvalCode: [],
            }),
          );
        }
        seenPaths.add(entry);
      }
    }
  }

  if (groupings !== undefined) {
    if (!Array.isArray(groupings) || groupings.length === 0 || groupings.length > 50) {
      diagnostics.push(
        makeDiag("spec/fields-and-config", {
          mode,
          skill: "skills.sh.json",
          filePath: "skills.sh.json",
          subject: "skills-sh-json-groupings",
          message: "skills.sh.json: `groupings` must be an array of 1–50 group objects",
          llmEvalCode: [],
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
              llmEvalCode: [],
            }),
          );
          continue;
        }
        const g = group as Record<string, unknown>;
        for (const gk of Object.keys(g)) {
          if (!SKILLS_SH_GROUP_ALLOWED_KEYS.has(gk)) {
            diagnostics.push(
              makeDiag("spec/fields-and-config", {
                mode,
                skill: "skills.sh.json",
                filePath: "skills.sh.json",
                subject: `groupings[${idx}].${gk}`,
                message: `skills.sh.json: groupings[${idx}] has unknown property "${gk}"`,
                llmEvalCode: [],
              }),
            );
          }
        }
        if (typeof g["title"] !== "string" || g["title"].trim() === "" || g["title"].length > 120) {
          diagnostics.push(
            makeDiag("spec/fields-and-config", {
              mode,
              skill: "skills.sh.json",
              filePath: "skills.sh.json",
              subject: `groupings[${idx}].title`,
              message: `skills.sh.json: groupings[${idx}].title must be a 1–120 character string`,
              llmEvalCode: [],
            }),
          );
        }
        if ("description" in g && (typeof g["description"] !== "string" || g["description"].length > 500)) {
          diagnostics.push(
            makeDiag("spec/fields-and-config", {
              mode,
              skill: "skills.sh.json",
              filePath: "skills.sh.json",
              subject: `groupings[${idx}].description`,
              message: `skills.sh.json: groupings[${idx}].description must be a string <= 500 characters`,
              llmEvalCode: [],
            }),
          );
        }
        const slugs = g["skills"];
        if (!Array.isArray(slugs) || slugs.length === 0 || slugs.length > 500) {
          diagnostics.push(
            makeDiag("spec/fields-and-config", {
              mode,
              skill: "skills.sh.json",
              filePath: "skills.sh.json",
              subject: `groupings[${idx}].skills`,
              message: `skills.sh.json: groupings[${idx}] must define a non-empty \`skills\` array (1–500 entries)`,
              llmEvalCode: [],
            }),
          );
          continue;
        }
        for (const slug of slugs) {
          if (typeof slug !== "string" || slug.trim() === "" || slug.length > 120) {
            diagnostics.push(
              makeDiag("spec/fields-and-config", {
                mode,
                skill: "skills.sh.json",
                filePath: "skills.sh.json",
                subject: `groupings[${idx}].skills`,
                message: `skills.sh.json: groupings[${idx}] contains invalid skill slug ${JSON.stringify(slug)}`,
                llmEvalCode: [],
              }),
            );
          } else if (!knownSkillNames.has(slug)) {
            diagnostics.push(
              makeDiag("spec/fields-and-config", {
                mode,
                skill: "skills.sh.json",
                filePath: "skills.sh.json",
                subject: `groupings[${idx}]:${slug}`,
                message: `skills.sh.json: unknown skill "${slug}" in group "${String(g["title"] ?? idx)}"`,
                llmEvalCode: [],
              }),
            );
          }
        }
      }
    }
  }

  return diagnostics;
}
