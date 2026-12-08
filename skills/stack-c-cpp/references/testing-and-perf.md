# C & C++ Testing, Sanitizers, Fuzzing, Mutation & Perf

Verify C/C++ code (inside a trusted checkout or isolated no-secret runner per `SKILL.md` §1) through partitioned sanitizer builds, modern coverage-guided fuzzers, LLVM IR diff-mutation, and clearly separated deterministic `V0` counted-work vs. environment-/runtime-sensitive `V1` timing/profiling gates.

## 1. Partitioned Sanitizer Matrix (Mandatory Build Splits)

Sanitizers have strict link and platform incompatibilities; define dedicated presets in `CMakePresets.json` (or Meson/Bazel equivalents):

| Sanitizer | Combines With | Hard Platform & Build Constraints |
| :--- | :--- | :--- |
| **`ASan`** (`-fsanitize=address`) | `UBSan`, `LSan` (where supported) | Mutually exclusive with `TSan` and `MSan`; keep `llvm-symbolizer` on `PATH` |
| **`UBSan`** (`-fsanitize=undefined`) | Any (`ASan`, `TSan`, `MSan`, `HWASan`) | Verify fatal failure mode (`-fno-sanitize-recover=all` + `halt_on_error=1` or `-fsanitize-trap=undefined`); LLVM `undefined` excludes `vptr` (add `-fsanitize=vptr` explicitly on RTTI C++ targets when needed) |
| **`LSan`** (`detect_leaks=1` / `-fsanitize=leak`) | `ASan`, `UBSan` | Incompatible with `TSan`/`MSan`. Default with ASan on Linux; **Apple Clang/Xcode ASan has no leak detection** (use `leaks --atExit`/Instruments on Xcode), while upstream LLVM supports opt-in LSan on supported macOS toolchains |
| **`TSan`** (`-fsanitize=thread`) | `UBSan` | Mutually exclusive with `ASan`, `MSan`, and `LSan` |
| **`MSan`** (`-fsanitize=memory`) | `UBSan` | **Clang-only** (Linux/FreeBSD/NetBSD on supported arches); MUST pass `-ftrivial-auto-var-init=uninitialized` and `-U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=0` (never inherit `=zero`/`=pattern` or `_FORTIFY_SOURCE`!); **GNU `libstdc++` is unsupported** — requires MSan-instrumented `libc++`/`libc++abi` and instrumented third-party deps beyond `libc` |

### Build 1 -- `ASan` (+ `LSan` Where Supported) + `UBSan` (Fast Combined PR Gate)
```bash
set -euo pipefail
# Setting CXXFLAGS right before `ctest` does NOT instrument already-compiled binaries.
# Define a dedicated preset (`asan-ubsan`) compiling AND linking every affected target with:
#   -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -g -O1 -U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=0
# (Omit -fhardened in sanitizer presets! Add -fsanitize=vptr on RTTI C++ targets ONLY when vptr checking is required; LLVM 23.1.7 omits vptr from undefined!)
cmake --preset asan-ubsan
cmake --build --preset asan-ubsan
# Confirm compile/link flags on affected TUs AND run a sanitizer-specific smoke check for both ASan and fatal UBSan.

# Darwin/macOS ASan/UBSan defaults abort_on_error=1 (exiting 134 / SIGABRT even with halt_on_error=1!);
# Linux LSan (`detect_leaks=1`) requires CAP_SYS_PTRACE (in unprivileged containers lacking ptrace, set detect_leaks=0 & mark LSan unavailable):
ASAN_OPTS="abort_on_error=0:halt_on_error=1:strict_string_checks=1:detect_stack_use_after_return=1"
if [ "$(uname -s)" = "Linux" ]; then
  ASAN_OPTS="detect_leaks=1:check_initialization_order=1:strict_init_order=1:${ASAN_OPTS}"
fi
ASAN_OPTIONS="$ASAN_OPTS" UBSAN_OPTIONS="print_stacktrace=1:abort_on_error=0:halt_on_error=1" \
  ctest --preset asan-ubsan --no-tests=error --stop-on-failure --output-on-failure -j "${JOBS:-4}" --timeout 120
```
- **CRITICAL INSTRUMENTATION, FORTIFY, EXIT-0 & DARWIN `abort_on_error` TRAPS:** Pass `-U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=0` (and exclude `-fhardened`) so glibc `__*_chk` wrappers never bypass ASan interceptors. Inspecting `__asan_init` alone proves neither UBSan activation nor TU coverage — verify compile/link flags and run a smoke check per sanitizer. Require a verified fatal UBSan config (or UBSan prints to stderr and exits `0`). Gate `detect_leaks=1` (needs `CAP_SYS_PTRACE` on Linux containers) and `check_initialization_order=1:strict_init_order=1` to supporting platforms, and remember Darwin defaults `abort_on_error=1` (`SIGABRT` exit `134`) unless `abort_on_error=0` is set explicitly.

