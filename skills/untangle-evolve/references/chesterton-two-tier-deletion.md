# Chesterton's Fence Two-Tier Deletion, Immutable Baselines, and Parity

Compiling refactorings silently alter behavior far more often than test suites catch, and static reachability misses dynamic/external callers. Separate **migrating callers**, **verifying parity**, **deleting retired paths**, and **independent preservation review**.

## 1. Fixed Closed-Loop Order (Curing Delete-Before-Verify)

Every refactor batch MUST preserve strict commit and receipt causality enforced by `scripts/untangle-transition-gate.mjs`:

1. **`characterization_baseline_sha`:** Standalone commit adding behavior-coupled characterization tests before any production edit.
2. **`step1_migrate_sha` (`Migrate`):** Introduce the canonical owner and switch callers while keeping the retired path intact.
3. **`step2_verify_after_migrate` (`Verify #1`):** Run build, tests (`executed_tests >= 1`, `exit_code === 0`), coverage floor, and read-only baseline lock (`baseline_tests_untouched === true`).
4. **`step3_delete_sha` (`Delete`):** Remove retired paths in a **separate commit** after Verify #1 passes (`step1_migrate_sha` must strictly precede `step3_delete_sha` whenever `chesterton_deletions[]` is non-empty).
5. **`step4_verify_after_delete` (`Verify #2`):** Re-run the full verification floor (`exit_code === 0`, `executed_tests >= 1`, `baseline_tests_untouched === true`, `coverage_delta_pp >= -max_allowed_coverage_drop_pp`).
6. **`step5_sha_locked_review` (`Phase 4`):** Fresh-context independent review pinned strictly to `reviewed_sha === step3_delete_sha`.

## 2. Immutable Characterization Baselines & Behavioral Parity

Before modifying legacy production code, lock observable behavior against regressions:
- **Independent oracle derivation:** Derive expected inputs, boundary cases, and error codes from specs, contracts, and callers — never by reading the buggy implementation's internals (load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed).
- **Read-only baseline lock:** List baseline test files in `locked_baseline_test_paths[]`. Keep them unmodified across refactor commits (`scripts/untangle-transition-gate.mjs` fails with `exit 13` if any locked file changes in `<base>..<step3_delete_sha>`; if `harness-gating` is installed, also pass `--lock-tests-from` to its `scripts/harness-gate.mjs`).
- **`FreshBrew` coverage-drop floor:** Keep `coverage_delta_pp >= -2.5` (hard ceiling `-5.0` pp). Drops larger than `2.5 pp` signal unexercised migrated paths or weakened test assertions.
- **Equivalence verification on complex logic:** When refactoring non-trivial algorithms, parsers, pricing, or state machines where compiling edits can silently diverge, pair locked baselines with property/differential fuzzing (load `spec-tdd`'s `references/pbt-fuzz-metamorphic.md` if installed) or diff-scoped mutation testing (load `proof-pruning`'s `references/diff-mutation-audit.md` if installed).

## 3. Chesterton's Fence Two-Tier Deletion Policy

Static dead-code scanners miss reflection, dependency injection, dynamic routing, webhooks, feature flags, and external callers. Classify every deletion in `batch.chesterton_deletions[]`:

| Tier | Applies To | Required Proof Before Merge |
| :--- | :--- | :--- |
| **`tier1_private`** | Strictly private, unexported local helper, branch, or internal file with zero static, string, config, template, or reflection references. | Migrate all callers -> green Verify #1 -> delete in `step3_delete_sha` -> green Verify #2. |
| **`tier2_telemetry_proven`** | Exported symbol, public API/route, webhook, DI/reflection target, feature flag, or incident workaround with proven zero runtime usage. | `git_blame_checked: true` (inspect `git blame`, ADRs, incident tickets) **AND** non-empty `telemetry_proof_ref` (runtime metric/log query proving zero hits over the observation window). |
| **`tier2_quarantined`** | Any Tier-2 surface whose runtime silence is **unproven**. | `git_blame_checked: true`, keep code quarantined behind deprecation/instrumentation telemetry + expiry date, add its path to `--quarantine-allowlist <json>`, and queue owner cutover in `route_queue[]` (`tier2_unproven_deletion`). |

`scripts/untangle-transition-gate.mjs` blocks (`exit 13`) any `tier2_*` entry missing `git_blame_checked: true` or lacking either `tier2_quarantined` status or `tier2_telemetry_proven` with a non-empty `telemetry_proof_ref`.

## 4. Stage-1 Migration Completeness & Independent Preservation (`Law T4`)

- **Defeat copy-paste bypasses (`exit 14`):** Run `scripts/untangle-transition-gate.mjs` with `--check-legacy-pattern <symbol-or-/regex/flags>` for every retired symbol, helper, or legacy paradigm. Tracked files outside `--quarantine-allowlist` must contain zero residual references.
- **Comments and opt-in test cleanup go last:** Preserve high-signal "why" comments (invariants, incident workarounds, protocol quirks) during structural moves. Execute any test-suite pruning or seam removal last in a **separate audited commit** (load `proof-pruning`'s `references/campaign-playbook.md` if installed).
- **Mandatory fresh-context Deletion Preservation Review (`Law T4`):** The editing agent never self-approves deletions. Hand `step3_delete_sha` to a fresh-context reviewer via `evidence-review`'s `references/pass3-refutation-and-preservation.md` and its `scripts/pass3-verify-gate.mjs` (`--mode untangle`) if installed *(fallback: clean-reset session inspecting every deleted symbol, branch, error handler, auth guard, lookalike boundary test, and comment against live contracts)*. Restore any `RESCUE_REQUIRED` item before merge.

**Done when:** Every deleted item has a valid Tier-1 or Tier-2 Chesterton receipt, `--check-legacy-pattern` reports `0` unquarantined hits, locked baseline tests stayed untouched within the `FreshBrew` coverage floor, and fresh-context Phase 4 preservation review passed at `step3_delete_sha`.
