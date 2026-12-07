# Adaptive Test Execution, 2-Stage Resume, Caching, Sharding, and Signal Teardown

Use this reference when sizing test worker concurrency dynamically across laptops and CI containers, configuring preflight and 3-regime fail-fast, enabling 2-stage post-fix resumption, guarding L1–L4 caches, planning LPT duration shards, or enforcing clean process-group teardown. Mechanics live across three zero-dependency Node 22 sibling CLIs (zero `.sh` wrappers):

- [scripts/gate-probe.mjs](../scripts/gate-probe.mjs) — host/container telemetry, worker sizing, and fast preflight (`--probe`, `--workers-for <profile>`, `--sample-sec 0|1`, `--preflight`).
- [scripts/gate-resume.mjs](../scripts/gate-resume.mjs) — Stage 1 failed-first resume commands, LPT duration sharding, EWMA duration updates, and regime policy (`--resume-plan`, `--lpt-plan`, `--regime`).
- [scripts/harness-gate.mjs](../scripts/harness-gate.mjs) — gated command execution, fail-open `--plan --resume`, composite-keyed `--stamp-dir`, atomic `--heavy-slot` admission, and `--drain-ms` process-group teardown (also dispatches probe and resume flags).

## 1. Dynamic CPU, RAM, and cgroup v2/PSI Parallelism

Query live host or container headroom before spawning heavy suites (resolve `<skill-dir>` as the directory containing `SKILL.md`):

```bash
node <skill-dir>/scripts/gate-probe.mjs --repo <target-repo> --probe --workers-for unit --sample-sec 0 --other-slots 0 --format json
node <skill-dir>/scripts/gate-probe.mjs --repo <target-repo> --probe --workers-for pg-integration --sample-sec 1 --max-connections 300 --pool-max 5 --format json
```

(`node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo>` also accepts `--probe`, `--workers-for <profile>`, `--sample-sec 0|1`, and `--preflight`.)

### Portable Host & Container Probes

- **macOS (`darwin`):** Read `sysctl -n hw.ncpu`, `sysctl -n hw.memsize`, `sysctl -n kern.memorystatus_vm_pressure_level` (`1` normal, `2` warn, `4` critical), and `LC_ALL=C vm_stat` reclaimable headroom `(free + speculative + purgeable + File-backed) * page_size` plus `Swapouts` delta (never raw `swap used`, which lingers long after pressure clears). When `--sample-sec 1`, wrap `vm_stat` around one shared `1 s` `iostat -n0 -c 2 -w 1` window and read the line-2 idle column (`idle% * C_eff / 100`).
- **Linux (`linux`):** Walk `/proc/self/cgroup` (`0::`) through every ancestor directory under `/sys/fs/cgroup` and feature-detect cgroup v2 via `cgroup.controllers` (falling back to `/proc/meminfo` and `nproc` when absent). Compute:
  - `C_eff = min(nproc, count(cpuset.cpus.effective), ancestor_min(floor(cpu.max quota/period)))`
  - `M_eff = min(MemTotal, ancestor_min(memory.max, memory.high))`
  - `M_headroom = min(MemAvailable, min_ancestor(limit_d - max(0, memory.current_d - inactive_file_d)))` across constrained ancestor cgroup levels from each level's `memory.current` and `memory.stat`
  - Scale host `load1` against host CPU count (`C_eff * max(0, 1 - load1 / host_nproc)`) so container CPU quotas do not mis-scale host load averages.
  - PSI `memory.pressure` / `cpu.pressure` (`some avg10`, `full avg10`), reporting `"unavailable"` when absent (never forcing blind `W = 1` solely on missing PSI). When `--sample-sec 1`, sample `/proc/vmstat` `pswpout` and `/proc/stat` idle delta in one `1 s` window.
