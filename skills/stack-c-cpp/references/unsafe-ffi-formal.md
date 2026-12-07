# C & C++ UB, Memory Models, ELF ABI & Formal Verification (Slot 5)

Load this slot in a dedicated fresh-context slice ONLY when the task touches lock-free atomics, low-level UB/FFI, `released` shared-library ELF ABI, constant-time crypto, or Frama-C/CBMC/ESBMC proofs.

## 1. Low-Level UB, Lifetime & FFI Boundary Audits

- **Pointer provenance & object lifetime:**
  - Verify strict aliasing (`memcpy` / `std::bit_cast` only), alignment (`alignof(T)`), and explicit lifetime creation in raw buffers (C++23 `std::start_lifetime_as` / placement `new`).
  - One-past-the-end pointers (`arr + len`) are valid to form and compare, never to dereference; pointer arithmetic beyond `[arr, arr + len]` is immediate UB even if never dereferenced.
  - Overlapping buffers in `memcpy` are UB (require `memmove`).
- **C / C++ FFI boundary contracts:**
  - Enforce allocator symmetry: objects created inside a shared library are freed only by that library's exported destroy function.
  - Catch all C++ exceptions inside `extern "C"` wrappers and return explicit status codes.
  - Validate caller-provided `(ptr, len)` pairs for nullness (`len == 0 && ptr == nullptr` is UB if passed to `memcpy` / `memcmp` in C11/C++20!) and explicit NUL termination.
  - **Avoid `packed` structs across C FFI:** `__attribute__((packed))` / `#pragma pack` structs cause widespread `libffi` ABI layout mismatches across targets and unaligned-member UB when taking member addresses. Pass naturally aligned `extern "C"` structs with explicit padding fields, or serialize to explicit byte buffers.

## 2. Weak-Memory Models & ISA Litmus Portability (`x86-TSO` vs `ARM64`/`RVWMO`)

- **Core portability trap:** Passing `TSan` and stress runs on `x86-TSO` (which preserves store-store and load-load order) NEVER proves lock-free or `memory_order_relaxed` code is safe on weakly ordered `ARM64` or `RVWMO` CPUs!
- **Audit canonical litmus invariants explicitly:**
  - **Message Passing (`MP`):** Producer writes payload then stores readiness flag with `memory_order_release`; consumer loads readiness flag with `memory_order_acquire` before reading payload. Plain `memory_order_relaxed` fails on `ARM64`/`RVWMO`!
  - **Store Buffering (`SB`):** Dekker/Peterson mutual visibility (`store X; load Y` vs `store Y; load X`) requires `memory_order_seq_cst` -- acquire/release alone permits both threads to observe `0`.
  - **ABA & Safe Memory Reclamation:** Lock-free stacks/queues using CAS on raw pointers require tagged generation counters, hazard pointers, or epoch/RCU reclamation to prevent ABA corruption and use-after-free.
- **Ban `volatile` for concurrency:** `volatile` only prevents eliding MMIO/signal accesses; it provides zero atomicity and zero cross-thread ordering. Require `std::atomic` (C++11+) or `<stdatomic.h>` (C11+).

## 3. ELF / DWARF Binary ABI Governance (`released` Shared Libraries)

Per `Winters P1863R1`, C++ ABI breaks corrupt memory silently without link errors when consumers are not recompiled. In `released` shared libraries, flag any of:
- Inserting, removing, or reordering non-static struct/class data members or changing alignment/`sizeof`.
- Adding, removing, or reordering `virtual` methods or changing base-class inheritance layout (vtable offset shift).
- Changing enum underlying integer width, `noexcept` qualifiers in function types, calling conventions, or inline/template class layouts.

### Mandatory Dual ABI Gate (`released`)
1. **DWARF/BTF diff via `abidiff` / `abidw` (`libabigail` `2.9`/`3.0`):**
   ```bash
   set +e
   abidiff --headers-dir1 base-include --headers-dir2 include --suppressions abi.abignore \
     abi-baseline.xml build/libfoo.so
   rc=$?
   set -e
   # 8-bit exit bitmask: 1=error, 2=usage, 4=ABI change, 8=ABIDIFF_ABI_INCOMPATIBLE_CHANGE (12=4|8)
   if (( (rc & 8) != 0 || (rc & 3) != 0 )); then exit 1; fi
   ```
   - **Exit-bitmask gate (do NOT pass nonexistent `--fail-on-breaking-change`):** `abidiff` encodes status in an 8-bit bitmask (`1` error, `2` usage error, `4` compatible/any ABI change, `8` `ABIDIFF_ABI_INCOMPATIBLE_CHANGE`, `12` = `4 | 8`). Fail CI whenever `(rc & 8) != 0 || (rc & 3) != 0`.
   - Use `--headers-dir1` / `--headers-dir2` to scope diffing to public headers and `--suppressions <.abignore>` for reviewed private-type changes. Verify the actually loaded `.so` path via `ldd` / `readelf -d` before blaming ABI layout vs search-path drift; retire both `abi-compliance-checker` and `abi-dumper` in favor of `libabigail` (`abidw` + `abidiff`).
