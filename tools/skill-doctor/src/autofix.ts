import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type {
  Diagnostic,
  DoctorMode,
  DoctorTarget,
  FixChange,
  FixSummary,
  SkillArtifact,
  SkillFileRecord,
} from "./types.ts";
import { buildSkillArtifact, existsCaseSensitive, safeDecodeUtf8 } from "./discovery.ts";
import { getRuleDescriptor } from "./rules/registry.ts";

interface SeverityTuple {
  readonly errors: number;
  readonly warnings: number;
}

function countTuple(diagnostics: readonly Diagnostic[]): SeverityTuple {
  let errors = 0;
  let warnings = 0;
  for (const d of diagnostics) {
    if (d.severity === "error") errors += 1;
    else if (d.severity === "warning") warnings += 1;
  }
  return { errors, warnings };
}

function strictlyImproves(before: SeverityTuple, after: SeverityTuple): boolean {
  if (after.errors < before.errors) return true;
  if (after.errors === before.errors && after.warnings < before.warnings) return true;
  return false;
}

const WIN_RESOURCE_GLOBAL_RE = /(references|scripts|assets)\\([a-zA-Z0-9._/\\-]+)/g;

function fixWindowsResourcePathsInText(skillDir: string, text: string): string {
  return text.replace(WIN_RESOURCE_GLOBAL_RE, (full, root: string, rest: string) => {
    const candidate = `${root}/${rest.replaceAll("\\", "/")}`;
    return existsCaseSensitive(skillDir, candidate) ? candidate : full;
  });
}

function isRegularFileStrictlyInside(dirPath: string, filePath: string): boolean {
  try {
    const lst = lstatSync(filePath);
    if (!lst.isFile() || lst.isSymbolicLink()) return false;
    const realDir = realpathSync(dirPath);
    const realFile = realpathSync(filePath);
    const rel = relative(realDir, realFile);
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  } catch {
    return false;
  }
}

export interface MonotonicFixContext {
  readonly allSkills: readonly SkillArtifact[];
  readonly targetSkillKeys: ReadonlySet<string>;
  readonly initialDiagnostics: readonly Diagnostic[];
  readonly repoRoot: string;
  readonly mode: DoctorMode;
  readonly target: DoctorTarget;
  readonly unsafeFix: boolean;
  readonly dryRun: boolean;
  readonly gitIndexModes: ReadonlyMap<string, string>;
  readonly evaluateAll: (
    candidateSkills: readonly SkillArtifact[],
    candidateGitModes: ReadonlyMap<string, string>,
  ) => readonly Diagnostic[];
}

