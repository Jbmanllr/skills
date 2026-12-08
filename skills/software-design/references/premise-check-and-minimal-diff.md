# Calibrated Premise Verification, Minimal Diffs, and Stage-by-Stage `V0` Gate

Load this reference before editing existing code when acting on issue comments, design docs, or user hypotheses, and before concluding an implementation turn (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Calibrated `TPR-Bench` Premise Check (Honest Over-Refusal Trade-Off)
Premise verification protects against false claims about existing code, but over-skepticism imposes a real false-refusal cost on true premises (in Sun et al.'s TPR-Bench evaluation of 125 paired scenarios across 64 Python repositories, targeted premise-check prompts improved false-claim repair while reducing action on true claims by 5–12 percentage points). Treat minimizing speculative over-refusals as a calibration goal — never an assumed zero-cost guarantee:
1. **Verify with the minimal sufficient evidence set:** Check cited claims about existing code (e.g., "function `X` validates tenant scope", "table `Y` has a unique index", "provider `Z` is active") using the smallest evidence chain that actually proves or disproves the claim — a file span, a config + call-site pair, a command + result, or a scoped search showing absence (do not require a single verbatim line when absence or multi-site wiring is the proof).
2. **Distinguish current facts from intended target requirements:** Do not refuse a spec-directed bug fix or owner-approved contract change merely because current buggy code disagrees with the desired behavior.
3. **Act cleanly on the result:** Proceed immediately without hedging when live evidence confirms the premise. Stop before editing and report the exact evidence chain plus the smallest corrected option when a factual claim is disproved or an authoritative contract conflicts.
4. **Target missing or ambiguous:** Locate the real symbol via repo search and state the discrepancy explicitly rather than patching a lookalike file.

### Invariant 2 — Live-Code Precedence and Controlling Contracts
- For **what the system currently does**, live implementation, compiler types, schemas, runtime config, and executed test output outrank stale READMEs, comments, issue threads, or older design docs.
- For **what the system must do**, verify upstream spec/ADR `artifact_revision`, `approval_status` (`APPROVED` or `APPROVED_LOCAL_TWO_WAY` vs `PENDING_H1_APPROVAL` / `REVISIONS_REQUIRED` / `BLOCKED_UNGROUNDED`), and named `H1` owners before implementing one-way-door changes.
- When live code and a controlling contract/spec disagree in a way that changes the outcome, resolve the conflict explicitly with both sources rather than silently conforming to stale prose or silently blessing buggy behavior.

### Invariant 3 — Minimal-Diff Discipline
Keep every patch tightly bounded to the requested behavior or bug fix:
- Modify only the files, functions, and tests necessary to satisfy the agreed acceptance criteria.
- Preserve unrelated formatting, comments, imports, variable names, and adjacent user work; leave opportunistic cleanups, speculative abstractions, and unrelated refactors out of the diff.
- If a feature fix exposes broad structural coupling or multi-file legacy entropy that cannot be solved cleanly within a minimal diff, finish the narrow fix cleanly (or stop) and recommend handing structural cleanup to `untangle-evolve`'s `references/diagnostic-lens-and-hotspots.md` if installed; otherwise log a separate follow-up refactoring issue.

### Invariant 4 — Stop-and-Report-Conflict Protocol
Never invent silent workarounds to force a patch through a real obstacle. Stop immediately and report the exact blocker (evidence chain + command output) whenever you hit:
- An unapproved one-way-door ADR or a `REVISIONS_REQUIRED` / `BLOCKED_UNGROUNDED` upstream spec,
- A contradiction between the requested behavior and an existing public contract, security boundary, or approved ADR,
- A pre-existing baseline failure on `merge-base` that blocks verifying the target change,
- A missing required secret, external dependency, or `H1` owner-authority decision (`release_status` change, loosened coverage/lint floor, breaking public API change in a `released` repo).

Never mute compiler/lint rules, weaken existing assertions, or bypass git/CI hooks to turn a red check green.

### Invariant 5 — Stage-by-Stage Native `V0` Verification Gate
Keep the inner edit loop tight, then execute the repository's canonical deterministic `V0` verification gate **at turn end** without masking failures or crediting unrelated tests:
1. **Run each required stage separately and capture its own exit status:** Invoke the repo's registered scripts (typegen-aware typecheck, formatter/linter, boundary/import check, targeted tests — never skipping required codegen). Never chain a required check inside an `&&` list where shell `errexit` exempts non-final failures (`false && echo ok; true` exits `0` under `bash -euo pipefail`!). On systems without Bash, use native argument-vector process execution with explicit status checks.
2. **Verify exact executed test identity (no unrelated green passes or silent skips):** Confirm the **exact test ID(s) / covering target** for the changed behavior actually executed and passed (`0` silent skips/filters on target tests — an unrelated green test satisfies `count >= 1` without proving the change!). For strictly static/type-only changes where no runtime test applies, run and report the repository's approved non-test verification gate.
3. **Tooling & stack slots:** Use `harness-gating`'s `scripts/harness-gate.mjs` (`--cmd`, `--parser`, `--min-tests`) if installed, and load the active stack pack's `references/v0-toolchain.md` for stack-specific exit-code and runner-skip traps; otherwise inspect `package.json`, `Makefile`, `justfile`, or CI workflow definitions and execute each stage directly.
4. **Emit Handoff Packet for fresh review:** Report exact commands run, per-stage exit codes, executed test IDs, and any scope skipped or left unverified, then hand the diff and Handoff Packet to `evidence-review`'s `references/risk-routing-t0-t4.md` in a fresh read-only context if installed; otherwise deliver the packet marked `PENDING_INDEPENDENT_REVIEW` rather than self-approving.

**Done when:** Upstream ADR revision/approval status and premises are verified with minimal sufficient evidence, live-vs-contract conflicts are resolved explicitly, diff scope is minimal, every required native `V0` stage exited `0` independently with exact executed test IDs verified, and the Handoff Packet is emitted for independent review.
