# Python Review Footguns & Anti-FP Calibration

Use this reference inside a fresh-context review slice (`evidence-review`). Report only concrete, code-anchored defects that survive the `"Valid Patterns — Do NOT Flag"` shield below.

## 1. High-Precision Falsifiable Bug Classes

1. **Swallowed `asyncio.CancelledError` / `BaseException`:**
   - *Failure mode:* `except BaseException:` or `except asyncio.CancelledError:` returning a default, logging without re-raising, or retrying breaks structured cancellation in `asyncio.TaskGroup` / AnyIO and causes hung shutdowns.
   - *Check:* Verify every `BaseException` or cancellation handler unconditionally re-raises after bounded cleanup.
2. **Fire-and-Forget `asyncio.create_task()` Without Strong Reference:**
   - *Failure mode:* Calling `asyncio.create_task(coro())` without storing the returned `Task` lets CPython GC destroy the running task mid-execution and drops unhandled exceptions silently.
   - *Check:* Require `asyncio.TaskGroup` / AnyIO `TaskGroup`, or a live reference set with a done-callback + exception handler.
3. **Blocking Calls Inside `async def` Event Loops:**
   - *Failure mode:* Calling synchronous HTTP clients (`requests`, sync `httpx`), blocking DB drivers, `time.sleep()`, large file I/O, or CPU loops directly inside `async def` freezes all concurrent coroutines on the loop.
   - *Check:* Require async drivers or explicit offloading via `asyncio.to_thread()` / `anyio.to_thread.run_sync()`.
4. **Free-Threaded (PEP 703 `3.13t` Experimental / PEP 779 `3.14t`+ Supported) Data Races:**
   - *Failure mode:* Unsynchronized module-level mutable caches (`_CACHE[k] = ...`), lazy singleton checks (`if _client is None: _client = ...`), or shared mutable buffers that previously relied on the GIL race under free-threaded builds.
   - *Check:* When the repo targets `3.13t`/`3.14t`/`3.15t` (or advertises free-threaded support), require explicit `threading.Lock`, `contextvars.ContextVar`, or immutable state.
5. **Alembic Autogenerate Rename Destruction & Broken Offline `--sql`:**
   - *Failure mode:* In `released` repos, `alembic revision --autogenerate` emits `DROP COLUMN` + `ADD COLUMN` for column renames (silent production data loss). Importing live ORM models inside `op.execute()` fails `alembic upgrade --sql` offline export and breaks historical migrations as models evolve.
   - *Check:* Flag unreviewed `drop_column`+`add_column` renames on `released` DBs and live-model imports inside migration files.
6. **Django Rolling-Deploy Schema Breakage & `1+N` Loops:**
   - *Failure mode:* On `released` DBs, `DROP`, `RENAME`, or adding `NOT NULL` without a DB-level default crashes `N-1` pods during rolling deploys. Iterating relations in loops without `select_related`/`prefetch_related` triggers `1+N` queries.
   - *Check:* Verify backward compatibility across `N-1`/`N` deploys (unless `pre-release`) and check queryset prefetching on looped attribute access.
7. **Shared `AsyncSession` Across Tasks & Implicit Lazy Loads (`MissingGreenlet`):**
   - *Failure mode:* Passing one SQLAlchemy `AsyncSession` into `asyncio.gather` / `TaskGroup` corrupts session state; accessing an unloaded relationship in async mode raises `MissingGreenlet`.
   - *Check:* Require one session per concurrent task and explicit `selectinload`/`joinedload` (or `lazy="raise"`).
8. **Mutable Default Arguments & Late-Binding Loop Closures:**
   - *Failure mode:* `def fn(items: list[str] = [])` shares one list across invocations; `lambda: i` or nested functions inside a `for` loop capture the final loop value rather than per-iteration state.
   - *Check:* Require `None` sentinel defaults and default-arg binding (`lambda i=i: ...`) or `functools.partial`.
9. **Production `assert` Enforcing Security, Authz, or Input Bounds:**
   - *Failure mode:* Running Python with `-O` strips all `assert` statements, turning authorization or bounds checks into no-ops.
   - *Check:* Flag `assert` in production source (`src/`, app packages) guarding security, validation, or external invariants; require explicit exceptions.
