# GameDays, Real-Incident Command, Scoped `EXIT A-D` RCA & Blameless Postmortems

Use this reference when authoring a blast-radius-bounded GameDay or Chaos experiment card, managing real-incident command handoff, conducting a telemetry-grounded RCA, or writing/reviewing a blameless postmortem.

## 1. Blast-Radius-Bounded GameDay & Chaos Experiment Plans (`H1` Authority)

Live fault injection against shared staging or production is strictly **`H1`-authorized**: agents draft experiment cards, analyze drill telemetry, and document follow-ups, but NEVER execute unapproved live Chaos faults.

Every GameDay / Chaos experiment card MUST specify five pre-execution fields plus an empty post-drill receipt template before `H1` sign-off:

1. **Target failure mode & steady-state hypothesis:** Exact fault to inject (zone drain, dependency timeout/5xx, read-replica promotion, expired secret, queue delay) and quantitative user-visible SLI metrics (timely logical goodput, error/shed ratio, p99 latency) expected to stay within bounds.
2. **Mapped blast radius & shared-dependency check:** Start in isolated staging, a synthetic test cohort, or a bounded canary cell (for example `<= 1%` traffic); explicitly map **every shared dependency** (shared database, control plane, identity service, observer, abort path) and maximum cumulative impact so a fault hitting a shared store is never mislabeled as a "1% cohort".
3. **Explicit quantitative stop / abort conditions:** Hard thresholds and timeout limits triggering immediate halt (user-visible error budget burn firing, unexpected cross-tenant impact, rollback/control-plane latency spike, or telemetry/observer blindness).
4. **Independently reachable pre-tested halt / rollback trigger:** Exact fault-removal and recovery command verified **from outside the injected failure domain** before injection starts, plus named Incident Commander and Safety Observer roles.
5. **Observer isolation check:** Confirm monitoring, alerting, and paging paths sit outside the injected failure domain so operators cannot go blind mid-drill.
6. **Post-drill receipt template (supplied empty pre-sign-off; populated after execution):** Fields for observed vs expected behavior, actual Time-to-Detect (TTD), Time-to-Mitigate (TTM), runbook gaps, and every unpredicted side effect.

## 2. Real-Incident Command Handoff & Scoped `EXIT A-D` Causal Stops

During a **live production incident**, separate **stabilization/containment** from **root-cause attribution**:

- **Explicit Incident Commander (IC) ownership & shift handoff:** Name the active Incident Commander, communication channel, affected region/cohort/versions, and authorized mitigation/mutation scope immediately. On any shift or role handoff, explicitly transfer IC authority, current impact state, active/tried mitigations, open unknowns, and next stakeholder update timestamp.
- **Scoped `EXIT A-D` stops (govern causal attribution ONLY — NEVER block emergency mitigation!):**
  - `EXIT A-D` prevents declaring an unproven root cause (*a missing or silent metric NEVER equals a healthy component*), while **never suspending authorized emergency mitigation/rollback** by the Incident Commander and **never suppressing an independently established deterministic mechanism** (for example, an audit log + deploy diff + deterministic replay proving a bad config push even if a historical baseline metric window is absent).
  - Apply each stop to the specific causal hypothesis that depends on the missing or confounded signal:

| Hard Stop | Trigger Condition | Mandatory Action (Scoped to Affected Hypothesis) |
| :--- | :--- | :--- |
| **`EXIT A`** | **Missing or Uncorrelated Telemetry:** Required SLI, trace, profile, or log stream is absent, truncated, unsampled, or disconnected from deploy SHAs. | Stop attributing cause via the missing signal. Mark that hypothesis `UNVERIFIED_RUNTIME` and file a priority instrumentation action item. |
| **`EXIT B`** | **No Qualified Baseline / Confounded Window:** No comparable healthy window exists, or concurrent deploys, traffic-mix shifts, or collector overhead confound the delta. | Halt causal delta claims relying on that window; isolate the confounder, capture a clean comparison, or rely only on independent deterministic proof. |
| **`EXIT C`** | **Lens Interpretation Limit Reached:** Active telemetry cannot distinguish competing mechanisms (allocation churn vs retained leak, lock waiter vs holder, client timeout vs server stall). | State the exact lens limitation explicitly and prescribe the discriminating secondary profile/probe required. |
| **`EXIT D`** | **Hypothesis Refuted by Primary Data:** Metrics, traces, logs, or replays contradict the suspected cause. | Drop the refuted hypothesis explicitly rather than rationalizing around contradictory evidence. |

