---
name: harness-gating
description: "Configure isolated test harnesses, V0/V1 test tiers, .gate-plan.json, adaptive workers, fail-fast CI gates, resume, and floor ratchets. Use for disposable DBs, browsers, shards, teardown, flakes, perf/load, or DST."
license: MIT
compatibility: Language-agnostic; bundled scripts require Node.js >= 22.20.0 and Git (POSIX bash required only for --shell pipe mode)
metadata:
  internal: "true"
  layer: "generalist"
  suite: "software-testing"
  version: "0.1.0"
---

# Harness Gating

Isolate harnesses, size workers adaptively, and enforce deterministic gates across worktrees and CI. Resolve bundled scripts from `<skill-dir>` (this file's dir) with `--repo <target-repo>`.

## Top-Third Invariants

### Operational Laws (`T1`–`T8`)

1. **`T1` Exit fidelity & `executed_tests >= 1`:** Wrap runs in `<skill-dir>/scripts/harness-gate.mjs` (`--shell` for `bash -euo pipefail`); reject zero-test `exit 0` and ignore `fail 0` text.
2. **`T2` Flat wrappers & cross-OS:** Call repo-root scripts (`npm run`, `just`, `xtask`); avoid GNU `timeout`/BSD `lockf`; bracket `[p]attern` cleanup; strip `GIT_*` in hooks.
3. **`T3` Real-boundary proof:** Test storage, browsers, TLS, and HTTP statuses at real boundaries, not cooperative mocks or synthetic DOMs.
4. **`T4` Deletion preservation:** Run fresh-context (or clean-reset sequential) preservation review before deleting tests/guards; load `proof-pruning` if installed.
5. **`T5` `merge-base` & hooks:** Reproduce reds on `merge-base` before calling them pre-existing; fail closed if `core.hooksPath` targets `/dev/null` or a missing dir.
6. **`T6` Ratchets & locks:** Enforce `<skill-dir>/scripts/floor-guard.mjs` (`BaseIDs \ HeadIDs`, skip/quarantine ratchets), `--lock-tests-from`, and coverage floors below.
7. **`T7` Admission & `counted-work`:** Parallelize read-only checks; serialize heavy suites via `--heavy-slot`, CPU/RAM/cgroup sizing, and `>= 5 GiB` disk. Prefer `counted-work` over timers.
8. **`T8` Single-location & stamps:** Run heavy suites locally OR in CI (never both); reuse stamps/resume, fast-path docs-only diffs, state scope+ETA if `> 2 min`, skip unsolicited fuzz/soak.

### Unified Coverage, Policy Baseline & Isolation

- **Unified Coverage:** Default **`-0.5 pp`** (`--max-drop-pp 0.5`) on `--coverage-metric line|branch` (default `line`); refactor/pruning **`FreshBrew <= 2.5 pp`** (`--max-drop-pp 2.5`/`--freshbrew`, cap `5.0 pp`). `floor-guard.mjs` parses `Quality-change:` trailers for dropped IDs; coverage-floor updates use PR `Quality-change:` + `CODEOWNERS`/rulesets. Changed-branch coverage is advisory (respecting stricter CI), paired with diff mutation.
- **Untrusted-PR firewall & `release_status`:** Pin `AGENTS.md`, `release_status`, and `.gate-plan.json` from `origin/<base>` (`merge-base` for diff scope only); never execute PR `--cmd` or read PR-`HEAD` `.gate-plan.json` with reviewer credentials — use isolated CI receipts or a secret-free sandbox. Base `AGENTS.md` sets `release_status` (default `released` -> `N-1` upgrade/rollback; `pre-release` keeps restore/rollback without phantom `N-1`).
- **Tiers & isolation:** Map tiers to `edit`/`pre-push`/`PR`/`post-merge`/`release`; fall back locally on CI billing stops; watch unmonitored runs. Use offset/ephemeral ports (`+1000 * slot`/`:0`), injected `Clock`/`Ids` matching DB `NOW()`, and config self-tests. Skip AST/ML RTS, custom remote caches, mid-test PID kills, gate retries.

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

- `--help` (`harness-gate.mjs` dispatches probe/resume too) lists exits: `0` pass, `1` fail, `2` usage, `5` `pytest` `NO_TESTS_COLLECTED` (widen Stage 1) or `cargo-nextest -R latest` `RERUN_TESTS_OUTSTANDING` (finish remaining), `7/8/9/11` guards, `75` host/infra or narrowing env, `124` timeout, `128+sig` teardown. `--cmd` isolates `-pgid` (`--drain-ms >= 2000` for DBs); add `--shell` for `pipefail`.

## Step 2 — Load Only the Matching Reference

| Trigger | Reference & Bundled CLIs |
| --- | --- |
| 2-stage resume, 3-regime fail-fast, Cache L1–L4, stamps, LPT shards | [adaptive-execution-and-resume.md](references/adaptive-execution-and-resume.md), [harness-gate.mjs](scripts/harness-gate.mjs), [gate-resume.mjs](scripts/gate-resume.mjs) |
| CPU/RAM/cgroup workers, `--preflight`, heavy slots, `-pgid`/Windows teardown | [adaptive-workers-and-teardown.md](references/adaptive-workers-and-teardown.md), [gate-probe.mjs](scripts/gate-probe.mjs) |
| Disposable `tmpfs`/template DBs, pool `53300`, migrations, `2 s` drain, janitors | [db-isolation-teardown.md](references/db-isolation-teardown.md) |
| Playwright/Vitest browsers, Lightpanda `1.0.7` pilot, viewports, VRT, wire stubs | [real-browser-harnesses.md](references/real-browser-harnesses.md) |
| Offline WARC/cassette replay, loopback TLS fakes, DST 4-seam faults | [replay-dst-harnesses.md](references/replay-dst-harnesses.md) |
| 7-archetype `V0`/`V1` tiers, Size/Scope/SMURF, `.gate-plan.json` router | [archetype-tier-design.md](references/archetype-tier-design.md) |
| Lifecycle moments, Level 1/2 incremental scope, `--no-resume`, CI checks | [tiered-ci-and-economics.md](references/tiered-ci-and-economics.md) |
| Flakiness math, `retries=0`, quarantine, skip ratchets, coverage floors | [flakiness-and-ratchets.md](references/flakiness-and-ratchets.md), [floor-guard.mjs](scripts/floor-guard.mjs) |
| N+1 SQL / `counted-work` registers, `+1` probes, 4 blind spots, open-loop load | [counted-work-and-load.md](references/counted-work-and-load.md) |

## Step 3 — Delegate Stack & Peer Lifecycles (DRY)

Load `<= 1` matching stack slot per slice (open a separate slice for another slot):
- **App & data:** `stack-typescript`'s `references/testing-and-perf.md`; `stack-postgres-data`'s `references/testing-and-perf.md` or its `references/migrations-rls.md`; `stack-web-ui`'s `references/testing-and-perf.md` or its `references/a11y-rendering.md`.
- **Systems:** `stack-python`'s `references/testing-and-perf.md`; `stack-go`'s `references/testing-and-perf.md`; `stack-rust`'s `references/testing-and-perf.md`; `stack-c-cpp`'s `references/testing-and-perf.md`.
- **Fallback:** Other platforms (Apple/Swift, mobile/desktop, edge, CLI) or absent packs: read repo configs or per-repo packs.
- **Peers & subagents:** Load `spec-tdd` (oracles; fallback: spec-first assertions), `proof-pruning` (pruning/mutation; fallback: named keeper covering the same threatened contract or confirmed obsolescence), or `ops-readiness`'s `references/overload-and-metastability.md` or its `references/iac-rollback-and-restore.md` (fallback: open-loop recovery and fail-closed RTO/RPO receipts). Run read-only investigators in a **fresh context window**, or sequentially with a **clean context reset**.

## Done When

1. `node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --cmd "<test-cmd>"` exits `0` (`executedTests >= 1`, or `--parser none --min-tests 0` for static checks; intact hooks, saved log, valid stamp/Stage 2 state).
2. `node <skill-dir>/scripts/floor-guard.mjs --repo <target-repo> --base <ref> --base-report <base> --head-report <head>` exits `0` (`droppedIds: []` or `floor-guard.mjs` `Quality-change:` trailer + `CODEOWNERS`/rulesets; coverage-floor updates use PR `Quality-change:` + `CODEOWNERS`; zero unapproved skips).
3. One seeded fault (`+1` SQL query breaching ceiling, zero-test run, or synthetic skip) proves the gate fails red first.
