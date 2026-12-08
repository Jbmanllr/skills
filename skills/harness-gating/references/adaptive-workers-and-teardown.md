# Adaptive Workers, Preflight, Heavy Slots, and Process-Group Teardown

Use this reference when sizing test worker concurrency dynamically across laptops and CI containers, running fast preflight checks, serializing heavy suites across parallel worktrees, or enforcing clean POSIX `-pgid` and Windows process-tree teardown. For 2-stage post-fix resume, 3-regime fail-fast, Cache L1–L4, composite proof stamps, and LPT duration sharding, see [adaptive-execution-and-resume.md](adaptive-execution-and-resume.md).

Mechanics live across two zero-dependency Node 22 CLIs (zero `.sh` wrappers):

- [scripts/gate-probe.mjs](../scripts/gate-probe.mjs) — host/container telemetry, worker sizing, and fast preflight (`--probe`, `--workers-for <profile>`, `--sample-sec 0|1`, `--preflight`).
- [scripts/harness-gate.mjs](../scripts/harness-gate.mjs) — gated command execution, atomic `--heavy-slot` admission, and `--drain-ms` process-group teardown (also dispatches `--probe`, `--workers-for`, and `--preflight`).

## 1. Dynamic CPU, RAM, and cgroup v2/PSI Parallelism

Query live host or container headroom before spawning heavy suites (resolve `<skill-dir>` as the directory containing `SKILL.md`):

```bash
node <skill-dir>/scripts/gate-probe.mjs --repo <target-repo> --probe --workers-for unit --sample-sec 0 --other-slots 0 --format json
node <skill-dir>/scripts/gate-probe.mjs --repo <target-repo> --probe --workers-for pg-integration --sample-sec 1 --max-connections 300 --pool-max 5 --format json
```

(`node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo>` also accepts `--probe`, `--workers-for <profile>`, `--sample-sec 0|1`, and `--preflight`.)

### Portable Host & Container Probes

- **macOS (`darwin`):** Read `sysctl -n hw.ncpu`, `sysctl -n hw.memsize`, `sysctl -n kern.memorystatus_vm_pressure_level` (`1` normal, `2` warn, `4` critical), and `LC_ALL=C vm_stat` reclaimable headroom `(free + purgeable + File-backed) * page_size` (do **not** add `speculative` on top of `File-backed`, since XNU `File-backed` already includes speculative pages; or use queue-based `(free + inactive + purgeable) * page_size`) plus `Swapouts` delta (never raw `swap used`, which lingers long after pressure clears). When `--sample-sec 1`, wrap `vm_stat` around one shared `1 s` `iostat -n0 -c 2 -w 1` window and read the line-2 idle column (`idle% * C_eff / 100`).
- **Linux (`linux`):** Walk `/proc/self/cgroup` (`0::`) through every ancestor directory under `/sys/fs/cgroup` and feature-detect cgroup v2 via `cgroup.controllers` (falling back to `/proc/meminfo` and `nproc` when absent). Compute:
  - `C_eff = min(nproc, count(cpuset.cpus.effective), ancestor_min(floor(cpu.max quota/period)))`
  - `M_eff = min(MemTotal, ancestor_min(memory.max, memory.high))`
  - `M_headroom = min(MemAvailable, min_ancestor(limit_d - max(0, memory.current_d - inactive_file_d)))` across constrained ancestor cgroup levels from each level's `memory.current` and `memory.stat`
  - **Cgroup v2 `cpu.stat` throttling diagnostic (container-local):** Inside quota-capped containers, host `/proc/stat` idle percentage and host `load1` (`C_eff * max(0, 1 - load1 / host_nproc)`) sampled by `gate-probe.mjs` can look calm while the container is actively CFS-throttled. When diagnosing unexpected container slowdowns or flake spikes, also inspect `cpu.stat` (`usage_usec`, `nr_throttled`, `throttled_usec`) across constrained cgroup ancestors to expose container-local CFS throttling directly.
  - PSI `memory.pressure` / `cpu.pressure` (`some avg10`, `full avg10`), reporting `"unavailable"` when absent (never forcing blind `W = 1` solely on missing PSI). When `--sample-sec 1`, `gate-probe.mjs` samples `/proc/vmstat` `pswpout` and `/proc/stat` idle delta in one `1 s` window.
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
- **Hard refusal (`exit 75`):** Only when free disk `< --min-disk-gb` (default `5 GiB`), observed `M_headroom < ram_w_gb + 0.5`, `pg-integration` DB pool capacity cannot fit even one worker (`db_pool_infeasible`), or critical pressure persists (`darwin level >= 4` or `linux PSI mem full avg10 >= 10%`).
- **Anti-starvation (`S_other == 0`):** With zero peer heavy slots and pressure `< critical`, always admit immediately (at `W = 1` under soft pressure).
- **Serial fallback (`W = 1`):** Trigger on `C_idle < 0.35 * C_eff`, macOS `level >= 2`, `swapouts > 0`, Linux `PSI mem some >= 15%`, `PSI mem full >= 2%`, `PSI cpu some >= 30%`, `pswpout > 0`, or `M_avail < 2 * ram_w_gb`.
- **Asymmetric hysteresis & RAFT rule:** Shed extra workers only at batch boundaries (never kill healthy in-flight tests); evicted workers never rejoin the same run. Never auto-retry a `W > 1` failure at `W = 1` to certify a merge gate.

