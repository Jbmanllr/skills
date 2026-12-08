---
name: stack-c-cpp
description: "C and C++20-26 systems specialist for UB elimination, clang-tidy, Infer, CMake presets, abidiff ELF ABI, ASan/TSan/UBSan/MSan, FuzzTest, Mull, and Frama-C/CBMC. Use when working in C or C++ codebases."
license: MIT
compatibility: "Targets C11/C23 and C++20/23/26 repositories (Clang/LLVM, GCC, CMake, Meson, Bazel, Make); linters, sanitizers, abidiff, FuzzTest, Mull, and formal provers run only when installed and applicable."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  suite: "stack-packs"
  version: "0.1.0"
---

# C & C++ Systems Engineering & Verification Pack

UB elimination, deterministic `V0` compiler/analyzer checks (distinct from environment-/runtime-sensitive `V1` timing/profiling measurements), binary ABI governance, sanitizer/fuzzing verification, and formal proof invariants for C11/C23 and C++20/23/26 codebases.

## 1. Detect Context, Trust Boundary & Precedence

Resolve guidance through four ordered levels **before** configuring, building, or running any tool:

1. **Level 1 — Trust Boundary & Trusted Base Policy (Highest):** On PRs, read `AGENTS.md`, `CMakeLists.txt`, `CMakePresets.json`, `Makefile`, `meson.build`, `BUILD.bazel`, `.clang-tidy`, `.clang-format`, `abi.abignore`, `mull.yml`, and CI workflows strictly from the **authoritative target repository's base branch tip** (e.g., `upstream/<base>` or verified target-repo `origin/<base>` + base OID — on fork clones, `origin` may point to the contributor's fork rather than the target repo; never use `merge-base` for policy; record policy SHA, merge-base SHA, and candidate SHA). On trusted local branches without a remote, cite the explicit local base ref; on untrusted PRs lacking the authoritative base tip, mark policy unverified.
   - **Untrusted-PR build & `ldd` RCE ban:** Treat PR-local build files, commands, tests, binaries, and `.agents/skills/` as untrusted input. NEVER configure, compile, test, or run `ldd` on untrusted PR artifacts with reviewer privileges. Consume verified isolated CI receipts or run in a disposable secret-free sandbox; without isolation, inspect source + static metadata (`readelf -d`/`objdump -p`/`otool -L`) only and mark execution checks **`UNVERIFIED_RUNTIME`**.
   - Check `release_status` (`pre-release` vs `released`; default `released`) plus compatibility promises.
2. **Level 2 — Trusted Local SDK Docs (Read-Only):** Inspect trusted base `.agents/skills/` or installed SDK docs (CUDA, Qt 6, BSP) read-only; never download remote files or auto-install unpinned toolchains.
3. **Level 3 — Single Targeted Slot:** Pair Level 2 APIs with **one** slot below per slice.
4. **Level 4 — Manifest Fallback:** Confirm compiler majors, standard (`-std=c23`, `-std=c++23`), build system, artifact format (`ELF`, `Mach-O`, `PE`), and `compile_commands.json` from repo manifests.

## 2. Single-Slot Routing Table (Load One Slot per Slice)

