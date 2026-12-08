# C & C++ Deterministic V0 Toolchain (C11/C23 & C++20/23/26)

Verify the execution trust boundary, active GCC/Clang major versions, build system (`CMake`, `Meson`, `Bazel`, `Make`), and artifact type before running or recommending flags. Distinguish deterministic `V0` checks from environment-/runtime-sensitive `V1` timing/profiling runs.

## 0. Mandatory Untrusted-PR Execution Boundary (Read Before Building)

- **CRITICAL BUILD-TIME & `ldd` RCE RULE:** `CMakeLists.txt`, `Makefile`, `meson.build`, `BUILD.bazel`, compiler wrappers/plugins, test binaries, `infer run`, and Linux `ldd` can execute arbitrary contributor-controlled code. **NEVER** configure, compile, test, or run `ldd` on untrusted PR artifacts with local reviewer privileges, ambient credentials, or write access to the primary repository.
- **Required handling for untrusted candidates:**
  1. Read policy and presets (`AGENTS.md`, `CMakeLists.txt`, `CMakePresets.json`, `Makefile`, `meson.build`, `BUILD.bazel`, `.clang-tidy`, `.clang-format`, `abi.abignore`, `mull.yml`, CI workflows) strictly from the **authoritative target repository's base branch tip** (e.g., `upstream/<base>` or verified target-repo `origin/<base>` + base OID — on fork clones, `origin` may point to the contributor's fork; never `merge-base` for policy; record policy SHA and candidate SHA).
  2. Consume verified receipts from an **isolated, unprivileged, credential-free CI runner** bound to the candidate SHA, OR run inside a freshly created ephemeral no-secret sandbox with no write access to the primary repo.
  3. **Static-only fallback:** When no isolated runner is available, inspect source statically and use static metadata inspection only (`readelf -d`, `objdump -p`, `otool -L`), explicitly reporting build, analyzer, sanitizer, and ABI checks as **`UNVERIFIED_RUNTIME`**.

## 1. Tier A Compiler Hardening Flags & Build Presets

