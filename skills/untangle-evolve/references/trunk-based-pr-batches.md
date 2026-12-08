# Trunk-Based PR Batches, Queues, and `untangle-ledger.json`

Prevent merge-conflict rot, semantic regressions, review-queue saturation, and unbounded refactoring loops by shipping small, continuously rebased trunk PR batches tracked on disk — and cleanly separating zero-edit diagnostic runs from modifying batches.

## 1. Short-Lived Trunk-Based PR Batch Discipline

Never refactor a repository in one sweeping branch or long-lived multi-round worktree:
- **1 bounded hotspot slice = 1 short-lived worktree -> 1 atomic PR:** Create a dedicated worktree branched from `base_branch`, complete Phases 2–4 for that single slice (fresh-context Phase 4 review is mandatory at **all** repository sizes — never skip it on small repos), rebase cleanly onto `base_branch` before final review, and merge before starting dependent slices.
- **Hard anti-rot caps (configurable local operational defaults, enforced by `scripts/untangle-transition-gate.mjs` `exit 15` cumulatively across `merge-base(base_branch, candidate)..candidate`):**
  - `stop_budget.max_diff_loc_per_pr` (default `400` effective changed lines; **pure-deletion exemption:** whole-file deletions and pure-deletion batches with `added_loc === 0` are excluded from `effective_diff_loc` so atomic `Delete` / `contract` batches retiring large legacy files are not penalized; optional `stop_budget.max_deleted_loc_per_pr` caps deleted lines if needed).
  - `stop_budget.max_files_changed` (default `25` changed files per PR batch, blocking high-entropy cross-repo scatter even when LOC is small).
  - `stop_budget.max_branch_age_hours` (default `24` hours from `batch.created_at_utc`).
  - `stop_budget.max_open_prs` (default `3` concurrent unmerged refactor PRs; the gate enforces `Math.max(stop_budget.current_open_prs, open_batches_in_ledger)` so self-reported lower counts cannot override actual open batches in `pr_batches[]`; re-check right before merge when parallel workers run).
  - `stop_budget.max_batches` (optional ceiling enforced mechanically against `pr_batches.length`) and per-slice exploration turn caps (local defaults: `<= 10–15` turns): stop cleanly and record `stop_budget.stop_reason` when a budget cap is hit.

## 2. `Apply` vs `Route` Queue Discipline (`H1` Non-Blocking Escalation)

Keep autonomous refactoring moving on safe mechanical slices without overstepping owner authority:
- **`apply_queue[]` (Autonomous execution):** Mechanical connascence fixes inside one bounded context, private dead-code removal (`tier1_private`), and agreed additive Expand stages. Each task records `bounded_context`, `diagnostic_bucket`, `options_compared[]`, `chosen_option`, `deletion_test_passed`, and `l1_l2_invariants_checked[]`.
- **`route_queue[]` (Human `H1` decision queue):** Log any task requiring owner authority under one of five canonical reasons:
  - `breaking_external_contract` (public API/wire/SDK/ABI/DDL break or sunset/brownout approval)
  - `product_ambiguity` (underspecified user-visible edge behavior or spec vs observed legacy discrepancy)
  - `irreversible_migration` (destructive data/storage contract step, unclassifiable SQL needing human DBA judgment, or non-disposable pre-release data)
  - `cross_team_boundary` (new or moved bounded-context ownership)
  - `tier2_unproven_deletion` (exported/dynamic/flag symbol lacking qualified runtime silence proof)
- Include a concrete `recommended_option` and set `blocking_other_apply_tasks: false` whenever independent `apply_queue[]` slices can safely proceed in parallel.

## 3. Parallel Worktree Hygiene, Pass 3 Handoff, & Helper Path Resolution

