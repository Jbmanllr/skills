# Go Testing, Concurrency, Mutation & Allocation Performance

Verification patterns for `spec-tdd`, `harness-gating`, and `proof-pruning` in Go 1.24-1.27+ modules.

## 1. Mandatory `go test` Concurrency, Caching & Targeted Execution Fidelity

- **Default Verification Command:** Run `go test -json -race -shuffle=on -count=1 ./...` on applicable executable slices where CGO/`-race` is supported:
  - `-count=1` disables `go test`'s result cache (**`go test ./...` caches passes only**, never `FAIL`) so tests genuinely execute on every check.
  - `-shuffle=on` randomizes test order (printing the seed for deterministic replay) to expose shared global state.
  - `-race` enables Go's TSan v3 race detector (typical program-dependent overhead: `2–20x` execution time, `5–10x` memory, `8 B` per `defer`/`recover` until goroutine exit; requires `cgo`). **Executed-paths-only caveat:** `-race` checks only executed paths and interleavings — a green `-race` run never proves race-freedom. Note `-race` automatically enables `-covermode=atomic` when combined with `-cover` (pass `-covermode=atomic` explicitly for non-race parallel coverage).
- **Subtest `-run` Slash Rules (Stage 1 Resume):** `testing` splits unbracketed top-level `/` segments before compiling each segment regex, so top-level alternation of complete anchored paths or individually anchored segments (`-run '^TestA$/^sub$'`) works, whereas wrapping the whole expression in outer parentheses (`-run '^(TestA/sub|TestB)$'`) breaks slash splitting! Delegate Stage 1 resume to `harness-gating`'s `references/adaptive-execution-and-resume.md` in a separate slice if installed; otherwise rerun failing test/subtest paths with properly anchored expressions.
- **CRITICAL — Targeted Test-Pass Trap (Package Pass vs. Named Test Pass):** `go test` prints `[no test files]` and exits `0` for empty packages, AND a package with an unmatched `-run` filter or all-skipped tests still exits `0` and emits a **package-level** `"Action":"pass"` JSON event! Never count every `"Action":"pass"` event blindly: preserve process exit `0` **AND require at least one terminal `"Action":"pass"` event carrying a non-empty `"Test"` field** in the intended package matching the targeted test/subtest (distinguishing skipped tests/packages, and validating with an empty-selection control and a real passing test; wrap with `harness-gating`'s `scripts/harness-gate.mjs` if installed). Require actual test evidence only on slices that need test proof.
- **Modern `testing.T` Helpers, Package Seams & Parallel Panics:**
  - Prefer external black-box test packages (`package foo_test`) with `google/go-cmp` (`cmp.Diff`) for structural assertions. Avoid capturing a parent `assert := assert.New(t)` and reusing it inside `t.Run` subtests (binds failures to the parent `t` instead of the subtest `t`).
  - Prefer `t.Context()` (Go `1.24+`) for automatically cancelled test contexts and `t.ArtifactDir()` (Go `1.26+`, returns one shared directory per test/run and persists files only when `-artifacts` is passed) for diagnostic outputs.
  - **`t.Setenv` / `t.Chdir` parallel panic:** Both panic when called inside or under `t.Parallel()` (just like `testing.AllocsPerRun`).
  - Never call `t.FailNow()`, `t.Fatal()`, or `testify/require.*` from a child goroutine — report failures via `t.Error` or send errors over a channel back to the test goroutine.

## 2. Deterministic Time, HTTP & Stdlib Conformance Testing

- **Bubble Time Instead of Real `time.Sleep` (`testing/synctest`, Go `1.25`–`1.27`):** Wrap retries, backoff, debounce, timeouts, and ticker logic inside `synctest.Test(t, func(t *testing.T) { ... })` (GA in Go `1.25`, enhanced in `1.27`) so time-dependent tests run deterministically without wall-clock sleeps (note bubble time does not eliminate external I/O or non-bubble scheduling variance).
  - **Unconditional bubble panic rules:** Calling `t.Run`, `t.Parallel`, or `t.Deadline` on the bubble's `*testing.T` panics **unconditionally** — even an ordinary serial `t.Run` that never escapes the bubble panics! Create outer `t.Run` subtests first and enter a separate `synctest.Test` inside each leaf test/subtest.
- **CRITICAL TRAP — `synctest.Wait()` Does NOT Advance Fake Time:**
  - `synctest.Wait()` blocks only until every goroutine in the bubble is *durably blocked* (e.g., on channel ops, timers, or bubble-internal sync).
  - Advance fake time explicitly: in Go `1.27+`, `synctest.Sleep(d)` is a convenience helper that sequentially calls `time.Sleep(d)` followed by `synctest.Wait()` (not an atomic primitive); in Go `1.25`–`1.26`, call `time.Sleep(d)` followed by `synctest.Wait()` before asserting post-deadline behavior.
- **`httptest` Lifecycle & Transport Boundary Caveats:**
  - Real OS sockets sit outside a synctest bubble and are not durably blocking. Isolate in-bubble HTTP tests with Go `1.27`'s in-memory **`httptest.NewTestServer`** or `net.Pipe()`.
  - Always pair `httptest.NewServer` / `httptest.NewTLSServer` with `defer srv.Close()` (or `t.Cleanup(srv.Close)` when subtests call `t.Parallel()`). Remember `httptest.NewTestServer` exercises TLS in memory, whereas in-memory pipes (`httptest.NewTestServer` / `net.Pipe()`, and `httptest.NewRecorder` which bypasses HTTP transport) do **not** exercise real kernel TCP socket timeouts, buffers, or OS socket lifecycle — verify real TCP socket behavior against a real loopback listener.
- **Stdlib Conformance & Integration Binary Coverage:**
  - Verify custom `io.Reader` / streaming code with **`testing/iotest`** (`OneByteReader`, `HalfReader`, `DataErrReader`, `TestReader`), custom filesystems with **`testing/fstest.TestFS`**, and custom `slog.Handler` implementations with **`testing/slogtest.Run`**.
  - Measure real black-box/E2E binary coverage via `go build -cover`, collecting profiles under `GOCOVERDIR` and merging/reporting with `go tool covdata`.

## 3. Complementary Goroutine Leak Proofs (`goleak` & Go `1.27` `goroutineleak`)

Use **`go.uber.org/goleak`** and Go `1.27`'s **`goroutineleak`** profile as **complementary** checks (not replacements for each other):

- **Go `1.27+` `goroutineleak` Profile (`runtime/pprof`):** Uses GC reachability to detect blocked goroutines whose **blocking synchronization primitive** is unreachable from any runnable goroutine. **Caveats:** Misses leaked goroutines waiting on globally reachable primitives (unstopped `time.Ticker` loops, background pollers, package-global channels), and collecting the profile **forces a GC** (protect profile endpoints and pick collection cadence deliberately in production).
- **`go.uber.org/goleak` (Test-Exit Assertions):** Enforce `goleak.VerifyTestMain(m)` in `TestMain` or `defer goleak.VerifyNone(t)` on concurrency-heavy packages to catch lingering goroutines (including live-referenced tickers/pollers) **subject to its observation window and default/configured stack ignore filters**. **`t.Parallel()` caveat:** `defer goleak.VerifyNone(t)` cannot reliably attribute leaks per test under `t.Parallel()` — prefer `goleak.VerifyTestMain(m)` for parallel test packages.

## 4. Native Fuzzing (`testing.F`) & Property-Based Testing (`rapid`)

- **Committed `testing.F` Regression Seeds (`V0`):**
  - `testing.F` accepts Go's documented fuzz parameter whitelist (integers, floats, `bool`, `string`, `[]byte`, `rune`/`byte`; excludes e.g. `complex` and `uintptr` — derive composite inputs deterministically from bytes). Every failing corpus entry saved under `testdata/fuzz/<FuzzName>/` replays automatically and deterministically on `go test ./...` — commit minimized crash seeds to git and replay single entries with `-run=FuzzX/<hash>`.
  - Run bounded coverage-guided fuzzing (`go test -fuzz=FuzzX -fuzztime=30s` or `-fuzztime=10000x`) in scheduled CI or targeted campaigns (only one `-fuzz=` target runs per invocation).
- **Property-Based & Stateful Testing (`pgregory.net/rapid`):**
  - Adopt **`rapid`** (Hypothesis-style integrated shrinking + stateful `rapid.StateMachine`) over stdlib's frozen `testing/quick`.
  - Replay failures deterministically via `-rapid.seed=<seed>` and promote shrunk counterexamples into explicit table-driven `t.Run` unit tests.

## 5. Diff-Scoped Mutation Testing (`gremlins`)

- Run **`gremlins unleash --diff <base-ref> --fail-on=timed-out,errored`** (`Apache-2.0`, v0.8.0+) scoped to changed packages (ensure git history includes the merge-base so `<base-ref>` resolves).
- **CRITICAL `--fail-on` TRAP:** Bare `--fail-on` is invalid (it requires explicit statuses such as `timed-out,errored`), AND `--fail-on=timed-out,errored` rejects **inconclusive mutants only** — surviving mutants still exit `0` unless you ALSO enforce explicit project efficacy/coverage thresholds (`--threshold-efficacy`, `--threshold-mcover`) or parse and classify surviving mutants!
- Distinguish **zero eligible mutants** on docs/non-code diffs (`N/A`) from **zero reached mutants** when executable code changed (pair with `proof-pruning`'s `references/diff-mutation-audit.md` in a separate slice if installed; otherwise inspect every surviving mutant on changed lines and add a concrete failing assertion).
- **Do NOT install `zimmski/go-mutesting`** (unmaintained since 2021; use `gremlins` or maintained `avito-tech/go-mutesting` only if already present).

## 6. Exact Allocation Gates & Statistical Benchmarks (`AllocsPerRun`, `b.Loop`, `benchstat`)

- **`testing.AllocsPerRun` — CRITICAL INTEGER-TRUNCATION & WARM-UP TRAP:**
  - `testing.AllocsPerRun(runs, fn)` executes **one excluded warm-up run** (which can hide cold-start allocations!), sums total process allocations across `runs`, and performs **integer division** before converting to `float64`! Consequently, `testing.AllocsPerRun(100, fn)` returns **`0`** even if **`99` allocations** occurred across the `100` measured calls — silently masking rare or sub-1 allocations!
  - Label `AllocsPerRun` as a warmed-up integral average (treating `100` as an example only). **Warning — `BenchmarkResult.AllocsPerOp()` (`b.ReportAllocs()` with `b.Loop()`) ALSO integer-divides** (`r.MemAllocs / uint64(r.N)`), so `1` allocation across `100` calls prints `0 allocs/op`! For a **strict zero-allocation contract**, exercise the specific rare or cold-start allocating input directly with fresh state, isolate background goroutines, and assert **exact single-run** (`testing.AllocsPerRun(1, fn) == 0`) or an **exact total `runtime.ReadMemStats` / `b.ReportMetric` total-allocation delta (`MemAllocs == 0`)** across the measured interval.
  - `testing.AllocsPerRun` sets `GOMAXPROCS=1` internally and **panics in Go `1.25+` if run inside `t.Parallel()`**.
- **`b.Loop()` Benchmarks (Go `1.24` introduced; Go `1.26+` inlining fixed):**
  - Prefer `for b.Loop() { ... }` over manual `for range b.N` loops: excludes setup/teardown from timing and prevents dead-code elimination without package-global sinks. *(Note: Go `1.24`'s `b.Loop()` inlining limitation remained in Go `1.25` and was lifted in Go **`1.26`**.)*
- **Statistical Comparison (`benchstat`, `V1`):**
  - Never block PRs on single-run wall-clock `ns/op` on noisy shared CI runners. Interleave baseline and candidate runs on the same quiet host (`go test -bench=BenchmarkX -benchmem -count=<N> ./...`, treating `10` as an illustrative starting count sized to platform variance) and compare with `benchstat old.txt new.txt` (displays medians, compares via Mann-Whitney U, and marks deltas `~` when **`p > alpha`**, default `0.05`). Define a material regression threshold before gating so an underpowered run cannot clear a real regression.

## 7. Real-DB, Counted-Work & Cross-Skill Handoffs (One Slot per Slice)

- **Real PostgreSQL & `1+N` guards:** Test `sqlc`/`pgx` repositories against real PostgreSQL (never SQLite fakes). When database tests or RLS audits are needed, check whether the `stack-postgres-data` skill is installed and route each database question to **one** slot in a separate slice (its `references/testing-and-perf.md` for real PG/plan tests or its `references/migrations-rls.md` for RLS auditing); otherwise run tests against a real Postgres instance, verify query plans with `EXPLAIN`, and for RLS run positive and negative CRUD checks across two tenants under a non-superuser, non-`BYPASSRLS`, non-owner serving role (never use `EXPLAIN` to verify RLS tenant isolation). Guard `1+N` query regressions with a `pgx.QueryTracer` counter measured across **two distinct parent cardinalities** (e.g., `1` vs `>= 3` parents) plus a `+1` self-test (load `harness-gating`'s `references/counted-work-and-load.md` in a separate slice if installed; otherwise assert fixed query ceilings across two cardinalities directly).
- **Flake ratchets & Stage 1 resume:** Route each question to **one** `harness-gating` slot in a separate slice — load `harness-gating`'s `references/flakiness-and-ratchets.md` for flake ratchets or its `references/adaptive-execution-and-resume.md` for Stage 1 resume if installed; otherwise enforce skip/flake ratchets and anchored `-run '^Test$/^Sub$'` resume directly.
- **Spec-blind oracles & API contracts:** Load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` in a separate slice if installed; otherwise derive behavioral assertions from exported package contracts and real loopback/DB boundaries. For `released` module compatibility (`apidiff`, `buf`, `sqlc`), route to [v0-toolchain.md](v0-toolchain.md) in its own slice.
