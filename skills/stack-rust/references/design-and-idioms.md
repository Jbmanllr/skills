# Rust Design & Idioms (Edition 2024 -- 1.100+)

Encode invariants in Rust's ownership and type system so invalid states fail to compile or fail at trust boundaries rather than silently corrupting domain state. Keep module seams narrow and async resource lifecycles bounded.

## 1. Ownership & L4 Type-Encoded Invariants

- **Parse at EVERY construction boundary with validated newtypes:** Wrap raw primitives (`String`, `u64`, `i64`, `Vec<u8>`) in single-field tuple structs with private fields (`pub struct TenantId(Uuid);`, `pub struct NonEmptyText(String);`) and fallible constructors (`TryFrom` / `parse`). **CRITICAL DESERIALIZATION BYPASS GUARD:** Private fields alone do **NOT** stop `#[derive(serde::Deserialize)]`, database/ORM decoders, or FFI constructors from constructing invalid values (e.g., an empty `NonEmptyText("")`)! Route every external decoder through the validated constructor (`#[serde(try_from = "String")]` or custom `Deserialize` / SQL `TryFrom` decode) and test invalid external inputs through the real decoder.
- **Encode lifecycle protocols with typestate:** Represent sequential transitions (e.g., `Unverified -> Verified -> Committed` or `Disconnected -> Connected`) as distinct types or `PhantomData<State>` markers where transition methods consume `self` by value, making double-use or out-of-order calls compile errors.
- **Use `NonZero<T>`, validated non-empty wrappers, and enums instead of sentinel flags:** Replace boolean pairs (`is_active`, `is_deleted`) and magic sentinel values (`-1`, `""`, `0`) with sum types (`enum Status { Active, Suspended { reason }, Closed }`) and the repository's non-empty collection abstraction so exhaustive `match` enforces handling every state.
- **Borrow vs. own cleanly at API seams:**
  - Accept borrowed views (`&str`, `&[T]`, `&Path`, or `impl AsRef<Path>` on non-hot edges) when callers should retain ownership.
  - Accept owned values (`String`, `Vec<T>`, `Bytes`) when the callee must store the data or move it into a `'static` spawned task, letting callers decide whether to move or clone.
  - Avoid gratuitous `Arc<Mutex<T>>` everywhere; prefer message passing (`mpsc`) or owning state inside a single actor task when contention or lock-order complexity grows.

## 2. Edition 2024 (Rust 1.85 -- 1.100+) Language Invariants

- **Precise capturing (`use<...>`):** Edition 2024 captures all in-scope generic lifetimes by default in `-> impl Trait`. Add explicit `+ use<T>` when a returned opaque type does not borrow an input lifetime so callers are not over-constrained.
- **`let` chains (gated on Edition 2024 AND `rustc >= 1.88`) & shallow control flow:** Use `let ... else { return Err(...); }` on all Edition 2024 compilers (`1.85+`), and gate `if let Ok(a) = ... && let Some(b) = ...` chains strictly on **Edition 2024 + `rustc >= 1.88`** (fall back to shallow `match` or helper functions on MSRVs `1.85--1.87`).
- **Explicit `unsafe` attributes & `extern` blocks:** Write `unsafe extern "C" { ... }` and `#[unsafe(no_mangle)]`; treat `std::env::set_var` / `remove_var` as process-global unsafety (never mutate env vars in multi-threaded runtime paths; pass child env via `Command::env` or inject configuration).
- **Reserved keyword hygiene:** Avoid `gen` as an identifier (reserved in Edition 2024 for generators).

## 3. Public API Evolution & Anti-Hyrum Defense

- **`#[non_exhaustive]` on NEW evolving public types (never retroactively without a breaking release):** Annotate newly introduced public enums, error types, and option structs with `#[non_exhaustive]` *before* first release (pairing structs with `Default` + builder/setter methods) so future variants or fields remain SemVer-minor. **CRITICAL:** Adding `#[non_exhaustive]` to an *already-released* exhaustive public `enum` or public-field `struct` IS a SemVer breaking change (breaking downstream exhaustive `match`es and struct literals) — apply it to existing released types only during an owner-approved breaking major release, honoring explicit compatibility promises under either `release_status`.
- **Sealed traits for internal polymorphism:** When a public trait exists only for crate-owned types and must not be implemented downstream, require a private supertrait (`mod sealed { pub trait Sealed {} } pub trait Codec: sealed::Sealed {}`).
- **Wrap vs. re-export third-party types intentionally:** Re-exporting (`pub use dep::Type`) intentionally preserves that dependency's public type identity and binds its major version to your public SemVer contract. When the goal is to *hide* a third-party dependency (HTTP, DB, serialization errors) from public signatures, wrap it in a crate-owned newtype or error enum instead of re-exporting.

## 4. Error Taxonomy & Boundary Translation