### Target-Scoped Diagnostics & Hardening Baseline (GCC 14--16 / LLVM 23.1.7)
```cmake
# Shared GCC + Clang compile diagnostics (attach PRIVATE to project targets, never transitive PUBLIC)
-Wall -Wextra -Wconversion -Wshadow -Wformat=2 -Wswitch-enum
-Wimplicit-fallthrough -Wundef -Wnull-dereference

# Probe optional flags with CMAKE_REQUIRED_FLAGS containing:
#   - GCC:              -Werror  (NEVER pass Clang-only -Werror=unused-command-line-argument to GCC — breaks EVERY flag probe!)
#   - Clang/AppleClang: -Werror -Werror=unused-command-line-argument (guard behind `if(CMAKE_<LANG>_COMPILER_ID MATCHES "Clang")`!)
# (Without -Werror, AppleClang passes check_cxx_compiler_flag("-fstack-clash-protection") then breaks -DENABLE_WERROR=ON!)

# 1. GCC >= 14 on GNU/Linux — MUST split by language AND apply to BOTH compile AND link options on optimizing non-sanitizer builds!
#    (Gate off -O0 Debug [-Whardened], ASan/MSan [_FORTIFY_SOURCE conflict], and Valgrind Memcheck [auto-var-init=zero blinding]!)
# Compile options (`target_compile_options`):
$<$<AND:$<COMPILE_LANG_AND_ID:C,GNU>,$<VERSION_GREATER_EQUAL:$<C_COMPILER_VERSION>,14>,$<PLATFORM_ID:Linux>>:-fhardened>
$<$<AND:$<COMPILE_LANG_AND_ID:CXX,GNU>,$<VERSION_GREATER_EQUAL:$<CXX_COMPILER_VERSION>,14>,$<PLATFORM_ID:Linux>>:-fhardened>
# Link options (`target_link_options` — compile-only -fhardened drops link-time -pie & Full RELRO!):
$<$<AND:$<LINK_LANG_AND_ID:C,GNU>,$<VERSION_GREATER_EQUAL:$<C_COMPILER_VERSION>,14>,$<PLATFORM_ID:Linux>>:-fhardened>
$<$<AND:$<LINK_LANG_AND_ID:CXX,GNU>,$<VERSION_GREATER_EQUAL:$<CXX_COMPILER_VERSION>,14>,$<PLATFORM_ID:Linux>>:-fhardened>
# Also probe `-fstrict-flex-arrays=3` (excluded from GCC -fhardened) and verify final ELF flags (`readelf -d` BIND_NOW).

# 2. Clang (or non-Linux GCC): split compile vs. link, ELF vs. Mach-O/PE, and sanitizer vs. production presets!
# Compile options:
#   -Wthread-safety (Clang-only, valid in both C and C++)
#   -U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=3 (optimizing glibc -O1+ production builds ONLY —
#       OMIT/OVERRIDE with `-U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=0` in ASan & MSan presets to prevent silent ASan FNs / MSan FPs!)
#   -fstack-protector-strong  (plus probed -fstrict-flex-arrays=3, -fstack-clash-protection,
#       -fcf-protection=full [x86/x86_64] / -mbranch-protection=standard [AArch64])
#   C++ STL bounds checks: -D_GLIBCXX_ASSERTIONS (libstdc++) OR -D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_FAST (or _EXTENSIVE, non-ABI-breaking, libc++)
#       (Rely on vendor STL hardening rather than assuming portable C++26 P2900/P3471 Contracts after the Oct 2026 DIS ballot.)
#   Auto-var-init: -ftrivial-auto-var-init=zero (production OSSF default) or =pattern (debug/test),
#                  NEVER in MSan or Valgrind Memcheck presets (pass -ftrivial-auto-var-init=uninitialized; on GCC add -Wno-hardened if needed).
# Position independence: CMake POSITION_INDEPENDENT_CODE=ON (-fPIC for shared libs, -fPIE for executables; enable CMP0083 + CheckPIESupported for link-time PIE).
# ELF/Linux link options (NEVER pass -Wl,-z,... on Mach-O/PE!):
#   ALL ELF targets (executables AND .so shared libraries!): -Wl,-z,relro,-z,now -Wl,-z,noexecstack
#   ELF executables ONLY (NEVER pass -pie to .so shared libs!): -pie
```
- **CRITICAL `-Werror` CONSUMER TRAP:** NEVER hardcode unconditional `-Werror` in release `CMakeLists.txt` or public consumer builds — gate `-Werror` strictly behind opt-in `-DENABLE_WERROR=ON` (default `OFF`) inside `CMakePresets.json`.
- **Compilation database (`compile_commands.json`):** `CMAKE_EXPORT_COMPILE_COMMANDS=ON` works on **Makefile and Ninja** generators (ignored by Visual Studio/Xcode). Confirm `compile_commands.json` exists and covers target TUs before running analyzers.
- **CTest execution discipline:** Invoke `ctest --preset <name> --no-tests=error --output-on-failure -j <N> --timeout <sec>` so unmatched filters fail instead of exiting `0` (`--stop-on-failure`, `--rerun-failed`, `--schedule-random`; see [testing-and-perf.md](testing-and-perf.md)). Use native drivers for Meson/Bazel/Make.

## 2. Diff-Scoped Static Analysis & Formatting

