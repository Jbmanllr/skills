import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { TextDecoder } from "node:util";
import type {
  DoctorMode,
  FileReadSkipReason,
  HarnessBudgetReport,
  OpenAiYamlArtifact,
  SkillArtifact,
  SkillFileRecord,
} from "./types.ts";
import { HARNESS_LIMITS } from "./thresholds.ts";
import { extractAndParseFrontmatter, parseStrictYamlDocument } from "./parsers/strict-yaml.ts";

// ignoreBOM: true ensures decoded text preserves leading U+FEFF consistently so
// explicit BOM stripping never trims the first '-' of '---'.
const STRICT_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export type SimulatedHarness = HarnessBudgetReport["harness"];

export const ALL_SIMULATED_HARNESSES: readonly SimulatedHarness[] = [
  "claude-code",
  "codex",
  "antigravity",
  "copilot-cli",
  "zed",
];

export interface DiscoveryRoot {
  readonly path: string;
  readonly label: string;
  readonly harnesses?: readonly SimulatedHarness[];
}

const SKILL_HARNESS_ATTRIBUTION = new WeakMap<SkillArtifact, Set<SimulatedHarness>>();

export function getSkillAttributedHarnesses(
  skill: SkillArtifact,
): ReadonlySet<SimulatedHarness> {
  return SKILL_HARNESS_ATTRIBUTION.get(skill) ?? new Set<SimulatedHarness>(ALL_SIMULATED_HARNESSES);
}

function formatSkillDisplayPath(params: {
  readonly mode?: DoctorMode;
  readonly rootLabel: string;
  readonly repoRootForRelPath: string;
  readonly skillMdAbsPath: string;
}): string {
  const relToRepo = toPosix(relative(params.repoRootForRelPath, params.skillMdAbsPath));
  if (params.mode === "catalog") {
    const outsideRepo =
      relToRepo === ".." || relToRepo.startsWith("../") || isAbsolute(relToRepo);
    if (outsideRepo || params.rootLabel.startsWith("user:")) {
      const homeAbs = resolve(homedir());
      const skillAbs = resolve(params.skillMdAbsPath);
      const relToHome = toPosix(relative(homeAbs, skillAbs));
      if (
        relToHome !== "" &&
        relToHome !== ".." &&
        !relToHome.startsWith("../") &&
        !isAbsolute(relToHome)
      ) {
        return `~/${relToHome}`;
      }
      try {
        const realHome = realpathSync(homeAbs);
        const realSkill = realpathSync(skillAbs);
        const relReal = toPosix(relative(realHome, realSkill));
        if (
          relReal !== "" &&
          relReal !== ".." &&
          !relReal.startsWith("../") &&
          !isAbsolute(relReal)
        ) {
          return `~/${relReal}`;
        }
      } catch {
        // Fall through to workspace-relative path.
      }
    }
  }
  return relToRepo;
}

function toPosix(p: string): string {
  return sep === "\\" ? p.replaceAll("\\", "/") : p;
}

export function safeDecodeUtf8(buf: Buffer): { text: string; invalid: boolean } {
  try {
    return { text: STRICT_UTF8_DECODER.decode(buf), invalid: false };
  } catch {
    return { text: buf.toString("utf8"), invalid: true };
  }
}

