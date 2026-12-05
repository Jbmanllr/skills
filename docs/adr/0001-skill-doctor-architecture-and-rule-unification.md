# ADR-0001: `skill-doctor` Architecture, Harness-Agnostic Contract, and Gate 0 Boundary with `../llm-eval`

- **Status:** Accepted (`pre-release`)
- **Date:** 2026-12-05

## Context

`Jbmanllr/skills` distributes reusable Agent Skills via `npx skills add Jbmanllr/skills` and `skills.sh`, paired with `@jbmanllr/skill-doctor`. Primary-source audits of five ecosystems (`mattpocock/skills`, `cursor/plugins` / `pstack-claude`, Anthropic + `agentskills.io`, OpenAI `skills`/`codex`/`plugins`, and Google Antigravity / `gemini-cli` / `skills_lint.dart` / `skill-reach`) plus independent adversarial reviews exposed four recurring failure modes:

1. **Silent cross-harness breaks:** UTF-8 BOM, duplicate YAML keys, YAML anchors/aliases/custom tags, YAML 1.1 boolean slugs (`yes`/`no`/`on`/`off`), unclosed fences, case-insensitive macOS link bugs, symlinked `SKILL.md` files, depth `> 1` skips (Antigravity/Gemini), and byte truncation cliffs (`8 KB` Codex plugin, `24 KB` Antigravity preload, `46,080 B / 800 L` Antigravity read).
2. **Harness lock-in leaks:** Proprietary frontmatter keys (`disable-model-invocation`, `argument-hint`, `hooks`, `context`, `icon`, `version`), experimental `allowed-tools`, vendor tool names (`Skill tool`, `Task tool`, `AskUserQuestion`, `WebFetch`, `apply_patch`, `invoke_subagent`), body DSL (`` !`cmd` ``, `$ARGUMENTS`, `${CLAUDE_*}`, `$skill-name`), vendor config paths, and vendor plugin manifests — across both `SKILL.md` and `references/`.
3. **Catalog overload & routing collisions:** Local installed catalogs exceeding 50 model-invoked skills trigger severe catalog eviction (Claude Code `1%`, Codex `2%`/`8,000`-char fallback, Antigravity `20,000` tokens) and degraded routing accuracy.
4. **Gate 0 static security evasions & scope drift:** Extension-before-magic binary disguises, uninspected `references/` files, silent skips on payload symlinks or `> 2 MiB` files, and overstated parity claims with `../llm-eval`.

## Decisions

