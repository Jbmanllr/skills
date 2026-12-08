# Deep Modules, Interface Shaping, and Type-Enforced Invariants (`L4`)

Load this reference only when designing or reshaping module boundaries, data representations, or internal APIs. Items 1–3 are **Design Heuristics** (with explicit reversal bounds); Items 4–5 are **Falsifiable Invariants**.

## Design Heuristics (With Reversal Bounds)

### Heuristic 1 — Ousterhout Deep Modules and Parnas Information Hiding
- Optimize for **module depth**: expose a small, stable interface concealing substantial complexity (state transitions, retries, wire encoding, canonicalization, indexing, or concurrency coordination).
- Apply **Parnas information hiding**: for every material boundary, explicitly name at least **one hidden changeable decision** (storage layout, SDK quirks, serialization schema, caching strategy) and **one promised caller observation**, verifying which callers survive changing that internal representation.
- Pull accidental complexity downward into the implementation instead of pushing configuration flags, ordering constraints, or partial-state cleanup obligations onto callers. *Reversal bound:* split a module only when its sub-parts genuinely change for independent reasons or callers require distinct capability/failure isolation — not to satisfy an arbitrary line count.

### Heuristic 2 — Deletion Test & Wrong Abstraction / Premature DRY
Before introducing, reusing, or deleting a helper class, facade, wrapper, or shared utility:
1. **Deletion Test:** Ask whether the layer hides non-trivial state, enforces a domain invariant, isolates an external protocol, or collapses repeated caller orchestration into one atomic concept. For a **new or private** pass-through adding no boundary value, **delete it** and keep the graph flat. For an **already-public** forwarding facade, verify public identity, binary/source compatibility, and deprecation rules under `release_status` before removing it.
2. **No speculative interfaces:** Avoid single-implementation interfaces or extension hooks until a **second concrete implementation or a volatile/I/O boundary seam** genuinely requires them (multiple callers can share one concrete module).
3. **Wrong Abstraction vs. Inconsistent Clone Drift:** Watch for premature DRY — when a shared helper accumulates caller-selector flags or branchy conditionals to serve diverging callers, **inline it back into callers and re-extract only the stable commonality** (tolerate intentional forks and stable boilerplate, while unifying volatile lockstep business rules whose drift causes bugs).

### Heuristic 3 — Design It Twice for Non-Trivial Interfaces
For any new public module boundary, multi-caller contract, or stateful subsystem (*skip on trivial internal helpers*):
1. Sketch **two genuinely distinct interface designs** (e.g., pure value-transform API vs stateful session handle, pull iterator vs push callback, coarse transactional command vs fine-grained primitives).
2. Compare both against concrete caller usage: boilerplate, impossible-to-misuse guarantees, error ergonomics, cancellation, and testability without mocks.
3. Select the deeper interface (or synthesize the best traits of both) before coding; discard the losing sketch cleanly.

## Falsifiable Invariants

### Invariant 4 — Parse, Don't Validate — With Real Runtime Boundary Enforcement
- **Types alone never validate external input:** Static annotations, branded types, and type assertions/casts provide **zero runtime protection** against untrusted wire data (`JSON.parse`, ORM hydrators, env vars) and do **not** prove resource ownership or authorization. Distinguish **erased annotations** from **runtime-enforcing decoders** (e.g., checked `TryFrom` deserializers) and values **provable by construction** (where invalid states cannot be built in safe code).
- Enforce the exact invariant each constructive type proves at every raw ingress, decoder, and mutation route:
  - **Pre-parse DoS guard:** Enforce lightweight auth and input size/depth caps **before** expensive parsing or allocation.
  - **Branded / opaque / newtype wrappers** (`TenantId`, `MinorUnits`, `NormalizedEmail`, `NonEmptyList`): hide raw unchecked constructors, guard derived deserializers, and disallow public mutable aliasing that breaks the invariant post-construction (e.g., mutating a backing array). Where a route cannot prevent unchecked construction, keep the runtime check there.
  - **Closed sum types without wildcard defeat:** Model mutually exclusive states (`Pending | Authorized | Captured | Failed`) as discriminated unions instead of nullable field bags, and **forbid catch-all wildcards (`_` / `default:`)** on closed sums so the compiler catches every missing variant.
  - **Separate omission from malformed input (`Result<Option<T>, E>`):** Distinguish absent optional input (`Ok(None)` -> apply default) from malformed/out-of-range input (`Err(Syntax)` / `Err(Range)` -> reject explicitly) so bad input never silently falls back to a default.
  - **Boundary proofs (with debug assertions disabled):** Exercise valid, rejected invalid, **off-by-one**, and omission-vs-malformed inputs across **raw ingress paths** and any independent bypass (accepting a compile-fail/representation proof for unrepresentable states and a delegation check when entrypoints share one parser), running boundary tests with **debug assertions disabled** so release builds enforce the same guards.
- Only once all ingress routes enforce the invariant may downstream core functions rely on parsed types without duplicating format checks.

### Invariant 5 — Narrow Interfaces, Safe Normalization, LSP & Code Clarity
- **Narrow parameters & zero boolean-flag proliferation:** Accept only fields or minimal capability interfaces actually used (not god-context or full ORM records). Replace multi-boolean lists (`save(data, true, false, true)`) with named options, discriminated union modes, or separate intention-revealing operations.
- **Empty-selection strict no-op (`Pack B3`) & safe normalization:** Normalize harmless edge inputs (e.g., idempotent deletion of an absent key when promised) only when semantically safe — **normalizing an empty target selection MUST ALWAYS mean zero targets (strict no-op), NEVER unrestricted/all-target scope!** Keep genuine invariant and authz failures loud.
- **Behavioral subtyping (LSP) & anti-over-specification:** Preserve behavioral subtyping and mutable history constraints across implementations; avoid over-specifying incidental properties (enumeration order, opaque-ID width) unless explicitly promised.
- **Code clarity, unit-bearing identifiers (`Pack D1`) & zero atoms of confusion:** Use full/compound domain identifiers carrying **explicit physical or temporal units** (e.g., `timeout_ms`, `payload_bytes`, `rate_per_sec`) and eliminate syntactic atoms of confusion (never hide state mutations inside short-circuit boolean expressions; always brace control branches).

**Done when:** Material boundaries name hidden decisions and caller observations, new/private wrappers pass the Deletion Test and Wrong-Abstraction check while public forwarders honor compatibility, non-trivial interfaces underwent Design It Twice, raw ingress routes enforce runtime parsing (with pre-parse caps, `Result<Option<T>, E>`, no closed-sum wildcards, and debug-disabled boundary proofs), empty selections strictly no-op, and identifiers carry explicit units without atoms of confusion.
