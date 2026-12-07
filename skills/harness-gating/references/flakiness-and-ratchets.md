# Flakiness Containment, Skip Ratchets, and Coverage Governance

Use this reference when diagnosing flaky tests, setting retry or quarantine policies, enforcing skip and test-ID ratchets, or governing coverage floors.

## 1. Flakiness Math and Anti-Masking

Blind retries destroy signal faster than teams realize:

- **Any-pass-of-3 hides severe defects (separate overall green rate vs. rescue rate):** For an independent failure probability `p = 0.10`, a test passes on attempt 1 `90%` of the time and fails all 3 attempts only `0.10^3 = 0.1%` of the time — so **`99.9%` is the overall green rate** (`1 - p^3`, already including the `90%` first-attempt passes), while the **conditional rescue rate of first-attempt failures is `1 - p^2 = 99%`** (`99` of every `100` initial failures turn green). Conversely, when failures are **correlated** across attempts (deterministic bug or sticky environment state), retries change nothing and only waste CI time.
- **Fixed-sample & independence preconditions on `0/299`:** Zero failures across `n` **independent, fixed-sample** runs bounds the upper failure rate at `p_U = 1 - alpha^(1/n)` (at `95%` confidence, `alpha = 0.05`, proving `p < 1%` requires `0/299` clean consecutive passes; `3/3` passes bounds only `p_U <= 63.2%`). Two violations silently invalidate this bound:
  1. **Violation of independence:** Correlated runs collapse effective sample size — for example, `10`-worker correlation across `100` executions (`10` correlated batches of `10` workers) degrades the `95%` upper bound from **`2.95%`** (`n_eff = 100`) to **`25.9%`** (`n_eff = 10`), and similarly turns `0/299` (`< 1%`) into `~9.5%` (`n_eff = 30`).
  2. **Optional stopping (peeking):** Running until you observe `n` clean passes after earlier failures invalidates fixed-`n` bounds; fix `n` before starting the measurement run.
- **Dirty-state same-process blindness vs. Order-Dependent (OD) isolation blindness (opposite mechanisms):**
  - **Same-process reruns fail to clear/detect dirty-state flakes (DeFlaker):** Rerunning a failed test inside the same process/runtime inherits polluted memory, caches, or globals and fails to clear or detect **`77.1%`** of dirty-state flakes.
  - **Isolated fresh-process reruns fail to reproduce OD victims (Lam et al. 2020):** Conversely, an order-dependent (OD) victim test that only fails after a polluter test mutates shared state will **fail to reproduce** when rerun alone in a fresh isolated process without its polluter.
  - **Diagnostic discipline:** Reproduce suspected flakes using **both** fresh-process runs under real contention (CPU, DB load, parallel workers) AND randomized test-order / prefix-bisection runs to separate dirty-state leaks from OD victim/polluter pairs.

## 2. Zero-Retry Default (`retries = 0`) and Bounded Escape Hatch

- **Default policy:** Set `retries = 0` in all fast unit, component, and PR gates, and enable strict flaky-test failure flags (such as `failOnFlakyTests`) wherever the test runner supports them.
- **Bounded emergency escape hatch:** If a slow (`> 30 min`) end-to-end or external-environment lane temporarily requires a single retry, restrict it strictly to:
  - At most `1` retry (never blanket `retries >= 2`), strictly prohibited in fast unit/pre-push tiers.
  - A recorded, ticketed, time-bounded exception (signed or tracked in repository metadata with owner and expiry) that emits a visible warning on every triggered retry so flakiness is never silently normalized.

## 3. Ticketed Quarantine SLA

When a flaky test blocks unrelated merges and cannot be fixed within the same session:

1. **Quarantine with explicit metadata:** Move or tag the test with a tracking issue ID, named owner, root-cause hypothesis, and expiry deadline (typically `<= 14 days`). Never leave undocumented skips or bare `ignore` attributes in the codebase.
2. **Keep running in non-blocking telemetry:** Execute quarantined tests in a dedicated non-blocking lane so pass/fail rates remain observable; remove quarantine only after proving stability under contention across fresh processes.
3. **Never delete a flaky test to make CI green:** Flakiness often exposes real production races, missing waits, or shared-state leaks. Investigate the root cause first; load the `proof-pruning` skill if installed before any test deletion.

## 4. Two-Tier Skip Ratchet and `BaseIDs \ HeadIDs` (`<skill-dir>/scripts/floor-guard.mjs`)

Raw test counts (`head_count >= base_count`) and naive `.skip(` greps fail in practice: count-preserving test swaps silently drop high-value security tests, conditional skips evade simple regexes, and naive `.disabled(` scans falsely flag UI view modifiers.

Run the bundled two-tier guard in pre-push and PR CI (resolve `<skill-dir>` as the directory containing `SKILL.md`; add `--working-tree` to include staged/unstaged additions alongside `base...HEAD`):

```bash
node <skill-dir>/scripts/floor-guard.mjs \
  --repo <target-repo> --base main \
  --base-report .scratch/base-report.xml --head-report .scratch/head-report.xml \
  --format json
```

