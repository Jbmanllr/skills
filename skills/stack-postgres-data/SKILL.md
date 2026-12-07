---
name: stack-postgres-data
description: "PostgreSQL 16–19+ and SQL specialist for Expand-Contract DDL migrations, squawk, eugene, pgroll, MVCC, multi-tenant RLS, query-plan buffers, and Outbox idempotency. Use when working on Postgres schemas or queries."
license: MIT
compatibility: "Targets PostgreSQL 16-19+ and SQL migration/query workflows; V0/V1 tools (squawk, eugene, pgroll, sqlc, SQLFluff, pgTAP, RegreSQL, HypoPG) are optional and invoked when configured."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  version: "0.1.0"
---

# PostgreSQL and SQL Data Engineering Pack

Slow-changing PostgreSQL 16–19+ schema, lock-safety, MVCC/SSI, multi-tenant RLS, deterministic `V0`/`V1` query-plan, and Outbox idempotency invariants.

## 1. Detect Context and Precedence

Resolve database guidance strictly through this 4-level ladder before writing migrations, queries, tests, or review findings:

1. **Level 1 — Base-Ref Repo Policy (Highest Precedence):** Read `AGENTS.md` (or repo policy docs) for `release_status` (`pre-release` vs `released`; default `released` when unstated), configured migration tools, and CI rules from the base branch.
2. **Level 2 — Project-Local and Package-Embedded 1st-Party Skills:** Inspect local `.agents/skills/` and installed ORM package docs (`node_modules/prisma/`, `drizzle-team`, Python wheel `.agents/skills/` via `library-skills`, Rails `strong_migrations`, or `dotnet/skills` for EF Core) in read-only mode. Defer ORM client API syntax to Level 2 skills; this pack consumes the **emitted raw `.sql` DDL and queries** directly.
3. **Level 3 — Single Slot of This Pack:** Combine Level 2 ORM guidance with **exactly one** reference slot below for lock-safe DDL, MVCC/Outbox design, anti-FP review calibration, real-Postgres testing, or RLS verification.
4. **Level 4 — Manifest Fallback:** Confirm target PostgreSQL major version, migration directory, `sqlc.yaml`, pooler config (e.g., PgBouncer), and Docker/CI services from repository manifests before choosing flags or lock rules.

## 2. Single-Slot Routing Table

Load **only one** reference slot per task or fresh-context worker to avoid context dilution:

| Current Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- |
| Running deterministic DDL lock linters, rolled-back lock traces, SQL typecheck/lint, or plan tools (`evidence-review` Pass 0 / `harness-gating` / `software-design` / `untangle-evolve`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| Designing constraints, MVCC/SSI isolation, keyset pagination, PgBouncer safety, or Outbox idempotency (`system-architect` / `software-design` / `untangle-evolve`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| Reviewing SQL/migration/query diffs with anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| Writing real-Postgres tests, 6-input pinned `EXPLAIN` checks, N+1 query-count gates, or restore drills (`spec-tdd` / `harness-gating` / `ops-readiness`) | [references/testing-and-perf.md](references/testing-and-perf.md) |
| Auditing or designing `released` zero-downtime DDL locks, `INVALID` indexes, `SubtransSLRU`, or the canonical non-superuser RLS and catalog matrix (`evidence-review` / `spec-tdd` / `untangle-evolve` / `system-architect` / `ops-readiness`) | [references/migrations-rls.md](references/migrations-rls.md) |

## 3. Minimal Quick-Check Gate and Handoffs

- **Release-status switch:**
  - **`pre-release`:** Enforce SQL syntax, type safety (`sqlc`), constraints, RLS isolation, and real-Postgres tests; **skip** `squawk` destructive-drop blocks and multi-deploy Expand-Contract ceremonies on confirmed disposable schemas.
  - **`released`:** Enforce full lock-safe DDL (`squawk --pg-version=<major>` + `eugene` rolled-back lock trace), `SET lock_timeout`, `CONCURRENTLY` + `indisvalid` checks, and Expand-Contract rollout via [references/migrations-rls.md](references/migrations-rls.md).
- **SQLite-for-Postgres hard ban:** Never validate PostgreSQL SQL, MVCC/SSI, locks, JSONB, CTEs, or RLS against in-memory SQLite; verify against a real Postgres instance matching the production major version.
- **Execution isolation:** If your host supports parallel subagents, run SQL review, DDL/RLS audit, and query-plan checks in **fresh context windows** loading one reference slot each; otherwise execute each slice sequentially with a clean context reset between slots.
- **Cross-skill handoffs:**
  - For multi-deploy Expand-Contract release sequencing across `N-1`/`N` app versions, load `untangle-evolve`'s `references/release-switch-and-expand-contract.md` if installed; otherwise stage additive DDL, backfill, cutover, and contract drops across separate releases directly.
  - For disposable test DB isolation and counted-work registers, load `harness-gating`'s `references/db-isolation-teardown.md` and its `references/counted-work-and-load.md` if installed; otherwise isolate disposable Postgres databases per worker and enforce fixed query-count ceilings directly.
  - For engine-agnostic CRUD/authorization matrices and negative TLS verification oracles, load `spec-tdd`'s `references/security-rls-authz.md` if installed; otherwise verify cross-tenant CRUD isolation, role boundaries, and fail-closed TLS directly.
  - For language-specific DB client callers (`pg`, SQLAlchemy, `pgx`, `sqlx`), load the matching `stack-*` pack (`stack-typescript`, `stack-python`, `stack-go`, or `stack-rust`) if installed; otherwise inspect client pool limits, TLS verification, and driver timeouts directly in repository code.

**Done when:** configured SQL and migration `V0` gates pass against the pinned PG major version, `released` DDL satisfies lock/Expand-Contract rules, RLS suites execute under a non-superuser `NOBYPASSRLS` role, and query/plan tests run against real PostgreSQL with pinned inputs.
