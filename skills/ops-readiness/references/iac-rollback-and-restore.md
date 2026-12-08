# Rollout Safety, IaC Plan Audits, `N-1` Rollback & Fail-Closed Restore Drills

Use this reference when preparing or evaluating deployment rollouts, kill switches, graceful shutdown, dynamic config limits, Infrastructure-as-Code (IaC) plans, backward-compatible rollback rehearsals, or backup restoration drills.

## 1. Progressive Rollout, Kill Switches & Runtime-Accurate Graceful Shutdown

Treat every production change as potentially faulty until proven healthy under informative live traffic:

- **Progressive delivery with informative exposure:** Roll out in stages (for example, `1% -> 5% -> 25% -> 100%` canary or blue-green cutover), explicitly defining the baseline/control cohort, **minimum informative traffic/transaction exposure** (a 1% canary receiving zero target transactions is inconclusive, not green), shared dependencies affected, soak duration, and automated abort criteria tied to user-visible SLI burn rate, error ratio, and saturation.
- **Fast kill switches:** Gate high-risk behavior behind validated runtime feature flags or config switches that disable bad paths without waiting for CI rebuilds. Never reuse retired/dead flag keys for new behavior (reused dormant flags trigger catastrophic mixed-fleet activation).
- **Graceful shutdown contract (name the actual runtime/orchestrator):**
  - **Kubernetes Pod termination sequence (`preStop` runs BEFORE `SIGTERM`, sharing `terminationGracePeriodSeconds`):**
    1. Pod enters `Terminating` -> the **`terminationGracePeriodSeconds` countdown starts immediately**, while **EndpointSlice removal propagates asynchronously** across kube-proxy, load balancers, and meshes.
    2. Container runs its **`preStop` hook BEFORE receiving `SIGTERM`** (consuming part of the same `terminationGracePeriodSeconds` budget!). Budget endpoint-propagation sleep once in `preStop` (do not double-sleep after `SIGTERM` and starve in-flight requests).
    3. After `preStop` completes, the container receives **`SIGTERM`** -> stop accepting new work once drained, finish bounded in-flight requests, flush telemetry buffers, commit/nack queue offsets, release distributed locks/leases, and exit `0` **before** `terminationGracePeriodSeconds` expires and `SIGKILL` kills remaining work.
    4. Verify shutdown with timestamps and an active in-flight request spanning termination.
  - **Other runtimes/orchestrators:** Verify their documented stop signal, health-check deregistration timing, and forced-kill deadline against an active in-flight request.

## 2. Dynamic Config Size Bounds & Revocation-Sensitive LKG Limits

Dynamic configs, routing tables, policy bundles, and feature-flag payloads bypass code compilation and can crash or misroute every replica simultaneously:

- **Pre-publish validation & size caps:** Enforce strict schema validation, semantic checks, and hard size/entry-count ceilings *before* publishing config to serving planes (preventing silent upstream growth from breaching fixed data-plane limits and crashing replicas on reload).
- **Atomic swap, Last-Known-Good (LKG) fallback, & freshness expiry:** Load config snapshots atomically in memory; on validation/signature failure, reject the update, emit a high-urgency alert, and retain LKG **only within policy bounds**. For **freshness- or revocation-sensitive configuration** (authz policies, tenant allowlists, revoked credentials, abuse blocks), enforce an approved **maximum LKG age** and an explicit **safe degraded or fail-closed policy** once LKG expires, tested with a rejected update plus an expired snapshot.

## 3. Structured IaC Plan Audits & Drift Detection Gates

Inspect rendered IaC plans using tool-native structured schemas — never raw substring searches that miss ordered replacements or match unrelated values:

1. **Parse exact destructive & replacement actions:**
   - **Terraform / OpenTofu (`plan -out=...` -> `show -json`):** Parse `resource_changes[].address` and the ordered `change.actions` array, flagging pure deletes (`["delete"]`) and both replacement orders (`["delete", "create"]`, `["create", "delete"]`) on stateful or security-critical resources (databases, volumes, buckets, KMS keys, IAM/trust policies, VPC/routing), plus semantic diffs of security-sensitive in-place updates (`["update"]` on IAM/ingress/firewall rules). Store only a **redacted, access-controlled summary** in review dossiers (raw plan JSON can contain secrets).
   - **Kubernetes / Helm (`kubectl diff`, Helm diff):** Parse structured YAML resource identities and immutable/destructive changes natively.
2. **Accurate lifecycle-guard expectations:** Understand each guard's actual limit — `create_before_destroy` does NOT preserve stateful data on its own, and deleting a Terraform resource block removes its `prevent_destroy` guard! Require explicit `moved` blocks during refactors, run applicable repo `V0` IaC scanners on rendered plans, and require independent backup/retention proof for any intended stateful replacement.
3. **Reconcile drift before rollout:** Run read-only drift checks (`-refresh-only` / desired-vs-live diff) before major changes or incident mitigations so manual emergency changes are explicitly imported or reverted rather than silently overwritten. Production applies remain `H1`-authorized.

