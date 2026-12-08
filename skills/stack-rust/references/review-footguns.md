# Rust Review Footguns & Anti-FP Calibration

Use this reference during code review (`evidence-review`) after applicable `V0` Cargo checks (or static-only untrusted-PR intake) finish. File only falsifiable findings backed by a concrete trigger path; check every candidate finding against the `"Valid Patterns — Do NOT Flag"` shield below.

## 1. High-Signal Falsifiable Rust & Tokio Bug Classes

### 1.1 Production Panics on Untrusted or Runtime Input (`Panic4R`)
- **Defect:** `.unwrap()`, `.expect()`, direct indexing (`slice[i]`, `map[&k]`), `split_at(n)`, UTF-8 byte slicing (`&s[..n]` panics if `n` lands inside a multi-byte UTF-8 codepoint), or unchecked division/modulo (`a / b` when `b == 0`) reachable from external input, network frames, config, or DB rows.
- **Proof check:** Trace caller input to the panicking expression; require `?`, `.get()`, `split_at_checked()`, `char_indices()`, or explicit `Result` validation.

### 1.2 Blocking Operations on Tokio Async Worker Threads
- **Defect:** Calling `std::fs::*`, `std::thread::sleep`, blocking DNS/HTTP, synchronous SQLite/Diesel queries, heavy crypto/compression, or long-held synchronous locks directly inside an `async fn` running on Tokio's runtime.
- **Impact:** Starves sibling tasks multiplexed onto that worker thread, causing tail-latency cliffs and heartbeat timeouts.
- **Fix:** Move to async equivalents or `tokio::task::spawn_blocking` (with cooperative cancellation where shutdown matters) or a dedicated `rayon` pool for sustained CPU bursts.

### 1.3 Holding Non-Async Lock or `RefCell` Guards Across `.await`
- **Defect:** A `std::sync::MutexGuard`, `RwLockGuard`, `parking_lot` guard, or `std::cell::Ref`/`RefMut` stays live across an `.await` suspension point (including implicit drops at block end *after* `.await`).
- **Impact:** Deadlocks the worker thread when another task on the same thread attempts to lock, breaks `Send`, or panics `RefCell` at runtime.
- **Fix:** Drop the guard explicitly in a tight lexical block `{ let v = guard.clone(); }` before `.await`, or switch to `tokio::sync::Mutex` if the lock must truly span I/O.

### 1.4 Non-Cancel-Safe Futures Dropped in `tokio::select!`
- **Defect:** Polling non-cancel-safe operations created *inside* a `loop { tokio::select! { ... } }` branch where partial progress is discarded on cancellation (e.g., `AsyncReadExt::read_exact` or `AsyncWriteExt::write_all` discarding already-transferred bytes and corrupting framed streams, or `Framed::send` dropping an owned unsent message before flush completes).
- **Proof check:** Name the exact cancelled future, the concrete lost message or corrupted framing state, and the competing branch that triggers drop.
- **Fix:** Use cancel-safe primitives (`recv`, `readable`, `read_buf` with a persistent buffer) or construct stateful futures outside the loop and poll `&mut fut` via `tokio::pin!`.

### 1.5 Unbounded Channels, Detached Tasks & Missing End-to-End Deadlines
- **Defect:** `mpsc::unbounded_channel()` fed by untrusted/unbounded ingress, untracked `tokio::spawn` without shutdown join/drain, or outbound HTTP/RPC/DB calls with no applicable deadline (neither local `tokio::time::timeout` nor an inherited client/pool/request deadline).
- **Proof check:** Trace actual ingress bounds, configured client/pool deadlines, and shutdown join behavior before filing; do not flag a call solely for lacking a local `tokio::time::timeout` when the client already enforces an end-to-end deadline.

### 1.6 Silent Integer Truncation & Overflow Policy Violations
- **Defect:** Narrowing casts (`len as u32`, `offset as usize`, `delta as i64`) that silently truncate or flip signs on reachable inputs, or unchecked arithmetic (`a + b`, `price * qty`, `a - b`) that panics or wraps modulo `2^n` depending on Cargo's `[profile.release]` `overflow-checks` setting.
- **Proof check:** Anchor findings in reachable operand ranges, target pointer width, and the configured Cargo profile.
- **Fix:** Use `TryFrom`/`try_into()` for conversions and `checked_*` with explicit error propagation for bounds, offsets, and financial/billing math (never recommend silent `saturating_*` when saturation alters monetary or domain semantics).

### 1.7 Oversized Async Future State Machines (`clippy::large_futures`)
- **Defect:** Deeply nested `async fn` calls holding large stack arrays or structs across `.await` inflate the generated `Future` enum past the thread/call-chain stack budget, risking stack overflows when polled or moved.
- **Proof check:** Verify a credible stack/call-chain budget rather than flagging isolated threshold warnings without call-stack evidence; fix cold or large sub-futures with `Box::pin(...)` or smaller locals live across `.await`.

### 1.8 Drop-Order Hazards & Silent Write/Flush Failures in `Drop`
- **Defect:** Struct fields drop in declaration order (a connection/memory-mapping field declared *before* a borrowed handle or guard drops first). Equally, relying solely on `Drop` to flush buffered files/sockets silently discards `EIO`/`ENOSPC` because `Drop::drop` cannot return `Result`.
- **Fix:** Document drop-order-sensitive fields explicitly, provide an explicit fallible `close()` / `flush()` method, and require `sync_all()` (plus parent directory sync for atomic renames) specifically when the contract promises crash durability (distinct from ordinary buffered flush).

