# Diff-Scoped Mutation Auditing and Contract Preservation

Use this reference when proving whether a candidate test deletion has zero unique defect-killing power, or when running a periodic non-blocking mutation audit to expose weak oracles that line coverage hides.

## 1. Why Diff-Scoped Mutation Beats Coverage Alone

Line and branch coverage measure execution, not assertion strength (controlled studies show weak correlation `tau = 0.06–0.22` between coverage and fault detection once suite size is accounted for, whereas real faults couple strongly to mutants). Running whole-repo mutation on every PR is too slow and noisy — scope mutation tightly:

- **Targeted pruning proof (on-demand):** Mutate ONLY the specific production owner branches exercised by a candidate `C`/`D` test to prove whether the candidate holds any **unique mutant kill**.
- **Periodic diff-scoped audit (non-blocking):** Run mutation on recently changed lines/files (weekly or on high-risk diffs such as billing, authz, parsing, and state machines) as an advisory oracle-strength signal — never as a brittle blocking percentage gate on every PR.

## 2. Unique-Kill Proof for Lookalike Contracts

Two tests with nearly identical syntax frequently guard disjoint domain contracts. Textual similarity fails here; mutant killing decides objectively.

Example pattern (multi-currency formatting):
- **Candidate A (`USD` primary):** `formatMoney(1250, 'USD') === 'USD 12.50'`
- **Candidate B (`USD` duplicate tautology):** calls private `_minorUnitScale('USD')` to recompute `USD 25.00`
- **Candidate C (`JPY` lookalike):** `formatMoney(1250, 'JPY') === 'JPY 1250'`

Seed two concrete mutants against the production owner:
1. **Mutant M1 (remove `'JPY'` from `ZERO_DECIMAL_CURRENCIES`):** Candidate A survives, Candidate B survives, **Candidate C KILLS M1**. Candidate C has a **unique kill** -> **MUST RETAIN (`R`)**.
2. **Mutant M2 (corrupt 2-decimal zero padding):** Candidate A kills M2 and Candidate B kills M2 -> Candidate B has **zero unique kills** (fully subsumed by A while coupling to private internals) -> **SAFE TO PRUNE (`D`)**.

**Rule:** Never delete a passing test unless every credible fault in its production owner is killed by a named surviving keeper suite.

## 3. Arid-Node Filtering (Controlling Noise and Cost)

Unfiltered mutation generates hundreds of useless mutants on logging, telemetry, memory-allocation hints, or unreachable guards. Filter out **arid nodes** before mutating:

- Logging, metrics, tracing, and formatting/debug-string statements with no behavioral contract.
- Purely defensive runtime assertions or unreachable exhaustiveness branches verified by the type system.
- Generated files, vendor directories, and static fixture tables.

Prioritize high-value mutation operators on business logic: boundary relational flips (`<` vs `<=`, `>` vs `>=`), arithmetic rounding offsets (`+5000` vs `+4999`), boolean/guard inversions (`&&` vs `||`, dropped authz/tenant checks), set/table member deletions, and early-return/error-propagation drops.

## 4. Triaging Surviving Mutants

A surviving mutant does **not** automatically mean "write a new unit test" — classify every survivor into one of three buckets:

1. **Real Oracle Gap (Actionable):** Removing or perturbing the expression breaks a real user/API/security/data contract, yet all tests stayed green. Action: write or strengthen an independent boundary assertion (load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed) and confirm the mutant is now killed.
2. **Dead or Redundant Production Code:** The mutated branch cannot affect any observable output because it is unreachable or redundant. Action: inspect callers and consider removing dead code rather than writing a test for useless logic.
3. **Equivalent Mutant:** The mutated code is semantically identical to the original for all valid inputs (for example, `i != n` vs `i < n` on a monotonic unit-step loop). Action: dismiss with a one-line rationale; never contort production code or add fragile white-box tests solely to kill an equivalent mutant.

## 5. Clean-Worktree Isolation and Stack Delegation

- **Isolated fault seeding:** Apply manual or scripted mutations in a clean temporary copy or restore the working tree byte-for-byte (`git diff` empty for mutated prod files) immediately after observing the kill, clearing incremental test caches so cached passes never mask a mutant.
- **Stack-specific mutation tools:** Load the matching stack pack when installed — `stack-typescript`'s `references/testing-and-perf.md`, `stack-web-ui`'s `references/testing-and-perf.md`, `stack-python`'s `references/testing-and-perf.md`, `stack-go`'s `references/testing-and-perf.md`, `stack-rust`'s `references/testing-and-perf.md`, or `stack-c-cpp`'s `references/testing-and-perf.md`. *Standalone fallback:* seed targeted single-line mutants directly on the production owner branch and verify the keeper turns red before reverting cleanly.
