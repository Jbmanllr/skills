# Adaptive Test Execution, 2-Stage Resume, Caching, Sharding, and Signal Teardown

Use this reference when sizing test worker concurrency dynamically across laptops and CI containers, configuring preflight and 3-regime fail-fast, enabling 2-stage post-fix resumption, guarding L1–L4 caches, planning LPT duration shards, or enforcing clean process-group teardown. All mechanics consolidate into zero-dependency Node 22 `scripts/harness-gate.mjs` (zero `.sh` wrappers).

## 1. Dynamic CPU, RAM, and cgroup v2/PSI Parallelism (`CAP-15v2`)

Query live host or container headroom before spawning heavy suites:

```bash
node scripts/harness-gate.mjs --probe --workers-for <profile> --sample-sec 0 --other-slots 0 --format json
```

### Portable Host & Container Probes (`REF-12`)

- **macOS (`darwin`):** Read `sysctl -n hw.ncpu`, `sysctl -n hw.memsize`, `sysctl -n kern.memorystatus_vm_pressure_level` (`1` normal, `2` warn, `4` critical), and `LC_ALL=C vm_stat` reclaimable headroom `(free + speculative + purgeable + File-backed) * page_size` plus `Swapouts` delta (never raw `swap used`, which lingers long after pressure clears). When `--sample-sec 1`, wrap `vm_stat` around one shared 1 s `iostat -n0 -c 2 -w 1` window and read the line-2 idle column (`idle% * C_eff / 100`).
- **Linux (`linux`):** Walk `/proc/self/cgroup` (`0::`) to `/sys/fs/cgroup` and feature-detect cgroup v2 via `cgroup.controllers` (falling back to `/proc/meminfo` and `nproc` when absent). Compute:
  - `C_eff = min(nproc, count(cpuset.cpus.effective), floor(cpu.max quota/period))`
  - `M_eff = min(MemTotal, ancestor_min(memory.max, memory.high))`
  - `M_headroom = min(MemAvailable, M_cg_limit - (memory.current - inactive_file))` from `memory.stat`
  - PSI `memory.pressure` / `cpu.pressure` (`some avg10`, `full avg10`), reporting `"unavailable"` when absent (never forcing blind `W = 1` on missing PSI). When `--sample-sec 1`, sample `/proc/vmstat` `pswpout` and `/proc/stat` idle delta in one 1 s window.
- **Latency & container fallbacks:** Default `--sample-sec 0` (`< 30 ms`) for fast/unit tiers and `--sample-sec 1` for heavy tiers (never sequential 2 s sleeps). Feature-detect `systemd-run --user --scope` before using it because headless containers often lack D-Bus (fall back to process-group isolation). Raise soft FD limits (`ulimit -Sn`) toward `min(65536, hard)` and warn below `8192`. On Windows or unreadable probes, fall back to Node `os.availableParallelism()`, `os.totalmem()`, `os.freemem()`, and `os.loadavg()`.

### Sizing Formula (`REF-11`) & Asymmetric Hysteresis

```text
C_reserve  = (C_eff >= 4) ? max(1, round(0.12 * C_eff)) : 0
C_cotenant = S_other * max(1, round(0.12 * C_eff))
M_reserve  = max(1.5, 0.12 * M_eff)
C_avail    = min(max(1, C_eff - C_reserve - C_cotenant), max(1, round(C_idle)))
M_avail    = max(0.0, M_headroom - M_reserve)
W          = clamp(min(W_cap, floor(C_avail / cpu_w), floor(M_avail / ram_w_gb)), 1, W_cap)
```

