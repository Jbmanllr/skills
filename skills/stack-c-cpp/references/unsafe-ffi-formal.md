# C & C++ UB, Memory Models, Native ABI & Formal Verification (Slot 5)

Load this slot in a dedicated fresh-context slice ONLY (or sequentially per `SKILL.md` §3 on single-context hosts) when touching lock-free atomics, low-level UB/FFI, asynchronous callbacks, `released` (or ABI-promised) shared-library ABI (ELF, Mach-O, or PE), constant-time crypto, or Frama-C/CBMC/ESBMC proofs.

## 1. Low-Level UB, Lifetime, Provenance & FFI Boundary Audits

- **Pointer provenance, `bit_cast`/`memcpy` & object lifetime:**
  - Separate `std::bit_cast` (equal size, both trivially copyable, returns value) from `memcpy` (live non-overlapping accessible extents; trivially copyable required for C++ object value reconstitution — never copy bytes over a live owning C++ object).
  - Distinguish C++23 `std::start_lifetime_as` (**GCC 16+ `libstdc++`; still unimplemented in LLVM `libc++` per LLVM `#105258`** — gate on `#ifdef __cpp_lib_start_lifetime_as` and fall back to `memcpy`/`std::bit_cast`; implicit-lifetime types only, **preserves prior bytes**) from placement `new` (starts lifetime **without preserving prior byte representation**).
  - Enforce cross-allocation pointer provenance (`PNVI-ae-udi` even under `-fno-strict-aliasing`): one-past-the-end (`arr + len`) may be formed, decremented back into `arr`, or compared for equality per dialect (C23 specifies adjacent-array equality; C++ leaves one-past/other-object equality unspecified — never dereference it!), arithmetic outside `[arr, arr + len]` is immediate UB, and overlapping `memcpy` is UB (require `memmove`).
- **C / C++ FFI boundary contracts:**
  - Enforce **allocator symmetry** (library frees what it allocates) and catch every C++ exception inside `extern "C"` wrappers before foreign frames.
  - **Calling-convention ABI != memory layout:** Identical `extern "C"` layouts still diverge across compilers/ABIs (`__int128` `clang` vs `gcc`; on x86-64, SysV returns a 16B integer pair in `RAX:RDX`, whereas Microsoft x64 passes a hidden caller buffer pointer in `RCX` and returns it in `RAX`, with vectors/floats following separate rules) — prove with cross-compiler / precompiled consumer tests.
  - **Callback teardown & quiescence:** Prove no callback can run after context destruction — require an explicit **unregister + drain/quiescence barrier** before destroying state for async/retained callbacks (crediting synchronous callbacks that finish before return and documented atomic destroy-and-join contracts).
  - Validate `(ptr, len)` pairs: `memcpy(NULL, ..., 0)` / `memcmp(NULL, ..., 0)` remains UB in **C11/C23 and C++20/23/26 (relaxed only in C2y N3322)**. Require NUL termination strictly on C-string APIs, never fixed-length binary buffers.
  - **`packed` structs:** Avoid `__attribute__((packed))`/`#pragma pack` across C FFI (`libffi` mismatches); when wire/ABI packing is mandatory, name the escaping pointer's alignment requirement and actual typed use site (`-Waddress-of-packed-member`) and copy via `memcpy` rather than taking unaligned typed references.

## 2. Weak-Memory Models, Publication, Bit-Fields, Spinlocks & Safe Reclamation

