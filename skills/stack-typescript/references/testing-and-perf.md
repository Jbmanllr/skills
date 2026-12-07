# TypeScript, Node, and Bun Testing and Performance

Stack-specific test runners, type-level assertions, MSW 3 wire stubs, async race scheduling, StrykerJS diff-mutation, and V8 benchmarking discipline. For language-agnostic oracle design and harness gating laws, load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` or `harness-gating`'s `references/flakiness-and-ratchets.md` if installed.

## 1. Runners, Type-Level Tests, and Leak Detection

- **Vitest (`v5.1+`):**
  - Keep `--passWithNoTests=false` (default in strict CI) so misconfigured globs cannot pass with `0` executed tests.
  - Enable `detectAsyncLeaks` to surface unclosed timers, sockets, and pending handles that otherwise cause silent teardown hangs.
  - Pair runtime tests with static type tests (`expectTypeOf` from Vitest or `@ts-expect-error` negative cases) so type-contract regressions fail `tsc --noEmit` / `vitest typecheck`.
- **Node native test runner (`node --test`):**
  - Valid for zero-dependency packages and CLIs. Because Node 22/24/26 native type-stripping performs **zero** static type checks, always pair `node --test` with `tsc --noEmit`.
  - Parse structured test reporters (TAP/JUnit/JSON) or exact exit status; never grep logs for bare `fail` substrings because Node 24 prints benign `fail 0` summary lines on passing runs.
- **Bun test (`bun test`):**
  - Fast local loop, but when a package ships to Node.js production runtimes, run CI verification on the target Node version as well so Node-specific module resolution, `node:*` API quirks, and V8 behavior are actually exercised.

## 2. Network Wire Stubs with MSW 3 (`v3.0.9+`)

- **Strict unhandled-request/frame failure:** In MSW 3.x, configure `onUnhandledFrame: 'error'` (note the MSW 3.x rename from `onUnhandledRequest` for WebSocket/frame interception, alongside strict unhandled HTTP request errors) so unexpected outbound calls fail the test immediately rather than silently leaking or passing.
- **Clean per-test handler isolation:** Call `server.listen({ ... })` in `beforeAll`, `server.resetHandlers()` in `afterEach`, and `server.close()` in `afterAll` so per-test overrides never bleed into sibling specs.
- **Epistemic boundary:** MSW verifies client behavior against assumed wire shapes; it never proves backend API compatibility. Pair MSW with contract tests (OpenAPI/JSON Schema/Pact) or real boundary integration tests for server changes.

## 3. Deterministic Async Races, Timers, and Property Testing

- **Async interleaving with `fast-check` (`v4.11+`):** Use `fc.scheduler()` and `fc.scheduledModelRun` to explore Promise resolution orders deterministically across concurrent caches, queues, and retry loops.
- **Pin counterexamples permanently:** `fast-check` `{ seed, path }` replay can drift when arbitraries evolve; promote every shrunk counterexample into an explicit deterministic unit regression test.
- **Fake timers without sleeps:** Use `vi.useFakeTimers()` with `await vi.advanceTimersByTimeAsync(ms)` (or Node's `mock.timers`) instead of wall-clock `setTimeout` sleeps. Always restore real timers in `afterEach` (`vi.useRealTimers()`).
- **Security-aware fuzzing:** For parsers, sanitizers, or untrusted-input codecs, run `@jazzer.js/core` v4 inside Vitest/Jest on scheduled/audit runs to catch prototype pollution, ReDoS, and injection sinks, then commit minimized crash inputs as permanent unit tests.

## 4. Diff-Scoped Mutation Testing with StrykerJS (`v10.1+`)

- **`--since` myth (critical gotcha):** **`StrykerJS` has NO `--since` flag** (`--since` is a Stryker.NET feature). Do not emit `--since` in JS/TS commands or CI recipes.
- **Correct PR diff scoping:** Combine `--incremental` with an explicit changed-file list passed to `--mutate`:
  ```bash
  npx stryker run --incremental --mutate "src/billing/invoice.ts,src/auth/guard.ts"
  ```
- **Result triage:** Separate `Survived`, `NoCoverage`, `Timeout`, and `CompileError` outcomes; ignore compile-error mutants and inspect survivors against real contract invariants (load `proof-pruning`'s `references/diff-mutation-audit.md` if installed for arid-node filtering and unique-kill proof). Never run full-repo blocking StrykerJS on every PR.

## 5. V8 Benchmarks, Counted-Work Gates, and Profiling

- **V8 JIT warmup and CI noise trap:** V8 Ignition/Sparkplug/Maglev/TurboFan tier-ups and GC cycles invalidate single-run `console.time` checks and make shared-CI wall-clock microbenchmarks noisy. Never hard-block PRs on wall-clock JS timings on shared CI runners.
- **Rigorous local/bare-metal microbenchmarks:** Use `tinybench` (`vitest bench`) or `mitata` in sequential **fresh-process AB/BA interleaved runs** (alternating baseline A and candidate B across fresh Node processes) paired with an **A/A noise control** (baseline vs baseline) to confirm the measured delta exceeds environmental noise.
- **Deterministic CI `V0` perf gates:** Gate PR CI on **counted work** (emitted SQL queries, parsed items, allocations, serialized payload bytes) or `CodSpeed` CPU-instruction simulation rather than wall-clock milliseconds.
- **Profiling tools (retire `Clinic.js`):** `Clinic.js` is explicitly unmaintained and unreliable on modern Node internals. Profile Node/TS workloads with built-in `node --cpu-prof` and `node --heap-prof`, `0x` (`MIT`), `samply` (`Apache-2.0 OR MIT`), or `memlab` (`MIT`) for heap-retainer diffs.

## 6. Cross-Stack Testing Handoffs

- **Browser UI, DOM geometry, and WCAG:** Never test real CSS layout, `<dialog>`/Popover top-layer, `ResizeObserver`, or DOMPurify sanitization in `happy-dom`/`jsdom`; load `stack-web-ui`'s `references/testing-and-perf.md` if installed.
- **PostgreSQL queries, locks, and RLS:** Never emulate Postgres with in-memory SQLite; load `stack-postgres-data`'s `references/testing-and-perf.md` and its `references/migrations-rls.md` if installed.
