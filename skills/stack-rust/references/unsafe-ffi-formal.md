# Rust Unsafe, FFI & Formal Verification Soundness (Slot 5)

Load this slot in a dedicated fresh-context slice ONLY when the task designs, modifies, or reviews `unsafe` Rust, `extern "C"` FFI boundaries, custom atomics, Miri configs, or Kani/Verus/Aeneas formal proofs.

## 1. Mandatory `// SAFETY:` Contracts & Sound Encapsulation

- **Every `unsafe` block needs a falsifiable `// SAFETY:` proof:** Explicitly justify every precondition required by the invoked operation:
  1. Non-null, valid provenance, and live allocation spanning the full byte range (`size_of::<T>() * len`).
  2. Exact alignment for `T` (or use `read_unaligned` / `write_unaligned`).
  3. Aliasing exclusivity: no overlapping `&mut T` or concurrent unsynchronized mutation while `&T` or `&mut T` exists.
  4. Type validity & initialization: every byte satisfies `T`'s validity invariants (no uninitialized `bool`, `char`, `NonNull`, references, or invalid enum discriminants).
  5. Lifetime and drop/panic safety: if a panic occurs mid-operation (e.g., inside a caller-supplied closure or `Drop`), the object remains valid and never double-drops or reads uninitialized slots.
- **Every `unsafe fn` needs `# Safety` docs:** Document exact caller obligations; enforce `clippy::undocumented_unsafe_blocks = "deny"` and `clippy::missing_safety_doc = "deny"`.
- **Safe-wrapper soundness boundary:** Contain `unsafe` inside minimal private modules. A public safe API is **unsound** if *any* safe caller sequence (including weird inputs, zero lengths, re-entrant callbacks, or panics) can trigger UB.
- **Edition 2024 explicitness:** Use `unsafe extern "C" { ... }` blocks and `#[unsafe(no_mangle)]` / `#[unsafe(export_name = "...")]`.
- **Avoid raw `std::mem::transmute`:** Prefer safe bit-conversion APIs (`to_ne_bytes`/`from_ne_bytes`, `bytemuck`, `zerocopy`, or pointer-provenance APIs `.addr()` / `.with_addr()`).

## 2. FFI Boundary Invariants (`extern "C"`)

- **No unwinding across `extern "C"`:**
  - Rust panics unwinding into `extern "C"` abort the process (Rust 1.81+) or trigger UB across mismatched ABIs.
  - Wrap every Rust entrypoint called from C in `std::panic::catch_unwind(AssertUnwindSafe(|| ...))` and return explicit C error codes. Use `extern "C-unwind"` only when both sides explicitly support foreign exception unwinding.
- **Strict allocator parity:**
  - Memory allocated by Rust (`Box::into_raw`, `CString::into_raw`, `Vec`) MUST be freed by a paired exported Rust destructor (`Box::from_raw`, `CString::from_raw`), never by C `free()`.
  - Memory allocated by C `malloc` MUST be freed by C `free()`, never dropped as a Rust `Box`/`Vec`.
- **ABI-stable layouts only:**
  - Annotate FFI structs `#[repr(C)]` (or `#[repr(transparent)]` for single-field newtypes; explicit `#[repr(u32)]` / `#[repr(i32)]` on C enums).
  - Never pass default-repr structs, `String`, `Vec<T>`, `&str`, slices, or `dyn Trait` directly across C ABI.
  - Represent caller-provided output pointers with `*mut MaybeUninit<T>` until written; validate non-null pointers and lengths before `slice::from_raw_parts` (remember `from_raw_parts(null(), 0)` is STILL UB -- use `NonNull::dangling()` for zero-length slices!).
- **Manual `Send`/`Sync` audit:** Every `unsafe impl Send` / `unsafe impl Sync` must prove that moving or sharing the underlying raw pointer/handle across threads preserves aliasing and synchronization invariants (especially for C handles with thread-local state).

## 3. Miri & Tree Borrows Dynamic UB Detection

