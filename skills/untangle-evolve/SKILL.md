---
name: untangle-evolve
description: "Untangle structural debt via hotspot refactoring, root-cause synthesis, immutable baselines, Expand-Contract migrations, and safe dead-code removal. Use when untangling messy legacy codebases or multi-PR refactors."
license: MIT
compatibility: Bundled transition gate requires Git (SHA-1 or SHA-256) and Node.js >= 22.20.0; uses repository-native codemod, build, and test tools.
metadata:
  internal: "true"
  layer: "generalist"
  suite: "software-engineering"
  version: "0.1.0"
---

# Untangle & Evolve (Safe Refactoring Engine v2)

## Core Invariants

1. **Closed-Loop Order:** `Baseline` -> `Migrate` -> **`Verify #1`** -> `Delete` -> **`Verify #2`** -> **`Candidate-Locked Review`**. Re-verify and re-review after any pruning, rescue, rebase, or same-PR Phase 5 edit.
2. **Release Switch & `policy_source`:** Pin `policy_source` to `origin/<base>` tip (verify target repository identity + base OID on fork clones; cite local base ref if no remote) and read `release_status` (`pre-release` vs `released`; default `released`) from `AGENTS.md`. Inventory promises/data first: replace in place (`pre-release`, disposable data only), or use **`Expand -> Backfill/Reconcile -> Switch -> Relax Legacy Constraints -> Stop Legacy Writes (2 steps) -> Contract`** on `released` breaking DDL/APIs/queues/SDKs (keep dual-write through `Switch` for `N-1` rollback). Separate refactors from bug fixes.
3. **Bounded-Context SSOT & L1–L2:** Keep SSOT *inside* one Bounded Context; translate across contexts. Protect proved L1–L2 resilience controls; consolidate stacked retries only with a proved owner and attempt budget.
4. **Premise Check, `DEFERRED_COLD`, & `diagnostic_noop`:** Verify docs against live code; mark cold files `DEFERRED_COLD`. Finish zero-edit/route-only runs as `mode: "diagnostic_noop"` (clean worktree outside `.scratch/`). Pass raw JSON in gitignored `.scratch/<run-id>/untangle-ledger.json` (`schema_version: "1.0"`, `artifact_type: "untangle-ledger"`).
5. **`Apply` vs `Route` (`H1`):** Run mechanical slices in `apply_queue[]`; log owner-authority escalations in non-blocking `route_queue[]`.
6. **Fresh Context (All Repo Sizes):** Run diagnosis and Phase 4 review in a **fresh context window** (`<= 25–32K` tokens, `<= 10–15` turns). Without subagents, use a clean reset; without isolation, save handoffs, run a read-only pass, and exit `PENDING_INDEPENDENT_REVIEW`.

## Workflow (Phases 0–5)

