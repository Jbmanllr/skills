# Rust Testing, Concurrency Verification & Deterministic Perf

Test Rust crates at real public seams (inside a trusted checkout or isolated no-secret runner per `SKILL.md` §1) with process-isolated runners, eligible doctest execution, explicit seed/corpus control, diff-scoped mutation, qualified concurrency model checkers, and clearly distinguished deterministic `V0` vs. environment-/runtime-sensitive `V1` perf gates.

## 1. Test Runner Discipline (`cargo-nextest` + Eligible `--doc`)

```bash
# Pass --locked when Cargo.lock is committed (--frozen in offline lanes):
cargo nextest run --workspace --locked --all-targets --no-tests=fail
# Run doctests on packages that expose eligible library/doc targets (skip on binary-only crates):
cargo test --workspace --locked --doc
```
- **Minimum floor vs. reproducible pin (`cargo-nextest >= 0.9.152`):** Require `>= 0.9.152` to clear `#3624` (`0.9.148` `--stress-count` false-pass fix), **`GHSA-vc25-qg58-w57c`** (High-severity RCE fixed in `0.9.150`), and `#3697` (`0.9.151` test-group scheduler fix), pinning an exact version/checksum in CI. Tune `leak-timeout` in `.config/nextest.toml` (e.g., `1s`--`2s`).
- **Double-spawn & `std::env::set_var` safety caveat:** Keep default double-spawn enabled (do NOT set `NEXTEST_DOUBLE_SPAWN=0` unconditionally). Process-per-test isolation separates sibling tests, NOT threads spawned inside one test — prefer `Command::env` or injected config.
- **DOCTEST BLIND SPOT (Library Targets Only):** `cargo-nextest` does **NOT** execute Rust doctests. Pair it with `cargo test --doc` for packages with eligible library targets (do not fail binary-only crates or docs-only diffs for zero doctests).
- **`compile_fail` & `trybuild` Isolation:** Plain `` ```compile_fail `` passes on any syntax error; error-code pinning in doctests is nightly-only, so on stable Rust use **`trybuild`** committed `.stderr` snapshots isolated in `[test-groups.compile-fail] max-threads = 1` (paired with a profile override) to avoid Cargo lock contention.
- **Cost-Tier Groups & Process-Local Thread Reservations:** Partition heavy integration tests into `.config/nextest.toml` groups with profile overrides. Note `threads-required = "num-test-threads"` reserves slots strictly within that single `nextest` invocation, not across concurrent processes.
- **Stage 1 Post-Fix Resume (`-R latest` User-Config Rule & Exit `5` vs. `96`):**
  - **CRITICAL USER-CONFIG RULE:** `[experimental] record = true` (enabling the feature) and `[record] enabled = true` (enabling recording) belong **strictly in user config (`~/.config/nextest/config.toml` or CI `--user-config-file <path>`) — NEVER in repository `.config/nextest.toml`, which immediately aborts `cargo nextest` with exit code `96` (`unknown experimental features defined: record`)!** Never pass untrusted PR portable recordings to `-R` without isolation (`GHSA-vc25-qg58-w57c`).
  - **Exit `5` vs. `96` semantics (`0.9.152`):** Exit code **`5`** (`RERUN_TESTS_OUTSTANDING`) means selected rerun tests passed **while previously failing/unrun tests remain outstanding** — never treat exit `5` as "no rerun record"; continue running remaining outstanding tests for that run ID. Inspect exit `96` diagnostics carefully to separate **config setup errors** from a **missing/unresolvable run ID**; only on a confirmed missing prior run (or mismatched build scope) fall back to trusted JUnit-extracted exact filters (`cargo nextest run -E 'binary_id(=...) & test(=...)' --fail-fast`) followed by the full affected suite.
  - Delegate adaptive execution policy to `harness-gating`'s `references/adaptive-execution-and-resume.md` if installed; otherwise rerun failed test IDs from the trusted prior JUnit XML before completing the full affected suite.
- **Verify Targeted Tests Actually Executed (Not Ignored or Unrelated):** `--no-tests=fail` catches 0-matched filters, NOT `#[ignore]`d target tests or unrelated crate passes. Inspect structured output (JUnit/nextest events) confirming `>= 1` **affected named test** executed non-skipped (`harness-gating`'s `scripts/harness-gate.mjs` if installed; else verify directly).
- **Disk Floor, Shared Test Binaries & Assertions:** Share cached external binaries in `TMPDIR`, prune stale targets, and enforce a free-disk floor (`ENOSPC` during linking surfaces as `ld` `SIGBUS`). Compile hot test deps with `[profile.test.package.<dep>] opt-level = 3` where measured beneficial; consolidate `tests/*.rs` into `tests/integration/main.rs`. Ban bare `#[should_panic]` without `expected = "..."`. Use `insta` (`cargo insta test --check`), `expect-test`, `assert_cmd`/`snapbox`/`trycmd`, `#[sqlx::test]`, and `cargo-llvm-cov`. Annotate subprocess helpers explicitly (`#[ignore = "run as a child by <parent_test>"]`) and audit `#[ignore]`/`#[cfg_attr(miri, ignore)]` additions AND swaps via `harness-gating`'s `scripts/floor-guard.mjs` if installed (else diff manually).