### 1.9 Lock-Order Inversion & Non-Reentrant `RwLock` Deadlocks
- **Defect:** Acquiring locks `(A, B)` in one path and `(B, A)` in another, or calling a helper that acquires a write lock while the same task/thread already holds a read guard on a write-preferring `RwLock`.

### 1.10 Unsound `unsafe`, Raw-Pointer Aliasing, Deserializer Bypass & Manual `Send`/`Sync`
- **Defect:** `unsafe` blocks violating soundness preconditions (or missing an operation-specific `// SAFETY:` proof), manual `unsafe impl Send`/`Sync` without thread-safety proof, Rust panics/allocators/unvalidated enum tags crossing `extern "C"`, missing callback unregistration/quiescence before drop, or validated newtypes bypassed by `#[derive(Deserialize)]`.
- **Escalation:** Whenever a diff touches `unsafe`, FFI, custom atomics, or formal harnesses, run a dedicated fresh-context slice loading [unsafe-ffi-formal.md](unsafe-ffi-formal.md).

### 1.11 Unspecified `HashMap` Order Where Determinism Is Promised
- **Defect:** Iterating `std::collections::HashMap` / `HashSet` (whose iteration order is unspecified and seeded per map instance by default `RandomState`) into outputs where byte order is part of the contract — canonical hashes, signatures, golden snapshots, deterministic simulation, or order-sensitive wire formats.
- **Proof check:** Flag only when byte order, digest parity, or a consumer actually depends on key order (do not flag ordinary JSON objects whose consumers ignore key order). Fix with `BTreeMap`/`BTreeSet` or explicit key sorting.

### 1.12 `tokio::time::pause()` & `std::time::Instant` Mismatch
- **Defect:** Tests call `tokio::time::pause()` on a `#[tokio::test(flavor = "multi_thread")]` runtime (which panics) or production code reads `std::time::Instant::now()` instead of `tokio::time::Instant::now()` / an injected clock, bypassing virtualized time completely.

### 1.13 Feature-Gate & `#[cfg]` Combinatorial Breakage
- **Defect:** Code compiles under default features or `--all-features`, but breaks under `--no-default-features` or shipped/isolated feature combinations due to unguarded imports, dead-code warnings under `-D warnings`, or conflicting features.

### 1.14 Stale `#[allow(...)]` & Unaudited `#[cfg_attr(miri, ignore)]`
- **Defect:** Broad `#[allow(clippy::all)]`, unreasoned `#[allow]` masking real lints, or newly added/swapped `#[cfg_attr(miri, ignore)]` skipping `unsafe` or FFI tests without native sanitizer/N-1 consumer or prover evidence.

## 2. Valid Patterns — Do NOT Flag (Anti-FP Shield)

Do **not** file defects against these idiomatic, safe Rust patterns:

1. **`.unwrap()` / `.expect()` in tests and benchmarks:** Intentional panic-on-failure assertions inside `#[cfg(test)]` modules, `tests/` integration harnesses, or benchmark setup code.
2. **Short-scoped `std::sync::Mutex` inside `async fn`:** Locking `std::sync::Mutex` (or `parking_lot::Mutex`) inside an `async fn` when the guard is strictly scoped and dropped *before* any `.await` point.
3. **Proven single-threaded `unsafe { std::env::set_var(...) }` initialization (only when preconditions hold):** Exempt direct env mutation *only* with concrete evidence for the platform's safety precondition (e.g., proven single-threaded process startup on Unix before any runtime or library spawns a thread, noting Windows has a distinct contract). Process-per-test `cargo-nextest` isolation alone does **NOT** prove single-threaded execution inside a test — prefer `Command::env` or injected config.
4. **`#[non_exhaustive]` on NEW or already-`#[non_exhaustive]` public types:** Deliberate SemVer forward-compatibility protection on newly introduced public enums/structs (or authorized major breaking releases). **Do NOT waive** adding `#[non_exhaustive]` to an *already-released* exhaustive public `enum` or public-field `struct` — that IS a breaking change!
5. **Cheap `.clone()` on handles or cold paths:** Cloning `Arc`, `Bytes`, channel senders, small handles, or error-path strings outside a profiled hotspot or deterministic instruction regression.
6. **`#[expect(clippy::..., reason = "...")]` with a real justification:** Preferred replacement for `#[allow]` (note `unfulfilled_lint_expectations` warns by default and becomes a hard error when CI enables `deny` or `-D warnings`).

## 3. Cross-Stack Review Handoff (Single Slot per Slice)

When a Rust diff adds or modifies PostgreSQL DDL migrations, raw SQL / `sqlx` / Diesel queries, indexes, transactions, or RLS policies, route **one** concrete question per fresh slice and return its receipt to the coordinator: if the `stack-postgres-data` skill is installed, load its `references/migrations-rls.md` for DDL migrations/RLS policies (or open a separate slice loading its `references/review-footguns.md` for SQL query/transaction review); otherwise inspect emitted SQL migrations, query plans, effective DB roles, and `AGENTS.md` release status directly.
