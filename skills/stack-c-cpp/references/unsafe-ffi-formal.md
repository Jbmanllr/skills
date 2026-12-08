# C & C++ UB, Memory Models, ELF ABI & Formal Verification (Slot 5)

Load this slot in a dedicated fresh-context slice ONLY when the task touches lock-free atomics, low-level UB/FFI, asynchronous callbacks, `released` (or ABI-promised) shared-library ELF ABI, constant-time crypto, or Frama-C/CBMC/ESBMC proofs.

## 1. Low-Level UB, Lifetime & FFI Boundary Audits

- **Pointer provenance & object lifetime:**
  - Verify strict aliasing (`memcpy` / `std::bit_cast` with live non-overlapping extents, sufficient bytes, and valid destination value representation), alignment (`alignof(T)`), and explicit lifetime creation in raw buffers (C++23 `std::start_lifetime_as` / placement `new`).
  - One-past-the-end pointers (`arr + len`) are valid to form and compare, never to dereference; pointer arithmetic beyond `[arr, arr + len]` is immediate UB even if never dereferenced.
  - Overlapping buffers in `memcpy` are UB (require `memmove`).
- **C / C++ FFI boundary contracts:**
  - Enforce **allocator symmetry**: objects created inside a shared library are freed only by that library's exported destroy function.
  - **Asynchronous callback unregistration & quiescence:** For any registered callback or retained user-context pointer, require an explicit **unregister + drain/quiescence barrier** completing strictly *before* destroying the library object or freeing user context memory (never leave in-flight foreign/background callbacks able to dereference destroyed state; exercise teardown with an active callback when supported).
  - Catch all C++ exceptions inside `extern "C"` wrappers before crossing foreign/non-unwind frames and return explicit C-representable status codes.
  - Validate caller-provided `(ptr, len)` pairs for nullness (`len == 0 && ptr == nullptr` is UB if passed to `memcpy` / `memcmp` in C11/C++20). Require explicit NUL termination **only on APIs that consume C strings** — never impose NUL checks on fixed-length binary byte buffers!
  - **Avoid `packed` structs across C FFI:** `__attribute__((packed))` / `#pragma pack` structs cause `libffi` ABI layout mismatches across targets and unaligned-member UB when taking member addresses. Pass naturally aligned `extern "C"` structs with explicit padding fields, or serialize to explicit byte buffers.

## 2. Weak-Memory Models, Publication & Safe Reclamation (`x86-TSO` vs `ARM64`/`RVWMO`)

- **Core portability trap:** Passing `TSan` and stress runs on `x86-TSO` (which preserves store-store and load-load order) NEVER proves lock-free or `memory_order_relaxed` code is safe on weakly ordered `ARM64` or `RVWMO` CPUs — and unsynchronized publication is a C11/C++11 language-model data race on **every** ISA.
- **Audit canonical synchronization & reclamation invariants separately:**
  - **Message Passing (`MP`):** Producer writes payload then stores the readiness flag with `memory_order_release`; consumer's `memory_order_acquire` load MUST **actually observe that published readiness value** (from the releasing store or its release sequence) *before* accessing the non-atomic payload — an acquire load that observes the initial unready flag does NOT synchronize! Plain `memory_order_relaxed` fails on `ARM64`/`RVWMO`.
  - **Store Buffering (`SB`):** Dekker/Peterson mutual visibility (`store X; load Y` vs `store Y; load X`) requires `memory_order_seq_cst` (acquire/release alone permits both threads to observe `0`). Distinguish ordering sufficient for a specific litmus from universal ordering obligations.
  - **ABA Detection vs. Safe Memory Reclamation (SEPARATE PROOFS REQUIRED):** **Tagged generation counters mitigate ABA detection ONLY** (rejecting a stale CAS) and do **NOT** guarantee node lifetime or prevent use-after-free when a concurrent reader dereferences a node before CAS! Conversely, keeping storage alive alone does not prevent logical ABA if live nodes are removed and reinserted. Require **two separate arguments**: (1) **safe memory reclamation / node lifetime** (hazard pointers, epoch-based reclamation, or RCU protecting every dereference) AND (2) **logical ABA prevention** (tagged generation counters or non-reusable nodes).
- **Ban `volatile` for concurrency:** `volatile` prevents eliding MMIO/signal accesses; it provides zero atomicity and zero cross-thread ordering. Require `std::atomic` (C++11+) or `<stdatomic.h>` (C11+).

## 3. ELF / DWARF Binary ABI Governance (`released` or ABI-Promised ELF Shared Libraries)