| Profile | Runners | `cpu_w` | `ram_w_gb` | `W_cap` | Runner Knob |
| --- | --- | ---: | ---: | --- | --- |
| `unit` | Vitest, Jest, pytest, `go test` | `0.5–1.0` | `0.35` | `min(12, max(min(2, C_eff), floor(0.65 * C_eff)))` | `--maxWorkers` / `-n` / `-p` |
| `ts-build` | Turborepo lint/typecheck/build | `1.0` | `2.0` | `min(4, M_avail / 2)` | `turbo --concurrency=W` |
| `browser-unit` | Vitest Browser (Chromium) | `1.2` | `1.25` | `min(6, C_eff / 2)` | `--maxWorkers=W` |
| `e2e-browser` | Playwright E2E + app stack | `1.5` | `2.0` | `min(8, C_eff / 2)` (**cap `workers <= 2`** against a single shared local backend/DB) | `playwright --workers=W` |
| `pg-integration` | Postgres + API/ORM suites | `1.5` | `2.5` | `min(4, floor(0.7 * max_conn / pool_max))` (**`pool_max` defaults to `10`** when `--pool-max` is omitted) | `-j W` + `--max-connections`/`--pool-max` |
| `rust-nextest` | `cargo` + `cargo-nextest` | `1.0` | `1.0` | `C_avail` | `CARGO_BUILD_JOBS`, `-j W` |
| `ios-sim` | `xcodebuild` + CoreSimulator | `2.5` | `7.0` (+4 GiB build reserve) | `3` | Dynamic `test-without-building` slots |

- **`pg-integration` `poolMax = 10` default:** When `--max-connections` is provided without `--pool-max`, `gate-probe.mjs` defaults `poolMax` to **`10`** (conservative ORM/driver pool default). Pass `--pool-max <n>` explicitly (for example `--pool-max 5`) when the test harness caps per-worker DB pools lower.

## 2. Fast Preflight (`--preflight`) and Atomic Heavy-Slot Admission (`--heavy-slot`)

```bash
node <skill-dir>/scripts/gate-probe.mjs --repo <target-repo> --preflight --check-hooks --min-disk-gb 5 --format json
node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --cmd "npm run test:integration" --heavy-slot --drain-ms 2000 --min-tests 1 --format json
```