## 3. Mandatory `Counterevidence` Field

Every RCA and postmortem MUST include a dedicated **`Counterevidence`** section before finalizing root mechanisms:

- **Disconfirming checks executed:** List the specific metrics, traces, profiles, logs, or code paths inspected that *could* have disproved the leading hypothesis, and quote what they actually showed.
- **Competing hypotheses evaluated (proportional to evidence):** List the plausible competing explanations (such as upstream traffic shift, downstream lock contention, bad config rollout, or observer artifact) relevant to the symptoms and cite the primary evidence that ruled each out — or keep remaining unruled alternatives explicitly open as `UNVERIFIED_RUNTIME` with the discriminating probe needed (no arbitrary fixed quota of invented alternatives).

## 4. Blameless Postmortem Structure & Past-Incident Linking

Treat human actions during an incident as symptoms of missing guardrails, ambiguous runbooks, or fragile tools — never as the root cause:

1. **Executive Summary & User Impact:** Clear statement of affected user journeys, duration, severity, and **SLO / Error Budget burned** — reported as an exact value, a **bounded interval**, or **`UNKNOWN` (stating denominator and observation gap)** whenever missing telemetry prevents exact calculation (never fabricate precision).
2. **Exact UTC Timeline:** Timestamped sequence from trigger -> alert/detection -> triage -> mitigation -> full recovery (recording TTD, TTM, and any IC handoffs).
3. **Contributing Factors & Root Mechanisms:** Separate immediate trigger, amplifying loops (retries, queues, config bounds), detection lag, and mitigation friction.
4. **Counterevidence & Open Unknowns:** Populated `Counterevidence` block plus any scoped `EXIT A-D` boundaries or `UNVERIFIED_RUNTIME` items.
5. **What Worked Well:** Controls, alerts, kill switches, or runbooks that contained blast radius and should be preserved.
6. **Prior-Incident Links:** Explicitly link recurring failure modes to previous postmortems or known PRR exceptions so systemic themes surface instead of repeating silently.

## 5. Durable Follow-Through, Rollback Safety & Residual-Risk Re-Evaluation

Convert every high-priority RCA or GameDay finding into a tracked, durable guardrail with one named owner, issue link, and due date:

- **Static / CI / IaC / Alert gap:** Encode into repo `V0` checks, IaC lifecycle guards, config size/expiry bounds, or burn-rate alert tests.
- **Writer-cutover rollback check:** Before reverting a writer switch during recovery or remediation, verify old-writer exclusion and reconciliation of writes accepted on the new path.
- **Missing behavioral or load guard:** Hand off to `spec-tdd`'s `references/scientific-debugging.md` for minimal reproducer tests or `harness-gating`'s `references/counted-work-and-load.md` for counted-work and open-loop load checks if installed; otherwise add targeted regression and load checks directly.
- **Structural resilience or architecture fix:** Hand off to `untangle-evolve`'s `references/diagnostic-lens-and-hotspots.md` or `system-architect`'s `references/l1-l2-system-architecture-design.md` if installed; otherwise file a tracked architecture remediation ADR.
- **Independent fix verification & PRR re-evaluation:** Hand off the remediation diff to `evidence-review`'s `references/risk-routing-t0-t4.md` in a fresh context window if installed (otherwise review in a clean-reset session against primary evidence), and update the service's PRR dossier to re-evaluate residual risk.

## Done When

1. GameDay/Chaos cards map shared dependencies, define steady-state metrics, quantitative stop conditions, an externally reachable pre-tested halt command, an empty pre-drill receipt template, and explicit `H1` sign-off before execution.
2. Live incidents establish explicit IC ownership/handoff; RCAs honor scoped `EXIT A-D` stops without blocking emergency mitigation or suppressing deterministic proof, and include proportional `Counterevidence`.
3. Blameless postmortems report honest impact bounds, link prior recurring incidents, and convert critical gaps into owned durable `V0`, test, architecture, and PRR re-evaluation items.
