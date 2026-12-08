# Overload Control, Metastability & Disjoint Open-Loop Recovery Verification

Use this reference when designing or auditing production overload defenses, retry/deadline budgets, adaptive throttling, queue bounds, load shedding, or saturation tests. Static code inspection identifies structural feedback loops but NEVER proves live saturation cliffs or recovery — mark unproven runtime behavior `UNVERIFIED_RUNTIME`.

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
8. **Aggressive health-check cascades & Gray Failure:** Overly aggressive liveness probes kill slow-but-functioning instances and topple the remaining fleet; separately check for **Gray Failure** (differential observability where health probes / control plane disagree with data-plane / user observers on component health — a synchronized liveness cascade alone does not establish gray failure).
9. **Autoscaler & recovery-herd lag:** Slow replica startup, cold JIT/cache warm-up, or simultaneous shard rebalancing injects extra work at saturation peak; conversely, fast load shedding can depress CPU utilization and mask overload from CPU-only autoscalers.

## 3. Structural Overload Controls (Calibrated Policies, Not Rigid Magic Numbers)

Verify four control families across applicable network and queue boundaries, accepting equivalent controls backed by measured headroom and timely goodput:

1. **Bounded retries, non-modal caps, adaptive throttling & hedging:**
   - **Non-modal resource bounds (NOT bare modal circuit breakers):** Bound incremental retry work with a success-refilled token bucket or rolling retry ratio (e.g., `<= 10%` starting policy — always stating **denominator, window, refill basis, and per-request cap**). **Never substitute an unsharded modal error-rate circuit breaker for a retry budget:** coarse modal breakers amplify single-shard faults into `100%` fleet outages, trigger `O(N)` synchronized `HALF_OPEN` probe herds across `N` clients, and oscillate with adaptive concurrency controllers (if a breaker is retained, scope it per-shard/key and require jittered `HALF_OPEN` probing).
   - **Fan-in dilution & success-based refill:** Guard against **per-client bucket fan-in dilution** (`N` independent full client buckets still flood one backend) and retry budgets keyed to `active + pending` (which keep retrying at `0%` goodput instead of scaling with successful completions).
   - **Client-side adaptive throttling & pushback:** Where server rejection CPU approaches serve cost, require client-side adaptive throttling (`P_reject = max(0, (requests - K * accepts) / (requests + 1))`) plus explicit backend `"overloaded; don't retry"` pushback.
   - **Single-layer retries, backoff limits & hedging:** Retry **only replay-safe operations** at a **single** designated layer with exponential backoff and full jitter — remembering that **backoff + jitter spreads bursts but does NOT reduce steady-state offered arrival rate** during sustained open-loop overload (only admission control, throttling, or load shedding cuts steady-state load). Restrict **hedged requests** strictly to uncorrelated tail latency inside the retry budget and suppress hedging during correlated overload.
2. **Remaining deadline propagation & cancellation:**
   - Propagate the **remaining caller deadline** and cancellation across every hop and check remaining budget **before** starting each attempt or backoff — skipping or truncating attempts when remaining budget is insufficient (do NOT reject a valid caller whose overall deadline is shorter than `attempt_cap * max_attempts` when it enforces its remaining deadline!). Forbid infinite default connect, read, and database timeouts.