- **Core portability trap:** Passing `TSan` on `x86-TSO` NEVER proves `ARM64`/`RVWMO` weak-memory safety; unsynchronized non-atomic publication is a C11/C++11 data race on every ISA (for a language data race, require conflicting accesses, `>= 1` non-atomic access, and no happens-before; for all-atomic relaxed algorithms, name a permitted outcome violating the contract).
- **Canonical synchronization, hardware & reclamation invariants:**
  - **Message Passing (`MP`):** Producer writes payload then stores readiness with `memory_order_release`; consumer's `memory_order_acquire` load MUST observe that published value (or its release sequence) before reading payload.
  - **Store Buffering (`SB`):** Mutual visibility (`store X; load Y` vs `store Y; load X`) is satisfied by `memory_order_seq_cst` (or separately proved fences; acquire/release alone permits both threads to read `0`).
  - **Bit-fields, spinlocks & ARMv8 atomics:** Concurrent writes to adjacent struct bit-fields are a UB data race unless separated by `: 0`; avoid user-space spinlocks under preemptive OS scheduling (lock-holder preemption collapse). **Armv8.0 `-moutline-atomics` caveat:** on genuine Armv8.0 cores without LSE, `-moutline-atomics` dispatches to LL/SC helpers and does **NOT** add LSE hardware progress guarantees (record minimum deployment ISA and dispatch assumptions; emit direct `+lse` instructions only when targeting LSE-capable hardware).
  - **SMR fault-tolerance & ABA tag rollover (SEPARATE PROOFS REQUIRED):**
    1. **Safe memory reclamation (node lifetime):** Protect every concurrent dereference — note **EBR, standard RCU, and blocking `Hyaline`/`Hyaline-1` suffer unbounded memory growth (OOM)** if a single reader stalls, unlike bounded Hazard Pointers / IBR / robust `Hyaline-S`/`Hyaline-1S` (under stated stall/restart assumptions) / NBR.
    2. **Logical ABA prevention:** Tagged generation counters do NOT guarantee node lifetime, AND finite tags can **wrap/roll over** while a suspended reader stalls — require a concrete tag-width/update/stall bound OR a rule preventing reinsertion while protected!
- **Ban `volatile` for concurrency:** Require `std::atomic` (C++11+) / `<stdatomic.h>` (C11+).

## 3. Canonical Binary ABI Governance (ELF, Mach-O & PE)

Determine ABI checks from the owner's actual compatibility promise, target formats, and supported predecessor baselines (independent of `pre-release`/`released` label; mark unpromised baselines `inapplicable` and missing promised artifacts `unavailable` / **`UNVERIFIED_RUNTIME`**). **First-release (`v1.0`) contract (`ops-readiness` delegation):** when launching a first release (`v1.0`) with no prior predecessor baseline, record the first-launch rationale and bind a **current-consumer smoke receipt** to the exact promoted artifact digest (see §3.3). Scope breaks to types **reachable from the supported binary interface** (reordering TU-private fields behind an opaque PIMPL handle is valid; private members of a publicly complete class DO alter client layout!), noting `abidiff` misses **layout-preserving semantic ABI breaks** (e.g., `std::hash` or inline template changes — require behavioral/consumer tests!).

