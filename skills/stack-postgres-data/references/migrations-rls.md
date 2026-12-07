# PostgreSQL Zero-Downtime Migrations and Multi-Tenant RLS

High-risk Slot 5 specialist reference covering `released` PostgreSQL 16–19+ DDL lock safety, `INVALID` index recovery, `SubtransSLRU` / autovacuum XID-wraparound hazards, and the canonical PostgreSQL non-superuser RLS and catalog isolation matrix.

## 1. Release-Status Gate (Check `AGENTS.md` First)

- **`pre-release` (explicitly declared in `AGENTS.md`):** Disposable schemas may drop, rename, or rebuild tables/columns in place without Expand-Contract ceremony. Still keep RLS policies, constraints, and migration chain ordering valid.
- **`released` (default whenever unstated):** Every migration targeting an existing production table MUST follow the lock-safe rules below and multi-deploy Expand-Contract choreography (load `untangle-evolve`'s `references/release-switch-and-expand-contract.md` if installed for `N-1`/`N` deployment staging; otherwise stage expand, backfill, cutover, and contract across separate deploys directly).

## 2. PostgreSQL 16–19+ DDL Lock Matrix and Safe Recipes

| DDL Operation on Existing Table | Dangerous Pattern (Outage Risk) | Safe Zero-Downtime Pattern |
| :--- | :--- | :--- |
| **Any `ALTER TABLE` preamble** | Running DDL with default `lock_timeout = 0` (queues behind long reads and blocks all subsequent traffic). | Prefix with `SET LOCAL lock_timeout = '2s';` inside a bounded retry loop with jittered backoff; abort and retry instead of piling up blocked queries. |
| **Add / Drop Index** | `CREATE INDEX` (`SHARE` blocks writes) or `DROP INDEX` (`ACCESS EXCLUSIVE` blocks all). | `CREATE INDEX CONCURRENTLY` / `DROP INDEX CONCURRENTLY` outside any explicit transaction block (`SHARE UPDATE EXCLUSIVE`). |
| **Add `CHECK` or `FOREIGN KEY`** | `ADD CONSTRAINT ...` (scans entire table under `ACCESS EXCLUSIVE` / `SHARE ROW EXCLUSIVE`). | Step 1: `ADD CONSTRAINT ... NOT VALID` (brief metadata lock). Step 2 (separate tx): `ALTER TABLE ... VALIDATE CONSTRAINT ...` (`SHARE UPDATE EXCLUSIVE`, non-blocking for reads/writes). |
| **Add `NOT NULL` (PG 18+ vs PG 16–17)** | `ALTER COLUMN ... SET NOT NULL` without guard (full-table `ACCESS EXCLUSIVE` scan on PG <= 17). | **PG 18+:** `ADD CONSTRAINT ... NOT NULL col NOT VALID` + separate `VALIDATE CONSTRAINT`. **PG 16–17:** add `CHECK (col IS NOT NULL) NOT VALID` -> `VALIDATE CONSTRAINT` -> `SET NOT NULL` (reuses validated check instantaneously) -> drop helper check. |
| **Add Column with Default** | `ADD COLUMN ... DEFAULT volatile_fn()` (rewrites full table under `ACCESS EXCLUSIVE`). | Non-volatile constants are instant metadata in PG 11+ (still need `lock_timeout`). For volatile/computed values: add nullable column -> batched backfill -> validate `NOT NULL`. |
| **Rename / Drop / Narrow Type** | Direct `RENAME COLUMN`, `DROP COLUMN`, or narrowing `ALTER COLUMN TYPE` (`ACCESS EXCLUSIVE` + table rewrite + breaks `N-1` pods). | Expand-Contract (or `pgroll`): add new column -> dual-write/backfill -> switch reads -> stop writing old -> drop old after `N-1` drains. Verify zero `relfilenode` rewrite with `eugene`. |

## 3. Silent Operational Hazards (`INVALID` Indexes, `SubtransSLRU`, Autovacuum)

- **Verify `CREATE INDEX CONCURRENTLY` validity:** If a concurrent build fails (deadlock, unique violation, cancellation), Postgres leaves an **`INVALID` index** behind. Planners ignore it for reads, yet an `INVALID` **unique** index still rejects duplicate writes! Always assert zero invalid indexes after migration:
  ```sql
  SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;
  ```
  If present, run `DROP INDEX CONCURRENTLY <idx>` before retrying.
- **`SubtransSLRU` replica cliff:** Avoid PL/pgSQL `BEGIN ... EXCEPTION` blocks or nested `SAVEPOINT`s inside high-iteration row loops. Overflowing PostgreSQL's subtransaction SLRU cache triggers severe read-replica stalls under concurrent long snapshots. Use set-based `INSERT ... ON CONFLICT` or explicit pre-filtering instead.
- **Anti-wraparound autovacuum lock collision:** Anti-wraparound `autovacuum` holds `SHARE UPDATE EXCLUSIVE` and **refuses to yield** to normal DDL lock requests (`ALTER TABLE`, `VALIDATE CONSTRAINT`, `CREATE INDEX CONCURRENTLY`). Before running heavy migrations on hot tables, inspect `pg_stat_activity` / `pg_stat_progress_vacuum` and `age(relfrozenxid)` so `lock_timeout` retries do not fight an active anti-wraparound vacuum.

## 4. Canonical PostgreSQL Non-Superuser RLS and Catalog Matrix

Engine-agnostic multi-tenant CRUD, authorization, and negative TLS matrices live in `spec-tdd`'s `references/security-rls-authz.md` if installed; otherwise enforce fail-closed cross-tenant CRUD, role boundaries, and negative TLS controls directly. This matrix owns PostgreSQL-specific non-superuser RLS policies, catalog invariants, and planner/side-channel probes.

Never test RLS as `SUPERUSER` or any role with `BYPASSRLS` — PostgreSQL silently skips all RLS policies for those roles, producing vacuous green tests. Enable both `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` and `ALTER TABLE ... FORCE ROW LEVEL SECURITY` (if the table owner can serve requests), create a dedicated `NOSUPERUSER NOBYPASSRLS` serving role (`app_user`), and verify **2 tenants (`tenant_a`, `tenant_b`) x CRUD** under `SET LOCAL ROLE app_user` across the full matrix:

1. **Same-tenant positive controls (anti-vacuous check):** Under `tenant_a`, authorized `INSERT`, `SELECT`, `UPDATE`, and `DELETE` on `tenant_a` rows MUST succeed so overly restrictive or broken policies cannot pass negative tests vacuously.
2. **Cross-tenant `SELECT` and invisible-row `UPDATE` / `DELETE` (`USING`):** Under `tenant_a`, `SELECT` returns only `tenant_a` rows. Attempting to `UPDATE` or `DELETE` a `tenant_b` row under `tenant_a` succeeds with **`0` affected rows** (PostgreSQL filters invisible rows silently via `USING` and cannot confirm row existence) — assert `0` affected rows **and** verify the row remains unchanged when read back as `tenant_b`.
3. **Cross-tenant `INSERT` and visible-row re-assignment (`WITH CHECK`):** Under `tenant_a`, both `INSERT INTO t (tenant_id, ...) VALUES ('<tenant_b>', ...)` and updating a visible `tenant_a` row to set `tenant_id = '<tenant_b>'` (`UPDATE t SET tenant_id = '<tenant_b>' WHERE id = '<row_a>'`) MUST fail with RLS violation **`42501`** (`insufficient_privilege`). Note that `UPDATE`/`ALL` policies omitting `WITH CHECK` inherit `USING`, whereas `INSERT` policies require an explicit `WITH CHECK`.
4. **Fail-closed unset/empty tenant context:** With `app.tenant_id` unset or set to `''` (`current_setting('app.tenant_id', true)`), `SELECT`, `UPDATE`, and `DELETE` affect `0` rows and `INSERT` fails with `42501` (or errors immediately when `missing_ok` is omitted) — never falling back to `NULL` equality or a default tenant.
5. **`set_config` persistence across `SAVEPOINT` rollback and pool reset:** Verify `SELECT set_config('app.tenant_id', '<tenant_a>', true)` reverts when an inner `SAVEPOINT` rolls back and clears completely at transaction end under PgBouncer transaction pooling (zero cross-tenant pool bleed).
6. **Catalog invariants (`SECURITY DEFINER`, `PUBLIC`, and `relrowsecurity`):** Run catalog integration checks asserting every `SECURITY DEFINER` function explicitly sets `SET search_path = ''` (or strictly trusted schemas), sensitive schemas/tables/functions run `REVOKE ALL ... FROM PUBLIC`, and every tenant table has `pg_class.relrowsecurity = true` (plus `relforcerowsecurity = true` where owners serve traffic).
7. **`TRUNCATE`, `REFERENCES` FK, and view bypasses:** Confirm `app_user` has zero `TRUNCATE` privilege on tenant tables (RLS never applies to `TRUNCATE`), cannot probe another tenant's primary keys via unguarded `REFERENCES` / FK constraint error messages, and queries only views declared with `WITH (security_invoker = true)` (PG 15+) so owner privileges do not bypass RLS.
8. **`GENERIC_PLAN` and same-user role-membership revocation (`CVE-2024-10976` / `CVE-2026-14666` class):** Execute prepared queries under `SET LOCAL plan_cache_mode = force_generic_plan` while alternating tenants/roles in the same session, **and** revoke a role membership for the same connected user without reconnecting to verify cached generic plans never leak cross-tenant rows or stale privileges.
9. **Leakproof-function side-channel probe:** Verify queries with attacker-controlled expressions (e.g., division by zero `1 / (CASE WHEN secret = 'x' THEN 0 ELSE 1 END)` or unsafe casts) evaluate RLS filters **before** non-`LEAKPROOF` functions so error messages or timing cannot exfiltrate hidden rows.
