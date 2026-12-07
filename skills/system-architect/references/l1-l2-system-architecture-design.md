# `L1–L2` System Architecture and Distributed Design

Load this reference in Author Mode when designing service/infrastructure topology, trust boundaries, distributed concurrency, consistency, delivery semantics, overload controls, or unit economics (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Topology, Trust Boundaries, and Blast-Radius Isolation
- Separate stateless compute from stateful stores, queues, and caches; diagram every **trust boundary** (untrusted client, tenant context, internal service, background worker, privileged data store, third-party API) with explicit authentication, authorization, and payload-size limits at each crossing.
- Bound **failure domains** with explicit bulkheads: isolate connection pools, worker queues, and rate/concurrency quotas across unrelated traffic classes and tenants so a stalled dependency, poison message, or hot tenant cannot exhaust shared threads, connections, or memory across the whole system.
- Identify every single point of failure (SPOF) and specify its explicit failure mode (fail closed for authz/billing/integrity; fail open only for explicitly documented non-critical enrichment or cache lookups).

### Invariant 2 — Consistency, Transaction Isolation, Write-Time Invariants, and Fencing
- Separate **single-object consistency** (linearizability, read-your-writes, bounded staleness) from **multi-object transaction isolation** (read committed, snapshot/repeatable read, serializable), and declare the exact contract per read/write path rather than assuming default DB isolation suffices.
- **Per-invariant write-time decision point (anti-write-skew):** Wrapping a read-then-write check inside one transaction under default or snapshot isolation STILL permits write skew and lost updates (for example, two concurrent transactions each observing 1 remaining seat or 2 on-call staff, updating rows, and both committing). For every mutable-state invariant, name the **competing history excluded** and enforce it at write time via one of:
  - A database unique or exclusion constraint,
  - An atomic conditional update / compare-and-swap version check (`WHERE remaining > 0` / `WHERE version = $expected`),
  - Locking the right aggregate/parent object in canonical multi-resource lock order with explicit engine-appropriate wait and execution timeouts, or
  - `SERIALIZABLE` (SSI) isolation paired with **whole-transaction retry** that recomputes the decision from fresh state on serialization conflict.
- Guard every distributed lock, worker lease, or leader election with a **monotonic fencing token** (or compare-and-swap epoch validated by the target resource store). A lease TTL alone is unsafe: a worker paused by GC or network delay can wake after expiry and overwrite a newer holder's mutations.

### Invariant 3 — Delivery Semantics, Outbox Atomicity, and Unknown Remote Outcomes
- Model **zero, one, or multiple deliveries** across HTTP retries, webhooks, message queues, and scheduled jobs: bounded HTTP retries and finite-retry webhooks can deliver **zero** times as well as duplicates unless a durable protocol guarantees replay under stated liveness assumptions. Define replay, dead-letter, and reconciliation ownership wherever message loss matters.
- **Atomic state + publication intent (no dual-write or silent saga loss):** Never rely on post-commit publishing or a bare compensation plan alone — a service or saga participant that commits local state and crashes before publishing the next message loses the transition silently. Persist business state and a recoverable dispatch intent atomically in the same transaction via a **transactional outbox** (or transactional commit-log CDC) with an idempotent replayable relay and consumer-side deduplication. Use sagas to orchestrate steps whose individual commits are durably linked to dispatch.
- **External / remote side-effect idempotency & unknown-outcome reconciliation:** A local idempotency marker alone NEVER proves whether an external call (such as payment capture, entitlement grant, or email dispatch) succeeded or failed if the worker crashes after remote acceptance and before local acknowledgment. For every critical side effect:
  1. Persist the durable business intent and a stable **end-to-end idempotency key** (scoped to caller/tenant plus a **request payload fingerprint** rejecting mismatched reuse) atomically with local state before dispatch.
  2. Propagate that intent key to the remote effect owner within its documented retention horizon when supported; explicitly document the achievable guarantee when a recipient offers no deduplication.
  3. Define an explicit **unknown-outcome reconciliation path** (query effect-owner status by intent key, retry safely within key retention, or route to compensating/manual recovery) and verify both crash windows: crash after local commit before dispatch, and crash after remote acceptance before local acknowledgment.

### Invariant 4 — Deadline Propagation, Retry Budgets, and Overload Controls
- **Remaining deadline propagation:** Propagate remaining caller deadlines and cancellation across every downstream hop, check remaining budget before initiating each attempt or backoff (skipping or truncating attempts when budget is insufficient), and forbid infinite default client timeouts.
- **Anti-metastability retries:** Bound retry amplification with exponential backoff, full jitter, a retry-only-on-safe-errors allowlist, and a bounded **retry budget** (naming denominator, window, and refill basis) or circuit breaker so transient slowdowns cannot amplify into self-sustaining metastable outages.
- **Bounded queues & cache safety:** Cap all in-memory queues and concurrent fan-outs (`backpressure` + explicit priority load shedding when saturated). Key every shared cache by full isolation tuple (tenant, auth scope, permission version/epoch when revocation-sensitive, locale, content-negotiation `Vary` inputs) and protect expensive misses with single-flight coalescing or stale-while-revalidate.
- For production SLO alerting, post-saturation recovery-hysteresis verification, and PRR launch gates, hand off to `ops-readiness`'s `references/overload-and-metastability.md` or `ops-readiness`'s `references/slo-telemetry-and-finops.md` (one slice per domain) if installed; otherwise document open-loop load and SLO alert verification requirements directly. Mark live saturation and failover guarantees as `UNVERIFIED_RUNTIME` requiring dynamic runtime verification (`H1` / load test) rather than static proof.

### Invariant 5 — FinOps Unit Economics and `CBAM` Decision Framing
- Model dominant cost drivers before coding: storage growth and retention/TTL policies, cross-region/cross-AZ data transfer, high-cardinality observability labels, warehouse scan amplification, hard autoscaler/quota upper bounds (distinct from delayed billing alerts), and LLM/external-API token or fan-out multipliers.
- Frame expensive resilience or scaling choices (e.g., active-active multi-region vs warm standby, strong global consensus vs regional ownership) as discrete architectural strategies with estimated engineering/runtime cost deltas and quality-attribute response ranges, handing business-utility weighting (`CBAM`) explicitly to human owners (`H1`).

**Done when:** Every trust boundary and bulkhead is named, each mutable invariant names its write-time decision point and excluded concurrency history, leases enforce store-side fencing, state + dispatch intent persist atomically with consumer idempotency and unknown-outcome reconciliation, deadlines/retries/queues are bounded, and FinOps/`CBAM` tradeoffs are queued for `H1` approval.
