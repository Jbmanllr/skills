# Safe Feature Migrations (`pre-release` vs `released`)

Load this reference **only** when a feature or bug fix modifies interfaces, wire payloads, serialized storage formats, configuration keys, or database schemas (`<= 5` core invariants; apply each data, encoding, engine-lock, and rollback check only when that boundary exists and log why omitted phases are inapplicable).

## Five Falsifiable Invariants

### Invariant 1 — Read Owner-Set `release_status` from Pinned `policy_source` First
Read `release_status` (`pre-release` vs `released`) from pinned `policy_source` (`origin/<base>` tip `AGENTS.md` on PRs, or explicit local base ref when no remote exists — NEVER `merge-base` for policy and NEVER untrusted PR `HEAD`):
- Only the repository owner changes `release_status`.
- If unstated, treat the repository as **`released`** and ask once when the status changes whether a breaking in-place edit is allowed.
- Under either status, preserve any compatibility contract the product explicitly promises and any non-disposable persisted dataset.

### Invariant 2 — `pre-release` In-Place Zero-Shim Changes
When `release_status` is `pre-release` (no external installed base):
- Replace unpromised internal interfaces, types, config fields, event shapes, and **confirmed disposable** schemas **directly in place** and update every caller, fixture, and test in the same change.
- Add **zero compatibility residue**: no legacy field aliases, dual-read/dual-write shims, old-format fallbacks, deprecation notices, or rollout-only feature flags for earlier unreleased states.
- Keep migration chains valid (resetting or reseeding confirmed disposable environments with owner confirmation when repo policy allows; preserve non-disposable data).

### Invariant 3 — `released` Consumer-, Variance- & Round-Trip-Qualified Compatibility
When `release_status` is `released`, never assume an "additive" change is automatically safe across every deployed format, type variance, or client:
- **Identify actual format, parser mode, and consumer horizon:** Enumerate every supported producer, consumer, serialization format, queue/storage replay horizon, and client lifetime (external SDKs, mobile apps, and queued jobs often outlive a single `N-1` rolling deploy).
- **Strict decoders, ABI-exposed layouts & contravariance/covariance traps:**
  - Default **ProtoJSON** parsers and closed **JSON Schema (`additionalProperties: false`)** consumers reject unknown additive fields.
  - **Qualify binary-layout risk to ABI-exposed layouts:** Precompiled `N-1` clients break on struct/field additions when the ABI exposes concrete layout (by contrast, opaque pointers or resilient non-frozen types such as Swift library evolution hide layout — verify actual calling convention, frozen/opaque representation, build mode, and compiled `N-1` binary).
  - **API contravariance/covariance & semantic breaking traps:** Inputs are contravariant (tightening requests breaks callers) while outputs are covariant (**widening a response enum** breaks exhaustive client switches; **retrofitting pagination** onto an unpaginated endpoint silently truncates legacy exports; changing default/presence semantics breaks AIP-180 contracts; source/type compatibility can diverge from binary ABI compatibility).
- **Test 3 directions with real encoders/decoders (including old-writer round-trip overwrite!):**
  1. **Old reader <- New producer** (forward compatibility),
  2. **New reader <- Old producer** (backward compatibility), AND
  3. **Old-writer round-trip overwrite (for mutable records & relays):** **`N`-write -> unchanged `N-1` read/modify/write -> `N`-read**, asserting the new field's **meaning and value survive** (an accepting `N-1` writer that strips unknown fields silently erases new data on unrelated edits!). If this fails, preserve unknown fields, gate writes, or drain old writers before emitting.
- **Gate emission & protect persisted state:** If an active supported reader rejects additions, defer emitting until readers upgrade, negotiate capabilities, or version the surface (preserving strict request validation where security/integrity requires it). Never rename, drop, or narrow a persisted column, blob key, or webhook field inside one deployment; verify rollback safety so `N-1` reads/writes `N` output.

