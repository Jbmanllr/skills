# Cross-Harness Portability Checklist

Use this reference when drafting or reviewing a skill for strict agent- and harness-agnosticism.

## Verified Cross-Harness Ceilings

| Dimension | Safe Target | Hard / Runtime Cliff |
| --- | --- | --- |
| Skill directory depth | Flat depth `1` (`skills/<name>/SKILL.md`) | Antigravity, Gemini CLI, Zed (`v1.31.0`), Claude Code (depth-`0` grouping), and Agent Plugins Spec `1.0.0` (non-recursive under `skills/`) skip depth `>= 2` on direct mount; `npx skills` and Copilot CLI cap at depth `3` |
| Frontmatter keys & manifests | Open 5-Key Core (`name`, `description`, `license`, `compatibility`, flat string `metadata`); omit `allowed-tools`, `metadata.short-description`, `<skill>/agents/openai.yaml`, and disallowed plugin manifests | Strict validators reject vendor keys; MCP `SEP-2640` requires ignoring `allowed-tools` on MCP-origin skills without explicit user grant; `metadata.short-description` shadows `description` in Codex ExtensionCompatible/DiscoveryV2; invalid `<skill>/agents/openai.yaml` fails open in Codex; repo mode blocks all 7 disallowed plugin manifests (`.claude-plugin/`, `.codex-plugin/`, `.antigravity-plugin/`, `.cursor-plugin/`, `.github/plugin/`, `gemini-extension.json`, root `plugin.json`) |
| Internal flag | Quoted `metadata.internal: "true"` | Satisfies both `agentskills.io` `map<string, string>` and `vercel-labs/skills` `isInternalSkill()` |
| `description` length | `40–1,024` ASCII/BMP chars, no `<` or `>`; front-load core triggers in opening `60–220` chars | Spec & Codex cap at `1,024` codepoints (Codex truncates past `1,024` to `1,021 + "..."`); Copilot drops `> 1,024` UTF-16 units; Claude Code caps `description + when_to_use` at `1,536` chars; Hermes clips at `60` chars by default and OpenClaw at `220` chars in compact mode; `claude.ai` rejects `<`/`>` |
| `SKILL.md` length | Target `< 200` lines; hard `<= 500` lines | `agentskills.io` caps recommended length at `500` lines; Antigravity `read_file` paginates past `800` lines |
| `SKILL.md` body bytes | Comfortable `<= 8–20 KB`; hard `<= 24 KB` | Codex plugin/executor caps at `8,000` B; Antigravity preloaded body truncates from bottom at `24,000` B (`46,080` B per `read_file`) |
| Catalog footprint | Keep `<= 50` model-invoked skills active locally (`<= 32` for Copilot CLI full descriptions) | Claude Code `1%` context (`8,000`-char official fallback); Codex `2%` (`8,000`-char fallback; `10,000`-token cap applies only on explicit `max_context_tokens` override, ignores `disable-model-invocation` without sidecar); Copilot CLI `32` full-description skills; Zed `50 KB` aggregate; Antigravity `20,000` tokens shared (evicts largest first); OpenClaw `150` skills / `18,000` prompt chars |
| Symlinks & files | Regular files only inside `skills/<name>/`; keep `AGENTS.md` a real file | Codex silently drops symlinked `SKILL.md` (`codex#15756`); OpenClaw rejects symlinked `SKILL.md` and root escapes; Gate 0 blocks all payload symlinks |
| Strict YAML & encodings | Valid UTF-8 with no leading BOM, no tabs, no duplicate keys, no anchors/aliases/merge keys, quoted YAML 1.1 boolean `name` slugs (`yes`/`no`/`on`/`off`/`y`/`n`), LF endings in `scripts/` | Strict YAML parsers (`serde_yaml`, `yaml` v2) reject tabs, duplicate keys, and aliases; unquoted YAML 1.1 booleans parse as booleans instead of strings; CRLF breaks POSIX `#!` scripts |

## Capability-Neutral Prose Guide

| Avoid (Vendor Lock-In) | Write Instead (Harness-Agnostic) |
| --- | --- |
| Hardcoded host tool names for asking, running commands, or invoking skills | *"Ask the user in plain text"*, *"run the command"*, *"load and follow the `<name>` skill if installed"* |
| Inline shell macros, positional argument macros, or host env vars | Instruct the agent to run a bundled script via its interpreter (`node scripts/<name>.mjs` or `sh scripts/<name>.sh`) and reference the user's request directly |
| Bare `$N` numeric tokens (e.g., `$4.00`) or `\$N` backslash escapes | Write `USD 4.00` in plain prose (`$N` expands under multi-argument invocation or turns empty in some harnesses, while `\$N` renders a literal backslash elsewhere) |
| Vendor-specific invocation sigils or slash commands | *"Load the `<name>` skill"*, *"start a fresh session"*, *"summarize or compact context"* |
| Vendor model slugs or reasoning tiers | Inherit the user's active session model and describe task rigor or independence abstractly |
| Parallel subagents with no degraded path | *"If your host supports parallel subagents, spawn them with a fresh context window; otherwise execute each slice sequentially"* |
| Relative parent links, bare script paths, or loose filename casing | Keep every bundled file self-contained inside `skills/<name>/`, invoke scripts via `node`/`sh`, and match exact case-sensitive relative links (macOS APFS hides casing mismatches that fail Linux CI) |

**Discovery & precedence:** `15/16` audited harnesses scan `.agents/skills/` natively (Claude Code is the lone major exception and needs `npx skills add` materialization). Watch for precedence inversions when resolving duplicate names: Claude Code prioritizes `Enterprise > Personal > Project`, and Cline prioritizes `remote > global > project`.
