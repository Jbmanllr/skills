# Contributing & Authoring Harness-Agnostic Skills

This repository follows the [Agent Skills specification](https://agentskills.io/specification) and distributes skills via the [`skills` CLI](https://github.com/vercel-labs/skills) (`skills.sh`), paired with the standalone `@jbmanllr/skill-doctor` CLI. Every skill authored here must remain **strictly harness- and agent-agnostic**.

## Four-Gesture Authoring Workflow

1. **Observe a real RED failure first:** Do not one-shot generate a skill without an observed agent failure or repeated defect.
2. **Scaffold and draft concisely:** Use `npm run new-skill -- <skill-name>` or `npx --yes @jbmanllr/skill-doctor init <skill-name>` (not `npx skills init`, `quick_validate.py`, or `validate_skill.cjs`). Target `< 200` lines; hard blocking ceilings `<= 500` lines and `<= 24 KB`.
3. **Gate deterministically:** Use `npm run check:fast` (~2 s) during inner-loop edits, then run the full gate (`npm run doctor:changed -- --verbose`, `npm run typecheck`, `npm run build`, `npm test`, `npm run docs:check`, and `npm run check:dogfood`) until 0 errors. Never auto-fix `security/*` findings.
4. **Spot-check behaviorally & hand off formal evals:** Test 3–5 realistic prompts with and without the skill (including a near-miss negative prompt) and read the full transcripts (confirming `SKILL.md` actually loaded and the whole-workflow outcome passed). For formal multi-arm (`Absent`/`Available`/`Forced`), statistical inference, sealed holdouts, or offline Docker Gate 1 (`--network=none`) and Gate 3 (`isolated_sink`) evaluations, follow [skills/author-skill/references/llm-eval-handoff.md](skills/author-skill/references/llm-eval-handoff.md) and hand off to sibling repository `../llm-eval` *(private, `pre-release`)*. Never store eval suites or holdouts inside `skills/<name>/`.

## Scaffolding a New Skill

```bash
npm run new-skill -- my-skill --internal --references --scripts
# or standalone:
npx --yes @jbmanllr/skill-doctor init my-skill --internal --references --scripts
```

Place every skill at **flat depth 1** under `skills/<skill-name>/SKILL.md` so it works both via `npx skills add` and via direct mounting in depth-1 harnesses (Antigravity, Gemini CLI, Zed, Claude Code, and Agent Plugins Spec 1.0.0). Use `skills.sh.json` for visual grouping on `skills.sh`.

```text
skills/<skill-name>/
├── SKILL.md        # Required: Open 5-Key YAML frontmatter + neutral Markdown instructions
├── references/     # Optional: branch-specific docs linked one level deep
├── scripts/        # Optional: zero-dep Node 22 or POSIX sh helpers
└── assets/         # Optional: static templates or schemas
```

For bundled `scripts/`, `skill-doctor` enforces LF line endings, a valid shebang, Git `100755` executable mode, no runtime package auto-installs, and no unguarded blocking TTY prompts; as authoring guidance, also provide `--help` and invoke scripts via an explicit interpreter (`node`/`sh`) in prose.

## Frontmatter Contract (Open 5-Key Core)

```yaml
---
name: my-skill
description: "What this skill does and concrete trigger contexts. Use when..."
license: MIT
compatibility: Optional environment note (<= 500 chars)
metadata:
  version: "1.0.0"
  internal: "true"
  suite: "skill-authoring"
---
```

- **`name`** *(required)*: 1–64 chars, `^[a-z0-9]+(-[a-z0-9]+)*$`, exact match to parent directory name, unique across the repo, quoted if matching a YAML 1.1 boolean (`yes`/`no`/`on`/`off`/`y`/`n`), non-reserved (avoid `anthropic`, `claude`, `synced`, `ship`, `ship-local`, `steward`, `skill-doctor`).
- **`description`** *(required)*: 1–1,024 Unicode codepoints (`<= 1,024` UTF-16 code units for Copilot CLI), no `<` or `>`, pure discovery pointer (never summarize procedural steps). Quote values containing `: ` or YAML indicator characters.
- **`license`** *(optional)*: Short SPDX identifier (e.g., `MIT`).
- **`compatibility`** *(optional)*: Max 500 chars for runtime/CLI prerequisites (bundled Node scripts target Node.js `>= 22.20.0`, pinned to major `22` via root `.nvmrc`).
- **`metadata`** *(optional)*: Strict flat **string-to-string** mapping per `agentskills.io`. Use quoted `metadata.internal: "true"` to hide WIP or repo-internal skills from default `npx skills add` discovery (accepted by both `agentskills.io` and `vercel-labs/skills` `isInternalSkill()`). All 18 repository skills declare `metadata.suite` (`skill-authoring`, `software-engineering`, `software-testing`, or `stack-packs`). Stack packs (`stack-*`) must also declare `metadata.layer: "stack"` and `metadata.slot_schema: "v1"` (enforced by `scripts/check-xref-contracts.ts` via `npm run docs:check`), while generalist skills optionally declare `metadata.layer: "generalist"` to opt into stack-tool-leak checks.
- **Blocking errors in `--mode repo`:** `allowed-tools`, unknown frontmatter keys, vendor frontmatter extensions (`disable-model-invocation`, `argument-hint`, `when_to_use`, `context`, `hooks`, `model`, `effort`, `paths`, `icon`, `color`, `version`, `tools`), vendor sidecars (`agents/openai.yaml`), disallowed repo plugin manifests (`.claude-plugin/`, `.codex-plugin/`, `.antigravity-plugin/`, `.cursor-plugin/`, `.github/plugin/`, `gemini-extension.json`, root `plugin.json`), nesting depth `> 1`, `> 500` lines / `> 24 KB`, and unresolved `[TODO:]` placeholders.

## Capability-Neutral Prose & Verified Harness Ceilings

Write instructions in capability-neutral verbs (*read the file*, *ask the user in plain text*, *run the command*, *load the `<name>` skill if installed*) across both `SKILL.md` and `references/`. Avoid bare `$N` currency/positional forms and `\$N` backslash escapes in prose (Claude Code rewrites matched `$N` positional arguments while other harnesses render `\$N` literally — write `USD 4.00`, not `$4.00` or `\$4.00`). If a skill delegates to subagents, specify a **fresh context window** and a **sequential single-agent fallback**.

| Surface | Key Verified Limit |
| --- | --- |
| `agentskills.io` | 500 lines ceiling, `description <= 1,024` codepoints, flat string `metadata`, depth-1 `references/` |
| Antigravity | Depth `1` scan, `24,000` B preloaded body cap, `800` L / `46,080` B per `read_file`, `20,000`-token shared catalog budget |
| Codex CLI | Keeps `<= 1,024` codepoints intact (`render.rs:1228`, truncates `> 1,024` to `1,021 + "..."`), `8,000` B plugin/executor prompt cap, default `2%` catalog budget uncapped (`8,000`-char unknown-window fallback; `10,000`-token ceiling applies only to explicit `[skills].max_context_tokens` override), `metadata.short-description` shadows `description`, ignores `disable-model-invocation` without `agents/openai.yaml` (which fails open on YAML syntax errors), ignores symlinked `SKILL.md` files |
| Claude Code | `1%` context catalog budget with official `8,000`-char fallback (`env-vars.md:536`), `1,536` chars (`description + when_to_use`), does **not** scan `.agents/skills/`, `Personal > Project` precedence inversion, `5,000` tok/skill (`25,000` total) compaction retention, built-in `/skill-doctor` collision |
| Copilot CLI | Silent drop past `1,024` UTF-16 code units (non-BMP emoji = 2 units); first `32` skills get full descriptions (`CP-LIST-BUDGET`) |
| Zed | Flat depth `1` under `.agents/skills/` only; `50 KB` aggregate cap across all skill names + descriptions |
| Gemini CLI | Maintained for Enterprise Code Assist since June 2026; flat depth `1` scan |
| OpenClaw / Hermes | `220`-char compact clip (OpenClaw) / `60`-char default clip (Hermes) — front-load core triggers in the opening `60–220` chars |
| MCP `SEP-2640` | `allowed-tools` MUST be ignored for MCP-origin skills without an explicit per-skill user grant |
| Agent Plugins Spec `1.0.0` | Mandatory flat depth `1` under `skills/` (non-recursive) |

See [docs/research/02-cross-harness-portability-and-limits.md](docs/research/02-cross-harness-portability-and-limits.md) for the full verified 16-harness portability matrix.

## Organizing `skills.sh` Groupings & How Indexing Works

`skills.sh` discovery and indexing are three separate observations:

1. **Local listing (`npx skills add . --list`)** proves that `skills` CLI parses the repository's public skills (excluding `metadata.internal: "true"` unless `INSTALL_INTERNAL_SKILLS=1`).
2. **Remote installation (`npx skills add Jbmanllr/skills`)** installs public skills from GitHub into target agents.
3. **`skills.sh` directory indexing** is driven by aggregated anonymous install telemetry (`skills.sh/docs`); skills appear in the public directory once installed through `npx skills add` without `DO_NOT_TRACK=1`. Note that setting `DO_NOT_TRACK=1` (or `DISABLE_TELEMETRY=1`) also disables `skills.sh` partner security-audit requests (`audit.ts:87–89, 224`), and install counts do not equal security review or publisher verification.

Optional `skills.sh.json` at the repository root controls visual grouping and extra `./relative` discovery roots:

```json
{
  "$schema": "https://skills.sh/schemas/skills.sh.schema.json",
  "notGrouped": "bottom",
  "groupings": [
    {
      "title": "Authoring & Auditing",
      "description": "Harness-agnostic skill authoring and static linting workflows.",
      "skills": ["author-skill", "skill-audit"]
    }
  ]
}
```

## Validation & Rule Contributions

Run `npm run check:fast` (~2 s) during inner-loop edits for full `skill-doctor` lint, `docs/RULES.md` / `README.md` / cross-skill xref contract checks, dogfood static scanners (`check:dogfood`), and strict TypeScript typechecking. Before committing or opening a pull request, run:

```bash
npm run validate
npm run typecheck
npm run build
npm test
npm run docs:check
npm run check:dogfood
```

To add or refine a `skill-doctor` rule, read [docs/HOW-TO-WRITE-A-RULE.md](docs/HOW-TO-WRITE-A-RULE.md) and inspect [docs/RULES.md](docs/RULES.md).

For non-mechanical code, script, and test review standards (cross-skill DRY ownership, bundled Node 22 script hardening, and cross-OS adversarial/idiom test symmetry), see [CODING_STANDARDS.md](CODING_STANDARDS.md).
