#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

const outDirFlagIdx = process.argv.indexOf("--out-dir");
const customOutDir =
  outDirFlagIdx !== -1 && process.argv[outDirFlagIdx + 1]
    ? resolve(process.argv[outDirFlagIdx + 1])
    : null;
const outDir = customOutDir ?? join(repoRoot, "dist");

rmSync(outDir, { recursive: true, force: true });

const tscEntry = join(repoRoot, "node_modules", "typescript", "bin", "tsc");
const tscArgs = [tscEntry, "-p", join(repoRoot, "tsconfig.build.json")];
if (customOutDir) {
  tscArgs.push("--outDir", outDir);
}

const res = spawnSync(process.execPath, tscArgs, {
  cwd: repoRoot,
  stdio: "inherit",
});

if (res.status !== 0) {
  process.exit(res.status ?? 1);
}

const FROM_TS_RE = /(from\s+)(["'])(\.\.?\/[^"']+)\.ts\2/g;
const IMPORT_TS_RE = /(import\(\s*)(["'])(\.\.?\/[^"']+)\.ts\2(\s*\))/g;

function rewriteDtsRelativeSpecifiers(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      rewriteDtsRelativeSpecifiers(abs);
    } else if (entry.isFile() && entry.name.endsWith(".d.ts")) {
      const before = readFileSync(abs, "utf8");
      const after = before
        .replace(FROM_TS_RE, "$1$2$3.js$2")
        .replace(IMPORT_TS_RE, "$1$2$3.js$2$4");
      if (after !== before) {
        writeFileSync(abs, after, "utf8");
      }
    }
  }
}

if (existsSync(outDir)) {
  rewriteDtsRelativeSpecifiers(outDir);
}

const cliJs = join(outDir, "cli.js");
if (existsSync(cliJs)) {
  try {
    chmodSync(cliJs, 0o755);
  } catch {
    // Non-POSIX filesystems ignore chmod bits.
  }
}