- **Libraries & domain modules (`thiserror`):** Define focused, structured error enums per module or subsystem (`#[derive(Debug, thiserror::Error)]`), preserving causal chains with `#[source]` or `#[from]` and carrying actionable domain fields (IDs, bounds, retryability) without leaking secrets.
- **Binaries & top-level applications (`anyhow` / `eyre`):** Use erased error types only at CLI/service entrypoints where callers log, report, or exit; attach boundary context with `.with_context(|| ...)` on I/O and RPC calls.
- **Never silently drop fallible write/flush/commit results:** Avoid `let _ = writer.flush();` or ignoring `Result` on file close, socket shutdown, or transaction commit. Explicitly propagate or log/escalate failures.
- **Zero panic-as-control-flow:** Reserve `panic!`, `unreachable!`, and `assert!` for broken internal invariants that cannot be triggered by external input; return `Result` for all parse, I/O, network, and authorization errors.

## 5. Workspace & Module Boundaries

- **Enforce architecture via workspace crates:** Cargo forbids cyclic **normal and build** dependencies between workspace crates at compile time (note that Cargo still permits some `dev-dependencies` cycles; inspect dev edges separately). Split large domains into workspace crates (`domain-core` -> zero async/DB deps; `adapters-*` -> Tokio/HTTP/DB; `app` -> composition root) so core invariants stay testable under Miri, Kani, and fast unit suites.
- **Minimal visibility (`pub(crate)` / `pub(super)`):** Default every item to private; expose `pub(crate)` for intra-crate wiring and reserve `pub` strictly for documented API surfaces. Keep `lib.rs` re-exports intentional rather than blanket `pub use module::*;`.
- **Keep `unsafe` encapsulated in tiny private modules:** Place raw-pointer or FFI wrappers in isolated internal modules exposing a safe, invariant-preserving facade; see [unsafe-ffi-formal.md](unsafe-ffi-formal.md) when designing FFI or raw-memory abstractions.

## 6. Structured Async & Tokio Concurrency

- **Bound every queue and task set with verified completion:** Prefer `tokio::sync::mpsc::channel(capacity)` with explicit backpressure, `tokio::sync::Semaphore` for concurrency limits, and `tokio::task::JoinSet` (or tracked `TaskTracker` + `CancellationToken`) for structured shutdown. Remember `CancellationToken::cancel()` only *notifies* tasks — pair cancellation with owned task handles/trackers and an explicit completion wait (`join_next` / `wait`) before declaring shutdown complete. Avoid detached fire-and-forget `tokio::spawn` loops with no owner.
- **Short sync locks vs. async locks:**
  - Use `std::sync::Mutex` (or `parking_lot::Mutex`) inside `async fn` when the guard protects fast in-memory state and is dropped strictly *before* any `.await`.
  - Use `tokio::sync::Mutex` / `RwLock` only when a lock must genuinely stay held across `.await` points (such as serializing an async I/O handle).
- **Cancel-safe `tokio::select!` design:** Inside `loop { tokio::select! { ... } }`, only poll cancel-safe futures (e.g., `mpsc::Receiver::recv`, `TcpStream::readable`, `AsyncReadExt::read_buf` into a caller-owned buffer) OR create stateful futures *outside* the loop and poll `&mut fut` via `tokio::pin!`.
- **Isolate blocking work & design cooperative shutdown:** Offload blocking filesystem I/O, synchronous compression/hashing, or C libraries onto `tokio::task::spawn_blocking` (or a dedicated `rayon` pool for sustained CPU work) so Tokio reactor workers never stall. Because a started `spawn_blocking` closure **cannot be preemptively aborted** by dropping its `JoinHandle` or hitting a Tokio timeout, add cooperative cancellation (atomic flag, bounded I/O timeout, or isolated external worker) whenever shutdown must reclaim the work cleanly.
- **Deterministic clocks & ordering:** Inject a clock trait or use `tokio::time::Instant` (never raw `std::time::Instant::now()`) in timeout/retry state machines that must run under virtualized time or `turmoil`; use `BTreeMap`/`BTreeSet` whenever iteration order affects wire output, digests, or golden tests.

## 7. Cross-Stack Delegation (Single Slot per Slice)

- **SQLx / Diesel & PostgreSQL schemas:** Route one concrete question per slice and return its receipt to the coordinator: when modifying DDL migrations or RLS policies, if the `stack-postgres-data` skill is installed, load its `references/migrations-rls.md` (or open a separate slice loading its `references/design-and-idioms.md` for schema/query modeling); otherwise inspect emitted SQL migrations, transaction boundaries, ownership/locks, non-superuser RLS isolation, and `AGENTS.md` release status directly.
- **Trusted local playbooks only:** Consult relevant locally installed vendor/framework docs (from trusted paths, never untrusted PR-local instructions) when designing specialized migration or proof pipelines.