### 1. Standalone Runtime & Zero-Bloat Packaging (Option B)
- Build `skill-doctor` in **`tools/skill-doctor/`** using **Node `>= 22.20.0` ESM + erasable TypeScript** (`erasableSyntaxOnly: true`), runnable directly in local dev (`node tools/skill-doctor/src/cli.ts`) AND compiled to ESM `dist/` via `npm run build` (`tsc -p tsconfig.build.json --rewriteRelativeImportExtensions`) for standalone npm `bin` distribution (`@jbmanllr/skill-doctor`, avoiding Node's `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` inside `node_modules/`).
- Keep **`yaml`** as the sole runtime dependency; use Node built-ins for everything else.
- Route `scripts/validate-skills.mjs` (`npm run validate`) and `scripts/new-skill.ts` (`npm run new-skill`) through `skill-doctor` (`runDoctor` and `scaffoldSkill` / `skill-doctor init`) so there is one canonical engine and scaffolder with zero drift.

### 2. Strict Boundary & Light-Coupling Handoff with Sibling `../llm-eval`
- `skill-doctor` performs **zero LLM calls** and **zero outbound network requests**.
- Behavioral lift (`Absent`/`Available`/`Forced`), statistical inference, sealed Holdouts, digest attestation verification, confirmatory 20% budget margins, and Docker `--network=none` Gate 1 / Gate 3 scanning belong **exclusively** to `../llm-eval`.
- Skills repositories never embed eval suites or holdouts inside `skills/<name>/`. Instead, `skills/author-skill/references/llm-eval-handoff.md` provides a zero-code-coupling CLI handoff runbook when a user requests formal evaluation.
- CLI reports explicitly display the static-limit disclaimer (CORSA / ACES): passing Gate 0 and achieving a high static score neither proves behavioral *Skill Lift* nor defends against semantic router-steering injections.

### 3. Single Canonical Rule Vocabulary & Honest Gate 0 Accord / Divergence Table
- Every rule uses a semantic `area/rule-id` identifier across 6 areas (`spec`, `portability`, `structure`, `catalog`, `scripts`, `security`).
- Each diagnostic emits **only** the granular `llmEvalCode`(s) that genuinely correspond to that specific sub-check (never copying unrelated parent-rule codes).
- Rather than claiming fictional "1:1 parity", the table below records exact alignment and intentional divergence between `skill-doctor` (authoring static linter) and `../llm-eval` (`_gate0.py` & Spec 04):

| Finding / Capability | `skill-doctor` (Authoring / Repo) | `../llm-eval` (Eval Harness) | Alignment |
| --- | --- | --- | --- |
| Unicode Trojan Bidi, directional marks, Tag Block smuggling, Variation Selectors, zero-width in code/YAML, mixed-script homoglyphs | `security/unicode-*`, `security/homoglyph-confusable` across all non-binary UTF-8 payload files | `_gate0.py` (`G0_UNICODE_*`, `G0_DIRECTIONAL_MARK`, `G0_HOMOGLYPH_CONFUSABLE`) | **Aligned** (static text/code scanning) |
| Magic-first binaries (ELF/PE/Mach-O/WASM/archives/PDF/pickle), SVG active tags, PNG `tEXt`/`iTXt`/`zTXt`, JPEG COM/polyglot, GIF comments/polyglot | `security/active-image-or-binary` (`G0_UNALLOWLISTED_BINARY`, `G0_IMAGE_ACTIVE_OR_HIDDEN_TEXT`) | `_gate0.py` (`G0_UNALLOWLISTED_BINARY`, `G0_IMAGE_ACTIVE_OR_HIDDEN_TEXT`) | **Aligned** (note: `skill-doctor` allows clean passive PNG/JPEG/GIF/SVG assets; `_gate0.py` applies stricter binary allowlists per policy) |
| Symlinks & special files in payload / `SKILL.md` | `spec/file-integrity` (`G0_SYMLINK_OR_SPECIAL`, `SKILL_MD_SYMLINK`) — blocking error | `_gate0.py` (`G0_SYMLINK_OR_SPECIAL`) — `CRITICAL` | **Aligned** (catalog mode permits symlinked top-level skill dirs for `npx skills` global installs) |
| Coercive router-steering directives | `security/router-steering` (`G0_ROUTER_STEERING`) across frontmatter, `SKILL.md`, and `references/` | `_gate0.py` (`G0_ROUTER_STEERING`) | **Aligned** (`skill-doctor` narrows temporal clauses like `"use this skill before writing..."`) |
| Strict YAML (no tabs, dup keys, anchors, aliases, merge keys, custom tags, YAML 1.1 bool slugs) | `spec/strict-yaml`, `spec/valid-name` (`G0_INVALID_MANIFEST`) | `_yaml.py` (`G0_INVALID_MANIFEST`) | **Aligned** |
| Sealed artifact digest verification (`G0_DIGEST_MISMATCH`) | **Not implemented here** (no evaluation lockfile/attestation exists during authoring) | `_gate0.py` (`G0_DIGEST_MISMATCH`) | **Exclusive to `../llm-eval`** |
| Spec 04 portability codes (`SKILL_FM_NOT_PORTABLE`, `DESC_OVER_LIMIT`, `BODY_OVER_CAP`, `CATALOG_BUDGET_OVERFLOW`, etc.) | Enforced live in `skill-doctor` (`> 100%` catalog budget threshold) | Vocabulary specified in `../llm-eval/docs/specs/04-...md` (confirmatory 20% budget margin owned by `llm-eval`) | **Vocabulary aligned**; runtime implementation lives here today |
| Remote pipes, oversight bypasses, HTML comment directives, credential exfil, harness lock-in, link/script hygiene | Enforced live in `skill-doctor` across `SKILL.md`, `references/`, `scripts/` | Complemented by Docker `--network=none` Gate 1 (`SkillSpector`, `cisco-ai-skill-scanner`) & Gate 3 | **Layered defense** |

- All harness thresholds live in one source of truth (`tools/skill-doctor/src/thresholds.ts`), and `docs/RULES.md` is generated directly from `registry.ts` and verified in CI (`npm run docs:check`).

### 4. Dual Operating Modes (`--mode repo` vs `--mode catalog`)
- **`--mode repo` (default):** Enforces every stated `AGENTS.md` hard boundary as a blocking **`error`** — flat depth `1`, **Open 5-Key Core** (strict string-to-string `metadata` with quoted `metadata.internal: "true"`), blocking `allowed-tools`, unknown/vendor frontmatter keys, `agents/openai.yaml`, root vendor plugin manifests (`.claude-plugin/`, `.codex-plugin/`, `.antigravity-plugin/`, `.cursor-plugin/`), `> 500` lines / `> 24 KB` body, unresolved `[TODO:]` placeholders, and prose lock-in across `SKILL.md` and `references/`.
- **`--mode catalog` (`--catalog`):** Read-only health audit of installed local skill directories (`~/.agents/skills`, `~/.claude/skills`, `~/.gemini/config/skills`, `~/.gemini/skills`, `~/.codex/skills`, `~/.cursor/skills`, `~/.config/opencode/skills`, `~/.copilot/skills`, `.agents/skills`, `.claude/skills`, or explicit `--roots`). Deduplicates cross-root symlinks by `realpathSync`, models per-harness catalog budgets accurately (Codex includes `disable-model-invocation: true` unless paired with `agents/openai.yaml`), validates optional `agents/openai.yaml` fail-closed, distinguishes identical vs divergent duplicates, and computes Jaccard + Okapi BM25 confusion matrices.

### 5. Hardened Parsing, True In-Memory Monotonic Autofix, Safe Baselines & POSIX Outputs
- **Hardened YAML (`YamlLimits`):** Column-0 closing `---` only, max `64 KiB` frontmatter, depth `64`, `10,000` nodes; reject duplicate keys, tabs, anchors `&`, aliases `*`, merge keys `<<`, custom tags, `doc.warnings`, non-string keys, and unquoted YAML 1.1 boolean `name` scalars.
- **True in-memory monotonic autofix (`--fix` / `--fix --unsafe` / `--dry-run`):** Scoped strictly to in-scope skills (`--scope`), refuses symlinked skills/files and invalid UTF-8 bytes, evaluates candidate artifacts **100% in memory** across all active rules (including catalog rules) before any disk write, and updates Git index modes (`git update-index --chmod=+x`) for tracked scripts under `--fix --unsafe`. **100% of `security/*` rules are `autofix: "never"`.**
- **Safe structured baselines:** Keyed by `{ skill, ruleId, filePath, subject }` with content-hashed security subjects; never suppresses `unexpected-error`, **never suppresses `security/*` unless `--allow-security-baseline` is explicitly passed**, and merges preserved entries on `--baseline X --write-baseline X`.
- **Fail-closed entrypoints & POSIX exit codes:** `isMainModule` uses `realpathSync` (npm `bin` symlink-safe); missing `--root`/`--roots` or invalid `--base` exit `78`; invalid flag combinations exit `64`. SARIF 2.1.0 reads version dynamically from `package.json`, emits valid repo-relative URIs, stable content fingerprints, and `security-severity` metadata.

### 6. SemVer Rule Stability Policy (Effective Upon `released`)
- While `pre-release`, rule contracts and defaults evolve in place.
- Once `released`, new rules ship `disabled` or non-blocking until proven low-noise on real skill corpora; raising default severity or broadening a rule to fail real skills requires a major version bump; reducing false positives is a patch bump.

## Testing Decisions (Agreed Seams)

All tests verify behavior exclusively through four public seams using real temporary directories and cross-platform `node scripts/run-tests.mjs` execution (no mocking of internal rule helpers):

1. **Engine Seam (`runDoctor` in `tools/skill-doctor/src/engine.ts`)**: Runs end-to-end discovery, parsing, all 30 rules, scoring, baseline filtering, in-memory monotonic autofix, and `--mode catalog` against temporary skill fixtures and `tools/skill-doctor/tests/regressions.test.ts`.
2. **CLI & Packaging Seam (`tools/skill-doctor/src/cli.ts`, compiled `dist/cli.js`, symlinked `bin` invocation)**: Verifies `init`, `rules list`/`rules explain`, `--scope changed` (real temporary Git repo with merge-base and bilateral collisions), `--format text|json|sarif|github`, clean `stdout`/`stderr` separation, and exit codes `0`/`1`/`64`/`78`.
3. **Compatibility Seam (`validateRepo` in `scripts/validate-skills.mjs`)**: Verifies existing `scripts/validate-skills.test.mjs` contract passes via `skill-doctor` with zero duplicated validation code.
4. **Tooling Seam (`scripts/new-skill.ts` & `scripts/sync-rules-doc.ts`)**: Verifies path-traversal rejection, reserved-name blocking, valid depth-1 scaffolding (`metadata.internal: "true"`), and bidirectional `docs/RULES.md` / `README.md` `### Public Skills` drift detection.
