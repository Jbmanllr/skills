---
name: system-architect
description: "Design L1-L3 system architecture, specs, bounded contexts, ADRs, RFCs, API/event contracts, and STRIDE/STPA/FMEA threat models. Use when designing architecture, modeling domains, scoping specs, or evaluating RFCs."
license: MIT
compatibility: Language-agnostic pure prose workflow; relies on repository manifests and native CI fitness checks when present.
metadata:
  internal: "true"
  layer: "generalist"
  suite: "software-engineering"
  version: "0.1.0"
---

# System Architecture, Domain Modeling, and Pre-Code Evaluation

Design verifiable `L1–L3` architectures (L1–L2 topology/state, L3 boundaries/contracts), specs, bounded contexts, ADRs, and threat models, and evaluate RFCs cold before coding.

## Core Invariants

- **Policy pinning & scoped reading:** On PRs, pin **`policy_source`** to the authoritative target repo's base tip (verified repo identity + ref + OID — never contributor fork `origin/<base>`, stale refs, `merge-base`, or PR `HEAD`; owner-verified local base if no remote, or default branch / `GREENFIELD_UNVERSIONED` outside PRs). Candidate `release_status` edits -> `BLOCKED_UNGROUNDED` + `H1`. Keep `<rfc>-full.md`, `GLOSSARY.md`, `docs/adr/`, and code internals out of blind `ARID` Step 1 (harness-loaded root `AGENTS.md` is allowed). Skip only localized edits touching zero contracts, state invariants, trust boundaries, DDL, or `L1–L3` seams; load 1 reference per pass.
- **`release_status` switch (default `released`):** In `pre-release`, replace unpromised internal shapes and confirmed disposable schemas in place with zero shims while preserving explicit promises and non-disposable data; in `released`, evolve compatibly across applicable planes.
- **Dual-mode isolation:** Never evaluate or approve in the authoring thread. Start Evaluation Mode cold in a **fresh context** (or clean reset) via 2-step blind `ARID` (Step 1 receives ONLY `<rfc>-public-contract.md` + caller tasks, zero internal paths); without isolation, emit `EVALUATION_INCOMPLETE` -> `PENDING_INDEPENDENT_EVALUATION`.
- **Canonical `approval_status` & evidence:** `DRAFT` | `PENDING_INDEPENDENT_EVALUATION` | `PENDING_H1_APPROVAL` | `APPROVED_LOCAL_TWO_WAY` | `APPROVED` | `REVISIONS_REQUIRED` | `BLOCKED_UNGROUNDED`. Separate observations (`file:line`), authoritative decisions, dated measurements, and proposals; escalate conflicts with both sources.
- **Authority:** `H1` = human owners (`CBAM`, risk appetite, `GDPR` Art. 35/36 DPIA/consultation; `PENDING_H1_APPROVAL -> APPROVED` requires ALL `open_h1_owners` resolved and emptied to `[]`, bound to `artifact_revision` + `evaluated_repo_sha` + `policy_source`). `V0` = deterministic repo checks.

## Dual Operating Modes

### Mode 1 — Author Mode
1. Read pinned `policy_source`, `GLOSSARY.md`, `docs/adr/`, and live modules; yield to local conventions. Load **only** the matching reference below (persist draft/anchors between passes when multiple domains apply).
2. Emit `<rfc>-full.md` (`artifact_revision`, `policy_source`, `evaluated_repo_sha`, `release_status`, `approval_status: DRAFT`, `target_scenario_ids`, `open_h1_owners`, confirmation, revisit triggers) **and** separate `<rfc>-public-contract.md` (callable or minimal operational contract; internals omitted) for blind `ARID`.

### Mode 2 — Fresh-Context Evaluation Mode
Run **only** cold in a fresh context (or clean reset) loading [references/precode-cap-arid-review.md](references/precode-cap-arid-review.md) (after Step 2 Grounding, screen hazard/trust/processing/tenant triggers; when triggered, open a fresh slice loading [references/threat-stpa-fmea-models.md](references/threat-stpa-fmea-models.md) and fold findings including `DPIA_REVIEW_REQUIRED (H1)` into the unified verdict):
1. **2-Step Blind `ARID` (FIRST):** Step 1 opens ONLY `<rfc>-public-contract.md` + caller tasks (or `N/A` + public operational walkthrough). Persist stubs before Step 2 unlocks `<rfc>-full.md` and repo paths.
2. **Typed Grounding, `Mini-ATAM Steps 1–4` & Unit-Checked Pre-Mortem:** Verify claims against pinned `policy_source` + `evaluated_repo_sha`; audit QAW scenarios, tradeoffs, risks/non-risks, remediations, and unit-clean queueing/causal failure witnesses.
3. **Reconciled Verdict (zero prod edits):** Reconcile ALL passes + any threat slice under **`BLOCKED_UNGROUNDED` > `REVISIONS_REQUIRED` > `READY_FOR_H1_APPROVAL` > `READY_LOCAL_TWO_WAY`** (or `EVALUATION_INCOMPLETE` if unisolated).

