# Go Design & Idioms (L4 Invariants)

Slow-changing Go 1.24-1.27+ design invariants for package seams, error boundaries, memory-model & concurrency ownership, runtime limits, HTTP/JSON hardening, and `sqlc`/`pgx`/`database/sql` DB-client persistence contracts.

## 1. Interfaces, Encapsulation & Zero Values

- **Consumer-defined narrow interfaces:** Define interfaces in the *consumer* package sized strictly to what that consumer calls, and return concrete struct types from constructors (*"accept interfaces, return structs"*). Avoid speculative provider-side interfaces mirroring one implementation.
- **Toolchain-enforced seams (`internal/`):** Place non-public domain packages, DB adapters, and wire helpers under `internal/` so the Go toolchain rejects unauthorized external imports at zero runtime cost.
- **Useful zero values & non-copyable types:** Design structs with useful zero values where practical (`sync.Mutex`, `bytes.Buffer`, empty slices). Never copy structs holding synchronization primitives (`sync.Mutex`, `sync.WaitGroup`, `sync.Once`) **after first use** (or where shared synchronization would be lost); use pointer receivers once a type holds mutable state or locks.

## 2. Error Wrapping & Typed-Nil Discipline

- **Deliberate error chains across boundaries:** Wrap downstream errors with `fmt.Errorf("operation %s: %w", id, err)` **only when callers should match wrapped sentinels/types** via `errors.Is`, `errors.As`, or Go `1.26+` generic **`errors.AsType[T](err)`**. Preserve exact sentinels where a protocol requires identity (e.g., `io.EOF` on `io.Reader` — do not wrap `io.EOF`), and use `%v` (or translate to a domain error) when hiding internal DB/driver sentinels behind a public boundary.
- **Never return a typed `nil` as `error`:** Returning `var err *CustomErr = nil` through `error` yields a non-nil interface (`err != nil` is `true`). Declare `var err error` and return untyped `nil`.
- **Handle every error path meaningfully:** Empty `if err != nil {}` silences `errcheck` while dropping faults. Reserve `panic` for unreachable programmer invariants or startup `Must*` helpers — never routine I/O or validation failures.

## 3. Context, Concurrency, Memory Model & Runtime Limits

