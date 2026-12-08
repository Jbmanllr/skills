# Python Review Footguns & Anti-FP Calibration

Use this reference inside a fresh-context review slice (`evidence-review`). Report only concrete, code-anchored defects that survive the `"Valid Patterns — Do NOT Flag"` shield below.

## 1. High-Precision Falsifiable Bug Classes

1. **Swallowed `CancelledError`/`BaseException`, Missing `except*`, Missing `Task.uncancel()`, & AnyIO Cancel-Scope Corruption:**
   - *Failure mode:* Swallowing `BaseException`/`CancelledError` in a cancelled worker hangs shutdown; catching `except SpecificError:` around a `TaskGroup` silently misses `ExceptionGroup[SpecificError]` (needs `except*`); suppressing cancellation at an owning boundary without `current_task().uncancel()` corrupts outer `TaskGroup`/`asyncio.timeout()`; nesting `CancelScope(shield=True)` **inside** `anyio.move_on_after(t)` disables the timeout and hangs forever; yielding from an async generator inside an AnyIO cancel scope corrupts the cancel-scope stack (`RuntimeError`).
   - *Check:* Require unconditional re-raise in cancelled workers, `except*` for `TaskGroup` errors, `uncancel()` on deliberate owning-boundary suppression, single-scope `with anyio.move_on_after(t, shield=True):`, and zero `yield` across AnyIO cancel scopes.
2. **Fire-and-Forget `asyncio.create_task()` & Orphaned `wait_for(shield(...))`:**
   - *Failure mode:* Bare `asyncio.create_task(coro())` without a strong `Task` reference lets GC destroy running tasks and drops exceptions; `asyncio.wait_for(asyncio.shield(task), timeout)` unblocks the waiter while leaving `task` running orphaned.
   - *Check:* Require `TaskGroup` (or live reference set + done-callback + exception handling) and an explicit owner + expiry policy for shielded cleanup.
3. **Blocking Calls in `async def`, Unbounded Offload/Threadpool Saturation, & Django Async ORM Traps:**
   - *Failure mode:* Sync HTTP/DB/file/CPU calls inside `async def` freeze the event loop; slow blocking FastAPI `def` routes without downstream timeouts can exhaust AnyIO's 40-token threadpool, and cancelling a waiter on `to_thread` does NOT stop the running worker thread; calling sync Django ORM in `async def` views raises `SynchronousOnlyOperation`, and `sync_to_async(thread_sensitive=False)` leaks DB connections without cleanup.
   - *Check:* Require async drivers or bounded offloading with downstream timeouts/cooperative stop (and Django `a*` methods or cleaned-up `sync_to_async`).
4. **Free-Threaded (`3.13t`/`3.14t`+) Data Races & Shallow Immutability:**
   - *Failure mode:* Unsynchronized shared caches, lazy singletons, shared mutable containers in `ContextVar`, or shallow wrappers (`MappingProxyType` over a mutated dict; frozen dataclasses holding mutable fields) break compound invariants without the GIL.
   - *Check:* Identify concurrent mutators and broken compound invariants; require `threading.Lock`, exclusive ownership, or transitively immutable snapshots (`tuple`/`frozenset`/`3.15+` `frozendict`).
5. **Unvalidated Ingress Behind `TypedDict` / Dataclass Annotations & Unsound `TypeIs`:**
   - *Failure mode:* Ordinary annotations perform zero runtime value-type checks (`TypedDict` accepts missing keys AND wrong types; `@dataclass` checks missing required args with `TypeError` but accepts wrong value types); annotating a value-subset predicate (e.g., `x > 0`) as `TypeIs[int]` misnarrows negative `int` in the `else` branch.
   - *Check:* Require explicit runtime validation + malformed-payload test at ingress, and reject subset predicates annotated `TypeIs` (require `TypeGuard`).
6. **Non-Durable Django `on_commit` Outbox & Multi-DB `atomic()` Alias Mismatch:**
   - *Failure mode:* Creating an outbox row inside `transaction.on_commit(...)` leaves a crash window after commit; on multi-DB routed projects, bare `transaction.atomic()` without `using=<alias>` can let business and outbox writes commit on different aliases; a relay crashing between publish and mark-dispatched can duplicate downstream effects without a stable `event_id` + idempotent consumer receipt.
   - *Check:* Require business write, outbox write, and `on_commit(..., using=alias)` on the **same** `transaction.atomic(using=alias)` connection/alias, plus publish-before-mark replay safety.
