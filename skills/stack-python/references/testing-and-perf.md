# Python Testing, Concurrency, Mutation & Counted-Work Performance

Verification patterns for `spec-tdd`, `harness-gating`, and `proof-pruning` in Python 3.12-3.15 repositories (separating deterministic `V0` checks from environment-/runtime-sensitive `V1` measurements). **Untrusted-PR precondition:** before executing `pytest`, `mutmut`, fuzzing, or wheel-smoke commands, confirm a trusted checkout or use an isolated no-secret sandbox / CI receipt (otherwise report static evidence only and tag unexecuted runtime gates `UNVERIFIED_RUNTIME`).

## 1. `pytest` Exit Fidelity, Non-Skipped Proof, Startup Hygiene & Wheel Smoke

- **All-Skipped Exit `0` Trap & Exit `5` Failure:** A `pytest` run where every collected test is **`skipped`** exits **`0`** (NOT `5`!) with zero executed test bodies! On every required test job, verify runner exit `0` **AND at least one identified, non-skipped passing target test** (`passed >= 1` covering the requested behavior), recording selection, passed, skipped, xfailed/xpassed, and exit status (wrap with `harness-gating`'s `scripts/harness-gate.mjs` if installed; otherwise inspect runner output/JUnit/JSON directly). Treat exit `5` (zero collected) and usage errors as hard failures; mark test gates `N/A` on static/design-only slices.
- **Strict Runner Config & Native `pytest >= 9.0` Features:** Prefer `--strict-markers --strict-config`, `xfail_strict = true`, and `--import-mode=importlib` with a `src/` layout. Disable unused auto-loaded plugins (`-p no:<plugin>`) when startup profiling shows material overhead. Use built-in `subtests` and native `[tool.pytest]` TOML (`pytest 9.0.0+`) without adding legacy `pytest-subtests`.
- **Runtime Skips, Windows Parity, Installed-Wheel Smoke, and Adapter Matrix:**
  - Decorator scans (`@pytest.mark.skip*`) miss runtime `pytest.skip()` calls — audit skip floors via `harness-gating`'s `scripts/floor-guard.mjs` if installed; otherwise fail CI on unexplained runtime `pytest.skip()` additions.
  - Track Windows signal parity explicitly: `GenerateConsoleCtrlEvent` with `CTRL_C_EVENT` cannot target a specific process group — use `CTRL_BREAK_EVENT` paired with `CREATE_NEW_PROCESS_GROUP`.
  - **Installed-wheel smoke test (including PEP 420 namespace packages!):** Never smoke-test a wheel with `PYTHONPATH` pointing at the repo checkout! Install the built wheel into a clean disposable venv, invoke its interpreter from **outside the repository checkout** with `python -I` (`PYTHONPATH` unset), verify a **concrete contributed module** (or public entrypoint) resolves inside that installed environment against `importlib.metadata.files(dist)`, and exercise the entrypoint. **PEP 420 namespace trap:** A native namespace package root has **no `__file__`** — inspect its `__path__` search locations and verify a concrete contributed submodule/distribution file record rather than asserting `root.__file__`!
  - Exercise every workspace member and optional-extra adapter in CI (offline deterministic fixtures/cassettes in PR CI; isolate live-credential suites).
- **Stage 1 failed-first resume:** For failed-first resume (`pytest --lf --lfnf=none -x`), open a separate fresh slice for `harness-gating`'s `references/adaptive-execution-and-resume.md` if installed, returning a concise receipt to the coordinator; otherwise treat exit `5` on a stale `--lf` cache as recoverable by widening to the affected test suite.

## 2. Real-Boundary Async, ASGI, and Database Testing

- **`anyio` Backend Fixture & `pytest-asyncio >= 1.0`:**
  - AnyIO `4.16.0` registers `--anyio-mode` only (`sync` is not an AnyIO backend). Parametrize `anyio_backend` over the async backends the project **actually supports**, pair with `@pytest.mark.anyio`, and test synchronous APIs separately.
  - On `pytest-asyncio >= 1.0`, the legacy `event_loop` fixture was removed; configure explicit `loop_scope` when shared loop lifetime is required.
  - **Never mix `anyio_mode="auto"` with `asyncio_mode="auto"`** in the same suite.
- **FastAPI / Starlette `httpx.ASGITransport` Lifespan & Override Teardown:**
  - `httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")` does **NOT** trigger ASGI `lifespan` events! Wrap in `async with asgi_lifespan.LifespanManager(app) as manager:` before `ASGITransport(app=manager.app)` whenever lifespan owns pools/caches/DI state.
  - **Never call `app.dependency_overrides.clear()` blindly** — save/restore previous keys in `finally` or use a fresh per-test app instance.
- **SQLAlchemy 2.0 & Django DB Isolation (Anti-Bounce PostgreSQL Handoff):**
  - Never substitute SQLite for PostgreSQL. When changes touch PostgreSQL testing, plans, or RLS, open a separate fresh slice for **one** `stack-postgres-data` slot (its `references/testing-and-perf.md` or its `references/migrations-rls.md`) and return a concise receipt to the coordinator (never bounce between sibling packs in one worker); standalone fallback: run on a real disposable Postgres instance, activating RLS checks (`NOSUPERUSER NOBYPASSRLS` role, `row_security_active(tbl)`, unfiltered two-tenant CRUD) **only when a multi-tenant/RLS boundary is touched or claimed** (marking unexecuted role checks `UNVERIFIED_RUNTIME`).
  - **SQLAlchemy 2.0:** Open an outer transaction on one connection and bind test sessions with `join_transaction_mode="create_savepoint"` so `session.commit()` rolls back cleanly.
  - **Django:** Use `TestCase` with `captureOnCommitCallbacks(execute=True)` for `on_commit` wake checks; escalate to `TransactionTestCase` against a real DB (with configured multi-DB routers!) for true commit visibility, rollbacks, crash-before-dispatch and publish-before-mark Outbox replay, and `select_for_update()` row locks.

## 3. Test Doubles, Mocking, and Clock Hygiene (`TID251`, `unittest.mock`, `time-machine`)

- **Default to Real Boundaries and `Protocol`/DI Fakes:** Enforce repo-wide `unittest.mock` bans via configured `[tool.ruff.lint.flake8-tidy-imports.banned-api]` (`TID251`), noting `TID251` does not auto-ban pytest's `monkeypatch` fixture.
- **Only Where `unittest.mock` Is Permitted:**
  - **Patch at the consumer's actual lookup expression** (`"app.service.now"` for `from app.clock import now`; `"app.clock.now"` when accessed via `clock.now()`).
  - **Distinguish `autospec=True` from `spec_set=True` by target kind:** `Mock(spec_set=fn)` blocks unknown attributes yet **accepts wrong-arity calls**. Use `create_autospec(target, spec_set=True)` or `patch(..., autospec=True, spec_set=True)` for signature + attribute checks — noting `spec_set=True` blocks unknown attribute **writes** on **class/instance** autospecs, whereas bare **function** autospecs return a function wrapper that checks call arity and unknown attribute reads while still permitting attribute assignment! Accept signature-only doubles when that matches the test contract, and do not share mutable mocks across threads unsynchronized.
- **Deterministic Clocks:** Prefer `time-machine` (`O(1)`-setup CPython C-API clock hook; CPython-only and does not intercept C extensions calling OS `clock_gettime`).

## 4. Parallel Execution (`pytest-xdist`), Randomization, and Verified No-GIL Concurrency

- **Process-level isolation (`pytest-xdist`):** Isolate per-worker DBs, ports, temp dirs, and daemons via `worker_id`; group shared-resource specs with `--dist=loadscope`/`loadgroup`.
- **Order randomization & hang timeouts:** Keep **`pytest-randomly`** enabled in discovery CI (allow `-p no:randomly` only for documented deterministic regression replay), and configure **`pytest-timeout`** strictly below the outer runner kill timeout.
- **Thread-level no-GIL concurrency (`pytest-run-parallel`) — PROVE OVERLAPPING CONCURRENT THREADS!**
  - Run `pytest --parallel-threads=auto` under a free-threaded build (`3.13t` experimental; `3.14t`/`3.15t` supported).
  - **TWO-PART CRITICAL VERIFICATION (neither check alone is sufficient!):**
    1. **Runtime GIL state (defeating PEP 810 `lazy import` & forced GIL flags):** After **eagerly touching/exercising representative C-extension symbols** inside the worker, record `sys.version_info`, `sysconfig.get_config_var("Py_GIL_DISABLED") == 1`, any forced `-X gil=0`/`PYTHON_GIL=0` options (track unforced extension compatibility separately!), and assert **`sys._is_gil_enabled() is False`**.
    2. **Proof of overlapping concurrent execution (`effective threads > 1`):** Merely checking `sys._is_gil_enabled() is False` in a single-threaded run does **NOT** prove thread safety — `pytest-run-parallel` automatically serializes certain fixtures/functions and `@pytest.mark.thread_unsafe` tests! For any job claiming a concurrent invariant, verify the target test executed in **parallel mode with `effective threads > 1` sharing the state under test** (verified via verbose runner parallel status and/or barrier/synchronization witness). Record a serial-only no-GIL pass as runtime compatibility evidence only and mark the concurrent invariant **`UNVERIFIED_RUNTIME`**!

## 5. Property-Based Testing (`Hypothesis`) & Fuzzing (`Schemathesis`, `Atheris`)

- **`Hypothesis` Counterexamples & Profiles:** `.hypothesis/` DB blobs are not guaranteed portable across releases. Promote ordinary value failures to committed `@example(...)` decorators; for `RuleBasedStateMachine` failures, commit the minimized operation sequence as a deterministic regression test. Avoid heavy `.filter(...)` chains (`HealthCheck.filter_too_much`); use `@st.composite` and named CI profiles (`--hypothesis-profile=ci`).
- **`Schemathesis` & `Atheris`:** Point `Schemathesis` v4 at ASGI/WSGI via `schemathesis.openapi.from_asgi("/openapi.json", app)` / `from_wsgi(...)` (schema `path` first, `app` second), pinning `--seed` and `--max-examples` in `st run` and isolating DB state between scenarios. Use **`Atheris`** for coverage-guided fuzzing across C-extension parsing boundaries (verify wheel support for the target Python version).

## 6. Diff-Scoped Mutation Testing (`mutmut` v3)

- **CRITICAL EXIT-`0` SURVIVOR TRAP (`mutmut#442`) & Key-Format Trap (`mutmut 3.10+`):**
  - **`mutmut run` exits `0` even when 100% of mutants survive!** Never trust `mutmut run`'s exit code alone — **ALWAYS inspect and explicitly gate on `mutmut results`** (failing CI on unwaived surviving mutants!).
  - Configure source scope in **`[tool.mutmut]`** inside `pyproject.toml`: use **`source_paths`** + `only_mutate` (`mutmut >= 3.6`; legacy `paths_to_mutate` only on `< 3.6`).
  - **Selector key-format trap:** In `mutmut 3.10.0`, positional patterns match generated internal keys (e.g., `'my_module.x_my_function__mutmut_*'`, NOT `'my_module.my_function*'` which matches zero keys!). Derive the selector from the installed tool's reported mutant IDs, **verify exercised mutant count > 0 on genuinely generated keys**, and pair with `proof-pruning`'s `references/diff-mutation-audit.md` in a separate fresh slice if installed (returning a concise receipt to the coordinator); else classify equivalent/out-of-contract vs distinguishable survivors manually.
- **Disable incremental test selectors (`-p no:testmon -p no:tach`):** Disable both `pytest-testmon` and `--tach` (`-p no:tach`) during mutation audits so test deselection cannot skip mutant-killing tests; clean `mutmut` caches between targeted runs.
- **Process isolation & platform note:** Use **`process_isolation = "forkserver"`** on POSIX for fork-unsafe suites (`gevent`/`grpc`/`torch`/open event loops) where default `fork` hangs or segfaults; `mutmut 3.9.0+` supports native Windows via `process_isolation = "spawn"` (fall back to `cosmic-ray` only if pinned `< 3.9.0` or needing distributed Windows runs).

## 7. Coverage (`sysmon`) & Counted-Work Performance (`pytest-memray`, SQL Counts, CodSpeed)

- **Python `coverage.py` `sysmon`:** Omit `core` in `[tool.coverage.run]` (`sysmon` PEP 669 is default on Python `3.14+` and `< 3.14` uses `ctrace` automatically, where `sysmon` lacks `branch = true`). Explicitly set `core = "ctrace"` only when using coverage plugins or dynamic contexts (`pytest-testmon`), which `sysmon` does not support even on `3.14+`.
- **Counted-Work & `V1` Performance Gates:**
  - **Memory bounds (`pytest-memray`, Linux/macOS ONLY — gate `--memray` off Windows CI jobs!):** Use `@pytest.mark.limit_memory("<budget>")` (`--memray`), remembering Memray measures a high-water peak sensitive to allocator, Python build, and multi-thread overlap — calibrate margins with a known failing control and record environment (`V1`).
  - **SQL `1+N` bounds:** Gate critical endpoints with Django `assertNumQueries(N)` or SQLAlchemy `before_cursor_execute` across **two distinct parent cardinalities** (e.g., `1` vs `>= 3` parents, spanning any batch threshold) plus a `+1` self-test — report as a bounded fixture check and inspect the execution path before claiming asymptotic scaling (open a separate fresh slice for `harness-gating`'s `references/counted-work-and-load.md` if installed, returning a concise receipt to the coordinator; else enforce ceilings directly).
  - **Microbenchmarks & `pytest-codspeed`:** Keep `pytest-benchmark` wall-clock numbers advisory (`V1`) on shared CI VMs. When gating with `pytest-codspeed`, **verify CPU simulation instrumentation is actually active** — otherwise it defaults to environment-sensitive `V1` wall-clock mode!
