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

Design verifiable `L1–L3` architectures, specs, bounded contexts, contracts, ADRs, and threat models, and evaluate RFCs in a separate fresh context before coding.

## Core Invariants

- **Scenario B yield & anti-`SkillBloat` cap:** Read base-ref `AGENTS.md`, `GLOSSARY.md`, `docs/adr/`, and local spec/RFC/ticket workflows first; yield to local templates. Stay under `< 2.0x` token overhead vs direct planning and skip for trivial 1-file changes.
- **Release-status switch (`pre-release` vs `released`):** Read `release_status` from repo policy (default `released`). Replace internal shapes in place with zero shims in `pre-release`; evolve additively across Hyrum's 5 planes in `released`.
- **Dual-mode isolation (zero self-approval):** Never evaluate or approve an RFC, spec, or ADR in the authoring thread. Run Evaluation Mode in a **fresh context window** (1 reference / `<= 5` invariants, zero peer debate). *Clean-reset sequential fallback:* without subagents, run each pass after a clean session reset (never in-place compaction).
- **Live-code grounding:** Every "settled" claim about existing code, schemas, or APIs must cite a live `file:line` anchor; live code overrides stale docs.
- **Irreducible `H1` authority:** Escalate `CBAM` business utility, risk-appetite tradeoffs, `GDPR` Art. 35 DPIA triggers, and one-way-door ADR approvals to human owners.

## Dual Operating Modes

### Mode 1 — Author Mode

1. **Policy & scope:** Read `AGENTS.md`, `release_status`, glossary/ADRs, and live modules; yield to local spec workflows or exit early on trivial edits.
2. **Specs & domain (`Ly1–Ly2`):** Load [references/specs-and-domain-modeling.md](references/specs-and-domain-modeling.md) for 6-part QAW NFRs, `GLOSSARY.md`, Bounded-Context SSOT, and a11y/i18n/ML reqs.
3. **`L1–L3` topology & contracts:** Load [references/l1-l2-system-architecture-design.md](references/l1-l2-system-architecture-design.md) for distributed state/failure domains and [references/l3-boundaries-and-contracts.md](references/l3-boundaries-and-contracts.md) for boundaries, Hyrum 5-plane contracts, MADR ADRs + CI fitness + revisit triggers, and FOSS/IP.
4. **Safety & threats:** Load [references/threat-stpa-fmea-models.md](references/threat-stpa-fmea-models.md) for `STPA` + `FMEA` AP (`H/M/L`, no `RPN`), `STRIDE` + `LINDDUN`, `GDPR` Art. 35 DPIA, and crypto/RAG ACLs.
5. **Handoff:** Leave the draft unapproved with open questions, CI fitness checks, and `H1` items for fresh evaluation.

### Mode 2 — Fresh-Context Evaluation Mode

Run **only** in a fresh context window (or clean-reset session) loading [references/precode-cap-arid-review.md](references/precode-cap-arid-review.md), the candidate artifact, and live repo files:

1. **`CAP I–IV` mini-ATAM:** Audit scenarios, sensitivity/tradeoff points, risks vs non-risks, minimal remediations.
2. **RFC Grounding Audit:** Check every settled claim against live code; demote ungrounded claims to open questions and flag contradictions with `file:line` quotes.
3. **`ARID` blind stubs:** Write `5–8` realistic caller stubs against only the public contract (internals hidden).
4. **Math-filtered Pre-Mortem:** Keep math/constraint-backed failure scenarios; emit verdict (`READY_FOR_H1_APPROVAL`, `REVISIONS_REQUIRED`, `BLOCKED_UNGROUNDED`) + `H1` list.

## Reference Routing (One per Fresh Context)

| Branch / Trigger | Reference |
| :--- | :--- |
| QAW 6-part NFRs, `GLOSSARY.md`, Bounded-Context SSOT, a11y/i18n/ML reqs | [references/specs-and-domain-modeling.md](references/specs-and-domain-modeling.md) |
| `L1–L2` topology, trust boundaries, leases/fencing, idempotency, outbox, retries, FinOps/CBAM | [references/l1-l2-system-architecture-design.md](references/l1-l2-system-architecture-design.md) |
| `L3` monolith vs services, inward deps, Hyrum 5-plane, MADR ADRs, CI fitness, FOSS/IP | [references/l3-boundaries-and-contracts.md](references/l3-boundaries-and-contracts.md) |
| `STPA` 4-UCA + `FMEA` AP (`H/M/L`), `STRIDE` + `LINDDUN`, `GDPR` Art. 35 DPIA, crypto/RAG ACLs | [references/threat-stpa-fmea-models.md](references/threat-stpa-fmea-models.md) |
| Fresh-context `CAP I–IV`, Grounding Audit, `ARID` `5–8` stubs, math-filtered Pre-Mortem, `H1` | [references/precode-cap-arid-review.md](references/precode-cap-arid-review.md) |

## Handoffs and Optional Stack Slots

Check `.agents/skills/` and installed package docs first for 1st-party framework skills; load at most **one** active stack pack per worker (fallback: read repo manifests/CI):

- **Stack slots:** `stack-typescript`, `stack-python`, `stack-go`, `stack-postgres-data`, `stack-web-ui`, `stack-rust`, or `stack-c-cpp` -> its `references/design-and-idioms.md`; in a focused slice, `stack-postgres-data`'s `references/migrations-rls.md` (DB/RLS), `stack-web-ui`'s `references/a11y-rendering.md` (UI specs), or `stack-rust`'s `references/unsafe-ffi-formal.md` / `stack-c-cpp`'s `references/unsafe-ffi-formal.md` (FFI/formal).
- **Core peers:** `L4` build -> `software-design`'s `references/deep-modules-and-types.md`; spec-first oracles -> `spec-tdd`'s `references/pack-a-oracles-and-doubles.md`; launch PRR/SLOs -> `ops-readiness`'s `references/prr-orr-max-risk.md` and `ops-readiness`'s `references/slo-telemetry-and-finops.md`; `released` multi-deploy migrations -> `untangle-evolve`'s `references/release-switch-and-expand-contract.md`; post-code review -> `evidence-review`'s `references/lens-l1-l2-systems.md` or `evidence-review`'s `references/lens-l3-l4-arch-design.md`.

## Done When

- **Author Mode:** Honors policy/`release_status`, grounds existing claims in `file:line` anchors, specifies 6-part QAW scenarios, CI fitness checks, revisit triggers, and `H1` items; stays unapproved pending fresh evaluation.
- **Evaluation Mode:** Fresh context/clean-reset pass; `CAP I–IV`, Grounding Audit, `ARID` `5–8` stubs, and math-filtered Pre-Mortem complete; verdict and `H1` list emitted with zero prod edits.
