# Rust Unsafe, FFI & Formal Verification Soundness (Slot 5)

Load this slot in a dedicated fresh-context slice ONLY when the task designs, modifies, or reviews `unsafe` Rust, `extern "C"` FFI / `cdylib` binary ABI boundaries, custom atomics, Miri configs, or Kani/Verus/Aeneas/Creusot formal proofs.

## 1. Mandatory `// SAFETY:` Contracts & Sound Encapsulation

- **Every `unsafe` block needs an operation-specific, falsifiable `// SAFETY:` proof:** Justify every precondition required by the invoked operation (distinguishing caller obligations from wrapper-enforced checks):
  1. **Live single allocation & checked range:** Non-null pointer with valid provenance inside a single live allocated object spanning `size_of::<T>().checked_mul(len)` bytes `<= isize::MAX as usize` without address-space wrap.
  2. **Alignment:** Exact alignment for `T` (or explicit `read_unaligned` / `write_unaligned`).
  3. **Aliasing & interior mutability:** No overlapping `&mut T` or unsynchronized concurrent mutation while `&T` or `&mut T` exists (respecting the documented shared-reference exception for synchronized interior mutation via `UnsafeCell`).
  4. **Value-bearing validity & initialization:** All value-bearing fields satisfy `T`'s validity invariants (no uninitialized `bool`, `char`, `NonNull`, references, or invalid enum discriminants); distinguish uninitialized struct padding and `MaybeUninit<T>` from invalid typed reads.
  5. **Lifetime & drop/panic safety:** If a panic occurs mid-operation (e.g., inside a caller-supplied closure or `Drop`), the object remains valid and never double-drops or exposes uninitialized slots.
- **Every `unsafe fn` needs `# Safety` docs:** Document exact caller obligations; enforce `clippy::undocumented_unsafe_blocks = "deny"` and `clippy::missing_safety_doc = "deny"`.
- **Safe-wrapper soundness boundary:** Contain `unsafe` inside minimal private modules. A public safe API is **unsound** if *any* safe caller sequence (weird inputs, zero lengths, re-entrant callbacks, or panics) can trigger UB.
- **Edition 2024 explicitness:** Use `unsafe extern "C" { ... }` blocks and `#[unsafe(no_mangle)]` / `#[unsafe(export_name = "...")]`.
- **Avoid raw `std::mem::transmute`:** Prefer safe bit-conversion APIs (`to_ne_bytes`/`from_ne_bytes`, `bytemuck`, `zerocopy`, or pointer-provenance APIs `.addr()` / `.with_addr()`).

## 2. FFI Boundary Invariants (`extern "C"`) & C-ABI Governance

- **Explicit panic / unwind policy (`abort` vs. `unwind`):**
  - Declare each FFI boundary's failure and panic contract explicitly (`abort` vs. recoverable error return) and verify the release Cargo profile's `panic` strategy matches! Under `panic = "abort"`, `catch_unwind` NEVER runs — an entrypoint promising a C error code will terminate the process instead.
  - Use fallible operations (`Result`) for expected errors. Only wrap a Rust entrypoint in `std::panic::catch_unwind` on a recoverable `panic = "unwind"` boundary **after** auditing post-panic invariants or poisoning/invalidating damaged state (never slap `AssertUnwindSafe` blindly over mutable shared state!).
  - Distinguish a Rust panic leaving into `extern "C"` (aborts since Rust 1.81) from a foreign C++ exception entering a non-unwind Rust frame (UB unless both sides explicitly agree on `extern "C-unwind"`).
- **Strict allocator symmetry:**
  - Memory allocated by Rust (`Box::into_raw`, `CString::into_raw`, `Vec`) MUST be freed by a paired exported Rust destructor (`Box::from_raw`, `CString::from_raw`), never by C `free()`.
  - Memory allocated by C `malloc` MUST be freed by C `free()`, never dropped as a Rust `Box`/`Vec`.
