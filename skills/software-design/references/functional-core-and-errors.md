# Functional Core, Typed Errors, and Runtime Safety Boundaries

Load this reference when separating business logic from side effects, modeling error paths, enforcing write-time concurrency invariants, or crossing specialized runtime boundaries (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Functional Core + Authoritative Write-Time Decision Points
- Place domain rules, state transitions, pricing/tax math, access-policy evaluation, and input parsing inside a **functional core**: deterministic functions with explicit inputs and outputs and **zero** direct I/O, wall-clock reads, randomness, env lookups, or hidden global state.
- Keep database queries, network requests, filesystem operations, clock/ID generation, and logging in a thin **imperative shell** passing narrow ports (`Clock`, `IdGenerator`, storage adapters) so core logic stays directly testable without heavy mocks or test-only production branches.
- **Pure core does NOT prevent TOCTOU races at persistence time:** Two concurrent requests can both read 1 remaining seat, both pass the identical pure capacity check, and both commit reservations. For every invariant over mutable state, the imperative shell MUST name and enforce the **authoritative write-time commit point** via:
  - An atomic conditional update (`UPDATE ... WHERE remaining > 0`),
  - A database unique or exclusion constraint,
  - An optimistic version / compare-and-swap check inside the commit, or
  - Safe transaction isolation paired with **recomputing the pure decision from fresh state on conflict/retry** (plus explicit replay/idempotency semantics for retryable commands).
- Verify write-time invariants with a two-caller overlapping concurrency test where at most one conflicting write succeeds.

### Invariant 2 — Explicit Expected-Failure Channels vs. Unchecked Faults
Maintain a crisp boundary between two failure classes while **preserving the repository's existing public error contract and language idioms**:
- **Expected domain errors** (invalid input, missing record, state conflict, insufficient balance, permission denied, rate limit exceeded): surface through a distinguishable, documented failure channel — explicit typed result unions OR documented domain exceptions where the language/existing public API already uses exceptions (never silently convert a public exception API into a result object and break existing callers' exception handlers). Include stable machine-readable error codes and retryability semantics.
- **Unexpected faults** (broken internal invariant, unreachable state, corrupt configuration, OOM, programmer bug): fail fast per the service's fault-containment policy rather than faking partial recovery or disguising programmer bugs as routine user errors.
- Test at least one expected failure through an existing caller contract. Map internal errors to sanitized external wire responses at the outermost trust boundary only; never leak stack traces, SQL fragments, or secrets externally.

### Invariant 3 — Zero Swallowed Errors and Boundary-Safe Cause Preservation
- Never write empty catch/rescue blocks, discard returned error values, or silently turn I/O, parsing, or authorization failures into false-success defaults (`null`, `[]`, `0`, `false`, or `200 OK`).
- **Preserve causes inside your boundary; do not leak internals across public APIs:** Retain full underlying error causes and non-sensitive operation context (entity ID, boundary name, action) for internal logs and telemetry, while exposing only promised error types/sentinels across public in-process library APIs (avoiding accidental coupling to raw driver/SDK error values) and external wire boundaries.
- Guard partial-failure paths (multi-step writes, batch loops, cleanup hooks) so an aborted step neither claims full success nor silently drops failure diagnostics.

### Invariant 4 — Concurrency, Cancellation-Safe Cleanup, and Bounded Execution
- **Locks & transactions:** Acquire multiple locks in one canonical deterministic order across all code paths; configure engine-appropriate lock-wait and execution time bounds (do not assume PostgreSQL-only setting names on non-Postgres engines or in-process mutexes); keep network calls and slow computations strictly outside database transactions and mutex critical sections.
- **Cancellation vs. required cleanup:** Classify work by owner and lifetime. Propagate caller cancellation (`AbortSignal`, `Context`, task scopes) through ordinary request work and check cancellation before acquiring resources, **never** passing an already-cancelled token/context into required asynchronous cleanup (releasing external leases, rolling back, flushing state) where drivers immediately abort the release! Run required cleanup under a **separate bounded lifetime/timeout** with a named owner, preserve the original failure if cleanup also fails, and propagate cancellation afterward — without spawning unbounded detached tasks.
- **Bounded loops & anti-ReDoS regexes:** Cap loop iterations, pagination sizes, batch fan-outs, and in-memory buffers against an explicit execution budget. Avoid backtracking-prone nested-quantifier regexes on untrusted input; use linear-time regex engines, explicit length caps, or structured parsers.

### Invariant 5 — Specialized Runtime Boundary Triggers (Delegate Deep Rules to Stack Slots)
Keep only the generalist trigger and correctness bar here; when a diff crosses multiple specialized surfaces, handle each independently testable boundary in its own slice (at most **one** stack pack per slice):
- **Text, Time & Money:** Measure user-facing text bounds in **Unicode grapheme clusters** (`UAX #29`), paired with separate UTF-8 byte/protocol/storage caps where required. Separate **UTC instants** (completed events), **floating local civil dates/times**, and **zoned recurrences** (storing local civil time + **IANA timezone** + DST gap/fold rule rather than only a precomputed UTC instant). Represent settlement amounts in exact integer/decimal units matching the currency/rail's ISO exponent (0, 2, 3, or 4 decimals) and preserve sub-unit prices/rates until the contract's settlement rounding stage.
- **Web UI Accessibility:** Use native interactive semantics, preserve logical focus order and restoration (honoring modal exceptions), announce actual status messages, and check **SC 1.4.4 (`200%` text resize)** and **SC 1.4.10 (`320 CSS px` width / `256 CSS px` height reflow)** separately alongside `prefers-reduced-motion` (noting interaction animation is AAA `SC 2.3.3`). For full conformance in a UI slice, load `stack-web-ui`'s `references/a11y-rendering.md` if installed; otherwise verify against WCAG 2.2 directly.
- **Systems `unsafe` & FFI:** Isolate `unsafe`/FFI behind minimal safe wrappers and document/verify the **actual preconditions** of each specific unsafe operation or foreign call (e.g., allocator/ownership symmetry, representation/ABI, valid input domains, callback unregistration/quiescence, threading, error/unwind convention — only what applies, never unrelated stock items). In a native slice, load `stack-rust`'s `references/unsafe-ffi-formal.md` or `stack-c-cpp`'s `references/unsafe-ffi-formal.md` if installed; otherwise verify against the target compiler and FFI ABI docs directly.

**Done when:** Pure domain rules pair with write-time commit invariants (verified under two-caller concurrency), public error channels and boundary-safe cause wrapping are intact with zero swallowed failures, locks and cancellation-safe cleanup are bounded, and any touched i18n/a11y/FFI boundary is verified or delegated in its own slice.
