# Trunk-Based PR Batches, Queues, and `untangle-ledger.json`

Prevent merge-conflict rot, semantic regressions, review-queue saturation, and unbounded refactoring loops by shipping small, continuously rebased trunk PR batches tracked on disk — and cleanly separating zero-edit diagnostic runs from modifying batches.

## 1. Short-Lived Trunk-Based PR Batch Discipline

Never refactor a repository in one sweeping branch or long-lived multi-round worktree:
- **1 bounded hotspot slice = 1 short-lived worktree -> 1 atomic PR:** Create a dedicated worktree branched from `base_branch`, complete Phases 2–4 for that single slice, rebase cleanly onto `base_branch` before final review, and merge before starting dependent slices.
- **Hard anti-rot caps (enforced by `scripts/untangle-transition-gate.mjs` `exit 15`):**
  - `stop_budget.max_diff_loc_per_pr` (default `400` changed lines across `<base>..<candidate>`; local operational default, configurable per repo).
  - `stop_budget.max_branch_age_hours` (default `24` hours from `batch.created_at_utc`).
  - `stop_budget.max_open_prs` (default `3` concurrent unmerged refactor PRs; treat `current_open_prs` as a point-in-time observation and serialize or re-check right before merge when parallel workers run).
  - `stop_budget.max_batches` (optional ceiling enforced mechanically against `pr_batches.length`) and per-slice exploration turn caps (`<= 10–15` turns): stop cleanly and record `stop_budget.stop_reason` when a budget cap is hit.

## 2. `Apply` vs `Route` Queue Discipline (`H1` Non-Blocking Escalation)

Keep autonomous refactoring moving on safe mechanical slices without overstepping owner authority:
- **`apply_queue[]` (Autonomous execution):** Mechanical connascence fixes inside one bounded context, private dead-code removal (`tier1_private`), and agreed additive Expand stages. Each task records `bounded_context`, `diagnostic_bucket`, `options_compared[]`, `chosen_option`, `deletion_test_passed`, and `l1_l2_invariants_checked[]`.
- **`route_queue[]` (Human `H1` decision queue):** Log any task requiring owner authority under one of five canonical reasons:
  - `breaking_external_contract` (public API/wire/SDK/ABI/DDL break or sunset/brownout approval)
  - `product_ambiguity` (underspecified user-visible edge behavior or spec vs observed legacy discrepancy)
  - `irreversible_migration` (destructive data/storage contract step or non-disposable pre-release data)
  - `cross_team_boundary` (new or moved bounded-context ownership)
  - `tier2_unproven_deletion` (exported/dynamic/flag symbol lacking qualified runtime silence proof)
- Include a concrete `recommended_option` and set `blocking_other_apply_tasks: false` whenever independent `apply_queue[]` slices can safely proceed in parallel.

## 3. Parallel Worktree Hygiene, Pass 3 Handoff, & Helper Path Resolution