## 4. `release_status`-Gated Rollback & Bidirectional Mixed-Fleet Rehearsal

Branch rollback requirements strictly on owner-set `release_status` (from `AGENTS.md`, default `released`), explicit product promises, and live deployment overlap:

- **Confirmed disposable `pre-release` or greenfield first launch (no live `N-1` fleet and no promised external format):** Do not impose phantom `N-1` mixed-fleet checks; verify the owner-agreed coordinated deployment, cutover, or reset/reseed recovery plan directly (requiring explicit owner confirmation before any destructive reset). Preserve any explicitly promised contract under either status.
- **`released` services (and any live mixed-version fleet):** Keep single-deploy changes backward-compatible and separate breaking evolutions across Expand -> Dual-Write/Backfill -> Reconcile -> Switch -> Drain -> Contract deploys (load `untangle-evolve`'s `references/release-switch-and-expand-contract.md` if installed; otherwise enforce separate phase deploys and drain checks directly; for Postgres DDL lock safety load `stack-postgres-data`'s `references/migrations-rls.md` in a focused DB slice if installed; otherwise verify engine-specific DDL locks directly).
- **Bidirectional mixed-fleet rehearsal:** In staging, test **all reachable reader/writer combinations** — both **`N-1` reading and writing rows, cache objects, and async events produced by `N`** (rollback safety) AND **`N` reading retained `N-1` rows and events** (forward compatibility), including background workers. Mark unrehearsed mixed-fleet rollbacks `UNVERIFIED_RUNTIME`.

## 5. Fail-Closed Application-Level Restore Drill (`checksum != restore`)

Backup job green checks and integrity utilities (for example, `pg_verifybackup` verifies backup manifests, files, checksums, and required WAL — stronger than bare readability, yet still never proves application recovery within RTO/RPO) do **not** satisfy restore readiness:

1. **Declare approved objectives BEFORE the drill:** Record agreed `target_rto` and `target_rpo`, candidate/schema version, and whether PITR is promised by the recovery contract (exercise PITR/WAL replay whenever promised; use snapshot recovery where snapshot-based recovery is the design).
2. **Execute isolated real restore:** Restore a production-like backup into an isolated non-production environment using actual disaster-recovery credentials, KMS decryption keys, and runbook commands (never developer superuser shortcuts).
3. **Measure actual recovery clocks & data loss:** Record interruption/outage origin timestamp, service-restored timestamp -> **`observed_rto`**, and compare the **last independently witnessed acknowledged write/commit marker before failure** against the **latest consistently recovered contiguous marker** per protected stream -> **`observed_rpo`**.
4. **Run application-level integrity checks:** Verify schema version match, tenant isolation, index/constraint validity, and representative user read/write journeys against the restored datastore.
5. **Fail closed on objective breach (NEVER green on smoke alone!):** Record a dated restore receipt (`backup_id`, `candidate_version`, `target_rto`, `observed_rto`, `target_rpo`, `observed_rpo`, `last_acked_marker`, `recovered_marker`, `app_integrity_result`, `owner`, `verdict`). **`observed_rto > target_rto` OR `observed_rpo > target_rpo` OR failed integrity check MUST produce `FAIL` (`No-Go`) — a passing smoke query after breaching RTO/RPO NEVER satisfies launch readiness!**
6. **Freshness & specialist boundary:** Declare receipt max age and material-change invalidation triggers (DB major upgrade, KMS/key rotation change, backup pipeline or schema-engine change). For PostgreSQL drills, consume the restore receipt from `stack-postgres-data`'s `references/testing-and-perf.md` (separate slice) if installed, then evaluate observed RTO/RPO against approved objectives here; otherwise execute and record the restore receipt directly. Missing or stale restore receipts for stateful launches remain `UNVERIFIED_RUNTIME` (`Defer`, or `No-Go` per local policy).

## Done When

1. Progressive rollout exposure criteria, fast kill switches, runtime-accurate shutdown timings (`preStop` before `SIGTERM` within Kubernetes `terminationGracePeriodSeconds`), and bounded/expiry-aware dynamic config LKG fallbacks are verified against live configs.
2. Structured native IaC plan parsing shows zero unintended stateful deletes/replacements or unreviewed security policy diffs, drift is checked, redacted summaries are archived, and applicable `V0` scanners pass.
3. Rollback verification matches `release_status` (bidirectional `N`/`N-1` rehearsal for live fleets; confirmed cutover/reset for disposable `pre-release`/first launch) and fresh restore drill receipts explicitly **pass** both `observed_rto <= target_rto` and `observed_rpo <= target_rpo` plus app integrity (or are flagged `No-Go` on breach / `UNVERIFIED_RUNTIME` when unexecuted).
