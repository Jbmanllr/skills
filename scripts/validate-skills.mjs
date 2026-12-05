import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../tools/skill-doctor/src/engine.ts";
import { isMainModule } from "../tools/skill-doctor/src/fs-utils.ts";

/**
 * Compatibility entrypoint delegating 100% to skill-doctor (--mode repo --scope full).
 * Keeps zero duplicated validation logic across the repository.
 */
export function validateRepo(rootDir) {
  const result = runDoctor({ rootDir, mode: "repo", scope: "full" });
  const errors = [];
  const warnings = [];

  for (const d of result.diagnostics) {
    const loc = d.line ? `${d.filePath}:${d.line}` : d.filePath;
    const formatted = `${loc}: [${d.ruleId}] ${d.message}`;
    if (d.severity === "error") {
      errors.push(formatted);
    } else if (d.severity === "warning") {
      warnings.push(formatted);
    }
  }

  return { skillCount: result.skillCount, errors, warnings, score: result.score };
}

if (isMainModule(import.meta.url, process.argv[1])) {
  const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const { skillCount, errors, warnings, score } = validateRepo(repoRoot);

  for (const warning of warnings) {
    console.warn(`WARN: ${warning}`);
  }

  if (errors.length > 0) {
    for (const error of errors) {
      console.error(`ERROR: ${error}`);
    }
    console.error(
      `\n${errors.length} validation error(s) (score ${score}/100). Run \`npm run doctor -- --verbose\` for details.`,
    );
    process.exit(1);
  }

  console.log(`Validated ${skillCount} skill(s) with 0 errors (score ${score}/100).`);
}
