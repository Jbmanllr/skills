# Cross-Harness Portability Checklist

Use this reference when drafting or reviewing a skill for strict agent- and harness-agnosticism.

## Verified Cross-Harness Ceilings

| Dimension | Safe Target | Hard / Runtime Cliff |
| --- | --- | --- |
| Skill directory depth | Flat depth `1` (`skills/<name>/SKILL.md`) | Antigravity & Gemini CLI skip depth `>= 2` on direct mount; `npx skills` caps at depth `3` |
| Frontmatter keys | Open 5-Key Core (`name`, `description`, `license`, `compatibility`, flat string `metadata`) | Strict validators reject vendor keys; `allowed-tools` encodes vendor tool names |
| Internal flag | Quoted `metadata.internal: "true"` | Satisfies both `agentskills.io` `map<string, string>` and `vercel-labs/skills` `isInternalSkill()` |
| `description` length | `40–1,024` ASCII/BMP chars, no `<` or `>` | Spec & Codex cap at `1,024` codepoints (Codex truncates past `1,024` to `1,021 + "..."`); Copilot drops `> 1,024` UTF-16 units; `claude.ai` rejects `<`/`>` |
| `SKILL.md` length | Target `< 200` lines; hard `<= 500` lines | `agentskills.io` caps recommended length at `500` lines; Antigravity `read_file` paginates past `800` lines |
| `SKILL.md` body bytes | Comfortable `<= 8–20 KB`; hard `<= 24 KB` | Codex plugin/executor caps at `8,000` B; Antigravity preloaded body truncates from bottom at `24,000` B (`46,080` B per `read_file`) |
| Catalog footprint | Keep `< 50` model-invoked skills active locally | Claude Code `1%` context budget; Codex `2%` (`8,000`-char fallback, ignores `disable-model-invocation` without sidecar); Antigravity `20,000` tokens shared |

## Capability-Neutral Prose Guide

| Avoid (Vendor Lock-In) | Write Instead (Harness-Agnostic) |
| --- | --- |
| Hardcoded host tool names for asking, running commands, or invoking skills | *"Ask the user in plain text"*, *"run the command"*, *"load and follow the `<name>` skill if installed"* |
| Inline shell macros, positional argument macros, or host env vars | Instruct the agent to run a bundled script (`scripts/<name>.mjs`) and reference the user's request directly |
| Vendor-specific invocation sigils or slash commands | *"Load the `<name>` skill"*, *"start a fresh session"*, *"summarize or compact context"* |
| Vendor model slugs or reasoning tiers | Inherit the user's active session model and describe task rigor or independence abstractly |
| Parallel subagents with no degraded path | *"If your host supports parallel subagents, spawn them with a fresh context window; otherwise execute each slice sequentially"* |
| Relative parent links to sibling skills or repository root files | Keep every bundled file self-contained inside `skills/<name>/` and reference external repositories or peer skills by name only |
