# Flakiness Containment, Skip Ratchets, and Coverage Governance

Use this reference when diagnosing flaky tests, setting retry or quarantine policies, enforcing skip and test-ID ratchets, or governing coverage floors.

## 1. Flakiness Math and Anti-Masking

Blind retries destroy signal faster than teams realize:

- **Any-pass-of-3 hides severe defects:** A test with a `10%` failure probability (`p = 0.10`) fails all 3 attempts only `0.1%` of the time — meaning `retries = 2` silently masks real regressions `99.9%` of the time.
- **Statistical confidence bound:** Zero failures across `n` independent runs bounds the true failure rate at $p_U = 1 - \alpha^{1/n}$ (at `95%` confidence, `alpha = 0.05`, proving `p < 1%` requires `0/299` clean consecutive passes; `3/3` passes proves almost nothing).
- **Same-process retries miss resource flakes:** Most environment and state-leak flakes fail to reproduce inside the same process; reproduce suspected flakes across **fresh processes under real contention** (parallel CPU, database load, and randomized test order) rather than single-threaded loops.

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

## 4. Two-Tier Skip Ratchet and `BaseIDs \ HeadIDs` (`scripts/floor-guard.mjs`)

Raw test counts (`head_count >= base_count`) and naive `.skip(` greps fail in practice: count-preserving test swaps silently drop high-value security tests, conditional skips evade simple regexes, and naive `.disabled(` scans falsely flag UI view modifiers.

Run the bundled two-tier guard in pre-push and PR CI:

```bash
node scripts/floor-guard.mjs \
  --repo . --base main \
  --base-report .scratch/base-report.xml --head-report .scratch/head-report.xml \
  --format json
```

- **Tier 1 (Structured Test-ID Diff):** Computes exact set difference `BaseIDs \ HeadIDs` across JUnit XML, CTRF JSON, and `go test -json` reports. Any dropped test ID fails (`exit 1`) unless `--quality-change-trailer` is passed AND the commit history carries a `Quality-change:` trailer (prefer scoped `Quality-change(<id1, id2>): <rationale>` binding the rationale to specific dropped test IDs/scope; unscoped `Quality-change: <rationale>` remains permissive unless restricted by repo rules). A commit trailer is an audit record only and never proves human approval on its own; actual owner approval MUST be enforced by branch rulesets / `CODEOWNERS`.
- **Tier 2 (Comment/String-Aware Lexer):** Scans added lines in `git diff -U0 <base>...HEAD` (or `--files <csv>`), ignoring comments and string literals while catching `.only(`, `.skip(`, `.skipIf(`, `.runIf(`, `{ skip: ... }` (excluding `{ skip: false }`), `test.fixme(`, `test.fail(`, `pytest.skip(`, `@pytest.mark.skip`, `#[ignore]`, `#[cfg_attr(..., ignore)]`, `@ts-expect-error`, `@ts-ignore`, and anchored Swift `@Test(.disabled(` / `@Suite(.disabled(` (zero false positives on SwiftUI `View.disabled(true)`). Unsupported file extensions are surfaced explicitly in `unsupportedFiles`.

## 5. Unified Coverage Rule, `FreshBrew` Floor, and Locked Baselines

- **Default project coverage floor (one-sided `-0.5 pp`):** Tighten the project floor silently on the repository's declared metric (`line` or `branch`) whenever coverage increases; normal changes allow at most a one-sided `-0.5 pp` downward tolerance (coverage gains always ratchet the floor upward). Loosening the floor requires a `Quality-change:` trailer binding rationale to the affected test IDs/scope, with actual human approval enforced by branch rulesets / `CODEOWNERS` (text trailers alone never grant approval).
- **Refactor / dead-code pruning mode (`FreshBrew <= 2.5 pp`, hard cap `5.0 pp`, `exit 8`):** During deliberate refactors or dead-code removal where shrinking the denominator temporarily lowers total coverage despite preserved behavioral assertions, opt into explicit `FreshBrew` mode via `scripts/harness-gate.mjs --baseline-coverage <pct> --coverage-file <lcov-or-summary> --max-drop-pp 2.5` (hard ceiling `5.0 pp`) to catch silent test erosion.
- **Changed-branch review diagnostic (advisory by default):** Display uncovered changed lines/branches in review as an advisory signal by default so teams avoid brittle new-code `%` cliffs that incentivize tautological filler tests, while respecting any stricter changed-code or branch gate already enforced by the consumer repository's CI.
- **Read-only baseline lock (`exit 9`):** Pass `--lock-tests-from <baseline-sha> --lock-test-paths <csv>` to `scripts/harness-gate.mjs` so characterization tests cannot be weakened mid-refactor.
- **Oracle strength:** Pair coverage floors with periodic non-blocking diff-scoped mutation audits (load `proof-pruning` if installed; otherwise mutate one changed branch to confirm existing assertions go red).
