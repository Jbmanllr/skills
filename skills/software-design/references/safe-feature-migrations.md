# Safe Feature Migrations (`pre-release` vs `released`)

Load this reference whenever a feature or bug fix modifies interfaces, wire payloads, serialized storage formats, configuration keys, or database schemas (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Read Owner-Set `release_status` First
Read `release_status` (`pre-release` vs `released`) from the repository's `AGENTS.md` or root policy before changing any contract or persisted shape:
- Only the repository owner changes `release_status`.
- If unstated, treat the repository as **`released`** and ask once when the status changes whether a breaking in-place edit is allowed.
- Under either status, preserve any compatibility contract the product explicitly promises.

### Invariant 2 — `pre-release` In-Place Zero-Shim Changes
When `release_status` is `pre-release` (no external installed base):
- Replace internal interfaces, types, config fields, event shapes, and disposable schemas **directly in place** and update every caller, fixture, and test in the same change.
- Add **zero compatibility residue**: no legacy field aliases, dual-read/dual-write shims, old-format fallbacks, deprecation notices, or rollout-only feature flags for earlier unreleased states.
- Keep migration chains valid (resetting or reseeding confirmed disposable environments when repo policy allows rather than piling up speculative throwaway migration shims).

### Invariant 3 — `released` Additive and Tolerant-Reader Feature Evolution
When `release_status` is `released`, keep single-PR feature changes strictly backward-compatible across rolling deployments (`N` and `N-1` running concurrently):
- **Additive wire changes:** Introduce new request/event fields as optional with safe defaults; ensure responses preserve existing field names, scalar types, nullability, ordering, cursor formats, and typed error discriminants.
- **Tolerant readers:** Readers and consumers must ignore unknown additive fields cleanly and tolerate records or events emitted by both `N-1` and `N` code versions.
- **Forward-only persisted state:** Never silently rename, drop, or narrow the type/enum domain of an existing persisted column, serialized blob key, or webhook field inside one deployment; verify rollback safety so `N-1` code can still read rows written by `N`.

### Invariant 4 — Lock-Safe Feature DDL and Real-Engine Verification
For feature-level schema changes in `released` repositories:
- Avoid operations that hold table-rewriting or long exclusive locks on hot tables (e.g., adding volatile defaults, unindexed foreign-key validations, blocking column type rewrites, or non-concurrent index builds where the engine supports online equivalents).
- Prefer safe additive steps: add nullable columns first, build indexes non-blockingly, add constraints as not-valid and validate separately, and bound every migration session with explicit `lock_timeout` and `statement_timeout`.
- Test migrations and query plans against the **real target database engine** (never an in-memory SQLite substitute for Postgres/MySQL semantics). When `stack-postgres-data` is installed, load its `references/migrations-rls.md` for exact Postgres lock-mode and RLS migration rules.

### Invariant 5 — Escalate Multi-Deploy Legacy Migrations
Stop treating a change as a single-PR feature edit whenever a `released` evolution requires:
- Coordinated multi-release **Expand -> Backfill & Verify -> Switch -> Contract** staging across multiple deployments,
- Deprecating and removing an existing public column, wire field, or legacy module seam with live external consumers, or
- Untangling deep cross-module coupling before the new contract can land safely.

When any of these apply, escalate cleanly to `untangle-evolve`'s `references/release-switch-and-expand-contract.md` (and `untangle-evolve`'s `references/trunk-based-pr-batches.md` for small, reviewable PR batches) if installed. *Fallback:* split explicitly into separate Expand, Backfill/Parity-Verify, and Contract deployments, confirming `N-1` rollback safety before each phase cutover.

**Done when:** `release_status` is verified from repo policy, `pre-release` edits leave zero compatibility shims, `released` feature edits remain additive and lock-safe under `N` / `N-1` concurrency, and multi-deploy breaking transitions are escalated cleanly.
