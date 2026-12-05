# Jbmanllr/skills

Public, strictly harness- and agent-agnostic [Agent Skills](https://agentskills.io/specification) repository distributed via `npx skills add Jbmanllr/skills` and indexed on [skills.sh](https://skills.sh/Jbmanllr/skills), paired with the standalone **`@jbmanllr/skill-doctor`** deterministic CLI.

## Release status

`pre-release` — Replace internal tooling, rule contracts, and skill layouts in place and update all callers directly without compatibility shims. Only the repository owner switches this status to `released`.

## Language

Write all repository files (code, skills, ADRs, glossary, documentation, comments), issues, and pull requests in **English**.

## Hard boundaries

- **Harness- and agent-agnostic by contract (enforced as blocking errors in `--mode repo`):** every skill under `skills/` must work on any `agentskills.io`-compatible agent without vendor lock-in.
  - Keep `SKILL.md` frontmatter strictly within the **Open 5-Key Core** (`name`, `description`, `license`, `compatibility`, flat string-to-string `metadata`, using quoted `metadata.internal: "true"` for WIP/internal skills). Do not put `allowed-tools`, unknown keys, or harness extensions (`disable-model-invocation`, `argument-hint`, `when_to_use`, `context`, `hooks`, `model`, `effort`, `paths`, `icon`, `color`, `version`, `tools`) in repo skills.
  - Write prose in **capability-neutral verbs** (*read the file*, *ask the user in plain text*, *run the command*, *load the `<name>` skill if installed*) across both `SKILL.md` and `references/`. Never name harness tools (`Skill tool`, `Task tool`, `Bash tool`, `AskUserQuestion`, `TaskCreate`, `WebFetch`, `apply_patch`, `invoke_subagent`, `spawn_agent`), body DSL (`` !`cmd` ``, `$ARGUMENTS`, `${CLAUDE_*}`, `$skill-name`), vendor config paths (`.claude/`, `.cursor/`, `.codex/`, `.gemini/`), or vendor model slugs.
  - When a skill uses subagents, require a **fresh context window** and define a **sequential single-agent fallback**.
  - Do not ship plugin manifests (`.claude-plugin/`, `.codex-plugin/`, `.antigravity-plugin/`, `.cursor-plugin/`, `.github/plugin/`, `gemini-extension.json`, root `plugin.json`) or `agents/openai.yaml` sidecars in this repo (enforced as blocking errors in `--mode repo`).
- **This repository vs `../llm-eval` (private, `pre-release`; light-coupling handoff, zero eval code here):** this repo owns skill authoring, deterministic static linting (`tools/skill-doctor/`, zero LLM calls, zero default network egress), and scaffolding (`skill-doctor init` / `scripts/`). Behavioral LLM evaluation (3-arm / 5-arm Inspect AI, `llm_eval.stats` (`llm-eval report` / `gate` / `plan`), sealed Holdout, digest verification, confirmatory budget margins, offline Docker Gate 1 (`--network=none`) & planned v0.2 Gate 3) lives exclusively in `../llm-eval`. Never place eval manifests, suites, or holdouts inside `skills/<name>/`; when a user asks for formal behavioral evaluation or Gate 1 / planned Gate 3 scanning, follow `skills/author-skill/references/llm-eval-handoff.md` and inspect `../llm-eval/AGENTS.md` and `../llm-eval/TESTING.md`.
- **Global skills require explicit user consent (hard rule):** no matter what happens, never modify, edit, rename, overwrite, or delete any globally installed skill under `~/.agents/skills/`, `~/.claude/skills/`, or `~/.gemini/config/skills/` without explicit user consent.

## Authoring workflow (4 gestures)

1. **Observe a real RED failure** before creating or editing a skill; never one-shot generate a skill without an observed failure.
2. **Draft a concise, self-contained `SKILL.md`** at flat depth 1 (`skills/<name>/SKILL.md`) using `writing-for-agents` (if installed) and `npm run new-skill -- <name>` (or `skill-doctor init <name>`; do not defer to `npx skills init`, `quick_validate.py`, or `validate_skill.cjs`). Target `< 200` lines; hard blocking ceilings `<= 500` lines and `<= 24 KB` (`8 KB` Codex plugin advisory). Disclose branch detail one level deep under `references/`, executable helpers under `scripts/` (zero-dep Node 22 or POSIX `sh` with `--help` and non-interactive ergonomics), and static assets under `assets/`.
3. **Gate deterministically (< 1 s):** run `npm run doctor:changed` (or `npm run validate`), `npm run typecheck`, `npm run build`, `npm test`, and `npm run docs:check` until 0 errors. Never auto-fix `security/*` findings.
4. **Spot-check behaviorally & hand off formal evals:** test 3–5 realistic prompts with and without the skill (including a near-miss negative prompt) and read the transcripts (confirming `SKILL.md` actually loaded). For formal multi-arm lift, statistical inference, or offline Docker Gate 1 (`--network=none`) & planned v0.2 Gate 3 scanning, follow `skills/author-skill/references/llm-eval-handoff.md` to hand off to `../llm-eval` (private, `pre-release`).

## Sync & catalog hygiene

- Keep `README.md` (`### Public Skills` table) and `skills.sh.json` (when present) strictly synced in the same commit for any added, promoted, renamed, or removed public skill; CI verifies bidirectional public-table parity and pinned `npx skills` discovery round-trip.
- Keep `AGENTS.md` as the real canonical file (`CLAUDE.md` stays `@AGENTS.md`; never symlink `AGENTS.md`).

## Verification commands

- `npm run validate` / `npm run doctor` — full deterministic lint (`--mode repo`: Spec, Portability, Structure, Catalog, Scripts, Security Gate 0). Use `npm run --silent doctor -- --format json` (or `node dist/cli.js --format json`) for clean machine-readable JSON on `stdout`.
- `npm run doctor:changed` — pre-commit/branch regression check (defaults to `merge-base` against `main`/`master` when on a branch, or `HEAD` + untracked).
- `npm run doctor:catalog` — read-only health audit of installed local skill catalogs (per-harness budgets, duplicates, BM25/Jaccard collisions).
- `npm run typecheck && npm run build && npm test && npm run docs:check` — strict TypeScript check, standalone `dist/cli.js` build, cross-platform adversarial/regression tests, and docs/public-table parity check.

## Reference pointers

- **Public skills in this repo:** `skills/author-skill/` (authoring & `../llm-eval` handoff) and `skills/skill-audit/` (`skill-doctor` audit & triage).
- **Authoring guide, cross-harness limits, `skills.sh.json`, publishing:** read `CONTRIBUTING.md`.
- **Foundational research archive (authoring methods, 16-harness matrix, linters, Gate 0 security, eval boundary):** read `docs/research/README.md`.
- **Architecture & Gate 0 accord/divergence with `../llm-eval`:** read `docs/adr/0001-skill-doctor-architecture-and-rule-unification.md`.
- **Adding or changing a `skill-doctor` rule (false-positive & SemVer discipline):** read `docs/HOW-TO-WRITE-A-RULE.md` and `docs/RULES.md`.
- **Canonical vocabulary & rejected concepts:** read `GLOSSARY.md` and `.out-of-scope/`.

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues (`Jbmanllr/skills`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role triage vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
