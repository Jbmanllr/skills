# Go Review Footguns & Anti-FP Calibration

Use this reference inside a fresh-context review slice (`evidence-review`). Report only concrete, code-anchored defects that survive the `"Valid Patterns — Do NOT Flag"` shield below.

## 1. High-Precision Falsifiable Bug Classes

1. **Goroutine Leaks on Unbuffered Channels & Ignored Cancellation:**
   - *Failure mode:* A child goroutine blocks forever sending on an unbuffered channel when a reachable early-exit or `ctx.Done()` path allows the receiver to stop reading, leaking goroutines and pinned memory indefinitely.
   - *Check:* Verify a reachable abandoned-receive path exists before flagging (a receiver guaranteed to consume its single send does not leak); where early exit is possible, require a buffered channel sized for the send or a `select` arm on `<-ctx.Done()` plus a bounded join (`errgroup`/`WaitGroup`).
2. **Typed-Nil Error Interface Trap:**
   - *Failure mode:* Returning a concrete error pointer that can be `nil` (`var e *MyErr = nil; return e`) through an `error` return signature yields a non-nil interface (`err != nil` is `true`), triggering failure branches on success paths.
   - *Check:* Flag only when the concrete error pointer can actually be `nil` (do not flag `return &MyErr{...}`, which is unconditionally non-nil); require untyped `return nil` or an explicit `if e == nil { return nil }`.
3. **Direct `==` Comparison on Wrapped Errors:**
   - *Failure mode:* `err == sql.ErrNoRows` or `err == context.Canceled` silently evaluates to `false` once any layer wraps the error with `%w`.
   - *Check:* Require `errors.Is(err, target)` for sentinels and `errors.As(err, &target)` for structured error types.
4. **Silently Swallowed Errors (`if err != nil {}`):**
   - *Failure mode:* Empty error branches pass `errcheck` while discarding I/O, marshal, or state-mutation failures silently.
   - *Check:* Flag empty or comment-only error checks lacking justified recovery, propagation, or telemetry.
5. **Unbounded HTTP Server/Client Paths, Missing Body Caps & Public `pprof`:**
   - *Failure mode:* Bare `http.ListenAndServe`, outbound HTTP calls with neither client/transport timeouts nor per-request context deadlines, decoding untrusted `r.Body` without `http.MaxBytesReader`, or exposing `_ "net/http/pprof"` on a public handler/mux enables slowloris/OOM DoS and heap/symbol disclosure.
   - *Check:* Trace the actual `http.Server`, request context deadlines, streaming contract, and route exposure before flagging (a configured `&http.Server{}` with explicit timeouts can safely use a mux, and streaming clients should bound requests via context deadlines rather than a short global `Client.Timeout`). Require `ReadHeaderTimeout`, `http.MaxBytesReader`, bounded outbound calls, and loopback-only pprof routing.
6. **Unclosed `http.Response.Body` & Missing Ownership Transfer:**
   - *Failure mode:* Omitting `resp.Body.Close()` leaks sockets/FDs; helpers returning `*http.Response` often evade `bodyclose`.
   - *Check:* Trace `*http.Response` ownership to a guaranteed `Close()` on every path where `err == nil`. Treat explicit bounded body draining as an optional HTTP/1.1 keep-alive optimization only where reaching `EOF` within budget is worthwhile (Go `1.27` auto-drains small unread HTTP/1 bodies on `Close`).
7. **Missing `Begin` Error Check Before `defer tx.Rollback`, Missing `rows.Err()`, & Unclosed `rows`:**
   - *Failure mode:* Calling `defer tx.Rollback(...)` before checking `if err != nil` from `Begin`/`BeginTx` panics on a `nil` transaction; `for rows.Next()` terminates silently on mid-iteration network/scan errors if `rows.Err()` is unchecked; missing `defer rows.Close()`, missing `defer tx.Rollback(...)`, or unchecked `tx.Commit(...)` leaks pooled DB connections or drops commit failures.
   - *Check:* Verify `Begin`/`BeginTx` error is checked **before** `defer tx.Rollback(...)` (`tx.Rollback(ctx)` for `pgx`, `tx.Rollback()` for `database/sql`), `tx.Commit` errors are checked (or a managed helper like `pgx.BeginFunc` owns completion), and every `rows.Next()` loop closes `rows` and checks `rows.Err()`.
8. **Copying Synchronization Primitives After First Use:**
   - *Failure mode:* Passing or returning a struct holding `sync.Mutex`, `sync.RWMutex`, `sync.WaitGroup`, or `sync.Once` by value **after first use** (or where shared synchronization is lost) copies lock state and destroys mutual exclusion.
   - *Check:* Flag value receivers or value copies on used/shared lock-bearing structs (a fresh unused zero-value mutex copy is not corrupt).
9. **Concurrent Unsynchronized Map Access:**
   - *Failure mode:* Unsynchronized concurrent map read/write across goroutines is a data race that can trigger an uncatchable runtime fatal throw (`concurrent map read and map write`) when detected — and a single clean execution never proves race-freedom.
   - *Check:* Verify shared mutable maps are guarded by `sync.Mutex`/`sync.RWMutex`, `sync.Map`, happens-before synchronization, or single-goroutine ownership (immutable post-init read-only maps are safe).
10. **Slice Backing-Array Aliasing & Buffer Pinning:**
    - *Failure mode:* Returning a sub-slice `s[:n]` without three-index cap `s[:n:n]` or `slices.Clone` allows caller `append` to corrupt adjacent backing elements; retaining a tiny slice of a large `[]byte` (even with `s[:n:n]`) pins the entire backing buffer from GC.
    - *Check:* Inspect exported/cached sub-slices for unintended mutation or multi-megabyte retention.
