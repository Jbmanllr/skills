# `L1–L2` System Architecture and Distributed Design

Load this reference in Author Mode when designing service/infrastructure topology, trust boundaries, distributed concurrency, consistency, delivery semantics, overload controls, or unit economics (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Topology, Trust Boundaries, and Blast-Radius Isolation
- Separate stateless compute from stateful stores, queues, and caches; diagram every **trust boundary** (untrusted client, tenant context, internal service, background worker, privileged data store, third-party API) with explicit authentication, authorization, and payload-size limits at each crossing.
- Bound **failure domains** with explicit bulkheads: isolate connection pools, worker queues, and rate/concurrency quotas across unrelated traffic classes and tenants so a stalled dependency, poison message, or hot tenant cannot exhaust shared threads, connections, or memory across the whole system.
- Identify every single point of failure (SPOF) and specify its explicit failure mode (fail closed for authz/billing/integrity; fail open only for explicitly documented non-critical enrichment or cache lookups).

### Invariant 2 — Consistency, Locks, Leases, and Monotonic Fencing
- Declare the exact consistency contract per read/write path (linearizable/strict serializable, snapshot/repeatable read, read-your-writes, or bounded eventual consistency) rather than assuming default DB isolation suffices.
- Guard every distributed lock, worker lease, or leader election with a **monotonic fencing token** (or compare-and-swap version/epoch check validated by the target resource store). A lease TTL alone is unsafe: a worker paused by GC or network delay can wake after expiry and overwrite a newer holder's mutations.
- Define canonical multi-resource lock acquisition order to prevent deadlocks, pair lock operations with explicit `lock_timeout` and `statement_timeout` bounds, and eliminate check-then-act races with atomic database constraints or single-transaction state transitions.

### Invariant 3 — Delivery Semantics, Idempotency, and Transactional Outbox
- Assume **at-least-once** delivery across HTTP retries, webhooks, message queues, and scheduled jobs; never design critical side effects assuming network calls execute "exactly once".
- Protect every non-idempotent side effect (payment capture, entitlement grant, email dispatch, inventory decrement) with a durable **idempotency key** scoped to caller/tenant plus a **request payload fingerprint** (rejecting key reuse with mismatched parameters) enforced atomically at the persistence layer.
- Prevent **dual-write corruption** between local state mutations and event/queue publication by writing both inside one atomic transaction via a **transactional outbox** (with an idempotent relay and consumer deduplication) or an explicitly documented compensating saga with durable state transitions.

### Invariant 4 — Deadline Propagation, Retry Budgets, and Overload Controls
- **Timeout nesting:** Outer caller deadlines must exceed inner attempt timeout plus retry backoff and jitter; propagate remaining deadline/cancellation across every downstream hop and forbid infinite default client timeouts.
- **Anti-metastability retries:** Bound every retry policy with exponential backoff, full jitter, a retry-only-on-retryable-errors allowlist, and a **retry budget** (e.g., max retry ratio of active requests) or circuit breaker so transient slowdowns cannot amplify into self-sustaining metastable outages.
- **Bounded queues & cache safety:** Cap all in-memory queues and concurrent fan-outs (`backpressure` + explicit priority load shedding when saturated). Key every shared cache by full isolation tuple (tenant, auth scope, locale, content-negotiation `Vary` inputs) and protect expensive misses with single-flight coalescing or stale-while-revalidate.
- For production SLO alerting, post-saturation recovery-hysteresis verification, and PRR launch gates, hand off to `ops-readiness`'s `references/overload-and-metastability.md` and `ops-readiness`'s `references/slo-telemetry-and-finops.md` if installed; mark live saturation and failover guarantees as requiring dynamic runtime verification (`H1` / load test) rather than static proof.

### Invariant 5 — FinOps Unit Economics and `CBAM` Decision Framing
- Model the system's dominant cost drivers before coding: storage growth and retention/TTL policies, cross-region/cross-AZ data transfer, high-cardinality observability labels, warehouse scan amplification, autoscaler upper bounds, and LLM/external-API token or fan-out multipliers.
- Frame expensive resilience or scaling choices (e.g., active-active multi-region vs warm standby, strong global consensus vs regional ownership) as discrete architectural strategies with estimated engineering/runtime cost deltas and quality-attribute response ranges, handing business-utility weighting (`CBAM`) explicitly to human owners (`H1`).

**Done when:** Every trust boundary and bulkhead is named, locks/leases specify fencing and timeouts, side effects enforce idempotency and outbox atomicity, timeouts/retries/queues are mathematically bounded, and FinOps/`CBAM` tradeoffs are queued for `H1` approval.
