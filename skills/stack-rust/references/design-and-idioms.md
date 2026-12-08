# Rust Design & Idioms (Edition 2024 -- 1.100+)

Encode invariants in Rust's ownership and type system so invalid states fail to compile or fail at trust boundaries rather than silently corrupting domain state. Keep module seams narrow, async lifecycles bounded, and DB clients hardened.

## 1. Ownership & L4 Type-Encoded Invariants

- **Parse at EVERY construction boundary with validated newtypes:** Wrap raw primitives (`String`, `u64`, `i64`, `Vec<u8>`) in single-field tuple structs with private fields (`pub struct TenantId(Uuid);`) and fallible constructors (`TryFrom` / `parse`). **CRITICAL DESERIALIZATION & ALLOCATION GUARDS:** Private fields do **NOT** stop `#[derive(serde::Deserialize)]`, SQL/ORM decoders, or FFI constructors from building invalid values — route every external decoder through the validated constructor (`#[serde(try_from = "...")]` / custom `Deserialize` / SQL `TryFrom`) and test invalid inputs through the real decoder. Enforce explicit ingress frame/body byte ceilings *before* buffering, plus format bounds (`bincode` size limit, `rkyv` alignment/`AlignedVec` + `bytecheck`, `flatbuffers` depth/table caps) so crafted inputs cannot trigger OOM DoS.
- **Encode lifecycle protocols with typestate:** Represent sequential transitions (`Unverified -> Verified -> Committed`) as distinct types or `PhantomData<State>` markers consuming `self` by value.
- **Use `NonZero<T>`, non-empty wrappers, and enums instead of sentinel flags:** Replace boolean pairs and magic sentinels (`-1`, `""`, `0`) with sum types so exhaustive `match` enforces every case.
- **Borrow vs. own cleanly at API seams:** Accept borrowed views (`&str`, `&[T]`, `&Path`) when callers retain ownership; accept owned values (`String`, `Vec<T>`, `Bytes`) when the callee stores or moves data into `'static` tasks. Prefer message passing (`mpsc`) or an owning actor task over gratuitous `Arc<Mutex<T>>`.

## 2. Edition 2024 (Rust 1.85 -- 1.100+) Language Invariants

- **Precise capturing (`use<...>`):** Edition 2024 captures all in-scope generic lifetimes by default in `-> impl Trait`; add `+ use<T>` when an opaque return does not borrow an input lifetime.
- **`let` chains & temporary drop-order shifts:** Use `let ... else` on all Edition 2024 compilers (`1.85+`); gate `if let ... && let ...` chains strictly on **Edition 2024 + `rustc >= 1.88`**. Audit Edition 2024's shortened temporary lifetimes in `if let` scrutinees and tail expressions (temporaries/guards drop **earlier** — before `else` in `if let` and before block-local variables in tail expressions).
- **Explicit `unsafe` attributes, `static_mut_refs`, & `env` safety:** Write `unsafe extern "C" { ... }` and `#[unsafe(no_mangle)]`; honor Edition 2024's deny-by-default `static_mut_refs` (prefer atomics/`OnceLock`/`Mutex` or raw `&raw mut`); treat `std::env::set_var` / `remove_var` as process-global unsafety (pass child env via `Command::env` or inject config). Avoid reserved keyword `gen`.

## 3. Public API Evolution & Anti-Hyrum Defense

- **`#[non_exhaustive]` on NEW evolving public types (and auto-trait caveat):** Annotate newly introduced public enums, errors, and option structs with `#[non_exhaustive]` before first release (pairing structs with `Default` + setters). **CRITICAL:** Adding `#[non_exhaustive]` to an *already-released* exhaustive `enum` or struct with no private fields IS a SemVer breaking change. Remember `#[non_exhaustive]` guards only exhaustive matching/construction — adding a field can still remove a promised **auto-trait** (`Send`, `Sync`, `Unpin`), so check auto-traits, representation, and behavior separately!
- **Sealed traits & intentional dependency wrapping:** Use a private supertrait (`sealed::Sealed`) for crate-only traits. Re-export third-party types (`pub use dep::Type`) only when intentionally binding their major version to your public SemVer contract; otherwise wrap them in crate-owned types.

## 4. Error Taxonomy, Drop Safety & Boundary Translation

- **Libraries (`thiserror`) vs. binaries (`anyhow` / `eyre`):** Use focused structured error enums (`#[source]`/`#[from]`) in library/domain modules without leaking secrets; restrict erased errors (`anyhow`) to CLI/service entrypoints with `.with_context(...)`.
- **Never panic in `Drop` or blindly unwrap `PoisonError`:** Panicking inside `Drop::drop` while already unwinding triggers an immediate double-panic process abort; log/record drop errors instead and provide an explicit fallible `close()`/`flush()` method (never ignore `Result` on flush/close/commit). Never call `PoisonError::into_inner()` blindly without auditing or restoring invariants corrupted by the panicking holder.
- **Zero panic-as-control-flow:** Reserve `panic!`/`unreachable!`/`assert!` for broken internal invariants unreachable from external input; return `Result` for parse, I/O, network, and authz errors.

## 5. Workspace & Module Boundaries

