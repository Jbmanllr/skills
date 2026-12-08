---
name: ops-readiness
description: "Prepare and evaluate production launch readiness with PRR, ORR, SLO alerts, OpenTelemetry, overload/metastability controls, IaC rollback, and GameDays. Use when launching services, tuning reliability, or postmortems."
license: MIT
compatibility: Platform- and language-agnostic; static checks use repository V0 tools, while live load, failover, Chaos, and GameDay drills require human-authorized staging or production environments.
metadata:
  internal: "true"
  layer: "generalist"
  suite: "software-engineering"
  version: "0.1.0"
---

# Production Readiness & Safe Operations

Prepare operational artifacts and run independent launch, reliability, rollback, and incident reviews grounded in repo files, digest-bound CI receipts, and telemetry. (`V0` = repo deterministic checks; `H1` = named human owners.)

## Top-Third Invariants

1. **Dual-Mode Isolation:** Keep **Author Mode** separate from **Fresh-Context Evaluation Mode** (1 domain per fresh worker or clean-reset pass). Never self-approve: without fresh context or clean reset, emit work marked `PENDING_INDEPENDENT_EVALUATION`.
2. **Total Max-Risk Verdicts:** Rate applicable domains (`Low`, `Standard`, `High`, `Blocking`, non-waivable mandatory/legal breach), prune inapplicable domains with rationales, never average ordinals, and resolve in total order: **`No-Go` > `Defer` > `Exception` > `Go`**.
3. **`UNVERIFIED_RUNTIME` & Pinned Receipts:** Static audits never prove saturation, failover, restore fidelity, or AT conformance — tag unproven claims `UNVERIFIED_RUNTIME` with a probe. Before `Go`, reconcile `evidence-review` (`pass3-gate-receipt.json`: `status: "PASS"`, `head_sha`, `head_tree_oid`, `policy_source`, `unverified_scope_manifest[]`, `non_functional_gates_status`, mode-branched `preservation_status`, `P0–P3`, `unverified_runtime_probes[].blocking`; or `T0` `intake-route.json` + doc checks) and `system-architect` (`APPROVED`/`APPROVED_LOCAL_TWO_WAY`, `artifact_revision`, `evaluated_repo_sha`, `open_h1_owners: []`, `target_scenario_ids`; standalone installs accept equivalent independent signed evidence).
4. **`release_status` Rollback & Restore:** Read `release_status` (default `released`) and promises first. Disposable `pre-release` or `v1.0` launches verify owner-agreed cutover/reset/current-consumer recovery without phantom `N-1` checks; `released`/live fleets verify bidirectional `N`/`N-1` compatibility and end-to-end restore drills failing closed (`No-Go`) on `observed_rto > target_rto` or `observed_rpo_recovery_age > target_rpo` (`Replication != Backup`).
5. **Incident Command & Scoped RCA:** Separate IC (holds unfilled roles until delegated), OL (accountable mutator; scoped non-conflicting delegates log shared changes), and CL with read-back handoff. Apply `EXIT A-D` to causal claims (*missing metric != healthy*, never blocking emergency mitigation or deterministic proof) + `Counterevidence`.
6. **`H1` Authority:** Humans own `Go`/`No-Go`, policy-permitted time-bounded `Exception` waivers (approver != author; **never overriding law or failed mandatory objectives**), Error Budget Policy, live GameDay blast radius, `WCAG-EM 2.0` AT checks, and real-user testing.

## Step 1 — Policy Pinning & Untrusted-PR Safety

1. **`policy_source` vs candidate SHA:** Read `AGENTS.md`, `release_status`, and templates first; yield to local conventions. On PRs, pin **`policy_source`** to the authoritative target repo's base tip (verified repo identity + ref + OID — never contributor fork `origin/<base>`, stale refs, `merge-base`, or PR `HEAD`; owner-verified local base if no remote; flag PR `release_status` edits to `H1`); use `merge-base` for diffs only and record `candidate_sha` separately.
2. **Isolated untrusted-PR execution:** Run ONLY stack-applicable `V0` checks. **Never run untrusted PR code, build scripts, or IaC providers locally with reviewer credentials.** Use vetted CI receipts or a no-secret throwaway sandbox without primary-repo write access; else inspect read-only and log gaps. Never run live load, failover, or Chaos without `H1` approval.

