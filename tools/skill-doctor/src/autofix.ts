import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  Diagnostic,
  DoctorMode,
  DoctorTarget,
  FixChange,
  FixSummary,
  SkillArtifact,
} from "./types.ts";
import { existsCaseSensitive } from "./discovery.ts";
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

export interface MonotonicFixContext {
  readonly skills: readonly SkillArtifact[];
  readonly initialDiagnostics: readonly Diagnostic[];
  readonly mode: DoctorMode;
  readonly target: DoctorTarget;
  readonly unsafeFix: boolean;
  readonly dryRun: boolean;
  readonly evaluateSkill: (skillAbsPath: string) => readonly Diagnostic[];
}

export function runMonotonicAutofix(ctx: MonotonicFixContext): FixSummary {
  const changes: FixChange[] = [];
  let attempted = 0;
  let applied = 0;
  let skippedNonMonotonic = 0;
  let blockedSecurity = 0;

  // Count security findings to prove explicit never-autofix accounting.
  for (const d of ctx.initialDiagnostics) {
    if (d.area === "security") {
      blockedSecurity += 1;
    }
  }

  for (const skill of ctx.skills) {
    const skillDiags = ctx.initialDiagnostics.filter((d) => d.skill === skill.name);
    const hasFixableSkillMd = skillDiags.some(
      (d) =>
        d.filePath === skill.skillMdRelPath &&
        (d.ruleId === "spec/utf8-bom" ||
          (d.ruleId === "spec/strict-yaml" && d.subject === "crlf") ||
          (d.ruleId === "structure/hygiene-and-placeholders" &&
            d.subject?.startsWith("win-path:"))),
    );

    if (hasFixableSkillMd) {
      const originalBytes = readFileSync(skill.skillMdAbsPath);
      const beforeTuple = countTuple(ctx.evaluateSkill(skill.skillMdAbsPath));
      let currentBytes = originalBytes;

      // Pass loop (max 10 passes, strictly monotonic).
      for (let pass = 0; pass < 10; pass += 1) {
        let candidateBytes = currentBytes;
        const appliedRules: string[] = [];

        // 1. Safe BOM strip
        if (
          candidateBytes.length >= 3 &&
          candidateBytes[0] === 0xef &&
          candidateBytes[1] === 0xbb &&
          candidateBytes[2] === 0xbf
        ) {
          candidateBytes = candidateBytes.subarray(3);
          appliedRules.push("spec/utf8-bom");
        }

        const asText = candidateBytes.toString("utf8");
        let nextText = asText;

        // 2. Safe CRLF -> LF
        if (nextText.includes("\r\n")) {
          nextText = nextText.replaceAll("\r\n", "\n");
          appliedRules.push("spec/strict-yaml");
        }

        // 3. Safe Windows resource backslashes -> POSIX slash (when target exists)
        const fixedWin = fixWindowsResourcePathsInText(skill.skillDir, nextText);
        if (fixedWin !== nextText) {
          nextText = fixedWin;
          appliedRules.push("structure/hygiene-and-placeholders");
        }

        candidateBytes = Buffer.from(nextText, "utf8");
        if (candidateBytes.equals(currentBytes) || appliedRules.length === 0) break;

        // Hard guard: verify none of the rules are never-autofix.
        const allSafe = appliedRules.every((r) => getRuleDescriptor(r).autofix === "safe");
        if (!allSafe) break;

        attempted += 1;

        if (ctx.dryRun) {
          changes.push({
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            ruleId: appliedRules.join(","),
            autofixClass: "safe",
            applied: false,
            reason: "dry-run preview",
            beforePreview: originalBytes.toString("utf8").slice(0, 120),
            afterPreview: candidateBytes.toString("utf8").slice(0, 120),
          });
          break;
        }

        // Two-phase monotonic check: write candidate, evaluate, revert if not strictly better.
        writeFileSync(skill.skillMdAbsPath, candidateBytes);
        const afterTuple = countTuple(ctx.evaluateSkill(skill.skillMdAbsPath));
        if (strictlyImproves(beforeTuple, afterTuple)) {
          currentBytes = candidateBytes;
          applied += 1;
          changes.push({
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            ruleId: appliedRules.join(","),
            autofixClass: "safe",
            applied: true,
            reason: `reduced (${beforeTuple.errors}E,${beforeTuple.warnings}W) -> (${afterTuple.errors}E,${afterTuple.warnings}W)`,
          });
        } else {
          writeFileSync(skill.skillMdAbsPath, currentBytes);
          skippedNonMonotonic += 1;
          changes.push({
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            ruleId: appliedRules.join(","),
            autofixClass: "safe",
            applied: false,
            reason: "reverted: candidate did not strictly reduce (errors, warnings)",
          });
          break;
        }
      }
    }

    // Script fixes: safe CRLF -> LF, optional unsafe chmod +x.
    for (const file of skill.files) {
      if (!file.isRegularFile || !file.relPath.startsWith("scripts/")) continue;
      const filePath = `${skill.skillMdRelPath.replace(/SKILL\.md$/i, "")}${file.relPath}`;
      const scriptAbs = join(skill.skillDir, file.relPath);
      const rawBytes = readFileSync(scriptAbs);
      const text = rawBytes.toString("utf8");

      if (text.includes("\r\n")) {
        attempted += 1;
        if (ctx.dryRun) {
          changes.push({
            skill: skill.name,
            filePath,
            ruleId: "scripts/executable-hygiene",
            autofixClass: "safe",
            applied: false,
            reason: "dry-run preview (CRLF -> LF)",
          });
        } else {
          const beforeTuple = countTuple(ctx.evaluateSkill(skill.skillMdAbsPath));
          const lfBytes = Buffer.from(text.replaceAll("\r\n", "\n"), "utf8");
          writeFileSync(scriptAbs, lfBytes);
          const afterTuple = countTuple(ctx.evaluateSkill(skill.skillMdAbsPath));
          if (strictlyImproves(beforeTuple, afterTuple)) {
            applied += 1;
            changes.push({
              skill: skill.name,
              filePath,
              ruleId: "scripts/executable-hygiene",
              autofixClass: "safe",
              applied: true,
              reason: "normalized script CRLF -> LF",
            });
          } else {
            writeFileSync(scriptAbs, rawBytes);
            skippedNonMonotonic += 1;
          }
        }
      }

      if (ctx.unsafeFix) {
        const currentText = readFileSync(scriptAbs, "utf8");
        const st = statSync(scriptAbs);
        if (currentText.startsWith("#!") && (st.mode & 0o111) === 0) {
          attempted += 1;
          if (ctx.dryRun) {
            changes.push({
              skill: skill.name,
              filePath,
              ruleId: "scripts/executable-hygiene",
              autofixClass: "unsafe",
              applied: false,
              reason: "dry-run preview (chmod +x)",
            });
          } else {
            const beforeTuple = countTuple(ctx.evaluateSkill(skill.skillMdAbsPath));
            const prevMode = st.mode;
            chmodSync(scriptAbs, prevMode | 0o755);
            const afterTuple = countTuple(ctx.evaluateSkill(skill.skillMdAbsPath));
            if (strictlyImproves(beforeTuple, afterTuple)) {
              applied += 1;
              changes.push({
                skill: skill.name,
                filePath,
                ruleId: "scripts/executable-hygiene",
                autofixClass: "unsafe",
                applied: true,
                reason: "set executable bit (0o755)",
              });
            } else {
              chmodSync(scriptAbs, prevMode);
              skippedNonMonotonic += 1;
            }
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
