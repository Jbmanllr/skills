/**
 * Single source of truth for all skill-doctor limits, harness thresholds,
 * and vocabulary tables. Every value cites its primary source or ourCall.
 */

export const YAML_LIMITS = {
  /** Bounded frontmatter byte cap (google/skills_lint.dart YamlLimits). */
  maxBytes: 65_536,
  /** Bounded YAML nesting depth (google/skills_lint.dart YamlLimits). */
  maxDepth: 64,
  /** Bounded AST node count against alias/collection bombs (google/skills_lint.dart). */
  maxNodes: 10_000,
} as const;

export const SPEC_LIMITS = {
  /** agentskills.io specification.mdx */
  namePattern: /^[a-z0-9]+(-[a-z0-9]+)*$/,
  maxNameLength: 64,
  maxDescriptionCodepoints: 1_024,
  maxCompatibilityLength: 500,
  /** agentskills.io recommended body line ceiling. */
  recommendedMaxLines: 500,
  /** npx skills CLI discovery ceiling under skills/. */
  maxRepoDiscoveryDepth: 3,
  /** Antigravity & Gemini CLI direct-mount depth ceiling. */
  flatDiscoveryDepth: 1,
} as const;

export const HARNESS_LIMITS = {
  /**
   * Codex CLI (codex-rs/ext/skills/src/render.rs:27,1228-1246): keeps <= 1,024 codepoints intact;
   * truncates to 1,021 + "..." only beyond 1,024 codepoints.
   */
  codexDescriptionMaxCodepoints: 1_024,
  /** Copilot CLI v1.0.105: silent drop beyond 1,024 UTF-16 code units. */
  copilotDescriptionUtf16Units: 1_024,
  /** Claude Code (code.claude.com/docs/en/skills.md): description + when_to_use. */
  claudeDescriptionCombinedChars: 1_536,
  /** Codex CLI MAX_SKILL_PROMPT_BYTES for plugin/executor/cloud skills. */
  codexPromptBytesCap: 8_000,
  /** Antigravity preloaded body silent bottom-truncation cliff (antigravity.google/docs/skills.md). */
  antigravityPreloadBodyBytes: 24_000,
  /** Antigravity per-read_file ceiling (800 lines or 45 KiB). */
  antigravityReadLinesCap: 800,
  antigravityReadBytesCap: 46_080,
  /** Heuristic vague-description floor (ourCall, aligned with skillland/skill-reach). */
  minDescriptionCharsHint: 40,
  /** Default context window used for budget simulation (ourCall: 200k tokens). */
  defaultContextTokens: 200_000,
  /** Claude Code catalog budget: 1% of context window at ~4 chars/token, 8,000-char fallback (env-vars.md:536). */
  claudeCatalogBudgetFraction: 0.01,
  claudeCatalogFallbackChars: 8_000,
  /** Codex catalog budget: 2% of known context window (uncapped by default), 8,000-char fallback; 10,000-token cap applies only to explicit max_context_tokens overrides. */
  codexCatalogBudgetFraction: 0.02,
  codexCatalogFallbackChars: 8_000,
  /** Antigravity aggregate customization budget (skills + subagents + workflows + MCP). */
  antigravityAggregateBudgetTokens: 20_000,
  /** Copilot CLI v1.0.105 full-description listing cap (dated NVIDIA/SkillEvaluator probe CP-LIST-BUDGET). */
  copilotCatalogFullDescSkills: 32,
  /** Zed v1.31.0 aggregate skill name+description budget (50 KB). */
  zedCatalogBudgetBytes: 51_200,
  /** Repository heuristic (> 50 active skills) informed by ACES App. B (n=5 stress study), Skill Shadowing (2605.24050v2), and Lost in Implicit Routing (2610.18522v1). */
  acesModelInvokedSkillWarningCount: 50,
  /** Max file size read in full for Gate 0 scanning (2 MiB). */
  maxGate0ReadBytes: 2 * 1024 * 1024,
  /** Max single-line (or logical continuation) character length scanned by regex extractors and directive scanners (16 KB) against quadratic ReDoS. */
  maxRegexLineLength: 16_384,
  /** Max SKILL.md read cap before reporting an explicit oversize error (2 MiB). */
  maxSkillMdReadBytes: 2 * 1024 * 1024,
  /** Bounded zlib inflate ceiling for PNG zTXt chunks (aligned with llm-eval _gate0.py). */
  maxInflatedPngTextBytes: 262_144,
} as const;

export const CATALOG_THRESHOLDS = {
  /** Pairwise Jaccard warning threshold (ourCall, aligned with SkillForge 0.40). */
  jaccardWarnThreshold: 0.4,
  /** Minimum content tokens per description before running Jaccard/BM25 collision checks. */
  minTokensForCollision: 4,
  /** Okapi BM25 standard constants (k1=1.5, b=0.75). */
  bm25K1: 1.5,
  bm25B: 0.75,
  /** Relative top-1 margin below which self-retrieval is fragile (ourCall). */
  bm25MinRelativeMargin: 0.15,
} as const;

/** Strictly portable Open 5-Key Core enforced in --mode repo. */
export const OPEN_PORTABLE_FRONTMATTER_KEYS = new Set<string>([
  "name",
  "description",
  "license",
  "compatibility",
  "metadata",
]);

/** Experimental 6th agentskills.io key (blocking error in --mode repo; info in --mode catalog). */
export const EXPERIMENTAL_SPEC_KEY = "allowed-tools";

/** Known harness-specific frontmatter keys (error in repo mode, inventory in catalog mode). */
export const KNOWN_HARNESS_FRONTMATTER_KEYS: Readonly<Record<string, string>> = {
  "disable-model-invocation": "Claude Code (breaks Skill tool & claude.ai/Skills API; ignored by Codex)",
  when_to_use: "Claude Code extension",
  "argument-hint": "Claude Code / Copilot extension",
  arguments: "Claude Code extension",
  "user-invocable": "Claude Code / Muse extension",
  "disallowed-tools": "Claude Code extension",
  model: "Claude Code extension",
  effort: "Claude Code extension",
  context: "Claude Code extension",
  agent: "Claude Code extension",
  background: "Claude Code extension",
  hooks: "Claude Code extension",
  paths: "Claude Code / Cursor extension",
  shell: "Claude Code extension",
  globs: "Cursor legacy extension",
  alwaysApply: "Cursor legacy extension",
  icon: "Cursor UI extension",
  color: "Cursor UI extension",
  mode: "Cursor extension",
  modeSlugs: "Roo Code / ZooCode extension",
  disabled: "Harness-specific toggle extension",
  platforms: "Harness-specific platform filter extension",
  reminder: "Cursor extension",
  is_background: "Cursor agent extension",
  version: "Invalid top-level key (place under metadata.version)",
  tools: "Invalid agent-only key (not a skill field)",
};

/** Reserved or colliding skill names across Anthropic, Claude Code, and skills.sh. */
export const RESERVED_SKILL_NAMES = new Set<string>([
  "synced",
  "anthropic-skills",
  "ship",
  "ship-local",
  "steward",
  "skill-doctor",
]);

export const RESERVED_NAME_SUBSTRINGS = ["anthropic", "claude"] as const;

export const STATIC_LIMIT_NOTICE =
  "Static Gate 0 + catalog hygiene only: high scores do not prove behavioral Skill Lift (ACES) or immunity to semantic router injections (CORSA). Run behavioral evals, offline Docker Gate 1, and planned v0.2 Gate 3 in ../llm-eval.";
