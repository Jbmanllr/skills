# Specialist Lens: `L1–L2` Systems, Concurrency, and Resilience

Load this reference in a fresh context window when inspecting distributed state, trust boundaries, locks, retries, caches, queues, or async lifecycles (`<= 5` falsifiable invariants; never mix with `L3–L4` style critiques).

## Five Falsifiable `L1–L2` Invariants

### Invariant 1 — Trust Boundaries and Failure-Domain Blast Radius
- Every crossing between untrusted callers, tenant contexts, background workers, and privileged storage must validate identity, scope, and payload bounds at the boundary.
- Check whether a single failing downstream dependency, hot tenant, or malformed message can exhaust shared pools (DB connections, worker threads, file descriptors, or memory buffers) and cascade across unrelated tenants or endpoints.

### Invariant 2 — Locks, Fencing, and Transaction Isolation
- Inspect every distributed lock, lease, advisory lock, or multi-row DB update for:
  - **Missing fencing tokens or compare-and-swap version checks** after GC pauses or lease expiry (a stalled worker waking after expiry can overwrite a newer holder's state).
  - **Unordered multi-resource lock acquisition** causing deadlocks, or missing `lock_timeout` / `statement_timeout` bounds causing pile-ups.
  - **Check-then-act races outside an atomic transaction or unique constraint** (read-modify-write under concurrent requests or `READ COMMITTED` write skew).

### Invariant 3 — Idempotency, Outbox Atomicity, and Redelivery Safety
- Under at-least-once delivery (queues, webhooks, cron retries, client double-submits):
  - Side effects (charges, emails, inventory decrements, state transitions) MUST be guarded by an atomic uniqueness constraint or durable idempotency key with payload fingerprint validation.
  - Publishing an event and mutating local DB state without a transactional outbox (or dual-write compensation) loses or duplicates events when the process crashes between the two operations.
  - Verify the actual callee/adapter implementation before flagging: if the downstream adapter atomically deduplicates on `idempotency_key`, log a Parnas clean receipt or `REFUTED_EVIDENCE` rather than a false positive.

### Invariant 4 — Timeout Nesting, Retry Storms, and Metastability
- **Timeout inversion:** Outer caller deadline MUST exceed inner attempt timeout plus retry backoff; unconfigured infinite client timeouts leak connections permanently under blackhole packets.
- **Retry amplification:** Multi-layer retries without jitter, exponential backoff, retry budgets, or circuit breakers turn transient slowdowns into self-sustaining metastable outages. (Note: bounded retries with jitter are valid `L2` resilience controls — never flag them as code smells!)
- **Unbounded queues and caches:** Flag unbounded in-memory queues, unbounded `Promise.all` fan-outs over user/DB-sized collections, cache-key omission of tenant/locale/`Vary` headers (cross-tenant cache poisoning), and missing single-flight / stampede protection on expensive misses.
- For deep production saturation or recovery-hysteresis reviews, if `ops-readiness` is installed, consult its `references/overload-and-metastability.md`; otherwise flag live-load recovery behavior as `UNVERIFIED_RUNTIME` for `H1` dynamic load testing.

### Invariant 5 — Async Cancellation and Resource Lifecycle Safety
- Verify `AbortSignal` / context cancellation propagates into I/O, timers, and child tasks; flag detached background promises/goroutines/tasks that leak after caller abort or fail silently with unhandled rejections.
- Verify locks, DB transactions, temporary files, and handles release cleanly along every error, timeout, and cancellation branch (`try/finally` or scoped guards).
- Never claim static inspection proves live failover, saturation thresholds, or recovery hysteresis; route runtime load hypotheses to `UNVERIFIED_RUNTIME` (`final_severity: null`) with a concrete dynamic probe.

## Optional Stack Specialization (`<= 1` Pack per Worker)

If a matching stack pack is installed, load only its `references/review-footguns.md` alongside this lens:
- TypeScript/Node/Bun: `stack-typescript`'s `references/review-footguns.md`
- Python: `stack-python`'s `references/review-footguns.md`
- Go: `stack-go`'s `references/review-footguns.md`
- Rust: `stack-rust`'s `references/review-footguns.md`
- PostgreSQL/SQL: `stack-postgres-data`'s `references/review-footguns.md`

If absent, inspect concurrency primitives, pool configs, and timeouts directly from live source files.

**Done when:** Every `L1–L2` finding cites verbatim `file:start-end` anchors and an exact failure trace (precondition -> trigger -> state transition -> observable failure), and clean units carry a Parnas receipt naming the exact guard checked.
