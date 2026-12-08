---
name: harness-gating
description: "Configure isolated test harnesses, adaptive CPU/RAM workers, fail-fast CI gates, safe resume, and floor-guard ratchets. Use for disposable DBs, browsers, shards, SIGTERM teardown, flaky tests, N+1 counted-work, or DST."
license: MIT
compatibility: Language-agnostic; bundled scripts require Node.js >= 22.0.0 and Git (POSIX bash required only for --shell pipe mode)
metadata:
  internal: "true"
  layer: "generalist"
  version: "0.1.0"
---

# Harness Gating

Isolate test harnesses, size workers adaptively, and enforce deterministic gates across worktrees and CI. Resolve bundled helpers from `<skill-dir>` (the directory containing this `SKILL.md`) with explicit `--repo <target-repo>`.

## Top-Third Invariants

### Operational Laws (`T1`–`T8`)

1. **`T1` Exit fidelity & `executed_tests >= 1`:** Wrap runs in `<skill-dir>/scripts/harness-gate.mjs` (`--shell` for `bash -euo pipefail`); reject zero-test `exit 0` and ignore `fail 0` text.
2. **`T2` Flat wrappers & cross-OS:** Invoke repo-root scripts (`npm run`, `just`, `xtask`), avoid GNU `timeout`/BSD `lockf`, bracket `[p]attern` cleanup, and strip `GIT_*` in hook subprocesses.
3. **`T3` Real-boundary proof:** Test storage, browsers, TLS, and HTTP status codes at real boundaries rather than cooperative mocks or synthetic DOMs.
4. **`T4` Deletion preservation:** Run fresh-context (or clean-reset sequential) preservation review before deleting tests/guards; load `proof-pruning` if installed.
5. **`T5` `merge-base` & hooks:** Reproduce red checks on `merge-base` before calling them pre-existing; fail closed if `core.hooksPath` targets `/dev/null` or a missing dir.
6. **`T6` Ratchets & locks:** Enforce `<skill-dir>/scripts/floor-guard.mjs` (`BaseIDs \ HeadIDs`, skip ratchet), `--lock-tests-from`, and the unified coverage floors below.
7. **`T7` Admission & `counted-work`:** Parallelize read-only checks; serialize heavy suites via `--heavy-slot`, live CPU/RAM/cgroup sizing, and `>= 5 GiB` disk. Prefer `counted-work` over timers.
8. **`T8` Single-location & stamps:** Run heavy suites locally OR in CI (never both); reuse composite stamps/2-stage resume, fast-path docs-only diffs, state scope+ETA if `> 2 min`, skip unsolicited fuzz/soak.

### Unified Coverage, Policy Baseline & Isolation

- **Unified Coverage:** Default **`-0.5 pp`** (`--max-drop-pp 0.5`) on `--coverage-metric line|branch` (default `line`); explicit refactor/pruning **`FreshBrew <= 2.5 pp`** (`--max-drop-pp 2.5`/`--freshbrew`, cap `5.0 pp`). `Quality-change:` records rationale; branch rulesets/`CODEOWNERS` enforce approval. Changed-branch coverage stays advisory (respecting stricter CI), paired with diff mutation (`proof-pruning` or a seeded fault).
- **Untrusted-PR firewall & `release_status`:** Pin policy (`AGENTS.md`, `release_status`, `.gate-plan.json`) from `origin/<base>` (`merge-base` for diff scope only); never execute candidate-PR `--cmd` or read `.gate-plan.json` from PR `HEAD` with reviewer credentials — consume isolated CI receipts or a secret-free sandbox. Read `release_status` (`pre-release` vs `released`, default `released`) from base `AGENTS.md`: `released` enforces `N-1` upgrade/rollback; `pre-release` first launches keep applicable restore/rollback checks without phantom `N-1` gates.
- **Tiers & isolation:** Map repo tiers to `edit`/`pre-push`/`PR`/`post-merge`/`release`; fall back locally on CI billing stops and watch unmonitored runs. Use offset/ephemeral ports (`+1000 * slot`/`:0`), injected `Clock`/`Ids` matching DB `NOW()`, and config self-tests. Skip AST/ML RTS, custom remote caches, mid-test PID kills, gate retries.

## Step 1 — Adaptive Sizing, Preflight & Gated Execution

