# Counted-Work Registers, Self-Testing Probes, and Open-Loop Load

Use this reference when preventing N+1 SQL regressions, bounding per-unit work on shared hot paths, governing quality registers, or designing realistic load and recovery tests.

## 1. Deterministic `counted-work` Budgets Over Wall-Clock Timers

Wall-clock latency assertions fluctuate `2x`–`10x` across developer laptops and noisy shared CI runners, forcing wide tolerances that miss real `O(N)` regressions. On shared hot paths, assert **deterministic counted work** instead:

- **When to enforce:** Any shared request, job, sync, or rendering path processing `N >= 3` domain units (items, tenants, rows, records, files) where per-unit work could regress into an N+1 loop.
- **What to count:**
  - Database round-trips / SQL queries executed (and query prepares or transaction count).
  - Config reads, schema compilations, parser/serializer invocations, or template renders.
  - External RPC/HTTP calls or queue publishes.
  - Deterministic memory allocations or emitted spans per batch (`N` vs `2N` slope check verifying constant `O(1)` vs linear `O(N)` growth).
- **Slope test over single-point magic numbers:** Measure at `N = 3` and `N = 10` (or `N = 20`) to verify the per-unit slope directly (`delta_queries === 0` for batched queries, or `<= k` per unit with explicit justification) rather than hardcoding fragile absolute numbers.

## 2. Quality Register and Ratchet Governance

When a repository maintains a Quality register (do not invent one unprompted in a bare repository without an active shared-path need):

- **Register entry contract:** Record exact path/operation name, counted metric, unit dimension (`N`), enforced upper bound (constant + slope), and the automated test enforcing it.
- **Silent tightening:** When an optimization reduces counted work (for example, collapsing 6 SQL queries to 3), tighten the enforced limit in the same commit without extra ceremony.
- **Owner-approved loosening:** Increasing any enforced limit requires an explicit `Quality-change:` commit trailer explaining the workload change and owner sign-off.
- **Expiring waivers (`<= 90 days`):** Temporary exceptions must carry an owner, tracking issue, and calendar expiry date (`<= 90 days`) enforced by a fast test so temporary bumps cannot fossilize.

## 3. Mandatory `+1` Self-Testing Fault Probe

A counted-work assertion that is wired to the wrong connection pool, tracer, or mock client silently reports `0` and always passes. Prove every new counter catches real regressions before trusting green:

1. Inject **one extra unit of work** (`+1` query, `+1` parse, or `+1` RPC call) on the guarded path — either via a dedicated negative self-test of the counter harness or a temporary local fault check.
2. Confirm the counter increments by `+1` and trips the budget assertion (`exit 1`).
3. Remove the injected fault (keeping the counter self-test permanent) and re-run through `scripts/harness-gate.mjs` to confirm clean green (`executedTests >= 1`).

## 4. The Four `counted-work` Blind Spots

Counting operations catches N+1 loops deterministically, but **four real performance defects hide inside a single counted operation**:

1. **Algorithmic and regex CPU blowups:** A single call can still burn seconds via `O(N^2)` scans or catastrophic regex backtracking (ReDoS). Bound worst-case input sizes and test adversarial inputs on parsers/matchers.
2. **Lock and row contention:** One SQL statement can stall behind table locks, unindexed foreign-key scans, or hot-row contention. Verify execution plans (`EXPLAIN` / buffers) and test concurrent writers under realistic lock timeouts.
3. **Unbounded payload or row volume:** One `SELECT` returning 100,000 unpaginated rows or a 50 MiB JSON blob passes a `queries <= 1` check while blowing memory and network budgets. Bound rows returned and response payload bytes alongside query count.
4. **Downstream retry and fan-out amplification:** One logical request that triggers unbounded background fan-out or synchronized retry storms degrades cluster stability even when the synchronous handler executes constant work.

## 5. Open-Loop Load and Metastability Recovery Testing

When validating throughput, tail latency, or overload behavior beyond unit counted-work:

- **Use open-loop arrival generators:** Closed-loop generators (fixed virtual users waiting for each response before sending the next) suffer from **Coordinated Omission** — they slow down when the server stalls, hiding severe tail latency spikes. Drive constant arrival rates (open-loop) and treat dropped generator iterations as test failures.
- **Probe saturation cliffs and recovery hysteresis:** Systems often stay degraded after a brief overload spike due to retry storms or exhausted pools (metastability). Drive traffic past saturation briefly, return arrival rate to normal baseline, and verify latency and error rate actually recover within the SLO window.
- **Never run heavy load loops unsolicited (`Law T8`):** Execute load or soak runs only when explicitly requested or in dedicated non-PR environments, announcing target rate, duration, and ETA first.
