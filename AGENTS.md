# Jbmanllr/skills

Public, strictly harness- and agent-agnostic [Agent Skills](https://agentskills.io/specification) repository distributed via `npx skills add Jbmanllr/skills` and indexed on [skills.sh](https://skills.sh/Jbmanllr/skills).

## Release status

`pre-release` — No published external skills yet. Replace internal tooling, rule contracts, and unreleased skill layouts in place and update all callers directly without compatibility shims. Switch to `released` once public skills are indexed on `skills.sh`.

## Language

Write all repository files (code, skills, ADRs, glossary, documentation, comments), issues, and pull requests in **English**.

## Hard boundaries

- **Harness- and agent-agnostic by contract:** every skill under `skills/` must work on any `agentskills.io`-compatible agent without vendor lock-in.
  - Keep `SKILL.md` frontmatter strictly within the 5 portable keys (`name`, `description`, `license`, `compatibility`, `metadata` with flat string values, plus boolean `metadata.internal: true` for WIP/internal skills). Do not put harness extensions (`disable-model-invocation`, `argument-hint`, `when_to_use`, `context`, `hooks`, `model`, `effort`, `paths`, `icon`, `color`) or `allowed-tools` in repo skills.
  - Write prose in **capability-neutral verbs** (*read the file*, *ask the user in plain text*, *run the command*, *load the `<name>` skill if installed*). Never name harness tools (`Skill tool`, `AskUserQuestion`, `TaskCreate`, `invoke_subagent`, `spawn_agent`), body DSL (`` !`cmd` ``, `$ARGUMENTS`, `${CLAUDE_*}`, `$skill-name`), vendor config paths (`.claude/`, `.cursor/`, `.codex/`, `~/.gemini/`), or vendor model slugs.
  - When a skill uses subagents, require a **fresh context window** and define a **sequential single-agent fallback**.
  - Do not ship vendor plugin manifests (`.claude-plugin/`, `.codex-plugin/`, `.antigravity-plugin/`, `.cursor-plugin/`) or `agents/openai.yaml` sidecars in this repo.
- **This repository vs `../llm-eval`:** this repo owns skill authoring, deterministic linting (`tools/skill-doctor/`, zero LLM calls, zero default network egress), and scaffolding (`scripts/`). Behavioral LLM evaluation (3-arm / 5-arm Inspect AI, `eval-stats`, sealed Holdout, Docker Gate 1 / Gate 3) lives exclusively in `../llm-eval`. Inspect `../llm-eval/AGENTS.md` and `../llm-eval/TESTING.md` instead of building any eval harness here.
- **Global skills require explicit user consent (hard rule):** no matter what happens, never modify, edit, rename, overwrite, or delete any globally installed skill under `~/.agents/skills/`, `~/.claude/skills/`, or `~/.gemini/config/skills/` without explicit user consent.

## Authoring workflow (4 gestures)

1. **Observe a real RED failure** before creating or editing a skill; never one-shot generate a skill without an observed failure.
2. **Draft a concise, self-contained `SKILL.md`** at flat depth 1 (`skills/<name>/SKILL.md`) using `writing-for-agents` and `npm run new-skill -- <name>` (do not defer to `npx skills init`, `quick_validate.py`, or `validate_skill.cjs`). Target `< 200` lines; hard ceilings `<= 500` lines and `<= 24 KB` (Antigravity preload cap; note `8 KB` Codex plugin advisory). Disclose branch detail one level deep under `references/`, executable helpers under `scripts/` (zero-dep Node 22 or POSIX `sh` with `--help` and non-interactive ergonomics), and static assets under `assets/`.
3. **Gate deterministically (< 1 s):** run `npm run doctor:changed` (or `npm run validate`), `npm run typecheck`, and `npm test` until 0 errors. Never auto-fix `security/*` findings.
4. **Spot-check behaviorally:** test 3–5 realistic prompts with and without the skill (or clean-room independent forward-testing) and read the transcripts. Reserve formal 3-arm / 5-arm runs (`promptfoo` interim or `../llm-eval`) for shared or side-effecting skills.

## Sync & catalog hygiene

- Keep `README.md` (and `skills.sh.json` when present) synced in the same commit for any added, renamed, or removed public skill; CI verifies doc-to-tree parity and `npx skills` discovery round-trip.
- Keep `AGENTS.md` as the real canonical file (`CLAUDE.md` stays `@AGENTS.md`; never symlink `AGENTS.md`).

## Verification commands

- `npm run validate` / `npm run doctor` — full deterministic lint (`--mode repo`: Spec, Portability, Structure, Catalog, Scripts, Security Gate 0).
- `npm run doctor:changed` — pre-commit regression check.
- `npm run doctor:catalog` — read-only health audit of installed local skill catalogs (budgets, BM25/Jaccard collisions, drift).
- `npm run typecheck && npm test` — strict TypeScript check, adversarial rule tests, security tests, and doc/rules sync checks.

## Reference pointers

- **Authoring guide, cross-harness limits, `skills.sh.json`, publishing:** read `CONTRIBUTING.md`.
- **Architecture & rule-ID unification with `../llm-eval`:** read `docs/adr/0001-skill-doctor-architecture-and-rule-unification.md`.
- **Adding or changing a `skill-doctor` rule (false-positive & SemVer discipline):** read `docs/HOW-TO-WRITE-A-RULE.md` and `docs/RULES.md`.
- **Canonical vocabulary & rejected concepts:** read `GLOSSARY.md` and `.out-of-scope/`.

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues (`Jbmanllr/skills`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role triage vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