- **2-vCPU CI fix:** Setting `C_reserve = 0` for `C_eff < 4` paired with the proportional idle gate `C_idle < 0.35 * C_eff` keeps `W = 2` viable on 2-vCPU / 7 GiB CI runners.
- **Hard refusal (`exit 75`):** Only when free disk `< --min-disk-gb` (default `5 GiB`), `M_headroom < ram_w_gb + 0.5`, or critical pressure persists (`darwin level >= 4` or `linux PSI mem full avg10 >= 10%`).
- **Anti-starvation (`S_other == 0`):** With zero peer heavy slots and pressure `< critical`, always admit immediately (at `W = 1` under soft pressure).
- **Serial fallback (`W = 1`):** Trigger on `C_idle < 0.35 * C_eff`, macOS `level >= 2`, `swapouts > 0`, Linux `PSI mem some >= 15%`, `PSI mem full >= 2%`, `PSI cpu some >= 30%`, `pswpout > 0`, or `M_avail < 2 * ram_w_gb`.
- **Asymmetric hysteresis & RAFT rule:** Shed extra workers only at batch boundaries (never kill healthy in-flight tests); evicted workers never rejoin the same run. Never auto-retry a `W > 1` failure at `W = 1` to certify a merge gate.

| Profile | Runners | `cpu_w` | `ram_w_gb` | `W_cap` | Runner Knob |
| --- | --- | ---: | ---: | --- | --- |
| `unit` | Vitest, Jest, pytest, `go test` | `0.5–1.0` | `0.35` | `min(12, 0.65 * C_eff)` | `--maxWorkers` / `-n` / `-p` |
| `ts-build` | Turborepo lint/typecheck/build | `1.0` | `2.0` | `min(4, M_avail / 2)` | `turbo --concurrency=W` |
| `browser-unit` | Vitest Browser (Chromium) | `1.2` | `1.25` | `min(6, C_eff / 2)` | `--maxWorkers=W` |
| `e2e-browser` | Playwright E2E + app stack | `1.5` | `2.0` | `min(8, C_eff / 2)` | `playwright --workers=W` |
| `pg-integration` | Postgres + API/ORM suites | `1.5` | `2.5` | `min(4, 0.7 * max_conn / pool_max)` | `-j W` + `--max-connections`/`--pool-max` |
| `rust-nextest` | `cargo` + `cargo-nextest` | `1.0` | `1.0` | `C_avail` | `CARGO_BUILD_JOBS`, `-j W` |
| `ios-sim` | `xcodebuild` + CoreSimulator | `2.5` | `7.0` (+4 GiB build reserve) | `3` | Dynamic `test-without-building` slots |

## 2. Two-Stage Post-Fix Resumption (`CAP-41`, `REF-13`/`REF-14`)

`HEAD^{tree}` stamps invalidate on every code edit, while blind `--from <step>` risks false greens. Persist atomic `.gate-state.json` (temp file + `rename`) under `<git-common-dir>/gate-state/<repo-hash>.json` (or `--state-file`), storing `schemaVersion: 1`, `hostFingerprint`, `lastTreeOid`, `updatedAt`, `ttlSeconds` (`86400`), `failedTests`, and `steps`.

### Stage 1 — Failed-First Verification (`2–15 s` Local Proof; Never a Merge Proof Alone)

When `failedTests` is non-empty, `scripts/harness-gate.mjs --plan --resume --state-file <path>` (or `--resume-plan`) targets only failed test IDs under Regime 2 fail-fast (`REF-13`):

| Runner | Stage 1 Safe Command | Gotcha Prevented |
| --- | --- | --- |
| **Vitest** | `5.1+` + cache: `vitest run --last-failed --bail=1`; `< 5.1` or missing cache: `vitest run <files> -t "<escaped>" --bail=1` | `--last-failed` requires `5.1+`; regex-escape `-t`. |
| **Playwright** | `--last-failed --max-failures=1` ONLY after asserting non-empty `--last-failed-file`; else `playwright test <files> --grep "<escaped>" -x` | Empty/missing `.last-run.json` silently runs the full suite; shared `outputDir` collides without `--last-failed-file`. |
| **Jest** | Drive from `.gate-state.json`: `jest <files> -t "<escaped>" --bail=1` | `--onlyFailures` silently runs all tests when cache is empty or `--no-cache` is set. |
| **`cargo-nextest`** | Default Stage 1 to JUnit `-E 'binary_id(=<bin>) & test(=<name>)' --fail-fast` (batched under `ARG_MAX`) | `-R latest` also runs cancelled/unrun and new tests and exits `5`; reserve `-R latest` for Stage 2 with exit `5` handling. |
| **`pytest`** | `pytest <nodeid...> -x` or `pytest --lf --lfnf=none -x` | `--lfnf=none` stops an empty `.pytest_cache` from running the full suite. |
| **Go (`go test`)** | Per-subtest `go test -count=1 -failfast ./pkg -run '^TestA$/^sub$'` (group with `\|` ONLY for slash-free top-level tests) | `go test` splits `-run` on `/`; `^(TestA/sub\|TestB)$` crashes with invalid regex; `-count=1` bypasses `GOCACHE`. |
| **`xcodebuild`** | `test-without-building -only-testing:"Target/Class/Method"` (fall back to enclosing `Target/Suite` for parameterized Swift `@Test` args) | Misspelled filters exit `0` with `0` tests; assert `executed >= len(failedIds)`. |