### Invariant 4 — Engine-Specific Lock-Queue Safety & Stranded `INVALID` Index Checks
Apply when a `released` change touches a database schema (mark N/A with rationale for stateless wire/method changes):
- **Check the real target engine & version:** Look up real lock acquisition modes, lock-wait/statement timeout variable names, supported online DDL operations, and deferred constraint validation.
- **Guard against `ACCESS EXCLUSIVE` lock-queue amplification:** Even **non-rewriting metadata DDL** (such as `ADD COLUMN NULL`) acquires exclusive metadata locks (`ACCESS EXCLUSIVE`) that **queue behind a single long-running read and immediately block all subsequent reads and writes**! Always wrap DDL in **bounded lock-wait timeouts + jittered retry**, use online/non-blocking index creation, and validate constraints in a separate transaction after installation.
- **Check stranded `INVALID` indexes:** After any failed or cancelled online index build (`CREATE INDEX CONCURRENTLY`), inspect catalog validity directly — **never blindly retry with `IF NOT EXISTS`** (which silently skips the stranded `INVALID` index!) and never blanket-drop invalid indexes without verifying ownership.
- **Verify on the real target engine with concurrency:** Test migrations, lock impact against a concurrent session, final constraint/index validity, and query plans on the **real target engine/version** (never SQLite for Postgres/MySQL). When `stack-postgres-data` is installed, load its `references/migrations-rls.md` in a focused DB slice; else check target engine online-DDL docs directly.

### Invariant 5 — Canonical 5-Stage Expand-Contract Sequence & Unambiguous Ownership
Escalate multi-deploy `released` evolutions (retiring a live public column, wire field, or module seam, or untangling cross-module coupling) out of single-PR edits:
- **Clean non-circular ownership with `untangle-evolve`:** Hand off sequencing to `untangle-evolve`'s `references/release-switch-and-expand-contract.md` (and its `references/trunk-based-pr-batches.md` for batching) if installed: **`untangle-evolve` owns phase sequence, drain gates, and retirement tracking; `software-design` executes the requested phase's code edits and compatibility verification, returning the verified patch and optional `affected_consumers[]` list inside the canonical Handoff Packet**.
- **Canonical 5-stage multi-deploy sequence (standalone fallback — dual-write MUST stay active through `Switch` to preserve `N-1` rollback!):**
  1. **Expand:** Add new schema/wire shape compatibly, deploy dual-writers, and drain **old-only** writers and queued jobs (writers mutating *only* the old shape) while dual-writers continue maintaining **both** shapes.
  2. **Backfill & Reconcile:** Run idempotent resumable backfill batches; **after old-only writers drain**, run an unskipped residual reconciliation scan proving **zero missing rows AND zero unequal values** (not a pre-drain row count alone!).
  3. **Switch:** Cut readers over to the new representation while **dual-write remains active**, observing real production reads AND confirming `N-1` rollback safely reads and writes newly accepted data.
  4. **Stop Legacy Writes / Relax Legacy Constraints:** Drain remaining `N-1` readers, honor contractual deprecation/retirement windows and repo release-note obligations, **relax obsolete constraints on legacy columns** (e.g., `DROP NOT NULL` / `CHECK`) before new-only writes begin, identify and record the **point of no return** (first incompatible write/constraint drop) **plus tested recovery BEFORE crossing it**, then stop dual-writes in its own deploy.
  5. **Contract:** In a **separate deploy** once zero live binaries reference legacy columns/code, drop legacy storage and code.

**Done when (conditional on applicable boundaries; log rationale for inapplicable phases):** `release_status` (from `policy_source`) and explicit promises are verified; `pre-release` edits leave zero unpromised shims; `released` edits pass 3-way compatibility (including old-writer round-trip overwrite), contravariance/ABI checks, and (for DB changes) real-engine lock-queue + `INVALID`-index checks; and multi-deploy transitions follow **`Expand -> Backfill/Reconcile -> Switch -> Stop Legacy Writes / Relax Legacy Constraints -> Contract`** (keeping dual-write active through `Switch`) under one clear owner with repo deprecation/release-note/recovery obligations fulfilled.