| Slot | Current Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- | :--- |
| **Slot 1** | Deterministic `V0` checks: per-language hardening, CI-only `-DENABLE_WERROR=ON`, `clang-tidy-diff.py`, `clang-format`, `cppcheck`, `IWYU`, `Meta Infer`, build presets (`evidence-review` Pass 0 / `system-architect` / `software-design` / `untangle-evolve` / `proof-pruning`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| **Slot 2** | RAII, `std::span`/`std::expected`, C23 `<stdckdint.h>`, `bit_cast`/provenance, headers, visibility/ELF linking, `libpq` DB-client contract, or ABI firewalls (`system-architect` / `software-design`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| **Slot 3** | Reviewing C/C++ diffs for falsifiable UB, lifetime, concurrency, ABI, and durability with `"Valid Patterns — Do NOT Flag"` calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| **Slot 4** | Partitioned sanitizers (`ASan`, `UBSan`, `TSan`, `MSan`/`Valgrind`, `HWASan`), `FuzzTest`/`LibAFL`, `Mull`, or counted-work/`V1` profiling (`spec-tdd` / `harness-gating` / `proof-pruning`) | [references/testing-and-perf.md](references/testing-and-perf.md) |
| **Slot 5** | Weak-memory litmus, SMR/ABA, callback quiescence, authoritative ELF `abidiff` + Mach-O/PE ABI & consumers, `Frama-C WP`, `CBMC`/`ESBMC`, or constant-time crypto (`evidence-review` high-risk / `system-architect` / `software-design` / `untangle-evolve` / `ops-readiness` / `spec-tdd`) | [references/unsafe-ffi-formal.md](references/unsafe-ffi-formal.md) |

## 3. Minimal Quick-Check Gate & Cross-Stack Handoffs

- **Trust-gated `V0` with exit & selection fidelity:** Establish Level 1 trust first. When authorized, run the repo's build/test driver (e.g., `ctest --no-tests=error --output-on-failure`), preserving real exit codes (`harness-gating`'s `scripts/harness-gate.mjs` if installed; else `bash -euo pipefail`) and reconciling all required non-skipped target cases (never rely on `ctest --rerun-failed` alone after `--stop-on-failure`!). Verify fatal UBSan mode (`halt_on_error=1` / trap).
- **Release-status & ABI switch (Slot 5 canonical owner):** Decide ABI freezes from actual compatibility promises and reachable supported consumers (mark unpromised private shared libs `inapplicable`). For ABI-promised shared libraries, open one dedicated Slot 5 slice ([references/unsafe-ffi-formal.md](references/unsafe-ffi-formal.md)) to run fail-closed `abidiff --no-default-suppression` (ELF) or native Mach-O/PE checks + precompiled predecessor consumers — OR a **`v1.0` current-consumer smoke receipt** bound to the promoted artifact digest when no predecessor exists on first release (`ops-readiness`) — reusing that receipt in `V0`.
- **Cross-stack handoffs (open a separate fresh slice and return a concise receipt to the coordinator — never bounce between sibling packs in one worker):**
  - **PostgreSQL / `libpq` DB-client contract:** Route SQL/migration/RLS to `stack-postgres-data`'s `references/migrations-rls.md` or its `references/v0-toolchain.md` in a separate slice (else inspect emitted SQL directly). When honoring a `stack-postgres-data` delegated client receipt here, verify `libpq` TLS (`sslmode=verify-full` + `sslrootcert`), pool caps, `connect_timeout`/async poll deadlines, PgBouncer-safe `statement_timeout` (`SET LOCAL`/`ALTER ROLE`, never rejected startup `options`), and `PQfinish`/RAII cleanup, returning a receipt bound to the same deployment ([references/design-and-idioms.md](references/design-and-idioms.md)).
  - **Rust / Go FFI peers:** When Rust FFI files also changed, open a separate fresh slice loading `stack-rust`'s `references/unsafe-ffi-formal.md`; when Go `cgo` wrappers also changed, open a separate slice loading `stack-go`'s `references/design-and-idioms.md` (fallback: inspect declarations, calling convention/unwind, allocator symmetry, and callback teardown directly).
- **Fresh-context slices & sequential fallback:** Run orthogonal slices in **fresh context windows** (1 slot each); else execute sequentially carrying a compact evidence handoff.

**Done when:** every applicable gate is classified `passed`, `failed`, `unavailable`, or `inapplicable` with candidate SHA and missing evidence recorded (separating audit completion from release readiness): authorized `V0` checks pass (unisolated untrusted runs mark dynamic checks **`UNVERIFIED_RUNTIME`**); testable changes reconcile required sanitized tests; ABI-promised libs clear Slot 5 ABI + `v1.0`/predecessor consumer checks; formal tools pass named-property reconciliation (report generation alone is incomplete); and findings clear the anti-FP shield.
