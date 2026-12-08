# C & C++ Review Footguns & Anti-FP Calibration

Use this reference during code review (`evidence-review`) after applicable `V0` compiler and analyzer checks (or static-only untrusted-PR intake) finish. Report only falsifiable bugs with a concrete UB, lifetime, ABI, or concurrency trigger, and verify every candidate against the `"Valid Patterns — Do NOT Flag"` shield below.

## 1. Top Falsifiable C/C++ Bug Classes

### 1.1 Integer Overflow, Allocation Wraparound & Invalid Bit Shifts
- **Defect:**
  - Signed arithmetic overflow (`a + b`, `INT_MIN / -1`) is UB in C and C++, permitting compilers to delete subsequent overflow checks (`if (x + 1 < x)`).
  - Unsigned allocation-size wraparound (`count * sizeof(T)`, where `sizeof(T)` promotes to unsigned `size_t`): although well-defined modulo `2^n` rather than signed-overflow UB, unchecked wraparound produces an undersized allocation and immediate heap buffer overflow!
  - Invalid shifts: shifting by a negative count or by `>= bitwidth` is UB in all C/C++ dialects; shifting a negative *left operand* is UB in C and pre-C++20 (well-defined two's-complement in C++20 and newer — classify by promoted operand types and language dialect).
- **Fix:** Check bounds before arithmetic, use C23 **`<stdckdint.h>`** (`ckd_add`/`ckd_sub`/`ckd_mul`, checking the returned overflow flag) with a guarded C11 fallback (`__builtin_*_overflow`), and check allocation-size overflow regardless of signedness.

### 1.2 Strict Aliasing Violations & Unaligned Typed Dereference
- **Defect:** Performing an invalid typed access through a cast byte pointer (`uint8_t*`/`char*` accessed as `uint64_t*` or `struct Packet*`) or type-punning via `reinterpret_cast` across unrelated effective types (distinguish merely forming a pointer from executing an invalid typed load/store under the active C/C++ standard).
- **Fix:** Copy bytes via `memcpy(&val, buf, sizeof(val))` or C++20 `std::bit_cast` **after** checking readable extent bounds, explicit byte order, and valid destination value representation.

### 1.3 Dangling `std::string_view`, `std::span` & Escaped Reference Captures
- **Defect:** Returning `std::string_view` or `std::span` bound to a local variable or temporary (`std::string_view sv = build_string();`), holding views across container reallocation, or capturing `[&]` in lambdas stored on thread pools/callbacks that outlive the stack frame.

### 1.4 Use-After-Move Precondition Violations & Rule-of-Five Double-Free
- **Defect:** Calling an operation with a **precondition** on a moved-from object without first resetting/reassigning it (do NOT flag precondition-free checks like `unique_ptr == nullptr`, `empty()`, `clear()`, or destruction), or defining a custom destructor on a raw-handle class without deleting/defining copy and move operations (causing shallow-copy double-free).

### 1.5 Uninitialized Memory Reads & Struct Padding Leaks
- **Defect:** Reading uninitialized scalars/members (UB in C and pre-C++26 C++; C++26 defines *erroneous behavior* for certain uninitialized automatic variables — qualify by storage and dialect), or hashing/`memcmp`-ing/writing raw structs containing uninitialized padding bytes across sockets, IPC, or files (info leak + non-deterministic comparisons).

### 1.6 Iterator, Pointer & Reference Invalidation During Mutation
- **Defect:** Using a handle *after* a mutating operation that actually invalidates that handle kind: e.g., `std::vector` reallocation (`size() == capacity()`) invalidating pointers/references/iterators (note appends *within* reserved capacity preserve existing element references!), or `std::unordered_map::rehash`/`insert` invalidating **iterators** (note `unordered_map` rehash preserves pointers and references to existing elements!). Always verify both the exact handle type and a concrete invalidating use.

### 1.7 Implicit Narrowing, Sign-Compare & `size_t` Underflow
- **Defect:** Unsigned loop underflow (`for (size_t i = n - 1; i >= 0; --i)` never terminates), subtraction underflow (`if (len - hdr_len > limit)` wraps to huge positive when `len < hdr_len`), or narrowing `size_t` -> `int` truncating lengths/allocations.

### 1.8 UBSan Silent Exit-0 CI Trap (Effective Config Check)
- **Defect:** CI compiles with `-fsanitize=undefined` while neither `-fno-sanitize-recover=all` (with halting runtime) nor trap mode (`-fsanitize-trap=undefined`) is active, so triggered UB prints to stderr and exits `0` (see [testing-and-perf.md](testing-and-perf.md)).

### 1.9 Format Strings, Buffer Truncation & `strncpy` Non-Termination
- **Defect:** Passing untrusted strings as format arguments (`printf(user_msg)`), ignoring `snprintf` truncation returns (`>= sizeof(buf)`), or assuming `strncpy` NUL-terminates when source length `>= n`.

### 1.10 Unsynchronized Publication & Weak-Memory Atomics
- **Defect:** Publishing shared data via `memory_order_relaxed` stores/loads (or non-atomic `volatile` flags) without release/acquire synchronization. This is a C11/C++11 data-race / language-model defect on **every ISA** that `x86-TSO` often hides dynamically while `ARM64` and `RVWMO` expose visibly. Escalate to [unsafe-ffi-formal.md](unsafe-ffi-formal.md).

### 1.11 Unsynchronized Data Races & Lock-Order Inversions
- **Defect:** Concurrent unsynchronized read/write to shared memory (UB in C11/C++11 even on aligned machine words), acquiring multiple mutexes without `std::scoped_lock` / fixed lock order, or invoking callbacks/virtual methods while holding a lock.

### 1.12 Silent C++ Binary ABI Breaks in `released` (or ABI-Promised) Libs
- **Defect:** Inserting or reordering non-static struct/class fields, adding/reordering virtual methods, changing enum underlying types, or altering exported `noexcept` function types or inline/template layouts (see tradeoffs discussed in WG21 `P1863R1`, classifying each impact by exported symbol and target ABI) in a `released` shared library without running `abidiff` and a precompiled N-1 consumer check.

### 1.13 Exception Unwinding Across Foreign Frames or Escaping `noexcept`
- **Defect:** Allowing a C++ exception to cross a genuine **foreign/non-unwind ABI frame** (UB/stack corruption — note an `extern "C"` function compiled as C++ calling a C++ caller under matching unwind tables can still propagate, so verify the actual foreign boundary) or allowing an uncaught exception to **escape** a destructor or `noexcept` function (`std::terminate`; exceptions caught *inside* a `noexcept` function do not terminate).

### 1.14 `fsync()` Retry-After-`EIO` Durability Hazard
- **Defect:** Catching `EIO` from `fsync()` and treating a subsequent `fsync() == 0` as certifying that previously failed dirty pages were persisted. After an `EIO`, a retry may either fail again or return `0` without flushing the failed pages, leaving durability uncertain — treat `fsync` `EIO` via an explicit crash/recovery protocol rather than retry-to-acknowledge, and require parent-directory `fsync` whenever crash-durable replace-by-rename is promised.

## 2. Valid Patterns — Do NOT Flag (Anti-FP Shield)

Do **not** file defects against these standard-blessed, safe C/C++ patterns:

1. **Validated `memcpy` / `std::bit_cast` for type-punning:** Safe ONLY when source and destination are live, non-overlapping accessible extents of sufficient size AND the copied bytes form a **valid value representation** for the destination type (never waive unchecked wire-byte copies into `bool` or restricted enums).
2. **Intentional unsigned wraparound in hashes, ring buffers, counters, or checksums:** Unsigned arithmetic is explicitly well-defined modulo `2^n` (distinct from unchecked allocation-size wraparound).
3. **Valid moved-from checks & preserved container references:** Precondition-free queries on moved-from standard objects (`unique_ptr == nullptr`, `empty()`, `clear()`, reassignment, destruction), `std::unordered_map` element pointers/references held across `rehash`/`insert`, and `std::vector` element references held across appends strictly within reserved `capacity()`.
4. **`extern "C"` opaque pointer handles (`struct Foo;`):** Deliberate ABI firewall hiding C++ implementation layout behind a stable shared-library boundary.
5. **`static_cast<void>(expr)` or `[[maybe_unused]]`:** Intentional documentation of a discarded non-critical return value or conditionally compiled parameter.
6. **Non-escaping `std::span` / `std::string_view` over a live backing range:** Passing views into synchronous helpers that do not store or return them, provided the caller supplies a live, non-dangling range for the call's duration.

## 3. High-Risk Escalation Trigger

When a diff modifies atomics/lock-free structures, `extern "C"` FFI or `released` `.so` ABI surfaces, asynchronous callbacks, constant-time crypto, or Frama-C/CBMC/ESBMC specs, run a dedicated fresh-context slice loading [unsafe-ffi-formal.md](unsafe-ffi-formal.md).
