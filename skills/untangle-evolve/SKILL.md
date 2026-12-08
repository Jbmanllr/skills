---
name: untangle-evolve
description: "Untangle structural debt via hotspot refactoring, root-cause synthesis, immutable baselines, Expand-Contract migrations, and safe dead-code removal. Use when untangling messy legacy codebases or multi-PR refactors."
license: MIT
compatibility: Bundled transition gate requires Git (SHA-1 or SHA-256) and Node.js >= 22.20.0; uses repository-native codemod, build, and test tools.
metadata:
  internal: "true"
  layer: "generalist"
  version: "0.1.0"
---

# Untangle & Evolve (Safe Refactoring Engine v2)

Reduce structural debt via hotspot triage, immutable baselines, release-aware Expand-Contract transitions, trunk PR batches, and candidate-locked fresh review.

## Core Invariants

1. **Fixed Closed-Loop Order:** `Baseline` -> `Migrate` -> **`Verify #1`** -> `Delete` -> **`Verify #2`** -> **`Candidate-Locked Review`**. Never delete before Verify #1 or review before Verify #2; re-verify and re-review after any pruning, rescue, or rebase.
2. **Release-Status Switch:** Read `release_status` (`pre-release` vs `released`; default `released`) from `AGENTS.md`. Inventory explicit promises and persistent data first: replace in place (`pre-release`, resetting only confirmed disposable data), or use `Expand -> Backfill -> Switch -> Contract` on `released` breaking DDL, APIs, queues, and SDKs (additive-only edits need no `contract`; `contract` requires prior switch/drain proof). Separate refactors from bug fixes.
3. **Bounded-Context SSOT & L1–L2 Guard:** Enforce SSOT *inside* each Bounded Context with translated contracts across contexts. Protect proved L1–L2 resilience properties (idempotency, outboxes, locks, fencing, backoff+jitter, circuit breakers, cancellation); consolidate duplicated retries only after proving the surviving owner and attempt budget.
4. **Premise Check, `DEFERRED_COLD`, & `diagnostic_noop`:** Verify docs against live code; mark stable code `DEFERRED_COLD`. Finish zero-edit/route-only runs via `mode: "diagnostic_noop"`. Store state in gitignored `.scratch/<run-id>/untangle-ledger.json` (`schema_version: "1.0"`, `artifact_type: "untangle-ledger"`); pass raw JSON, never prose.
5. **`Apply` vs `Route` & `H1`:** Run mechanical fixes in `apply_queue[]`; log breaking contracts, ambiguities, irreversible migrations, cross-team boundaries, and unproven Tier-2 deletions in non-blocking `route_queue[]` for `H1`.
6. **Fresh Context & Fallback:** Run diagnosis and Phase 4 review in a **fresh context window** (`<= 25–32K` tokens, `<= 10–15` turns). Without subagents (or `< 15K` LOC), use a clean reset; if the host lacks isolation, save revision-bound handoffs, run a read-only pass, and exit with independent review pending.

## Closed-Loop Workflow (Phases 0–5)

- **Phase 0 — Hotspots & `V0`:** Pin `release_status`, `base_branch`, `stop_budget`; run repo `V0`. Mine hotspots/`S7` seams into `.scratch/<run-id>/phase0-diag/` via `evidence-review`'s `scripts/pass0-ledger.mjs` *(fallback: `git rev-parse HEAD HEAD^{tree}`, `git ls-files`, 90d `git log --numstat`)*. Mark cold code `DEFERRED_COLD`; init `untangle-ledger.json`.
- **Phase 1 — Diagnosis:** Ask *"should these change together?"* (`hidden_link`, `needless_link`, `surplus`, `special_case_synthesis`), compare `>= 2` options with the Deletion Test, check L1–L2 invariants, and split `apply_queue[]` vs `route_queue[]`.
- **Phase 2 — Immutable Baseline:** Derive spec oracles (load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed) and observational characterization tests; commit separately (`characterization_baseline_sha`), lock existing `locked_baseline_test_paths[]` across every commit, and hold configurable local coverage policy (`<= 2.5 pp`, max `5.0 pp`, inspired by FreshBrew).
- **Phase 3 — Trunk PR Batch:** 1 slice = 1 short-lived worktree on `base_branch` within `stop_budget`:
  1. **Migrate (`step1_migrate_sha`):** Move callers obeying Expand-Contract (retaining old interfaces during `expand`/`backfill` is valid).
  2. **Verify #1:** Run gates via `harness-gating`'s `scripts/harness-gate.mjs` (`--lock-tests-from <sha> --lock-test-paths <csv>`) and its `scripts/floor-guard.mjs` *(fallback: `bash -euo pipefail`, `executed_tests >= 1`, baselines untouched)*; bind `tested_sha`/`tested_tree_oid`.
  3. **Delete (`step3_delete_sha`):** Remove retired paths in a separate commit obeying Chesterton 2-tier proofs; keep `tier2_quarantined` on disk.
  4. **Verify #2:** Re-run gates bound to `step3_delete_sha` (or `candidate_sha` after opt-in `proof-pruning`/rescue).
