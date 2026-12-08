# SLOs, Burn-Rate Alerting, OpenTelemetry, Observer Isolation & FinOps Ceilings

Use this reference when authoring or evaluating Service Level Objectives (SLOs), alerting rules, distributed telemetry pipelines, observer-isolation guards, or cloud and LLM cost-amplification ceilings.

## 1. User-Visible Logical SLIs, SLOs & `H1` Error Budget Policy

Measure reliability at the closest boundary to the user or caller contract, never from internal process uptime or bare server `non-5xx` counters alone:

- **Logical user-visible SLI (`good_eligible_events / total_eligible_events`):** Define eligibility, deadline, correctness, caller-side loss, and duplicate suppression explicitly:
  - **Count valid rejected `429`s, caller timeouts, and semantically wrong `200`s as BAD events:** A server counter treating all `non-5xx` responses as good reports `100%` availability while valid in-quota users are shed with `429`, time out before reaching the server, or receive wrong order/payload data!
  - Exclude only genuine expected client validation errors (documented out-of-contract `4xx` or policy-defined abuse/unauthenticated probes) and synthetic liveness probes.
  - Count each logical user operation **once** (suppressing retry inflation in the numerator and denominator), sum raw good and eligible counts before division, and define explicit owner policy for sparse/zero-traffic windows and missing/unknown telemetry.
  - Verify SLI definitions against four concrete controls: a valid in-quota `429`, an expected client `4xx`, a caller-side timeout, and a wrong-result `200`.
- **Realistic SLO targets (`< 100%`):** Align targets to user tolerance over a rolling window (commonly 28 or 30 days) so the remaining **Error Budget** (`1 - SLO`) funds safe releases, migrations, and controlled experiments.
- **`H1`-owned Error Budget Policy:** Every production SLO requires a human-approved policy defining concrete governance when budget burns down (freezing non-reliability feature launches, shifting sprint capacity to reliability/postmortem items, tightening canary gates, and requiring `H1` sign-off for emergency deploys).

## 2. Multi-Window, Multi-Burn-Rate Alerts Linked to Runbooks

Avoid static infrastructure threshold pages (transient CPU spikes or single-minute error blips) that cause alert fatigue and miss slow degradation:

- **Multi-window, multi-burn-rate alerting:** Require BOTH a long window (burn severity) AND a short confirmation window (fast reset after recovery) to breach simultaneously. Starting examples from Google SRE (time-normalized percentages below assume **uniform traffic over a 30-day window** — under variable traffic volume or a 28-day window, compute actual budget spent from eligible event volume):
  - **Fast-burn page (high urgency):** e.g., `14.4x` burn rate over `1h` AND `5m` (`~2%` of a uniform 30-day budget in `1h`), or `6x` over `6h` AND `30m` (`~5%` in `6h`).
  - **Slow-burn ticket (business hours):** e.g., `3x` over `24h` AND `2h`, or `1x` over `3d` AND `6h`.
- **Mandatory runbook link on every paging alert:** Each paging rule MUST carry a valid, version-controlled runbook URL/path containing: symptom summary, user impact, initial verification queries, safe mitigation/rollback steps, and owning team escalation path.
- **Deterministic rule verification:** Validate alert syntax and run synthetic unit tests (including **sparse/no-traffic** and **lost-telemetry / missing-series** cases) using applicable repository `V0` tools (such as `promtool check rules` / `promtool test rules`) in CI.

## 3. OpenTelemetry Correlation, Trust-Boundary Policy & PII-Free Structured Logs

Enable responders to pivot cleanly across metrics, traces, and logs while respecting trust boundaries, batch topologies, and sampling limits:

1. **Protocol-appropriate context propagation & trust boundaries:** Use the carrier/propagator defined for each protocol (`traceparent`/`tracestate` where applicable). At untrusted public edges, apply an explicit **trust-boundary policy** (restart or sanitize untrusted inbound trace IDs where privacy/security requires rather than propagating blindly). For multi-producer async batch consumers, attach **OpenTelemetry span links** to producer contexts rather than forcing a single arbitrary parent.
2. **Sampling-aware log correlation:** Attach `trace_id` and `span_id` to structured logs whenever a valid trace context exists. Because head/tail sampling can drop an individual failing request, do not assume every firing metric alert has a guaranteed failing exemplar span — retain aggregate metric evidence, correlate retained samples, and surface sampling/missingness explicitly. Test an untrusted inbound trace, a mixed-producer batch, and both sampled and unsampled failure paths.
3. **PII-free & secret-free telemetry:** Redact authorization headers, session cookies, API keys, passwords, raw emails, payment PANs, national IDs, and unredacted request/response bodies at logger and collector processor boundaries, backed by negative tests (treating fixtures as regression guards, never universal proof of PII absence).
4. **Strict metric cardinality bounds:** Keep metric labels low-cardinality (route template, status class, operation, region) — never placing unbounded IDs (user IDs, large-scale tenant slugs, request IDs, raw parameterized URLs, free-form exceptions) in metric labels; carry high-cardinality context in structured logs and sampled traces.

## 4. Observer Isolation & Telemetry Pipeline Safety

Observability tooling must neither distort the measurements it reports nor destabilize the service it monitors:

- **Observer-effect isolation:** Attribute collector, profiler, cluster-snapshot, and synthetic-probe overhead separately from target application telemetry (for example, an operational collector issuing large API-server `LIST` queries can spike control-plane p99 latency; never misattribute collector load to the target workload).
- **Fail-open bounded export:** Configure bounded in-memory queues, batch timeouts, and explicit drop counters on OTel SDKs/collectors so a slow or unreachable telemetry backend degrades observability gracefully instead of blocking request threads or causing OOM crashes.
- **Untrusted telemetry sanitization:** When diagnostic pipelines ingest pod logs, Kubernetes annotations, HTTP headers, or user-supplied error messages, treat those strings strictly as untrusted data (mask secrets and isolate from executable instructions or prompt-injection paths).

## 5. FinOps Hard Spend Ceilings vs. Alerts & Optimizations

Explicitly separate **hard spend/admission caps** (which prevent overspend upfront), **delayed billing alerts** (which detect an overrun *after* spend occurs), and **expected-cost optimizations** (such as caches, which provide zero worst-case cap at 0% hit rate!):

| Amplification Vector | What to Inspect | Hard Ceiling (Upfront) vs. Detection / Optimization |
| :--- | :--- | :--- |
| **Network & Storage Egress** | Cross-AZ/region chatty RPCs, NAT hairpinning, uncached object fetches | **Hard cap:** egress/transfer quotas & rate limits. **Opt/Alert:** locality routing, VPC endpoints/caches, egress budget alerts. |
| **Telemetry & Data Scans** | High-cardinality metrics, hot-path `DEBUG` logs, 100% traces, unpartitioned scans | **Hard cap:** label allowlists, ingest rate caps, query byte caps. **Opt/Alert:** sampling, retention tiers, spend alerts. |
| **Compute & Retry Fan-Out** | Unbounded `maxReplicas`, retries multiplying billable 3rd-party calls | **Hard cap:** hard replica ceilings, retry budgets, per-tenant rate quotas. **Alert:** anomaly spend alerts. |
| **LLM & Agent Fan-Out** | Recursive/parallel model calls, uncached prompts, uncapped escalation loops | **Hard cap:** per-tenant token/spend quotas & max step/fan-out limits. **Opt/Alert:** semantic/prompt caching, anomaly billing alerts. |

For every claimed ceiling, specify the **protected budget, quota unit/window, meter, and worst-case bound** (`concurrency * replicas * duration * fan-out * unit_price`), and test rejection and tenant attribution under overrun. For upstream architecture cost/reliability tradeoffs, load `system-architect`'s `references/l1-l2-system-architecture-design.md` if installed; otherwise document dominant cost multipliers directly.

## Done When

1. Critical user journeys define user-visible logical SLIs (verified on valid `429`, expected `4xx`, caller timeout, and wrong `200`), `< 100%` SLOs, and an `H1`-approved Error Budget Policy.
2. Multi-window burn-rate alerts normalize accurately for traffic volume/window length, link to verified runbooks, and pass repo `V0` syntax and unit tests (including sparse/missing series).
3. Trust-boundary trace policy, batch span links, sampling-aware correlation, PII redaction, cardinality limits, observer isolation, fail-open export, and worst-case-bounded FinOps hard ceilings (distinct from delayed billing alerts) are verified with primary anchors.
