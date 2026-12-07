# Python Design & Idioms (L4 Invariants)

Slow-changing Python 3.12-3.15 design contracts for type soundness, structured concurrency, free-threaded (PEP 703 / PEP 779) safety, module boundaries, and ORM persistence.

## 1. Type-Enforced Domain Invariants

- **Structural seams with `typing.Protocol`:** Define narrow `Protocol` interfaces at the *consumer* boundary instead of wide abstract base classes at the provider; keep runtime `@runtime_checkable` off hot paths unless explicitly required.
- **Immutable value objects:** Model domain values with `@dataclass(frozen=True, slots=True)` (or `NamedTuple` for lightweight tuples) and validate construction invariants once at the boundary rather than re-checking downstream.
- **Distinct identifiers & exhaustive unions:** Wrap primitive IDs and units with `NewType` (`UserId = NewType("UserId", UUID)`) to block positional argument swaps. Narrow tagged unions (`Literal` discriminators) with `match` / `if-elif` terminated by `typing.assert_never(value)` so adding a variant fails static typechecking immediately.
- **Sound type narrowing (`TypeIs` vs. `TypeGuard`):** On Python 3.13+ (or `typing_extensions`), prefer PEP 742 `TypeIs[T]` over `TypeGuard[T]` whenever narrowing must stay sound in both the `if` and `else` branches.
- **Contain `Any` at I/O edges:** Parse untrusted JSON, env vars, and wire payloads into typed models (`TypedDict`, frozen dataclass, or the repo's validation library) at ingress; reject `Any` bleeding across internal module return types.

## 2. Explicit Error Boundaries

- **Preserve causal chains:** Translate low-level I/O or driver errors at module boundaries with `raise DomainError("...") from exc` (use `from None` only when deliberately redacting sensitive internals).
- **Narrow exception clauses:** Catch the specific exception tuple you can recover from. Never swallow `BaseException` (which catches `KeyboardInterrupt`, `SystemExit`, and `asyncio.CancelledError`) without unconditional re-raise after cleanup.
- **Runtime checks vs. `assert`:** Use explicit `if ...: raise ValueError(...)` or `PermissionError(...)` for every production invariant, authorization check, or bounds check — `python -O` strips `assert` statements completely.

## 3. Structured Concurrency (`asyncio` & `AnyIO`)

- **TaskGroups over detached tasks:** Prefer `async with asyncio.TaskGroup() as tg:` or `async with anyio.create_task_group() as tg:` over bare `asyncio.create_task()`. TaskGroups propagate child failures as `ExceptionGroup`, cancel sibling tasks deterministically, and wait for cleanup before exiting the block.
- **Preserve cancellation (`CancelledError`):**
  - Never swallow `asyncio.CancelledError` or `anyio.get_cancelled_exc_class()` in retry loops, telemetry decorators, or `except BaseException:` blocks.
  - Perform async cleanup inside `try ... finally` using a bounded shielded scope (`anyio.CancelScope(shield=True)` with a timeout or `asyncio.shield` + `wait_for`), then allow the cancellation exception to propagate.
- **Strong references when background tasks are unavoidable:** If a daemon lifecycle requires `asyncio.create_task()` outside a `TaskGroup`, store the returned `Task` in a module/instance `set[asyncio.Task[Any]]` and attach `task.add_done_callback(tasks.discard)` so CPython GC cannot destroy a running task mid-flight, and log or handle task exceptions explicitly.
- **Keep the event loop non-blocking:** Offload blocking file I/O, synchronous DB/HTTP clients, compression, and CPU-bound parsing via `asyncio.to_thread()` / `anyio.to_thread.run_sync()` (or process pools / free-threaded workers when CPU-bound).
- **Per-task state:** Store request/trace context in `contextvars.ContextVar` (never thread-locals or module globals) so concurrent coroutines never bleed state across `await` boundaries.

## 4. Free-Threaded Python (PEP 703 `3.13t` Experimental; PEP 779 `3.14t`+ Supported)

When targeting or supporting free-threaded CPython builds (`sys._is_gil_enabled() is False`):

- **Zero implicit GIL locking:** Never assume check-then-act sequences on module-level `dict`/`list`/`set` caches, counters, or lazy singleton initializers are atomic. Protect shared mutable state with an explicit `threading.Lock` / `RLock`, or replace mutable globals with immutable structures (`types.MappingProxyType`, tuples, frozen dataclasses).
- **Thread-safe caches & clients:** Avoid unsynchronized home-grown memoization dicts; verify third-party SDK clients are documented thread-safe before sharing a single instance across OS threads.
- **Native extension GIL audit:** Check C/Rust extension modules declare PEP 703 `Py_MOD_GIL_NOT_USED` — importing an unported extension silently re-enables the GIL globally with a runtime warning, masking races in dev while hurting scalability.

## 5. Package Seams & Public Surface

- **Single public entrypoint per package:** Expose the supported API from `<pkg>/__init__.py` via explicit `__all__` or PEP 484 `from ._impl import Foo as Foo` re-exports so `tach` or `import-linter` can enforce that sibling packages never reach into private `_internal` modules.
- **Typing-only cycle breaks:** Guard imports needed solely for annotations behind `if TYPE_CHECKING:` (paired with deferred annotations or quoted types) instead of merging unrelated modules or falling back to `Any`.
- **Resource ownership:** Manage files, sockets, locks, and HTTP/DB clients via context managers (`with` / `async with` and `contextlib.AsyncExitStack`) so cleanup executes deterministically on exceptions and cancellation.

## 6. Persistence & ORM Boundaries (SQLAlchemy 2.0 / Django)

- **Short, explicit transactions:** Keep network calls and external RPCs outside open DB transactions so locks and pooled connections are not held across latency spikes.
- **SQLAlchemy 2.0 async safety:** Never share one `AsyncSession` across concurrent tasks (`TaskGroup` / `asyncio.gather`). Set `expire_on_commit=False` where post-commit reads are expected and enforce explicit eager loading (`selectinload` / `joinedload`) or `lazy="raise"` to prevent implicit sync I/O (`MissingGreenlet`).
- **Django query discipline:** Pair queryset traversals with `select_related` / `prefetch_related` and read `obj.fk_id` directly when only the foreign-key value is needed. Keep `transaction.on_commit(...)` hooks for side effects (emails, outbox events) so rolled-back transactions never emit ghost work.
- **PostgreSQL handoff:** When designing PostgreSQL schemas, constraints, MVCC/SSI isolation, or multi-tenant RLS policies, check whether the `stack-postgres-data` skill is installed and load its `references/design-and-idioms.md` and its `references/migrations-rls.md`; otherwise enforce PostgreSQL constraints, lock-safe DDL, and non-superuser RLS directly.
