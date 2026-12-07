# Safe Feature Migrations (`pre-release` vs `released`)

Load this reference whenever a feature or bug fix modifies interfaces, wire payloads, serialized storage formats, configuration keys, or database schemas (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Read Owner-Set `release_status` First
Read `release_status` (`pre-release` vs `released`) from the repository's `AGENTS.md` or root policy before changing any contract or persisted shape:
- Only the repository owner changes `release_status`.
- If unstated, treat the repository as **`released`** and ask once when the status changes whether a breaking in-place edit is allowed.
- Under either status, preserve any compatibility contract the product explicitly promises and any non-disposable persisted dataset.

### Invariant 2 — `pre-release` In-Place Zero-Shim Changes
When `release_status` is `pre-release` (no external installed base):
- Replace unpromised internal interfaces, types, config fields, event shapes, and **confirmed disposable** schemas **directly in place** and update every caller, fixture, and test in the same change.
- Add **zero compatibility residue**: no legacy field aliases, dual-read/dual-write shims, old-format fallbacks, deprecation notices, or rollout-only feature flags for earlier unreleased states.
- Keep migration chains valid (resetting or reseeding confirmed disposable environments with owner confirmation when repo policy allows, rather than piling up throwaway migration shims; preserve non-disposable data).

### Invariant 3 — `released` Consumer- and Encoding-Qualified Compatibility
When `release_status` is `released`, never assume adding an optional field is automatically safe across every deployed format or client:
- **Identify actual format, parser mode, and consumer horizon:** Enumerate every supported producer, consumer, serialization format, queue/storage replay horizon, and client lifetime (external SDKs, mobile apps, and queued jobs frequently outlive a single `N-1` rolling deploy!).
- **Account for strict decoders and fixed binary layouts:** Default **ProtoJSON** parsers and closed **JSON Schema (`additionalProperties: false`)** consumers reject unknown additive fields, and precompiled `N-1` native/SDK clients have fixed binary layouts. Updating today's reader cannot change binaries already shipped.
- **Test both directions with real encoders/decoders:** Replay actual serialized payloads **old reader against new producer** AND **new reader against old producer**, verifying field types, nullability, ordering, cursors, error discriminants, and telemetry where promised.
- **Gate emission when old consumers reject additions:** If an active supported reader rejects a new field, defer emitting it until readers upgrade, negotiate capabilities, or version the surface. Preserve intentionally strict request validation where security or integrity requires it.
- **Forward-only persisted state:** Never silently rename, drop, or narrow an existing persisted column, serialized blob key, or webhook field inside one deployment; verify rollback safety so `N-1` code still reads rows/events written by `N`.

### Invariant 4 — Engine-Specific Lock-Safe DDL and Real-Engine Verification
For feature-level schema changes in `released` repositories, never assume portable SQL syntax or identical lock behavior across engines:
- **Check the actual target database engine and version:** Look up the engine's real lock acquisition modes, metadata/lock-wait and statement timeout settings (different engines use different variable names and semantics), supported online DDL operations, and which constraint kinds support deferred validation (e.g., validating in a separate transaction after installation so exclusive locks are not held across validation).
- **Avoid long blocking locks on hot tables:** Prefer safe additive steps supported by the target engine (such as adding nullable columns where non-rewriting, online/non-blocking index creation, and separate-transaction constraint validation, bounded by engine-native lock/wait timeouts).
- **Verify on the real target engine with concurrency:** Test migrations, lock impact against a second concurrent session, final constraint/index validity, and query plans on the **real target database engine/version** (never an in-memory SQLite substitute for Postgres/MySQL semantics). When `stack-postgres-data` is installed, load its `references/migrations-rls.md` in a focused DB slice for PostgreSQL lock modes and RLS rules; otherwise consult the target engine's online-DDL documentation directly.

### Invariant 5 — Multi-Deploy Expand-Switch-Contract Ownership & Complete Fallback
Stop treating a change as a single-PR feature edit whenever a `released` evolution requires coordinated multi-release staging, retiring an existing public column/wire field/module seam with live consumers, or untangling deep cross-module coupling:
- **Clean non-circular ownership with `untangle-evolve`:** Escalate multi-deploy transitions to `untangle-evolve`'s `references/release-switch-and-expand-contract.md` (and `untangle-evolve`'s `references/trunk-based-pr-batches.md` for batching) if installed. Keep ownership unambiguous: **`untangle-evolve` owns the transition batch, phase sequence, drain gates, and retirement tracking; `software-design` executes the requested phase's code edits and consumer-compatibility verification and returns the verified patch and affected-consumer matrix to the migration owner** (never pinging ownership back and forth).
- **Complete standalone fallback (NEVER drop Switch or Drain!):** When `untangle-evolve` is absent, split explicitly into separate deployments following the full five-stage sequence:
  1. **Expand:** Add new schema/wire representation compatibly without breaking existing readers or writers.
  2. **Dual-Write & Backfill (protecting concurrent legacy writers):** Keep every active old and new writer converging to both shapes while backfilling historical records safely.
  3. **Reconcile after writer convergence/drain:** Verify data parity across a declared consistency boundary *after* legacy writers stop mutating the old shape (a point-in-time row count before drain goes stale on the next old write).
  4. **Switch readers (with tested rollback route):** Cut readers over to the new representation and observe real production reads while confirming the declared rollback target handles newly accepted writes.
  5. **Drain & Contract:** Drain all remaining old readers, writers, and queued jobs, honor any contractual deprecation/retirement window, record the **point of no return** (first write making downgrade unsafe), and only then remove legacy storage/code.

**Done when:** `release_status` and explicit promises are verified, `pre-release` edits leave zero unpromised shims, `released` changes pass bidirectional old/new consumer-encoding tests and real-engine lock checks, and multi-deploy transitions follow the full Expand -> Dual-Write/Backfill -> Reconcile -> Switch -> Drain -> Contract sequence under a single clear owner.
