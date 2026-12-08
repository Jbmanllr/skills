---
name: software-design
description: "Build L4 software with deep modules, type-enforced invariants, functional core and imperative shell, typed errors, and minimal diffs. Use when implementing features, shaping module interfaces, or patching bugs."
license: MIT
compatibility: Language-agnostic pure prose workflow; relies on the repository's native compiler, typechecker, linter, and test entrypoints.
metadata:
  internal: "true"
  layer: "generalist"
  suite: "software-engineering"
  version: "0.1.0"
---

# `L4` Software Design and Disciplined Implementation

Shape deep `L4` (module/component) code with runtime-enforced boundary invariants, pure domain logic + write-time commit invariants, grounded minimal diffs, and stage-by-stage `V0` checks. (`V0` = repo static/test gates; `H1` = human owners.)

## Top-Third Invariants

- **Fail-closed ADR, `policy_source` & untrusted-PR firewall:** Pin **`policy_source`** to the authoritative target repo's base tip on PRs (verified repo identity + ref + OID — never contributor fork `origin/<base>`, stale refs, `merge-base`, or PR `HEAD`; owner-verified local base if no remote). Never run untrusted PR scripts/tests/`merge-base` repros on the host outside an isolated no-secret sandbox (use detached `git worktree`/sandbox or CI receipts; else static + `UNVERIFIED_RUNTIME`). Governing `system-architect` ADRs require **`APPROVED` or `APPROVED_LOCAL_TWO_WAY`** (current `artifact_revision`, fresh `evaluated_repo_sha`, `open_h1_owners: []`); verify native ADRs against accepted status/authority; fail closed otherwise, or log `ADR: N/A (<ref>)`.
- **Deep modules & parsing:** Hide complexity behind narrow interfaces; validate untrusted input at raw ingress, constructors, and decoders (types alone give zero wire validation).
- **Core, commit invariants & hot-reload LKG:** Keep rules pure; enforce mutable-state invariants at write time. Preserve public error contracts, redact secrets across nested causes at every sink, fail closed on bad **startup** config, and reject bad **hot-reloaded** config keeping LKG only within its validity/expiry horizon (`CWE-617`).
- **Premise check & minimal diff:** Verify claims with minimal evidence; report secondary factual fixes when intent/authority hold, stop on outcome/contract/auth conflicts — **never mutate code to fit a disproved premise**. Fix invariants at their owning boundary.
- **`release_status` switch (default `released`):** In `pre-release`, replace unpromised shapes in place with zero shims (preserving promises and non-disposable data); in `released`, qualify compatibility per consumer/encoding and escalate multi-deploy transitions.
- **Pack A isolation & committed handoff:** Lock Pack A (implementation-blind spec-derived) oracles in a **fresh spec-only context** (or clean reset before code edits). Never self-certify: commit before handing `v0_tool_runs[]` to fresh `evidence-review` (emit `PENDING_COMMIT_AND_REVIEW` if uncommitted, or `PENDING_INDEPENDENT_REVIEW` without isolation).

## Implementation Workflow (Load Only Needed References)

