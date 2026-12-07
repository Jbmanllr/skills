# Python Testing, Concurrency, Mutation & Counted-Work Performance

Verification patterns for `spec-tdd`, `harness-gating`, and `proof-pruning` in Python 3.12-3.15 repositories.

## 1. `pytest` Exit Fidelity, Startup Hygiene, and Modern Primitives

- **Exit Code `5` Is a Hard Failure:** `pytest` returns exit `5` when zero tests are collected (misspelled `-k` filter, broken path, or wrong `testpaths`). Never treat exit `5` as green — require `executed_tests >= 1` (wrap with `harness-gating`'s `scripts/harness-gate.mjs` if installed; otherwise check exit status and collected test count explicitly).
- **Strict Runner Config & Fast Startup:** Prefer `--strict-markers --strict-config`, `xfail_strict = true`, and `--import-mode=importlib` paired with a `src/` layout so misspelled marks, stale `xfail`s, or root-dir shadow imports fail loudly. Disable heavy auto-loaded third-party plugins in `addopts` (for example `-p no:langsmith_plugin` saves `~0.7 s` per process).
- **Native `subtests` & TOML Config (`pytest >= 9.0`):** Use the built-in `subtests` fixture and native `[tool.pytest]` TOML tables shipped in `pytest 9.0.0` without adding legacy `pytest-subtests` plugins. Note Python `3.15`'s `assertWarns` propagates unmatched warnings instead of suppressing them silently.
- **Runtime Skips, Windows Parity, Wheel Smoke, and Adapter Matrix:**
  - Decorator scans (`@pytest.mark.skip*`) miss runtime `pytest.skip()` calls inside test bodies — audit skip floors via `harness-gating`'s `scripts/floor-guard.mjs` if installed; otherwise inspect and fail CI on unexplained runtime `pytest.skip()` additions.
  - Track Windows signal parity explicitly when gating POSIX signal tests: `GenerateConsoleCtrlEvent` with `CTRL_C_EVENT` cannot target a specific process group, so use `CTRL_BREAK_EVENT` paired with `CREATE_NEW_PROCESS_GROUP` for targeted Windows subprocess-group termination. Smoke-test built wheels in an isolated `sys.executable` subprocess with explicit `PYTHONPATH`.
  - Exercise every workspace member and optional-extra AI/framework adapter in CI (using offline deterministic test engines/cassettes in PR CI and isolating live-credential suites).
- **Stage 1 failed-first resume:** For failed-first resume (`pytest --lf --lfnf=none -x`) and adaptive execution, load `harness-gating`'s `references/adaptive-execution-and-resume.md` if installed; otherwise confirm a non-empty failure cache before running failed-first reruns.

## 2. Real-Boundary Async, ASGI, and Database Testing

- **`anyio` Multi-Backend & `pytest-asyncio >= 1.0`:**
  - Parametrize async lifecycle, closing, and cancellation specs across `sync` + `asyncio` + `trio` (`--anyio-backends=asyncio,trio`) so backend-specific cancellation bugs surface early.
  - On `pytest-asyncio >= 1.0`, configure explicit `loop_scope` (the legacy `event_loop` fixture was removed).
  - **Never mix `anyio_mode="auto"` with `asyncio_mode="auto"`** in the same suite — select one async auto-mode runner to avoid conflicting loop ownership and hangs.
- **FastAPI / Starlette `httpx.ASGITransport` Lifespan Trap:**
  - `httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")` does **NOT** trigger ASGI `lifespan` startup or shutdown events (unlike synchronous `with TestClient(app):`).
  - Wrap the app in `async with asgi_lifespan.LifespanManager(app) as manager:` before constructing `ASGITransport(app=manager.app)` whenever startup pools, caches, or DI state live in lifespan.
  - Always restore `app.dependency_overrides.clear()` in fixture teardown so overrides never leak across tests.
- **SQLAlchemy 2.0 & Django DB Isolation:**
  - Never substitute in-memory SQLite when production runs PostgreSQL (check whether the `stack-postgres-data` skill is installed and load its `references/testing-and-perf.md` and its `references/migrations-rls.md` for real PG and non-superuser RLS tests; otherwise run against a real disposable PostgreSQL instance under a non-superuser role).
  - **SQLAlchemy 2.0:** Open an outer transaction on a single connection and bind test sessions with `join_transaction_mode="create_savepoint"` so code calling `session.commit()` rolls back cleanly at test teardown.
  - **Django:** Use `TestCase` (savepoint-wrapped) with `captureOnCommitCallbacks(execute=True)` to verify `transaction.on_commit` hooks; escalate to `TransactionTestCase` against a real DB when testing true commit visibility, rollbacks, or `select_for_update()` row locks.

## 3. Test Doubles, Mocking, and Clock Hygiene (`TID251`, `unittest.mock`, `time-machine`)

- **Default to Real Boundaries and `Protocol`/DI Fakes:** Prefer real in-process boundaries and narrow `Protocol`/DI fakes over patching; enforce repo-wide bans on `unittest.mock` and monkeypatching via Ruff `TID251` only when `[tool.ruff.lint.flake8-tidy-imports.banned-api]` is explicitly configured (enabling Ruff's `TID` rule family alone defines zero banned APIs by default; apply `autospec=True` / `spec_set=True` below wherever mocking is permitted).
- **Only Where `unittest.mock` Is Permitted:**
  - **Patch at the lookup site, never the definition site:** When `app/service.py` executes `from app.clock import now`, patch `"app.service.now"` — patching `"app.clock.now"` leaves `service.now` bound to the original function.
  - **Require `autospec=True` / `spec_set=True`:** Use `patch("consumer.dep", autospec=True)` or `create_autospec(..., spec_set=True)`. Note that `Mock(unsafe=False)` (default) blocks **only** `assert*`/`assret*`/`asert*`/`aseert*`/`assrt*` prefix typos, whereas `autospec=True`/`spec_set=True` catches **all other attribute typos and callable signature drift**. On free-threaded Python `3.14t` (no-GIL), avoid sharing or creating `autospec` mocks concurrently across threads (known race hazard).
- **Deterministic Clocks:** Prefer `time-machine` (`O(1)` CPython C-API clock hook) over `freezegun` in unit tests, noting `time-machine` is **CPython-only** and does not intercept C extensions calling OS `clock_gettime` directly.

## 4. Parallel Execution (`pytest-xdist`), Randomization, and Free-Threaded Concurrency

- **Process-level isolation (`pytest-xdist`):** Isolate per-worker databases, ports, temp directories, and spawned daemons via `worker_id`, and group shared-resource specs with `--dist=loadscope` or `--dist=loadgroup` (`pytest-xdist` runs separate OS worker processes, distinct from thread-level `pytest-run-parallel`).
- **Order randomization and hang timeouts:** Keep **`pytest-randomly`** enabled in CI (ban `-p no:randomly` workarounds that hide test-order coupling), and configure **`pytest-timeout`** strictly below the outer runner kill timeout so deadlocks emit stack traces.
- **Thread-level no-GIL concurrency (`pytest-run-parallel`):** When supporting free-threaded Python (PEP 703 experimental `3.13t`; PEP 779 supported `3.14t` / `3.15t`), run `pytest --parallel-threads=auto` with **`pytest-run-parallel`** under a free-threaded interpreter build to surface unsynchronized module caches, lazy singleton races, and non-thread-safe C extensions. Mark intentionally non-thread-safe harness tests (e.g., global env-var monkeypatching) explicitly with `@pytest.mark.thread_unsafe` rather than disabling parallel runs repo-wide.

## 5. Property-Based Testing (`Hypothesis`) & Fuzzing (`Schemathesis`, `Atheris`)

- **`Hypothesis` `@example` Promotion, Stateful Models, and CI Profiles:**
  - `.hypothesis/` local example database blobs are **not** guaranteed portable across Hypothesis releases.
  - Promote every discovered failing counterexample to an explicit `@example(...)` decorator committed in test source while keeping the property active.
  - Avoid heavy `.filter(...)` chains that trigger `HealthCheck.filter_too_much`; construct valid inputs directly with composed strategies and `@st.composite`. Use `RuleBasedStateMachine` for stateful protocol invariants and register named CI profiles (`settings.register_profile(...)` / `--hypothesis-profile=ci`).
- **`Schemathesis` & `Atheris`:**
  - Point `Schemathesis` v4 directly at the ASGI/WSGI app via `schemathesis.openapi.from_asgi("/openapi.json", app)` / `schemathesis.openapi.from_wsgi("/openapi.json", app)` (schema `path` first, `app` second) for zero-socket spec-vs-runtime testing (5xx crashes, undocumented status codes, response schema drift, stateful OpenAPI link sequences). Pin `--seed` and `--max-examples` in the Schemathesis v4 CLI (`st run`), and isolate/roll back DB state between stateful scenarios.
  - Use **`Atheris`** for coverage-guided fuzzing across Python C-extension parsing and serialization boundaries.

## 6. Diff-Scoped Mutation Testing (`mutmut`)

- Run `mutmut` (v3 function-hashed mutant schemata; POSIX `fork`/`forkserver` or `spawn`) scoped via `--paths-to-mutate=` to changed or high-risk modules when auditing oracle strength (pair with `proof-pruning`'s `references/diff-mutation-audit.md` if installed; otherwise filter equivalent/arid mutants and prove unique contract kills manually). Isolate/clean `mutmut` caches and quarantine child processes so partial `--paths-to-mutate=` runs never corrupt mutant state.
- **CRITICAL CONFLICT — NEVER Combine `mutmut` with `pytest-testmon`:** `pytest-testmon` corrupts `mutmut`'s mutant execution and caching state. Disable testmon explicitly (`-p no:testmon` / clean `addopts`) whenever invoking `mutmut`.
- **Platform note:** `mutmut 3.9.0+` supports native Windows execution via `process_isolation = "spawn"` (selected automatically on Windows, with higher per-mutant startup overhead than POSIX `fork`/`forkserver`); fall back to `cosmic-ray` only if pinned to `mutmut < 3.9.0` or needing distributed Windows runs.

## 7. Coverage (`sysmon`) & Counted-Work Performance (`pytest-memray`, SQL Counts)

- **Python `coverage.py` `sysmon` (Omit `core` in `[tool.coverage.run]`):**
  - **Omit `core` in `[tool.coverage.run]`:** `sysmon` (PEP 669) is already the default on Python `3.14+` (`coverage.py >= 7.9.1`) while `< 3.14` uses `ctrace` automatically (where `sysmon` does not support `branch = true`).
  - Hardcoding `core = "sysmon"` alongside `branch = true` on Python `3.12`/`3.13` raised `ConfigError` only in `coverage.py` `7.11.1`–`7.11.2` before reverting to a `CoverageWarning` + automatic fallback to `ctrace` in `7.11.3` (confirmed in `7.18+`).
  - Explicitly set `core = "ctrace"` only when enabling coverage plugins or dynamic contexts (such as `pytest-testmon`), which `sysmon` does not support even on Python `3.14+`.
- **Deterministic Heap & SQL Gates (`V0` over Wall-Clock `V1`):**
  - **Memory bounds:** Use **`pytest-memray`** with `@pytest.mark.limit_memory("<budget>")` (and `--memray`) to fail PRs deterministically on heap spikes instead of noisy CI timing thresholds.
  - **SQL `1+N` bounds:** Gate critical endpoints with `Django assertNumQueries(N)` or SQLAlchemy `before_cursor_execute` event counters seeded with `>= 3` parent records (load `harness-gating`'s `references/counted-work-and-load.md` if installed; otherwise assert fixed query-count ceilings with a seeded `+1` counter self-test directly).
  - **Microbenchmarks:** Keep `pytest-benchmark` wall-clock numbers strictly advisory (`V1`) on shared CI VMs; use `pytest-codspeed` (CPU instruction simulation) when a blocking CPU-work PR gate is needed.
