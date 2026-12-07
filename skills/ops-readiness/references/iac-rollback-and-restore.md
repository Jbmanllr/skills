# Rollout Safety, IaC Replacement/Drift, `N-1` Rollback & Real Restore Drills

Use this reference when preparing or evaluating deployment rollouts, kill switches, graceful shutdown, dynamic config limits, Infrastructure-as-Code (IaC) plans, backward-compatible rollback rehearsals, or backup restoration drills.

## 1. Progressive Rollout, Kill Switches & Graceful `SIGTERM` Drain

Treat every production change as potentially faulty until proven healthy under live traffic:

- **Progressive delivery:** Roll out via staged canary (`1% -> 5% -> 25% -> 100%`) or blue-green cutover with explicit soak windows and automated abort criteria tied to SLI burn rate, error ratio, and saturation metrics.
- **Fast kill switches:** Gate high-risk behavior behind runtime feature flags or validated config switches that revert in seconds without waiting for CI rebuilds. Never reuse retired/dead flag keys for new behavior (reused dormant flags trigger catastrophic mixed-fleet activation).
- **Graceful `SIGTERM` drain sequence:** Verify every serving process executes the complete shutdown contract:
  1. Receive `SIGTERM` -> immediately mark readiness probe unhealthy while keeping existing sockets open.
  2. Wait past load-balancer / service-mesh endpoint-propagation delay (`preStop` sleep or drain grace) before refusing new connections.
  3. Finish in-flight requests within `terminationGracePeriodSeconds` (configured strictly greater than maximum request deadline + propagation delay).
  4. Flush telemetry buffers, commit/nack queue offsets, and release distributed locks/leases cleanly before exit `0`.

## 2. Dynamic Config & Serving-Plane Size Bounds

Dynamic configs, routing tables, policy bundles, and feature-flag payloads bypass code compilation and can crash every replica simultaneously:

- **Pre-publish validation & size caps:** Enforce strict schema validation, semantic checks, and hard size/entry-count ceilings *before* publishing config to serving planes (preventing silent upstream table or query growth from breaching data-plane fixed limits and triggering fleet-wide panics on reload).
- **Atomic swap + Last-Known-Good (LKG) fallback:** Load config snapshots atomically in memory; if parsing, signature, or ceiling validation fails, reject the update, emit a high-urgency alert, and keep serving the last-known-good snapshot.

## 3. IaC `forces replacement` & Drift Detection Gates

Inspect rendered IaC plans and live-state drift before any infrastructure apply:

1. **Block unintended stateful replacement:** Render machine-readable plan output (`terraform plan -out=...` / `terraform show -json`, OpenTofu plan JSON, Helm diff, or K8s manifest diff) and search explicitly for `forces replacement`, `delete`, or `replace` actions on stateful or security-critical resources (databases, volumes, object buckets, KMS keys, IAM trust policies, VPC/routing rules).
2. **Lifecycle protection:** Protect stateful resources with explicit lifecycle guards (`prevent_destroy`, `create_before_destroy`, explicit `moved` blocks during refactors) and run repo `V0` IaC scanners (`checkov`, `trivy`) on rendered plans.
3. **Reconcile drift before rollout:** Run read-only drift checks (`-refresh-only` / desired-vs-live diff) before major changes or incident mitigations so emergency manual console changes are intentionally imported or reverted rather than silently overwritten. Production applies remain an `H1`-authorized action.

## 4. `N-1` Backward-Read Rollback Rehearsal

A deploy is only safely reversible when **`N-1` pods can read and write rows, cache entries, and queue events produced by version `N`** during mixed-version canary traffic and emergency rollback:

- **Check `release_status` in `AGENTS.md`:**
  - For **`released`** services, forbid breaking schema, wire, or event-format mutations in the same deploy as code changes. Enforce Expand-Contract phases across separate deploys (add nullable/defaulted field -> dual-read/backfill -> switch readers -> drop legacy field in a later release).
  - For full multi-deploy Expand-Contract choreography, load `untangle-evolve`'s `references/release-switch-and-expand-contract.md` if installed.
  - For PostgreSQL zero-downtime DDL lock safety and `N-1` schema compatibility, load `stack-postgres-data`'s `references/migrations-rls.md` if installed.
- **Rehearse mixed-version rollback:** In staging, deploy `N`, generate real `N` writes (DB rows, cache objects, async events), roll application pods back to `N-1`, and verify zero deserialization failures, constraint violations, or silent field loss. Mark unrehearsed rollback plans `UNVERIFIED_RUNTIME`.

## 5. Real Application-Level Backup Restore Drill (`checksum != restore`)

Backup job green checks and checksum utilities (such as `pg_verifybackup` or object-store integrity hashes) verify archive readability only — **they NEVER prove an application can recover within RTO/RPO**:

1. Restore a recent production-like backup into an isolated non-production environment using the actual disaster-recovery credentials, KMS decryption keys, and runbook commands (never developer superuser shortcuts).
2. Verify point-in-time recovery (PITR / WAL replay) to a target timestamp and measure observed **RTO** (total elapsed wall time until application health + smoke tests pass) and **RPO** (actual committed data loss window).
3. Run real application-level read/write integrity checks (schema version match, tenant isolation, index/constraint validity, sample user journeys) against the restored datastore.
4. Record a dated restore receipt (`backup_id`, `observed_rto`, `observed_rpo`, `app_smoke_result`, `owner`). Load `stack-postgres-data`'s `references/testing-and-perf.md` if installed for PostgreSQL-specific restore verification. Mark missing or stale restore drills **`UNVERIFIED_RUNTIME`** (`Blocking` for `High`-tier stateful launches).

## Done When

1. Progressive rollout stages, fast kill switches, graceful `SIGTERM` drain timings, and dynamic config size bounds + LKG fallback are verified against live configs.
2. Rendered IaC plans show zero unintended stateful `forces replacement` actions, drift is checked, and `V0` IaC scanners pass.
3. `N-1` backward-read rollback rehearsal and real application-level backup restore receipts (RTO/RPO) are dated and verified, or explicitly flagged `UNVERIFIED_RUNTIME` for `H1` sign-off.
