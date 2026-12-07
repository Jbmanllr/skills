# GameDays, Chaos Planning, Telemetry-Grounded RCA (`EXIT A-D`) & Blameless Postmortems

Use this reference when authoring a blast-radius-bounded GameDay or Chaos experiment card, conducting a telemetry-grounded backend performance or incident Root Cause Analysis (RCA), or writing/reviewing a blameless postmortem.

## 1. Blast-Radius-Bounded GameDay & Chaos Experiment Plans (`H1` Authority)

Live fault injection against shared staging or production is strictly **`H1`-authorized**: agents draft experiment cards, analyze drill telemetry, and document follow-ups, but NEVER execute unapproved live Chaos faults.

Every GameDay / Chaos experiment card MUST specify six fields before `H1` sign-off:

1. **Target failure mode & steady-state hypothesis:** Exact fault to inject (zone drain, dependency timeout/5xx, read-replica promotion, expired secret, queue delay) and quantitative SLI metrics (goodput, error rate, p99 latency) expected to stay within bounds.
2. **Bounded blast radius:** Start in isolated staging, a synthetic test tenant cohort, or a single canary cell (`<= 1%` traffic); never inject unverified faults globally.
3. **Explicit quantitative stop / abort conditions:** Hard thresholds that trigger immediate halt (for example: user-facing error budget burn alert firing, unexpected cross-tenant impact, rollback/control-plane latency spike, or telemetry/observer blindness).
4. **Pre-tested halt / rollback trigger:** Exact one-command fault removal and recovery command verified before injection starts, plus named Incident Commander and Safety Observer roles.
5. **Observer isolation check:** Confirm monitoring, alerting, and paging paths sit outside the injected failure domain so operators cannot go blind mid-drill.
6. **Drill receipt:** Record observed vs expected behavior, actual Time-to-Detect (TTD), Time-to-Mitigate (TTM), runbook gaps, and every unpredicted side effect.

## 2. Telemetry-Grounded RCA & Hard `EXIT A-D` Stops

Ground every backend performance or outage RCA in primary evidence (SLI metrics, distributed traces, continuous profiles, structured logs, exact deploy/config SHAs) comparing the incident window against a qualified healthy baseline window.

Enforce **four hard `EXIT` stops** — *a missing or silent metric NEVER equals a healthy component*:

| Hard Stop | Trigger Condition | Mandatory Action |
| :--- | :--- | :--- |
| **`EXIT A`** | **Missing or Uncorrelated Telemetry:** Required SLI, trace, profile, or log stream is absent, truncated, unsampled, or disconnected from deploy SHAs. | Stop root-cause attribution immediately. Mark cause `UNVERIFIED_RUNTIME` and file a priority instrumentation action item. |
| **`EXIT B`** | **No Qualified Baseline / Confounded Window:** No comparable healthy traffic window exists, or concurrent deploys, traffic-mix shifts, or observer/collector overhead confound the delta. | Halt causal claims; isolate the confounder or capture a clean baseline comparison before proceeding. |
| **`EXIT C`** | **Lens Interpretation Limit Reached:** Active telemetry cannot distinguish competing mechanisms (for example: allocation churn vs retained heap leak, lock waiter vs lock holder, client timeout vs server stall). | State the exact lens limitation explicitly and prescribe the discriminating secondary profile/probe required. |
| **`EXIT D`** | **Hypothesis Refuted by Primary Data:** Metrics, traces, or profiles contradict the suspected cause. | Drop the refuted hypothesis explicitly rather than rationalizing around contradictory evidence. |

## 3. Mandatory `Counterevidence` Field

Every RCA and postmortem MUST include a dedicated **`Counterevidence`** section before finalizing root mechanisms:

- **Disconfirming checks executed:** List the specific metrics, traces, profiles, logs, or code paths inspected that *could* have disproved the leading hypothesis, and quote what they actually showed.
- **Alternative hypotheses considered:** Name at least two plausible competing explanations (such as upstream traffic shift, downstream lock contention, bad config rollout, or observer artifact) and cite the primary evidence that ruled each out — or keep it explicitly open as `UNVERIFIED_RUNTIME`.

## 4. Blameless Postmortem Structure & Past-Incident Linking

Treat human actions during an incident as symptoms of missing guardrails, ambiguous runbooks, or fragile tools — never as the root cause:

1. **Executive Summary & User Impact:** Clear statement of affected user journeys, duration, severity, and exact **SLO / Error Budget burned**.
2. **Exact UTC Timeline:** Timestamped sequence from trigger -> alert/detection -> triage -> mitigation -> full recovery (recording TTD and TTM).
3. **Contributing Factors & Root Mechanisms:** Separate immediate trigger, amplifying loops (retries, queues, config bounds), detection lag, and mitigation friction.
4. **Counterevidence & Open Unknowns:** Populated `Counterevidence` block plus any `EXIT A-D` boundaries or `UNVERIFIED_RUNTIME` items.
5. **What Worked Well:** Controls, alerts, kill switches, or runbooks that contained blast radius and should be preserved.
6. **Prior-Incident Links:** Explicitly link recurring failure modes to previous postmortems or known PRR exceptions so systemic themes surface instead of repeating silently.

## 5. Durable Follow-Through (Anti-Shelfware Conversion)

Convert every high-priority RCA or GameDay finding into a tracked, durable guardrail with one named owner, issue link, and due date:

- **Static / CI / IaC / Alert gap:** Encode into repo `V0` checks, IaC lifecycle guards, config size bounds, or burn-rate alert tests.
- **Missing behavioral or load guard:** Hand off to `spec-tdd`'s `references/scientific-debugging.md` for minimal reproducer tests or `harness-gating`'s `references/counted-work-and-load.md` for counted-work and open-loop load checks if installed.
- **Structural resilience or architecture fix:** Hand off to `untangle-evolve`'s `references/diagnostic-lens-and-hotspots.md` or `system-architect`'s `references/l1-l2-system-architecture-design.md` if installed.
- **Independent fix verification:** Hand off the remediation diff to `evidence-review`'s `references/risk-routing-t0-t4.md` in a fresh context window if installed (*fallback:* review remediation code in a clean-reset session against primary evidence).

## Done When

1. GameDay/Chaos cards define steady-state metrics, bounded blast radius, quantitative stop conditions, pre-tested halt commands, and explicit `H1` sign-off before execution.
2. RCAs honor `EXIT A-D` stops without treating missing metrics as healthy and include a concrete `Counterevidence` section.
3. Blameless postmortems link prior recurring incidents and translate every critical gap into a tracked durable `V0`, alert, test, or architecture action item.
