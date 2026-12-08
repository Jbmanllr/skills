# C & C++ Deterministic V0 Toolchain (C11/C23 & C++20/23/26)

Verify the execution trust boundary, active GCC/Clang major versions, build system (`CMake`, `Meson`, `Bazel`, `Make`), and artifact type before running or recommending flags. Distinguish deterministic `V0` checks from environment-/runtime-sensitive `V1` timing/profiling runs.

## 0. Mandatory Untrusted-PR Execution Boundary (Read Before Building)

- **CRITICAL BUILD-TIME & `ldd` RCE RULE:** `CMakeLists.txt`, `Makefile`, `meson.build`, `BUILD.bazel`, compiler wrappers/plugins, test binaries, `infer run`, and Linux `ldd` can execute arbitrary contributor-controlled code. **NEVER** configure, compile, test, or run `ldd` on untrusted PR artifacts with local reviewer privileges, ambient credentials, or write access to the primary repository.
- **Required handling for untrusted candidates:**
  1. Read policy and presets (`AGENTS.md`, `CMakeLists.txt`, `CMakePresets.json`, `Makefile`, `meson.build`, `BUILD.bazel`, `.clang-tidy`, `.clang-format`, `abi.abignore`, `mull.yml`, CI workflows) strictly from trusted `origin/<base>` tip (never `merge-base` for policy; record policy SHA and candidate SHA).
  2. Consume verified receipts from an **isolated, unprivileged, credential-free CI runner** bound to the candidate SHA, OR run inside a freshly created ephemeral no-secret sandbox with no write access to the primary repo.
  3. **Static-only fallback:** When no isolated runner is available, inspect source statically and use static metadata inspection only (`readelf -d`, `objdump -p`, `otool -L`), explicitly reporting build, analyzer, sanitizer, and ABI checks as **`UNVERIFIED_RUNTIME`**.

## 1. Tier A Compiler Hardening Flags & Build Presets

### Target-Scoped Diagnostics & Hardening Baseline (GCC 14--16 / LLVM 23.1.7)
```cmake
# Shared GCC + Clang compile diagnostics (attach PRIVATE to project targets, never transitive PUBLIC)
-Wall -Wextra -Wconversion -Wshadow -Wformat=2 -Wswitch-enum
-Wimplicit-fallthrough -Wundef -Wnull-dereference

# Probe ALL optional flags with CMAKE_REQUIRED_FLAGS containing -Werror / -Werror=unused-command-line-argument
# (without -Werror, AppleClang passes check_cxx_compiler_flag("-fstack-clash-protection") then breaks -DENABLE_WERROR=ON!).

# 1. GCC >= 14 on GNU/Linux — MUST split by compile language (CXX_COMPILER_ID silently evaluates FALSE on pure-C projects!):
$<$<AND:$<COMPILE_LANG_AND_ID:C,GNU>,$<VERSION_GREATER_EQUAL:$<C_COMPILER_VERSION>,14>,$<PLATFORM_ID:Linux>>:-fhardened>
$<$<AND:$<COMPILE_LANG_AND_ID:CXX,GNU>,$<VERSION_GREATER_EQUAL:$<CXX_COMPILER_VERSION>,14>,$<PLATFORM_ID:Linux>>:-fhardened>
# Note: GCC -fhardened at -O0 emits -Whardened warnings (breaking -Werror Debug builds); inspect effective flags.

# 2. Clang (or non-Linux GCC): split compile vs. link, ELF vs. Mach-O/PE, and MSan vs. production!
# Compile options:
#   -Wthread-safety (Clang-only, valid in both C and C++)
#   -U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=3 (optimizing glibc -O1+ builds ONLY!)
#   -fstack-protector-strong  (plus probed -fstack-clash-protection, -fcf-protection=full / -mbranch-protection=standard)
#   C++ STL bounds checks: -D_GLIBCXX_ASSERTIONS (libstdc++) OR -D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_FAST (libc++)
#   Auto-var-init: -ftrivial-auto-var-init=zero (production OSSF default) or =pattern (debug/test),
#                  NEVER in MSan/Memcheck presets (explicitly pass -ftrivial-auto-var-init=uninitialized for MSan!).
# Position independence: CMake POSITION_INDEPENDENT_CODE=ON (-fPIC for shared libs, -fPIE for executables).
# Executable ELF/Linux link options ONLY (NEVER pass -pie to shared libs or -Wl,-z,... on Mach-O/PE!):
-pie -Wl,-z,relro,-z,now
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
clang-tidy-diff.py -p1 -path build/ -warnings-as-errors='*' < "$diff_file"
```
- **Changed-line, deletion-only & 0-TU blind spots (CRITICAL):**
  1. A **deletion-only** `.cpp` hunk has `0` added lines — `clang-tidy-diff.py` prints `"No relevant changes found."` and exits `0`, even when deleting a guard/initialization introduces a diagnostic on a surviving line!
  2. Header, macro, signature, or body edits can shift diagnostics onto unchanged lines.
  - **Rule:** Reconcile expected affected C/C++ TUs against actually analyzed TUs (treat a 0-TU receipt as skipped/incomplete when C/C++ files changed), and route deletion-only hunks or header/macro/signature edits to whole-TU base-vs-candidate `clang-tidy`.
