# C & C++ Testing, Sanitizers, Fuzzing, Mutation & Perf

Verify C/C++ code (inside a trusted checkout or isolated no-secret runner per `SKILL.md` §1) through partitioned sanitizer builds, modern coverage-guided fuzzers, LLVM IR diff-mutation, and calibrated counted-work or profiling gates without falling into silent exit-0 or license traps.

## 1. Partitioned Sanitizer Matrix (Mandatory Build Splits)

Sanitizers have strict link and platform incompatibilities; define dedicated presets in `CMakePresets.json` (or Meson/Bazel equivalents):

| Sanitizer | Combines With | Hard Platform & Build Constraints |
| :--- | :--- | :--- |
| **`ASan`** (`-fsanitize=address`) | `UBSan`, `LSan` (where supported) | Mutually exclusive with `TSan` and `MSan`; keep `llvm-symbolizer` on `PATH` for symbolized traces |
| **`UBSan`** (`-fsanitize=undefined`) | Any (`ASan`, `TSan`, `MSan`, `HWASan`) | Verify fatal failure mode (`-fno-sanitize-recover=all` + `halt_on_error=1` or `-fsanitize-trap=undefined`); LLVM `undefined` excludes `vptr` (add `-fsanitize=vptr` explicitly on RTTI C++ targets when needed) |
| **`LSan`** (`detect_leaks=1` / `-fsanitize=leak`) | `ASan`, `UBSan` | Incompatible with `TSan` and `MSan`. Default-enabled with ASan on Linux; **Apple Clang/Xcode ASan does not supply leak detection** (use `leaks --atExit` or Instruments on Apple Xcode), while upstream LLVM documents opt-in LSan on supported macOS toolchains |
| **`TSan`** (`-fsanitize=thread`) | `UBSan` | Mutually exclusive with `ASan`, `MSan`, and `LSan` |
| **`MSan`** (`-fsanitize=memory`) | `UBSan` | **Clang-only** (not GCC), supported OS/arch targets include Linux and FreeBSD (x86_64/arm64, etc.); `-O1`/`-O2` and `-fno-omit-frame-pointer` are recommended for speed/traces; requires instrumented C++/third-party deps beyond `libc` interceptors |

### Build 1 -- `ASan` (+ `LSan` Where Supported) + `UBSan` (Fast Combined PR Gate)
```bash
# Setting CXXFLAGS right before `ctest` does NOT instrument already-compiled binaries.
# Define a dedicated preset (`asan-ubsan`) that compiles AND links every affected target with:
#   -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -g -O1
# (Add -fsanitize=vptr explicitly on RTTI-enabled C++ targets ONLY when vptr checking is required;
#  LLVM 23.1.7's -fsanitize=undefined group omits vptr!)
cmake --preset asan-ubsan
cmake --build --preset asan-ubsan
# Confirm compile/link instrumentation on the affected target AND run a sanitizer-specific smoke check
# verifying both ASan and fatal UBSan exit non-zero (checking __asan_init alone proves neither UBSan nor TU coverage!).

ASAN_OPTS="halt_on_error=1:strict_string_checks=1"
if [ "$(uname -s)" = "Linux" ]; then
  # Enable LSan and static init-order checks only on platforms/runtimes that support them
  ASAN_OPTS="detect_leaks=1:check_initialization_order=1:strict_init_order=1:${ASAN_OPTS}"
fi
ASAN_OPTIONS="$ASAN_OPTS" UBSAN_OPTIONS="print_stacktrace=1:halt_on_error=1" \
  ctest --preset asan-ubsan --no-tests=error --stop-on-failure --output-on-failure -j <N> --timeout 120
```
- **CRITICAL INSTRUMENTATION & SMOKE-CHECK TRAP:** Exporting `CXXFLAGS=...` right before `ctest` never instruments pre-built binaries, and inspecting `__asan_init` alone establishes neither UBSan activation nor instrumentation of the changed translation unit. Verify compile/link flags on affected targets and run a sanitizer-specific smoke check for each advertised sanitizer.
- **CRITICAL UBSAN EXIT-0 TRAP (Effective Config):** Require a verified fatal UBSan configuration (`-fno-sanitize-recover=all` with `UBSAN_OPTIONS="print_stacktrace=1:halt_on_error=1"`, or verified trap mode `-fsanitize-trap=undefined`). Without fatal failure mode, UBSan prints UB to stderr and **exits `0`**, silently passing CI.
- **CRITICAL macOS, `LSan`, Init-Order & `abort_on_error` PORTABILITY TRAP:** Never set `ASAN_OPTIONS="detect_leaks=1:abort_on_error=1"` unconditionally: Apple Clang/Xcode ASan does not supply leak detection (use `leaks --atExit` or Instruments on Apple Xcode; gate `detect_leaks=1` strictly to toolchains where LSan is enabled), while `abort_on_error=1` raises `SIGABRT` (exit `134`) instead of a clean sanitizer exit. Platform-gate `check_initialization_order=1:strict_init_order=1`, default to **`halt_on_error=1`**, and keep `llvm-symbolizer` on `PATH`.
- **Exact advertised scope:** `-fsanitize=address,undefined` checks heap/stack/global buffer overflows, use-after-free, double-free, unreachable leaks (`LSan` where supported), signed overflow, null/misaligned derefs, invalid shifts, and invalid enum/bool values on executed paths; it does **NOT** include `vptr` checking on LLVM 23.1.7 unless `-fsanitize=vptr` is explicitly added on RTTI-enabled C++ targets.

