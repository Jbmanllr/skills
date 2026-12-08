# C & C++ Design & Idioms (C11/C23 & C++20/23/26)

Eliminate undefined behavior by construction: encode ownership in RAII, pass bounds alongside pointers, validate wire representations before typed use, keep headers self-contained, harden `libpq` clients, and isolate shared-library ABIs behind explicit firewalls.

## 1. Modern C++20/23/26 Ownership & Lifetime Invariants

- **RAII for every resource:** Bind heap memory, file descriptors, sockets, locks, and C handles (`FILE*`, `PGconn*`, `SSL*`) to owning types (`std::unique_ptr<T, CustomDeleter>`, `std::scoped_lock`, `std::jthread` with `std::stop_token`). Treat raw pointers (`T*`) strictly as non-owning observers.
- **Rule of Zero (default) / Rule of Five (resource wrappers):** Compose classes from RAII members by default; whenever manually defining *any* of destructor, copy/move constructor, or copy/move assignment, explicitly define or `= delete` all five, marking moves and `swap` `noexcept` where non-throwing.
- **Bounds-carrying views (`std::span`, `std::string_view`) & C++20 coroutine lifetime traps:**
  - Replace raw `(const T* ptr, size_t len)` parameters with `std::span<const T>` and `std::string_view` for synchronous, non-escaping reads over live ranges. **NEVER pass `std::string_view::data()` to C string APIs** — `string_view` is NOT guaranteed NUL-terminated!
  - Never return or store views into locals, temporaries, or reallocating containers (appending to `std::vector` within reserved `capacity()` preserves existing element references; growth invalidates them).
  - **C++20 coroutines:** Never pass reference parameters (`const std::string&`, `std::string_view`) or capture-bearing temporary lambdas across `co_await` — the coroutine frame outlives caller temporaries and closure objects! Pass owned values by value or bind an explicitly outliving owner.
- **Typed error propagation (`std::expected`, C++23) & strong types:** Prefer `std::expected<T, Error>` (or status enums under `-fno-exceptions`/C) at compatible C++ seams; use C status codes and opaque handles across `extern "C"` firewalls. Annotate fallible returns `[[nodiscard]]`, wrap units/IDs in distinct structs, and constrain templates with C++20 `concepts`.

## 2. Modern C11/C23 Safety Idioms

- **Checked arithmetic (`<stdckdint.h>` — `true` MEANS OVERFLOW!):** Use C23 **`<stdckdint.h>`** (`ckd_add`, `ckd_sub`, `ckd_mul` — remembering the polarity trap: **`ckd_*` returns `true` ON OVERFLOW and `false` on success!**) with a guarded C11 fallback (`__builtin_*_overflow` or explicit precondition bounds) for allocation-size and bounds math — including unsigned `size_t` multiplications (`count * sizeof(T)`). Pair with `static_assert`, `nullptr`, `constexpr`, and `[[nodiscard]]`.
- **Single-exit resource teardown (POSIX fd invalid-sentinel rule!):** Structure fallible C functions with a single `goto cleanup;` releasing acquired handles in reverse order — **CRITICAL POSIX TRAP:** zero-initializing a struct (`struct State s = {0};` / `{}`) sets `int fd = 0` (which is **standard input `STDIN_FILENO`**, NOT an invalid descriptor!). Initialize every resource to its API-defined invalid sentinel (`fd = -1`, `ptr = NULL`) or track acquisition explicitly before cleanup.
- **Explicit bounds & safe string APIs:** Ban `gets`, `strcpy`, `strcat`, `sprintf`, and VLAs (`-Werror=vla`). Pair pointers with `size_t` lengths, check `snprintf` returns (`ret < 0 || (size_t)ret >= cap`), and guarantee NUL termination on C string APIs.

## 3. Strict Aliasing, `bit_cast` vs. `memcpy`, & Pointer Provenance

- **Never type-pun through unrelated typed pointer accesses:** Casting `uint8_t*`/`float*` to `uint32_t*`/`struct Header*` and dereferencing violates effective-type / strict-aliasing and alignment rules.
- **Separate `std::bit_cast`, byte transport (`memcpy`), and object copying:**
  - **`std::bit_cast<Dst>(src)` (C++20):** Returns a new value (no destination buffer) and requires `sizeof(Dst) == sizeof(Src)` AND **both `Src` and `Dst` trivially copyable** AND a valid `Dst` value representation.
  - **`memcpy(&dst, src, n)`:** Requires live, non-overlapping accessible extents of size `>= n`. Reconstituting a C++ object's value from raw bytes requires **trivially copyable** types (copying bytes over a live owning C++ object duplicates/leaks its resource!). In C, copying raw representation bytes for later inspection via character types is distinct from reading through a non-character typed lvalue.
  - **Wire decoding & enums:** Decode untrusted wire scalars into fixed-width unsigned integers with explicit byte-order conversion before validating domains into `bool` or constrained enums (distinguishing invalid protocol values from valid unnamed values of a fixed-underlying C++ enum).