- **Regime 1 Preflight (`< 3 s`, `exit 75` `EX_TEMPFAIL`):** Run `gate-probe.mjs --preflight [--require-bins <csv>] [--check-clean] [--check-hooks] --format json` before compile or browser boot. Verify free disk `>= 5 GiB`, pressure `< critical`, FD `< 8192` warning, Git hook integrity (`core.hooksPath` targeting `/dev/null` or a missing directory fails closed with `exit 11`), and reject `NARROWING_ENV_VARS` (`PYTEST_ADDOPTS`, `VITEST_TEST_NAME_PATTERN`, `PLAYWRIGHT_GREP`, `NEXTEST_FILTER`, `JEST_TEST_NAME_PATTERN`). Never publish a red commit status on `exit 75`.
- **Host-local atomic `--heavy-slot` serialization:** Parallelize read-only checks freely, but serialize DB integration, browser E2E, and heavy compiles across concurrent worktrees via `--heavy-slot` (`--slot-name <name>`, `--slot-timeout-sec <n>`, `--min-disk-gb <n>`). The slot uses a **host-local ownership-checked atomic lockdir** (verifying same-host `owner.pid` liveness before reclaiming stale locks, distinct from distributed storage-side fencing across shared network filesystems) and defers with `exit 75` when busy or disk space falls below floor.

## 3. Process-Group Isolation, Windows `.cmd` Caveats, and Unconditional Teardown

- **POSIX `-pgid` teardown & `setsid()`/`setpgid()` escape caveat:**
  - Spawn every `--cmd` child in its own process group (`detached: true`), trap `SIGHUP`, `SIGINT`, `SIGTERM` (and other fatal signals), emit **`SIGTERM` to `-pgid`**, drain `--drain-ms`, escalate to **`SIGKILL` on `-pgid`**, verify zero surviving `-pgid` descendants remain (`process.kill(-pgid, 0)` returns `ESRCH`) before releasing `--heavy-slot` locks, and exit with exact **`128 + sigNum`** (`129` `SIGHUP`, `130` `SIGINT`, `143` `SIGTERM`). On normal exit (`code === 0`), also check for surviving `-pgid` background descendants and sweep (`SIGTERM` -> `SIGKILL`) before releasing `--heavy-slot`.
  - **`setsid()` / `setpgid()` escape caveat:** A child that calls `setsid()` or `setpgid()` itself (such as daemonizing services, detached browser/DB helpers, or container shims) leaves the parent `-pgid` group and escapes `kill(-pgid, ...)`. Keep test dependencies attached in the foreground (no self-daemonization), or wrap them in a Linux cgroup scope (`systemd-run --user --scope` when D-Bus is available) or explicit cleanup hooks so escaped children cannot orphan across runs.
- **Windows `.cmd`/`.bat` `shell: false` caveat & `taskkill` teardown:**
  - **`shell: false` on `.cmd`/`.bat` shims (`Node 22` / `CVE-2024-27980`):** On Windows, Node 22 rejects spawning `.cmd`/`.bat` batch shims directly with `shell: false` (`EINVAL`) to prevent argument injection. Invoke the underlying native executable or `node <script>` directly whenever possible; if a `.cmd`/`.bat` shim is unavoidable, invoke `cmd.exe` explicitly only with validated, non-interpolated argv (never passing untrusted PR strings through shell expansion).
  - **Unconditional tree kill:** On timeout, signal, or teardown, invoke **`taskkill /PID <pid> /T /F`** unconditionally (never falling back to direct-child `child.kill("SIGTERM")`, which orphans grandchildren) before releasing locks, reporting `teardownMode: "windows_taskkill_force"` honestly. Do **not** assume graceful `CTRL_BREAK_EVENT` delivery or Windows Job Object containment until native Job Object containment is implemented and verified on Windows.
- **DB drain contract:** Default `--drain-ms` is `1000 ms` (`800–2,000 ms` general range), and **DB profiles (`pg-integration` or any suite holding database pools) MUST pass `--drain-ms >= 2000`** to preserve the `2 s` pool-drain window in [db-isolation-teardown.md](db-isolation-teardown.md).

## 4. Anti-Overengineering Guardrail

- **No mid-test dynamic PID killing or CPU throttling:** Killing or freezing healthy in-flight workers mid-test corrupts database fixtures and creates RAFT flakes; size concurrency pre-admission via `gate-probe.mjs` and shed excess workers only at batch boundaries. See [adaptive-execution-and-resume.md](adaptive-execution-and-resume.md) for resume, cache, and sharding guardrails.
