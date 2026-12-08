# GameDays, Real-Incident Command, Scoped `EXIT A-D` RCA & Blameless Postmortems

Use this reference when authoring a blast-radius-bounded GameDay or Chaos experiment card, managing real-incident command handoff, conducting a telemetry-grounded RCA, or writing/reviewing a blameless postmortem.

## 1. Blast-Radius-Bounded GameDay & Chaos Experiment Plans (`H1` Authority)

Live fault injection against shared staging or production is strictly **`H1`-authorized**: agents draft experiment cards, analyze drill telemetry, and document follow-ups, but NEVER execute unapproved live Chaos faults. Enforce **`prefail`-only / never `prepass`** (a skipped or unexecuted drill never certifies readiness), prefer **gray / fail-slow** fault injection alongside binary fail-stop kills, and mark **ineffective fault injection `inconclusive`** (never green).

Every GameDay / Chaos experiment card MUST specify these pre-execution controls plus a separate empty post-drill receipt before `H1` sign-off:

1. **Target failure mode & steady-state hypothesis:** Exact fault to inject (zone drain, gray slowdown, dependency timeout/5xx, replica promotion, expired secret, queue delay) and quantitative user-visible SLI bounds. **Empty-selection strict no-op:** verify that an empty fault-target selector resolves to **zero targets (no-op)**, never defaulting to the whole fleet!
2. **Mapped blast radius & shared-dependency check:** Start in isolated staging, a synthetic cohort, or a bounded canary cell (e.g., `<= 1%` traffic); map **every shared dependency** (database, control plane, identity service, observer, abort path) and maximum cumulative impact so a shared-store fault is never mislabeled as a "1% cohort".
3. **Explicit quantitative stop/abort conditions, telemetry-lag bound & missing-telemetry freeze:** Hard thresholds and timeouts triggering immediate halt (error-budget burn, unexpected cross-tenant impact, rollback/control-plane spike, or **telemetry/observer blindness — hold/abort immediately on missing telemetry**!). Verify **abort telemetry lag << harm timescale** (never guard a seconds-scale failure with a 5-minute delayed metric).
4. **Injector-side local auto-expiry TTL & externally reachable halt trigger:** Require a local **dead-man's-switch TTL on the fault injector itself** (with a **lost-signal expiry rehearsal** proving faults self-clear if both telemetry and abort channels die) PLUS a pre-tested external halt/recovery command verified from outside the injected failure domain, and named Incident Commander, Operations Lead, and Safety Observer roles.
5. **Observer isolation check:** Confirm monitoring, alerting, and paging sit outside the injected failure domain.
6. **Separate Post-Drill Closure Receipt (supplied empty pre-sign-off; populated to close drill):** Distinguish an approved card from a **closed drill**! Closing requires confirming: **all injected faults cleared**, provider post-actions completed, baseline routing/config restored, **both target and control journeys recovered** within the declared interval, observed TTD/TTM, runbook gaps, unpredicted side effects, and a named owner for any residual harm.

## 2. Real-Incident Command Separation & Scoped `EXIT A-D` Causal Stops

During a **live production incident**, separate **stabilization/containment** from **root-cause attribution**:

- **ICS role separation & read-back handoff:** Explicitly separate **Incident Commander (IC)** (coordination and decisions — NOT hands-on keyboard mutator; holds unfilled roles only until delegated), **Operations Lead (OL)** (accountable state-mutation authority — may delegate scoped, non-conflicting mitigations to explicitly assigned responders logging to a shared change log while keeping exclusive control over conflicting actions), and **Communications Lead (CL)** (stakeholder updates). Name channel, affected region/cohort/versions, and authorized mutation scope immediately. On any shift handoff, transfer IC authority, impact state, active/tried mitigations, open unknowns, and next update time — **outgoing IC stands down ONLY after explicit incoming-IC read-back acknowledgement**. Capture **proportional volatile forensic snapshots** (threads/connections/metrics) before destructive restarts when safe within stabilization bounds.
- **Scoped `EXIT A-D` stops (govern causal attribution ONLY — NEVER block emergency mitigation!):**
  - `EXIT A-D` prevents declaring an unproven root cause (*a missing or silent metric NEVER equals healthy*), while **never suspending authorized emergency mitigation/rollback** and **never suppressing an independently established deterministic mechanism** (e.g., audit log + deploy diff + deterministic replay proving a bad config push).
  - Apply each stop strictly to the causal hypothesis depending on the missing or confounded signal:

| Hard Stop | Trigger Condition | Mandatory Action (Scoped to Affected Hypothesis) |
| :--- | :--- | :--- |
| **`EXIT A`** | **Missing or Uncorrelated Telemetry:** Required SLI, trace, profile, or log stream is absent, truncated, unsampled, or disconnected from deploy SHAs. | Stop attributing cause via the missing signal. Mark that hypothesis `UNVERIFIED_RUNTIME` and file a priority instrumentation action item. |
| **`EXIT B`** | **No Qualified Baseline / Confounded Window:** No comparable healthy window exists, or concurrent deploys, traffic-mix shifts, or collector overhead confound the delta. | Halt causal delta claims relying on that window; isolate the confounder, capture a clean comparison, or rely only on independent deterministic proof. |
| **`EXIT C`** | **Lens Interpretation Limit Reached:** Active telemetry cannot distinguish competing mechanisms (allocation churn vs retained leak, lock waiter vs holder, client timeout vs server stall). | State the exact lens limitation explicitly and prescribe the discriminating secondary profile/probe required. |
| **`EXIT D`** | **Hypothesis Refuted by Primary Data:** Metrics, traces, logs, or replays contradict the suspected cause. | Drop the refuted hypothesis explicitly rather than rationalizing around contradictory evidence. |

