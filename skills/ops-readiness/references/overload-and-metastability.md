# Overload Control, Metastability & Disjoint Open-Loop Recovery Verification

Use this reference when designing or auditing production overload defenses, retry/deadline budgets, queue bounds, load shedding, or saturation tests. Static code inspection identifies structural feedback loops but NEVER proves live saturation cliffs or recovery — mark unproven runtime behavior `UNVERIFIED_RUNTIME`.

## 1. Metastability Physics & Why Static RPS Caps Can Fail

In a stable system, removing a brief overload trigger restores nominal latency and goodput. In a **metastable** system, a transient trigger (traffic burst, dependency slowdown, cache eviction, bad rollout) activates a self-sustaining feedback loop that traps the system in a collapsed, low-goodput equilibrium *even after offered load returns to nominal* until operators shed load or drain/restart the fleet.

- **Sharp recovery cliffs:** Capacity margins can drop discontinuously. For example, in Huang et al.'s (OSDI '22) MongoDB experiment, a 10-second **78% reduction in available primary CPU capacity** recovered cleanly, whereas an **80% reduction in available CPU capacity** pushed the system into metastable collapse (illustrating sharp available-capacity cliffs, NOT a universal 80% CPU-utilization threshold).
- **Limits of static RPS limits:** While a static cap can suffice under tightly bounded, uniform demand and cost, effective capacity normally shifts with request cost, payload size, cache hit rate, lock contention, and downstream latency — so a fixed RPS ceiling either rejects healthy traffic or fails to prevent collapse when per-request cost spikes.

## 2. Structured Review Prompts: 9 Metastable Sustaining Loops

In Huang et al.'s (OSDI '22) study of **22 metastable incidents across 11 organizations** (21 public incident reports plus 1 internal case), retry amplification was the most frequent sustaining mechanism in the studied sample. Use these 9 prompts (a structured review checklist, not an exhaustive taxonomy) across client, edge proxy, service, async worker, and datastore boundaries:

1. **Unbudgeted retry storms:** Timeouts trigger stacked retries across `n` hops (up to `3^n` attempts at 3 attempts / 2 retries per layer, or `4^n` at 3 retries per layer), multiplying load exactly when capacity shrinks.
2. **Thundering-herd reconnects & connection churn:** Dropped sockets or synchronized TTL expiries trigger simultaneous TCP/TLS handshakes and auth lookups that exhaust CPU before request handling.
3. **Cache stampede & cold-cache eviction collapse:** Cache flush, node restart, or aligned TTL expiry forwards a wave of expensive misses to the backing datastore, causing further evictions and timeouts.
4. **Queue backlog & Head-of-Line (HoL) zombie work:** Deep FIFO queues spend capacity serving requests whose upstream caller already timed out, yielding high utilization and near-zero timely goodput.
5. **Slow-error & exception-path amplification:** Failure branches that serialize verbose bodies, capture full stack traces, or call slow fallback endpoints consume more resources than happy paths.
6. **Lock, thread-pool, & connection-pool exhaustion:** Slow tail requests hold scarce DB connections, mutexes, or worker threads, starving unrelated fast endpoints and health probes.
7. **GC & memory-pressure thrashing:** Growing in-flight request buffers promote short-lived objects into old-generation heap, lengthening GC pauses and growing queues further.
8. **Aggressive health-check cascades & Gray Failure:** Overly aggressive liveness probes can kill slow-but-functioning instances and topple the remaining fleet; separately check for **Gray Failure** (differential observability where health probes / control plane disagree with data-plane / user observers on component health — a synchronized liveness cascade alone does not establish gray failure).
9. **Autoscaler & recovery-herd lag:** Slow replica startup, cold JIT/cache warm-up, or simultaneous shard rebalancing injects extra work at the peak of saturation.

## 3. Structural Overload Controls (Calibrated Policies, Not Rigid Magic Numbers)

Verify four control properties across applicable network and queue boundaries, accepting equivalent controls backed by measured headroom and timely goodput:

1. **Bounded retries + backoff + jitter:**
   - Bound aggregate incremental retry work with a token bucket, rolling retry ratio (for example, a `<= 10%` retry budget as a starting policy — always stating **denominator, window, refill basis, and per-request cap** so an uncapped refill bucket cannot sustain retries indefinitely), or circuit breaker. Accept approved local thresholds backed by measured headroom.
   - Retry **only operations safe to replay** (idempotent or deduplicated at the effect owner) at a **single** designated retry layer with exponential backoff and full jitter.
