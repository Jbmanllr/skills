# Rust Unsafe, FFI & Formal Verification Soundness (Slot 5)

Load this slot in a dedicated fresh-context slice ONLY (or sequentially per `SKILL.md` §3 on single-context hosts) when designing, modifying, or reviewing `unsafe` Rust, `extern "C"` FFI / `cdylib` binary ABI boundaries, custom atomics, Miri configs, or Kani/Verus/Aeneas/Creusot formal proofs.

## 1. Mandatory `// SAFETY:` Contracts, Leak Safety, Safe Traits & Custom Atomics

- **Every `unsafe` block needs an operation-specific, falsifiable `// SAFETY:` proof:** Justify every precondition actually required by the invoked operation (conditional on the operation, distinguishing caller obligations from wrapper-enforced checks):
  1. **Live allocation & checked range (where pointer deref/slice applies):** Non-null pointer with valid provenance inside a single live allocated object spanning `size_of::<T>().checked_mul(len).is_some_and(|b| b <= isize::MAX as usize)` without address-space wrap.
  2. **Alignment:** Exact alignment for `T` (or explicit `read_unaligned` / `write_unaligned`).
  3. **Aliasing & interior mutability:** No overlapping `&mut T` or unsynchronized concurrent mutation while `&T` or `&mut T` exists (respecting synchronized interior mutation via `UnsafeCell`).
  4. **Value-bearing validity & initialization:** All value-bearing fields satisfy `T`'s validity invariants (distinguishing uninitialized padding and `MaybeUninit<T>` from invalid typed reads).
  5. **Lifetime, panic & leak safety (`mem::forget` / `Pin`):** If a panic occurs mid-operation OR safe code skips `Drop` via `std::mem::forget` / `Rc` cycles, the wrapper remains sound (no UAF, double-drop, or exposed uninitialized slots; honor `Pin`'s drop guarantee before reusing pinned storage).
- **Untrusted safe trait impls & generic `Send`/`Sync` bounds:** Never rely on arbitrary safe trait implementations (`Ord`, `Eq`, `Hash`, `Deref`, `ExactSizeIterator`, `Read` — never pass uninitialized buffers to `Read::read`!) to uphold `unsafe` soundness. Audit every generic `unsafe impl Send`/`Sync` for missing `T: Send` / `T: Sync` bounds.
- **Custom atomic synchronization proof obligation:** For every changed lock-free/custom atomic algorithm, identify: (1) the shared invariant, (2) the exact publication/observation pair, (3) `Ordering` on each side (including failed CAS ordering where relevant), and (4) when referenced storage may be reclaimed/reused (standalone `Relaxed` counters are valid only when no separate data is published). Pair the argument with a model check exercising the actual algorithm.
- **Safe-wrapper boundary, Edition 2024 & `transmute`:** Enforce `undocumented_unsafe_blocks = "deny"` and `missing_safety_doc = "deny"`; contain `unsafe` in tiny private modules (`unsafe extern "C"`, `#[unsafe(no_mangle)]`). Prefer `to_ne_bytes`/`from_ne_bytes`, `bytemuck`, `zerocopy`, or `.addr()`/`.with_addr()` over raw `mem::transmute`.

## 2. FFI Boundary Invariants (`extern "C"`) & C-ABI Governance

- **Explicit panic / unwind policy (`abort` vs. `unwind`):**
  - Declare each FFI boundary's failure/panic contract explicitly and confirm Cargo's release `panic` strategy matches. Under `panic = "abort"`, a non-panicking closure inside `catch_unwind` still runs and returns `Ok`, **but `catch_unwind` cannot intercept an aborting panic** or translate it into a C error code.
  - Use `Result` for expected errors; wrap in `catch_unwind` on `panic = "unwind"` only after auditing post-panic invariants or poisoning damaged state (never slap `AssertUnwindSafe` blindly over mutable state).
  - Rust panics leaving `extern "C"` abort (since 1.81); foreign C++ exceptions entering non-unwind Rust frames are UB unless both sides agree on `extern "C-unwind"` (note forced unwinds — Windows `longjmp`, glibc `pthread_exit` — remain excluded/UB even under `extern "C-unwind"`).
- **Strict allocator symmetry & `CString` length invariant:** Free Rust allocations (`Box::into_raw`, `CString::into_raw`, `Vec`) strictly via exported Rust destructors (`Box::from_raw`, `CString::from_raw`, keeping `CString`'s string length/NUL intact on the C side!), never C `free()`; free C `malloc` strictly via C `free()`.
- **Validated primitive integers for C enum tags:** Pass open C enums/bitmasks as exact C header primitives (`u8`, `u32`, `c_int`, or `#[repr(transparent)]` integer newtype) and validate via `TryFrom` before constructing a Rust `enum` (receiving an undeclared tag directly into `#[repr(u32)] enum` is instant UB before any fallback `match` arm).
- **Layout != calling-convention ABI & exact `slice::from_raw_parts` contracts:**
  - `#[repr(C)]` (or `#[repr(transparent)]`) guarantees memory layout, **NOT calling-convention equality** (`__int128` `clang`/`gcc` divergence, SysV `RAX:RDX` vs Win64 `RCX` 16B returns, packed under-aligned structs, zero-variant enums) — verify cross-compiler ABI with precompiled consumer tests! Never pass default-repr structs, `String`, `Vec`, `&str`, slices, or `dyn Trait` directly across C ABI.
  - Represent C output pointers as `*mut MaybeUninit<T>` until written. Before calling **`slice::from_raw_parts(ptr, len)`** (shared `&[T]`), guard C's `(NULL, 0)` explicitly (if `len == 0`, return `&[]` — any valid aligned non-null pointer such as `NonNull::dangling()` works for empty slices) and establish: non-null aligned pointer, single live allocation, valid checked byte length (`size_of::<T>().checked_mul(len).is_some_and(|b| b <= isize::MAX as usize)` without address wrap), initialized valid elements, and **no concurrent mutation outside `UnsafeCell`** during the returned lifetime. Reserve **unique aliasing exclusivity** for **`slice::from_raw_parts_mut`** (`&mut [T]`).
- **Asynchronous callback lifetime, `mem::forget` leak safety & manual `Send`/`Sync`:**
  - Every `unsafe impl Send`/`Sync` must prove moving/sharing C handles across threads is safe (watch thread-local C state).
  - **CRITICAL CALLBACK LEAK-SAFETY CONTRACT:** A `Drop`-only registration guard that unregisters and drains on drop is **STILL UNSOUND** if the callback context borrows shorter-lived data and safe Rust calls `mem::forget(guard)`! Require: (1) safe-leak soundness (the registration owns the callback context as long as foreign code can invoke it, OR a scoped owner enforces teardown independently of the caller dropping the token), (2) stable pinned/heap live address, (3) foreign-thread/re-entrancy safety, and (4) an explicit **unregister + drain/quiescence barrier** completing strictly before freeing context memory. Exercise teardown with an in-flight callback.
- **C-ABI binary verification & `stack-c-cpp` peer handoff:**
  - Decide ABI checks from the owner's actual compatibility promise and every materially distinct supported predecessor baseline (independent of `pre-release`/`released` label; mark nonexistent/unpromised baselines `inapplicable` and missing promised artifacts `unavailable` / **`UNVERIFIED_RUNTIME`**).
  - `cargo-semver-checks` does NOT check C ABI binary layout. For promised C ABIs, compare public C headers and **unstripped ELF with DWARF/BTF** (`abidiff`, noting layout-preserving semantic changes still require tests), run a native two-language sanitizer harness, execute precompiled predecessor consumer binaries without recompiling against the candidate library, and bind provenance/attestations to the promoted artifact digest.
  - **Foreign C/C++ side handoff:** Whenever the foreign C/C++ side also changed, open a separate fresh slice loading `stack-c-cpp`'s `references/unsafe-ffi-formal.md` and return a concise receipt to the coordinator (never bounce between sibling packs in one worker); otherwise inspect C/C++ headers, ABI, and sanitizers directly.

## 3. Miri & Tree Borrows Dynamic UB Detection (With Native FFI Pairing)

```bash
MIRIFLAGS="-Zmiri-tree-borrows -Zmiri-strict-provenance -Zmiri-symbolic-alignment-check" \
  cargo +nightly miri test
```
- **Stacked Borrows default, Tree Borrows & symbolic-alignment calibration:** **Stacked Borrows remains Miri's default** aliasing model (PLDI '25 observed `54%` fewer rejected test cases under experimental Tree Borrows across its 30,000-crate study corpus — a corpus rejection ratio, not a universal FP rate). Pin the exact nightly and options: isolate `-Zmiri-symbolic-alignment-check` rejections (which can false-positive on valid manual alignment arithmetic) by re-testing with ordinary alignment checks and classifying against the operation's actual safety contract before filing UB.
- **Miri isolation & FFI blind spot:** Miri checks exercised pure-Rust paths under default isolation (experimental Unix native-library hooks invoke restricted foreign calls whose memory actions still escape Miri's checks). NEVER close modified foreign C FFI on Miri alone — pair with a native two-language sanitizer harness (`-Z sanitizer=address,leak` where supported and/or C ASan/UBSan) plus promised predecessor consumer checks, marking unsupported/unexercised FFI paths **`UNVERIFIED_RUNTIME`**. Audit `#[cfg_attr(miri, ignore)]` additions AND swaps (`harness-gating`'s `scripts/floor-guard.mjs` if installed).

## 4. Pre-Run Proof Ledger & Bounded Model Checking (`Kani` `v0.68+`)

Record the **proof scope ledger** before reading Miri, Loom, Kani, or deductive output: (1) target production entrypoints & exact named properties, (2) harness assumptions (`kani::assume`), stubs, and memory/aliasing model, (3) unwind/thread/input bounds, and (4) **residual blind spots** — explicitly recording that **Kani does NOT check Stacked/Tree Borrows aliasing UB and is sequential-only (no threads/async)**, plus unmodeled Loom load-buffering, foreign FFI, and translator TCB.

```bash
cargo kani --harness verify_parser_bounds --exact
```
- **Exact harness selection & unchecked stub ban:** Always pass **`--exact`** with `--harness` (without `--exact`, Kani performs substring matching!). Ban unchecked `#[kani::stub]` (acts as an unverified axiom) — require **`#[kani::stub_verified]`** or DFCC loop contracts for unbounded proofs.
- **Unwinding assertions & check-weakening ban:** Never pass `--no-unwinding-checks`, `--no-default-checks`, `--no-assertion-reach-checks`, `--no-memory-safety-checks`, `--no-undefined-function-checks`, `--ignore-global-asm`, or `--prove-safety-only`; verify unwinding assertions executed and passed.
- **Per-branch vacuity check (`cover!` verdicts REQUIRED):** Kani can report overall `VERIFICATION SUCCESSFUL` even with `0/1` covers satisfied! Add `kani::cover!` for **each claimed behavior/postcondition branch** and require every named cover to report **`SATISFIED`** (treat missing, unreachable, unsatisfiable, or undetermined covers as incomplete).

## 5. Deductive Verification (`Verus`, `Aeneas` -> `Lean 4`, `Creusot`)

- **`Verus`** (`MIT`, Z3 SMT): unbounded proofs for systems/`unsafe` Rust; **pin Z3 version** and use `opaque`/`reveal` (SMT version/platform drift flips `2.6%–5.0%` of proofs per Mariposa).
- **`Aeneas`** (`Apache-2.0`, Charon/LLBC -> Lean 4 / Rocq / F* / HOL4): proofs of supported pure safe Rust checked by the backend kernel (translation, external models, and production compiler remain in TCB; raw-pointer aliasing/interior mutability out of scope).
- **`Creusot`** (`LGPL-2.1-or-later`, Why3 / Pearlite; supports linear ghost types for unsafe pointers): **Solver license guard** — Alt-Ergo uses the **OCamlPro Non-Commercial License**; restrict commercial CI strictly to Z3/CVC4/CVC5!

### Mandatory Soundness, Axiom, Surface-C & Negative-Control Audit
Never accept a green proof run without all five checks:
1. **Zero unverified escapes:** Audit every `assume`, `admit()`, `external_body`, `#[verifier::external]`, and trusted bridge function.
2. **Kernel axiom check (Lean 4 / Aeneas):** Run `#print axioms <theorem_name>` verifying zero `sorryAx`, custom unsound axioms, **`Lean.ofReduceBool`**, or **`Lean.trustCompiler`** (and prefer `--paranoid` comparator on untrusted proofs).
3. **Targeted compiling negative-control mutation:** Perturb one implementation condition tied to the **named target property**, confirm the mutated crate still compiles and remains reachable, and verify the prover rejects THAT named postcondition for the expected reason.
4. **Production entrypoint binding:** Confirm the verified function is the exact compiled production entrypoint, not a simplified duplicate.
5. **Surface-C spec-fidelity pairing:** Pair deductive proofs with executable DRT/PBT tests (`11.48%` of verified Rust proofs with bound `ensures` still failed hidden functional tests due to weak/wrong specs).
