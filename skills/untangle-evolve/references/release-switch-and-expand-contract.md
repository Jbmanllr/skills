# Release-Status Switch and Expand-Contract Transitions

Replace greenfield rewrite assumptions with release-aware transitions: **design the target ideal first, then derive a `release_status`-compliant transition path from today's live state.**

## 1. The Release-Status Switch (Mandatory Phase 0 Check)

Read the repository's owner-set `release_status` from `AGENTS.md` (or release policy) and record `release_status` plus `release_status_source` in `untangle-ledger.json`. If unstated, treat the repository as **`released`** by default and escalate to the owner only when the distinction changes the plan.

| Status | Permitted Transition Strategy | Compatibility Rules |
| :--- | :--- | :--- |
| **`pre-release`** | `expand_contract_stage: "in_place_prerelease"` | Replace interfaces, modules, and schemas in place and update every caller directly. Add **zero** legacy aliases, shims, dual reads/writes, old-format fallbacks, or rollout-only flags. |
| **`released`** | `in_place_prerelease` **ONLY** on strictly internal private modules; **`expand` -> `backfill` -> `switch` -> `contract`** on any DDL, public schema/API, queue contract, or exported SDK entrypoint. | Preserve public contracts across rolling deploys and external callers. Never break wire, storage, or ABI compatibility in one deploy. |

`scripts/untangle-transition-gate.mjs` mechanically rejects (`exit 13`) `expand_contract_stage: "in_place_prerelease"` under `release_status: "released"` whenever the git diff touches DDL (`*.sql`, `migrations/`), public contracts (`openapi*`, `*.proto`, `*.graphql`, `contracts/`), or exported SDK entrypoints (`sdk/`, `public-api.*`, `exports.*`).

## 2. Four-Stage Expand-Backfill-Switch-Contract (`released` Contracts)

Split breaking schema, queue, or API transitions into separate, independently deployable PR batches — never combine Expand and Contract in the same release:

1. **`expand` (Additive Only):**
   - Add new columns (nullable or safe default), tables, indexes (non-blocking), API fields, or v2 endpoints without removing or renaming existing ones.
   - Start dual-writing to both old and new representations inside one transactional boundary (or idempotent outbox).
   - For PostgreSQL DDL lock safety and RLS policies, load `stack-postgres-data`'s `references/migrations-rls.md` if installed *(fallback: verify zero long `ACCESS EXCLUSIVE` locks and additive-only SQL)*.
2. **`backfill` (Idempotent Reconcile & Shadow Parity):**
   - Backfill historical records in bounded, idempotent, resumable batches with rate throttling and row-count/checksum reconciliation.
   - For undocumented legacy business rules, run read-only **Tap-Compare** (shadow-evaluate new logic beside the live path, log mismatches without altering live responses, and reach `0` unexplained diffs before switching).
3. **`switch` (Controlled Cutover):**
   - Shift readers and callers from the old representation to the new one (behind a reversible flag or progressive rollout; consult `software-design`'s `references/safe-feature-migrations.md` if installed).
   - Verify rollback safety: the previous binary release must still run cleanly against the current schema during rolling deploys.
4. **`contract` (Separate Post-Verification Deploy):**
   - Execute only after old readers are gone, deprecation headers/sunset windows have elapsed, and live telemetry confirms zero active callers on the retired surface.
   - Remove dual-writes, drop deprecated columns/fields/endpoints, and verify via `scripts/untangle-transition-gate.mjs --check-legacy-pattern`.

## 3. Hyrum's Law 5-Plane Compatibility Audit

On `released` surfaces, syntactic compilation is insufficient. Check all five planes before declaring a refactor compatible (load `spec-tdd`'s `references/contracts-concurrency-abi.md` if installed for contract and ABI gates):

1. **Syntactic / ABI plane:** Function signatures, struct layouts, exported types, enum discriminants, and package entrypoints (delegate language ABI checkers to the matching stack pack — `stack-typescript`, `stack-python`, `stack-go`, `stack-rust`, or `stack-c-cpp`, loading its `references/v0-toolchain.md`).
2. **Wire / Serialization plane:** JSON field names, null vs omitted semantics, numeric precision/rounding, Protobuf field numbers, and webhook payload shapes.
3. **Behavioral / Error plane:** HTTP status codes, error-code strings, validation order, idempotency conflict status, and default fallback behavior.
4. **Timing / Ordering plane:** Pagination sort order, tie-breaking determinism, timeout budgets, and async event ordering.
5. **Operational / Telemetry plane:** Metric names, log keys, alert labels, config env vars, and CLI exit codes consumed by automation.

## 4. Compulsory Deprecation & Structural/Behavioral Separation

- **Compulsory deprecation (never advisory-only):** Passive deprecation comments rarely trigger external upgrades. Pair public deprecations with RFC 9745 `Deprecation` and RFC 8594 `Sunset` headers (or structured runtime warnings with caller attribution), owner-approved sunset dates (`route_queue[]`), and scheduled staging/prod brownouts before `contract`.
- **Separate structural refactors from behavioral bug fixes:** Never sneak a behavior change into a structural refactor commit. Either commit the structural move first with unchanged behavior (proved by locked characterization tests) and fix the bug in a follow-up commit, or fix the bug first behind its own regression test before refactoring.
- **Contract-driven clustering for multi-package migrations:** When migrating a shared contract across many packages or repositories, lock the target contract first, generate mechanical caller migrations per cluster using AST codemods (consult the matching stack pack's toolchain reference, e.g., `stack-typescript`'s `references/v0-toolchain.md`, if installed), and land small verifiable PR batches per consumer cluster.

**Done when:** `release_status` is recorded with its repo source, every `released` contract change follows `expand -> backfill -> switch -> contract`, all five Hyrum planes are checked, and zero behavioral changes are mixed into structural refactor commits.