export function countPhysicalLines(text: string): number {
  if (text.length === 0) return 0;
  const trimmedTrailingNewline = text.endsWith("\r\n")
    ? text.slice(0, -2)
    : text.endsWith("\n") || text.endsWith("\r")
      ? text.slice(0, -1)
      : text;
  if (trimmedTrailingNewline.length === 0) return 1;
  return trimmedTrailingNewline.split(/\r\n|\n|\r/).length;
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
      files.push({
        relPath: toPosix(relative(skillDir, dir)) || ".",
        absPath: dir,
        isSymlink: false,
        isRegularFile: false,
        sizeBytes: 0,
        execBit: false,
        rawBytes: null,
        readSkipReason: "read-error",
      });
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absPath = join(dir, entry.name);
      const relPath = toPosix(relative(skillDir, absPath));
      if (entry.name === ".git" || entry.name === "node_modules") {
        files.push({
          relPath,
          absPath,
          isSymlink: entry.isSymbolicLink(),
          isRegularFile: false,
          sizeBytes: 0,
          execBit: false,
          rawBytes: null,
          readSkipReason: "forbidden-dir",
        });
        continue;
      }
      let lstat;
      try {
        lstat = lstatSync(absPath);
      } catch {
        files.push({
          relPath,
          absPath,
          isSymlink: false,
          isRegularFile: false,
          sizeBytes: 0,
          execBit: false,
          rawBytes: null,
          readSkipReason: "read-error",
        });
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
          readSkipReason: "symlink",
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
      let readSkipReason: FileReadSkipReason | undefined;

      if (!isRegularFile) {
        readSkipReason = "special-file";
      } else if (sizeBytes > HARNESS_LIMITS.maxGate0ReadBytes) {
        readSkipReason = "oversize";
      } else {
        try {
          rawBytes = readFileSync(absPath);
        } catch {
          rawBytes = null;
          readSkipReason = "read-error";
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
        readSkipReason,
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
    if (!lst.isFile() || lst.size > HARNESS_LIMITS.maxGate0ReadBytes) return null;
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

export interface LoadSkillParams {
  readonly skillMdAbsPath: string;
  readonly actualFilename: string;
  readonly rootPath: string;
  readonly rootLabel: string;
  readonly repoRootForRelPath: string;
  readonly mode?: DoctorMode;
  readonly depth: number;
  readonly dirIsSymlink: boolean;
  readonly skillMdIsSymlink: boolean;
  readonly overrideRawBytes?: Buffer;
  readonly overrideFiles?: readonly SkillFileRecord[];
}

export function buildSkillArtifact(params: LoadSkillParams): SkillArtifact {
  const skillDir = dirname(params.skillMdAbsPath);
  const dirName = basename(skillDir);
  let rawBytes: Buffer = Buffer.alloc(0);
  let skillMdTooLarge = false;
  let skillMdReadError: string | null = null;

  if (params.overrideRawBytes !== undefined) {
    rawBytes = params.overrideRawBytes;
  } else {
    try {
      const st = statSync(params.skillMdAbsPath);
      if (!st.isFile()) {
        skillMdReadError = "SKILL.md is not a regular file";
      } else if (st.size > HARNESS_LIMITS.maxSkillMdReadBytes) {
        skillMdTooLarge = true;
      } else {
        rawBytes = readFileSync(params.skillMdAbsPath);
      }
    } catch (err) {
      skillMdReadError = err instanceof Error ? err.message : String(err);
    }
  }

  const hasBom =
    rawBytes.length >= 3 &&
    rawBytes[0] === 0xef &&
    rawBytes[1] === 0xbb &&
    rawBytes[2] === 0xbf;
  const hasNul = rawBytes.includes(0x00);
  const decoded = safeDecodeUtf8(rawBytes);
  const textWithoutBom =
    hasBom && decoded.text.charCodeAt(0) === 0xfeff ? decoded.text.slice(1) : decoded.text;
  const hasCrlf = textWithoutBom.includes("\r\n");
  const frontmatter =
    skillMdTooLarge || skillMdReadError !== null
      ? {
          ok: false,
          data: null,
          rawScalarMap: new Map<string, string>(),
          keyLines: new Map<string, number>(),
          errors: [
            skillMdTooLarge
              ? `SKILL.md exceeds ${HARNESS_LIMITS.maxSkillMdReadBytes.toLocaleString("en-US")} byte read limit`
              : `Unable to read SKILL.md: ${skillMdReadError}`,
          ],
          frontmatterEndLine: 0,
          body: "",
          bodyStartLine: 1,
        }
      : extractAndParseFrontmatter(textWithoutBom);
  const lineCount = countPhysicalLines(textWithoutBom);
  const bodyByteLength = Buffer.byteLength(frontmatter.body, "utf8");
  const parsedName =
    frontmatter.data && typeof frontmatter.data["name"] === "string"
      ? frontmatter.data["name"].trim()
      : "";
  const skillName = params.depth > 0 ? dirName : parsedName.length > 0 ? parsedName : dirName;
  const skillMdRelPath = formatSkillDisplayPath({
    mode: params.mode,
    rootLabel: params.rootLabel,
    repoRootForRelPath: params.repoRootForRelPath,
    skillMdAbsPath: params.skillMdAbsPath,
  });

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
    skillMdTooLarge,
    skillMdReadError,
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
    files: params.overrideFiles ?? collectWholePayloadFiles(skillDir),
    openaiYaml: loadOpenAiYaml(skillDir),
  };
}

export function loadSkillArtifact(params: LoadSkillParams): SkillArtifact {
  return buildSkillArtifact(params);
}

const SKILL_INTERNAL_RESOURCE_DIRS = new Set<string>([
  "references",
  "scripts",
  "assets",
  "evals",
  "agents",
]);

function isPathOutsideDir(baseDir: string, targetPath: string): boolean {
  const rel = relative(baseDir, targetPath);
  return rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") || isAbsolute(rel);
}

function isDiscoveryRootSymlink(
  rootAbs: string,
  repoRootForRelPath: string,
  mode: DoctorMode,
): boolean {
  try {
    if (lstatSync(rootAbs).isSymbolicLink()) return true;
  } catch {
    return false;
  }
  if (mode !== "repo") return false;

  const repoRootAbs = resolve(repoRootForRelPath);
  const relFromRepo = relative(repoRootAbs, rootAbs);
  if (
    relFromRepo !== "" &&
    relFromRepo !== ".." &&
    !relFromRepo.startsWith("../") &&
    !relFromRepo.startsWith("..\\") &&
    !isAbsolute(relFromRepo)
  ) {
    let cursor = repoRootAbs;
    for (const seg of relFromRepo.split(sep)) {
      if (!seg || seg === ".") continue;
      cursor = join(cursor, seg);
      try {
        if (lstatSync(cursor).isSymbolicLink()) return true;
      } catch {
        return true;
      }
    }
  }

  try {
    const realRepo = realpathSync(repoRootAbs);
    const realRoot = realpathSync(rootAbs);
    return isPathOutsideDir(realRepo, realRoot);
  } catch {
    return true;
  }
}

export function discoverSkills(params: {
  readonly roots: readonly DiscoveryRoot[];
  readonly mode: DoctorMode;
  readonly repoRootForRelPath: string;
}): readonly SkillArtifact[] {
  const artifacts: SkillArtifact[] = [];
  const seenSkillByRealPath = new Map<string, SkillArtifact>();

  for (const root of params.roots) {
    if (!existsSync(root.path)) continue;
    const rootAbs = resolve(root.path);
    const rootHarnesses = root.harnesses ?? ALL_SIMULATED_HARNESSES;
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
      let dirHasSkillMd = false;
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
              if (targetStat.isDirectory()) continue;
            } catch {
              // Broken or cyclic SKILL.md symlink: fail closed by still constructing the artifact
              // so spec/file-integrity [SKILL_MD_SYMLINK, G0_SYMLINK_OR_SPECIAL] fires.
            }
          } else if (!lst.isFile()) {
            continue;
          }
          let dedupKey: string | null = null;
          if (params.mode === "catalog") {
            try {
              dedupKey = realpathSync(fileAbs);
            } catch {
              dedupKey = fileAbs;
            }
            const existingArtifact = seenSkillByRealPath.get(dedupKey);
            if (existingArtifact) {
              // Merge attributed harnesses when the same canonical skill is symlinked across roots.
              let existingSet = SKILL_HARNESS_ATTRIBUTION.get(existingArtifact);
              if (!existingSet) {
                existingSet = new Set<SimulatedHarness>();
                SKILL_HARNESS_ATTRIBUTION.set(existingArtifact, existingSet);
              }
              for (const h of rootHarnesses) {
                existingSet.add(h);
              }
              continue;
            }
          }
          dirHasSkillMd = true;
          const artifact = loadSkillArtifact({
            skillMdAbsPath: fileAbs,
            actualFilename: entry.name,
            rootPath: rootAbs,
            rootLabel: root.label,
            repoRootForRelPath: params.repoRootForRelPath,
            mode: params.mode,
            depth,
            dirIsSymlink: inheritedDirSymlink,
            skillMdIsSymlink: isSym,
          });
          SKILL_HARNESS_ATTRIBUTION.set(artifact, new Set<SimulatedHarness>(rootHarnesses));
          if (dedupKey !== null) {
            seenSkillByRealPath.set(dedupKey, artifact);
          }
          artifacts.push(artifact);
        }
      }

      // Recurse into subdirectories.
      // Only skip standard skill-internal subdirs (references/scripts/assets/evals/agents)
      // when already inside a skill directory (dirHasSkillMd === true) so a top-level skill
      // legitimately named `skills/scripts` or `skills/agents` is still discovered.
      for (const entry of entries) {
        if (
          entry.name === ".git" ||
          entry.name === "node_modules" ||
          (params.mode === "catalog" && entry.name.startsWith(".")) ||
          (params.mode === "catalog" && depth === 0 && entry.name === "synced") ||
          (dirHasSkillMd && SKILL_INTERNAL_RESOURCE_DIRS.has(entry.name))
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
        } else if (lst.isSymbolicLink()) {
          try {
            if (statSync(childAbs).isDirectory()) {
              walk(childAbs, depth + 1, true);
            }
          } catch {
            // Broken symlink directory; handled separately if inside a skill payload.
          }
        }
      }
    }

    const rootIsSymlink = isDiscoveryRootSymlink(rootAbs, params.repoRootForRelPath, params.mode);
    walk(rootAbs, 0, rootIsSymlink);
  }

  return artifacts;
}