- **Degraded sandbox telemetry:** When container or sandbox policies deny reading `sysctl`, `vm_stat`, `/proc`, or `/sys/fs/cgroup` (or telemetry is missing/unreadable), record an explicit **`degraded`** telemetry input state (with concrete reasons in the JSON payload) instead of pretending host headroom is healthy. Fall back conservatively to Node `os.availableParallelism()`, `os.totalmem()`, `os.freemem()`, and `os.loadavg()` — when memory headroom is unreadable (`null`, distinct from an observed `0`), admit conservatively at `W = 1` rather than falsely failing with `exit 75`.
- **Latency & container fallbacks:** Default `--sample-sec 0` (`< 30 ms`) for fast/unit tiers and `--sample-sec 1` for heavy tiers (never sequential `2 s` sleeps). Feature-detect `systemd-run --user --scope` before using it because headless containers often lack D-Bus (fall back to process-group isolation). Raise soft FD limits (`ulimit -Sn`) toward `min(65536, hard)` and warn below `8192`.

### Sizing Formula & Asymmetric Hysteresis

```text
C_reserve  = (C_eff >= 4) ? max(1, round(0.12 * C_eff)) : 0
C_cotenant = S_other * max(1, round(0.12 * C_eff))
M_reserve  = max(1.5, 0.12 * M_eff)
C_avail    = min(max(1, C_eff - C_reserve - C_cotenant), max(1, round(C_idle)))
M_avail    = max(0.0, M_headroom - M_reserve)
W          = clamp(min(W_cap, floor(C_avail / cpu_w), floor(M_avail / ram_w_gb)), 1, W_cap)
```

- **Small-runner sizing (`< 4` cores):** Setting `C_reserve = 0` on `< 4` cores paired with the proportional idle gate `C_idle < 0.35 * C_eff` *allows* `W = 2` on 2-vCPU / 7 GiB CI runners, subject to live RAM headroom (`M_avail`), CPU/memory pressure, ancestor cgroup v2 `min(cpu.max)` / `min(memory.max)` caps, and DB connection slots (`max_connections` / `pool_max`).
- **Hard refusal (`exit 75`):** Only when free disk `< --min-disk-gb` (default `5 GiB`), observed `M_headroom < ram_w_gb + 0.5`, or critical pressure persists (`darwin level >= 4` or `linux PSI mem full avg10 >= 10%`).
- **Anti-starvation (`S_other == 0`):** With zero peer heavy slots and pressure `< critical`, always admit immediately (at `W = 1` under soft pressure).
- **Serial fallback (`W = 1`):** Trigger on `C_idle < 0.35 * C_eff`, macOS `level >= 2`, `swapouts > 0`, Linux `PSI mem some >= 15%`, `PSI mem full >= 2%`, `PSI cpu some >= 30%`, `pswpout > 0`, or `M_avail < 2 * ram_w_gb`.
- **Asymmetric hysteresis & RAFT rule:** Shed extra workers only at batch boundaries (never kill healthy in-flight tests); evicted workers never rejoin the same run. Never auto-retry a `W > 1` failure at `W = 1` to certify a merge gate.

| Profile | Runners | `cpu_w` | `ram_w_gb` | `W_cap` | Runner Knob |
| --- | --- | ---: | ---: | --- | --- |
| `unit` | Vitest, Jest, pytest, `go test` | `0.5–1.0` | `0.35` | `min(12, max(min(2, C_eff), floor(0.65 * C_eff)))` | `--maxWorkers` / `-n` / `-p` |
| `ts-build` | Turborepo lint/typecheck/build | `1.0` | `2.0` | `min(4, M_avail / 2)` | `turbo --concurrency=W` |
| `browser-unit` | Vitest Browser (Chromium) | `1.2` | `1.25` | `min(6, C_eff / 2)` | `--maxWorkers=W` |
| `e2e-browser` | Playwright E2E + app stack | `1.5` | `2.0` | `min(8, C_eff / 2)` (**cap `workers <= 2`** against a single shared local backend/DB) | `playwright --workers=W` |
| `pg-integration` | Postgres + API/ORM suites | `1.5` | `2.5` | `min(4, 0.7 * max_conn / pool_max)` | `-j W` + `--max-connections`/`--pool-max` |
| `rust-nextest` | `cargo` + `cargo-nextest` | `1.0` | `1.0` | `C_avail` | `CARGO_BUILD_JOBS`, `-j W` |
| `ios-sim` | `xcodebuild` + CoreSimulator | `2.5` | `7.0` (+4 GiB build reserve) | `3` | Dynamic `test-without-building` slots |

