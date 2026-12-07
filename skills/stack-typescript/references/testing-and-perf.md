# TypeScript, Node, and Bun Testing and Performance

Stack-specific test runners, type-level assertions, MSW 3 wire stubs, async race scheduling, StrykerJS diff-mutation, and V8 benchmarking discipline. For language-agnostic oracle design, flakiness ratchets, and adaptive failed-first resume, load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md`, `harness-gating`'s `references/flakiness-and-ratchets.md`, or its `references/adaptive-execution-and-resume.md` if installed; otherwise enforce fail-closed assertions, non-zero executed-test gates, and verified failed-first resume directly.

## 1. Runners, Type-Level Tests, and Leak Detection

- **Vitest (`v5.1+`):**
  - Keep `--passWithNoTests=false` (default in strict CI) so misconfigured globs cannot pass with `0` executed tests. Use `detectAsyncLeaks` as an opt-in diagnostic option (for CI leak audits or debugging teardown hangs rather than unconditionally on every fast local run, as handle tracking carries runtime overhead) to surface unclosed timers, sockets, and pending handles.
  - Coverage providers: `v8` (AST-remapped in `>= 3.2`) matches `istanbul` accuracy on V8 targets; keep `istanbul` on non-V8 targets (`workerd`, Firefox/WebKit browser runs, Bun/JSC). Keep MSW-backed suites included in coverage runs rather than excluding them.
  - Assertion and concurrency hygiene: prefer `toStrictEqual` over `toEqual` (catches extra `undefined` keys, sparse arrays, and prototype drift); avoid mutating global spies inside `test.concurrent` with `restoreMocks: true`; isolate `fsModuleCachePath` per worktree to prevent `ENOTEMPTY` cache collisions; set `NODE_OPTIONS=--max-old-space-size=6144` when monorepo suites hit V8 heap OOMs.
  - Pair runtime tests with static type tests (`expectTypeOf` from Vitest, `@ts-expect-error`, or `tsd` `0.33+` for published `.d.ts` public APIs) so type-contract regressions fail `tsc --noEmit` / `vitest --typecheck`.
- **Jest (`v30+` / Medusa v2):**
  - Set `watchman: false` on macOS when Watchman triggers `60 s` `syncToNow` stalls.
  - Treat `--forceExit` strictly as a last-resort escape hatch **only behind `--detectOpenHandles` diagnosis** — never configure it as a blanket default that masks leaked handles. Diagnose and close owned handles with `--detectOpenHandles` first; scope `--forceExit` only as a tracked temporary backstop for unowned third-party leaked timers (e.g., framework background intervals). Keep `jest.setTimeout(...)` strictly below the outer runner hard-kill ceiling so hangs report actionable stack traces instead of silent SIGKILLs.
  - In Medusa v2 test setups, isolate `XDG_CONFIG_HOME` in setup preload (blocks spawned `send.js` telemetry forks), serialize plugin build outputs with a build lock, and target PostgreSQL host `localhost` (`@medusajs/test-utils` forces SSL on non-localhost hosts).
  - **Empty-cache `--onlyFailures` trap:** `jest --onlyFailures` silently executes the full suite when the failure cache is empty or missing; delegate Stage 1 failed-first resume to `harness-gating`'s `references/adaptive-execution-and-resume.md` if installed; otherwise confirm a non-empty Jest failure cache before passing `--onlyFailures`.
- **Node native test runner (`node --test`):**
  - Valid for zero-dependency packages and CLIs. Because Node 22/24/26 native type-stripping performs **zero** static type checks, always pair `node --test` with `tsc --noEmit`.
  - Node 24 discovers `.test.mjs` alongside other standard test extensions (`*.test.{js,cjs,mjs,ts,cts,mts}`); verify the invoked path or glob actually executes the expected test count (fail closed on `0` executed tests) rather than assuming a green exit code means every file matched.
  - Because `spec` became the non-TTY default reporter in Node 23, never pipe default output into TAP `grep` patterns and never grep logs for bare `fail` substrings (`fail 0` is benign) — pass `--test-reporter=tap` (or another structured reporter) explicitly and check both process exit status and executed test counts.
- **Bun test (`bun test`):**
  - Fast local loop, but when a package ships to Node.js production runtimes, run CI verification on the target Node version as well so Node-specific module resolution, `node:*` API quirks, and V8 behavior are actually exercised.

## 2. Network Wire Stubs with MSW 3 (`v3.0.9+`)

- **Strict unhandled-frame failure (`onUnhandledFrame`):** MSW 3 (`3.0.9+`, ESM-only, `msw/http`) globally renamed `onUnhandledRequest` to **`onUnhandledFrame`** for **both** HTTP and WebSocket interception (`onUnhandledRequest` applies only to MSW v2 and was removed in v3). Configure `onUnhandledFrame: 'error'` so unexpected outbound HTTP or WebSocket traffic fails immediately.
- **Fake timers and Node cookies in MSW 3:** MSW 3 stopped patching `setTimeout` — under fake timers, advance clocks asynchronously (`await vi.advanceTimersByTimeAsync(...)`) so intercepted responses do not hang. In Node, `request.headers.get('cookie')` returns `null` under MSW 3; read cookies from the resolver's `{ cookies }` argument instead.
- **Clean per-test handler isolation:** Call `server.listen({ ... })` in `beforeAll`, `server.resetHandlers()` in `afterEach`, and `server.close()` in `afterAll` so per-test overrides never bleed into sibling specs.
- **Epistemic boundary:** MSW verifies client behavior against assumed wire shapes; it never proves backend API compatibility. Pair MSW with contract tests (OpenAPI/JSON Schema/Pact) or real boundary integration tests for server changes.

## 3. Deterministic Async Races, Timers, and Property Testing

- **Async interleaving & v4 defaults with `fast-check` (`v4.11+`):** Use `fc.scheduler()` and `fc.scheduledModelRun` to explore Promise resolution orders deterministically across concurrent caches, queues, and retry loops. Note `fast-check` v4 emits `Invalid Date` and null-prototype objects by default (pass `{ noInvalidDate: true }` only when the contract explicitly forbids invalid dates).
- **Pin counterexamples permanently:** `fast-check` `{ seed, path }` replay can drift when arbitraries evolve; promote every shrunk counterexample into an explicit deterministic unit regression test.
- **Fake timers without sleeps:** Use `vi.useFakeTimers()` with `await vi.advanceTimersByTimeAsync(ms)` (or Node's `mock.timers`) instead of wall-clock `setTimeout` sleeps. Always restore real timers in `afterEach` (`vi.useRealTimers()`).
- **Security-aware fuzzing:** For parsers, sanitizers, or untrusted-input codecs, run `@jazzer.js/core` v4 inside Vitest/Jest on scheduled/audit runs to catch prototype pollution, ReDoS, and injection sinks, then commit minimized crash inputs as permanent unit tests.

## 4. Diff-Scoped Mutation Testing with StrykerJS (`v10.1+`)

- **`--since` myth (critical gotcha):** **`StrykerJS` has NO `--since` flag** (`--since` is a Stryker.NET feature). Do not emit `--since` in JS/TS commands or CI recipes.
- **Correct PR diff scoping:** Combine `--incremental` with an explicit changed-file list passed to `--mutate`, paired with `@stryker-mutator/typescript-checker` (drops compile-invalid mutants early) and `@stryker-mutator/vitest-runner` (`vitest: { related: true }`):
  ```bash
  npx stryker run --incremental --mutate "src/billing/invoice.ts,src/auth/guard.ts"
  ```
- **Result triage:** Separate `Survived`, `NoCoverage`, `Timeout`, and `CompileError` outcomes; ignore compile-error mutants and inspect survivors against real contract invariants (load `proof-pruning`'s `references/diff-mutation-audit.md` if installed for arid-node filtering and unique-kill proof; otherwise filter compile-error/arid mutants and verify each survivor breaks an observable contract before adding assertions). Never run full-repo blocking StrykerJS on every PR.

## 5. V8 Benchmarks, Counted-Work Gates, and Profiling

- **V8 JIT warmup and CI noise trap:** V8 Ignition/Sparkplug/Maglev/TurboFan tier-ups and GC cycles invalidate single-run `console.time` checks and make shared-CI wall-clock microbenchmarks noisy. Never hard-block PRs on wall-clock JS timings on shared CI runners.
- **Rigorous local/bare-metal microbenchmarks:** Use `tinybench` (`vitest bench`) or `mitata` in sequential **fresh-process AB/BA interleaved runs** (alternating baseline A and candidate B across fresh Node processes) paired with an **A/A noise control** (baseline vs baseline) to confirm the measured delta exceeds environmental noise.
- **Deterministic CI `V0` perf gates:** Gate PR CI on **counted work** (emitted SQL queries, parsed items, allocations, serialized payload bytes) or `CodSpeed` CPU-instruction simulation rather than wall-clock milliseconds (load `harness-gating`'s `references/counted-work-and-load.md` if installed; otherwise assert fixed query/allocation counts over seeded fixtures directly).
- **JS driver instrumentation `+1` self-tests:** Never assume a driver option acts as a query-counting hook without testing it — for example, in `postgres` v4, `onread` is a boolean socket-read option defaulting to `true` (with `false` as a targeted fallback), **not** a SQL query event hook. Guard every JS driver query counter with a `+1` self-test (execute one extra real query and assert the counter increments by `+1`) so miswired instrumentation cannot silently report `0`.
- **Profiling tools (retire `Clinic.js`):** `Clinic.js` is explicitly unmaintained and unreliable on modern Node internals. Profile Node/TS workloads with built-in `node --cpu-prof` and `node --heap-prof`, `0x` (`MIT`), `samply` (`Apache-2.0 OR MIT`), or `memlab` (`MIT`) for heap-retainer diffs.

## 6. Cross-Stack Testing Handoffs

- **Browser UI, DOM geometry, and WCAG:** Never test real CSS layout, `<dialog>`/Popover top-layer, `ResizeObserver`, or DOMPurify sanitization in `happy-dom`/`jsdom`; load `stack-web-ui`'s `references/testing-and-perf.md` if installed; otherwise run interactive DOM, layout, and sanitization tests in a real browser engine.
- **PostgreSQL queries, locks, and RLS:** Never emulate Postgres with in-memory SQLite; load `stack-postgres-data`'s `references/testing-and-perf.md` and its `references/migrations-rls.md` if installed; otherwise run SQL, lock, and RLS tests against a disposable real PostgreSQL instance.
