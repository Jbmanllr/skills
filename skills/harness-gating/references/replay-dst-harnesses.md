# Offline Replay, Wire Fakes, and Deterministic Simulation Testing (DST)

Use this reference when testing third-party HTTP/RPC integrations without live network flakiness, building loopback wire fakes, or designing deterministic fault-injection harnesses for distributed or stateful systems.

## 1. Offline HTTP Replay and Cassette Harnesses (WARC / Recorded Fixtures)

- **Zero live egress in default CI:** Record third-party HTTP exchanges into versioned offline archives (such as WARC or structured HTTP cassettes) and run tests in strict **replay-only mode** that fails immediately with `response_not_recorded` on any missing match.
- **Prevent production cassette activation:** Gate replay adapters behind explicit injected transport configuration (never global environment defaults that could accidentally activate inside production binaries).
- **Secret and PII scrubbing:** Strip authorization headers, cookies, API keys, and customer PII automatically during recording, and verify committed cassettes contain zero live credentials.
- **Isolated opt-in live smoke wallet:** If an opt-in nightly or manual lane validates live third-party or LLM APIs, isolate its API credentials and spending cap completely from production wallets and never attach automatic paid retries.

## 2. Loopback Wire-Boundary Fakes

When protocol semantics (TLS, redirects, streaming, retries, HTTP/2 resets, webhook signatures) matter more than static fixtures:

- Bind a local loopback server on `127.0.0.1:0` (ephemeral OS port) inside the test process or worker so parallel tests never collide on hardcoded ports.
- Test **real negative TLS cases** using a self-signed test certificate against the real HTTP/database client to prove certificate validation is enforced and never silently weakened (`rejectUnauthorized` / CA pinning regressions).
- Exercise wire-level failure modes explicitly: truncated bodies, `429 Retry-After`, `502`/`503` bursts, slow headers past read timeout, and mid-stream disconnects.
- Close loopback servers and open sockets in cleanup hooks so the test runner exits cleanly without hanging on open handles.

## 3. Deterministic Simulation Testing (DST) — The 4-Seam Architecture

For state machines, consensus, queues, outboxes, schedulers, and retry/backoff engines, replace nondeterministic OS calls with **four injected deterministic seams**:

1. **Seeded PRNG seam:** Every random choice (jitter, IDs, task scheduling order, fault triggers) derives from a single explicit 64-bit seed printed at test start so failures replay deterministically on the same build (`--seed <N>`).
2. **Virtual clock seam:** Drive both monotonic timers and wall-clock timestamps from a deterministic discrete-event scheduler (zero real sleeps; simulate hours of retries, lease expiries, and clock skew in milliseconds).
3. **Simulated transport seam:** Deliver messages through an in-memory discrete-event queue capable of deterministic delay, reordering, duplication, packet drop, asymmetric partition, and reconnect.
4. **Simulated storage/fault seam:** Model crash-before-flush, partial writes, torn metadata, `ENOSPC`, out-of-order durability across restarts, **single-bit corruption / bit flips** (verifying checksum/CRC detection rather than silent corruption), **parent-directory `fsync()` requirements** (un-fsynced creates/renames vanishing after crash), and **Linux `fsync()` `EIO` filesystem distinctions**: on Linux **`ext4` (`data=ordered`, default) and `XFS`**, a failed writeback marks dirty page-cache pages clean and clears the per-file error flag after `fsync()` returns `EIO`, so a naive retry of `fsync()` silently returns `0` after data loss; **`Btrfs`** exhibits distinct copy-on-write/metadata error semantics (still unsafe to treat retried `fsync()` as durable recovery), whereas **`ext4` `data=journal`** journals data pages and avoids silent clean-page loss at higher write cost. Treat any `fsync()` `EIO` as fatal to durability (fail closed / recover from known-good state rather than retrying `fsync()`).

## 4. Two-Stage `BUGGIFY`, Liveness Phases, Reachability, and Honest Boundaries

- **Two-stage `BUGGIFY` (preserving swarm exclusion mass):** Place named fault-injection points at non-trivial state transitions (lock acquisition, retry boundary, partial batch flush, crash recovery) enabled only under simulation builds. Do not run every fault hook at a flat global probability on every seed: per simulation run, activate each named fault site independently with probability `p_act` (leaving a substantial subset of sites completely **excluded** in that run so unrelated faults do not mask subtle multi-step interactions — swarm testing), and when active, fire the fault at runtime with probability `p_fire` (marginal per-hit probability `p_act * p_fire`). Across `m` hits of that site within one run, the probability the site **never fires in that run** is **`(1 - p_act) + p_act * (1 - p_fire)^m`** — NOT `(1 - p_act * p_fire)^m`, which falsely assumes independent per-hit activation and erases the `(1 - p_act)` swarm-exclusion mass.
- **Separate chaotic-safety vs. frozen-outside-faults bounded-liveness phases:** Never validate liveness under uniform healing (which masks livelocks and stuck recovery loops) or continuous fault storms (where progress is impossible). Split each simulation into two explicit phases:
  1. **Chaotic safety phase:** Inject faults continuously under two-stage `BUGGIFY` while asserting safety invariants (conservation, linearizability, no split-brain, durability) across every step.
  2. **Frozen-outside-faults bounded-liveness phase (viable serving core preconditions):** Freeze external fault injection (stop new partitions, drops, and crashes), **establish a viable serving core** (restart down members / heal quorum partitions within the viable core, verify durable state remains intact within the fault model, and satisfy message-delivery and scheduler-fairness assumptions), and then assert convergence to healthy progress within a bounded virtual-clock horizon (catching livelocks, lost wakeups, and permanently wedged state machines). Return **`inconclusive`** whenever recovery preconditions are unmet (such as permanent quorum loss or unrecoverable storage destruction outside the fault model).
