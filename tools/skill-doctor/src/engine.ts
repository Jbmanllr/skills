import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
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
import {
  discoverSkills,
  getSkillAttributedHarnesses,
  type DiscoveryRoot,
  type SimulatedHarness,
} from "./discovery.ts";
import { computeScores } from "./scoring.ts";
import { applyBaseline, recordBaselineEvaluation } from "./baseline.ts";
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

function assertReadableDirectory(absPath: string, flagName: string, rawInput: string): void {
  let st;
  try {
    st = statSync(absPath);
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? (err as NodeJS.ErrnoException).code
        : undefined;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new DoctorConfigError(`Specified ${flagName} directory does not exist: "${rawInput}"`);
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new DoctorConfigError(
      `Unable to access specified ${flagName} directory "${rawInput}": ${msg}`,
    );
  }
  if (!st.isDirectory()) {
    throw new DoctorConfigError(`Specified ${flagName} path is not a directory: "${rawInput}"`);
  }
  try {
    readdirSync(absPath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new DoctorConfigError(
      `Specified ${flagName} directory is not readable "${rawInput}": ${msg}`,
    );
  }
}

export function defaultCatalogRoots(cwd: string): readonly DiscoveryRoot[] {
  const home = homedir();
  return [
    {
      path: join(cwd, ".agents", "skills"),
      label: "workspace:.agents/skills",
      harnesses: ["codex", "antigravity", "copilot-cli", "zed"],
    },
    {
      path: join(cwd, ".claude", "skills"),
      label: "workspace:.claude/skills",
      harnesses: ["claude-code", "copilot-cli"],
    },
    {
      path: join(cwd, ".github", "skills"),
      label: "workspace:.github/skills",
      harnesses: ["copilot-cli"],
    },
    {
      path: join(home, ".agents", "skills"),
      label: "user:~/.agents/skills",
      harnesses: ["codex", "copilot-cli", "zed"],
    },
    {
      path: join(home, ".claude", "skills"),
      label: "user:~/.claude/skills",
      harnesses: ["claude-code"],
    },
    {
      path: join(home, ".gemini", "config", "skills"),
      label: "user:~/.gemini/config/skills",
      harnesses: ["antigravity"],
    },
    {
      path: join(home, ".gemini", "antigravity-cli", "skills"),
      label: "user:~/.gemini/antigravity-cli/skills",
      harnesses: ["antigravity"],
    },
    {
      path: join(home, ".gemini", "skills"),
      label: "user:~/.gemini/skills",
      harnesses: ["antigravity"],
    },
    {
      path: join(home, ".codex", "skills"),
      label: "user:~/.codex/skills",
      harnesses: ["codex"],
    },
    {
      path: join(home, ".cursor", "skills"),
      label: "user:~/.cursor/skills",
      harnesses: [],
    },
    {
      path: join(home, ".config", "opencode", "skills"),
      label: "user:~/.config/opencode/skills",
      harnesses: [],
    },
    {
      path: join(home, ".copilot", "skills"),
      label: "user:~/.copilot/skills",
      harnesses: ["copilot-cli"],
    },
    {
      path: join(home, ".grok", "skills"),
      label: "user:~/.grok/skills",
      harnesses: [],
    },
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

type ScopeSelection =
  | { readonly kind: "full" }
  | { readonly kind: "changed"; readonly files: ReadonlySet<string> };

function hasHeadCommit(repoRoot: string): boolean {
  try {
    execFileSync("git", ["rev-parse", "--verify", "HEAD^{commit}"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

function getChangedFilesInGit(repoRoot: string, explicitBaseRef?: string): ReadonlySet<string> {
  let insideWorkTree = "";
  try {
    insideWorkTree = execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    throw new DoctorConfigError(
      `--scope changed requires a valid Git working tree at "${repoRoot}" (use --scope full outside Git)`,
    );
  }
  if (insideWorkTree !== "true") {
    throw new DoctorConfigError(
      `--scope changed requires a valid Git working tree at "${repoRoot}" (use --scope full outside Git)`,
    );
  }

  if (explicitBaseRef !== undefined) {
    if (explicitBaseRef.length === 0 || explicitBaseRef.startsWith("-")) {
      throw new DoctorConfigError(
        `Invalid --base git ref "${explicitBaseRef}" in repository "${repoRoot}"`,
      );
    }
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

  const diffArgs =
    explicitBaseRef !== undefined
      ? ["diff", "--name-only", "-z", "--relative", explicitBaseRef, "--"]
      : hasHeadCommit(repoRoot)
        ? ["diff", "--name-only", "-z", "--relative", resolveDefaultBaseRef(repoRoot), "--"]
        : ["diff", "--cached", "--name-only", "-z", "--relative", "--"];

  const files = new Set<string>();
  try {
    const diffOut = execFileSync("git", diffArgs, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const entry of diffOut.split("\0")) {
      if (entry.length > 0) {
        files.add(entry.normalize("NFC"));
      }
    }
    const untrackedOut = execFileSync(
      "git",
      ["ls-files", "--others", "--exclude-standard", "-z"],
      {
        cwd: repoRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    for (const entry of untrackedOut.split("\0")) {
      if (entry.length > 0) {
        files.add(entry.normalize("NFC"));
      }
    }
    return files;
  } catch {
    throw new DoctorConfigError(
      explicitBaseRef !== undefined
        ? `Unable to compute git diff against "${explicitBaseRef}" in "${repoRoot}"`
        : `Unable to determine git-changed files in "${repoRoot}"`,
    );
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

function canonicalSkillName(skill: SkillArtifact): string {
  const fm = skill.frontmatter.data;
  if (fm && typeof fm["name"] === "string" && fm["name"].trim().length > 0) {
    return fm["name"].trim().toLowerCase();
  }
  return skill.name.toLowerCase();
}

function deduplicateSkillsByCanonicalName(
  skills: readonly SkillArtifact[],
): readonly SkillArtifact[] {
  const seen = new Set<string>();
  const unique: SkillArtifact[] = [];
  for (const skill of skills) {
    const key = canonicalSkillName(skill);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(skill);
  }
  return unique;
}

function skillsForHarness(
  skills: readonly SkillArtifact[],
  harness: SimulatedHarness,
): readonly SkillArtifact[] {
  const attributed = skills.filter((s) => getSkillAttributedHarnesses(s).has(harness));
  return deduplicateSkillsByCanonicalName(attributed);
}

function computeUtilizationPct(used: number, budget: number): number {
  if (budget <= 0) return used > 0 ? 100 : 0;
  if (used <= 0) return 0;
  const rounded = Math.round((used / budget) * 100);
  if (used < budget) return Math.min(99, rounded);
  if (used > budget) return Math.max(101, rounded);
  return 100;
}

function computeCatalogMetrics(
  skills: readonly SkillArtifact[],
  explicitContextTokens: number | undefined,
): CatalogMetrics {
  const effectiveContextTokens = explicitContextTokens ?? HARNESS_LIMITS.defaultContextTokens;
  const uniqueSkills = deduplicateSkillsByCanonicalName(skills);

  let modelInvoked = 0;
  let disabled = 0;
  let aggregateDescChars = 0;
  const activeEntries: {
    skill: string;
    filePath: string;
    descriptionChars: number;
    bodyBytes: number;
  }[] = [];

  for (const skill of uniqueSkills) {
    const fm = skill.frontmatter.data;
    const isClaudeDisabled = fm?.["disable-model-invocation"] === true;
    const desc = typeof fm?.["description"] === "string" ? fm["description"] : "";

    if (isClaudeDisabled) {
      disabled += 1;
    } else {
      modelInvoked += 1;
      aggregateDescChars += desc.length;
      activeEntries.push({
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        descriptionChars: desc.length,
        bodyBytes: skill.bodyByteLength,
      });
    }
  }

  let claudeDescChars = 0;
  for (const skill of skillsForHarness(skills, "claude-code")) {
    const fm = skill.frontmatter.data;
    if (fm?.["disable-model-invocation"] === true) continue;
    const desc = typeof fm?.["description"] === "string" ? fm["description"] : "";
    claudeDescChars += desc.length;
  }

  let codexDescChars = 0;
  for (const skill of skillsForHarness(skills, "codex")) {
    // Codex ignores `disable-model-invocation: true` unless agents/openai.yaml disables implicit invocation.
    if (isCodexImplicitlyDisabled(skill)) continue;
    const fm = skill.frontmatter.data;
    const desc = typeof fm?.["description"] === "string" ? fm["description"] : "";
    codexDescChars += desc.length;
  }

  let agyModelInvoked = 0;
  let agyDescChars = 0;
  for (const skill of skillsForHarness(skills, "antigravity")) {
    const fm = skill.frontmatter.data;
    if (fm?.["disable-model-invocation"] === true) continue;
    agyModelInvoked += 1;
    const desc = typeof fm?.["description"] === "string" ? fm["description"] : "";
    agyDescChars += desc.length;
  }
  const agyEstTokens = Math.ceil((agyDescChars + agyModelInvoked * 40) / 4);

  let copilotModelInvoked = 0;
  for (const skill of skillsForHarness(skills, "copilot-cli")) {
    const fm = skill.frontmatter.data;
    if (fm?.["disable-model-invocation"] === true) continue;
    copilotModelInvoked += 1;
  }

  let zedCatalogBytes = 0;
  for (const skill of skillsForHarness(skills, "zed")) {
    const fm = skill.frontmatter.data;
    if (fm?.["disable-model-invocation"] === true) continue;
    const desc = typeof fm?.["description"] === "string" ? fm["description"] : "";
    const displayName = typeof fm?.["name"] === "string" ? fm["name"] : skill.name;
    zedCatalogBytes += Buffer.byteLength(displayName, "utf8") + Buffer.byteLength(desc, "utf8");
  }

  const estTokens = Math.ceil((aggregateDescChars + modelInvoked * 40) / 4);
  const claudeBudgetChars = Math.round(
    effectiveContextTokens * 4 * HARNESS_LIMITS.claudeCatalogBudgetFraction,
  );
  const codexBudgetChars =
    explicitContextTokens !== undefined
      ? Math.floor(explicitContextTokens * HARNESS_LIMITS.codexCatalogBudgetFraction * 4)
      : HARNESS_LIMITS.codexCatalogFallbackChars;
  const agyBudgetTokens = HARNESS_LIMITS.antigravityAggregateBudgetTokens;
  const copilotBudgetSkills = HARNESS_LIMITS.copilotCatalogFullDescSkills;
  const zedBudgetBytes = HARNESS_LIMITS.zedCatalogBudgetBytes;

  const codexNote =
    explicitContextTokens !== undefined
      ? `2% of ${explicitContextTokens.toLocaleString("en-US")}-token window (~4 chars/tok; 10,000-token cap applies only to explicit [skills].max_context_tokens overrides); ignores disable-model-invocation without agents/openai.yaml`
      : `${HARNESS_LIMITS.codexCatalogFallbackChars.toLocaleString("en-US")}-char unknown-window fallback (pass --context-tokens for 2% dynamic scaling; 10,000-token cap applies only to explicit [skills].max_context_tokens overrides); ignores disable-model-invocation without agents/openai.yaml`;

  activeEntries.sort((a, b) => b.descriptionChars - a.descriptionChars || b.bodyBytes - a.bodyBytes);

  return {
    totalSkills: uniqueSkills.length,
    modelInvokedSkills: modelInvoked,
    disabledModelInvocationSkills: disabled,
    totalDescriptionChars: aggregateDescChars,
    estimatedCatalogTokens: estTokens,
    harnessBudgets: [
      {
        harness: "claude-code",
        unit: "chars",
        used: claudeDescChars,
        budget: claudeBudgetChars,
        utilizationPct: computeUtilizationPct(claudeDescChars, claudeBudgetChars),
        overBudget: claudeDescChars > claudeBudgetChars,
        note: `1% of ${effectiveContextTokens.toLocaleString("en-US")}-token window (~4 chars/tok; ${HARNESS_LIMITS.claudeCatalogFallbackChars.toLocaleString("en-US")}-char fallback per env-vars.md:536); evicts least-used descriptions first`,
      },
      {
        harness: "codex",
        unit: "chars",
        used: codexDescChars,
        budget: codexBudgetChars,
        utilizationPct: computeUtilizationPct(codexDescChars, codexBudgetChars),
        overBudget: codexDescChars > codexBudgetChars,
        note: codexNote,
      },
      {
        harness: "antigravity",
        unit: "tokens",
        used: agyEstTokens,
        budget: agyBudgetTokens,
        utilizationPct: computeUtilizationPct(agyEstTokens, agyBudgetTokens),
        overBudget: agyEstTokens > agyBudgetTokens,
        note: "20,000-token aggregate budget shared with subagents, workflows, and MCP; evicts largest first",
      },
      {
        harness: "copilot-cli",
        unit: "skills",
        used: copilotModelInvoked,
        budget: copilotBudgetSkills,
        utilizationPct: computeUtilizationPct(copilotModelInvoked, copilotBudgetSkills),
        overBudget: copilotModelInvoked > copilotBudgetSkills,
        note: "First 32 skills receive full descriptions (dated NVIDIA/SkillEvaluator v1.0.105 probe CP-LIST-BUDGET)",
      },
      {
        harness: "zed",
        unit: "bytes",
        used: zedCatalogBytes,
        budget: zedBudgetBytes,
        utilizationPct: computeUtilizationPct(zedCatalogBytes, zedBudgetBytes),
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
  const explicitContextTokens = options.contextTokens;

  // Fail closed when --roots is passed in repo mode or an explicitly supplied --root/--roots path is not a readable directory.
  if (mode === "repo" && options.roots !== undefined && options.roots.length > 0) {
    throw new DoctorConfigError("--roots is only valid in --mode catalog");
  }
  if (options.rootDir !== undefined) {
    assertReadableDirectory(rootDir, "--root", options.rootDir);
  }

  let roots: DiscoveryRoot[];
  if (options.roots && options.roots.length > 0) {
    roots = options.roots.map((r) => {
      const abs = resolve(r);
      assertReadableDirectory(abs, "--roots", r);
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

  const scopeSelection: ScopeSelection =
    scope === "changed" && mode === "repo"
      ? { kind: "changed", files: getChangedFilesInGit(rootDir, options.baseRef) }
      : { kind: "full" };

  const computeChangedSets = (skillList: readonly SkillArtifact[]) => {
    const names = new Set<string>();
    const keys = new Set<string>();
    if (scopeSelection.kind === "full") {
      for (const s of skillList) {
        names.add(s.name);
        keys.add(s.skillKey);
      }
      return { names, keys };
    }
    for (const skill of skillList) {
      const skillRelDir = (
        sep === "\\"
          ? relative(rootDir, skill.skillDir).replaceAll("\\", "/")
          : relative(rootDir, skill.skillDir)
      ).normalize("NFC");
      for (const cf of scopeSelection.files) {
        if (
          skillRelDir === ""
            ? cf.length > 0
            : cf === skillRelDir || cf.startsWith(`${skillRelDir}/`)
        ) {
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
    const catalogMetrics = computeCatalogMetrics(skillList, explicitContextTokens);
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
  let inScopeSkills: ReadonlySet<string> | undefined;

  // Filter diagnostics to changed skills while keeping catalog/repo/config and bilateral pair collisions.
  if (scopeSelection.kind === "changed") {
    const { names: changedSkillNames } = computeChangedSets(skills);
    inScopeSkills = changedSkillNames;
    evaluatedSkillCount = changedSkillNames.size;
    diagnostics = diagnostics.filter(
      (d) =>
        diagnosticMentionsAnySkill(d, changedSkillNames) ||
        d.skill === "<catalog>" ||
        d.skill === "<repo>" ||
        d.filePath === "skills.sh.json",
    );
  }

  const { active, suppressedCount, staleBaselineCount, matchedKeys, inScopeKeys } = applyBaseline(
    diagnostics,
    options.baseline,
    { allowSecurityBaseline: options.allowSecurityBaseline ?? false, inScopeSkills },
  );
  const { score, areaScores } = computeScores(active, {
    mode,
    skillCount: mode === "catalog" ? catalogMetrics.totalSkills : skills.length,
  });

  const result: DoctorResult = {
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
  recordBaselineEvaluation(result, {
    baselineApplied: Boolean(options.baseline && options.baseline.entries.length > 0),
    matchedKeys,
    inScopeKeys,
    inScopeSkills,
  });
  return result;
}
