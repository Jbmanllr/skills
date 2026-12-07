# Go Review Footguns & Anti-FP Calibration

Use this reference inside a fresh-context review slice (`evidence-review`). Report only concrete, code-anchored defects that survive the `"Valid Patterns — Do NOT Flag"` shield below.

## 1. High-Precision Falsifiable Bug Classes

1. **Goroutine Leaks on Unbuffered Channels & Ignored Cancellation:**
   - *Failure mode:* A child goroutine blocks forever sending on an unbuffered channel after the caller returns early on error or `ctx.Done()`, leaking goroutines and pinned memory indefinitely.
   - *Check:* Require a buffered channel sized for the send or a `select` arm on `<-ctx.Done()` plus a bounded join (`errgroup`/`WaitGroup`).
2. **Typed-Nil Error Interface Trap:**
   - *Failure mode:* Returning a typed `nil` pointer (`var e *MyErr = nil; return e`) in an `error` signature yields a non-nil interface (`err != nil` is `true`), triggering failure branches on success paths.
   - *Check:* Verify concrete error pointer types are never returned directly through `error` return values without an explicit `if e == nil { return nil }`.
3. **Direct `==` Comparison on Wrapped Errors:**
   - *Failure mode:* `err == sql.ErrNoRows` or `err == context.Canceled` silently evaluates to `false` once any layer wraps the error with `%w`.
   - *Check:* Require `errors.Is(err, target)` for sentinels and `errors.As(err, &target)` for structured error types.
4. **Silently Swallowed Errors (`if err != nil {}`):**
   - *Failure mode:* Empty error branches pass `errcheck` while discarding I/O, marshal, or state-mutation failures silently.
   - *Check:* Flag empty or comment-only error checks lacking justified recovery, propagation, or telemetry.
5. **Missing HTTP Server/Client Timeouts, Unbounded Bodies & Public `pprof`:**
   - *Failure mode:* Bare `http.ListenAndServe`, `http.Client{}` without `Timeout`, decoding untrusted `r.Body` without `http.MaxBytesReader`, or importing `_ "net/http/pprof"` onto a public mux enables slowloris/OOM DoS and heap/symbol disclosure.
   - *Check:* Require `ReadHeaderTimeout`, `http.MaxBytesReader`, explicit client/transport timeouts, and loopback-only pprof routing.
6. **Unclosed or Undrained `http.Response.Body`:**
   - *Failure mode:* Omitting `resp.Body.Close()` leaks sockets/FDs; closing without draining small residual bodies forces TCP teardown instead of HTTP/1.1 keep-alive reuse. Helpers returning `*http.Response` often evade `bodyclose`.
   - *Check:* Trace `*http.Response` ownership to a guaranteed `Close()` + bounded drain on every path where `err == nil`.
7. **Missing `rows.Err()`, Unclosed `rows`, & Missing `tx.Rollback`:**
   - *Failure mode:* `for rows.Next()` terminates silently on mid-iteration network/scan errors if `rows.Err()` is unchecked; missing `defer rows.Close()` or `defer tx.Rollback(ctx)` leaks pooled DB connections on early error returns.
   - *Check:* Verify every `rows.Next()` loop checks `rows.Err()` and closes `rows`, and every `Begin` pairs with `defer tx.Rollback(ctx)`.
8. **Copying Synchronization Primitives by Value:**
   - *Failure mode:* Passing or returning a struct embedding or holding `sync.Mutex`, `sync.RWMutex`, `sync.WaitGroup`, or `sync.Once` by value copies lock state and destroys mutual exclusion.
   - *Check:* Flag value receivers or value copies on lock-bearing structs.
9. **Concurrent Unsynchronized Map Access:**
   - *Failure mode:* Simultaneous map read/write across goroutines triggers an uncatchable runtime fatal throw (`concurrent map read and map write`), crashing the entire process regardless of `recover()`.
   - *Check:* Verify shared maps are guarded by `sync.Mutex`/`sync.RWMutex`, `sync.Map`, or confined to a single owner goroutine.
10. **Slice Backing-Array Aliasing & Buffer Pinning:**
    - *Failure mode:* Returning a sub-slice `s[:n]` without three-index cap `s[:n:n]` or `slices.Clone` allows caller `append` to corrupt adjacent backing elements; retaining a tiny slice of a large `[]byte` pins the entire buffer from GC.
    - *Check:* Inspect exported/cached sub-slices for unintended mutation or multi-megabyte retention.
