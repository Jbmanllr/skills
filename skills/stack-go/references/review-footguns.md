# Go Review Footguns & Anti-FP Calibration

Use this reference inside a fresh-context review slice (`evidence-review`). Report only concrete, code-anchored defects that survive the `"Valid Patterns — Do NOT Flag"` shield below.

## 1. High-Precision Falsifiable Bug Classes

1. **Goroutine Leaks, Channel-Buffer Ordering Loss (`C=0 -> C=1`), Missing `defer cancel()` & Mixed Lock+Channel Deadlocks:**
   - *Failure mode:* Child goroutines block forever on unbuffered sends when an early exit abandons the receive; changing `C=0` to `C>=1` (`make(chan T, 1)`) removes the receive-before-send-completion happens-before edge and can introduce data races; missing `defer cancel()` on `context.WithTimeout`/`WithCancel` leaks parent context trees/timers; holding a `sync.Mutex` across a blocking channel op creates partial deadlocks that Go's runtime deadlock detector misses.
   - *Check:* Verify a reachable abandoned-receive path, redraw happens-before edges on any `C=0 -> C>=1` edit, require `defer cancel()` on derived contexts, and check for mutexes held across blocking channel sends/receives.
2. **Typed-Nil Error Interface Trap:**
   - *Failure mode:* Returning a concrete error pointer that can be `nil` (`var e *MyErr = nil; return e`) through `error` yields `err != nil == true`.
   - *Check:* Flag only when the concrete pointer can actually be `nil` (not `return &MyErr{...}`); require untyped `return nil` or an explicit `nil` check.
3. **Direct `==` Comparison on Reachably Wrapped Errors:**
   - *Failure mode:* `err == target` evaluates to `false` once a reachable call wraps the error with `%w`.
   - *Check:* Require evidence of a reachable wrapper or unwrapping contract before flagging (do **NOT** flag `err == io.EOF` on an `io.Reader` boundary or blindly recommend `%w` on internal DB sentinels); where wrapping applies, use `errors.Is(err, target)`, `errors.As(err, &target)`, or Go `1.26+` `errors.AsType[T](err)`.
4. **Silently Swallowed Errors (`if err != nil {}`):**
   - *Failure mode:* Empty error branches pass `errcheck` while discarding faults silently.
   - *Check:* Flag empty or comment-only error checks lacking justified recovery, propagation, or telemetry.
5. **Unbounded HTTP Paths, Blank `_ "net/http/pprof"`, Outbound SSRF & Loose JSON Decoding:**
   - *Failure mode:* Bare `http.ListenAndServe`, outbound HTTP calls with no client/transport/context deadline, untrusted bodies decoded without a reachable size cap (`http.MaxBytesReader` or upstream equivalent), blank **`import _ "net/http/pprof"`** (unconditionally mutates global `http.DefaultServeMux` in `init()`, exposing `/debug/pprof/*` on any `Handler: nil` server!), unguarded outbound SSRF redirects/DNS rebinding, or `json.NewDecoder(r.Body).Decode(&v)` accepting trailing garbage / duplicate JSON keys at security-sensitive boundaries.
   - *Check:* Trace effective header deadline (note positive `ReadTimeout` acts as header fallback when `ReadHeaderTimeout == 0`!), effective body-limit owner, explicit `pprof.*` registration on a dedicated internal/loopback `http.NewServeMux()` (never blank `_ "net/http/pprof"`), `CheckRedirect`/`net.Dialer.Control` on untrusted URLs, and post-`Decode` EOF check.
6. **Unclosed `http.Response.Body` & Missing Ownership Transfer:**
   - *Failure mode:* Omitting `resp.Body.Close()` leaks sockets/FDs; helpers returning `*http.Response` evade `bodyclose`.
   - *Check:* Trace `*http.Response` ownership to guaranteed `Close()` on every `err == nil` path (Go `1.27` auto-drains small unread HTTP/1 bodies on `Close`).
