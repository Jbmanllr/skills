import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import type {
  CatalogMetrics,
  Diagnostic,
  DoctorOptions,
  DoctorResult,
  FixSummary,
  SkillArtifact,
} from "./types.ts";
import { HARNESS_LIMITS, STATIC_LIMIT_NOTICE } from "./thresholds.ts";
import { discoverSkills, type DiscoveryRoot } from "./discovery.ts";
import { computeScores } from "./scoring.ts";
import { applyBaseline } from "./baseline.ts";
import { runMonotonicAutofix } from "./autofix.ts";
import {
  extractValidSkillsShPaths,
  runSkillsShConfigRule,
  runSpecRulesOnSkill,
} from "./rules/spec.ts";
import {
  runPortabilityRulesOnSkill,
  runRepoVendorManifestRule,
} from "./rules/portability.ts";
import { runStructureRulesOnSkill } from "./rules/structure.ts";
import { runCatalogRules } from "./rules/catalog.ts";
import { readGitIndexModes, runScriptRulesOnSkill } from "./rules/scripts.ts";
import { runSecurityRulesOnSkill } from "./rules/security.ts";

export class DoctorConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DoctorConfigError";
  }
}

export function defaultCatalogRoots(cwd: string): readonly DiscoveryRoot[] {
  const home = homedir();
  return [
    { path: join(cwd, ".agents", "skills"), label: "workspace:.agents/skills" },
    { path: join(cwd, ".claude", "skills"), label: "workspace:.claude/skills" },
    { path: join(cwd, ".github", "skills"), label: "workspace:.github/skills" },
    { path: join(home, ".agents", "skills"), label: "user:~/.agents/skills" },
    { path: join(home, ".claude", "skills"), label: "user:~/.claude/skills" },
    { path: join(home, ".gemini", "config", "skills"), label: "user:~/.gemini/config/skills" },
    {
      path: join(home, ".gemini", "antigravity-cli", "skills"),
      label: "user:~/.gemini/antigravity-cli/skills",
    },
    { path: join(home, ".gemini", "skills"), label: "user:~/.gemini/skills" },
    { path: join(home, ".codex", "skills"), label: "user:~/.codex/skills" },
    { path: join(home, ".cursor", "skills"), label: "user:~/.cursor/skills" },
    { path: join(home, ".config", "opencode", "skills"), label: "user:~/.config/opencode/skills" },
    { path: join(home, ".copilot", "skills"), label: "user:~/.copilot/skills" },
    { path: join(home, ".grok", "skills"), label: "user:~/.grok/skills" },
  ];
}