### Build 2 -- `TSan` (Separate Concurrent Build)
```bash
# Configure, compile, and link a dedicated `tsan` preset with:
#   -fsanitize=thread -fno-omit-frame-pointer -g -O1
cmake --preset tsan
cmake --build --preset tsan
TSAN_OPTIONS="halt_on_error=1" \
  ctest --preset tsan --no-tests=error --stop-on-failure --output-on-failure -j <N> --timeout 180
```
- Detects unsynchronized data races and lock-order inversions across standard synchronization primitives on executed interleavings (custom futex/inline-asm primitives require TSan annotations).
- Pair with randomized execution (`--gtest_shuffle --gtest_random_seed=<seed> --gtest_repeat=5` / Catch2 `--order rand --rng-seed <seed|time>`).
- **Dynamic coverage limit:** TSan checks only executed interleavings, and running on `x86-TSO` never proves `ARM64`/`RVWMO` weak-memory safety (see [unsafe-ffi-formal.md](unsafe-ffi-formal.md)).

### Build 3 -- `MSan` (Clang-Only) & `Valgrind Memcheck` Fallback
- **MSan (`-fsanitize=memory -fsanitize-memory-track-origins=2`, Clang on supported OS/arch targets including Linux and FreeBSD; `-O1`/`-O2` and `-fno-omit-frame-pointer` recommended for speed and stack traces):** Detects reads of uninitialized memory driving branches/syscalls. Runtime interceptors cover standard `libc`, **but uninstrumented C++ standard libraries (`libc++`/`libstdc++`) or third-party `.so` dependencies compromise accuracy or emit false positives** — record which dependencies are MSan-instrumented.
- **Fallback when full dependency instrumentation is impractical:** Run **`Valgrind Memcheck`** (`v3.28.0`, standalone CLI supporting Linux, FreeBSD, and other upstream-documented targets, zero recompilation):
  ```bash
  valgrind --error-exitcode=1 --leak-check=full --track-origins=yes ./build/tests
  ```
  Note **`Valgrind` upgraded to `GPL-3.0`** starting `v3.26` (Oct 2025); keep as a standalone CI binary on supported targets (no native Apple Silicon or Windows support).

### Build 4 -- `HWASan` (ARM64 / Android Low-RAM Targets)
- On AArch64 TBI/MTE hardware, `-fsanitize=hwaddress` provides probabilistic tag-based spatial/temporal memory checking at substantially lower RAM overhead than ASan (Android documents `~10--35%` RAM overhead on its targets; still validate target process memory budgets directly).

## 2. Modern Fuzzing (`FuzzTest` + `Centipede`, `libFuzzer` & `LibAFL`)

- **`google/fuzztest` + `Centipede` (`Apache-2.0`, C++17+ only):** Preferred for C++17+ repositories (`FUZZ_TEST` typed property domains integrated with GoogleTest + out-of-process `Centipede` scaling). Run deterministic **`WithSeeds(...)`** replay inside PR unit suites and bounded **`--fuzz_for=<duration>`** campaigns in scheduled CI.
- **Pure C & `libFuzzer` targets (`LLVMFuzzerTestOneInput`):** Pure C libraries (and existing harnesses) use standalone `LLVMFuzzerTestOneInput(const uint8_t *data, size_t size)` drivers linked with `libFuzzer` (`-fsanitize=fuzzer,address,undefined`), `LibAFL`, or `Centipede`. Structure inputs with `FuzzedDataProvider` (C++), pass `-dict=<tokens.dict>` for magic headers, bound runs with `-max_total_time=<sec>` or `-runs=<N>`, and minimize corpora with `-merge=1`.
- **`LibAFL` (`Apache-2.0 OR MIT`):** Preferred permissive fuzzer engine when avoiding **`AFL++ v5`'s `AGPL-3.0-or-later`** core (`v5.00c+`; note `afl-compiler-rt` linked into targets remains `Apache-2.0`, while `afl-fuzz` itself is AGPL).
- **Distinct DoS oracle bounds & CI hygiene:** Crash-only fuzzing misses algorithmic DoS bugs: assert **distinct bounds** for (1) **CPU-step/loop work** (e.g., `Cap'n Proto CVE-2015-2313`, which was CPU amplification in a tight loop during `totalSize` message-size measurement — not stack recursion), (2) **memory allocation**, and (3) **nesting/recursion depth**. Commit minimized crash inputs as permanent deterministic `V0` regression tests and run fuzz targets with `ASan` + fatal `UBSan`.

