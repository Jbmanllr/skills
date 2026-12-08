# Database Isolation, Pooling, Migrations, and Teardown

Use this reference when configuring disposable test databases, fixing connection exhaustion or lock errors, verifying migrations and backups, or hardening parallel DB teardown.

## 1. Real-Engine Disposable Databases (Never Swap Dialects)

- Run integration and repository tests against the **same database engine family** used in production (never substitute an embedded different-SQL engine to test relational constraints, transactions, JSON operators, or row-level policies).
- Speed up local and CI database harnesses without sacrificing fidelity:
  - Mount ephemeral container data directories on RAM-backed `tmpfs` (cuts heavy suite wall time by `2x`–`3x` without altering SQL semantics).
  - Run schema migrations **once** into a read-only template database (`template_test_<schema_hash>`), then clone per-worker or per-file isolated databases from that template in `< 1 s`.
  - Keep database readiness checks at the query layer (`SELECT 1` after auth), never TCP port-open probes alone.
- Isolate test data by dedicated database or schema per parallel worker; never share a persistent developer database with automated test runs.
- **Transaction-rollback / savepoint isolation boundaries:** Wrapping each test in an outer `BEGIN` ... `ROLLBACK` transaction (or nested savepoints) is fast for single-connection repository tests, but breaks on five real boundaries — switch to cloned template databases or per-worker schemas whenever any apply:
  1. **Multi-connection invisibility:** Uncommitted rows in one test transaction are invisible to sibling HTTP handlers, background workers, or separate pool connections.
  2. **`AFTER COMMIT` hooks & transactional outboxes:** Post-commit callbacks and outbox listeners never fire when the outer test transaction rolls back.
  3. **Non-transactional DDL:** Statements such as `CREATE INDEX CONCURRENTLY` and `VACUUM` cannot run inside a transaction block.
  4. **Non-transactional `SEQUENCE` increments:** `nextval()` advances survive `ROLLBACK` (never assert hardcoded sequential IDs).
  5. **`> 64` nested savepoints (`SubtransSLRU`):** PostgreSQL's per-backend subtransaction cache overflows past `64` nested savepoints, triggering severe `SubtransSLRU` lock contention under parallel load.

## 2. Connection Pool Headroom and Deadlock Prevention

Parallel test workers amplify connection pools multiplicatively: `total_conns = workers * pool_max_per_worker + admin_overhead`.

- **Budget `max_connections` and size adaptive `W` explicitly:** Set the server ceiling above peak parallel test demand (for example `max_connections = 300` in disposable test containers), bound each worker's client pool (`pool_max` = `3`–`5`), and compute worker concurrency adaptively via `node <skill-dir>/scripts/gate-probe.mjs --repo <target-repo> --probe --workers-for pg-integration --sample-sec 1 --max-connections 300 --pool-max 5 --format json` (which computes `W` from live CPU/RAM/cgroup headroom capped at `W_cap = min(4, floor(0.7 * max_connections / pool_max))` rather than a static hardcoded worker count) to prevent `SQLSTATE 53300` ("too many connections").
- **Avoid single-connection pool deadlocks:** Never pin an ORM or CMS test pool to `max: 1` when nested transactions, hooks, or health checks borrow a second concurrent connection; use `max >= 3` with bounded total workers.
- **Serialize multi-worktree DB suites:** Wrap heavy DB integration runs in `node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --heavy-slot --drain-ms 2000 --cmd "<db-test-cmd>"` so simultaneous worktrees do not contend for host RAM, I/O, or connection slots.
- **Explicit lock and statement timeouts:** Configure `lock_timeout` and `statement_timeout` inside test and migration harnesses so lock contention fails fast with an actionable error instead of hanging until a 20-minute CI kill.

## 3. Migration, Role, and Restore Verification

