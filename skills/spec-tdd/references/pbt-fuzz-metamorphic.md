# Property-Based, Combinatorial, Metamorphic, and Fuzz Oracles

Use this reference when example-based unit tests leave large input spaces uncovered (parsers, encoders, pricing/rounding engines, schedulers, state machines, query builders, or policy evaluators).

## 1. Property-Based Testing (PBT) Ladder

Prefer properties that state a domain law independently of the implementation. Select from the strongest applicable rung:

1. **Round-trip / Invertibility:** `decode(encode(x)) === x` (canonical serialization, compression, URL/query codecs, pagination cursors).
2. **Differential / Reference Model:** Compare an optimized or stateful implementation against a tiny, obviously correct model (for example, comparing a lock-free cache or B-tree against a plain map across random operation sequences).
3. **Algebraic Invariants:** Idempotence (`f(f(x)) === f(x)`), commutativity, associativity, monotonicity, conservation laws (ledger debits equal credits, zero minor units created or destroyed).
4. **Metamorphic Relations:** When exact outputs are expensive to compute independently, check how outputs transform under controlled input transforms (scaling quantities, permuting independent records, inserting no-op filters, Equivalence Modulo Inputs on dead branches).
5. **Postcondition + No-Crash:** Output satisfies structural schema, sortedness, bounds, and never panics or leaks internal errors on arbitrary valid inputs.

## 2. Generator Hygiene and Precondition Measurement

Naive filtering (`assume()`, `fc.pre()`, `prop_assume!()`) silently discards inputs and causes vacuous green suites when the generator rarely satisfies the guard:

- **Construct valid inputs directly:** Build domain generators by composition (such as generating a valid start date and positive duration instead of generating two dates and filtering `end > start`).
- **Measure and cap discards:** Whenever a precondition filter is unavoidable, record label/event distribution and enforce an explicit skip/reject budget (`maxSkipsPerRun`, rejection caps, or distribution assertions) so excessive discards fail loudly. Run `node scripts/weak-assert-scan.mjs --files <paths...>` to flag unmeasured preconditions.
- **Pin every discovered counterexample:** Whenever shrinking finds a failing input, commit it permanently as an explicit deterministic regression seed or example (`@example`, corpus file in `testdata/fuzz/`, or table row) so future CI runs never rely on random luck to re-discover it.

## 3. Combinatorial (`t-way`) Testing

For configuration matrices, feature flags, currency/locale/tax combinations, and multi-parameter APIs:

- Use **pairwise (`2-way`)** or **`3-way`** covering arrays instead of hand-picking 2 happy paths or blowing up to a full Cartesian product. Empirical fault studies show pairwise/3-way matrices catch the vast majority of multi-factor interaction bugs with a small deterministic table.
- Explicitly include **boundary values** for every dimension (zero, negative, `MAX_SAFE_INTEGER`, empty string, non-ASCII/RTL, zero-decimal currency, leap day, DST transition) alongside valid partitions.

## 4. Fuzzing and Resource-Exhaustion Oracles

Fuzzing without an oracle misses logic and complexity bugs — pair every fuzz harness with concrete assertions:

- **Grammar- and schema-aware fuzzing:** Feed structured grammars or OpenAPI/JSON schemas to reach deep parser and business-logic branches rather than stalling at syntax rejection.
- **Explicit CPU/memory/depth bounds:** Pure crash fuzzing misses algorithmic complexity DoS (catastrophic regex backtracking, quadratic decompression, unbounded recursion). Assert bounded step counts, allocation budgets, or input-to-work ratio ceilings inside the harness.
- **Differential fuzzing for refactors:** Feed identical generated inputs into the baseline implementation and candidate implementation to expose silent semantic divergence that example suites miss.
- **Corpus hygiene:** Commit minimal deduplicated crash/edge inputs to the repository's fuzz corpus directory and replay the committed corpus deterministically on every CI run (keep unbounded time-boxed fuzz loops opt-in and off the default PR gate).

## 5. Stack Delegation and Fallback

- Load the matching stack pack for idiomatic PBT and fuzz harnesses if installed: `stack-typescript`'s `references/testing-and-perf.md`, `stack-python`'s `references/testing-and-perf.md`, `stack-go`'s `references/testing-and-perf.md`, `stack-rust`'s `references/testing-and-perf.md`, or `stack-c-cpp`'s `references/testing-and-perf.md`.
- *Standalone fallback:* inspect the repository's existing property or fuzz targets and commit pinned seed/corpus regression cases alongside every new property.
