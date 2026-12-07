# Rust Review Footguns & Anti-FP Calibration

Use this reference during code review (`evidence-review`) after `V0` Cargo gates finish. File only falsifiable findings backed by a concrete trigger path; check every candidate finding against the `"Valid Patterns — Do NOT Flag"` shield below.

## 1. High-Signal Falsifiable Rust & Tokio Bug Classes

### 1.1 Production Panics on Untrusted or Runtime Input (`Panic4R`)
- **Defect:** `.unwrap()`, `.expect()`, direct indexing (`slice[i]`, `map[&k]`), `split_at(n)`, UTF-8 byte slicing (`&s[..n]` panics if `n` lands inside a multi-byte UTF-8 codepoint!), or unchecked division/modulo (`a / b` when `b == 0`) reachable from external input, network frames, config, or DB rows.
- **Proof check:** Trace caller input to the panicking expression; require `?`, `.get()`, `split_at_checked()`, `char_indices()`, or explicit `Result` validation.

### 1.2 Blocking Operations on Tokio Async Worker Threads
- **Defect:** Calling `std::fs::*`, `std::thread::sleep`, blocking DNS/HTTP, synchronous SQLite/Diesel queries, heavy crypto/compression, or long-held synchronous locks directly inside an `async fn` running on Tokio's runtime.
- **Impact:** Starves all sibling tasks multiplexed onto that worker thread, triggering tail-latency cliffs and heartbeat timeouts.
- **Fix:** Move to async equivalents or `tokio::task::spawn_blocking` (or a dedicated `rayon` pool for CPU-bound bursts).

### 1.3 Holding Non-Async Lock or `RefCell` Guards Across `.await`
- **Defect:** A `std::sync::MutexGuard`, `RwLockGuard`, `parking_lot` guard, or `std::cell::Ref`/`RefMut` stays live across an `.await` suspension point (including implicit drops at block end *after* `.await`!).
- **Impact:** Deadlocks the worker thread when another task on the same thread attempts to lock, breaks `Send`, or panics `RefCell` at runtime.
- **Fix:** Drop the guard explicitly in a tight lexical block `{ let v = guard.clone(); }` before `.await`, or switch to `tokio::sync::Mutex` if the lock must truly span I/O.

### 1.4 Non-Cancel-Safe Futures Dropped in `tokio::select!`
- **Defect:** Polling non-cancel-safe operations (such as `AsyncReadExt::read_exact`, `AsyncWriteExt::write_all`, `Framed::send`, or multi-step read-then-ack futures) created *inside* a `loop { tokio::select! { ... } }` branch.
- **Impact:** When another branch completes first, Tokio drops the in-flight future, silently discarding partially read bytes or corrupting framed protocols.
- **Fix:** Use cancel-safe primitives (`recv`, `readable`, `read_buf` with a persistent buffer) or construct the stateful future outside the loop and poll `&mut fut` via `tokio::pin!`.

### 1.5 Unbounded Channels, Detached Tasks & Missing I/O Timeouts
- **Defect:** `mpsc::unbounded_channel()` fed by network/queue ingress, untracked `tokio::spawn` inside request handlers, or outbound HTTP/RPC/DB calls lacking `tokio::time::timeout` and cancellation propagation.
- **Impact:** Slow downstream consumers exhaust RAM (`OOM`), and shutdown hangs or drops in-flight writes.

### 1.6 Silent Integer Truncation & Debug-vs-Release Overflow Divergence
- **Defect:** Narrowing casts (`len as u32`, `offset as usize`, `delta as i64`) silently truncate or flip signs; arithmetic (`a + b`, `price * qty`, `a - b`) panics in debug builds yet silently wraps modulo `2^n` in `--release`!
- **Fix:** Use `TryFrom` / `try_into()` for conversions and `checked_*` / `saturating_*` for bounds, offsets, pagination, and financial math.

### 1.7 Oversized Async Future State Machines (`clippy::large_futures`)
- **Defect:** Deeply nested `async fn` calls holding large stack arrays or structs across `.await` inflate the generated `Future` enum to tens of kilobytes, causing stack overflows when polled or moved.
- **Fix:** Box cold or large sub-futures (`Box::pin(...)`) or shrink locals live across `.await`.