## 2. Two-Stage Post-Fix Resumption

Bare `HEAD^{tree}` stamps invalidate on every code edit, while blind `--from <step>` risks false greens. Persist `.gate-state.json` under `<git-common-dir>/gate-state/<repo-hash>.json` (or `--state-file`), storing `schemaVersion: 1`, `hostFingerprint`, `lastTreeOid`, `updatedAt`, `ttlSeconds` (`86400`, overridden by `--stamp-ttl-sec`), `failedTests`, and `steps`.

- **Atomic fenced locking on `.gate-state.json`:** Wrap every read-modify-write cycle on `.gate-state.json` in a cross-OS atomic lock (lockdir or `O_EXCL` lockfile). Never reclaim a lock purely by age while `owner.pid` is positively alive on the same host; fence writes by verifying the lock ownership token before flushing (`fsync`) and executing atomic `rename`. Temp-file `rename` alone loses concurrent updates across parallel worktrees or sibling steps.

```bash
node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --plan --base main --resume --cmd "npm test" --step-id unit --declared-env NODE_ENV,TZ --state-file .scratch/gate-state.json --stamp-dir .scratch/stamps --format json
node <skill-dir>/scripts/gate-resume.mjs --repo <target-repo> --resume-plan --state-file .scratch/gate-state.json --cmd "npm test" --step-id unit --declared-env NODE_ENV,TZ --min-tests 1 --regime local --format json
```

### Stage 1 — Failed-First Verification (`2–15 s` Local Proof; Never a Merge Proof Alone)

When `failedTests` is non-empty, `node <skill-dir>/scripts/gate-resume.mjs --repo <target-repo> --resume-plan --state-file <path> --regime local` (or `<skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --plan --resume`) targets only failed test IDs under Regime 2 fail-fast. When a subsequent re-run fails without producing a fresh JUnit report (for example, a compile or syntax error), preserve prior `failedTests` for that `stepId` so Stage 1 does not lose failure targeting.

| Runner | Stage 1 Safe Command | Gotcha Prevented |
| --- | --- | --- |
| **Vitest** | `5.1+` + cache: `vitest run --last-failed --bail=1`; `< 5.1` or missing cache: `vitest run <files> -t "<escaped>" --bail=1` | `--last-failed` requires `5.1+`; regex-escape `-t`. |
| **Playwright** | `--last-failed --max-failures=1` ONLY after asserting non-empty `--last-failed-file` AND matching project/run metadata (`--playwright-project <name>`); else `playwright test <files> --grep "<escaped>" -x` | Empty/missing `.last-run.json` silently runs the full suite; shared `outputDir` or mismatched project metadata collides without `--last-failed-file` and `--playwright-project`. |
| **Jest** | Drive from `.gate-state.json`: `jest <files> -t "<escaped>" --bail=1` | In Jest 30 non-watch CLI, `--onlyFailures` selects **`0` tests** without failure history (or with `--no-cache`), whereas watch mode can fall back to the full test list. |
| **`cargo-nextest`** | Default Stage 1 to JUnit `-E 'binary_id(=<bin>) & test(=<name>)' --fail-fast` (batched under `ARG_MAX`) | `-R latest` also runs cancelled/unrun and new tests and exits `5`; reserve `-R latest` for Stage 2 with exit `5` handling. |
| **`pytest`** | `pytest <nodeid...> -x` or `pytest --lf --lfnf=none -x` (widen on exit `5`) | `--lfnf=none` stops an empty `.pytest_cache` from silently running the full suite; **exit `5` (`NO_TESTS_COLLECTED`) MUST widen** to affected files or Stage 2 scope (never pass green with `0` executed tests). |
| **Go (`go test`)** | Parse `go test -json` terminal `(Package, Test)` failures; run `go test -json -count=1 -failfast ./pkg -run '^<RE2-escapedTop>$/^<RE2-escapedSub>$'` (group with `\|` ONLY for slash-free top-level tests) | Emitting `-json` preserves structured gate parsing; `go test` splits `-run` on `/` and compiles each segment as RE2 (unescaped metacharacters or `^(TestA/sub\|TestB)$` mis-match or fail); `-count=1` bypasses `GOCACHE`. |
| **CTest (`ctest`)** | `ctest --rerun-failed --output-on-failure --stop-on-failure` | Requires a fresh `Testing/Temporary/LastTestsFailed.log` from the prior run; verify `executedTests >= 1` (via `ctest` parser or fresh `--junit-file`) and widen to Stage 2 if zero tests run. |
| **`xcodebuild`** | `test-without-building -only-testing:"Target/Class/Method"` (fall back to enclosing `Target/Suite` for parameterized Swift `@Test` args) | Misspelled filters exit `0` with `0` tests; assert `executed >= len(failedIds)`. |