As illustrated in WG21 `P1863R1`, C++ binary ABI breaks corrupt memory silently without link errors when consumers are not recompiled. In `released` (or explicitly ABI-promised) shared libraries, flag any of:
- Inserting, removing, or reordering non-static struct/class data members or changing alignment/`sizeof`.
- Adding, removing, or reordering `virtual` methods or changing base-class inheritance layout (vtable offset shift).
- Changing enum underlying integer width, exported `noexcept` function types (per target ABI), calling conventions, or inline/template class layouts.

### Mandatory Dual ABI Gate (Unified Fail-Closed Shell Pattern)
1. **DWARF/BTF diff via `abidw` + `abidiff` (`libabigail` `2.9`/`3.0`, `Apache-2.0 WITH LLVM-exception`):**
   ```bash
   set -euo pipefail
   # 1. Extract BOTH corpora against their own public header trees, failing closed if DWARF/BTF debug info is absent:
   abidw --fail-no-debug-info --headers-dir base-include --out-file abi-base.xml build-base/libfoo.so
   abidw --fail-no-debug-info --headers-dir include      --out-file abi-head.xml build-head/libfoo.so
   # 2. Verify expected exported public types/symbols exist in both XML corpora before diffing.
   rc=0
   abidiff --fail-no-debug-info --suppressions abi.abignore abi-base.xml abi-head.xml || rc=$?
   # libabigail 8-bit exit bitmask: 0=clean, 1=error, 2=usage error,
   # 4=ABIDIFF_ABI_CHANGE (requires review), 8=ABIDIFF_ABI_INCOMPATIBLE_CHANGE (often 12 = 4|8).
   # Fail closed on ANY nonzero status (errors, incompatible, unclassified bit-4, or unknown/signal codes like 128+):
   if [ "$rc" -eq 0 ]; then
     : # Clean ABI match
   elif [ "$rc" -gt 15 ] || [ "$rc" -lt 0 ]; then
     echo "FAIL: abidiff exited with unexpected/signal status (rc=$rc)" >&2
     exit 1
   elif [ $((rc & 3)) -ne 0 ]; then
     echo "FAIL: abidiff tool/usage error or missing debug info (rc=$rc)" >&2
     exit 1
   elif [ $((rc & 8)) -ne 0 ]; then
     echo "FAIL: abidiff reported ABI-incompatible change (rc=$rc)" >&2
     exit 1
   elif [ "$rc" -eq 4 ]; then
     echo "REVIEW REQUIRED: abidiff reported ABI change (rc=4); require explicit ABI review/approval or verified .abignore suppression" >&2
     exit 1
   else
     echo "FAIL: abidiff exited with unclassified status (rc=$rc)" >&2
     exit 1
   fi
   ```
   - **Fail-closed contract:** Never pass nonexistent `--fail-on-breaking-change` and NEVER auto-accept bit `4` or unknown nonzero codes (such as `128+` signal exits). Always pass `--fail-no-debug-info` to both `abidw` and `abidiff` so stripped inputs cannot silently degrade to symbol-only comparison, and dump each library against its own matching header tree (`base-include` vs. `include`).
   - **Safe mapped-library identity:** NEVER run `ldd` on untrusted binaries. Inspect static metadata (`readelf -d`, `objdump -p`) on untrusted artifacts, and verify the actual mapped `.so` path inside the isolated N-1 test process (`/proc/<pid>/maps` or isolated `LD_DEBUG=libs`).
2. **Precompiled N-1 Consumer Smoke Test & Digest Binding:** Run a consumer binary precompiled against the previous release headers/library directly against the candidate `.so` *without recompiling the consumer* (catching template/inline/behavioral breaks that DWARF inspection misses), and bind release provenance/attestation to that exact promoted artifact digest.

## 4. Deductive Verification -- `Frama-C WP` (`33.0`, `LGPL-2.1-only`, C-Only)

**Pre-Run Obligation Ledger (REQUIRED BEFORE READING REPORTS):** List the exact target translation units, C standard/ABI data model, entrypoints, external stubs, and **required named ACSL properties** up front! A blind `X == Y` proved-goal count passes `1/1` even if the target postcondition was silently deleted or 0 TUs were parsed.

