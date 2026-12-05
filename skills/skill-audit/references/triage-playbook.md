# Local Triage Playbook (`skill-doctor`)

Execute this five-phase loop for full local cleanup or catalog hygiene passes. Edit only repository files in the working tree; never commit or open pull requests.

## Phase 1 — Scan

Run a verbose scan for the requested surface:

- Repository cleanup: `npm run doctor -- --verbose`
- Pre-commit regression: `npm run doctor:changed -- --verbose`
- Installed catalog audit (read-only): `npm run doctor:catalog -- --verbose`

Record the initial overall score, per-area scores, and error/warning counts.

## Phase 2 — Filter

Group findings into four buckets before touching any file:

1. **Security (`security/*`)** — inspect manually first; **autofix is permanently forbidden** (`autofix: never`).
2. **Blocking repo errors (`spec/*`, `portability/*`, `structure/*`, `scripts/*`)** — deterministic parser breaks, broken links, or harness lock-in.
3. **Catalog health (`catalog/*`)** — duplicates, >50 model-invoked pressure, harness budget overflows, Jaccard/BM25 collisions.
4. **Suspected false positives** — verify with `npm run doctor -- rules explain <rule-id>` before suppressing or fixing a rule.

## Phase 3 — Triage

- For every `security/*` finding, inspect the exact file and line (including hidden dotfiles, PNG chunks, SVG markup, and Unicode codepoints). Never delete evidence silently; report malicious or suspicious third-party bundles immediately.
- For `portability/no-harness-lock-in`, replace vendor tool names, body macros, and model slugs with capability-neutral verbs (*read the file*, *ask the user in plain text*, *run the command*, *spawn fresh-context subagents if supported, otherwise run sequentially*).
- For `catalog/budget-overflow` on installed parks (>50 model-invoked skills or over budget), leave third-party `SKILL.md` files untouched and reduce active load via local harness overrides (per-harness skill override or exclude settings), starting from the largest rarely-used entries reported by `--mode catalog`.

## Phase 4 — Fix (Monotonic Boundary)

1. Preview mechanical fixes first:
   ```bash
   npm run doctor -- --fix --dry-run
   ```
2. Apply safe monotonic fixes (BOM strip, CRLF -> LF, verified Windows backslashes -> POSIX slashes):
   ```bash
   npm run doctor -- --fix
   ```
3. Only pass `--unsafe` (`npm run doctor -- --fix --unsafe`) when explicitly fixing missing executable bits on scripts.
4. Fix all remaining non-auto-fixable errors manually in the working tree.

## Phase 5 — Validate

Re-run the full verification loop until zero blocking errors remain and the health score matches or exceeds baseline:

```bash
npm run doctor -- --verbose
npm run typecheck && npm test
```

Report the before/after scores, fixed findings, any manual security findings requiring review, and any remaining warnings.