11. **`t.FailNow()` / `testify/require` Called Inside Child Goroutines:**
    - *Failure mode:* Calling `t.FailNow()`, `t.Fatal()`, or `require.*` inside a spawned goroutine calls `runtime.Goexit()` on the child goroutine instead of failing cleanly (`go vet testinggoroutine` catches direct calls but misses helper wrappers).
    - *Check:* Require `t.Error` + synchronization or returning errors over a channel to the test goroutine.
12. **`synctest.Wait()` Misused to Advance Fake Time (and Bubble `t.*` Panics):**
    - *Failure mode:* Calling `synctest.Wait()` expecting the fake clock to advance deadlocks or evaluates pre-deadline state because `Wait()` only waits for durable blocking; calling `t.Parallel()`, `t.Deadline()`, or bubble-escaping subtests inside a `synctest.Test` bubble panics.
    - *Check:* Require Go `1.27+` `synctest.Sleep(d)` (which sequentially calls `time.Sleep(d)` followed by `synctest.Wait()` — not an atomic primitive), or on Go `1.25`--`1.26` require `time.Sleep(d)` followed by `synctest.Wait()`, and keep `synctest.Test` inside leaf tests/subtests without `t.Parallel`/`t.Deadline` inside the bubble.
13. **Deferred Cleanup Inside Loops & Ignored Write-Path `Close()` Errors:**
    - *Failure mode:* `defer f.Close()` inside a loop holds all descriptors open until function exit; ignoring `f.Close()` error on writable files/compressors drops buffered flush failures silently.
    - *Check:* Extract per-iteration helper or close explicitly, and check `Close()` error on write handles.
14. **Unbounded `sql.Open` Without `PingContext` or Pool Limits:**
    - *Failure mode:* Calling `sql.Open` without `PingContext` hides broken DSNs at startup, and omitting `SetMaxOpenConns`/`MaxConns` allows connection exhaustion under load spikes.
    - *Check:* Verify pool caps and readiness probes on DB initialization paths.

## 2. Valid Patterns — Do NOT Flag

Do **not** report these intentional, idiomatic Go patterns as defects:

1. **`defer tx.Rollback(ctx)` Right After `Begin`:** Idiomatic Go; returns `pgx.ErrTxClosed` / `sql.ErrTxDone` harmlessly after `tx.Commit(ctx)`.
2. **Returning Concrete Structs While Accepting Small Interfaces:** Returning `*Service` from `NewService(...)` while consuming narrow interfaces at call sites is idiomatic Go.
3. **Zero-Value `sync.Mutex` / `sync.RWMutex` Fields:** Leaving mutex fields uninitialized in struct literals is valid unless the struct is copied by value after first use.
4. **Unchecked `fmt.Fprintln(os.Stderr, ...)` or Read-Only `defer resp.Body.Close()`:** Do not flag diagnostic `Stderr` writes or `defer resp.Body.Close()` when `io.Copy`/`io.ReadAll` already validated the full read (flag only unclosed bodies or ignored write-path `Close()`).
5. **Bounded `context.WithoutCancel(ctx)`:** Intentional post-response cleanup/audit work using `context.WithoutCancel(ctx)` paired with an explicit `context.WithTimeout` + `defer cancel()`.
6. **Modern Go `>= 1.22` Loop Closures & Builtins:** Capturing loop variables in closures, `for range n`, `min`/`max`, and `slices`/`maps` are sound whenever `go.mod` specifies `go >= 1.22` (per-iteration loop-var scoping fixed in Go `1.22`).
7. **Returning a `nil` Slice Instead of `[]T{}`:** Idiomatic Go (`len`, `range`, and `append` behave identically); flag only when a JSON API contract specifically requires `[]` rather than `null`.
8. **Destructive Schema or API Changes in `pre-release` Modules:** Expected when `AGENTS.md` declares `release_status: pre-release`.

## 3. Cross-Stack Review Handoff

When a Go diff adds or modifies PostgreSQL DDL migrations, raw SQL queries, indexes, transactions, or RLS policies, check whether the `stack-postgres-data` skill is installed and load its `references/review-footguns.md` and its `references/migrations-rls.md` in a separate fresh slice; otherwise inspect emitted SQL migrations, query plans, and `AGENTS.md` release status directly.