### Stage 2 — Working-Tree `inputDigest` Reuse (`REF-14`)

- **Working-tree byte hashing:** Compute `inputDigest` via SHA-256 over actual **working-tree file bytes** (NOT Git `blob_oid`, which misses untracked fixtures, generated code, and gitignored `.env*`), folding `stepId`, `argv`, `hostFingerprint`, step `inputs`, declared env vars, schema/quarantine hashes, and global invalidation files (lockfiles, manifests, runner/build configs, `docker-compose*`, `Dockerfile*`, browser revisions).
- **Fail-open default:** Single-package repos or steps without an explicit workspace DAG or `inputs` hash the full working-tree digest.
- **Six mandatory reuse checks (reuse iff ALL hold):**
  1. `status === "pass"` and `exitCode === 0`
  2. `inputDigest` matches
  3. **Retry-Exclusion Invariant:** `retried === false` (`ADR 0064`)
  4. `stochastic === false` (ban cross-commit reuse for perf, soak, fuzz, proptest, or release tiers)
  5. `age <= ttlSeconds`
  6. `hostFingerprint` matches
- Dirty working trees may run Stage 1 locally but never stamp clean merge proofs.

## 3. Three-Regime Fail-Fast (`CAP-40`)

1. **Regime 1 — Preflight (`< 3 s`, `exit 75` `EX_TEMPFAIL`):** Run `node scripts/harness-gate.mjs --preflight [--require-bins <csv>] [--check-clean] [--check-hooks]` before compile or browser boot. Verify disk `>= 5 GiB`, pressure `< critical`, FD `< 8192` warning, hook integrity (`exit 11`), and reject narrowing env vars (`PYTEST_ADDOPTS`, `VITEST_TEST_NAME_PATTERN`, `PLAYWRIGHT_GREP`, `NEXTEST_FILTER`, `JEST_TEST_NAME_PATTERN`). Never publish a red commit status on `exit 75`.
2. **Regime 2 — Local Inner-Loop & Stage 1 (`--regime local`):** Stop on the first failing test (`--bail=1`, `-x`, `--fail-fast`, `-failfast`, `--continue=never`). Exception: single-pass static typecheckers and static linters emit all errors in one pass.
3. **Regime 3 — PR / Pre-Merge CI (`--regime ci`):** Enforce inter-tier stop (fast static tier green before heavy tiers), collect full diagnostics inside fast tiers, and trip the heavy-tier circuit breaker at `> 15` failures (`--max-failures`), `>= 3` failing packages (`--max-failed-pkgs`), or infra exits (`75`/`137`) while **preserving green step records** for Stage 2 resume.

## 4. Safe L1–L4 Caching and Six Poisoning Defenses (`CAP-41`, `REF-17`)

| Layer | Cached Artifact | Key Inputs & Storage Policy |
| --- | --- | --- |
| **L1 Step/Pkg** | Green verdict + JUnit/CTRF (`scripts/harness-gate.mjs`, Turbo, `GOCACHE`) | `inputDigest` + `hostFingerprint` in `<git-common-dir>/gate-state/` (`24–48 h` TTL); bypass via `TURBO_FORCE=true` / `-count=1` on release. |
| **L2 Build** | `.next/**` (excl. `.next/cache`), `target/`/`sccache`, `DerivedData` | Source closure + compiler/SDK + lockfile + build flags; lock or isolate `DerivedData` per worktree. |
| **L3 DB Templates** | Pre-migrated `template_<hash>` DBs | Delegate all `tmpfs`/`template_*` and teardown mechanics exclusively to [db-isolation-teardown.md](db-isolation-teardown.md). |
| **L4 Tool Binaries** | `PLAYWRIGHT_BROWSERS_PATH`, persistent simulators, container images | Lockfile version / runtime ID in host-global read-only store; never re-download browsers per worktree. |

