---
name: author-skill
description: "Author or refactor strictly harness- and agent-agnostic Agent Skills conforming to the Open 5-Key Core and cross-harness portability limits. Use when creating a new skill, refactoring an existing skill to remove vendor lock-in, preparing a skill for distribution, or handing off a skill for behavioral evaluation or offline Docker Gate 1 scanning."
license: MIT
compatibility: Requires Node.js >= 22.20.0 (runs @jbmanllr/skill-doctor CLI via npx or a local repository script)
metadata:
  suite: "skill-authoring"
---

# Author a Harness-Agnostic Skill

Build concise, self-contained Agent Skills that work cleanly across every `agentskills.io`-compatible agent without vendor lock-in.

## Step 1 — Confirm a Real RED Failure

Start from an observed agent failure (missed step, repeated mistake, domain quirk, or missing contract); never one-shot generate a skill speculatively. Confirm no existing sibling skill already owns the job — improve or disambiguate an existing skill rather than adding a rival that silently steals triggers.

**Done when:** you can state in one sentence the observed failure, the exact trigger contexts where the skill should activate, and why no existing sibling skill owns it.

## Step 2 — Scaffold and Draft (Open 5-Key Core + Neutral Prose)

1. Load and follow the `writing-for-agents` skill if installed, and consult [references/portability-checklist.md](references/portability-checklist.md) for verified cross-harness ceilings and neutral wording rules.
2. Scaffold at flat depth 1 (`skills/<name>/SKILL.md`) using `skill-doctor`:
   ```bash
   npx --yes @jbmanllr/skill-doctor init <skill-name> [--internal] [--references] [--scripts] [--assets]
   ```
   *(Inside the authoring repository checkout, `npm run new-skill -- <skill-name>` invokes the same scaffolder.)*
3. Keep YAML frontmatter strictly within the **Open 5-Key Core**: `name`, `description`, `license`, `compatibility`, and flat string-to-string `metadata` (use quoted `metadata.internal: "true"` to hide WIP or repo-internal skills from default `npx skills add` discovery). Omit `allowed-tools`, vendor frontmatter extensions, and vendor sidecars.
4. Write `description` as a pure discovery pointer (*what* the skill does and *when* to trigger it), never a step-by-step workflow summary: front-load core trigger terms in the opening `60–220` characters, keep negative triggers concise so rival keywords do not pollute lexical retrieval, omit `<` and `>`, and stay within `1,024` Unicode codepoints and `1,024` UTF-16 code units.
5. Write the body in **capability-neutral verbs** (*read the file*, *ask the user in plain text*, *run the command*, *load the `<name>` skill if installed*). If the skill delegates to subagents, require a **fresh context window** and define a **sequential single-agent fallback**.
6. Target `< 200` lines (hard ceilings `<= 500` lines and `<= 24 KB`). Push branch-only material into `references/` one level deep and deterministic helpers into `scripts/` (zero-dependency Node 22 or POSIX `sh` with `--help` and non-interactive execution).
7. Match wording to failure type: use positive output contracts for shaping, crisp scope guardrails for discipline, and checkable `Done when:` commands or paths. Avoid weak conditional hedges, never cache volatile repository state in prose, and invoke bundled scripts explicitly via their interpreter (such as `node` or `sh`).

**Done when:** every `[TODO:]` placeholder is replaced, every bundled resource is linked from `SKILL.md`, and the repository catalog index (`README.md`, plus `skills.sh.json` if present) is updated for any public skill.

## Step 3 — Deterministic Gate (< 1 s)

Run `skill-doctor` on changed skills and resolve every blocking error:

```bash
npx --yes @jbmanllr/skill-doctor --scope changed --verbose
```

*(Inside the authoring repository checkout, also run `npm run typecheck && npm run build && npm test && npm run docs:check`.)*

Never auto-fix `security/*` findings. Confirm every changed file (including `references/` and `scripts/`) passes with zero blocking errors.

**Done when:** `skill-doctor` reports 0 errors on the changed scope and repository checks pass.

## Step 4 — Behavioral Spot-Check and Evaluation Handoff

1. Test **3–5 realistic prompts** with and without the skill (including at least one near-miss prompt that should not trigger) and read the full transcripts: confirm `SKILL.md` actually loaded before blaming body prose for a null result, and verify the whole end-to-end workflow outcome rather than isolated constraints.
2. For discipline rules or contested phrasing, pressure-test under realistic shortcut incentives or micro-test variants across `k >= 5` fresh-context runs against a no-guidance control (inspecting flagged outputs manually and treating shape variance as a signal).
3. For complex or risky skills, run clean-room **Independent Forward-Testing**: if the host supports subagents, spawn a fresh-context subagent with only the realistic prompt, the skill, and minimal raw fixtures (never the expected answer); otherwise execute the same clean check sequentially in a fresh session. Verify observable outcomes and invariants rather than matching prose substrings.
4. For formal multi-arm behavioral evaluation (`Absent` / `Available` / `Forced`), statistical inference, sealed holdouts, or offline `--network=none` Docker Gate 1 security scanning (plus planned `v0.2` Gate 3 dynamic sandboxing), read [references/llm-eval-handoff.md](references/llm-eval-handoff.md) and hand off cleanly to `Jbmanllr/llm-eval` without placing evaluation suites inside the skill bundle.

**Done when:** transcripts confirm the skill fixes the original RED failure without over-triggering on near-miss prompts, and high-stakes skills follow the behavioral evaluation handoff.
