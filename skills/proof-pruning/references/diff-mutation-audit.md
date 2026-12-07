# Diff-Scoped Mutation Auditing and Contract Preservation

Use this reference when proving whether a candidate test deletion has zero unique defect-killing power, or when running a periodic non-blocking mutation audit to expose weak oracles that line coverage hides.

## 1. Symmetric Evidence: Coverage vs. Diff-Scoped Mutation

Neither coverage nor raw mutation score is magic on its own — treat them as complementary signals with known empirical limits:

- **Suite-size confounding affects both metrics:** Controlled studies show that once test-suite size is controlled, *both* statement/branch coverage and raw mutation score drop to weak correlation with real fault detection (`0.05–0.20`, Papadakis et al., ICSE 2018).
- **Coverage guides discovery up to saturation:** Structural coverage remains a useful low-cost compass while exploring untested branches, until coverage saturates (Chen et al., TSE 2020).
- **High-threshold strong mutation adds oracle power:** Pushing strong mutation scores into the high band (`>= 80%–90%`) adds roughly `+12–13 pp` fault detection over coverage alone (Chekam et al., ICSE 2017) because mutants verify assertions, not mere execution.

Whole-repo mutation on every PR is too slow and noisy — bound cost with two scoped modes:

- **Targeted pruning proof (on-demand):** Mutate ONLY the specific production owner branches exercised by a borderline or lookalike `C`/`D` candidate to test whether the candidate holds any **unique mutant kill**.
- **Periodic diff-scoped audit (non-blocking):** Run mutation on recently changed lines/files (weekly or on high-risk diffs such as billing, authz, parsing, and state machines) as an advisory signal — never as a brittle blocking percentage gate on every PR. Apply **Trivial Compiler Equivalence (TCE)** pre-filtering where supported to discard compiled-identical equivalent/duplicate mutants automatically, and cap human review at `1` mutant/line and `<= 7` mutants/file to keep survivor economics bounded.

## 2. Unique-Kill Proof and Subsumption Limits

Two tests with nearly identical syntax frequently guard disjoint domain contracts. Textual similarity fails here; mutant killing provides an objective syntactic check, subject to explicit uncoupled-fault limits.

### Formal Necessary Condition (Not Sufficient)

Over a fixed set of non-equivalent, non-timeout, non-compile-error strong mutants for a production owner, let $K(t)$ be the set of mutants killed by test $t$ and $K$ be the surviving keeper set. Zero unique kills by candidate test $T$:

$$K(T) \setminus \bigcup_{k \in K} K(k) = \emptyset$$

is **necessary for syntactic subsumption, NEVER sufficient** to certify safe deletion on its own. Roughly `18%–27%` of real faults are uncoupled from standard syntactic mutants (Just et al., FSE 2014). Before deleting any candidate that passes the syntactic zero-unique-kill check, verify surviving keepers still cover uncoupled defect classes:

- **Concurrency and ordering races:** lock ordering, TOCTOU, retry/idempotency interleavings, and async cancellation.
- **Provider, DB, and RLS fidelity:** query planner/transaction isolation, row-level security policies, external API wire quirks.
- **Runtime and library delegation:** ICU/locale tables, timezone/DST rules, regex/crypto/TLS library behavior.
- **Packaging, ABI, and Hyrum contracts:** exported symbol/header compatibility, bundle resolution, undocumented consumer-relied behavior.
- **Resource and omission bounds:** N+1 counted-work ceilings, memory/file-descriptor leaks, and missing-logic omissions.

### Worked Example (Multi-Currency Formatting)

- **Keeper A (`USD` primary):** `formatMoney(1250, 'USD') === 'USD 12.50'`
- **Candidate B (`USD` duplicate tautology on the same `1250` partition):** calls private `_minorUnitScale('USD')` to recompute `'USD 12.50'` for `formatMoney(1250, 'USD')`
- **Candidate C (`JPY` lookalike):** `formatMoney(1250, 'JPY') === 'JPY 1250'`

Seed two concrete mutants against the production owner:

