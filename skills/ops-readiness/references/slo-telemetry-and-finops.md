# SLOs, Burn-Rate Alerting, OpenTelemetry, Observer Isolation & FinOps

Use this reference when authoring or evaluating Service Level Objectives (SLOs), alerting rules, distributed telemetry pipelines, observer-isolation guards, or cloud and LLM cost-amplification ceilings.

## 1. User-Centric SLIs, SLOs & `H1` Error Budget Policy

Measure reliability at the closest boundary to the user or caller contract, never from internal process uptime alone:

- **SLI definition (`good_events / valid_events`):** Specify exact inclusion/exclusion rules for availability (non-5xx / valid contract responses), latency (requests completing under target threshold), or freshness/completeness (for async queues and batch pipelines). Exclude synthetic liveness probes and expected client `4xx` validation rejections unless tracking a client-compatibility regression.
- **Realistic SLO targets (< 100%):** Choose a target aligned with user tolerance over a rolling window (commonly 28 or 30 days) so the remaining **Error Budget** (`1 - SLO`) funds safe releases, migrations, and controlled experiments.
- **`H1`-owned Error Budget Policy:** Every production SLO requires a human-approved policy defining concrete governance when budget burns down (for example: freeze non-reliability feature launches, redirect sprint capacity to reliability/postmortem items, tighten rollout canary gates, and require explicit `H1` escalation for emergency deploys).

## 2. Multi-Window, Multi-Burn-Rate Alerts Linked to Runbooks

Avoid static infrastructure threshold pages (such as transient CPU spikes or single-minute error blips) that breed alert fatigue and miss slow degradation:

- **Multi-window, multi-burn-rate alerting:** Require BOTH a long window (budget burn severity) AND a short confirmation window (fast reset after recovery) to breach simultaneously:
  - **Fast-burn page (high urgency):** e.g., `14.4x` burn rate over `1h` AND `5m` (`2%` of a 30-day budget spent in 1 hour), or `6x` burn rate over `6h` AND `30m` (`5%` spent in 6 hours).
  - **Slow-burn ticket (next business day):** e.g., `3x` burn rate over `24h` AND `2h`, or `1x` burn rate over `3d` AND `6h`.
- **Mandatory runbook link on every paging alert:** Each paging rule MUST carry a valid, version-controlled runbook URL/path containing: symptom summary, user impact, first-5-minute verification queries, safe mitigation/rollback steps, and owning team escalation path.
- **Deterministic rule verification:** Validate alert syntax and run synthetic burn-rate unit tests using repository `V0` tools (such as `promtool check rules` and `promtool test rules`) in CI.

## 3. OpenTelemetry Correlation (`traceparent`) & PII-Free Structured Logs

Ensure an on-call responder can pivot seamlessly from a firing SLO alert to the exact failing span and structured log record without exposing sensitive data:

1. **End-to-end W3C Trace Context:** Propagate `traceparent` (and `tracestate` where used) across every HTTP, gRPC, message-broker, and background-job boundary; attach `trace_id` and `span_id` to every structured log line emitted inside a request or worker span.
2. **PII-free & secret-free telemetry:** Redact authorization headers, session cookies, API keys, passwords, raw emails, payment PANs, national IDs, and unredacted request/response bodies at the logger and collector processor boundary. Back redaction rules with automated negative tests asserting forbidden tokens never appear in emitted logs or span attributes.
3. **Strict metric cardinality bounds:** Never place unbounded identifiers (user IDs, tenant slugs at massive scale, request IDs, raw URL paths with IDs, free-form exception strings) in metric labels/attributes. Keep metrics low-cardinality (route template, status class, operation, region) and carry high-cardinality debugging context in structured logs and sampled traces.

## 4. Observer Isolation & Telemetry Pipeline Safety

Observability tooling must neither distort the measurements it reports nor destabilize the service it monitors:

- **Observer-effect isolation:** Attribute collector, profiler, cluster-snapshot, and synthetic-probe overhead separately from target application telemetry. For example, an operational audit collector issuing large API-server `LIST` queries can spike control-plane p99 latency; never misattribute collector-induced load to the target workload.
- **Fail-open bounded export:** Configure bounded in-memory queues, batch timeouts, and explicit drop counters on OTel SDKs/collectors so a slow or unreachable telemetry backend degrades observability gracefully instead of blocking request threads or causing OOM crashes.
- **Untrusted telemetry sanitization:** When automated diagnostic pipelines ingest pod logs, Kubernetes annotations, HTTP headers, or user-supplied error messages, treat those strings strictly as untrusted data (mask secrets and isolate from executable instructions or prompt-injection paths).

## 5. FinOps Cloud & LLM Cost-Amplification Audit

Audit operational configs, autoscalers, queries, and AI/LLM workflows for non-linear spend multipliers before scaling traffic:

| Amplification Vector | What to Inspect | Required Ceiling |
| :--- | :--- | :--- |
| **Network & Storage Egress** | Cross-AZ/cross-region chatty RPCs, NAT gateway hairpinning, uncached object-store fetches | Locality-aware routing, VPC endpoints/caches, egress budget alerts |
| **Telemetry & Data Scans** | High-cardinality custom metrics, hot-path `DEBUG` logging, 100% trace ingestion, unpartitioned analytics scans | Label allowlists, head/tail sampling, retention tiers, query byte caps |
| **Compute & Retry Fan-Out** | Unbounded `maxReplicas`, retries multiplying billable 3rd-party API calls | Hard replica ceilings, `<= 10%` retry budgets, rate quotas |
| **LLM & Agent Fan-Out** | Recursive/parallel model calls, uncached system prompts, uncapped retry/escalation loops | Per-tenant token/spend caps, max step/fan-out bounds, semantic/prompt caching, anomaly billing alerts |

For upstream architecture cost/reliability tradeoffs, load `system-architect`'s `references/l1-l2-system-architecture-design.md` if installed.

## Done When

1. Critical user journeys define user-centric SLIs, `< 100%` SLOs, and an `H1`-approved Error Budget Policy.
2. Paging alerts use multi-window multi-burn-rate rules linked to verified runbooks and pass repo `V0` alert syntax/unit checks.
3. `traceparent` propagation, PII/secret redaction, metric cardinality limits, observer-effect isolation, fail-open telemetry buffers, and cloud/LLM cost ceilings are verified with primary config/test anchors.
