# C & C++ Testing, Sanitizers, Fuzzing, Mutation & Perf

Verify C/C++ code through partitioned sanitizer builds, modern coverage-guided fuzzers, LLVM IR diff-mutation, and hardware/constant-time profiling without falling into silent exit-0 or license traps.

## 1. Partitioned Sanitizer Matrix (Mandatory Build Splits)

Sanitizers have strict link and platform incompatibilities; define dedicated presets in `CMakePresets.json`:

| Sanitizer | Combines With | Hard Platform & Build Constraints |
| :--- | :--- | :--- |
| **`ASan`** (`-fsanitize=address`) | `UBSan`, `LSan` (where supported) | Mutually exclusive with `TSan` and `MSan`; keep `llvm-symbolizer` on `PATH` for symbolized traces |
| **`UBSan`** (`-fsanitize=undefined`) | Any (`ASan`, `TSan`, `MSan`, `HWASan`) | Always pass `-fno-sanitize-recover=all` and `UBSAN_OPTIONS="print_stacktrace=1:halt_on_error=1"` |
| **`LSan`** (`detect_leaks=1` / `-fsanitize=leak`) | `ASan`, `UBSan` | Incompatible with `TSan` and `MSan`. Default-enabled with ASan on Linux; **Apple Clang/Xcode ASan does not supply leak detection** (use `leaks --atExit` or Instruments on Apple Xcode), while upstream LLVM documents opt-in LSan on supported macOS toolchains |
| **`TSan`** (`-fsanitize=thread`) | `UBSan` | Mutually exclusive with `ASan`, `MSan`, and `LSan` |
| **`MSan`** (`-fsanitize=memory`) | `UBSan` | **Clang-only** (not GCC), Linux x86_64/arm64; requires `-O1`/`-O2`, `-fno-omit-frame-pointer`, and full-closure instrumented `libc++`/`.so` deps |

### Build 1 -- `ASan` (+ `LSan` Where Supported) + `UBSan` (Fast Combined PR Gate)
```bash
# Setting CXXFLAGS right before `ctest` does NOT instrument already-compiled binaries.
# Define a dedicated CMake preset (`asan-ubsan`) that compiles AND links every target with:
#   -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -g -O1
cmake --preset asan-ubsan
cmake --build --preset asan-ubsan
# Confirm the built test binary actually carries sanitizer instrumentation (e.g., __asan_init symbol
# or a known sanitizer smoke check) before trusting a green ctest run.

ASAN_OPTS="halt_on_error=1:strict_string_checks=1"
if [ "$(uname -s)" = "Linux" ]; then
  # Enable LSan and static init-order checks only on platforms/runtimes that support them
  ASAN_OPTS="detect_leaks=1:check_initialization_order=1:strict_init_order=1:${ASAN_OPTS}"
fi
ASAN_OPTIONS="$ASAN_OPTS" UBSAN_OPTIONS="print_stacktrace=1:halt_on_error=1" \
  ctest --preset asan-ubsan --no-tests=error --stop-on-failure --output-on-failure -j <N> --timeout 120
```
- **CRITICAL INSTRUMENTATION TRAP:** Exporting `CXXFLAGS=...` right before `ctest` never instruments pre-built binaries. Always configure, compile, and link a dedicated **instrumented CMake preset** (passing sanitizer flags to both compiler and linker) and verify sanitizer activation with a known check before running `ctest`.
- **CRITICAL UBSAN EXIT-0 TRAP (Canonical Rule):** Always compile with **`-fno-sanitize-recover=all`** and set `UBSAN_OPTIONS="print_stacktrace=1:halt_on_error=1"`. Without `-fno-sanitize-recover=all`, UBSan prints UB to stderr and **exits `0`**, silently passing CI!
- **CRITICAL macOS, `LSan`, Init-Order & `abort_on_error` PORTABILITY TRAP:** Never set `ASAN_OPTIONS="detect_leaks=1:abort_on_error=1"` unconditionally: Apple Clang/Xcode ASan does not supply leak detection (use `leaks --atExit` or Instruments on Apple Xcode; upstream LLVM documents opt-in LSan on supported macOS toolchains, so gate `detect_leaks=1` to toolchains where LSan is actually enabled), while `abort_on_error=1` raises `SIGABRT` (exit `134`) instead of a clean sanitizer exit. Platform-gate `check_initialization_order=1:strict_init_order=1` as well (runtime/platform-dependent behavior across OSes and dynamic loaders), default to **`halt_on_error=1`**, and keep `llvm-symbolizer` on `PATH`.
- Catches heap/stack/global buffer overflows, use-after-free, double-free, unreachable leaks (`LSan` where supported), signed overflow, null/misaligned derefs, invalid shifts, and vptr/enum UB with `0%` FP on triggered paths.

