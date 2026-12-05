import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import type {
  CatalogMetrics,
  Diagnostic,
  DoctorMode,
  DoctorOptions,
  DoctorResult,
  DoctorTarget,
  FixSummary,
  SkillArtifact,
} from "./types.ts";
import { HARNESS_LIMITS, STATIC_LIMIT_NOTICE } from "./thresholds.ts";
import { discoverSkills, loadSkillArtifact, type DiscoveryRoot } from "./discovery.ts";
import { computeScores } from "./scoring.ts";
import { applyBaseline } from "./baseline.ts";
import { runMonotonicAutofix } from "./autofix.ts";
import { runSpecRulesOnSkill, runSkillsShConfigRule } from "./rules/spec.ts";
import { runPortabilityRulesOnSkill } from "./rules/portability.ts";
import { runStructureRulesOnSkill } from "./rules/structure.ts";
import { runCatalogRules } from "./rules/catalog.ts";
import { readGitIndexModes, runScriptRulesOnSkill } from "./rules/scripts.ts";
import { runSecurityRulesOnSkill } from "./rules/security.ts";

export function defaultCatalogRoots(cwd: string): readonly DiscoveryRoot[] {
  const home = homedir();
  return [
    { path: join(cwd, ".agents", "skills"), label: "workspace:.agents/skills" },
    { path: join(cwd, ".claude", "skills"), label: "workspace:.claude/skills" },
    { path: join(home, ".agents", "skills"), label: "user:~/.agents/skills" },
    { path: join(home, ".claude", "skills"), label: "user:~/.claude/skills" },
    { path: join(home, ".gemini", "config", "skills"), label: "user:~/.gemini/config/skills" },
  ];
}

function getChangedFilesInGit(repoRoot: string, baseRef?: string): ReadonlySet<string> | null {
  const files = new Set<string>();
  try {
    const ref = baseRef ?? "HEAD";
    const diffOut = execFileSync("git", ["diff", "--name-only", ref], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of diffOut.split("\n")) {
      if (line.trim()) files.add(line.trim());
    }
    const untrackedOut = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of untrackedOut.split("\n")) {
      if (line.trim()) files.add(line.trim());
    }
    return files;
  } catch {
    return null;
  }
}

function computeCatalogMetrics(
  skills: readonly SkillArtifact[],
  contextTokens: number,
): CatalogMetrics {
  let modelInvoked = 0;
  let disabled = 0;
  let totalDescChars = 0;
  const entries: { skill: string; descriptionChars: number; bodyBytes: number }[] = [];

  for (const skill of skills) {
    const fm = skill.frontmatter.data;
    const isDisabled = fm?.["disable-model-invocation"] === true;
    const desc = typeof fm?.["description"] === "string" ? fm["description"] : "";
    if (isDisabled) {
      disabled += 1;
    } else {
      modelInvoked += 1;
      totalDescChars += desc.length;
    }
    entries.push({
      skill: skill.name,
      descriptionChars: desc.length,
      bodyBytes: skill.bodyByteLength,
    });
  }

  const estTokens = Math.ceil((totalDescChars + modelInvoked * 40) / 4);
  const claudeBudgetChars = Math.round(contextTokens * 4 * HARNESS_LIMITS.claudeCatalogBudgetFraction);
  const codexBudgetChars = Math.min(
    Math.round(contextTokens * 4 * HARNESS_LIMITS.codexCatalogBudgetFraction),
    HARNESS_LIMITS.codexCatalogMaxTokens * 4,
  );
  const agyBudgetTokens = HARNESS_LIMITS.antigravityAggregateBudgetTokens;

  entries.sort((a, b) => b.descriptionChars - a.descriptionChars || b.bodyBytes - a.bodyBytes);

  return {
    totalSkills: skills.length,
    modelInvokedSkills: modelInvoked,
    disabledModelInvocationSkills: disabled,
    totalDescriptionChars: totalDescChars,
    estimatedCatalogTokens: estTokens,
    harnessBudgets: [
      {
        harness: "claude-code",
        unit: "chars",
        used: totalDescChars,
        budget: claudeBudgetChars,
        utilizationPct: claudeBudgetChars > 0 ? Math.round((totalDescChars / claudeBudgetChars) * 100) : 0,
        overBudget: totalDescChars > claudeBudgetChars,
        note: `1% of ${contextTokens.toLocaleString("en-US")}-token window (~4 chars/tok); evicts least-used descriptions first`,
      },
      {
        harness: "codex",
        unit: "chars",
        used: totalDescChars,
        budget: codexBudgetChars,
        utilizationPct: codexBudgetChars > 0 ? Math.round((totalDescChars / codexBudgetChars) * 100) : 0,
        overBudget: totalDescChars > codexBudgetChars,
        note: `2% of window (capped at 10k tok; 8,000-char fallback); truncates round-robin then drops all descriptions`,
      },
      {
        harness: "antigravity",
        unit: "tokens",
        used: estTokens,
        budget: agyBudgetTokens,
        utilizationPct: Math.round((estTokens / agyBudgetTokens) * 100),
        overBudget: estTokens > agyBudgetTokens,
        note: "20,000-token aggregate budget shared with subagents, workflows, and MCP; evicts largest first",
      },
    ],
    largestEntries: entries.slice(0, 10),
  };
}