1. **Ground & premise check:** Verify `policy_source`, `release_status`, callers, and upstream ADR/issue (`target_scenario_ids`) via [references/premise-check-and-minimal-diff.md](references/premise-check-and-minimal-diff.md).
2. **Design slice (when shaping boundaries/types):** Load [references/deep-modules-and-types.md](references/deep-modules-and-types.md) (+ active stack pack's `references/design-and-idioms.md` if needed).
3. **Spec-first `RED -> GREEN`, core & migrations:** Lock Pack A oracles cold via `spec-tdd`. Load [references/functional-core-and-errors.md](references/functional-core-and-errors.md) for core/commit/error safety; load [references/safe-feature-migrations.md](references/safe-feature-migrations.md) **only** on contract, wire, config-key, or schema edits.
4. **Separate `V0` slice & committed handoff:** Run a separate slice loading the stack pack's `references/v0-toolchain.md` paired with `harness-gating`'s `scripts/harness-gate.mjs` (`--parser none --min-tests 0` for static stages, `--shell` for pipelines; else native checks). Commit and emit `v0_tool_runs[]` (or `PENDING_COMMIT_AND_REVIEW`, per [references/premise-check-and-minimal-diff.md](references/premise-check-and-minimal-diff.md)).

## Reference & Specialized Boundary Routing (One per Slice)

| Branch / Trigger | Reference / Dedicated Slice |
| :--- | :--- |
| Deep modules, Deletion Test, Wrong Abstraction, boundary parsing, units | [references/deep-modules-and-types.md](references/deep-modules-and-types.md) |
| Pure core/Sans-I/O, commit oracle, redaction, hot-reload LKG, ReDoS, money/i18n | [references/functional-core-and-errors.md](references/functional-core-and-errors.md) |
| `TPR-Bench` premise check, minimal diff, untrusted-PR firewall, `V0` & handoff | [references/premise-check-and-minimal-diff.md](references/premise-check-and-minimal-diff.md) |
| `pre-release`/`released` compatibility, round-trip test, DDL locks, Expand-Contract | [references/safe-feature-migrations.md](references/safe-feature-migrations.md) |
| **Web UI a11y** (WCAG 2.2 AA: `SC 1.4.4`/`1.4.10`/`2.2.2`; opt-in AAA: `SC 2.3.3`; focus) | `stack-web-ui`'s `references/a11y-rendering.md` (else WCAG 2.2) |
| **Systems `unsafe`/FFI** (preconditions, unwind, callback quiescence) | `stack-rust`'s `references/unsafe-ffi-formal.md` or `stack-c-cpp`'s `references/unsafe-ffi-formal.md` (else ABI docs) |
| **PostgreSQL DDL / RLS** (lock queues, concurrent indexes, non-superuser RLS) | `stack-postgres-data`'s `references/migrations-rls.md` (else engine DDL docs) |

## Handoffs and Optional Stack Slots (Strict 1-Slot Discipline)

Load <= **1 reference (1 slot)** from <= **1** `stack-*` pack per active slice (fallback: repo configs/docs):

- **Stack slots (separate slices — never combine design and `V0`!):** For `stack-typescript`, `stack-python`, `stack-go`, `stack-postgres-data`, `stack-web-ui`, `stack-rust`, or `stack-c-cpp`: design slice -> its `references/design-and-idioms.md`; separate `V0` slice -> its `references/v0-toolchain.md`; Slot 5 slices above.
- **Core peers (conditional; fallbacks in parentheses):** `L1–L3` -> `system-architect`'s `references/l1-l2-system-architecture-design.md` or its `references/l3-boundaries-and-contracts.md` (else log assumptions for `H1`); oracles/debug -> `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` or its `references/scientific-debugging.md` (else fresh spec-derived tests / 1-minimal reproducer); CI -> `harness-gating`'s `references/tiered-ci-and-economics.md` or its `scripts/harness-gate.mjs` (else native checks); review -> `evidence-review`'s `references/risk-routing-t0-t4.md` or its `references/lens-l3-l4-arch-design.md` (else `PENDING_INDEPENDENT_REVIEW`); migrations -> `untangle-evolve`'s `references/diagnostic-lens-and-hotspots.md`, its `references/release-switch-and-expand-contract.md`, or its `references/trunk-based-pr-batches.md` (else `Expand -> Backfill/Reconcile -> Switch -> Relax Legacy Constraints -> Stop Legacy Writes (2 steps) -> Contract`, dual-write active through `Switch`).

## Done When (Scoped to Applicable Triggers)

- Upstream ADR (`APPROVED`/`APPROVED_LOCAL_TWO_WAY`, fresh SHA, `open_h1_owners: []`) or `ADR: N/A` and premises verified; conflicts reported verbatim.
- Touched boundaries are deep, runtime-validated, write-time safe, and minimal for `release_status` (inapplicable branches logged).
- Required `V0` stages exited `0` (sandbox/CI-isolated on untrusted PRs) with exact test IDs or static gate, and committed `v0_tool_runs[]` emitted (or `PENDING_COMMIT_AND_REVIEW` / `PENDING_INDEPENDENT_REVIEW`).