### Build 2 -- `TSan` (Separate Concurrent Build)
```bash
set -euo pipefail
cmake --preset tsan   # -fsanitize=thread -fno-omit-frame-pointer -g -O1
cmake --build --preset tsan
TSAN_OPTIONS="abort_on_error=0:halt_on_error=1" \
  ctest --preset tsan --no-tests=error --stop-on-failure --output-on-failure -j "${JOBS:-4}" --timeout 180
```
Detects unsynchronized data races and lock-order inversions on executed interleavings (default TSan exit code `66`; set `abort_on_error=0` on Darwin; on Linux 6.6+ runners with `vm.mmap_rnd_bits=32` + GCC/pre-LLVM-18.1 TSan, use LLVM 18.1+ or lower `vm.mmap_rnd_bits=28` / `setarch -R`; races inside uninstrumented shared libraries go undetected). Annotate custom futex/inline-asm primitives and pair with `--gtest_shuffle --gtest_random_seed=<seed> --gtest_repeat=5` / Catch2 `--order rand`. `TSan` on `x86-TSO` never proves `ARM64`/`RVWMO` weak-memory safety (return to coordinator for a separate Slot 5 slice [unsafe-ffi-formal.md](unsafe-ffi-formal.md)).

### Build 3 -- `MSan` (Clang-Only) & `Valgrind Memcheck` Fallback
- **CRITICAL MSan/Memcheck vs. `auto-var-init` / `_FORTIFY_SOURCE` BLINDING TRAP:** Inheriting `-ftrivial-auto-var-init=zero` or `=pattern` (or GCC `-fhardened`!) into an MSan or Valgrind Memcheck preset initializes automatic locals and **silently blinds uninitialized-read detection**, while `_FORTIFY_SOURCE=3` triggers MSan false positives! Explicitly pass **`-ftrivial-auto-var-init=uninitialized -U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=0 -g`** in MSan presets (`-fsanitize=memory -fsanitize-memory-track-origins=2 -O1 -g -fno-omit-frame-pointer`, linked against MSan-instrumented **`libc++`/`libc++abi`**, NOT GNU `libstdc++`!), verify effective compile flags with a seeded uninitialized-read control, and exclude `-fhardened` (or pass `-ftrivial-auto-var-init=uninitialized -Wno-hardened`) in GCC Valgrind Memcheck presets.
- **Fallback (`Valgrind Memcheck` `v3.28.0`, `GPL-3.0-or-later` starting `v3.26`):**
  ```bash
  valgrind --error-exitcode=1 --leak-check=full --track-origins=yes ./build/tests
  ```
  Keep as a standalone CI binary on supported targets (Linux/FreeBSD/Solaris/Android; no native Apple Silicon or Windows support).

### Build 4 -- `HWASan` (ARM64 / Android Low-RAM Targets)
On AArch64 TBI/MTE hardware, `-fsanitize=hwaddress` provides tag-based spatial/temporal checking at lower RAM overhead than ASan (Android documents `~10--35%` RAM overhead; validate target budgets directly).

## 2. Modern Fuzzing (`FuzzTest` + `Centipede`, `libFuzzer` & `LibAFL`)

- **`google/fuzztest` + `Centipede` (`Apache-2.0`, C++17+ only):** Typed `FUZZ_TEST` domains integrated with GoogleTest + out-of-process `Centipede`. Run deterministic `WithSeeds(...)` replay in PR unit suites and bounded `--fuzz_for=<duration>` campaigns in scheduled CI.
- **Pure C & `libFuzzer` (`LLVMFuzzerTestOneInput`):** Reset all global state between invocations (persistent-mode pollution causes flaky fuzzers). Use `libFuzzer` (`-fsanitize=fuzzer,address,undefined`; libFuzzer flags: `-dict=<tokens.dict>`, `-max_total_time=<sec>` / `-runs=<N>`, `-merge=1`), or link `Centipede` / `LibAFL` using each engine's own budget/corpus flags.
- **`LibAFL` (`Apache-2.0 OR MIT`):** Permissive engine when avoiding `AFL++ v5`'s `AGPL-3.0-or-later` core (`v5.00c+`; `afl-compiler-rt` linked into targets remains `Apache-2.0`).
- **Distinct DoS oracle bounds:** Assert separate bounds for (1) **CPU-step/loop work** (e.g., `Cap'n Proto CVE-2015-2313`, CPU amplification in `totalSize`), (2) **memory allocation**, and (3) **nesting/recursion depth**. Commit minimized crashes as permanent `V0` regressions under `ASan` + fatal `UBSan`.

