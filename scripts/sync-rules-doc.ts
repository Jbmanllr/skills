#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RULE_REGISTRY } from "../tools/skill-doctor/src/rules/registry.ts";
import { discoverSkills } from "../tools/skill-doctor/src/discovery.ts";
import { extractValidSkillsShPaths } from "../tools/skill-doctor/src/rules/spec.ts";
import { isMainModule } from "../tools/skill-doctor/src/fs-utils.ts";
import { checkXrefContracts } from "./check-xref-contracts.ts";

export function generateRulesMarkdown(): string {
  const lines: string[] = [
    "# `skill-doctor` Rule Catalog",
    "",
    "<!-- Generated from tools/skill-doctor/src/rules/registry.ts via `npm run docs:sync`. Do not edit by hand. -->",
    "",
    `Total rules: **${RULE_REGISTRY.length}** across 6 areas (\`spec\`, \`portability\`, \`structure\`, \`catalog\`, \`scripts\`, \`security\`).`,
    "",
    "Run `npm run doctor -- rules explain <rule-id>` (or `skill-doctor rules explain <rule-id>`) for full false-positive traps and runtime rationale.",
    "",
    "| Rule ID | Area | Repo | Catalog | Autofix | `../llm-eval` Code(s) | Summary & Primary Source |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const r of RULE_REGISTRY) {
    const llm = r.llmEvalCode.length > 0 ? r.llmEvalCode.map((c) => `\`${c}\``).join(", ") : "—";
    const summary = `${r.summary} *(Source: ${r.source})*`.replaceAll("|", "\\|");
    lines.push(
      `| \`${r.id}\` | \`${r.area}\` | \`${r.defaultSeverity.repo}\` | \`${r.defaultSeverity.catalog}\` | \`${r.autofix}\` | ${llm} | ${summary} |`,
    );
  }

  lines.push("");
  return lines.join("\n");
}

function isInternalMetadata(meta: unknown): boolean {
  if (meta === null || typeof meta !== "object" || Array.isArray(meta)) return false;
  const val = (meta as Record<string, unknown>)["internal"];
  return val === true || val === "true" || val === "1";
}

/**
 * Parses backticked skill slugs strictly from the `### Public Skills` Markdown table in README.md.
 */
export function parsePublicSkillsFromReadme(readme: string): {
  readonly foundSection: boolean;
  readonly slugs: readonly string[];
} {
  const lines = readme.replace(/\r\n/g, "\n").split("\n");
  let inSection = false;
  let foundSection = false;
  const slugs: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^###\s+Public Skills\b/i.test(trimmed)) {
      inSection = true;
      foundSection = true;
      continue;
    }
    if (inSection && /^#{1,3}\s+/.test(trimmed)) {
      break;
    }
    if (!inSection || !trimmed.startsWith("|")) continue;
    const cells = trimmed
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    const firstCell = cells[0] ?? "";
    if (!firstCell || firstCell === "Skill" || /^-+$/.test(firstCell)) continue;
    const slugMatch = /^`([a-z0-9]+(?:-[a-z0-9]+)*)`$/.exec(firstCell);
    if (slugMatch && slugMatch[1]) {
      slugs.push(slugMatch[1]);
    }
  }

  return { foundSection, slugs };
}

export function checkDocsSync(repoRoot: string): { readonly ok: boolean; readonly errors: readonly string[] } {
  const errors: string[] = [];
  const root = resolve(repoRoot);
  const rulesPath = join(root, "docs", "RULES.md");
  const expectedRules = generateRulesMarkdown();

  if (!existsSync(rulesPath)) {
    errors.push("docs/RULES.md is missing (run `npm run docs:sync`)");
  } else {
    const actual = readFileSync(rulesPath, "utf8").replace(/\r\n/g, "\n");
    if (actual !== expectedRules) {
      errors.push("docs/RULES.md is out of sync with tools/skill-doctor/src/rules/registry.ts (run `npm run docs:sync`)");
    }
  }

  const readmePath = join(root, "README.md");
  if (!existsSync(readmePath)) {
    errors.push("README.md is missing (required for public skill catalog parity)");
  } else {
    const readme = readFileSync(readmePath, "utf8");
    const parsedReadme = parsePublicSkillsFromReadme(readme);
    if (!parsedReadme.foundSection) {
      errors.push('README.md is missing the "### Public Skills" section');
    } else {
      const defaultSkillsRoot = join(root, "skills");
      const extraPaths = extractValidSkillsShPaths(root);
      const discoveryRoots = [
        { path: defaultSkillsRoot, label: "repo:skills" },
        ...extraPaths
          .filter((p) => p !== defaultSkillsRoot)
          .map((p) => ({ path: p, label: `repo:${p}` })),
      ];
      const discovered = discoverSkills({
        roots: discoveryRoots,
        mode: "repo",
        repoRootForRelPath: root,
      });

      const publicOnDisk = new Set<string>();
      for (const skill of discovered) {
        const meta = skill.frontmatter.data?.["metadata"];
        if (isInternalMetadata(meta)) continue;
        publicOnDisk.add(skill.name);
      }

      const listedInReadme = new Set<string>(parsedReadme.slugs);

      for (const slug of publicOnDisk) {
        if (!listedInReadme.has(slug)) {
          errors.push(`README.md "### Public Skills" table does not list public skill "${slug}"`);
        }
      }
      for (const slug of listedInReadme) {
        if (!publicOnDisk.has(slug)) {
          errors.push(`README.md "### Public Skills" table lists stale or non-public skill "${slug}"`);
        }
      }
    }
  }

  const xref = checkXrefContracts(root);
  for (const err of xref.errors) {
    errors.push(err);
  }

  return { ok: errors.length === 0, errors };
}

if (isMainModule(import.meta.url, process.argv[1])) {
  const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const isCheck = process.argv.includes("--check");
  if (isCheck) {
    const res = checkDocsSync(repoRoot);
    if (!res.ok) {
      for (const err of res.errors) {
        process.stderr.write(`ERROR: ${err}\n`);
      }
      process.exit(1);
    }
    process.stdout.write(
      `docs/RULES.md, README.md, and cross-reference contracts are in sync (${RULE_REGISTRY.length} rules).\n`,
    );
  } else {
    mkdirSync(join(repoRoot, "docs"), { recursive: true });
    const outPath = join(repoRoot, "docs", "RULES.md");
    writeFileSync(outPath, generateRulesMarkdown(), "utf8");
    process.stdout.write(`Wrote ${outPath} (${RULE_REGISTRY.length} rules).\n`);
  }
}
