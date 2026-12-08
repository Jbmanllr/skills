# Tiered CI Gates, Resumability, Economics, and Reporter Integrity

Use this reference when designing or fixing pre-push hooks, PR workflows, diff-based test selection, resumable gate stamps, CI billing fallbacks, or test reporter integrity.

## 1. Portable Lifecycle Moments and Local Tier Deference

Never force a fixed `T0–T4` naming scheme onto a repository that already defines its own CI tier vocabulary (such as `Tier 0/1/2`, `fast/full`, or `smoke/integration`). Instead, defer to the repository's local names and map checks onto five portable lifecycle moments:

| Moment | Target Wall Time | Purpose & Mandatory Controls |
| --- | --- | --- |
| **`edit`** | `< 15 s` | Fast typecheck, lint, affected unit tests, harness config self-tests |
| **`pre-push`** | `< 2 min` | Affected integration checks, `<skill-dir>/scripts/floor-guard.mjs`, `core.hooksPath` check (`T5`) |
| **`PR` (merged result)** | `<= 10 min` | Fail-open diff-scoped checks on merge-commit preview, single aggregate required status |
| **`post-merge` / nightly** | Bounded | Full backstop suite, periodic diff mutation audit, restore/backup drills, soak seeds |
| **`release`** | Bounded | Signed artifact verification, security/SBOM gates, and `release_status`-aware rollback/upgrade checks (read `release_status` from base-ref `AGENTS.md`: enforce `N-1` upgrade/rollback compatibility on `released` products with supported installed predecessors; on confirmed `pre-release` first launches, retain applicable restore/rollback checks without requiring phantom `N-1` consumers) |

To choose per-archetype `V0` (PR-blocking) vs. `V1` (scheduled/release) checks across all seven application types and author a declarative `.gate-plan.json` blueprint with a `< 1 s` router self-test, see [archetype-tier-design.md](archetype-tier-design.md).

## 2. Two-Level Incremental and Fail-Open Diff Scope

Apply two empirical sizing boundaries before adding test selection: **never apply incremental selection to suites under `5 s`** (`RetestAll` wins), and **use coarse file/module selection over fine-grained method RTS** (method-level RTS runs `2.8x–7x` `RetestAll`).

### Level 1 — Native-Runner Incremental (Local Inner-Loop Only; Never a Merge Proof)

| Ecosystem | Native Incremental Command | Blind Spots Requiring Level 2 Gate |
| --- | --- | --- |
| **Vitest** | `vitest run --changed [base]` · `vitest related --run <files>` · `vitest run --since-last-run` (`5.1+`) | Misses DB/env/external configs; `--related` is incompatible with `--changed`/`--since-last-run`. |
| **Playwright** | `playwright test --only-changed[=main]` | JS/TS import graph only; blind to backend code, SQL migrations, and CSS/env changes. |
| **Jest** | `jest -o` (`--onlyChanged`) · `--changedSince=main` · `--findRelatedTests <files>` | Static module graph misses dynamic `require()` and non-JS assets. |
| **`cargo-nextest`** | `cargo nextest run -E 'rdeps(package(<changed>))'` | Workspace crate DAG; misses unmodeled root fixtures unless explicitly mapped. |
| **`pytest`** | `pytest --testmon` (`pytest-testmon`) | Blind to non-Python YAML/JSON/SQL/templates, misses dynamic `importlib`, and `.testmondata` SQLite races under `pytest-xdist`. |
| **Go (`go test`)** | `go test ./...` (native `GOCACHE`) | Tracks package DAG + runtime `os.Open`/`os.Getenv`; misses external DB/network state. |
| **Xcode** | Quick-selected target filter (`-only-testing:<Target>`) | Local inner-loop convenience only; rejected by pre-merge and merge gates. |

### Level 2 — Gate and CI Fail-Open Package Scope (`<skill-dir>/scripts/harness-gate.mjs --plan`)

- Pair Turborepo `--affected` (`futureFlags.affectedUsingTaskInputs: true` + `transit` task) with `<skill-dir>/scripts/harness-gate.mjs --plan` against `merge-base` (`<base>...HEAD`) plus uncommitted working-tree paths (resolve `<skill-dir>` as the directory containing `SKILL.md`; pin `--config-ref origin/<base>` on untrusted PRs so `.gate-plan.json` is loaded from the trusted target branch — see [archetype-tier-design.md](archetype-tier-design.md) for the strict declarative schema, monorepo DAG boundary, and `< 1 s` router self-test):
  ```bash
  node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --plan --base origin/main --config-ref origin/main --cmd "npm test" --resume --state-file .scratch/gate-state.json --stamp-dir .scratch/stamps --format json
  ```
