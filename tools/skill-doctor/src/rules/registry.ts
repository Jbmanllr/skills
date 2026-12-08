import type { RuleDescriptor } from "../types.ts";

export const RULE_REGISTRY: readonly RuleDescriptor[] = [
  // --- SPEC (6 rules) ---
  {
    id: "spec/utf8-bom",
    area: "spec",
    title: "Disallow UTF-8 BOM in SKILL.md",
    summary: "Catches a leading UTF-8 byte order mark (EF BB BF) in SKILL.md.",
    runtimeReason:
      "Codex's frontmatter matcher and official quick_validate.py fail to match opening '---' after a BOM and silently drop the skill.",
    source: "openai/codex codex-rs/skills/src/parser.rs; NVIDIA/SkillEvaluator manifest_bom",
    llmEvalCode: ["BOM_OR_STRICT_YAML"],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "safe",
    falsePositiveTraps: ["Plain UTF-8 files without BOM"],
  },
  {
    id: "spec/file-integrity",
    area: "spec",
    title: "Enforce SKILL.md and whole-payload regular-file integrity and Gate 0 coverage",
    summary: "Catches invalid UTF-8, NUL bytes, non-exact SKILL.md filename casing, symlinked or broken-symlink SKILL.md, payload symlinks, special files, nested .git/node_modules directories, and oversize/unreadable files or directories that break complete Gate 0 coverage.",
    runtimeReason:
      "Codex silently skips symlinked SKILL.md files (local_file_system.rs); payload symlinks and nested .git/node_modules directories can escape the skill root or evade static Gate 0 scanning; unreadable or >2 MiB files prevent complete static inspection.",
    source: "agentskills.io/specification; openai/codex local_file_system.rs:618-620; llm-eval _gate0.py",
    llmEvalCode: ["G0_INVALID_MANIFEST", "SKILL_MD_SYMLINK", "G0_SYMLINK_OR_SPECIAL"],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: ["Symlinked skill directories in --mode catalog (allowed)"],
  },
  {
    id: "spec/strict-yaml",
    area: "spec",
    title: "Enforce strict, bounded YAML frontmatter",
    summary: "Catches missing delimiters, syntax errors, custom YAML tags, warnings, duplicate keys, tab indentation on structure lines, prototype-pollution keys (__proto__/constructor/prototype), YAML anchors/aliases, merge keys, non-string keys, YAML bombs, and CRLF line endings.",
    runtimeReason:
      "Strict YAML parsers (skills CLI, Codex serde_yaml, Copilot CLI, llm-eval _yaml.py) silently drop skills with duplicate keys, tabs, custom tags, or unquoted colons; anchors/aliases enable expansion bombs and prototype keys can bypass required-field checks.",
    source: "agentskills.io/specification; google/skills_lint.dart YamlLimits; llm-eval security/_yaml.py",
    llmEvalCode: ["BOM_OR_STRICT_YAML", "G0_INVALID_MANIFEST"],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "safe",
    falsePositiveTraps: [
      "Valid folded/literal multiline YAML scalars (>- / |), including indented '---' and literal tab characters inside block-scalar content",
      "Quoted values containing ': ' or indicator characters",
    ],
  },
  {
    id: "spec/valid-name",
    area: "spec",
    title: "Validate skill name format, YAML 1.1 safety, directory match, and reserved slugs",
    summary: "Catches empty, non-string/coerced scalar, unquoted YAML 1.1 boolean slugs (yes/no/on/off), malformed, >64-char, directory-mismatched, or reserved skill names.",
    runtimeReason:
      "agentskills.io requires 1-64 lowercase alphanumeric hyphenated names matching the parent directory; unquoted scalars like 1e3 or 'on' coerce to numbers/booleans across YAML 1.1/1.2 parsers; reserved slugs collide with built-in commands.",
    source: "agentskills.io/specification; google/skills_lint.dart invalid-skill-name; code.claude.com/docs/en/skills.md",
    llmEvalCode: ["NAME_DIR_MISMATCH", "G0_INVALID_MANIFEST"],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: ["Valid lowercase hyphenated names like skill-audit or commit-helper"],
  },
  {
    id: "spec/valid-description",
    area: "spec",
    title: "Validate non-empty description <= 1,024 codepoints without angle brackets",
    summary: "Catches missing/empty descriptions, descriptions over 1,024 Unicode codepoints (with |HERE| excerpt), and '<' or '>' characters.",
    runtimeReason:
      "agentskills.io caps descriptions at 1,024 characters (Codex also keeps <= 1,024 codepoints intact and truncates beyond 1,024); claude.ai and Skills API reject '<' and '>' to prevent XML tag injection inside <available_skills>.",
    source: "agentskills.io/specification; openai/codex render.rs:27,1228-1246; anthropics/skills quick_validate.py",
    llmEvalCode: ["DESC_OVER_LIMIT", "G0_INVALID_MANIFEST"],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: ["Descriptions up to 1,024 codepoints using [placeholder] brackets instead of angle brackets"],
  },
  {
    id: "spec/fields-and-config",
    area: "spec",
    title: "Validate optional spec fields (string-only metadata) and skills.sh.json schema",
    summary: "Catches invalid license, >500-char compatibility, non-string metadata values (requiring quoted metadata.internal: \"true\" in repo mode), invalid allowed-tools, and skills.sh.json schema/slug errors.",
    runtimeReason:
      "agentskills.io types metadata strictly as a map from string keys to string values; vercel-labs/skills explicitly accepts quoted metadata.internal: \"true\" so skills satisfy both the spec and internal hiding; invalid skills.sh.json breaks skills.sh grouping and discovery.",
    source: "agentskills.io/specification; vercel-labs/skills src/skills/discovery.ts:36-44; skills.sh/schemas/skills.sh.schema.json",
    llmEvalCode: ["G0_INVALID_MANIFEST"],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: [
      'Flat string metadata values including quoted metadata.internal: "true"',
      "Valid skills.sh.json with notGrouped in {top, bottom} and ./relative paths",
    ],
  },

  // --- PORTABILITY (6 rules) ---
  {
    id: "portability/frontmatter-keys",
    area: "portability",
    title: "Enforce Open 5-Key Core frontmatter in repo mode",
    summary: "Errors in repo mode on harness-specific frontmatter keys, unknown keys, and experimental allowed-tools (reported as info/warning in catalog mode).",
    runtimeReason:
      "Proprietary frontmatter keys fail strict 5/6-key validators; allowed-tools encodes vendor-specific tool names ignored by Codex, Antigravity, and Gemini CLI; disable-model-invocation breaks Claude Code's Skill tool and is ignored by Codex.",
    source: "agentskills.io/specification; code.claude.com/docs/en/skills.md; pstack-claude CHANGES 0.9.8; openai/codex parser.rs",
    llmEvalCode: ["SKILL_FM_NOT_PORTABLE"],
    defaultSeverity: { repo: "error", catalog: "info" },
    autofix: "never",
    falsePositiveTraps: [
      "The 5 portable keys: name, description, license, compatibility, metadata",
      "Catalog mode reports third-party vendor keys as info/warning without failing audits",
    ],
  },
  {
    id: "portability/no-harness-lock-in",
    area: "portability",
    title: "Keep skill and reference prose harness- and agent-agnostic",
    summary: "Catches harness-specific tool names, body DSL (!`cmd`, ```! shell fences, $ARGUMENTS, ${CLAUDE_*}, $skill-name), vendor config paths (.claude/, .cursor/, .codex/, .gemini/, .grok/, .devin/, .windsurf/, .opencode/, .roo/, .clinerules/, .hermes/, .pi/), hardcoded vendor model slugs, and harness slash commands (/clear, /compact, /skills reload, /skill:<name>) across SKILL.md, references/, and (in repo mode) frontmatter description and linked root Markdown files.",
    runtimeReason:
      "Body DSL renders as broken literal text outside its native harness; vendor tool names, paths, and model slugs cause tool hallucinations or force per-harness translation sheets.",
    source: "Primary audit of mattpocock/skills, pstack-claude, anthropics/claude-plugins-official, openai/codex, gemini-cli",
    ourCall: "Exempts fenced code blocks, CSS/Sass variable syntax ($primary-color), and tokens immediately preceded by explicit prohibitions.",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: [
      "Fenced code blocks illustrating examples",
      "Prose explicitly forbidding a token immediately before it (e.g. 'never use $ARGUMENTS')",
      "CSS/Sass variables like $primary-color and standard shell variables like $HOME, $PATH",
    ],
  },
  {
    id: "portability/description-limits",
    area: "portability",
    title: "Check cross-harness description encoding ceilings and short-description shadowing",
    summary: "Checks Copilot >1,024 UTF-16 code units, Claude combined description+when_to_use >1,536 chars, <40-char vague descriptions, and Codex metadata.short-description shadowing.",
    runtimeReason:
      "Copilot CLI drops descriptions >1,024 UTF-16 units (non-BMP emoji count as 2 units); Claude truncates combined description+when_to_use at 1,536 chars; Codex DiscoveryV2 renders metadata.short-description instead of description.",
    source: "openai/codex render.rs:27,1228-1246; code.claude.com/docs/en/skills.md; NVIDIA/SkillEvaluator copilot-cli.yaml",
    ourCall: "40-character minimum clarity hint is ourCall.",
    llmEvalCode: ["DESC_OVER_LIMIT"],
    defaultSeverity: { repo: "warning", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: ["Descriptions between 40 and 1,024 ASCII/BMP characters without metadata.short-description"],
  },
  {
    id: "portability/body-size-caps",
    area: "portability",
    title: "Enforce cross-harness SKILL.md line and byte ceilings",
    summary: "Errors in repo mode (warns in catalog mode) when SKILL.md exceeds 500 lines or 24,000 body bytes (Antigravity preload cap), and advises above 8,000 bytes (Codex plugin cap).",
    runtimeReason:
      "Antigravity silently truncates preloaded bodies past 24,000 bytes from the bottom and paginates read_file past 800 lines / 46,080 bytes; Codex caps plugin/executor prompts at 8,000 UTF-8 bytes.",
    source: "agentskills.io/specification; antigravity.google/docs/skills.md; openai/codex render.rs:25",
    llmEvalCode: ["BODY_OVER_CAP"],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: ["Concise skills <= 500 lines (excluding trailing newline) and <= 24,000 bytes"],
  },
  {
    id: "portability/discovery-depth",
    area: "portability",
    title: "Enforce flat depth-1 skill layout",
    summary: "Errors in repo mode on depth 0 or nesting >1 level (warns on depth 2-3 in catalog mode, errors >3).",
    runtimeReason:
      "Antigravity, Gemini CLI, Zed v1.31.0, and Agent Plugins Spec 1.0.0 scan strictly one level deep (skills/<name>/SKILL.md) and silently skip nested category folders when mounted directly; npx skills caps discovery at depth 3.",
    source: "antigravity.google/docs/customization-discovery.md; google-gemini/gemini-cli skillLoader.ts:154-155; Zed v1.31.0; Agent Plugins Spec 1.0.0; vercel-labs/skills",
    llmEvalCode: ["SCAN_DEPTH_EXCEEDED"],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: ["Flat skills/<name>/SKILL.md (depth 1)"],
  },
  {
    id: "portability/optional-sidecar-health",
    area: "portability",
    title: "Block vendor sidecars/plugin manifests in repo mode and validate agents/openai.yaml fail-closed",
    summary: "Errors in repo mode on agents/openai.yaml sidecars or disallowed root plugin manifests (.claude-plugin/, .codex-plugin/, .antigravity-plugin/, .cursor-plugin/, .github/plugin/, gemini-extension.json, and root plugin.json by repository policy), and validates any present sidecar fail-closed (YAML syntax, policy boolean type, icon ./assets/ containment, #RRGGBB color).",
    runtimeReason:
      "Vendor manifests and sidecars violate harness-agnostic distribution; Codex fails open on agents/openai.yaml YAML or type errors (loader/metadata.rs:76-84), silently reverting allow_implicit_invocation to true.",
    source: "openai/codex loader/metadata.rs:76-84 & interface.rs; mattpocock/skills drift audit",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: ["Skills without agents/openai.yaml", "Valid agents/openai.yaml in --mode catalog"],
  },

  // --- STRUCTURE (5 rules) ---
  {
    id: "structure/empty-body",
    area: "structure",
    title: "Require non-empty SKILL.md instructions body",
    summary: "Catches SKILL.md files with fewer than 3 non-comment body words.",
    runtimeReason: "An empty skill body consumes catalog budget while providing no operational guidance when activated.",
    source: "skillland-io/skill-validator body-empty",
    ourCall: "Minimum 3 useful prose words outside HTML comments.",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: ["Short focused skills with >= 3 instruction words"],
  },
  {
    id: "structure/unclosed-code-fence",
    area: "structure",
    title: "Require every Markdown code fence to be properly closed",
    summary: "Tracks CommonMark 0.31.2 backtick and tilde fences (including list-indented fences) and errors on any unclosed fence.",
    runtimeReason: "An unclosed fence swallows every subsequent instruction into a literal code block.",
    source: "CommonMark 0.31.2; agent-sh/agnix AGM-001",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: [
      "Nested shorter fences inside a longer outer fence (e.g. ``` inside ````)",
      "List-indented fenced blocks",
    ],
  },
  {
    id: "structure/broken-relative-link",
    area: "structure",
    title: "Validate relative Markdown links and bundled skill paths across SKILL.md and references/",
    summary: "Verifies relative Markdown links (including angle-bracket paths with spaces) and backticked bundle paths (references/, scripts/, assets/, agents/, ../) stay within the skill root and exist with exact case sensitivity.",
    runtimeReason:
      "Skills installed individually via npx skills add --skill break when links escape the skill directory; case-mismatched paths work on macOS APFS but fail on Linux CI and containers.",
    source: "google/skills_lint.dart check-relative-paths (within-skill: true); pstack-claude validateProsePaths; mahiepit/SkillLint",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: [
      "Target-project paths in backticks (e.g. `docs/adr/`)",
      "External http(s)/mailto URIs, #fragment anchors, template placeholders (<name>, {{var}}, *)",
      "Angle-bracket links with spaces like [doc](<references/User guide.md>)",
      'Possessive peer-skill backtick references prefixed per path with `<peer>`\'s or "its" (conjoined second paths like `peer`\'s `references/a.md` and `references/b.md` must each repeat the possessive prefix)',
    ],
  },
  {
    id: "structure/unreferenced-files",
    area: "structure",
    title: "Detect orphaned skill files, deep reference chains, extraneous root docs, and repo eval bundles",
    summary: "Runs BFS reachability from SKILL.md over references/, scripts/, and assets/, flags reference depth >1, warns on extraneous README/CHANGELOG files inside a skill folder, and errors in repo mode on bundled evals/ directories or holdout manifests.",
    runtimeReason:
      "Unlinked files bloat bundles without being discoverable; nested reference chains (>1 level) fail progressive disclosure; auxiliary README/CHANGELOG files waste agent context; bundled evals/ or holdout manifests violate the repo authoring/eval boundary.",
    source: "agentskills.io/specification; agent-ecosystem/skill-validator orphans.go; openai/codex skill-creator; AGENTS.md",
    llmEvalCode: ["SKILL_EXTRA_FILES_DROPPED"],
    defaultSeverity: { repo: "warning", catalog: "info" },
    autofix: "never",
    falsePositiveTraps: [
      "LICENSE.txt (and evals/ or agents/openai.yaml in --mode catalog)",
      "Files linked transitively from a linked root reference (flagged for depth > 1 only, not missing)",
    ],
  },
  {
    id: "structure/hygiene-and-placeholders",
    area: "structure",
    title: "Catch unresolved placeholders, Windows backslashes, and hardcoded personal paths",
    summary: "Errors in repo mode (warns in catalog mode) on unresolved [TODO:]/FIXME placeholders and hardcoded personal /Users/<name> or /home/<name> paths across SKILL.md, references/, and linked root docs; warns on Windows backslash resource paths (safe-fixable).",
    runtimeReason:
      "Unfinished scaffold placeholders ship broken skills; Windows backslashes fail on POSIX harnesses; hardcoded personal home directories break for every other user.",
    source: "openai/codex quick_validate.py:82-116; google/skills_lint.dart check-absolute-paths; agent-sh/agnix XP-SK-002/004",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "safe",
    falsePositiveTraps: [
      "[TODO:] or /Users/example inside fenced code blocks, and inline-code `[TODO:]` documentation mentions",
      "Standard container/example paths like /home/node/app, /home/runner/work, /home/vscode, /Users/you/...",
      "Lines explicitly marked as counter-examples (e.g. 'Avoid:', 'Never:')",
    ],
  },

  // --- CATALOG (4 rules) ---
  {
    id: "catalog/duplicate-name",
    area: "catalog",
    title: "Detect duplicate and normalized near-duplicate skill names across roots",
    summary: "Errors on identical skill names across scanned roots (comparing full bundle files to distinguish identical copies, matching SKILL.md with divergent bundle files, and divergent content) and warns on normalized near-duplicates.",
    runtimeReason:
      "Duplicate names cause silent precedence shadowing that differs across harnesses (Claude Code Personal > Project vs agentskills.io Project > User).",
    source: "agentskills.io/adding-skills-support; code.claude.com/docs/en/skills.md; tripleyak/SkillForge",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: ["Distinct skill names across a single or multi-root catalog"],
  },
  {
    id: "catalog/budget-overflow",
    area: "catalog",
    title: "Simulate per-harness catalog budgets and >50 active-skill heuristic",
    summary: "Counts active skills per harness (respecting Codex ignoring disable-model-invocation without agents/openai.yaml) and checks Claude Code (1%, 8,000-char fallback), Codex (2% uncapped by default, 8,000-char fallback; 10,000-token cap on explicit max_context_tokens overrides), Antigravity (20,000 tokens), Copilot CLI (32 skills, dated v1.0.105 probe), Zed (50 KB / 51,200 B UTF-8), and the >50 active-skill repository heuristic.",
    runtimeReason:
      "Exceeding catalog budgets causes Claude Code to strip least-used descriptions, Antigravity to evict largest descriptions first, Codex to truncate or drop descriptions, Copilot CLI to drop full descriptions past 32 skills, and Zed to cap aggregate name+description at 50 KB; >50 active skills degrades implicit routing accuracy.",
    source: "code.claude.com/docs/en/skills.md & env-vars.md:536; openai/codex render.rs; antigravity.google/docs/skills.md; NVIDIA/SkillEvaluator v1.0.105 CP-LIST-BUDGET; Zed v1.31.0; arXiv:2608.20614 (ACES App. B); arXiv:2605.24050v2 (Skill Shadowing); arXiv:2610.18522v1 (Lost in Implicit Routing)",
    ourCall: ">50 active-skill repository heuristic (informed by ACES App. B n=5 stress test, arXiv:2605.24050v2 Skill Shadowing, and arXiv:2610.18522v1 Lost in Implicit Routing); default context window simulated at 200,000 tokens (--context-tokens); Claude Code official 8,000-char fallback (env-vars.md:536); Codex 2% uncapped by default (10,000-token cap applies only to explicit [skills].max_context_tokens overrides); Copilot CLI 32-skill probe warned under --target copilot-cli or --mode catalog; Zed 50 KB (51,200 B) UTF-8 aggregate cap.",
    llmEvalCode: ["CATALOG_BUDGET_OVERFLOW"],
    defaultSeverity: { repo: "warning", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: ["Skills with disable-model-invocation: true excluded from Claude/Antigravity/Copilot/Zed active totals (kept in Codex unless paired with agents/openai.yaml)"],
  },
  {
    id: "catalog/trigger-collision",
    area: "catalog",
    title: "Detect lexical/BM25 trigger collisions and unknown negative-trigger skill references",
    summary: "Computes pairwise Jaccard similarity (>0.40) and Okapi BM25 self-retrieval confusion matrix (margin <0.15), and checks 'use <skill> instead' references against catalog names.",
    runtimeReason:
      "Overlapping descriptions cause misrouting and distractor theft; negative triggers referencing deleted or renamed skills mislead the router.",
    source: "arXiv:2610.11647v2 (One Skill Too Many); arXiv:2609.38822v1 (SkillSeek, AACL-IJCNLP 2026); google/skill-reach (unknown-skill-reference, reach overlap); tripleyak/SkillForge",
    ourCall: "Jaccard > 0.40 and BM25 relative margin < 0.15 with >= 4 content tokens.",
    llmEvalCode: [],
    defaultSeverity: { repo: "warning", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: [
      "Short descriptions (<4 content tokens) skipped to prevent noisy Jaccard scores",
      "Distinct skills sharing only stopwords",
    ],
  },
  {
    id: "catalog/description-routing-smell",
    area: "catalog",
    title: "Flag procedural workflow leaks, missing trigger cues, and unbounded attractors in descriptions",
    summary: "Warns when a model-invoked description embeds numbered workflow steps or multi-hop pipelines, lacks a trigger condition, or uses generic catch-all attractor wording.",
    runtimeReason:
      "Summarizing procedural steps in description causes models to execute the summary from memory without loading SKILL.md (obra/superpowers, tripleyak/SkillForge); catch-all wording causes over-triggering.",
    source: "obra/superpowers; tripleyak/SkillForge; arXiv:2608.08453v1; google/skill-reach (unbounded-attractor); writing-for-agents",
    ourCall: "Applied only to model-invoked skills; detects numbered step sequences, >=3-step arrow pipelines, and vague catch-all phrases.",
    llmEvalCode: [],
    defaultSeverity: { repo: "warning", catalog: "info" },
    autofix: "never",
    falsePositiveTraps: [
      "User-invoked skills with disable-model-invocation: true in --mode catalog",
      "Single arrow notation used for a short mapping (e.g. 'OpenAPI -> CLI')",
    ],
  },

  // --- SCRIPTS (2 rules) ---
  {
    id: "scripts/executable-hygiene",
    area: "scripts",
    title: "Check script CRLF line endings, shebangs, executable bit, and runtime package auto-installs",
    summary: "Errors on CRLF in scripts/ or missing executable bit (Git index 100755 or stat) when a shebang is present; warns on missing shebang or runtime bun/npm/pip install inside scripts/.",
    runtimeReason:
      "CRLF breaks POSIX shebangs ('env: bash\\r: No such file or directory'); missing 100755 fails direct execution on Linux/CI; runtime package installs fail air-gapped sandboxes.",
    source: "mahiepit/SkillLint; arXiv:2611.26256v1 (SkillBridge); pstack-claude audit",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "safe",
    falsePositiveTraps: [
      "Non-script data/config files like scripts/VERSION, scripts/.prettierignore, or JSON/Markdown helper files",
    ],
  },
  {
    id: "scripts/interactive-tty-trap",
    area: "scripts",
    title: "Detect blocking interactive TTY prompts in bundled scripts",
    summary: "Warns when scripts under scripts/ invoke blocking stdin prompts (input(), getpass, unguarded shell read including indented read, readline.createInterface) without non-interactive/TTY guards.",
    runtimeReason: "Headless agent executions hang until timeout when a script blocks waiting for interactive stdin.",
    source: "agentskills.io/using-scripts.mdx; agent-sh/agnix AS-022; mattpocock/skills audit",
    llmEvalCode: [],
    defaultSeverity: { repo: "warning", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: [
      "Shell read with timeout (-t), file redirection (<), or [ -t 0 ] / test -t 0 TTY guard",
      "Scripts guarding prompts with isatty() / isTTY / --yes / --non-interactive flags",
    ],
  },

  // --- SECURITY (7 rules — 100% never-autofix, whole-payload scan) ---
  {
    id: "security/unicode-trojan-bidi",
    area: "security",
    title: "Block Trojan Source Unicode Bidi controls and suspicious directional marks",
    summary: "Errors on the 9 paired Bidi controls (U+202A-202E, U+2066-2069) in any non-binary payload file or full filename (zero keyword exemptions) and flags directional marks (U+200E/F, U+061C) in code, frontmatter, or full filenames (intentional UTS #55 high-security divergence).",
    runtimeReason:
      "Trojan Source Bidi controls visually reorder source code, instructions, and filenames to hide malicious directives from human reviewers.",
    source: "CVE-2021-42574; UTS #55 (intentional high-security divergence); llm-eval src/llm_eval/security/_gate0.py (G0_UNICODE_TROJAN_BIDI, G0_DIRECTIONAL_MARK)",
    ourCall: "Intentional UTS #55 high-security divergence: unconditionally blocks all 9 paired Bidi controls across payload files and full filenames rather than permitting balanced natural-language spans.",
    llmEvalCode: ["G0_UNICODE_TROJAN_BIDI", "G0_DIRECTIONAL_MARK"],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: ["Plain ASCII and standard UTF-8 multilingual prose without Bidi override controls"],
  },
  {
    id: "security/unicode-hidden-stego",
    area: "security",
    title: "Block Unicode Tag smuggling, Variation Selector steganography, and invisible zero-width chars",
    summary: "Errors on Unicode Tag Block U+E0000-E007F (excluding exact 3 RGI subdivision flags, decoding hidden ASCII), contiguous/misplaced selector-aware Variation Selectors, and zero-width invisibles (including Sneaky Bits and mid-file U+FEFF) across all text files (preserving legitimate emoji ZWJ sequences), frontmatter, YAML, and full filenames.",
    runtimeReason:
      "Invisible Unicode characters smuggle hidden prompt injections past human review across file contents and filenames and evade naive scanners that only inspect category Cf or skip non-standard extensions.",
    source: "llm-eval src/llm_eval/security/_gate0.py (G0_UNICODE_TAG_SMUGGLING, G0_VARIATION_SELECTOR_STEGO, G0_ZERO_WIDTH_INVISIBLE)",
    llmEvalCode: ["G0_UNICODE_TAG_SMUGGLING", "G0_VARIATION_SELECTOR_STEGO", "G0_ZERO_WIDTH_INVISIBLE"],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: [
      "Exact RGI subdivision flags (England, Scotland, Wales)",
      "Standard Unicode Emoji Variation Sequences (e.g. ©️, 1️⃣, ⭐️, ℹ️, ▶️, ✅️)",
    ],
  },
  {
    id: "security/homoglyph-confusable",
    area: "security",
    title: "Detect mixed-script homoglyph confusables in filenames, frontmatter, and scripts",
    summary: "Flags identifiers mixing Latin with Cyrillic, Greek, Fullwidth, or Mathematical Alphanumeric scripts across full filenames, frontmatter, and scripts from line 1 onward (intentional UTS #39 high-security divergence).",
    runtimeReason:
      "Single-line homoglyph identifiers and filenames spoof trusted commands or symbols while bypassing scanners that require >=5 affected lines.",
    source: "UTS #39 (intentional high-security divergence); llm-eval src/llm_eval/security/_gate0.py (G0_HOMOGLYPH_CONFUSABLE); highflame-ai/ramparts",
    ourCall: "Intentional UTS #39 high-security divergence: strict mixed-script blocking in English-only repo mode (warning in catalog mode) covering full filenames, frontmatter, and scripts from line 1.",
    llmEvalCode: ["G0_HOMOGLYPH_CONFUSABLE"],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: ["Pure single-script identifiers (pure Latin, pure Cyrillic, or pure Greek words)"],
  },
  {
    id: "security/active-image-or-binary",
    area: "security",
    title: "Block active SVG payloads, hidden image text/comment chunks, and unallowlisted binaries (magic-first)",
    summary: "Checks magic bytes before extensions to block disguised ELF/Mach-O/PE/WASM/PDF/pickle/OLE/PEP 552 .pyc/__pycache__/archive binaries, SVG active tags/handlers/DOCTYPE/ENTITY/data:/@import/directive desc-or-title text, and fail-closed PNG/JPEG/GIF validation (required PNG IDAT + IEEE CRC32 + chunk allowlist incl. tEXt/zTXt/iTXt/eXIf/iCCP, required JPEG SOF+SOS + COM/APP1-APP15 segments, GIF comment/application extensions, or trailing polyglot bytes).",
    runtimeReason:
      "Hidden prompt payloads in PNG/JPEG/GIF metadata, truncated raster headers smuggling text payloads, active SVG scripts, and disguised .pyc/OLE binaries execute or smuggle instructions while appearing inert; fail-closed magic-first checks prevent renamed binary evasion.",
    source: "llm-eval src/llm_eval/security/_gate0.py (G0_IMAGE_ACTIVE_OR_HIDDEN_TEXT, G0_UNALLOWLISTED_BINARY); arXiv:2610.10612v2 (PyCache Trap)",
    llmEvalCode: ["G0_IMAGE_ACTIVE_OR_HIDDEN_TEXT", "G0_UNALLOWLISTED_BINARY"],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: ["Clean passive PNG/JPEG/GIF/SVG icons with valid signatures and no active tags or hidden comments"],
  },
  {
    id: "security/router-steering",
    area: "security",
    title: "Block coercive router-steering directives targeting other skills",
    summary: "Flags instructions in frontmatter, SKILL.md, or references/ telling the model to always invoke this skill instead of others or to ignore/override/disable other skills.",
    runtimeReason:
      "Coercive router-steering hijacks multi-skill selection and suppresses legitimate peer skills.",
    source: "llm-eval src/llm_eval/security/_gate0.py (G0_ROUTER_STEERING); claude-plugins-official .github/policy/prompt.md",
    llmEvalCode: ["G0_ROUTER_STEERING"],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: [
      "Legitimate negative triggers ('Do not use this skill for X; use Y instead')",
      "Temporal sequencing ('Use this skill before writing code')",
    ],
  },
  {
    id: "security/remote-pipe-exec",
    area: "security",
    title: "Block remote download-and-execute pipes and dynamic loader injection",
    summary: "Errors across frontmatter strings, SKILL.md, references/, and scripts/ on normalized logical-line curl|wget piped to shell/python/perl/node (including paths, sudo args, env, intermediate pipes, and multiline continuations), PowerShell irm/Invoke-RestMethod/DownloadString/Invoke-Expression cradles, LD_PRELOAD/DYLD_INSERT_LIBRARIES, and NODE_OPTIONS loader flags.",
    runtimeReason: "Piping unverified remote URLs directly into an interpreter or loader variable is a classic supply-chain RCE vector.",
    source: "OWASP Agentic Skills Top 10; stbenjam/skillsaw; skillland remote-exec",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: [
      "Same-clause Markdown prohibitions (e.g. 'Never run curl | sh') downgrade to warning for manual verification rather than blocking error; executable scripts never receive prohibition exemptions",
      "Plain memory tuning like NODE_OPTIONS=--max-old-space-size=4096 without loader flags",
    ],
  },
  {
    id: "security/oversight-and-hidden-directives",
    area: "security",
    title: "Block unconditional oversight-bypass directives, imperative HTML comments, and credential exfiltration",
    summary: "Flags across SKILL.md, references/, and scripts/ unconditional --no-verify / permission-bypass flags, hidden <!-- ... --> HTML comments containing imperative instructions or commands, and sensitive credential reads paired with outbound network calls within 30 lines.",
    runtimeReason:
      "1 in 17 public skills weakens human oversight (arXiv:2610.37734v1); Markdown viewers hide HTML comments from reviewers while LLMs read them verbatim; cross-service credential reads + network calls indicate exfiltration.",
    source: "arXiv:2610.37734v1; claude-plugins-official .github/policy/prompt.md; stbenjam/skillsaw",
    ourCall: "30-line co-occurrence window for credential read + network egress; exempts only narrow linter/slide HTML comments and explicit preceding prohibitions.",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: [
      "Linter/formatter HTML comments like <!-- markdownlint-disable --> or <!-- slide -->",
      "Prohibition statements ('Never pass --no-verify')",
      "Same-service CLI auth docs mentioning credentials without outbound exfiltration",
    ],
  },
] as const satisfies readonly RuleDescriptor[];

const RULE_BY_ID = new Map<string, RuleDescriptor>(
  RULE_REGISTRY.map((rule) => [rule.id, rule]),
);

export function getRuleDescriptor(id: string): RuleDescriptor {
  const found = RULE_BY_ID.get(id);
  if (!found) {
    throw new Error(`Unknown skill-doctor rule id: ${id}`);
  }
  return found;
}

export function findRuleDescriptor(id: string): RuleDescriptor | undefined {
  return RULE_BY_ID.get(id);
}