7. **Alembic Autogenerate Rename Destruction, Missing Django Migrations & Offline `--sql` Traps:**
   - *Failure mode:* On `released` DBs, `alembic revision --autogenerate` emits `DROP`+`ADD` for renames; importing evolving live ORM models couples history; operations reading live DB rows break offline `--sql`; missing Django migration files evade `lintmigrations` unless `makemigrations --check --dry-run` runs.
   - *Check:* Flag unreviewed `drop_column`+`add_column` renames on `released` DBs, verify expected `alembic heads`, and require Django `makemigrations --check --dry-run` + `N-1`/`N` rolling safety.
8. **Broken DB-Client Pool/PgBouncer/TLS/Timeout Contract, Shared `AsyncSession` & Unintended Implicit I/O:**
   - *Failure mode:* Unbounded SQLAlchemy/Django pools (`workers * (pool_size + max_overflow)` exceeding DB/pooler capacity), missing `statement_cache_size=0` (`asyncpg`) / `prepare_threshold=None` (`psycopg`) behind PgBouncer transaction pooling, `sslmode=require` or HTTP `verify=False`, missing pool/connect/statement/HTTP timeouts (`requests` default `timeout=None`), per-request `httpx.AsyncClient()` socket leaks, sharing one `AsyncSession` across concurrent tasks, or implicit lazy loads (`MissingGreenlet` / unmeasured `1+N`).
   - *Check:* Verify every delegated `stack-postgres-data` client-contract field bound to the same deployment, enforce one `AsyncSession` per concurrent task, and gate ORM loading findings on actual implicit sync I/O or measured multi-cardinality query growth (accepting explicit awaited loads).
9. **Mutable Default Arguments & Late-Binding Loop Closures:**
   - *Failure mode:* `def fn(items: list[str] = [])` shares one list across calls; loop closures capture the final loop variable.
   - *Check:* Require `None` sentinel defaults and default-arg binding (`lambda i=i: ...`) or `functools.partial`.
10. **Production `assert` Enforcing Security, Authz, or Input Bounds:**
    - *Failure mode:* `python -O` strips all `assert` statements completely.
    - *Check:* Flag `assert` in production source guarding security, validation, or external invariants; require explicit exceptions.
11. **Unsafe Deserialization, Tar Extraction, SQL Interpolation, JSON Ambiguity & SSRF:**
    - *Failure mode:* `pickle.loads`, pickle-wrapping loaders (`torch.load(..., weights_only=False)`, `joblib.load`, `shelve`, `dill`, `marshal`), `yaml.load(..., Loader=yaml.Loader/UnsafeLoader/FullLoader)`, `tarfile.extractall()` without `filter="data"` (unsafe `'fully_trusted'` default on Python `3.12`/`3.13`!), SQL string interpolation (`text(f"...")`, Django `.raw(f"...")`/`.extra()`), `eval`/`exec`, `subprocess(..., shell=True)`, `json.loads()` silent duplicate-key last-value-wins on security-sensitive inputs, or unguarded outbound redirects/DNS-rebinding SSRF in `requests`/`httpx`.
    - *Check:* Require safe serializers (`yaml.safe_load`, `weights_only=True`), `tarfile.extractall(..., filter="data")`, bound SQL parameters, argv-list `subprocess`, `object_pairs_hook` duplicate-key rejection on security-sensitive JSON, and SSRF redirect/IP pinning.
12. **Timezone-Naive `datetime` Mixing & Binary `float` Financial Math:**
    - *Failure mode:* Mixing naive `datetime.now()`/`utcnow()` with aware timestamps raises `TypeError` or shifts DST windows; binary `float` drifts on money.
    - *Check:* Require `datetime.now(UTC)` (or injected aware clocks) and `decimal.Decimal` / integer minor units.