### Stage 2 — Unified Proof Identity, Working-Tree `inputDigest`, and Stamp Safety

- **Length-prefixed working-tree byte hashing:** Compute `inputDigest` via SHA-256 with length-prefixed relative paths and file byte payloads (`<pathLen>:<relPath>\0<byteLen>:<bytes>`) over actual **working-tree file bytes** (NOT Git `blob_oid`, which misses untracked fixtures, generated code, and gitignored `.env*`). Include gitignored `.env*` files AND all dependency lockfiles (`Cargo.lock`, `yarn.lock`, `uv.lock`, `Gemfile.lock`, `poetry.lock`, `composer.lock`, `package-lock.json`, `pnpm-lock.yaml`, etc.); exclude ONLY gate-owned lock/temp artifacts (`.gate-state.json*`, `harness-gate-slot-*.lock*`, `*.tmp`, `*.lock.reclaim*`). Fold `gateId/tier`, `canonicalArgv`, `hostFingerprint`, step `inputs`, declared env vars, schema/quarantine hashes, and global invalidation files (manifests, runner/build configs, `docker-compose*`, `Dockerfile*`, browser revisions).
- **Declared env & coverage policy folding:** Pass `--declared-env <KEY1,KEY2>` so sorted `KEY=VALUE` pairs fold into the proof key (`declaredEnvDigest`), and fold active coverage policy (`--coverage-metric line|branch`, `--baseline-coverage`, `--max-drop-pp`, defaulting to `0.5` pp unless `--freshbrew` / `--max-drop-pp 2.5` is set). Reject stale `--coverage-file` and `--junit-file` receipts not updated during the current run.
- **Fail-open default:** Single-package repos or steps without an explicit workspace DAG or `inputs` hash the full working-tree digest.
- **Pre/post clean-tree & digest TOCTOU guard:** Before spawning `--cmd`, positively verify `git status` clean tree (`ok === true`) and capture pre-run `treeHash` + `inputDigest`. After `--cmd` exits, re-verify clean tree (`ok === true`) AND confirm `postTreeHash === preTreeHash` and `postInputDigest === preInputDigest`. Withhold stamp and Stage 2 pass publication on any drift (`in_flight_tree_drift`) or failed git inspection (`git_status_failed`).
- **Newer-failure stamp supersession:** When a run fails (`!ok`) with `--stamp-dir` active, atomically overwrite the proof key's stamp with a failure record (`outcome: "fail"`), invalidating any earlier pass stamp (`superseded_by_failure`) until a new clean green run succeeds.
- **Playwright `flaky` retry provenance:** Any Playwright run reporting `flaky > 0` (JSON or text epilogue) propagates `retried: true`, blocking proof-stamp minting and Stage 2 cache reuse.
- **Narrowing env rejection in execution mode:** `NARROWING_ENV_VARS` (`PYTEST_ADDOPTS`, `VITEST_TEST_NAME_PATTERN`, `PLAYWRIGHT_GREP`, `NEXTEST_FILTER`, `JEST_TEST_NAME_PATTERN`) are rejected not only in `--preflight` but also during `--cmd` execution (`exit 75`, `narrowing_env_active`) unless `--allow-narrowed-env` is passed — and runs with `--allow-narrowed-env` NEVER mint proof stamps or Stage 2 passes.
- **Composite proof-reuse key & predicates (reuse a Stage 2 record or `--stamp-dir` stamp iff ALL hold):**
  1. Key equality on **`gateId/tier`**, **`inputDigest`** (incl. gitignored `.env*` & dependency locks), **`declaredEnvDigest`**, **`coveragePolicy`**, **`canonicalArgv`**, **`parser`**, **`minTests`**, and **`hostFingerprint`**.
  2. **`ok === true`** (`status === "pass"`, `outcome !== "fail"`, and `exitCode === 0`).
  3. **Retry-Exclusion Invariant:** **`retried === false`** (including Playwright `flaky === 0`).
  4. **Structured proof floor:** **`parser !== "none"`** and **`executedTests >= minTests`**.
  5. **Freshness & determinism:** **`ttl`** (`age <= --stamp-ttl-sec`, default `86400`, enforced in both persistence and reuse checks) and `stochastic === false` (ban cross-commit reuse for perf, soak, fuzz, proptest, or release tiers).
