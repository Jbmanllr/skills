# Skills

[![skills.sh](https://skills.sh/b/Jbmanllr/skills)](https://skills.sh/Jbmanllr/skills)

Strictly harness- and agent-agnostic [Agent Skills](https://agentskills.io) compatible with [skills.sh](https://skills.sh), Antigravity, Claude Code, Codex, Cursor/Grok Build, GitHub Copilot, Gemini CLI, OpenCode, and other Agent Skills-compatible tools — paired with **`skill-doctor`**, a deterministic zero-LLM linter and catalog health auditor.

> **Status:** `pre-release` — initial skills (`skill-audit`, `author-skill`) are currently marked `metadata.internal: true` while rule contracts stabilize. Behavioral multi-arm evaluation (`Absent` / `Available` / `Forced`) and isolated Docker Gate 1 / Gate 3 scanning live in sibling repository [Jbmanllr/llm-eval](https://github.com/Jbmanllr/llm-eval).

## Install

Install all public skills or pick specific ones using the [`skills` CLI](https://github.com/vercel-labs/skills):

```bash
# Interactive install (choose skills and target agents)
npx skills add Jbmanllr/skills

# Install a single skill globally
npx skills add Jbmanllr/skills --skill <skill-name> -g

# List available skills in this repository
npx skills add Jbmanllr/skills --list
```

## Available Skills

### Public Skills

| Skill | Description |
| --- | --- |
| _Pre-release_ | Public skills will be listed here once `metadata.internal: true` is removed |

### Pre-Release / Internal Skills (`metadata.internal: true`)

| Skill | Description |
| --- | --- |
| `skill-audit` | Deterministic skill auditing, pre-commit regression checks, installed catalog health audits, and local triage playbook powered by `skill-doctor` |
| `author-skill` | Four-gesture workflow for authoring harness- and agent-agnostic skills (RED failure gate, Open 5-Key draft, `skill-doctor`, behavioral spot-check) |

## `skill-doctor` Quickstart

Zero-LLM, zero-network-by-default static linter and catalog auditor (Node `>= 22.20.0`, single runtime dependency: `yaml`):

```bash
npm install

# Full repository validation (30 atomic rules across 6 areas, 0-100 score)
npm run validate
npm run doctor -- --verbose

# Pre-commit regression check (git-changed skills only)
npm run doctor:changed

# Read-only health audit of installed local skill catalogs (budgets, duplicates, BM25/Jaccard collisions)
npm run doctor:catalog

# Inspect rule contracts, primary sources, and false-positive traps
npm run doctor -- rules list
npm run doctor -- rules explain security/unicode-trojan-bidi

# Scaffold a new flat depth-1 Open 5-Key skill
npm run new-skill -- <skill-name> --internal --references

# Typecheck, adversarial rule tests, and docs/RULES.md sync check
npm run typecheck && npm test && npm run docs:check
```

## Repository Layout

```text
├── AGENTS.md                   # Canonical agent contract (CLAUDE.md includes @AGENTS.md)
├── CONTRIBUTING.md             # 4-gesture authoring workflow & cross-harness portability limits
├── GLOSSARY.md                 # Shared domain vocabulary aligned with ../llm-eval
├── .out-of-scope/              # Recorded design rejections (vendor manifests, dialect maps, LLM evals)
├── docs/
│   ├── adr/                    # Architecture Decision Records
│   ├── HOW-TO-WRITE-A-RULE.md  # Rule contract & false-positive discipline
│   └── RULES.md                # Auto-generated 30-rule catalog (verified in CI)
├── scripts/                    # validate-skills.mjs, new-skill.ts, sync-rules-doc.ts
├── tools/skill-doctor/         # Deterministic Node 22 TypeScript linter, monotonic fixer, reporters & tests
└── skills/
    └── <skill-name>/           # Flat depth-1 skills (SKILL.md + optional references/, scripts/, assets/)
```

## Authoring & Validation

See [CONTRIBUTING.md](CONTRIBUTING.md) for the four-gesture authoring workflow, Open 5-Key frontmatter contract, verified cross-harness limits, `skills.sh.json` groupings, and how `skills.sh` indexing works.

## License

[MIT](LICENSE)
