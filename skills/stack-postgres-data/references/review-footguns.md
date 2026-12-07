# PostgreSQL and SQL Review Footguns

Falsifiable PostgreSQL and SQL defect classes for PR diff review and codebase audits, paired with an anti-false-positive shield. File a finding only when live SQL, migrations, or query code triggers the hazard without an active guard.

## 1. Top 12 Falsifiable SQL and PostgreSQL Defect Classes

1. **`ACCESS EXCLUSIVE` Lock Queueing Without `lock_timeout`:** Running `ALTER TABLE`, `TRUNCATE`, or blocking `ADD CONSTRAINT` on an existing `released` table without `SET LOCAL lock_timeout = '...'` (plus retry loop). Even a fast metadata `ALTER TABLE` queues behind one long read query and blocks every subsequent read and write behind it until outage. *Verify:* check migration preamble and `squawk` / `eugene` output.
2. **Non-Concurrent Index DDL or Unchecked `INVALID` Index:** Creating or dropping an index on an existing `released` table without `CONCURRENTLY`, or omitting a post-build `pg_index.indisvalid = true` check. A failed `CREATE INDEX CONCURRENTLY` leaves an `INVALID` unique index that reads ignore while still rejecting duplicate writes. *Verify:* inspect index migrations and recovery runbooks.
3. **Destructive In-Place Rename/Drop on `released` Schemas:** Emitting `DROP COLUMN`, `RENAME COLUMN`, `DROP TABLE`, or narrowing `ALTER COLUMN TYPE` directly in a single deploy on a `released` database (including ORM autogenerate turning a rename into `DROP` + `ADD`), breaking `N-1` rolling pods and silently losing data. *Verify:* check `AGENTS.md` `release_status` and diff all emitted `.sql`.
4. **`SubtransSLRU` Replica Cliff and Anti-Wraparound Lock Collision:** Executing PL/pgSQL `BEGIN ... EXCEPTION` blocks or nested `SAVEPOINT`s inside per-row loops (exhausts `SubtransSLRU` buffers and stalls hot-standby read replicas), or scheduling `VALIDATE CONSTRAINT` / `ALTER TABLE` without checking active anti-wraparound `autovacuum` holding `SHARE UPDATE EXCLUSIVE`. *Verify:* inspect PL/pgSQL loops and high-traffic validation migrations.
5. **Broken or Vacuous Multi-Tenant RLS:** Missing `WITH CHECK` on `INSERT`/`UPDATE` policies (allowing a tenant to move a row into another tenant), missing `FORCE ROW LEVEL SECURITY` when the table owner connects as the app, session-leaking `SET` instead of `SET LOCAL` under PgBouncer, unrevoked `TRUNCATE` or `security_invoker = false` views bypassing RLS, or tests running as `SUPERUSER` / `BYPASSRLS`. *Verify:* inspect policies, role grants, view options, and test role setup (see [migrations-rls.md](migrations-rls.md)).
6. **`LEFT JOIN` Converted Silently to `INNER JOIN`:** Placing a predicate on the right-hand table inside `WHERE` (e.g., `LEFT JOIN orders o ON ... WHERE o.status = 'paid'`) eliminates all `NULL`-padded left rows and silently turns the outer join into an inner join. *Verify:* move right-table filters into `ON` unless filtering out unmatched rows is explicit.
7. **`NOT IN` Over Nullable Subqueries:** Writing `WHERE col NOT IN (SELECT other_col FROM ...)` when `other_col` can be `NULL` (or lacks a `NOT NULL` constraint / `WHERE other_col IS NOT NULL` filter) silently evaluates to `UNKNOWN` and returns zero rows whenever any `NULL` exists. *Verify:* replace with `NOT EXISTS` or prove non-nullability.
8. **Accidental `UNION` Deduplication Overhead:** Using `UNION` where branches are already disjoint or duplicates matter, forcing an unnecessary sort/hash deduplication pass (or silently dropping legitimate duplicate rows) instead of `UNION ALL`. *Verify:* check whether deduplication is required by the spec.
9. **Write Skew and Lost Updates Under Weak Isolation:** Implementing cross-row invariants (account minimum sum, quota enforcement, unique active shift) as read-then-write inside `READ COMMITTED` or `REPEATABLE READ` without `SELECT ... FOR UPDATE`, unique/exclusion constraints, or `SERIALIZABLE` + `40001` retry. *Verify:* trace two concurrent transactions executing the check simultaneously.
10. **High-Cardinality SQL Comment Tags:** Embedding `request_id`, `trace_id`, or `user_id` inside SQL comment headers, fragmenting `pg_stat_statements` into millions of single-hit entries and evicting real query telemetry. *Verify:* check query instrumentation / ORM tag middleware.
11. **Unindexed Foreign Keys, High `OFFSET`, and N+1 Loops:** Missing indexes on child FK columns (causing parent `DELETE` to lock/scan child tables), `OFFSET` pagination on growing tables, or per-row queries inside application loops. *Verify:* check schema indexes, pagination clauses, and counted-query tests.
12. **SQLite-for-Postgres Mocks and Backup-Checksum Fallacy:** Testing PostgreSQL SQL, locks, JSONB, CTEs, or RLS against SQLite in-memory; or treating `pg_verifybackup` checksum validation as proof of application-level recoverability without an actual restore test. *Verify:* inspect test harness DB drivers and restore runbooks.

## 2. High-Signal Audit Triggers

- **Any migration `.sql` file or ORM schema diff on a `released` DB:** Spawn a dedicated fresh slice loading [migrations-rls.md](migrations-rls.md) and confirm `squawk --pg-version=<major>` + `eugene` output.
- **Any multi-tenant query, view, role, or RLS policy change:** Verify all 7 probes in [migrations-rls.md](migrations-rls.md) under a non-superuser `NOBYPASSRLS` role.

## 3. Valid Patterns — Do NOT Flag

Do **not** file findings against these intentional, safe PostgreSQL patterns:

- **DDL on a brand-new table created in the same transaction:** `ALTER TABLE`, `ADD CONSTRAINT`, or non-concurrent `CREATE INDEX` targeting a table created earlier inside the **same transaction** holds no contention because zero concurrent queries can see the table yet.
- **Destructive column/table drops or resets in `pre-release` repos:** Dropping or rebuilding disposable tables/columns in place is expected when `AGENTS.md` explicitly declares `release_status` as `pre-release`.
- **`SET LOCAL` inside transaction-pooled PgBouncer connections:** `SET LOCAL` (and `set_config(..., true)`) resets automatically at transaction commit/rollback and does not leak session state across pooled callers.
- **Two-step `NOT VALID` + separate `VALIDATE CONSTRAINT`:** Adding a `CHECK`, foreign-key, or PG 18 `NOT NULL` constraint with `NOT VALID` followed by a separate migration/transaction running `VALIDATE CONSTRAINT` is the canonical zero-downtime lock-avoidance pattern.
- **`SELECT ... FOR UPDATE SKIP LOCKED` in worker queues:** Deliberately skips rows locked by sibling workers to avoid lock contention in job queues and Outbox relays.
