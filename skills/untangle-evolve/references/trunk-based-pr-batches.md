# Trunk-Based PR Batches, Queues, and `untangle-ledger.json`

Prevent merge-conflict rot, semantic regressions, review-queue saturation, and unbounded refactoring loops by shipping small, continuously rebased trunk PR batches tracked on disk.

## 1. Short-Lived Trunk-Based PR Batch Discipline

Never refactor a repository in one sweeping branch or long-lived multi-round worktree:
- **1 bounded hotspot slice = 1 short-lived worktree -> 1 atomic PR:** Create a dedicated worktree branched from `base_branch`, complete Phases 2–4 for that single slice, rebase cleanly onto `base_branch` before final review, and merge before starting dependent slices.
- **Hard anti-rot caps (enforced by `scripts/untangle-transition-gate.mjs` `exit 15`):**
  - `stop_budget.max_diff_loc_per_pr` (default `400` changed lines from `<base>..<step3_delete_sha>`).
  - `stop_budget.max_branch_age_hours` (default `24` hours from `batch.created_at_utc`).
  - `stop_budget.max_open_prs` (default `3` concurrent unmerged refactor PRs so human review capacity never bottlenecks).
  - `stop_budget.max_batches` and per-slice exploration turn caps (`<= 10–15` turns): stop cleanly and record `stop_budget.stop_reason` when a budget cap is hit rather than grinding past diminishing returns.

## 2. `Apply` vs `Route` Queue Discipline (`H1` Non-Blocking Escalation)

Keep autonomous refactoring moving on safe mechanical slices without overstepping owner authority:
- **`apply_queue[]` (Autonomous execution):** Mechanical connascence fixes inside one bounded context, private dead-code removal (`tier1_private`), and agreed additive Expand stages. Each task records `bounded_context`, `diagnostic_bucket`, `options_compared[]`, `chosen_option`, `deletion_test_passed`, and `l1_l2_invariants_checked[]`.
- **`route_queue[]` (Human `H1` decision queue):** Log any task requiring owner authority under one of five canonical reasons:
  - `breaking_external_contract` (public API/wire/SDK/DDL break or sunset date approval)
  - `product_ambiguity` (underspecified user-visible edge behavior)
  - `irreversible_migration` (destructive data/storage contract step)
  - `cross_team_boundary` (new or moved bounded-context ownership)
  - `tier2_unproven_deletion` (exported/dynamic/flag symbol lacking runtime silence proof)
- Include a concrete `recommended_option` and set `blocking_other_apply_tasks: false` whenever independent `apply_queue[]` slices can safely proceed in parallel.

## 3. Parallel Worktree Hygiene & Serialized Heavy Slots

- **Disjoint write boundaries:** When multiple authors work concurrently, assign each worker its own isolated worktree and non-overlapping file paths. Never let two authors edit the same module or shared ledger concurrently.
- **Serialized heavy verification (`Law T7`):** Parallelize read-only diagnosis freely, but serialize compiles, DB integration suites, and browser E2E behind an atomic OS lock via `harness-gating`'s `scripts/harness-gate.mjs` (`--heavy-slot`) if installed *(fallback: run heavy suites sequentially one worktree at a time)*.
- **Git hook env hygiene (`GF-07`):** Strip `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, and `GIT_COMMON_DIR` before spawning git subprocesses from hooks or wrappers so linked worktrees are never corrupted.
- **Zero prose-summary telephone game:** Never pass natural-language summaries between diagnosis, implementation, and review agents; every handoff reads `.scratch/<run-id>/untangle-ledger.json` and raw source files directly.

## 4. `untangle-ledger.json` Contract & Transition Gate Exits

Store the ledger inside gitignored `.scratch/<run-id>/untangle-ledger.json` (`git check-ignore -q .scratch`, or OS temp dir fallback):

```json
{
  "schema_version": "1.0",
  "artifact_type": "untangle-ledger",
  "release_status": "pre-release",
  "base_branch": "main",
  "characterization_baseline_sha": "<40-char-sha>",
  "characterization_baseline_tree": "<40-char-tree-oid>",
  "locked_baseline_test_paths": ["test/characterization/pricing.test.js"],
  "max_allowed_coverage_drop_pp": 2.5,
  "stop_budget": {
    "max_open_prs": 3, "current_open_prs": 1,
    "max_batches": 5, "max_diff_loc_per_pr": 400, "max_branch_age_hours": 24
  },
  "pr_batches": [{
    "batch_id": "BATCH-01", "created_at_utc": "2026-12-07T16:30:00Z",
    "expand_contract_stage": "in_place_prerelease",
    "chesterton_deletions": [{
      "symbol": "legacyCalcFee", "path": "src/pricing/legacy.js",
      "tier": "tier1_private", "git_blame_checked": true, "telemetry_proof_ref": null
    }],
    "loop_receipts": {
      "step1_migrate_sha": "<sha>",
      "step2_verify_after_migrate": { "exit_code": 0, "executed_tests": 12, "coverage_delta_pp": 0.2, "baseline_tests_untouched": true },
      "step3_delete_sha": "<sha>",
      "step4_verify_after_delete": { "exit_code": 0, "executed_tests": 12, "coverage_delta_pp": 0.3, "baseline_tests_untouched": true },
      "step5_sha_locked_review": {
        "reviewed_sha": "<same-as-step3_delete_sha>",
        "migration_completeness_passed": true, "deletion_preservation_passed": true, "non_functional_gates_passed": true
      }
    }
  }]
}
```

| Exit | Meaning | Required Remediation |
| :---: | :--- | :--- |
| **`0`** | `PASS` — All Untangle v2 invariants satisfied | Open/merge PR batch and surface `route_queue[]` |
| **`1`** | Unexpected runtime or git execution error | Inspect `stderr`, verify git repository/object integrity, and re-run |
| **`2`** | Invalid CLI args, regex, allowlist, or schema/batch lookup | Fix CLI flags, JSON schema, or `--batch` ID |
| **`3`** | Git SHA, tree, or ancestry mismatch (or inverted loop order) | Re-run from valid baseline -> migrate -> delete -> review SHA |
| **`13`** | Failed Verify #1/#2, coverage drop, edited baseline, `released` DDL/API `in_place_prerelease`, or unproven Tier-2 deletion | Restore locked baseline, pass Verify #1/#2, switch to Expand-Contract, or quarantine Tier-2 item |
| **`14`** | Residual legacy symbol found outside `--quarantine-allowlist` | Finish migrating remaining callers or quarantine explicitly |
| **`15`** | Diff LOC, branch age, or open-PR cap exceeded | Split batch, rebase/re-scope, or merge open PRs first |

**Done when:** Batch diff, age, and open-PR counts stay inside `stop_budget`, `route_queue[]` cleanly separates `H1` escalations from `apply_queue[]`, and `scripts/untangle-transition-gate.mjs` exits `0`.