- **Phase 4 — Candidate-Locked Review & Gate:** In a **fresh** `.scratch/<run-id>/phase4-review/` at the merge candidate SHA (never reusing Phase 0 artifacts), run `evidence-review`'s `references/pass3-refutation-and-preservation.md` and its `scripts/pass3-verify-gate.mjs` (`--mode untangle --repo <repo> --format json > pass3-receipt.json`; *fallback:* clean-reset audit), then run from the installed skill dir:
  ```bash
  node <skill-dir>/scripts/untangle-transition-gate.mjs --repo <repo> --ledger <repo>/.scratch/<run-id>/untangle-ledger.json --batch <BATCH-ID> --candidate-sha <sha> --pass3-receipt <repo>/.scratch/<run-id>/phase4-review/pass3-receipt.json --check-legacy-pattern "<symbol>" --format json
  ```
  *Flags:* default binds `HEAD` (`--allow-historical-sha`); SHA-1/SHA-256; excludes changelogs/ADRs (`--include-docs`); `--quarantine-allowlist <json>` checks disk existence. *Exits:* `0` PASS · `1` runtime · `2` CLI/schema · `3` SHA/HEAD/tree · `13` loop/Pass 3/baseline/Expand-Contract/Chesterton · `14` legacy · `15` caps.
- **Phase 5 — CI Ratchet & Maps:** Prove CI rules Red-Green (firing logic), calibrate `< 10%` eFP over adjudicated advisory alerts + `unused_suppressions: 0`, script-generate maps, and write boundary ADRs (`system-architect`).

## Reference Routing (One per Phase)

| Phase or Trigger | Reference |
| :--- | :--- |
| Phase 0–1: Hotspots, `DEFERRED_COLD`, lens, L1–L2, Bounded-Context SSOT | [references/diagnostic-lens-and-hotspots.md](references/diagnostic-lens-and-hotspots.md) |
| Phase 3 (Migrate): Release switch, Expand-Contract, compatibility, deprecation | [references/release-switch-and-expand-contract.md](references/release-switch-and-expand-contract.md) |
| Phase 2–4 (Delete): Chesterton 2-tier, quarantine, baselines, parity, `Law T4` | [references/chesterton-two-tier-deletion.md](references/chesterton-two-tier-deletion.md) |
| Phase 3 (Batches): Trunk PRs, `Apply`/`Route`, `diagnostic_noop`, ledger & Pass 3 | [references/trunk-based-pr-batches.md](references/trunk-based-pr-batches.md) |
| Phase 5: Calibrated CI ratchets, Red-Green proof, script maps, ADRs | [references/fitness-ratchet-and-adr.md](references/fitness-ratchet-and-adr.md) |
| Phase 4 Gate: Deterministic Untangle v2 state-machine & batch-cap checker | [scripts/untangle-transition-gate.mjs](scripts/untangle-transition-gate.mjs) |

## Peer & Stack Handoffs (DRY, Optional)

- **Core peers:** `evidence-review`, `spec-tdd`, `harness-gating`, `proof-pruning`, `software-design`, `system-architect`.
- **Stack packs (1 slot/worker; fallback to manifests):** Pick one active slot from `stack-typescript`, `stack-python`, `stack-go`, `stack-postgres-data`, `stack-web-ui`, `stack-rust`, or `stack-c-cpp` (its `references/v0-toolchain.md`); use a separate slice returning its receipt for `stack-postgres-data`'s `references/migrations-rls.md` (DDL/RLS) or `stack-web-ui`'s `references/a11y-rendering.md` (UI a11y).

## Done When

1. **Edit batch:** Ancestry holds; baselines untouched across all commits; Verify #1/#2 bound to tested SHAs; fresh Phase 4 review / `--pass3-receipt` passed at merge candidate; gate exits `0`; `route_queue[]` surfaced for `H1`.
2. **Diagnostic no-op / route-only:** `mode: "diagnostic_noop"` records `0` edits with clean/`DEFERRED_COLD` evidence + `route_queue[]` and gate exits `0`.