- **Tier 1 (Structured Test-ID Diff — Executed Non-Skipped IDs Only):** Computes exact set difference `BaseIDs \ HeadIDs` across JUnit XML, CTRF JSON, and `go test -json` reports, **excluding skipped/pending tests** so converting a passing test into a skipped test is caught as a dropped ID:
  - **JUnit XML:** Excludes any `<testcase>` containing `<skipped` and rejects truncated XML missing closing `</testsuite>`, `</testsuites>`, or `</testcase>` tags (preserving `#2`/`#3` multiplicity for duplicate executed testcases).
  - **CTRF JSON:** Counts ONLY `status === "passed" || status === "failed"` (excluding `"skipped"`, `"pending"`, `"other"`), keyed by stable `testId` (or `id`) when present, else qualified `${filePath || suite}::${name}` with `#2`/`#3` multiplicity so same-name tests in different suites never collapse.
  - **`go test -json`:** Counts ONLY `Action === "pass" || Action === "fail"`, excluding `Action === "skip"`.
  - Any dropped test ID fails (`exit 1`) unless `--quality-change-trailer` is passed AND the commit's trailing git trailer block carries a `Quality-change:` trailer (prefer scoped `Quality-change(<id1, id2>): <rationale>` binding the rationale to specific dropped test IDs/scope; indented prose lines in commit bodies never match). A commit trailer is an audit record only and never proves human approval on its own; actual owner approval MUST be enforced by branch rulesets / `CODEOWNERS`.
- **Tier 2 (Comment/String/Regex-Aware Lexer):** Scans added lines in `git diff -U0 <base>...HEAD` (with `-c core.quotepath=false` for non-ASCII filenames, optional `--working-tree`, or `--files <csv>`), handling JS/TS regex literals, comments, and strings cleanly while catching:
  - **JS/TS:** `.only(`, `.skip(`, `.skipIf(`, `.runIf(`, `.todo(`, `xit(`, `xtest(`, `xdescribe(`, `fit(`, `fdescribe(`, `test.fixme(`, `test.fail(`, test-call-anchored `{ ..., skip: ... }` at any property position (excluding `{ skip: false }` and avoiding ORM `findMany({ skip })` false positives), `@ts-expect-error`, `@ts-ignore`, and `@ts-nocheck`.
  - **Python:** `pytest.skip(`, `@pytest.mark.skip`, `pytestmark = pytest.mark.skip(...)`, `@pytest.mark.xfail`, `@unittest.skip*`, `self.skipTest(`.
  - **Rust, Go, Swift, C/C++:** Rust `#[ignore]` / `#[cfg_attr(..., ignore)]`; Go testing-handle-scoped `t/b/f/tb.Skip*(` (zero false positives on `cursor.Skip(10)`); Swift `@Test(.disabled)` / `@Test(.disabled(...))` / `@Suite(.disabled(...))` / `@Test(.enabled(if: ...))` (zero false positives on SwiftUI `View.disabled(true)`); C/C++ `DISABLED_`, `GTEST_SKIP(`, and Catch2 `SKIP(`. Unsupported file extensions are surfaced explicitly in `unsupportedFiles`.

## 5. Unified Coverage Rule, `FreshBrew` Floor, and Locked Baselines

- **Default project coverage floor (one-sided `-0.5 pp`, `--coverage-metric line|branch`):** Tighten the project floor silently on the repository's declared metric (`--coverage-metric line` by default, or `--coverage-metric branch` for branch coverage across Vitest/Jest JSON, Cobertura XML, and per-record LCOV `BRF`/`BRH`) whenever coverage increases. Normal changes enforce `--max-drop-pp 0.5` (one-sided `-0.5 pp` downward tolerance):
  ```bash
  node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> \
    --cmd "<test-cmd-with-coverage>" \
    --baseline-coverage 84.0 --coverage-file coverage/lcov.info \
    --coverage-metric line --max-drop-pp 0.5 --format json
  ```
  Stale `--coverage-file` outputs unmodified during the current run are rejected (`stale_coverage_file`). Loosening the floor requires a `Quality-change:` trailer binding rationale to affected test IDs/scope, with actual human approval enforced by branch rulesets / `CODEOWNERS` (text trailers alone never grant approval).
- **Explicit refactor / dead-code pruning mode (`FreshBrew <= 2.5 pp`, hard cap `5.0 pp`, `exit 8`):** During deliberate refactors or dead-code removal where shrinking the denominator temporarily lowers total coverage despite preserved behavioral assertions, opt into explicit `FreshBrew` mode via `node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --baseline-coverage <pct> --coverage-file <lcov-or-summary> --coverage-metric <line|branch> --max-drop-pp 2.5` (or `--freshbrew`; hard ceiling `5.0 pp`) to catch silent test erosion.
- **Changed-branch review diagnostic (advisory by default):** Display uncovered changed lines/branches in review as an advisory signal by default so teams avoid brittle new-code `%` cliffs that incentivize tautological filler tests, while respecting any stricter changed-code or branch gate already enforced by the consumer repository's CI.
- **Read-only baseline lock (`exit 9`):** Pass `--lock-tests-from <baseline-sha> --lock-test-paths <csv>` to `node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo>` so characterization tests (individual files or directory prefixes) cannot be weakened mid-refactor.
- **Oracle strength:** Pair coverage floors with periodic non-blocking diff-scoped mutation audits (load `proof-pruning` if installed; otherwise mutate one changed branch to confirm existing assertions go red).
