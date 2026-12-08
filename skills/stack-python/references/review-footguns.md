# Python Review Footguns & Anti-FP Calibration

Use this reference inside a fresh-context review slice (`evidence-review`). Report only concrete, code-anchored defects that survive the `"Valid Patterns — Do NOT Flag"` shield below.

## 1. High-Precision Falsifiable Bug Classes

1. **Swallowed `asyncio.CancelledError` / `BaseException` in Cancelled Workers:**
   - *Failure mode:* `except BaseException:` or `except asyncio.CancelledError:` inside a cancelled coroutine/worker returning a default, logging without re-raising, or retrying breaks structured cancellation in `asyncio.TaskGroup` / AnyIO and causes hung shutdowns.
   - *Check:* Verify cancelled worker handlers unconditionally re-raise after bounded cleanup (distinguish this from an owning caller legitimately handling a joined child task's cancellation).
2. **Fire-and-Forget `asyncio.create_task()` & Orphaned `wait_for(shield(...))`:**
   - *Failure mode:* Calling `asyncio.create_task(coro())` without storing a strong `Task` reference lets CPython GC destroy the running task mid-execution and drops unhandled exceptions; wrapping cleanup in `asyncio.wait_for(asyncio.shield(task), timeout)` releases the waiter on timeout while leaving the cleanup task running unowned.
   - *Check:* Require `asyncio.TaskGroup` / AnyIO `TaskGroup` (or a live reference set with done-callback + exception handling) and an explicit owner + expiry policy for shielded cleanup.
3. **Blocking Calls Inside `async def` Event Loops:**
   - *Failure mode:* Calling synchronous HTTP clients (`requests`, sync `httpx`), blocking DB drivers, `time.sleep()`, large file I/O, or CPU loops directly inside `async def` freezes all concurrent coroutines on the loop.
   - *Check:* Require async drivers or explicit offloading via `asyncio.to_thread()` / `anyio.to_thread.run_sync()`.
4. **Free-Threaded (PEP 703 `3.13t` / PEP 779 `3.14t`+) Data Races & Shallow Immutability:**
   - *Failure mode:* Unsynchronized shared mutable caches, lazy singleton checks (`if _client is None: ...`), shared mutable containers stored in copied `ContextVar` bindings, or shallow wrappers (`types.MappingProxyType` backed by a still-mutated dict; frozen dataclasses containing mutable lists/dicts) break compound invariants under free-threaded builds.
   - *Check:* Identify which concurrent mutators share the object and which compound invariant can fail (do not flag an isolated single write with no broken invariant). Require a `threading.Lock` covering the full invariant, exclusive ownership, or transitively immutable snapshots.
5. **Unvalidated Ingress Behind `TypedDict` / Dataclass Annotations:**
   - *Failure mode:* Instantiating a `TypedDict` or plain `@dataclass` from untrusted JSON/wire payloads without runtime validation lets wrong-type or missing fields pass into business logic silently because annotations are erased at runtime.
   - *Check:* Require explicit runtime validation (validation library or parser) at ingress and a negative test rejecting malformed payloads.
6. **Non-Durable Django `on_commit` Outbox Events:**
   - *Failure mode:* Creating a required outbox record only inside `transaction.on_commit(...)` leaves a crash/failure window after DB commit where the domain mutation persists with zero durable event left to relay.
   - *Check:* Require persisting the durable outbox row inside the same `transaction.atomic()` block as the business mutation; allow `on_commit` only to wake an independently recoverable relay or for explicitly best-effort notifications.
7. **Alembic Autogenerate Rename Destruction, Missing Django Migrations & Offline `--sql` Traps:**
   - *Failure mode:* In `released` repos, `alembic revision --autogenerate` emits `DROP COLUMN` + `ADD COLUMN` for column renames (silent production data loss); importing evolving live ORM models in migrations couples history to future models, while operations relying on live DB query results or unrendered bound values break offline `--sql` export. In Django, model changes missing a migration file altogether evade `lintmigrations` unless `makemigrations --check --dry-run` runs.
   - *Check:* Flag unreviewed `drop_column`+`add_column` renames on `released` DBs, check `alembic heads` against the repo's expected head set, separate historical model coupling from live-DB offline failures, and verify Django `makemigrations --check --dry-run` + `N-1`/`N` rolling safety.
8. **Shared `AsyncSession` Across Tasks & Implicit Lazy Loads (`MissingGreenlet`):**
   - *Failure mode:* Passing one SQLAlchemy `AsyncSession` into `asyncio.gather` / `TaskGroup` corrupts session state; accessing an unloaded relationship in async mode raises `MissingGreenlet`; looping Django relations without `select_related`/`prefetch_related` triggers `1+N` queries.
   - *Check:* Require one `AsyncSession` per concurrent task, explicit `selectinload`/`joinedload` (or `lazy="raise"`), and Django queryset prefetching.
9. **Mutable Default Arguments & Late-Binding Loop Closures:**
   - *Failure mode:* `def fn(items: list[str] = [])` shares one list across invocations; `lambda: i` or nested functions inside a `for` loop capture the final loop value rather than per-iteration state.
   - *Check:* Require `None` sentinel defaults and default-arg binding (`lambda i=i: ...`) or `functools.partial`.
10. **Production `assert` Enforcing Security, Authz, or Input Bounds:**
    - *Failure mode:* Running Python with `-O` strips all `assert` statements, turning authorization or bounds checks into no-ops.
    - *Check:* Flag `assert` in production source (`src/`, app packages) guarding security, validation, or external invariants; require explicit exceptions.
11. **Unsafe Deserialization, Dynamic Execution & Shell Injection:**
    - *Failure mode:* `pickle.loads`, `yaml.load(..., Loader=yaml.Loader)` (missing `SafeLoader`), `eval`/`exec`, or `subprocess.run(..., shell=True)` with unvalidated inputs enables arbitrary code execution.
    - *Check:* Verify trusted provenance or require safe serializers (`json`, `yaml.safe_load`) and argv-list `subprocess` calls (`shell=False`).
12. **Timezone-Naive `datetime` Mixing & Binary `float` Financial Math:**
    - *Failure mode:* Mixing naive `datetime.now()` / deprecated `datetime.utcnow()` with timezone-aware timestamps raises `TypeError` or shifts billing/expiry windows on DST; binary `float` introduces rounding drift in money calculations.
    - *Check:* Require `datetime.now(UTC)` (or injected aware clocks) and `decimal.Decimal` / integer minor units for monetary amounts.
13. **Test-Diff Blind Spots (`ASGITransport`, Async Backends, All-Skipped Runs, Skips, Mocking):**
    - *Failure mode:* `httpx.ASGITransport(app=app)` skips FastAPI/Starlette lifespan hooks and `app.dependency_overrides.clear()` wipes outer fixture overrides; mixing `anyio_mode="auto"` with `asyncio_mode="auto"` or referencing removed `event_loop` fixtures in `pytest-asyncio >= 1.0` breaks loop lifecycle; an all-skipped `pytest` run exits `0`, runtime `pytest.skip()` evades decorator scans, and `-p no:randomly` hides order coupling; where `[tool.ruff.lint.flake8-tidy-imports.banned-api]` (`TID251`) or repo policy bans mocking, introducing banned calls violates doubles-first discipline (note `TID251` on `unittest.mock` does not auto-ban pytest's `monkeypatch` fixture); where `unittest.mock` is permitted, patching the wrong lookup expression or using `Mock(spec_set=fn)` without `autospec=True` lets renamed or wrong-arity calls pass green.
    - *Check:* Flag unwrapped `ASGITransport` when lifespan state is used, blanket `.clear()` on shared overrides, conflicting async auto-modes, missing backends only when the project promises multi-backend support, all-skipped / unexplained `pytest.skip()` / `-p no:randomly`, policy-banned mocks, and (where mocking is permitted) wrong lookup-site patches or missing `autospec=True` + `spec_set=True`.

## 2. Valid Patterns — Do NOT Flag

Do **not** report these intentional, idiomatic Python patterns as defects:

1. **Explicit PEP 484 Re-Exports:** `from ._core import Client as Client` or listing symbols in `__all__` inside `__init__.py` (intentional public re-export convention; satisfies Ruff `F401`).
2. **Django Foreign-Key Raw ID Access (`obj.fk_id`):** Reading `obj.fk_id` instead of `obj.fk.id` (deliberate `1+N` avoidance when the relation does not need to be fetched; supported by `django-stubs`).
3. **`assert` Statements Inside `tests/`:** Pytest uses native `assert` with AST assertion rewriting; flag `assert` (`S101`) only in production runtime code.
4. **Returning `dict` or Pydantic Models Directly in FastAPI:** Omitting `ORJSONResponse` is valid by default (note plain untyped `dict` returns without a response model serialize via FastAPI's `jsonable_encoder`/`JSONResponse`, while response-model paths use Pydantic v2 serialization — file performance findings only with measured evidence on the actual path).
5. **`time-machine` Instead of `freezegun`:** Using `time-machine` (`O(1)` CPython clock hook) in unit tests is preferred over `freezegun` (noting it is CPython-only and does not intercept C extensions calling OS `clock_gettime` directly).
6. **`TYPE_CHECKING` Guarded Static-Only Imports:** Imports placed inside `if TYPE_CHECKING:` are intentional cycle-breakers **only** when nothing resolves the annotation at runtime — before exempting routes, DI signatures, or models introspected by `FastAPI`, `Pydantic`, or `typing.get_type_hints`, verify startup/schema resolution under the target interpreter!
7. **Destructive Migration Drops on Confirmed Disposable `pre-release` Data:** Dropping or renaming columns/tables in place is expected ONLY when `AGENTS.md` declares `release_status: pre-release` **and** the affected data is owner-confirmed disposable (or backed by an explicit authorized preservation/recovery path) — NEVER waive irreversible loss of retained pilot/staging data or broken promised contracts solely on the `pre-release` label!

## 3. Cross-Stack Review Handoff (One Slot per Slice)

When a Python diff adds or modifies PostgreSQL DDL migrations, raw SQL queries, indexes, transactions, or RLS policies, check whether the `stack-postgres-data` skill is installed and route each database question to **one** slot in a separate fresh slice (its `references/review-footguns.md` for ordinary SQL diff review or its `references/migrations-rls.md` for DDL lock/RLS auditing), returning the receipt to the coordinator; otherwise audit emitted DDL locks and end-to-end positive/negative RLS under the actual non-owner `NOBYPASSRLS` serving role directly (marking runtime isolation `UNVERIFIED_RUNTIME` when only SQL can be read).