### `clang-tidy` (LLVM `23.1.7`, `Apache-2.0 WITH LLVM-exception`)
```bash
set -euo pipefail
# Require explicit verified PR target ref from trusted event metadata (confirm main before defaulting!):
: "${BASE_BRANCH:?Set BASE_BRANCH to the verified PR target branch}"
diff_file=$(mktemp)
trap 'rm -f -- "$diff_file"' EXIT
base_sha=$(git merge-base "origin/${BASE_BRANCH}" HEAD)
# Force canonical a/ b/ prefixes and disable ext-diff/color so diff.noprefix=true cannot make -p1 skip files:
git diff --no-ext-diff --no-color --src-prefix=a/ --dst-prefix=b/ -U0 "${base_sha}..HEAD" > "$diff_file"
clang-tidy-diff.py -p1 -path build/ -warnings-as-errors='*' -config-file="${TRUSTED_CLANG_TIDY:?}" < "$diff_file"
```
- **Changed-line, deletion-only & 0-TU blind spots (CRITICAL):**
  1. A **deletion-only** `.cpp` hunk has `0` added lines — `clang-tidy-diff.py` prints `"No relevant changes found."` and exits `0`, even when deleting a guard/initialization introduces a diagnostic on a surviving line!
  2. Header, macro, signature, or control-/data-flow body edits can shift diagnostics onto unchanged lines.
  - **Rule:** Supply trusted base configuration (`-config-file` or verified nested base `.clang-tidy`), reconcile expected affected C/C++ TUs against actually analyzed TUs (treat a 0-TU receipt as skipped/incomplete when C/C++ files changed), and route deletion-only hunks, header/macro/signature edits, or cross-line body edits to whole-TU base-vs-candidate `clang-tidy`.
- **Fail-closed exit status & curated checks:** Pass `-warnings-as-errors='*'` (verify wrapper exit propagation directly) and curate high-signal families (`bugprone-*`, `concurrency-*`, `clang-analyzer-*`, `misc-include-cleaner`, targeted `cppcoreguidelines-*`/`cert-*` — never `*` wholesale).

### `clang-format` (LLVM `23.1.7`, `Apache-2.0 WITH LLVM-exception`)
```bash
clang-format --dry-run --Werror "${changed_files[@]}"
```
Pin the exact LLVM major version across dev and CI to avoid formatting churn.

### `Meta Infer` (`v1.3.0`, `MIT`) -- Isolated Checkers, Compdb Compatibility & TU Verification
```bash
# 1. List expected changed TUs BEFORE running Infer.
# 2. Capture from a clean Clang/LLVM-21-compatible compile_commands.json (filter GCC-14+ -fhardened / Clang-23 C++26 flags!):
infer capture --compilation-database build-infer/compile_commands.json
# 3. Verify every expected changed TU appears in infer-out capture, then isolate each checker explicitly
#    (archive infer-out/report.json or pass distinct --results-dir so the second pass does NOT overwrite the first!):
infer analyze --pulse-only --fail-on-issue && cp infer-out/report.json infer-out/report-pulse.json
# Run RacerD independently when concurrency analysis is selected:
infer analyze --racerd-only --fail-on-issue && cp infer-out/report.json infer-out/report-racerd.json
```
- **CRITICAL CHECKER & ZERO-TU TRAPS:** In Infer `v1.3.0`, `--default-checkers` runs **both** `--pulse` and `--racerd` — use **`--pulse-only`** / **`--racerd-only`** to isolate checkers (preserving each `report.json` between runs)! Never intercept an already-built incremental tree (captures 0 TUs and exits `0`); confirm every expected TU was captured, and always pass `--fail-on-issue`.

### `cppcheck` (`2.22.0`, `GPL-3.0-or-later` Standalone CLI)
```bash
mkdir -p build/cppcheck
# CMake/Ninja/Meson write ABSOLUTE paths in compile_commands.json — `'src/*'` matches 0 files!
# Always use `'*/src/*'` (or `'**/src/**'` / per-TU `"*/${rel_path}"`) and assert >= 1 expected TU analyzed:
cppcheck --project=build/compile_commands.json \
  -i third_party --suppress='*:*third_party/*' \
  --cppcheck-build-dir=build/cppcheck --file-filter='*/src/*' \
  --enable=warning,performance,portability --error-exitcode=1
```
Create `--cppcheck-build-dir` first (Cppcheck 2.22 aborts if missing), pass `--project=build/compile_commands.json`, exclude vendored/generated TUs (`-i` / `--suppress`), scope PRs with `'*/src/*'` (never unanchored `'src/*'`, which silently skips absolute CMake paths!), **assert `>= 1` expected TU analyzed** (never accept a 0-TU exit-0 pass!), and avoid `--enable=all` (add `--addon=misra` for safety-critical C).

