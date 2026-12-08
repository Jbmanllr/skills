# Python Design & Idioms (L4 Invariants)

Slow-changing Python 3.12-3.15 design contracts for runtime-validated type boundaries, structured concurrency, free-threaded (PEP 703 / PEP 779) safety, module seams, and durable ORM/Outbox persistence.

## 1. Type-Enforced & Runtime-Validated Domain Invariants

- **Structural seams with `typing.Protocol`:** Define narrow `Protocol` interfaces at the *consumer* boundary instead of wide abstract base classes at the provider; keep runtime `@runtime_checkable` off hot paths unless explicitly required.
- **Immutable value objects:** Model domain values with `@dataclass(frozen=True, slots=True)` (or `NamedTuple` for lightweight tuples) and validate construction invariants once at the boundary rather than re-checking downstream. Note that `frozen=True` blocks attribute reassignment only — keep fields transitively immutable (tuples, `frozenset`, immutable objects) rather than holding mutable lists or dicts.
- **Distinct identifiers & exhaustive unions:** Wrap primitive IDs and units with `NewType` (`UserId = NewType("UserId", UUID)`) to block positional argument swaps at typecheck time. Narrow tagged unions (`Literal` discriminators) with `match` / `if-elif` terminated by `typing.assert_never(value)` so adding a variant fails static typechecking immediately.
- **Sound type narrowing (`TypeIs` vs. `TypeGuard`):** On Python 3.13+ (or `typing_extensions`), prefer PEP 742 `TypeIs[T]` over `TypeGuard[T]` whenever narrowing must stay sound in both the `if` and `else` branches.
- **Runtime input validation at I/O edges (`TypedDict` & annotations are erased at runtime!):** Never treat instantiating a `TypedDict` or plain `@dataclass` as parsing untrusted data — Python performs **zero runtime type enforcement** on annotations (`TypedDict(qty="unexpected")` succeeds!). Start from unknown/object-shaped input at ingress, validate required keys, value types, and domain constraints explicitly via a validation library (e.g., Pydantic, msgspec, cattrs) or an explicit runtime parser/constructor **before** constructing the typed domain representation, and verify at least one malformed-payload negative test fails loudly at ingress. Reject `Any` bleeding across internal module return types.

## 2. Explicit Error Boundaries

- **Preserve causal chains:** Translate low-level I/O or driver errors at module boundaries with `raise DomainError("...") from exc` (use `from None` only when deliberately redacting sensitive internals).
- **Narrow exception clauses:** Catch the specific exception tuple you can recover from. Never swallow `BaseException` (which catches `KeyboardInterrupt`, `SystemExit`, and `asyncio.CancelledError`) without unconditional re-raise after bounded cleanup in cancelled workers.
- **Runtime checks vs. `assert`:** Use explicit `if ...: raise ValueError(...)` or `PermissionError(...)` for every production invariant, authorization check, or bounds check — `python -O` strips `assert` statements completely.

## 3. Structured Concurrency (`asyncio` & `AnyIO`)