7. **Unsafe `pgx` `defer tx.Rollback(ctx)`, Unchecked `rows.Scan()`, Missing `Begin` Check & Unchecked `rows.Err()`:**
   - *Failure mode:* (a) Deferring rollback before checking `Begin`/`BeginTx` error panics on `nil`; (b) in **`pgx`**, `defer tx.Rollback(ctx)` or `pgx.BeginFunc(ctx, ...)` with a cancelable request `ctx` fails immediately when `ctx` expires and calls **`tx.conn.die()`**, causing connection-churn storms under timeout bursts! (c) Ignoring a **`rows.Scan(...)` error** lets conversion failures return zero-valued/partial fields with **`rows.Err() == nil`** (`Scan()` errors are NOT surfaced by `rows.Err()`!); (d) omitting `rows.Err()` misses mid-stream iteration errors, and missing `rows.Close()` leaks connections on early exits.
   - *Check:* Verify `Begin` error is checked first, require bounded `context.WithoutCancel(ctx)` for `pgx` rollback, require checking **every `rows.Scan()` error immediately inside the loop**, check `rows.Err()` after iteration, check `tx.Commit` error, and trace `rows.Close()` on early exits (full exhaustion of the final result set closes `database/sql.Rows` automatically).
8. **Copying Synchronization Primitives After First Use:**
   - *Failure mode:* Copying `sync.Mutex`, `sync.RWMutex`, `sync.WaitGroup`, or `sync.Once` by value after first use destroys mutual exclusion.
   - *Check:* Flag value receivers/copies on used or shared lock-bearing structs.
9. **Data Races: Multi-Word Tearing & Unsynchronized Map Access:**
   - *Failure mode:* Unsynchronized concurrent read/write on maps causes uncatchable runtime fatal throws; unsynchronized concurrent writes to **`interface`, `slice`, `string`, or multi-word `struct`** values tear multi-word headers and cause arbitrary memory corruption!
   - *Check:* Verify shared mutable maps and multi-word values are guarded by locks, `sync.Map`, atomic pointers/values, happens-before synchronization, or single-goroutine ownership.
10. **Slice Backing-Array Aliasing & Buffer Pinning:**
    - *Failure mode:* Returning `s[:n]` without `s[:n:n]` or `slices.Clone` allows caller `append` to corrupt adjacent elements; retaining a tiny sub-slice pins a multi-megabyte backing array.
    - *Check:* Inspect exported/cached sub-slices for unintended mutation or large-buffer retention.
11. **`t.FailNow()` / `t.SkipNow()` / `t.Parallel()` / `testify/require` Inside Child Goroutines:**
    - *Failure mode:* Calling `t.FailNow()`, `t.Fatal()`, `t.SkipNow()`, `t.Skip()`, `t.Parallel()`, or `require.*` inside a spawned goroutine terminates the child goroutine via `runtime.Goexit()` instead of failing/skipping cleanly (`go vet testinggoroutine` can miss indirect/dynamic helper wrappers).
    - *Check:* Require `t.Error` + synchronization or returning errors over a channel to the test goroutine.
12. **`synctest.Wait()` Misused to Advance Fake Time & Unconditional Bubble `t.*` Panics:**
    - *Failure mode:* `synctest.Wait()` does not advance fake time; `t.Run`, `t.Parallel`, or `t.Deadline` on a bubble `*testing.T` panics unconditionally; blocking on contended mutexes, external channels, or OS I/O inside a bubble hangs `Wait()`.
    - *Check:* Require Go `1.27+` `synctest.Sleep(d)` (or Go `1.25–1.26` `time.Sleep(d)` + `synctest.Wait()`), outer `t.Run` subtests wrapping `synctest.Test`, and bubble-internal durable-blocking primitives only.
13. **Deferred Cleanup Inside Loops, Ignored Write-Path `Close()` & Self-Retaining `runtime.AddCleanup`:**
    - *Failure mode:* `defer f.Close()` in a loop holds descriptors until function exit; ignored write-handle `Close()` drops flush errors; `runtime.AddCleanup` callbacks that retain the watched object leak forever and never guarantee timely/before-exit execution.
    - *Check:* Extract per-iteration helper, check write-path `Close()` errors, and require explicit `Close()` (checking `AddCleanup` args/closures for self-retention).
