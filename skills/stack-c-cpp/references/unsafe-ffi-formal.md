# C & C++ UB, Memory Models, Native ABI & Formal Verification (Slot 5)

Load this slot in a dedicated fresh-context slice ONLY (or sequentially per `SKILL.md` §3 on single-context hosts) when touching lock-free atomics, low-level UB/FFI, asynchronous callbacks, `released` (or ABI-promised) shared-library ABI (ELF, Mach-O, or PE), constant-time crypto, or Frama-C/CBMC/ESBMC proofs.

## 1. Low-Level UB, Lifetime, Provenance & FFI Boundary Audits

- **Pointer provenance, `bit_cast`/`memcpy` & object lifetime:**
  - Separate `std::bit_cast` (equal size, both trivially copyable, returns value) from `memcpy` (live non-overlapping accessible extents; trivially copyable required for C++ object value reconstitution — never copy bytes over a live owning C++ object).
  - Distinguish C++23 `std::start_lifetime_as` (GCC 16+ / partial `libc++`, implicit-lifetime types only, **preserves prior bytes**) from placement `new` (starts lifetime **without preserving prior byte representation**).
  - Enforce cross-allocation pointer provenance (`PNVI-ae-udi` even under `-fno-strict-aliasing`): one-past-the-end (`arr + len`) is valid only to form/compare (never dereference), arithmetic outside `[arr, arr + len]` is immediate UB, and overlapping `memcpy` is UB (require `memmove`).
- **C / C++ FFI boundary contracts:**
  - Enforce **allocator symmetry** (library frees what it allocates) and catch every C++ exception inside `extern "C"` wrappers before foreign frames.
  - **Calling-convention ABI != memory layout:** Identical `extern "C"` layouts still diverge across compilers/ABIs (`__int128` `clang` vs `gcc`, SysV `RAX:RDX` vs MSVC `RCX` 16B struct returns) — prove with cross-compiler / precompiled consumer tests.
  - **Callback teardown & quiescence:** Prove no callback can run after context destruction — require an explicit **unregister + drain/quiescence barrier** before destroying state for async/retained callbacks (crediting synchronous callbacks that finish before return and documented atomic destroy-and-join contracts).
  - Validate `(ptr, len)` pairs: `memcpy(NULL, ..., 0)` / `memcmp(NULL, ..., 0)` remains UB in **C11/C23 and C++20/23/26 (relaxed only in C2y N3322)**. Require NUL termination strictly on C-string APIs, never fixed-length binary buffers.
  - **`packed` structs:** Avoid `__attribute__((packed))`/`#pragma pack` across C FFI (`libffi` mismatches); when wire/ABI packing is mandatory, name the escaping pointer's alignment requirement and actual typed use site (`-Waddress-of-packed-member`) and copy via `memcpy` rather than taking unaligned typed references.

## 2. Weak-Memory Models, Publication, Bit-Fields, Spinlocks & Safe Reclamation

- **Core portability trap:** Passing `TSan` on `x86-TSO` NEVER proves `ARM64`/`RVWMO` weak-memory safety; unsynchronized non-atomic publication is a C11/C++11 data race on every ISA (for a language data race, require conflicting accesses, `>= 1` non-atomic access, and no happens-before; for all-atomic relaxed algorithms, name a permitted outcome violating the contract).
- **Canonical synchronization, hardware & reclamation invariants:**
  - **Message Passing (`MP`):** Producer writes payload then stores readiness with `memory_order_release`; consumer's `memory_order_acquire` load MUST observe that published value (or its release sequence) before reading payload.
  - **Store Buffering (`SB`):** Mutual visibility (`store X; load Y` vs `store Y; load X`) is satisfied by `memory_order_seq_cst` (or separately proved fences; acquire/release alone permits both threads to read `0`).
  - **Bit-fields, spinlocks & ARMv8 atomics:** Concurrent writes to adjacent struct bit-fields are a UB data race unless separated by `: 0`; avoid user-space spinlocks under preemptive OS scheduling (lock-holder preemption collapse); compile ARMv8 targets with **`-moutline-atomics`** (or `+lse`) to avoid ARMv8.0 LL/SC livelock.
  - **SMR fault-tolerance & ABA tag rollover (SEPARATE PROOFS REQUIRED):**
    1. **Safe memory reclamation (node lifetime):** Protect every concurrent dereference — note **EBR and standard RCU suffer unbounded memory growth (OOM)** if a single reader stalls, unlike bounded Hazard Pointers / IBR / Hyaline / NBR.
    2. **Logical ABA prevention:** Tagged generation counters do NOT guarantee node lifetime, AND finite tags can **wrap/roll over** while a suspended reader stalls — require a concrete tag-width/update/stall bound OR a rule preventing reinsertion while protected!
