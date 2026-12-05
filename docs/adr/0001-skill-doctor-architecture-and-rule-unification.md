# ADR-0001: `skill-doctor` Architecture, Harness-Agnostic Contract, and Rule Unification

- **Status:** Accepted (`pre-release`)
- **Date:** 2026-12-05

## Context

`Jbmanllr/skills` distributes reusable Agent Skills via `npx skills add Jbmanllr/skills` and `skills.sh`. Existing `scripts/validate-skills.mjs` checks only basic frontmatter parsing, naming, depth, and `skills.sh.json`. Meanwhile, primary-source audits of five ecosystems (`mattpocock/skills`, `cursor/plugins` / `pstack-claude`, Anthropic + `agentskills.io`, OpenAI `skills`/`codex`/`plugins`, and Google Antigravity / `gemini-cli` / `skills_lint.dart` / `skill-reach`) exposed four recurring failure modes:

1. **Silent cross-harness breaks:** UTF-8 BOM, duplicate YAML keys, YAML anchors/aliases, unclosed fences, case-insensitive macOS link bugs, symlinked `SKILL.md` files, depth `> 1` skips (Antigravity/Gemini), and byte truncation cliffs (`8 KB` Codex plugin, `24 KB` Antigravity preload, `46,080 B / 800 L` Antigravity read).
2. **Harness lock-in leaks:** Proprietary frontmatter keys (`disable-model-invocation`, `argument-hint`, `hooks`, `context`, `icon`, `version`), vendor tool names (`Skill tool`, `AskUserQuestion`, `TaskCreate`, `invoke_subagent`), body DSL (`` !`cmd` ``, `$ARGUMENTS`, `${CLAUDE_*}`, `$skill-name`), and vendor config paths.
3. **Catalog overload & routing collisions:** Local installed catalogs exceeding 50 model-invoked skills trigger severe catalog eviction (Claude Code `1%`, Codex `2%`/`8,000` chars, Antigravity `20,000` tokens) and degraded routing accuracy.
4. **Fragmented rule vocabularies:** Divergent thresholds and opaque rule IDs across linters and sibling `../llm-eval` (`G0_*` Gate 0 codes and Spec 04 portability diagnostics).

## Decisions

### 1. Runtime & Zero-Bloat Implementation
- Build `skill-doctor` in **`tools/skill-doctor/`** using **Node `>= 22.20.0` ESM + erasable TypeScript** (`erasableSyntaxOnly: true`, executed directly by Node 22 with no runtime transpiler or bundler; `tsc --noEmit` in CI).
- Keep **`yaml`** as the sole runtime dependency; use Node built-ins (`node:fs`, `node:path`, `node:crypto`, `node:zlib`, `node:child_process`) for everything else.
- Route `scripts/validate-skills.mjs` (`npm run validate`) through `skill-doctor` so there is one canonical validation engine with zero drift.

### 2. Strict Boundary with Sibling `../llm-eval`
- `skill-doctor` performs **zero LLM calls** and **zero outbound network requests**.
- Behavioral lift (`Absent`/`Available`/`Forced`), statistical inference, sealed Holdouts, and Docker `--network=none` Gate 1 / Gate 3 scanning belong exclusively to `../llm-eval`.
- CLI reports explicitly display the static-limit disclaimer (CORSA / ACES): passing Gate 0 and achieving a high static score neither proves behavioral *Skill Lift* nor defends against semantic router-steering injections.

### 3. Single Canonical Rule Vocabulary & Threshold Table
- Every rule uses a semantic `area/rule-id` identifier across 6 areas (`spec`, `portability`, `structure`, `catalog`, `scripts`, `security`) — dropping opaque numeric IDs (`SL-A01..E09`).
- Every rule overlapping `../llm-eval` declares an explicit `llmEvalCode` array mapping 1:1 to `G0_*` (`src/llm_eval/security/_gate0.py`) and Spec 04 portability codes (`SKILL_FM_NOT_PORTABLE`, `SKILL_EXTRA_FILES_DROPPED`, `DESC_OVER_LIMIT`, `SKILL_MD_SYMLINK`, `BOM_OR_STRICT_YAML`, `NAME_DIR_MISMATCH`, `SCAN_DEPTH_EXCEEDED`, `BODY_OVER_CAP`, `CATALOG_BUDGET_OVERFLOW`).
- All harness thresholds live in one source of truth (`tools/skill-doctor/src/thresholds.ts`), with every rule carrying verbatim normative `source` and explicit `ourCall` for heuristic thresholds.
- `docs/RULES.md` is generated directly from the rule registry and verified in CI (`npm run docs:check`).

