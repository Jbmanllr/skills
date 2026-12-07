---
name: stack-postgres-data
description: "PostgreSQL 16–19+ and SQL specialist for Expand-Contract DDL migrations, squawk, eugene, pgroll, MVCC, multi-tenant RLS, query-plan buffers, and Outbox idempotency. Use when working on Postgres schemas or queries."
license: MIT
compatibility: "Targets PostgreSQL 16-19 and SQL migration/query workflows; optional V0/V1 tools (squawk, eugene, pgroll, sqlc, SQLFluff, pgTAP, RegreSQL, HypoPG) are invoked only when configured."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  version: "0.1.0"
---

# PostgreSQL and SQL Data Engineering Pack

Slow-changing PostgreSQL 16–19 schema, lock-safety, MVCC/SSI, multi-tenant RLS, deterministic `V0`/`V1` query-plan, and Outbox idempotency invariants.

## 1. Detect Context and Precedence

Resolve database guidance strictly through this 4-level ladder before writing migrations, queries, tests, or review findings:

1. **Level 1 — Base-Ref Repo Policy (Highest Precedence):** Read `AGENTS.md`, repo policy docs, and CI workflows from the trusted base branch (`origin/<base>` / verified merge-base on untrusted PRs) for `release_status` (`pre-release` vs `released`; default `released` when unstated), configured migration tools, and target PostgreSQL `major.minor` version.
2. **Level 2 — Project-Local and Package-Embedded 1st-Party Skills:** Inspect local `.agents/skills/` and installed ORM package docs (`prisma`, `drizzle-kit`, Python wheels via `library-skills`, Rails `strong_migrations`, EF Core) in read-only mode, verifying provenance from the trusted base on untrusted PRs and confirming what the installed dependency version actually contains. Defer ORM client API syntax to Level 2 skills; this pack consumes the **emitted raw `.sql` / executable migration operations** directly.
3. **Level 3 — Single Slot of This Pack:** Combine Level 2 ORM guidance with **exactly one** reference slot below matching the current question.
4. **Level 4 — Manifest Fallback:** Confirm the actual deployed/target PostgreSQL `major.minor` version, migration root, `sqlc.yaml`, pooler topology (e.g., PgBouncer), and Docker/CI services from trusted repository manifests before choosing flags or lock checks.

## 2. Single-Slot Routing Table

Load **only one** reference slot per question or fresh-context worker. If a task raises a second database question (for example, both DDL lock review and query-plan benchmarking), return a compact receipt (operation, PG `major.minor`, evidence, open gaps, next slot) and handle the second question in a separate slice:

| Current Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- |
| Running configured DDL lock linters, transactional lock traces, SQL typecheck/lint, or plan tools (`evidence-review` Pass 0 / `harness-gating` / `software-design` / `untangle-evolve`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| Designing constraints, MVCC/SSI write-time invariants, keyset pagination, PgBouncer safety, or Outbox idempotency (`system-architect` / `software-design` / `untangle-evolve`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| Reviewing SQL/migration/query diffs with anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| Writing real-Postgres tests, pinned `EXPLAIN` checks, counted-work N+1 gates, or restore drills (`spec-tdd` / `harness-gating` / `ops-readiness`) | [references/testing-and-perf.md](references/testing-and-perf.md) |
| Auditing or designing `released` zero-downtime DDL locks, scoped `INVALID` index recovery, `SubtransSLRU`, or the canonical non-superuser RLS and catalog matrix (`evidence-review` / `spec-tdd` / `untangle-evolve` / `system-architect` / `ops-readiness`) | [references/migrations-rls.md](references/migrations-rls.md) |

## 3. Minimal Quick-Check Gate and Handoffs

- **Untrusted PR execution safety:** On untrusted PRs, read policy and config from the trusted base SHA; run candidate migrations, ORM commands, or DB containers only via isolated CI receipts or a disposable no-secret sandbox with no write access to the primary repo. When isolation is unavailable, inspect static SQL/catalogs only and report unexecuted runtime checks as `UNVERIFIED_RUNTIME`.
- **Release-status switch (scoped to affected surfaces):**
  - **`pre-release`:** Enforce SQL syntax, type safety, constraints, RLS isolation, and real-Postgres tests where applicable; skip destructive-drop blocks and multi-deploy Expand-Contract ceremonies **only on owner-confirmed disposable schemas/data** (preserve promised contracts, migration-chain validity, and any retained pilot/staging data).
  - **`released`:** Apply lock-safe DDL (`lock_timeout`, non-blocking index/constraint patterns, configured `squawk`/`eugene` or direct disposable-DB observations) and Expand-Contract staging strictly where changes touch existing live tables or `N-1` consumers via [references/migrations-rls.md](references/migrations-rls.md) (do not require multi-release choreography for additive non-breaking indexes or query-only fixes).
- **SQLite-for-Postgres hard ban:** Never validate PostgreSQL SQL, MVCC/SSI, locks, JSONB, CTEs, or RLS against in-memory SQLite; verify against a real Postgres instance matching the deployed `major.minor` version.
- **Execution isolation:** If your host supports parallel subagents, run SQL review, DDL/RLS audit, and query-plan checks in **fresh context windows** loading one reference slot each; otherwise execute each slice sequentially by carrying a compact written receipt (scope, PG version, verified evidence, gaps, next slot) between passes.
- **Cross-skill handoffs (one slot per slice):**
  - For multi-deploy Expand-Contract release sequencing across `N-1`/`N` app versions, load `untangle-evolve`'s `references/release-switch-and-expand-contract.md` if installed; otherwise stage additive DDL, ongoing writer convergence, resumable backfill, post-drain reconciliation, reader cutover, and contract across separate releases directly.
  - For disposable test DB teardown or counted-work registers, choose one `harness-gating` slot per slice — load `harness-gating`'s `references/db-isolation-teardown.md` for DB lifecycle or its `references/counted-work-and-load.md` for counted-work ceilings (in separate slices if both apply); otherwise isolate disposable Postgres databases per worker or enforce counted-work ceilings across two cardinalities directly.
  - For engine-agnostic CRUD/authorization matrices and negative TLS verification oracles, load `spec-tdd`'s `references/security-rls-authz.md` if installed; otherwise verify end-to-end tenant identity binding, positive/negative/revoked CRUD controls, role boundaries, and fail-closed TLS directly.
  - For language-specific DB client callers (`pg`, SQLAlchemy, `pgx`, `sqlx`), **do not** loop back into another stack pack inside this slice — return the database evidence receipt to the coordinator so the matching `stack-*` pack (`stack-typescript`, `stack-python`, `stack-go`, or `stack-rust`) inspects client pool limits, TLS verification, and driver timeouts in its own slice; if running standalone without a coordinator, inspect those client settings directly in repository code.

**Done when (scoped to the active slice and touched surfaces):** applicable configured checks (or direct disposable-DB observations) pass against the pinned PG `major.minor`, `released` DDL touching live tables satisfies lock/backfill/Expand-Contract rules, touched RLS policies pass end-to-end under the actual non-superuser `NOBYPASSRLS` serving role, and any skipped or unexecuted runtime check is reported explicitly.