- **Disjoint write boundaries:** Assign each concurrent author its own isolated worktree and non-overlapping file paths. Never let two authors edit the same module or shared ledger concurrently.
- **Serialized heavy verification (`Law T7`):** Parallelize read-only diagnosis freely, but serialize compiles, DB integration suites, and browser E2E behind an atomic OS lock via `harness-gating`'s `scripts/harness-gate.mjs` (`--heavy-slot`) if installed *(fallback: run heavy suites sequentially one worktree at a time)*.
- **Git hook env hygiene (`GF-07`):** Strip `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, and `GIT_COMMON_DIR` before spawning git subprocesses from hooks or wrappers so linked worktrees are never corrupted.
- **Separate Phase 0 diagnosis from Phase 4 Pass 3 review (`H7`):** Never reuse Phase 0 Pass 0 artifacts (pinned to the pre-refactor `HEAD`) for Phase 4 review. Keep Phase 0 diagnosis in `.scratch/<run-id>/phase0-diag/`, then create a **fresh** `.scratch/<run-id>/phase4-review/` at the exact merge candidate SHA, run `evidence-review`'s `scripts/pass0-ledger.mjs` + Pass 2/3 review + its `scripts/pass3-verify-gate.mjs --mode untangle --repo <target-repo> --format json > .scratch/<run-id>/phase4-review/pass3-receipt.json`, and import it via `--pass3-receipt`.
- **Resolve installed skill path and target repo separately:** Never assume the skill directory and consumer repository share `cwd`. Invoke `<untangle-skill-dir>/scripts/untangle-transition-gate.mjs` with explicit `--repo <target-repo>` and absolute/resolved `--ledger` and `--pass3-receipt` paths.
- **Zero prose-summary telephone game:** Every handoff reads `.scratch/<run-id>/untangle-ledger.json`, Pass 3 JSON receipts, and raw source files directly.

## 4. `untangle-ledger.json` Contract, `diagnostic_noop`, & Gate Exits

Store the ledger inside gitignored `.scratch/<run-id>/untangle-ledger.json` (`git check-ignore -q .scratch`, or OS temp dir fallback). Both Git **SHA-1 (40-hex)** and **SHA-256 (64-hex)** object formats are auto-detected via `git rev-parse --show-object-format`:

```json
{
  "schema_version": "1.0",
  "artifact_type": "untangle-ledger",
  "mode": "edit",
  "release_status": "pre-release",
  "base_branch": "main",
  "characterization_baseline_sha": "<commit-sha-sha1-or-sha256>",
  "characterization_baseline_tree": "<tree-oid>",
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
      "step1_migrate_sha": "<commit-sha>",
      "step2_verify_after_migrate": {
        "tested_sha": "<same-as-step1_migrate_sha>", "tested_tree_oid": "<tree-oid>",
        "baseline_tree_oid": "<baseline-tree-oid>",
        "exit_code": 0, "executed_tests": 12, "coverage_delta_pp": 0.2, "baseline_tests_untouched": true
      },
      "step3_delete_sha": "<commit-sha>",
      "step4_verify_after_delete": {
        "tested_sha": "<same-as-candidate_or_step3_delete_sha>", "tested_tree_oid": "<tree-oid>",
        "baseline_tree_oid": "<baseline-tree-oid>",
        "exit_code": 0, "executed_tests": 12, "coverage_delta_pp": 0.3, "baseline_tests_untouched": true
      },
      "step5_sha_locked_review": {
        "reviewed_sha": "<same-as-candidate_or_step3_delete_sha>",
        "migration_completeness_passed": true, "deletion_preservation_passed": true, "non_functional_gates_passed": true
      }
    }
  }]
}
```

- **Optional fields for specific workflows:**
  - `loop_receipts.candidate_sha`: set when an opt-in post-delete pruning or rescue commit follows `step3_delete_sha` (requires `step3_delete_sha` ancestor of `candidate_sha`, Verify #2 + Pass 3 review bound to `candidate_sha`, and `candidate_sha === HEAD` / `--candidate-sha`).
  - `contract_proof`: required on `released` `contract` batches (`{ "expand_batch_id": "BATCH-00", "switch_verified": true, "drain_completed": true, "deployment_proof_ref": "..." }`).
  - `pass3_receipt` (inline object) or `--pass3-receipt <path>`: imports `pass3-verify-gate.mjs` output directly, verifying `head_sha`/`head_tree_oid`, `status === "PASS"`, `blocking_findings === 0`, `preservation_passed !== false`, and `0` unresolved blocking `unverified_runtime_probes`.
- **Zero-edit / `DEFERRED_COLD` / route-only completion (`mode: "diagnostic_noop"`):** Set top-level `"mode": "diagnostic_noop"`, `"pr_batches": []`, and non-empty `"diagnostic_reason"` (or `deferred_cold_paths[]` / `route_queue[]`), then run the gate without `--batch` (or use a batch with `"mode": "diagnostic_noop"` and zero diff). Exits `0` without fabricated commits; fails `exit 13` if any edits exist.

```bash
node <untangle-skill-dir>/scripts/untangle-transition-gate.mjs \
  --repo <target-repo> \
  --ledger <target-repo>/.scratch/<run-id>/untangle-ledger.json \
  --batch <BATCH-ID> \
  --candidate-sha <merge-candidate-sha> \
  --pass3-receipt <target-repo>/.scratch/<run-id>/phase4-review/pass3-receipt.json \
  --check-legacy-pattern "<symbol>" --format json
```
*(Omit `--candidate-sha` to bind to live `HEAD`; pass `--allow-historical-sha` only for explicit historical audits; pass `--include-docs` to include historical changelogs/ADRs in the legacy scan.)*

| Exit | Meaning | Required Remediation |
| :---: | :--- | :--- |
| **`0`** | `PASS` — All Untangle v2 invariants (or `diagnostic_noop` checks) satisfied | Open/merge PR batch and surface `route_queue[]` |
| **`1`** | Unexpected runtime or git execution error | Inspect `stderr`, verify git repository/object integrity, and re-run |
| **`2`** | Invalid CLI args, regex, allowlist, `max_allowed_coverage_drop_pp > 5.0`, or schema/batch lookup | Fix CLI flags, JSON schema, or `--batch` ID |
| **`3`** | Git SHA/OID, tree, candidate/`HEAD`, Pass 3 SHA, verify-receipt SHA, or ancestry mismatch | Re-verify and re-review the current merge candidate (or pass `--allow-historical-sha` for historical audits) |
| **`13`** | Missing baseline/locked tests, edited/intermediate-tampered baseline, Verify #1/#2/Pass 3 failure, missing quarantine path, undeclared deletion, `delete_before_verify1`, `released` DDL/API `in_place_prerelease`, unproved `released` `contract`, or unproven Tier-2 deletion | Restore locked baseline, bind Verify #1/#2 + Pass 3 receipt, keep quarantined paths on disk, declare deletions, or supply Expand-Contract / `contract_proof` |
| **`14`** | Residual legacy symbol found outside `--quarantine-allowlist` and historical docs | Finish migrating remaining callers or quarantine explicitly |
| **`15`** | Diff LOC, branch age, open-PR, or `max_batches` cap exceeded | Split batch, rebase/re-scope, or merge open PRs first |

**Done when:** Batch diff, age, batch-count, and open-PR caps stay inside `stop_budget`, `route_queue[]` separates `H1` escalations from `apply_queue[]`, Pass 3 review ran in a fresh candidate-pinned directory, and `scripts/untangle-transition-gate.mjs` exits `0`.
