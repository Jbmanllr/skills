# Subsystem Test-Pruning Campaign Playbook

Use this reference when pruning an entire module, package, or subsystem's test surface in one coordinated campaign. Complete each step's exit criterion before starting the next step.

Define `<skill-dir>` as the directory containing `proof-pruning`'s `SKILL.md`.

## 1. Pin Baseline, Capture `--base-report`, and Separate Failures

Record the pinned baseline commit SHA, `release_status` (`pre-release` vs. `released` from trusted `origin/<base>` `AGENTS.md`), current test and test-support line counts (separate from production LOC), and pass/fail state for every in-scope test file (including any orphan files found by `node <skill-dir>/scripts/seam-scan.mjs --root <target-repo> --config <runner-config>`).

- Capture a machine-readable baseline test report (`--base-report`, JUnit XML / CTRF JSON / `go test -json`) at the pinned SHA so `harness-gating`'s `scripts/floor-guard.mjs` can diff `BaseIDs \ HeadIDs` accurately after cutover.
- Place pre-existing baseline failures and flaky/intermittent tests in a dedicated list — never delete a failing test as "stale" or a flaky test as "redundant" until you diagnose its production or concurrency/order-dependent root cause.
- **Done when:** Every in-scope test file has a recorded baseline result, `--base-report` is saved, and `release_status` is pinned.

## 2. Partition into Production-Owner Lanes

Split the audit surface into **lanes aligned to production owner boundaries** (for example: auth, billing, persistence, transport, routing, shared harness, and E2E journeys), never by arbitrary filename prefixes. Include subsystem cases housed inside shared core packages and live/QA harness suites.

- **Done when:** Every in-scope test file belongs to exactly one owner lane.

## 3. Read-Only `R/F/C/D` Ledger per Lane

Assign each lane to a read-only auditor in a **fresh context window** (or run one lane per clean-reset sequential session when parallel subagents are unavailable). The auditor reads every assigned test in full — including parameterized tables — alongside production owners, callers, git history, and CI routing, and writes one mark per test declaration:

- **`R` (Retain):** Name the protected observable contract and the credible defect it catches (note file moves if relocated).
- **`F` (Fix):** Retain the contract but repair a weak, vacuous, or misleading assertion (such as a negative test that passes on an unrelated error).
- **`C` (Consolidate):** Name the specific stronger boundary keeper suite or shared table that absorbs the assertion *before* deletion.
- **`D` (Delete):** Name the remaining keeper proof or state why no independent contract exists.

Apply three mandatory ledger checks before approving any `C` or `D` mark:

- **Judge by assertions, never titles** (tests named for one invariant frequently assert the opposite or nothing at all).
- **`released` compatibility gate:** On `released` packages, never schedule exported test seams or N-1 compatibility tests for hard deletion without auditing external consumers and establishing deprecation/quarantine (`QUARANTINE_TIER2`).
- **Refactor-batch baseline lock & ratchet compliance:** Forbid pruning any path listed in `locked_baseline_test_paths[]` while an `untangle-evolve` batch is open (`--lock-tests-from <baseline-sha>`). When `harness-gating` is active, plan scoped `Quality-change(<ids>): <rationale>` commit trailers (enforced via branch rulesets / `CODEOWNERS`) for intentionally retired test IDs and opt into `FreshBrew` (`--max-drop-pp 2.5`) when dead-code or test-layer removal shrinks the denominator.

- **Done when:** Every declaration in every lane has an `R/F/C/D` mark, concrete evidence, and lock/release compatibility verified.

## 4. Layer Consolidation Plan per Lane

Treat the per-test ledger as input, not as a mechanical delete list. Run a second read-only pass across each lane to identify redundant **layers** (for example, mocked collaborator suites replaying logic already proven through a real transport or persistence boundary):

- Name the **keeper** suite per contract (preferring real transport/storage boundaries with contract fakes over mocked internals).
- List retired files, assertions to port into keepers, unlocked test-only production seams, and any ledger corrections.
- **Done when:** Every lane plan names retired files, keepers, carried assertions, and unlocked seams.

## 5. Lane-by-Lane Cutover and Isolation Check