- **TaskGroups over detached tasks:** Prefer `async with asyncio.TaskGroup() as tg:` or `async with anyio.create_task_group() as tg:` over bare `asyncio.create_task()`. TaskGroups propagate unexpected child exceptions as `ExceptionGroup`, cancel sibling tasks on non-cancellation child errors, and wait for children before exiting (note a child raising `CancelledError` cancels itself without aborting siblings).
- **Preserve cancellation & bounded cleanup (`wait_for(shield(...))` trap):**
  - Cancelled worker coroutines MUST propagate `asyncio.CancelledError` / `anyio.get_cancelled_exc_class()` after cleanup (while an owning caller may legitimately handle a joined child's cancellation).
  - **Trap:** `asyncio.wait_for(asyncio.shield(task), timeout)` unblocks the waiter on timeout while leaving `task` running orphaned in the background! Give cleanup tasks a strong owner, apply an explicit deadline, and define timeout expiry (cancel and await join, or documented handoff). In AnyIO, use a bounded `anyio.CancelScope(shield=True)` (e.g., with `move_on_after`/`fail_after`) and verify cleanup behavior on a second cancellation.
- **Strong references when background tasks are unavoidable:** If a daemon lifecycle requires `asyncio.create_task()` outside a `TaskGroup`, store the returned `Task` in a module/instance `set[asyncio.Task[Any]]` and attach `task.add_done_callback(tasks.discard)` so CPython GC cannot destroy a running task mid-flight, and log or handle task exceptions explicitly.
- **Keep the event loop non-blocking:** Offload blocking file I/O, synchronous DB/HTTP clients, compression, and CPU-bound parsing via `asyncio.to_thread()` / `anyio.to_thread.run_sync()` (or process pools / free-threaded workers when CPU-bound).
- **Per-task context & container ownership:** Store request/trace context in `contextvars.ContextVar` (never thread-locals or module globals). Remember `ContextVar` isolates **variable bindings**, NOT mutations to a **shared mutable container** referenced across copied contexts — rebind immutable values or construct exclusively owned per-context instances instead of mutating a shared dict/list stored in a `ContextVar`.

## 4. Free-Threaded Python (PEP 703 `3.13t` Experimental; PEP 779 `3.14t`+ Supported)

When targeting or supporting free-threaded CPython builds, verify build and runtime state explicitly (`sys.version_info`, `sysconfig.get_config_var("Py_GIL_DISABLED") == 1`, and on `>= 3.13` after loading representative extensions `sys._is_gil_enabled() is False` — guard Python `3.12` where `_is_gil_enabled` does not exist):

- **Shared mutable state & immutability traps:** Never assume check-then-act sequences on shared caches, counters, or lazy singletons are atomic without the GIL. Remember `types.MappingProxyType` still reflects live mutations to its backing `dict`, and tuples/frozen dataclasses can contain mutable nested objects! Protect shared compound invariants with a `threading.Lock` / `RLock` covering the full invariant, exclusive per-owner state, or **transitively immutable snapshots** with no retaining mutating aliases.
- **Thread-safe caches & clients:** Avoid unsynchronized home-grown memoization dicts; verify third-party SDK clients are documented thread-safe before sharing a single instance across OS threads.
- **Native extension GIL audit:** Check C/Rust extension modules declare PEP 703 `Py_MOD_GIL_NOT_USED` — importing an unported extension silently re-enables the GIL globally with a runtime warning, masking races in dev while breaking free-threaded execution.

## 5. Package Seams & Public Surface

- **Explicit package public surface:** Where the repository uses a package-root convention, expose the supported API from `<pkg>/__init__.py` via explicit `__all__` or PEP 484 `from ._impl import Foo as Foo` re-exports so `tach` or `import-linter` can enforce that sibling packages do not reach into private `_internal` modules.
- **Typing-only cycle breaks (`TYPE_CHECKING` runtime caveat):** Guard imports needed solely for static annotations behind `if TYPE_CHECKING:` (paired with deferred/string annotations). **Trap:** If a framework (`FastAPI`, `Pydantic`, `typing.get_type_hints`) resolves annotations at runtime, a `TYPE_CHECKING`-only symbol fails at startup or schema generation — verify actual registration/schema resolution in the supported interpreter!
- **Resource ownership:** Manage files, sockets, locks, and HTTP/DB clients via context managers (`with` / `async with` and `contextlib.AsyncExitStack`) so cleanup executes deterministically on exceptions and cancellation.

## 6. Persistence & ORM Boundaries (SQLAlchemy 2.0 / Django)

- **Short, explicit transactions:** Keep network calls and external RPCs outside open DB transactions so locks and pooled connections are not held across latency spikes.
- **SQLAlchemy 2.0 async safety:** Never share one `AsyncSession` across concurrent tasks (`TaskGroup` / `asyncio.gather`). Set `expire_on_commit=False` where post-commit reads are expected and enforce explicit eager loading (`selectinload` / `joinedload`) or `lazy="raise"` to prevent implicit sync I/O (`MissingGreenlet`).
- **Django query discipline & durable Outbox (`on_commit` durability rule!):**
  - Pair queryset traversals with `select_related` / `prefetch_related` and read `obj.fk_id` directly when only the foreign-key value is needed.
  - **CRITICAL Outbox durability contract:** NEVER create a required durable outbox event inside `transaction.on_commit(...)`! If the process crashes or the callback fails after commit, the business row is committed with zero durable event left to retry. Persist the durable outbox row **inside the same `transaction.atomic()` block** as the business mutation; use `transaction.on_commit(...)` **only** to wake/notify an independently recoverable relay (or for explicitly best-effort non-durable notifications). Verify both rollback (zero outbox rows, no wake) and crash-after-commit recovery (committed-but-undispatched row picked up by the relay).
- **PostgreSQL handoff (one slot per question):** When designing PostgreSQL schemas, constraints, MVCC/SSI, Outbox, or RLS policies, check whether the `stack-postgres-data` skill is installed and route each database question to **one** slot in a separate slice (its `references/design-and-idioms.md` for constraints/MVCC/Outbox or its `references/migrations-rls.md` for DDL locks/RLS); otherwise enforce PostgreSQL constraints, lock-safe DDL, and end-to-end positive/negative RLS under the actual non-owner `NOBYPASSRLS` serving role directly (marking runtime isolation `UNVERIFIED_RUNTIME` when only SQL is inspected).
