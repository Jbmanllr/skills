# Rust Testing, Concurrency Verification & Deterministic Perf

Test Rust crates at real public seams (inside a trusted checkout or isolated no-secret runner per `SKILL.md` §1) with process-isolated runners, eligible doctest execution, explicit seed/corpus control, diff-scoped mutation, qualified concurrency model checkers, and clearly distinguished simulated vs. hardware perf gates.

## 1. Test Runner Discipline (`cargo-nextest` + Eligible `--doc`)

```bash
cargo nextest run --workspace --all-targets --no-tests=fail
# Run doctests on packages that expose eligible library/doc targets (skip on binary-only crates):
cargo test --workspace --doc
```
- **Minimum floor vs. reproducible pin (`cargo-nextest >= 0.9.152`):** Require **`>= 0.9.152`** as a minimum floor to clear `#3624` (`0.9.148` `--stress-count` false-pass fix), **`GHSA-vc25-qg58-w57c`** (High-severity RCE fixed in `0.9.150`), and `#3697` (`0.9.151` test-group scheduler fix), and pin an exact version/checksum in CI for reproducibility. Tune `leak-timeout` in `.config/nextest.toml` (e.g., `1s`--`2s` as a project-calibrated policy).
- **Double-spawn & `std::env::set_var` safety caveat:** Keep default double-spawn enabled (do NOT set `NEXTEST_DOUBLE_SPAWN=0` unconditionally; upstream enables it for signal safety). Process-per-test isolation separates *sibling* tests, but does **NOT** prevent threads spawned *inside* one test (such as multi-threaded Tokio runtimes or background library threads) from racing Unix `std::env::set_var` — prefer `Command::env` or injected config, accepting direct env mutation only with proven single-threaded initialization evidence (noting Windows has a distinct contract).
- **DOCTEST BLIND SPOT (Library Targets Only):** `cargo-nextest` does **NOT** execute Rust doctests. Pair it with `cargo test --doc` for packages with eligible library targets (do not fail binary-only crates or docs-only diffs for having zero doctests).
- **`compile_fail` & `trybuild` Isolation:** Plain `` ```compile_fail `` passes on *any* syntax error or missing import; error-code pinning in doctests (`` ```compile_fail,E0382 ``) is nightly-only unstable rustdoc, so on stable Rust use **`trybuild`** committed `.stderr` snapshots. Isolate `trybuild` inside a dedicated `[test-groups.compile-fail] max-threads = 1` group (paired with a matching profile override assigning those tests to the group) so parallel compile-fail runs do not contend on Cargo locks.
- **Cost-Tier Groups & Process-Local Thread Reservations:** Partition integration tests by cost tier and cap resource-heavy test groups in `.config/nextest.toml` (with profile overrides binding matching tests to each group). Note that `threads-required = "num-test-threads"` reserves scheduler slots strictly within that **single `nextest` invocation**, not host CPUs across concurrent processes.
- **Stage 1 Post-Fix Resume (`-R latest` Exit `5` Semantics vs. `-E` Filters):**
  - `cargo nextest run -R latest` requires `[experimental] record = true` + `[record] enabled = true` in user/repo config. **CRITICAL EXIT-CODE RULE (`0.9.152`):** Exit code **`5`** (`RERUN_TESTS_OUTSTANDING`) means the selected rerun tests passed **while previously failing/unrun tests still remain outstanding** — NEVER treat exit `5` as "no rerun record"! Preserve exit `5` and continue running the remaining outstanding tests for that run ID. A missing/unresolvable run ID instead returns setup error (`96`), which you handle separately by falling back to trusted JUnit-extracted exact filters (`cargo nextest run -E 'binary_id(=...) & test(=...)' --fail-fast`) followed by the full affected suite.
  - Delegate adaptive execution policy to `harness-gating`'s `references/adaptive-execution-and-resume.md` if installed; otherwise rerun failed test IDs from the trusted prior JUnit XML before completing the full affected suite.
- **Verify Targeted Tests Actually Executed (Not Ignored or Unrelated):** `--no-tests=fail` catches 0-matched filters, but a run can still exit `0` when the targeted test was `#[ignore]`d or only an unrelated crate's test passed. Inspect structured runner output (JUnit/nextest events) to distinguish collected, executed, skipped/ignored, and failed tests, confirming `>= 1` **affected named test** actually ran for testable changes (load `harness-gating`'s `scripts/harness-gate.mjs` if installed; otherwise verify targeted executed test names directly from runner output).
- **Disk Floor, Shared Test Binaries & Target Pruning:** Share cached external binaries in `TMPDIR` instead of duplicating them into per-failure directories, prune stale Cargo targets periodically, and enforce a project-appropriate free-disk floor (`ENOSPC` during linking surfaces as `ld` `SIGBUS`).
- **Compile Speed, Assertions, Snapshots, DB & Coverage:**
  - Where measured beneficial, compile hot test dependencies at higher optimization via `[profile.test.package.<dep>] opt-level = 3`, and consolidate scattered `tests/*.rs` files into `tests/integration/main.rs` to link one binary.
  - Ban bare `#[should_panic]` without `expected = "..."` (otherwise unrelated panics pass silently).
  - Use **`insta`** (`cargo insta test --check`), **`expect-test`**, and **`assert_cmd` / `snapbox` / `trycmd`** for CLI boundary tests.
  - Annotate subprocess test helpers explicitly (`#[ignore = "run as a child by <parent_test>"]`) and audit `#[ignore]` / `#[cfg_attr(miri, ignore)]` diffs with `harness-gating`'s `scripts/floor-guard.mjs` if installed; otherwise diff skip additions AND replacements manually on every PR (an unchanged skip count alone does not catch swapping coverage off a critical test).
  - Use **`#[sqlx::test]`** for isolated per-test Postgres databases and **`cargo-llvm-cov`** (supports `cargo-nextest` + nightly MC/DC coverage).

