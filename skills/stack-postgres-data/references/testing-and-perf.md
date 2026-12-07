# PostgreSQL and SQL Testing and Performance

Real-PostgreSQL boundary verification, the 6-input `V1` `EXPLAIN` pinning protocol, deterministic SQL counted-work gates, concurrency/Outbox tests, and restore drills. For generic test-oracle and DB teardown patterns, load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` or `harness-gating`'s `references/db-isolation-teardown.md` if installed.

## 1. Real-PostgreSQL Mandate (SQLite-for-Postgres Hard Ban)

- **Ban SQLite stand-ins for PostgreSQL:** Never test Postgres queries, transactions, MVCC/SSI (`write skew`, `G2-item`), CTE materialization, `JSONB` operators, partial/expression indexes, locks, triggers, `RETURNING`, or RLS against in-memory SQLite. SQLite diverges on type affinity, transaction isolation, locking, and SQL dialect semantics, producing false-green tests that hide production failures.
- **Approved real-Postgres test targets:**
  - Ephemeral Postgres container matching the exact production `major.minor` image (Testcontainers, CI service container, or `tmpfs`-backed local Postgres template DB).
  - Isolated ephemeral Postgres branch for staging/cloud workflows.
  - `PGlite` strictly for single-connection pure-SQL unit tests where multi-connection locking, `CONCURRENTLY`, and connection-pool semantics are not under test.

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
- **Implementation hooks:** Instrument via the database driver's query event hook (`pg` client wrapper, SQLAlchemy `before_cursor_execute`, Django `assertNumQueries`, Prisma query event, or OTel `db.query` spans fingerprinted via `libpg_query`).
- **Anti-masking guard:** Assert exact response payload equivalence alongside query count so an accidental `JOIN` Cartesian row multiplication is caught immediately. For cross-service register ceilings, load `harness-gating`'s `references/counted-work-and-load.md` if installed.

## 4. Concurrency, Outbox, and RLS Verification

- **Two-connection concurrency proofs:**
  - Verify `SERIALIZABLE` retry loops by holding two real Postgres connections open across an interleaved read-modify-write sequence and asserting one commits while the conflicting sibling hits `40001` and succeeds on retry.
  - Verify `FOR UPDATE SKIP LOCKED` Outbox/job workers by locking a batch on Connection A and confirming Connection B claims the disjoint next batch with zero wait and zero double-claim.
- **Outbox idempotency proofs:** Deliver the same `event_id` twice to confirm `ON CONFLICT DO NOTHING` produces zero duplicate side effects; then replay the same `event_id` with a mutated payload to confirm the payload-hash guard rejects the conflicting replay cleanly.
- **Non-superuser RLS tests:** Execute the full 7-probe matrix in [migrations-rls.md](migrations-rls.md) using `pgTAP` or real app connections under `SET LOCAL ROLE app_user` (`NOSUPERUSER NOBYPASSRLS`).

## 5. Backup and Restore Reality

- **`pg_verifybackup` is not a restore test:** `pg_verifybackup` validates backup manifest file checksums **only** — it never proves WAL replay completeness, role/extension compatibility, or application query readiness.
- **Application-level restore drill:** Periodically restore a real physical/logical backup into an isolated Postgres instance, run schema/row-count integrity checks plus read-only application smoke queries, and record RTO/RPO measurements (for full launch/DR sign-off, load `ops-readiness`'s `references/iac-rollback-and-restore.md` if installed).
