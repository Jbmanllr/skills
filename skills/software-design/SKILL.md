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

Shape deep `L4` (module/code-level) modules with runtime-enforced boundary invariants, pair pure domain logic with write-time commit invariants, ground edits in live code, and close with stage-by-stage native `V0` (deterministic static/test) checks.

## Top-Third Invariants

- **Deep modules & information hiding:** Maximize capability behind narrow interfaces (Ousterhout/Parnas); run the Deletion Test before adding layers (checking public compatibility before removing already-public forwarders).
- **Parse at every boundary:** Branded types, newtypes, and annotations provide zero runtime validation across wire/deserialization boundaries. Validate untrusted inputs at every public constructor, decoder, and ingress into immutable/checked domain types.
- **Functional core + write-time commit invariants:** Keep domain rules pure and I/O-free, and enforce mutable-state invariants at persistence time in the shell (a pure core does not prevent TOCTOU races). Preserve the repo's documented expected-failure channel (result unions or typed domain exceptions), fail fast on faults, and never swallow errors.
- **Calibrated premise check:** Checking premises catches false claims but carries an over-refusal risk on true claims. Verify against the minimal sufficient evidence set (file span, command output, or scoped absence), distinguishing current code facts from intended target requirements. Proceed when confirmed; stop with concrete evidence on factual contradictions or conflicting controlling contracts.
- **Minimal-diff & stop-on-conflict:** Edit only what the contract requires; stop and report blocking conflicts rather than inventing silent workarounds.
- **Release-status switch (`pre-release` vs `released`):** Read owner-set `release_status` from `AGENTS.md` (default `released`). Replace unpromised shapes in place with zero shims in `pre-release` (preserving explicit promises and non-disposable data); qualify `released` compatibility per consumer/encoding and escalate multi-deploy transitions.
- **Stage-by-stage native `V0` gate:** Run each required native check separately capturing its own exit status, verify exact executed test ID(s) covering the change (zero silent skips; never accept an unrelated green test), or run the repo's approved static gate for type-only edits.
- **Anti-self-review & standalone handoff:** Never self-certify your diff or write post-hoc implementation-anchored tests. Emit a compact Handoff Packet (`base`/`candidate` SHA, ADR/spec revision & acceptance criteria, changed risks, commands/statuses/test IDs, pending role) to a fresh context or clean session reset; if isolation is unavailable, deliver verified work marked `PENDING_INDEPENDENT_REVIEW`. (`H1` denotes named human decision owners.)

## Implementation Workflow

1. **Ground, ADR status & premise-check:** Read base-ref `AGENTS.md`, `release_status`, live callers, and upstream specs/ADRs — verifying `artifact_revision`, `approval_status` (`APPROVED`/`APPROVED_LOCAL_TWO_WAY` vs `PENDING_H1_APPROVAL`/`REVISIONS_REQUIRED`/`BLOCKED_UNGROUNDED`), and open `H1` owners (stop on unapproved one-way-door ADRs). Run [references/premise-check-and-minimal-diff.md](references/premise-check-and-minimal-diff.md).
2. **Shape boundaries & types:** Check the host's installed skill catalog and first-party framework docs, then the active stack design slot; apply Design It Twice, Deletion Test, and boundary-parsing checks via [references/deep-modules-and-types.md](references/deep-modules-and-types.md).
3. **Implement core, write-time guards & migrations:** Pair test-first with `spec-tdd` (`RED -> GREEN`). Guard pure core, write-time commit points, errors, cancellation-safe cleanup, and specialized triggers via [references/functional-core-and-errors.md](references/functional-core-and-errors.md) and migrations via [references/safe-feature-migrations.md](references/safe-feature-migrations.md).
4. **Stage-by-stage `V0` gate & handoff:** Run each required native stage (via the active stack pack's `references/v0-toolchain.md` or `harness-gating`'s `scripts/harness-gate.mjs` if installed; otherwise execute each native command separately, capture status, and verify exact executed test IDs). Emit the Handoff Packet for fresh read-only `evidence-review` (or `PENDING_INDEPENDENT_REVIEW`).

## Reference Routing (One per Branch)

| Branch / Trigger | Reference |
| :--- | :--- |
| Deep modules, Deletion Test, Design It Twice, boundary-enforced constructive/branded types | [references/deep-modules-and-types.md](references/deep-modules-and-types.md) |
| Pure core + write-time invariants, error channels, cancellation-safe cleanup, i18n/a11y/FFI triggers | [references/functional-core-and-errors.md](references/functional-core-and-errors.md) |
| Calibrated `TPR-Bench` premise check, minimal diff, stop-on-conflict, stage-by-stage `V0` gate | [references/premise-check-and-minimal-diff.md](references/premise-check-and-minimal-diff.md) |
| `pre-release` vs `released` consumer/encoding compatibility, engine DDL safety, Expand-Switch-Contract | [references/safe-feature-migrations.md](references/safe-feature-migrations.md) |

## Handoffs and Optional Stack Slots

Load at most **one** matching stack pack per slice for the highest-risk changed boundary (route a second stack boundary to a separate slice or native checks; fallback: inspect repo configs directly):

- **Stack slots:** `stack-typescript`, `stack-python`, `stack-go`, `stack-postgres-data`, `stack-web-ui`, `stack-rust`, or `stack-c-cpp` -> its `references/design-and-idioms.md` and its `references/v0-toolchain.md`; in a dedicated boundary slice, `stack-postgres-data`'s `references/migrations-rls.md`, `stack-web-ui`'s `references/a11y-rendering.md`, `stack-rust`'s `references/unsafe-ffi-formal.md`, or `stack-c-cpp`'s `references/unsafe-ffi-formal.md`.
- **Core peers (conditional; fallback when absent):** `L1–L3` contracts -> `system-architect`'s `references/l3-boundaries-and-contracts.md` (otherwise log assumptions for owner approval); Pack A oracles/debug -> `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` or `spec-tdd`'s `references/scientific-debugging.md` (otherwise write spec-derived tests first); CI/harnesses -> `harness-gating`'s `references/tiered-ci-and-economics.md` or `harness-gating`'s `scripts/harness-gate.mjs` (otherwise run native per-stage checks); fresh review -> `evidence-review`'s `references/risk-routing-t0-t4.md` or `evidence-review`'s `references/lens-l3-l4-arch-design.md` (otherwise emit Handoff Packet marked `PENDING_INDEPENDENT_REVIEW`); multi-deploy migrations -> `untangle-evolve`'s `references/diagnostic-lens-and-hotspots.md` or `untangle-evolve`'s `references/release-switch-and-expand-contract.md` (otherwise run full Expand-Switch-Drain-Contract).

## Done When

- Upstream ADR revision/approval status and premises are verified with minimal sufficient evidence, and blocking conflicts are reported verbatim.
- Interfaces are deep, runtime-validated at every boundary, concurrency-safe at persistence time, and minimal in diff scope for `release_status`.
- Each required native `V0` stage exited `0` independently with exact executed test IDs verified (or approved non-test gate), and the Handoff Packet is emitted for fresh review (`PENDING_INDEPENDENT_REVIEW` if isolation is unavailable).