- **Phase 0 — Hotspots & `V0`:** Pin `policy_source`, `release_status`, `base_branch`, `diagnostic_start_sha`, `stop_budget`; run repo `V0`. Mine hotspots/`S7` seams via `evidence-review`'s `scripts/pass0-ledger.mjs --out-dir <repo>/.scratch/<run-id>/phase0-diag` *(fallback: `git rev-parse HEAD HEAD^{tree}`, `git ls-files`, 90d `git log --numstat`)*. Init `untangle-ledger.json`.
- **Phase 1 — Diagnosis:** Classify (`hidden_link`, `needless_link`, `surplus`, `special_case_synthesis`), compare `>= 2` options via the Deletion Test, check L1–L2 invariants, and split `apply_queue[]` / `route_queue[]`.
- **Phase 2 — Immutable Baseline:** Derive spec oracles (`spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed) and characterization tests; commit tests/fixtures only (`characterization_baseline_sha`), lock regular-file `locked_baseline_test_paths[]`, and hold local coverage policy (`<= 2.5 pp`, ceiling `5.0 pp`).
- **Phase 3 — Trunk PR Batch:** 1 slice = 1 worktree on `base_branch` inside `stop_budget`:
  1. **Migrate (`step1_migrate_sha`):** Move callers per Expand-Contract; keep retired paths intact through Verify #1.
  2. **Verify #1:** Run `harness-gating`'s `scripts/harness-gate.mjs` (`--freshbrew --max-drop-pp 2.5 --lock-tests-from <sha> --lock-test-paths <csv>`) and its `scripts/floor-guard.mjs` *(fallback: native test runner exit `0`, `executed_tests >= 1`, baselines untouched)*; bind `tested_sha`/`tested_tree_oid`.
  3. **Delete (`step3_delete_sha`):** Retire paths in a separate commit with Chesterton 2-tier proofs; keep `tier2_quarantined` symbols on disk (quarantine-only batches need no separate commit).
  4. **Verify #2:** Re-run gates bound to `step3_delete_sha` (or post-pruning/Phase-5 `candidate_sha`).
- **Phase 4 — Candidate-Locked Review & Gate:** In a **fresh** `.scratch/<run-id>/phase4-review/` (never reusing Phase 0), run `evidence-review`'s `scripts/pass0-ledger.mjs --repo <repo> --base <base-sha> --out-dir <repo>/.scratch/<run-id>/phase4-review`, its `references/pass3-refutation-and-preservation.md`, and its `scripts/pass3-verify-gate.mjs`:
  ```bash
  node <evidence-review-skill-dir>/scripts/pass3-verify-gate.mjs --run-dir <repo>/.scratch/<run-id>/phase4-review --repo <repo> --mode untangle --base <base-sha> --expected-delete-sha <candidate-sha> --format json
  ```
  Consume `<repo>/.scratch/<run-id>/phase4-review/pass3-gate-receipt.json` directly (mandatory on edit batches with `refuter_context_isolated: true`; never redirect stdout over it; *fallback:* clean-reset audit or `PENDING_INDEPENDENT_REVIEW`; resolve blocking `UNVERIFIED_RUNTIME` probes), then run:
  ```bash
  node <skill-dir>/scripts/untangle-transition-gate.mjs --repo <repo> --ledger <repo>/.scratch/<run-id>/untangle-ledger.json --batch <BATCH-ID> --candidate-sha <sha> --pass3-receipt <repo>/.scratch/<run-id>/phase4-review/pass3-gate-receipt.json --check-legacy-pattern "<symbol>" --format json
  ```
- **Phase 5 — CI Ratchet & Maps:** Prove CI rules Red-Green, calibrate `< 10%` eFP + `unused_suppressions: 0`, script-generate maps, and write boundary ADRs (`system-architect`). Land same-PR edits before Verify #2 + Phase 4, or re-run both at the new SHA.

## Reference Routing

| Trigger | Reference |
| :--- | :--- |
| Phase 0–1: Hotspots, lens, L1–L2, SSOT | [diagnostic-lens-and-hotspots.md](references/diagnostic-lens-and-hotspots.md) |
| Phase 3 (Migrate): Release switch, Expand-Contract | [release-switch-and-expand-contract.md](references/release-switch-and-expand-contract.md) |
| Phase 2–4 (Delete): Chesterton 2-tier, `Law T4` | [chesterton-two-tier-deletion.md](references/chesterton-two-tier-deletion.md) |
| Phase 3–4 (Batches): Caps, queues, ledger, exits | [trunk-based-pr-batches.md](references/trunk-based-pr-batches.md) |
| Phase 5: Calibrated CI ratchets, maps, ADRs | [fitness-ratchet-and-adr.md](references/fitness-ratchet-and-adr.md) |
| Phase 4 Gate: Deterministic Untangle v2 checker | [untangle-transition-gate.mjs](scripts/untangle-transition-gate.mjs) |

## Peer & Stack Handoffs (Optional)

- **Core peers:** `evidence-review`, `spec-tdd`, `harness-gating`, `proof-pruning`, `software-design`, `system-architect`.
- **Stack packs (1 slot/worker; manifest fallback):** Pick one from `stack-typescript`, `stack-python`, `stack-go`, `stack-postgres-data`, `stack-web-ui`, `stack-rust`, `stack-c-cpp` (its `references/v0-toolchain.md`); open a separate slice returning its receipt for `stack-postgres-data`'s `references/migrations-rls.md` or `stack-web-ui`'s `references/a11y-rendering.md`.

## Done When

1. **Edit batch:** Regular-file baselines untouched; Verify #1/#2 SHA-bound; fresh `pass3-gate-receipt.json` (`mode: "untangle"`, `0` blocking `UNVERIFIED_RUNTIME` probes) passed at merge candidate; gate exits `0`; `route_queue[]` surfaced for `H1`.
2. **No-op / route-only:** `mode: "diagnostic_noop"` pins `base_branch`/`diagnostic_start_sha` on a clean worktree (`0` edits) and exits `0`.