11. **`t.FailNow()` / `testify/require` Called Inside Child Goroutines:**
    - *Failure mode:* Calling `t.FailNow()`, `t.Fatal()`, or `require.*` inside a spawned goroutine calls `runtime.Goexit()` on the child goroutine instead of failing cleanly (`go vet testinggoroutine` catches direct calls but misses helper wrappers).
    - *Check:* Require `t.Error` + synchronization or returning errors over a channel to the test goroutine.
12. **`synctest.Wait()` Misused to Advance Fake Time & Unconditional Bubble `t.*` Panics:**
    - *Failure mode:* Calling `synctest.Wait()` expecting fake time to advance deadlocks or evaluates pre-deadline state because `Wait()` only waits for durable blocking; calling `t.Run`, `t.Parallel`, or `t.Deadline` on the bubble `*testing.T` panics **unconditionally** (even serial `t.Run`!).
    - *Check:* Require Go `1.27+` `synctest.Sleep(d)` (sequentially calls `time.Sleep(d)` + `synctest.Wait()`), or Go `1.25`–`1.26` `time.Sleep(d)` + `synctest.Wait()`, and keep `synctest.Test` inside outer `t.Run` leaf subtests.
13. **Deferred Cleanup Inside Loops & Ignored Write-Path `Close()` Errors:**
    - *Failure mode:* `defer f.Close()` inside a loop holds all descriptors open until function exit; ignoring `f.Close()` error on writable files/compressors drops buffered flush failures silently.
    - *Check:* Extract per-iteration helper or close explicitly, and check `Close()` error on write handles.
14. **Unbounded `database/sql` Pools & Missing Startup Reachability Probes:**
    - *Failure mode:* `database/sql` defaults to unlimited open connections (`SetMaxOpenConns(0)`), enabling connection exhaustion under load spikes (whereas `pgxpool` defaults to a finite `MaxConns`, still worth sizing against DB capacity); `sql.Open` validates driver/DSN registration without opening a network connection, hiding broken DSNs until first request unless `PingContext` runs.
    - *Check:* Verify explicit pool limits on `database/sql` (and capacity-matched `MaxConns` on `pgxpool`) plus readiness `PingContext` when startup reachability is required.

## 2. Valid Patterns — Do NOT Flag

Do **not** report these intentional, idiomatic Go patterns as defects:

1. **`defer tx.Rollback(...)` After Checking `Begin` Error (or Managed Helpers):** Checking `if err != nil` first and then writing `defer tx.Rollback(ctx)` (`pgx`) or `defer tx.Rollback()` (`database/sql`), or using a managed helper like `pgx.BeginFunc`, is idiomatic Go (`pgx.ErrTxClosed` / `sql.ErrTxDone` after `Commit` is harmless).
2. **Returning Concrete Structs While Accepting Consumer-Sized Interfaces:** Returning `*Service` from `NewService(...)` while consuming narrow interfaces sized to consumer needs at call sites is idiomatic Go.
3. **Zero-Value `sync.Mutex` / `sync.RWMutex` Fields:** Leaving mutex fields uninitialized in struct literals is valid unless copied by value after first use.
4. **Unchecked `fmt.Fprintln(os.Stderr, ...)` or Read-Only `defer resp.Body.Close()`:** Do not flag diagnostic `Stderr` writes or `defer resp.Body.Close()` when `io.Copy`/`io.ReadAll` already validated the full read (flag only unclosed bodies or ignored write-path `Close()`).
5. **Bounded `context.WithoutCancel(ctx)`:** Intentional post-response cleanup/audit work using `context.WithoutCancel(ctx)` paired with an explicit `context.WithTimeout` + `defer cancel()`.
6. **Go `>= 1.22` Loop-Declared (`:=`) Closures Only (NOT Outer Variable Reassignment!):** Capturing an iteration variable **declared by the loop with `:=`** (`for _, v := range xs { ... }`), `for range n`, `min`/`max`, and `slices`/`maps` are sound when the effective file/module language version is `go >= 1.22`. **CRITICAL COUNTEREXAMPLE — DO FLAG:** Reassigning an **outer variable** (`var v T; for _, v = range xs { ... }`) still shares ONE variable across all iterations, so closures invoked after the loop all observe its final value even without concurrency! Always trace writes whenever the captured variable is declared outside the loop or aliases other shared state.
7. **Returning a `nil` Slice Instead of `[]T{}`:** Idiomatic Go (`len`, `range`, and `append` behave identically); flag only when a JSON API contract specifically requires `[]` rather than `null`.
8. **Destructive Schema or API Changes on Disposable `pre-release` Surfaces:** Expected ONLY when `AGENTS.md` declares `release_status: pre-release`, the changed surface carries no explicit compatibility promise, and affected data is owner-confirmed disposable (never waive promised contracts or retained non-disposable data!).

## 3. Cross-Stack Review Handoff (One Slot per Slice)

When a Go diff adds or modifies PostgreSQL DDL migrations, raw SQL queries, indexes, transactions, or RLS policies, check whether the `stack-postgres-data` skill is installed and route each database question to **one** slot in a separate fresh slice (its `references/review-footguns.md` for ordinary SQL diff review or its `references/migrations-rls.md` for DDL lock/RLS auditing), returning the receipt to the coordinator; otherwise inspect emitted SQL migrations, query plans, and `AGENTS.md` release status directly.