10. **Unsafe Deserialization, Dynamic Execution & Shell Injection:**
    - *Failure mode:* `pickle.loads`, `yaml.load(..., Loader=yaml.Loader)` (missing `SafeLoader`), `eval`/`exec`, or `subprocess.run(..., shell=True)` with unvalidated inputs enables arbitrary code execution.
    - *Check:* Verify trusted provenance or require safe serializers (`json`, `yaml.safe_load`) and argv-list `subprocess` calls (`shell=False`).
11. **Timezone-Naive `datetime` Mixing & Binary `float` Financial Math:**
    - *Failure mode:* Mixing naive `datetime.now()` / deprecated `datetime.utcnow()` with timezone-aware timestamps raises `TypeError` or shifts billing/expiry windows on DST; binary `float` introduces rounding drift in money calculations.
    - *Check:* Require `datetime.now(UTC)` (or injected aware clocks) and `decimal.Decimal` / integer minor units for monetary amounts.
12. **Test-Diff Blind Spots (`ASGITransport`, Async Backends, Skips, and Mocking):**
    - *Failure mode:* `httpx.ASGITransport(app=app)` skips FastAPI/Starlette lifespan startup/shutdown hooks; mixing `anyio_mode="auto"` with `asyncio_mode="auto"` or referencing removed `event_loop` fixtures in `pytest-asyncio >= 1.0` breaks async loop lifecycle; runtime `pytest.skip()` calls evade decorator-only skip audits and `-p no:randomly` hides order coupling; where `unittest.mock` is explicitly banned via configured `[tool.ruff.lint.flake8-tidy-imports.banned-api]` (`TID251` — enabling Ruff's `TID` rule family alone defines zero banned APIs by default), introducing monkeypatching breaks doubles-first discipline, and where `unittest.mock` is permitted, provider-site `patch("provider.fn")` or missing `autospec=True` / `spec_set=True` lets renamed signatures pass green.
    - *Check:* Flag unwrapped `ASGITransport` when the app depends on lifespan state, conflicting async auto-modes or single-backend cancellation tests, unexplained runtime `pytest.skip()` / `-p no:randomly`, `unittest.mock` violations when `[tool.ruff.lint.flake8-tidy-imports.banned-api]` (`TID251`) is configured, and (where mocking is permitted) provider-site patches or missing `autospec=True` / `spec_set=True` on changing interfaces.

## 2. Valid Patterns — Do NOT Flag

Do **not** report these intentional, idiomatic Python patterns as defects:

1. **Explicit PEP 484 Re-Exports:** `from ._core import Client as Client` or listing symbols in `__all__` inside `__init__.py` (intentional public re-export convention; satisfies Ruff `F401`).
2. **Django Foreign-Key Raw ID Access (`obj.fk_id`):** Reading `obj.fk_id` instead of `obj.fk.id` (deliberate `1+N` avoidance when the relation does not need to be fetched; supported by `django-stubs`).
3. **`assert` Statements Inside `tests/`:** Pytest uses native `assert` with AST assertion rewriting; flag `assert` (`S101`) only in production runtime code.
4. **Returning `dict` or Pydantic Models Directly in FastAPI:** Omitting `ORJSONResponse` is not a bug or performance regression — modern FastAPI + Pydantic v2 Rust serialization handles JSON encoding natively.
5. **`time-machine` Instead of `freezegun`:** Using `time-machine` (`O(1)` CPython clock hook) in unit tests is preferred over `freezegun` for speed and reliability (noting it is CPython-only and does not intercept C extensions calling OS `clock_gettime` directly).
6. **`TYPE_CHECKING` Guarded Imports:** Imports placed inside `if TYPE_CHECKING:` (with `from __future__ import annotations` or string annotations) are intentional cycle-breakers, not dead imports.
7. **Destructive Migration Drops in `pre-release` Repos:** Dropping or renaming columns/tables in place is expected when `AGENTS.md` declares `release_status: pre-release`.

## 3. Cross-Stack Review Handoff

When a Python diff adds or modifies PostgreSQL DDL migrations, raw SQL queries, indexes, transactions, or RLS policies, check whether the `stack-postgres-data` skill is installed and load its `references/review-footguns.md` and its `references/migrations-rls.md` in a separate fresh slice; otherwise audit emitted DDL locks, non-superuser RLS policies, and query safety directly.