## Step 2 — Load One Reference per Domain

| Domain / Trigger | Reference |
| :--- | :--- |
| PRR/ORR total verdicts, on-call, FTA cut sets, SLSA/OCI/VEX/SPDX, a11y | [references/prr-orr-max-risk.md](references/prr-orr-max-risk.md) |
| Metastability loops, retry/throttling, dual-clock open-loop reconciliation | [references/overload-and-metastability.md](references/overload-and-metastability.md) |
| Logical SLIs, feasible burn-rate alerts, OTel, alerting independence, FinOps | [references/slo-telemetry-and-finops.md](references/slo-telemetry-and-finops.md) |
| Canary hold, graceful drain, LKG/secrets, IaC `after_unknown`, `N-1`, RTO/RPO | [references/iac-rollback-and-restore.md](references/iac-rollback-and-restore.md) |
| GameDay TTL/closure, IC/OL/CL, failback fencing, `EXIT A-D`, postmortems | [references/gameday-and-postmortems.md](references/gameday-and-postmortems.md) |

## Step 3 — Delegate Peer & Stack Lifecycles (One Slot per Slice)

Check installed skills and first-party docs first; load <= **1** `stack-*` slot per fresh slice (fallbacks in parentheses):

- **PostgreSQL:** `stack-postgres-data`'s `references/migrations-rls.md` (`N-1` DDL) OR its `references/testing-and-perf.md` (DB `T_execute` restore receipt, plans) in separate slices (else verify DDL locks/restore directly).
- **Accessibility:** Web/WebView -> `stack-web-ui`'s `references/a11y-rendering.md` (and `spec-tdd`'s `references/a11y-visual-journeys.md` in a test slice; else browser automated + keyboard/reflow checks); native apps -> platform AT + WCAG2ICT.
- **Native Rust/C++ ABI:** `stack-rust`'s `references/unsafe-ffi-formal.md` OR `stack-c-cpp`'s `references/unsafe-ffi-formal.md` (1 slot/slice) for promised ABI baselines — current consumer on `v1.0` first launch, precompiled `N-1`+ when promised (else verify digest/consumer directly).
- **Core peers (1 slice each):** Topology/threats -> `system-architect`'s `references/l1-l2-system-architecture-design.md` or its `references/threat-stpa-fmea-models.md` (else list boundaries/hazards); review -> `evidence-review`'s `references/lens-l1-l2-systems.md` or its `references/risk-routing-t0-t4.md` (else read-only `file:line`); Expand-Contract -> `untangle-evolve`'s `references/release-switch-and-expand-contract.md` or its `references/diagnostic-lens-and-hotspots.md` (else `Expand -> Backfill/Reconcile -> Switch -> Relax Legacy Constraints -> Stop Legacy Writes (2 steps) -> Contract`, dual-write active through `Switch`); load/debug -> `harness-gating`'s `references/counted-work-and-load.md` or `spec-tdd`'s `references/scientific-debugging.md` (else open-loop checks/reproducers).
- **Pre-release UX/UI QA:** Load `exploratory-qa`'s `references/charters-tours-heuristics.md` or its `references/telemetry-a11y-security-probes.md` (separate slice if installed) for live dogfooding alongside operational PRR/ORR; else `UNVERIFIED_RUNTIME`/`H1`.

## Output & Done When

- **Author-Only:** Grounded artifact + `UNVERIFIED_RUNTIME` probes + empty pre-drill templates + `PENDING_INDEPENDENT_EVALUATION`.
- **Evaluate-Existing:** Scope header (target, `policy_source`, `candidate_sha`, artifact/platform digests, `release_status`, pruned domains, `V0` receipts), per-domain max-risk table, verdict (`No-Go` > `Defer` > `Exception` > `Go`), `H1` Decision + Receipt slot, and open `UNVERIFIED_RUNTIME`/`H1` items.
- **Full PRR/ORR:** Independent evaluation complete, upstream receipts reconciled, on-call acceptance (or N/A) recorded, total verdict emitted, and any RCA honors `EXIT A-D` + `Counterevidence`.
