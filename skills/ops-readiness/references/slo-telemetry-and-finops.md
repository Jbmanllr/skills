# SLOs, Burn-Rate Alerting, OpenTelemetry, Observer Isolation & FinOps Ceilings

Use this reference when authoring or evaluating Service Level Objectives (SLOs), alerting rules, distributed telemetry pipelines, observer-isolation guards, or cloud and LLM cost-amplification ceilings.

## 1. User-Visible Logical SLIs, SLOs & `H1` Error Budget Policy

Measure reliability at the closest boundary to the user or caller contract, never from internal process uptime or bare server `non-5xx` counters alone:

- **Logical user-visible SLI (`good_eligible_events / total_eligible_events`):** Define eligibility, deadline, correctness, caller-side loss, and duplicate suppression explicitly:
  - **Count valid in-quota `429`s, caller timeouts, and semantically wrong `200`s as BAD events:** Treating all `non-5xx` responses as good reports `100%` availability while valid in-quota users are shed, time out, or get corrupt responses!
  - **Classify `429`s & `4xx` accurately (anti-FP):** Separate **valid in-quota `429`s** (BAD availability events) from **contractual over-quota `429`s** for legitimate authenticated tenants exceeding their purchased tier (track under quota/capacity telemetry separately from availability) and documented client validation `4xx` / abuse / synthetic-probe exclusions.
  - **Mergeable latency sketches & success-only latency SLIs:** **Strictly forbid non-mergeable `avg(p99)` or `max(p99)` to estimate fleet quantiles across instances/shards** (cannot recover true fleet quantiles and can distort fleet latency by orders of magnitude depending on shard weights/distributions — require mergeable histograms/sketches such as `DDSketch`, OTel `ExponentialHistogram`, or Prometheus Native Histograms; label `max(p99)` explicitly if monitoring worst shard). **Separate successful-request latency from failed-request latency** so fast `500` errors never mask real datastore stalls!
  - **Eliminate volume & hyper-active tenant masking:** Count each logical user operation **once** (suppressing retry inflation in numerator and denominator), sum raw good/eligible counts before division, and stratify SLIs by critical journey, cohort, or `Timeslices`/`user-uptime` alongside aggregates so high-volume background calls or a `1%` hyper-active tenant never mask a `50%` outage on a critical flow. Define explicit policy for sparse/zero-traffic and missing-telemetry windows.
  - Verify SLI definitions against four controls: a valid in-quota `429`, an expected client `4xx`, a caller-side timeout, and a wrong-result `200`.
- **Realistic SLOs, rolling windows & governance (`H1` Error Budget Policy):**
  - Align targets (`< 100%` for budget-governed SLIs, preserving separate safety/integrity invariants) with internal SLO headroom tighter than external contractual SLAs. Note that **`28 d` rolling windows preserve a constant 4-weekend count**, whereas `30 d` windows oscillate between 4 and 5 weekends.
  - Every production SLO requires an `H1`-approved Error Budget Policy governing budget exhaustion (re-allocating sprint capacity to reliability/postmortem items, tightening canary gates, avoiding **post-freeze batch-accumulation outage waves** when freezes queue unshipped changes, and requiring `H1` sign-off on emergency deploys) alongside sustainable on-call load targets (e.g., `<= 2` paging incidents per `12 h` shift and `< 50%` toil cap).

## 2. Multi-Window, Multi-Burn-Rate Alerts & Feasibility Bounds

Avoid static infrastructure threshold pages (transient CPU spikes or 1-minute blips) that cause alert fatigue and miss slow degradation:

- **Hard burn-rate feasibility invariant (`B < B_max = 1 / (1 - SLO)` for strict `>` alerts):** Every strict `>` burn-rate threshold `B` MUST satisfy **`B < 1 / (1 - SLO)`** (for `>=` rules, `B <= B_max` can fire on total outage)! For example, at or below **`1 - 1/14.4` (`~93.0556%` SLO)** (e.g., `90%`, where `B_max = 10`), a strict `> 14.4x` alert **can NEVER fire even during a `100%` total outage**! Conversely, at ultra-tight SLOs (`>= 99.999%` over a `30 d` time-based or uniform-volume window), a `100%` outage burns `100%` of monthly budget in `~26 s` (`25.92 s`) before alerting can react, requiring automated progressive blast-radius containment.
- **Multi-window, multi-burn-rate presets:** Require BOTH a long window (severity) AND a short confirmation window (fast reset) to breach simultaneously. Starting Google SRE Workbook examples (assuming `B < 1 / (1 - SLO)` and **uniform traffic over `30 d`** — compute actual budget spent from eligible event volume under variable traffic or `28 d` windows):
  - **Fast-burn page (high urgency):** `14.4x` over `1h` AND `5m` (`~2%` of uniform 30d budget in `1h`), or `6x` over `6h` AND `30m` (`~5%` in `6h`).
  - **Slow-burn ticket (business hours):** `1x` over `3d` AND `6h` (`~10%` in `3d`); optional worked multiwindow/local example: `3x` over `24h` AND `2h` (`~10%` in `24h`).
- **Mandatory runbook link & deterministic rule verification:** Every paging rule MUST link a version-controlled runbook (symptom, user impact, verification queries, safe mitigation/rollback, owning escalation path) and pass repo `V0` syntax + unit tests (e.g., `promtool check rules` / `promtool test rules`), including **sparse/no-traffic** and **lost-telemetry / missing-series** cases.

## 3. OpenTelemetry Correlation, Sampling, Trust-Boundary Policy & PII Safety

Enable responders to pivot across metrics, traces, and logs while respecting trust boundaries, sampling limits, and series integrity:

1. **Protocol-appropriate context propagation & trust boundaries:** Propagate `traceparent`/`tracestate` where defined; at untrusted public edges apply an explicit **trust-boundary policy** (restart or sanitize inbound trace IDs). For multi-producer async batch consumers, attach **OpenTelemetry span links** to producer contexts instead of forcing one arbitrary parent.
2. **Sampling-aware log correlation & tail-sampling hygiene:** Attach `trace_id`/`span_id` to structured logs when valid. Because head/tail sampling drops individual failing traces, retain aggregate metric evidence and surface sampling/missingness explicitly. When running **tail sampling** across multiple collector replicas, require **`trace_id`-hashed load-balancing routing** (so all spans of a trace hit the same sampler) and verify **outage-spike eviction behavior** so failing traces are not silently evicted under load. Test an untrusted inbound trace, a mixed-producer batch, and sampled vs unsampled failures.
3. **PII-free & secret-free telemetry:** Redact authorization headers, cookies, API keys, passwords, raw emails, PANs, national IDs, and unredacted bodies at logger and collector boundaries, backed by negative regression fixtures (never claiming fixtures prove universal PII absence).
4. **Cardinality bounds & single-writer series integrity:** Keep metric labels low-cardinality (route template, status class, operation, region — never user/request IDs, raw URLs, or unbounded tenant slugs). Guard against `labeldrop` / relabeling rules that collapse distinct producers into one series and violate **OTLP/Prometheus single-writer counter monotonicity** (corrupting rate calculations).

## 4. Observer Isolation, Alerting-Plane Independence & Pipeline Safety

Observability and alerting infrastructure must neither distort measured workloads nor share their failure domains:

- **Alerting-plane failure-domain independence & per-region heartbeats:** Run alerting and paging pipelines in an **independent failure domain** from the monitored workload/cluster (preventing cluster DNS or control-plane outages from blinding paging). Monitor **per-region delivery-heartbeat rosters** (e.g., `absent_over_time` per region/cell — fleet-level heartbeat aggregation masks a dark region!).
- **Observer-effect isolation:** Attribute collector, profiler, snapshot, and synthetic-probe overhead separately from target application telemetry (e.g., heavy collector API-server `LIST` calls spiking control-plane p99).
- **Fail-open bounded export & untrusted sanitization:** Configure bounded memory queues, batch timeouts, and explicit drop counters on SDKs/collectors so unreachable backends never block request threads or OOM workloads. Treat ingested logs, annotations, headers, and error strings strictly as untrusted data (mask secrets; isolate from executable instructions or prompt-injection paths).