- **Validated primitive integers for C enum tags (NEVER raw Rust enums across open FFI):**
  - **CRITICAL UB GUARD:** Receiving an open C enum or bitmask directly as a Rust `#[repr(u32)]`/`#[repr(i32)]` `enum` causes **instant Rust UB** on any undeclared or future C integer value *before* Rust reaches a fallback `match` arm, and host C `enum` width/signedness can differ across targets!
  - Pass C enum tags and bitmasks across `extern "C"` as the exact C header's primitive integer type (`u8`, `u32`, `c_int`, or `#[repr(transparent)]` integer newtype), validate explicitly via `TryFrom`, and construct the Rust `enum` only after validation. Reserve direct Rust enums at FFI strictly for provably closed values with verified target ABI layout.
- **ABI-stable layouts & complete `slice::from_raw_parts` contracts:**
  - Annotate FFI structs `#[repr(C)]` (or `#[repr(transparent)]` for single-field newtypes); never pass default-repr structs, `String`, `Vec<T>`, `&str`, slices, or `dyn Trait` directly across C ABI.
  - Represent caller-provided output pointers with `*mut MaybeUninit<T>` until written. Before calling `slice::from_raw_parts(ptr, len)`, establish ALL preconditions — non-null aligned pointer, single live allocation, checked byte length `size_of::<T>().checked_mul(len) <= isize::MAX as usize` without wrap, initialized valid elements, aliasing exclusivity for the returned lifetime, and `NonNull::dangling()` for zero-length slices (explicitly documenting which checks the wrapper enforces vs. which are caller obligations).
- **Asynchronous callback unregistration, quiescence & manual `Send`/`Sync`:**
  - Every `unsafe impl Send` / `unsafe impl Sync` must prove moving or sharing raw pointers/C handles across threads preserves aliasing and synchronization invariants (especially for C handles with thread-local state).
  - **CRITICAL CALLBACK TEARDOWN CONTRACT:** For retained pointers or asynchronous callbacks registered with foreign C code, require (1) explicit registration ownership, (2) a stable pinned/heap live context address, (3) foreign-thread safety and re-entrancy constraints, and (4) an explicit **unregister + drain/quiescence barrier** that completes strictly *before* dropping or freeing the context memory. Exercise teardown with an in-flight callback whenever the interface allows asynchronous delivery.
- **C-ABI binary verification & artifact provenance (`released` `cdylib`/FFI crates):**
  - `cargo-semver-checks` does **NOT** check C ABI binary layout! For released crates promising a C ABI, compare generated/public C headers and exported symbols/ELF DWARF layout, run a native two-language sanitizer harness, execute a **precompiled N-1 C/C++ consumer binary** without recompiling it against the candidate library, and bind release provenance/SBOM/attestations to that exact promoted artifact digest.

## 3. Miri & Tree Borrows Dynamic UB Detection (With Native FFI Pairing)

```bash
MIRIFLAGS="-Zmiri-tree-borrows -Zmiri-strict-provenance -Zmiri-symbolic-alignment-check" \
  cargo +nightly miri test
```
- **Stacked Borrows default vs. Tree Borrows (`-Zmiri-tree-borrows`):** **Stacked Borrows remains Miri's default** aliasing model; audit Stacked-only rejections first to separate real aliasing UB from Tree Borrows relaxations. Tree Borrows is experimental: PLDI '25 observed **54% fewer rejected test cases across its 30,000-crate study corpus** compared to Stacked Borrows (a relative rejection count on that corpus, NOT a universal false-positive rate).
- **Miri isolation & FFI blind spot (NEVER close foreign C FFI on Miri alone):**
  - Miri provides **dynamic evidence over exercised pure-Rust paths only** (running in deterministic isolation unless `-Zmiri-disable-isolation` is set) and **cannot execute arbitrary foreign C FFI code**. A green Miri run NEVER verifies a modified foreign C implementation, unexercised caller sequences, or ignored FFI tests!
  - **Mandatory native FFI pairing:** Whenever C FFI code changes, run a native two-language integration harness instrumented with sanitizers (e.g., nightly Rust `-Z sanitizer=address,leak` and/or C-side ASan/UBSan) plus the precompiled N-1 consumer check where ABI is promised; explicitly report any unsupported target or unexercised FFI path as **`UNVERIFIED`**.
  - **Audit `#[cfg_attr(miri, ignore)]` additions AND swaps:** Wire counts to `harness-gating`'s `scripts/floor-guard.mjs` if installed, AND manually review PR diffs so authors do not silence real `unsafe` UB by adding or swapping ignore attributes.

