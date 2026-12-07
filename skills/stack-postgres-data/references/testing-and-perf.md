# PostgreSQL and SQL Testing and Performance

Real-PostgreSQL boundary verification, client-pool sizing, the 6-input `V1` `EXPLAIN` pinning protocol, deterministic SQL counted-work gates, concurrency/TLS/RLS proofs, and restore drills. For generic test-oracle and container/template DB teardown patterns, load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` or `harness-gating`'s `references/db-isolation-teardown.md` if installed; otherwise verify against isolated real-Postgres databases with explicit teardown and deterministic assertions.

## 1. Real-PostgreSQL Mandate, Client Pooling, and Migration Harness Rules

- **Ban SQLite stand-ins for PostgreSQL:** Never test Postgres queries, transactions, MVCC/SSI (`write skew`, `G2-item`), CTE materialization, `JSONB` operators, partial/expression indexes, locks, triggers, `RETURNING`, or RLS against in-memory SQLite. SQLite diverges on type affinity, transaction isolation, locking, and SQL dialect semantics, producing false-green tests that hide production failures.
- **Approved real-Postgres test targets:**
  - Ephemeral Postgres container matching the exact production `major.minor` image (Testcontainers, CI service container, or local disposable Postgres; keep container/template lifecycle in `harness-gating`'s `references/db-isolation-teardown.md` if installed; otherwise isolate disposable DBs per worker directly).
  - Isolated ephemeral Postgres branch for staging/cloud workflows.
  - `PGlite` strictly for single-connection pure-SQL unit tests where multi-connection locking, `CONCURRENTLY`, and connection-pool semantics are not under test.
- **PostgreSQL client-pool sizing and teardown hygiene:**
  - Budget `max_connections` explicitly (for example `max_connections = 300` in disposable test instances) strictly above `workers * pool_max + permanent_resident_conns` — account for permanent resident connections held by CMS/framework singletons (such as Payload holding a persistent connection that starves small `pool = 3` worker pools) and bound local worker fan-out to prevent `53300` ("too many connections") and pool starvation.
  - Enforce `<= 5 s` connection-acquisition and `statement_timeout` bounds in test harnesses so pool exhaustion or lock stalls fail fast with diagnostics.
  - Use PostgreSQL `NOW()` consistently as the single clock for SQL TTLs, expiry checks, and job queues (never mix host `Date.now()` with DB `NOW()`). Close memoized role pools and background workers (e.g., `pg-boss`) cleanly during the `2 s` drain window before `DROP DATABASE ... WITH (FORCE)` so concurrent teardowns do not fail with `57P01`.
- **Forward migrations, rolling compatibility, and sequences:**
  - Execute the full forward migration chain from an **empty database** in CI (do not rely solely on runners that skip migrations or load pre-seeded dumps).
  - On `released` schemas, test `app(N-1)` queries against `schema(N)` before deploying destructive contract steps.
  - Do not wrap multi-connection E2E flows in savepoint rollbacks, and never assert hardcoded sequential `SERIAL` / `IDENTITY` IDs (PostgreSQL sequences do not roll back on aborted transactions — assert dynamically returned IDs).

## 2. 6-Input `V1` `EXPLAIN` Pinning Protocol (Anti-Flake Query-Plan Gates)

Raw `EXPLAIN` text and wall-clock execution milliseconds flake in CI because of random `ANALYZE` page sampling, `GEQO` randomized join ordering (`>= 12` joins), floating-point cost ties (`Hash Join` vs `Merge Join`), container GUC drift, and correlated-column cardinality `q-errors`. Treat query-plan checks as **`V1` boundary gates** and pin **all 6 inputs**:

1. **Engine digest:** Pin the exact PostgreSQL `major.minor` container digest.
2. **Frozen statistics snapshot:** Restore deterministic planner statistics using **PostgreSQL 18+ `pg_restore_relation_stats()` / `pg_restore_attribute_stats()`** (or a frozen catalog/fixture dump). Never run nondeterministic `ANALYZE` inside the test body.
3. **Explicit planner GUCs:** Set `geqo = off`, `max_parallel_workers_per_gather = 0`, `random_page_cost`, `seq_page_cost`, `work_mem`, and `effective_cache_size` explicitly in the test session.
4. **Deterministic bind strategy:** Run `EXPLAIN (FORMAT JSON, COSTS OFF, GENERIC_PLAN)` (PG 16+) for parameterized plans, or bind fixed representative parameters explicitly.
5. **Structural JSON + buffer assertions:** Assert plan structure (`Node Type`, `Relation Name`, `Index Name`, `Join Type` — e.g., fail if `Index Only Scan` degrades to `Seq Scan` on a large table) and bound `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` **shared buffer hits + reads** on a frozen cardinality fixture while stripping float costs and wall-clock ms. Automate regression tracking with `RegreSQL`.
6. **Separate result-equivalence oracle:** Whenever rewriting or optimizing a query, prove identical multiset results against the baseline query via bidirectional `EXCEPT ALL` (`(old EXCEPT ALL new) UNION ALL (new EXCEPT ALL old)` returns `0` rows).

## 3. Counted-Work SQL Gates (Deterministic N+1 Prevention)

- **Measure exact query counts, never wall-clock latency:** Assert exact SQL query counts (`V0`) over a seeded fixture containing **`>= 3` parent records** (each with multiple children) so `1 + N` loops visibly exceed the fixed ceiling (`<= k` queries regardless of `N`).
- **Implementation hooks and driver counter self-test:** Instrument via the database driver's query event hook (`pg` client wrapper, SQLAlchemy `before_cursor_execute`, Django `assertNumQueries`, Prisma query event, or OTel `db.query` spans fingerprinted via `libpg_query`). Guard query counters with a **`+1` fault self-test** verifying a real query increments the count — driver upgrades or client-wrapper changes can silently zero naive instrumentation hooks.
- **Anti-masking guard:** Assert exact response payload equivalence alongside query count so an accidental `JOIN` Cartesian row multiplication is caught immediately. For cross-service register ceilings and `+1` fault probes, load `harness-gating`'s `references/counted-work-and-load.md` if installed; otherwise enforce fixed per-endpoint query ceilings with a seeded `+1` counter self-test directly.

## 4. Concurrency, TLS Verification, Outbox, and RLS Verification

- **Two-connection concurrency and deadlock proofs:**
  - Verify `SERIALIZABLE` retry loops by holding two real Postgres connections open across an interleaved read-modify-write sequence and asserting one commits while the conflicting sibling hits `40001` and succeeds on retry.
  - Verify `40P01` deadlock prevention with a two-connection opposite-order lock probe, and confirm read/`GET` paths do not acquire `FOR UPDATE` locks unnecessarily.
  - Verify `FOR UPDATE SKIP LOCKED` Outbox/job workers by locking a batch on Connection A and confirming Connection B claims the disjoint next batch with zero wait and zero double-claim.
- **TLS CA pinning and fail-closed negative test:** Do not trust loose driver defaults such as `postgres.js` mapping `sslmode=require` to `rejectUnauthorized: false`; pin the CA certificate with hostname verification (`verify-full`) and run a mandatory negative test confirming a self-signed certificate fails closed (for engine-agnostic TLS and authz matrices, load `spec-tdd`'s `references/security-rls-authz.md` if installed; otherwise verify positive CA-signed and negative self-signed/mismatched-host connections directly).
- **Outbox idempotency proofs:** Deliver the same `event_id` twice to confirm `ON CONFLICT DO NOTHING` produces zero duplicate side effects; then replay the same `event_id` with a mutated payload to confirm the payload-hash guard rejects the conflicting replay cleanly.
- **Non-superuser RLS and catalog tests:** Execute the full non-superuser RLS and catalog matrix in [migrations-rls.md](migrations-rls.md) using `pgTAP` or real app connections under `SET LOCAL ROLE app_user` (`NOSUPERUSER NOBYPASSRLS`).

## 5. Backup and Restore Reality

- **`pg_verifybackup` is not a restore test:** `pg_verifybackup` verifies backup manifest file checksums and can check required WAL presence and parseability (via `pg_waldump`), but it still **never proves** full WAL replay, role/extension compatibility, or application query readiness.
- **Application-level restore drill:** Periodically restore a real physical/logical backup into an isolated Postgres instance, run schema/row-count integrity checks plus read-only application smoke queries, and record RTO/RPO measurements (for full launch/DR sign-off, load `ops-readiness`'s `references/iac-rollback-and-restore.md` if installed; otherwise record RTO/RPO and verify schema, row counts, and read-only smoke queries after restore).

## 6. Real SQLite-in-Production, Data Pipelines, and Streaming

- **Real SQLite in production (distinct from the SQLite-for-Postgres ban above):** When production itself runs SQLite (embedded apps, local-first clients, SQLite Durable Objects), enable `PRAGMA journal_mode = WAL` and an explicit `PRAGMA busy_timeout`, and run concurrent multi-writer `SQLITE_BUSY` contention replay tests directly.
- **Data transformation and quality pipelines:** In `dbt 2.0`, pair fast deterministic `unit_tests:` (fixed input rows verifying SQL transform logic before warehouse execution) with `data_tests:` (live schema, freshness, and referential checks); enforce DataFrame/table data contracts with `Pandera`, `Soda`, or `Great Expectations` (`GX`).
- **Streaming and workflow replay:** Use `Kafka TopologyTestDriver` for fast deterministic topology unit tests — noting its synchronous, single-partition caveat (never proves consumer-group rebalance, partition skew, or broker lag; pair with real broker integration tests). Verify workflow determinism across deploys with `Temporal WorkflowReplayer` against captured production event histories.