- **Positive docs-only classification:** Classify `docsOnly: true` ONLY when every changed path matches a strict positive allowlist of passive prose extensions (`.md`, `.rst`, `.adoc`) AND clears an explicit deny-list — **excluding** executable, contract, build, dependency, or fixture paths (`TESTING.md`, `AGENTS.md`, `CLAUDE.md`, `SKILL.md`, `requirements*.txt`, `constraints*.txt`, `CMakeLists.txt`, `*.txt`, `*.mdx`, and any path under `test/`, `tests/`, `fixture/`, `fixtures/`, `__fixtures__/`, or `testdata/`). Only when `docsOnly: true` may heavy DB, browser, and full-build gates be skipped in favor of fast docs/link/parity checks. On mixed code + passive-doc PRs, passive `isDocsPath()` files are ignored during `hasUnmatched` tier matching so adding docs never causes false full escalation.
- **Fail-open on uncertainty, renames, and `git diff` failure:** Diff with `--no-renames` so file moves preserve both source and destination paths (preventing silent escapes out of sensitive directories). Any edit to `globalEscalation` paths (shared configs, dependency lockfiles, build scripts, CI workflows, harness helpers), missing/non-ancestor base SHAs, non-zero `git diff` failures (`docsOnly: false`, select all tiers), or non-doc paths unmatched by `.gate-plan.json` MUST escalate to full verification scope rather than skipping checks.
- **Mandatory full backstop:** Pair scoped PR selection with a nightly/weekly `main` backstop and untargeted full release runs (`TURBO_FORCE=true`, and `--no-resume` on `harness-gate.mjs` / `gate-resume.mjs` as the explicit override disabling Stage 1/2 resume and proof-stamp reuse); pin any scope escape as a unit test in the scope classifier suite.

## 3. Resumable Gates (`> 10 min`) and Attention Budgets

Long unresumable gates (`30–120+ min`) drive bypasses and developer fatigue (`Law T8`).

- **Clean `HEAD^{tree}` stamps & 2-stage post-fix resume:** Write clean-tree pass stamps keyed by the unified proof identity (`HEAD^{tree}` + working-tree `inputDigest` + `--declared-env` + coverage policy) via `--stamp-dir`, and pair with 2-stage post-fix resumption (Stage 1 `failed-first` + Stage 2 working-tree `inputDigest` in [adaptive-execution-and-resume.md](adaptive-execution-and-resume.md)) so edits after a failure re-verify failed IDs first without false greens.
- **Ternary host signaling & exit `5` handling:** Distinguish real test failures (`exit 1`), empty-collection or partial-rerun `exit 5` (`pytest NO_TESTS_COLLECTED` — widen Stage 1 scope, never treat as pass; `cargo-nextest -R latest` `RERUN_TESTS_OUTSTANDING` — continue running remaining outstanding tests), gate floor violations (`exit 7/8/9/11`), timeouts (`exit 124`), signal teardown (`exit 129/130/143`), and temporary host admission deferral or active narrowing env (`exit 75` from `--preflight`, `--heavy-slot` busy, free disk below `--min-disk-gb`, or `NARROWING_ENV_VARS`).
- **Scope and ETA contract:** Before starting any verification step expected to exceed 2 minutes, state exact scope and ETA. Never start unsolicited multi-minute stress, soak, or fuzz loops.

## 4. Single-Location Heavy Verification and CI Economics

- **One location only:** Run heavy suites (DB integration, browser E2E, full builds) in **one place** — locally or on hosted CI, never both redundantly. When heavy gates are verified locally, limit hosted CI to lightweight cross-OS smoke or diff checks.
- **Immediate billing/quota fallback:** If hosted CI hits a spending cap or fails to schedule runners, fall back to local execution via `--heavy-slot` immediately and halt automated retry/auto-fix webhook loops so unstarted jobs do not spin indefinitely.
- **Verify sharding ROI before splitting:** Measure cold runner boot + dependency install + artifact sync overhead and enforce the LPT candidate-schedule break-even gate (`makespan(k) + bootSec` with `bootCap = floor(total / (2 * bootSec))` in [adaptive-execution-and-resume.md](adaptive-execution-and-resume.md)).
- **Watch unmonitored runs:** Whenever a hosted CI run is launched without an external watcher, attach a background watch command so failures surface promptly without manual polling loops.
- **Untrusted-PR execution firewall & trusted cache writers:** On untrusted PRs, pin policy (`AGENTS.md`, `release_status`) and `.gate-plan.json` (via `--config-ref origin/<base>`) strictly from the trusted target branch, never from PR `HEAD` (use `merge-base` for diff calculation only). Never execute untrusted candidate-PR `--cmd` commands locally with reviewer credentials or write-enabled secrets — consume vetted isolated CI receipts or run inside an authorized throwaway, unprivileged, secret-free sandbox. Restrict CI dependency/build cache writes to protected default-branch runs (PR branches read caches only) so untrusted PRs cannot poison shared build or test caches.