## 2. Property-Based Testing & Unified Fuzzing (`proptest`, `bolero`, `cargo-fuzz`)

- **`proptest` (`v1.12+`, `MIT OR Apache-2.0`; dev-dep MSRV `1.88`):** Prefer `proptest` over `quickcheck` for `Strategy` composition, integrated/rose-tree shrinking (note shrinking degrades across monadic `prop_flat_map`), and `proptest-state-machine`. Check dev-dep MSRV on `1.85--1.87` lanes. Commit `proptest-regressions/*.txt` to git so discovered failures replay deterministically as `V0` regressions; prefer constructive strategies over heavy `.prop_filter()`.
- **`bolero` (`v0.13.7+`, `MIT`) -- Deterministic Replay vs. Randomized Exploration:** Write one `bolero::check!().with_type::<Input>().for_each(|input| ...)` harness across:
  1. **Deterministic `V0` PR replay (`BOLERO_RANDOM_ITERATIONS=0` REQUIRED):** In Bolero `0.13.7`, fixing `BOLERO_RANDOM_SEED` with a positive iteration count (or committing corpus files alone) STILL appends fresh OS-seeded random cases on every run! For deterministic `V0` replay, set **`BOLERO_RANDOM_ITERATIONS=0`**, supply at least one pinned seed or checked-in corpus case, and verify a known case executed (pin generator and control app nondeterminism too). Keep positive random iterations in a separate `V1`/scheduled exploration run and capture failing seeds.
  2. Coverage-guided fuzzing (`libFuzzer` / `AFL++`) in scheduled CI, and
  3. Bounded formal verification via `bolero-kani` on critical parsers, codecs, or state machines.
- **`cargo-fuzz` (`v0.13+`, Nightly `-Z sanitizer=address`):** Run with bounded `-max_total_time` in scheduled CI; minimize crashes (`cargo fuzz tmin`) and commit as permanent unit tests.

## 3. Diff-Scoped Mutation Testing (`cargo-mutants` `v27.1+`, `MIT`)

```bash
# Write patch to a disposable temp file outside the repo root (never pollute repo root with pr.diff!):
diff_file=$(mktemp "${TMPDIR:-/tmp}/pr-mutants.XXXXXX.diff")
trap 'rm -f -- "$diff_file"' EXIT
base_sha=$(git merge-base "origin/${BASE_BRANCH:-main}" HEAD)
git diff "${base_sha}..HEAD" > "$diff_file"
cargo mutants --in-diff "$diff_file" --test-tool=nextest
```
- Scopes AST-level Rust mutations strictly to lines changed since the PR's merge-base (never hardcode `origin/main` on release branches; supports `--shard k/n`). Separate `unviable` (normal) from `caught`, `missed`, and `timeout` (`5x` baseline, `20 s` floor).
- `--exclude` filters which files are *mutated*, NOT copied into mutant build dirs — configure gitignore copy policy for large ignorable fixtures.
- **Test pruning rule:** Compare kills over the **same eligible mutant set** before and after deletion (classifying equivalent mutants) via `proof-pruning`'s `references/diff-mutation-audit.md` if installed; otherwise record the before/after killed-mutant diff directly.

## 4. Concurrency Model Checking, Simulation & C-ABI Handoff

Record asserted property, production-code equivalence, seed/bounds, and unmodeled behaviors **before** reading results:

| Tool | Model / Scope | Strengths | Hard Limits & Traps |
| :--- | :--- | :--- | :--- |
| **`loom`** (`0.7+`, `MIT`) | Exhaustive DPOR exploration of `#[cfg(loom)]` primitives under small thread bounds (`<= 3--4` heuristic) | Explores scheduled interleavings of modeled `Acquire`/`Release` ops and named invariants | Does **NOT** explore load-buffering or full `SeqCst` subtleties; models instrumented primitives only; for touched atomics, return to coordinator for a separate fresh Slot 5 slice ([unsafe-ffi-formal.md](unsafe-ffi-formal.md)) |
| **`shuttle`** (`0.9+`, `Apache-2.0`) | Randomized PCT scheduling (`PctScheduler`) for multi-thread & async systems | Scales beyond `loom`; `UncontrolledNondeterminismCheckScheduler` + replayable fixed seeds | A fixed seed makes one schedule **replayable, not exhaustive**; report sampled schedule count separately from exhaustive exploration |
| **`turmoil`** (`0.7+`, `MIT`) | Single-threaded multi-host Tokio network/time simulation | Reproduces partitions, drops, reordering, and retry storms deterministically **when seeded** | `Builder` seeds randomly by default — set `Builder::rng_seed(...)`; `tokio::time::pause()` panics on `multi_thread` and ignores `std::time::Instant`; use `BTreeMap` or fixed-seed hasher |

- **Simulator & C-ABI fidelity rules:** Pair `turmoil` with real-OS socket/disk integration tests before release. For C-ABI-promised `cdylib`/FFI crates, `cargo test` and Miri do NOT verify foreign C code or binary ABI layout — return to the coordinator to open a separate fresh Slot 5 slice ([unsafe-ffi-formal.md](unsafe-ffi-formal.md)) for native two-language sanitizers and promised predecessor consumer checks.

## 5. Deterministic Perf (`V0`) vs. Hardware/Wall-Clock (`V1`) Gates

- **`gungraun`** (`0.20+`, ex-`iai-callgrind`, `Apache-2.0 OR MIT`; MSRV `1.88`) — two distinct backends:
  - **Valgrind Callgrind/Cachegrind/DHAT (`V0` simulated counts):** Reproducible instruction/cache/heap counts on a fixed binary, fixture, toolchain, and seed for strict Linux PR `V0` gates (check Valgrind platform support and license; no native Apple Silicon support).
  - **Linux `perf` hardware PMU counters (`V1` calibrated):** Real hardware counters vary on shared cloud runners due to contention, migration, and multiplexing — **NEVER apply a `~0%` variance gate to hardware `perf` counters!** Run repeated paired samples on comparable idle hardware with calibrated uncertainty thresholds (or keep advisory). Neither backend measures host I/O wait, network latency, or lock contention.
- **`dhat-rs`** (`0.3+`, `MIT OR Apache-2.0`): Exact heap allocation assertions (`dhat::assert_eq!(stats.total_blocks, N)`). **Global-allocator isolation trap:** `dhat-rs` hooks `#[global_allocator]` process-wide and panics/flakes under multi-threaded `cargo test` unless isolated in a dedicated integration-test binary or run with `--test-threads=1` / process-per-test `cargo-nextest`.
- **Wall-clock benchmarking (`V1` advisory only) & profiling:** Run `criterion` (`0.8+`, MSRV `1.86`) or `divan` (`0.1+`, `AllocProfiler`) with `std::hint::black_box` locally or on bare-metal hosts (never hard-block shared CI VMs). Profile CPU/off-CPU with `samply` (`0.13+`, `Apache-2.0 OR MIT`) using `RUSTFLAGS="-C force-frame-pointers=yes"` or debug symbols.

## 6. Cross-Skill Handoffs (One Reference per Decision)

- **Stage 1 resume OR CI tier economics:** Load `harness-gating`'s `references/adaptive-execution-and-resume.md` for JUnit/nextest resume (or open a separate slice for its `references/tiered-ci-and-economics.md` for concurrency/tier budgets) if installed; otherwise enforce local `nextest` group caps, Stage 1 `-E` JUnit resume, and project free-disk floors directly.
- **Skip ratchets & flake control:** Load `harness-gating`'s `references/flakiness-and-ratchets.md` (or run its `scripts/floor-guard.mjs`) if installed; otherwise audit every added or replaced `#[ignore]` and `#[cfg_attr(miri, ignore)]` directly on PR diffs.
- **Counted-work & SQL query counts (`1+N`):** Load `harness-gating`'s `references/counted-work-and-load.md` if installed (and open a separate fresh slice returning its receipt to the coordinator loading `stack-postgres-data`'s `references/testing-and-perf.md` for Postgres-specific plan/isolation suites); otherwise assert counted SQL query budgets directly in integration tests using a **two-cardinality comparison** (e.g., `1` vs `>= 3` parent rows, also probing above any batching threshold) paired with a `+1` sensitivity self-test confirming the counter trips when a real extra query breaches the ceiling.
- **Spec-blind test authoring:** For Pack A oracle derivation and real-boundary double selection, load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed; otherwise derive behavioral assertions from public crate contracts and real local boundaries.
