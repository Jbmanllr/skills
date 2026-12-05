import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { TextDecoder } from "node:util";
import type {
  DoctorMode,
  OpenAiYamlArtifact,
  SkillArtifact,
  SkillFileRecord,
} from "./types.ts";
import { HARNESS_LIMITS } from "./thresholds.ts";
import { extractAndParseFrontmatter, parseStrictYamlDocument } from "./parsers/strict-yaml.ts";

const STRICT_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export interface DiscoveryRoot {
  readonly path: string;
  readonly label: string;
}

function toPosix(p: string): string {
  return sep === "\\" ? p.replaceAll("\\", "/") : p;
}

function safeDecodeUtf8(buf: Buffer): { text: string; invalid: boolean } {
  try {
    return { text: STRICT_UTF8_DECODER.decode(buf), invalid: false };
  } catch {
    return { text: buf.toString("utf8"), invalid: true };
  }
}

/**
 * Case-sensitive path existence check (catches macOS APFS / Windows case mismatches).
 */
export function existsCaseSensitive(baseDir: string, relPosixPath: string): boolean {
  const segments = relPosixPath.split("/").filter((s) => s.length > 0 && s !== ".");
  let current = baseDir;
  for (const segment of segments) {
    if (segment === "..") {
      current = dirname(current);
      continue;
    }
    if (!existsSync(current)) return false;
    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch {
      return false;
    }
    if (!entries.includes(segment)) {
      return false;
    }
    current = join(current, segment);
  }
  return existsSync(current);
}

function collectWholePayloadFiles(skillDir: string): readonly SkillFileRecord[] {
  const files: SkillFileRecord[] = [];

  function walk(dir: string): void {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const absPath = join(dir, entry.name);
      const relPath = toPosix(relative(skillDir, absPath));
      let lstat;
      try {
        lstat = lstatSync(absPath);
      } catch {
        continue;
      }

      if (lstat.isSymbolicLink()) {
        files.push({
          relPath,
          absPath,
          isSymlink: true,
          isRegularFile: false,
          sizeBytes: 0,
          execBit: false,
          rawBytes: null,
        });
        continue;
      }

      if (lstat.isDirectory()) {
        walk(absPath);
        continue;
      }

      const isRegularFile = lstat.isFile();
      const sizeBytes = lstat.size;
      const execBit = (lstat.mode & 0o111) !== 0;
      let rawBytes: Buffer | null = null;
      if (isRegularFile && sizeBytes <= HARNESS_LIMITS.maxGate0ReadBytes) {
        try {
          rawBytes = readFileSync(absPath);
        } catch {
          rawBytes = null;
        }
      }

      files.push({
        relPath,
        absPath,
        isSymlink: false,
        isRegularFile,
        sizeBytes,
        execBit,
        rawBytes,
      });
    }
  }

  walk(skillDir);
  return files;
}

function loadOpenAiYaml(skillDir: string): OpenAiYamlArtifact | null {
  const absPath = join(skillDir, "agents", "openai.yaml");
  if (!existsSync(absPath)) return null;
  try {
    const lst = lstatSync(absPath);
    if (!lst.isFile()) return null;
    const rawText = readFileSync(absPath, "utf8");
    const stripped = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
    const parsedDoc = parseStrictYamlDocument(stripped, 1);
    return {
      relPath: "agents/openai.yaml",
      absPath,
      rawText,
      parsed: {
        ...parsedDoc,
        frontmatterEndLine: 0,
        body: "",
        bodyStartLine: 1,
      },
    };
  } catch {
    return null;
  }
}