function evaluateSingleSkill(params: {
  readonly skill: SkillArtifact;
  readonly mode: DoctorMode;
  readonly target: DoctorTarget;
  readonly rootDir: string;
  readonly gitIndexModes: ReadonlyMap<string, string>;
}): readonly Diagnostic[] {
  const { skill, mode, target, rootDir, gitIndexModes } = params;
  const out: Diagnostic[] = [];
  try {
    out.push(...runSpecRulesOnSkill(skill, mode));
    out.push(...runPortabilityRulesOnSkill(skill, mode, target));
    out.push(...runStructureRulesOnSkill(skill, mode));
    out.push(...runScriptRulesOnSkill({ skill, mode, repoRoot: rootDir, gitIndexModes }));
    out.push(...runSecurityRulesOnSkill(skill, mode));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    out.push({
      ruleId: "unexpected-error",
      area: "spec",
      severity: "error",
      skill: skill.name,
      filePath: skill.skillMdRelPath,
      message: `Unexpected internal error while analyzing skill: ${msg}`,
      llmEvalCode: [],
      autofix: "never",
    });
  }
  return out;
}

export function runDoctor(options: DoctorOptions = {}): DoctorResult {
  const mode = options.mode ?? "repo";
  const scope = options.scope ?? "full";
  const target = options.target ?? "default";
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const contextTokens = options.contextTokens ?? HARNESS_LIMITS.defaultContextTokens;

  const roots: readonly DiscoveryRoot[] =
    options.roots && options.roots.length > 0
      ? options.roots.map((r) => ({ path: resolve(r), label: r }))
      : mode === "repo"
        ? [{ path: join(rootDir, "skills"), label: "repo:skills" }]
        : defaultCatalogRoots(rootDir);

  let skills = discoverSkills({
    roots,
    mode,
    repoRootForRelPath: rootDir,
  });

  const changedFiles =
    scope === "changed" && mode === "repo"
      ? getChangedFilesInGit(rootDir, options.baseRef)
      : null;

  const evalAll = (
    skillList: readonly SkillArtifact[],
  ): {
    readonly diagnostics: readonly Diagnostic[];
    readonly catalogMetrics: CatalogMetrics;
  } => {
    const gitIndexModes = mode === "repo" ? readGitIndexModes(rootDir) : new Map<string, string>();
    const catalogMetrics = computeCatalogMetrics(skillList, contextTokens);
    const knownNames = new Set<string>();
    const diags: Diagnostic[] = [];

    for (const skill of skillList) {
      if (skill.frontmatter.data && typeof skill.frontmatter.data["name"] === "string") {
        knownNames.add(skill.frontmatter.data["name"]);
      }
      diags.push(
        ...evaluateSingleSkill({
          skill,
          mode,
          target,
          rootDir,
          gitIndexModes,
        }),
      );
    }

    diags.push(...runSkillsShConfigRule(rootDir, knownNames, mode));
    diags.push(...runCatalogRules({ skills: skillList, mode, catalogMetrics }));
    return { diagnostics: diags, catalogMetrics };
  };

  let { diagnostics, catalogMetrics } = evalAll(skills);
  let fixSummary: FixSummary | null = null;

  if (options.fix && mode === "repo") {
    const gitIndexModes = readGitIndexModes(rootDir);
    const skillByAbsPath = new Map(skills.map((s) => [s.skillMdAbsPath, s]));
    fixSummary = runMonotonicAutofix({
      skills,
      initialDiagnostics: diagnostics,
      mode,
      target,
      unsafeFix: options.unsafeFix ?? false,
      dryRun: options.dryRun ?? false,
      evaluateSkill: (skillMdAbsPath) => {
        const orig = skillByAbsPath.get(skillMdAbsPath);
        if (!orig) return [];
        const reloaded = loadSkillArtifact({
          skillMdAbsPath: orig.skillMdAbsPath,
          actualFilename: orig.actualSkillMdFilename,
          rootPath: orig.rootPath,
          rootLabel: orig.rootLabel,
          repoRootForRelPath: rootDir,
          depth: orig.depth,
          dirIsSymlink: orig.dirIsSymlink,
          skillMdIsSymlink: orig.skillMdIsSymlink,
        });
        return evaluateSingleSkill({
          skill: reloaded,
          mode,
          target,
          rootDir,
          gitIndexModes,
        });
      },
    });

    if (!options.dryRun && fixSummary.applied > 0) {
      skills = discoverSkills({ roots, mode, repoRootForRelPath: rootDir });
      ({ diagnostics, catalogMetrics } = evalAll(skills));
    }
  }

  // Filter diagnostics to changed skills when --scope changed is active.
  if (changedFiles !== null) {
    const changedSkillNames = new Set<string>();
    for (const skill of skills) {
      const skillRelDir =
        sep === "\\"
          ? relative(rootDir, skill.skillDir).replaceAll("\\", "/")
          : relative(rootDir, skill.skillDir);
      for (const cf of changedFiles) {
        if (cf === skillRelDir || cf.startsWith(`${skillRelDir}/`)) {
          changedSkillNames.add(skill.name);
        }
      }
    }
    const configChanged = changedFiles.has("skills.sh.json");
    diagnostics = diagnostics.filter(
      (d) =>
        changedSkillNames.has(d.skill) ||
        (configChanged && d.filePath === "skills.sh.json"),
    );
  }

  const { active, suppressedCount, staleBaselineCount } = applyBaseline(
    diagnostics,
    options.baseline,
  );
  const { score, areaScores } = computeScores(active);

  return {
    mode,
    scope,
    target,
    skillCount: skills.length,
    diagnostics: active,
    suppressedCount,
    staleBaselineCount,
    score,
    areaScores,
    catalogMetrics,
    fixSummary,
    staticLimitNotice: STATIC_LIMIT_NOTICE,
  };
}
