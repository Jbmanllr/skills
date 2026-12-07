# Overload Control, Metastability & Open-Loop Recovery Verification

Use this reference when designing or auditing production overload defenses, retry/timeout budgets, queue bounds, load shedding, or saturation tests. Static code inspection identifies structural loops but NEVER proves live saturation thresholds or recovery — mark unproven runtime behavior `UNVERIFIED_RUNTIME`.

## 1. Metastability Physics & Why Static RPS Caps Fail

In a stable system, removing a brief overload spike restores normal latency and goodput. In a **metastable** system, a transient trigger (traffic burst, slow dependency, cache eviction, bad rollout) activates a self-sustaining feedback loop that traps the system in a collapsed, low-goodput equilibrium *even after offered load returns to nominal* until operators shed load or drain/restart the fleet.

- **Utilization cliffs:** Services can run cleanly near `78%` capacity and collapse discontinuously at `80%` once queues build and retry/GC amplification starts.
- **Static RPS limits are insufficient:** Effective capacity varies dynamically with request cost, payload size, cache hit rate, lock contention, and downstream latency. A fixed RPS ceiling either rejects healthy traffic or fails to stop overload when per-request cost doubles.

## 2. Audit All 9 Metastable Sustaining Loops

Inspect client, edge proxy, service, async worker, and datastore code/configs for every sustaining loop (Huang et al.):

1. **Unbudgeted retry storms (>50% of major metastable outages):** Timeouts trigger caller retries across stacked hops (`3^n` amplification), multiplying work exactly when capacity shrinks.
2. **Thundering-herd reconnects & connection churn:** Dropped sockets or synchronized TTL expiries trigger simultaneous TCP/TLS handshakes and auth lookups that exhaust CPU before request handling.
3. **Cache stampede & cold-cache eviction collapse:** Cache flush, node restart, or aligned TTL expiry forwards a wave of expensive misses to the backing datastore, causing further evictions and timeouts.
4. **Queue backlog & Head-of-Line (HoL) zombie work:** Deep FIFO queues spend capacity serving requests whose upstream caller already timed out, yielding high CPU utilization and near-zero goodput.
5. **Slow-error & exception-path amplification:** Failure branches that serialize verbose bodies, capture full stack traces, or call slow fallback endpoints consume more resources than happy paths.
6. **Lock, thread-pool, & connection-pool exhaustion:** Slow tail requests hold scarce DB connections, mutexes, or worker threads, starving unrelated fast endpoints and health probes.
7. **GC & memory-pressure thrashing:** Growing in-flight request buffers promote short-lived objects into old-generation heap, lengthening GC pauses and growing queues further.
8. **Aggressive health-check & failover cascade (Gray Failure):** Short liveness timeouts kill slow-but-functioning instances, shifting their traffic onto fewer remaining replicas until the fleet topples.
9. **Autoscaler & recovery-herd lag:** Slow replica startup, cold JIT/cache warm-up, or simultaneous shard rebalancing injects extra work at the peak of saturation.

## 3. Mandatory Structural Overload Controls

Verify four hard control invariants across every network and queue boundary:

1. **Retry budgets `<= 10%` + exponential backoff + full jitter:**
   - Bound retry volume globally or per client using a token bucket / rolling retry budget (`<= 10%` of normal request rate) so retries automatically shut off during sustained degradation.
   - Retry **only idempotent operations** at **one** layer (never stacked retry loops across gateway, service, and SDK), always with exponential backoff plus full jitter.
2. **Strict timeout hierarchy (`outer > inner`):**
   - Outer caller deadline MUST strictly exceed `inner_attempt_timeout * max_attempts + backoff + overhead`.
   - Propagate remaining request deadlines across RPC/HTTP hops and reject zero/infinite network, connect, read, and DB statement/lock timeouts.
3. **Bounded queues as a stability parameter:**
   - Queue size governs recovery bifurcation (Isaacs CTMC proof: small bounded queues such as `qsize ~ 35` exit overload cleanly while deep queues such as `qsize ~ 150` trap the service in collapse).
   - Cap every in-memory queue and worker pool explicitly; prefer LIFO or CoDel queue-delay dropping (`drop stale requests before work starts`) and return fast `429`/`503` with jittered `Retry-After`.
4. **Adaptive concurrency & priority load shedding:**
   - Favor adaptive concurrency limits (Little's Law / AIMD / Vegas / PID concurrency shedding) paired with **request-priority tiers** (shed batch, analytics, and low-priority work first; isolate health, auth, control-plane, and rollback paths behind dedicated bulkheads).
   - Protect expensive cache misses with single-flight coalescing, jittered TTLs, and stale-while-revalidate degradation where staleness is acceptable.

*(Note: Bounded retries with jitter, circuit breakers, and shedding guards are vital resilience controls; for read-only static code inspection of lock/timeout seams, load `evidence-review`'s `references/lens-l1-l2-systems.md` if installed.)*

## 4. Open-Loop Load Reconciliation & Recovery-Hysteresis Probe

Never rely on closed-loop load benchmarks or static estimates to certify overload behavior:

- **Open-loop arrival generation (eliminating Coordinated Omission):** Closed-loop virtual users wait for each response before issuing the next request, automatically throttling themselves when the server stalls and masking severe tail latency. Use an open-loop constant-arrival-rate generator (for example `k6` constant-arrival-rate executors) and reconcile every single offered request:
  ```text
  offered == started + rejected + dropped
  ```
  Treat nonzero generator-dropped iterations (`dropped > 0`) as an invalid load-generator saturation failure, not a clean pass.
- **Post-saturation recovery-hysteresis probe (`UNVERIFIED_RUNTIME`):** Mark all static saturation and failover conclusions **`UNVERIFIED_RUNTIME`** until an `H1`-authorized staging drill runs the 4-phase hysteresis sequence:
  1. **Nominal baseline:** Run steady open-loop traffic at expected peak nominal rate; record unique timely goodput, p99 latency, error rate, and queue depth.
  2. **Pulsed saturation:** Push arrival rate cleanly above the saturation cliff long enough to trigger shedding, retries, and pool pressure.
  3. **Return to nominal:** Drop offered arrival rate back to the exact Phase-1 nominal rate (without restarting pods or flushing caches manually).
  4. **Hysteresis check:** Verify unique timely goodput and p99 latency recover to baseline SLO within a bounded recovery window. Persistent degradation after load returns to nominal proves an unmitigated metastable loop.

For deterministic `counted-work` registers and load-harness wiring, load `harness-gating`'s `references/counted-work-and-load.md` if installed; otherwise configure an open-loop staging harness directly.

## Done When

1. All 9 metastable sustaining loops are audited with verbatim `file:line` or config anchors across client, service, and datastore boundaries.
2. Retry budgets (`<= 10%` + jitter), `outer > inner` timeouts, bounded queues, and adaptive priority shedding controls are verified or logged as `High`/`Blocking` gaps.
3. Live saturation capacity and post-overload recovery hysteresis are either proven via an open-loop reconciliation receipt (`offered == started + rejected + dropped`) or explicitly marked `UNVERIFIED_RUNTIME` with an `H1` staging probe.