## 3. Mandatory `Counterevidence` Field

Every RCA and postmortem MUST include a dedicated **`Counterevidence`** section before finalizing root mechanisms:

- **Disconfirming checks executed:** List the specific metrics, traces, profiles, logs, or code paths inspected that *could* have disproved the leading hypothesis, and quote what they actually showed.
- **Competing hypotheses evaluated (proportional to evidence):** List the plausible competing explanations relevant to the symptoms and cite primary evidence ruling each out — or leave unruled alternatives open as `UNVERIFIED_RUNTIME` with the discriminating probe needed (no arbitrary quota of invented alternatives).

## 4. Blameless Postmortem Structure (Anti-"5 Whys" & Hindsight-Free)

Treat human actions during an incident as symptoms of missing guardrails, ambiguous runbooks, or fragile tools — never as the root cause. **Forbid linear single-root-cause "5 Whys" reductions and hindsight-biased timelines** (describe what signals and constraints were visible at decision time, not what responders "should have noticed"):

1. **Executive Summary & User Impact:** Affected user journeys, duration, severity, and **SLO / Error Budget burned** — reported as an exact value, a **bounded interval**, or **`UNKNOWN` (stating denominator and observation gap)** whenever missing telemetry prevents exact calculation (never fabricate precision).
2. **Exact UTC Timeline (3 recovery milestones):** Timestamped sequence from trigger -> alert/detection -> triage -> **containment** -> **write-reopening** (when applicable) -> **full drain/recovery** (recording TTD, TTM, and explicit IC read-back handoffs).
3. **Contributing Socio-Technical Factors & Mechanisms:** Separate immediate trigger, amplifying loops (retries, queues, config bounds), detection lag, and mitigation friction.
4. **Counterevidence & Open Unknowns:** Populated `Counterevidence` block plus scoped `EXIT A-D` boundaries or `UNVERIFIED_RUNTIME` items.
5. **What Worked Well:** Controls, alerts, kill switches, or runbooks that contained blast radius and should be preserved.
6. **Prior-Incident Links:** Explicitly link recurring failure modes to prior postmortems or known PRR exceptions so systemic patterns surface.

## 5. Durable Follow-Through, Writer-Fencing Direction & Residual-Risk Re-Evaluation

Convert every high-priority RCA or GameDay finding into a tracked, durable guardrail with one named owner, issue link, due date, and **open-AI age tracking stratified by priority** (preventing postmortem action-item rot):

- **Hierarchy of Controls screening & closure verification:** Reject weak administrative actions ("remind team", "retrain", "update wiki") as sole `P0`/`P1` remediations — prioritize elimination, substitution, and automated engineering/`V0` controls (IaC lifecycle guards, config bounds, burn-rate alert tests). Close high-priority fixes only after verifying **both** the target fault path AND a valid non-regression control.
- **Single-writer failover & failback fencing direction (CRITICAL — never invert!):**
  - **Forward failover (e.g., replica promotion):** Verify **old-writer fencing/exclusion** (or verified managed-service fencing) and reconcile indeterminate writes BEFORE opening writes on the new primary.
  - **Reverting a writer switch (failback from new writer back to old writer):** (1) **Fence/exclude the currently active NEW writer first** (proving stale-route write rejection on the new path — fencing only the old writer permits split-brain!), (2) preserve both histories and **reconcile all writes accepted on the new path** (plus indeterminate operations) into the target store confirming the old writer can safely process them, and (3) only then reopen write authority on the old path.
- **Missing behavioral or load guard:** Hand off to `spec-tdd`'s `references/scientific-debugging.md` for minimal reproducers or `harness-gating`'s `references/counted-work-and-load.md` for counted-work/open-loop checks if installed; otherwise add targeted regression and load checks directly.
- **Structural resilience or architecture fix:** Hand off to `untangle-evolve`'s `references/diagnostic-lens-and-hotspots.md` or `system-architect`'s `references/l1-l2-system-architecture-design.md` if installed; otherwise file a tracked architecture remediation ADR.
- **Independent fix verification & PRR re-evaluation:** Hand off the remediation diff to `evidence-review`'s `references/risk-routing-t0-t4.md` in a fresh context window if installed (otherwise review in a clean-reset session against primary evidence), and update the service's PRR dossier to re-evaluate residual risk.

## Done When

1. GameDay/Chaos cards enforce `prefail`-only, empty-selection strict no-op, shared-dependency mapping, abort-lag << harm timescale, missing-telemetry abort/freeze, injector-side local TTL + lost-signal test, external halt trigger, `H1` sign-off, and a separate post-drill closure gate verifying all injected faults cleared and target + control journeys recovered.
2. Live incidents enforce IC/OL/CL separation, read-back handoff acknowledgement, proportional forensic capture, scoped `EXIT A-D` stops without blocking emergency mitigation or suppressing deterministic proof, and proportional `Counterevidence`.
3. Blameless, hindsight-free postmortems (zero "5 Whys") record 3-stage UTC recovery milestones, honest impact bounds, prior-incident links, Hierarchy-of-Controls owned actions with priority-stratified age tracking, correct failover/failback writer fencing, and fault+control closure + PRR re-evaluation.