### 1.8 Drop-Order Hazards & Silent Write/Flush Failures in `Drop`
- **Defect:** Struct fields drop in declaration order (a connection/memory-mapping field declared *before* a borrowed handle or guard drops first!). Equally, relying solely on `Drop` to flush buffered files/sockets silently discards `EIO`/`ENOSPC` because `Drop::drop` cannot return `Result`.
- **Fix:** Document drop-order-sensitive fields explicitly and provide an explicit fallible `close()` / `flush()` + `sync_all()` method.

### 1.9 Lock-Order Inversion & Non-Reentrant `RwLock` Deadlocks
- **Defect:** Acquiring locks `(A, B)` in one path and `(B, A)` in another, or calling a helper that acquires a write lock while the same task/thread already holds a read guard on a write-preferring `RwLock`.

### 1.10 Unsound `unsafe`, Raw-Pointer Aliasing & Manual `Send`/`Sync`
- **Defect:** `unsafe` blocks missing a sound `// SAFETY:` proof, manual `unsafe impl Send`/`Sync` on raw-pointer types without thread-safety proof, or Rust panics/allocators crossing `extern "C"` boundaries.
- **Escalation:** Whenever a diff touches `unsafe`, FFI, custom atomics, or formal harnesses, run a dedicated fresh-context slice loading [unsafe-ffi-formal.md](unsafe-ffi-formal.md).

### 1.11 Non-Deterministic `HashMap` Order in Outputs, Digests or Tests
- **Defect:** Iterating `std::collections::HashMap` / `HashSet` (randomized per-process SipHash) directly into serialized JSON/wire bytes, canonical hashes, snapshots, or golden outputs causes flaky tests and broken digest parity.
- **Fix:** Use `BTreeMap` / `BTreeSet` or sort keys explicitly before serializing.

### 1.12 `tokio::time::pause()` & `std::time::Instant` Mismatch
- **Defect:** Tests call `tokio::time::pause()` on a `#[tokio::test(flavor = "multi_thread")]` runtime (which panics!) or production code reads `std::time::Instant::now()` instead of `tokio::time::Instant::now()` / an injected clock, bypassing virtualized time completely.

### 1.13 Feature-Gate & `#[cfg]` Combinatorial Breakage
- **Defect:** Code compiles under default features or `--all-features`, but breaks under `--no-default-features` or isolated feature flags due to unguarded imports, dead-code warnings under `-D warnings`, or conflicting mutually exclusive features.

### 1.14 Stale `#[allow(...)]` & Unaudited `#[cfg_attr(miri, ignore)]`
- **Defect:** Broad `#[allow(clippy::all)]`, unreasoned `#[allow]` masking real lints, or newly added `#[cfg_attr(miri, ignore)]` skipping `unsafe` tests without an alternative sanitizer/Kani proof.

## 2. Valid Patterns — Do NOT Flag (Anti-FP Shield)

Do **not** file defects against these idiomatic, safe Rust patterns:

1. **`.unwrap()` / `.expect()` in tests and benchmarks:** Intentional panic-on-failure assertions inside `#[cfg(test)]` modules, `tests/` integration harnesses, or benchmark setup code.
2. **Short-scoped `std::sync::Mutex` inside `async fn`:** Locking `std::sync::Mutex` (or `parking_lot::Mutex`) inside an `async fn` when the guard is strictly scoped and dropped *before* any `.await` point (Tokio's own recommended pattern for brief in-memory critical sections).
3. **Edition 2024 `unsafe { std::env::set_var(...) }` in isolated `nextest` tests:** Single-threaded test setup guarded by process-per-test `cargo-nextest` isolation (Edition 2024 marked `set_var`/`remove_var` `unsafe`, not inherently buggy inside an isolated test process).
4. **`#[non_exhaustive]` on currently small public enums/structs:** Deliberate SemVer forward-compatibility protection on public library APIs, even when only 2--3 variants exist today.
5. **Cheap `.clone()` on handles or cold paths:** Cloning `Arc`, `Bytes`, channel senders, small handles, or error-path strings outside a profiled hotspot or `gungraun` regression.
6. **`#[expect(clippy::..., reason = "...")]` with a real justification:** Preferred modern replacement for `#[allow]` because `rustc` automatically errors if the suppression stops matching.

## 3. Cross-Stack Review Handoff

When a Rust diff adds or modifies PostgreSQL DDL migrations, raw SQL / `sqlx` / Diesel queries, indexes, transactions, or RLS policies, check whether the `stack-postgres-data` skill is installed and load its `references/review-footguns.md` and its `references/migrations-rls.md` in a separate fresh slice; otherwise inspect emitted SQL migrations, query plans, and `AGENTS.md` release status directly.
