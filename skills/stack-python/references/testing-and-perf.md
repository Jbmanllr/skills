# Python Testing, Concurrency, Mutation & Counted-Work Performance

Verification patterns for `spec-tdd`, `harness-gating`, and `proof-pruning` in Python 3.12-3.15 repositories.

## 1. `pytest` Exit Fidelity, Non-Skipped Proof, Startup Hygiene & Wheel Smoke

- **All-Skipped Exit `0` Trap & Exit `5` Failure:** A `pytest` run where the only collected test is **`skipped`** exits **`0`** (NOT `5`!) with zero executed test bodies! Never rely solely on exit `0` + collected count. On every required test job, verify runner exit `0` **AND at least one identified, non-skipped passing test** (`passed >= 1` covering the requested behavior), recording selection, passed, skipped, xfailed/xpassed, and exit status (wrap with `harness-gating`'s `scripts/harness-gate.mjs` if installed; otherwise inspect runner output/JUnit/JSON directly). Treat exit `5` (zero collected) and usage errors (missing path) as hard failures, and mark test gates `N/A` on static/design-only slices.
- **Strict Runner Config & Startup Hygiene:** Prefer `--strict-markers --strict-config`, `xfail_strict = true`, and `--import-mode=importlib` paired with a `src/` layout so misspelled marks, stale `xfail`s, or root-dir shadow imports fail loudly. Disable unused auto-loaded third-party plugins in `addopts` (e.g., `-p no:<plugin>`) when local startup profiling shows material overhead.
- **Native `subtests` & TOML Config (`pytest >= 9.0`):** Use the built-in `subtests` fixture and native `[tool.pytest]` TOML tables shipped in `pytest 9.0.0` without adding legacy `pytest-subtests` plugins. Note Python `3.15`'s `assertWarns` propagates unmatched warnings instead of suppressing them silently.
- **Runtime Skips, Windows Parity, Installed-Wheel Smoke, and Adapter Matrix:**
  - Decorator scans (`@pytest.mark.skip*`) miss runtime `pytest.skip()` calls inside test bodies — audit skip floors via `harness-gating`'s `scripts/floor-guard.mjs` if installed; otherwise inspect and fail CI on unexplained runtime `pytest.skip()` additions.
  - Track Windows signal parity explicitly when gating POSIX signal tests: `GenerateConsoleCtrlEvent` with `CTRL_C_EVENT` cannot target a specific process group, so use `CTRL_BREAK_EVENT` paired with `CREATE_NEW_PROCESS_GROUP` for targeted Windows subprocess-group termination.
  - **Installed-wheel smoke test (prevent accidental checkout imports!):** Never smoke-test a wheel with `PYTHONPATH` pointing at the repo checkout (a broken wheel missing the package will still pass!). Install the built wheel into a clean disposable virtual environment, invoke its interpreter from **outside the repository checkout** with `python -I` (and `PYTHONPATH` unset), assert the imported package's `__file__` and `importlib.metadata` origin resolve **inside that installed environment**, and exercise the public entrypoint.
  - Exercise every workspace member and optional-extra adapter in CI (using offline deterministic test engines/cassettes in PR CI and isolating live-credential suites).
- **Stage 1 failed-first resume:** For failed-first resume (`pytest --lf --lfnf=none -x`), load `harness-gating`'s `references/adaptive-execution-and-resume.md` in a separate slice if installed; otherwise treat exit `5` on a stale `--lf` cache as recoverable by widening to the affected test suite.

## 2. Real-Boundary Async, ASGI, and Database Testing

- **`anyio` Backend Fixture & `pytest-asyncio >= 1.0`:**
  - AnyIO `4.16.0` registers `--anyio-mode` only (no backend-list CLI flag exists, and `sync` is not an AnyIO backend). Parametrize the **`anyio_backend` fixture** (e.g., `@pytest.fixture(params=["asyncio", "trio"]) def anyio_backend(request): return request.param`, or use AnyIO's default fixture) over the async backends the project **actually supports**, pair with `@pytest.mark.anyio`, and test any synchronous API separately.
  - On `pytest-asyncio >= 1.0`, the legacy `event_loop` fixture was removed; configure explicit `loop_scope` when shared loop lifetime is required (otherwise it uses its default).
  - **Never mix `anyio_mode="auto"` with `asyncio_mode="auto"`** in the same suite — select one async auto-mode runner to avoid conflicting loop ownership and hangs.
- **FastAPI / Starlette `httpx.ASGITransport` Lifespan & Override Teardown:**
  - `httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")` does **NOT** trigger ASGI `lifespan` startup or shutdown events (unlike synchronous `with TestClient(app):`).
  - Wrap the app in `async with asgi_lifespan.LifespanManager(app) as manager:` before constructing `ASGITransport(app=manager.app)` whenever startup pools, caches, or DI state live in lifespan.
  - **Never call `app.dependency_overrides.clear()` blindly** — it wipes overrides installed by outer fixtures! Save and restore previous keys/mapping in `finally` (or use per-key reversible fixture teardown / a fresh per-test app instance).
- **SQLAlchemy 2.0 & Django DB Isolation:**
  - Never substitute in-memory SQLite when production runs PostgreSQL. When changes touch PostgreSQL testing or RLS, check whether the `stack-postgres-data` skill is installed and route each question to **one** slot in a separate slice (its `references/testing-and-perf.md` for real PG/plan tests or its `references/migrations-rls.md` for RLS auditing); otherwise run against a real disposable PostgreSQL instance and, for RLS, verify same-tenant success + cross-tenant read/write denial through the actual non-owner `NOBYPASSRLS` application role with two tenants (confirming RLS enabled and role ownership/FORCE, and marking skipped role checks `UNVERIFIED_RUNTIME`).
  - **SQLAlchemy 2.0:** Open an outer transaction on a single connection and bind test sessions with `join_transaction_mode="create_savepoint"` so code calling `session.commit()` rolls back cleanly at test teardown.
  - **Django:** Use `TestCase` (savepoint-wrapped) with `captureOnCommitCallbacks(execute=True)` to verify `transaction.on_commit` wake callbacks; escalate to `TransactionTestCase` against a real DB when testing true commit visibility, rollbacks, crash-after-commit outbox recovery, or `select_for_update()` row locks.

## 3. Test Doubles, Mocking, and Clock Hygiene (`TID251`, `unittest.mock`, `time-machine`)

- **Default to Real Boundaries and `Protocol`/DI Fakes:** Prefer real in-process boundaries and narrow `Protocol`/DI fakes over patching. Enforce repo-wide `unittest.mock` bans via configured `[tool.ruff.lint.flake8-tidy-imports.banned-api]` (`TID251`), noting `TID251` bans configured imports only and does **not** automatically ban pytest's `monkeypatch` fixture (enforce monkeypatch rules via repo policy).
- **Only Where `unittest.mock` Is Permitted:**
  - **Patch at the consumer's actual lookup expression:** When `app/service.py` executes `from app.clock import now`, patch `"app.service.now"`; conversely, when the consumer invokes `clock.now()` dynamically via the module attribute, `"app.clock.now"` *is* the lookup site.
  - **Distinguish `autospec=True` from `spec_set=True`:** `Mock(spec_set=fn)` restricts unknown attribute access/assignment but **still accepts wrong-arity calls**! Use `create_autospec(target, spec_set=True)` or `patch(..., autospec=True, spec_set=True)` when both callable signature checking and attribute restriction are needed (noting dynamic attributes still need behavioral tests). Avoid mutating or sharing stateful mock instances concurrently across threads without synchronization.
- **Deterministic Clocks:** Prefer `time-machine` (`O(1)` CPython C-API clock hook) over `freezegun` in unit tests, noting `time-machine` is **CPython-only** and does not intercept C extensions calling OS `clock_gettime` directly.

## 4. Parallel Execution (`pytest-xdist`), Randomization, and Verified No-GIL Concurrency

- **Process-level isolation (`pytest-xdist`):** Isolate per-worker databases, ports, temp directories, and spawned daemons via `worker_id`, and group shared-resource specs with `--dist=loadscope` or `--dist=loadgroup` (`pytest-xdist` runs separate OS worker processes, distinct from thread-level `pytest-run-parallel`).
- **Order randomization and hang timeouts:** Keep **`pytest-randomly`** enabled in CI (ban `-p no:randomly` workarounds that hide test-order coupling), and configure **`pytest-timeout`** strictly below the outer runner kill timeout so deadlocks emit stack traces.
- **Thread-level no-GIL concurrency (`pytest-run-parallel`) with mandatory runtime GIL check:** When supporting free-threaded Python (PEP 703 experimental `3.13t`; PEP 779 supported `3.14t`/`3.15t`), run `pytest --parallel-threads=auto` with **`pytest-run-parallel`** under a free-threaded interpreter build. **CRITICAL VERIFICATION:** Inside the actual test worker **after importing representative/extension modules**, record `sys.version_info` and `sysconfig.get_config_var("Py_GIL_DISABLED")`, and assert **`sys._is_gil_enabled() is False`**! If an unported extension silently re-enabled the GIL (or the wrong build ran), fail or mark the no-GIL run `UNVERIFIED_RUNTIME` rather than reporting a false free-threaded pass. Mark intentionally non-thread-safe harness tests (e.g., global env-var monkeypatching) explicitly with `@pytest.mark.thread_unsafe`.

## 5. Property-Based Testing (`Hypothesis`) & Fuzzing (`Schemathesis`, `Atheris`)

- **`Hypothesis` Counterexample Promotion, Stateful Models, and CI Profiles:**
  - `.hypothesis/` local example database blobs are **not** guaranteed portable across Hypothesis releases.
  - Promote every failing counterexample for ordinary value properties to an explicit `@example(...)` decorator committed in test source; for `RuleBasedStateMachine` failures (multi-step operation sequences), commit the minimized operation sequence as a deterministic regression test while keeping the stateful property active.
  - Avoid heavy `.filter(...)` chains that trigger `HealthCheck.filter_too_much`; construct valid inputs directly with composed strategies and `@st.composite`, and register named CI profiles (`settings.register_profile(...)` / `--hypothesis-profile=ci`).
- **`Schemathesis` & `Atheris`:**
  - Point `Schemathesis` v4 directly at the ASGI/WSGI app via `schemathesis.openapi.from_asgi("/openapi.json", app)` / `schemathesis.openapi.from_wsgi("/openapi.json", app)` (schema `path` first, `app` second) for zero-socket spec-vs-runtime testing. Pin `--seed` and `--max-examples` in `st run`, and isolate/roll back DB state between stateful scenarios.
  - Use **`Atheris`** for coverage-guided fuzzing across Python C-extension parsing and serialization boundaries (check wheel support for the target Python version).

## 6. Diff-Scoped Mutation Testing (`mutmut` v3)

- **Configure source paths in `[tool.mutmut]` inside `pyproject.toml`, and scope `mutmut run` by mutant-name wildcards:** In `mutmut` v3 (`3.10+`), configure source scope in **`[tool.mutmut]`** inside `pyproject.toml` (`paths_to_mutate` / `source_paths` and `only_mutate` per installed `mutmut` v3 version) and pass positional dotted mutant-name wildcards to `mutmut run 'my_module.my_function*'` alongside `--max-children` (there is no path-filter CLI flag on `mutmut run`). Verify selected, executed, and surviving mutant counts explicitly (pair with `proof-pruning`'s `references/diff-mutation-audit.md` in a separate slice if installed; otherwise filter equivalent/arid mutants and prove unique contract kills manually).
- **Disable competing test-selection plugins (`-p no:testmon`):** Disable `pytest-testmon` or incremental test selectors during mutation audits because test deselection can skip mutant-killing tests and conceal surviving mutants; isolate/clean `mutmut` caches cleanly between targeted runs.
- **Platform note:** `mutmut 3.9.0+` supports native Windows execution via `process_isolation = "spawn"` (with higher per-mutant startup overhead than POSIX `fork`/`forkserver`); fall back to `cosmic-ray` only if pinned to `mutmut < 3.9.0` or needing distributed Windows runs.

## 7. Coverage (`sysmon`) & Counted-Work Performance (`pytest-memray`, SQL Counts, CodSpeed)

- **Python `coverage.py` `sysmon` (Omit `core` in `[tool.coverage.run]`):**
  - **Omit `core` in `[tool.coverage.run]`:** `sysmon` (PEP 669) is already the default on Python `3.14+` (`coverage.py >= 7.9.1`) while `< 3.14` uses `ctrace` automatically (where `sysmon` does not support `branch = true`).
  - Hardcoding `core = "sysmon"` alongside `branch = true` on Python `3.12`/`3.13` raised `ConfigError` only in `coverage.py` `7.11.1`–`7.11.2` before reverting to a `CoverageWarning` + automatic fallback to `ctrace` in `7.11.3` (confirmed in `7.18+`).
  - Explicitly set `core = "ctrace"` only when enabling coverage plugins or dynamic contexts (such as `pytest-testmon`), which `sysmon` does not support even on Python `3.14+`.
- **Deterministic Heap, SQL, and CPU Gates (`V0` over Wall-Clock `V1`):**
  - **Memory bounds (`pytest-memray`):** Use `@pytest.mark.limit_memory("<budget>")` (`--memray`), remembering Memray measures a high-water peak affected by allocator, Python build, and overlapping multi-thread allocations — pin runtime/thread scope, calibrate budget margins with a known failing control, and record environment.
  - **SQL `1+N` bounds:** Gate critical endpoints with `Django assertNumQueries(N)` or SQLAlchemy `before_cursor_execute` event counters measured across **two distinct parent cardinalities** (e.g., `1` vs `>= 3` parents) shaped to the loading boundary plus a `+1` self-test (load `harness-gating`'s `references/counted-work-and-load.md` in a separate slice if installed; otherwise enforce fixed query-count ceilings across two cardinalities directly).
  - **Microbenchmarks & `pytest-codspeed`:** Keep `pytest-benchmark` wall-clock numbers advisory (`V1`) on shared CI VMs. When using `pytest-codspeed` as a blocking CPU-work gate, **verify and record that CPU simulation instrumentation is actually active** — without a simulation runner or explicit instrument, `pytest-codspeed` defaults to wall-clock mode!
