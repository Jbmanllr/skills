# PostgreSQL and SQL V0/V1 Toolchain

Permissive, zero-paywall deterministic `V0` migration linters, transactional lock tracers, compile-time SQL verifiers, and `V1` query-plan tools for PostgreSQL 16–19. Invoke only tools configured in the repository or explicitly chosen for the project; on untrusted PRs, run candidate code/migrations only via isolated CI receipts or a disposable no-secret sandbox.

## 1. Zero-Downtime DDL Stack (Permissive OSS — Zero Atlas Pro Paywall)

| Tool & License | Exact Command Pattern | Defect Class & Critical Traps |
| :--- | :--- | :--- |
| **`squawk`** (`Apache-2.0 OR MIT`, `v2.75+`) | `squawk --pg-version=<major> migrations/*.sql` | Static Rust CST parser checks for `ACCESS EXCLUSIVE` rewrites, non-concurrent index builds, missing `lock_timeout`, missing `NOT VALID`, and unsafe `SET NOT NULL`. **Trap:** Always pin `--pg-version=<major>` matching the deployed PostgreSQL major version because safe DDL rules change across PG 11–19. Static parsing has no live catalog state — pair with transactional traces or disposable-DB execution. |
| **`eugene`** (`MIT`, `0.8.3+`) | `eugene lint` / `eugene trace` against ephemeral PG | Executes supported **transactional** DDL against an ephemeral Postgres matching production `major.minor` (existing-DB mode rolls back by default; temporary-server mode commits by default), observing `pg_locks` and `relfilenode` changes. **CRITICAL TRAP (`CONCURRENTLY`):** Non-transactional DDL (`CREATE/DROP INDEX CONCURRENTLY`) executes outside explicit transactions and **cannot be measured by a transactional trace** — in `eugene 0.8.3`, its concurrent branch requires all-`CONCURRENTLY` input in commit mode and emits a **synthetic trace with empty lock and `relfilenode` data** (mixed transactional + `CONCURRENTLY` files fail in tx mode). Never report an empty synthetic trace as proof of zero locks or rewrites! Treat static lint, transactional traces, and concurrent DDL verification (executed through the real migration runner on a disposable DB with effective `lock_timeout` and scoped target-index `indisvalid` verification) as distinct evidence. |
| **`pgroll`** (`Apache-2.0`, `v0.16+`) | `pgroll start` / `complete` / `rollback` | Automates multi-version Expand-Contract via versioned views (`search_path` schemas), dual-write triggers, and chunked backfill. **Trap:** Instant `pgroll rollback` is available **only while the migration is active** (before `pgroll complete`, which is the irreversible cutover/contract step). App connections must target versioned `search_path` schemas; pair with `squawk` for raw SQL steps. |

### Atlas Edition Note

Do **not** assume free PostgreSQL lock linting from `ariga/atlas` in CI. While `ariga/atlas` OSS `sql/sqlcheck` exposes four basic analyzer packages (`condrop`, `datadepend`, `destructive`, `incompatible`), current Atlas edition terms place advanced PostgreSQL migration lock linting in paid/Pro tiers. Use **`squawk` (`Apache-2.0 OR MIT`) + `eugene` (`MIT`, transactional DDL only) + `pgroll` (`Apache-2.0`)** plus real disposable-DB migration replay instead.

## 2. ORM Applied-SQL Emission Bridges

Resolve the **installed ORM major version and migration root first**, verify the **actual operations applied by the ORM on the deployed PostgreSQL `major.minor`**, and fail closed if zero migration packages or SQL statements are inspected:

- **Prisma (`prisma` v7 vs. v8+):**
  - **Prisma v7:** Supply explicit comparison endpoints — e.g., `prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma --script --exit-code` (`0` = match, `2` = drift, `1` = error) — and lint committed `prisma/migrations/**/*.sql` with `squawk` / `eugene`.
  - **Prisma v8+:** Migrations execute statement-bearing operations in each migration's `ops.json` rather than only legacy `.sql` globs. Use `prisma migration check` and `prisma migration show <target>`, inspect the executable statements in every touched migration package, and report zero or unsupported coverage explicitly. Note that views, triggers, RLS policies, and custom indexes can sit outside ORM diff models.