## 5. Immutable CI Controls and Reporter Integrity

- **Protect gate definitions:** Require code-owner review on CI workflow directories, hook directories, `.gate-plan.json`, and test runner configs, and enforce one aggregate required branch-protection check rather than fragile per-job checks that break when path filters skip jobs.
- **Verify runner and reporter fidelity (`Law T1`):** Pin test runner versions known to report failures accurately, never rely on raw `grep` over human-formatted output when structured JUnit/CTRF/JSON reports exist, and always enforce `executedTests >= 1` through `node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo>` so empty or misfiltered suites exit `7` instead of silently passing `0`.
- **Keep denominators honest:** Separate unit, integration, quarantined, and skipped counts cleanly in dashboards; never hide skipped or zero-executed suites behind a green pass badge.

### Path-Filter Required-Check Deadlock and Merge-Queue Pattern

- **Never put workflow-level `paths:` filters on required branch-protection workflows:** When a PR edits only excluded paths, the workflow never triggers and required status checks hang in **`Pending`** forever.
- **Never omit unconditional execution (`if: always()`) on the required aggregate check:** Without `if: always()`, an upstream tier failure marks the dependent aggregate job **`Skipped`**, which branch protection can misinterpret as `Success` instead of failing closed.
- **Canonical single-workflow pattern:**
  1. Trigger **one main workflow** on both pull-request and merge-queue (`merge_group`) events with no workflow-level `paths:` filter.
  2. Run a fast **`plan` job** (`harness-gate.mjs --plan --base origin/<base> --config-ref origin/<base> --format json`) emitting `docsOnly` and `selectedTiers`.
  3. Gate downstream tier jobs conditionally on `plan` outputs (`needs.plan.outputs.*`).
  4. Require **one single aggregate check** in branch protection with `if: always()` that verifies `needs.plan.result == 'success'`, parses `needs.plan.outputs.selectedTiers` against the exact known tier map (failing closed on invalid JSON or unknown tier names), requires **`success`** for every selected tier (rejecting selected-but-skipped jobs), allows **`skipped` ONLY for deselected tiers**, and fails closed on `failure` or `cancelled` in any job:

  ```yaml
  gate:
    needs: [plan, unit, integration, e2e]
    if: always()
    runs-on: ubuntu-latest
    env:
      PLAN_RESULT: ${{ needs.plan.result }}
      SELECTED_TIERS: ${{ needs.plan.outputs.selectedTiers }}
      UNIT_RESULT: ${{ needs.unit.result }}
      INTEGRATION_RESULT: ${{ needs.integration.result }}
      E2E_RESULT: ${{ needs.e2e.result }}
    steps:
      - name: Enforce fail-closed aggregate status
        run: |
          node -e '
            if (process.env.PLAN_RESULT !== "success") process.exit(1);
            const results = {
              unit: process.env.UNIT_RESULT,
              integration: process.env.INTEGRATION_RESULT,
              e2e: process.env.E2E_RESULT,
            };
            const selected = JSON.parse(process.env.SELECTED_TIERS || "null");
            if (!Array.isArray(selected) || !selected.every((t) => typeof t === "string" && Object.hasOwn(results, t))) {
              console.error("Invalid or unknown selectedTiers:", selected);
              process.exit(1);
            }
            const selectedSet = new Set(selected);
            for (const [tier, res] of Object.entries(results)) {
              const ok = selectedSet.has(tier) ? res === "success" : (res === "skipped" || res === "success");
              if (!ok) {
                console.error(`Fail-closed: tier=${tier} selected=${selectedSet.has(tier)} result=${res}`);
                process.exit(1);
              }
            }
          '
  ```