- **Fail-closed exit status & curated checks:** Pass `-warnings-as-errors='*'` (verify wrapper exit propagation directly) and curate high-signal families (`bugprone-*`, `concurrency-*`, `clang-analyzer-*`, `misc-include-cleaner`, targeted `cppcoreguidelines-*`/`cert-*` — never `*` wholesale).

### `clang-format` (LLVM `23.1.7`, `Apache-2.0 WITH LLVM-exception`)
```bash
clang-format --dry-run --Werror <changed-files...>
```
Pin the exact LLVM major version across dev and CI to avoid formatting churn.

### `Meta Infer` (`v1.3.0`, `MIT`) -- Isolated Checkers, Compdb Compatibility & TU Verification
```bash
# 1. List expected changed TUs BEFORE running Infer.
# 2. Capture from a clean Clang/LLVM-21-compatible compile_commands.json (filter GCC-14+ -fhardened / Clang-23 C++26 flags!):
infer capture --compilation-database build-infer/compile_commands.json
# 3. Verify every expected changed TU appears in infer-out capture, then isolate each checker explicitly:
infer analyze --pulse-only --fail-on-issue
# Run RacerD independently when concurrency analysis is selected:
infer analyze --racerd-only --fail-on-issue
```
- **CRITICAL CHECKER & ZERO-TU TRAPS:** In Infer `v1.3.0`, `--default-checkers` runs **both** `--pulse` and `--racerd` — use **`--pulse-only`** / **`--racerd-only`** to isolate checkers! Never intercept an already-built incremental tree (captures 0 TUs and exits `0`); confirm every expected TU was captured, and always pass `--fail-on-issue`.

### `cppcheck` (`2.22.0`, `GPL-3.0-or-later` Standalone CLI)
```bash
cppcheck --project=build/compile_commands.json \
  -i third_party --suppress='*:*third_party/*' \
  --cppcheck-build-dir=build/cppcheck --file-filter='src/*' \
  --enable=warning,performance,portability --error-exitcode=1
```
Pass `--project=build/compile_commands.json`, exclude vendored/generated TUs (`-i` / `--suppress`), scope PRs with `--file-filter=` + `--cppcheck-build-dir=`, verify expected TUs ran, and avoid `--enable=all` (add `--addon=misra` for safety-critical C).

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
| GCC / Clang flags | Narrowing, shadow, hardening, STL bounds | `GPL-3.0-or-later` / `Apache-2.0 WITH LLVM-exception` | Split `-fhardened` by C/C++ lang; probe flags with `-Werror`; disable auto-var-init in MSan (`=uninitialized`); `-Werror` behind `-DENABLE_WERROR=ON` |
| `clang-tidy-diff.py` | Use-after-move, bugprone, concurrency | `Apache-2.0 WITH LLVM-exception` | Explicit verified `BASE_BRANCH`; `--no-ext-diff --src-prefix=a/ --dst-prefix=b/`; whole-TU on deletion-only/header/macro edits; verify TUs ran |
| `clang-format` | Deterministic formatting (`--dry-run --Werror`) | `Apache-2.0 WITH LLVM-exception` | Pin exact LLVM major across dev and CI |
| `Meta Infer` | Interprocedural UAF, null deref, leaks, races | `MIT` | Use `--pulse-only` / `--racerd-only` + `--fail-on-issue`; LLVM-21 compdb; verify expected TUs captured |
| `cppcheck` | OOB, null, uninit, leaks, MISRA C | `GPL-3.0-or-later` (CLI) | Filter vendored TUs (`-i`/`--file-filter=`), verify expected TUs ran |
| `IWYU` / `CodeChecker` | `#include` hygiene / path-sensitive static analysis | `NCSA` / `Apache-2.0 WITH LLVM-exception` | Match IWYU Clang major; use `CodeChecker` baseline diffs |
| `abidiff` / Mach-O / PE | Binary ABI & predecessor consumer | `Apache-2.0 WITH LLVM-exception` (`libabigail`) | Canonical fail-closed gate lives in Slot 5 ([unsafe-ffi-formal.md](unsafe-ffi-formal.md) §3); reuse its receipt in `V0` |
