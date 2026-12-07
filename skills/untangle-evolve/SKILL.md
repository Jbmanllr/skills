---
name: untangle-evolve
description: "Untangle structural debt via hotspot refactoring, root-cause synthesis, immutable baselines, Expand-Contract migrations, and safe dead-code removal. Use when untangling messy legacy codebases or multi-PR refactors."
license: MIT
compatibility: Bundled transition gate requires Git and Node.js >= 22.20.0; uses repository-native codemod, build, and test tools.
metadata:
  internal: "true"
  layer: "generalist"
  version: "0.1.0"
---

# Untangle & Evolve (Safe Refactoring Engine v2)

Reduce structural debt via hotspot triage, immutable baselines, release-aware Expand-Contract transitions, short-lived trunk PR batches, and SHA-locked fresh review.

## Core Invariants

1. **Fixed Closed-Loop Order:** `Immutable Baseline` -> `Migrate` -> **`Verify #1`** -> `Delete` -> **`Verify #2`** -> **`SHA-Locked Fresh Review`**. Never delete before Verify #1 or review before Verify #2.
2. **Release-Status Switch:** Read `release_status` (`pre-release` vs `released`; default `released`) from `AGENTS.md`. Design the ideal target, then derive a compliant transition: in-place zero-shim (`pre-release`), or `Expand -> Backfill -> Switch -> Contract` on `released` DDL, APIs/schemas, queues, and SDKs. Separate refactors from bug fixes.
3. **Bounded-Context SSOT & L1–L2 Guard:** Enforce SSOT strictly *inside* each Bounded Context with translated inter-context contracts. Retries, backoff, jitter, circuit breakers, idempotency, outboxes, lock timeouts, fencing, and cancellation guards are L1–L2 invariants, never smells.
4. **Premise Check, `DEFERRED_COLD`, & Disk JSON:** Check docs against live code; mark untouched stable code `DEFERRED_COLD` (`0` edits is valid). Store state in gitignored `.scratch/<run-id>/untangle-ledger.json` (`schema_version: "1.0"`, `artifact_type: "untangle-ledger"`); pass raw JSON and anchors, never prose summaries.
5. **`Apply` vs `Route` & `H1` Authority:** Run mechanical connascence fixes in `apply_queue[]`; log breaking contracts, product ambiguities, irreversible migrations, cross-team boundaries, and unproven Tier-2 deletions in non-blocking `route_queue[]` for `H1`.
6. **Fresh Context & Clean-Reset Fallback:** Run diagnosis and Phase 4 review in a **fresh context window** (read-only, `<= 25–32K` tokens, `<= 10–15` turns). Without subagents (or `< 15K` LOC), run sequentially with a **clean context reset** between phases/slices (never in-place compaction).

## Closed-Loop Workflow (Phases 0–5)

- **Phase 0 — Hotspots & `V0`:** Pin `release_status`, `base_branch`, and `stop_budget`; run repo `V0` gates. Mine hotspots and `S7` seams via `evidence-review`'s `scripts/pass0-ledger.mjs` *(fallback: `git rev-parse HEAD HEAD^{tree}`, `git ls-files`, 90d `git log --numstat`)*. Mark cold code `DEFERRED_COLD`; init `untangle-ledger.json`.
- **Phase 1 — Diagnosis:** Apply *"should these change together?"* (`hidden_link`, `needless_link`, `surplus`, `special_case_synthesis`), compare `>= 2` options with the Deletion Test, verify L1–L2 invariants, and split `apply_queue[]` vs `route_queue[]`.
- **Phase 2 — Immutable Baseline:** Derive spec-backed tests first (load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed), commit separately (`characterization_baseline_sha`), lock `locked_baseline_test_paths[]` read-only, and hold `FreshBrew` drop `<= 2.5 pp` (max `5.0 pp`). Add fuzzing, diff mutation, or tap-compare on complex/undocumented logic.
- **Phase 3 — Trunk PR Batch:** 1 slice = 1 short-lived worktree rebased on `base_branch` within `stop_budget` (`max_diff_loc_per_pr`, `max_branch_age_hours`, `max_open_prs`):
  1. **Migrate (`step1_migrate_sha`):** Move callers, obeying Expand-Contract on `released` contracts.
  2. **Verify #1:** Run gates via `harness-gating`'s `scripts/harness-gate.mjs` and its `scripts/floor-guard.mjs` *(fallback: `bash -euo pipefail`, `executed_tests >= 1`, locked baselines untouched)*.
  3. **Delete (`step3_delete_sha`):** Remove retired paths in a separate commit obeying Chesterton's Fence 2-tier proofs.
  4. **Verify #2:** Re-run gates; keep opt-in comment/test pruning last in its own commit (`proof-pruning`).