### Build 2 -- `TSan` (Separate Concurrent Build)
```bash
# Configure, compile, and link a dedicated `tsan` CMake preset with:
#   -fsanitize=thread -fno-omit-frame-pointer -g -O1
cmake --preset tsan
cmake --build --preset tsan
TSAN_OPTIONS="halt_on_error=1" \
  ctest --preset tsan --no-tests=error --stop-on-failure --output-on-failure -j <N> --timeout 180
```
- Detects unsynchronized data races and lock-order inversions (`0%` FP on standard synchronization).
- Pair with randomized execution (`--gtest_shuffle --gtest_random_seed=<seed> --gtest_repeat=5` / Catch2 `--order rand --rng-seed <seed|time>`).
- **Dynamic coverage limit:** TSan checks only executed interleavings and running on `x86-TSO` never proves `ARM64`/`RVWMO` weak-memory safety (see [unsafe-ffi-formal.md](unsafe-ffi-formal.md)). Custom futex/inline-asm primitives require TSan annotations.

### Build 3 -- `MSan` (Clang-Only, Full-Closure Caveat) & `Valgrind Memcheck` Fallback
- **MSan (`-fsanitize=memory -fsanitize-memory-track-origins=2 -fno-omit-frame-pointer -g -O1` or `-O2`, Clang Linux x86_64/arm64 only):** Detects reads of uninitialized memory driving branches/syscalls with `0%` FP **ONLY when the entire dependency closure -- including `libc++` and every linked `.so` -- is MSan-instrumented!** Any uninstrumented library (`libstdc++`, `zlib`, `openssl`) triggers massive false positives.
- **Fallback when full-closure rebuild is impractical:** Run **`Valgrind Memcheck`** (`v3.28.0`, Linux CLI-only, zero recompilation):
  ```bash
  valgrind --error-exitcode=1 --leak-check=full --track-origins=yes ./build/tests
  ```
  Note **`Valgrind` upgraded to `GPL-3.0`** starting `v3.26` (Oct 2025); keep strictly as a standalone Linux CI binary (no native Apple Silicon or Windows support).

### Build 4 -- `HWASan` (ARM64 / Android Low-RAM Targets)
- On AArch64 TBI/MTE hardware, `-fsanitize=hwaddress` detects spatial/temporal memory bugs at `~10--35%` RAM overhead (vs `200--300%` for ASan), preventing OOM on memory-constrained targets.

## 2. Modern Fuzzing (`FuzzTest` + `Centipede`, `libFuzzer` & `LibAFL`)

- **`google/fuzztest` + `Centipede` (`Apache-2.0`, C++17+ only):** Preferred for C++17+ repositories (`FUZZ_TEST` typed property domains integrated with GoogleTest + out-of-process `Centipede` scaling). Run deterministic **`WithSeeds(...)`** replay inside PR unit suites and bounded **`--fuzz_for=<duration>`** campaigns in scheduled CI.
- **Pure C & `libFuzzer` targets (`LLVMFuzzerTestOneInput`):** Because `FuzzTest` requires C++17+, pure C libraries (and existing fuzz harnesses) use standalone `LLVMFuzzerTestOneInput(const uint8_t *data, size_t size)` drivers linked with `libFuzzer` (`-fsanitize=fuzzer,address,undefined`), `LibAFL`, or `Centipede`. For `libFuzzer`, structure inputs with `FuzzedDataProvider` (C++), pass `-dict=<tokens.dict>` for magic headers, bound runs with `-max_total_time=<sec>` or `-runs=<N>`, and minimize corpora with `-merge=1`.
- **`LibAFL` (`Apache-2.0 OR MIT`):** Preferred permissive fuzzer engine when avoiding **`AFL++ v5`'s `AGPL-3.0-or-later`** core (`v5.00c+`; note `afl-compiler-rt` linked into targets remains `Apache-2.0`, so instrumented binaries are not copyleft-tainted, while `afl-fuzz` itself is AGPL).
- **DoS oracle bounds & CI hygiene:** Crash-only fuzzing misses algorithmic DoS bugs (e.g., quadratic parsing or unbounded recursion like `Cap'n Proto CVE-2015-2313`); assert explicit CPU-step, memory-allocation, and nesting-depth bounds inside fuzz harnesses. Commit minimized crash inputs as permanent deterministic `V0` regression tests and run fuzz targets with `ASan` + `UBSan` (`-fno-sanitize-recover=all`).

