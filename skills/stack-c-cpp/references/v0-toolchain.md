# C & C++ Deterministic V0 Toolchain (C11/C23 & C++20/23/26)

Run deterministic compiler, static-analysis, formatting, and ABI gates before manual review. Confirm active GCC/Clang major versions and `CMakePresets.json` before suggesting flags.

## 1. Tier A Compiler Hardening Flags & CMake Presets

### Core Diagnostic & Hardening Baseline (GCC 14--16 / LLVM 23.1.7)
```cmake
# Shared GCC + Clang diagnostics (attach to project targets, never transitive PUBLIC)
-Wall -Wextra -Wconversion -Wshadow -Wformat=2 -Wswitch-enum
-Wimplicit-fallthrough -Wundef -Wnull-dereference

# Release/build hardening & compiler-specific diagnostics -- split strictly by compiler
# (_FORTIFY_SOURCE=3 requires -O2+):
# GCC >= 14 on GNU/Linux only (breaks Clang; do NOT duplicate/override flags -fhardened sets):
-fhardened

# Clang only (thread-safety analysis + explicit hardening flags, probed via check_cxx_compiler_flag):
# Pair -Wthread-safety with GUARDED_BY / REQUIRES annotations (GCC rejects -Wthread-safety!)
-Wthread-safety
-D_FORTIFY_SOURCE=3 -fstack-protector-strong -fstack-clash-protection -ftrivial-auto-var-init=pattern -fPIE -pie -Wl,-z,relro,-z,now
```
- **Compiler-scoped diagnostics & hardening:** Keep **`-Wthread-safety`** strictly inside the Clang-scoped block (GCC rejects `-Wthread-safety`). Gate **`-fhardened`** strictly to GCC `>= 14` on GNU/Linux (e.g., `$<AND:$<CXX_COMPILER_ID:GNU>,$<VERSION_GREATER_EQUAL:$<CXX_COMPILER_VERSION>,14>,$<PLATFORM_ID:Linux>>`) and do not combine it with explicit duplicate hardening flags in the same block (which trigger duplicate/conflicting hardening warnings such as `-ftrivial-auto-var-init` or `_FORTIFY_SOURCE` redefinition). For Clang (or non-Linux GCC), pass explicit hardening flags (`-D_FORTIFY_SOURCE=3 -fstack-protector-strong -fstack-clash-protection -ftrivial-auto-var-init=pattern -fPIE -pie`, plus ELF linker `-Wl,-z,relro,-z,now` on Linux) or probe them with `check_cxx_compiler_flag`.
- **CRITICAL `-Werror` CONSUMER TRAP:** NEVER hardcode unconditional `-Werror` in release `CMakeLists.txt` or public consumer builds -- it breaks downstream builds on every compiler upgrade! Gate `-Werror` strictly behind an opt-in dev/CI CMake option (`-DENABLE_WERROR=ON`, default `OFF`) configured inside `CMakePresets.json`.
- **CMake Presets & Compilation Database:** Define standard `configurePresets`, `buildPresets`, and `testPresets` in `CMakePresets.json` with `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON` so every analyzer reads exact include paths and preprocessor macros.
- **CTest execution discipline:** Invoke `ctest --preset <name> --no-tests=error --output-on-failure -j <N> --timeout <sec>` so unmatched filters fail instead of returning `0` and hung tests terminate portably (prefer `--timeout` over platform-specific GNU `timeout`). Use `--stop-on-failure` for fast feedback, `--rerun-failed --output-on-failure` for Stage 1 post-fix resume, and `--schedule-random` to expose order-dependent suites (see [testing-and-perf.md](testing-and-perf.md)).

## 2. Diff-Scoped Static Analysis & Formatting

