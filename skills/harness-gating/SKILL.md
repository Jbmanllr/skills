---
name: harness-gating
description: "Configure isolated test harnesses, adaptive CPU/RAM workers, fail-fast CI gates, safe resume, and floor-guard ratchets. Use for disposable DBs, Playwright/Lightpanda browser runs, shards, SIGTERM teardown, or flaky SQL."
license: MIT
compatibility: Language-agnostic; bundled scripts require Node.js >= 22.0.0 and Git (POSIX bash required only for --shell pipe mode)
metadata:
  internal: "true"
  layer: "generalist"
  version: "0.1.0"
---

# Harness Gating

Isolate test harnesses, size workers adaptively, and enforce deterministic gates across worktrees and CI.

## Top-Third Invariants

### Operational Laws (`T1`–`T8`)

1. **`T1` Exit fidelity & `executed_tests >= 1`:** Wrap runs in `scripts/harness-gate.mjs` (`--shell` for `bash -euo pipefail`); reject zero-test `exit 0` and ignore `fail 0` text.
2. **`T2` Flat wrappers & cross-OS:** Invoke repo-root scripts (`npm run`, `just`, `xtask`), avoid GNU `timeout`/BSD `lockf`, bracket `[p]attern` cleanup, and strip `GIT_*` in hook subprocesses.
3. **`T3` Real-boundary proof:** Test storage, browsers, TLS, and HTTP status codes at real boundaries rather than cooperative mocks or synthetic DOMs.
4. **`T4` Deletion preservation:** Run fresh-context (or clean-reset sequential) preservation review before deleting tests/guards; load `proof-pruning` if installed.
5. **`T5` `merge-base` & hooks:** Reproduce red checks on `merge-base` before calling them pre-existing; fail closed if `core.hooksPath` targets `/dev/null` or a missing dir.
6. **`T6` Ratchets & locks:** Enforce `scripts/floor-guard.mjs` (`BaseIDs \ HeadIDs`, skip ratchet), `--lock-tests-from`, and the unified coverage floors below.
7. **`T7` Admission & `counted-work`:** Parallelize read-only checks; serialize heavy suites via `--heavy-slot`, live CPU/RAM/cgroup sizing, and `>= 5 GiB` disk. Prefer `counted-work` over timers.
8. **`T8` Single-location & stamps:** Run heavy suites locally OR in CI (never both); reuse composite stamps/2-stage resume, fast-path docs-only diffs, state scope+ETA if `> 2 min`, skip unsolicited fuzz/soak.

### Unified Coverage, Local Tiers & Isolation

- **Unified Coverage:** Default one-sided **`-0.5 pp`** project floor on declared metric (`line` or `branch`); explicit refactor/pruning mode **`FreshBrew <= 2.5 pp`** (hard cap `5.0 pp`) during dead-code removal. `Quality-change:` records rationale/IDs; branch rulesets / `CODEOWNERS` enforce human approval. Changed-branch coverage stays advisory (respecting stricter CI), paired with diff mutation (`proof-pruning` or one seeded fault).
- **Local tier deference:** Map repo tiers onto portable moments (`edit`, `pre-push`, `PR`, `post-merge`, `release`); fall back locally on CI billing stops and watch unmonitored runs.
- **Isolation & non-goals:** Offset/ephemeral ports (`+1000 * slot`/`:0`), injected `Clock`/`Ids` matching DB `NOW()`, config self-tests. Skip AST/ML RTS, custom remote caches, mid-test PID kills, gate retries.

## Step 1 — Adaptive Sizing, Preflight & Gated Execution

```bash
node scripts/gate-probe.mjs --probe --workers-for unit --sample-sec 0 --format json
node scripts/gate-probe.mjs --preflight --check-hooks
node scripts/harness-gate.mjs --plan --base main --resume --cmd "npm test" --step-id unit --stamp-dir .scratch/stamps
node scripts/harness-gate.mjs --cmd "npm test" --heavy-slot --drain-ms 2000 --min-tests 1
node scripts/gate-resume.mjs --resume-plan --state-file .scratch/gate-state.json --regime local
node scripts/gate-resume.mjs --lpt-plan --shards 4 --tests-file tests.txt --durations-file dur.json
node scripts/floor-guard.mjs --base main --base-report base.xml --head-report head.xml
```