- **Disjoint write boundaries:** Assign each concurrent author its own isolated worktree and non-overlapping file paths. Never let two authors edit the same module or shared ledger concurrently.
- **Serialized heavy verification (`Law T7`):** Parallelize read-only diagnosis freely, but serialize compiles, DB integration suites, and browser E2E behind an atomic OS lock via `harness-gating`'s `scripts/harness-gate.mjs` (`--heavy-slot`) if installed *(fallback: run heavy suites sequentially one worktree at a time)*.
- **Git hook env hygiene (`GF-07`):** Clear Git's repository-local environment variables (per `git rev-parse --local-env-vars`, including `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_COMMON_DIR`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`, and `GIT_CONFIG*`) before spawning git subprocesses against a target worktree so object resolution targets the intended repository.
- **Separate Phase 0 diagnosis from Phase 4 Pass 3 review (`H7`):** Never reuse Phase 0 Pass 0 artifacts (pinned to pre-refactor `HEAD`) for Phase 4 review. Keep Phase 0 diagnosis in `.scratch/<run-id>/phase0-diag/`, then create a **fresh** `.scratch/<run-id>/phase4-review/` at the exact merge candidate SHA (after any same-PR Phase 5 edits), run `evidence-review`'s `scripts/pass0-ledger.mjs --repo <repo> --base <base-sha> --out-dir <repo>/.scratch/<run-id>/phase4-review` + Pass 2/3 review + its `scripts/pass3-verify-gate.mjs`:
  ```bash
  node <evidence-review-skill-dir>/scripts/pass3-verify-gate.mjs --run-dir <repo>/.scratch/<run-id>/phase4-review --repo <repo> --mode untangle --base <base-sha> --expected-delete-sha <candidate-sha> --format json
  ```
  Consume `<repo>/.scratch/<run-id>/phase4-review/pass3-gate-receipt.json` directly via `--pass3-receipt` (never redirect stdout over the receipt!).
- **Resolve installed skill path and target repo separately:** Never assume the skill directory and consumer repository share `cwd`. Invoke `<untangle-skill-dir>/scripts/untangle-transition-gate.mjs` with explicit `--repo <target-repo>` and absolute/resolved `--ledger` and `--pass3-receipt` paths.
- **Zero prose-summary telephone game:** Every handoff reads `.scratch/<run-id>/untangle-ledger.json`, `pass3-gate-receipt.json`, and raw source files directly.

## 4. `untangle-ledger.json` Contract, `diagnostic_noop`, & Gate Exits

Store the ledger inside gitignored `.scratch/<run-id>/untangle-ledger.json` (`git check-ignore -q .scratch`, or OS temp dir fallback). Both Git **SHA-1 (40-hex)** and **SHA-256 (64-hex)** object formats (including abbreviated commit SHAs and tree OIDs) are resolved via Git:

```json
{
  "schema_version": "1.0",
  "artifact_type": "untangle-ledger",
  "mode": "edit",
  "release_status": "pre-release",
  "release_status_source": "AGENTS.md#L7",
  "policy_source": "origin/main",
  "base_branch": "main",
  "diagnostic_start_sha": "<intake-head-sha>",
  "characterization_baseline_sha": "<commit-sha-sha1-or-sha256>",
  "characterization_baseline_tree": "<tree-oid>",
  "locked_baseline_test_paths": ["test/characterization/pricing.test.js"],
  "max_allowed_coverage_drop_pp": 2.5,
  "apply_queue": [{
    "task_id": "UT-01", "bounded_context": "pricing", "diagnostic_bucket": "hidden_link",
    "options_compared": ["canonical-domain-owner", "shared-cross-context-util"],
    "chosen_option": "canonical-domain-owner", "deletion_test_passed": true,
    "l1_l2_invariants_checked": ["idempotency-key", "retry-attempt-budget"]
  }],
  "route_queue": [],
  "stop_budget": {
    "max_open_prs": 3, "current_open_prs": 1, "max_batches": 5,
    "max_diff_loc_per_pr": 400, "max_files_changed": 25, "max_branch_age_hours": 24
  },
  "pr_batches": [{
    "batch_id": "BATCH-01", "transition_id": "TR-PRICING-01",
    "created_at_utc": "2026-12-07T16:30:00Z",
    "expand_contract_stage": "in_place_prerelease", "pr_status": "OPEN",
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
      },
      "step6_ci_fitness_ratchet": { "rule_id": "pricing-boundary", "red_green_crossing_proved": true }
    }
  }]
}
```