3. **Bounded queues & RFC-accurate shedding signals:**
   - Queue depth can govern recovery bifurcation (in Isaacs et al., HotOS '25, one modeled/simulated service recovered cleanly at `qsize ~ 35` but remained trapped in collapse at `qsize ~ 150` — model-specific illustrations, NOT universal queue constants).
   - Cap every in-memory queue and worker pool explicitly and calibrate locally. Apply LIFO, CoDel queue-delay dropping, or fast shedding only where ordering, fairness, and durability permit (avoid LIFO on durable FIFO queues where old jobs starve). Distinguish **`429`** (client/tenant quota) from **`503`** (service capacity), noting RFC 9110 §10.2.3 `Retry-After` carries HTTP-date or whole integer seconds (apply client-side or varied integer jitter so retries do not re-synchronize).
4. **Adaptive concurrency, multi-hop cohort coherence & autoscaler alignment:**
   - Pair adaptive concurrency limits (Little's Law / AIMD / Vegas / PID) with **coherent end-to-end priority/cohort shedding** across multi-hop DAGs: uncoordinated random shedding across `K` hops collapses goodput exponentially as `(1 - p)^K` ("subsequent overload") — propagate priority/cohort tags so downstream hops drop the same low-priority cohort as the edge, and isolate health, auth, control-plane, and rollback paths behind dedicated bulkheads.
   - Prevent shedding from masking autoscaling: drive scale-out from concurrency, queue-delay, or shed-rate signals alongside CPU. Protect expensive cache misses with single-flight coalescing, jittered TTLs, and stale-while-revalidate where staleness is permitted.

*(For read-only static inspection of lock/timeout seams, load `evidence-review`'s `references/lens-l1-l2-systems.md` if installed; otherwise inspect client, pool, and server timeout configs directly.)*

## 4. Disjoint Open-Loop Load Reconciliation & Recovery-Hysteresis Probe

Use **open-loop arrival generation** to eliminate Coordinated Omission for open user populations (closed-loop virtual users throttle themselves when the server stalls, masking tail latency; allow closed-loop load models strictly when modeling a proven closed finite-worker or long-session waiting population):

- **Strictly separated Client vs. Server ledgers (one observer per partition) & dual clocks:** Never combine client-side outcomes (`client_timed_out`) and server-side dispositions (`admitted_served`) into one equation — a server-committed request whose response timed out at the client (the HoL zombie-work failure mode) would be double-counted! Reconcile each boundary under its single observer and reconcile server logs separately by `attempt_id`:
  ```text
  Generator boundary:      planned_ops == never_started_dropped + started_ops
  Logical user boundary:   started_ops == timely_correct + late_correct + failed + shed + unresolved_at_cutoff
  Client wire attempts:    emitted_wire_attempts == client_completed_ok + client_completed_err + client_rejected_429_503 + client_timed_out_or_transport_err + in_flight_at_cutoff
  Server reconciliation:   key server admitted_served / admitted_errored / server_rejected by attempt_id (exposing late zombie completions after client timeout & attempts_per_success = emitted_wire_attempts / timely_correct)
  ```
  - **Two-clock dispatch-lag check (`f - a = (s - a) + (f - s)`):** Report BOTH **schedule-relative latency** (`finish - intended_arrival`, `f - a`) and **send-relative latency** (`finish - actual_send`, `f - s`), plus beginning/ending backlog and VU headroom. Checking only `never_started_dropped > 0` misses queueing drivers (e.g., `wrk2`, queued VUs) that report `0` drops while burying massive dispatch lag `(s - a)`. Treat `never_started_dropped > 0`, exhausted VUs, or runaway `(s - a)` as **inconclusive at target rate** (investigate both generator saturation and slow SUT exhausting workers).
- **Post-saturation recovery-hysteresis probe (`UNVERIFIED_RUNTIME`):** Mark static saturation and failover conclusions **`UNVERIFIED_RUNTIME`** until an `H1`-authorized staging drill runs with pre-declared workload mix, trigger duration, recovery tolerance, observation horizon, and matched unpulsed control:
  1. **Nominal baseline:** Run steady open-loop traffic at expected peak nominal rate; record timely logical goodput, `f - a` p99 latency, error/shed ratio, and queue depth.
  2. **Pulsed saturation:** Push arrival rate above saturation long enough to trigger shedding, retries, and pool pressure.
  3. **Return to nominal:** Drop offered rate back to exact Phase-1 nominal rate (without restarting pods or manually flushing caches).
  4. **Recovery, abandonment falsifier & mechanism check:** Verify timely logical goodput and `f - a` p99 latency return within baseline tolerance before the observation horizon expires (compared against unpulsed control). **Explicit abandonment falsifier: FAIL recovery if queue depth shrinks solely through client timeouts/abandonment without restoring timely logical goodput!** Failure to recover fails the recovery objective; diagnose **metastability** specifically only after tracing a sustaining feedback loop or running a discriminating intervention (distinguishing slow finite backlog drain from a self-sustaining loop).

For deterministic `counted-work` registers and load-harness wiring, load `harness-gating`'s `references/counted-work-and-load.md` if installed; otherwise configure an open-loop staging harness directly.

## Done When

1. All 9 sustaining-loop prompts are audited across client, service, and datastore boundaries with verbatim `file:line` or config anchors.
2. Non-modal retry budgets (with denominator/window/success-refill basis, anti-fan-in-dilution, and modal-breaker warning), client adaptive throttling, remaining-deadline enforcement, locally calibrated bounded queues, coherent multi-hop priority shedding, and autoscaler alignment are verified or logged as `High`/`Blocking` gaps.
3. Live saturation capacity and post-overload recovery are either proven via separated client/server open-loop reconciliation receipts (with `unresolved_at_cutoff`, dual clocks `f - a = (s - a) + (f - s)`, and abandonment-drain falsifier) or explicitly marked `UNVERIFIED_RUNTIME` with an `H1` staging probe.
