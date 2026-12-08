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

Apply four mandatory ledger checks before approving any `C` or `D` mark:

- **Judge by assertions, never titles** (tests named for one invariant frequently assert the opposite or nothing at all).
- **Monotonic Keeper-Set Invariant (no parallel self-subsumption):** Every `C`/`D` subsumption claim MUST cite a keeper strictly inside the committed **`R`-only keeper set $S_{\text{keep}}$ disjoint from all `C`/`D` candidates across every lane** ($S_{\text{keep}} \cap (C \cup D) = \emptyset$). Never allow two mutually redundant `D` candidates (within a lane or across parallel lanes) to cite each other as keepers and jointly eliminate coverage.
- **`released` compatibility gate:** On `released` packages, never schedule exported test seams or N-1 compatibility tests for hard deletion without auditing external consumers and establishing deprecation/quarantine (`QUARANTINE_TIER2`).
- **Refactor-batch baseline lock & ratchet compliance (`floor-guard.mjs` + `harness-gate.mjs`):** Forbid pruning any path listed in `locked_baseline_test_paths[]` while an `untangle-evolve` batch is open (`harness-gating`'s `scripts/harness-gate.mjs --lock-tests-from <baseline-sha> --lock-test-paths <csv>`). When `harness-gating` is active, plan scoped `Quality-change(<ids>): <rationale>` commit trailers for intentionally retired test IDs (verified by `harness-gating`'s `scripts/floor-guard.mjs` against `--base-report`, enforced via branch rulesets / `CODEOWNERS`) and opt into `FreshBrew` via `harness-gating`'s `scripts/harness-gate.mjs --freshbrew` (`--max-drop-pp 2.5`) when dead-code or test-layer removal shrinks the denominator.

- **Done when:** Every declaration in every lane has an `R/F/C/D` mark, concrete evidence referencing committed `R`-only keepers in $S_{\text{keep}}$, and lock/release compatibility verified.

## 4. Layer Consolidation Plan & Pre-Cutover Diff-Mutation Gate per Lane

Treat the per-test ledger as input, not as a mechanical delete list. Run a second read-only pass across each lane to consolidate redundant **layers** (for example, mocked collaborator suites replaying logic already proven through a real transport or persistence boundary) and gate every borderline/lookalike `C`/`D` cut BEFORE editing:

- **Keeper Dominance Invariant:** Name the surviving keeper in $S_{\text{keep}}$ per contract (preferring real transport/storage boundaries with contract fakes over mocked internals). A keeper dominates a retired candidate only if it runs in an **equal-or-earlier blocking CI tier**, is **at least as deterministic**, and preserves **inner-loop fault localization** for pure algorithmic cores.
- **Pre-cutover zero-unique-kill mutation gate (`references/diff-mutation-audit.md`):** Before deleting borderline, lookalike, or layer-consolidated `C`/`D` candidates, run targeted diff-scoped mutation in an isolated copy/worktree (mandatory for in-place mutators delegated to the matching `stack-*` pack). Require a **nonempty reached eligible mutant count**, preserve **deterministic termination/livelock timeout kills**, verify **cumulative batch coverage** against the final post-cutover keeper set $S_{\text{keep}}$ ($\left(\bigcup_{T \in D} \mathrm{Kills}(T)\right) \setminus \left(\bigcup_{k \in S_{\text{keep}}} \mathrm{Kills}(k)\right) = \emptyset$), and confirm surviving keepers cover uncoupled defect classes.
- List retired files, assertions to port into keepers, unlocked test-only production seams (honoring the Keep vs. Remove Seam Boundary), and any ledger corrections.
- **Done when:** Every lane plan names retired files, dominating keepers in $S_{\text{keep}}$, carried assertions, unlocked seams, and pre-cutover zero-unique-kill proof for all borderline/lookalike cuts.

## 5. Lane-by-Lane Cutover and Isolation Check

Apply edits **one owner lane per independently revertible commit/PR** (limiting blast radius and countering the up-to-`64%` last-file defect-detection decay observed in oversized reviews); serialize shared harness or fixture helper changes through a single owner to avoid merge churn.

- Port carried assertions into keepers *before* deleting retired suites.
- Remove only forbidden test-only production seams unlocked by the lane (respecting `release_status` and the **Keep vs. Remove Seam Boundary** in [seam-removal-and-attribution.md](seam-removal-and-attribution.md): preserve Hexagonal/DI ports, production observability sinks, and contract-bounded DST/chaos seams such as `BUGGIFY`, `madsim`, and `turmoil`).
- Register relocated or newly un-orphaned suites in runner globs and CI routing, and never edit a checkout while a test runner or in-place mutator is actively executing against it.
- **Order-dependence & state-setter verification:** After deletions, run surviving keepers in **fresh-process single-test isolation** AND across **multi-round randomized execution order with logged seeds** (empirical OD studies show multi-round randomized shuffling detects `~88%` of order-dependent tests vs. only `25.5%` for a single reversed run) to catch broken State-Setters or Cleaners whose removal silently destabilized remaining keepers.
- **Done when:** Each lane lands as an independently revertible commit/PR, keepers pass in normal, fresh-process isolated, and multi-round seeded-shuffle runs, and `node <skill-dir>/scripts/seam-scan.mjs --root <target-repo> --config <runner-config>` exits `0` with `orphanCheckSkipped: false`.

## 6. Mandatory Fresh-Context Deletion Preservation Review (`Law T4`)

