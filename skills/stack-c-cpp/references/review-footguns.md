# C & C++ Review Footguns & Anti-FP Calibration

Use this reference during code review (`evidence-review`) after applicable `V0` compiler and analyzer checks (or static-only untrusted-PR intake) finish. Report only falsifiable bugs with a concrete UB, lifetime, ABI, or concurrency trigger, and verify every candidate against the `"Valid Patterns — Do NOT Flag"` shield below.

## 1. Top Falsifiable C/C++ Bug Classes

### 1.1 Integer Overflow, Allocation Wraparound & Bit Shifts (`<<` vs. `>>`)
- **Defect:**
  - Signed arithmetic overflow (`a + b`, `INT_MIN / -1`) is UB in C and C++, letting compilers elide overflow checks (`if (x + 1 < x)`).
  - Unsigned allocation-size wraparound (`count * sizeof(T)` promoted to `size_t`) underallocates silently — report the size-contract defect, and identify a concrete subsequent out-of-range access before claiming a heap buffer overflow.
  - **Bit shifts — split `<<` and `>>` explicitly:** Shifting by `< 0` or `>= promoted bitwidth` is UB in all C/C++ dialects. **Left-shifting (`<<`)** a negative left operand OR overflowing a positive signed `<<` (`1 << 31` in C11/C23; `2 << 31` in C++14/17) is **UB** in C / pre-C++20 (defined two's-complement in C++20+). **Right-shifting (`>>`)** a negative value with `0 <= k < width` is **implementation-defined** in C11/C23 §6.5.7p5 and pre-C++20 (arithmetic shift in C++20+), **NOT UB**!
- **Fix:** Use C23 **`<stdckdint.h>`** (`ckd_add`/`ckd_sub`/`ckd_mul` — returns **`true` on overflow!**) with a guarded C11 fallback (`__builtin_*_overflow`), checking allocation math regardless of signedness.

### 1.2 Strict Aliasing, Invalid Object Copy & Pointer Provenance
- **Defect:** Invalid typed dereference through a cast byte pointer (`uint8_t*` -> `uint64_t*`/`struct Packet*`), bytewise `memcpy` overwriting a live non-trivially-copyable owning C++ object, unchecked wire bytes copied into `bool` or restricted enums, or cross-allocation pointer provenance comparisons (`&x + 1 == &y`) miscompiled even under `-fno-strict-aliasing`.
- **Fix:** Use `std::bit_cast` (equal size, both trivially copyable) or `memcpy` (live non-overlapping extents, trivially copyable for C++ object reconstitution) after validating extent, byte order, and destination value representation.

### 1.3 Dangling Views, `string_view::data()`, & C++20 Coroutine Captures
- **Defect:** Returning/storing `std::string_view`/`std::span` into locals, temporaries, or reallocating containers; passing non-NUL-terminated **`std::string_view::data()`** to C string APIs; capturing `[&]` in escaping lambdas; or passing reference params / temporary-lambda captures into **C++20 coroutines across `co_await`**.

### 1.4 Use-After-Move Precondition Violations, Rule-of-Five & POSIX `fd = 0`
- **Defect:** Calling an operation whose **specific precondition fails** on a moved-from object (proof required — e.g., checking `!v.empty()` makes `v.front()` valid even without reassignment!), defining a custom destructor on a raw-handle class without managing copy/move (double-free), or zero-initializing a POSIX `int fd` struct (`{0}` closes `stdin` on early cleanup instead of sentinel `-1`).

### 1.5 Uninitialized Memory Reads, MSan Blinding & Struct Padding Leaks
- **Defect:** Reading uninitialized scalars/members (UB in C and pre-C++26; C++26 defines *erroneous behavior* for certain uninitialized automatics), inheriting `-ftrivial-auto-var-init=zero|pattern` into an MSan preset (silently blinding MSan!), or hashing/`memcmp`/writing raw structs containing uninitialized padding bytes.

### 1.6 Iterator, Pointer & Reference Invalidation During Mutation
- **Defect:** Using a handle *after* an operation that invalidates that exact handle kind: e.g., `std::vector` reallocation past `capacity()` (appends within capacity preserve element references) or `std::unordered_map::rehash`/`insert` invalidating **iterators** (while preserving element pointers/references).

### 1.7 Implicit Narrowing, Sign-Compare & `size_t` Underflow
- **Defect:** Unsigned loop underflow (`for (size_t i = n - 1; i >= 0; --i)`), subtraction underflow (`len - hdr_len > limit` when `len < hdr_len`), or narrowing `size_t` -> `int`.

### 1.8 UBSan Silent Exit-0 CI Trap (Effective Config Check)
- **Defect:** A selected UBSan check prints to stderr and exits `0` when it should fail CI. Accept any verified fatal configuration (`-fno-sanitize-recover=all` or per-check no-recovery + halting runtime, trap mode `-fsanitize-trap=undefined`, or checks fatal by default) verified on affected TUs with a smoke check.

### 1.9 Format Strings, Buffer Truncation & `strncpy` Non-Termination
- **Defect:** Untrusted format strings (`printf(user_msg)`), ignored `snprintf` truncation (`ret < 0 || (size_t)ret >= sizeof(buf)`), or assuming `strncpy` NUL-terminates when source length `>= n`.

### 1.10 Unsynchronized Publication, Weak-Memory Atomics & Adjacent Bit-Fields
- **Defect:** Publishing shared non-atomic data via `memory_order_relaxed` (or `volatile`) without release/acquire happens-before (language data race on every ISA; `x86-TSO` hides what `ARM64`/`RVWMO` exposes), an all-atomic algorithm permitting an outcome that violates its contract (note a mutex can independently synchronize payload accesses), or concurrent writes to **adjacent struct bit-fields** without a `: 0` separator (UB data race). Escalate to a separate fresh Slot 5 slice ([unsafe-ffi-formal.md](unsafe-ffi-formal.md)).

### 1.11 Data Races, Lock-Order Inversions, Spinlocks & ARMv8 LL/SC
- **Defect:** Conflicting concurrent accesses where at least one is non-atomic with no happens-before relation; a reachable multi-mutex wait cycle or lock-re-entrancy violation (credit `std::lock` + adopted guards alongside `std::scoped_lock`, and do not blanket-flag bounded non-reentrant callbacks under lock without a deadlock/re-entrancy trigger); user-space spinlocks collapsing under preemptive lock-holder preemption (LHP); or ARMv8.0 LL/SC livelock missing `-moutline-atomics`/`+lse`.

### 1.12 Silent Binary ABI Breaks & ELF Visibility / Linking Traps
- **Defect:** Changing layout, vtables, enum widths, calling conventions (`__int128`, SysV vs MSVC 16B returns), or inline/template layouts on types **reachable from the supported binary interface** in a `released`/ABI-promised library without Slot 5 ABI + predecessor consumer checks; hiding cross-DSO exception/polymorphic `typeinfo` under `-fvisibility=hidden`; missing `-Wl,--version-script` or `DT_SONAME`; `_GLIBCXX_USE_CXX11_ABI` mismatch; empty `RPATH` CWD search; or relying on non-transitive `DT_RUNPATH`.

### 1.13 Exception Unwinding Across Foreign Frames or Termination Boundaries
- **Defect:** C++ exception crossing a genuine foreign/non-unwind ABI frame, or an uncaught exception escaping a `noexcept` boundary, occurring during active unwinding (double exception), or escaping static/thread-local destruction (`std::terminate` — note a `noexcept(false)` automatic destructor can legally propagate to a surrounding handler on ordinary scope exit!).

### 1.14 Crash Durability (`fsync` `EIO`, `F_FULLFSYNC`, `sync_file_range`) & `libpq` Misconfig
- **Defect:** Treating `fsync() == 0` after a prior `EIO` as certifying earlier dirty pages persisted (`ext4`/`XFS` crash-restart phantom page cache can keep failed pages readable in memory while failing disk persistence — require crash/recovery handling + parent-dir `fsync` on atomic rename); relying on plain `fsync` instead of **`F_FULLFSYNC`** on macOS; treating **`sync_file_range(2)`** as crash-durable (it does not flush metadata/device caches); or configuring `libpq` without `sslmode=verify-full`, `connect_timeout`/`statement_timeout`, PgBouncer-safe unnamed statements, or `PQfinish` cleanup.

## 2. Valid Patterns — Do NOT Flag (Anti-FP Shield)

Do **not** file defects against these standard-blessed, safe C/C++ patterns:

1. **Signed negative right shift (`x >> k`, `0 <= k < width`) in C11/C23 / pre-C++20:** **Implementation-defined**, NOT UB (arithmetic shift in C++20+); flag only if the codebase requires portable exact bit behavior without checking implementation semantics.
2. **Validated `std::bit_cast` / `memcpy` & fixed-underlying unnamed enums:** Safe `bit_cast` (equal size, both trivially copyable) or `memcpy` (live non-overlapping extents, trivially copyable for C++ value reconstitution) with valid destination value representation; fixed-underlying C++ enums may validly hold unnamed representable values (separate protocol-domain rejection from representation UB).
3. **Intentional unsigned wraparound in hashes, ring buffers, counters, or checksums:** Well-defined modulo `2^n` (distinct from unchecked allocation wraparound).
4. **Precondition-satisfied moved-from checks, preserved container references & `std::lock`:** Precondition-free queries (`empty()`, `clear()`, `unique_ptr == nullptr`, destruction), moved-from calls guarded by an explicit precondition check (`if (!v.empty()) v.front()`), `unordered_map` pointers/references across `rehash`, `vector` references within `capacity()`, and `std::lock` + `adopt_lock` guards.
5. **Opaque PIMPL-only private layout reorderings & `extern "C"` opaque handles:** Reordering fields of a TU-private implementation class unreachable from the public binary interface does not break consumer ABI.
6. **`static_cast<void>(expr)` / `[[maybe_unused]]` & non-escaping live views:** Intentional discard annotations and synchronous `std::span`/`std::string_view` over live ranges.

## 3. High-Risk Escalation Trigger

When a diff modifies atomics/lock-free structures, `extern "C"` FFI or ABI-promised shared libraries, asynchronous callbacks, constant-time crypto, or Frama-C/CBMC/ESBMC specs, open a separate fresh-context slice loading [unsafe-ffi-formal.md](unsafe-ffi-formal.md) and return a concise receipt to the coordinator.