### 3.1 ELF Shared Libraries — Single Authoritative Fail-Closed `abidiff` Gate (`libabigail`, `Apache-2.0 WITH LLVM-exception`)
```bash
set -euo pipefail
# Capability-probe `abidw --help` for `--fail-no-debug-info` (supported in libabigail 2.10/3.0+ shown below;
# on 2.9 without `abidw --fail-no-debug-info`, compare unstripped ELFs directly with `abidiff --fail-no-debug-info --no-default-suppression --headers-dir1 ... --headers-dir2 ...`):
run_dir=$(mktemp -d "${TMPDIR:-/tmp}/abidiff.XXXXXX")
trap 'rm -rf -- "$run_dir"' EXIT
abidw --fail-no-debug-info --headers-dir base-include --out-file "$run_dir/abi-base.xml" build-base/libfoo.so
abidw --fail-no-debug-info --headers-dir include      --out-file "$run_dir/abi-head.xml" build-head/libfoo.so
# Mandatory side-specific coverage check: reconcile pre-declared public symbols/types per side
# (distinguishing retained exports, intentional additions, and removed predecessor exports — `--headers-dir` silently drops unmatched types!).

# ALWAYS pass --no-default-suppression (blocks ambient $HOME/.abignore & system defaults!).
# Pass --suppressions ONLY when trusted base abi.abignore exists (record its SHA-256 digest!):
supp_args=()
if [ -n "${TRUSTED_ABIGNORE:-}" ] && [ -f "$TRUSTED_ABIGNORE" ]; then
  supp_args=(--suppressions "$TRUSTED_ABIGNORE")
fi
rc=0
# Note: `--fail-no-debug-info` acts on ELF reads (`abidw` above or direct-ELF `abidiff`), not XML-to-XML diffing:
abidiff --no-default-suppression "${supp_args[@]}" "$run_dir/abi-base.xml" "$run_dir/abi-head.xml" || rc=$?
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

### 3.3 Precompiled Consumer (`N-1`+ / `v1.0` Smoke) & Rust/Go FFI Peer Handoffs
- Execute precompiled predecessor consumer binaries (without recompiling) for every promised target/architecture against the candidate artifact, binding release provenance/attestations to that exact promoted artifact digest. For a **first release (`v1.0`) with no prior predecessor baseline (`ops-readiness` delegation)**, record the first-launch rationale and execute a **current-consumer smoke binary** bound to that exact promoted artifact digest (do NOT mark consumer verification wholly `inapplicable`!).
- **Rust / Go FFI peer handoffs:** Whenever the Rust side also changed, open a separate fresh slice loading `stack-rust`'s `references/unsafe-ffi-formal.md`; whenever Go `cgo` wrappers also changed, open a separate fresh slice loading `stack-go`'s `references/design-and-idioms.md`, returning each receipt to the coordinator (never bounce between sibling packs in one worker; standalone fallback: audit declarations, calling convention/unwind mode, allocator symmetry, callback teardown/quiescence, and consumer binary directly).

## 4. Deductive Verification -- `Frama-C WP` (`33.0`, `LGPL-2.1-only`, C-Only)

**Pre-Run Obligation Ledger (REQUIRED BEFORE READING REPORTS):** Declare target TUs, C standard/ABI data model, entrypoints, external stubs, and **required named ACSL properties** up front!

```bash
set -euo pipefail
# Allocate a fresh per-run directory so parallel/repeat slices never clobber reports:
run_dir=$(mktemp -d "${TMPDIR:-/tmp}/framac-wp.XXXXXX")
: "${ENTRY:?Set ENTRY to the verified C entry function name}"
# CRITICAL STAGING & LICENSE RULES:
# 1. Place `src/module.c` (and any `-cpp-extra-args`) BEFORE the first `-then` so Stage 1 (`-eva`) receives the TU!
# 2. Default to permissive `-wp-prover z3,cvc5` — NEVER default commercial CI to `alt-ergo` (`OCamlPro-Non-Commercial-License`)!
# 3. Emit `$run_dir/frama-c.log` on failure so `set -e` never swallows diagnostics!
# Note: `-wp-steps` does not remove prover timeouts unless `-wp-timeout` is set; note Frama-C #2829 single-best-prover JSON truncation.
if ! frama-c -no-unicode -main "$ENTRY" -lib-entry ${CPP_EXTRA_ARGS:+-cpp-extra-args="$CPP_EXTRA_ARGS"} src/module.c -eva \
  -then -wp -wp-rte -wp-smoke-tests -wp-steps 50000 -wp-prover z3,cvc5 \
  -wp-report-json "$run_dir/wp-goals.json" \
  -then -report -report-csv "$run_dir/frama-c-props.csv" > "$run_dir/frama-c.log" 2>&1; then
  cat "$run_dir/frama-c.log" >&2
  exit 1
