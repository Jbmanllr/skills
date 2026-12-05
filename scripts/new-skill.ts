#!/usr/bin/env node
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  RESERVED_NAME_SUBSTRINGS,
  RESERVED_SKILL_NAMES,
  SPEC_LIMITS,
} from "../tools/skill-doctor/src/thresholds.ts";

export interface ScaffoldOptions {
  readonly repoRoot: string;
  readonly name: string;
  readonly internal?: boolean;
  readonly withReferences?: boolean;
  readonly withScripts?: boolean;
  readonly withAssets?: boolean;
}

export interface ScaffoldResult {
  readonly skillDir: string;
  readonly skillMdPath: string;
}

function toTitleCase(slug: string): string {
  return slug
    .split("-")
    .map((part) => (part[0] ? part[0].toUpperCase() + part.slice(1) : part))
    .join(" ");
}

export function scaffoldSkill(options: ScaffoldOptions): ScaffoldResult {
  const name = options.name.trim();
  if (
    name.length === 0 ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("..") ||
    !SPEC_LIMITS.namePattern.test(name) ||
    name.length > SPEC_LIMITS.maxNameLength
  ) {
    throw new Error(
      `Invalid skill name "${options.name}": must match ${SPEC_LIMITS.namePattern.source} (1–${SPEC_LIMITS.maxNameLength} chars, no path separators)`,
    );
  }

  if (
    RESERVED_SKILL_NAMES.has(name) ||
    RESERVED_NAME_SUBSTRINGS.some((sub) => name.includes(sub))
  ) {
    throw new Error(`Reserved skill name "${name}" cannot be scaffolded`);
  }

  const skillsRoot = resolve(options.repoRoot, "skills");
  const skillDir = resolve(skillsRoot, name);
  const relCheck = relative(skillsRoot, skillDir);
  if (relCheck.startsWith("..") || isAbsolute(relCheck) || relCheck !== name) {
    throw new Error(`Path traversal rejected for skill name "${name}"`);
  }

  if (existsSync(skillDir)) {
    throw new Error(`Skill directory already exists: ${skillDir}`);
  }

  mkdirSync(skillDir, { recursive: true });

  const metaLines = options.internal ? ["metadata:", "  internal: true"] : [];
  const extraLinks: string[] = [];

  if (options.withReferences) {
    mkdirSync(join(skillDir, "references"), { recursive: true });
    writeFileSync(
      join(skillDir, "references", "guide.md"),
      `# ${toTitleCase(name)} Reference\n\n[TODO: Add branch-specific reference details loaded on demand.]\n`,
      "utf8",
    );
    extraLinks.push("- Load [references/guide.md](references/guide.md) when branch details are needed.");
  }

  if (options.withScripts) {
    mkdirSync(join(skillDir, "scripts"), { recursive: true });
    const scriptFile = `${name}.mjs`;
    const scriptPath = join(skillDir, "scripts", scriptFile);
    writeFileSync(
      scriptPath,
      [
        "#!/usr/bin/env node",
        'const args = process.argv.slice(2);',
        'if (args.includes("--help") || args.includes("-h")) {',
        `  process.stdout.write("Usage: node scripts/${scriptFile} [--help]\\n");`,
        "  process.exit(0);",
        "}",
        'process.stdout.write("ok\\n");',
        "",
      ].join("\n"),
      "utf8",
    );
    chmodSync(scriptPath, 0o755);
    extraLinks.push(`- Run [scripts/${scriptFile}](scripts/${scriptFile}) (pass \`--help\` first).`);
  }

  if (options.withAssets) {
    mkdirSync(join(skillDir, "assets"), { recursive: true });
    writeFileSync(
      join(skillDir, "assets", "template.txt"),
      "[TODO: Replace with static template or schema.]\n",
      "utf8",
    );
    extraLinks.push("- Use [assets/template.txt](assets/template.txt) as the output template.");
  }

  const skillMdLines = [
    "---",
    `name: ${name}`,
    'description: "[TODO: State what this skill does and concrete trigger contexts (Use when ...).]"',
    "license: MIT",
    ...metaLines,
    "---",
    "",
    `# ${toTitleCase(name)}`,
    "",
    "[TODO: Add concise, capability-neutral instructions grounded in an observed RED failure.]",
    ...(extraLinks.length > 0 ? ["", "## Resources", "", ...extraLinks] : []),
    "",
  ];

  const skillMdPath = join(skillDir, "SKILL.md");
  writeFileSync(skillMdPath, skillMdLines.join("\n"), "utf8");
  return { skillDir, skillMdPath };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      internal: { type: "boolean", default: false },
      references: { type: "boolean", default: false },
      scripts: { type: "boolean", default: false },
      assets: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help || positionals.length !== 1 || !positionals[0]) {
    process.stdout.write(
      "Usage: npm run new-skill -- <skill-name> [--internal] [--references] [--scripts] [--assets]\n",
    );
    process.exit(values.help ? 0 : 64);
  }

  const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  try {
    const created = scaffoldSkill({
      repoRoot,
      name: positionals[0],
      internal: values.internal,
      withReferences: values.references,
      withScripts: values.scripts,
      withAssets: values.assets,
    });
    process.stdout.write(`Created ${created.skillMdPath}\n`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${msg}\n`);
    process.exit(1);
  }
}
