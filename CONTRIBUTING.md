# Contributing & Authoring Harness-Agnostic Skills

This repository follows the [Agent Skills specification](https://agentskills.io/specification) and distributes skills via the [`skills` CLI](https://github.com/vercel-labs/skills) (`skills.sh`). Every skill authored here must remain **strictly harness- and agent-agnostic**.

## Four-Gesture Authoring Workflow

1. **Observe a real RED failure first:** Do not one-shot generate a skill without an observed agent failure or repeated defect.
2. **Scaffold and draft concisely:** Use `npm run new-skill -- <skill-name>` (not `npx skills init`, `quick_validate.py`, or `validate_skill.cjs`). Target `< 200` lines; stay `<= 500` lines and `<= 24 KB`.
3. **Gate deterministically (< 1 s):** Run `npm run doctor:changed -- --verbose`, `npm run typecheck`, `npm test`, and `npm run docs:check` until 0 errors. Never auto-fix `security/*` findings.
4. **Spot-check behaviorally:** Test 3–5 realistic prompts with and without the skill (including a near-miss negative prompt) and read the full transcripts. Reserve formal multi-arm (`Absent`/`Available`/`Forced`) and Docker Gate 1 / Gate 3 evaluations for sibling repository `../llm-eval`.

## Scaffolding a New Skill

```bash
npm run new-skill -- my-skill --internal --references --scripts
```

Place every skill at **flat depth 1** under `skills/<skill-name>/SKILL.md` so it works both via `npx skills add` and via direct mounting in depth-1 harnesses (Antigravity, Gemini CLI). Use `skills.sh.json` for visual grouping on `skills.sh`.

```text
skills/<skill-name>/
├── SKILL.md        # Required: Open 5-Key YAML frontmatter + neutral Markdown instructions
├── references/     # Optional: branch-specific docs linked one level deep
├── scripts/        # Optional: zero-dep Node 22 or POSIX sh helpers (--help, non-interactive)
└── assets/         # Optional: static templates or schemas
```

## Frontmatter Contract (Open 5-Key Core)

```yaml
---
name: my-skill
description: "What this skill does and concrete trigger contexts. Use when..."
license: MIT
compatibility: Optional environment note (<= 500 chars)
metadata:
  version: "1.0.0"
  internal: true
---
```

- **`name`** *(required)*: 1–64 chars, `^[a-z0-9]+(-[a-z0-9]+)*$`, exact match to parent directory name, unique across the repo, non-reserved (avoid `anthropic`, `claude`, `synced`, `ship`, `ship-local`, `steward`, `skill-doctor`).
- **`description`** *(required)*: 1–1,024 codepoints (`<= 1,021` to avoid Codex truncation; `<= 1,024` UTF-16 code units for Copilot CLI), no `<` or `>`, pure discovery pointer (never summarize procedural steps). Quote values containing `: ` or YAML indicator characters.
- **`license`** *(optional)*: Short SPDX identifier (e.g., `MIT`).
- **`compatibility`** *(optional)*: Max 500 chars for runtime/CLI prerequisites.
- **`metadata`** *(optional)*: Flat string-to-string mapping (no nested objects). Use boolean `metadata.internal: true` to hide WIP or repo-internal skills from default `npx skills add` discovery.
- **Disallowed in `--mode repo`:** Vendor frontmatter extensions (`disable-model-invocation`, `argument-hint`, `when_to_use`, `context`, `hooks`, `model`, `effort`, `paths`, `icon`, `color`, `version`, `tools`), vendor sidecars (`agents/openai.yaml`), and vendor plugin manifests (`.claude-plugin/`, `.codex-plugin/`, `.antigravity-plugin/`, `.cursor-plugin/`). `allowed-tools` triggers a portability warning.

## Capability-Neutral Prose & Verified Harness Ceilings

Write instructions in capability-neutral verbs (*read the file*, *ask the user in plain text*, *run the command*, *load the `<name>` skill if installed*). If a skill delegates to subagents, specify a **fresh context window** and a **sequential single-agent fallback**.

| Surface | Key Verified Limit |
| --- | --- |
| `agentskills.io` | 500 lines recommended, `description <= 1,024` chars, depth-1 `references/` |
| Antigravity | Depth `1` scan, `24,000` B preloaded body cap, `800` L / `46,080` B per `read_file`, `20,000`-token shared catalog budget |
| Codex CLI | `1,021 + "..."` description truncation, `8,000` B plugin/executor prompt cap, `2%` (`8,000`-char fallback) catalog budget, ignores symlinked `SKILL.md` files |
| Claude Code | `1%` context catalog budget, `1,536` chars (`description + when_to_use`), built-in `/skill-doctor` collision |
| Copilot CLI | Silent drop past `1,024` UTF-16 code units (non-BMP emoji = 2 units) |

## Organizing `skills.sh` Groupings (`skills.sh.json`)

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

## Validation & Rule Contributions

Run before committing or opening a pull request:

```bash
npm run validate
npm run typecheck
npm test
npm run docs:check
```

To add or refine a `skill-doctor` rule, read [docs/HOW-TO-WRITE-A-RULE.md](docs/HOW-TO-WRITE-A-RULE.md) and inspect [docs/RULES.md](docs/RULES.md).
