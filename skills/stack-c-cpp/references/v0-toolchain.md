# C & C++ Deterministic V0 Toolchain (C11/C23 & C++20/23/26)

Run deterministic compiler, static-analysis, formatting, and ABI gates before manual review. Confirm active GCC/Clang major versions and `CMakePresets.json` before suggesting flags.

## 1. Tier A Compiler Hardening Flags & CMake Presets

### Core Diagnostic & Hardening Baseline (GCC 14--16 / LLVM 23.1.7)
```cmake
# Hardening & diagnostics (attach to project targets, never transitive PUBLIC)
-Wall -Wextra -Wconversion -Wshadow -Wformat=2 -Wswitch-enum
-Wimplicit-fallthrough -Wundef -Wnull-dereference
# Clang static mutex/lock analysis (pair with GUARDED_BY / REQUIRES annotations)
-Wthread-safety
# Release/build hardening -- split by compiler (_FORTIFY_SOURCE=3 requires -O2+):
# GCC >= 14 only (breaks Clang!):
-fhardened
# Clang (or gate portable flags via CMake check_cxx_compiler_flag):
-D_FORTIFY_SOURCE=3 -fstack-protector-strong -fstack-clash-protection -ftrivial-auto-var-init=pattern -fPIE -pie -Wl,-z,relro,-z,now
```
- **Compiler-scoped hardening (`-fhardened` is GCC `>= 14` only):** Never pass `-fhardened` unconditionally to Clang (build error). Gate `-fhardened` behind GCC `>= 14` (e.g., `$<AND:$<CXX_COMPILER_ID:GNU>,$<VERSION_GREATER_EQUAL:$<CXX_COMPILER_VERSION>,14>>`), and pass explicit Clang hardening flags (`-D_FORTIFY_SOURCE=3 -fstack-protector-strong -fstack-clash-protection -ftrivial-auto-var-init=pattern -fPIE -pie`, plus ELF linker `-Wl,-z,relro,-z,now` on Linux) or probe flags with `check_cxx_compiler_flag`.
- **CRITICAL `-Werror` CONSUMER TRAP:** NEVER hardcode unconditional `-Werror` in release `CMakeLists.txt` or public consumer builds -- it breaks downstream builds on every compiler upgrade! Gate `-Werror` strictly behind an opt-in dev/CI CMake option (`-DENABLE_WERROR=ON`, default `OFF`) configured inside `CMakePresets.json`.
- **CMake Presets & Compilation Database:** Define standard `configurePresets`, `buildPresets`, and `testPresets` in `CMakePresets.json` with `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON` so every analyzer reads exact include paths and preprocessor macros.
- **CTest execution discipline:** Invoke `ctest --preset <name> --no-tests=error --output-on-failure -j <N> --timeout <sec>` so unmatched filters fail instead of returning `0` and hung tests terminate portably (prefer `--timeout` over platform-specific GNU `timeout`). Use `--stop-on-failure` for fast feedback, `--rerun-failed --output-on-failure` for Stage 1 post-fix resume, and `--schedule-random` to expose order-dependent suites (see [testing-and-perf.md](testing-and-perf.md)).

## 2. Diff-Scoped Static Analysis & Formatting

### `clang-tidy` (LLVM `23.1.7`, `Apache-2.0 WITH LLVM-exception`)
```bash
git diff -U0 origin/main | clang-tidy-diff.py -p1 -path build/
```
- Always run against a fresh `build/compile_commands.json` and scope PR checks via `clang-tidy-diff.py` (or changed translation units) to stay fast and keep effective FP `< 10%`.
- **Curated checks only (NEVER enable `*` wholesale):** Enable high-signal families (`bugprone-*`, `concurrency-*`, `clang-analyzer-*`, `misc-include-cleaner`, and targeted `cppcoreguidelines-*`/`cert-*` rules) in `.clang-tidy`.

### `clang-format` (LLVM `23.1.7`, `Apache-2.0 WITH LLVM-exception`)
```bash
clang-format --dry-run --Werror <changed-files...>
```
- **Pin exact LLVM major version across dev and CI:** Formatting heuristics shift subtly between LLVM majors (e.g., 19 vs 21 vs 23), causing endless diff churn if unpinned.

### `Meta Infer` (`v1.3.0`, `MIT`) -- Diff-Time `Pulse` & `RacerD`
```bash
infer run -- cmake --build build
```
- `Pulse` (Incorrectness Logic) proves null dereferences, use-after-free, memory/FD leaks, and `RacerD` data races interprocedurally with `> 70%` diff-time fix rate and low FP.
- Intercepts real builds (`cmake`, `make`, `ninja`); run diff-scoped in CI when configured.