Commit the cutover diff first. Then hand off the **committed SHA** to strictly **READ-ONLY** independent reviewers in **fresh context windows** (one per boundary group; or clean-reset sequential read-only sessions when subagents are unavailable) using `evidence-review`'s `references/pass3-refutation-and-preservation.md` if installed:

1. **Intake & route at the committed SHA:** Run `evidence-review`'s `scripts/diff-intake-and-route.mjs --repo <target-repo> --base origin/<base> --head HEAD --out-dir <abs-out-dir> --format json` (emits `<abs-out-dir>/intake-route.json` pinned to `run_id`, `head_sha`, `head_tree_oid`, `base_sha`, `merge_base_sha`, and PR `tier`).
2. **Read-only audit producing BOTH required JSON artifacts (zero repo edits):** Pin both files to `schema_version: "1.0"` and the exact `run_id`, `head_sha`, and `head_tree_oid` from `intake-route.json`:
   - **`<abs-out-dir>/findings-and-receipts.json`:** Record `v0_tool_runs[]`, any defects in `findings[]`, and **1-to-1 bound `clean_receipts[]`** for every required modified non-deleted file (surviving modified keeper tests and seam-cleaned production files: exact contiguous `guard_anchor`, substantive `adversarial_scenario_checked` and `why_guard_holds`; **omit `spot_audit_status`** in finder shards — pre-filled `spot_audit_status` in `findings-and-receipts.json` is hard-rejected with `exit 5` to prevent self-certification).
   - **`<abs-out-dir>/refutation-report.json`:** Record `head_sha`, `head_tree_oid`, mandatory **`refuter_context_isolated`** (boolean confirming fresh-context isolation), **`verdicts: []`** (one verdict per finding, or `[]` when zero findings), **`clean_receipt_spot_audits: []`** (independent refuter spot-audit verdicts for all `T3` high-risk/trust-boundary and sampled `clean_receipts[]`), and **`deletion_preservation_audit: []`** (`{ deleted_item, path, verdict, preservation_evidence }` using `SAFE_DELETE`, `QUARANTINE_TIER2` with the target still retained in `HEAD`, or `RESCUE_REQUIRED`) covering every deleted file (`path` + file-level `deleted_item`; `file::sym` never covers a deleted file) and every removed symbol or test declaration (`path` + `deleted_item: "<path>::<symbol>"`).
   - **Mandatory hunk-level reconciliation for in-place assertion removals:** `pass3-verify-gate.mjs` mechanically inventories **deleted files** and **removed named symbols/test declarations** (JS/TS, Python, Go, Rust, C/C++) as a lower bound — it does **not** mechanically catch **in-place assertion removals or weakenings inside surviving named tests**. The reviewer MUST reconcile every edited/removed assertion hunk inside surviving modified tests explicitly in the preservation table (logging a finding or `RESCUE_REQUIRED` whenever a contract loses coverage).
3. **Mechanical closure gate:** Run `evidence-review`'s `scripts/pass3-verify-gate.mjs --run-dir <abs-out-dir> --repo <target-repo> --mode pr --format json` (fails closed: `exit 2` on missing `findings-and-receipts.json`/`intake-route.json`, `exit 3` on `HEAD`/tree drift, `exit 5` on invalid anchors/verdicts, `exit 6` on missing modified-file `clean_receipts[]`, unaudited spot-audit receipts, undeclared deletions, shallow `SAFE_DELETE`, absent `QUARANTINE_TIER2`, or `RESCUE_REQUIRED`).
4. **Editing-lane rescues & mutant proof:** If the reviewer flags `RESCUE_REQUIRED` (or a contract gap), switch back to the **editing lane** to restore the assertion, seed one deliberate production mutation in an isolated copy/worktree (or with a pre-mutation snapshot) to confirm the restored keeper turns **RED**, restore the production file byte-for-byte, commit a new SHA, and re-run the SHA-locked read-only review.

*(Fallback when `evidence-review` is absent: perform the same read-only committed-SHA audit — including hunk-level reconciliation of modified surviving tests — in a clean-reset session, log a manual deletion-preservation ledger, and execute rescues/mutant proofs strictly in the editing lane before re-checking.)*

- **Done when:** `pass3-verify-gate.mjs --mode pr` exits `0` with `preservation_passed: true` and `blocking_findings_count: 0` on the final committed SHA (or manual fallback receipt confirms every flagged gap is restored with a caught mutation or refuted with verbatim source evidence).

## 7. Repair Discovered Product Defects Separately

If a baseline failure or newly exposed orphan test reveals a real product defect, fix it at its production owner in a **separate commit** with both a failing control run (pre-fix) and a passing candidate run (post-fix) on the same harness. Log unrelated discrepancies as follow-up issues instead of mixing them into the pruning diff.

## 8. Reconcile, Check Orphans, and Hand Off

- Integrate upstream target-branch changes using the repository's branch policy (merge or rebase); if upstream edited a retired file, preserve the deletion and port the new regression contract into the keeper suite, then re-verify and re-review on the final committed SHA.
- Run the repository's unused-dependency, unused-file, and unused-export checks (pruned tests often orphan support helpers missed by narrow test runs), plus `harness-gating`'s `scripts/floor-guard.mjs` (against `--base-report`) and its `scripts/harness-gate.mjs` (`--freshbrew` / `--max-drop-pp 2.5`, `--lock-tests-from <baseline-sha> --lock-test-paths <csv>`) when active.
- Report: baseline vs. final test/support LOC (production LOC separate), lanes and keepers, seams removed, preservation gaps rescued (with caught mutations), product defects fixed, and verification commands run.
