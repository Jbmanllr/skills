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

Design verifiable `L1–L3` architectures (L1–L2 topology/state, L3 boundaries/contracts), specs, bounded contexts, ADRs, and threat models, and evaluate RFCs in a fresh context before coding.

## Core Invariants

- **Local deference & lean scope:** Read base-ref `AGENTS.md`, `GLOSSARY.md`, `docs/adr/`, and local spec/RFC templates first; yield to local conventions. Skip for trivial 1-file changes, and load only the reference matching the active branch.
- **Release-status switch (`pre-release` vs `released`):** Read owner-set `release_status` from repo policy (default `released`). In `pre-release`, replace unpromised internal shapes and confirmed disposable schemas in place with zero shims while preserving explicit product promises and non-disposable data. In `released` (or where compatibility is promised), evolve contracts compatibly across all applicable observable dimensions.
- **Dual-mode isolation (zero self-approval):** Never evaluate or approve an RFC, spec, or ADR in the authoring thread. Run Evaluation Mode in a **fresh context window** (loading only the candidate artifact, evaluation reference, and live repo files). *Sequential fallback:* without subagents, persist the draft and handoff packet to disk, reset session cleanly, then evaluate cold; if reset is unavailable, emit the unapproved draft plus a review packet marked `PENDING_INDEPENDENT_EVALUATION`.
- **Typed evidence grounding:** Separate current observations (pinned `file:line`), authoritative requirements/decisions (controlling spec, ADR, SLA), dated measurements, and proposed target behavior. Escalate real code-vs-contract conflicts with both sources.
- **Authority & terms:** `H1` denotes named human decision owners (sole authority over `CBAM` business utility, risk-appetite tradeoffs, `GDPR` Art. 35 DPIA controller/DPO determinations, and one-way-door ADR approvals). `V0` denotes the repository's deterministic static/CI checks.

## Dual Operating Modes

### Mode 1 — Author Mode

1. **Policy & smallest branch:** Read `AGENTS.md`, `release_status`, glossary/ADRs, and live modules; yield to local workflows or exit early on trivial edits. Select **only** the reference triggered by the request (one reference per pass; persist draft, anchors, and open decisions between passes if multiple domains apply).
2. **Author slice:** Load the matching reference below (specs/domain, `L1–L2` topology/state, `L3` boundaries/contracts/ADRs, or safety/threat/privacy models).
3. **Handoff packet:** Emit the unapproved draft with `artifact_revision`, `approval_status: UNAPPROVED`, `release_status`, QAW scenario IDs, verification plan, revisit triggers, named `H1` questions, and a public-contract-only excerpt for blind `ARID`.

### Mode 2 — Fresh-Context Evaluation Mode

Run **only** in a fresh context window (or clean-reset session) loading [references/precode-cap-arid-review.md](references/precode-cap-arid-review.md):

1. **Blind `ARID` (FIRST):** Exercise only the proposed public contract and realistic caller tasks before reading internals (or mark `N/A` + operational walkthrough if no callable interface changes). Save stubs before opening internals.
2. **Typed Grounding Audit:** Check descriptive, normative, and measured claims against pinned code, controlling docs, and dated receipts; demote ungrounded descriptive claims to open questions and cite live contradictions verbatim.
3. **`CAP I–IV` mini-ATAM (local adaptation):** Audit QAW scenarios, sensitivity/tradeoff points, risks vs non-risks (honoring `release_status`), and minimal remediations.
4. **Unit-checked Pre-Mortem & Verdict:** Keep dimensionally valid math/constraint scenarios (Little's Law concurrency) or causal witnesses; emit verdict (`READY_FOR_H1_APPROVAL`, `READY_LOCAL_TWO_WAY`, `REVISIONS_REQUIRED`, `BLOCKED_UNGROUNDED`), `artifact_revision`, and `H1` list with zero prod edits.

## Reference Routing (One per Fresh Pass)

| Branch / Trigger | Reference |
| :--- | :--- |
| QAW 6-part NFRs, `GLOSSARY.md`, Bounded-Context SSOT / Shared Kernel, a11y/i18n/ML reqs | [references/specs-and-domain-modeling.md](references/specs-and-domain-modeling.md) |
| `L1–L2` topology, trust boundaries, write-time invariants, outbox/reconciliation, FinOps/CBAM | [references/l1-l2-system-architecture-design.md](references/l1-l2-system-architecture-design.md) |
| `L3` monolith vs services, inward deps, compatibility/FFI ABI, MADR ADRs, fitness, licensing | [references/l3-boundaries-and-contracts.md](references/l3-boundaries-and-contracts.md) |
| End-to-end `STPA`, sector `FMEA`, `STRIDE` + `LINDDUN`, `GDPR` Art. 35 DPIA, crypto/RLS/RAG revocation | [references/threat-stpa-fmea-models.md](references/threat-stpa-fmea-models.md) |
| Fresh-context blind `ARID` first, Grounding Audit, `CAP I–IV`, unit-checked Pre-Mortem, verdict & `H1` | [references/precode-cap-arid-review.md](references/precode-cap-arid-review.md) |

## Handoffs and Optional Stack Slots

Check the host's installed skill catalog and first-party framework docs first; load at most **one** active stack pack per worker/slice (fallback: read repo manifests/CI):

- **Stack slots:** For architecture idioms in `stack-typescript`, `stack-python`, `stack-go`, `stack-postgres-data`, `stack-web-ui`, `stack-rust`, or `stack-c-cpp`, load its `references/design-and-idioms.md`; for `V0` verification tools, load its `references/v0-toolchain.md` in a separate verification slice. Focused boundary slices: `stack-postgres-data`'s `references/migrations-rls.md` (DB/RLS), `stack-web-ui`'s `references/a11y-rendering.md` (UI specs), or `stack-rust`'s `references/unsafe-ffi-formal.md` / `stack-c-cpp`'s `references/unsafe-ffi-formal.md` (native FFI/ABI).
- **Core peers** (propagate `artifact_revision`, verdict/approval status, `release_status`, target scenarios, and open `H1` owners): `L4` build -> `software-design`'s `references/deep-modules-and-types.md` (otherwise hand over the approved ADR/contract directly); spec oracles -> `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` (otherwise write observable input/output tables); launch PRR/SLOs -> `ops-readiness`'s `references/prr-orr-max-risk.md` or `ops-readiness`'s `references/slo-telemetry-and-finops.md` (one slice each; otherwise list SLOs, SPOFs, and `UNVERIFIED_RUNTIME` probes); `released` multi-deploy migrations -> `untangle-evolve`'s `references/release-switch-and-expand-contract.md` (otherwise sequence Expand, Backfill/Reconcile, Switch, Drain, Contract explicitly); post-code review -> `evidence-review`'s `references/lens-l1-l2-systems.md` or `evidence-review`'s `references/lens-l3-l4-arch-design.md` (otherwise audit the diff read-only against the ADR).

## Done When

- **Author Mode:** Only applicable branch(es) loaded; honors policy/`release_status`; typed evidence grounded; confirmation plan, revisit triggers, and `H1` items explicit; draft left unapproved with a public-only excerpt for blind `ARID` (or `PENDING_INDEPENDENT_EVALUATION`).
- **Evaluation Mode:** Fresh context or clean-reset pass; blind `ARID` ran before reading internals; Grounding Audit, `CAP I–IV`, and unit-checked Pre-Mortem complete; verdict, `artifact_revision`, approval status, and `H1` checklist emitted with zero prod edits.
