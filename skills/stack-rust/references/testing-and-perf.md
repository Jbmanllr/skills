# Rust Testing, Concurrency Verification & Deterministic Perf

Test Rust crates at real public seams with process-isolated runners, separate doctest execution, deterministic PBT/fuzzing, diff-scoped mutation, concurrency model checkers, and zero-jitter instruction/allocation gates.

## 1. Test Runner Discipline (`cargo-nextest` + Mandatory `--doc`)

```bash
cargo nextest run --workspace --all-targets --no-tests=fail
cargo test --workspace --doc
```
- **Pin `cargo-nextest >= 0.9.152` + `leak-timeout`:** Pin **`>= 0.9.152`** to pick up `#3624` (`0.9.148` `--stress-count` false-pass fix), **`GHSA-vc25-qg58-w57c`** (High-severity RCE fixed in `0.9.150`), and `#3697` (`0.9.151` test-group scheduler fix). Configure `leak-timeout = { period = "1s", result = "fail" }` (`2s` under slower virtualization) in `.config/nextest.toml`.
- **Keep default double-spawn enabled (do NOT set `NEXTEST_DOUBLE_SPAWN=0` unconditionally):** Upstream `cargo-nextest` enables double-spawn specifically for signal safety (preventing `posix_spawn` + `SIGTSTP` hang bugs) while providing process-per-test isolation (which also protects Edition 2024 `std::env::set_var` tests and isolates static state). Do not disable double-spawn unconditionally in CI or local presets.
- **CRITICAL DOCTEST BLIND SPOT:** `cargo-nextest` does **NOT** execute Rust doctests! Always run `cargo test --workspace --doc` as a separate gate so public API doc examples and `compile_fail` checks actually execute.
- **`compile_fail` & `trybuild` Isolation:** Plain `` ```compile_fail `` passes on *any* syntax error or missing import; error-code pinning in doctests (e.g., `` ```compile_fail,E0382 ``) is a **nightly-only unstable rustdoc feature**, so on stable Rust use **`trybuild`** committed `.stderr` snapshots. Isolate `trybuild` inside an exclusive test binary with `[test-groups.compile-fail] max-threads = 1` in `.config/nextest.toml` so parallel compile-fail runs do not contend on Cargo locks or time out.
- **Cost-Tier Groups & Exclusive Resource Isolation:** Partition integration tests by cost tier (e.g., hermetic unit/integration, container, browser, and heavy end-to-end tests), cap resource-heavy workspace-scoped test groups in `.config/nextest.toml` (for example, limiting concurrent browsers, local service daemons, or timing-sensitive suites), and assign long-running or build-heavy integration tests exclusive host threads via `threads-required = "num-test-threads"` to eliminate CPU starvation.
- **Stage 1 Post-Fix Resume (`-E` vs `-R latest`):** `cargo nextest run -R latest` requires `[experimental] record = true` + `[record] enabled = true`, reruns cancelled/unrun plus newly added tests, and exits `5` when no rerun record exists. Default Stage 1 resume to JUnit-extracted exact filters: `cargo nextest run -E 'binary_id(=...) & test(=...)' --fail-fast` (delegate adaptive execution to `harness-gating`'s `references/adaptive-execution-and-resume.md` if installed; otherwise rerun failed test IDs from the previous JUnit XML before running the full suite).
- **Verify `executed_tests >= 1`:** Reject empty filter runs (`0 passed; 0 failed`) using `cargo nextest run --no-tests=fail` (or load `harness-gating`'s `scripts/harness-gate.mjs` if installed; otherwise verify non-zero passed test counts directly from runner output).
- **Disk Floor, Shared Test Binaries & Target Pruning:** Share a single cached browser or external tool binary in `TMPDIR` across tests rather than copying heavyweight binaries into every failure directory, prune stale Cargo target artifacts periodically, and enforce a project-appropriate free-disk floor on multi-slot CI hosts (`ENOSPC` during linking surfaces as `ld` `SIGBUS` / signal 7).
- **Compile Speed, Assertions, Snapshots, DB & Coverage:**
  - Compile hot test dependencies at `-O3` via `[profile.test.package.<dep>] opt-level = 3` (since `test` inherits `dev`'s `opt-level = 0`), and consolidate scattered `tests/*.rs` files into a single `tests/integration/main.rs` module tree to link one integration binary instead of many.
  - Ban bare `#[should_panic]` without `expected = "..."` (otherwise unrelated panics pass silently).
  - Use **`insta`** (`cargo insta test --check` in CI to catch unreviewed CLI/codegen snapshot drift), **`expect-test`** (inline snapshots), and **`assert_cmd` / `snapbox` / `trycmd`** for CLI boundary tests.
  - Separate deferred `#[ignore]` stubs from active subprocess test helpers by annotating helpers explicitly (`#[ignore = "run as a child by <parent_test>"]`), and wire `#[ignore]` and `#[cfg_attr(miri, ignore)]` counts to `harness-gating`'s `scripts/floor-guard.mjs` if installed; otherwise diff `#[ignore]` and `#[cfg_attr(miri, ignore)]` additions manually on every PR.
  - Use **`#[sqlx::test]`** for isolated per-test Postgres databases with automatic migrations, and **`cargo-llvm-cov`** (supports `cargo-nextest` + nightly MC/DC coverage, replacing `cargo-tarpaulin`).

## 2. Property-Based Testing & Unified Fuzzing (`proptest`, `bolero`, `cargo-fuzz`)

### `proptest` (`v1.12.0`, `MIT OR Apache-2.0`)
- Prefer `proptest` over `quickcheck` for non-trivial domains: `Strategy` composition avoids newtype boilerplate, shrinking preserves mapped/filtered invariants, and `proptest-state-machine` models stateful transitions.
- **Commit `proptest-regressions/*.txt` to git:** `proptest` automatically replays saved counterexamples first on every run, turning discovered randomized bugs into permanent deterministic `V0` regressions.
- Avoid heavy `.prop_filter()` predicates that exhaust reject limits; build constructive strategies instead.

### `bolero` (`v0.13.7`, `MIT`) -- Single Harness for PBT + Fuzz + Kani
- Write one `bolero::check!().with_type::<Input>().for_each(|input| ...)` harness to run:
  1. Deterministic `V0` PBT under `cargo test` in PRs,
  2. Coverage-guided fuzzing (`libFuzzer` / `AFL++`) in scheduled CI, and
  3. Bounded formal verification via `bolero-kani` on critical parsers, codecs, or state machines.

### `cargo-fuzz` (`v0.13.2`, Nightly `-Z sanitizer=address`)
- Requires Rust nightly; run strictly with bounded `-max_total_time` in scheduled CI (never unbounded fuzz loops during interactive PR sessions).
- Minimize every crash artifact (`cargo fuzz tmin`) and commit it as a permanent deterministic unit regression test.

## 3. Diff-Scoped Mutation Testing (`cargo-mutants` `v27.1.0`, `MIT`)

```bash
cargo mutants --in-diff <(git diff origin/main) --test-tool=nextest
```
- Scopes AST-level Rust mutations strictly to lines changed in the PR (avoiding full-repo build blowups) and supports CI sharding via `--shard k/n`.
- Read results by category: separate `unviable` (failed to compile -- normal) from `caught`, `missed` (real oracle gap or equivalent mutant), and `timeout` (adaptive `5x` baseline, `20 s` floor).
- Reuse `CARGO_TARGET_DIR` and exclude large non-code fixtures (`--exclude` / `.cargo/mutants.toml`) so mutant work copies stay small and fast.
- For pruning redundant tests or proving `0` unique kills before deleting assertions, coordinate with `proof-pruning`'s `references/diff-mutation-audit.md` if installed; otherwise inspect every surviving mutant on changed lines and add a concrete failing assertion.

## 4. Concurrency Model Checking & Distributed Simulation

Choose the verification engine matched to thread count and execution layer:

| Tool | Model / Scope | Strengths | Hard Limits & Traps |
| :--- | :--- | :--- | :--- |
| **`loom`** (`v0.7.3`, `MIT`) | Exhaustive DPOR for `<= 3-4`-thread lock-free/atomic primitives | Proves atomic ordering (`Acquire`/`Release`) and ABA/deadlock freedom exhaustively under `#[cfg(loom)]` | Does **NOT** explore load-buffering or full `SeqCst` subtleties; explodes exponentially past 3--4 threads |
| **`shuttle`** (`v0.9.11`, `Apache-2.0`) | Randomized PCT scheduling (`PctScheduler`) for multi-thread & async systems | Scales far beyond `loom`; includes `UncontrolledNondeterminismCheckScheduler` + deterministic seed replay | Probabilistic unless paired with fixed seeds/budget; requires `cfg`-swapping sync primitives |
| **`turmoil`** (`v0.7.2`, `MIT`) | Single-threaded deterministic multi-host Tokio network/time DST | Reproduces partitions, packet drops, reordering, and retry storms `100%` deterministically on one thread | `tokio::time::pause()` panics on `multi_thread` and ignores `std::time::Instant`; seed `HashMap`s (`RandomState`) to prevent hidden nondeterminism |

- **Simulator fidelity rule:** A simulator only verifies the layers it models; pair `turmoil` with real-OS integration tests on actual sockets/disks before release.

## 5. Deterministic Perf & Allocation Gates (`gungraun`, `dhat-rs`, `samply`)

### Zero-Jitter PR CI Gates (`V0`)
- **`gungraun`** (`v0.20.1`, ex-`iai-callgrind`, `Apache-2.0 OR MIT`): runs benchmarks under Valgrind (Callgrind/Cachegrind/DHAT) or Linux `perf` hardware counters on Linux CI to report exact instruction counts, L1/LL cache misses, and heap stats with `~0%` variance on shared cloud runners.
  - Caveats: requires Linux (`Valgrind` `GPL-3.0` or `perf` `GPL-2.0-only` standalone CLI; no native Apple Silicon Valgrind), pins toolchain/flags/ISA/hash seeds, and does not measure I/O wait or lock contention.
- **`dhat-rs`** (`0.3.3`, `MIT OR Apache-2.0`): exact heap allocation profiling and deterministic unit assertions (`dhat::assert_eq!(stats.total_blocks, N)`) to prevent accidental `O(N)` allocation regressions in hot parsers and serializers.

### Wall-Clock Benchmarking (`V1` Advisory Only) & Profiling
- **`criterion`** (`0.8.2`) / **`divan`** (`0.1.21` with `AllocProfiler`): use `std::hint::black_box` and run locally or on dedicated bare-metal machines. Never hard-block shared multi-tenant CI VMs on wall-clock latency thresholds.
- **CPU / Off-CPU Profiling:** Use **`samply`** (`v0.13.1`, `Apache-2.0 OR MIT`) for symbolicated flamegraphs/timelines on macOS, Linux, and Windows (or `flamegraph-rs`, avoiding `CDDL-1.0` Perl scripts); compile with `RUSTFLAGS="-C force-frame-pointers=yes"` or debug symbols.

## 6. Cross-Skill Handoffs

- **CI economics, concurrency caps & adaptive resume:** Load `harness-gating`'s `references/tiered-ci-and-economics.md` and its `references/adaptive-execution-and-resume.md` if installed; otherwise enforce local `nextest` workspace-scoped test-group caps, Stage 1 `-E` JUnit resume, and project-appropriate free-disk floors directly.
- **Skip ratchets & flake control:** Load `harness-gating`'s `references/flakiness-and-ratchets.md` and its `scripts/floor-guard.mjs` if installed; otherwise audit every added `#[ignore]` and `#[cfg_attr(miri, ignore)]` directly on PR diffs.
- **Database & counted-work registers:** When verifying SQL query counts (`1+N` regressions), load `harness-gating`'s `references/counted-work-and-load.md` (and `stack-postgres-data`'s `references/testing-and-perf.md` for Postgres suites) if installed; otherwise assert query counts with `>= 3` parent rows directly in integration tests.
- **Spec-blind test authoring:** For Pack A oracle derivation and real-boundary double selection, load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed; otherwise derive behavioral assertions from public crate contracts and real local boundaries.
