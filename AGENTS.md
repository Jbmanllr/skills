# Jbmanllr/skills

Public, strictly harness- and agent-agnostic [Agent Skills](https://agentskills.io/specification) repository distributed via `npx skills add Jbmanllr/skills` and indexed on [skills.sh](https://skills.sh/Jbmanllr/skills), paired with the standalone **`@jbmanllr/skill-doctor`** deterministic CLI.

## Release status

`pre-release` — Replace internal tooling, rule contracts, and skill layouts in place and update all callers directly without compatibility shims. Only the repository owner switches this status to `released`.

## Language

Write all repository files (code, skills, ADRs, glossary, documentation, comments), issues, and pull requests in **English**.

## Hard boundaries

- **Harness- and agent-agnostic by contract (enforced as blocking errors in `--mode repo`):** every skill under `skills/` must work on any `agentskills.io`-compatible agent without vendor lock-in (full contract in `CONTRIBUTING.md`):
  - Keep `SKILL.md` frontmatter strictly to the **Open 5-Key Core** (`name`, `description`, `license`, `compatibility`, flat string `metadata` with `metadata.suite` and quoted `metadata.internal: "true"` for WIP/internal skills) — no `allowed-tools` or vendor keys.
  - Write `SKILL.md` and `references/` in **capability-neutral verbs** (*read the file*, *ask the user in plain text*, *run the command*, *load the `<name>` skill if installed*) — no harness tool names, body DSL, vendor config paths, or model slugs.
  - When a skill uses subagents, require a **fresh context window** and define a **sequential single-agent fallback**.
  - Ship pure `agentskills.io` skills only: no plugin manifests (`plugin.json`, `.*-plugin/`, `gemini-extension.json`) or `agents/openai.yaml` sidecars.
- **This repository vs `../llm-eval` (private, `pre-release`; zero eval code here):** this repo owns skill authoring, deterministic static linting (`tools/skill-doctor/`, zero LLM calls or default network egress), and scaffolding. Never place eval harnesses, suites, or holdouts here or inside `skills/<name>/`; for formal behavioral evals or Gate 1/3 scanning, follow `skills/author-skill/references/llm-eval-handoff.md` and inspect `../llm-eval/AGENTS.md` and `../llm-eval/TESTING.md`.
- **Global skills require explicit user consent (hard rule):** no matter what happens, never modify, edit, rename, overwrite, or delete any globally installed skill under `~/.agents/skills/`, `~/.claude/skills/`, or `~/.gemini/config/skills/` without explicit user consent.

## Sync & catalog hygiene

- Keep `README.md` (`### Public Skills`) and `skills.sh.json` (when present) synced in the same commit for any public-skill change.
- Keep `AGENTS.md` as the canonical regular file (`CLAUDE.md` stays `@AGENTS.md`; never symlink `AGENTS.md`).

## Verification commands

Target Node 22 (pinned in `.nvmrc`; `>= 22.20.0`). In a fresh git worktree or clone without `node_modules/`, run `npm ci --prefer-offline --ignore-scripts --no-audit --no-fund` (~0.5 s from local cache) once before running `skill-doctor`, `docs:check`, `check:dogfood`, `typecheck`, `build`, or `npm test`.

- Fast inner-loop (~2 s): `npm run check:fast` (full `skill-doctor` lint, `docs/RULES.md` + `README.md` + cross-skill xref contracts, dogfood static scanners, and strict TS typecheck).
- Pre-commit / pre-PR gate: `npm run doctor:changed && npm run typecheck && npm run build && npm test && npm run docs:check && npm run check:dogfood` (use `npm run validate` for full repo lint).
- Clean JSON `stdout`: `npm run --silent doctor -- --format json` or `node dist/cli.js --format json` (avoids `npm` banner pollution).
- Installed local catalog audit (read-only): `npm run doctor:catalog`.

## Reference pointers

- **Creating or editing a skill:** observe a real RED failure first, scaffold via `npm run new-skill -- <name>`, and follow `skills/author-skill/SKILL.md` + `CONTRIBUTING.md` (4-gesture workflow, harness limits, `skills.sh.json`).
- **Non-mechanical code review standards:** read `CODING_STANDARDS.md` (cross-skill DRY ownership, bundled Node 22 script hardening, and cross-OS adversarial/idiom test symmetry).
- **Cross-skill references & stack-pack contracts:** enforced by `scripts/check-xref-contracts.ts` (via `npm run docs:check`) using `scripts/xref-allowlist.json` (`externalOptionalPeers`, `plannedRepoPeers`, `stackOwnedTools`); prefix every peer-skill backticked path with `` `<peer>`'s `` or `"its"`.
- **Searching `docs/`:** `docs/engineering-wiki/_protocol/` is tracked while gitignored `docs/engineering-wiki/engineering-wiki-*/` holds multi-GB `_meta/cache/` artifacts; search `docs/` with `git grep` or `rg` (never raw `grep -r` or `find`).
- **Auditing or triaging skills:** follow `skills/skill-audit/SKILL.md` (`--scope changed`, `--catalog`, triage playbook).
- **Adding or changing a `skill-doctor` rule:** read `docs/HOW-TO-WRITE-A-RULE.md` and `docs/RULES.md` (false-positive & SemVer discipline).
- **Changing `skill-doctor` architecture, testing seams, or `../llm-eval` Gate 0 alignment:** read `docs/adr/0001-skill-doctor-architecture-and-rule-unification.md`.
- **Checking empirical rationale or 16-harness limits:** read `docs/research/README.md`.
- **Proposing new scope or domain terms:** check `.out-of-scope/` and `GLOSSARY.md`.

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues (`Jbmanllr/skills`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role triage vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
