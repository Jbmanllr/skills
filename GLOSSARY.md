# Glossary

Canonical terms shared across `Jbmanllr/skills` and aligned with sibling repository `../llm-eval`. Use these terms consistently in rules, docs, issues, and tests.

## Core Concepts

- **Skill**: A self-contained directory containing a required `SKILL.md` (YAML frontmatter + Markdown body) and optional `references/`, `scripts/`, and `assets/` subdirectories following the [Agent Skills specification](https://agentskills.io/specification).
- **Open 5-Key Core**: The strictly portable subset of `agentskills.io` frontmatter enforced in `--mode repo`: `name`, `description`, `license`, `compatibility`, and flat `metadata` (plus boolean `metadata.internal: true` for WIP/internal skills skipped by default `npx skills add`). Experimental `allowed-tools` is warned on because tool names are vendor-specific.
- **Capability-Neutral Prose**: Writing skill instructions using plain capability verbs (*read the file*, *ask the user in plain text*, *run the command*, *load the `<name>` skill if installed*) instead of vendor tool names, body DSL, config paths, or model slugs.
- **Catalog**: The combined set of skills discovered across one or more roots (a repository's `skills/` directory in `--mode repo`, or installed harness directories such as `~/.agents/skills`, `~/.claude/skills`, `~/.gemini/config/skills`, `.agents/skills`, `.claude/skills` in `--mode catalog`).
- **Model-Invoked Skill**: A skill whose `description` is injected into the agent's always-loaded catalog so the model can trigger it autonomously. Contributes to catalog context budgets.
- **User-Invoked Control**: Suppressing autonomous triggering locally via harness settings (`skillOverrides` in Claude Code, `.agents/skills.json` `exclude` in Antigravity, `[skills].config` in Codex) rather than embedding proprietary frontmatter keys in portable `SKILL.md` files.

## Verification & Hygiene Concepts

- **RED Gate**: Observing a real agent failure before writing or expanding a skill. Prevents one-shot speculative skills that empirically degrade pass rates.
- **Gate 0**: Fast, offline, zero-LLM static security and integrity screening (`skill-doctor` `security/*` rules, mapped 1:1 to `../llm-eval`'s `G0_*` codes). Never guarantees immunity against semantic router-steering attacks (CORSA) and never replaces behavioral evaluation.
- **Autofix Class**: Strict safety tier assigned to every `skill-doctor` rule:
  - `safe`: Mechanical, semantics-preserving fix allowed under `--fix` (e.g., removing UTF-8 BOM, CRLF to LF, verified Windows backslash to POSIX slash).
  - `unsafe`: Behavior- or contract-altering fix requiring explicit `--fix --unsafe`.
  - `never`: Autofix forbidden (100% of `security/*` rules to preserve forensic evidence, plus description/routing edits).
- **Monotonic Fix**: Two-phase in-memory fix loop that retains a candidate edit only when the global `(errors, warnings)` tuple strictly decreases across all active rules.
- **Trigger Collision**: Excessive lexical or retrieval overlap between two catalog skill descriptions, measured deterministically via pairwise Jaccard similarity and Okapi BM25 self-retrieval margin.
- **Skill Lift**: Paired behavioral improvement (`B - A`, `C - A`, `C - B`) measured across `Absent`, `Available`, and `Forced` arms. Owned exclusively by sibling `../llm-eval`; never claimed from static lint scores.
