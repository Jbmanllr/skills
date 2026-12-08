# Skills & `@jbmanllr/skill-doctor`

[![skills.sh](https://skills.sh/b/Jbmanllr/skills)](https://skills.sh/Jbmanllr/skills)

Strictly harness- and agent-agnostic [Agent Skills](https://agentskills.io) compatible with [skills.sh](https://skills.sh), Antigravity, Claude Code, Codex, Cursor/Grok Build, GitHub Copilot, Gemini CLI, OpenCode, Zed, and other Agent Skills-compatible tools — paired with **`@jbmanllr/skill-doctor`**, a standalone deterministic zero-LLM linter, scaffolder, and catalog health auditor.

> **Status:** `pre-release` — Behavioral multi-arm evaluation (`Absent` / `Available` / `Forced`), statistical inference, sealed holdouts, and offline Docker Gate 1 (`--network=none`) and Gate 3 (`isolated_sink`) dynamic scanning live exclusively in sibling repository `Jbmanllr/llm-eval` *(private, `pre-release`)*.

## Install Skills

Install all public skills or pick specific ones using the [`skills` CLI](https://github.com/vercel-labs/skills):

```bash
# Interactive install (choose skills and target agents)
npx skills add Jbmanllr/skills

# Install a single skill globally
npx skills add Jbmanllr/skills --skill skill-audit -g

# List available public skills in this repository
npx skills add Jbmanllr/skills --list
```

## Available Skills

### Public Skills

| Skill | Description |
| --- | --- |
| `author-skill` | Author or refactor strictly harness- and agent-agnostic Agent Skills conforming to the Open 5-Key Core and cross-harness portability limits |
| `skill-audit` | Deterministic skill auditing, pre-commit regression checks, installed catalog health audits, and local triage playbook powered by `skill-doctor` |

## `skill-doctor` Quickstart

Zero-LLM, zero-network-by-default static linter, scaffolder, and catalog auditor (Node `>= 22.20.0`, single runtime dependency: `yaml`):

```bash
# Standalone CLI (any skills repository, once published to npm)
npx --yes @jbmanllr/skill-doctor --verbose
npx --yes @jbmanllr/skill-doctor --scope changed --verbose
npx --yes @jbmanllr/skill-doctor --catalog --verbose
npx --yes @jbmanllr/skill-doctor init <skill-name> --references
npx --yes @jbmanllr/skill-doctor rules list
npx --yes @jbmanllr/skill-doctor rules explain security/unicode-trojan-bidi
```

Inside a local checkout of this repository:

```bash
npm install
npm run build

# Full repository validation (30 rules across 6 areas, 0-100 static score; does not certify behavioral Skill Lift or semantic security — see SECURITY.md)
npm run validate
npm run doctor -- --verbose

# Clean machine-readable JSON on stdout (omit npm banner with --silent or invoke dist/cli.js directly)
npm run --silent doctor -- --format json
node dist/cli.js --format json

# Pre-commit / branch regression check
npm run doctor:changed

# Read-only health audit of installed local skill catalogs (per-harness budgets, duplicates, BM25/Jaccard collisions)
npm run doctor:catalog

# Scaffold a new flat depth-1 Open 5-Key skill
npm run new-skill -- <skill-name> --internal --references

# Fast inner-loop (~2 s): full skill-doctor lint, rules/README/xref contract checks, dogfood static scanners, and strict typecheck
npm run check:fast

# Full validation: typecheck, build, cross-platform tests, rules/README/xref contract checks, and dogfood static scanners
npm run typecheck && npm run build && npm test && npm run docs:check && npm run check:dogfood
```

## Repository Layout

```text
├── .nvmrc                      # Pinned Node.js major version (22)
├── AGENTS.md                   # Canonical agent contract (CLAUDE.md includes @AGENTS.md)
├── CODING_STANDARDS.md         # Non-mechanical code, script & test review standards
├── CONTRIBUTING.md             # 4-gesture authoring workflow, cross-harness limits & skills.sh indexing
├── GLOSSARY.md                 # Shared domain vocabulary aligned with ../llm-eval
├── SECURITY.md                 # Gate 0 security scope & vulnerability reporting
├── .out-of-scope/              # Recorded design rejections (vendor manifests, dialect maps, LLM evals)
├── docs/
│   ├── adr/                    # Architecture Decision Records (incl. Gate 0 accord/divergence table)
│   ├── engineering-wiki/
│   │   └── _protocol/          # Multi-agent engineering research wiki protocol & read-only validator
│   ├── research/               # Primary-source research archive (entry point: docs/research/README.md)
│   ├── HOW-TO-WRITE-A-RULE.md  # Rule contract & false-positive discipline
│   └── RULES.md                # Auto-generated 30-rule catalog (verified in CI)
├── scripts/                    # build.mjs, run-tests.mjs, validate-skills.mjs, new-skill.ts, sync-rules-doc.ts,
│   │                           # check-dogfood.mjs, check-xref-contracts.ts, xref-allowlist.json
│   └── tests/                  # Cross-OS public-seam tests for bundled skill scripts and repo tooling
├── tools/skill-doctor/         # Deterministic Node 22 TypeScript linter, in-memory monotonic fixer, reporters & tests
└── skills/                     # 2 public skills below + 16 internal (metadata.internal: "true") WIP skills across
    │                           # software-engineering, software-testing, and stack-packs
    ├── author-skill/           # Public skill: harness-agnostic authoring workflow + llm-eval handoff guide
    └── skill-audit/            # Public skill: skill-doctor audit & local triage playbook
```

## Authoring, Grouping & `skills.sh` Indexing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the four-gesture authoring workflow, Open 5-Key frontmatter contract, verified cross-harness limits, `skills.sh.json` groupings, and how `skills.sh` indexing works.

## License

[MIT](LICENSE)
