# Deep Modules, Interface Shaping, and Type-Enforced Invariants (`L4`)

Load this reference when designing or reshaping module boundaries, data representations, or internal APIs (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Ousterhout Deep Modules and Parnas Information Hiding
- Optimize for **module depth**: expose a small, stable interface that conceals substantial complexity (state transitions, retries, wire encoding, canonicalization, indexing, or concurrency coordination).
- Apply **Parnas information hiding**: encapsulate every design decision likely to change (storage engine layout, external SDK quirks, serialization schema, caching strategy) inside one owning module so future changes do not ripple across callers.
- Pull accidental complexity downward into the implementation rather than pushing configuration flags, ordering constraints, or partial-state cleanup obligations upward onto every caller.

### Invariant 2 — Shallow-Wrapper Deletion Test
Before introducing a helper class, service facade, repository wrapper, or utility layer, run the **Deletion Test**:
1. Does the layer hide non-trivial state, enforce a domain invariant, isolate an external boundary/protocol, or collapse repeated caller orchestration into one atomic concept?
2. If removing the wrapper leaves callers calling the underlying operation with the same arguments and identical cognitive load, **delete the wrapper** and keep the module graph flat.
3. Avoid speculative single-implementation interfaces or extension hooks until a second concrete caller or boundary seam genuinely requires them.

### Invariant 3 — Design It Twice for Non-Trivial Interfaces
For any new public module boundary, multi-caller contract, or stateful subsystem:
1. Sketch **two genuinely distinct interface designs** (for example: pure value-transform API vs stateful session handle, pull iterator vs push callback, coarse transactional command vs fine-grained primitives).
2. Compare both against concrete caller usage: required boilerplate, impossible-to-misuse guarantees, error-handling ergonomics, cancellation, and testability without mocks.
3. Select the deeper interface (or synthesize the best traits of both) before writing production code; discard the losing sketch cleanly.

### Invariant 4 — Parse, Don't Validate and Constructive Types
- Convert raw, untrusted, or loosely typed inputs (`string`, `number`, raw JSON, env vars, HTTP payloads) **once at the boundary** into precise domain types that carry proof of validation:
  - **Branded / opaque / newtype wrappers** for distinct identifiers and units (`TenantId` vs `UserId`, `MinorUnits` + `CurrencyCode`, `NormalizedEmail`, `NonEmptyPath`) to prevent argument-swap bugs.
  - **Discriminated unions / algebraic sum types** for mutually exclusive states (`Pending | Authorized | Captured | Failed`) instead of bags of nullable fields (`capturedAt?: Date; failureReason?: string; isPending: boolean`) that permit illegal combinations.
  - **Non-empty collections and bounded value objects** where empty or out-of-range inputs are domain errors.
- Downstream core functions accept these parsed types directly, eliminating repeated defensive null/format checks scattered across the codebase.

### Invariant 5 — Narrow Interfaces and Defining Errors Out of Existence
- **Narrow parameters:** Accept only the fields or minimal capability interface a function actually uses rather than passing god-context objects or entire request/ORM records.
- **Eliminate boolean-flag proliferation:** Replace multi-boolean parameter lists (`save(data, true, false, true)`) with explicit named options, discriminated union modes, or separate intention-revealing operations.
- **Define errors out of existence (only when semantically safe):** Normalize harmless edge inputs (e.g., idempotent deletion of an already-absent key, empty-list batch returning empty result) inside the module so callers handle fewer synthetic edge branches — while keeping genuine invariant violations and authorization failures loud and explicit.

**Done when:** Every new or modified module passes the shallow-wrapper Deletion Test, non-trivial interfaces underwent Design It Twice, untrusted boundary inputs are parsed into constructive/discriminated types, and caller signatures stay narrow and cohesive.
