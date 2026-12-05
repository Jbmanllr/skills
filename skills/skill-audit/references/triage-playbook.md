# Local Triage Playbook (`skill-doctor`)

Execute this five-phase loop for full local cleanup or catalog hygiene passes. Edit only repository files in the working tree; never commit or open pull requests.

## Phase 1 — Scan

Run a verbose scan for the requested surface:

- Repository cleanup: `npx --yes @jbmanllr/skill-doctor --verbose`
- Pre-commit regression: `npx --yes @jbmanllr/skill-doctor --scope changed --verbose`
- Installed catalog audit (read-only): `npx --yes @jbmanllr/skill-doctor --catalog --verbose`

Record the initial overall score, per-area scores, and error/warning counts.

## Phase 2 — Filter

Group findings into four buckets before touching any file:

1. **Security (`security/*`)** — inspect manually first; **autofix is permanently forbidden** (`autofix: never`).
2. **Blocking repo errors (`spec/*`, `portability/*`, `structure/*`, `scripts/*`)** — deterministic parser breaks, broken links, Gate 0 coverage issues, or harness lock-in.
3. **Catalog health (`catalog/*`)** — duplicates (identical copy vs divergent content), >50 model-invoked pressure, per-harness budget overflows, Jaccard/BM25 collisions.
4. **Suspected false positives** — verify with `npx --yes @jbmanllr/skill-doctor rules explain <rule-id>` before suppressing or fixing a rule.

## Phase 3 — Triage

- For every `security/*` finding, inspect the exact file and line (including hidden dotfiles, `references/`, PNG/JPEG/GIF metadata, SVG markup, and Unicode codepoints). Never delete evidence silently; report malicious or suspicious third-party bundles immediately.
- For `portability/no-harness-lock-in`, replace vendor tool names, body macros, and model slugs with capability-neutral verbs (*read the file*, *ask the user in plain text*, *run the command*, *spawn fresh-context subagents if supported, otherwise run sequentially*).
- For `catalog/budget-overflow` on installed catalogs (>50 model-invoked skills or over budget), leave third-party `SKILL.md` files untouched and reduce active load via local harness overrides (per-harness skill override or exclude settings), starting from the largest rarely-used active entries reported by `--catalog`.

## Phase 4 — Fix (In-Memory Monotonic Boundary)

1. Preview mechanical fixes first:
   ```bash
   npx --yes @jbmanllr/skill-doctor --fix --dry-run
   ```
2. Apply safe monotonic fixes (BOM strip, CRLF -> LF, verified Windows backslashes -> POSIX slashes; evaluated in memory before writing, never follows symlinks or invalid UTF-8):
   ```bash
   npx --yes @jbmanllr/skill-doctor --fix
   ```
3. Only pass `--unsafe` (`npx --yes @jbmanllr/skill-doctor --fix --unsafe`) when explicitly fixing missing executable bits on scripts.
4. Fix all remaining non-auto-fixable errors manually in the working tree.

## Phase 5 — Validate

Re-run the full verification loop until zero blocking errors remain across the evaluated scope:

```bash
npx --yes @jbmanllr/skill-doctor --verbose
```

*(Inside repositories with typecheck/test suites, run those checks as well.)*

Report the before/after scores, fixed findings, any manual security findings requiring review, and any remaining warnings.