- Dirty working trees may run Stage 1 locally but never stamp clean merge proofs.

## 3. Three-Regime Fail-Fast

In `<skill-dir>/scripts/harness-gate.mjs` and `<skill-dir>/scripts/gate-resume.mjs`, `--regime` emits a **post-run circuit-breaker decision (`failFast.mode: "post_run_advisory"`)** for an external orchestrator (CI workflow or multi-step runner) to stop subsequent steps. For live mid-run stops inside a single test process, pair `--regime` with the runner's native bail flags (`--bail=1`, `-x`, `--fail-fast`, `-failfast`, `--stop-on-failure`, `--max-failures`).

1. **Regime 1 — Preflight (`< 3 s`, `exit 75` `EX_TEMPFAIL`):** Run `node <skill-dir>/scripts/gate-probe.mjs --repo <target-repo> --preflight [--require-bins <csv>] [--check-clean] [--check-hooks] --format json` before compile or browser boot. Verify disk `>= 5 GiB`, pressure `< critical`, FD `< 8192` warning, hook integrity (`exit 11`), and reject `NARROWING_ENV_VARS` (`PYTEST_ADDOPTS`, `VITEST_TEST_NAME_PATTERN`, `PLAYWRIGHT_GREP`, `NEXTEST_FILTER`, `JEST_TEST_NAME_PATTERN`). Never publish a red commit status on `exit 75`.
2. **Regime 2 — Local Inner-Loop & Stage 1 (`--regime local`):** Stop on the first failing test via native bail flags (`--bail=1`, `-x`, `--fail-fast`, `-failfast`, `--stop-on-failure`, `--continue=never`). Exception: single-pass static typecheckers and static linters emit all errors in one pass.
3. **Regime 3 — PR / Pre-Merge CI (`--regime ci`):** Enforce inter-tier stop (fast static tier green before heavy tiers), collect full diagnostics inside fast tiers, and trip the heavy-tier circuit breaker (`post_run_advisory`) at `> 15` failures (`--max-failures`), `>= 3` failing packages (`--max-failed-pkgs`), or infra exits (`75`/`137`) while **preserving green step records** for Stage 2 resume.