1. **Mutant M1 (remove `'JPY'` from `ZERO_DECIMAL_CURRENCIES`):** Keeper A survives, Candidate B survives, **Candidate C KILLS M1**. Candidate C holds a **unique kill** -> **MUST RETAIN (`R`)**.
2. **Mutant M2 (corrupt 2-decimal fractional formatting):** Keeper A kills M2 and Candidate B kills M2 -> Candidate B holds **zero unique kills** on the `1250` (`USD 12.50`) partition while coupling to private internals -> **SAFE TO PRUNE (`D`)**.

*(Partition caveat: If Candidate B instead exercised a distinct boundary such as whole-dollar zero-padding `formatMoney(2500, 'USD') === 'USD 25.00'` that Keeper A did not test, port that `.00` boundary case into Keeper A first before pruning B.)*

**Rule:** Never delete a passing test unless every credible fault — both syntactic mutants and uncoupled defect classes — in its production owner is covered by a named surviving keeper suite (or explicitly proved obsolete).

## 3. Arid-Node Filtering (Controlling Noise and Cost)

Unfiltered mutation generates noise on non-behavioral statements. Filter out **arid nodes** before mutating, with two strict exclusions:

- **Non-contractual logging, metrics, tracing, and debug strings:** Skip *only* when not part of an observable contract; **reopen** logging/telemetry nodes whenever audit logs, PII redaction, billing meters, or structured telemetry emission are specified contracts.
- **Unreachable exhaustiveness branches strictly proven by a sound static type system:** Skip *only* internal unreachable branches; **never treat runtime trust boundaries as arid** in erased or dynamic type systems (TypeScript JSON/HTTP/IPC decoders, Python/JS external payload validation, or FFI/deserialization boundary guards).
- **Generated files, vendor directories, and static fixture tables.**

Prioritize high-value mutation operators on business logic: boundary relational flips (`<` vs `<=`, `>` vs `>=`), arithmetic rounding offsets (`+5000` vs `+4999`), boolean/guard inversions (`&&` vs `||`, dropped authz/tenant checks), set/table member deletions, and early-return/error-propagation drops.

## 4. Triaging Surviving Mutants

A surviving mutant does **not** automatically mean "write a new unit test." Classify every survivor into one of **four** explicit buckets (separating *Proven Equivalent* from *Unresolved*):

1. **Real Oracle Gap (Actionable):** Removing or perturbing the expression breaks a real user, API, security, or data contract while tests stayed green. *Action:* add or strengthen an independent boundary assertion (load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed) and confirm the mutant turns red.
2. **Dead or Redundant Production Code:** The mutated branch cannot affect any observable output because it is unreachable or redundant. *Action:* inspect callers and consider deleting dead code rather than writing filler tests.
3. **Proven Equivalent vs. Unresolved:**
   - **Proven Equivalent:** Semantically identical to the original for all valid inputs (verified via TCE or explicit invariant proof, e.g., `i != n` vs `i < n` on a monotonic unit-step loop). *Action:* dismiss with a one-line proof; never distort production code or add fragile white-box tests to kill it.
   - **Unresolved:** Equivalence cannot be proven or refuted within the review budget. *Action:* record explicitly as `unresolved` rather than mislabeling it as proven equivalent.
4. **Unproductive / Out-of-Budget Killable:** Non-equivalent and technically killable, but affects only non-contractual internals (e.g., an internal pre-allocation capacity hint or non-contractual debug string) whose test maintenance cost outweighs defect risk. *Action:* record a one-line rationale and leave unkilled rather than adding coupled white-box assertions.

## 5. Safe Worktree Isolation and Stack Delegation

- **Safe fault seeding and restoration:** Apply manual or scripted mutations inside an **isolated temporary copy or worktree**, OR capture a **pre-mutation content snapshot** (exact bytes/hash) of each touched file and restore byte-for-byte against that snapshot immediately after observing the kill. Never use destructive resets or assume `git diff` is empty when pre-existing uncommitted work exists. Clear incremental test caches so cached passes never mask a mutant.
- **Stack-specific mutation tools:** Load the matching stack pack when installed — `stack-typescript`'s `references/testing-and-perf.md`, `stack-python`'s `references/testing-and-perf.md`, `stack-go`'s `references/testing-and-perf.md`, `stack-rust`'s `references/testing-and-perf.md`, or `stack-c-cpp`'s `references/testing-and-perf.md`. *Standalone fallback:* seed targeted single-line mutants on the production owner branch in an isolated copy and verify the keeper turns red before cleaning up.
