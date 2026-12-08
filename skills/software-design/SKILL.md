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

Shape deep `L4` modules with runtime-enforced boundary invariants, pure domain logic + write-time commit invariants, grounded minimal diffs, and stage-by-stage `V0` checks. (`V0` = repo static/test gates; `H1` = human owners.)

## Top-Third Invariants

- **Fail-closed ADR & `policy_source` gate:** Pin **`policy_source` to `origin/<base>` tip** on PRs (explicit local base ref if no remote — NEVER `merge-base` for policy). When an ADR/RFC governs work, **ONLY `APPROVED` or `APPROVED_LOCAL_TWO_WAY`** (bound to current `artifact_revision`, fresh `evaluated_repo_sha`, empty `open_h1_owners`) permits L4 edits; **fail closed** on `DRAFT`, `PENDING_INDEPENDENT_EVALUATION`, `PENDING_H1_APPROVAL`, `REVISIONS_REQUIRED`, `BLOCKED_UNGROUNDED`, or revision bump (invalidating prior `APPROVED`). Without an ADR, record `ADR: N/A (<issue/criteria ref>)`.
- **Deep modules & parsing:** Hide complexity behind narrow interfaces; validate untrusted input at raw ingress, constructors, and decoders (types alone give zero wire validation).
- **Core, commit invariants & hot-reload LKG:** Keep rules pure; enforce mutable-state invariants at write time in the shell. Preserve public error contracts, redact secrets across nested causes at every sink, fail closed on bad **startup** config, and reject bad **hot-reloaded** config keeping LKG (`CWE-617`).
- **Premise check & minimal diff:** Verify code claims with minimal evidence; report secondary factual corrections and continue when intent/authority hold, stop on outcome/contract/auth conflicts — **never mutate code to fit a disproved premise**. Fix invariants at their owning boundary without churn.
- **`release_status` switch (default `released`):** In `pre-release`, replace unpromised shapes in place with zero shims (preserving explicit promises and non-disposable data); in `released`, qualify compatibility per consumer/encoding and escalate multi-deploy transitions.
- **Pack A isolation & anti-self-review:** Lock Pack A oracles in a **fresh spec-only context** (or clean reset before reading/writing code). Never self-certify: emit the canonical Handoff Packet to fresh `evidence-review` (or `PENDING_INDEPENDENT_REVIEW` when isolation is unavailable).

## Implementation Workflow (Load Only Needed References)

1. **Ground & premise check:** Verify `policy_source` `AGENTS.md`, `release_status`, live callers, and upstream ADR/issue (`target_scenario_ids` when present) via [references/premise-check-and-minimal-diff.md](references/premise-check-and-minimal-diff.md).
2. **Design slice (only when shaping boundaries/types):** Load [references/deep-modules-and-types.md](references/deep-modules-and-types.md) (+ Slot 2 below if needed).
3. **Spec-first `RED -> GREEN`, core & migrations:** Lock Pack A oracles cold via `spec-tdd` before editing. Load [references/functional-core-and-errors.md](references/functional-core-and-errors.md) for core/commit/error safety; load [references/safe-feature-migrations.md](references/safe-feature-migrations.md) **only** on contract, wire, config-key, or schema edits.
4. **Separate `V0` slice & handoff:** Run a separate verification slice loading Slot 1 below or `harness-gating`'s `scripts/harness-gate.mjs` (`--parser none --min-tests 0` for static stages, `--shell` for pipelines; else native per-stage checks capturing exit codes and exact test IDs). Emit the canonical Handoff Packet (in [references/premise-check-and-minimal-diff.md](references/premise-check-and-minimal-diff.md)).

## Reference & Specialized Boundary Routing (One per Slice)

| Branch / Trigger | Reference / Dedicated Slice |
| :--- | :--- |
| Deep modules, Deletion Test, Wrong Abstraction, boundary parsing, units | [references/deep-modules-and-types.md](references/deep-modules-and-types.md) |
| Pure core/Sans-I/O, commit oracle, redaction, hot-reload LKG, ReDoS, money/i18n | [references/functional-core-and-errors.md](references/functional-core-and-errors.md) |
| `TPR-Bench` premise check, minimal diff, stop-on-conflict, `V0` & Handoff Packet | [references/premise-check-and-minimal-diff.md](references/premise-check-and-minimal-diff.md) |
| `pre-release`/`released` compatibility, round-trip test, DDL locks, Expand-Contract | [references/safe-feature-migrations.md](references/safe-feature-migrations.md) |
| **Web UI a11y** (`SC 1.4.4`/`1.4.10`/`2.2.2`/`2.3.3`, semantics, focus/modal) | `stack-web-ui`'s `references/a11y-rendering.md` (else WCAG 2.2) |
| **Systems `unsafe`/FFI** (preconditions, unwind, callback quiescence) | `stack-rust`'s `references/unsafe-ffi-formal.md` or `stack-c-cpp`'s `references/unsafe-ffi-formal.md` (else ABI docs) |
| **PostgreSQL DDL / RLS** (lock queues, concurrent indexes, non-superuser RLS) | `stack-postgres-data`'s `references/migrations-rls.md` (else engine DDL docs) |

## Handoffs and Optional Stack Slots (Strict 1-Slot Discipline)

Load <= **1 reference (1 slot)** from <= **1** `stack-*` pack per active slice (fallback: repo configs/docs):

- **Stack slots (separate slices — never combine Slot 2 and Slot 1!):** For `stack-typescript`, `stack-python`, `stack-go`, `stack-postgres-data`, `stack-web-ui`, `stack-rust`, or `stack-c-cpp`: design slice -> its `references/design-and-idioms.md`; separate `V0` slice -> its `references/v0-toolchain.md`; Slot 5 slices above.
- **Core peers (conditional; fallbacks in parentheses):** `L1–L3` -> `system-architect`'s `references/l3-boundaries-and-contracts.md` (else log assumptions for `H1`); oracles/debug -> `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` or its `references/scientific-debugging.md` (else fresh spec-derived tests); CI -> `harness-gating`'s `references/tiered-ci-and-economics.md` or its `scripts/harness-gate.mjs` (else native checks); review -> `evidence-review`'s `references/risk-routing-t0-t4.md` or its `references/lens-l3-l4-arch-design.md` (else `PENDING_INDEPENDENT_REVIEW`); migrations -> `untangle-evolve`'s `references/diagnostic-lens-and-hotspots.md` or its `references/release-switch-and-expand-contract.md` (else `Expand -> Backfill/Reconcile -> Switch -> Stop Legacy Writes / Relax Legacy Constraints -> Contract`, dual-write active through `Switch`).

## Done When (Scoped to Applicable Triggers)

- **Upstream ADR** (`APPROVED`/`APPROVED_LOCAL_TWO_WAY`, fresh `evaluated_repo_sha`) or `ADR: N/A` and premises verified; conflicts reported verbatim.
- Touched boundaries are deep, runtime-validated, write-time safe, and minimal for `release_status` (inapplicable branches logged).
- Required `V0` stages exited `0` independently with exact test IDs (or approved static gate), and the canonical Handoff Packet is emitted.
