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
  - **Check-then-act races outside an atomic transaction or unique constraint** (read-modify-write under concurrent requests or `READ COMMITTED` write skew; pure computation never prevents write-time races without a DB constraint, conditional write, optimistic version check, or serialized transaction).

### Invariant 3 — Idempotency, Outbox Atomicity, and Unknown-Outcome Reconciliation
- Under at-least-once delivery (queues, webhooks, cron retries, client double-submits):
  - Persist business state and durable event intent inside the **same** DB transaction (transactional outbox) with a replayable relay and idempotent consumer, OR pair provider-enforced idempotency keys with persisted intent and **unknown-remote-outcome reconciliation** (query/reconcile external provider status after timeout or crash between remote commit and local receipt).
  - A local unique key recorded *after* an independent external call does **not** prevent a duplicate external side effect if the worker crashes between the remote call and local commit; recording locally *first* risks a lost remote effect unless replayed.
  - Verify the concrete downstream protocol before flagging or refuting: refute only when repo code proves atomic state+intent or provider-enforced deduplication plus reconciliation; otherwise route missing external guarantees to `UNVERIFIED_RUNTIME`.

### Invariant 4 — Propagated Deadlines, Retry Budgets, and Metastability
- **Deadline propagation:** Inspect the actual propagated overall deadline, remaining budget at each retry attempt, bounded cancellation on expiry, and whether late operations can still commit after caller timeout. Require all configured retries plus backoff to fit inside the outer timeout **only** when the caller contract promises full retry completion; a client intentionally canceling remaining retries when the propagated deadline expires is valid. Flag unconfigured infinite client timeouts that leak connections under blackhole packets.
- **Retry amplification:** Multi-layer retries without jitter, exponential backoff, retry budgets, or circuit breakers turn transient slowdowns into self-sustaining metastable outages. (Bounded retries with jitter are valid `L2` resilience controls — never flag them as code smells; jitter alone does not prove safety for non-idempotent writes.)
- **Unbounded queues and caches:** Flag unbounded in-memory queues, unbounded concurrent fan-outs over user/DB-sized collections, cache-key omission of tenant/locale/`Vary` headers (cross-tenant cache poisoning), and missing single-flight / stampede protection on expensive misses.
- For deep production saturation or recovery-hysteresis reviews, if `ops-readiness` is installed, consult its `references/overload-and-metastability.md`; otherwise flag live-load recovery behavior as `UNVERIFIED_RUNTIME` for `H1` dynamic load testing.

### Invariant 5 — Async Cancellation and Resource Lifecycle Safety
- Verify `AbortSignal` / context cancellation propagates into I/O, timers, and child tasks; flag detached background promises/goroutines/tasks that leak after caller abort or fail silently with unhandled rejections.
- Verify locks, DB transactions, temporary files, and handles release cleanly along every error, timeout, and cancellation branch (`try/finally` or scoped guards).
- Never claim static inspection proves live failover, saturation thresholds, or recovery hysteresis; route runtime load hypotheses to `UNVERIFIED_RUNTIME` (`final_severity: null`) with a concrete dynamic probe.

## Optional Stack Specialization (`<= 1` Pack Slot per Worker)

If a matching stack pack is installed, load only its `references/review-footguns.md` alongside this lens (one active slot per worker; return receipts to the coordinator):
- TypeScript/Node/Bun: `stack-typescript`'s `references/review-footguns.md`
- Python: `stack-python`'s `references/review-footguns.md`
- Go: `stack-go`'s `references/review-footguns.md`
- Rust: `stack-rust`'s `references/review-footguns.md`
- PostgreSQL/SQL: `stack-postgres-data`'s `references/review-footguns.md`

If absent, inspect concurrency primitives, pool configs, and timeouts directly from live source files.

**Done when:** Every `L1–L2` finding cites contiguous verbatim `file:start-end` anchors and an exact failure trace (precondition -> trigger -> state transition -> observable failure), and clean units carry a Parnas receipt bound 1-to-1 to the unit.
