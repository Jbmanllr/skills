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
  - **Lost updates, Snapshot Isolation write skew, and `40001` retries:** Distinguish **(a)** check-then-act / read-modify-write lost updates under `READ COMMITTED` or outside atomic locking/conditional writes, **(b)** **write skew inside atomic `REPEATABLE READ` (Snapshot Isolation) transactions** — disjoint-row writes after reading a shared predicate survive inside atomic SI transactions because first-committer-wins sees no row conflict, requiring `SERIALIZABLE` (SSI), explicit conflict-serialized row locking (`SELECT ... FOR UPDATE`, noting that locking an unmodified parent row alone under `REPEATABLE READ` does not stop disjoint child write skew), or database constraints — and **(c)** `40001` serialization-failure retry loops that MUST restart cleanly from `BEGIN` and recompute eligibility from fresh reads rather than replaying stale pre-retry state.

### Invariant 3 — Idempotency, Outbox Atomicity, and Unknown-Outcome Reconciliation
- Under at-least-once delivery (queues, webhooks, cron retries, client double-submits):
  - Persist business state and durable event intent inside the **same** DB transaction (transactional outbox) with a replayable relay and idempotent consumer covering the actual external effect, OR pair provider-enforced idempotency keys with persisted intent and **unknown-remote-outcome reconciliation** (query/reconcile external provider status after timeout or crash between remote commit and local receipt). Compare maximum retry, DLQ redrive, and reconciliation horizons against the provider's idempotency-key retention window, request-parameter matching, and outcome-query lifetime.
  - A local unique key recorded *after* an independent external call does **not** prevent a duplicate external side effect if the worker crashes between the remote call and local commit; recording locally *first* risks a lost remote effect unless replayed.
  - Verify the concrete downstream protocol and effect owner before flagging or refuting: a local outbox proves atomic publication only, not downstream provider deduplication; refute only when repo code proves atomic state+intent through the externally visible effect or provider-enforced deduplication plus bounded-window reconciliation; otherwise route missing external guarantees to `UNVERIFIED_RUNTIME`.

### Invariant 4 — Propagated Deadlines, Retry Budgets, and Metastability
- **Deadline propagation:** Inspect the actual propagated overall deadline, remaining budget at each retry attempt, bounded cancellation on expiry, and whether late operations can still commit after caller timeout. Require all configured retries plus backoff to fit inside the outer timeout **only** when the caller contract promises full retry completion; a client intentionally canceling remaining retries when the propagated deadline expires is valid. Flag unconfigured infinite client timeouts that leak connections under blackhole packets.
- **Retry amplification:** Multi-layer retries without jitter, exponential backoff, retry budgets, or adaptive concurrency/throttling controls turn transient slowdowns into self-sustaining metastable outages (avoid coarse modal error-rate circuit breakers that trip whole pools on single-shard faults and amplify oscillations). (Bounded retries with jitter are valid `L2` resilience controls — never flag them as code smells; jitter alone does not prove safety for non-idempotent writes.)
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