## 2. Property-Based Testing & Unified Fuzzing (`proptest`, `bolero`, `cargo-fuzz`)

### `proptest` (`v1.12.0`, `MIT OR Apache-2.0`; dev-dep MSRV `1.88`)
- Prefer `proptest` over `quickcheck` for non-trivial domains: `Strategy` composition, invariant-preserving shrinking, and `proptest-state-machine`. Check dev-dependency MSRV against the crate's MSRV test lane (`proptest 1.12.0` requires `rustc >= 1.88`; select an MSRV-compatible version range on `1.85--1.87` lanes).
- **Commit `proptest-regressions/*.txt` to git:** `proptest` replays saved counterexamples first on every run, turning discovered randomized failures into permanent deterministic `V0` regressions. Prefer constructive strategies over heavy `.prop_filter()` predicates.

### `bolero` (`v0.13.7`, `MIT`) -- Unified Harness (Explicit Seed vs. Randomized Fuzz)
- Write one `bolero::check!().with_type::<Input>().for_each(|input| ...)` harness to run:
  1. **Replayable PR tests (`V0` only with fixed corpus/seed):** By default, Bolero's test engine draws OS-random seeds, so two runs need not exercise the same cases. Commit saved corpus/regression inputs and/or fix `BOLERO_RANDOM_SEED` and iteration budget explicitly for reproducible PR replay; label unseeded runs as randomized exploration.
  2. Coverage-guided fuzzing (`libFuzzer` / `AFL++`) in scheduled CI, and
  3. Bounded formal verification via `bolero-kani` on critical parsers, codecs, or state machines.

### `cargo-fuzz` (`v0.13.2`, Nightly `-Z sanitizer=address`)
- Requires Rust nightly; run strictly with bounded `-max_total_time` in scheduled CI. Minimize every crash (`cargo fuzz tmin`) and commit it as a permanent deterministic unit regression test.

## 3. Diff-Scoped Mutation Testing (`cargo-mutants` `v27.1.0`, `MIT`)

```bash
# Diff from the actual PR target branch merge-base to HEAD (portable regular patch file):
base_sha=$(git merge-base "origin/${BASE_BRANCH:-main}" HEAD)
git diff "${base_sha}..HEAD" > pr.diff
cargo mutants --in-diff pr.diff --test-tool=nextest
```
- Scopes AST-level Rust mutations strictly to lines changed since the PR's merge-base (never hardcode `origin/main` on release branches, and write a regular patch file where Bash process substitution `<(...)` is unavailable). Supports CI sharding via `--shard k/n`.
- Read results by category: separate `unviable` (failed to compile -- normal) from `caught`, `missed` (oracle gap or equivalent mutant), and `timeout` (default `5x` baseline, `20 s` floor).
- **Copy exclusion vs. mutation exclusion:** `--exclude` filters which source files are *mutated*, NOT which files are copied into mutant build dirs! Use `cargo-mutants`'s documented gitignore copy policy for large ignorable fixtures while retaining required fixtures and independent worker build directories.
- **Test pruning rule:** Examining surviving mutants alone does not establish whether deleting a test loses unique kills; compare kills over the **same eligible mutant set** before and after the proposed deletion (classifying equivalent mutants) via `proof-pruning`'s `references/diff-mutation-audit.md` if installed; otherwise record the before/after killed-mutant diff directly.

## 4. Concurrency Model Checking, Simulation & C-ABI Handoff

Record the exact asserted property, production-code equivalence, seed/bounds, and unmodeled behaviors **before** reading results:

