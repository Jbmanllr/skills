# PostgreSQL and SQL Testing and Performance

Real-PostgreSQL boundary verification, client-pool sizing, the 6-input `V1` `EXPLAIN` pinning protocol, deterministic SQL counted-work gates, concurrency/TLS/Outbox proofs, and structured restore-drill receipts. For generic test-oracle or container/template DB teardown patterns, route each question to one slot in a separate slice — load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` for oracles or `harness-gating`'s `references/db-isolation-teardown.md` for DB teardown if installed; otherwise verify against isolated real-Postgres databases with explicit teardown and deterministic assertions.

## 1. Real-PostgreSQL Mandate, Client Pooling, and Migration Harness Rules

- **Ban SQLite stand-ins for PostgreSQL:** Never test Postgres queries, transactions, MVCC/SSI (`write skew`, `G2-item`), CTE materialization, `JSONB` operators, partial/expression indexes, locks, triggers, `RETURNING`, or RLS against in-memory SQLite. SQLite diverges on type affinity, transaction isolation, locking, and SQL dialect semantics, producing false-green tests that hide production failures.
- **Approved real-Postgres test targets:**
  - Ephemeral Postgres container matching the exact deployed `major.minor` image (Testcontainers, CI service container, or local disposable Postgres; keep container/template lifecycle in `harness-gating`'s `references/db-isolation-teardown.md` in a separate slice if installed; otherwise isolate disposable DBs per worker directly).
  - Isolated ephemeral Postgres branch for staging/cloud workflows.
  - `PGlite` strictly for single-connection pure-SQL unit tests where multi-connection locking, `CONCURRENTLY`, and connection-pool semantics are not under test.
- **PostgreSQL client-pool sizing and teardown hygiene:**
  - Budget ordinary server connection capacity as **`max_connections - superuser_reserved_connections - reserved_connections`** (example: `300` total minus reserved slots) strictly above aggregate `workers * pool_max + permanent_resident_conns + other_consumers`. Separate server connection refusal (`53300`) from local client pool-acquisition starvation (where a small worker pool such as `pool = 3` starves even with spare server capacity). Treat concrete numbers (`300`, `3`, `5 s`, `2 s`) as illustrative examples sized from measured concurrency.
  - Configure connection-acquisition and `statement_timeout` bounds sized to the test workload (e.g., `5 s` for fast unit/integration queries, higher where legitimately long fixtures run) so lock stalls fail fast with diagnostics rather than hanging.
  - Keep SQL clocks consistent (never mix host wall-clock time with DB time), choosing `NOW()` (`transaction_timestamp()`, fixed at transaction start) vs `statement_timestamp()` / `clock_timestamp()` to match the TTL or lease contract. Drain and confirm closure of memoized role pools and background workers within a configured deadline (e.g., `2 s` example) before `DROP DATABASE ... WITH (FORCE)` so terminated sessions do not fail mid-flight with `57P01`.
- **Forward migrations, rolling compatibility, and sequences:**
  - Execute the full forward migration chain from an **empty database** in CI (do not rely solely on runners that skip migrations or load pre-seeded dumps).
  - On `released` schemas, verify `app(N-1)` queries against `schema(N)` before deploying destructive contract steps.
  - Do not wrap multi-connection E2E flows in savepoint rollbacks, and never assert hardcoded sequential `SERIAL` / `IDENTITY` IDs (PostgreSQL sequences do not roll back on aborted transactions — assert dynamically returned IDs).

## 2. 6-Input `V1` `EXPLAIN` Pinning Protocol (Anti-Flake Query-Plan Gates)

Raw `EXPLAIN` text and wall-clock execution milliseconds flake in CI because of random `ANALYZE` page sampling, `GEQO` randomized join ordering (defaults to `geqo_threshold = 12` **FROM items**, subject to configuration and grouping), floating-point cost ties (`Hash Join` vs `Merge Join`), container GUC drift, and correlated-column cardinality `q-errors`. Treat query-plan checks as **`V1` boundary gates** and pin **all 6 inputs** matched to the **deployed PG `major.minor`**:

1. **Engine digest:** Pin the exact deployed PostgreSQL `major.minor` container digest.
2. **Frozen statistics snapshot (version-aware):**
   - **PG 16–17:** Logical `pg_dump` fixtures do **not** preserve optimizer statistics by default — use a frozen physical template/snapshot with known statistics or mark plan checks conditional.
   - **PG 18:** `pg_restore_relation_stats()` and `pg_restore_attribute_stats()` restore relation and single-column attribute stats **only** — they do **not** reconstruct multi-column extended statistics (`CREATE STATISTICS`).
   - **PG 19+:** Supports extended-statistics restoration as well. Confirm the required stats were restored on the target major version, and never run nondeterministic `ANALYZE` inside the test body.
3. **Explicit production-relevant planner GUCs:** Set `geqo = off`, `random_page_cost`, `seq_page_cost`, `work_mem`, and `effective_cache_size` explicitly. Record `max_parallel_workers_per_gather` to match the tested production profile — forcing `0` stabilizes single-worker plans but **hides parallel-plan regressions** when production runs parallel queries.
4. **Deterministic bind strategy:** Use plain `EXPLAIN (FORMAT JSON, COSTS OFF, GENERIC_PLAN)` (PG 16+) for parameterized plans, or bind fixed representative parameters explicitly.
5. **Structural JSON + safe buffer assertions:** Assert plan structure (`Node Type`, `Relation Name`, `Index Name`, `Join Type`) and strip float costs and wall-clock ms. **Safety rule:** `EXPLAIN ANALYZE` **executes the statement** — use plain `EXPLAIN` for unknown or mutating SQL, and run `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` (bounding shared buffer hits + reads on a frozen fixture) **only** on safe disposable inputs or rolled-back transactions. With `RegreSQL`, distinguish injected-stats plan checks from live-fixture buffer checks.
6. **Separate result-equivalence and order oracles:** When rewriting a query, prove identical multiset results via bidirectional `EXCEPT ALL` (`(old EXCEPT ALL new) UNION ALL (new EXCEPT ALL old)` returns `0` rows). Because `EXCEPT ALL` ignores row order, assert exact sequence order and pagination boundaries **independently** whenever an API promises deterministic ordering.

## 3. Counted-Work SQL Gates (Deterministic N+1 Prevention)

- **Measure exact query counts across two cardinalities, never wall-clock latency:** Assert SQL query counts (`V0`) over seeded fixtures at **two distinct parent cardinalities** (for example, `1` parent vs `>= 3` parents, each with multiple children, spanning the ceiling) so `O(1)` vs `1 + N` scaling is actually proven rather than masked by a single-point count.
- **Unsampled instrumentation + `+1` fault self-test:** Instrument via an unsampled database driver hook (`pg` client wrapper, SQLAlchemy `before_cursor_execute`, Django `assertNumQueries`, or Prisma query event — never rely on sampled tracing, and note OTel stable DB semantic conventions use `db.query.summary` / operation attributes rather than a literal `db.query` span name). Guard query counters with a **`+1` fault self-test** proving an added query increments the count.
- **Anti-masking guard:** Assert exact response payload equivalence alongside query count so accidental `JOIN` Cartesian row multiplication is caught immediately. For cross-service register ceilings, load `harness-gating`'s `references/counted-work-and-load.md` in a separate slice if installed; otherwise enforce fixed per-endpoint ceilings across two cardinalities with a `+1` self-test directly.

## 4. Concurrency, TLS Verification, Outbox, and RLS Verification

- **Two-connection concurrency and deadlock proofs:**
  - Verify `SERIALIZABLE` retry loops by holding two real Postgres connections open across an interleaved read-modify-write sequence and asserting one commits while the conflicting sibling hits `40001` and succeeds on retry.
  - Demonstrate consistent lock ordering on actual code paths to prove **deadlock prevention**, and separately use a two-connection opposite-order probe hitting `40P01` when verifying **deadlock detection/recovery**.
  - Verify `FOR UPDATE SKIP LOCKED` Outbox/job workers by asserting bounded admission and disjoint batch claims when Connection A holds row locks on the first batch (do not claim universal zero wait, as table-level locks still apply).
- **TLS CA pinning and fail-closed negative tests:** Inspect the effective driver version's TLS behavior (for example, `postgres.js` v3.4.7 mapped `sslmode=require` to `rejectUnauthorized: false`; defaults vary by release). Pin a trusted CA with hostname verification (`verify-full`) and run three explicit controls: (1) valid trusted-CA connection succeeds, (2) untrusted/self-signed certificate fails closed (unless explicitly pinned as the trusted CA), and (3) valid CA with mismatched hostname fails closed. For engine-agnostic authz/TLS matrices, load `spec-tdd`'s `references/security-rls-authz.md` in a separate slice if installed; otherwise run those positive and negative TLS controls directly.
- **Outbox & consumer crash-boundary proofs:** Test **both** failure boundaries: (1) relay crash after broker acknowledgement before marking `published_at` -> redelivery produces zero duplicate business effect because the consumer commits the inbox receipt and local business mutation in **one** transaction; and (2) consumer crash after committing business+inbox before broker acknowledgement -> redelivery is ignored idempotently. Whenever the contract guarantees immutable payloads per `event_id`, also replay the same `event_id` with a mutated payload to verify the payload-hash guard rejects it cleanly.
- **Non-superuser RLS verification:** Keep one-slot discipline — route full non-superuser RLS, tenant provenance, composite FK, and catalog auditing to a separate slice loading [migrations-rls.md](migrations-rls.md) (when working standalone without opening Slot 5, still verify same-tenant success and cross-tenant denial through the actual non-owner `NOBYPASSRLS` serving role on real Postgres, and mark unexecuted role/catalog checks `UNVERIFIED_RUNTIME`).

## 5. Backup, Restore Reality, and Structured `ops-readiness` Receipt

- **`pg_verifybackup` is not a restore test:** `pg_verifybackup` verifies backup manifest file checksums and can check required WAL presence/parseability (via `pg_waldump`), yet it **never proves** full WAL replay, role/extension compatibility, application query readiness, or RTO/RPO compliance.
- **Application-level restore drill & structured handoff receipt:** Restore a real physical/logical backup into an isolated PostgreSQL instance matching the deployed version, run schema/row-count integrity checks plus read-only application smoke queries, and emit one structured restore receipt containing:
  - `backup_id` (restored backup/snapshot identifier and source),
  - `last_acked_marker` (last independently witnessed acknowledged write/commit LSN or timestamp before failure),
  - `recovered_marker` (latest consistently recovered contiguous WAL LSN or point-in-time target),
  - `app_integrity_result` (schema, row-count, and read-only application smoke-query pass/fail detail),
  - `observed_rto` (measured wall-clock time from restore initiation to application-ready),
  - `observed_rpo` (measured data-loss interval from `last_acked_marker` to `recovered_marker`).
- **Decision boundary (`ops-readiness` owns target sign-off):** This pack emits the factual restore receipt; technical restore completion **never** auto-passes an RTO/RPO target breach. Hand the receipt to `ops-readiness`'s `references/iac-rollback-and-restore.md` in a separate slice if installed so `ops-readiness` compares `observed_rto` and `observed_rpo` against approved RTO/RPO targets and records the Go/No-Go/Defer decision; otherwise compare `observed_rto` and `observed_rpo` directly against the service's approved targets and fail the check whenever either exceeds target.

## 6. Scope Boundary (Non-PostgreSQL Engines)

Standalone SQLite backends, data-warehouse transformation pipelines, streaming brokers, and workflow engines are outside this PostgreSQL pack and belong to their owning stack or repository manifest. Only when a repository explicitly deploys standalone local filesystem SQLite (distinct from managed single-instance stores whose runtime owns journal/transaction semantics) verify its journal mode, busy timeout, and writer contention directly against that storage engine's contract.
