# Deep Modules, Interface Shaping, and Type-Enforced Invariants (`L4`)

Load this reference when designing or reshaping module boundaries, data representations, or internal APIs (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Ousterhout Deep Modules and Parnas Information Hiding
- Optimize for **module depth**: expose a small, stable interface that conceals substantial complexity (state transitions, retries, wire encoding, canonicalization, indexing, or concurrency coordination).
- Apply **Parnas information hiding**: for every material boundary, explicitly name at least **one hidden changeable decision** (storage layout, external SDK quirks, serialization schema, caching strategy) and **one promised caller observation**, then verify which callers would survive changing that internal representation.
- Pull accidental complexity downward into the implementation rather than pushing configuration flags, ordering constraints, or partial-state cleanup obligations upward onto every caller.

### Invariant 2 — Shallow-Wrapper Deletion Test (Public-Compatibility Safe)
Before introducing or deleting a helper class, service facade, repository wrapper, or utility layer, run the **Deletion Test**:
1. Does the layer hide non-trivial state, enforce a domain invariant, isolate an external boundary/protocol, or collapse repeated caller orchestration into one atomic concept?
2. For a **new or private** pass-through whose removal leaves callers invoking the underlying operation with the same arguments and cognitive load, **delete the wrapper** and keep the module graph flat.
3. For an **already-public** thin forwarding facade, confirm public identity, binary/source compatibility, and deprecation obligations under `release_status` before removing it — never break promised public entrypoints solely for tidiness.
4. Avoid speculative single-implementation interfaces or extension hooks until a second concrete caller or boundary seam genuinely requires them.

### Invariant 3 — Design It Twice for Non-Trivial Interfaces
For any new public module boundary, multi-caller contract, or stateful subsystem:
1. Sketch **two genuinely distinct interface designs** (for example: pure value-transform API vs stateful session handle, pull iterator vs push callback, coarse transactional command vs fine-grained primitives).
2. Compare both against concrete caller usage: required boilerplate, impossible-to-misuse guarantees, error-handling ergonomics, cancellation, and testability without mocks.
3. Select the deeper interface (or synthesize the best traits of both) before writing production code; discard the losing sketch cleanly.

### Invariant 4 — Parse, Don't Validate — With Real Runtime Boundary Enforcement
- **Types alone never validate external input:** Branded types, newtype wrappers, and static type annotations provide **zero runtime protection** against untrusted wire data (`JSON.parse`, derived deserializers, ORM hydrators, type assertions/casts, env vars) and do **not** prove current resource ownership or authorization!
- Explicitly state the exact invariant each constructive type proves, and enforce it at **every** construction, deserialization, and mutation route:
  - **Branded / opaque / newtype wrappers** (`TenantId`, `MinorUnits`, `NormalizedEmail`, `NonEmptyPath`): hide or restrict raw unchecked constructors, override/guard derived deserializers, and disallow public mutable aliasing that could invalidate the invariant after creation (for example, mutating a backing array after constructing a `NonEmptyList`). If a route cannot prevent unchecked construction, retain the runtime check at that boundary.
  - **Discriminated unions / algebraic sum types** for mutually exclusive states (`Pending | Authorized | Captured | Failed`) instead of bags of nullable fields (`capturedAt?: Date; failureReason?: string; isPending: boolean`) that permit illegal combinations.
  - **Negative and positive boundary proofs:** Test at least **one rejected invalid value** and **one accepted valid value** through every public construction and deserialization entrypoint before side effects execute.
- Only once all ingress routes enforce the invariant may downstream core functions rely on the parsed types without duplicating format checks.

### Invariant 5 — Narrow Interfaces and Defining Errors Out of Existence
- **Narrow parameters:** Accept only the fields or minimal capability interface a function actually uses rather than passing god-context objects or entire request/ORM records.
- **Eliminate boolean-flag proliferation:** Replace multi-boolean parameter lists (`save(data, true, false, true)`) with explicit named options, discriminated union modes, or separate intention-revealing operations.
- **Define errors out of existence (only when semantically safe):** Normalize harmless edge inputs (e.g., idempotent deletion of an already-absent key when the contract permits it, empty-list batch returning empty result) inside the module so callers handle fewer synthetic edge branches — while keeping genuine invariant violations and authorization failures loud and explicit.

**Done when:** Every material boundary names its hidden decision and caller observation, new/private wrappers pass the Deletion Test while public forwarders honor compatibility, non-trivial interfaces underwent Design It Twice, every public construction/deserialization route enforces runtime validation (tested with rejected and accepted inputs), and signatures stay narrow and cohesive.
