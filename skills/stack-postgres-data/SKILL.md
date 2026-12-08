---
name: stack-postgres-data
description: "PostgreSQL 16–19+ and SQL specialist for Expand-Contract DDL migrations, squawk, eugene, pgroll, MVCC, multi-tenant RLS, query-plan buffers, and Outbox idempotency. Use when working on Postgres schemas or queries."
license: MIT
compatibility: "Targets PostgreSQL 16-19 and SQL migration/query workflows; optional V0/V1 tools (squawk, eugene, pgroll, sqlc, SQLFluff, pgTAP, RegreSQL, HypoPG) are invoked only when configured."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  suite: "stack-packs"
  version: "0.1.0"
---

# PostgreSQL and SQL Data Engineering Pack

Slow-changing PostgreSQL 16–19 schema, lock-safety, MVCC/SSI, multi-tenant RLS, deterministic `V0` and environment-/runtime-sensitive `V1` query-plan, and Outbox idempotency invariants.

## 1. Detect Context and Precedence

Resolve database guidance in strict top-down order before writing migrations, queries, tests, or review findings:

1. **Level 1 — Base-Ref Repo Policy (Highest Precedence):** Read `AGENTS.md`, referenced policy docs, and CI workflows strictly from the trusted target repository's base branch tip on PRs (confirm `origin` points to the target repo rather than a contributor fork, recording target owner/repo, branch, policy commit OID/path, and candidate SHA; use `merge-base` strictly for diff scope; cite the local base ref on trusted remote-free branches; mark policy unverified on untrusted PRs lacking verified target-base provenance). Extract `release_status` (`pre-release` vs `released`; default `released`), configured tools, and deployed PG `major.minor`; carry this owner declaration into every loaded slot.
2. **Level 2 — Local & Package-Embedded 1st-Party Skills:** Inspect trusted-base `.agents/skills/` and installed ORM docs (`prisma`, `drizzle-kit`, Python wheels, Rails `strong_migrations`, EF Core) read-only, verifying installed dependency versions. Defer ORM client API syntax to Level 2; this pack consumes **emitted raw `.sql` / executable migration operations**.
3. **Level 3 — Single Slot of This Pack:** Pair Level 2 ORM guidance with **exactly one** slot below for the active question.
4. **Level 4 — Manifest Fallback:** Confirm deployed PG `major.minor`, migration root, `sqlc.yaml`, pooler topology (direct vs PgBouncer server-side pools), and CI services from trusted manifests before picking flags or lock checks.

## 2. Single-Slot Routing Table

Load **only one** slot per question or fresh-context worker. For a second DB question, open a separate fresh slice and return a concise receipt (operation, PG `major.minor`, evidence, gaps, next slot) to the coordinator:

| Slot | Current Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- | :--- |
| **Slot 1** | Configured DDL lock linters, transactional lock traces, SQL lint/typecheck, or plan tools (`evidence-review` Pass 0 / `system-architect` / `software-design` / `untangle-evolve`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| **Slot 2** | Constraints, MVCC/SSI invariants, keyset pagination, PgBouncer hygiene, or Outbox idempotency (`system-architect` / `software-design`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| **Slot 3** | SQL/migration/query diff review with anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| **Slot 4** | Real-Postgres tests, pinned `V1` `EXPLAIN`, counted-work N+1 gates, or DR restore receipts (`spec-tdd` / `harness-gating` / `ops-readiness`) | [references/testing-and-perf.md](references/testing-and-perf.md) |
| **Slot 5** | `released` zero-downtime DDL locks, scoped `INVALID` index recovery, `SubtransSLRU`, or canonical non-superuser RLS/catalog checks (`evidence-review` / `spec-tdd` / `harness-gating` / `untangle-evolve` / `system-architect` / `software-design` / `ops-readiness`) | [references/migrations-rls.md](references/migrations-rls.md) |

## 3. Minimal Quick-Check Gate and Handoffs

- **Untrusted PR safety:** Pin policy and tool configs to the verified target base tip. Limit local host execution strictly to pure static SQL linters (`squawk`, `eugene lint`, `SQLFluff` raw templater); run Tier 2 tools (`eugene trace`, `prisma`/`prisma.config.ts`, `drizzle-kit`/`drizzle.config.ts`, SQL dbt/Jinja templaters, Alembic, Django, DB containers) only via isolated CI receipts or a disposable no-secret sandbox with no repo write access, else inspect static `.sql`/JSON files only and mark CLI/runtime checks `UNVERIFIED_RUNTIME`.
- **Release-status switch (separate data disposability from deployment overlap):**
  - **`pre-release`:** Keep SQL syntax, type safety, constraints, applicable RLS, and real-Postgres tests active. Skip destructive-drop blocks only on owner-confirmed disposable data (preserve retained data, promised contracts, and valid migration chains); skip multi-deploy Expand-Contract only when no live `N-1` fleet or promised surface requires it.
  - **`released`:** Enforce lock-safe DDL (`lock_timeout`, non-blocking recipes, `squawk`/`eugene` or disposable-DB checks) and Expand-Contract via [references/migrations-rls.md](references/migrations-rls.md) on live tables/`N-1` consumers (not for additive non-breaking indexes or query-only fixes).
- **SQLite-for-Postgres hard ban:** Never validate Postgres SQL, MVCC/SSI, locks, JSONB, CTEs, or RLS on SQLite; test on real PostgreSQL matching deployed `major.minor`.
- **Execution isolation:** Run orthogonal slices in **fresh context windows** (one slot each), or sequentially carrying a compact written receipt between passes.
- **Cross-skill handoffs (open a separate fresh slice and return a concise receipt to the coordinator; never bounce between sibling packs in one worker):**
  - Expand-Contract (`Expand -> Backfill/Reconcile -> Switch -> Relax Legacy Constraints -> Stop Legacy Writes (2 steps) -> Contract`): `untangle-evolve`'s `references/release-switch-and-expand-contract.md` if installed; else stage directly.
  - Test DB teardown or counted-work registers (one slot/slice): `harness-gating`'s `references/db-isolation-teardown.md` or its `references/counted-work-and-load.md` if installed; else enforce directly.
  - Engine-agnostic CRUD/authz and negative TLS oracles: `spec-tdd`'s `references/security-rls-authz.md` if installed; else verify directly.
  - End-to-end DR restore RTO/RPO sign-off: `ops-readiness`'s `references/iac-rollback-and-restore.md` if installed; else fail closed directly.
  - **Canonical DB-client contract (`stack-typescript`, `stack-python`, `stack-go`, `stack-rust`, `stack-c-cpp`):** This pack owns SQL, locks, plans, roles, RLS, and migrations, and delegates driver-side pool caps, PgBouncer tx-pooling compatibility, TLS (`verify-full`), acquire/query/statement timeouts, and teardown (`pg`/`postgres.js`, SQLAlchemy/`psycopg`/`asyncpg`/Django, `pgx`/`database/sql`, `sqlx`/`diesel`, `libpq`) bound to the same deployment; standalone fallback: inspect driver configs directly.

**Done when (scoped to active slice and touched surfaces):** applicable checks pass on pinned PG `major.minor` with zero errors (waivers require explicit owner/repo-policy approval; never waive security findings), `released` live-table DDL satisfies lock/backfill/Expand-Contract rules, touched shared-table RLS passes under the non-superuser `NOBYPASSRLS` non-owner serving role (silo deployments verify their actual boundary), and any unexecuted mandatory runtime check is tagged `UNVERIFIED_RUNTIME` (blocking runtime sign-off rather than passing).