2. **Precompiled N-1 Consumer Smoke Test:** Keep a small consumer binary compiled against the previous release headers/library and run it directly against the new `.so` *without recompiling the consumer* -- catching subtle template/inline behavioral breaks that DWARF-only inspection can miss.

## 4. Deductive Verification -- `Frama-C WP` (`33.0`, `LGPL-2.1`, C-Only)

```bash
set -euo pipefail
frama-c -eva -wp -wp-rte -wp-smoke-tests -wp-prover alt-ergo,z3 \
  src/module.c -then -report | tee frama-c.report
# Fail CI on any non-zero exit (including 3) OR any unproved/timed-out goal in report
```
- Combine **`Eva`** (abstract interpretation for runtime-error absence: OOB, signed overflow, div-by-zero, uninitialized reads) with **`WP`** (ACSL functional proofs). C only (not modern C++).
- **MANDATORY SOUNDNESS GUARD 1 -- Exit `0` Does NOT Mean All Goals Proved (and Exit `3` = Unimplemented Feature):** Per the Frama-C Manual (§3.5), exit code `3` indicates an *unimplemented feature* (treat any non-zero exit code as a hard CI failure). More critically, **`frama-c -wp` exits `0` even when proof obligations remain unproved or timed out!** Always chain **`-then -report`** and parse the report output to enforce `Proved goals: X / Y` with `X == Y` and `0` timeouts.
- **MANDATORY SOUNDNESS GUARD 2 -- Vacuity Smoke Check:** Enable `-wp-smoke-tests` (and verify a temporary `/*@ assert \false; */` is **rejected**). If `\false` proves, contradictory `requires` clauses or ACSL axioms made the entire specification vacuously true!

## 5. Bounded Model Checking -- `CBMC` (`6.11.0`) & `ESBMC` (`v8.8`)

```bash
cbmc --bounds-check --pointer-check --signed-overflow-check \
  --unwind 16 --unwinding-assertions src/parser.c
```
- **CRITICAL UNWIND-ASSERTION GUARD:** ALWAYS pass **`--unwinding-assertions`**! Without it, bounded loop depth `K` silently drops paths at iteration `K+1` and reports a false `VERIFICATION SUCCESSFUL`.
- **CRITICAL LICENSE & SOLVER HYGIENE:**
  - **`CBMC`** carries a **`BSD-4-Clause`** license (advertising clause, GPLv2-incompatible); keep strictly as a standalone dev/CI verification CLI, never linked into distributed binaries.
  - **`ESBMC`** (`Apache-2.0` + `BSD-4-Clause` components) warns in its `COPYING` file that certain optional SMT backends carry **non-commercial clauses**. Restrict `ESBMC` strictly to permissive SMT solvers: **`--z3`**, **`--cvc` (`cvc5`)**, or **`--bitwuzla`**!
- **Negative-Control Mutation Check:** Before trusting any green `Frama-C`, `CBMC`, or `ESBMC` proof, seed one realistic fault (e.g., flip `i < len` to `i <= len` or remove a bounds check) and verify the prover **rejects** the mutant -- proving real spec binding rather than vacuity.

## 6. Constant-Time Cryptographic Verification (`ctgrind` & `dudect`)

- **Deterministic CI `V0` (`ctgrind`):** Mark secret input buffers as undefined under `Valgrind Memcheck` (`VALGRIND_MAKE_MEM_UNDEFINED`) so any secret-dependent branch, loop bound, or table lookup triggers a deterministic taint error.
- **Bare-Metal Timing Oracle (`dudect`, `MIT`):** Run Welch's t-test (`|t| > 4.5` threshold) strictly on **bare-metal pinned CPU cores** (noisy shared CI VMs invalidate timing distributions). Remember `|t| < 4.5` is statistical non-detection, not a formal constant-time proof -- pair both tools.
