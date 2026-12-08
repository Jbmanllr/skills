#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function collectTestFiles(dir, suffixRegex, out) {
  if (!existsSync(dir)) return;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTestFiles(abs, suffixRegex, out);
    } else if (entry.isFile() && suffixRegex.test(entry.name)) {
      out.push(abs);
    }
  }
}

const files = [];
collectTestFiles(join(repoRoot, "scripts"), /\.test\.mjs$/, files);
collectTestFiles(join(repoRoot, "docs", "engineering-wiki", "_protocol", "scripts"), /\.test\.mjs$/, files);
collectTestFiles(join(repoRoot, "tools", "skill-doctor", "tests"), /\.test\.ts$/, files);

if (files.length === 0) {
  process.stderr.write("ERROR: No test files discovered.\n");
  process.exit(1);
}

// Schedule largest test files first (LPT) so multi-minute git-repo suites start at t=0 on multi-core CI runners.
files.sort((a, b) => statSync(b).size - statSync(a).size || a.localeCompare(b));

const extraArgs = process.argv.slice(2);
const res = spawnSync(process.execPath, ["--test", ...extraArgs, ...files], {
  cwd: repoRoot,
  stdio: "inherit",
});

process.exit(res.status ?? 1);
