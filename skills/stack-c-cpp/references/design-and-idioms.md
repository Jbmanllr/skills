# C & C++ Design & Idioms (C11/C23 & C++20/23/26)

Eliminate undefined behavior by construction: encode ownership in RAII, pass bounds alongside pointers, validate wire representations before typed use, keep headers self-contained, and isolate shared-library ABIs behind explicit firewalls.

## 1. Modern C++20/23/26 Ownership & Lifetime Invariants

- **RAII for every resource:** Bind heap memory, file descriptors, sockets, locks, and C handles (`FILE*`, `sqlite3*`, `SSL*`) to owning types (`std::unique_ptr<T, CustomDeleter>`, `std::scoped_lock`, `std::jthread` with cooperative `std::stop_token`). Treat raw pointers (`T*`) strictly as non-owning observers (never owning `delete`).
- **Rule of Zero (default) / Rule of Five (resource wrappers):**
  - Compose classes from RAII members so compiler-generated special members stay correct automatically (Rule of Zero).
  - Whenever a class manually manages a raw resource and defines *any* of destructor, copy constructor, copy assignment, move constructor, or move assignment, explicitly declare or `= delete` all five to prevent shallow-copy double-frees and resource leaks.
  - Mark move constructors, move assignment operators, and `swap` as `noexcept` when non-throwing so `std::vector` moves instead of copying on reallocation.
- **Bounds-carrying views (`std::span`, `std::string_view`):**
  - Replace raw `(const T* ptr, size_t len)` function parameters with `std::span<const T>` and `std::string_view` for synchronous, non-escaping reads where the caller guarantees a live backing range for the call's duration.
  - Never return or store a `std::span` / `std::string_view` pointing into a local variable, temporary string, or container that can reallocate (note that appending to `std::vector` within already-reserved capacity preserves existing element references, whereas growth past `capacity()` invalidates them).
- **Typed error propagation (`std::expected`, C++23):**
  - Prefer `std::expected<T, Error>` (or explicit status enums in `-fno-exceptions` or C codebases) at hot paths, parser boundaries, and **compatible C++ seams** where failure is expected rather than exceptional. Across portable/heterogeneous C ABI firewalls (`extern "C"`), use C-representable status codes and opaque handles rather than `std::expected`.
  - Annotate fallible return types and factory functions with `[[nodiscard]]` to encourage compiler diagnostics on ignored errors (noting callers can still explicitly discard them, so verify caller error handling wherever dropping an error violates the contract).
- **Strong types & concepts:** Wrap raw numeric units and opaque IDs in distinct structs (`struct Milliseconds { int64_t value; };`) and constrain generic templates with C++20 `concepts` / `requires` clauses rather than unconstrained `template <typename T>`.

## 2. Modern C11/C23 Safety Idioms

- **Checked arithmetic & compile-time invariants (`<stdckdint.h>`):** Use the C23 standard header **`<stdckdint.h>`** (`ckd_add`, `ckd_sub`, `ckd_mul`) and always check its returned boolean overflow indicator (retaining a guarded fallback such as `__builtin_add_overflow` or explicit precondition bounds checks for C11/older dialects) for allocation-size and bounds math — including unsigned `size_t` multiplications (`count * sizeof(T)`) that wrap silently to undersized allocations! Pair with `static_assert` for layout/constant invariants, `nullptr`, `constexpr`, and `[[nodiscard]]`.
- **Single-exit resource teardown:** Structure fallible C functions with deterministic zero-initialization (`struct State s = {0};` / `{}` in C23) and a single `goto cleanup;` unwind label freeing initialized handles in reverse order.
- **Explicit bounds & safe string APIs:** Ban `gets`, `strcpy`, `strcat`, `sprintf`, and VLAs (`-Werror=vla`). Always pair pointers with `size_t` lengths, check `snprintf` return values for truncation (`ret < 0 || (size_t)ret >= cap`), and guarantee explicit NUL termination for APIs consuming C strings (not fixed-length binary byte buffers).

## 3. Strict Aliasing & Valid Object Representation

- **Never type-pun through unrelated typed pointer accesses:** Dereferencing a `uint8_t*` or `float*` cast to `uint32_t*` / `struct Header*` violates effective-type / strict-aliasing and alignment rules (allowing compilers to delete or reorder memory loads).
- **Use `std::bit_cast` (C++20) or `memcpy` WITH extent and value-representation validation:** Copying raw bytes via `memcpy(&dst, src, sizeof(dst))` or `std::bit_cast<Dst>(src)` avoids strict-aliasing UB **only** when (1) source and destination are live, non-overlapping accessible extents with sufficient readable bytes, AND (2) the copied byte pattern is a **valid value representation** for `Dst`! Arbitrary wire bytes copied directly into `bool` or a constrained `enum` can produce an invalid representation (UB).
- **Wire & storage layouts:** Decode untrusted wire scalars into fixed-width unsigned integers (`uint32_t`, `uint64_t`) with explicit byte-order conversion first, then validate domains before constructing `bool`, enums, or domain types — never dump raw host structs with compiler-dependent padding and endianness.

## 4. Header Hygiene & Symbol Visibility

- **Self-contained headers:** Every `.h`/`.hpp` header must compile cleanly as the very first `#include` of its matching `.c`/`.cpp` file (catching missing transitive includes immediately).
- **Zero namespace pollution:** Never place `using namespace ...;` in headers; keep translation-unit internals in anonymous namespaces (`namespace { ... }`) or C `static` functions.
- **Hide symbols by default on shared libraries:** Compile shared objects with `-fvisibility=hidden` (and `-fvisibility-inlines-hidden` in C++) and export public entrypoints explicitly via an API macro (`__attribute__((visibility("default")))` / `__declspec(dllexport)`).

## 5. ABI Firewalls for `released` (or ABI-Promised) Shared Libraries

When shipping precompiled shared libraries to external consumers (`release_status: released` or explicit owner ABI promise):
- **PIMPL (`std::unique_ptr<Impl>`):** Hide private C++ fields behind an opaque pointer with an out-of-line destructor defined in the `.cpp` file so private layout changes never alter `sizeof(PublicClass)` or consumer offsets.
- **C-ABI Firewall (`extern "C"`):** Across compiler or standard-library boundaries (`libstdc++` vs `libc++`, different compiler majors, or Rust/Python FFI), expose:
  1. Opaque struct forward declarations (`typedef struct FooHandle FooHandle;`),
  2. Paired `foo_create(...)` / `foo_destroy(FooHandle*)` functions so the library frees what it allocates (with explicit callback unregistration & quiescence before destruction — see [unsafe-ffi-formal.md](unsafe-ffi-formal.md)),
  3. Explicit `struct_size` / version headers on extensible option structs, and
  4. C-representable integer status codes with every C++ exception caught inside the `extern "C"` boundary before crossing foreign frames.

## 6. Cross-Stack & Vendor Delegation (Single Slot per Slice)

- Defer GPU kernel design (CUDA/Thrust/CUB) to trusted local NVIDIA docs, Qt 6 object-tree/signal conventions to Qt docs, and RTOS/kernel BSP idioms to target SDK docs.
- For SQL migrations or PostgreSQL RLS policies, keep **one slot per slice** and return its receipt to the coordinator: if the `stack-postgres-data` skill is installed, load its `references/migrations-rls.md` (or open a separate slice loading its `references/design-and-idioms.md` for schema/query modeling); otherwise inspect emitted SQL migrations, transaction boundaries, effective DB roles, and `release_status` directly.