## 3. Diff-Targeted LLVM IR Mutation Testing (`Mull` `v0.39.1`, `Apache-2.0`)

```bash
# Compile target + tests with -g and version-matched -fpass-plugin=.../mull-ir-frontend-<llvm-major>:
mull-runner ./build/unit_tests
```
- Match `mull-ir-frontend-<llvm-major>` to the exact LLVM/Clang major, compile with `-g`, and invoke unified `mull-runner` (`mull-runner-<N>` deprecated in `>= 0.36`). Read `mull.yml` from the authoritative base tip and scope diffs via `gitDiffRef` paired with `gitProjectRoot: .`. Record generated, covered, and executed mutant counts (verify `> 0` generated mutants on eligible changed expressions so missing instrumentation never passes vacuously!).
- **Survivor triage (NEVER demand assertions for equivalent mutants!):** Coordinate via `proof-pruning`'s `references/diff-mutation-audit.md` if installed; *standalone fallback:* classify every surviving changed-line mutant into (1) **real oracle gap** (add a distinguishing input + behavioral assertion and verify kill), (2) **proven equivalent** (record concise equivalence proof — no distinguishing public assertion exists), (3) **out-of-contract / dead code**, or (4) **`unresolved`** within review budget.

## 4. Test Runners, Counted-Work Perf (`V0`) & Profiling (`V1`)

- **CTest (`--rerun-failed` trap!), GoogleTest & Catch2:** Register individual cases (`gtest_discover_tests`); run `ctest --no-tests=error --output-on-failure --stop-on-failure -j <N> --timeout <sec>` and `--schedule-random`. **CRITICAL `ctest --rerun-failed` TRAP:** `ctest --rerun-failed` **drops every never-started test** skipped after `--stop-on-failure` — once the first failed test is fixed, `ctest --rerun-failed` exits `0` while remaining unexecuted tests still fail! Always persist the original selected test list and rerun **failed AND unexecuted** tests (or rerun the full original selection), reconciling terminal non-skipped results for every required case before declaring green. GoogleTest: `--gtest_shuffle --gtest_random_seed=<seed> --gtest_fail_fast`; Catch2: `--order rand --rng-seed <seed|time> -x 1 --warn NoAssertions`. Prefer real `tmpfs`/loopback over syscall mocks.
- **Microbenchmarks (`V1`), Mytkowicz bias & simulated vs. hardware counters:** Use Google Benchmark (`benchmark::DoNotOptimize`, `benchmark::ClobberMemory`, `--benchmark_repetitions=10`; note `compare.py` Mann–Whitney U assumes independent samples — preserve pairing if trials are paired!) or Catch2 `BENCHMARK`. Because Mytkowicz (ASPLOS '09) layout/env bias shifts wall-clock timings AND hardware PMU counters (`perf stat`) vary on shared multi-tenant VMs, gate PR CI on deterministic **`V0` counted-work assertions** or **simulated `valgrind --tool=callgrind` instruction counts** (on pinned simulator, binary, deterministic workload, and region); run `V1` hardware `perf stat` / wall-clock benchmarks with repeated paired samples and variance checks on dedicated idle hosts (or keep advisory).
- **Cross-platform profiling & accurate licensing:** On Linux, use `perf stat`, `perf record -g` (`-fno-omit-frame-pointer`), and `perf c2c` (`HITM` false sharing — pass **`--double-cl`** for 128 B adjacent-cacheline-prefetch pairs, noting **AMD Zen 3 IBS is unsupported** — paired with `pahole`). For cross-platform profiling, **`samply`** (`0.13.1`, `Apache-2.0 OR MIT`) omits `inferno` (`CDDL-1.0`, pulled in by the `flamegraph` wrapper crate) in its checked `0.13.1` lockfile — still verify each resolved target build's transitive dependencies against license policy.
- **Constant-time crypto:** Return to the coordinator for a separate fresh Slot 5 slice ([unsafe-ffi-formal.md](unsafe-ffi-formal.md) §6) to run release-optimized `ctgrind` and `dudect`.

## 5. Cross-Skill Handoffs (One Reference per Decision)

- **Stage 1 resume, counted-work perf, OR CI tier caps:** Pick one `harness-gating` reference matching the active decision if installed — `harness-gating`'s `references/adaptive-execution-and-resume.md`, its `references/counted-work-and-load.md`, OR its `references/tiered-ci-and-economics.md`; otherwise rerun failed **and unexecuted** CTest cases (followed by the full original selection — never `--rerun-failed` alone after `--stop-on-failure`), deterministic counted-work assertions, and explicit concurrency caps directly.
- **Spec-blind oracle authoring:** Load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed; otherwise derive behavioral oracles from public contracts and real `tmpfs`/loopback boundaries.
