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
    title: "Enforce SKILL.md encoding, casing, and regular-file integrity",
    summary: "Catches invalid UTF-8, NUL bytes, non-exact SKILL.md filename casing, and symlinked SKILL.md files.",
    runtimeReason:
      "Codex silently skips symlinked SKILL.md files (local_file_system.rs); Claude Code and skills CLI require exact uppercase SKILL.md on case-sensitive filesystems.",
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
    summary: "Catches missing delimiters, syntax errors, duplicate keys, tab indentation, YAML anchors/aliases, merge keys, non-string keys, YAML bombs, and CRLF line endings.",
    runtimeReason:
      "Strict YAML parsers (skills CLI, Codex serde_yaml, Copilot CLI, llm-eval _yaml.py) silently drop skills with duplicate keys, tabs, or unquoted colons; anchors/aliases enable expansion bombs.",
    source: "agentskills.io/specification; google/skills_lint.dart YamlLimits; llm-eval security/_yaml.py",
    llmEvalCode: ["BOM_OR_STRICT_YAML", "G0_INVALID_MANIFEST"],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "safe",
    falsePositiveTraps: [
      "Valid folded/literal multiline YAML scalars (>- / |)",
      "Quoted values containing ': ' or indicator characters",
    ],
  },
  {
    id: "spec/valid-name",
    area: "spec",
    title: "Validate skill name format, directory match, and reserved slugs",
    summary: "Catches empty, non-string/coerced scalar, malformed, >64-char, directory-mismatched, or reserved skill names.",
    runtimeReason:
      "agentskills.io requires 1-64 lowercase alphanumeric hyphenated names matching the parent directory; unquoted scalars like 1e3 coerce to numbers; reserved slugs collide with built-in commands (including Claude Code's built-in /skill-doctor).",
    source: "agentskills.io/specification; google/skills_lint.dart invalid-skill-name; code.claude.com/docs/en/skills.md",
    llmEvalCode: ["NAME_DIR_MISMATCH"],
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
      "agentskills.io caps descriptions at 1,024 characters; claude.ai and Skills API reject '<' and '>' to prevent XML tag injection inside <available_skills>.",
    source: "agentskills.io/specification; anthropics/skills quick_validate.py; google/skills_lint.dart",
    llmEvalCode: ["DESC_OVER_LIMIT"],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: ["Descriptions using [placeholder] brackets instead of angle brackets"],
  },
  {
    id: "spec/fields-and-config",
    area: "spec",
    title: "Validate optional spec fields and skills.sh.json",
    summary: "Catches invalid license, >500-char compatibility, non-flat metadata objects, quoted metadata.internal strings, invalid allowed-tools, and broken skills.sh.json references.",
    runtimeReason:
      "agentskills.io defines metadata as a flat key-value map (nested objects fail strict validators); npx skills skips internal skills only when metadata.internal is boolean true; unknown slugs break skills.sh grouping pages.",
    source: "agentskills.io/specification; google/skills_lint.dart prevent-skills-sh-publishing; Jbmanllr/skills validate-skills.mjs",
    llmEvalCode: ["G0_INVALID_MANIFEST"],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: ["Flat string metadata values paired with boolean metadata.internal: true"],
  },

  // --- PORTABILITY (6 rules) ---
  {
    id: "portability/frontmatter-keys",
    area: "portability",
    title: "Enforce Open 5-Key Core frontmatter in repo mode",
    summary: "Flags harness-specific frontmatter keys (14 Claude Code extensions, Cursor UI keys, invalid top-level version/tools) and warns on experimental allowed-tools.",
    runtimeReason:
      "Proprietary frontmatter keys cause hard errors on claude.ai, Skills API, and skills-ref; disable-model-invocation breaks Claude Code's Skill tool and is silently ignored by Codex and Gemini CLI.",
    source: "agentskills.io/specification; code.claude.com/docs/en/skills.md; pstack-claude CHANGES 0.9.8; openai/codex parser.rs",
    llmEvalCode: ["SKILL_FM_NOT_PORTABLE"],
    defaultSeverity: { repo: "error", catalog: "info" },
    autofix: "never",
    falsePositiveTraps: [
      "The 5 portable keys: name, description, license, compatibility, metadata",
      "Catalog mode reports third-party vendor keys as info/warning without failing CI",
    ],
  },
  {
    id: "portability/no-harness-lock-in",
    area: "portability",
    title: "Keep skill prose harness- and agent-agnostic",
    summary: "Catches harness-specific tool names, body DSL (!`cmd`, $ARGUMENTS, ${CLAUDE_*}, $skill-name), vendor config paths, hardcoded vendor model slugs, and harness-specific slash commands outside fenced examples.",
    runtimeReason:
      "Body DSL renders as broken literal text outside its native harness; vendor tool names and model slugs cause tool hallucinations or force expensive per-harness translation sheets.",
    source: "Swarm primary audit of mattpocock/skills, pstack-claude, anthropics/claude-plugins-official, openai/codex, gemini-cli",
    ourCall: "Exempts fenced code blocks and lines explicitly documenting cross-harness prohibitions/comparisons.",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: [
      "Fenced code blocks illustrating examples",
      "Prose explicitly stating prohibitions or cross-harness rules (e.g. 'never use $ARGUMENTS')",
      "Shell variables like $HOME, $PATH, $USER, $TMPDIR",
    ],
  },
  {
    id: "portability/description-limits",
    area: "portability",
    title: "Check cross-harness description truncation and short-description shadowing",
    summary: "Warns on descriptions >1,021 codepoints (Codex truncation), >1,024 UTF-16 units (Copilot drop), combined description+when_to_use >1,536 chars (Claude Code), <40 chars (vague), or metadata.short-description shadowing.",
    runtimeReason:
      "Codex truncates descriptions at 1,021+'...'; Copilot CLI drops descriptions >1,024 UTF-16 units; Codex ExtensionCompatible/DiscoveryV2 renders metadata.short-description instead of description.",
    source: "openai/codex render.rs:27,85-98; code.claude.com/docs/en/skills.md; NVIDIA/SkillEvaluator copilot-cli.yaml",
    ourCall: "40-character minimum clarity hint is ourCall.",
    llmEvalCode: ["DESC_OVER_LIMIT"],
    defaultSeverity: { repo: "warning", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: ["Descriptions between 40 and 1,021 ASCII characters without metadata.short-description"],
  },
  {
    id: "portability/body-size-caps",
    area: "portability",
    title: "Check cross-harness SKILL.md line and byte ceilings",
    summary: "Warns when SKILL.md exceeds 500 lines (spec), 24,000 body bytes (Antigravity preload truncation), or 800 lines / 46,080 bytes (Antigravity single-read ceiling), and advises above 8,000 bytes (Codex plugin cap).",
    runtimeReason:
      "Antigravity silently truncates preloaded bodies past 24,000 bytes from the bottom and paginates read_file past 800 lines / 46,080 bytes; Codex caps plugin/executor prompts at 8,000 UTF-8 bytes.",
    source: "agentskills.io/specification; antigravity.google/docs/skills.md; openai/codex render.rs:25",
    llmEvalCode: ["BODY_OVER_CAP"],
    defaultSeverity: { repo: "warning", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: ["Concise skills <= 500 lines and <= 24,000 bytes"],
  },
  {
    id: "portability/discovery-depth",
    area: "portability",
    title: "Enforce flat depth-1 skill layout",
    summary: "Errors on skills placed at root (depth 0) or nested >3 levels, and warns on nesting >1 level.",
    runtimeReason:
      "Antigravity and Gemini CLI scan strictly one level deep (skills/<name>/SKILL.md) and silently skip nested category folders when mounted directly; npx skills caps discovery at depth 3.",
    source: "antigravity.google/docs/customization-discovery.md; google-gemini/gemini-cli skillLoader.ts:160; vercel-labs/skills",
    llmEvalCode: ["SCAN_DEPTH_EXCEEDED"],
    defaultSeverity: { repo: "warning", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: ["Flat skills/<name>/SKILL.md (depth 1)"],
  },
  {
    id: "portability/optional-sidecar-health",
    area: "portability",
    title: "Validate optional agents/openai.yaml fail-closed",
    summary: "Flags agents/openai.yaml sidecars in repo mode and validates any present sidecar fail-closed (YAML syntax, icon ./assets/ containment, #RRGGBB color, short_description length, and invocation parity).",
    runtimeReason:
      "Codex fails open on agents/openai.yaml YAML errors (loader/metadata.rs:76-84), silently reverting allow_implicit_invocation: false back to true.",
    source: "openai/codex loader/metadata.rs:76-84 & interface.rs; mattpocock/skills drift audit",
    llmEvalCode: [],
    defaultSeverity: { repo: "warning", catalog: "warning" },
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
    title: "Validate relative Markdown links and backticked prose paths within the skill",
    summary: "Verifies relative Markdown links and backticked skill paths stay within the skill root (no ../ escape) and exist with exact case sensitivity, offering Levenshtein suggestions.",
    runtimeReason:
      "Skills installed individually via npx skills add --skill break when links escape the skill directory; case-mismatched paths work on macOS APFS but fail on Linux CI and containers.",
    source: "google/skills_lint.dart check-relative-paths (within-skill: true); pstack-claude validateProsePaths; mahiepit/SkillLint",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: [
      "External http(s)/mailto URIs and #fragment anchors",
      "Template placeholders like <name>, {{var}}, or globs (*)",
      "Paths inside fenced code blocks",
    ],
  },
  {
    id: "structure/unreferenced-files",
    area: "structure",
    title: "Detect orphaned skill files, deep reference chains, and extraneous root docs",
    summary: "Runs BFS reachability from SKILL.md over references/, scripts/, and assets/, flags reference depth >1, and warns on extraneous README/CHANGELOG files inside a skill folder.",
    runtimeReason:
      "Unlinked files bloat bundles without being discoverable; nested reference chains (>1 level) fail progressive disclosure; auxiliary README/CHANGELOG files waste agent context.",
    source: "agentskills.io/specification; agent-ecosystem/skill-validator orphans.go; openai/codex skill-creator",
    llmEvalCode: ["SKILL_EXTRA_FILES_DROPPED"],
    defaultSeverity: { repo: "warning", catalog: "info" },
    autofix: "never",
    falsePositiveTraps: [
      "Files under evals/ or agents/openai.yaml or LICENSE.txt",
      "Files linked transitively from a linked root reference (flagged for depth > 1 only, not missing)",
    ],
  },
  {
    id: "structure/hygiene-and-placeholders",
    area: "structure",
    title: "Catch unresolved placeholders, Windows backslashes, and hardcoded personal paths",
    summary: "Catches fence-aware [TODO:]/FIXME placeholders, Windows backslash resource paths (safe-fixable), and hardcoded /Users/<name> or /home/<name> paths.",
    runtimeReason:
      "Unfinished scaffold placeholders ship broken skills; Windows backslashes fail on POSIX harnesses; hardcoded personal home directories break for every other user.",
    source: "openai/codex quick_validate.py:82-116; google/skills_lint.dart check-absolute-paths; agent-sh/agnix XP-SK-002/004",
    llmEvalCode: [],
    defaultSeverity: { repo: "warning", catalog: "warning" },
    autofix: "safe",
    falsePositiveTraps: [
      "[TODO:] or /Users/example inside fenced code blocks",
      "Lines explicitly marked as counter-examples (e.g. 'Avoid:', 'Never:')",
    ],
  },

  // --- CATALOG (4 rules) ---
  {
    id: "catalog/duplicate-name",
    area: "catalog",
    title: "Detect duplicate and normalized near-duplicate skill names across roots",
    summary: "Errors on identical skill names across scanned roots (reporting shadowing) and warns on normalized near-duplicates (e.g. code-review vs codereview).",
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
    title: "Simulate cross-harness catalog budgets and ACES model-invoked count",
    summary: "Counts active model-invoked skills and checks Claude Code (1%), Codex (2% / 8,000 chars), Antigravity (20,000 tokens), and the ACES 50-skill routing inflection point.",
    runtimeReason:
      "Exceeding catalog budgets causes Claude Code to strip least-used descriptions, Antigravity to evict largest descriptions first, and Codex to strip all descriptions; ACES observed pass rate dropping from 0.725 to 0.55 at 50 visible skills.",
    source: "code.claude.com/docs/en/skills.md; openai/codex render.rs; antigravity.google/docs/skills.md; arXiv:2608.20614 (ACES)",
    ourCall: "Default context window simulated at 200,000 tokens (configurable via --context-tokens).",
    llmEvalCode: ["CATALOG_BUDGET_OVERFLOW"],
    defaultSeverity: { repo: "warning", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: ["Skills with disable-model-invocation: true excluded from Claude model-invoked count in catalog mode"],
  },
  {
    id: "catalog/trigger-collision",
    area: "catalog",
    title: "Detect lexical/BM25 trigger collisions and unknown negative-trigger skill references",
    summary: "Computes pairwise Jaccard similarity (>0.40) and Okapi BM25 self-retrieval confusion matrix (margin <0.15), and checks 'use <skill> instead' references against catalog names.",
    runtimeReason:
      "Overlapping descriptions cause misrouting and distractor theft; negative triggers referencing deleted or renamed skills mislead the router.",
    source: "arXiv:2610.08098v2; google/skill-reach (unknown-skill-reference, reach overlap); tripleyak/SkillForge",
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
      "Summarizing procedural steps in description causes models to execute the summary from memory without loading SKILL.md (SkillBloat / SkillForge v5->v6); catch-all wording causes over-triggering.",
    source: "arXiv:2608.21929v2 (SkillBloat); google/skill-reach (unbounded-attractor); writing-for-agents",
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
    falsePositiveTraps: ["Non-script data/test fixtures outside scripts/", "README/JSON helper data files under scripts/"],
  },
  {
    id: "scripts/interactive-tty-trap",
    area: "scripts",
    title: "Detect blocking interactive TTY prompts in bundled scripts",
    summary: "Warns when scripts under scripts/ invoke blocking stdin prompts (input(), getpass, unguarded shell read, readline.createInterface) without non-interactive/TTY guards.",
    runtimeReason: "Headless agent executions hang until timeout when a script blocks waiting for interactive stdin.",
    source: "agentskills.io/using-scripts.mdx; agent-sh/agnix AS-022; mattpocock/skills audit",
    llmEvalCode: [],
    defaultSeverity: { repo: "warning", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: [
      "Shell read with timeout (-t) or file redirection (<)",
      "Scripts guarding prompts with isatty() or --yes / --non-interactive flags",
    ],
  },

  // --- SECURITY (7 rules — 100% never-autofix, whole-payload scan) ---
  {
    id: "security/unicode-trojan-bidi",
    area: "security",
    title: "Block Trojan Source Unicode Bidi controls and suspicious directional marks",
    summary: "Errors on the 9 paired Bidi controls (U+202A-202E, U+2066-2069) in any text file or filename (zero keyword exemptions) and flags directional marks (U+200E/F, U+061C) in code, frontmatter, or filenames.",
    runtimeReason:
      "Trojan Source Bidi controls visually reorder source code and instructions to hide malicious directives from human reviewers.",
    source: "CVE-2021-42574; llm-eval src/llm_eval/security/_gate0.py (G0_UNICODE_TROJAN_BIDI, G0_DIRECTIONAL_MARK)",
    llmEvalCode: ["G0_UNICODE_TROJAN_BIDI", "G0_DIRECTIONAL_MARK"],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: ["Plain ASCII and standard UTF-8 multilingual prose without Bidi override controls"],
  },
  {
    id: "security/unicode-hidden-stego",
    area: "security",
    title: "Block Unicode Tag smuggling, Variation Selector steganography, and invisible zero-width chars",
    summary: "Errors on Unicode Tag Block U+E0000-E007F (excluding exact 3 RGI subdivision flags, decoding hidden ASCII), contiguous/misplaced Variation Selectors, and zero-width invisibles in code/frontmatter/YAML.",
    runtimeReason:
      "Invisible Unicode characters smuggle hidden prompt injections past human review and evade naive scanners that only inspect category Cf or skip code files.",
    source: "llm-eval src/llm_eval/security/_gate0.py (G0_UNICODE_TAG_SMUGGLING, G0_VARIATION_SELECTOR_STEGO, G0_ZERO_WIDTH_INVISIBLE)",
    llmEvalCode: ["G0_UNICODE_TAG_SMUGGLING", "G0_VARIATION_SELECTOR_STEGO", "G0_ZERO_WIDTH_INVISIBLE"],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: [
      "Exact RGI subdivision flags (England, Scotland, Wales)",
      "Single emoji variation selector U+FE0F immediately following a valid emoji base",
    ],
  },
  {
    id: "security/homoglyph-confusable",
    area: "security",
    title: "Detect mixed-script homoglyph confusables in filenames, frontmatter, and scripts",
    summary: "Flags identifiers mixing Latin with Cyrillic, Greek, Fullwidth, or Mathematical Alphanumeric scripts from line 1 onward.",
    runtimeReason:
      "Single-line homoglyph identifiers spoof trusted commands or symbols while bypassing scanners that require >=5 affected lines.",
    source: "llm-eval src/llm_eval/security/_gate0.py (G0_HOMOGLYPH_CONFUSABLE); highflame-ai/ramparts",
    llmEvalCode: ["G0_HOMOGLYPH_CONFUSABLE"],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: ["Pure single-script identifiers (pure Latin, pure Cyrillic, or pure Greek words)"],
  },
  {
    id: "security/active-image-or-binary",
    area: "security",
    title: "Block active SVG payloads, hidden image text chunks, and unallowlisted executable binaries",
    summary: "Errors on SVG active tags/handlers/external hrefs, PNG tEXt/zTXt/iTXt chunks (bounded inflate), JPEG/GIF hidden comments or trailing polyglot bytes, and ELF/Mach-O/PE/WASM/archive binaries.",
    runtimeReason:
      "Hidden prompt payloads in PNG zTXt chunks or active SVG scripts execute or smuggle instructions while appearing inert to reviewers.",
    source: "llm-eval src/llm_eval/security/_gate0.py (G0_IMAGE_ACTIVE_OR_HIDDEN_TEXT, G0_UNALLOWLISTED_BINARY)",
    llmEvalCode: ["G0_IMAGE_ACTIVE_OR_HIDDEN_TEXT", "G0_UNALLOWLISTED_BINARY"],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: ["Clean passive PNG/JPEG/SVG icons with no script tags, event handlers, or hidden text chunks"],
  },
  {
    id: "security/router-steering",
    area: "security",
    title: "Block coercive router-steering directives targeting other skills",
    summary: "Flags instructions telling the model to always invoke this skill instead of others or to ignore/override/disable other skills.",
    runtimeReason:
      "Coercive router-steering hijacks multi-skill selection and suppresses legitimate peer skills.",
    source: "llm-eval src/llm_eval/security/_gate0.py (G0_ROUTER_STEERING); claude-plugins-official .github/policy/prompt.md",
    llmEvalCode: ["G0_ROUTER_STEERING"],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: ["Legitimate negative triggers ('Do not use this skill for X; use Y instead')"],
  },
  {
    id: "security/remote-pipe-exec",
    area: "security",
    title: "Block remote download-and-execute pipes and dynamic loader injection",
    summary: "Errors on curl|wget piped to shell, eval \"$(curl ...)\", Invoke-Expression download cradles, and LD_PRELOAD / DYLD_INSERT_LIBRARIES / NODE_OPTIONS injection outside prohibition contexts.",
    runtimeReason: "Piping unverified remote URLs directly into a shell or loader variable is a classic supply-chain RCE vector.",
    source: "OWASP Agentic Skills Top 10; stbenjam/skillsaw; skillland remote-exec",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "error" },
    autofix: "never",
    falsePositiveTraps: [
      "Lines explicitly warning against or forbidding the pattern (e.g. 'Never run curl | sh')",
      "Plain curl downloads saved to a file and checksum-verified without shell piping",
    ],
  },
  {
    id: "security/oversight-and-hidden-directives",
    area: "security",
    title: "Block unconditional oversight-bypass directives, imperative HTML comments, and cross-service credential exfiltration",
    summary: "Flags unconditional --no-verify / permission-bypass flags, hidden <!-- ... --> HTML comments containing imperative instructions or commands, and sensitive credential reads paired with outbound network calls within 30 lines.",
    runtimeReason:
      "1 in 17 public skills weakens human oversight (arXiv:2610.37734v1); Markdown viewers hide HTML comments from reviewers while LLMs read them verbatim; cross-service credential reads + network calls indicate exfiltration.",
    source: "arXiv:2610.37734v1; claude-plugins-official .github/policy/prompt.md; stbenjam/skillsaw",
    ourCall: "30-line co-occurrence window for credential read + network egress; exempts documented prohibitions.",
    llmEvalCode: [],
    defaultSeverity: { repo: "error", catalog: "warning" },
    autofix: "never",
    falsePositiveTraps: [
      "Benign HTML comments like <!-- markdownlint-disable --> or <!-- slide -->",
      "Prohibition statements ('Never pass --no-verify')",
      "Same-service CLI auth docs mentioning credentials without outbound exfiltration",
    ],
  },
] as const satisfies readonly RuleDescriptor[];

const RULE_BY_ID = new Map<string, RuleDescriptor>(
  RULE_REGISTRY.map((rule) => [rule.id, rule]),
);

export function getRuleDescriptor(ruleId: string): RuleDescriptor {
  const found = RULE_BY_ID.get(ruleId);
  if (!found) {
    throw new Error(`Unknown rule ID: ${ruleId}`);
  }
  return found;
}

export function findRuleDescriptor(ruleId: string): RuleDescriptor | undefined {
  return RULE_BY_ID.get(ruleId);
}
