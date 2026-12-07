# Rust Testing, Concurrency Verification & Deterministic Perf

Test Rust crates at real public seams with process-isolated runners, separate doctest execution, deterministic PBT/fuzzing, diff-scoped mutation, concurrency model checkers, and zero-jitter instruction/allocation gates.

## 1. Test Runner Discipline (`cargo-nextest` + Mandatory `--doc`)

```bash
NEXTEST_DOUBLE_SPAWN=0 cargo nextest run --workspace --all-targets
cargo test --workspace --doc
```
- **Pin `cargo-nextest >= 0.9.148`:** Older versions hit `#3624`, where `--stress-count` could report an overall pass despite intermittent failures.
- **Set `NEXTEST_DOUBLE_SPAWN=0`:** Avoids double-spawn latency and signal/process edge cases in CI containers while preserving process-per-test isolation (which also protects Edition 2024 `std::env::set_var` tests and isolates static state).
- **CRITICAL DOCTEST BLIND SPOT:** `cargo-nextest` does **NOT** execute Rust doctests! Always run `cargo test --workspace --doc` as a separate gate so public API doc examples and `compile_fail` checks actually execute.
- **`compile_fail` Doctest Precision:** Plain `` ```compile_fail `` passes on *any* syntax error or missing import, creating false-green negative proofs. Pin the expected compiler diagnostic code (e.g., `` ```compile_fail,E0382 ``) or use `trybuild` committed `.stderr` snapshots to assert the exact intended compile failure.
- **Verify `executed_tests >= 1`:** Reject empty filter runs (`0 passed; 0 failed`) using `cargo nextest run --no-tests=fail` (or `harness-gating`'s `scripts/harness-gate.mjs` when installed).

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
- For pruning redundant tests or proving `0` unique kills before deleting assertions, coordinate with `proof-pruning`'s `references/diff-mutation-audit.md` if installed.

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
- **`gungraun`** (`v0.20.1`, ex-`iai-callgrind`, `Apache-2.0 OR MIT`): runs benchmarks under Valgrind Callgrind/Cachegrind/DHAT on Linux CI to report exact instruction counts, L1/LL cache misses, and heap stats with `~0%` variance on shared cloud runners.
  - Caveats: requires Linux + Valgrind (`GPL-3.0` standalone CLI; no native Apple Silicon Valgrind), pins toolchain/flags/ISA/hash seeds, and does not measure I/O wait or lock contention.
- **`dhat-rs`** (`0.3.3`, `MIT OR Apache-2.0`): exact heap allocation profiling and deterministic unit assertions (`dhat::assert_eq!(stats.total_blocks, N)`) to prevent accidental `O(N)` allocation regressions in hot parsers and serializers.

### Wall-Clock Benchmarking (`V1` Advisory Only) & Profiling
- **`criterion`** (`0.8.2`) / **`divan`** (`0.1.21` with `AllocProfiler`): use `std::hint::black_box` and run locally or on dedicated bare-metal machines. Never hard-block shared multi-tenant CI VMs on wall-clock latency thresholds.
- **CPU / Off-CPU Profiling:** Use **`samply`** (`v0.13.1`, `Apache-2.0 OR MIT`) for symbolicated flamegraphs/timelines on macOS, Linux, and Windows (or `flamegraph-rs`, avoiding `CDDL-1.0` Perl scripts); compile with `RUSTFLAGS="-C force-frame-pointers=yes"` or debug symbols.

## 6. Cross-Skill Handoffs

- **Database & counted-work registers:** When verifying SQL query counts (`1+N` regressions) or `heavy-slot` CI isolation, load `harness-gating`'s `references/counted-work-and-load.md` (and `stack-postgres-data`'s `references/testing-and-perf.md` for Postgres suites) if installed.
- **Spec-blind test authoring:** For Pack A oracle derivation and real-boundary double selection, load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed.
