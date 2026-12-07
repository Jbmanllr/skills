---
name: harness-gating
description: "Configure isolated test harnesses, tiered resumable pre-push and PR CI gates, flaky quarantine, skip floor-guards, and N+1 SQL counted-work registers. Use for disposable tmpfs DBs, browser E2E harnesses, clocks, DST replay, or test-suite flakiness."
license: MIT
compatibility: Language-agnostic; bundled scripts require Node.js >= 22.0.0 and Git (POSIX bash required only for --shell pipe mode)
metadata:
  internal: "true"
  layer: "generalist"
  version: "0.1.0"
---

# Harness Gating

Build isolated test harnesses, trustworthy verification gates, and deterministic resource budgets across worktrees and CI.

## Top-Third Invariants

### Transcript Operational Laws (`T1`–`T8`)

1. **`T1` Exit fidelity & `executed_tests >= 1`:** Run checks directly or via `scripts/harness-gate.mjs` (`--shell` enforces `bash -euo pipefail`). Reject zero-test `exit 0` runs and ignore benign `fail 0` summary lines.
2. **`T2` Flat wrappers & cross-OS hygiene:** Invoke repo-root scripts (`npm run`, `just`, `xtask`), avoid GNU `timeout`/BSD `lockf` assumptions, bracket cleanup (`[p]attern`), and strip `GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE`/`GIT_COMMON_DIR` in hook subprocesses.
3. **`T3` Real-boundary proof:** Verify storage, browsers, TLS, and HTTP status codes at real boundaries rather than cooperative mocks or synthetic DOMs.
4. **`T4` Deletion preservation:** Before deleting tests or guards, run an independent preservation review in a fresh context window (or clean-reset sequential pass); load `proof-pruning` if installed.
5. **`T5` `merge-base` proof & hooks:** Never excuse red checks as pre-existing without reproducing identically on `merge-base`; fail closed if `core.hooksPath` points to `/dev/null` or a missing directory.
6. **`T6` Skip ratchet, `BaseIDs \ HeadIDs`, & locks:** Enforce `scripts/floor-guard.mjs`, read-only locked baseline tests (`--lock-tests-from`), and `FreshBrew` coverage drop cap (`<= 2.5 pp`, max `5.0 pp`).
7. **`T7` `heavy-slot` & `counted-work`:** Parallelize read-only checks; serialize builds, DB suites, and E2E behind an atomic `heavy-slot` lock + `>= 5 GiB` disk floor. Prefer `counted-work` over wall-clock timers.
8. **`T8` Single-location runs & stamps:** Run heavy suites in one place only (local or CI, never both). Reuse clean `HEAD^{tree}` stamps, fast-path docs-only diffs, state scope + ETA before `> 2 min` runs, and avoid unsolicited stress/fuzz loops.

### Unified Coverage, Local Tier Deference & Isolation

- **Unified Coverage & Oracle Rule:** Enforce a project coverage floor ratchet (`+/- 0.5 pp`, tightened silently, loosened only with owner-approved `Quality-change:` trailer) + advisory changed-branch diagnostic in review (no hard new-code `%` cliff) + periodic diff-scoped mutation audit (`proof-pruning` if installed; else seed one branch fault).
- **Scenario B CI deference:** Keep the repository's local tier names mapped onto portable moments (`edit`, `pre-push`, `PR`, `post-merge`, `release`). Fall back locally on CI billing stops and watch unmonitored CI runs.
- **Isolation baseline:** Offset/ephemeral ports (`+1000 * slot` or `:0`), injected `Clock`/`Ids` aligned with DB `NOW()`, and unit self-tests for harness configs and timeouts.

## Step 1 — Plan Scope & Run Gated Verification

```bash
node scripts/harness-gate.mjs --plan --base main --resume --stamp-dir .scratch/stamps --format json
node scripts/harness-gate.mjs --cmd "npm test" --heavy-slot --check-hooks --min-tests 1 --stamp-dir .scratch/stamps --format json
node scripts/harness-gate.mjs --shell --cmd "npm test 2>&1 | tail -n 40" --format json
node scripts/floor-guard.mjs --base main --base-report .scratch/base.xml --head-report .scratch/head.xml --format json
```

- `scripts/harness-gate.mjs` exits: `0` pass, `1` cmd fail, `2` usage/parse, `7` `executed_tests < min`, `8` coverage drop, `9` locked test edited, `11` tampered `core.hooksPath`, `75` slot busy/low disk, `124` timeout.
- `scripts/floor-guard.mjs` exits: `0` pass, `1` dropped IDs/skips, `2` usage/parse (`--quality-change-trailer` checks `Quality-change:`).

## Step 2 — Load Only the Matching Reference

| Trigger | Reference |
| --- | --- |
| Disposable `tmpfs`/template DBs, pool `53300`, migrations, `2 s` drain, janitors | [references/db-isolation-teardown.md](references/db-isolation-teardown.md) |
| Browser component/E2E harnesses, viewports, settled waits, visual baselines, wire stubs | [references/real-browser-harnesses.md](references/real-browser-harnesses.md) |
| Offline WARC/cassette replay, loopback TLS fakes, DST 4-seam fault injection | [references/replay-dst-harnesses.md](references/replay-dst-harnesses.md) |
| Lifecycle moments, fail-open scope, `--resume`, billing stops, immutable CI, reporters | [references/tiered-ci-and-economics.md](references/tiered-ci-and-economics.md) |
| Flakiness math, `retries=0`, ticketed quarantine, skip ratchets, coverage floors | [references/flakiness-and-ratchets.md](references/flakiness-and-ratchets.md) |
| N+1 SQL / per-unit `counted-work` registers, `+1` probes, 4 blind spots, open-loop load | [references/counted-work-and-load.md](references/counted-work-and-load.md) |

## Step 3 — Delegate Stack & Peer Lifecycles (DRY)

Load at most one matching stack pack; otherwise inspect repository manifests and runner configs:
- `stack-typescript`: load its `references/testing-and-perf.md` and its `references/v0-toolchain.md`.
- `stack-postgres-data`: load its `references/testing-and-perf.md` and its `references/migrations-rls.md`.
- `stack-web-ui`: load its `references/testing-and-perf.md` and its `references/a11y-rendering.md`.
- `stack-python`: load its `references/testing-and-perf.md` and its `references/v0-toolchain.md`.
- `stack-go`: load its `references/testing-and-perf.md` and its `references/v0-toolchain.md`.
- `stack-rust`: load its `references/testing-and-perf.md` and its `references/v0-toolchain.md`.
- `stack-c-cpp`: load its `references/testing-and-perf.md` and its `references/v0-toolchain.md`.
- **Peers:** Load `spec-tdd` if installed for test/oracle authoring (fallback: derive assertions from specs first). Load `proof-pruning` if installed for pruning, seam removal, or diff mutation (fallback: prove zero unique kills before deleting).
- **Subagents:** Spawn read-only investigators in a **fresh context window** (one subsystem each); if unavailable, run sequentially with a **clean context reset** between subsystems.

## Done When

1. `node scripts/harness-gate.mjs` exits `0` (`executedTests >= 1`, intact `core.hooksPath`, log saved, `HEAD^{tree}` stamp written on clean trees).
2. `node scripts/floor-guard.mjs` exits `0` (`droppedIds: []` or owner-approved `Quality-change:`, zero unapproved skips).
3. One seeded fault (`+1` SQL query, zero-test run, or synthetic skip) proves the gate fails red before reporting green.
