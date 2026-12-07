---
name: ops-readiness
description: "Prepare and evaluate production launch readiness with PRR, ORR, SLO alerts, OpenTelemetry, overload/metastability controls, IaC rollback, and GameDays. Use when launching services, tuning reliability, or postmortems."
license: MIT
compatibility: Platform- and language-agnostic; static checks use repository V0 tools, while live load, failover, Chaos, and GameDay drills require human-authorized staging or production environments.
metadata:
  internal: "true"
  layer: "generalist"
  version: "0.1.0"
---

# Production Readiness & Safe Operations

Prepare operational artifacts and run independent launch, reliability, rollback, and incident readiness reviews grounded in repo files, digest-bound CI receipts, and telemetry. (`V0` denotes the repository's deterministic static/CI checks; `H1` denotes named human decision owners.)

## Top-Third Invariants

1. **Dual-Mode Isolation:** Keep **Author Mode** (SLOs, alerts, rollout/rollback plans, GameDay cards, postmortems) separate from **Fresh-Context Evaluation Mode** (PRR/ORR, IaC/rollback audit, incident RCA). Never self-approve in the authoring thread: evaluate in a **fresh context window** or via **clean-reset fallback** (persist artifacts, reset context, evaluate cold). Without isolation, emit the artifact or read-only audit marked `PENDING_INDEPENDENT_EVALUATION`.
2. **Priority-Ordered Max-Risk Verdicts:** Rate each applicable domain independently (`Low`, `Standard`, `High`, `Blocking`), prune inapplicable domains explicitly, never average ordinal scores, and resolve verdicts strictly in order (`No-Go` > `Defer` > `Exception` > `Go`).
3. **`UNVERIFIED_RUNTIME` Boundary:** Static audits never prove live saturation, failover timing, restore fidelity, or assistive-tech accessibility. Tag unproven runtime claims `UNVERIFIED_RUNTIME` with an executable probe, and reconcile open `evidence-review` probes (with owners and deployed digest) before recommending `Go`.
4. **`release_status`-Aware Rollback & Restore:** Read owner-set `release_status` (default `released`) and explicit promises first. Confirmed disposable `pre-release` or greenfield first launches verify owner-confirmed cutover/reset/recovery without phantom `N-1` checks; `released` / live fleets verify bidirectional `N`/`N-1` compatibility and real app-level restore drills failing closed (`No-Go`) on RTO/RPO breach (`checksum != restore`).
5. **Incident Command & Telemetry-Grounded RCA:** Name an Incident Commander (with explicit shift handoff) during live incidents. Enforce `EXIT A-D` stops on causal attribution (*missing metric never equals healthy*, never blocking authorized emergency mitigation or ignoring independent deterministic proof) plus a mandatory `Counterevidence` section.
6. **`H1` Authority:** Humans own launch `Go`/`No-Go`, policy-permitted time-bounded `Exception` waivers (named approver distinct from author; **never overriding non-waivable legal/statutory obligations**), Error Budget Policy, live Chaos/GameDay blast radius, assistive-tech `WCAG-EM`, and representative real-user usability testing.

## Step 1 — Policy Baseline, Untrusted-PR Safety & Applicable `V0` Checks

1. **Trusted policy vs candidate SHA:** Read `AGENTS.md`, `release_status`, and local PRR/runbook templates first; yield to local conventions. On untrusted PRs, pin the **trusted target-branch policy SHA** (`origin/<base>`) and record the **candidate SHA** separately (use `merge-base` for diff comparison only — never read policy from PR `HEAD`).
2. **Safe isolated execution (untrusted PRs):** Run ONLY `V0` checks applicable to the repo's stack (CI, IaC plan JSON, alerts, supply-chain, schemas). **Never execute untrusted PR code, build scripts, or IaC providers locally with reviewer credentials.** Consume vetted isolated CI receipts or run inside an authorized throwaway, unprivileged, no-secret sandbox without write access to the primary repo; otherwise run static read-only inspection and log missing checks and impact. Never run live load, failover, or Chaos without `H1` approval.
3. **One mode per context:** Use **Author Mode** to write grounded artifacts; switch to **Fresh-Context Evaluation Mode** (one domain per fresh worker or clean-reset pass) to audit primary receipts.

## Step 2 — Load One Reference per Domain

| Domain / Trigger | Reference |
| :--- | :--- |
| PRR/ORR, verdict precedence, on-call acceptance, FTA cut sets, digest-bound SLSA/SBOM/VEX/SPDX, a11y | [references/prr-orr-max-risk.md](references/prr-orr-max-risk.md) |
| Metastability prompts, retry/deadline budgets, bounded queues, disjoint open-loop load reconciliation | [references/overload-and-metastability.md](references/overload-and-metastability.md) |
| User-visible SLIs (incl. valid `429`), multi-burn alerts, OTel trust/links, observer isolation, FinOps caps | [references/slo-telemetry-and-finops.md](references/slo-telemetry-and-finops.md) |
| Canary exposure, `preStop`-before-`SIGTERM`, LKG expiry, structured IaC plans, `N-1`, RTO/RPO restore fail-closed | [references/iac-rollback-and-restore.md](references/iac-rollback-and-restore.md) |
| Blast-radius GameDays, real-incident IC handoff, scoped `EXIT A-D`, `Counterevidence`, postmortem follow-through | [references/gameday-and-postmortems.md](references/gameday-and-postmortems.md) |

## Step 3 — Delegate Peer & Stack Lifecycles (One Slot per Slice)

Check the host's installed skill catalog and first-party docs first; load at most **one** matching `stack-*` slot per fresh worker/slice and return receipts to the coordinator (fallback: inspect repo manifests and `V0` configs directly):

- **PostgreSQL (separate slices):** Load `stack-postgres-data`'s `references/migrations-rls.md` for `N-1` DDL safety, OR `stack-postgres-data`'s `references/testing-and-perf.md` in a separate slice for restore receipts and query plans (never both in one worker).
- **Web UI accessibility:** Load `stack-web-ui`'s `references/a11y-rendering.md` (and `spec-tdd`'s `references/a11y-visual-journeys.md` in a test slice if installed) before `H1` assistive-tech evaluation.
- **Native Rust/C++ ABI libraries:** Load `stack-rust`'s `references/unsafe-ffi-formal.md` OR `stack-c-cpp`'s `references/unsafe-ffi-formal.md` (1 slot per slice) to verify target-triple ABI diffs and precompiled `N-1` consumer receipts bound to the deployed digest.
- **Core peers (one slice each; fallback when absent):** Topology/threats -> `system-architect`'s `references/l1-l2-system-architecture-design.md` or `system-architect`'s `references/threat-stpa-fmea-models.md` (otherwise list boundaries/hazards); read-only review -> `evidence-review`'s `references/lens-l1-l2-systems.md` or `evidence-review`'s `references/risk-routing-t0-t4.md` (otherwise cite verbatim `file:line` read-only); Expand-Contract -> `untangle-evolve`'s `references/release-switch-and-expand-contract.md` (otherwise run Expand-Switch-Drain-Contract on `released` services); load/debug -> `harness-gating`'s `references/counted-work-and-load.md` or `spec-tdd`'s `references/scientific-debugging.md` (otherwise require open-loop arrival checks and minimal reproducers).

## Output & Done When

Match completion strictly to the requested mode:
- **Author-Only Mode:** Grounded artifact + open `UNVERIFIED_RUNTIME` probes + empty pre-drill templates where applicable + `PENDING_INDEPENDENT_EVALUATION`.
- **Evaluate-Existing Mode:** Scope header (target, policy SHA, candidate SHA, artifact digest, `release_status`, pruned domains, `V0` receipts), per-domain max-risk table (evidence status, risk tier, recommendation), and open `UNVERIFIED_RUNTIME` / `H1` items.
- **Full PRR/ORR:** Independent evaluation complete (zero self-approval), upstream `evidence-review` defects & `UNVERIFIED_RUNTIME` probes reconciled with owners/digests, named **on-call team acceptance receipt** recorded (or explicit N/A arrangement), priority-ordered verdict emitted, and any RCA honors scoped `EXIT A-D` + `Counterevidence`.
