# Property-Based, Combinatorial, Metamorphic, and Fuzz Oracles

Use this reference when example-based unit tests leave large input spaces uncovered (parsers, encoders, pricing/rounding engines, schedulers, state machines, query builders, or policy evaluators).

## 1. Fault-Model-Driven Property Choices (Complementary, Not Strictly Ranked)

No single property family dominates every defect class. Choose complementary properties matched to the target fault model, stating each domain law independently of the implementation:

- **Round-trip / Invertibility + External Interop Vector:** `decode(encode(x)) === x` catches codec lossiness and parser/serializer drift, **but** a symmetric bug shared by both encoder and decoder passes round-trip vacuously. Whenever wire or cross-implementation interoperability is promised, always pair round-trip checks with independent external wire golden vectors or conformance fixtures.
- **Differential / Reference Model:** Compare an optimized or stateful implementation against a tiny, obviously correct model (for example, comparing a lock-free cache or B-tree against a plain map across random operation sequences) to expose state-transition and optimization bugs.
- **Algebraic Invariants:** Idempotence (`f(f(x)) === f(x)`), commutativity, associativity, monotonicity, and conservation laws (ledger debits equal credits, zero minor units created or destroyed).
- **Metamorphic Relations (with UB-free preconditions):** When exact outputs are expensive to compute independently, check how outputs transform under controlled input transforms (scaling quantities, permuting independent records, inserting no-op filters, Equivalence Modulo Inputs on dead branches). Every metamorphic transform MUST preserve **UB-free domain preconditions** (avoiding signed-integer overflow, NaN/Inf domain breaks, out-of-range dates, or invalid UTF-8 introduced by the transform itself).
- **Postcondition + No-Crash:** Output satisfies structural schema, sortedness, bounds, and never panics or leaks internal errors on arbitrary valid inputs.

## 2. Generator Hygiene, Conditional Skew, and Precondition Measurement

Naive filtering (`assume()`, `fc.pre()`, `prop_assume!()`) silently discards inputs, causing vacuous green suites AND **conditional distribution skew** (Claessen & Hughes): even when total discards stay under the cap, filtering skews surviving inputs toward small/trivial cases and starves deep boundary branches.

- **Construct valid inputs directly:** Build domain generators by composition (such as generating a valid start date and positive duration instead of generating two dates and filtering `end > start`).
- **Measure distribution and cap discards (do NOT mistake `event()`/`target()` for assertions):** Whenever a precondition filter is unavoidable, enforce an explicit skip/reject cap (`fast-check` `maxSkipsPerRun`; Rust `proptest` **`max_global_rejects`** — default `1,024` — for `prop_assume!()`, whereas **`max_local_rejects`** applies to `.prop_filter()`; Python Hypothesis **`HealthCheck.filter_too_much`** blocks excessive filtering by default unless suppressed) AND verify non-trivial partitions are actually hit. Note that Hypothesis **`event()`** is **telemetry/reporting only** and **`target()`** is **search-guidance scoring** — neither ever fails an assertion (even when a bucket hits `0%`) — so to guarantee required partitions are exercised, **generate required partitions directly** (via weighted `one_of` branches or explicit partition drivers) OR **assert measured bucket floors explicitly** in the test. Run `node <skill-dir>/scripts/weak-assert-scan.mjs --files <paths...>` to flag unmeasured preconditions.
- **Swarm testing for multi-feature generators:** Randomly omit subsets of features, operators, or commands per generated test configuration (**Swarm Testing**, Groce et al., ISSTA 2012: **`+42.5%`** bug discovery over all-features-enabled generation) so unrelated operations do not crowd out deep multi-step interactions.
- **Pin every discovered counterexample (guarding shrinking validity & bug slippage):** Whenever shrinking finds a failing input, commit it permanently as an explicit deterministic regression seed or example (`@example`, pinned regression test file, or table row) so future CI runs never rely on random luck to re-discover it. Confirm the shrunk input still satisfies generator preconditions/validity AND — especially in **stateful PBT** — guard against **bug slippage** (shrinking an operation sequence into a different, shallower crash rather than the original root cause) by checking the exact failure signature on the shrunk witness.

## 3. Combinatorial (`t-way`) Testing

For configuration matrices, feature flags, currency/locale/tax combinations, and multi-parameter APIs:

- Use **pairwise (`2-way`)** or **`3-way`** covering arrays instead of hand-picking 2 happy paths or blowing up to a full Cartesian product. In empirical fault studies (Kuhn et al.), pairwise (`t=2`) catches roughly **`47%–76%`** of faults across surveyed domains, with `t=3` covering deeper multi-factor interactions where risk warrants a slightly larger deterministic table.
- **Constrained `t-way` post-filter recheck:** When domain constraints exclude invalid factor combinations, do not simply delete invalid rows from an unconstrained covering array — recheck `t`-tuple coverage after filtering (or use a constraint-aware generator) so removing invalid rows never silently drops valid `t`-way interactions.
- Explicitly include **boundary values** for every dimension (zero, negative, `MAX_SAFE_INTEGER`, empty string, non-ASCII/RTL, zero-decimal currency, leap day, DST transition) alongside valid partitions.

## 4. Fuzzing and Resource-Exhaustion Oracles

Fuzzing without an oracle misses logic and complexity bugs — pair every fuzz harness with concrete assertions:

- **Grammar- and schema-aware fuzzing:** Feed structured grammars or OpenAPI/JSON schemas to reach deep parser and business-logic branches rather than stalling at syntax rejection.
- **Explicit CPU/memory/depth bounds:** Pure crash fuzzing misses algorithmic complexity DoS (catastrophic regex backtracking, quadratic decompression, unbounded recursion). Assert bounded step counts, allocation budgets, or input-to-work ratio ceilings inside the harness.
- **Differential fuzzing for refactors:** Feed identical generated inputs into the baseline implementation and candidate implementation to expose silent semantic divergence that example suites miss.
- **Persistent-mode state reset:** In persistent-mode fuzz harnesses (libFuzzer, AFL++ persistent loop, Jazzer), reset all mutable global, static, and cache state at the start of every iteration so cross-input leakage never creates unreproducible phantom crashes.
- **Corpus vs. failing-witness separation:** Keep committed **failing fuzz witnesses** (crash/logic regression inputs) in a dedicated deterministic regression directory **outside** coverage-minimizing `-merge=1` corpora (merging with `-merge=1` skips crashing inputs or prunes distinct bug triggers that share coverage). Replay both the committed seed corpus and pinned regression witnesses deterministically on CI while keeping unbounded fuzz loops opt-in.

## 5. Stack Delegation and Fallback

- Load the matching stack pack for idiomatic PBT and fuzz harnesses if installed: `stack-typescript`'s `references/testing-and-perf.md`, `stack-python`'s `references/testing-and-perf.md`, `stack-go`'s `references/testing-and-perf.md`, `stack-rust`'s `references/testing-and-perf.md`, or `stack-c-cpp`'s `references/testing-and-perf.md`.
- *Standalone fallback:* inspect the repository's existing property or fuzz targets and commit pinned seed/corpus regression cases alongside every new property.