fi
```
- **Commercial-CI solver license guard:** Standard **`alt-ergo`** uses the **`OCamlPro-Non-Commercial-License`** (`LicenseRef-OCamlpro-Non-Commercial`, matching `stack-rust`) — restrict commercial CI to permissive **`z3,cvc5`** unless authorized under a paid Alt-Ergo Users' Club `Apache-2.0` grant or approved `alt-ergo-free` (`CeCILL-C`) release!
- **Report generation != `passed` (format & polarity traps!):** The command above generates reports only (exiting `0` even with unresolved goals unless a verifier checks them!). Run a verifier reconciling BOTH `wp-goals.json` and `frama-c-props.csv` (**tab-separated `\t`**, NOT comma-delimited!) against your pre-declared ledger: (1) every required TU/function/named property is present, (2) in `frama-c-props.csv` consolidated statuses are `Valid` (distinguishing `Valid under hypotheses` / `Unknown` / `Invalid`, whereas WP `wp-goals.json` reports per-goal verdicts) with `0` timeouts/unknowns, and (3) `-wp-smoke-tests` uses inverted labels (**`Failed`** = contradiction proved -> bad; **`Passed`** = no contradiction found / inconclusive). Without reconciliation, status remains incomplete.

## 5. Bounded Model Checking -- `CBMC` (`6.11.0`) & `ESBMC` (`v8.8`)

**Pre-Run Scope Ledger:** Record target TUs, C standard, ABI/data model, `--function "$ENTRY"`, unwind bound `K`, stubs, nondeterministic inputs, and target properties before reading `VERIFICATION SUCCESSFUL`.

```bash
: "${ENTRY:?Set ENTRY to the verified C entry function name}"
# CBMC 6.11.0: pass --function "$ENTRY", --pointer-overflow-check (and --unsigned-overflow-check on size_t alloc math):
cbmc --function "$ENTRY" --bounds-check --pointer-check --pointer-overflow-check \
  --signed-overflow-check --unsigned-overflow-check --unwind 16 --unwinding-assertions src/parser.c

# ESBMC v8.8: DO NOT pass --bounds-check or --pointer-check (enabled by default; ONLY --no-* exists — positive flags crash!).
# NEVER pass --cvc expecting cvc5 (--cvc selects CVC4 in v8.8!); select --z3, --bitwuzla, or verified --cvc5:
esbmc --function "$ENTRY" --overflow-check --unsigned-overflow-check --memory-leak-check \
  --unwind 16 --z3 src/parser.c
```
- **Unwinding, reachability/vacuity & negative controls:** Confirm unwinding assertions executed and passed (`--unwinding-assertions` on CBMC; never `--no-unwinding-assertions` on ESBMC). Run a **harness reachability check** (e.g., seeded reachable `assert(0)` / `--cover location`) proving the target assertion path is feasible under `__CPROVER_assume`/`__ESBMC_assume` (catching vacuous `assume(0)`), plus a compiling negative-control mutation rejecting the named target property. For compiler-miscompilation/provenance audits beyond source BMC, scope **Alive2** (LLVM IR translation validation), **CompCert** (verified C compiler), or **CHERI** hardware capabilities separately.
- **Solver use-restriction & license hygiene:** `CBMC` uses `BSD-4-Clause` (advertising clause, GPLv2-incompatible). `ESBMC` combines `Apache-2.0` + `BSD-4-Clause` and optional SMT backends: **apply use restrictions (such as MathSAT's commercial-use restriction, which covers internal execution!) to the exact solver selected** separately from binary distribution licenses (`--z3` and `--bitwuzla` are permissive).

## 6. Constant-Time Cryptographic Verification (`ctgrind` & `dudect`)

- **Release-optimized shipping build REQUIRED for BOTH tools:** Run both `ctgrind` and `dudect` on the **exact release-optimized (`-O2`/`-O3`, target `-march`) shipping binary configuration** — running `-O0` misses compiler-introduced secret-dependent branches (e.g., LLVM `SelectOptimize` cmov-to-branch lowering)!
- **`ctgrind` (`V0`):** Mark secret buffers undefined under Valgrind (`VALGRIND_MAKE_MEM_UNDEFINED`) so secret-dependent branches/table lookups trigger taint errors on exercised paths (does not prove unexercised paths or microarchitectural channels).
- **`dudect` (`V1` bare-metal timing oracle, `MIT` root `LICENSE` — EXIT-`0` LEAK TRAP!):** Run Welch's t-test strictly on **bare-metal pinned CPU cores** (upstream moderate leak threshold `|t| > 10`; `|t| > 4.5` is a stricter project threshold — record binary, threshold, sample budget, and stopping rule). **CRITICAL EXIT-`0` TRAP:** Upstream `dudect` harnesses **return exit code `0` even when a timing leak is detected** (`DUDECT_LEAKAGE_FOUND == 0`, while no-evidence continues looping!) — **NEVER gate on process exit `0` alone**; explicitly parse `stdout` / Welch's `|t|` statistic and finite sample budget, rejecting detected leakage and distinguishing a completed finite no-evidence run from incomplete execution. Pair both tools.
