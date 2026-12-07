# Tiered CI Gates, Resumability, Economics, and Reporter Integrity

Use this reference when designing or fixing pre-push hooks, PR workflows, diff-based test selection, resumable gate stamps, CI billing fallbacks, or test reporter integrity.

## 1. Portable Lifecycle Moments and Local Tier Deference (Scenario B)

Never force a fixed `T0–T4` naming scheme onto a repository that already defines its own CI tier vocabulary (such as `Tier 0/1/2`, `fast/full`, or `smoke/integration`). Instead, defer to the repository's local names and map checks onto five portable lifecycle moments:

| Moment | Target Wall Time | Purpose & Mandatory Controls |
| --- | --- | --- |
| **`edit`** | `< 15 s` | Fast typecheck, lint, affected unit tests, harness config self-tests |
| **`pre-push`** | `< 2 min` | Affected integration checks, `scripts/floor-guard.mjs`, `core.hooksPath` check (`T5`) |
| **`PR` (merged result)** | `<= 10 min` | Fail-open diff-scoped checks on merge-commit preview, single aggregate required status |
| **`post-merge` / nightly** | Bounded | Full backstop suite, periodic diff mutation audit, restore/backup drills, soak seeds |
| **`release`** | Bounded | Signed artifact verification, upgrade/rollback N-1 checks, security/SBOM gates |

## 2. Two-Level Incremental and Fail-Open Diff Scope (`CAP-19v2`)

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

### Level 2 — Gate and CI Fail-Open Package Scope (`scripts/harness-gate.mjs --plan`)

- Pair Turborepo `--affected` (`futureFlags.affectedUsingTaskInputs: true` + `transit` task) with `scripts/harness-gate.mjs --plan` against `merge-base` (`<base>...HEAD`) plus uncommitted working-tree paths:
  ```bash
  node scripts/harness-gate.mjs --plan --base main --resume --state-file .scratch/gate-state.json --stamp-dir .scratch/stamps --format json
  ```
- **Docs-only fast path:** When `docsOnly: true` (pure documentation edits excluding executable/register Markdown such as `TESTING.md` or package contract docs, and zero code, script, config, migration, or workflow files), skip heavy DB, browser, and full-build gates and run only fast docs/link/parity checks.
- **Fail-open on uncertainty:** Any edit to shared configs, dependency lockfiles, build scripts, CI workflows, harness helpers, missing/non-ancestor base SHAs, or paths unmatched by `.gate-plan.json` MUST escalate to full verification scope rather than skipping checks.
- **Mandatory full backstop:** Pair scoped PR selection with a nightly/weekly `main` backstop and untargeted full release runs (`TURBO_FORCE=true`, `--no-resume`); pin any scope escape as a unit test in the scope classifier suite.

## 3. Resumable Gates (`> 10 min`) and Attention Budgets

Long unresumable gates (`30–120+ min`) drive bypasses and developer fatigue (`Law T8`).

- **Clean `HEAD^{tree}` stamps & 2-stage post-fix resume:** Write clean-tree pass stamps keyed by `git rev-parse HEAD^{tree}` via `--stamp-dir`, and pair with 2-stage post-fix resumption (Stage 1 `failed-first` + Stage 2 working-tree `inputDigest` in [adaptive-execution-and-resume.md](adaptive-execution-and-resume.md)) so edits after a failure re-verify failed IDs first without false greens.
- **Ternary host signaling:** Distinguish real test failures (`exit 1`), gate floor violations (`exit 7/8/9/11`), timeouts (`exit 124`), signal teardown (`exit 129/130/143`), and temporary host admission deferral (`exit 75` from `--preflight`, `--heavy-slot` busy, or free disk below `--min-disk-gb`).
- **Scope and ETA contract:** Before starting any verification step expected to exceed 2 minutes, state exact scope and ETA. Never start unsolicited multi-minute stress, soak, or fuzz loops.

## 4. Single-Location Heavy Verification and CI Economics

- **One location only:** Run heavy suites (DB integration, browser E2E, full builds) in **one place** — locally or on hosted CI, never both redundantly. When heavy gates are verified locally, limit hosted CI to lightweight cross-OS smoke or diff checks.
- **Immediate billing/quota fallback:** If hosted CI hits a spending cap or fails to schedule runners, fall back to local execution via `--heavy-slot` immediately and halt automated retry/auto-fix webhook loops so unstarted jobs do not spin indefinitely.
- **Verify sharding ROI before splitting:** Measure cold runner boot + dependency install + artifact sync overhead and enforce the LPT break-even gate (`total_duration >= 2 * K * boot_overhead` in [adaptive-execution-and-resume.md](adaptive-execution-and-resume.md)).
- **Watch unmonitored runs:** Whenever a hosted CI run is launched without an external watcher, attach a background watch command so failures surface promptly without manual polling loops.
- **Trusted cache writers:** Restrict CI dependency/build cache writes to protected default-branch runs (PR branches read caches only) so untrusted PRs cannot poison shared build or test caches.

## 5. Immutable CI Controls and Reporter Integrity

- **Protect gate definitions:** Require code-owner review on CI workflow directories, hook directories, and test runner configs, and enforce one aggregate required branch-protection check rather than fragile per-job checks that break when path filters skip jobs.
- **Verify runner and reporter fidelity (`Law T1`):** Pin test runner versions known to report failures accurately, never rely on raw `grep` over human-formatted output when structured JUnit/CTRF/JSON reports exist, and always enforce `executedTests >= 1` through `scripts/harness-gate.mjs` so empty or misfiltered suites exit `7` instead of silently passing `0`.
- **Keep denominators honest:** Separate unit, integration, quarantined, and skipped counts cleanly in dashboards; never hide skipped or zero-executed suites behind a green pass badge.
