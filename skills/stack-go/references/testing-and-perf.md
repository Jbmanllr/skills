# Go Testing, Concurrency, Mutation & Allocation Performance

Verification patterns for `spec-tdd`, `harness-gating`, and `proof-pruning` in Go 1.24-1.27+ modules.

## 1. Mandatory `go test` Concurrency, Caching & Filtering Discipline

- **Default Verification Command:** Run `go test -race -shuffle=on -count=1 ./...` for concurrency and determinism verification:
  - `-count=1` disables `go test`'s result cache (**`go test ./...` caches passes only**, never `FAIL`) so tests genuinely execute on every check.
  - `-shuffle=on` randomizes test order (prints the seed for deterministic replay on failure) to expose shared global state.
  - `-race` enables Go's TSan v3 race detector (`~0%` FP, `2--20x` CPU / `5--10x` RAM; requires `cgo` and retains `8 B` per `defer`/`recover` until goroutine exit). **Executed-paths-only caveat:** `-race` checks only executed paths and interleavings -- a green `-race` run never proves race-freedom. Always add `-covermode=atomic` when collecting coverage under `-race` or parallel suites.
- **Subtest `-run` Slash Trap (Stage 1 Resume):** `testing` splits `-run` on `/` *before* compiling each regex segment, breaking combined subtest filters like `-run '^(TestA/sub|TestB)$'`. Target subtests individually with anchored segments (`-run '^TestA$/^sub$'`) and use `|` alternation only on slash-free top-level test names (delegate Stage 1 resume to `harness-gating`'s `references/adaptive-execution-and-resume.md` if installed; otherwise rerun each failing top-level/subtest pair with its own `-run '^Test$/^Sub$'` invocation).
- **Zero-Test Trap (`executed_tests >= 1`):** `go test` prints `[no test files]` and exits `0` for packages with zero tests. Wrap verification with `harness-gating`'s `scripts/harness-gate.mjs` if installed; otherwise verify non-zero `"Action":"pass"` test events from `go test -json`.
- **Modern `testing.T` Helpers, Package Seams & Parallel Panics:**
  - Prefer external black-box test packages (`package foo_test`) with `google/go-cmp` (`cmp.Diff`) for structural assertions. Avoid capturing a parent `assert := assert.New(t)` and reusing it inside `t.Run` subtests (binds failures to the parent `t` instead of the subtest `t`).
  - Prefer `t.Context()` (Go `1.24+`) for automatically cancelled test contexts and `t.ArtifactDir()` (Go `1.26+`, returns one shared directory per test/run and persists files only when `-artifacts` is passed) for diagnostic outputs.
  - **`t.Setenv` / `t.Chdir` parallel panic:** Both panic when called inside or under `t.Parallel()` (just like `testing.AllocsPerRun`).
  - Never call `t.FailNow()`, `t.Fatal()`, or `testify/require.*` from a child goroutine -- report failures via `t.Error` or send errors over a channel back to the test goroutine.

## 2. Deterministic Time, HTTP & Stdlib Conformance Testing

- **Bubble Time Instead of Real `time.Sleep` (`testing/synctest`, Go `1.25`--`1.27`):** Wrap retries, backoff, debounce, timeouts, and ticker logic inside `synctest.Test(t, func(t *testing.T) { ... })` (GA in Go `1.25`, enhanced in `1.27`) so time-dependent tests run in microseconds with zero wall-clock flake.
  - **Bubble panic rules:** Inside a `synctest.Test` bubble, calling `t.Parallel()` or `t.Deadline()` on the bubble `*testing.T` panics, and calling `t.Run` inside a bubble is restricted / panics when subtests violate bubble isolation rules (e.g., `t.Run` inside a bubble cannot escape bubble constraints or call `t.Parallel()`). Keep `synctest.Test` inside each leaf test or `t.Run` subtest rather than nesting `t.Parallel`/`t.Deadline`/subtests inside the bubble.
- **CRITICAL TRAP -- `synctest.Wait()` Does NOT Advance Fake Time:**
  - `synctest.Wait()` blocks only until every goroutine in the bubble is *durably blocked* (e.g., on channel ops, timers, or bubble-internal sync).
  - Advance fake time explicitly: in Go `1.27+`, `synctest.Sleep(d)` is a convenience helper that sequentially calls `time.Sleep(d)` followed by `synctest.Wait()` (not an atomic primitive); in Go `1.25`--`1.26`, call `time.Sleep(d)` followed by `synctest.Wait()` before asserting post-deadline behavior.
- **`httptest` Lifecycle & Transport Boundary Caveats:**
  - Real OS sockets sit outside a synctest bubble and are not durably blocking. Isolate in-bubble HTTP tests with Go `1.27`'s in-memory **`httptest.NewTestServer`** or `net.Pipe()`.
  - Always pair `httptest.NewServer` / `httptest.NewTLSServer` with `defer srv.Close()` (or `t.Cleanup(srv.Close)` when subtests call `t.Parallel()` so the listener outlives the parent function until parallel subtests complete). Remember `httptest.NewTestServer` can exercise TLS in memory (via its TLS config/client), whereas in-memory pipes (`httptest.NewTestServer` / `net.Pipe()`, and `httptest.NewRecorder` which bypasses HTTP transport) do **not** exercise real kernel TCP socket timeouts, buffers, or OS socket lifecycle -- verify real TCP socket behavior against a real loopback listener.
- **Stdlib Conformance & Integration Binary Coverage:**
  - Verify custom `io.Reader` / streaming code with **`testing/iotest`** (`OneByteReader`, `HalfReader`, `DataErrReader`, `TestReader`), custom filesystems with **`testing/fstest.TestFS`**, and custom `slog.Handler` implementations with **`testing/slogtest.Run`**.
  - Measure real black-box/E2E binary coverage via `go build -cover`, collecting profiles under `GOCOVERDIR` and merging/reporting with `go tool covdata`.

## 3. Complementary Goroutine Leak Proofs (`goleak` & Go `1.27` `goroutineleak`)

Use **`go.uber.org/goleak`** and Go `1.27`'s **`goroutineleak`** profile as **complementary** checks (not replacements for each other):
- **Go `1.27+` `goroutineleak` Profile (`runtime/pprof` -- Near-`0%` FP Unreachable Proofs & Prod Diagnostics):** Uses the Go GC reachability graph to prove mathematically that blocked goroutines can never be unblocked again (safe even in production `pprof`). **Blind spot:** GC reachability **misses leaked goroutines that still hold live references** (e.g., unstopped `time.Ticker` loops, background pollers, or goroutines waiting on package-global channels).
- **`go.uber.org/goleak` (Deterministic Test-Exit Assertions):** Enforce `goleak.VerifyTestMain(m)` in `TestMain` or `defer goleak.VerifyNone(t)` on concurrency-heavy packages to catch *all* lingering goroutines at test exit, including live-referenced tickers and pollers that `goroutineleak` cannot flag. **`t.Parallel()` caveat:** `defer goleak.VerifyNone(t)` cannot reliably attribute leaks per test when tests run under `t.Parallel()` — prefer `goleak.VerifyTestMain(m)` for parallel test packages.

## 4. Native Fuzzing (`testing.F`) & Property-Based Testing (`rapid`)

- **Committed `testing.F` Regression Seeds (`V0`):**
  - `testing.F` accepts only scalar primitives, `[]byte`, and `string` arguments (derive composite inputs deterministically from bytes). Every failing corpus entry saved under `testdata/fuzz/<FuzzName>/` replays automatically and deterministically on `go test ./...` -- commit minimized crash seeds to git and replay single entries with `-run=FuzzX/<hash>`.
  - Run bounded coverage-guided fuzzing (`go test -fuzz=FuzzX -fuzztime=30s` or `-fuzztime=10000x`) in scheduled CI or targeted campaigns -- never run unbounded fuzz loops in PR checks (only one `-fuzz=` target runs per invocation).
- **Property-Based & Stateful Testing (`pgregory.net/rapid`):**
  - Adopt **`rapid`** (Hypothesis-style integrated shrinking + stateful `rapid.StateMachine`) over stdlib's frozen `testing/quick` (which lacks shrinking and stateful models).
  - Replay failures deterministically via `-rapid.seed=<seed>` and promote shrunk counterexamples into explicit table-driven `t.Run` unit tests.

## 5. Diff-Scoped Mutation Testing (`gremlins`)

- Run **`gremlins unleash --diff <base-ref>`** (`Apache-2.0`) scoped to changed packages to audit test oracle strength against surviving boundary/branch mutants (ensure CI checks out full git history with `fetch-depth: 0` so `<base-ref>` resolves, and pass `--fail-on` — plus configured threshold flags such as `--threshold-efficacy` / `--threshold-mcover` as needed — because `gremlins unleash --diff` otherwise exits `0` without failing CI; pair with `proof-pruning`'s `references/diff-mutation-audit.md` if installed; otherwise inspect every surviving mutant on changed lines and add a concrete failing assertion).
- Confirm generated mutant counts are non-zero before treating a run as clean; keep diff-scoped because Go recompiles per mutated package.
- **Do NOT install `zimmski/go-mutesting`** (unmaintained since 2021; use `gremlins` or maintained `avito-tech/go-mutesting` only if already present).

## 6. Zero-Jitter Allocation & Statistical Benchmark Gates

- **`testing.AllocsPerRun` (`V0` Exact Allocation Gate):**
  - Gate `0 allocs/op` (or exact allocation caps) on hot parsers, codecs, and middleware with `allocs := testing.AllocsPerRun(100, fn)`.
  - `testing.AllocsPerRun` sets `GOMAXPROCS=1` internally during measurement and must **NEVER run inside `t.Parallel()`** -- Go `1.25+` explicitly panics if `AllocsPerRun` executes during a parallel test to prevent cross-test heap contamination.
- **`b.Loop()` Benchmarks (Go `1.25`--`1.26+`):**
  - Prefer `for b.Loop() { ... }` over manual `for range b.N` loops: automatically excludes setup/teardown from timing and prevents dead-code elimination without package-global sink hacks. *(Note: Go `1.24`'s initial `b.Loop()` inlining limitation was fixed in Go `1.25`/`1.26`.)*
- **Statistical Comparison (`benchstat`, `V1`):**
  - Never block PRs on single-run wall-clock `ns/op` on noisy shared CI runners. Collect `go test -bench=BenchmarkX -benchmem -count=10 ./...` on an isolated/quiet host and compare with `benchstat old.txt new.txt` (Mann--Whitney U / Wilcoxon rank-sum test on medians, marking insignificant deltas `~` when `p >= 0.05`).

## 7. Real-DB, Counted-Work & Cross-Skill Handoffs

- **Real PostgreSQL & `1+N` guards:** Test `sqlc`/`pgx` repositories against real PostgreSQL (never SQLite fakes; if the `stack-postgres-data` skill is installed, load its `references/testing-and-perf.md` and its `references/migrations-rls.md` for non-superuser RLS and `EXPLAIN` pinning; otherwise run tests against a real Postgres instance and verify `EXPLAIN` plans directly). Guard `1+N` query regressions deterministically with a `pgx.QueryTracer` counter seeded with `>= 3` parent entities (load `harness-gating`'s `references/counted-work-and-load.md` if installed; otherwise assert exact query ceilings directly in integration tests).
- **Flake ratchets & Stage 1 resume:** Load `harness-gating`'s `references/flakiness-and-ratchets.md` and its `references/adaptive-execution-and-resume.md` if installed; otherwise enforce skip/flake ratchets and per-subtest `-run '^Test$/^Sub$'` resume directly.
- **Spec-blind oracles & API contracts:** Load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed; otherwise derive behavioral assertions from exported package contracts and real loopback/DB boundaries. For `released` module compatibility (`apidiff`, `buf`, `sqlc`), see [v0-toolchain.md](v0-toolchain.md).
