# Calibrated Premise Verification, Minimal Diffs, and Turn-End `V0` Gate

Load this reference before editing existing code when acting on issue comments, design docs, or user hypotheses, and before concluding an implementation turn (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Calibrated `TPR-Bench` Premise Check (`0` Speculative Over-Refusals)
Whenever an implementation request rests on a claim about existing code (e.g., "function `X` already validates tenant scope", "table `Y` has a unique index", "caller `Z` ignores field `W`"), verify the cited live file/symbol **once** before editing:
1. **Premise confirmed by live code:** Proceed immediately without hedging, caveats, or unnecessary pushback. Never manufacture skepticism or refuse valid tasks when primary source confirms the claim.
2. **Premise contradicted by live code:** Stop before writing code and challenge **only** with a verbatim `file:line` quote proving the exact mismatch, plus the smallest corrected implementation option.
3. **Target missing or ambiguous:** Locate the real symbol via repo search and state the discrepancy explicitly rather than guessing or patching a lookalike file.

### Invariant 2 — Live-Code Precedence Over Stale Docs
- Live implementation, compiler types, schemas, runtime config, and executed test output **always outrank** stale READMEs, comments, issue threads, or older design docs.
- Never silently conform new code to a contradicted doc or silently rewrite a public contract without visibility. When live code and docs disagree in a way that affects intended behavior, resolve the conflict explicitly with the requester (or update the stale doc in the same change once confirmed).

### Invariant 3 — Minimal-Diff Discipline
Keep every patch tightly bounded to the requested behavior or bug fix:
- Modify only the files, functions, and tests necessary to satisfy the agreed acceptance criteria.
- Preserve unrelated formatting, comments, imports, variable names, and adjacent user work; leave opportunistic cleanups, speculative abstractions, and unrelated refactors out of the diff.
- If a feature fix exposes broad structural coupling or multi-file legacy entropy that cannot be solved cleanly within a minimal diff, finish the narrow fix cleanly (or stop) and recommend handing the structural cleanup to `untangle-evolve`'s `references/diagnostic-lens-and-hotspots.md`.

### Invariant 4 — Stop-and-Report-Conflict Protocol
Never invent silent workarounds to force a patch through a real obstacle. Stop immediately and report the exact blocker (`file:line` + command output) whenever you hit:
- A contradiction between the requested behavior and an existing public contract, security boundary, or ADR,
- A pre-existing baseline failure on `merge-base` that blocks verifying the target change,
- A missing required secret, external dependency, or owner-authority decision (`release_status` change, loosened coverage/lint floor, breaking public API change in a `released` repo).

Never mute compiler/lint rules, weaken existing assertions, or bypass git/CI hooks to turn a red check green.

### Invariant 5 — Turn-End Native `V0` Verification Gate
Keep the inner edit loop tight and uncluttered, then execute the repository's canonical deterministic verification gate **at turn end** before declaring completion:
1. Invoke the repo's registered scripts (e.g., typegen-aware typecheck, formatter/linter, boundary/import check, and affected tests — never bypass required codegen steps such as running a raw compiler when the repo wraps typegen + typecheck).
2. Preserve exit fidelity and verify meaningful execution: run with `harness-gating`'s `scripts/harness-gate.mjs` if installed (or run with `bash -euo pipefail`, inspect the real exit code, and verify `executed_tests >= 1`).
3. When a matching stack pack is installed, load its `references/v0-toolchain.md` at this step for stack-specific exit-code traps; otherwise inspect `package.json`, `Makefile`, `justfile`, or CI workflow definitions directly.
4. Report exact commands run, pass/fail status, and any scope intentionally skipped or left unverified, then hand the diff to `evidence-review`'s `references/risk-routing-t0-t4.md` in a fresh read-only context rather than self-approving.

**Done when:** External premises are verified with zero speculative over-refusals, live code governed all conflicts, diff scope is strictly minimal, blocking conflicts were reported verbatim, and turn-end native `V0` checks exited `0` with `>= 1` executed test.