## 4. Pre-Run Proof Ledger & Bounded Model Checking (`Kani` `v0.68+`)

Before reading any Miri, Loom, Kani, or deductive proof output, record the **proof scope ledger**:
1. Target production entrypoint(s) and exact named property obligations;
2. Harness assumptions (`kani::assume`), external stubs, and memory/aliasing model;
3. Explored unwind/thread/input bounds; and
4. Residual blind spots (unmodeled weak-memory orderings like load-buffering in Loom, unexecuted foreign FFI, compiler/translator trust boundary).

```bash
cargo kani --harness verify_parser_bounds
```
- Use `#[kani::proof]` (or `bolero-kani`) to check `unsafe` pointer math, panic-freedom, overflow, and postconditions across all bit-exact inputs up to loop bound `N`.
- **CRITICAL UNWIND-ASSERTION TRAP:** A loop bound `#[kani::unwind(N)]` silently misses counterexamples at iteration `N+1` if unwinding assertions are disabled. Require unwinding assertions to succeed (never pass `--no-unwinding-checks` or `--no-default-checks`).
- **Per-branch vacuity check (`cover!`):** Over-constrained or contradictory `kani::assume(...)` guards make `assert!` pass vacuously, and one reachable path still leaves other branches unverified. Add `kani::cover!` reachability checks for **each claimed behavior/postcondition branch** to confirm valid executions reach every target assertion.

## 5. Deductive Verification (`Verus`, `Aeneas` -> `Lean 4`, `Creusot`)

Choose the verifier matching the verified subset:
- **`Verus`** (`MIT`, Z3 SMT): unbounded proofs for low-level systems and `unsafe` Rust (watch Z3 quantifier trigger timeouts and trusted primitives).
- **`Aeneas`** (`Apache-2.0`, Charon/LLBC -> Lean 4 / Rocq / F* / HOL4): end-to-end proofs of supported pure safe Rust (crypto, codecs) checked by the backend's trusted kernel; translation, external models, and production compilation remain in the trust boundary, and raw-pointer aliasing / interior mutability are outside scope.
- **`Creusot`** (`LGPL-2.1-or-later`, Why3 / Pearlite): safe Rust deductive proofs with prophecy variables.

### Mandatory Soundness, Axiom & Negative-Control Audit
Automated and AI-authored proofs frequently satisfy verifier goal checks while failing real specification binding or assuming away the target property. Never accept a green proof run without completing all four checks:
1. **Zero unverified escapes:** Audit every `assume`, `admit()`, `external_body`, `#[verifier::external]`, and trusted bridge function in the diff.
2. **Kernel axiom check (Lean 4 / Aeneas):** Run `#print axioms <theorem_name>` and verify zero `sorryAx` or custom unsound axioms appear.
3. **Targeted compiling negative-control mutation:** Perturb one real implementation condition tied to the **named target property** (e.g., flip `i < len` to `i <= len` or drop a boundary check), confirm the mutated crate **still compiles and remains reachable**, re-run the verifier, and verify it **rejects the named postcondition for the expected reason** (a syntax/type error, timeout, or unrelated assertion failure does NOT prove spec binding).
4. **Production entrypoint binding:** Confirm the verified function is the exact compiled production entrypoint, not a simplified duplicate copy.