- **Phase 4 — SHA-Locked Review & Gate:** Hand `step3_delete_sha` to a fresh reviewer via `evidence-review`'s `references/pass3-refutation-and-preservation.md` and its `scripts/pass3-verify-gate.mjs` (`--mode untangle`; *fallback:* clean-reset audit of deletions, callers, BOLA/RLS, N+1, a11y), then run:
  ```bash
  node scripts/untangle-transition-gate.mjs --ledger .scratch/<run-id>/untangle-ledger.json --batch <BATCH-ID> --check-legacy-pattern "<symbol>" --format json
  ```
  *Exits:* `0` PASS · `1` runtime · `2` CLI/schema · `3` SHA/ancestry · `13` loop/Expand-Contract/Chesterton · `14` residual legacy symbol · `15` PR cap (`--quarantine-allowlist <json>` for `tier2_quarantined`).
- **Phase 5 — CI Ratchet & Maps:** Encode stabilized rules as `< 10%` eFP CI checks (Red-Green proved + `unused_suppressions: 0`), script-generate maps, and record boundary ADRs (`system-architect`).

## Reference Routing (One per Phase)

| Phase or Trigger | Reference |
| :--- | :--- |
| Phase 0–1: Hotspots, `DEFERRED_COLD`, lens, L1–L2, Bounded-Context SSOT | [references/diagnostic-lens-and-hotspots.md](references/diagnostic-lens-and-hotspots.md) |
| Phase 3 (Migrate): Release switch, Expand-Contract, Hyrum, deprecation | [references/release-switch-and-expand-contract.md](references/release-switch-and-expand-contract.md) |
| Phase 2–4 (Delete): Chesterton 2-tier, quarantine, baselines, parity, `Law T4` | [references/chesterton-two-tier-deletion.md](references/chesterton-two-tier-deletion.md) |
| Phase 3 (Batches): Trunk PRs, `Apply`/`Route`, caps, ledger schema | [references/trunk-based-pr-batches.md](references/trunk-based-pr-batches.md) |
| Phase 5: `< 10%` eFP CI ratchets, Red-Green proof, script maps, ADRs | [references/fitness-ratchet-and-adr.md](references/fitness-ratchet-and-adr.md) |
| Phase 4 Gate: Deterministic Untangle v2 state-machine & batch-cap checker | [scripts/untangle-transition-gate.mjs](scripts/untangle-transition-gate.mjs) |

## Peer & Stack Handoffs (DRY, Optional)

- **Core peers:** `evidence-review`, `spec-tdd`, `harness-gating`, `proof-pruning`, `software-design`, `system-architect`.
- **Stack packs (`<= 1`/worker; fallback to manifests):** Load only the active slot of `stack-typescript`, `stack-python`, `stack-go`, `stack-postgres-data`, `stack-web-ui`, `stack-rust`, or `stack-c-cpp` (its `references/v0-toolchain.md`); load `stack-postgres-data`'s `references/migrations-rls.md` for DDL/RLS and `stack-web-ui`'s `references/a11y-rendering.md` for UI a11y.

## Done When

1. `characterization_baseline_sha` -> `step1_migrate_sha` -> `step3_delete_sha` ancestry holds; Verify #1/#2 green; locked baselines untouched.
2. Fresh Phase 4 review locked `reviewed_sha === step3_delete_sha` (`migration_completeness_passed`, `deletion_preservation_passed`, `non_functional_gates_passed` `true`).
3. `node scripts/untangle-transition-gate.mjs` exits `0`, `route_queue[]` escalations surfaced for `H1`, and new CI rules passed Red-Green proof.