- **Optional fields & fail-closed contracts:**
  - `base_branch` & `release_status`: `base_branch` is mandatory on every `mode: "edit"` batch (`exit 2` if omitted; never falls back `prDiffBaseSha` to `characterization_baseline_sha`). The gate resolves canonical `release_status` from `origin/<base>:AGENTS.md` (local `<base>:AGENTS.md` fallback when no remote exists; default `released`) and fails closed (`exit 13`) on any mismatch with `ledger.release_status` or `pass3-gate-receipt.json#release_status`.
  - `loop_receipts.candidate_sha`: set when an opt-in post-delete pruning, rescue, or same-PR Phase 5 commit follows `step3_delete_sha` (requires `step3_delete_sha` ancestor of `candidate_sha`, Verify #2 + Pass 3 review bound to `candidate_sha`, and `candidate_sha === HEAD` / `--candidate-sha`).
  - `phase4_proof`: required on `released` (or explicitly promised) Phase 4 batches: `relax_legacy_constraints` requires `transition_id`, `backfill_verified: true`, `switch_verified: true`, and a production `deployment_proof_ref` with merged `expand_sha`; `stop_legacy_writes` additionally requires `legacy_constraints_relaxed: true` (or `legacy_constraints_na_reason`), `legacy_writers_stopped: true`, and non-empty `rollback_point_of_no_return`.
  - `contract_proof`: required on `released` (or explicitly promised) `contract` batches: `{ "transition_id": "TR-...", "expand_batch_id": "BATCH-00", "switch_verified": true, "drain_completed": true, "deployment_proof_ref": "<path-to-deploy-receipt.json>" }` where `expand_batch_id` (when given) resolves to a `MERGED` prior batch for the same `transition_id` and `deployment_proof_ref` resolves to a JSON receipt tying `transition_id`, `expand_sha` strictly merged into `base_branch` (`isAncestor(expand_sha, merge-base)`), explicit **production** `target_environment` (staging-only receipts fail closed), timestamps, and measured `switch_observation` / `drain_observation`.
  - `migration_judgment_ref`: explicit human DBA review reference required when `released` `expand`/`backfill`/`switch` contains `ENABLE ROW LEVEL SECURITY` or unclassifiable procedural SQL (e.g., `DO $$ ... $$`).
  - `pass3_receipt` (inline object) or `--pass3-receipt <path>`: **mandatory on all `mode: "edit"` batches** (`diagnostic_noop` remains independent of Pass 3), requiring `artifact_type === "pass3-gate-receipt"`, `mode === "untangle"`, `refuter_context_isolated === true`, matching `release_status`, matching `head_sha`/`head_tree_oid` (and `base_sha`/`merge_base_sha` when present), `status === "PASS"`, explicit non-negative integer `blocking_findings_count === 0`, `preservation_passed === true`, `non_functional_gates_passed === true` (or `NOT_RECORDED` paired with `step5_sha_locked_review.non_functional_gates_passed === true`), `migration_completeness_passed === true` (or attested in `step5_sha_locked_review`), and `0` blocking `unverified_runtime_probes` (`blocking === false` is advisory; `blocking === true` or missing `blocking` fails closed). Any `step5_sha_locked_review` with `review_status: "PENDING_INDEPENDENT_REVIEW"` fails closed (`exit 13`).
- **Zero-edit / `DEFERRED_COLD` / route-only completion (`mode: "diagnostic_noop"`):** Set top-level `"mode": "diagnostic_noop"`, `"pr_batches": []`, `"base_branch"` and/or `"diagnostic_start_sha"`, and non-empty `"diagnostic_reason"` (or `deferred_cold_paths[]` / `route_queue[]`), then run the gate without `--batch` (or use a batch with `"mode": "diagnostic_noop"`). Exits `0` only when `HEAD === start/base`, `git diff` is empty, and `git status --porcelain` is clean outside `.scratch/`; fails closed (`exit 13`) if any edits exist or base/start revision is omitted.

```bash
node <untangle-skill-dir>/scripts/untangle-transition-gate.mjs \
  --repo <target-repo> \
  --ledger <target-repo>/.scratch/<run-id>/untangle-ledger.json \
  --batch <BATCH-ID> \
  --candidate-sha <merge-candidate-sha> \
  --pass3-receipt <target-repo>/.scratch/<run-id>/phase4-review/pass3-gate-receipt.json \
  --check-legacy-pattern "<symbol>" --format json
```
*(Omit `--candidate-sha` to bind to live `HEAD`; pass `--allow-historical-sha` only for explicit historical audits; pass `--include-docs` to scan historical changelogs/ADRs; pass `--fail-on-truncated` to fail exit `14` on regex lines > `16,384` chars.)*

| Exit | Meaning | Required Remediation |
| :---: | :--- | :--- |
| **`0`** | `PASS` — All Untangle v2 invariants (or clean `diagnostic_noop` checks) satisfied | Open/merge PR batch and surface `route_queue[]` |
| **`1`** | Unexpected runtime or git execution error | Inspect `stderr`, verify git repository/object integrity, and re-run |
| **`2`** | Invalid CLI args, regex (ReDoS / `v` flag / inline modifier), allowlist/deletion path, `max_allowed_coverage_drop_pp > 5.0`, or schema/batch lookup | Fix CLI flags, JSON schema, or `--batch` ID |
| **`3`** | Git SHA/OID, tree, Pass 3 `base_sha`/`merge_base_sha`, candidate/`HEAD`, verify-receipt SHA, or ancestry mismatch | Re-verify and re-review the current merge candidate (or pass `--allow-historical-sha` for historical audits) |
| **`13`** | Dirty/edited or unpinned `diagnostic_noop`, baseline smuggling (`merge-base..baseline`), non-regular/symlink or tampered locked baseline, Verify #1/#2/Pass 3/blocking `UNVERIFIED_RUNTIME` probe/`PENDING_INDEPENDENT_REVIEW` failure, missing quarantine path, undeclared deletion/`git mv`, `delete_before_verify1`, `released` DDL/API `in_place_prerelease`, destructive DDL/contract removal or unclassifiable SQL in `expand`/`backfill`/`switch`, ungrounded `contract_proof`, or unproven Tier-2 deletion | Clean worktree/re-pin base, keep baseline tests-only & regular files, bind Verify #1/#2 + `mode: "untangle"` `pass3-gate-receipt.json`, keep quarantined paths on disk, declare deletions, supply grounded `contract_proof` or `migration_judgment_ref` |
| **`14`** | Residual legacy symbol found outside `--quarantine-allowlist` and historical docs (or truncated regex line under `--fail-on-truncated`) | Finish migrating remaining callers, quarantine explicitly, or use literal/native symbol check |
| **`15`** | Effective diff LOC, changed files (`max_files_changed`), branch age, open-PR (`Math.max`), or `max_batches` cap exceeded | Split batch, rebase/re-scope, or merge open PRs first |

**Done when:** Cumulative batch diff, changed files, age, batch-count, and open-PR caps stay inside `stop_budget`, `route_queue[]` separates `H1` escalations from `apply_queue[]`, Pass 3 review ran in a fresh candidate-pinned directory producing `pass3-gate-receipt.json`, and `scripts/untangle-transition-gate.mjs` exits `0`.
