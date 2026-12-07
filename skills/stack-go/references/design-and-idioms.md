# Go Design & Idioms (L4 Invariants)

Slow-changing Go 1.24-1.27+ design invariants for package seams, error boundaries, concurrency ownership, HTTP hardening, and `sqlc`/`pgx`/`database/sql` persistence.

## 1. Interfaces, Encapsulation & Zero Values

- **Consumer-defined narrow interfaces:** Define interfaces in the *consumer* package sized strictly to the operations that consumer actually requires, and return concrete struct types from constructors (*"accept interfaces, return structs"*). Avoid speculative provider-side interfaces that mirror a single implementation.
- **Compiler-enforced seams (`internal/`):** Place non-public domain packages, DB adapters, and wire helpers under `internal/` so Go's compiler rejects unauthorized external imports at zero runtime cost.
- **Useful zero values & non-copyable types:** Design structs so their zero value is ready to use where practical (`sync.Mutex`, `bytes.Buffer`, empty slices). Never copy structs holding synchronization primitives (`sync.Mutex`, `sync.WaitGroup`, `sync.Once`) **after first use** (or where shared synchronization would be lost); rely on pointer receivers consistently once a type holds mutable state or locks.

## 2. Error Wrapping & Typed-Nil Discipline

- **Preserve error chains across boundaries:** Wrap errors from downstream calls with `fmt.Errorf("operation %s: %w", id, err)` so callers can match sentinels and structured errors with `errors.Is` and `errors.As`. Use `%v` only when deliberately hiding an internal dependency's error contract behind a public boundary.
- **Never return a typed `nil` as `error`:** Returning `var err *CustomErr = nil` through an `error` return value creates a non-nil interface `(type=*CustomErr, value=nil)` for which `err != nil` evaluates to `true`. Declare error variables as `var err error` and return untyped `nil` explicitly.
- **Handle every error path meaningfully:** An empty `if err != nil {}` silences `errcheck` while dropping faults; propagate, translate, or record with explicit domain semantics. Reserve `panic` for unreachable programmer invariants or startup `Must*` helpers — never routine I/O or validation failures.

## 3. Context Propagation & Goroutine Ownership

- **Context as first parameter:** Pass `ctx context.Context` as the first argument of every blocking, RPC, HTTP, and DB function; never store a `context.Context` inside a long-lived struct.
- **Structured goroutine lifetimes:** Every spawned goroutine must have an explicit owner, a guaranteed exit condition (`<-ctx.Done()` or channel close), and a join point (`errgroup.WithContext` or `sync.WaitGroup` — Go 1.25+ `wg.Go(...)`).
- **Channel cancellation safety:** Whenever a receiver can return early or abandon a channel receive, guard worker sends with a `select` on `<-ctx.Done()` or a buffer sized to the guaranteed number of results (e.g., `make(chan result, 1)`), so early caller exits never strand the goroutine forever (a receiver guaranteed to consume a single result does not strand the sender).
- **Bounded detachment (`context.WithoutCancel`):** Use `context.WithoutCancel(ctx)` only for intentionally detached post-response work (audit logs, graceful cleanup), and always wrap it immediately with `context.WithTimeout` + `defer cancel()`.

## 4. HTTP Server & Client Hardening

- **Server timeouts, body bounds & `/debug/pprof`:** `http.Server` owns timeouts while the mux owns routing. Never expose bare `http.ListenAndServe` (zero timeouts) to production traffic; configure an explicit `&http.Server{}` with `ReadHeaderTimeout`, `IdleTimeout`, and `ReadTimeout`/`WriteTimeout` (or per-handler `http.ResponseController` deadlines for streaming). Wrap untrusted request bodies with `http.MaxBytesReader(w, r.Body, maxBytes)` before decoding. Never expose `_ "net/http/pprof"` on any public router or mux serving external traffic — bind diagnostics strictly to an internal/loopback admin mux.
- **Client deadlines & body ownership:** Never leave production outbound HTTP requests completely unbounded (bare `http.Client{}` with no client or request deadline). Use a shared `*http.Client` with explicit transport timeouts (`DialContext`, `TLSHandshakeTimeout`, `ResponseHeaderTimeout`), bounding each operation via either `http.Client.Timeout` (for non-streaming calls) **or** per-request `context.WithTimeout`/`WithDeadline` (preferred for streaming clients, where a short global `Client.Timeout` would kill healthy streams!). On every `err == nil` response, guarantee `resp.Body.Close()` (or explicit ownership transfer); bounded draining (`io.Copy(io.Discard, io.LimitReader(resp.Body, limit))`) is an optional HTTP/1.1 keep-alive optimization that only enables connection reuse when it reaches `EOF` within budget (Go `1.27` automatically drains small unread HTTP/1 bodies on `Close`).

## 5. `sqlc` / `pgx` / `database/sql` Persistence Hygiene

- **Compile-time checked SQL (`sqlc`):** Prefer `sqlc` generated queries over string-built SQL so configured query syntax, parameter types, and nullability are checked against the input schema DDL at build time (`sqlc.narg()` / `CASE` for optional filters). Remember `sqlc` checks configured new queries only — it does not automatically validate arbitrary runtime SQL or prove `N-1` compatibility for older deployed queries!
- **Explicit pool limits & startup reachability:** Distinguish **`database/sql`** (defaults to **unlimited** open connections — configure `SetMaxOpenConns`, `SetMaxIdleConns`, and `SetConnMaxLifetime`, and note `sql.Open` validates driver/DSN registration without establishing a live network connection, so call `PingContext(ctx)` when startup reachability is required) from **`pgxpool`** (already defaults to a finite `MaxConns` — size `MaxConns`, `MinConns`, `MaxConnLifetime`, and `MaxConnIdleTime` against DB capacity and call `Ping(ctx)` when verifying readiness).
- **Transaction & row cursor invariants (Check `Begin` error FIRST!):**
  - **CRITICAL:** Always check `if err != nil { return err }` **BEFORE** `defer tx.Rollback(...)` — deferring on a failed `Begin`/`BeginTx` calls a method on a `nil` transaction and panics! Always check the `Commit` error too, or use a managed helper (`pgx.BeginFunc`) that owns completion:
    - **`pgx` (`pgxpool`):** `tx, err := pool.Begin(ctx); if err != nil { return err }; defer tx.Rollback(ctx)` ... `if err := tx.Commit(ctx); err != nil { return err }` (`tx.Rollback(ctx)` returns `pgx.ErrTxClosed` harmlessly after commit).
    - **`database/sql`:** `tx, err := db.BeginTx(ctx, nil); if err != nil { return err }; defer tx.Rollback()` (no `ctx` parameter!) ... `if err := tx.Commit(); err != nil { return err }` (`tx.Rollback()` returns `sql.ErrTxDone` harmlessly after commit).
  - Always `defer rows.Close()` and check `if err := rows.Err(); err != nil` immediately after `for rows.Next()` so mid-stream network/cursor failures never masquerade as partial success.
- **PostgreSQL handoff (one slot per question):** When designing PostgreSQL schemas, constraints, MVCC/SSI isolation, or multi-tenant RLS policies, check whether the `stack-postgres-data` skill is installed and route each database question to **one** slot in a separate slice (its `references/design-and-idioms.md` for constraints/MVCC/Outbox or its `references/migrations-rls.md` for DDL locks/RLS); otherwise inspect the actual schema, constraints, transaction boundaries, and serving-role RLS directly.
