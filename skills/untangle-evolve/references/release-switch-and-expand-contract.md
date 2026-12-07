# Release-Status Switch and Expand-Contract Transitions

Replace greenfield rewrite assumptions with release-aware transitions: **design the target ideal first, then derive a `release_status`-compliant transition path from today's live state.**

## 1. The Release-Status Switch (Mandatory Phase 0 Check)

Read the repository's owner-set `release_status` from `AGENTS.md` (or release policy) and record `release_status` plus `release_status_source` in `untangle-ledger.json`. If unstated, treat the repository as **`released`** by default and escalate to the owner only when the distinction changes the plan. Under **either** status, inventory explicit product promises and non-disposable persisted data before designing the transition.

| Status | Permitted Transition Strategy | Compatibility Rules |
| :--- | :--- | :--- |
| **`pre-release`** | `expand_contract_stage: "in_place_prerelease"` *(or Expand-Contract only when `explicit_contract_promise: true`)* | Replace internal interfaces, modules, and **confirmed disposable** schemas in place and update every caller directly; add **zero** legacy aliases, shims, dual reads/writes, old-format fallbacks, or rollout-only flags. Preserve any explicitly promised wire/fixture contract or non-disposable data (or route conflicting breaks to `H1`); reset/reseed only confirmed disposable data. |
| **`released`** | `in_place_prerelease` **ONLY** on strictly internal private modules; additive-only non-retiring changes finish after additive + tolerant-reader checks (document why later stages are N/A); breaking/retiring changes use **`expand` -> `backfill` -> `switch` -> `contract`**. | Preserve public contracts across rolling deploys and external callers. Never break wire, storage, or binary ABI compatibility in one deploy. |

`scripts/untangle-transition-gate.mjs` mechanically enforces (`exit 13`):
- Rejects `in_place_prerelease` under `released` whenever the git diff touches migration/schema files (`migrations/`, `drizzle/`, `prisma/migrations/`, `schema.sql`), non-migration `.sql` files containing actual DDL statements (`CREATE`/`ALTER`/`DROP`/`RENAME`/`TRUNCATE` — never plain private `SELECT` queries), public contracts (`openapi*`, `*.proto`, `*.graphql`, `contracts/`), or exported SDK entrypoints (`sdk/`, `public-api.*`, `exports.*`). Path heuristics prompt classification; also classify HTTP, queue, or storage contracts inside ordinary application files by exposure and consumer impact.
- Rejects non-in-place stages under `pre-release` unless `explicit_contract_promise` is declared.
- Rejects `contract` under `released` (or explicitly promised contracts) unless `contract_proof` provides a prior stage reference (`expand_batch_id` or `transition_id`), `switch_verified: true`, `drain_completed: true`, and `deployment_proof_ref`.

## 2. Four-Stage Expand-Backfill-Switch-Contract (`released` Contracts)

Split breaking or retiring schema, queue, or API transitions into separate, independently deployable PR batches — never combine `expand` and `contract` in the same release. Coordinate cleanly with `software-design`'s `references/safe-feature-migrations.md` if installed (`untangle-evolve` owns multi-deploy staging, writer drain, and cutover; `software-design` owns single-PR additive design and affected consumers — no circular handoffs):

1. **`expand` (Additive Only & Mixed-Writer Protection):**
   - Inventory **all** writers, async workers, cron/replay jobs, and DB triggers, and name the **authoritative representation** per phase.
   - Add new columns (nullable or safe default), tables, non-blocking indexes, API fields, or v2 endpoints without removing or renaming existing ones.
   - Protect against **concurrent legacy writers**: a new binary dual-writing does not stop an `N-1` worker or delayed job from updating only the old representation after backfill copies a row. Keep reads on the authoritative copy and capture or synchronize legacy writes (via DB trigger, CDC, versioned upsert, or write-draining barrier) until old-only writers drain.
   - For PostgreSQL DDL lock safety and RLS policies, load `stack-postgres-data`'s `references/migrations-rls.md` in its own dedicated slice if installed *(fallback: verify zero long `ACCESS EXCLUSIVE` locks and additive-only SQL)*.
2. **`backfill` (Idempotent Reconcile & Shadow Parity):**
   - Backfill historical records in bounded, idempotent, resumable batches with rate throttling and checkpointing.
   - Reconcile **after draining old-only writers** at a declared consistency barrier, checking **both missing rows and unequal values** (never row counts alone).
   - For undocumented legacy business rules, run read-only **Tap-Compare** (shadow-evaluate new logic beside the live path without altering live responses). Record the observation window, caller classes, known-traffic verification, and **eligible / compared / incomplete / errored counts** — an empty or unrepresentative sample with `0` diffs proves nothing.
