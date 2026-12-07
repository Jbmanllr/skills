# PostgreSQL and SQL V0/V1 Toolchain

Permissive, zero-paywall deterministic `V0` migration linters, rolled-back lock tracers, compile-time SQL verifiers, and `V1` query-plan tools for PostgreSQL 16–19+. Invoke only tools configured in the repository or explicitly chosen for the project.

## 1. Zero-Downtime DDL Stack (Permissive OSS — Zero Atlas Pro Paywall)

| Tool & License | Exact Command Pattern | Defect Class & Critical Traps |
| :--- | :--- | :--- |
| **`squawk`** (`Apache-2.0`, `v2.75+`) | `squawk --pg-version=18 migrations/*.sql` | Static `libpg_query` AST checks for `ACCESS EXCLUSIVE` rewrites, non-concurrent index builds, missing `lock_timeout`, missing `NOT VALID`, and unsafe `SET NOT NULL`. **Trap:** Always pin `--pg-version=<major>` because safe DDL rules change across PG 11–18. Static AST has no live catalog row counts — pair with `eugene`. |
| **`eugene`** (`MIT`, `0.8.3+`) | `eugene lint` / `eugene trace` against ephemeral PG | Executes candidate SQL inside a **rolled-back transaction** on an ephemeral Postgres matching production major version, proving actual `pg_locks` acquired and table rewrites (`relfilenode` changes). **Trap:** Non-transactional DDL (`CREATE INDEX CONCURRENTLY`) requires dedicated trace mode outside an explicit transaction block. |
| **`pgroll`** (`Apache-2.0`, `v0.16+`) | `pgroll start` / `complete` / `rollback` | Automates multi-version Expand-Contract via versioned views (`search_path` schemas), dual-write triggers, chunked backfill, and instant rollback. Requires app connections to target versioned `search_path` schemas; pair with `squawk` for raw SQL migrations. |

### Atlas Pro Paywall Warning

Do **not** depend on `ariga/atlas` for free PostgreSQL lock linting in CI. While `ariga/atlas` is open-core `Apache-2.0`, its OSS `sql/sqlcheck` exposes only 4 basic analyzers (`condrop`, `datadepend`, `destructive`, `incompatible`); Postgres lock linting and official binary `atlas migrate lint` CI checks require Ariga EULA / Atlas Pro (paywalled since `v0.38`). Use **`squawk` (`Apache-2.0`) + `eugene` (`MIT`) + `pgroll` (`Apache-2.0`)** instead.

## 2. ORM Raw-SQL Emission Bridges

Never rely on immature standalone ORM migration linters. Emit deterministic raw `.sql` from the ORM and pipe it into `squawk` and `eugene`:

- **Prisma (`prisma/orm`):** Run `prisma migrate diff --script --exit-code` (exit `0` = match, `2` = schema drift, `1` = error) and lint emitted SQL or `prisma/migrations/**/*.sql` with `squawk`. Note that views, triggers, RLS policies, and custom indexes can sit outside Prisma's diff model.
- **Drizzle (`drizzle-kit`):** Run `drizzle-kit check --dialect postgresql` to catch parallel-branch snapshot collisions, then lint Drizzle's generated `.sql` files with `squawk` and `eugene`. **Trap:** `drizzle-kit check` validates migration snapshot history/commutativity **only** — it performs zero Postgres lock checks.
- **Alembic (Python/SQLAlchemy):** Run `alembic check`, verify `alembic heads` returns a single head, and pipe `alembic upgrade base:head --sql` into `squawk`. Watch for `autogenerate` turning column renames into `DROP` + `ADD` and `op.execute()` breaking offline `--sql` export.
- **Django / Rails:** Use `django-migration-linter` (`manage.py lintmigrations`) or `strong_migrations` alongside piping emitted SQL (`sqlmigrate`) into `squawk` for raw SQL steps.

## 3. SQL Correctness, Type Safety, and Linting (`V0`)

- **`sqlc` (`MIT`, `v1.31+`):** Run `sqlc compile` and `sqlc vet` to validate raw SQL queries against real schema DDL at build time (missing columns, parameter/return type mismatches, nullability bugs, strict parameterization). Use `sqlc.narg()` or explicit `CASE` predicates for optional filters rather than string concatenation.
- **`SQLFluff` (`MIT`, `4.6+`):** Run `sqlfluff lint --dialect postgres --rules AM*,RF*,AL*` scoped strictly to ambiguity (`AM*`), reference (`RF*`), and aliasing (`AL*`) rules so formatting noise never buries real bugs. **Trap:** SQLFluff catches `UNION` vs `UNION ALL` (`AM02`) and ambiguous columns (`RF02`), but misses Postgres DDL lock hazards and semantic `LEFT JOIN` right-table `WHERE` conversions.

## 4. Database Testing and `V1` Plan/Catalog Tools

- **`pgTAP` (`PostgreSQL`, `v1.3.4+`):** Run `pg_prove` inside rolled-back transactions to test schema constraints, triggers, functions, and non-superuser RLS isolation matrices directly in PostgreSQL.
- **`RegreSQL` (`BSD-2-Clause`, `v2.1+`, `V1`):** Automates golden-file result sets and structural `EXPLAIN` plan regression tests against seeded Postgres fixtures. Always pair with the 6-input pinning protocol in [testing-and-perf.md](testing-and-perf.md).
- **`HypoPG` (`PostgreSQL`, `1.4.6+`, `V1`):** Evaluates candidate indexes (`hypopg_create_index(...)`) against the planner in milliseconds without building gigabyte indexes on disk. **Trap:** Simulates `EXPLAIN` planner estimates only (not `EXPLAIN ANALYZE` execution) and needs accurate stats (`CREATE STATISTICS` for correlated columns).
- **Diagnostic / Advisory Only (NEVER blocking CI gates):**
  - **`Dalibo PEV2` (`PostgreSQL`):** Human-interactive plan visualizer for `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` artifacts — never a CI pass/fail gate.
  - **`Dexter` (`MIT`):** Advisory missing-index finder over `pg_stat_statements` + `HypoPG` — never auto-apply `--create` blindly in production (ignores write amplification, HOT update breaks, and `CONCURRENTLY` rollout).
  - **`pglinter` (`Apache-2.0`):** `pgrx` catalog audit extension for missing primary keys, unindexed foreign keys, and redundant indexes on staging/test instances.

## 5. Release-Status Enforcement Switch

- **`pre-release` (explicit in `AGENTS.md`):** Keep `sqlc`, scoped `SQLFluff`, ORM drift checks, `pgTAP`, and real-Postgres tests active; **skip** `squawk` destructive-drop blocks and `pgroll` / Expand-Contract multi-deploy ceremony on disposable schemas.
- **`released` (default when unstated):** Enforce `squawk --pg-version=<major>`, `eugene` lock/rewrite traces, and Expand-Contract validation on every migration touching existing production tables.