## 3. Diff-Targeted LLVM IR Mutation Testing (`Mull` `v0.39.1`, `Apache-2.0`)

```bash
# Compile target + tests with -g and the version-matched LLVM pass plugin
# (-fpass-plugin=.../mull-ir-frontend-<llvm-major>), then run the unified runner:
mull-runner ./build/unit_tests
```
- Evaluates all LLVM IR mutants inside a single compiled binary (`10--100x` faster than source-level recompile-per-mutant tools).
- **Strict version coupling & diff scoping:** Match the compiler pass plugin (`mull-ir-frontend-<llvm-major>`) to the exact **LLVM/Clang major version** and compile with `-g` debug info; use the unified `mull-runner` binary (version-suffixed `mull-runner-<N>` names are deprecated in Mull `>= 0.36`). Scope mutations to diff-changed lines/functions via `mull.yml` `gitDiffRef` paired with **`gitProjectRoot: .`** (required so Mull resolves diff paths reliably). Coordinate survivor triage with `proof-pruning`'s `references/diff-mutation-audit.md` if installed; otherwise inspect every surviving mutant on changed lines and add a concrete behavioral assertion.

## 4. Test Runners, Deterministic Perf & Profiling

- **CTest fail-fast, resume & timeouts:** Register individual cases with `gtest_discover_tests` (rather than one coarse `add_test`) so CTest granularity works cleanly. Run `ctest --no-tests=error --output-on-failure --stop-on-failure -j <N> --timeout <sec>` (portable across platforms vs GNU `timeout`), use `--schedule-random` to flush ordering dependencies, and run **`ctest --rerun-failed --output-on-failure --stop-on-failure`** for Stage 1 post-fix resume (delegate adaptive resume policy to `harness-gating`'s `references/adaptive-execution-and-resume.md` if installed; otherwise rerun failed tests first before the full preset).
- **GoogleTest & Catch2 flags:**
  - **GoogleTest:** Pair `--gtest_shuffle` with `--gtest_random_seed=<seed>` for deterministic replay and `--gtest_fail_fast` for quick local iteration.
  - **Catch2:** Pair `--order rand` with `--rng-seed <seed|time>`, use `-x 1` / `--abort` for fail-fast, and enable **`--warn NoAssertions`** as a zero-assertion TOGA guard rejecting vacuous tests.
  - Prefer real `tmpfs`/tempdir files and loopback sockets over brittle syscall mocks.
- **Microbenchmarks & Mytkowicz measurement bias:**
  - Use **Google Benchmark** (`benchmark::DoNotOptimize`, `benchmark::ClobberMemory`, `--benchmark_repetitions=10`, and `compare.py` Mann–Whitney U significance tests) or **Catch2 `BENCHMARK`** for structured microbenchmarks.
  - **Mytkowicz (ASPLOS '09) bias & shared-CI gate rule:** Link order and environment-variable size alone can shift wall-clock timing by `> 10%`. Gate shared multi-tenant CI strictly on deterministic instruction/cache counters (`perf stat -e instructions,cache-misses` or `valgrind --tool=callgrind`) or dedicated pinned bare-metal hosts -- never fail PRs on noisy shared-VM wall-clock latency.
- **Hardware counters & cross-platform profiling:** On Linux, use `perf stat`, `perf record -g` (with `-fno-omit-frame-pointer`), and `perf c2c` (`HITM` cache-line false sharing paired with `pahole` struct layout checks; note `perf` is `GPL-2.0-only` Linux CLI and watch kernel `v6.15` off-CPU BPF double-counting caveats). Where `perf`/`Valgrind` are unavailable (macOS Apple Silicon, Windows), use **`samply`** (`v0.13.1`, `Apache-2.0 OR MIT`) and prefer `flamegraph-rs`/`inferno` (`Apache-2.0 OR MIT`) over `CDDL-1.0` Perl FlameGraph scripts.
- **Constant-time crypto:** Follow the canonical `ctgrind` (`V0`) and pinned bare-metal `dudect` protocol in [unsafe-ffi-formal.md](unsafe-ffi-formal.md).

## 5. Cross-Skill Handoffs

- **Harness isolation, CI economics & Stage 1 resume:** Load `harness-gating`'s `references/counted-work-and-load.md`, its `references/tiered-ci-and-economics.md`, and its `references/adaptive-execution-and-resume.md` if installed; otherwise enforce local CTest `--rerun-failed --stop-on-failure --timeout`, instruction-count perf gates, and explicit concurrency caps directly.
- **Spec-blind oracle authoring:** Load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed; otherwise derive behavioral oracles from public contracts and real `tmpfs`/loopback boundaries.