14. **Broken DB-Client Pool/PgBouncer/TLS/Timeout Contract (`database/sql` & `pgxpool`):**
    - *Failure mode:* Unbounded `database/sql` pools (`SetMaxOpenConns(0)` or missing `SetConnMaxIdleTime`), unexamined `pgxpool` default `max(4, runtime.NumCPU())` multiplying across high-core pods, missing PgBouncer `QueryExecModeSimpleProtocol`/statement-cache compatibility, `pgx` default **`sslmode=prefer`** silently falling back to unencrypted connections when authenticated TLS is promised, missing acquire/statement timeouts, or assuming `sql.Open` validates/connects (it *"may only validate its arguments"* without opening a socket).
    - *Check:* Verify every delegated `stack-postgres-data` client-contract field bound to the same deployment (pool caps, PgBouncer mode, `sslmode=verify-full` including fallback hosts, acquire/statement timeouts, and `PingContext`/`Ping` where startup reachability is required).

## 2. Valid Patterns — Do NOT Flag

Do **not** report these intentional, idiomatic Go patterns as defects:

1. **Safe `defer tx.Rollback(...)` After Checking `Begin` Error:** Checking `if err != nil` first and then using `database/sql` `defer tx.Rollback()` (no `ctx`) OR **`pgx` rollback with bounded `context.WithoutCancel(ctx)`** is idiomatic Go (`sql.ErrTxDone`/`pgx.ErrTxClosed` after `Commit` is harmless). Do **NOT** blindly exempt `pgx` `defer tx.Rollback(ctx)` / `pgx.BeginFunc(ctx, ...)` on cancelable request contexts — exempt that form ONLY when `ctx` cannot cancel before rollback or connection teardown (`tx.conn.die()`) on cancellation is explicitly acceptable!
2. **Go `>= 1.23` Unreferenced `time.After(d)` / `time.NewTimer(d)`:** On effective `go >= 1.23`, unreferenced timers are garbage-collected even before firing (flag only tight-loop allocation pressure or `go <= 1.22` modules — do not apply pre-1.23 timer-leak lore!).
3. **Returning Concrete Structs While Accepting Consumer-Sized Interfaces:** Returning `*Service` from `NewService(...)` while accepting narrow consumer interfaces is idiomatic Go.
4. **Zero-Value `sync.Mutex` / `sync.RWMutex` Fields:** Valid in struct literals unless copied by value after first use.
5. **Unchecked `fmt.Fprintln(os.Stderr, ...)` or Read-Only `defer resp.Body.Close()`:** Valid when `io.Copy`/`io.ReadAll` already validated the read (flag only unclosed bodies or ignored write-path `Close()`).
6. **Bounded `context.WithoutCancel(ctx)`:** Intentional detached cleanup/rollback/audit paired with `context.WithTimeout` + `defer cancel()`.
7. **Go `>= 1.22` Loop-Declared (`:=`) Closures Only (NOT Outer Variable Reassignment!):** Capturing a loop-declared variable (`for _, v := range xs`) is sound on `go >= 1.22`. **DO FLAG** reassigning an outer variable (`var v T; for _, v = range xs`) — closures still share that one outer variable!
8. **Returning a `nil` Slice Instead of `[]T{}`:** Idiomatic Go; flag only when a JSON API contract specifically requires `[]`.
9. **Breaking Schema or API Changes on Unpromised `pre-release` Surfaces:** Expected when `origin/<base>` declares `release_status: pre-release`, the changed surface carries no compatibility promise, and (only if persisted data is modified/reset) affected data is owner-confirmed disposable.

## 3. Cross-Stack Review Handoff (One Slot per Fresh Slice; Anti-Bounce)

When a Go diff adds or modifies PostgreSQL DDL migrations, raw SQL queries, indexes, transactions, or RLS policies, open a separate fresh slice for **one** `stack-postgres-data` slot (its `references/review-footguns.md` for SQL diff review or its `references/migrations-rls.md` for DDL lock/RLS auditing) and return a concise receipt to the coordinator (never bounce between sibling packs in one worker); standalone fallback: inspect emitted SQL migrations, query plans, and `AGENTS.md` release status directly.