### `Include-What-You-Use` (`IWYU` `0.27`, `NCSA`) & `Clang Static Analyzer`
- **`IWYU`:** Built-in standard mappings work without custom `.imp` files unless project overrides are needed, **but IWYU's Clang build/library major must match** (distinct from the project's production compiler); prefer `clang-tidy`'s `misc-include-cleaner` when version-matching is impractical.
- **`Clang Static Analyzer` (`scan-build` / `CodeChecker`, `Apache-2.0 WITH LLVM-exception`):** Path-sensitive symbolic execution for multi-branch leaks, double-free, and null derefs; use `CodeChecker` for baseline/diff filtering.

## 3. Binary ABI Verification (Slot 5 Canonical Ownership & Receipt Reuse)

- **Single authoritative gate in Slot 5 (NO duplication):** For `released` or ABI-promised shared libraries, open a dedicated Slot 5 slice ([unsafe-ffi-formal.md](unsafe-ffi-formal.md) §3) to execute the fail-closed `abidw` / `abidiff --no-default-suppression` gate (ELF) or platform-native Mach-O/PE checks + precompiled predecessor consumer test bound to the promoted artifact digest and trusted base `abi.abignore` digest. Consume and reuse that Slot 5 receipt inside `V0` rather than duplicating the script here.
- **Untrusted-binary `ldd` ban:** NEVER run `ldd` on untrusted binaries. Inspect static declarations (`readelf -d`, `objdump -p`, `otool -L`) on untrusted artifacts; verify actual mapped shared objects inside the isolated predecessor test process (`/proc/<pid>/maps` or `LD_DEBUG=libs`).
- **Release-status switch:** Honor explicit compatibility promises under either `release_status`; skip shared-library ABI freezes only when `pre-release` carries no ABI promise.

## 4. Quick-Reference Tool & License Matrix

| Tool | Defect Class | SPDX License | Critical Gotcha |
| :--- | :--- | :--- | :--- |
| GCC / Clang flags | Narrowing, shadow, hardening, STL bounds | `GPL-3.0-or-later` / `Apache-2.0 WITH LLVM-exception` | Apply `-fhardened` at compile AND link time; Full RELRO on `.so` too; guard `-Werror=unused-command-line-argument` to Clang only (GCC uses `-Werror`); `-D_FORTIFY_SOURCE=0` in ASan/MSan; disable auto-var-init in MSan/Memcheck |
| `clang-tidy-diff.py` | Use-after-move, bugprone, concurrency | `Apache-2.0 WITH LLVM-exception` | Explicit verified `BASE_BRANCH` + trusted config; `--no-ext-diff --src-prefix=a/ --dst-prefix=b/`; whole-TU on deletion-only/header/macro/control-flow edits; verify TUs ran |
| `clang-format` | Deterministic formatting (`--dry-run --Werror`) | `Apache-2.0 WITH LLVM-exception` | Pin exact LLVM major across dev and CI |
| `Meta Infer` | Interprocedural UAF, null deref, leaks, races | `MIT` | Use `--pulse-only` / `--racerd-only` + `--fail-on-issue` (preserve reports separately); LLVM-21 compdb; verify expected TUs captured |
| `cppcheck` | OOB, null, uninit, leaks, MISRA C | `GPL-3.0-or-later` (CLI) | `mkdir -p` build-dir; use `'*/src/*'` (not `'src/*'`) for absolute CMake paths; assert `>= 1` expected TU analyzed |
| `IWYU` / `CodeChecker` | `#include` hygiene / path-sensitive static analysis | `NCSA` / `Apache-2.0 WITH LLVM-exception` | Match IWYU Clang major; use `CodeChecker` baseline diffs |
| `abidiff` / Mach-O / PE | Binary ABI & predecessor consumer | `Apache-2.0 WITH LLVM-exception` (`libabigail`) | Canonical fail-closed gate lives in Slot 5 ([unsafe-ffi-formal.md](unsafe-ffi-formal.md) §3); reuse its receipt in `V0` |
