# Local Triage Playbook (`skill-doctor`)

Execute the branch that matches the requested audit mode:

- **Read-only installed-catalog audit (`--catalog` / `--mode catalog`):** Run **Phases 1–3 only**, then **stop and report**. Never modify globally installed or third-party skill files, and never continue into Phases 4–5.
- **Authorized repository cleanup (`--mode repo`):** Run **Phases 1–5** in order. Edit only repository files in the working tree; never commit or open pull requests.

## Phase 1 — Scan

Run a verbose scan for the requested surface:

- Repository cleanup (`--mode repo`): `npx --yes @jbmanllr/skill-doctor [--root <dir>] --verbose`
- Pre-commit regression (`--mode repo`): `npx --yes @jbmanllr/skill-doctor [--root <dir>] --scope changed [--base <git-ref>] --verbose`
- Installed catalog audit (read-only `--mode catalog`): `npx --yes @jbmanllr/skill-doctor --catalog [--roots <dir1,dir2>] --verbose`

Record the initial overall score, per-area scores, error/warning counts, and the exact `--root`, `--scope`, `--base`, or `--target` flags used so later repo-mode phases stay on the same scope. Check non-zero exit codes before triaging: `1` = blocking error diagnostics, `64` = CLI usage error, `78` = config, missing or non-directory `--root`/`--roots`, invalid `--base` ref, or baseline error.

## Phase 2 — Filter

Group findings into four buckets before touching any file:

1. **Security (`security/*`)** — inspect manually first; **autofix is permanently forbidden** (`autofix: never`).
2. **Blocking repo errors (`spec/*`, `portability/*`, `structure/*`, `scripts/*`)** — deterministic parser breaks, broken links, Gate 0 coverage issues, or harness lock-in.
3. **Catalog health (`catalog/*`)** — duplicates (identical copy vs divergent content), >50 model-invoked pressure, per-harness budget overflows, Jaccard/BM25 collisions.
4. **Suspected false positives** — verify with `npx --yes @jbmanllr/skill-doctor rules explain <rule-id>` before suppressing or fixing a rule.

## Phase 3 — Triage and Report

- For every `security/*` finding, inspect the exact file and line (including hidden dotfiles, `references/`, PNG/JPEG/GIF metadata, SVG markup, and Unicode codepoints). Never delete evidence silently; report malicious or suspicious third-party bundles immediately.
- For `portability/no-harness-lock-in`, replace vendor tool names, body macros, and model slugs with capability-neutral verbs (*read the file*, *ask the user in plain text*, *run the command*, *spawn fresh-context subagents if supported, otherwise run sequentially*).
- For `catalog/duplicate-name`, check whether duplicates are identical full-bundle copies or divergent versions, and watch for precedence inversions (Claude Code prioritizes `Personal > Project`; Cline prioritizes `remote > global > project`).
- For `catalog/trigger-collision` (Jaccard `> 0.40` or BM25 margin `< 0.15`; same-job sibling theft can cost `-19.9 pp`), disable the redundant installed sibling locally or rewrite repo `description` fields to front-load distinctive opening `60–220` characters without polluting lexical retrieval with rival negation keywords.
- For `catalog/budget-overflow` (`<= 50` active heuristic, `<= 32` for Copilot CLI full descriptions, Zed `50 KB`), leave third-party `SKILL.md` files untouched and trim active load from the largest rarely-used entries reported by `--catalog` using harness-local controls: Claude Code `skillOverrides` or `/skill-doctor`, Antigravity `skills.json` `exclude`/`include_only` (literal paths only — no `~` or wildcards), Codex `[[skills.config]]` or `-c skills.bundled.enabled=false`, Gemini CLI `/skills disable <name>`, OpenCode `opencode.jsonc` `permissions`, or Hermes `skills.disabled`.

### Stop Gate — Read-Only Installed-Catalog Audits End Here

If you started with `--catalog` / `--mode catalog`, **stop after Phase 3**. Deliver the read-only catalog report (scores, per-harness budget utilization, duplicates, trigger collisions, security alerts, and recommended harness-local visibility controls) and **do not run Phases 4–5**.

## Phase 4 — Fix (Authorized Repository Cleanup Only — In-Memory Monotonic Boundary)

Run Phases 4–5 **only** for authorized `--mode repo` working-tree cleanups. `--fix` is forbidden in `--mode catalog` (exit `64`), respects `--scope changed`, verifies canonical path containment inside the repository root (never following symlinks or mutating invalid UTF-8), evaluates every edit in memory before writing, and commits changes only when aggregate `(errors, warnings)` strictly decreases.

Carry the exact `--root <dir>` and `--scope <full|changed>` (plus `--base <git-ref>` if supplied) flags from Phase 1 into every preview and apply command below:

1. Preview mechanical fixes first (add `--format json` to inspect exact per-file `fixSummary.changes` before/after previews):
   ```bash
   npx --yes @jbmanllr/skill-doctor [--root <dir>] [--scope <full|changed>] --fix --dry-run
   ```
2. Apply safe monotonic fixes (BOM strip, CRLF -> LF, verified Windows backslashes -> POSIX slashes on flagged lines):
   ```bash
   npx --yes @jbmanllr/skill-doctor [--root <dir>] [--scope <full|changed>] --fix
   ```
3. Only pass `--unsafe` (`npx --yes @jbmanllr/skill-doctor [--root <dir>] [--scope <full|changed>] --fix --unsafe`) when explicitly fixing missing executable bits on shebang scripts (sets `0o755` and stages `git update-index --chmod=+x` on tracked scripts).
4. Fix all remaining non-auto-fixable errors manually in the repository working tree.

## Phase 5 — Validate (Authorized Repository Cleanup Only)

Re-run the verification scan with the **same `--root`, `--scope`, `--base`, and `--target` flags** used in Phase 1 until zero blocking errors remain across the evaluated scope:

```bash
npx --yes @jbmanllr/skill-doctor [--root <dir>] [--scope <full|changed>] --verbose
```

*(Inside repositories with typecheck/test suites, run those checks as well.)*

Report the before/after scores, fixed findings, any manual security findings requiring review, and any remaining warnings.

## Static Gate 0 Limits

A clean `100/100` scan does not cover:
- OCR or pixel-level image steganography (beyond structural and metadata chunk inspection).
- Semantic prompt injection or subtle CORSA router manipulation that avoids explicit steering phrases.
- Plain destructive shell commands outside remote download-pipe and oversight-bypass heuristics.
- Packed, obfuscated, or dynamically fetched runtime payloads (hand off to offline `--network=none` Docker Gate 1 and planned `v0.2` Gate 3 in `Jbmanllr/llm-eval`).
