# Skills

[![skills.sh](https://skills.sh/b/Jbmanllr/skills)](https://skills.sh/Jbmanllr/skills)

Personal collection of reusable [Agent Skills](https://agentskills.io) compatible with [skills.sh](https://skills.sh), Claude Code, Cursor, Codex, OpenCode, and other Agent Skills-compatible tools.

## Install

Install all skills or pick specific ones using the [`skills` CLI](https://github.com/vercel-labs/skills):

```bash
# Interactive install (choose skills and target agents)
npx skills add Jbmanllr/skills

# Install a single skill globally
npx skills add Jbmanllr/skills --skill <skill-name> -g

# List available skills in this repository
npx skills add Jbmanllr/skills --list
```

## Available Skills

<!-- Add skills here as you publish them -->

| Skill | Description |
| ----- | ----------- |
| _Coming soon_ | Add your first skill under `skills/<skill-name>/SKILL.md` |

## Repository Layout

```text
skills/
└── <skill-name>/
    ├── SKILL.md        # Required: YAML frontmatter + instructions (< 500 lines)
    ├── references/     # Optional: on-demand reference docs
    ├── scripts/        # Optional: executable helper scripts
    └── assets/         # Optional: templates, schemas, static files
```

You can also group skills by category up to two levels deep (e.g. `skills/<category>/<skill-name>/SKILL.md`).

## Authoring & Validation

See [CONTRIBUTING.md](CONTRIBUTING.md) for frontmatter requirements, progressive disclosure guidelines, `skills.sh.json` grouping, and how `skills.sh` indexing works.

```bash
npm install
npm run validate
npm test
```

## License

[MIT](LICENSE)
