# Database Isolation, Pooling, Migrations, and Teardown

Use this reference when configuring disposable test databases, fixing connection exhaustion or lock errors, verifying migrations and backups, or hardening parallel DB teardown.

## 1. Real-Engine Disposable Databases (Never Swap Dialects)

- Run integration and repository tests against the **same database engine family** used in production (never substitute an embedded different-SQL engine to test relational constraints, transactions, JSON operators, or row-level policies).
- Speed up local and CI database harnesses without sacrificing fidelity:
  - Mount ephemeral container data directories on RAM-backed `tmpfs` (cuts heavy suite wall time by `2x`–`3x` without altering SQL semantics).
  - Run schema migrations **once** into a read-only template database (`template_test_<schema_hash>`), then clone per-worker or per-file isolated databases from that template in `< 1 s`.
  - Keep database readiness checks at the query layer (`SELECT 1` after auth), never TCP port-open probes alone.
- Isolate test data by dedicated database or schema per parallel worker; never share a persistent developer database with automated test runs.

## 2. Connection Pool Headroom and Deadlock Prevention

Parallel test workers amplify connection pools multiplicatively: `total_conns = workers * pool_max_per_worker + admin_overhead`.

- **Budget `max_connections` explicitly:** Set the server ceiling above peak parallel test demand (for example `max_connections = 300` in disposable test containers) AND bound each worker's client pool (`max` = `3`–`5`) and worker concurrency (`maxWorkers <= 4` on local workstations) to prevent `SQLSTATE 53300` ("too many connections").
- **Avoid single-connection pool deadlocks:** Never pin an ORM or CMS test pool to `max: 1` when nested transactions, hooks, or health checks borrow a second concurrent connection; use `max >= 3` with bounded total workers.
- **Serialize multi-worktree DB suites:** Wrap heavy DB integration runs in `node scripts/harness-gate.mjs --heavy-slot` so simultaneous worktrees do not contend for host RAM, I/O, or connection slots.
- **Explicit lock and statement timeouts:** Configure `lock_timeout` and `statement_timeout` inside test and migration harnesses so lock contention fails fast with an actionable error instead of hanging until a 20-minute CI kill.

## 3. Migration, Role, and Restore Verification

- **Forward-migration proof:** Apply the full migration chain from an empty database in CI (not only incremental diffs on a pre-seeded snapshot) to catch broken ordering, implicit dependencies, and non-idempotent DDL.
- **Non-superuser enforcement:** Execute row-level security and permission tests under the unprivileged serving role (never the table owner or superuser, which silently bypasses row-level policies).
- **Real backup restore checks:** Checksum-only backup verification does not prove recoverability. Periodically run an automated restore into a disposable database and execute a smoke query verifying row counts and indexes.
- **Clock alignment (`T2`/`CAP-13`):** Never mix host `Date.now()` with database `NOW()` across expiry or TTL assertions unless both read from the same injected `Clock` or database timestamp function.

## 4. Clean Teardown, Drain Windows, and Safe Janitors

- **Close pools before dropping databases:** Shut down application servers and connection pools cleanly, then wait an explicit drain window (up to `2 s`) before issuing forced `DROP DATABASE` / session termination, preventing intermittent `57P01` ("terminating connection due to administrator command") failures in concurrent teardown logs.
- **PID-aware `24 h` janitor (never `TTL = 0`):** Clean up orphaned temporary test databases with a janitor that checks:
  1. The database name carries an explicit test prefix and creating PID/timestamp metadata.
  2. The owning PID is dead on the local host (or the database age exceeds `24 h` in shared environments).
  3. Never run a `TTL = 0` global sweep while sibling workers or worktrees may be running active suites.
- **Teardown before error assertions:** Register cleanup hooks (`afterAll`, `t.Cleanup`, `defer`, `finally`) immediately upon creating a fixture so failed assertions never leak live databases, sockets, or background worker processes.

## 5. Seeded Fault Probe (Verify Before Marking Done)

Prove the database harness fails closed by running one quick negative probe:
1. Introduce a deliberate migration error, missing non-superuser grant, or leaked open connection in a scratch test and confirm the harness catches it with a non-zero exit code (no silent green pass).
2. Confirm two concurrent test runs against isolated cloned databases leave zero orphaned temporary databases once finished.

## 6. Stack Delegation

- If `stack-postgres-data` is installed, load its `references/testing-and-perf.md` and its `references/migrations-rls.md` for Postgres-specific pooling, row-level security, and lock-safe DDL checks; otherwise inspect the repository's database container config, ORM pool settings, and migration scripts directly.
