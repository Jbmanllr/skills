import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Symlink-safe entrypoint check (handles npm `bin` symlinks cleanly without failing open).
 */
export function isMainModule(metaUrl: string, argv1: string | undefined): boolean {
  if (!argv1) return false;
  try {
    const selfPath = realpathSync(fileURLToPath(metaUrl));
    const entryPath = realpathSync(resolve(argv1));
    return selfPath === entryPath;
  } catch {
    try {
      return resolve(fileURLToPath(metaUrl)) === resolve(argv1);
    } catch {
      return false;
    }
  }
}

let cachedVersion: string | null = null;

/**
 * Reads package.json version by walking up from this module (works both from src/ and dist/).
 */
export function getPackageVersion(): string {
  if (cachedVersion !== null) return cachedVersion;
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    const pkgPath = join(dir, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
        if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
          cachedVersion = parsed.version.trim();
          return cachedVersion;
        }
      } catch {
        // Keep walking up.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  cachedVersion = "0.1.0";
  return cachedVersion;
}
