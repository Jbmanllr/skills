# Glossary

Canonical terms shared across `Jbmanllr/skills` and aligned with sibling repository `../llm-eval` *(private, `pre-release`)*. Use these terms consistently in rules, docs, issues, and tests.

## Core Concepts

- **Skill**: A self-contained directory containing a required `SKILL.md` (YAML frontmatter + Markdown body) and optional `references/`, `scripts/`, and `assets/` subdirectories following the [Agent Skills specification](https://agentskills.io/specification).
- **Open 5-Key Core**: The strictly portable subset of `agentskills.io` frontmatter enforced as blocking errors in `--mode repo`: `name`, `description`, `license`, `compatibility`, and flat string-to-string `metadata` (using quoted `metadata.internal: "true"` for WIP/internal skills skipped by default `npx skills add`). Experimental `allowed-tools` and vendor keys are blocked in `--mode repo` and reported non-destructively in `--mode catalog`.
- **Capability-Neutral Prose**: Writing skill instructions using plain capability verbs (*read the file*, *ask the user in plain text*, *run the command*, *load the `<name>` skill if installed*) instead of vendor tool names, body DSL, config paths, or model slugs across both `SKILL.md` and `references/`.
- **Catalog**: The combined set of skills discovered across one or more roots (a repository's `skills/` directory plus valid `skills.sh.json` `paths` in `--mode repo`, or installed harness directories in `--mode catalog`).
- **Model-Invoked Skill**: A skill whose `description` is injected into the agent's always-loaded catalog so the model can trigger it autonomously. Contributes to per-harness catalog context budgets (note: Codex includes `disable-model-invocation: true` skills unless `agents/openai.yaml` disables implicit invocation).
- **User-Invoked Control**: Suppressing autonomous triggering locally via harness settings (`skillOverrides` in Claude Code, `.agents/skills.json` `exclude` in Antigravity, `[skills].config` in Codex) rather than embedding proprietary frontmatter keys in portable `SKILL.md` files.
- **`H1` (Human Authority / Owner Decision)**: An accountable human-owner decision, sign-off, or legal/risk acceptance that an autonomous agent must never self-certify — including repository `release_status` changes, one-way-door ADR approvals (`PENDING_H1_APPROVAL -> APPROVED` with all `open_h1_owners` resolved), business-utility weighting (`CBAM`), `GDPR` Art. 35/36 DPIA and supervisory-authority determinations, policy-permitted time-bounded launch exceptions (never overriding law or failed mandatory objectives), Error Budget Policy, live GameDay/Chaos blast-radius authorization, and `WCAG-EM 2.0` assistive-technology or real-user evaluation. Every `H1` disposition records approver identity, UTC date, and exact artifact revision/SHA.

## Verification & Hygiene Concepts

- **RED Gate**: Observing a real agent failure before writing or expanding a skill. Prevents one-shot speculative skills, which have been associated with lower pass rates in benchmark diagnostics when generated without execution feedback.
- **Gate 0**: Fast, offline, zero-LLM static security and integrity screening (`skill-doctor` `security/*` and `spec/file-integrity` rules, aligned by finding kind with `../llm-eval`'s static `_gate0.py` scanner; see ADR-0001 for the exact accord/divergence table). Never guarantees immunity against semantic router-steering attacks (CORSA) and never replaces behavioral evaluation.
- **Autofix Class**: Strict safety tier assigned to every `skill-doctor` rule:
  - `safe`: Mechanical, semantics-preserving fix allowed under `--fix` (e.g., removing UTF-8 BOM, CRLF to LF, verified Windows backslash to POSIX slash). Never follows symlinks or transforms invalid UTF-8 bytes.
  - `unsafe`: Behavior- or contract-altering fix requiring explicit `--fix --unsafe` (e.g., setting executable bits + Git index `100755`).
  - `never`: Autofix forbidden (100% of `security/*` rules to preserve forensic evidence, plus description/routing edits).
- **Monotonic Fix**: Two-phase **in-memory** fix loop that evaluates candidate artifacts globally across all active rules (including catalog rules) before writing to disk, retaining an edit only when global `(errors, warnings)` strictly decreases.
- **Trigger Collision**: Excessive lexical or retrieval overlap between two catalog skill descriptions, measured deterministically via pairwise Jaccard similarity and Okapi BM25 self-retrieval margin.
- **Skill Lift**: Paired behavioral delta measured across `Absent` (`A`), `Available` (`B`), and `Forced` (`C`) arms — distinguishing **installation lift** (`B - A`), **content lift** (`C - A`), and the **routing gap** (`C - B`). Owned exclusively by sibling `../llm-eval` *(private, `pre-release`)*; never claimed from static lint scores.