## 4. Safe L1–L4 Caching and Six Poisoning Defenses

| Layer | Cached Artifact | Key Inputs & Storage Policy |
| --- | --- | --- |
| **L1 Step/Pkg** | Green verdict + JUnit/CTRF (`<skill-dir>/scripts/harness-gate.mjs`, Turbo, `GOCACHE`) | Unified composite key (`gateId/tier`, `inputDigest`, `declaredEnvDigest`, `coveragePolicy`, `canonicalArgv`, `parser`, `minTests`, `hostFingerprint`) in `<git-common-dir>/gate-state/` (`24–48 h` TTL); configure root `turbo.json` with **`futureFlags.affectedUsingTaskInputs: true`** (never top-level `affectedUsingTaskInputs: true`); bypass via `TURBO_FORCE=true` / `-count=1` on release. |
| **L2 Build** | `.next/**` (excl. `.next/cache`), `target/`/`sccache`, `DerivedData` | Source closure + compiler/SDK + lockfile + build flags; lock or isolate `DerivedData` per worktree. |
| **L3 DB Templates** | Pre-migrated `template_<hash>` DBs | Delegate all `tmpfs`/`template_*` and teardown mechanics exclusively to [db-isolation-teardown.md](db-isolation-teardown.md). |
| **L4 Tool Binaries** | `PLAYWRIGHT_BROWSERS_PATH`, persistent simulators, container images | Lockfile version / runtime ID in host-global read-only store; never re-download browsers per worktree. |

**Six cache-poisoning defenses:**
1. Enforce strict env mode (`envMode: "strict"`), reject `NARROWING_ENV_VARS` in both preflight and execution modes, declare behavior-changing env vars via `--declared-env`, and remember **`passThroughEnv` is unhashed** (never place behavior-changing flags or test filters in `passThroughEnv`).
2. Hash `.sql`, `.json`, `.env*` (including gitignored `.env*`), dependency `.lock` files, `.snap`, and `migrations/` into `inputs` or fail open.
3. Enforce the **Retry-Exclusion Invariant** (`retried === false`, including Playwright `flaky === 0`; see [flakiness-and-ratchets.md](flakiness-and-ratchets.md) for retry/quarantine math).
4. Include immediate upstream `artifactDigest` to prevent Frankenbuilds, and remember **`SOURCE_DATE_EPOCH` normalizes timestamps only** (it does not eliminate non-deterministic file ordering, embedded absolute paths, or runtime randomness).
5. Ban cross-commit caching for stochastic/release tiers.
6. Keep remote caches read-only on laptops and PRs (writes from hermetic CI builders only), and remember **read-only remote caches can still expose read data** to PR readers (never write secrets, credentials, or private fixtures into cached outputs).

## 5. LPT Duration Sharding and Unconditional `-pgid` Teardown

```bash
node <skill-dir>/scripts/gate-resume.mjs --repo <target-repo> --lpt-plan --shards 4 --tests-file tests.txt --durations-file dur.json --boot-sec 12 --format json
node <skill-dir>/scripts/gate-resume.mjs --repo <target-repo> --tests-file tests.txt --shard-junits s1.xml,s2.xml --shard-exit-codes 0,0 --format json
node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --cmd "npm run test:integration" --heavy-slot --drain-ms 2000 --min-tests 1 --format json
```

