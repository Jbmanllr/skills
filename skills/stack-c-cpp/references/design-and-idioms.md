# C & C++ Design & Idioms (C11/C23 & C++20/23/26)

Eliminate undefined behavior by construction: encode ownership in RAII, pass bounds alongside pointers, keep headers self-contained, and isolate shared-library ABIs behind explicit firewalls.

## 1. Modern C++20/23/26 Ownership & Lifetime Invariants

- **RAII for every resource:** Bind heap memory, file descriptors, sockets, locks, and C handles (`FILE*`, `sqlite3*`, `SSL*`) to owning types (`std::unique_ptr<T, CustomDeleter>`, `std::scoped_lock`, `std::jthread` with cooperative `std::stop_token`). Treat raw pointers (`T*`) strictly as non-owning observers (never owning `delete`).
- **Rule of Zero (default) / Rule of Five (resource wrappers):**
  - Compose classes from RAII members so compiler-generated special members stay correct automatically (Rule of Zero).
  - Whenever a class manually manages a raw resource and defines *any* of destructor, copy constructor, copy assignment, move constructor, or move assignment, explicitly declare or `= delete` all five to prevent shallow-copy double-frees and resource leaks.
  - Mark move constructors, move assignment operators, and `swap` as `noexcept` when non-throwing so `std::vector` moves instead of copying on reallocation.
- **Bounds-carrying views (`std::span`, `std::string_view`):**
  - Replace raw `(const T* ptr, size_t len)` function parameters with `std::span<const T>` and `std::string_view` for synchronous, non-escaping reads.
  - Never return or store a `std::span` / `std::string_view` pointing into a local variable, temporary string, or container that can reallocate.
- **Typed error propagation (`std::expected`, C++23):**
  - Prefer `std::expected<T, Error>` (or explicit status enums in `-fno-exceptions` or C codebases) at hot paths, parser boundaries, and ABI seams where failure is expected rather than exceptional.
  - Annotate fallible return types and factory functions with `[[nodiscard]]` so callers cannot silently ignore errors.
- **Strong types & concepts:** Wrap raw numeric units and opaque IDs in distinct structs (`struct Milliseconds { int64_t value; };`) and constrain generic templates with C++20 `concepts` / `requires` clauses rather than unconstrained `template <typename T>`.

## 2. Modern C11/C23 Safety Idioms

- **Checked arithmetic & compile-time invariants:** Use C23 `<ckdint.h>` (`ckd_add`, `ckd_sub`, `ckd_mul`) or compiler overflow builtins (`__builtin_add_overflow`) for allocation size math, `static_assert` for layout/constant invariants, `nullptr`, `constexpr`, and `[[nodiscard]]`.
- **Single-exit resource teardown:** Structure fallible C functions with deterministic zero-initialization (`struct State s = {0};` / `{}` in C23) and a single `goto cleanup;` unwind label freeing initialized handles in reverse order.
- **Explicit bounds & safe string APIs:** Ban `gets`, `strcpy`, `strcat`, `sprintf`, and VLAs (`-Werror=vla`). Always pair pointers with `size_t` lengths, check `snprintf` return values for truncation (`ret < 0 || (size_t)ret >= cap`), and guarantee explicit NUL termination.

## 3. Strict Aliasing & Object Representation

- **Never type-pun through unrelated pointer casts:** Casting `uint8_t*` or `float*` to `uint32_t*` / `struct Header*` violates strict aliasing and alignment rules (allowing compilers to delete or reorder memory loads).
- **Use `std::bit_cast` (C++20) or `memcpy`:** Copy raw bytes into a trivially copyable target object with `memcpy(&dst, src, sizeof(dst))` or `std::bit_cast<Dst>(src)`. Both are standard-defined, alignment-safe, and lowered to register moves at `-O2`.
- **Wire & storage layouts:** Use fixed-width integers (`uint32_t`, `int64_t`) and explicit byte-order serialization rather than dumping raw host structs with compiler-dependent padding and endianness.

## 4. Header Hygiene & Symbol Visibility

- **Self-contained headers:** Every `.h`/`.hpp` header must compile cleanly as the very first `#include` of its matching `.c`/`.cpp` file (catching missing transitive includes immediately).
- **Zero namespace pollution:** Never place `using namespace ...;` in headers; keep translation-unit internals in anonymous namespaces (`namespace { ... }`) or C `static` functions.
- **Hide symbols by default on shared libraries:** Compile shared objects with `-fvisibility=hidden` (and `-fvisibility-inlines-hidden` in C++) and export public entrypoints explicitly via an API macro (`__attribute__((visibility("default")))` / `__declspec(dllexport)`).

## 5. ABI Firewalls for `released` Shared Libraries

When shipping precompiled shared libraries to external consumers (`release_status: released`):
- **PIMPL (`std::unique_ptr<Impl>`):** Hide private C++ fields behind an opaque pointer with an out-of-line destructor defined in the `.cpp` file so private layout changes never alter `sizeof(PublicClass)` or consumer offsets.
- **C-ABI Firewall (`extern "C"`):** Across compiler or standard-library boundaries (`libstdc++` vs `libc++`, different compiler majors, or Rust/Python FFI), expose:
  1. Opaque struct forward declarations (`typedef struct FooHandle FooHandle;`),
  2. Paired `foo_create(...)` / `foo_destroy(FooHandle*)` functions so the library frees what it allocates,
  3. Explicit `struct_size` / version headers on extensible option structs, and
  4. Integer error codes with every C++ exception caught inside the `extern "C"` boundary (never unwind C++ exceptions across C frames).

## 6. Cross-Stack & Vendor Delegation

- Defer GPU kernel design (CUDA/Thrust/CUB) to local NVIDIA docs, Qt 6 object-tree/signal conventions to Qt docs, and RTOS/kernel BSP idioms to target SDK docs.
- For SQL schemas, zero-downtime migrations, or PostgreSQL RLS policies, if the `stack-postgres-data` skill is installed, load its `references/design-and-idioms.md` and its `references/migrations-rls.md`.