## Reference Routing (One per Fresh Pass)

| Branch / Trigger | Reference |
| :--- | :--- |
| QAW 6-part NFRs, assumptions `K`, `GLOSSARY.md`, DDD/SSOT, a11y/i18n/ML dual-clock | [references/specs-and-domain-modeling.md](references/specs-and-domain-modeling.md) |
| `L1–L2` topology, static stability, write-time invariants, outbox/sagas, overload, FinOps | [references/l1-l2-system-architecture-design.md](references/l1-l2-system-architecture-design.md) |
| `L3` monolith vs services, compatibility planes, FFI ABI, append-only MADR ADRs, IP | [references/l3-boundaries-and-contracts.md](references/l3-boundaries-and-contracts.md) |
| `STPA`, domain `FMEA`, `STRIDE` + `LINDDUN`, `GDPR` Art. 35/36 DPIA, AEAD/RLS/RAG | [references/threat-stpa-fmea-models.md](references/threat-stpa-fmea-models.md) |
| Blind `ARID`, Grounding, `Mini-ATAM Steps 1–4`, Pre-Mortem, precedence verdict & `H1` | [references/precode-cap-arid-review.md](references/precode-cap-arid-review.md) |

## Handoffs and Optional Stack Slots

Check installed skills and first-party docs first; load <= **1** stack pack per slice (fallback: repo manifests/CI):

- **Stack slots:** Idioms in `stack-typescript`, `stack-python`, `stack-go`, `stack-postgres-data`, `stack-web-ui`, `stack-rust`, or `stack-c-cpp` -> its `references/design-and-idioms.md`; `V0` tools -> its `references/v0-toolchain.md` in a separate verification slice. Boundary slices: `stack-postgres-data`'s `references/migrations-rls.md`, `stack-web-ui`'s `references/a11y-rendering.md`, `stack-rust`'s `references/unsafe-ffi-formal.md`, or `stack-c-cpp`'s `references/unsafe-ffi-formal.md`.
- **Core peers** (propagate header & `open_h1_owners`): `L4` -> `software-design`'s `references/premise-check-and-minimal-diff.md` (ADR gate) and its `references/deep-modules-and-types.md` (else check `APPROVED`/`APPROVED_LOCAL_TWO_WAY`, fresh SHA, `open_h1_owners: []`); oracles/security -> `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` or its `references/security-rls-authz.md` (else observable/negative tests); ops/SLOs/overload -> `ops-readiness`'s `references/prr-orr-max-risk.md`, its `references/slo-telemetry-and-finops.md`, or its `references/overload-and-metastability.md` (1 slice each; else SLOs/SPOFs/`UNVERIFIED_RUNTIME`); migrations/fitness -> `untangle-evolve`'s `references/release-switch-and-expand-contract.md` or its `references/fitness-ratchet-and-adr.md` (else route by `release_status`/promises: `Expand -> Backfill/Reconcile -> Switch -> Relax Legacy Constraints -> Stop Legacy Writes (2 steps) -> Contract`); review -> `evidence-review`'s `references/lens-l1-l2-systems.md`, its `references/lens-l3-l4-arch-design.md`, or its `references/lens-security-diff.md` (else read-only ADR diff).

## Done When

- **Author:** Grounded `<rfc>-full.md` (`DRAFT`, canonical header, confirmation, revisit triggers) + separate `<rfc>-public-contract.md`.
- **Evaluation:** Cold 2-step blind `ARID` first; Grounding, applicability/threat slice, `Mini-ATAM`, and Pre-Mortem reconciled into one precedence verdict (or `EVALUATION_INCOMPLETE`), canonical header, and `open_h1_owners` with zero prod edits.
