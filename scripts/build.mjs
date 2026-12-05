#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const distDir = join(repoRoot, "dist");

rmSync(distDir, { recursive: true, force: true });

const tscEntry = join(repoRoot, "node_modules", "typescript", "bin", "tsc");
const res = spawnSync(process.execPath, [tscEntry, "-p", join(repoRoot, "tsconfig.build.json")], {
  cwd: repoRoot,
  stdio: "inherit",
});

if (res.status !== 0) {
  process.exit(res.status ?? 1);
}

const cliJs = join(distDir, "cli.js");
if (existsSync(cliJs)) {
  try {
    chmodSync(cliJs, 0o755);
  } catch {
    // Non-POSIX filesystems ignore chmod bits.
  }
}