export function runMonotonicAutofix(ctx: MonotonicFixContext): FixSummary {
  const changes: FixChange[] = [];
  let attempted = 0;
  let applied = 0;
  let skippedNonMonotonic = 0;
  let blockedSecurity = 0;

  for (const d of ctx.initialDiagnostics) {
    if (d.area === "security") {
      blockedSecurity += 1;
    }
  }

  const workingSkills: SkillArtifact[] = [...ctx.allSkills];
  const workingGitModes = new Map<string, string>(ctx.gitIndexModes);

  for (let skillIdx = 0; skillIdx < workingSkills.length; skillIdx += 1) {
    let skill = workingSkills[skillIdx];
    if (!skill || !ctx.targetSkillKeys.has(skill.skillKey)) continue;

    // Hard boundary: NEVER mutate symlinked skill directories or symlinked SKILL.md files.
    if (skill.dirIsSymlink || skill.skillMdIsSymlink) continue;
    if (!isRegularFileStrictlyInside(skill.skillDir, skill.skillMdAbsPath)) continue;

    // 1. SKILL.md safe fixes (never run UTF-8 text transforms on invalid UTF-8 bytes!).
    const skillDiags = ctx.evaluateAll(workingSkills, workingGitModes).filter(
      (d) => d.skill === skill!.name,
    );
    const hasFixableSkillMd =
      !skill.invalidUtf8 &&
      !skill.skillMdTooLarge &&
      skill.skillMdReadError === null &&
      skillDiags.some(
        (d) =>
          d.filePath === skill!.skillMdRelPath &&
          (d.ruleId === "spec/utf8-bom" ||
            (d.ruleId === "spec/strict-yaml" && d.subject === "crlf") ||
            (d.ruleId === "structure/hygiene-and-placeholders" &&
              d.subject?.startsWith("win-path:"))),
      );

    if (hasFixableSkillMd) {
      let currentBytes = readFileSync(skill.skillMdAbsPath);
      if (!safeDecodeUtf8(currentBytes).invalid) {
        let beforeTuple = countTuple(ctx.evaluateAll(workingSkills, workingGitModes));

        // Pass loop (max 10 passes, evaluated 100% IN MEMORY before any disk write!).
        for (let pass = 0; pass < 10; pass += 1) {
          let candidateBytes = currentBytes;
          const appliedRules: string[] = [];

          if (
            candidateBytes.length >= 3 &&
            candidateBytes[0] === 0xef &&
            candidateBytes[1] === 0xbb &&
            candidateBytes[2] === 0xbf
          ) {
            candidateBytes = candidateBytes.subarray(3);
            appliedRules.push("spec/utf8-bom");
          }

          const decoded = safeDecodeUtf8(candidateBytes);
          if (decoded.invalid) break;
          let nextText = decoded.text;

          if (nextText.includes("\r\n")) {
            nextText = nextText.replaceAll("\r\n", "\n");
            appliedRules.push("spec/strict-yaml");
          }

          const fixedWin = fixWindowsResourcePathsInText(skill.skillDir, nextText);
          if (fixedWin !== nextText) {
            nextText = fixedWin;
            appliedRules.push("structure/hygiene-and-placeholders");
          }

          candidateBytes = Buffer.from(nextText, "utf8");
          if (candidateBytes.equals(currentBytes) || appliedRules.length === 0) break;

          const allSafe = appliedRules.every((r) => getRuleDescriptor(r).autofix === "safe");
          if (!allSafe) break;

          attempted += 1;

          // Build candidate artifact strictly in memory and evaluate globally (including catalog rules).
          const updatedFiles: SkillFileRecord[] = skill.files.map((f) =>
            f.relPath === skill!.actualSkillMdFilename
              ? { ...f, sizeBytes: candidateBytes.length, rawBytes: candidateBytes }
              : f,
          );
          const candidateSkill = buildSkillArtifact({
            skillMdAbsPath: skill.skillMdAbsPath,
            actualFilename: skill.actualSkillMdFilename,
            rootPath: skill.rootPath,
            rootLabel: skill.rootLabel,
            repoRootForRelPath: ctx.repoRoot,
            depth: skill.depth,
            dirIsSymlink: skill.dirIsSymlink,
            skillMdIsSymlink: skill.skillMdIsSymlink,
            overrideRawBytes: candidateBytes,
            overrideFiles: updatedFiles,
          });
          const candidateList = workingSkills.map((s, idx) =>
            idx === skillIdx ? candidateSkill : s,
          );
          const afterTuple = countTuple(ctx.evaluateAll(candidateList, workingGitModes));

          if (!strictlyImproves(beforeTuple, afterTuple)) {
            skippedNonMonotonic += 1;
            changes.push({
              skill: skill.name,
              filePath: skill.skillMdRelPath,
              ruleId: appliedRules.join(","),
              autofixClass: "safe",
              applied: false,
              reason: "skipped: in-memory candidate did not strictly reduce global (errors, warnings)",
            });
            break;
          }

          if (ctx.dryRun) {
            changes.push({
              skill: skill.name,
              filePath: skill.skillMdRelPath,
              ruleId: appliedRules.join(","),
              autofixClass: "safe",
              applied: false,
              reason: `dry-run preview: (${beforeTuple.errors}E,${beforeTuple.warnings}W) -> (${afterTuple.errors}E,${afterTuple.warnings}W)`,
              beforePreview: currentBytes.toString("utf8").slice(0, 120),
              afterPreview: candidateBytes.toString("utf8").slice(0, 120),
            });
            break;
          }

          // Write only AFTER in-memory verification proved strict global improvement.
          const prevTuple = beforeTuple;
          writeFileSync(skill.skillMdAbsPath, candidateBytes);
          currentBytes = candidateBytes;
          skill = candidateSkill;
          workingSkills[skillIdx] = candidateSkill;
          beforeTuple = afterTuple;
          applied += 1;
          changes.push({
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            ruleId: appliedRules.join(","),
            autofixClass: "safe",
            applied: true,
            reason: `reduced (${prevTuple.errors}E,${prevTuple.warnings}W) -> (${afterTuple.errors}E,${afterTuple.warnings}W)`,
          });
        }
      }
    }

    // 2. Script fixes: safe CRLF -> LF, optional unsafe chmod +x (all verified in memory first!).
    for (let fileIdx = 0; fileIdx < skill.files.length; fileIdx += 1) {
      const file = skill.files[fileIdx];
      if (!file || !file.isRegularFile || file.isSymlink || !file.relPath.startsWith("scripts/")) {
        continue;
      }
      const scriptAbs = join(skill.skillDir, file.relPath);
      if (!isRegularFileStrictlyInside(skill.skillDir, scriptAbs)) continue;

      const filePath = `${skill.skillMdRelPath.replace(/SKILL\.md$/i, "")}${file.relPath}`;
      const rawBytes = readFileSync(scriptAbs);
      const decoded = safeDecodeUtf8(rawBytes);
      if (decoded.invalid) continue; // Never launder invalid UTF-8 script bytes.
      const text = decoded.text;

      if (text.includes("\r\n")) {
        attempted += 1;
        const lfBytes = Buffer.from(text.replaceAll("\r\n", "\n"), "utf8");
        const beforeTuple = countTuple(ctx.evaluateAll(workingSkills, workingGitModes));
        const updatedFiles = skill.files.map((f, idx) =>
          idx === fileIdx ? { ...f, sizeBytes: lfBytes.length, rawBytes: lfBytes } : f,
        );
        const candidateSkill: SkillArtifact = { ...skill, files: updatedFiles };
        const candidateList = workingSkills.map((s, idx) =>
          idx === skillIdx ? candidateSkill : s,
        );
        const afterTuple = countTuple(ctx.evaluateAll(candidateList, workingGitModes));

        if (!strictlyImproves(beforeTuple, afterTuple)) {
          skippedNonMonotonic += 1;
        } else if (ctx.dryRun) {
          changes.push({
            skill: skill.name,
            filePath,
            ruleId: "scripts/executable-hygiene",
            autofixClass: "safe",
            applied: false,
            reason: "dry-run preview (CRLF -> LF)",
          });
        } else {
          writeFileSync(scriptAbs, lfBytes);
          skill = candidateSkill;
          workingSkills[skillIdx] = candidateSkill;
          applied += 1;
          changes.push({
            skill: skill.name,
            filePath,
            ruleId: "scripts/executable-hygiene",
            autofixClass: "safe",
            applied: true,
            reason: "normalized script CRLF -> LF",
          });
        }
      }

      if (ctx.unsafeFix) {
        const currentRaw = skill.files[fileIdx]?.rawBytes ?? readFileSync(scriptAbs);
        const currentDecoded = safeDecodeUtf8(currentRaw);
        if (currentDecoded.invalid) continue;
        const st = statSync(scriptAbs);
        const repoRelPosix =
          sep === "\\"
            ? relative(ctx.repoRoot, scriptAbs).replaceAll("\\", "/")
            : relative(ctx.repoRoot, scriptAbs);
        const gitMode = workingGitModes.get(repoRelPosix);
        const isExecNow = gitMode !== undefined ? gitMode === "100755" : (st.mode & 0o111) !== 0;

        if (currentDecoded.text.startsWith("#!") && !isExecNow) {
          attempted += 1;
          const beforeTuple = countTuple(ctx.evaluateAll(workingSkills, workingGitModes));
          const updatedFiles = skill.files.map((f, idx) =>
            idx === fileIdx ? { ...f, execBit: true } : f,
          );
          const candidateSkill: SkillArtifact = { ...skill, files: updatedFiles };
          const candidateList = workingSkills.map((s, idx) =>
            idx === skillIdx ? candidateSkill : s,
          );
          const candidateGitModes = new Map<string, string>(workingGitModes);
          if (gitMode !== undefined) {
            candidateGitModes.set(repoRelPosix, "100755");
          }
          const afterTuple = countTuple(ctx.evaluateAll(candidateList, candidateGitModes));

          if (!strictlyImproves(beforeTuple, afterTuple)) {
            skippedNonMonotonic += 1;
          } else if (ctx.dryRun) {
            changes.push({
              skill: skill.name,
              filePath,
              ruleId: "scripts/executable-hygiene",
              autofixClass: "unsafe",
              applied: false,
              reason: gitMode !== undefined ? "dry-run preview (chmod +x & git update-index)" : "dry-run preview (chmod +x)",
            });
          } else {
            const execBits =
              (st.mode & 0o400 ? 0o100 : 0) |
              (st.mode & 0o040 ? 0o010 : 0) |
              (st.mode & 0o004 ? 0o001 : 0);
            const nextMode = (st.mode & 0o7777) | (execBits || 0o100);
            const octalMode = `0o${(nextMode & 0o777).toString(8)}`;
            chmodSync(scriptAbs, nextMode);
            if (gitMode !== undefined) {
              try {
                execFileSync("git", ["update-index", "--chmod=+x", repoRelPosix], {
                  cwd: ctx.repoRoot,
                  stdio: ["ignore", "ignore", "ignore"],
                });
                workingGitModes.set(repoRelPosix, "100755");
              } catch {
                // Keep filesystem chmod if git index update fails outside a working repo.
              }
            }
            skill = candidateSkill;
            workingSkills[skillIdx] = candidateSkill;
            applied += 1;
            changes.push({
              skill: skill.name,
              filePath,
              ruleId: "scripts/executable-hygiene",
              autofixClass: "unsafe",
              applied: true,
              reason:
                gitMode !== undefined
                  ? `set executable bit (${octalMode} + git index 100755)`
                  : `set executable bit (${octalMode})`,
            });
          }
        }
      }
    }
  }

  return {
    attempted,
    applied,
    skippedNonMonotonic,
    blockedSecurity,
    dryRun: ctx.dryRun,
    changes,
  };
}
