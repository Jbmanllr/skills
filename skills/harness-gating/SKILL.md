---
name: harness-gating
description: "Configure isolated test harness, CPU/RAM workers, fail-fast pre-push, incremental PR CI gate, resume, and hash-keyed env tests. Use for disposable tmpfs Postgres, Playwright/Lightpanda/Vitest browser, shards, simulator, runner SIGTERM, flaky quarantine, SQL counted-work register, or floor-guard."
license: MIT
compatibility: Language-agnostic; bundled scripts require Node.js >= 22.0.0 and Git (POSIX bash required only for --shell pipe mode)
metadata:
  internal: "true"
  layer: "generalist"
  version: "0.1.0"
---

# Harness Gating

Build isolated test harnesses, adaptive execution gates, and deterministic resource budgets across worktrees and CI.

## Top-Third Invariants

### Operational Laws (`T1`–`T8`)

1. **`T1` Exit fidelity & `executed_tests >= 1`:** Use `scripts/harness-gate.mjs` (`--shell` enforces `bash -euo pipefail`); reject zero-test `exit 0` runs and ignore `fail 0` summaries.
2. **`T2` Flat wrappers & cross-OS:** Invoke repo-root scripts (`npm run`, `just`, `xtask`), avoid GNU `timeout`/BSD `lockf`, bracket `[p]attern` cleanup, and strip `GIT_*` in hook subprocesses.
3. **`T3` Real-boundary proof:** Test storage, browsers, TLS, and HTTP status codes at real boundaries rather than cooperative mocks or synthetic DOMs.
4. **`T4` Deletion preservation:** Run an independent fresh-context (or clean-reset sequential) preservation review before deleting tests or guards; load `proof-pruning` if installed.
5. **`T5` `merge-base` & hooks:** Reproduce red checks on `merge-base` before calling them pre-existing; fail closed if `core.hooksPath` targets `/dev/null` or a missing dir.
6. **`T6` Ratchets & locks:** Enforce `scripts/floor-guard.mjs` (`BaseIDs \ HeadIDs`, skip ratchet), `--lock-tests-from`, and `FreshBrew` drop cap (`<= 2.5 pp`, max `5.0 pp`).
7. **`T7` Admission & `counted-work`:** Parallelize read-only checks; serialize heavy suites behind `--heavy-slot`, live CPU/RAM/cgroup sizing, and `>= 5 GiB` disk. Prefer `counted-work` over timers.
8. **`T8` Single-location & stamps:** Run heavy suites locally OR in CI (never both); reuse stamps or 2-stage resume, fast-path docs-only diffs, state scope+ETA if `> 2 min`, and skip unsolicited fuzz/soak loops.

### Unified Coverage, Local Tiers & Isolation

- **Unified Coverage:** Project floor ratchet (`+/- 0.5 pp`, loosened only with approved `Quality-change:` trailer), advisory changed-branch diagnostics (no new-code `%` cliff), and periodic diff mutation (`proof-pruning` if installed; else seed one fault).
- **Scenario B deference:** Map repo tier names onto portable moments (`edit`, `pre-push`, `PR`, `post-merge`, `release`); fall back locally on CI billing stops and watch unmonitored runs.
- **Isolation & non-goals:** Offset/ephemeral ports (`+1000 * slot` or `:0`), injected `Clock`/`Ids` aligned with DB `NOW()`, and config self-tests. Skip bespoke AST/ML RTS, custom remote caches, mid-test PID kills, and gate retries.

## Step 1 — Adaptive Sizing, Preflight & Gated Execution

```bash
node scripts/harness-gate.mjs --probe --workers-for unit --format json
node scripts/harness-gate.mjs --preflight --check-hooks --format json
node scripts/harness-gate.mjs --plan --base main --resume --format json
node scripts/harness-gate.mjs --cmd "npm test" --heavy-slot --min-tests 1 --format json
node scripts/harness-gate.mjs --shard-plan --shards 4 --tests-file tests.txt --durations-file dur.json
node scripts/floor-guard.mjs --base main --base-report base.xml --head-report head.xml
```

- Pass `--help` for full flags/exits (`0` pass, `1` fail, `2` usage, `7/8/9/11` guards, `75` infra/host, `124` timeout, `129/130/143` teardown). Every `--cmd` isolates `-pgid` (`SIGTERM` -> `800–2,000 ms` -> `SIGKILL`, `129/130/143` unconditionally); add `--shell` for `pipefail`.

## Step 2 — Load Only the Matching Reference

| Trigger | Reference |
| --- | --- |
| CPU/RAM/cgroup workers, `--preflight`, 2-stage resume, 3-regime fail-fast, L1–L4 cache, LPT shards, `-pgid` | [adaptive-execution-and-resume.md](references/adaptive-execution-and-resume.md) |
| Disposable `tmpfs`/template DBs, pool `53300`, migrations, `2 s` drain, janitors | [db-isolation-teardown.md](references/db-isolation-teardown.md) |
| Playwright/Vitest browser harnesses, Lightpanda `1.0.7` fast smoke, viewports, visual baselines, wire stubs | [real-browser-harnesses.md](references/real-browser-harnesses.md) |
| Offline WARC/cassette replay, loopback TLS fakes, DST 4-seam fault injection | [replay-dst-harnesses.md](references/replay-dst-harnesses.md) |
| Lifecycle moments, Level 1/2 incremental scope, `--resume`, billing stops, immutable CI, reporters | [tiered-ci-and-economics.md](references/tiered-ci-and-economics.md) |
| Flakiness math, `retries=0`, ticketed quarantine, skip ratchets, coverage floors | [flakiness-and-ratchets.md](references/flakiness-and-ratchets.md) |
| N+1 SQL / per-unit `counted-work` registers, `+1` probes, 4 blind spots, open-loop load | [counted-work-and-load.md](references/counted-work-and-load.md) |

## Step 3 — Delegate Stack & Peer Lifecycles (DRY)

Load at most one matching stack pack when installed:
- **App & data:** `stack-typescript`'s `references/testing-and-perf.md`; `stack-postgres-data`'s `references/testing-and-perf.md` and its `references/migrations-rls.md`; `stack-web-ui`'s `references/testing-and-perf.md` and its `references/a11y-rendering.md`.
- **Systems:** `stack-python`'s `references/testing-and-perf.md`; `stack-go`'s `references/testing-and-perf.md`; `stack-rust`'s `references/testing-and-perf.md`; `stack-c-cpp`'s `references/testing-and-perf.md`.
- **Unpacked fallback:** For Apple/Swift, edge, desktop, mobile, or CLI repos (or absent packs), inspect repo build/manifest configs, runner files, and optional per-repo stack packs when installed.
- **Peers & subagents:** Load `spec-tdd` (oracles; fallback: spec-first assertions) or `proof-pruning` (pruning/seams/mutation; fallback: zero unique kills). Spawn read-only investigators in a **fresh context window**, or run sequentially with a **clean context reset**.

## Done When

1. `node scripts/harness-gate.mjs` exits `0` (`executedTests >= 1`, intact hooks, saved log, clean stamp or Stage 2 state).
2. `node scripts/floor-guard.mjs` exits `0` (`droppedIds: []` or approved `Quality-change:`, zero unapproved skips).
3. One seeded fault (`+1` SQL query, zero-test run, or synthetic skip) proves the gate fails red before reporting green.