export function loadSkillArtifact(params: {
  readonly skillMdAbsPath: string;
  readonly actualFilename: string;
  readonly rootPath: string;
  readonly rootLabel: string;
  readonly repoRootForRelPath: string;
  readonly depth: number;
  readonly dirIsSymlink: boolean;
  readonly skillMdIsSymlink: boolean;
}): SkillArtifact {
  const skillDir = dirname(params.skillMdAbsPath);
  const dirName = basename(skillDir);
  const rawBytes = readFileSync(params.skillMdAbsPath);
  const hasBom =
    rawBytes.length >= 3 &&
    rawBytes[0] === 0xef &&
    rawBytes[1] === 0xbb &&
    rawBytes[2] === 0xbf;
  const hasNul = rawBytes.includes(0x00);
  const decoded = safeDecodeUtf8(rawBytes);
  const textWithoutBom = hasBom ? decoded.text.slice(1) : decoded.text;
  const hasCrlf = textWithoutBom.includes("\r\n");
  const frontmatter = extractAndParseFrontmatter(textWithoutBom);
  const lineCount = textWithoutBom.split(/\r?\n/).length;
  const bodyByteLength = Buffer.byteLength(frontmatter.body, "utf8");
  const parsedName =
    frontmatter.data && typeof frontmatter.data["name"] === "string"
      ? frontmatter.data["name"].trim()
      : "";
  const skillName = params.depth > 0 ? dirName : parsedName.length > 0 ? parsedName : dirName;
  const skillMdRelPath = toPosix(relative(params.repoRootForRelPath, params.skillMdAbsPath));

  return {
    skillKey: `${params.rootLabel}:${toPosix(relative(params.rootPath, skillDir))}`,
    name: skillName,
    dirName,
    rootPath: params.rootPath,
    rootLabel: params.rootLabel,
    skillDir,
    skillMdRelPath,
    skillMdAbsPath: params.skillMdAbsPath,
    actualSkillMdFilename: params.actualFilename,
    depth: params.depth,
    dirIsSymlink: params.dirIsSymlink,
    skillMdIsSymlink: params.skillMdIsSymlink,
    rawBytes,
    utf8Text: textWithoutBom,
    invalidUtf8: decoded.invalid,
    hasBom,
    hasNul,
    hasCrlf,
    lineCount,
    bodyByteLength,
    frontmatter,
    body: frontmatter.body,
    bodyStartLine: frontmatter.bodyStartLine,
    files: collectWholePayloadFiles(skillDir),
    openaiYaml: loadOpenAiYaml(skillDir),
  };
}

export function discoverSkills(params: {
  readonly roots: readonly DiscoveryRoot[];
  readonly mode: DoctorMode;
  readonly repoRootForRelPath: string;
}): readonly SkillArtifact[] {
  const artifacts: SkillArtifact[] = [];
  const seenSkillRealPaths = new Set<string>();

  for (const root of params.roots) {
    if (!existsSync(root.path)) continue;
    const rootAbs = resolve(root.path);
    const visitedDirs = new Set<string>();

    function walk(dir: string, depth: number, inheritedDirSymlink: boolean): void {
      if (depth > 8) return;
      let realDir: string;
      try {
        realDir = realpathSync(dir);
      } catch {
        return;
      }
      if (visitedDirs.has(realDir)) return;
      visitedDirs.add(realDir);

      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));

      // Check for SKILL.md (or wrong-cased skill.md) in this directory.
      for (const entry of entries) {
        if (entry.name.toLowerCase() === "skill.md") {
          const fileAbs = join(dir, entry.name);
          let lst;
          try {
            lst = lstatSync(fileAbs);
          } catch {
            continue;
          }
          const isSym = lst.isSymbolicLink();
          if (isSym) {
            try {
              const targetStat = statSync(fileAbs);
              if (!targetStat.isFile()) continue;
            } catch {
              continue;
            }
          } else if (!lst.isFile()) {
            continue;
          }
          // Deduplicate identical physical SKILL.md files symlinked across multiple harness roots.
          try {
            const realFile = realpathSync(fileAbs);
            if (params.mode === "catalog") {
              if (seenSkillRealPaths.has(realFile)) continue;
              seenSkillRealPaths.add(realFile);
            }
          } catch {
            continue;
          }
          artifacts.push(
            loadSkillArtifact({
              skillMdAbsPath: fileAbs,
              actualFilename: entry.name,
              rootPath: rootAbs,
              rootLabel: root.label,
              repoRootForRelPath: params.repoRootForRelPath,
              depth,
              dirIsSymlink: inheritedDirSymlink,
              skillMdIsSymlink: isSym,
            }),
          );
        }
      }

      // Recurse into subdirectories (skip hidden dot-dirs like .trash/.git and Claude's synced/ cache).
      for (const entry of entries) {
        if (
          entry.name.startsWith(".") ||
          (params.mode === "catalog" && depth === 0 && entry.name === "synced") ||
          entry.name === "node_modules" ||
          entry.name === "references" ||
          entry.name === "scripts" ||
          entry.name === "assets" ||
          entry.name === "evals" ||
          entry.name === "agents"
        ) {
          continue;
        }
        const childAbs = join(dir, entry.name);
        let lst;
        try {
          lst = lstatSync(childAbs);
        } catch {
          continue;
        }
        if (lst.isDirectory()) {
          walk(childAbs, depth + 1, inheritedDirSymlink);
        } else if (lst.isSymbolicLink() && params.mode === "catalog") {
          try {
            if (statSync(childAbs).isDirectory()) {
              walk(childAbs, depth + 1, true);
            }
          } catch {
            // Broken symlink directory; skip safely.
          }
        }
      }
    }

    walk(rootAbs, 0, false);
  }

  return artifacts;
}
