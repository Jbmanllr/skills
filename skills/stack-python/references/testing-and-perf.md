# Python Testing, Concurrency, Mutation & Counted-Work Performance

Verification patterns for `spec-tdd`, `harness-gating`, and `proof-pruning` in Python 3.12-3.15 repositories.

## 1. `pytest` Exit Fidelity & Modern Primitives

- **Exit Code `5` Is a Hard Failure:** `pytest` returns exit `5` when zero tests are collected (misspelled `-k` filter, broken path, or wrong `testpaths`). Never treat exit `5` as green — require `executed_tests >= 1` (wrap with `harness-gating`'s `scripts/harness-gate.mjs` if installed, or check exit status and collected test count explicitly).
- **Strict Runner Config:** Prefer `--strict-markers --strict-config` so misspelled marks or invalid `pyproject.toml` keys fail loudly instead of passing silently.
- **Native `subtests` (`pytest >= 9.2`):** Use built-in `subtests` fixture for independent parameterized sub-assertions inside a test loop without adding legacy `pytest-subtests` plugins.

## 2. Real-Boundary ASGI & Database Testing

- **FastAPI / Starlette `httpx.ASGITransport` Lifespan Trap:**
  - `httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")` does **NOT** trigger ASGI `lifespan` startup or shutdown events (unlike synchronous `with TestClient(app):`).
  - Wrap the app in `async with asgi_lifespan.LifespanManager(app) as manager:` before constructing `ASGITransport(app=manager.app)` whenever startup pools, caches, or DI state live in lifespan.
  - Always restore `app.dependency_overrides.clear()` in fixture teardown so overrides never leak across tests.
- **SQLAlchemy 2.0 & Django DB Isolation:**
  - Never substitute in-memory SQLite when production runs PostgreSQL (check whether the `stack-postgres-data` skill is installed and load its `references/testing-and-perf.md` and its `references/migrations-rls.md` for real PG and non-superuser RLS tests).
  - **SQLAlchemy 2.0:** Open an outer transaction on a single connection and bind test sessions with `join_transaction_mode="create_savepoint"` so code calling `session.commit()` rolls back cleanly at test teardown.
  - **Django:** Use `TestCase` (savepoint-wrapped) with `captureOnCommitCallbacks(execute=True)` to verify `transaction.on_commit` hooks; escalate to `TransactionTestCase` against a real DB when testing true commit visibility, rollbacks, or `select_for_update()` row locks.

## 3. Mocking & Clock Hygiene (`unittest.mock`, `time-machine`)

- **Patch at the Lookup Site, Never the Definition Site:** When `app/service.py` executes `from app.clock import now`, patch `"app.service.now"` — patching `"app.clock.now"` leaves `service.now` bound to the unpatched original function.
- **Always Pass `autospec=True`:** Use `patch("consumer.dep", autospec=True)` (or `create_autospec`) so renamed parameters or wrong argument counts raise `TypeError` immediately. Note that `unittest.mock.Mock(unsafe=False)` (default) already blocks `assret*` typos; `autospec=True` specifically enforces the real callable signature.
- **Deterministic Clocks:** Prefer `time-machine` (`O(1)` CPython C-API clock hook) over `freezegun` in unit tests to avoid module-import patching overhead and broken C-extension timestamps.

## 4. PEP 779 Free-Threaded Concurrency Tests (`pytest-run-parallel`)

- When supporting Python `3.13t` / `3.14t` / `3.15t` (free-threaded no-GIL), run `pytest --parallel-threads=auto` with **`pytest-run-parallel`** under a free-threaded interpreter build.
- Executes each test body concurrently across OS threads to surface unsynchronized module caches, lazy singleton races, and non-thread-safe C extensions that pass under the GIL.
- Mark intentionally non-thread-safe harness tests (e.g., global env-var monkeypatching) explicitly with `@pytest.mark.thread_unsafe` rather than disabling parallel runs repo-wide.

## 5. Property-Based Testing (`Hypothesis`) & API Spec Fuzzing (`Schemathesis`)

- **`Hypothesis` `@example` Promotion Rule:**
  - `.hypothesis/` local example database blobs are **not** guaranteed portable across Hypothesis releases.
  - Promote every discovered failing counterexample to an explicit `@example(...)` decorator committed in test source while keeping the property active.
  - Avoid heavy `.filter(...)` chains that trigger `HealthCheck.filter_too_much`; construct valid inputs directly with composed strategies and `@st.composite`.
- **`Schemathesis` In-Process API Verification:**
  - Point `Schemathesis` directly at the ASGI/WSGI app object (`schemathesis.openapi.from_asgi(...)` / `from_wsgi(...)`) for zero-socket spec-vs-runtime testing (5xx crashes, undocumented status codes, response schema drift, stateful OpenAPI link sequences).
  - Pin `--hypothesis-seed` and `--max-examples` in CI, and isolate/roll back DB state between stateful scenarios so mutated rows do not create flaky runs.

## 6. Diff-Scoped Mutation Testing (`mutmut`)

- Run `mutmut` (v3 function-hashed mutant schemata + POSIX `fork()`) scoped to changed or high-risk modules when auditing oracle strength (pair with `proof-pruning`'s `references/diff-mutation-audit.md` if installed).
- **CRITICAL CONFLICT — NEVER Combine `mutmut` with `pytest-testmon`:** `pytest-testmon` corrupts `mutmut`'s mutant execution and caching state. Disable testmon explicitly (`-p no:testmon` / clean `addopts`) whenever invoking `mutmut`.
- **Platform note:** `mutmut` v3 relies on POSIX `fork()`, limiting native Windows execution; use `cosmic-ray` when Windows mutation execution is required.

## 7. Coverage (`sysmon`) & Counted-Work Performance (`pytest-memray`, SQL Counts)

- **Python 3.14+ `coverage.py` `sysmon`:**
  - Enable `core = "sysmon"` (PEP 669) in `[tool.coverage.run]` for near-zero-overhead line **and branch** coverage on **Python `3.14+`**.
  - On Python `3.12`–`3.13`, `sysmon` does **not** support branch coverage — keep `ctrace` when branch coverage is required on `< 3.14`.
- **Deterministic Heap & SQL Gates (`V0` over Wall-Clock `V1`):**
  - **Memory bounds:** Use **`pytest-memray`** with `@pytest.mark.limit_memory("<budget>")` (and `--memray`) to fail PRs deterministically on heap spikes instead of noisy CI timing thresholds.
  - **SQL `1+N` bounds:** Gate critical endpoints with `Django assertNumQueries(N)` or SQLAlchemy `before_cursor_execute` event counters seeded with `>= 3` parent records (load `harness-gating`'s `references/counted-work-and-load.md` if installed).
  - **Microbenchmarks:** Keep `pytest-benchmark` wall-clock numbers strictly advisory (`V1`) on shared CI VMs; use `pytest-codspeed` (CPU instruction simulation) when a blocking CPU-work PR gate is needed.
