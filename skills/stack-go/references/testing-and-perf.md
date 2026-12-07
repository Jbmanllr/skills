# Go Testing, Concurrency, Mutation & Allocation Performance

Verification patterns for `spec-tdd`, `harness-gating`, and `proof-pruning` in Go 1.24-1.27+ modules.

## 1. Mandatory `go test` Concurrency & Non-Caching Flags

- **Default Verification Command:** Run `go test -race -shuffle=on -count=1 ./...` for concurrency and determinism verification:
  - `-count=1` disables `go test`'s result cache so tests genuinely execute on every check.
  - `-shuffle=on` randomizes test order (prints the seed for deterministic replay on failure) to expose shared global state.
  - `-race` enables Go's TSan v3 race detector (requires `cgo`; note `-race` retains `8 B` per `defer`/`recover` until goroutine exit).
- **Zero-Test Trap (`executed_tests >= 1`):** `go test` prints `[no test files]` and exits `0` for packages with zero tests. Wrap verification with `harness-gating`'s `scripts/harness-gate.mjs` if installed, or verify non-zero `"Action":"pass"` test events from `go test -json`.
- **Modern `testing.T` Helpers & Goroutine Safety:**
  - Prefer `t.Context()` (Go `1.24+`) for automatically cancelled test contexts and `t.ArtifactDir()` (Go `1.26+`) for persisting diagnostic outputs cleanly.
  - Never call `t.FailNow()`, `t.Fatal()`, or `testify/require.*` from a child goroutine — report failures via `t.Error` or send errors over a channel back to the test goroutine.

## 2. Deterministic Time & Network Testing (`testing/synctest`, Go `1.25`–`1.27`)

- **Bubble Time Instead of Real `time.Sleep`:** Wrap retries, backoff, debounce, timeouts, and ticker logic inside `synctest.Test(t, func(t *testing.T) { ... })` (GA in Go `1.25`, enhanced in `1.27`) so time-dependent tests run in microseconds with zero wall-clock flake.
- **CRITICAL TRAP — `synctest.Wait()` Does NOT Advance Fake Time:**
  - `synctest.Wait()` blocks only until every goroutine in the bubble is *durably blocked* (e.g., on channel ops, timers, or bubble-internal sync).
  - Advance fake time explicitly using **`synctest.Sleep(d)`** (Go `1.27+`) or `time.Sleep(d)` followed by `synctest.Wait()` before asserting post-deadline behavior.
- **In-Memory Network Isolation Inside Bubbles:** Real OS sockets sit outside the synctest bubble and are not durably blocking. Isolate HTTP client/server tests with Go `1.27`'s in-memory **`httptest.NewTestServer`** or `net.Pipe()` so request/response exchanges stay fully deterministic inside the bubble.

## 3. Goroutine Leak Proofs (Go `1.27` `goroutineleak` Profile & `goleak`)

- **Go `1.27+` `goroutineleak` Profile (Preferred — Near-`0%` FP):** Uses the Go garbage collector's reachability graph (`runtime/pprof` `goroutineleak` profile, GA in Go `1.27`) to prove mathematically that blocked goroutines can never be unblocked again (eliminating heuristic sleep false positives).
- **Go `1.24`–`1.26` Fallback (`go.uber.org/goleak`):** Enforce `goleak.VerifyTestMain(m)` in `TestMain` or `defer goleak.VerifyNone(t)` on concurrency-heavy packages.

## 4. Native Fuzzing (`testing.F`) & Property-Based Testing (`rapid`)

- **Committed `testing.F` Regression Seeds (`V0`):**
  - Every failing corpus entry saved under `testdata/fuzz/<FuzzName>/` is replayed automatically and deterministically on every `go test ./...` run. Commit minimized crash seeds directly to git!
  - Run live coverage-guided fuzzing (`go test -fuzz=FuzzX -fuzztime=30s`) in scheduled CI or targeted campaigns — never run unbounded fuzz loops in PR checks (only one `-fuzz=` target runs per invocation).
- **Property-Based & Stateful Testing (`pgregory.net/rapid`):**
  - Adopt **`rapid`** (Hypothesis-style integrated shrinking + stateful `rapid.StateMachine`) over stdlib's frozen `testing/quick` (which lacks shrinking and stateful models).
  - Replay failures deterministically via `-rapid.seed=<seed>` and promote shrunk counterexamples into explicit table-driven `t.Run` unit tests.

## 5. Diff-Scoped Mutation Testing (`gremlins`)

- Run **`gremlins unleash --diff <base-ref>`** (`Apache-2.0`) scoped to changed packages to audit test oracle strength against surviving boundary/branch mutants (pair with `proof-pruning`'s `references/diff-mutation-audit.md` if installed).
- Confirm generated mutant counts are non-zero before treating a run as clean; keep diff-scoped because Go recompiles per mutated package.
- **Do NOT install `zimmski/go-mutesting`** (unmaintained since 2021; use `gremlins` or maintained `avito-tech/go-mutesting` only if already present).

## 6. Zero-Jitter Allocation & Statistical Benchmark Gates

- **`testing.AllocsPerRun` (`V0` Exact Allocation Gate):**
  - Gate `0 allocs/op` (or exact allocation caps) on hot parsers, codecs, and middleware with `allocs := testing.AllocsPerRun(100, fn)`.
  - Run under **`GOMAXPROCS=1`** and **NEVER inside `t.Parallel()`** — Go `1.25+` explicitly panics if `AllocsPerRun` executes during a parallel test to prevent cross-test heap contamination.
- **`b.Loop()` Benchmarks (Go `1.25`–`1.26+`):**
  - Prefer `for b.Loop() { ... }` over manual `for range b.N` loops: automatically excludes setup/teardown from timing and prevents dead-code elimination without package-global sink hacks. *(Note: Go `1.24`'s initial `b.Loop()` inlining limitation was fixed in Go `1.25`/`1.26`.)*
- **Statistical Comparison (`benchstat`, `V1`):**
  - Never block PRs on single-run wall-clock `ns/op` on noisy shared CI runners. Collect `go test -bench=BenchmarkX -benchmem -count=10 ./...` on an isolated/quiet host and compare with `benchstat old.txt new.txt` for Wilcoxon/bootstrap significance.

## 7. Real-DB & Counted-Work Boundaries

- Test `sqlc`/`pgx` repositories against real PostgreSQL (never SQLite fakes; check whether the `stack-postgres-data` skill is installed and load its `references/testing-and-perf.md` and its `references/migrations-rls.md` for non-superuser RLS and `EXPLAIN` pinning).
- Guard `1+N` query regressions deterministically by attaching a `pgx.QueryTracer` counter in tests seeded with `>= 3` parent entities (load `harness-gating`'s `references/counted-work-and-load.md` if installed).