- **Context propagation & `defer cancel()`:** Pass `ctx context.Context` as the first parameter of every blocking, RPC, HTTP, and DB function (never store `ctx` in long-lived structs), and always pair `context.WithTimeout` / `context.WithCancel` with **`defer cancel()`** to avoid leaking parent timers/trees.
- **Structured goroutine lifetimes:** Every spawned goroutine must have an explicit owner, guaranteed exit (`<-ctx.Done()`, channel close, or bounded completion), and join point (`errgroup.WithContext` or `sync.WaitGroup` — Go `1.25+` `wg.Go(...)`).
- **Channel cancellation & Go Memory Model `C=0 -> C=1` edge loss:** Guard worker sends with `select` on `<-ctx.Done()` or a bounded buffer when receivers can abandon reads early. **CRITICAL MEMORY-MODEL CAVEAT:** Changing a channel from unbuffered (`C=0`) to buffered (`C>=1`, e.g., `make(chan result, 1)`) **eliminates the receive-happens-before-send-completion edge** (`k`-th receive precedes `(k+C)`-th send)! Redraw happens-before edges whenever adding a buffer so senders never race on post-receive state.
- **Multi-word tearing & mixed lock+channel deadlocks:** Guard shared mutable `interface`, `slice`, `string`, and multi-word `struct` values with synchronization (data races tear multi-word headers and cause arbitrary memory corruption). Never hold a `sync.Mutex`/`RWMutex` across a blocking channel send/receive (mixed lock+channel cycles evade Go's all-goroutines-asleep deadlock detector).
- **Bounded detachment (`context.WithoutCancel`):** Use `context.WithoutCancel(ctx)` only for intentionally detached cleanup/audit work, always wrapped immediately in `context.WithTimeout` + `defer cancel()`.
- **Runtime limits (`GOMEMLIMIT`/`GOMAXPROCS`), `runtime.AddCleanup`, & `cgo`:**
  - Leave explicit non-heap/cgo/RSS headroom between `GOMEMLIMIT` and container `memory.max` (cgroups OOM otherwise, and live heap approaching `GOMEMLIMIT` induces GC assist thrashing). Note Go `1.25+` automatically tracks Linux cgroup CPU **limits** (not requests) for `GOMAXPROCS` unless explicitly overridden.
  - Prefer explicit `Close()` over `runtime.AddCleanup` (Go `1.24+`): cleanups carry no deadline or before-exit guarantee and **leak forever** if the cleanup argument/closure retains the watched object.
  - For `cgo`, enforce pointer-passing rules, `runtime.Pinner`, and matching allocator ownership (open a separate fresh slice for `stack-c-cpp` returning a concise receipt to the coordinator whenever the C/C++ boundary changes; never bounce between sibling packs in one worker).

## 4. HTTP Server, Client & JSON Hardening

- **Effective timeouts, body bounds, graceful shutdown & `/debug/pprof`:** Never expose bare `http.ListenAndServe` (zero timeouts). Configure `&http.Server{}` with `ReadHeaderTimeout` (note Go falls back to positive `ReadTimeout` as the header deadline when `ReadHeaderTimeout == 0` — verify effective header deadline and body-limit owner across every reachable ingress!), `IdleTimeout`, `ReadTimeout`/`WriteTimeout` (or per-handler `http.ResponseController` deadlines for streaming), `http.MaxBytesReader(w, r.Body, maxBytes)` on untrusted bodies, and `signal.NotifyContext` + `Server.Shutdown` graceful drain. **CRITICAL `pprof` rule:** Never serve external traffic on `http.DefaultServeMux` (`Handler: nil`), **forbid blank `import _ "net/http/pprof"`** in production binaries (its `init()` unconditionally mutates global `http.DefaultServeMux`, not custom routers!), and register `pprof.Index`/`Cmdline`/`Profile`/`Symbol`/`Trace` explicitly on a dedicated internal/loopback `http.NewServeMux()`.
- **Client deadlines, SSRF & body ownership:** Use a shared `*http.Client` with explicit transport timeouts (`DialContext`, `TLSHandshakeTimeout`, `ResponseHeaderTimeout`), bounded per operation via `Client.Timeout` (non-streaming) or per-request `context.WithTimeout` (streaming). Guard untrusted outbound URLs against SSRF redirects and DNS rebinding via `CheckRedirect` + `net.Dialer.Control`. On every `err == nil` response, guarantee `resp.Body.Close()` (Go `1.27` auto-drains small unread HTTP/1 bodies on `Close`).
- **Strict JSON decoding:** When using `json.NewDecoder(r.Body).Decode(&v)`, verify EOF afterward so trailing garbage tokens are rejected, and note `encoding/json` applies last-key-wins on duplicate JSON keys at security-sensitive boundaries.

## 5. Canonical DB-Client Contract & `sqlc` / `pgx` / `database/sql` Hygiene

### DB-Client Contract (Honoring `stack-postgres-data` Delegation Bound to the Same Deployment)
When `stack-postgres-data` delegates Go client verification (or whenever DB client configs change), verify and return a receipt bound to the same deployment covering every field:
1. **Pool sizing & startup readiness:** `database/sql` defaults to **unlimited** open connections — configure `SetMaxOpenConns`, `SetMaxIdleConns`, **`SetConnMaxIdleTime`**, and `SetConnMaxLifetime` (note `sql.Open` *"may only validate its arguments"* and legacy drivers can defer DSN parsing until first query — call bounded `PingContext(ctx)` for startup readiness). `pgxpool` defaults `MaxConns` to **`max(4, runtime.NumCPU())`** (a high-core pod multiplication trap!) — explicitly cap `MaxConns`, `MinConns`, `MaxConnLifetime`, `MaxConnIdleTime` against DB/pooler capacity and call `Ping(ctx)` for readiness.
2. **PgBouncer transaction-pooling compatibility:** Unless PgBouncer `max_prepared_statements > 0` is explicitly configured and verified, set `pgx.QueryExecModeSimpleProtocol` (or disable/size `StatementCacheCapacity` appropriately via `DefaultQueryExecMode`) so client prepared statements do not collide across recycled server backends.
3. **TLS server-identity verification:** Inspect effective `pgx` / `pgconn.ParseConfig` TLS settings **including fallback hosts** — `pgx` defaults to **`sslmode=prefer`**, which can silently fall back to unencrypted! Whenever authenticated TLS is required, enforce **`sslmode=verify-full`** (pinned trusted CA + hostname check) and verify untrusted CA and hostname-mismatch failures (accepting trusted local Unix sockets/proxies only per deployment contract).
4. **Acquire & statement timeouts:** Bound TCP connect (`connect_timeout`), pool acquisition via per-operation `context.WithTimeout`, and query execution via `statement_timeout` (`RuntimeParams` or `SET LOCAL` per transaction).
5. **Transaction rollback (`pgx` `tx.conn.die()` fix!), `40001` retry & `rows.Scan()` checks:**
   - **Check `Begin`/`BeginTx` error FIRST** (deferring rollback on a `nil` tx panics!), check `tx.Commit` error, and retry full transactions from `Begin` on PostgreSQL `40001` (SSI) / `40P01` when automatic retry applies.
   - **CRITICAL `pgx` rollback fix (NEVER `defer tx.Rollback(ctx)` with a cancelable request `ctx`!):** When `ctx` is canceled or hits its deadline mid-transaction, `tx.Rollback(ctx)` (and `pgx.BeginFunc(ctx, ...)`) sends `ROLLBACK` with the already-canceled `ctx`, fails immediately, and calls **`tx.conn.die()`** — destroying pooled TCP/TLS connections and triggering connection storms under timeout bursts! Use a bounded detached rollback context:
     ```go
     tx, err := pool.Begin(ctx)
     if err != nil { return err }
     defer func() {
         rbCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), rbTimeout)
         defer cancel()
         _ = tx.Rollback(rbCtx)
     }()
     ```
     *(For `database/sql`, `defer tx.Rollback()` takes no `ctx` and returns `sql.ErrTxDone` harmlessly after `Commit`.)*
   - **`rows.Scan()` & `rows.Err()` & `rows.Close()`:** Check **every `rows.Scan(...)` error immediately inside the loop** BEFORE using destinations — **`rows.Scan()` conversion errors are NOT surfaced by `rows.Err()`!** Still check `if err := rows.Err(); err != nil` after `for rows.Next()` for mid-stream iteration errors, and `defer rows.Close()` for early-exit leak prevention (full exhaustion of the final result set closes `database/sql.Rows` automatically).

### `sqlc` Freshness & Anti-Bounce PostgreSQL Handoff
- **Compile-time SQL & freshness (`sqlc`):** Separate `sqlc compile` (recording built-in vs DB-backed mode), checked-in generated-Go freshness (`sqlc diff` / regenerate-and-diff), and `N-1` schema compatibility (compile old queries AND exercise old readers on affected rows when nullability/results change).
- **PostgreSQL handoff (anti-bounce):** For PostgreSQL schemas, constraints, MVCC/SSI, Outbox SQL, or RLS policies, open a separate fresh slice for **one** `stack-postgres-data` slot (its `references/design-and-idioms.md` or its `references/migrations-rls.md`) and return a concise receipt to the coordinator (never bounce between sibling packs in one worker); standalone fallback: inspect schema, constraints, transactions, and serving-role RLS directly.
