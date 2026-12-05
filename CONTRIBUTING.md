# Contributing & Authoring Skills

This repository follows the [Agent Skills specification](https://agentskills.io/specification) and the discovery conventions of the [`skills` CLI](https://github.com/vercel-labs/skills) (`skills.sh`).

## Creating a New Skill

Scaffold a skill folder under `skills/`:

```bash
npx skills init skills/<skill-name>
```

Or create `skills/<skill-name>/SKILL.md` manually (categories like `skills/<category>/<skill-name>/SKILL.md` are also supported, up to two category levels deep inside `skills/`).

### Directory Structure

```text
skills/<skill-name>/
├── SKILL.md        # Required: YAML frontmatter + Markdown instructions
├── references/     # Optional: focused docs loaded on demand
├── scripts/        # Optional: self-contained executable scripts
└── assets/         # Optional: templates, schemas, or static data
```

### `SKILL.md` Frontmatter

```yaml
---
name: my-skill
description: "What this skill does and when the agent should use it."
---
```

- **`name`** *(required)*: 1–64 chars, lowercase alphanumeric and hyphens only (`^[a-z0-9]+(-[a-z0-9]+)*$`). Must match the parent directory name and be unique across the repo.
- **`description`** *(required)*: 1–1024 chars, non-empty. Explain both *what* the skill does and *when* to trigger it. Quote values containing `: ` or YAML indicator characters.
- **`license`** *(optional)*: License identifier or reference (e.g. `MIT`).
- **`compatibility`** *(optional)*: Max 500 chars. Environment requirements (CLIs, runtimes, network access).
- **`metadata`** *(optional)*: String-to-string key/value map (e.g. `author`, `version`). Set `metadata.internal: true` to hide WIP or internal-only skills from default `npx skills add` discovery.
- **`allowed-tools`** *(optional, experimental)*: Space-separated list of pre-approved tools.

### Progressive Disclosure

- Keep `SKILL.md` focused and under **500 lines**.
- Move detailed reference material into `references/` and link to it with relative paths one level deep (`[reference](references/REFERENCE.md)`).

## Organizing Your `skills.sh` Page (`skills.sh.json`)

Once you have skills to group into sections on `https://skills.sh/Jbmanllr/skills`, add a `skills.sh.json` at the repo root:

```json
{
  "$schema": "https://skills.sh/schemas/skills.sh.schema.json",
  "notGrouped": "bottom",
  "groupings": [
    {
      "title": "Category Name",
      "description": "Short sentence explaining what this group is for.",
      "skills": ["my-skill"]
    }
  ]
}
```

## How Publishing to `skills.sh` Works

There is no manual registry submission form:

1. Push your skill(s) to the public `Jbmanllr/skills` repository on `main`.
2. Run `npx skills add Jbmanllr/skills` (without `DISABLE_TELEMETRY=1` / `DO_NOT_TRACK=1`).
3. Anonymous install telemetry from the `skills` CLI automatically indexes the repo and its skills on `https://skills.sh/Jbmanllr/skills`.

## Validation

Run before committing or opening a PR:

```bash
npm run validate
npm test
```

`npm run validate` parses every `skills/**/SKILL.md` with strict YAML (matching the `skills` CLI parser), verifies `agentskills.io` naming/length rules, checks for duplicate skill names, warns on files over 500 lines, and validates `skills.sh.json` if present.