- **Advanced simulation & consistency checks (concise extensions):**
  - **`MODIST` macro-to-micro consistency:** Check high-level protocol invariants alongside fine-grained event interleavings so coarse state abstractions do not hide low-level message or timer reorderings.
  - **`Elle` isolation checking:** Validate transactional database isolation (serializability, snapshot isolation, read committed) from observed client read/write histories via dependency-cycle graphs rather than ad-hoc assertions.
  - **External side-effect ledger:** Record every simulated outbound side effect (webhooks, emails, billing, queue publishes) in an append-only ledger to verify idempotency and delivery guarantees across crashes and retries.
  - **Mixed-version rolling upgrades:** Include heterogeneous protocol-version nodes in DST topologies when `release_status` is `released` (or rolling upgrades are promised) to catch wire-format and state-machine skew during upgrades.
- **Determinism trace-hash self-test and `sometimes` reachability probes:**
  - Assert that running the same seed twice produces an **identical execution trace hash** (catching nondeterministic map iteration, real wall-clock reads, unseeded entropy, or thread scheduling leaks).
  - Pair `always` safety assertions with **`sometimes` reachability probes** across the seed batch confirming that critical rare branches (crash mid-commit, partition heal, leader re-election, `EIO` recovery) actually executed at least once rather than passing vacuously.
- **State the fault envelope explicitly:** Document which fault classes the simulator models (partitions, message duplication, clock skew, storage crash/corruption) AND which real-world classes remain **outside** simulation (`UNVERIFIED_RUNTIME` — kernel bugs, real hardware saturation, real third-party API drift, live failover hysteresis). Never claim simulation replaces real-environment verification for unmodeled classes.
- **Permanent regressions require semantic history + build identity + invariant (never seed alone):** A bare `--seed <N>` breaks silently on any PRNG draw-order, scheduler, or refactor change. Whenever simulation uncovers a bug, commit a permanent fast regression preserving all three:
  1. The **minimized semantic event/fault history** (operations, message deliveries/drops, crashes, clock ticks — independent of PRNG draw sequence),
  2. The **build/generator identity** (commit/version and originating seed metadata for provenance), and
  3. The **exact violated invariant** (explicit oracle assertion that fails red before the fix).
- **Respect attention budgets (`Law T8`):** Keep default PR simulation budgets bounded (`< 30 s` / fixed seed count); run long multi-minute soak or exploration sweeps only when explicitly requested or on scheduled nightly pipelines.

## 5. Seeded Fault Probe (Verify Before Marking Done)

1. For replay harnesses: perturb one request path or header and verify strict `response_not_recorded` failure (zero fallback to live network).
2. For DST harnesses: confirm the determinism trace-hash self-test passes and `sometimes` probes fire; then inject one invariant bug (such as skipping an idempotency check or dropping a retry bound), run a bounded seed batch, confirm a failing seed reproduces the exact same trace hash twice in a row, minimize its semantic event history, and verify the fix turns that regression green.

## 6. Stack & Peer Delegation

Load at most one matching stack slot per slice when installed (open a separate slice if another slot is needed):
- **Rust DST & concurrency model checking:** Load `stack-rust`'s `references/testing-and-perf.md` (covering `loom`, `shuttle`, and `turmoil` simulation harnesses); otherwise run deterministic seeded integration tests directly.
- **Go virtual-clock & concurrent bubble testing:** Load `stack-go`'s `references/testing-and-perf.md` (covering Go's deterministic virtual-clock bubble testing and in-memory transport boundaries); otherwise inject virtual clocks and deterministic channels directly.
- **TypeScript async race scheduling:** Load `stack-typescript`'s `references/testing-and-perf.md` (covering `fc.scheduler()` async interleaving); otherwise control Promise scheduling explicitly in tests.
- **Offline LLM/RAG replay & evals:** Load `spec-tdd`'s `references/app-llm-evals.md` for USD-0 offline cassette/replay contracts, `O ∧ R ∧ P`, dual-clock retrieval, and isolated-wallet live evals; otherwise enforce strict `response_not_recorded` replay and isolated eval credentials directly.
