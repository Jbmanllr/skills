# Subsystem Test-Pruning Campaign Playbook

Use this reference when pruning an entire module, package, or subsystem's test surface in one coordinated campaign. Complete each step's exit criterion before starting the next step.

## 1. Pin Baseline and Separate Failures

Record the pinned baseline commit SHA, current test and test-support line counts (separate from production LOC), and pass/fail state for every in-scope test file (including any orphan files found by `node scripts/seam-scan.mjs`).

- Place pre-existing baseline failures in a dedicated list — never delete a failing test as "stale" until you prove whether the production owner has a live bug.
- **Done when:** Every in-scope test file has a recorded baseline result at the pinned SHA.

## 2. Partition into Production-Owner Lanes

Split the audit surface into **lanes aligned to production owner boundaries** (for example: auth, billing, persistence, transport, routing, shared harness, and E2E journeys), never by arbitrary filename prefixes. Include subsystem cases housed inside shared core packages and live/QA harness suites.

- **Done when:** Every in-scope test file belongs to exactly one owner lane.

## 3. Read-Only `R/F/C/D` Ledger per Lane

Assign each lane to a read-only auditor in a **fresh context window** (or run one lane per clean-reset sequential session when parallel subagents are unavailable). The auditor reads every assigned test in full — including parameterized tables — alongside production owners, callers, git history, and CI routing, and writes one mark per test declaration:

- **`R` (Retain):** Name the protected observable contract and the credible defect it catches (note file moves if relocated).
- **`F` (Fix):** Retain the contract but repair a weak, vacuous, or misleading assertion (such as a negative test that passes on an unrelated error).
- **`C` (Consolidate):** Name the specific stronger boundary keeper suite or shared table that absorbs the assertion *before* deletion.
- **`D` (Delete):** Name the remaining keeper proof or state why no independent contract exists.

Always judge a test by its assertions, never by its title (tests named for one invariant frequently assert the opposite or nothing at all).

- **Done when:** Every declaration in every lane has an `R/F/C/D` mark and a concrete evidence line.

## 4. Layer Consolidation Plan per Lane

Treat the per-test ledger as input, not as a mechanical delete list. Run a second read-only pass across each lane to identify redundant **layers** (for example, mocked collaborator suites replaying logic already proven through a real transport or persistence boundary):

- Name the **keeper** suite per contract (preferring real transport/storage boundaries with contract fakes over mocked internals).
- List retired files, assertions to port into keepers, unlocked test-only production seams, and any ledger corrections.
- **Done when:** Every lane plan names retired files, keepers, carried assertions, and unlocked seams.

## 5. Lane-by-Lane Cutover

Apply edits one lane at a time; serialize shared harness or fixture helper changes through a single owner to avoid merge churn.

- Port carried assertions into keepers *before* deleting retired suites.
- Remove every test-only production seam unlocked by the lane (flags, reset exports, test-only injection parameters).
- Register relocated or newly un-orphaned suites in runner globs and CI routing, and never edit a checkout while a test runner is actively executing against it.
- **Done when:** Every lane plan is applied, keepers pass, and `node scripts/seam-scan.mjs` reports zero unallowlisted seams or orphans.

## 6. Mandatory Fresh-Context Deletion Preservation Review (`Law T4`)

Before claiming completion, spawn independent reviewers in **fresh context windows** (one per boundary group; or clean-reset sequential sessions when subagents are unavailable) using `evidence-review`'s `references/pass3-refutation-and-preservation.md` if installed:

1. Compare every deleted or rewritten assertion against the surviving keepers and production owners to catch contracts that lost their sole proof (including subtle lookalike boundary cases like zero-decimal currencies or locale rules).
2. Inspect newly added/ported assertions for unreachable rejections or assertions that cannot fail.
3. For every rescued contract, inject one deliberate **production mutation**, confirm the restored keeper turns **RED**, and restore the production file byte-for-byte.

- **Done when:** Every flagged gap is either restored with a caught mutation or refuted with verbatim source evidence.

## 7. Repair Discovered Product Defects Separately

If a baseline failure or newly exposed orphan test reveals a real product defect, fix it at its production owner in a **separate commit** with both a failing control run (pre-fix) and a passing candidate run (post-fix) on the same harness. Log unrelated discrepancies as follow-up issues instead of mixing them into the pruning diff.

## 8. Reconcile, Check Orphans, and Hand Off

- On long-lived branches, merge the target branch instead of rebasing; if main edited a retired file, preserve the deletion and port the new regression contract into the keeper suite.
- Run the repository's unused-dependency, unused-file, and unused-export checks (pruned tests often orphan support helpers missed by narrow test runs).
- Report: baseline vs. final test/support LOC (production LOC separate), lanes and keepers, seams removed, preservation gaps rescued (with caught mutations), product defects fixed, and verification commands run.
