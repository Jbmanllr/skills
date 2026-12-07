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

1. **Seeded PRNG seam:** Every random choice (jitter, IDs, task scheduling order, fault triggers) derives from a single explicit 64-bit seed printed at test start so any failure replays deterministically with one command (`--seed <N>`).
2. **Virtual clock seam:** Drive both monotonic timers and wall-clock timestamps from a deterministic discrete-event scheduler (zero real sleeps; simulate hours of retries, lease expiries, and clock skew in milliseconds).
3. **Simulated transport seam:** Deliver messages through an in-memory discrete-event queue capable of deterministic delay, reordering, duplication, packet drop, asymmetric partition, and reconnect.
4. **Simulated storage/fault seam:** Model crash-before-flush, partial writes, torn metadata, `ENOSPC`, and out-of-order durability across restarts.

## 4. Probabilistic Fault Envelopes (`BUGGIFY`) and Honest Boundaries

- Place named fault-injection points at non-trivial state transitions (lock acquisition, retry boundary, partial batch flush, crash recovery) enabled only under simulation builds with bounded probability per seed.
- **State the fault envelope explicitly:** Document which fault classes the simulator models (partitions, message duplication, clock skew, crash-recovery) AND which real-world classes remain **outside** simulation (`UNVERIFIED_RUNTIME` — kernel bugs, real hardware saturation, real third-party API drift, live failover hysteresis). Never claim simulation replaces real-environment verification for unmodeled classes.
- **Pin discovered failing seeds permanently:** Whenever a randomized or simulation run finds a defect, commit the exact minimal seed as a permanent fast regression case (never leave a reproduced failure only in an unseeded fuzz loop).
- **Respect attention budgets (`Law T8`):** Keep default PR simulation budgets bounded (`< 30 s` / fixed seed count); run long multi-minute soak or exploration sweeps only when explicitly requested or on scheduled nightly pipelines.

## 5. Seeded Fault Probe (Verify Before Marking Done)

1. For replay harnesses: perturb one request path or header and verify strict `response_not_recorded` failure (zero fallback to live network).
2. For DST harnesses: inject one invariant bug (such as skipping an idempotency check or dropping a retry bound), run a bounded seed batch, confirm a failing seed reproduces deterministically twice in a row, and verify the fix turns that exact seed green.