3. **`switch` (Controlled Cutover & Rollback Boundary):**
   - Shift readers and callers to the new representation behind a reversible flag or progressive rollout only after post-drain reconciliation passes.
   - Rehearse mixed-version traffic in **both directions** (`N-1` reader on `N` writes and `N` alongside `N-1` writers), resumed backfill, and rollback. Explicitly identify the **first new-only write** that ends safe rollback to `N-1`.
4. **`contract` (Separate Post-Verification Deploy):**
   - Execute only after old-only writers and readers have drained, live telemetry observes reader cutover to the new representation, post-drain reconciliation holds, and any owner-approved deprecation window has elapsed.
   - Record `contract_proof` (`expand_batch_id`, `switch_verified: true`, `drain_completed: true`, `deployment_proof_ref`), remove dual-writes, drop deprecated columns/fields/endpoints, and verify via `scripts/untangle-transition-gate.mjs --check-legacy-pattern`.

## 3. Consumer-Scoped Observable Compatibility Audit (Hyrum's Law)

On `released` surfaces (and explicitly promised `pre-release` contracts), syntactic compilation is insufficient. Qualify every compatibility check by **concrete consumer and encoding** (for example, strict ProtoJSON parsers that reject unknown fields vs tolerant JSON readers, or precompiled `N-1` binary clients) and execute an actual `N-1` reader/consumer against the new producer before release (load `spec-tdd`'s `references/contracts-concurrency-abi.md` if installed). Check every applicable observable dimension by name rather than relying on numbered plan labels:

- **Syntactic, Binary ABI & FFI:** exported signatures, struct layouts, enum discriminants, callback lifetimes/quiescence, and package entrypoints (delegate to the single active stack pack's `references/v0-toolchain.md`, or in its own native slice `stack-rust`'s `references/unsafe-ffi-formal.md` or `stack-c-cpp`'s `references/unsafe-ffi-formal.md`).
- **Wire & Serialization:** field names, null vs omitted semantics, numeric precision/rounding, Protobuf field numbers, strict vs tolerant encoding rules (e.g., ProtoJSON), and webhook/queue payload shapes.
- **Behavioral & Error Semantics:** HTTP/RPC status codes, typed error discriminants, validation order, idempotency conflict status, and default fallback behavior.
- **Ordering, Timing & Persistence:** pagination cursor stability, sort tie-breakers, timeout budgets, async event ordering, and stored-format compatibility across `N`/`N-1` rollback.
- **Operational & Telemetry (where promised):** metric names, log keys, alert labels, config env vars, and CLI exit codes consumed by automation or alerting.

## 4. Deprecation Policy & Structural/Behavioral Separation

- **Owner-governed deprecation (proportionate to surface):** Follow the repository's versioning and deprecation policy. On applicable HTTP resources, emit RFC 9745 `Deprecation` headers; emit RFC 8594 `Sunset` **only** when an owner-approved withdrawal date exists (RFC 8594 is informational and optional under RFC 9745 §4 — never fabricate a `Sunset` date for an indefinitely supported deprecated endpoint). For offline SDKs, libraries, CLIs, and queues, use structured runtime/compiler warnings and release notices with caller attribution where observable. Reserve staging or production brownouts strictly for explicitly owner-authorized rollouts (`route_queue[]`) with concrete abort criteria.
- **Separate structural refactors from behavioral bug fixes:** Never mix a behavior change into a structural refactor commit. Commit the structural move first with unchanged behavior (proved by locked characterization tests) and fix the bug in a follow-up commit, or fix the bug first behind its own regression test before refactoring.
- **Contract-driven clustering for multi-package migrations:** Lock the target contract first, generate mechanical caller migrations per cluster using AST codemods (consult the single active stack pack's `references/v0-toolchain.md` if installed), and land small verifiable PR batches per consumer cluster.

**Done when:** `release_status`, its repo source, and any explicit promises are recorded; every breaking `released` transition follows `expand -> backfill -> switch -> contract` with mixed-writer protection, post-drain value reconciliation, observed reader cutover, and `contract_proof`; every applicable consumer-scoped compatibility dimension is verified against an `N-1` consumer; and zero behavioral changes are mixed into structural refactor commits.
