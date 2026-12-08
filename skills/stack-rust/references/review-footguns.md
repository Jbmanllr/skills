# Rust Review Footguns & Anti-FP Calibration

Use this reference during code review (`evidence-review`) after applicable `V0` Cargo checks (or static-only untrusted-PR intake) finish. File only falsifiable findings backed by a concrete trigger path; check every candidate finding against the `"Valid Patterns — Do NOT Flag"` shield below.

## 1. High-Signal Falsifiable Rust & Tokio Bug Classes

### 1.1 Production Panics on Untrusted or Runtime Input (`Panic4R`)
- **Defect:** `.unwrap()`, `.expect()`, direct indexing (`slice[i]`, `map[&k]`), `split_at(n)`, UTF-8 byte slicing (`&s[..n]` panics mid-codepoint), or unchecked division/modulo (`a / b` when `b == 0`) reachable from external input, network frames, config, or DB rows.
- **Proof check:** Trace caller input to the panicking expression; require `?`, `.get()`, `split_at_checked()`, `char_indices()`, or explicit `Result` validation.

### 1.2 Blocking Operations on Tokio Async Worker Threads
- **Defect:** Calling `std::fs::*`, `std::thread::sleep`, blocking DNS/HTTP, synchronous SQLite/Diesel queries, heavy crypto/compression, or contended synchronous locks inside an `async fn` on Tokio's runtime.
- **Fix:** Move to async equivalents, `tokio::task::spawn_blocking` (with cooperative cancellation where shutdown matters), or a dedicated `rayon` pool for sustained CPU bursts.

### 1.3 Holding Non-Async Lock or `RefCell` Guards Across `.await`
- **Defect:** A `std::sync::MutexGuard`, `RwLockGuard`, `parking_lot` guard, or `Ref`/`RefMut` stays live across an `.await` (including implicit drops at block end *after* `.await`).
- **Fix:** Acquire and drop the guard inside a tight lexical block (`let v = { let guard = lock.lock()...; guard.clone() };`) or call explicit `drop(guard)` before `.await` (note putting only `guard.clone()` inside a block leaves an outer `guard` alive!), or switch to `tokio::sync::Mutex` / sharding / actor ownership when locks span I/O or contend heavily.