- **Enforce architecture via workspace crates:** Cargo forbids cyclic normal/build deps between crates (inspect `dev-dependencies` separately). Split pure `domain-core` (zero async/DB deps) from `adapters-*` and `app` so core logic stays verifiable under Miri, Kani, and fast unit suites.
- **Minimal visibility (`pub(crate)` / `pub(super)`):** Default every item to private; keep `lib.rs` re-exports intentional.
- **Encapsulate `unsafe` in tiny private modules:** When designing raw-pointer, custom-atomic, or FFI abstractions, return the question to the coordinator for a separate fresh Slot 5 slice ([unsafe-ffi-formal.md](unsafe-ffi-formal.md)), or finish this slice and open Slot 5 sequentially.

## 6. Structured Async & Tokio Concurrency

- **Verified Tokio shutdown sequence (`TaskTracker` / `JoinSet`) & `JoinHandle` drop semantics:**
  - Bound queues (`mpsc::channel(cap)`) and concurrency (`Semaphore`). Avoid detached fire-and-forget `tokio::spawn` loops.
  - **CRITICAL `JoinHandle` TRAP:** Dropping **ANY** `tokio::task::JoinHandle` (including via `tokio::time::timeout(d, handle)`) **detaches** the task to run orphaned in the background! Use explicit `.abort()`, `tokio_util::task::AbortOnDropHandle`, or `JoinSet` (plus draining) for async cancellation, and cooperative cancellation (atomic flag, bounded I/O timeout, or isolated worker) for started `spawn_blocking` closures (which cannot be preemptively aborted).
  - **CRITICAL `TaskTracker` / `JoinSet` SHUTDOWN SEQUENCE (`tokio-util`):** A newly created `TaskTracker` starts *open*, so awaiting `tracker.wait()` without closing hangs forever — and `tracker.close()` does NOT stop new spawns! Correct sequence: **(1) stop producers/admission -> (2) signal `CancellationToken::cancel()` -> (3) call `tracker.close()` -> (4) `tracker.wait().await`**. With `JoinSet`, loop `while let Some(res) = set.join_next().await { ... }` **until `None`** and handle task join/panic failures (one `join_next()` leaves other workers running!). Test shutdown with two workers finishing at different times.
- **Sync locks vs. async locks & contention:** Use `std::sync::Mutex` / `parking_lot::Mutex` in `async fn` when the guard protects fast in-memory state, drops strictly before `.await`, AND has low acquisition contention; use sharding, an owning actor task, or `tokio::sync::Mutex`/`RwLock` when the guard spans `.await` OR acquisition contention stalls workers.
- **Cancel-safe `tokio::select!`:** Poll only cancel-safe futures inside `loop { tokio::select! { ... } }` (`mpsc::Receiver::recv`, `TcpStream::readable`, `read_buf`) OR pin stateful futures outside the loop via `std::pin::pin!` / `tokio::pin!`. Note cancelling `mpsc::Sender::reserve` preserves the unsent value while dropping FIFO queue position (just like `tokio::sync::Mutex::lock`, `Semaphore::acquire`, `Notify::notified`) — retain the pending reservation across competing branches when admission fairness matters.
- **Deterministic clocks & ordering:** Inject a clock trait or use `tokio::time::Instant` (never raw `std::time::Instant::now()`) for virtual-time / `turmoil` state machines; use `BTreeMap`/`BTreeSet` whenever key order is contractual.

## 7. PostgreSQL Client Contract & Cross-Stack Delegation (Single Slot per Slice)

- **Canonical PostgreSQL DB-client contract (`sqlx` / `diesel` / `deadpool`):** When honoring a `stack-postgres-data` delegated client receipt in this slice (never bounce back into `stack-postgres-data`), verify and return a client receipt bound to the same deployment and driver/version covering:
  1. **TLS server identity:** `sqlx` `PgSslMode::VerifyFull` (`rustls` or native-tls) or `diesel` `libpq` `sslmode=verify-full` + `sslrootcert` (never `Prefer`/`Require` where MITM protection is promised),
  2. **Bounded pools & timeouts:** explicit `max_connections` / `r2d2` / `deadpool` cap matched to DB budget plus `acquire_timeout`, `idle_timeout`, `max_lifetime`, and `statement_timeout` (`sqlx` `PgConnectOptions::options([("statement_timeout", ...)])` for direct/session pooling; under PgBouncer transaction pooling use `SET LOCAL statement_timeout` or server-side `ALTER ROLE ... SET statement_timeout`, since PgBouncer rejects startup `options`),
  3. **PgBouncer transaction-pooling compatibility (driver-version aware!):** unless PgBouncer `>= 1.21` explicitly enables and verifies `max_prepared_statements > 0` across backend reassignment, ensure unnamed/non-persistent queries — on `sqlx 0.8.x`, `statement_cache_capacity(0)` alone still names persistent queries unless `.persistent(false)` is also used (`sqlx 0.9.1+` checks both persistence and cache capacity); map `diesel` to its own connection/pooler mode (no session-level `SET` or session advisory locks across transactions), and
  4. **Deterministic teardown:** explicit `pool.close().await` and connection/transaction drop safety on shutdown and cancellation paths.
- **SQL migrations / RLS delegation:** Open a separate fresh slice loading `stack-postgres-data`'s `references/migrations-rls.md` (DDL/RLS) or its `references/design-and-idioms.md` (schema/query modeling) and return a concise receipt to the coordinator (never bounce between sibling packs in one worker); otherwise inspect emitted SQL migrations, locks, non-superuser RLS roles, and `AGENTS.md` release status directly.