- **Ban `volatile` for concurrency:** Require `std::atomic` (C++11+) / `<stdatomic.h>` (C11+).

## 3. Canonical Binary ABI Governance (ELF, Mach-O & PE)

Determine ABI checks from the owner's actual compatibility promise, target formats, and supported predecessor baselines (independent of `pre-release`/`released` label; mark unpromised/nonexistent baselines `inapplicable` and missing promised artifacts `unavailable` / **`UNVERIFIED_RUNTIME`**). Scope breaks to types **reachable from the supported binary interface** (reordering TU-private fields behind an opaque PIMPL handle is valid; private members of a publicly complete class DO alter client layout!).

### 3.1 ELF Shared Libraries — Single Authoritative Fail-Closed `abidiff` Gate (`libabigail`, `Apache-2.0 WITH LLVM-exception`)
```bash
set -euo pipefail
# Version capability note:
#   - libabigail 3.0+: `abidw --fail-no-debug-info` is supported (shown below).
#   - libabigail 2.9:  `abidw` does NOT have `--fail-no-debug-info` (exits 1)! On 2.9, compare ELFs directly:
#                      `abidiff --fail-no-debug-info --no-default-suppression --headers-dir1 base-include --headers-dir2 include ...`
abidw --fail-no-debug-info --headers-dir base-include --out-file abi-base.xml build-base/libfoo.so
abidw --fail-no-debug-info --headers-dir include      --out-file abi-head.xml build-head/libfoo.so
# Mandatory coverage check: verify every pre-declared affected public symbol/type exists in BOTH abi-base.xml and abi-head.xml
# (--headers-dir silently drops unmatched types!). Missing coverage = incomplete result, NOT clean pass.

# ALWAYS pass --no-default-suppression (blocks ambient $HOME/.abignore & system defaults!).
# Pass --suppressions ONLY when trusted origin/<base> abi.abignore exists (record its SHA-256 digest!):
supp_args=()
if [ -n "${TRUSTED_ABIGNORE:-}" ] && [ -f "$TRUSTED_ABIGNORE" ]; then
  supp_args=(--suppressions "$TRUSTED_ABIGNORE")
fi
rc=0
abidiff --fail-no-debug-info --no-default-suppression "${supp_args[@]}" abi-base.xml abi-head.xml || rc=$?
# libabigail bitmask: 0=clean, 1=error, 2=usage, 4=ABIDIFF_ABI_CHANGE, 8=ABIDIFF_ABI_INCOMPATIBLE_CHANGE.
if [ "$rc" -eq 0 ]; then
  : # Clean ABI match
elif [ "$rc" -gt 15 ] || [ "$rc" -lt 0 ]; then
  echo "FAIL: abidiff unexpected/signal exit (rc=$rc)" >&2; exit 1
else
  if [ $((rc & 8)) -ne 0 ]; then echo "FAIL: abidiff ABI-incompatible change bit set (rc=$rc)" >&2; fi
  if [ $((rc & 3)) -ne 0 ]; then echo "FAIL: abidiff tool/usage error or missing debug info (rc=$rc)" >&2; fi
  if [ "$rc" -eq 4 ]; then echo "REVIEW REQUIRED: abidiff ABI change (rc=4); require explicit approval or trusted abi.abignore" >&2; fi
  exit 1
fi
```
- **Safe mapped-library identity:** NEVER run `ldd` on untrusted binaries (`readelf -d`/`objdump -p` for static metadata; verify the actual mapped `.so` path inside the isolated predecessor test via `/proc/<pid>/maps` or `LD_DEBUG=libs`).

### 3.2 Mach-O (macOS/iOS) & PE (Windows) Native ABI Checks
- **Mach-O:** Inspect `install_name`, `compatibility_version`/`current_version`, and exported symbols (`otool -L`/`-D`, `nm -gU`), verify actual mapped image inside the isolated consumer (`DYLD_PRINT_LIBRARIES`), and record limits of symbol-only inspection vs DWARF diffs.
- **PE / DLL:** Inspect exported names, ordinals, and forwarded exports (`dumpbin /exports` or `llvm-readobj --coff-exports`), verify the actual mapped DLL path inside the isolated consumer process, and record limits of export-only comparison.

### 3.3 Precompiled Predecessor Consumer & Rust FFI Peer Handoff
- Execute precompiled predecessor consumer binaries (without recompiling) for every promised target/architecture against the candidate artifact, binding release provenance/attestations to that exact promoted artifact digest.
- **Rust FFI peer handoff:** Whenever the Rust side also changed, open a separate fresh slice loading `stack-rust`'s `references/unsafe-ffi-formal.md` and return a concise receipt to the coordinator (never bounce between sibling packs in one worker).

## 4. Deductive Verification -- `Frama-C WP` (`33.0`, `LGPL-2.1-only`, C-Only)

