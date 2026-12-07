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

## 2. Fail-Open Diff Scope Planning (`scripts/harness-gate.mjs --plan`)

- Compute changed files against `merge-base` (`<base>...HEAD`) plus any uncommitted working-tree paths:
  ```bash
  node scripts/harness-gate.mjs --plan --base main --resume --stamp-dir .scratch/stamps --format json
  ```
- **Docs-only fast path:** When `docsOnly: true` (pure documentation/text edits with zero code, script, config, migration, or workflow files), skip heavy DB, browser, and full-build gates immediately and run only fast docs/link/parity checks.
- **Fail-open on uncertainty:** Any edit to shared configs, dependency lockfiles, build scripts, CI workflows, harness helpers, or paths unmatched by `.gate-plan.json` MUST escalate to the full verification scope rather than skipping checks.
- **Mandatory full backstop:** Predictive or path-based PR selection drifts over time; pair it with a full post-merge or scheduled backstop run to detect blind spots.

## 3. Resumable Gates (`> 10 min`) and Attention Budgets

Long unresumable gates (`30–120+ min`) drive bypasses and developer fatigue (`Law T8`).

- **Content-addressed `HEAD^{tree}` stamps:** Write pass stamps keyed by `git rev-parse HEAD^{tree}` (only when the working tree is clean) via `--stamp-dir`. Re-running `--plan --resume` on the same clean tree returns `resumeHit: true`, skipping already-verified heavy tiers safely. Any working-tree edit or new commit invalidates the stamp immediately.
- **Ternary host signaling:** Distinguish real test failures (`exit 1`), gate floor violations (`exit 7/8/9/11`), timeouts (`exit 124`), and temporary host admission deferral (`exit 75` from `--heavy-slot` busy or free disk below `--min-disk-gb`).
- **Scope and ETA contract:** Before starting any verification step expected to exceed 2 minutes, state exact scope and ETA. Never start unsolicited multi-minute stress, soak, or fuzz loops.

## 4. Single-Location Heavy Verification and CI Economics

- **One location only:** Run heavy suites (DB integration, browser E2E, full builds) in **one place** — locally or on hosted CI, never both redundantly. When heavy gates are verified locally, limit hosted CI to lightweight cross-OS smoke or diff checks.
- **Immediate billing/quota fallback:** If hosted CI hits a spending cap or fails to schedule runners, fall back to local execution via `--heavy-slot` immediately and halt automated retry/auto-fix webhook loops so unstarted jobs do not spin indefinitely.
- **Verify sharding ROI before splitting:** Measure cold runner boot + dependency install + artifact sync overhead; do not shard a 20-minute suite into 3 shards if runner startup inflates total billed minutes to 30+ minutes without meaningful wall-time reduction.
- **Watch unmonitored runs:** Whenever a hosted CI run is launched without an external watcher, attach a background watch command so failures surface promptly without manual polling loops.
- **Trusted cache writers:** Restrict CI dependency/build cache writes to protected default-branch runs (PR branches read caches only) so untrusted PRs cannot poison shared build or test caches.

## 5. Immutable CI Controls and Reporter Integrity

- **Protect gate definitions:** Require code-owner review on CI workflow directories, hook directories, and test runner configs, and enforce one aggregate required branch-protection check rather than fragile per-job checks that break when path filters skip jobs.
- **Verify runner and reporter fidelity (`Law T1`):** Pin test runner versions known to report failures accurately, never rely on raw `grep` over human-formatted output when structured JUnit/CTRF/JSON reports exist, and always enforce `executedTests >= 1` through `scripts/harness-gate.mjs` so empty or misfiltered suites exit `7` instead of silently passing `0`.
- **Keep denominators honest:** Separate unit, integration, quarantined, and skipped counts cleanly in dashboards; never hide skipped or zero-executed suites behind a green pass badge.
