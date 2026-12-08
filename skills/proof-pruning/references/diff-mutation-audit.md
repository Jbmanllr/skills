# Diff-Scoped Mutation Auditing and Contract Preservation

Use this reference when proving whether a candidate test deletion has zero unique defect-killing power, or when running a periodic non-blocking mutation audit to expose weak oracles that line coverage hides.

## 1. Symmetric Evidence: Coverage vs. Diff-Scoped Mutation

Neither coverage nor raw mutation score is magic on its own — treat them as complementary signals with known empirical limits:

- **Suite-size confounding affects both metrics:** Controlled studies show that once test-suite size is controlled, *both* statement/branch coverage and raw mutation score drop to weak correlation with real fault detection (`0.05–0.20`, Papadakis et al., ICSE 2018).
- **Coverage guides discovery up to saturation:** Structural coverage remains a useful low-cost compass while exploring untested branches, until coverage saturates (Chen et al., ASE 2020).
- **High relative strong mutation adds oracle power; weak mutation does not:** Pushing strong mutation adequacy into the **relative top `5%` band** on CoREBench adds roughly `+12–13 pp` fault detection over coverage alone (Chekam et al., ICSE 2017) because strong mutants verify state-propagating assertions, not mere execution (this is a relative top-`5%` adequacy band on CoREBench, not a universal `80%–90%` score threshold). By contrast, **weak mutation** (infection-only, without error propagation to an assertion) yields essentially null fault-detection gain over coverage alone.
- **Score-inflation & scope caveats:** Raw mutation scores suffer **`91%–98.8%` redundant-mutant inflation** unless subsumption/deduplication filtering is applied, and **small-diff denominators are unstable** (percentage swings on a handful of changed-line mutants are noisy — inspect absolute mutant counts and individual survivors rather than raw percentages).

Whole-repo mutation on every PR is too slow and noisy — bound cost with two scoped modes:

- **Targeted pruning proof (on-demand):** Mutate ONLY the specific production owner branches exercised by a borderline or lookalike `C`/`D` candidate to test whether the candidate holds any **unique mutant kill**.
- **Periodic diff-scoped audit (non-blocking):** Run mutation on recently changed lines/files (weekly or on high-risk diffs such as billing, authz, parsing, and state machines) as an advisory signal — never as a brittle blocking percentage gate on every PR. Apply **Trivial Compiler Equivalence (TCE)** pre-filtering where supported (**compiled-only scope**: TCE applies to compiled languages with deterministic optimizing compilers, not interpreted JS/Python) to discard compiled-identical equivalent/duplicate mutants automatically, and cap human review at `1` mutant/line and `<= 7` mutants/file to keep survivor economics bounded.

## 2. Unique-Kill Proof and Subsumption Limits

Two tests with nearly identical syntax frequently guard disjoint domain contracts. Textual similarity fails here; mutant killing provides an objective syntactic check, subject to explicit uncoupled-fault limits.

### Monotonic Keeper-Set & Cumulative Subsumption (Necessary, Not Sufficient)

Over a fixed set of non-equivalent, non-compile-error strong mutants for a production owner (excluding ambiguous harness/environmental timeouts while **preserving deterministic termination/livelock timeout kills** — see below), let `Kills(t)` be the set of mutants killed by test `t` and let $S_{\text{keep}}$ be the surviving keeper set.

1. **Monotonic Keeper-Set Invariant (no non-additive parallel subsumption):** Restrict $S_{\text{keep}}$ strictly to **already-committed `R`-only keepers disjoint from all `C`/`D` candidates across every lane** ($S_{\text{keep}} \cap (C \cup D) = \emptyset$). Never allow two mutually redundant `D` candidates (within a lane or across parallel lanes) to cite each other as keepers and jointly eliminate all coverage.
2. **Nonempty reached eligible mutant requirement:** Before crediting zero-unique-kill evidence for any candidate $T$, verify that $T$ **reaches `>= 1` eligible non-equivalent mutant** on its production owner. Zero reached eligible mutants (`0 / 0`) is vacuous (**inconclusive**, not proof of safe deletion) and requires manual contract/reachability audit.
3. **Deterministic termination/livelock kills vs. ambiguous harness timeouts:** Exclude ambiguous environmental timeouts (host load, network stall), **but preserve deterministic termination/livelock timeout kills** (mutants that break loop exit bounds, retry caps, or state-machine progress and are reliably caught by bounded-step/timeout guards) as real kills so pruning never deletes the sole non-termination proof.
4. **Cumulative batch subsumption check:** Verify zero unique kills not only per candidate ($\mathrm{Kills}(T) \setminus \bigcup_{k \in S_{\text{keep}}} \mathrm{Kills}(k) = \emptyset$) but **cumulatively over the entire deletion batch $D$ against the final post-cutover keeper set $S_{\text{keep}}$**:

$$\left(\bigcup_{T \in D} \mathrm{Kills}(T)\right) \setminus \left(\bigcup_{k \in S_{\text{keep}}} \mathrm{Kills}(k)\right) = \emptyset$$

5. **Keeper Dominance Invariant:** Even when cumulative syntactic subsumption holds, a keeper $k \in S_{\text{keep}}$ dominates candidate $T$ only if $k$:
   - Runs in an **equal-or-earlier blocking CI tier** (never let a nightly, manual, quarantined, or non-blocking E2E suite subsume a PR-blocking fast test);
   - Is **at least as deterministic** as $T$ (never let a flaky/probabilistic test subsume a deterministic contract guard);
   - Preserves **inner-loop fault localization** for pure algorithmic cores (parsers, pricing/rounding engines, crypto/state-machine kernels) where losing a focused unit oracle would slow debugging behind coarse integration failures.

Cumulative zero-unique-kill subsumption is **necessary for syntactic subsumption, NEVER sufficient** to certify safe deletion on its own. In Just et al. (FSE 2014, Defects4J), **`95/357` (`~27%`)** of real faults were uncoupled from generated mutants, and **`63/357` (`~18%`)** lacked any matching mutation operator (a distinct operator-coverage subset of the uncoupled faults). Before deleting any candidate that passes the syntactic zero-unique-kill check, verify surviving keepers in $S_{\text{keep}}$ still cover uncoupled defect classes:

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

- **Safe fault seeding and restoration:** Apply manual or scripted mutations — and **always run in-place mutators** (mutation engines that overwrite source files directly on disk) — inside an **isolated temporary copy or disposable `git worktree`**, OR (for single-line manual probes only) capture a **pre-mutation content snapshot** (exact bytes/hash) of each touched file and restore byte-for-byte against that snapshot immediately after observing the kill. Never run in-place mutators directly in an active checkout (an interrupted run corrupts working files and caches), never use destructive resets, and clear incremental test caches so cached passes never mask a mutant.
- **Stack-specific mutation tools:** Load the matching stack pack when installed — `stack-typescript`'s `references/testing-and-perf.md`, `stack-web-ui`'s `references/testing-and-perf.md`, `stack-python`'s `references/testing-and-perf.md`, `stack-go`'s `references/testing-and-perf.md`, `stack-rust`'s `references/testing-and-perf.md`, or `stack-c-cpp`'s `references/testing-and-perf.md`. *Standalone fallback:* seed targeted single-line mutants on the production owner branch in an isolated copy and verify the keeper turns red before cleaning up.