- **Cross-allocation pointer provenance (`PNVI-ae-udi`):** Even under `-fno-strict-aliasing`, forming or comparing pointers across distinct allocations (`&x + 1 == &y`) gets miscompiled by GCC/Clang. Keep pointer arithmetic strictly within its originating allocation.

## 4. Header Hygiene, Symbol Visibility & ELF Linking

- **Self-contained headers & zero namespace pollution:** Every `.h`/`.hpp` must compile as the first `#include` of its matching `.c`/`.cpp`. Never put `using namespace ...;` in headers; keep TU internals in anonymous namespaces or C `static`.
- **Symbol visibility & cross-DSO RTTI/exception trap:** Compile shared objects with `-fvisibility=hidden` (`-fvisibility-inlines-hidden` in C++) and export public entrypoints explicitly (`visibility("default")` / `__declspec(dllexport)`). **CRITICAL C++ TRAP:** hiding polymorphic base or exception `typeinfo` symbols breaks cross-DSO `catch` and `dynamic_cast` — export shared exception/RTTI base classes explicitly!
- **ELF linking hygiene:** Control exported ABI surface with GNU **`-Wl,--version-script`**, set an explicit **`DT_SONAME`**, verify `_GLIBCXX_USE_CXX11_ABI` consistency across linked C++ objects, **never** embed empty `RPATH` entries (`::` or leading/trailing `:` searches CWD!), and remember **`DT_RUNPATH` is non-transitive** (unlike legacy `DT_RPATH`).

## 5. ABI Firewalls for `released` (or ABI-Promised) Shared Libraries

- **PIMPL (`std::unique_ptr<Impl>`):** Hide private C++ fields behind an opaque pointer with an out-of-line destructor in `.cpp` so private implementation changes never alter `sizeof(PublicClass)` or consumer offsets.
- **C-ABI Firewall (`extern "C"`):** Remember memory-layout equality does **NOT** guarantee calling-convention equality (`__int128` `clang`/`gcc`, SysV `RAX:RDX` vs MSVC `RCX` 16B returns). Across compiler/stdlib/language boundaries, expose: (1) opaque struct forward declarations, (2) paired `foo_create`/`foo_destroy` (allocator symmetry + callback quiescence; return to coordinator for a separate Slot 5 slice [unsafe-ffi-formal.md](unsafe-ffi-formal.md)), (3) explicit `struct_size`/version headers, and (4) C integer status codes with every C++ exception caught inside the `extern "C"` boundary.

## 6. PostgreSQL `libpq` Client Contract & Cross-Stack Delegation (Single Slot per Slice)

- **Canonical PostgreSQL `libpq` client contract:** When honoring a `stack-postgres-data` delegated client receipt in this slice (never bounce back into `stack-postgres-data`), verify and return a client receipt bound to the same deployment covering:
  1. **TLS server identity:** `sslmode=verify-full` paired with trusted `sslrootcert` (never `require`/`prefer`/`disable` where MITM protection is promised),
  2. **Bounded pools & timeouts:** bounded connection pool caps plus explicit `connect_timeout`, `statement_timeout` (via `options=-c statement_timeout=...` or session setup), and `tcp_user_timeout` / keepalives,
  3. **PgBouncer transaction-pooling compatibility:** unnamed prepared statements (`PQexecParams` / empty statement name, no persistent `PQprepare` across transactions, no session-level `SET` or advisory locks), and
  4. **Deterministic teardown:** RAII wrappers calling `PQfinish(conn)` and `PQclear(res)` on every error, cancellation, and shutdown path.
- **Vendor SDK & cross-stack delegation (open a separate fresh slice and return a concise receipt to the coordinator — never bounce between sibling packs in one worker):** Defer CUDA/Qt 6/RTOS SDK details to trusted local SDK docs. Route PostgreSQL SQL/migration/RLS questions to `stack-postgres-data`'s `references/migrations-rls.md` or its `references/design-and-idioms.md` (else inspect emitted SQL directly), and route Rust FFI changes to `stack-rust`'s `references/unsafe-ffi-formal.md` (else inspect Rust `extern "C"` layouts directly).
