---
name: author-skill
description: "Create or revise a harness- and agent-agnostic Agent Skill using a four-gesture workflow: observe a real RED failure, draft a concise Open 5-Key SKILL.md, gate deterministically with skill-doctor, and spot-check behaviorally. Use when authoring a new skill or refactoring an existing skill for cross-harness portability."
license: MIT
compatibility: Requires Node.js >= 22.20.0
metadata:
  internal: true
---

# Author a Harness-Agnostic Skill

Build concise, self-contained Agent Skills that work cleanly across every `agentskills.io`-compatible agent without vendor lock-in.

## Step 1 — Confirm a Real RED Failure

Start from an observed agent failure (missed step, repeated mistake, domain quirk, or missing contract). Never one-shot generate a skill speculatively without a concrete failure to fix.

**Done when:** you can state in one sentence the observed failure and the exact trigger contexts where the skill should activate.

## Step 2 — Scaffold and Draft (Open 5-Key Core + Neutral Prose)

1. Load and follow the `writing-for-agents` skill if installed, and consult [references/portability-checklist.md](references/portability-checklist.md) for cross-harness ceilings and neutral wording rules.
2. Scaffold at flat depth 1 (`skills/<name>/SKILL.md`):
   ```bash
   npm run new-skill -- <skill-name> [--internal] [--references] [--scripts] [--assets]
   ```
3. Keep YAML frontmatter strictly within the **Open 5-Key Core**: `name`, `description`, `license`, `compatibility`, and flat `metadata` (plus boolean `metadata.internal: true` for WIP/internal skills). Omit harness-specific extensions and vendor sidecars.
4. Write `description` as a pure discovery pointer (*what* the skill does and *when* to trigger it), never a step-by-step workflow summary; avoid `<` and `>` and keep `<= 1,021` codepoints / `<= 1,024` UTF-16 units.
5. Write the body in **capability-neutral verbs** (*read the file*, *ask the user in plain text*, *run the command*, *load the `<name>` skill if installed*). If the skill delegates to subagents, require a **fresh context window** and define a **sequential single-agent fallback**.
6. Target `< 200` lines (hard ceilings `<= 500` lines and `<= 24 KB`). Push branch-only material into `references/` one level deep and deterministic helpers into `scripts/` (zero-dependency Node 22 or POSIX `sh` with `--help` and non-interactive execution).

**Done when:** every `[TODO:]` placeholder is replaced, every bundled resource is linked from `SKILL.md`, and `README.md` (plus `skills.sh.json` if present) is updated for any public skill.

## Step 3 — Deterministic Gate (< 1 s)

Run the deterministic suite and resolve every error:

```bash
npm run doctor:changed -- --verbose
npm run typecheck && npm test
```

Never auto-fix `security/*` findings. Confirm `npm run docs:check` passes.

**Done when:** `skill-doctor` reports 0 errors and all tests pass.

## Step 4 — Behavioral Spot-Check and Handoff

1. Test **3–5 realistic prompts** with and without the skill (including at least one near-miss prompt that should not trigger) and read the full transcripts.
2. For complex or risky skills, run clean-room **Independent Forward-Testing**: if the host supports subagents, spawn a fresh-context subagent with only the realistic prompt, the skill, and minimal raw fixtures (never the expected answer); otherwise execute the same clean check sequentially in a fresh session. Verify observable outcomes and invariants rather than matching prose substrings.
3. For shared, high-stakes, or side-effecting skills requiring formal multi-arm lift (`Absent` / `Available` / `Forced`), statistical inference, or isolated Docker Gate 1 / Gate 3 security scanning, hand off to a dedicated behavioral evaluation harness (such as `Jbmanllr/llm-eval`).

**Done when:** transcripts confirm the skill fixes the original RED failure without over-triggering on near-miss prompts.
