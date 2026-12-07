# PostgreSQL and SQL Design and Idioms

Slow-changing PostgreSQL schema constraints, MVCC/SSI concurrency idioms, pagination, transaction-pooled connection hygiene, and Outbox idempotency patterns.

## 1. Schema Constraints as L4 Database Invariants

Encode non-negotiable data invariants in the database schema rather than trusting application code alone:

- **Primary and foreign keys:** Every persistent table has an explicit primary key (`bigint` identity or time-ordered `uuidv7` where distributed IDs are needed). Index foreign-key referencing columns whenever parent rows can be deleted or updated so cascading checks never trigger full-table `Seq Scan` locks.
- **Exact data types:** Store timestamps as `timestamptz` (UTC at wire/storage, never naive `timestamp`), money as integer minor units (`bigint`) or exact `numeric(p, s)` (never binary float `real`/`double precision`), and strings as `text` (paired with `CHECK (char_length(col) <= N)` if a business limit exists, avoiding table-rewriting `varchar(N)` narrows).
- **Declarative integrity:** Use `NOT NULL`, `CHECK`, partial `UNIQUE` indexes (`CREATE UNIQUE INDEX ... WHERE deleted_at IS NULL`), and `EXCLUDE USING gist` constraints to prevent overlapping reservations, active intervals, or duplicate active states atomically inside PostgreSQL.
- **Structured `jsonb`:** Reserve `jsonb` for genuinely extensible payloads, validate critical keys with `CHECK` constraints or generated columns, and index only queried paths (GIN `jsonb_path_ops` or functional B-tree expression indexes).

## 2. MVCC, Isolation Levels, and Concurrency Idioms

Choose the weakest isolation or locking mechanism that still eliminates the real anomaly:

| Mechanism | Guarantees | Required Application Contract |
| :--- | :--- | :--- |
| **`READ COMMITTED`** (default) | Each statement sees a fresh committed snapshot; prevents dirty reads. | **Does NOT prevent** non-repeatable reads, lost updates on read-modify-write, or cross-row write skew. Guard single-row updates with atomic `UPDATE ... WHERE version = p_expected` or `SELECT ... FOR UPDATE`. |
| **`REPEATABLE READ`** | Transaction-wide snapshot; aborts direct concurrent write-write conflicts (`40001`). | **Still allows write skew (`G2-item`)** across disjoint rows (e.g., two doctors going off-call concurrently). Retry on SQLSTATE `40001`. |
| **`SERIALIZABLE` (SSI)** | Full serializability via predicate locks; detects write skew (`G2-item`) and read-only anomalies. | Mandatory **bounded idempotent retry loop** on SQLSTATE `40001` (`serialization_failure`) and `40P01` (`deadlock_detected`). Keep transactions short to minimize predicate-lock memory and aborts. |
| **`FOR NO KEY UPDATE` / `FOR UPDATE SKIP LOCKED`** | Row-level locking without blocking FK checks (`FOR NO KEY UPDATE`), or lock-free worker queue claiming (`SKIP LOCKED`). | Sort multi-row lock acquisitions in deterministic primary-key order to prevent deadlocks. |

## 3. Query Structure, Pagination, and Connection Pooling

- **Keyset (seek) pagination over `OFFSET`:** Paginate large or live-updating feeds using a deterministic tie-breaker (`WHERE (created_at, id) < (p_ts, p_id) ORDER BY created_at DESC, id DESC LIMIT p_limit`) backed by a composite index `(created_at DESC, id DESC)`. High `OFFSET` scans and discards `O(offset)` rows and skips/duplicates rows under concurrent inserts.
- **Explicit set and join semantics:** Use `UNION ALL` by default (reserve `UNION` for intentional deduplication), place outer-joined right-table filter predicates inside `LEFT JOIN ... ON (...)` rather than `WHERE`, and prefer `NOT EXISTS` over `NOT IN` on any nullable column.
- **PgBouncer transaction-pooling discipline:** Under transaction pooling, sessions are shared across callers between transactions. Use **`SET LOCAL`** (never session-scoped `SET`) for `lock_timeout`, `statement_timeout`, `ROLE`, and `app.tenant_id`; avoid session-level temp tables, session advisory locks (use `pg_advisory_xact_lock`), and `LISTEN` (session-scoped and unsupported under transaction pooling — use a dedicated or session-pooled connection for listeners, whereas `NOTIFY` works in transaction pooling).
- **Low-cardinality query comments:** Include static route/module tags in SQL comments (`/* service=billing op=charge */`), never per-request UUIDs or user IDs that explode `pg_stat_statements` cardinality.

## 4. Transactional Outbox and Consumer Idempotency

Guarantee reliable cross-service event delivery without dual-write drift:

1. **Same-transaction Outbox write:** Insert the domain state change and the outbox event row in the **same PostgreSQL transaction** so neither can commit without the other.
2. **Relay with `SKIP LOCKED`:** Poll pending rows in bounded batches using `SELECT ... FROM outbox WHERE published_at IS NULL ORDER BY created_at, id LIMIT p_batch FOR UPDATE SKIP LOCKED`, publish externally, and mark published atomically.
3. **Durable consumer idempotency:** Expect at-least-once delivery. Consumers claim events using an idempotency table keyed by `(consumer_name, event_id)` via `INSERT ... ON CONFLICT DO NOTHING RETURNING event_id` (or atomic upsert checking a stored **payload hash** so a reused key with mismatched payload fails loudly with a conflict error rather than returning a stale result).
4. **Retention window invariant:** Retain idempotency keys strictly **longer than the maximum retry + DLQ replay window** so replayed dead-letter messages can never execute twice.

## 5. Level 2 ORM Deferral Boundary

Keep ORM client API syntax out of this pack. Inspect Level 2 package-embedded skills first (`prisma/orm`, `drizzle-team`, `litestar-org` / SQLAlchemy, `dotnet/skills` EF Core, Rails `strong_migrations`), then hand the emitted raw `.sql` migrations and queries to this pack's `V0` and lock/RLS slots.
