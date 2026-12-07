# Go Design & Idioms (L4 Invariants)

Slow-changing Go 1.24-1.27+ design invariants for package seams, error boundaries, concurrency ownership, HTTP hardening, and `sqlc`/`pgx` persistence.

## 1. Interfaces, Encapsulation & Zero Values

- **Consumer-defined narrow interfaces:** Define small interfaces (`1–3` methods) in the *consumer* package and return concrete struct types from constructors (*"accept interfaces, return structs"*). Avoid speculative provider-side interfaces that mirror a single implementation.
- **Compiler-enforced seams (`internal/`):** Place non-public domain packages, DB adapters, and wire helpers under `internal/` so Go's compiler rejects unauthorized external imports at zero runtime cost.
- **Useful zero values & non-copyable types:** Design structs so their zero value is ready to use where practical (`sync.Mutex`, `bytes.Buffer`, empty slices). Never copy structs holding synchronization primitives (`sync.Mutex`, `sync.WaitGroup`, `sync.Once`) by value; rely on pointer receivers consistently once a type holds mutable state or locks.

## 2. Error Wrapping & Typed-Nil Discipline

- **Preserve error chains across boundaries:** Wrap errors from downstream calls with `fmt.Errorf("operation %s: %w", id, err)` so callers can match sentinels and structured errors with `errors.Is` and `errors.As`. Use `%v` only when deliberately hiding an internal dependency's error contract behind a public boundary.
- **Never return a typed `nil` as `error`:** Returning `var err *CustomErr = nil` through an `error` return value creates a non-nil interface `(type=*CustomErr, value=nil)` for which `err != nil` evaluates to `true`. Declare error variables as `var err error` and return untyped `nil` explicitly.
- **Handle every error path meaningfully:** An empty `if err != nil {}` silences `errcheck` while dropping faults; propagate, translate, or record with explicit domain semantics. Reserve `panic` for unreachable programmer invariants or startup `Must*` helpers — never routine I/O or validation failures.

## 3. Context Propagation & Goroutine Ownership

- **Context as first parameter:** Pass `ctx context.Context` as the first argument of every blocking, RPC, HTTP, and DB function; never store a `context.Context` inside a long-lived struct.
- **Structured goroutine lifetimes:** Every spawned goroutine must have an explicit owner, a guaranteed exit condition (`<-ctx.Done()` or channel close), and a join point (`errgroup.WithContext` or `sync.WaitGroup` — Go 1.25+ `wg.Go(...)`).
- **Channel cancellation safety:** Never perform an unbuffered channel send in a worker goroutine without either a `select` on `<-ctx.Done()` or a buffer sized to the guaranteed number of results (e.g., `make(chan result, 1)`), so early caller returns never strand the goroutine forever.
- **Bounded detachment (`context.WithoutCancel`):** Use `context.WithoutCancel(ctx)` only for intentionally detached post-response work (audit logs, graceful cleanup), and always wrap it immediately with `context.WithTimeout` + `defer cancel()`.

## 4. HTTP Server & Client Hardening

- **Server timeouts & body bounds:** Never expose bare `http.ListenAndServe` or `http.DefaultServeMux` to production traffic (zero timeouts). Configure an explicit `&http.Server{}` with `ReadHeaderTimeout`, `IdleTimeout`, and `ReadTimeout`/`WriteTimeout` (or per-handler `http.ResponseController` deadlines for streaming). Wrap untrusted request bodies with `http.MaxBytesReader(w, r.Body, maxBytes)` before decoding JSON/form payloads.
- **Isolate `/debug/pprof`:** Never register `_ "net/http/pprof"` on a public router or `http.DefaultServeMux`; bind diagnostic endpoints strictly to an internal/loopback admin mux.
- **Client timeouts & keep-alive reuse:** Never use zero-timeout `http.Client{}` or `http.DefaultClient` in production services. Construct a shared `*http.Client` with explicit `Timeout` and transport timeouts (`DialContext`, `TLSHandshakeTimeout`, `ResponseHeaderTimeout`). On every `err == nil` response, `defer resp.Body.Close()` immediately and drain bounded residual bytes (`io.Copy(io.Discard, io.LimitReader(resp.Body, limit))`) before closing so HTTP/1.1 connections return cleanly to the pool.

## 5. `sqlc` / `pgx` Persistence Hygiene

- **Compile-time checked SQL (`sqlc`):** Prefer `sqlc` generated queries over string-built SQL so parameter types, nullability, and schema drift fail at compile time (`sqlc.narg()` / `CASE` for optional filters).
- **Explicit pool limits & startup verification:** Configure `pgxpool.Config` with bounded `MaxConns`, `MinConns`, `MaxConnLifetime`, and `MaxConnIdleTime` (or `sql.DB` `SetMaxOpenConns`/`SetMaxIdleConns`/`SetConnMaxLifetime`), and verify live reachability with `Ping(ctx)` (`sql.Open` alone is lazy and validates nothing!).
- **Transaction & row cursor invariants:**
  - Immediately write `defer tx.Rollback(ctx)` right after `tx, err := pool.Begin(ctx)` (returns `pgx.ErrTxClosed` / `sql.ErrTxDone` harmlessly once `tx.Commit(ctx)` succeeds).
  - Always `defer rows.Close()` and check `if err := rows.Err(); err != nil` immediately after `for rows.Next()` so mid-stream network/cursor failures never masquerade as partial success.
- **PostgreSQL handoff:** When designing PostgreSQL schemas, constraints, MVCC/SSI isolation, or multi-tenant RLS policies, check whether the `stack-postgres-data` skill is installed and load its `references/design-and-idioms.md` and its `references/migrations-rls.md`.