13. **Test-Diff Blind Spots (`ASGITransport`, Async Auto-Modes, All-Skipped Runs, Mocking):**
    - *Failure mode:* Unwrapped `httpx.ASGITransport(app=app)` skips ASGI lifespan; `app.dependency_overrides.clear()` wipes outer fixture overrides; mixing `anyio_mode="auto"` and `asyncio_mode="auto"` or removed `event_loop` fixtures breaks loops; all-skipped `pytest` runs exit `0` and runtime `pytest.skip()` evades decorator scans; bypassing policy/`TID251` mock bans (note `TID251` on `unittest.mock` does not auto-ban `monkeypatch`), patching the wrong lookup expression, or using `Mock(spec_set=fn)` without `autospec=True` lets wrong-arity calls pass.
    - *Check:* Flag unwrapped `ASGITransport` when lifespan state is used, blanket `.clear()`, conflicting async auto-modes, all-skipped/unexplained `pytest.skip()`, unapproved `-p no:randomly` (outside justified deterministic replay), policy-banned mocks, and wrong-lookup or wrong-arity mock witnesses (noting bare-function `create_autospec(fn, spec_set=True)` checks call arity and reads, while class/instance autospecs also block attribute writes).

## 2. Valid Patterns — Do NOT Flag

Do **not** report these intentional, idiomatic Python patterns as defects:

1. **Explicit PEP 484 Re-Exports:** `from ._core import Client as Client` or `__all__` inside `__init__.py` (satisfies Ruff `F401`).
2. **Django Foreign-Key Raw Value Access (`obj.fk_id` — check `to_field`!):** Reading `obj.fk_id` avoids `1+N` queries **ONLY when the raw target-field value matches the consumer contract** — check `ForeignKey.to_field` first (e.g., for `ForeignKey(Customer, to_field="slug")`, `obj.customer_id` is the slug, NOT `customer.id`!).
3. **Blocking Sync I/O Inside FastAPI/Starlette Plain `def` Routes or Explicit `to_thread` Workers:** Starlette runs plain `def` endpoints on AnyIO's threadpool (do not flag as event-loop blocking; flag only unbounded slow work risking the 40-thread limiter or missing downstream timeouts/cancellation handling).
4. **Explicit Awaited SQLAlchemy Loads & Cached Django Relations:** `await obj.awaitable_attrs.children`, `await session.refresh(obj, ["children"])`, and iterating already-cached Django querysets perform explicit/cached access without implicit sync I/O (do not force `lazy="raise"` or redundant prefetch without an observed defect).
5. **`assert` Statements Inside `tests/`:** Pytest uses native `assert` with AST rewriting; flag `assert` (`S101`) only in production code.
6. **Returning `dict` or Pydantic Models Directly in FastAPI:** Omitting `ORJSONResponse` is valid by default (plain `dict` uses `jsonable_encoder`, while `response_model` uses Pydantic v2 — file performance findings only with measured evidence).
7. **`time-machine` Instead of `freezegun`:** Preferred `O(1)`-setup CPython clock hook (CPython-only; does not intercept C extensions calling OS `clock_gettime`).
8. **`TYPE_CHECKING` Guarded Static-Only Imports:** Valid cycle-breaker only when nothing resolves the annotation at runtime (verify FastAPI/Pydantic/`get_type_hints` startup resolution under the target interpreter, noting Python `3.14+` PEP 649/749 behavior).
9. **Destructive Migration Drops on Confirmed Disposable `pre-release` Data:** Expected ONLY when `origin/<base>` policy declares `release_status: pre-release` **and** affected data is owner-confirmed disposable (never waive loss of retained pilot/staging data or broken promised contracts).

## 3. Cross-Stack Review Handoff (One Slot per Fresh Slice; Anti-Bounce)

When a Python diff modifies PostgreSQL DDL migrations, raw SQL queries, indexes, transactions, or RLS policies, open a separate fresh slice for **one** `stack-postgres-data` slot (its `references/review-footguns.md` for SQL diff review or its `references/migrations-rls.md` for DDL lock/RLS auditing) and return a concise receipt to the coordinator (never bounce between sibling packs in one worker). Standalone fallback: inspect emitted SQL/DDL locks directly, applying non-superuser `NOBYPASSRLS` + `row_security_active(tbl)` + unfiltered CRUD RLS probes **only when a multi-tenant/RLS boundary is touched or claimed** (marking runtime checks `UNVERIFIED_RUNTIME` when only SQL can be read).
