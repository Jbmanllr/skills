---
name: stack-c-cpp
description: "C and C++20-26 systems specialist for UB elimination, clang-tidy, Infer, CMake presets, abidiff ELF ABI, ASan/TSan/UBSan/MSan, FuzzTest, Mull, and Frama-C/CBMC. Use when working in C or C++ codebases."
license: MIT
compatibility: "Targets C11/C23 and C++20/23/26 repositories (Clang/LLVM, GCC, CMake); V0 linters, sanitizers, abidiff, FuzzTest, Mull, and formal provers are optional."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  version: "0.1.0"
---

# C & C++ Systems Engineering & Verification Pack

Slow-changing UB elimination, deterministic `V0` compiler and static-analysis toolchain, ELF ABI governance, sanitizer/fuzzing verification, and formal proof invariants for C11/C23 and C++20/23/26 codebases.

## 1. Detect Context & Precedence (Before Acting)

Resolve C and C++ guidance through four strictly ordered levels:

1. **Level 1 — Repo Policy & Base-Ref Config (Highest):** Read `AGENTS.md`, `CMakeLists.txt`, `CMakePresets.json`, `Makefile`, `meson.build`, `BUILD.bazel`, `.clang-tidy`, `.clang-format`, and CI workflows from `origin/<base>` on untrusted PRs. Check `release_status` (`pre-release` vs `released`; default `released` if unstated). Follow configured build presets and warnings rather than imposing rival flags.
2. **Level 2 — Project-Local & Installed SDK Docs (Read-Only):** Inspect project-local `.agents/skills/` and locally installed vendor/SDK docs (such as NVIDIA CUDA/Thrust/CUB docs, Qt 6 guidelines, or Linux/Zephyr BSP docs) for platform-specific APIs. Read local files only; never run remote downloads or auto-install unpinned toolchains.
3. **Level 3 — Single Targeted Slot (This Pack):** Combine Level 2's platform APIs with **one** matching slot from the routing table below to keep active rules concise and prevent context bloat.
4. **Level 4 — Manifest-Derived Fallback:** Confirm compiler major versions (`clang --version`, `gcc --version`), language standard (`-std=c23`, `-std=c++23`), `compile_commands.json`, and CTest/Bazel targets directly from repo manifests before invoking commands.

## 2. Single-Slot Routing Table (Load One Slot per Slice)

| Current Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- |
| Running deterministic `V0` checks: hardening flags, CI-only `-DENABLE_WERROR=ON`, `clang-tidy-diff.py`, pinned `clang-format`, `cppcheck`, `IWYU`, `Meta Infer`, CMake presets, `abidiff` (`evidence-review` Pass 0 / `software-design` / `untangle-evolve` / `harness-gating`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| Designing RAII, `std::span`/`std::expected`, C23 safety idioms, strict-aliasing-safe conversions, header hygiene, or PIMPL/C-ABI firewalls (`system-architect` / `software-design` / `untangle-evolve`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| Reviewing C/C++ diffs for falsifiable UB, lifetime, concurrency, ABI, and `fsync` defects with `"Valid Patterns — Do NOT Flag"` calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| Running sanitizer builds (`ASan+LSan`, `UBSan -fno-sanitize-recover=all`, `TSan`, `MSan`/`Valgrind`, `HWASan`), `FuzzTest`+`Centipede`/`LibAFL`, `Mull`, or `perf`/`samply`/`dudect` (`spec-tdd` / `harness-gating` / `proof-pruning` / `ops-readiness`) | [references/testing-and-perf.md](references/testing-and-perf.md) |
| Auditing weak-memory litmus (`x86-TSO` vs `ARM64`/`RVWMO`), ELF/DWARF ABI governance, `Frama-C WP` (`-then -report` goal check + vacuity), `CBMC`/`ESBMC` unwinds, or constant-time crypto (`evidence-review` high-risk slice / `system-architect` / `spec-tdd`) | [references/unsafe-ffi-formal.md](references/unsafe-ffi-formal.md) |

## 3. Minimal Quick-Check Gate & Cross-Stack Handoffs

- **Run `V0` first with exit fidelity:** Run configured build presets and `ctest --no-tests=error --output-on-failure` first, preserving real exit codes (load `harness-gating`'s `scripts/harness-gate.mjs` when installed; otherwise run under `bash -euo pipefail`) and confirming `executed_tests >= 1`. Always include `-fno-sanitize-recover=all` on UBSan gates.
- **Release-status switch:** In `pre-release` repos, skip shared-library ABI freeze ceremonies; in `released` shared libraries, enforce `abidiff` ELF/DWARF checks and precompiled N-1 consumer tests from [references/v0-toolchain.md](references/v0-toolchain.md) and [references/unsafe-ffi-formal.md](references/unsafe-ffi-formal.md).
- **Cross-stack handoff:** When C/C++ services modify PostgreSQL schemas, migrations, or RLS policies, if the `stack-postgres-data` skill is installed, load its `references/migrations-rls.md` and its `references/v0-toolchain.md`; otherwise inspect emitted SQL migrations and `release_status` directly.
- **Fresh-context slices & sequential fallback:** If your host supports parallel subagents, run orthogonal review, sanitizer, or formal slices in **fresh context windows** loading one reference slot each; otherwise run each slice **sequentially** with a clean context reset between slices.

**Done when:** configured hardening, diff-scoped `clang-tidy`/`Infer`/format checks, and (when `released`) `abidiff` ABI checks pass with zero unwaived errors or unclassified ABI changes; affected tests run `>= 1` test under `UBSan` (`-fno-sanitize-recover=all`) and `ASan` (`+LSan` where supported, plus `TSan` on concurrency); formal proofs clear unwind, report-goal (`Y > 0`, `X == Y`, `0` timeouts), exit-code, and vacuity/smoke checks; and findings cite concrete failure paths while clearing the anti-FP shield.