```bash
set -euo pipefail
# Write to a fresh -wp-report-json path (an existing JSON file triggers step-stabilization mode!)
# and separately export kernel property statuses (including Eva-discharged obligations) via -report-csv:
rm -f -- wp-goals.json frama-c-props.csv
frama-c -no-unicode -eva -wp -wp-rte -wp-smoke-tests -wp-prover alt-ergo,z3 \
  -wp-report-json wp-goals.json src/module.c \
  -then -report -report-csv frama-c-props.csv > frama-c.log 2>&1
# Exit status checked automatically by `set -e` (any rc != 0 fails, including 3 = unimplemented feature).
# Next, run a verifier script against wp-goals.json AND frama-c-props.csv that exits non-zero unless:
#   1. Every pre-declared target TU, function, and named regular property is PRESENT (no silent drops);
#   2. Every required regular goal is Proved (or explicitly recorded as Eva-discharged with verified dependencies) and 0 timeouts/unknowns;
#   3. Smoke-test obligations are evaluated separately from regular goals (any proved contradiction fails!).
```
- **Distinct reports (`-wp-report-json` vs. `-report-csv`):** Kernel property reports (`-report-csv`) and WP per-goal JSON (`-wp-report-json`) report different layers — validate both against your pre-declared obligation manifest, explicitly recording any obligation discharged by `Eva` along with its dependencies.
- **Vacuity & smoke-test interpretation:** Enable `-wp-smoke-tests` and keep smoke obligations strictly separate from regular proved-goal counts. A proved smoke obligation flags dead code or contradictory `requires`/axioms (failure); a passed/unproved smoke check is **inconclusive** about full consistency rather than a soundness proof.

## 5. Bounded Model Checking -- `CBMC` (`6.11.0`) & `ESBMC` (`v8.8`)

**Pre-Run Scope Ledger:** Record the target translation units, C standard, ABI/data model, entry point, loop unwind bound `K`, stubs, nondeterministic inputs, and target properties **before** interpreting any `VERIFICATION SUCCESSFUL` output.

```bash
# CBMC 6.11.0 enables unwinding assertions by default under standard checks; keep explicit across versions:
cbmc --bounds-check --pointer-check --signed-overflow-check \
  --unwind 16 --unwinding-assertions src/parser.c

# ESBMC v8.8: NEVER pass --cvc expecting cvc5 (--cvc selects CVC4 in v8.8!). Use --z3, --bitwuzla, or verified --cvc5:
esbmc --bounds-check --pointer-check --overflow-check \
  --unwind 16 --z3 src/parser.c
```
- **Unwinding-assertion verification:** CBMC `6.11.0` enables unwinding assertions by default with standard checks (whereas ESBMC provides `--no-unwinding-assertions` to disable them). Keep unwinding assertions enabled explicitly across tool versions, confirm effective unwind checks actually executed and passed (never silenced), and remember bounded completeness holds strictly relative to the declared harness assumptions and input bounds.
- **ESBMC `v8.8` solver flag & component license hygiene:**
  - **CRITICAL SOLVER FLAG FIX:** In ESBMC `v8.8`, **`--cvc` selects CVC4, NOT `cvc5`**! Select permissive solvers explicitly via **`--z3`**, **`--bitwuzla`**, or explicit **`--cvc5`** (only when built and verified on the installed ESBMC binary; record exact solver/build output).
  - **`CBMC`** uses **`BSD-4-Clause`** (advertising clause, GPLv2-incompatible); **`ESBMC`** combines `Apache-2.0` + `BSD-4-Clause` components and notes optional non-commercial SMT backends in `COPYING`. Verify actual solver/build distribution licenses whenever distributing binaries rather than running standalone dev/CI verification CLIs.
- **Targeted negative-control mutation check:** Tie each negative control to a **specific required property** under review — seed a realistic, compiling, reachable fault (e.g., flip `i < len` to `i <= len` or drop a guard affecting that exact property) and verify the prover rejects THAT named obligation for the expected reason.

## 6. Constant-Time Cryptographic Verification (`ctgrind` & `dudect`)

- **Deterministic CI `V0` (`ctgrind`):** Mark secret input buffers as undefined under `Valgrind Memcheck` (`VALGRIND_MAKE_MEM_UNDEFINED`) so secret-dependent branches, loop bounds, or table lookups trigger taint errors on the **exercised inputs and instruction paths** (dynamic taint does not prove unexercised paths or microarchitectural channels constant-time).
- **Bare-Metal Timing Oracle (`dudect`, `MIT` root `LICENSE`):** Run Welch's t-test strictly on **bare-metal pinned CPU cores** (shared CI VMs invalidate timing distributions). Note upstream `dudect` defines `|t| > 10` as a moderate leak threshold (`|t| > 4.5` is a stricter project policy threshold — record exact binary, threshold, sample budget, and stopping rule). Non-detection is statistical evidence over the tested build/workload, not a formal proof — pair both tools.