| Tool | Model / Scope | Strengths | Hard Limits & Traps |
| :--- | :--- | :--- | :--- |
| **`loom`** (`v0.7.3`, `MIT`) | Exhaustive DPOR exploration of instrumented `#[cfg(loom)]` primitives under configured bounds (small thread counts, e.g. `<= 3--4` as a workload heuristic) | Explores scheduled interleavings of modeled `Acquire`/`Release` ops and named invariants under Loom's memory model | Does **NOT** explore load-buffering or full `SeqCst` subtleties; models instrumented primitives only (state explodes with thread/op count); route touched atomics to [unsafe-ffi-formal.md](unsafe-ffi-formal.md) |
| **`shuttle`** (`v0.9.11`, `Apache-2.0`) | Randomized PCT scheduling (`PctScheduler`) for multi-thread & async systems | Scales beyond `loom`; includes `UncontrolledNondeterminismCheckScheduler` + replayable fixed seeds | A fixed seed makes one schedule **replayable, not exhaustive**; report sampled schedule count separately from finite-model exploration |
| **`turmoil`** (`v0.7.2`, `MIT`) | Single-threaded multi-host Tokio network/time simulation | Reproduces partitions, packet drops, reordering, and retry storms deterministically **when seeded** | `Builder` seeds randomly by default — set `Builder::rng_seed(...)` explicitly; `tokio::time::pause()` panics on `multi_thread` and ignores `std::time::Instant`; `std::collections::hash_map::RandomState` has no fixed-seed constructor (use `BTreeMap` or an explicit fixed-seed hasher) |

- **Simulator & C-ABI fidelity rules:** Pair `turmoil` with real-OS integration tests on actual sockets/disks before release. For `released` `cdylib`/FFI crates promising a C ABI, `cargo test` and Miri do NOT verify foreign C code or binary ABI layout — dispatch a dedicated Slot 5 slice ([unsafe-ffi-formal.md](unsafe-ffi-formal.md)) with a native two-language sanitizer harness and a precompiled N-1 C/C++ consumer.

## 5. Deterministic Perf & Allocation Gates (`gungraun`, `dhat-rs`, `samply`)

### Simulated Instruction Counts (`V0`) vs. Hardware PMU Counters (Calibrated)
- **`gungraun`** (`v0.20.1`, ex-`iai-callgrind`, `Apache-2.0 OR MIT`; crate MSRV `1.88`): supports **two distinct backends** with different repeatability guarantees:
  - **Valgrind Callgrind/Cachegrind/DHAT (simulated events):** Reports reproducible simulated instruction/cache/heap counts on a fixed binary, fixture, toolchain, and seed — suitable for strict Linux PR `V0` gates (requires Valgrind; check upstream Valgrind platform support and distributed license files; no native Apple Silicon support).
  - **Linux `perf` hardware PMU counters:** Real hardware counters (especially cache misses) vary on shared cloud runners due to tenant contention, CPU migration, and multiplexing — **NEVER apply a `~0%` variance gate to hardware `perf` counters!** Verify counter availability, run repeated paired samples on comparable idle hardware, and calibrate an explicit uncertainty threshold (or keep informational).
  - **Non-measured domains:** Neither simulated instruction counts nor CPU counters measure host I/O wait, network latency, syscall blocking, or multi-thread lock contention — test those with dedicated load/contention harnesses.
- **`dhat-rs`** (`0.3.3`, `MIT OR Apache-2.0`): exact heap allocation profiling and deterministic unit assertions (`dhat::assert_eq!(stats.total_blocks, N)`) to prevent accidental `O(N)` allocation regressions in hot parsers and serializers.

### Wall-Clock Benchmarking (`V1` Advisory Only) & Profiling
- **`criterion`** (`0.8.2`, MSRV `1.86`) / **`divan`** (`0.1.21` with `AllocProfiler`): use `std::hint::black_box` and run locally or on dedicated bare-metal machines; never hard-block shared multi-tenant CI VMs on wall-clock latency thresholds.
- **CPU / Off-CPU Profiling:** Use **`samply`** (`v0.13.1`, `Apache-2.0 OR MIT`) for symbolicated flamegraphs/timelines on macOS, Linux, and Windows; compile with `RUSTFLAGS="-C force-frame-pointers=yes"` or debug symbols.

## 6. Cross-Skill Handoffs (One Reference per Decision)

- **Stage 1 resume OR CI tier economics:** Load `harness-gating`'s `references/adaptive-execution-and-resume.md` for JUnit/nextest Stage 1 resume (or open a separate decision using its `references/tiered-ci-and-economics.md` for concurrency/tier budgets) if installed; otherwise enforce local `nextest` group caps, Stage 1 `-E` JUnit resume, and project free-disk floors directly.
- **Skip ratchets & flake control:** Load `harness-gating`'s `references/flakiness-and-ratchets.md` (or run its `scripts/floor-guard.mjs`) if installed; otherwise audit every added or replaced `#[ignore]` and `#[cfg_attr(miri, ignore)]` directly on PR diffs.
- **Counted-work & SQL query counts (`1+N`):** Load `harness-gating`'s `references/counted-work-and-load.md` if installed (and open a separate slice loading `stack-postgres-data`'s `references/testing-and-perf.md` for Postgres-specific plan/isolation suites); otherwise assert counted SQL query budgets directly in integration tests using a **two-cardinality comparison** (e.g., `1` vs `>= 3` parent rows, also probing above any batching threshold) paired with a `+1` sensitivity self-test confirming the counter trips when a real extra query breaches the ceiling.
- **Spec-blind test authoring:** For Pack A oracle derivation and real-boundary double selection, load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed; otherwise derive behavioral assertions from public crate contracts and real local boundaries.
