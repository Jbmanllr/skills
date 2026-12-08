---
name: skill-audit
description: "Audit Agent Skills for spec compliance, harness portability, catalog budget pressure, trigger collisions, script hygiene, and static Gate 0 security using skill-doctor. Use after editing skills, before committing skill changes, when auditing an installed skill catalog, or when running a local skill triage pass."
license: MIT
compatibility: Requires Node.js >= 22.20.0 (runs @jbmanllr/skill-doctor CLI via npx or a local repository script)
metadata:
  suite: "skill-authoring"
---

# Skill Audit (`skill-doctor`)

Scans Agent Skills deterministically (zero LLM calls, zero default network egress) and outputs a 0–100 health score across 6 areas: `spec`, `portability`, `structure`, `catalog`, `scripts`, and `security`.

*(Commands below invoke `npx --yes @jbmanllr/skill-doctor`; when working inside a repository that defines a local `doctor` script, `npm run doctor -- ...` invokes the same CLI.)*

## After Editing a Skill (Pre-Commit Regression Check)

Run the changed-scope gate and verify zero blocking errors across changed skills, bilateral trigger collisions, and catalog/config invariants before committing:

```bash
npx --yes @jbmanllr/skill-doctor --scope changed --verbose
```

Fix every blocking error before committing. Pass `--base <git-ref>` to compare against an explicit commit or branch.

## Full Repository Audit

Scan all skills in the current repository and address findings by severity — errors first, then warnings:

```bash
npx --yes @jbmanllr/skill-doctor --verbose
```

Add `--target copilot-cli` when enforcing strict 1,024 UTF-16 code-unit limits.

## Installed Catalog Health Audit (Read-Only)

Audit installed local skill roots for per-harness catalog budget pressure, cross-root duplicates, and Jaccard/BM25 trigger collisions without modifying external skills:

```bash
npx --yes @jbmanllr/skill-doctor --catalog --verbose
```

Pass `--roots <dir1,dir2>` to audit specific directories, or `--context-tokens <n>` to simulate a different context window.

## Full Local Triage Workflow

When asked for a full cleanup or triage pass (not just a regression check), read [references/triage-playbook.md](references/triage-playbook.md) and execute every phase in order (`scan`, `filter`, `triage`, `fix`, `validate`).

Hard triage boundaries:
- Edit only the repository working tree; never commit, push, or open pull requests automatically.
- Never auto-fix `security/*` findings — inspect and remediate them manually to preserve forensic evidence.
- Never modify globally installed third-party skills; tune local activation through harness settings instead.

## Explaining Rules and Managing Baselines

When investigating a specific rule, checking false-positive traps, configuring structured baselines, or exporting clean JSON/SARIF reports, read [references/explain-and-config.md](references/explain-and-config.md).

## Static-Gate Boundary

`skill-doctor` is a **Gate 0 static and catalog-hygiene scanner**. A 100/100 score does not prove behavioral *Skill Lift* and does not guarantee immunity to semantic router-steering injections. For behavioral multi-arm evaluation (`Absent` / `Available` / `Forced`) and offline `--network=none` Docker Gate 1 security scanning (plus planned `v0.2` Gate 3 dynamic sandboxing), hand off to a dedicated behavioral evaluation harness (such as `Jbmanllr/llm-eval`).
