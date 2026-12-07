---
name: software-design
description: "Build L4 software with deep modules, type-enforced invariants, functional core and imperative shell, typed errors, and minimal diffs. Use when implementing features, shaping module interfaces, or patching bugs."
license: MIT
compatibility: Language-agnostic pure prose workflow; relies on the repository's native compiler, typechecker, linter, and test entrypoints.
metadata:
  internal: "true"
  layer: "generalist"
  version: "0.1.0"
---

# `L4` Software Design and Disciplined Implementation

Shape deep modules with type-enforced invariants, keep domain rules pure behind thin imperative shells, ground edits in live code, and close with the repo's native `V0` gate.

## Top-Third Invariants

- **Deep modules & information hiding:** Maximize capability behind narrow interfaces (Ousterhout/Parnas); run the shallow-wrapper Deletion Test before adding any layer.
- **Parse, don't validate:** Parse untrusted boundary inputs once into constructive, branded, or discriminated types so illegal states are unrepresentable downstream.
- **Functional core, imperative shell & typed errors:** Keep domain rules deterministic and I/O-free; return explicit typed domain errors for expected outcomes, fail fast on faults, and never swallow errors into false-success defaults.
- **Live-code precedence & calibrated `TPR-Bench` premise check:** Verify external claims against live code once. Proceed immediately when confirmed (`0` speculative over-refusals); push back *only* with a verbatim contradicting `file:line` quote. Live code overrides stale docs.
- **Minimal-diff & stop-on-conflict:** Edit only what the contract requires; stop and report blocking conflicts rather than inventing silent workarounds.
- **Release-status switch (`pre-release` vs `released`):** Read `release_status` from `AGENTS.md` (default `released`). Replace shapes in place with zero shims in `pre-release`; keep feature edits additive and escalate multi-deploy migrations in `released`.
- **Turn-end native `V0` gate:** Run canonical typegen-aware typecheck, lint, boundary, and targeted test commands at turn end with unmasked exits and `>= 1` executed test.
- **Strict anti-self-review & anti-self-oracle boundary:** Never self-certify your diff or write post-hoc implementation-anchored tests. Hand off to `spec-tdd`, `harness-gating`, `evidence-review`, and `untangle-evolve`.
- **Fresh-context isolation & sequential fallback:** Run test-oracle, review, or multi-slice checks in a **fresh context window** (1 reference / `<= 5` invariants, zero peer debate). *Clean-reset sequential fallback:* without subagents, run each role after a clean session reset (never in-place compaction).

## Implementation Workflow

1. **Ground & premise-check:** Read base-ref `AGENTS.md`, `release_status`, specs/ADRs, and live callers; run [references/premise-check-and-minimal-diff.md](references/premise-check-and-minimal-diff.md) and stop on contradictions.
2. **Shape boundaries & types:** Check `.agents/skills/` and installed package docs for 1st-party skills, then the active stack design slot; apply Design It Twice and the Deletion Test via [references/deep-modules-and-types.md](references/deep-modules-and-types.md).
3. **Implement core & boundaries:** Pair test-first with `spec-tdd` (`RED -> GREEN`). Guard pure core, errors, concurrency, and runtime surfaces via [references/functional-core-and-errors.md](references/functional-core-and-errors.md) and migrations via [references/safe-feature-migrations.md](references/safe-feature-migrations.md).
4. **Turn-end `V0` gate & handoff:** Run native `V0` checks (via the active stack pack's `references/v0-toolchain.md` or `harness-gating`'s `scripts/harness-gate.mjs` if installed; fallback: `bash -euo pipefail` + `executed_tests >= 1`), then hand off to `evidence-review` in a fresh read-only context.

## Reference Routing (One per Branch)

| Branch / Trigger | Reference |
| :--- | :--- |
| Deep modules, Deletion Test, Design It Twice, constructive/branded types | [references/deep-modules-and-types.md](references/deep-modules-and-types.md) |
| Functional core / imperative shell, typed errors vs faults, locks, cancellation, regex, i18n/a11y/FFI | [references/functional-core-and-errors.md](references/functional-core-and-errors.md) |
| Calibrated `TPR-Bench` premise check, live-code precedence, minimal diff, stop-on-conflict, `V0` gate | [references/premise-check-and-minimal-diff.md](references/premise-check-and-minimal-diff.md) |
| `pre-release` zero-shim vs `released` additive/lock-safe migrations & legacy escalation | [references/safe-feature-migrations.md](references/safe-feature-migrations.md) |

## Handoffs and Optional Stack Slots

Load at most **one** matching stack pack (design idioms during build, `V0` toolchain at turn-end gate, Slot 5 only when triggered; fallback: inspect repo configs directly):

- **Stack slots:** `stack-typescript`, `stack-python`, `stack-go`, `stack-postgres-data`, `stack-web-ui`, `stack-rust`, or `stack-c-cpp` -> its `references/design-and-idioms.md` and its `references/v0-toolchain.md`; when triggered, `stack-postgres-data`'s `references/migrations-rls.md` (DB/RLS), `stack-web-ui`'s `references/a11y-rendering.md` (UI a11y), `stack-rust`'s `references/unsafe-ffi-formal.md` (Rust unsafe/FFI), or `stack-c-cpp`'s `references/unsafe-ffi-formal.md` (C/C++ FFI/UB).
- **Core peers:** `L1–L3` contracts -> `system-architect`'s `references/l3-boundaries-and-contracts.md`; Pack A oracles/debug -> `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` and `spec-tdd`'s `references/scientific-debugging.md`; CI/harnesses -> `harness-gating`'s `references/tiered-ci-and-economics.md` and `harness-gating`'s `scripts/harness-gate.mjs`; fresh read-only review -> `evidence-review`'s `references/risk-routing-t0-t4.md` and `evidence-review`'s `references/lens-l3-l4-arch-design.md`; legacy refactors/migrations -> `untangle-evolve`'s `references/diagnostic-lens-and-hotspots.md` and `untangle-evolve`'s `references/release-switch-and-expand-contract.md`.

## Done When

- External premises are verified against live code (`0` speculative over-refusals, `0` silent workarounds).
- Interfaces are deep, type-enforced, and strictly minimal in diff scope for the repo's `release_status`.
- Turn-end native `V0` checks pass with unmasked exits and `>= 1` executed test, and diff review is handed off to a fresh context.
