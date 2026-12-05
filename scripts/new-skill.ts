#!/usr/bin/env node
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { scaffoldSkill } from "../tools/skill-doctor/src/scaffold.ts";
import { isMainModule } from "../tools/skill-doctor/src/fs-utils.ts";

export { scaffoldSkill, type ScaffoldOptions, type ScaffoldResult } from "../tools/skill-doctor/src/scaffold.ts";

if (isMainModule(import.meta.url, process.argv[1])) {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      strict: true,
      options: {
        internal: { type: "boolean", default: false },
        references: { type: "boolean", default: false },
        scripts: { type: "boolean", default: false },
        assets: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `CLI error: ${msg}\nUsage: npm run new-skill -- <skill-name> [--internal] [--references] [--scripts] [--assets]\n`,
    );
    process.exit(64);
  }

  const { values, positionals } = parsed;
  if (values.help || positionals.length !== 1 || !positionals[0]) {
    const stream = values.help ? process.stdout : process.stderr;
    stream.write(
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
    process.stdout.write(`Created skill scaffold: ${created.skillMdPath}\n`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`ERROR: ${msg}\n`);
    process.exit(1);
  }
}
