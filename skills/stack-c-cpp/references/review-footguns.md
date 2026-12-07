# C & C++ Review Footguns & Anti-FP Calibration

Use this reference during code review (`evidence-review`) after deterministic `V0` compiler and analyzer checks run. Report only falsifiable bugs with a concrete UB, lifetime, ABI, or concurrency trigger, and verify every candidate against the `"Valid Patterns — Do NOT Flag"` shield below.

## 1. Top Falsifiable C/C++ Bug Classes

### 1.1 Signed Integer Overflow & Invalid Bit Shifts
- **Defect:** Signed addition/multiplication overflow (`a + b`, `count * sizeof(T)`), `INT_MIN / -1`, shifting a negative value, or shifting by `>= bitwidth` (all UB in C/C++). Optimizing compilers legally delete subsequent overflow/bounds checks (`if (x + 1 < x)`).
- **Fix:** Check bounds before arithmetic, use `<ckdint.h>` / `__builtin_*_overflow`, or switch to unsigned modulo arithmetic when wraparound is intentional.

### 1.2 Strict Aliasing Violations & Unaligned Pointer Dereference
- **Defect:** Casting byte buffers (`uint8_t*`, `char*`) directly to typed pointers (`uint64_t*`, `struct Packet*`) or type-punning via `reinterpret_cast` across unrelated types.
- **Fix:** Require `memcpy(&val, buf, sizeof(val))` or C++20 `std::bit_cast`.

### 1.3 Dangling `std::string_view`, `std::span` & Escaped Reference Captures
- **Defect:** Returning `std::string_view` or `std::span` bound to a local variable or temporary (`std::string_view sv = build_string();`), holding views across `std::vector` growth, or capturing `[&]` in lambdas stored on thread pools/callbacks that outlive the stack frame.

### 1.4 Use-After-Move & Rule-of-Five Double-Free
- **Defect:** Dereferencing or reading a moved-from object (`bugprone-use-after-move`) without resetting/reassigning it first, or defining a custom destructor on a raw-handle class without deleting/defining copy and move operations (causing shallow-copy double-free).

### 1.5 Uninitialized Memory Reads & Struct Padding Leaks
- **Defect:** Reading uninitialized local scalars/members (UB), or hashing/`memcmp`-ing/writing raw structs containing uninitialized padding bytes across sockets, IPC, or files (info leak + non-deterministic comparisons).

### 1.6 Iterator, Pointer & Reference Invalidation During Mutation
- **Defect:** Calling `push_back`, `emplace_back`, `insert`, `rehash`, or `erase` on `std::vector`, `std::deque`, or `std::unordered_map` while holding live iterators, element references, or `std::span` slices into that container.

### 1.7 Implicit Narrowing, Sign-Compare & `size_t` Underflow
- **Defect:** Unsigned loop underflow (`for (size_t i = n - 1; i >= 0; --i)` never terminates), subtraction underflow (`if (len - hdr_len > limit)` wraps to huge positive when `len < hdr_len`), or narrowing `size_t` -> `int` truncating lengths/allocations.

### 1.8 UBSan Silent Exit-0 CI Trap
- **Defect:** CI compiles with `-fsanitize=undefined` while omitting **`-fno-sanitize-recover=all`** (or `UBSAN_OPTIONS=halt_on_error=1`). UBSan prints the UB error to stderr and exits `0`, turning broken PRs false-green!

### 1.9 Format Strings, Buffer Truncation & `strncpy` Non-Termination
- **Defect:** Passing untrusted strings as format arguments (`printf(user_msg)`), ignoring `snprintf` truncation returns (`>= sizeof(buf)`), or assuming `strncpy` NUL-terminates when source length `>= n`.

### 1.10 Weak-Memory Atomics Failing on ARM64 / RVWMO
- **Defect:** Publishing shared data via `memory_order_relaxed` stores/loads (or non-atomic `volatile` flags!) that happen to survive `x86-TSO` testing yet reorder on `ARM64` or `RVWMO` CPUs. Escalate to [unsafe-ffi-formal.md](unsafe-ffi-formal.md).

### 1.11 Unsynchronized Data Races & Lock-Order Inversions
- **Defect:** Concurrent unsynchronized read/write to shared memory (UB in C11/C++11 even on aligned machine words), acquiring multiple mutexes without `std::scoped_lock` / fixed lock order, or invoking callbacks/virtual methods while holding a lock.

### 1.12 Silent C++ Binary ABI Breaks (`Winters P1863R1`) in `released` Libs
- **Defect:** Inserting or reordering struct fields, adding/reordering virtual methods, changing enum underlying types, altering `noexcept` or template layout in a `released` shared library without running `abidiff` and a precompiled N-1 consumer check.

### 1.13 Exception Unwinding Across `extern "C"` or `noexcept`
- **Defect:** Allowing C++ exceptions to cross an `extern "C"` callback boundary (UB / stack corruption) or throwing inside a destructor or `noexcept` function (`std::terminate`).

### 1.14 `fsync()` Retry-After-`EIO` Durability Myth
- **Defect:** Catching `EIO` from `fsync()` and retrying `fsync()` expecting ext4 ordered mode or Linux page cache to persist the failed dirty pages. On Linux, the kernel clears dirty-page flags after the initial `EIO`, so a second `fsync()` returns `0` despite permanent data loss! Treat `fsync` `EIO` as fatal crash/recovery state, never a retryable transient.

## 2. Valid Patterns — Do NOT Flag (Anti-FP Shield)

Do **not** file defects against these standard-blessed, safe C/C++ patterns:

1. **`memcpy` into a trivially copyable object for type-punning:** The standard-compliant, strict-aliasing-safe idiom (GCC/Clang optimize it to a single register move).
2. **Unsigned integer wraparound in hashes, ring buffers, counters, or checksums:** Unsigned arithmetic is explicitly well-defined modulo `2^n` in C and C++ (unlike signed overflow).
3. **`std::move(x)` followed immediately by reassignment or destruction:** Assigning `x = new_val;`, calling `.clear()`, or letting `x` exit scope after moving is completely valid C++.
4. **`extern "C"` opaque pointer handles (`struct Foo;`):** Deliberate ABI firewall hiding C++ implementation layout behind a stable shared-library boundary.
5. **`static_cast<void>(expr)` or `[[maybe_unused]]`:** Intentional documentation of a discarded non-critical return value or conditionally compiled parameter.
6. **Non-escaping `std::span` / `std::string_view` parameters:** Passing views into synchronous helper functions that do not store or return them carries zero lifetime hazard.

## 3. High-Risk Escalation Trigger

When a diff modifies atomics/lock-free structures, `extern "C"` FFI or `released` `.so` ABI surfaces, constant-time crypto, or Frama-C/CBMC/ESBMC specs, run a dedicated fresh-context slice loading [unsafe-ffi-formal.md](unsafe-ffi-formal.md).