### 4. Dual Operating Modes (`--mode repo` vs `--mode catalog`)
- **`--mode repo` (default):** Enforces strict harness-agnosticism for skills authored in `Jbmanllr/skills` — flat depth `1` (`WARN` > 1, `ERROR` > 3), **Open 5-Key Core** (`name`, `description`, `license`, `compatibility`, flat `metadata` + boolean `metadata.internal`), `WARN` on experimental `allowed-tools`, `ERROR` on proprietary frontmatter keys and harness lock-in prose.
- **`--mode catalog` (`--catalog`):** Read-only health audit of installed local skill directories (`~/.agents/skills`, `~/.claude/skills`, `~/.gemini/config/skills`, `.agents/skills`, `.claude/skills`, or explicit `--roots`). Allows symlinked skill directories (rejects symlinked `SKILL.md` files), accurately models `disable-model-invocation: true` for Claude Code's `1%` budget, validates optional `agents/openai.yaml` fail-closed, simulates all 3 harness budgets, computes Jaccard + Okapi BM25 confusion matrices, and surfaces local override recommendations without editing external skills.

### 5. Hardened Parsing, Monotonic Autofix, Structured Baselines & POSIX Outputs
- **Hardened YAML (`YamlLimits`):** Max `64 KiB` frontmatter, depth `64`, `10,000` nodes; reject duplicate keys, tabs, anchors `&`, aliases `*`, merge keys `<<`, and non-string keys; inspect raw scalar text for `name`.
- **Two-phase monotonic autofix (`--fix` / `--fix --unsafe` / `--dry-run`):** Fixers transform text in memory; the engine accepts a candidate fix only when global `(errors, warnings)` strictly decreases across all active rules (max 10 passes). **100% of `security/*` rules are `autofix: "never"`** to preserve forensic evidence.
- **Structured baselines:** Keyed by `{ skill, ruleId, filePath, subject }` (never message regexes; never suppresses `unexpected-error`).
- **Outputs & exit codes:** `text`, `json`, `sarif` (2.1.0 with `%SRCROOT%`), `github` written strictly to `stdout`; tool/config errors to `stderr`. POSIX exit codes: `0` pass, `1` blocking findings, `64` CLI usage error, `78` config/baseline error.

### 6. SemVer Rule Stability Policy (Effective Upon `released`)
- While `pre-release`, rule contracts and defaults evolve in place.
- Once `released`, new rules ship `disabled` or non-blocking until proven low-noise on real skill corpora; raising default severity or broadening a rule to fail real skills requires a major version bump; reducing false positives is a patch bump.

## Testing Decisions (Agreed Seams)

All tests verify behavior exclusively through four public seams using real temporary directories and real `node --test` execution (no mocking of internal rule helpers):

1. **Engine Seam (`runDoctor` in `tools/skill-doctor/src/engine.ts`)**: Runs end-to-end discovery, parsing, all 30 rules, scoring, baseline filtering, monotonic autofix, and `--mode catalog` against temporary skill fixtures and `tests/regressions/`. Catches rule logic bugs, false positives, ReDoS stalls (`100 KB < 50 ms`), and security `never-autofix` invariants; does not test CLI argument parsing.
2. **CLI Seam (`tools/skill-doctor/src/cli.ts` via child process & `runCli`)**: Verifies argument parsing, `--scope changed` (real temporary Git repo), `--format text|json|sarif|github`, `rules list`/`rules explain`, clean `stdout`/`stderr` separation, and exit codes `0`/`1`/`64`/`78`.
3. **Compatibility Seam (`validateRepo` in `scripts/validate-skills.mjs`)**: Verifies existing `scripts/validate-skills.test.mjs` contract passes via `skill-doctor` with zero duplicated validation code.
4. **Tooling Seam (`scripts/new-skill.ts` & `scripts/sync-rules-doc.ts`)**: Verifies path-traversal rejection, reserved-name blocking, valid depth-1 scaffolding, and `docs/RULES.md` / `README.md` drift detection.
