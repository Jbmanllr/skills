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
- **Slope & piecewise batch-boundary probes (over single-point magic numbers):** Measure across two distinct cardinalities (`N1` vs `N2`, e.g., `N1 = 1` vs `N2 = 3` or `N1 = 3` vs `N2 = 20`) AND explicitly handle **piecewise batched query functions** such as `Q(N) = 1 + ceil(N / B)` (where `B` is the chunking, `IN (...)` batch, or pagination size). Comparing only `N1, N2 <= B` hides chunking bugs inside a flat plateau, while comparing a single point across `B` can look linear. Probe **`B - 1`, `B`, and `B + 1`** alongside `N1`/`N2` to verify `Q(B) === Q(B - 1)` and `Q(B + 1) === Q(B) + 1` (confirming clean step increments of `1` per batch rather than linear `O(N)` growth or `B`-sized spikes). Assert the exact step/slope model directly rather than hardcoding fragile single-point numbers.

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

- **Route open-loop vs. closed-loop strictly by arrival causality (Schroeder et al., NSDI '06):** Naive closed-loop generators (fixed virtual users waiting for each response before sending the next) suffer from **Coordinated Omission** on exogenous traffic — they throttle themselves when the server stalls, hiding severe tail-latency spikes. Choose the arrival model strictly by **whether new request arrivals depend on prior response completion** (never by arbitrary request-count rules of thumb):
  - **Open-loop (exogenous arrivals):** Use whenever new requests arrive independently of prior response completions (independent end users, webhooks, queue/event ingest, bursts where server stalls do not hold back incoming demand) so offered arrival rate stays independent of SUT stalls.
  - **Closed-loop / partly-open (endogenous feedback):** Use ONLY when a finite population of active workers or interactive sessions genuinely blocks waiting for each response before issuing the next request; for partly-open workloads, combine exogenous session arrivals with calibrated intra-session sequential think-time/backpressure.
- **Two-clock latency identity, Little's Law boundary & conservative VU heuristic:**
  - Record scheduled arrival time `a`, actual send/start time `s`, and response finish time `f`, preserving the **two-clock identity** `f - a = (s - a) + (f - s)` (total user-experienced latency equals client/generator queueing delay `(s - a)` plus service/wire time `(f - s)`).
  - **Little's Law governs steady-state means (`L_mean = lambda * W_mean`), NOT worst-case tails:** Provisioning **`maxVUs >= lambda * W_max`** (peak arrival rate `lambda` times worst-case response/timeout window `W_max`, plus headroom) is a **conservative burst/tail provisioning heuristic extending Little's Law** so latency spikes do not prematurely exhaust virtual users and silently turn an open-loop test into a throttled closed-loop run.
- **HdrHistogram & JIT/warmup discipline:** Exclude cold JIT compilation, connection-pool priming, and cache-warmup ramps from steady-state measurements (measuring cold-start behavior separately when relevant), and record schedule-relative `f - a` latencies in high-dynamic-range, coordinated-omission-aware histograms (**HdrHistogram** — never average pre-computed percentiles like `p99` across workers).
- **Treat `dropped_iterations > 0` as inconclusive at target rate (NEVER blindly green or single-cause):** When an open-loop generator reports `dropped_iterations > 0` (or `unsent_dropped_iterations > 0` / VU exhaustion), mark the run **`inconclusive at target rate` — investigate BOTH generator saturation AND a slow SUT exhausting virtual users** (matching `ops-readiness`'s `references/overload-and-metastability.md`).
- **Authorized non-PR overload & recovery-hysteresis drills (`Law T8`):** Systems often stay degraded after a brief overload spike due to retry storms or exhausted pools (metastability). Drive traffic past saturation briefly, return arrival rate to normal baseline, and verify timely logical goodput and `f - a` tail latency recover within the SLO window. Never run heavy load, saturation, or soak drills unsolicited or on PR CI: require explicit authorization (`H1`-authorized non-PR/staging environment per `ops-readiness`'s `references/overload-and-metastability.md`), announce workload mix, target rate, trigger duration, observation horizon, and ETA first, and tag unexecuted saturation/recovery claims **`UNVERIFIED_RUNTIME`**.