function resolveDefaultBaseRef(repoRoot: string): string {
  try {
    const headSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    for (const candidate of ["origin/main", "main", "origin/master", "master"]) {
      try {
        const mb = execFileSync("git", ["merge-base", "HEAD", candidate], {
          cwd: repoRoot,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        if (mb && mb !== headSha) {
          return mb;
        }
      } catch {
        // Candidate branch not present.
      }
    }
  } catch {
    // Fall back to HEAD.
  }
  return "HEAD";
}

function getChangedFilesInGit(repoRoot: string, explicitBaseRef?: string): ReadonlySet<string> | null {
  if (explicitBaseRef !== undefined) {
    try {
      execFileSync("git", ["rev-parse", "--verify", `${explicitBaseRef}^{commit}`], {
        cwd: repoRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      throw new DoctorConfigError(
        `Invalid --base git ref "${explicitBaseRef}" in repository "${repoRoot}"`,
      );
    }
  }

  const ref = explicitBaseRef ?? resolveDefaultBaseRef(repoRoot);
  const files = new Set<string>();
  try {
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
    if (explicitBaseRef !== undefined) {
      throw new DoctorConfigError(
        `Unable to compute git diff against "${explicitBaseRef}" in "${repoRoot}"`,
      );
    }
    return null;
  }
}

function isCodexImplicitlyDisabled(skill: SkillArtifact): boolean {
  const policy =
    skill.openaiYaml?.parsed.ok &&
    skill.openaiYaml.parsed.data &&
    typeof skill.openaiYaml.parsed.data["policy"] === "object" &&
    skill.openaiYaml.parsed.data["policy"] !== null
      ? (skill.openaiYaml.parsed.data["policy"] as Record<string, unknown>)
      : null;
  return policy?.["allow_implicit_invocation"] === false;
}

function computeCatalogMetrics(
  skills: readonly SkillArtifact[],
  contextTokens: number,
): CatalogMetrics {
  let modelInvoked = 0;
  let disabled = 0;
  let claudeDescChars = 0;
  let codexDescChars = 0;
  let zedCatalogBytes = 0;
  const activeEntries: {
    skill: string;
    filePath: string;
    descriptionChars: number;
    bodyBytes: number;
  }[] = [];

  for (const skill of skills) {
    const fm = skill.frontmatter.data;
    const isClaudeDisabled = fm?.["disable-model-invocation"] === true;
    const isCodexDisabled = isCodexImplicitlyDisabled(skill);
    const desc = typeof fm?.["description"] === "string" ? fm["description"] : "";
    const canonicalName = typeof fm?.["name"] === "string" ? fm["name"] : skill.name;

    if (isClaudeDisabled) {
      disabled += 1;
    } else {
      modelInvoked += 1;
      claudeDescChars += desc.length;
      zedCatalogBytes +=
        Buffer.byteLength(canonicalName, "utf8") + Buffer.byteLength(desc, "utf8");
      activeEntries.push({
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        descriptionChars: desc.length,
        bodyBytes: skill.bodyByteLength,
      });
    }

    // Codex ignores `disable-model-invocation: true` unless agents/openai.yaml disables implicit invocation.
    if (!isCodexDisabled) {
      codexDescChars += desc.length;
    }
  }

  const estTokens = Math.ceil((claudeDescChars + modelInvoked * 40) / 4);
  const claudeBudgetChars = Math.round(contextTokens * 4 * HARNESS_LIMITS.claudeCatalogBudgetFraction);
  const codexBudgetChars = Math.max(
    HARNESS_LIMITS.codexCatalogFallbackChars,
    Math.floor(contextTokens * HARNESS_LIMITS.codexCatalogBudgetFraction * 4),
  );
  const agyBudgetTokens = HARNESS_LIMITS.antigravityAggregateBudgetTokens;
  const copilotBudgetSkills = HARNESS_LIMITS.copilotCatalogFullDescSkills;
  const zedBudgetBytes = HARNESS_LIMITS.zedCatalogBudgetBytes;

  activeEntries.sort((a, b) => b.descriptionChars - a.descriptionChars || b.bodyBytes - a.bodyBytes);

  return {
    totalSkills: skills.length,
    modelInvokedSkills: modelInvoked,
    disabledModelInvocationSkills: disabled,
    totalDescriptionChars: claudeDescChars,
    estimatedCatalogTokens: estTokens,
    harnessBudgets: [
      {
        harness: "claude-code",
        unit: "chars",
        used: claudeDescChars,
        budget: claudeBudgetChars,
        utilizationPct: claudeBudgetChars > 0 ? Math.round((claudeDescChars / claudeBudgetChars) * 100) : 0,
        overBudget: claudeDescChars > claudeBudgetChars,
        note: `1% of ${contextTokens.toLocaleString("en-US")}-token window (~4 chars/tok; ${HARNESS_LIMITS.claudeCatalogFallbackChars.toLocaleString("en-US")}-char fallback per env-vars.md:536); evicts least-used descriptions first`,
      },
      {
        harness: "codex",
        unit: "chars",
        used: codexDescChars,
        budget: codexBudgetChars,
        utilizationPct: codexBudgetChars > 0 ? Math.round((codexDescChars / codexBudgetChars) * 100) : 0,
        overBudget: codexDescChars > codexBudgetChars,
        note: `2% of ${contextTokens.toLocaleString("en-US")}-token window (${HARNESS_LIMITS.codexCatalogFallbackChars.toLocaleString("en-US")}-char fallback; 10,000-token cap applies only to explicit [skills].max_context_tokens overrides); ignores disable-model-invocation without agents/openai.yaml`,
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
      {
        harness: "copilot-cli",
        unit: "skills",
        used: modelInvoked,
        budget: copilotBudgetSkills,
        utilizationPct: Math.round((modelInvoked / copilotBudgetSkills) * 100),
        overBudget: modelInvoked > copilotBudgetSkills,
        note: "First 32 skills receive full descriptions (dated NVIDIA/SkillEvaluator v1.0.105 probe CP-LIST-BUDGET)",
      },
      {
        harness: "zed",
        unit: "bytes",
        used: zedCatalogBytes,
        budget: zedBudgetBytes,
        utilizationPct: Math.round((zedCatalogBytes / zedBudgetBytes) * 100),
        overBudget: zedCatalogBytes > zedBudgetBytes,
        note: "Zed v1.31.0 aggregate 50 KB (51,200 B) UTF-8 byte cap across skill name + description",
      },
    ],
    largestEntries: activeEntries.slice(0, 10),
  };
}

function evaluateSingleSkill(params: {
  readonly skill: SkillArtifact;
  readonly mode: DoctorResult["mode"];
  readonly target: DoctorResult["target"];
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

function diagnosticMentionsAnySkill(d: Diagnostic, skillNames: ReadonlySet<string>): boolean {
  if (skillNames.has(d.skill)) return true;
  if (d.subject && (d.subject.startsWith("jaccard:") || d.subject.startsWith("bm25:"))) {
    const pairBody = d.subject.replace(/^(?:jaccard|bm25):/, "");
    const parts = pairBody.split("<->");
    if (parts.some((p) => skillNames.has(p))) return true;
  }
  return false;
}

export function runDoctor(options: DoctorOptions = {}): DoctorResult {
  const mode = options.mode ?? "repo";
  const scope = options.scope ?? "full";
  const target = options.target ?? "default";
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const contextTokens = options.contextTokens ?? HARNESS_LIMITS.defaultContextTokens;

  // Fail closed when an explicitly supplied --root or --roots path does not exist.
  if (options.rootDir !== undefined && !existsSync(rootDir)) {
    throw new DoctorConfigError(`Specified --root directory does not exist: "${options.rootDir}"`);
  }

  let roots: DiscoveryRoot[];
  if (options.roots && options.roots.length > 0) {
    roots = options.roots.map((r) => {
      const abs = resolve(r);
      if (!existsSync(abs)) {
        throw new DoctorConfigError(`Specified --roots directory does not exist: "${r}"`);
      }
      return { path: abs, label: r };
    });
  } else if (mode === "repo") {
    const defaultSkillsRoot = join(rootDir, "skills");
    const extraPaths = extractValidSkillsShPaths(rootDir);
    const seen = new Set<string>([defaultSkillsRoot]);
    roots = [{ path: defaultSkillsRoot, label: "repo:skills" }];
    for (const extra of extraPaths) {
      if (seen.has(extra)) continue;
      seen.add(extra);
      const rel = relative(rootDir, extra).replaceAll("\\", "/");
      roots.push({ path: extra, label: `repo:${rel}` });
    }
  } else {
    roots = [...defaultCatalogRoots(rootDir)];
  }

  let skills = discoverSkills({
    roots,
    mode,
    repoRootForRelPath: rootDir,
  });

  const changedFiles =
    scope === "changed" && mode === "repo"
      ? getChangedFilesInGit(rootDir, options.baseRef)
      : null;

  const computeChangedSets = (skillList: readonly SkillArtifact[]) => {
    const names = new Set<string>();
    const keys = new Set<string>();
    if (changedFiles === null) {
      for (const s of skillList) {
        names.add(s.name);
        keys.add(s.skillKey);
      }
      return { names, keys };
    }
    for (const skill of skillList) {
      const skillRelDir =
        sep === "\\"
          ? relative(rootDir, skill.skillDir).replaceAll("\\", "/")
          : relative(rootDir, skill.skillDir);
      for (const cf of changedFiles) {
        if (cf === skillRelDir || cf.startsWith(`${skillRelDir}/`)) {
          names.add(skill.name);
          keys.add(skill.skillKey);
        }
      }
    }
    return { names, keys };
  };

  const evalAll = (
    skillList: readonly SkillArtifact[],
    overrideGitModes?: ReadonlyMap<string, string>,
  ): {
    readonly diagnostics: readonly Diagnostic[];
    readonly catalogMetrics: CatalogMetrics;
    readonly gitIndexModes: ReadonlyMap<string, string>;
  } => {
    const gitIndexModes =
      overrideGitModes ?? (mode === "repo" ? readGitIndexModes(rootDir) : new Map<string, string>());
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

    diags.push(...runRepoVendorManifestRule(rootDir, mode));
    diags.push(...runSkillsShConfigRule(rootDir, knownNames, mode));
    diags.push(...runCatalogRules({ skills: skillList, mode, target, catalogMetrics }));
    return { diagnostics: diags, catalogMetrics, gitIndexModes };
  };

  let { diagnostics, catalogMetrics, gitIndexModes } = evalAll(skills);
  let fixSummary: FixSummary | null = null;

  if (options.fix && mode === "repo") {
    // Scope autofix strictly to in-scope skills (prevents `--scope changed --fix` mutating untouched skills).
    const { keys: targetSkillKeys } = computeChangedSets(skills);
    fixSummary = runMonotonicAutofix({
      allSkills: skills,
      targetSkillKeys,
      initialDiagnostics: diagnostics,
      repoRoot: rootDir,
      mode,
      target,
      unsafeFix: options.unsafeFix ?? false,
      dryRun: options.dryRun ?? false,
      gitIndexModes,
      evaluateAll: (candidateSkills, candidateGitModes) =>
        evalAll(candidateSkills, candidateGitModes).diagnostics,
    });

    if (!options.dryRun && fixSummary.applied > 0) {
      skills = discoverSkills({ roots, mode, repoRootForRelPath: rootDir });
      ({ diagnostics, catalogMetrics, gitIndexModes } = evalAll(skills));
    }
  }

  let evaluatedSkillCount = skills.length;

  // Filter diagnostics to changed skills while keeping catalog/repo/config and bilateral pair collisions.
  if (changedFiles !== null) {
    const { names: changedSkillNames } = computeChangedSets(skills);
    evaluatedSkillCount = changedSkillNames.size;
    diagnostics = diagnostics.filter(
      (d) =>
        diagnosticMentionsAnySkill(d, changedSkillNames) ||
        d.skill === "<catalog>" ||
        d.skill === "<repo>" ||
        d.filePath === "skills.sh.json",
    );
  }

  const { active, suppressedCount, staleBaselineCount } = applyBaseline(
    diagnostics,
    options.baseline,
    { allowSecurityBaseline: options.allowSecurityBaseline ?? false },
  );
  const { score, areaScores } = computeScores(active);

  return {
    mode,
    scope,
    target,
    skillCount: skills.length,
    evaluatedSkillCount,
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