- **Drizzle (`drizzle-kit`):** Run `drizzle-kit check --dialect postgresql` to catch parallel-branch snapshot collisions, then lint generated `.sql` files with `squawk` and transactional `eugene` (or disposable-DB replay). **Trap:** `drizzle-kit check` validates migration snapshot history/commutativity **only** — it performs zero Postgres lock checks.
- **Alembic (Python/SQLAlchemy):** Compare `alembic heads` against the repository's **expected head set** (projects may intentionally maintain multiple labeled bases/branches), run `alembic check` (within autogenerate's documented limits), and export offline SQL with branch-qualified targets (`alembic upgrade <base>:<target> --sql`) for `squawk`. Watch for `autogenerate` turning column renames into `DROP` + `ADD`; literal text `op.execute()` renders offline, whereas operations querying live rows or unrendered bound values cannot render offline and require disposable-DB replay.
- **Django:** Run `python manage.py makemigrations --check --dry-run` (catches unmigrated model edits), `python manage.py lintmigrations` (`django-migration-linter`), and pipe `python manage.py sqlmigrate <app> <migration>` into `squawk` alongside auditing custom `RunPython` / `RunSQL` steps.
- **Rails:** Enforce `strong_migrations` and lint emitted/replayed DDL against a disposable PostgreSQL instance matching the deployed `major.minor`.

## 3. SQL Correctness, Type Safety, and Linting (`V0`)

- **`sqlc` (`MIT`, `v1.31+`):** Run `sqlc compile` for static syntax, column, and nullability checks of configured SQL queries against schema DDL (`sqlc.narg()` marks nullable named parameters). Run `sqlc vet` only with explicitly configured vet rules (such as `sqlc/db-prepare` or custom CEL rules using `postgresql.explain`, noting live-DB preconditions). Note `sqlc compile` validates configured new queries against input DDL only — it does not prove `N-1` compatibility for older deployed queries unless old queries are compiled against the proposed schema.
- **`SQLFluff` (`MIT`, `4.6+`):** Always **quote** rule selectors so shells (`zsh`) do not fail glob expansion, and pass explicit SQL paths: `sqlfluff lint --dialect postgres --rules 'AM*,RF*,AL*' <sql-paths>`. **Trap:** In SQLFluff `4.6.0`, `AM02` (`UNION` vs `UNION ALL`) excludes the `postgres` dialect, and `RF02` flags unqualified column references in multi-table queries rather than proving runtime ambiguity. Verify duplicate-sensitive `UNION`/`UNION ALL` semantics and `LEFT JOIN` filtering with real fixtures rather than trusting lint alone.

## 4. Database Testing and `V1` Plan/Catalog Tools

- **`pgTAP` (`PostgreSQL`, `v1.3.4+`):** Run `pg_prove` against a disposable Postgres instance (ensure scripts wrap checks in `BEGIN; ... ROLLBACK;` or use fixture rollback) to test schema constraints, triggers, functions, and non-superuser RLS matrices directly in PostgreSQL.
- **`RegreSQL` (`BSD-2-Clause`, `v2.1+`, `V1`):** Automates golden-file result sets and `EXPLAIN` plan regression tests. Distinguish its injected-stats mode (plan choice) from its live-fixture buffer mode; for full 6-input plan-gate design, handle it in a separate slice loading [testing-and-perf.md](testing-and-perf.md).
- **`HypoPG` (`PostgreSQL`, `1.4.6+`, `V1`):** Evaluates candidate hypothetical indexes (`hypopg_create_index(...)`) against the planner without building physical indexes on disk. **Trap:** Simulates `EXPLAIN` planner estimates only (not `EXPLAIN ANALYZE` execution) and depends on accurate table and extended statistics.
- **Diagnostic / Advisory Only (NEVER blocking CI gates):**
  - **`Dalibo PEV2` (`PostgreSQL`):** Human-interactive plan visualizer for `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` artifacts — never a CI pass/fail gate.
  - **`Dexter` (`MIT`):** Advisory missing-index finder over `pg_stat_statements` + `HypoPG` (upstream defaults to `CONCURRENTLY` creation, yet never auto-apply `--create` blindly in production without reviewing write amplification, HOT update breaks, index bloat, and change control).
  - **`pglinter` (`Apache-2.0`):** `pgrx` catalog audit extension for missing primary keys, unindexed foreign keys, and redundant indexes on staging/test instances.

## 5. Release-Status Enforcement Switch

- **`pre-release` (explicit in `AGENTS.md`):** Keep `sqlc`, scoped `SQLFluff`, ORM drift checks, `pgTAP`, and real-Postgres tests active; skip `squawk` destructive-drop blocks and `pgroll` / Expand-Contract ceremony **only on owner-confirmed disposable schemas/data** (preserve promised contracts and retained data).
- **`released` (default when unstated):** Apply configured `squawk --pg-version=<major>`, transactional `eugene` traces (plus separate disposable-DB runner verification for `CONCURRENTLY` DDL), and Expand-Contract validation scoped to migrations affecting existing live tables or `N-1` consumers.