Apply edits one lane at a time; serialize shared harness or fixture helper changes through a single owner to avoid merge churn.

- Port carried assertions into keepers *before* deleting retired suites.
- Remove every test-only production seam unlocked by the lane (flags, reset exports, test-only injection parameters), respecting `release_status`.
- Register relocated or newly un-orphaned suites in runner globs and CI routing, and never edit a checkout while a test runner is actively executing against it.
- **Order-dependence & state-setter verification:** After deletions, run surviving keepers both in **single-test isolation** AND in **shuffled/reversed execution order** to catch broken Order-Dependent (OD) State-Setters or Cleaners whose removal silently destabilized remaining keepers.
- **Done when:** Every lane plan is applied, keepers pass in normal, isolated, and shuffled/reversed runs, and `node <skill-dir>/scripts/seam-scan.mjs --root <target-repo> --config <runner-config>` exits `0` with `orphanCheckSkipped: false`.

## 6. Mandatory Fresh-Context Deletion Preservation Review (`Law T4`)

Commit the cutover diff first. Then hand off the **committed SHA** to strictly **READ-ONLY** independent reviewers in **fresh context windows** (one per boundary group; or clean-reset sequential read-only sessions when subagents are unavailable) using `evidence-review`'s `references/pass3-refutation-and-preservation.md` if installed:

1. **Intake & route at the committed SHA:** Run `evidence-review`'s `scripts/diff-intake-and-route.mjs --repo <target-repo> --base origin/<base> --head HEAD --out-dir <abs-out-dir> --format json`.
2. **Read-only audit (`deletion_preservation_audit[]`):** The fresh-context reviewer inspects every deleted or rewritten assertion, guard, and exported symbol against surviving keepers and production owners (checking lookalike boundary contracts like zero-decimal currencies, uncoupled defect classes, and unreachable assertions) and writes `refutation-report.json#deletion_preservation_audit[]` with one verdict per deletion: `SAFE_DELETE`, `QUARANTINE_TIER2`, or `RESCUE_REQUIRED`. The reviewer performs **zero repo edits**.
3. **Mechanical closure gate:** Run `evidence-review`'s `scripts/pass3-verify-gate.mjs --run-dir <abs-out-dir> --repo <target-repo> --mode pr --format json` (fails closed `exit 6` on any undeclared deletion, shallow `SAFE_DELETE`, or `RESCUE_REQUIRED`).
4. **Editing-lane rescues & mutant proof:** If the reviewer flags `RESCUE_REQUIRED` (or a contract gap), switch back to the **editing lane** to restore the assertion, seed one deliberate production mutation in an isolated copy (or with a pre-mutation snapshot) to confirm the restored keeper turns **RED**, restore the production file byte-for-byte, commit a new SHA, and re-run the SHA-locked read-only review.

*(Fallback when `evidence-review` is absent: perform the same read-only committed-SHA audit in a clean-reset session, log a manual deletion-preservation ledger, and execute rescues/mutant proofs strictly in the editing lane before re-checking.)*

- **Done when:** `pass3-verify-gate.mjs --mode pr` exits `0` with `preservation_passed: true` on the final committed SHA (or manual fallback receipt confirms every flagged gap is restored with a caught mutation or refuted with verbatim source evidence).

## 7. Repair Discovered Product Defects Separately

If a baseline failure or newly exposed orphan test reveals a real product defect, fix it at its production owner in a **separate commit** with both a failing control run (pre-fix) and a passing candidate run (post-fix) on the same harness. Log unrelated discrepancies as follow-up issues instead of mixing them into the pruning diff.

## 8. Reconcile, Check Orphans, and Hand Off

- Integrate upstream target-branch changes using the repository's branch policy (merge or rebase); if upstream edited a retired file, preserve the deletion and port the new regression contract into the keeper suite, then re-verify and re-review on the final committed SHA.
- Run the repository's unused-dependency, unused-file, and unused-export checks (pruned tests often orphan support helpers missed by narrow test runs), plus `harness-gating`'s `scripts/floor-guard.mjs` against `--base-report` when active.
- Report: baseline vs. final test/support LOC (production LOC separate), lanes and keepers, seams removed, preservation gaps rescued (with caught mutations), product defects fixed, and verification commands run.
