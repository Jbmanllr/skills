# Volume 08 Charter — Distributed Systems, Consensus & Coordination

- **Target Directory:** `08-distributed-systems-consensus-and-coordination/`
- **Domain Mission:** Establish the formal impossibilities, consensus and replication protocols, consistency hierarchies, atomic commit vs compensating workflow semantics, caching architectures, and asynchronous messaging/workflow primitives governing distributed software.

## Core Questions
1. Which distributed guarantees are formally impossible under partial failure and clock skew, and which exact model assumptions unlock consensus?
2. How do atomic commit protocols, deterministic transaction scheduling, compensating Sagas, and CRDTs differ in intermediate-state visibility and recovery guarantees?
3. How do object-storage-native disaggregated architectures and distributed/HTTP caching trade consistency, latency, and stampede risk?
4. What delivery, idempotency, backpressure, and replay invariants make queues, webhooks, and durable workflow engines safe under retries and crashes?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
1. **Distributed Foundations, Time & Impossibilities:** Physical & logical clocks (Lamport, Vector, HLC, NTP/PTP, TrueTime), synchrony models, failure models & failure detectors (Chandra-Toueg, Phi Accrual), FLP impossibility, CAP & PACELC with exact formal assumptions.
2. **Consensus, Replication, Sharding & Membership:** Crash-fault consensus (Paxos, Multi-Paxos, Raft, Viewstamped Replication, Zab) and Byzantine/DAG-BFT consensus (PBFT, HotStuff, Narwhal/Mysticeti); leader-follower, multi-leader & leaderless replication, strict vs sloppy quorums; partitioning, rebalancing, consistent hashing & gossip/membership (SWIM).
3. **Consistency Models, Transactions, Compensating Workflows & Coordination:** Jepsen formal consistency hierarchy (linearizability, sequential, causal, eventual, session guarantees); **three distinct transaction models** — (a) distributed atomic commit (`2PC`, `3PC`), (b) deterministic transaction scheduling (`Calvin`), and (c) compensating workflows (`Sagas`, where observers may see intermediate states); state- and op-based CRDTs; distributed locks & Kleppmann fencing tokens.
4. **Object-Storage-Native Architectures & Caching Architecture:** Disaggregated zero-disk/object-store-native systems (conditional writes, S3-backed LSMs & disaggregated logs, multi-region active-active physics); application, distributed & HTTP/CDN caching (cache-aside, write-through, invalidation, TTL/jitter, singleflight/stampede protection, ISR/SWR semantics).
5. **Messaging, Job Queues, Webhooks & Durable Execution:** Delivery semantics (at-most/at-least/effectively-once), transactional outbox, queue/worker idempotency, fair queuing, visibility timeouts, DLQ poison-pill triage, outbound/inbound webhook reliability (Standard Webhooks, HMAC signing, replay windows, SSRF egress isolation), and durable execution/workflow engines.

## Open Frontier & Creative Mandate
Probe where formal guarantees shatter in production (clock drift, zombie leaders, Saga dirty-read anomalies, cache stampedes, durable-workflow replay non-determinism, object-store consistency edge cases, and optional emergent exploration of verifiable computation/zkVM prover orchestration). Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- Queueing & control theory math → **Vol 01**
- L2–L7 transport protocols (TCP/QUIC/BGP) & storage hardware → **Vol 05**
- API contract idempotency & versioning → **Vol 06**
- SRE overload/rate-limiting, observability, CI/CD & secret-rotation rollout → **Vol 09**
- Multi-tenant SaaS policies, billing & email/push deliverability → **Vol 10**
- SQL isolation anomalies (MVCC/SSI/Adya), NewSQL query engines & analytical streaming (Kafka/Iceberg/Dataflow) → **Vol 11**
- Cryptographic key rotation policy & zero-knowledge cryptography → **Vol 12**
- Browser HTTP priority hints, client optimistic UI & CSCW rich-text/canvas UX → **Vol 15**

## Authoritative Ecosystems (Non-Exhaustive Leads)
ACM SOSP / PODC · USENIX OSDI / NSDI / HotOS · `jepsen.io` · Lamport / Kleppmann / Ongaro / Gray primary papers · *AWS Builders' Library*.