```bash
node <skill-dir>/scripts/gate-probe.mjs --repo <target-repo> --probe --workers-for unit --sample-sec 0 --format json
node <skill-dir>/scripts/gate-probe.mjs --repo <target-repo> --preflight --check-hooks
node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --plan --base main --resume --cmd "npm test" --step-id unit --stamp-dir .scratch/stamps
node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --cmd "npm test" --heavy-slot --drain-ms 2000 --min-tests 1
node <skill-dir>/scripts/gate-resume.mjs --repo <target-repo> --resume-plan --state-file .scratch/gate-state.json --regime local
node <skill-dir>/scripts/gate-resume.mjs --repo <target-repo> --lpt-plan --shards 4 --tests-file tests.txt --durations-file dur.json
node <skill-dir>/scripts/floor-guard.mjs --repo <target-repo> --base main --base-report base.xml --head-report head.xml
```

- Pass `--help` (`harness-gate.mjs` dispatches probe/resume too) for exits: `0` pass, `1` fail, `2` usage, `5` `pytest NO_TESTS_COLLECTED` (widen Stage 1), `7/8/9/11` guards, `75` host/infra or narrowing env, `124` timeout, `128+sig` teardown. `--cmd` isolates `-pgid` (`--drain-ms >= 2000` on DB profiles); add `--shell` for `pipefail`.

## Step 2 — Load Only the Matching Reference

| Trigger | Reference & Bundled CLIs |
| --- | --- |
| CPU/RAM/cgroup workers, `--preflight`, 2-stage resume, 3-regime fail-fast, L1–L4 cache, LPT shards, `-pgid` | [adaptive-execution-and-resume.md](references/adaptive-execution-and-resume.md), [harness-gate.mjs](scripts/harness-gate.mjs), [gate-probe.mjs](scripts/gate-probe.mjs), [gate-resume.mjs](scripts/gate-resume.mjs) |
| Disposable `tmpfs`/template DBs, pool `53300`, migrations, `2 s` drain, safe janitors | [db-isolation-teardown.md](references/db-isolation-teardown.md) |
| Playwright/Vitest browsers, Lightpanda `1.0.7` smoke pilot, viewports, visual baselines, wire stubs | [real-browser-harnesses.md](references/real-browser-harnesses.md) |
| Offline WARC/cassette replay, loopback TLS fakes, DST 4-seam fault injection | [replay-dst-harnesses.md](references/replay-dst-harnesses.md) |
| 7-archetype `V0`/`V1` tiers, Size/Scope/SMURF, `.gate-plan.json` router | [archetype-tier-design.md](references/archetype-tier-design.md) |
| Lifecycle moments, Level 1/2 incremental scope, `--resume`, billing stops, immutable CI, reporters | [tiered-ci-and-economics.md](references/tiered-ci-and-economics.md) |
| Flakiness math, `retries=0`, ticketed quarantine, skip ratchets, coverage floors | [flakiness-and-ratchets.md](references/flakiness-and-ratchets.md), [floor-guard.mjs](scripts/floor-guard.mjs) |
| N+1 SQL / per-unit `counted-work` registers, `+1` probes, 4 blind spots, open-loop load | [counted-work-and-load.md](references/counted-work-and-load.md) |

## Step 3 — Delegate Stack & Peer Lifecycles (DRY)

Load at most one matching stack pack when installed:
- **App & data:** `stack-typescript`'s `references/testing-and-perf.md`; `stack-postgres-data`'s `references/testing-and-perf.md` and its `references/migrations-rls.md`; `stack-web-ui`'s `references/testing-and-perf.md` and its `references/a11y-rendering.md`.
- **Systems:** `stack-python`'s `references/testing-and-perf.md`; `stack-go`'s `references/testing-and-perf.md`; `stack-rust`'s `references/testing-and-perf.md`; `stack-c-cpp`'s `references/testing-and-perf.md`.
- **Fallback:** For Apple/Swift, edge, desktop, mobile, CLI, or absent packs, read repo build/runner configs and any per-repo stack pack.
- **Peers & subagents:** Load `spec-tdd` (oracles; fallback: spec-first assertions), `proof-pruning` (pruning/mutation; fallback: zero unique kills), or `ops-readiness`'s `references/overload-and-metastability.md` and its `references/iac-rollback-and-restore.md` (overload/metastability and restore RTO/RPO drills; fallback: open-loop recovery and fail-closed RTO/RPO receipts). Run read-only investigators in a **fresh context window**, or sequentially with a **clean context reset**.

## Done When

1. `node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo>` exits `0` (`executedTests >= 1`, intact hooks, saved log, valid stamp or Stage 2 state).
2. `node <skill-dir>/scripts/floor-guard.mjs --repo <target-repo>` exits `0` (`droppedIds: []` or `Quality-change:` approved via branch rulesets / `CODEOWNERS`, zero unapproved skips).
3. One seeded fault (`+1` SQL query breaching ceiling, zero-test run, or synthetic skip) proves the gate fails red first.