```bash
MIRIFLAGS="-Zmiri-tree-borrows -Zmiri-strict-provenance -Zmiri-symbolic-alignment-check" \
  cargo +nightly miri test
```
- **Stacked Borrows default vs. Tree Borrows (`-Zmiri-tree-borrows`):** **Stacked Borrows remains Miri's default** aliasing model; audit Stacked-only rejections first to confirm whether code relies on a legitimate Tree Borrows relaxation versus real aliasing UB, then prefer `-Zmiri-tree-borrows` (cuts false UB rejections by `-54%` vs Stacked Borrows, PLDI '25) while catching invalid pointer provenance, aliasing violations, uninitialized reads, misalignment, memory leaks, and C++20 weak-memory data races.
- **Miri isolation & FFI blind spot:**
  - Miri runs in deterministic isolation (blocking host FS/clock unless `-Zmiri-disable-isolation` is explicitly set) and **cannot interpret arbitrary C FFI calls**.
  - **Floor-guard `#[cfg_attr(miri, ignore)]`:** Wire `#[cfg_attr(miri, ignore)]` counts to `harness-gating`'s `scripts/floor-guard.mjs` if installed; otherwise audit every added `#[cfg_attr(miri, ignore)]` on PR diffs directly so authors do not silence real `unsafe` UB. Cover C-FFI integration paths with nightly `-Z sanitizer=address,leak` or C-side ASan/UBSan harnesses instead.

## 4. Kani Bounded Model Checking (`v0.68+`, `Apache-2.0 OR MIT`)

```bash
cargo kani --harness verify_parser_bounds
```
- Use `#[kani::proof]` (or `bolero-kani`) to exhaustively check `unsafe` pointer math, panic-freedom, overflow, and functional postconditions across *all* bit-exact inputs up to loop bound `N`.
- **CRITICAL UNWIND-ASSERTION TRAP:** A loop bound `#[kani::unwind(N)]` silently misses counterexamples at iteration `N+1` if unwinding assertions are skipped! Always require unwinding assertions to succeed (never pass `--no-unwinding-checks` or `--no-default-checks` to make a harness green).
- **Vacuous `kani::assume` trap:** Over-constrained or contradictory `kani::assume(...)` guards make every subsequent `assert!` pass vacuously. Check reachability / `cover!` assertions so the harness proves at least one valid execution path reaches the postcondition.

## 5. Deductive Verification (`Verus`, `Aeneas` -> `Lean 4`, `Creusot`)

Choose the verifier matching the code subset:
- **`Verus`** (`MIT`, Z3 SMT): unbounded proofs for low-level systems and `unsafe` Rust (kernels, hypervisors, concurrent state machines). Watch Z3 quantifier trigger timeouts.
- **`Aeneas`** (`Apache-2.0`, LLBC -> Lean 4 / Rocq): end-to-end proofs of pure safe Rust (crypto, codecs) checked by Lean's small trusted kernel. Does not cover raw-pointer aliasing or interior mutability.
- **`Creusot`** (`LGPL-2.1`, Why3 / Pearlite): safe Rust deductive proofs with prophecy variables (prefer over slow-release `Prusti`).

### Mandatory Soundness, Axiom & Negative-Control Audit
AI-generated proofs frequently pass verifiers (`> 92%`) while failing real spec binding (`~2%`!). Never accept a green proof run without completing all four checks:
1. **Zero unverified escapes:** Audit every `assume`, `admit()`, `external_body`, `#[verifier::external]`, and trusted bridge function in the diff.
2. **Kernel axiom check (Lean 4 / Aeneas):** Run `#print axioms <theorem_name>` and verify zero `sorryAx` or custom unsound axioms appear.
3. **Negative-control mutation test:** Perturb one real implementation condition (e.g., flip `i < len` to `i <= len` or drop a guard), re-run the verifier, and confirm it **rejects** the mutant -- proving the specification actually constrains the implementation.
4. **Entrypoint binding:** Confirm the verified function is the exact compiled production entrypoint, not a simplified duplicate copy.
