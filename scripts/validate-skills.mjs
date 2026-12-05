import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseDocument } from "yaml";

const NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const MAX_COMPATIBILITY_LENGTH = 500;
const MAX_DISCOVERY_DEPTH = 3;
const RECOMMENDED_MAX_LINES = 500;

function* findSkillFiles(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* findSkillFiles(fullPath);
    } else if (entry.isFile() && entry.name === "SKILL.md") {
      yield fullPath;
    }
  }
}

export function validateRepo(rootDir) {
  const skillsDir = join(rootDir, "skills");
  const errors = [];
  const warnings = [];
  const seenNames = new Map();
  let skillCount = 0;

  for (const file of findSkillFiles(skillsDir)) {
    skillCount += 1;
    const relPath = relative(rootDir, file);
    const relToSkills = relative(skillsDir, file);
    const parentDirName = basename(dirname(file));
    const depth = relToSkills.split(sep).length - 1;

    if (depth === 0) {
      errors.push(`${relPath}: place each skill in its own directory (skills/<skill-name>/SKILL.md)`);
      continue;
    }

    if (depth > MAX_DISCOVERY_DEPTH) {
      errors.push(
        `${relPath}: nested ${depth} levels under skills/ (max ${MAX_DISCOVERY_DEPTH} for skills CLI discovery)`,
      );
    }

    const content = readFileSync(file, "utf8");
    const lineCount = content.split(/\r?\n/).length;
    if (lineCount > RECOMMENDED_MAX_LINES) {
      warnings.push(
        `${relPath}: ${lineCount} lines (recommended <= ${RECOMMENDED_MAX_LINES}; move details to references/)`,
      );
    }

    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    if (!match) {
      errors.push(`${relPath}: missing YAML frontmatter block`);
      continue;
    }

    const doc = parseDocument(match[1], { strict: true, uniqueKeys: true });
    if (doc.errors.length > 0) {
      errors.push(`${relPath}: invalid YAML frontmatter (${doc.errors[0].message.split("\n")[0]})`);
      continue;
    }

    const data = doc.toJS();
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      errors.push(`${relPath}: frontmatter must be a YAML mapping`);
      continue;
    }

    const { name, description, compatibility, metadata } = data;

    if (typeof name !== "string" || name.trim() === "") {
      errors.push(`${relPath}: missing required \`name\``);
    } else {
      if (name.length > MAX_NAME_LENGTH) {
        errors.push(`${relPath}: \`name\` exceeds ${MAX_NAME_LENGTH} characters`);
      }
      if (!NAME_PATTERN.test(name)) {
        errors.push(
          `${relPath}: \`name\` "${name}" must be lowercase alphanumeric with single hyphens (no leading/trailing hyphens)`,
        );
      }
      if (name !== parentDirName) {
        errors.push(`${relPath}: \`name\` "${name}" must match parent directory "${parentDirName}"`);
      }
      if (seenNames.has(name)) {
        errors.push(`${relPath}: duplicate skill \`name\` "${name}" (already defined in ${seenNames.get(name)})`);
      } else {
        seenNames.set(name, relPath);
      }
    }

    if (typeof description !== "string" || description.trim() === "") {
      errors.push(`${relPath}: missing required \`description\``);
    } else if (description.length > MAX_DESCRIPTION_LENGTH) {
      errors.push(`${relPath}: \`description\` exceeds ${MAX_DESCRIPTION_LENGTH} characters`);
    }

    if (compatibility !== undefined) {
      if (typeof compatibility !== "string") {
        errors.push(`${relPath}: \`compatibility\` must be a string`);
      } else if (compatibility.length > MAX_COMPATIBILITY_LENGTH) {
        errors.push(`${relPath}: \`compatibility\` exceeds ${MAX_COMPATIBILITY_LENGTH} characters`);
      }
    }

    if (metadata !== undefined && (typeof metadata !== "object" || metadata === null || Array.isArray(metadata))) {
      errors.push(`${relPath}: \`metadata\` must be a key-value mapping`);
    }
  }

  const configPath = join(rootDir, "skills.sh.json");
  if (existsSync(configPath)) {
    try {
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      const hasGroupings = Array.isArray(config?.groupings) && config.groupings.length > 0;
      const hasPaths = Array.isArray(config?.paths) && config.paths.length > 0;

      if (!hasGroupings && !hasPaths) {
        errors.push("skills.sh.json: must define at least one non-empty `groupings` or `paths` entry");
      }

      if (config?.groupings !== undefined) {
        if (!Array.isArray(config.groupings)) {
          errors.push("skills.sh.json: `groupings` must be an array");
        } else {
          for (const [idx, group] of config.groupings.entries()) {
            if (typeof group?.title !== "string" || group.title.trim() === "") {
              errors.push(`skills.sh.json: groupings[${idx}] missing \`title\``);
            }
            if (!Array.isArray(group?.skills) || group.skills.length === 0) {
              errors.push(`skills.sh.json: groupings[${idx}] must have a non-empty \`skills\` array`);
              continue;
            }
            for (const slug of group.skills) {
              if (typeof slug !== "string" || !seenNames.has(slug)) {
                errors.push(`skills.sh.json: groupings[${idx}] references unknown skill "${slug}"`);
              }
            }
          }
        }
      }
    } catch (err) {
      errors.push(`skills.sh.json: invalid JSON (${err.message})`);
    }
  }

  return { skillCount, errors, warnings };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const { skillCount, errors, warnings } = validateRepo(repoRoot);

  for (const warning of warnings) {
    console.warn(`WARN: ${warning}`);
  }

  if (errors.length > 0) {
    for (const error of errors) {
      console.error(`ERROR: ${error}`);
    }
    console.error(
      `\n${errors.length} validation error(s). Quote YAML values containing ": " or YAML indicator characters.`,
    );
    process.exit(1);
  }

  console.log(`Validated ${skillCount} skill(s) with 0 errors.`);
}