### `cppcheck` (`2.22.0`, `GPL-3.0` Standalone CLI)
```bash
cppcheck --project=build/compile_commands.json --enable=warning,performance,portability --error-exitcode=1
```
- Always pass `--project=build/compile_commands.json` so preprocessor macros do not blind path analysis.
- Keep default `error` or curated `warning,performance,portability` (avoid `--enable=all`, which generates high noise). Note `GPL-3.0` CLI-only license; use `--addon=misra` where safety-critical C requires MISRA rules.

### `Include-What-You-Use` (`IWYU` `0.27`, `NCSA`) & `Clang Static Analyzer`
- **`IWYU`:** Eliminates transitive `#include` coupling and shrinks rebuild blast radius, **but must match the exact Clang major version** and supply `.imp` mappings for stdlib/third-party umbrella headers. Prefer `clang-tidy`'s `misc-include-cleaner` when version-matching `IWYU` is impractical.
- **`Clang Static Analyzer` (`scan-build` / `CodeChecker` `Apache-2.0`):** Path-sensitive symbolic execution catching multi-branch leaks, double-free, and null derefs; run incrementally on modified TUs and use `CodeChecker` for baseline/diff filtering.

## 3. Binary ELF/DWARF ABI Checking (`released` Shared Libraries)

### `abidiff` / `abidw` (`libabigail` `2.9`/`3.0`, `Apache-2.0 WITH LLVM-exception`)
```bash
abidw --headers-dir include --out-file abi-baseline.xml build-base/libfoo.so
abidiff --headers-dir1 base-include --headers-dir2 include --suppressions abi.abignore \
  abi-baseline.xml build-head/libfoo.so
# Gate on 8-bit exit bitmask: fail CI if ((rc & 8) != 0 || (rc & 3) != 0)
```
- **Replaces stale `abi-compliance-checker` and `abi-dumper`:** Retire both `lvc/abi-compliance-checker` and `abi-dumper` (unmaintained on modern C++20/23/26 and DWARF 5). Standardize on `libabigail` (`abidw` + `abidiff`) with `-g` DWARF 5 or BTF debug symbols, narrowing public-API scope with `--headers-dir1`/`--headers-dir2` and `--suppressions <.abignore>`.
- **Verify the actually loaded `.so` FIRST:** Before diagnosing an ABI layout break, confirm which shared object path the loader resolves (`ldd`, `readelf -d`, `otool -L`, `RPATH`/`RUNPATH`) -- mismatched search paths frequently masquerade as ABI incompatibilities.
- **Release-status switch:** Skip ABI freeze checks in `pre-release` repositories; enforce `abidiff` bitmask gating (`(rc & 8) != 0 || (rc & 3) != 0`) plus a precompiled N-1 consumer binary in `released` shared libraries (see [unsafe-ffi-formal.md](unsafe-ffi-formal.md)).

## 4. Quick-Reference Tool & License Matrix

| Tool | Defect Class | License | Critical Gotcha |
| :--- | :--- | :--- | :--- |
| GCC / Clang flags | Narrowing, shadow, format, lock annotations, hardening | `GPL-3.0` / `Apache-2.0-LLVM` | `-fhardened` is GCC `>= 14` only; gate `-Werror` behind `-DENABLE_WERROR=ON` |
| `clang-tidy-diff.py` | Use-after-move, bugprone, concurrency, include hygiene | `Apache-2.0-LLVM` | Needs `compile_commands.json`; curate checks, never `*` |
| `clang-format` | Deterministic formatting (`--dry-run --Werror`) | `Apache-2.0-LLVM` | Pin exact LLVM major across dev and CI |
| `Meta Infer` (`Pulse`) | Interprocedural UAF, null deref, leaks, data races | `MIT` | Requires build interception (`infer run -- ...`) |
| `cppcheck` | OOB, null, uninit, leaks, MISRA C | `GPL-3.0` (CLI) | Pass `--project=compile_commands.json`; avoid `--enable=all` |
| `IWYU` | Transitive/unused `#include` coupling | `NCSA` | Must match exact Clang major + `.imp` maps |
| `abidiff` / `abidw` | ELF/DWARF struct, vtable, enum, symbol ABI breaks | `Apache-2.0-LLVM` | Needs `-g` DWARF/BTF; gate on bitmask (`rc & 8` / `rc & 3`); retires `abi-compliance-checker`/`abi-dumper` |
