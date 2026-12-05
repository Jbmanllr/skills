#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const defaultOutDir = resolve(repoRoot, "dist");

const outDirFlagIdx = process.argv.indexOf("--out-dir");
let customOutDir = null;
if (outDirFlagIdx !== -1) {
  const rawArg = process.argv[outDirFlagIdx + 1];
  if (!rawArg || rawArg.startsWith("-")) {
    console.error("ERROR: --out-dir requires a destination directory path.");
    process.exit(1);
  }
  customOutDir = resolve(rawArg);
}
const outDir = customOutDir ?? defaultOutDir;

if (outDir === defaultOutDir) {
  rmSync(outDir, { recursive: true, force: true });
} else {
  let stat = null;
  try {
    stat = lstatSync(outDir);
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? err.code : undefined;
    if (code !== "ENOENT") {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`ERROR: Unable to inspect custom --out-dir "${outDir}": ${msg}`);
      process.exit(1);
    }
  }
  if (stat !== null) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      console.error(`ERROR: Refusing to build into non-directory or symlinked --out-dir "${outDir}".`);
      process.exit(1);
    }
    if (readdirSync(outDir).length > 0) {
      console.error(
        `ERROR: Refusing to overwrite non-empty custom --out-dir "${outDir}". Pass an empty or non-existent directory.`,
      );
      process.exit(1);
    }
  }
}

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
