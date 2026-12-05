# Out of Scope: Harness Dialect Maps, Stacked Preambles, and `models.json`

This repository does **not** author skills in one harness's tool dialect with per-harness `references/*-tools.md` translation tables, stacked H1 platform preambles, `SessionStart` routing hooks, or vendor `models.json` override sheets.

## Why

1. **Dialect tax:** Translating a Claude- or Cursor-first skill at runtime forces every other harness to load 5–33 KB mapping sheets and stacked preambles on every session, burning context budget and relying on error-prone runtime translation.
2. **Model churn:** Hardcoding vendor model aliases and reasoning-effort schemas breaks on harnesses with incompatible model parameters (e.g., Antigravity tiers, Vibe, Copilot).
3. **Simpler alternative:** Author every skill in **capability-neutral verbs** (*read the file*, *ask the user in plain text*, *run the command*, *spawn fresh-context subagents if supported, otherwise run sequentially*) and inherit the user's active session model.
