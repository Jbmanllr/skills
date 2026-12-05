#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RULE_REGISTRY } from "../tools/skill-doctor/src/rules/registry.ts";
import { discoverSkills } from "../tools/skill-doctor/src/discovery.ts";

export function generateRulesMarkdown(): string {
  const lines: string[] = [
    "# `skill-doctor` Rule Catalog",
    "",
    "<!-- Generated from tools/skill-doctor/src/rules/registry.ts via `npm run docs:sync`. Do not edit by hand. -->",
    "",
    `Total rules: **${RULE_REGISTRY.length}** across 6 areas (\`spec\`, \`portability\`, \`structure\`, \`catalog\`, \`scripts\`, \`security\`).`,
    "",
    "Run `npm run doctor -- rules explain <rule-id>` for full false-positive traps and runtime rationale.",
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

export function checkDocsSync(repoRoot: string): { readonly ok: boolean; readonly errors: readonly string[] } {
  const errors: string[] = [];
  const root = resolve(repoRoot);
  const rulesPath = join(root, "docs", "RULES.md");
  const expectedRules = generateRulesMarkdown();

  if (!existsSync(rulesPath)) {
    errors.push("docs/RULES.md is missing (run `npm run docs:sync`)");
  } else {
    const actual = readFileSync(rulesPath, "utf8");
    if (actual !== expectedRules) {
      errors.push("docs/RULES.md is out of sync with tools/skill-doctor/src/rules/registry.ts (run `npm run docs:sync`)");
    }
  }

  const readmePath = join(root, "README.md");
  if (existsSync(readmePath)) {
    const readme = readFileSync(readmePath, "utf8");
    const discovered = discoverSkills({
      roots: [{ path: join(root, "skills"), label: "repo:skills" }],
      mode: "repo",
      repoRootForRelPath: root,
    });
    for (const skill of discovered) {
      const meta = skill.frontmatter.data?.["metadata"];
      const isInternal =
        meta !== null &&
        typeof meta === "object" &&
        !Array.isArray(meta) &&
        (meta as Record<string, unknown>)["internal"] === true;
      if (isInternal) continue;
      if (!readme.includes(skill.name)) {
        errors.push(`README.md does not list public skill "${skill.name}"`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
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
    process.stdout.write(`docs/RULES.md and README.md are in sync (${RULE_REGISTRY.length} rules).\n`);
  } else {
    mkdirSync(join(repoRoot, "docs"), { recursive: true });
    const outPath = join(repoRoot, "docs", "RULES.md");
    writeFileSync(outPath, generateRulesMarkdown(), "utf8");
    process.stdout.write(`Wrote ${outPath} (${RULE_REGISTRY.length} rules).\n`);
  }
}
