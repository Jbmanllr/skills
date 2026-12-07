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
- **Slope test across batching thresholds (over single-point magic numbers):** Measure across two distinct cardinalities (for example `N = 1` vs `N = 3`, or `N = 3` vs `N = 20`) AND probe **above any chunking, batching, or pagination threshold** (`N > batch_size`, e.g., `batch_size + 1`) so secondary batch queries or `IN (...)` splits are actually exercised rather than hidden below small sample sizes. Assert the per-unit slope directly (`delta_queries === 0` for batched queries, or `<= k` per unit with explicit justification) rather than hardcoding fragile absolute numbers.

## 2. Quality Register and Ratchet Governance

When a repository maintains a Quality register (do not invent one unprompted in a bare repository without an active shared-path need):

- **Register entry contract:** Record exact path/operation name, counted metric, unit dimension (`N`), enforced upper bound (constant + slope), and the automated test enforcing it.
- **Silent tightening:** When an optimization reduces counted work (for example, collapsing 6 SQL queries to 3), tighten the enforced limit in the same commit without extra ceremony.
- **Owner-approved loosening:** Increasing any enforced limit requires an explicit `Quality-change:` commit trailer explaining the workload change and owner sign-off.
- **Expiring waivers (`<= 90 days`):** Temporary exceptions must carry an owner, tracking issue, and calendar expiry date (`<= 90 days`) enforced by a fast test so temporary bumps cannot fossilize.

## 3. Mandatory Counter-Sensitivity and Ceiling-Breach Self-Tests

A counted-work assertion that is wired to the wrong connection pool, tracer, or mock client silently reports `0` and always passes — and a single `+1` probe fails to trip a budget gate whenever slack exceeds `1` (for example, baseline `3` queries under a ceiling of `5`). Prove **both** sensitivity and gate enforcement before trusting green:

1. **Verify counter sensitivity separately (`+1` unit):** Inject **one extra real unit of work** (`+1` query, `+1` parse, or `+1` RPC call) on the guarded path in a permanent harness self-test and confirm the counter increments by exact `+1` (proving the hook measures the right driver/pool/tracer).
2. **Prove ceiling-breach enforcement:** Inject enough extra work to breach the actual enforced ceiling (`ceiling - baseline + 1` units, or set a tight test ceiling equal to baseline) and confirm the budget assertion trips (`exit 1`).
3. **Verify clean green under the gate:** Remove any temporary fault (keeping the permanent counter self-test) and run through `node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --cmd "<test-cmd>" --min-tests 1` to confirm clean green (`executedTests >= 1`).

## 4. The Four `counted-work` Blind Spots

Counting operations catches N+1 loops deterministically, but **four real performance defects hide inside a single counted operation**:

1. **Algorithmic and regex CPU blowups:** A single call can still burn seconds via `O(N^2)` scans or catastrophic regex backtracking (ReDoS). Bound worst-case input sizes and test adversarial inputs on parsers/matchers.
2. **Lock and row contention:** One SQL statement can stall behind table locks, unindexed foreign-key scans, or hot-row contention. Verify execution plans (`EXPLAIN` / buffers) and test concurrent writers under realistic lock timeouts.
3. **Unbounded payload or row volume:** One `SELECT` returning 100,000 unpaginated rows or a 50 MiB JSON blob passes a `queries <= 1` check while blowing memory and network budgets. Bound rows returned and response payload bytes alongside query count.
4. **Downstream retry and fan-out amplification:** One logical request that triggers unbounded background fan-out or synchronized retry storms degrades cluster stability even when the synchronous handler executes constant work.

## 5. Open-Loop vs. Closed-Loop Load and Metastability Recovery Testing

When validating throughput, tail latency, or overload behavior beyond unit counted-work:

- **Match loop model to real traffic (Schroeder et al., NSDI '06 crossover):** Naive closed-loop generators (fixed virtual users waiting for each response before sending the next) suffer from **Coordinated Omission** on exogenous traffic — they slow down when the server stalls, hiding severe tail-latency spikes. Choose the arrival model from the workload's actual session depth:
  - **Exogenous / short-session workloads (`<= 5` requests per session):** Drive **open-loop** constant-arrival-rate generators so arrival rate stays independent of SUT stalls.
  - **Interactive long sessions (`>= 10` sequential requests per user session with think-time):** Model real client backpressure with partly-open or closed session generators calibrated to the observed session distribution rather than assuming pure open-loop arrivals.
- **Two-clock latency identity & Little's Law VU sizing:**
  - Record scheduled arrival time `a`, actual send/start time `s`, and response finish time `f`, preserving the **two-clock identity** `f - a = (s - a) + (f - s)` (total user-experienced latency equals client/generator queueing delay `(s - a)` plus service/wire time `(f - s)`).
  - Size open-loop virtual-user pools via **Little's Law**: provision **`maxVUs >= lambda * W_max`** (peak arrival rate `lambda` times worst-case response/timeout window `W_max`, plus headroom) so VU ceilings do not throttle offered rate prematurely.
- **Treat `dropped_iterations > 0` as inconclusive at target rate (NEVER blindly green or single-cause):** When an open-loop generator reports `dropped_iterations > 0` (or `unsent_dropped_iterations > 0` / VU exhaustion), mark the run **`inconclusive at target rate` — investigate BOTH generator saturation AND a slow SUT exhausting virtual users** (matching `ops-readiness`'s `references/overload-and-metastability.md`).
- **Probe saturation cliffs and recovery hysteresis:** Systems often stay degraded after a brief overload spike due to retry storms or exhausted pools (metastability). Drive traffic past saturation briefly, return arrival rate to normal baseline, and verify latency and error rate actually recover within the SLO window. For disjoint boundary counter reconciliation and full `H1`-authorized metastability drills, load `ops-readiness`'s `references/overload-and-metastability.md` if installed.
- **Never run heavy load loops unsolicited (`Law T8`):** Execute load or soak runs only when explicitly requested or in dedicated non-PR environments, announcing target rate, duration, and ETA first.