2. **Remaining deadline propagation & cancellation:**
   - Propagate the **remaining caller deadline** and cancellation across every hop and check remaining budget **before** starting each attempt or backoff — skipping or truncating further attempts when remaining budget is insufficient (do NOT reject a valid caller whose overall deadline is shorter than `attempt_cap * max_attempts` when it strictly enforces its remaining deadline!). Forbid infinite/unbounded connect, read, and database timeouts.
3. **Bounded queues sized to local workload:**
   - Queue depth can govern recovery bifurcation (in Isaacs et al., HotOS '25, one modeled/simulated service recovered cleanly at `qsize ~ 35` but remained trapped in collapse at `qsize ~ 150` — model-specific illustrations, NOT universal queue constants).
   - Cap every in-memory queue and worker pool explicitly and calibrate limits locally. Apply LIFO, CoDel queue-delay dropping, or fast `429`/`503` shedding with jittered `Retry-After` only where ordering, fairness, and durability guarantees permit (e.g., avoid LIFO on durable FIFO queues where old jobs would starve).
4. **Adaptive concurrency & priority load shedding:**
   - Where workload cost varies, pair adaptive concurrency limits (Little's Law / AIMD / Vegas / PID) with **request-priority tiers** (shed batch, analytics, and low-priority work first; isolate health, auth, control-plane, and rollback paths behind dedicated bulkheads).
   - Protect expensive cache misses with single-flight coalescing, jittered TTLs, and stale-while-revalidate where staleness is permitted.

*(For read-only static inspection of lock/timeout seams, load `evidence-review`'s `references/lens-l1-l2-systems.md` if installed; otherwise inspect client, pool, and server timeout configs directly.)*

## 4. Disjoint Open-Loop Load Reconciliation & Recovery-Hysteresis Probe

Never rely on closed-loop load benchmarks or static estimates to certify overload behavior:

- **Open-loop arrival generation with strictly disjoint counters per boundary (eliminating Coordinated Omission):** Closed-loop virtual users throttle themselves when the server stalls, masking tail latency. Use an open-loop constant-arrival-rate generator (e.g., `k6` constant-arrival-rate) and reconcile **disjoint counters separately at each boundary** (NEVER add server-rejected attempts onto generator-started counts!):
  ```text
  Generator boundary: scheduled_iterations == started_iterations + unsent_dropped_iterations
  Wire attempt boundary: emitted_attempts == admitted_served + admitted_errored + server_rejected + transport_failed + in_flight_at_cutoff
  Logical user boundary: unique_logical_ops == timely_logical_successes + late_or_failed_or_shed_ops
  ```
  Report achieved arrival rate and generator VU headroom. Treat `unsent_dropped_iterations > 0` (or exhausted VUs) as **inconclusive at target rate** — investigate BOTH generator saturation AND a slow SUT exhausting virtual users.
- **Post-saturation recovery-hysteresis probe (`UNVERIFIED_RUNTIME`):** Mark all static saturation and failover conclusions **`UNVERIFIED_RUNTIME`** until an `H1`-authorized staging drill runs with pre-declared workload mix, trigger duration, recovery tolerance, and observation horizon:
  1. **Nominal baseline:** Run steady open-loop traffic at expected peak nominal rate; record timely logical goodput, p99 latency, error/shed ratio, and queue depth.
  2. **Pulsed saturation:** Push arrival rate above saturation long enough to trigger shedding, retries, and pool pressure.
  3. **Return to nominal:** Drop offered rate back to exact Phase-1 nominal rate (without restarting pods or manually flushing caches).
  4. **Recovery & mechanism check:** Verify timely logical goodput and p99 latency return within baseline tolerance before the pre-declared observation horizon expires. Failure to recover fails the recovery objective; diagnose **metastability** specifically only after tracing a sustaining feedback loop or running a discriminating intervention (distinguishing slow finite backlog drainage from a self-sustaining loop).

For deterministic `counted-work` registers and load-harness wiring, load `harness-gating`'s `references/counted-work-and-load.md` if installed; otherwise configure an open-loop staging harness directly.

## Done When

1. All 9 sustaining-loop prompts are audited across client, service, and datastore boundaries with verbatim `file:line` or config anchors.
2. Bounded retries (with denominator/window/refill basis), remaining-deadline enforcement, locally calibrated bounded queues, and priority shedding/bulkhead controls are verified or logged as `High`/`Blocking` gaps.
3. Live saturation capacity and post-overload recovery are either proven via disjoint open-loop reconciliation receipts (`scheduled == started + unsent_dropped`; mutually exclusive wire-attempt and logical-outcome buckets) or explicitly marked `UNVERIFIED_RUNTIME` with an `H1` staging probe.