**Six cache-poisoning defenses:**
1. Enforce strict env mode (`envMode: "strict"`) and reject narrowing env vars.
2. Hash `.sql`, `.json`, `.env*`, `.snap`, and `migrations/` into `inputs` or fail open.
3. Enforce the **Retry-Exclusion Invariant** (`retried === false`; see [flakiness-and-ratchets.md](flakiness-and-ratchets.md) for retry/quarantine math and `ADR 0064`).
4. Include immediate upstream `artifactDigest` and clamp timestamps via `SOURCE_DATE_EPOCH` to prevent Frankenbuilds.
5. Ban cross-commit caching for stochastic/release tiers.
6. Keep remote caches read-only on laptops and PRs (writes from hermetic CI builders only).

## 5. LPT Duration Sharding (`TF-11`) and Unconditional `-pgid` Teardown (`CAP-42`)

- **Break-even gate & Graham LPT (`--shard-plan`):** Shard only when `total_duration >= 2 * K * boot_overhead` (otherwise set `effectiveShards = 1`). Sort units descending by estimated duration onto the lowest-load shard, defaulting unknown tests to `p75` of known durations (`1.0 s` when empty).
- **Stale-key pruning & clamped EWMA (`--update-durations`):** On full runs, intersect duration keys with the active listing so deleted/renamed keys never linger (`TF-11`); on partial runs, prune after `>= 3` missed full runs. Update **only on green (`exit == 0`), non-stalled, non-critical runs** via `d_new = 0.3 * clamp(d_obs, 0.25 * d_old, 3.0 * d_old) + 0.7 * d_old`.
- **Shard completeness (`--shard-junits <csv>`):** Assert `planned_listing == union(shard_junits)` with zero `not-run`, `run-twice`, `not-selected`, or unreadable XML files (`exit 1` on mismatch).
- **Unconditional `-pgid` teardown:** Every `--cmd` run in `scripts/harness-gate.mjs` spawns the child in its own process group (`detached: true` on POSIX), traps `SIGINT` (`130`), `SIGTERM` (`143`), `SIGHUP` (`129`), and Windows `SIGBREAK`, sends `SIGTERM` to `-pgid` (`taskkill /PID <pid> /T` on Windows), drains `--drain-ms` (`800–2,000 ms`, default `1000 ms`), escalates to `SIGKILL` (`-pgid` / `taskkill /T /F`), and releases `--heavy-slot` locks only after the child group exits.

## 6. Anti-Overengineering Guardrails (`DROP-11..15`)

- **`DROP-11` No custom AST/bytecode RTS graph:** Method-level RTS costs `2.8x–7x` `RetestAll` and misses reflection; delegate to native runner graphs and Level 2 fail-open scope ([tiered-ci-and-economics.md](tiered-ci-and-economics.md)).
- **`DROP-12` No ML predictive test selection:** Requires huge commit volume, continuous retraining, and post-submit bisection; use fail-open package scope + L1 cache + periodic full backstops.
- **`DROP-13` No custom remote-cache / REAPI v2 cluster:** Remote caches hurt short builds; rely on Turborepo/Bazel/`sccache`/CI caches only on long builds.
- **`DROP-14` No mid-test dynamic PID killing or throttling:** Corrupts fixtures and creates RAFT flakes; size concurrency pre-admission and shed only at batch boundaries.
- **`DROP-15` No merge-gate same-process retries, cross-commit stochastic caching, or skill evals in gate scripts:** Keep `retries = 0` on gates, ban cross-commit stochastic/release reuse, and route skill behavioral evals exclusively via `author-skill`'s `references/llm-eval-handoff.md` (if installed; else hand off to the external eval repo).