- **Candidate-schedule LPT & break-even gate (`--lpt-plan`):** Cap candidate shard counts by `bootCap = floor(total / (2 * bootSec))` when `bootSec > 0` (falling back to `1` when `total < 2 * bootSec`) and by `min(requestedShards, unitCount)`. For each candidate `k` in `1..min(requestedShards, bootCap, unitCount)`, assign units descending by estimated duration (unknowns default to `p75` of known durations, `1.0 s` when empty) onto the lowest-load shard and select the smallest `k` minimizing **`makespan(k) + bootSec`** — preserving monotonicity in `requestedShards` without degrading schedules where adding a shard genuinely reduces makespan.
- **Stale-key pruning & clamped EWMA (`--update-durations`):** On full runs, intersect duration keys with the active listing so deleted/renamed keys never linger; on partial runs, prune after `>= 3` missed full runs. Update **only on green (`exit == 0`), zero-failed-testcase JUnit, non-stalled, non-critical runs** via `d_new = 0.3 * clamp(d_obs, 0.25 * d_old, 3.0 * d_old) + 0.7 * d_old`.
- **Shard completeness (`--shard-junits <csv>` + `--shard-exit-codes <csv>`):** Pass `--shard-exit-codes <csv>` length-matched to `--shard-junits` (all `0` required for `ok: true`; any non-zero shard exit code fails with `exit 1`). Validate structural JUnit completeness (rejecting truncated XML missing closing `</testsuite>`, `</testsuites>`, or `</testcase>` into `unreadableFiles`/`truncatedFiles`), reject ANY failed or errored testcase (`failedIds.length > 0` -> `exit 1`), and verify exact canonical `(suite, test)` tuple equality with zero missing, duplicated, or unexpected tuples. Never accept a bare test-name set union, which collides across suites and masks mid-run shard crashes.
- **Unconditional `-pgid` & Windows tree teardown:**
  - **POSIX:** Spawn every `--cmd` child in its own process group (`detached: true`), trap `SIGHUP`, `SIGINT`, `SIGTERM` (and other fatal signals), emit **`SIGTERM` to `-pgid`**, drain `--drain-ms`, escalate to **`SIGKILL` on `-pgid`**, verify zero surviving `-pgid` descendants remain (`process.kill(-pgid, 0)` returns `ESRCH`) before releasing `--heavy-slot` locks, and exit with exact **`128 + sigNum`** (`129` `SIGHUP`, `130` `SIGINT`, `143` `SIGTERM`). On normal exit (`code === 0`), also check for surviving `-pgid` background descendants and sweep (`SIGTERM` -> `SIGKILL`) before releasing `--heavy-slot`.
  - **Windows:** On timeout, signal, or teardown, invoke **`taskkill /PID <pid> /T /F`** unconditionally (never falling back to direct-child `child.kill("SIGTERM")`, which orphans grandchildren) before releasing locks, reporting `teardownMode: "windows_taskkill_force"` honestly. Do **not** assume graceful `CTRL_BREAK_EVENT` delivery or Windows Job Object containment until native Job Object containment is implemented and verified on Windows.
  - **DB drain contract:** Default `--drain-ms` is `1000 ms` (`800–2,000 ms` general range), and **DB profiles (`pg-integration` or any suite holding database pools) MUST pass `--drain-ms >= 2000`** to preserve the `2 s` pool-drain window in [db-isolation-teardown.md](db-isolation-teardown.md).

## 6. Anti-Overengineering Guardrails

- **No custom AST/bytecode RTS graph:** Method-level RTS costs `2.8x–7x` `RetestAll` and misses reflection; delegate to native runner graphs and Level 2 fail-open scope ([tiered-ci-and-economics.md](tiered-ci-and-economics.md)).
- **No ML predictive test selection:** Requires huge commit volume, continuous retraining, and post-submit bisection; use fail-open package scope + L1 cache + periodic full backstops.
- **No custom remote-cache / REAPI v2 cluster:** Remote caches hurt short builds; rely on Turborepo/Bazel/`sccache`/CI caches only on long builds.
- **No mid-test dynamic PID killing or throttling:** Corrupts fixtures and creates RAFT flakes; size concurrency pre-admission and shed only at batch boundaries.
- **No merge-gate same-process retries, cross-commit stochastic caching, or skill evals in gate scripts:** Keep `retries = 0` on gates, ban cross-commit stochastic/release reuse, and route skill behavioral evals exclusively via `author-skill`'s `references/llm-eval-handoff.md` (if installed; else hand off to the external eval repo).