### 1.4 Non-Cancel-Safe Futures Dropped in `tokio::select!`
- **Defect:** Polling non-cancel-safe operations created *inside* a `loop { tokio::select! { ... } }` branch: e.g., `AsyncReadExt::read_exact` / `AsyncWriteExt::write_all` corrupting framed streams, `futures_util::sink::SinkExt::send` on `Framed` (cancellation during `poll_ready` drops the owned unsent item, while cancellation during `poll_flush` leaves an already-encoded item in `Framed`'s buffer and potentially half-flushed!), or losing FIFO fairness when cancelling `tokio::sync::Mutex::lock`, `Semaphore::acquire`, or `Notify::notified`.
- **Proof check:** Name the exact cancelled future, concrete lost/corrupted state or fairness hazard, and competing branch.
- **Fix:** Use cancel-safe primitives (`recv`, `readable`, `read_buf`; note `mpsc::Sender::reserve().await` preserves the unsent value but drops FIFO queue position on cancellation) or pin stateful futures outside the loop via `std::pin::pin!` / `tokio::pin!`.

### 1.5 Unbounded Channels, Detached `JoinHandle`s, Missing Deadlines & DB Client Misconfig
- **Defect:** `mpsc::unbounded_channel()` on untrusted ingress; detached `tokio::spawn` or dropped `JoinHandle` (dropping *any* Tokio `JoinHandle` — including via `tokio::time::timeout(d, handle)` — detaches the task!) without `.abort()`, `AbortOnDropHandle`, `JoinSet` drain-to-`None`, or `TaskTracker::close()` before `wait()`; outbound calls with no applicable deadline (neither local nor inherited client/pool deadline); or `sqlx`/`diesel` clients omitting verified TLS (`sqlx` `PgSslMode::VerifyFull` / `diesel` `libpq` `sslmode=verify-full`), pool caps, acquire/`statement_timeout` (`SET LOCAL`/`ALTER ROLE` behind PgBouncer), or PgBouncer prepared-statement compatibility (`statement_cache_capacity(0)` + `.persistent(false)` on `sqlx 0.8.x`, unless PgBouncer `>= 1.21` `max_prepared_statements > 0` is verified).
- **Proof check:** Trace actual ingress bounds, configured client/pool deadlines, and shutdown completion before filing.

### 1.6 Silent Integer Truncation & Overflow Policy Violations
- **Defect:** Narrowing casts (`len as u32`, `offset as usize`, `delta as i64`) silently truncating/flipping signs on reachable inputs, or unchecked arithmetic panicking/wrapping modulo `2^n` per `[profile.release]` `overflow-checks`.
- **Fix:** Anchor in reachable operand ranges and pointer width; use `TryFrom`/`try_into()` and `checked_*` with error propagation (never silent `saturating_*` when saturation alters monetary/domain semantics).

### 1.7 Oversized Async Future State Machines (`clippy::large_futures`)
- **Defect:** Deeply nested `async fn` calls holding large stack values across `.await` exceed credible call-stack budgets; fix cold/large sub-futures with `Box::pin(...)` or smaller live locals.

### 1.8 Drop-Order Hazards, `Drop` Panics, Poison Unwraps & Silent Flush Drops
- **Defect:** Struct fields drop in declaration order (connection/mapping declared before borrowed guard); panicking inside `Drop::drop` while unwinding causes an immediate double-panic process abort; blindly calling `PoisonError::into_inner()` exposes half-mutated invariants; relying solely on `Drop` to flush files/sockets discards `EIO`/`ENOSPC`.
- **Fix:** Document drop-order fields, keep `Drop` panic-free, audit invariants before poison recovery, expose fallible `close()`/`flush()`, and require `sync_all()` (+ parent dir sync on atomic rename) when crash durability is promised.

### 1.9 Lock-Order Inversion & Non-Reentrant `RwLock` Deadlocks
- **Defect:** Acquiring locks `(A, B)` vs `(B, A)` across paths; (a) calling blocking `write()` while holding a read guard on **any** non-reentrant `RwLock` on the same thread (self-deadlocks or panics per `std::sync::RwLock::write`; distinguish fallible `try_write`); OR (b) recursive **read→(concurrent queued writer)→read** on the same thread/task on a write-preferring `RwLock` (**`std::sync::RwLock`** on Linux/Windows/macOS futexes, `parking_lot::RwLock`, `tokio::sync::RwLock`).

### 1.10 Unsound `unsafe`, Deserializer Bypass, Wire Allocation DoS & Manual `Send`/`Sync`
- **Defect:** `unsafe` blocks violating preconditions, missing leak-safety (`mem::forget`/`Pin`), trusting safe trait impls in `unsafe` code, manual `unsafe impl Send`/`Sync` without bounds/proof, Rust panics/allocators/unvalidated enum tags crossing `extern "C"`, missing callback unregistration/quiescence before drop, validated newtypes bypassed by `#[derive(Deserialize)]`, or unbounded wire deserialization (`bincode` without size cap, `rkyv` without `bytecheck`, `flatbuffers` depth/table caps).
- **Escalation:** Whenever a diff touches `unsafe`, FFI, custom atomics, or formal harnesses, open a separate fresh-context slice loading [unsafe-ffi-formal.md](unsafe-ffi-formal.md).

### 1.11 Unspecified `HashMap` Order Where Determinism Is Promised
- **Defect:** Iterating `HashMap`/`HashSet` into outputs where byte order is contractual (hashes, signatures, golden snapshots, deterministic simulation). Flag only when order matters; fix with `BTreeMap`/`BTreeSet` or explicit sorting.

### 1.12 `tokio::time::pause()`, `block_in_place` & `std::time::Instant` Mismatch
- **Defect:** Calling `tokio::time::pause()` on `#[tokio::test(flavor = "multi_thread")]` (panics), calling `tokio::task::block_in_place` on `current_thread` runtimes (panics), or reading `std::time::Instant::now()` instead of `tokio::time::Instant::now()` / injected clock, bypassing virtualized time.

### 1.13 Feature-Gate, `#[cfg]` & Untrusted-PR Policy Bypass
- **Defect:** Code failing `--no-default-features` or shipped feature tuples, OR candidate PRs editing `Cargo.toml`/`clippy.toml`/`.cargo/config.toml` to weaken base lints or hijack Cargo execution.

### 1.14 Stale `#[allow(...)]` & Unaudited `#[cfg_attr(miri, ignore)]`
- **Defect:** Broad `#[allow(clippy::all)]`, unreasoned `#[allow]`, or added/swapped `#[cfg_attr(miri, ignore)]` silencing `unsafe`/FFI checks without native sanitizer/consumer or prover evidence.

## 2. Valid Patterns — Do NOT Flag (Anti-FP Shield)

Do **not** file defects against these idiomatic, safe Rust patterns:

1. **Intentional `.unwrap()` / `.expect()` in tests and benchmarks:** Explained assertion or setup panics inside `#[cfg(test)]`, `tests/`, or `benches/` (do NOT waive accidental panics while processing test input before the intended oracle executes).
2. **Low-contention, short-scoped `std::sync::Mutex` inside `async fn`:** Locking `std::sync::Mutex` / `parking_lot::Mutex` strictly before `.await` when **both** hold duration and acquisition contention have a credible bounded low-contention path.
3. **Proven single-threaded `unsafe { std::env::set_var(...) }` initialization:** Exempt only with concrete evidence for the platform's safety precondition (single-threaded Unix startup before any thread spawns; Windows has a distinct contract). Process-per-test `cargo-nextest` alone does NOT prove single-threaded execution inside a test.
4. **`#[non_exhaustive]` on NEW or already-`#[non_exhaustive]` public types:** Valid SemVer evolution on new types or approved major releases (do NOT waive adding `#[non_exhaustive]` to an already-released exhaustive public `enum` or struct with no private fields, and still verify auto-traits).
5. **Cheap `.clone()` on handles or cold paths:** Cloning `Arc`, `Bytes`, channel senders, or cold error strings outside a measured hotspot.
6. **`#[expect(clippy::..., reason = "...")]` with a real justification:** Preferred over `#[allow]` (promote `unfulfilled_lint_expectations` to `"deny"` in CI).

## 3. Cross-Stack Review Handoff (Single Slot per Slice)

Open a separate fresh slice and return a concise receipt to the coordinator (never bounce between sibling packs in one worker):

- **PostgreSQL / SQL / RLS:** Route SQL/DDL/RLS changes to `stack-postgres-data`'s `references/migrations-rls.md` (DDL/RLS) or its `references/review-footguns.md` (queries/transactions) in a separate slice; otherwise inspect emitted SQL, query plans, effective DB roles, and `AGENTS.md` release status directly. When honoring a `stack-postgres-data` delegated client receipt in this slice, verify driver-specific TLS (`sqlx` `PgSslMode::VerifyFull` / `diesel` `libpq` `sslmode=verify-full`), pool limits, acquire/`statement_timeout` (`SET LOCAL`/`ALTER ROLE` behind PgBouncer), PgBouncer prepared-statement compatibility, and teardown safety, returning a receipt bound to the same deployment without bouncing back.