- Pass `--help` (`harness-gate.mjs` dispatches probe/resume flags too) for exits (`0` pass, `1` fail, `2` usage, `7/8/9/11` guards, `75` host/infra, `124` timeout, `128+sig` teardown). `--cmd` isolates `-pgid` (`--drain-ms >= 2000` on DB profiles); add `--shell` for `pipefail`.

## Step 2 — Load Only the Matching Reference

| Trigger | Reference & Bundled CLIs |
| --- | --- |
| CPU/RAM/cgroup workers, `--preflight`, 2-stage resume, 3-regime fail-fast, L1–L4 cache, LPT shards, `-pgid` | [adaptive-execution-and-resume.md](references/adaptive-execution-and-resume.md), [harness-gate.mjs](scripts/harness-gate.mjs), [gate-probe.mjs](scripts/gate-probe.mjs), [gate-resume.mjs](scripts/gate-resume.mjs) |
| Disposable `tmpfs`/template DBs, pool `53300`, migrations, `2 s` drain, janitors | [db-isolation-teardown.md](references/db-isolation-teardown.md) |
| Playwright/Vitest browsers, Lightpanda `1.0.7` smoke pilot, viewports, visual baselines, wire stubs | [real-browser-harnesses.md](references/real-browser-harnesses.md) |
| Offline WARC/cassette replay, loopback TLS fakes, DST 4-seam fault injection | [replay-dst-harnesses.md](references/replay-dst-harnesses.md) |
| Lifecycle moments, Level 1/2 incremental scope, `--resume`, billing stops, immutable CI, reporters | [tiered-ci-and-economics.md](references/tiered-ci-and-economics.md) |
| Flakiness math, `retries=0`, ticketed quarantine, skip ratchets, coverage floors | [flakiness-and-ratchets.md](references/flakiness-and-ratchets.md), [floor-guard.mjs](scripts/floor-guard.mjs) |
| N+1 SQL / per-unit `counted-work` registers, `+1` probes, 4 blind spots, open-loop load | [counted-work-and-load.md](references/counted-work-and-load.md) |

## Step 3 — Delegate Stack & Peer Lifecycles (DRY)

Load at most one matching stack pack when installed:
- **App & data:** `stack-typescript`'s `references/testing-and-perf.md`; `stack-postgres-data`'s `references/testing-and-perf.md` and its `references/migrations-rls.md`; `stack-web-ui`'s `references/testing-and-perf.md` and its `references/a11y-rendering.md`.
- **Systems:** `stack-python`'s `references/testing-and-perf.md`; `stack-go`'s `references/testing-and-perf.md`; `stack-rust`'s `references/testing-and-perf.md`; `stack-c-cpp`'s `references/testing-and-perf.md`.
- **Fallback:** For Apple/Swift, edge, desktop, mobile, CLI, or absent packs, read repo build/runner configs and any per-repo stack pack.
- **Peers & subagents:** Load `spec-tdd` (oracles; fallback: spec-first assertions) or `proof-pruning` (pruning/mutation; fallback: zero unique kills). Run read-only investigators in a **fresh context window**, or sequentially with a **clean context reset**.

## Done When

1. `node scripts/harness-gate.mjs` exits `0` (`executedTests >= 1`, intact hooks, saved log, valid stamp or Stage 2 state).
2. `node scripts/floor-guard.mjs` exits `0` (`droppedIds: []` or `Quality-change:` approved via branch rulesets / `CODEOWNERS`, zero unapproved skips).
3. One seeded fault (`+1` SQL query, zero-test run, or synthetic skip) proves the gate fails red first.
