# C & C++ Testing, Sanitizers, Fuzzing, Mutation & Perf

Verify C/C++ code through partitioned sanitizer builds, modern coverage-guided fuzzers, LLVM IR diff-mutation, and hardware/constant-time profiling without falling into silent exit-0 or license traps.

## 1. Partitioned Sanitizer Matrix (Mandatory Build Splits)

Sanitizers cannot all be linked into one binary (`ASan`, `TSan`, and `MSan` conflict). Define dedicated presets in `CMakePresets.json`:

### Build 1 -- `ASan` + `LSan` + `UBSan` (Fast Combined PR Gate)
```bash
CXXFLAGS="-fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -g -O1"
ASAN_OPTIONS="detect_leaks=1:abort_on_error=1:strict_string_checks=1" \
UBSAN_OPTIONS="print_stacktrace=1:halt_on_error=1" \
  ctest --preset asan-ubsan --no-tests=error --output-on-failure
```
- **CRITICAL UBSAN EXIT-0 TRAP:** Always compile with **`-fno-sanitize-recover=all`** (and `halt_on_error=1`). Without it, UBSan logs UB to stderr and **exits `0`**, silently passing CI!
- Catches heap/stack/global buffer overflows, use-after-free, double-free, unreachable leaks (`LSan`), signed overflow, null/misaligned derefs, invalid shifts, and vptr/enum UB with `0%` FP on triggered paths.

### Build 2 -- `TSan` (Separate Concurrent Build)
```bash
CXXFLAGS="-fsanitize=thread -fno-omit-frame-pointer -g -O1"
TSAN_OPTIONS="halt_on_error=1" \
  ctest --preset tsan --no-tests=error --output-on-failure
```
- Detects unsynchronized data races and lock-order inversions (`0%` FP on standard synchronization).
- Pair with randomized execution (`--gtest_shuffle --gtest_repeat=5` / Catch2 `--order rand`).
- **Dynamic coverage limit:** TSan checks only executed interleavings and running on `x86-TSO` never proves `ARM64`/`RVWMO` weak-memory safety (see [unsafe-ffi-formal.md](unsafe-ffi-formal.md)). Custom futex/inline-asm primitives require TSan annotations.

### Build 3 -- `MSan` (Full-Closure Caveat) & `Valgrind Memcheck` Fallback
- **MSan (`-fsanitize=memory -fsanitize-memory-track-origins=2`, Clang Linux x86_64/arm64):** Detects reads of uninitialized memory driving branches/syscalls with `0%` FP **ONLY when the entire dependency closure -- including `libc++` and every linked `.so` -- is MSan-instrumented!** Any uninstrumented library (`libstdc++`, `zlib`, `openssl`) triggers massive false positives.
- **Fallback when full-closure rebuild is impractical:** Run **`Valgrind Memcheck`** (`v3.28.0`, Linux CLI-only, zero recompilation):
  ```bash
  valgrind --error-exitcode=1 --leak-check=full --track-origins=yes ./build/tests
  ```
  Note **`Valgrind` upgraded to `GPL-3.0`** starting `v3.26` (Oct 2025); keep strictly as a standalone Linux CI binary (no native Apple Silicon or Windows support).

### Build 4 -- `HWASan` (ARM64 / Android Low-RAM Targets)
- On AArch64 TBI/MTE hardware, `-fsanitize=hwaddress` detects spatial/temporal memory bugs at `~10--35%` RAM overhead (vs `200--300%` for ASan), preventing OOM on memory-constrained targets.

## 2. Modern Fuzzing (`FuzzTest` + `Centipede` & `LibAFL`)

- **`google/fuzztest` + `Centipede` (`Apache-2.0`):** Preferred for new C++ repositories (`FUZZ_TEST` typed property domains integrated with GoogleTest + out-of-process `Centipede` scaling). Supersedes maintenance-mode `libFuzzer` (`-fsanitize=fuzzer`), which stalls on magic headers without dictionaries.
- **`LibAFL` (`Apache-2.0 OR MIT`):** Preferred permissive fuzzer engine when avoiding **`AFL++ v5`'s `AGPL-3.0-or-later`** core (`v5.00c+`; note `afl-compiler-rt` linked into targets remains `Apache-2.0`, so instrumented binaries are not copyleft-tainted, while `afl-fuzz` itself is AGPL).
- **CI hygiene:** Run bounded fuzz time in scheduled CI (never unbounded interactive fuzz loops) and commit minimized crash inputs as permanent deterministic `V0` regression tests. Always run fuzz targets with `ASan` + `UBSan` (`-fno-sanitize-recover=all`).

## 3. Diff-Targeted LLVM IR Mutation Testing (`Mull` `v0.39.1`, `Apache-2.0`)

```bash
# Compile target + tests with -g and matching LLVM pass plugin, then run:
mull-runner-23 ./build/unit_tests
```
- Evaluates all LLVM IR mutants inside a single compiled binary (`10--100x` faster than source-level recompile-per-mutant tools).
- **Strict version coupling:** Match the exact **LLVM/Clang major version** and compile with `-g` debug info. Scope mutations to diff-changed lines/functions via `mull.yml` `gitDiffRef` and coordinate survivor triage with `proof-pruning`'s `references/diff-mutation-audit.md` when installed.

## 4. Runner Hygiene, Profiling & Constant-Time Checks

- **Test runners & real boundaries:** Run GoogleTest with `--gtest_shuffle` or Catch2 with `--order rand` to expose order-dependent global state; prefer real `tmpfs`/tempdir files and loopback sockets over brittle syscall mocks.
- **Hardware counters & false sharing (Linux):** Use `perf stat` (instruction/branch counts), `perf record -g` (with `-fno-omit-frame-pointer`), and `perf c2c` (`HITM` cache-line false sharing paired with `pahole` struct layout checks). Note `perf` is `GPL-2.0-only` Linux CLI and watch kernel `v6.15` off-CPU BPF double-counting caveats.
- **Cross-platform profiling (macOS / Linux / Windows):** Use **`samply`** (`v0.13.1`, `Apache-2.0 OR MIT`) where `perf` and `Valgrind` are unavailable (Apple Silicon). Prefer `flamegraph-rs`/`inferno` (`Apache-2.0 OR MIT`) over `CDDL-1.0` Perl FlameGraph scripts.
- **Constant-time crypto:** Gate secret-dependent branches/table lookups deterministically in CI with `ctgrind` (`Valgrind` taint) and run **`dudect`** (`MIT`, Welch's t-test `|t| > 4.5`) only on **bare-metal pinned CPU cores** (never noisy shared CI VMs; see [unsafe-ffi-formal.md](unsafe-ffi-formal.md)).

## 5. Cross-Skill Handoffs

- **Harness isolation & counted-work registers:** Load `harness-gating`'s `references/counted-work-and-load.md` and `harness-gating`'s `references/tiered-ci-and-economics.md` if installed.
- **Spec-blind oracle authoring:** Load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed.