- **Forward-migration proof (and what empty DBs do NOT prove):** Apply the full migration chain from an empty database in CI (not only incremental diffs on a pre-seeded snapshot) to catch broken ordering, implicit dependencies, and non-idempotent DDL. Explicitly recognize the limits of empty-DB runs: they do **not** prove production `ACCESS EXCLUSIVE` lock queues on populated tables (which require **committing** `ALTER TABLE ... ADD CONSTRAINT ... CHECK (...) NOT VALID` in its own transaction with a bounded `lock_timeout` **before** starting `ALTER TABLE ... VALIDATE CONSTRAINT ...` in a **separate transaction** — combining both in one transaction holds `ACCESS EXCLUSIVE` across the full table scan), invalid indexes left behind by failed `CREATE INDEX CONCURRENTLY`, or PgBouncer transaction-pooling session-affinity breakage (prepared statements, session-level `SET`, `LISTEN`/`NOTIFY`, session advisory locks). Delegate lock-safe DDL verification to `stack-postgres-data`'s `references/migrations-rls.md` if installed.
- **Non-superuser enforcement:** Execute row-level security and permission tests under the unprivileged serving role (never the table owner or superuser, which silently bypasses row-level policies).
- **Real backup restore checks with fail-closed RTO/RPO receipts:** Checksum-only verification does not prove recoverability. Periodically restore into a disposable database, run schema/index/row-count and application smoke queries, and record a structured restore receipt measuring **`observed_rto`** and **`observed_rpo_recovery_age`** (plus **`observed_lost_acked_window`** as a loss-window diagnostic) against approved targets. **Fail closed on objective breach:** `observed_rto > target_rto`, `observed_rpo_recovery_age > target_rpo`, or a failed integrity check MUST produce `No-Go` — a passing smoke query after an RTO/RPO breach never satisfies launch readiness. Delegate deep restore drills and Go/No-Go evaluation to `ops-readiness`'s `references/iac-rollback-and-restore.md` and PostgreSQL restore receipt collection to `stack-postgres-data`'s `references/testing-and-perf.md` (if installed; otherwise measure `observed_rto`/`observed_rpo_recovery_age` and `observed_lost_acked_window` and fail closed directly).
- **Clock alignment (Isolation Invariant):** Never mix host `Date.now()` with database `NOW()` across expiry or TTL assertions unless both read from the same injected `Clock` or database timestamp function.

## 4. Clean Teardown, Drain Windows, and Safe Janitors

- **Verify pool closure before dropping databases (never timer-only):** Await explicit application server and connection-pool `close()` completion and verify active backend sessions for the target database have drained to zero — never rely on a blind sleep timer alone. Pair explicit pool-closure verification with `--drain-ms >= 2000` in `node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo>` as the bounded grace window before forced `DROP DATABASE` / session termination, preventing intermittent `57P01` ("terminating connection due to administrator command") failures in concurrent teardown logs.
- **Safe lease-verified janitor (age `> 24 h` nominates only; never `TTL = 0`):** Never drop a database purely because its age exceeds `24 h` (long-running CI jobs, migration rehearsals, or paused debugging sessions can legitimately live longer). Clean up orphaned temporary test databases only when **all** four gates hold:
  1. **Candidate nomination:** The database name carries an explicit test-only prefix plus owner/host/PID/lease metadata, and either the owning PID is confirmed dead on the same host (matching process identity) or database age `> 24 h` nominates it as a cleanup candidate (nomination only, never automatic deletion).
  2. **Verified relinquished or expired fenced lease:** Confirm the database's fenced lease has been explicitly relinquished or expired past its fencing epoch in the lease store.
  3. **Zero active connections:** Confirm zero live client sessions are connected to the candidate database.
  4. **Immediate pre-drop recheck (window-narrowing verification; fail safe -> retain):** Recheck lease ownership and active connection count immediately before executing `DROP DATABASE`. Treat this client-side pre-drop recheck honestly as **window-narrowing ownership verification** (shrinking the race window before drop), **distinct from atomic storage-side fencing** (which requires server-enforced fencing tokens/epochs at the storage boundary). Whenever abandonment cannot be proven (missing metadata, unreachable lease store, live/ambiguous owner, or active session), **retain the database** and emit a warning for inspection. Never run a `TTL = 0` global sweep while sibling workers or worktrees may be running active suites.
- **Teardown before error assertions:** Register cleanup hooks (`afterAll`, `t.Cleanup`, `defer`, `finally`) immediately upon creating a fixture so failed assertions never leak live databases, sockets, or background worker processes.

## 5. Seeded Fault Probe (Verify Before Marking Done)

Prove the database harness fails closed by running one quick negative probe:
1. Introduce a deliberate migration error, missing non-superuser grant, or leaked open connection in a scratch test and confirm the harness catches it with a non-zero exit code (no silent green pass).
2. Confirm two concurrent test runs against isolated cloned databases leave zero orphaned temporary databases once finished.

## 6. Stack & Peer Delegation

- If `stack-postgres-data` is installed, load its `references/testing-and-perf.md` (pooling, restore receipts, query plans) and its `references/migrations-rls.md` (row-level security, lock-safe DDL) in separate slices; otherwise inspect the repository's database container config, ORM pool settings, and migration scripts directly.
- If `ops-readiness` is installed, load its `references/iac-rollback-and-restore.md` for full RTO/RPO restore drills and launch Go/No-Go sign-off; otherwise evaluate `observed_rto`/`observed_rpo_recovery_age` (with `observed_lost_acked_window` diagnostic) fail-closed against approved targets directly.
