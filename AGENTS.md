# Jbmanllr/skills

Public [Agent Skills](https://agentskills.io/specification) repository distributed via `npx skills add Jbmanllr/skills` and indexed on [skills.sh](https://skills.sh/Jbmanllr/skills). Everything public under `skills/` on `main` is directly installable by external users and coding agents.

## Processes

### Adding or editing a skill

1. **Place the skill** under `skills/<skill-name>/SKILL.md` (or `skills/<category>/<skill-name>/SKILL.md`, max 3 levels below `skills/`). Set `metadata.internal: true` in frontmatter for WIP or internal-only skills so default `npx skills add` discovery skips them.
2. **Author for progressive disclosure**: keep `SKILL.md` focused and ≤ 500 lines; put on-demand docs in `references/`, executable helpers in `scripts/`, and templates/static files in `assets/`, referenced one level deep by relative path.
3. **Keep frontmatter CLI-safe**: `name` must match the parent directory (`^[a-z0-9]+(-[a-z0-9]+)*$`, ≤ 64 chars) and `description` must state both what the skill does and when to trigger it (≤ 1024 chars). Quote YAML values containing `: ` or YAML indicator characters—unquoted colons make `npx skills` silently skip the skill.
4. **Sync catalog files**: update the skill table in `README.md` (and `skills.sh.json` groupings, when present) in the same change for any added, renamed, or removed public skill.
5. **Validate before committing**: run `npm run validate && npm test` and confirm 0 errors (and resolve any >500-line warnings by disclosing detail into `references/`).

### Renaming or removing a public skill

External `skills-lock.json` files and `npx skills add --skill <name>` commands target skill names on `main`. When renaming or removing a published skill, update `README.md` and `skills.sh.json` in the same commit and note the breaking change in the commit/PR description.

### Evaluating and testing skills

Behavioral skill evaluations and LLM eval runs live in the sibling harness repo `../llm-eval` ([Jbmanllr/llm-eval](https://github.com/Jbmanllr/llm-eval), currently under active `pre-release` development). When evaluating, benchmarking, or behaviorally testing a skill beyond `npm run validate`, inspect `../llm-eval/AGENTS.md` and `../llm-eval/TESTING.md` rather than building a separate eval harness in this repository.

### Publishing to skills.sh

There is no manual registry submission. Merging to `main` makes skills immediately installable; `skills.sh` indexes the repo and new skills automatically when installed via `npx skills add Jbmanllr/skills` with telemetry enabled.

## Reference pointers

- **Authoring guide, optional frontmatter fields, and `skills.sh.json` groupings**: read `CONTRIBUTING.md` when adding optional metadata, configuring repo-page groupings, or publishing to `skills.sh`.
- **Canonical validation rules**: read `scripts/validate-skills.mjs` when changing validation behavior or debugging a `npm run validate` failure.

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues (`Jbmanllr/skills`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role triage vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
