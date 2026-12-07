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

Prepare operational artifacts and run independent launch, reliability, rollback, and incident readiness reviews grounded in repo files, CI receipts, and telemetry.

## Top-Third Invariants

1. **Dual-Mode Isolation:** Keep **Author Mode** (SLOs, alerts, rollout/rollback plans, GameDay cards, postmortems) separate from **Fresh-Context Evaluation Mode** (early-engagement PRR/ORR, IaC/rollback audit, incident RCA). Never self-approve a service or plan authored in the same thread: evaluate in a **fresh context window** reading repo files directly, or via a **clean-reset sequential single-agent fallback** (save artifacts to disk, reset context, then evaluate cold).
2. **Max-Risk Dimension Tiering:** Rate launch readiness by the **highest-risk applicable dimension** (`Low`, `Standard`, `High`, `Blocking`) and prune inapplicable domains explicitly. Never average ordinal `1-5` scores into a composite rating.
3. **`UNVERIFIED_RUNTIME` Boundary:** Static code, IaC, and config audits cannot prove live saturation cliffs, recovery hysteresis, failover timing, restore fidelity, or assistive-tech accessibility. Tag unproven runtime claims `UNVERIFIED_RUNTIME` with an executable probe or `H1` gate.
4. **Backward-Read Rollback & Real Restore:** Verify `N-1` pods read/write rows, cache entries, and events written by `N`, and require real app-level restore drills (`checksum != restore`). Check `release_status` (`pre-release` vs `released`; default `released`) in `AGENTS.md` first.
5. **Telemetry-Grounded RCA (`EXIT A-D` + `Counterevidence`):** Enforce `EXIT A-D` stops (*missing metric never equals healthy*) and a mandatory `Counterevidence` field in every RCA and postmortem.
6. **`H1` Authority:** Humans retain sole authority over launch `Go`/`No-Go`, time-bounded PRR `Exception` waivers (named approver distinct from author), Error Budget Policy, live Chaos/GameDay blast radius, assistive-tech `WCAG-EM`, and `10 +/- 2` real-user usability testing.

## Step 1 — Mode, Policy Baseline & `V0` Floor

1. **Base policy & Scenario B deference:** Read `AGENTS.md`, `release_status`, and local PRR/runbook templates first. On untrusted PRs, read policy and CI definitions from `origin/<base>` (`merge-base`), never PR `HEAD`.
2. **Run `V0` checks first:** Run repo CI, IaC, alert, supply-chain, and schema validators (`actionlint`, `zizmor`, `checkov`, `trivy`, `promtool`, rendered IaC plan JSON) before prose review. Never run live load, failover, or Chaos commands without `H1` approval.
3. **One mode per context:** Use **Author Mode** to write artifacts grounded in live files/telemetry; switch to **Fresh-Context Evaluation Mode** (one domain per fresh worker or clean-reset pass) to audit primary receipts.

## Step 2 — Load One Reference per Domain

| Domain / Trigger | Reference |
| :--- | :--- |
| PRR/ORR, max-risk tiering, FTA SPOF cut sets, SLSA/SBOM/VEX, SPDX, WCAG-EM/EAA/ADA | [references/prr-orr-max-risk.md](references/prr-orr-max-risk.md) |
| 9 metastable loops, `<= 10%` retry budgets + jitter, timeouts, bounded queues, shedding, hysteresis | [references/overload-and-metastability.md](references/overload-and-metastability.md) |
| SLIs/SLOs, Error Budget Policy, multi-burn alerts + runbooks, OTel `traceparent`, observer isolation, FinOps | [references/slo-telemetry-and-finops.md](references/slo-telemetry-and-finops.md) |
| Canary/blue-green, kill switches, `SIGTERM` drain, config caps, IaC replacement/drift, `N-1` rollback, restore | [references/iac-rollback-and-restore.md](references/iac-rollback-and-restore.md) |
| Blast-radius-bounded GameDay/Chaos cards, blameless postmortems, `EXIT A-D` RCA, `Counterevidence`, follow-through | [references/gameday-and-postmortems.md](references/gameday-and-postmortems.md) |

## Step 3 — Delegate Peer & Stack Lifecycles

Load `<= 1` matching `stack-*` slot per worker (check `.agents/skills/` and installed first-party skills first; else inspect repo manifests and `V0` configs):

- **PostgreSQL rollback & restore:** Load `stack-postgres-data`'s `references/migrations-rls.md` (`N-1` DDL safety) and `stack-postgres-data`'s `references/testing-and-perf.md` (real restore/query plans).
- **Web UI accessibility:** Load `stack-web-ui`'s `references/a11y-rendering.md` (and `spec-tdd`'s `references/a11y-visual-journeys.md` if installed) before `H1` assistive-tech checks.
- **Core peers (fallback when absent):**
  - Topology/ADRs & threats: load `system-architect`'s `references/l1-l2-system-architecture-design.md` or `system-architect`'s `references/threat-stpa-fmea-models.md` (*fallback:* document trust boundaries and failure modes in the dossier).
  - Read-only code/IaC review: load `evidence-review`'s `references/lens-l1-l2-systems.md` or `evidence-review`'s `references/risk-routing-t0-t4.md` in a fresh context (*fallback:* cite verbatim `file:line` anchors read-only).
  - Expand-Contract deploys: load `untangle-evolve`'s `references/release-switch-and-expand-contract.md` (*fallback:* enforce expand-before-contract on `released` services).
  - Load harnesses & reproducers: load `harness-gating`'s `references/counted-work-and-load.md` or `spec-tdd`'s `references/scientific-debugging.md` (*fallback:* require open-loop arrival checks and minimal reproducers).

## Output & Done When

Report **(1)** scope header (target, SHA/timestamp, `release_status`, mode, pruned domains, `V0` results), **(2)** per-domain max-risk table (`Low`/`Standard`/`High`/`Blocking` + receipts + `Go`/`No-Go`/`Defer`/`Exception`), and **(3)** `UNVERIFIED_RUNTIME` probes + named `H1` sign-offs.

**Done when:** authoring and evaluation ran in isolated contexts (zero self-approval), every applicable domain has a primary-evidence max-risk tier (zero ordinal averages), unproven runtime claims carry `UNVERIFIED_RUNTIME` probes/`H1` handoffs, and any RCA satisfies `EXIT A-D` plus `Counterevidence`.
