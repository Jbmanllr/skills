# Functional Core, Typed Errors, and Runtime Safety Boundaries

Load this reference when separating business logic from side effects, modeling error paths, or implementing code that touches locks, async cancellation, untrusted text/regexes, i18n, UI a11y, or FFI/unsafe boundaries (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Functional Core, Imperative Shell
- Place domain rules, state transitions, pricing/tax math, access-policy evaluation, and input parsing inside a **functional core**: deterministic functions with explicit inputs and outputs and **zero** direct I/O, wall-clock reads, randomness, env lookups, or hidden global state.
- Keep database queries, network requests, filesystem operations, clock/ID generation, and logging in a thin **imperative shell** that gathers inputs, invokes the pure core, and executes the returned persistence or side-effect plan.
- Pass `Clock`, `IdGenerator`, or narrow storage ports explicitly at the shell boundary so core logic stays fast and directly testable without heavy mocks or test-only production branches.

### Invariant 2 — Explicit Typed Domain Errors vs. Unchecked Faults
Maintain a crisp boundary between two failure classes:
- **Expected domain errors** (invalid input, missing record, state conflict, insufficient balance, permission denied, rate limit exceeded): return explicit, exhaustively typed error values or discriminated result unions carrying stable machine-readable error codes and retryability semantics.
- **Unexpected faults** (broken internal invariant, unreachable state, corrupt configuration, OOM, programmer bug): fail fast via panics/exceptions/aborts rather than faking partial recovery or encoding programmer bugs as routine user errors.
- Map internal errors to sanitized external wire responses at the outermost boundary only; never leak stack traces, SQL fragments, or secret values across trust boundaries.

### Invariant 3 — Zero Swallowed Errors or Silent Fallbacks
- Never write empty catch/rescue blocks, discard returned error values, or silently turn I/O, parsing, or authorization failures into false-success defaults (`null`, `[]`, `0`, `false`, or `200 OK`).
- Always preserve underlying error causes when wrapping with operation context (entity ID, boundary name, non-sensitive action) so root causes survive logs and upstream telemetry.
- Guard partial-failure paths (multi-step writes, batch loops, cleanup hooks) so an aborted step neither claims full success nor silently drops failure diagnostics.

### Invariant 4 — Concurrency, Cancellation, and Bounded Execution Safety
- **Locks & transactions:** Acquire multiple locks in one canonical deterministic order across all code paths; configure explicit `lock_timeout` and `statement_timeout` bounds; keep network calls and slow computations strictly outside database transactions and mutex critical sections.
- **Async cancellation & resource cleanup:** Propagate caller cancellation tokens (`AbortSignal`, `Context`, structured task scopes) into every blocking I/O call, timer, and child task. Avoid detached fire-and-forget background tasks that leak or swallow rejections; release file handles, locks, and transactions deterministically (`try/finally`, `defer`, RAII/scoped guards) on every exit path.
- **Bounded loops & anti-ReDoS regexes:** Cap loop iterations, pagination sizes, batch fan-outs, and in-memory buffers with explicit limits. Avoid nested-quantifier or backtracking-prone regular expressions on untrusted input; use linear-time regex engines, explicit length caps, or structured parsers instead.

### Invariant 5 — Specialized Runtime Surfaces (i18n, UI a11y, and Systems FFI)
Apply the matching boundary rule whenever your diff touches these surfaces (and load the matching `stack-*` Slot 5 pack if installed):
- **i18n, Unicode, Time & Money:** Measure and truncate user-facing strings by **Unicode grapheme clusters** (never raw UTF-16 code units or UTF-8 byte offsets that split emoji or combining marks). Store timestamps in UTC with explicit **IANA timezone** identifiers for display/recurrence (never fixed numeric UTC offsets across DST). Represent monetary values in exact integer minor units paired with ISO currency codes (honoring zero-decimal vs two-decimal currencies).
- **Web UI & WCAG 2.2 AA:** Use native interactive HTML elements (`button`, `a`, `input`) over clickable `div` handlers, preserve logical keyboard focus order and focus restoration when dialogs close, provide accessible names and live-region status updates, honor `prefers-reduced-motion`, and keep layouts resilient to RTL/BiDi and `200%–400%` text zoom. When `stack-web-ui` is installed, load its `references/a11y-rendering.md`.
- **Systems `unsafe` & FFI:** Isolate `unsafe` blocks and FFI shims behind safe, minimal internal wrappers. Every `unsafe` block or raw-pointer FFI crossing requires an inline `// SAFETY:` proof obligation explicitly discharging aliasing, lifetime, alignment, null/bounds, thread-safety, and unwind-across-FFI invariants. When `stack-rust` or `stack-c-cpp` is installed, load its `references/unsafe-ffi-formal.md`.

**Done when:** Domain rules execute purely in the functional core, expected errors are explicitly typed with zero swallowed exceptions, locks/cancellation/regexes are bounded, and every touched i18n/a11y/FFI boundary discharges its safety proof obligation.