### `clang-tidy` (LLVM `23.1.7`, `Apache-2.0 WITH LLVM-exception`)
```bash
set -euo pipefail
diff_file=$(mktemp)
trap 'rm -f "$diff_file"' EXIT
git diff -U0 origin/main > "$diff_file"
clang-tidy-diff.py -p1 -path build/ -warnings-as-errors='*' < "$diff_file"
```
- Always run against a fresh `build/compile_commands.json` and scope PR checks via `clang-tidy-diff.py` (or changed translation units) to stay fast and keep effective FP `< 10%`.
- **Fail-closed exit status:** Pass `-warnings-as-errors='*'` (or configure `WarningsAsErrors` in `.clang-tidy`) and preserve exit codes by avoiding unguarded pipes (capture `git diff` to a file first or enforce `set -euo pipefail`; on older LLVM `< 21` `clang-tidy-diff.py` builds that do not propagate `-warnings-as-errors` exit status, fail CI on non-empty diagnostic output).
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
set +e
abidiff --headers-dir1 base-include --headers-dir2 include --suppressions abi.abignore \
  abi-baseline.xml build-head/libfoo.so
rc=$?
set -e
# 8-bit exit bitmask: 1=error, 2=usage error, 4=ABIDIFF_ABI_CHANGE (requires review),
# 8=ABIDIFF_ABI_INCOMPATIBLE_CHANGE (commonly 12 = 4 | 8).
# Auto-fail CI on (rc & 8) != 0 || (rc & 3) != 0; require explicit review/approval or verified .abignore on (rc & 4) != 0.
```
- **Replaces stale `abi-compliance-checker` and `abi-dumper`:** Retire both `lvc/abi-compliance-checker` and `abi-dumper` (unmaintained on modern C++20/23/26 and DWARF 5). Standardize on `libabigail` (`abidw` + `abidiff`) with `-g` DWARF 5 or BTF debug symbols, narrowing public-API scope with `--headers-dir1`/`--headers-dir2` and `--suppressions <.abignore>`.
- **Verify the actually loaded `.so` FIRST:** Before diagnosing an ABI layout break, confirm which shared object path the loader resolves (`ldd`, `readelf -d`, `otool -L`, `RPATH`/`RUNPATH`) -- mismatched search paths frequently masquerade as ABI incompatibilities.
- **Release-status switch:** Skip ABI freeze checks in `pre-release` repositories; in `released` shared libraries, auto-fail CI on `abidiff` `(rc & 8) != 0 || (rc & 3) != 0`, require explicit ABI review/approval (or verified `.abignore` suppression) whenever `(rc & 4) != 0` — never silently pass unclassified bit-4 changes — and run a precompiled N-1 consumer binary (see [unsafe-ffi-formal.md](unsafe-ffi-formal.md)).

## 4. Quick-Reference Tool & License Matrix

| Tool | Defect Class | License | Critical Gotcha |
| :--- | :--- | :--- | :--- |
| GCC / Clang flags | Narrowing, shadow, format, lock annotations, hardening | `GPL-3.0` / `Apache-2.0-LLVM` | `-Wthread-safety` is Clang-only; `-fhardened` is GCC `>= 14` GNU/Linux only (do not duplicate flags); gate `-Werror` behind `-DENABLE_WERROR=ON` |
| `clang-tidy-diff.py` | Use-after-move, bugprone, concurrency, include hygiene | `Apache-2.0-LLVM` | Needs `compile_commands.json`; pass `-warnings-as-errors`, avoid unguarded pipes, and curate checks (never `*`) |
| `clang-format` | Deterministic formatting (`--dry-run --Werror`) | `Apache-2.0-LLVM` | Pin exact LLVM major across dev and CI |
| `Meta Infer` (`Pulse`) | Interprocedural UAF, null deref, leaks, data races | `MIT` | Requires build interception (`infer run -- ...`) |
| `cppcheck` | OOB, null, uninit, leaks, MISRA C | `GPL-3.0` (CLI) | Pass `--project=compile_commands.json`; avoid `--enable=all` |
| `IWYU` | Transitive/unused `#include` coupling | `NCSA` | Must match exact Clang major + `.imp` maps |
| `abidiff` / `abidw` | ELF/DWARF struct, vtable, enum, symbol ABI breaks | `Apache-2.0-LLVM` | Needs `-g` DWARF/BTF; auto-fail `(rc & 8)` / `(rc & 3)` and gate `(rc & 4)` on explicit review or `.abignore` (never auto-accept bit 4); retires `abi-compliance-checker`/`abi-dumper` |