## 5. Unit-Clean FinOps Hard Spend Ceilings vs. Alerts & Optimizations

Explicitly separate **hard spend/admission caps** (prevent overspend upfront), **delayed billing alerts** (detect overrun *after* spend occurs), and **expected-cost optimizations** (caches offer zero worst-case cap at `0%` hit rate!):

| Amplification Vector | What to Inspect | Hard Ceiling (Upfront) vs. Detection / Optimization |
| :--- | :--- | :--- |
| **Network & Storage Egress** | Cross-AZ/region chatty RPCs, NAT hairpinning, uncached fetches | **Hard cap:** egress/transfer quotas & rate limits. **Opt/Alert:** locality routing, VPC endpoints/caches, budget alerts. |
| **Telemetry & Data Scans** | High-cardinality metrics, hot-path `DEBUG` logs, 100% traces, full scans | **Hard cap:** label allowlists + ingest rate caps, query byte caps. **Opt/Alert:** sampling, retention tiers, spend alerts. |
| **Compute & Retry Fan-Out** | Unbounded `maxReplicas`, retries multiplying billable 3rd-party calls | **Hard cap:** replica ceilings, retry budgets, per-tenant rate quotas. **Alert:** anomaly spend alerts. |
| **LLM & Agent Fan-Out** | Recursive/parallel model calls, uncached prompts, escalation loops | **Hard cap:** per-tenant token/spend quotas & max step/fan-out limits. **Opt/Alert:** prompt caching, billing alerts. |

- **Two dimensionally valid worst-case spend formulas (require explicit unit-cancellation check; mark any uncapped factor `UNBOUNDED`):**
  1. **Request / unit-metered spend** (API calls, tokens, bytes scanned/egressed):
     `max_rate_per_replica [req/(replica·time)] * max_replicas [replica] * duration [time] * max_fan_out_units_per_req [units/req] * unit_price [$/unit]`
     where `max_rate_per_replica <= max_concurrency / min_service_time_metered` (scoping `min_service_time_metered` strictly to the metered-unit-emitting path, and adding any **initial token-bucket burst credit + refill** over the billing interval when bounded via an enforced hard quota; label provider best-effort quotas as estimates!).
  2. **Time-billed compute / capacity spend:**
     `max_replicas * duration [time] * price_per_replica_time [$/(replica·time)]` (accounting for minimum billing increments/restarts per allocation and summing fixed/time-billed charges separately from metered unit charges).
- **Cost per useful success & subsystem recovery floors:** Track **cost per timely logical success** alongside cost per attempt (cheap failing retries lower cost/attempt while spiking cost/success!), and verify rightsizing/downsizing never breaches **subsystem recovery floors** (minimum capacity required to rebuild/recover under load). Test overrun rejection and tenant attribution directly. For upstream cost/reliability tradeoffs, load `system-architect`'s `references/l1-l2-system-architecture-design.md` if installed; otherwise document dominant cost multipliers directly.

## Done When

1. Critical user journeys define user-visible logical SLIs (distinguishing valid in-quota vs contractual over-quota `429`s, using mergeable latency sketches, separating success vs error latency, stratifying against volume/tenant skew, verified on all 4 controls), realistic SLOs with SLA headroom, and an `H1`-approved Error Budget Policy + sustainable on-call targets.
2. Multi-window burn-rate alerts satisfy `B < 1 / (1 - SLO)`, normalize for traffic volume/window length, link verified runbooks, run in an independent alerting plane with per-region heartbeats, and pass repo `V0` syntax/unit tests.
3. Trust-boundary trace policy, batch links, tail-sampling `trace_id` routing/eviction, single-writer label safety, PII redaction, fail-open export, and unit-checked FinOps hard ceilings (per-unit + time-billed + cost per timely success + recovery floors) are verified with primary anchors.