## 3. Diff-Targeted LLVM IR Mutation Testing (`Mull` `v0.39.1`, `Apache-2.0`)

```bash
# Compile target + tests with -g and the version-matched LLVM pass plugin
# (-fpass-plugin=.../mull-ir-frontend-<llvm-major>), then run the unified runner:
mull-runner ./build/unit_tests
```
- Evaluates LLVM IR mutants inside a single compiled binary without recompiling per mutant.
- **Strict version coupling & diff scoping:** Match `mull-ir-frontend-<llvm-major>` to the exact **LLVM/Clang major version** and compile with `-g` debug info; use the unified `mull-runner` binary (`mull-runner-<N>` names are deprecated in Mull `>= 0.36`). Scope mutations to diff-changed lines/functions via `mull.yml` `gitDiffRef` paired with **`gitProjectRoot: .`**. Coordinate survivor triage with `proof-pruning`'s `references/diff-mutation-audit.md` if installed; otherwise inspect every surviving mutant on changed lines and add a concrete behavioral assertion.

## 4. Test Runners, Counted-Work Perf & Profiling

- **CTest fail-fast, resume & timeouts:** Register individual cases with `gtest_discover_tests` (rather than one coarse `add_test`) so CTest granularity works cleanly. Run `ctest --no-tests=error --output-on-failure --stop-on-failure -j <N> --timeout <sec>`, use `--schedule-random` to flush ordering dependencies, and run **`ctest --rerun-failed --output-on-failure --stop-on-failure`** for Stage 1 post-fix resume (delegate adaptive resume policy to `harness-gating`'s `references/adaptive-execution-and-resume.md` if installed; otherwise rerun failed tests first before the full preset).
- **GoogleTest & Catch2 flags:**
  - **GoogleTest:** Pair `--gtest_shuffle` with `--gtest_random_seed=<seed>` for deterministic replay and `--gtest_fail_fast` for quick local iteration.
  - **Catch2:** Pair `--order rand` with `--rng-seed <seed|time>`, use `-x 1` / `--abort` for fail-fast, and enable **`--warn NoAssertions`** where leaf sections are expected to assert directly.
  - Prefer real `tmpfs`/tempdir files and loopback sockets over brittle syscall mocks.
- **Microbenchmarks, Mytkowicz bias & simulated vs. hardware counters:**
  - Use **Google Benchmark** (`benchmark::DoNotOptimize`, `benchmark::ClobberMemory`, `--benchmark_repetitions=10`, and `compare.py` Mann–Whitney U significance tests) or **Catch2 `BENCHMARK`** for structured microbenchmarks.
  - **Mytkowicz (ASPLOS '09) bias & counter repeatability:** Link order and environment-variable size can shift wall-clock timing by `> 10%`, AND **hardware PMU counters (`perf stat -e instructions,cache-misses`) are NOT deterministic on shared multi-tenant VMs** (due to cache contention, CPU migration, scheduling, and event multiplexing). For strict PR CI gates, prefer deterministic **counted-work assertions** or **simulated `valgrind --tool=callgrind` instruction counts** on fixed input; run hardware `perf stat` / wall-clock measurements with isolation, repeated paired samples, variance checks, and event-scaling inspection on dedicated/idle hosts (or keep informational).
- **Cross-platform profiling & accurate licensing:** On Linux, use `perf stat`, `perf record -g` (with `-fno-omit-frame-pointer`), and `perf c2c` (`HITM` cache-line false sharing paired with `pahole` struct layout checks). For macOS, Linux, and Windows profiling without `CDDL-1.0` dependencies, use **`samply`** (`v0.13.1`, `Apache-2.0 OR MIT`) — note that while the `flamegraph` wrapper crate declares `MIT OR Apache-2.0`, it depends on **`inferno` (`CDDL-1.0`)**, so include transitive dependencies when evaluating license policy.
- **Constant-time crypto:** Follow the canonical `ctgrind` and `dudect` protocol in [unsafe-ffi-formal.md](unsafe-ffi-formal.md).

## 5. Cross-Skill Handoffs (One Reference per Decision)

- **Stage 1 resume, counted-work perf, OR CI tier caps:** Pick one `harness-gating` reference matching the active decision if installed — `harness-gating`'s `references/adaptive-execution-and-resume.md` for Stage 1 resume, its `references/counted-work-and-load.md` for counted-work perf gates, OR its `references/tiered-ci-and-economics.md` for CI tier/concurrency budgets; otherwise enforce local CTest `--rerun-failed --stop-on-failure --timeout`, deterministic counted-work assertions, and explicit concurrency caps directly.
- **Spec-blind oracle authoring:** Load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed; otherwise derive behavioral oracles from public contracts and real `tmpfs`/loopback boundaries.
