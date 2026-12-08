---
name: system-architect
description: "Design L1-L3 system architecture, specs, bounded contexts, ADRs, RFCs, API/event contracts, and STRIDE/STPA/FMEA threat models. Use when designing architecture, modeling domains, scoping specs, or evaluating RFCs."
license: MIT
compatibility: Language-agnostic pure prose workflow; relies on repository manifests and native CI fitness checks when present.
metadata:
  internal: "true"
  layer: "generalist"
  version: "0.1.0"
---

# System Architecture, Domain Modeling, and Pre-Code Evaluation

Design verifiable `L1–L3` architectures (L1–L2 topology/state, L3 boundaries/contracts), specs, bounded contexts, ADRs, and threat models, and evaluate RFCs cold before coding.

## Core Invariants

- **Policy pinning & scoped reading:** On PRs, pin **`policy_source` to `origin/<base>` tip** (or explicit local base ref when no remote exists — NEVER `merge-base` for policy or PR `HEAD`); escalate candidate `release_status` edits to `H1`. Read `AGENTS.md`, `GLOSSARY.md`, `docs/adr/`, and templates in Author Mode and post-ARID Grounding (never before blind `ARID`). Skip trivial 1-file edits; load 1 reference per pass.
- **`release_status` switch (default `released`):** In `pre-release`, replace unpromised internal shapes and confirmed disposable schemas in place with zero shims while preserving explicit product promises and non-disposable data; in `released`, evolve contracts compatibly across applicable observable dimensions.
- **Dual-mode isolation:** Never evaluate or approve in the authoring thread. Start Evaluation Mode in a **fresh context** (or clean reset) with **ONLY `<rfc>-public-contract.md`** (separate file), caller tasks, and evaluation instructions before unlocking internals; without isolation, emit `PENDING_INDEPENDENT_EVALUATION`.
- **Canonical `approval_status` & typed evidence:** `DRAFT` | `PENDING_INDEPENDENT_EVALUATION` | `PENDING_H1_APPROVAL` | `APPROVED_LOCAL_TWO_WAY` | `APPROVED` | `REVISIONS_REQUIRED` | `BLOCKED_UNGROUNDED`. Separate observations (`file:line`), authoritative decisions, dated measurements, and proposed behavior; escalate conflicts with both sources.
- **Authority:** `H1` = human owners (`CBAM` weights, risk appetite, `GDPR` Art. 35/36 DPIA/consultation, `PENDING_H1_APPROVAL -> APPROVED` bound to `artifact_revision` + `evaluated_repo_sha`). `V0` = deterministic repo checks.

## Dual Operating Modes

### Mode 1 — Author Mode
1. Read pinned `policy_source` (`AGENTS.md`, `release_status`), `GLOSSARY.md`, `docs/adr/`, and live modules; yield to local conventions. Load **only** the matching reference below (persist draft/anchors between passes when multiple domains apply).
2. Emit `<rfc>-full.md` (`artifact_revision`, `approval_status: DRAFT`, `release_status`, `policy_source`, QAW IDs, confirmation plan, revisit triggers, named `H1` questions) **and** separate `<rfc>-public-contract.md` (internals omitted) for blind `ARID`.

### Mode 2 — Fresh-Context Evaluation Mode
Run **only** cold in a fresh context (or clean reset) loading [references/precode-cap-arid-review.md](references/precode-cap-arid-review.md) (plus an optional fresh secondary slice loading [references/threat-stpa-fmea-models.md](references/threat-stpa-fmea-models.md) **after** blind `ARID` for security/safety/privacy RFCs, folding findings including `DPIA_REVIEW_REQUIRED (H1)` into the unified verdict):
1. **Blind `ARID` (FIRST):** Open ONLY `<rfc>-public-contract.md` + caller tasks (or `N/A` + operational walkthrough if no callable interface changes). Save stubs before unlocking `<rfc>-full.md` or live code.
2. **Typed Grounding, `Mini-ATAM Steps 1–4` & Unit-Checked Pre-Mortem:** Verify claims against pinned `policy_source` + `evaluated_repo_sha`; audit QAW scenarios, tradeoffs, risks/non-risks, remediations, and unit-clean queueing/causal failure witnesses.
3. **Reconciled Verdict (zero prod edits):** Reconcile ALL passes + any threat slice under **`BLOCKED_UNGROUNDED` > `REVISIONS_REQUIRED` > `READY_FOR_H1_APPROVAL` > `READY_LOCAL_TWO_WAY`**.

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
- **Core peers** (propagate header fields & `open_h1_owners`): `L4` -> `software-design`'s `references/deep-modules-and-types.md` (else approved ADR); oracles/security -> `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` or its `references/security-rls-authz.md` (else observable tables/negative tests); ops/SLOs/overload -> `ops-readiness`'s `references/prr-orr-max-risk.md`, its `references/slo-telemetry-and-finops.md`, or its `references/overload-and-metastability.md` (1 slice each; else SLOs/SPOFs/`UNVERIFIED_RUNTIME` probes); migrations/fitness -> `untangle-evolve`'s `references/release-switch-and-expand-contract.md` or its `references/fitness-ratchet-and-adr.md` (else `Expand -> Backfill/Reconcile -> Switch -> Stop Legacy Writes / Relax Legacy Constraints -> Contract`, dual-write active through `Switch`); review -> `evidence-review`'s `references/lens-l1-l2-systems.md`, its `references/lens-l3-l4-arch-design.md`, or its `references/lens-security-diff.md` (else read-only ADR diff).

## Done When

- **Author:** Grounded `<rfc>-full.md` (`DRAFT`, confirmation, revisit triggers, `H1` items) + separate `<rfc>-public-contract.md` (or `PENDING_INDEPENDENT_EVALUATION`).
- **Evaluation:** Cold blind `ARID` on `<rfc>-public-contract.md` first; Grounding (`policy_source`), `Mini-ATAM Steps 1–4`, Pre-Mortem, and any threat slice reconciled into one precedence verdict, canonical `approval_status`, header, and `H1` list with zero prod edits.