**Pre-Run Obligation Ledger (REQUIRED BEFORE READING REPORTS):** Declare target TUs, C standard/ABI data model, entrypoints, external stubs, and **required named ACSL properties** up front!

```bash
set -euo pipefail
# Allocate a fresh per-run directory so parallel/repeat slices never clobber reports:
run_dir=$(mktemp -d "${TMPDIR:-/tmp}/framac-wp.XXXXXX")
# Stage library proofs with -main <entry> -lib-entry, -then between -eva and -wp (or omit -eva for modular WP-only),
# and explicit -wp-steps <N> (eliminates SMT wall-clock jitter). Note Frama-C 33.0 moved JSON step-stabilization
# to -wp-deprecated-report-json; fresh paths still prevent stale-artifact contamination (note #2829 single-best-prover truncation):
frama-c -no-unicode -main <entry> -lib-entry -eva \
  -then -wp -wp-rte -wp-smoke-tests -wp-steps 50000 -wp-prover alt-ergo,z3 \
  -wp-report-json "$run_dir/wp-goals.json" src/module.c \
  -then -report -report-csv "$run_dir/frama-c-props.csv" > "$run_dir/frama-c.log" 2>&1
```
- **Report generation != `passed`:** The command above generates reports only (exiting `0` even with unresolved goals unless a verifier checks them!). Run a verifier reconciling BOTH `wp-goals.json` and `frama-c-props.csv` against your pre-declared ledger: (1) every required TU/function/named property is present, (2) every regular property is `Proved` (or Eva-discharged with audited deps) with `0` timeouts/unknowns, and (3) `-wp-smoke-tests` obligations are evaluated separately (any proved contradiction fails; unproved smoke is inconclusive). Without reconciliation, status remains incomplete.

## 5. Bounded Model Checking -- `CBMC` (`6.11.0`) & `ESBMC` (`v8.8`)

**Pre-Run Scope Ledger:** Record target TUs, C standard, ABI/data model, `--function <entry>`, unwind bound `K`, stubs, nondeterministic inputs, and target properties before reading `VERIFICATION SUCCESSFUL`.

```bash
# CBMC 6.11.0: pass --function <entry>, --pointer-overflow-check (and --unsigned-overflow-check on size_t alloc math):
cbmc --function <entry> --bounds-check --pointer-check --pointer-overflow-check \
  --signed-overflow-check --unsigned-overflow-check --unwind 16 --unwinding-assertions src/parser.c

# ESBMC v8.8: DO NOT pass --bounds-check or --pointer-check (enabled by default; ONLY --no-* exists — positive flags crash!).
# NEVER pass --cvc expecting cvc5 (--cvc selects CVC4 in v8.8!); select --z3, --bitwuzla, or verified --cvc5:
esbmc --function <entry> --overflow-check --unsigned-overflow-check --memory-leak-check \
  --unwind 16 --z3 src/parser.c
```
- **Unwinding, reachability/vacuity & negative controls:** Confirm unwinding assertions executed and passed (`--unwinding-assertions` on CBMC; never `--no-unwinding-assertions` on ESBMC). Run a **harness reachability check** (e.g., seeded reachable `assert(0)` / `--cover location`) proving the target assertion path is feasible under `__CPROVER_assume`/`__ESBMC_assume` (catching vacuous `assume(0)`), plus a compiling negative-control mutation rejecting the named target property.
- **Solver use-restriction & license hygiene:** `CBMC` uses `BSD-4-Clause` (advertising clause, GPLv2-incompatible). `ESBMC` combines `Apache-2.0` + `BSD-4-Clause` and optional SMT backends: **apply use restrictions (such as MathSAT's commercial-use restriction, which covers internal execution!) to the exact solver selected** separately from binary distribution licenses (`--z3` and `--bitwuzla` are permissive).

## 6. Constant-Time Cryptographic Verification (`ctgrind` & `dudect`)

- **Release-optimized shipping build REQUIRED for BOTH tools:** Run both `ctgrind` and `dudect` on the **exact release-optimized (`-O2`/`-O3`, target `-march`) shipping binary configuration** — running `-O0` misses compiler-introduced secret-dependent branches (e.g., LLVM `SelectOptimize` cmov-to-branch lowering)!
- **`ctgrind` (`V0`):** Mark secret buffers undefined under Valgrind (`VALGRIND_MAKE_MEM_UNDEFINED`) so secret-dependent branches/table lookups trigger taint errors on exercised paths (does not prove unexercised paths or microarchitectural channels).
- **`dudect` (`V1` bare-metal timing oracle, `MIT` root `LICENSE`):** Run Welch's t-test strictly on **bare-metal pinned CPU cores** (upstream moderate leak threshold `|t| > 10`; `|t| > 4.5` is a stricter project threshold — record binary, threshold, sample budget, and stopping rule). Pair both tools.
