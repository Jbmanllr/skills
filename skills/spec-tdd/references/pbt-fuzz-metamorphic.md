# Property-Based, Combinatorial, Metamorphic, and Fuzz Oracles

Use this reference when example-based unit tests leave large input spaces uncovered (parsers, encoders, pricing/rounding engines, schedulers, state machines, query builders, or policy evaluators).

## 1. Fault-Model-Driven Property Choices (Complementary, Not Strictly Ranked)

No single property family dominates every defect class. Choose complementary properties matched to the target fault model, stating each domain law independently of the implementation:

- **Round-trip / Invertibility + External Interop Vector:** `decode(encode(x)) === x` catches codec lossiness and parser/serializer drift, **but** a symmetric bug shared by both encoder and decoder passes round-trip vacuously. Whenever wire or cross-implementation interoperability is promised, always pair round-trip checks with independent external wire golden vectors or conformance fixtures.
- **Differential / Reference Model:** Compare an optimized or stateful implementation against a tiny, obviously correct model (for example, comparing a lock-free cache or B-tree against a plain map across random operation sequences) to expose state-transition and optimization bugs.
- **Algebraic Invariants:** Idempotence (`f(f(x)) === f(x)`), commutativity, associativity, monotonicity, and conservation laws (ledger debits equal credits, zero minor units created or destroyed).
- **Metamorphic Relations:** When exact outputs are expensive to compute independently, check how outputs transform under controlled input transforms (scaling quantities, permuting independent records, inserting no-op filters, Equivalence Modulo Inputs on dead branches).
- **Postcondition + No-Crash:** Output satisfies structural schema, sortedness, bounds, and never panics or leaks internal errors on arbitrary valid inputs.

## 2. Generator Hygiene, Conditional Skew, and Precondition Measurement

Naive filtering (`assume()`, `fc.pre()`, `prop_assume!()`) silently discards inputs, causing vacuous green suites AND **conditional distribution skew** (Claessen & Hughes): even when total discards stay under the cap, filtering skews surviving inputs toward small/trivial cases and starves deep boundary branches.

- **Construct valid inputs directly:** Build domain generators by composition (such as generating a valid start date and positive duration instead of generating two dates and filtering `end > start`).
- **Measure distribution and cap discards:** Whenever a precondition filter is unavoidable, record label/event distribution buckets (proving non-trivial partitions are actually hit, not only checking discard count) and enforce an explicit skip/reject budget (`maxSkipsPerRun`, `max_local_rejects`, or `event()`/`target()` distribution assertions) so excessive discards fail loudly. Run `node <skill-dir>/scripts/weak-assert-scan.mjs --files <paths...>` to flag unmeasured preconditions.
- **Pin every discovered counterexample:** Whenever shrinking finds a failing input, commit it permanently as an explicit deterministic regression seed or example (`@example`, pinned regression test file, or table row) so future CI runs never rely on random luck to re-discover it.

## 3. Combinatorial (`t-way`) Testing

For configuration matrices, feature flags, currency/locale/tax combinations, and multi-parameter APIs:

- Use **pairwise (`2-way`)** or **`3-way`** covering arrays instead of hand-picking 2 happy paths or blowing up to a full Cartesian product. Empirical fault studies show pairwise/3-way matrices catch the vast majority of multi-factor interaction bugs with a small deterministic table.
- **Constrained `t-way` post-filter recheck:** When domain constraints exclude invalid factor combinations, do not simply delete invalid rows from an unconstrained covering array — recheck `t`-tuple coverage after filtering (or use a constraint-aware generator) so removing invalid rows never silently drops valid `t`-way interactions.
- Explicitly include **boundary values** for every dimension (zero, negative, `MAX_SAFE_INTEGER`, empty string, non-ASCII/RTL, zero-decimal currency, leap day, DST transition) alongside valid partitions.

## 4. Fuzzing and Resource-Exhaustion Oracles

Fuzzing without an oracle misses logic and complexity bugs — pair every fuzz harness with concrete assertions:

- **Grammar- and schema-aware fuzzing:** Feed structured grammars or OpenAPI/JSON schemas to reach deep parser and business-logic branches rather than stalling at syntax rejection.
- **Explicit CPU/memory/depth bounds:** Pure crash fuzzing misses algorithmic complexity DoS (catastrophic regex backtracking, quadratic decompression, unbounded recursion). Assert bounded step counts, allocation budgets, or input-to-work ratio ceilings inside the harness.
- **Differential fuzzing for refactors:** Feed identical generated inputs into the baseline implementation and candidate implementation to expose silent semantic divergence that example suites miss.
- **Corpus vs. failing-witness separation:** Keep committed **failing fuzz witnesses** (crash/logic regression inputs) in a dedicated deterministic regression directory **outside** coverage-minimizing `-merge=1` corpora (merging with `-merge=1` skips crashing inputs or prunes distinct bug triggers that share coverage). Replay both the committed seed corpus and pinned regression witnesses deterministically on CI while keeping unbounded fuzz loops opt-in.

## 5. Stack Delegation and Fallback

- Load the matching stack pack for idiomatic PBT and fuzz harnesses if installed: `stack-typescript`'s `references/testing-and-perf.md`, `stack-python`'s `references/testing-and-perf.md`, `stack-go`'s `references/testing-and-perf.md`, `stack-rust`'s `references/testing-and-perf.md`, or `stack-c-cpp`'s `references/testing-and-perf.md`.
- *Standalone fallback:* inspect the repository's existing property or fuzz targets and commit pinned seed/corpus regression cases alongside every new property.
