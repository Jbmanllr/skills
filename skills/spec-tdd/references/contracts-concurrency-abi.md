# API Contracts, Webhooks, Concurrency, and ABI Oracles

Use this reference when designing tests for HTTP/RPC/event boundaries, webhook ingestion, concurrent state transitions, or published library/wire ABI compatibility.

## 1. API and Consumer-Driven Contract Tests (CDCT)

Contract mocks alone do not prove durability or authorization — pair wire schemas with real provider verification:

- **Verify both wire shape and real persistence:** Run provider contract verification against a real disposable store and real middleware chain (not stubbed controllers), confirming that a `201`/`200` response corresponds to durable persisted state.
- **RFC 9110 effect idempotence:** Test `PUT`, `DELETE`, and idempotency-keyed `POST` endpoints by replaying the exact request twice (and replaying after a simulated post-commit timeout). Verify:
  - Identical payload replay returns the stored outcome without duplicating side effects (charges, emails, rows).
  - Reusing the same idempotency key with a **mutated payload** rejects with an explicit conflict error (`409` or `422`), never silently returning the first response.
- **Partial-error transport traps:** For protocols that return HTTP `200` with body-level error arrays (such as GraphQL or batch RPCs), assert BOTH transport status AND empty `errors` array (and verify negative cases return structured error codes rather than null data silently).
- **Schema backward compatibility:** On `released` services, verify that additive fields stay optional for tolerant readers and that removing, renaming, or narrowing any serialized field or enum value fails the contract test.

## 2. Webhook, Callback, and Outbound-Fetch Security Oracles

Test inbound webhooks and outbound callbacks across four mandatory cases:

1. **Signature verification:** Valid HMAC/asymmetric signature passes; 1-byte body mutation, missing signature header, wrong secret, or timing-unsafe mismatch rejects with `401`/`403`.
2. **Replay and timestamp window:** Replaying an already-processed event ID is idempotent (no duplicate effect); stale timestamps outside the tolerance window are rejected.
3. **Out-of-order and partial delivery:** Delivering `updated` or `cancelled` before `created` preserves state-machine invariants instead of regressing terminal states.
4. **SSRF and redirect defense (outbound hooks):** Reject loopback, link-local, metadata (`169.254.169.254`), private RFC 1918/ULA ranges, and `302` redirects pointing to private addresses.

## 3. Concurrency and Interleaving Oracles

Wall-clock sleeps hide race conditions and create flaky tests. Test concurrent invariants deterministically:

- **Controlled interleavings:** Use deterministic schedulers, barrier synchronization, or simulated async task interleaving to force two actors through the exact critical section (double-spend, check-then-act race, duplicate job claim, lock inversion, cancellation mid-await).
- **Commit-before-timeout & crash recovery:** Inject a failure or cancellation *after* the database commit or external charge succeeds and *before* the caller receives the acknowledgment; verify retry converges cleanly without duplicate state.
- **Deadlock and lock-order tests:** Acquire competing resources in reverse order across concurrent transactions under a bounded `lock_timeout` and verify deterministic conflict handling or consistent lock ordering.
- **Race/leak detectors:** Run native race detectors and goroutine/task leak checks on executed paths, keeping in mind that dynamic race detectors only observe paths actually executed by the test suite.

## 4. Binary, Package, and Wire ABI Oracles

Recompiling callers hides binary-incompatible changes (for example, widening or changing field types, enum discriminants, default exports, or ESM/CJS dual-package exports):

- **Pre-compiled consumer probe:** On `released` libraries, test a frozen consumer artifact compiled against the previous minor version against the new build to verify ABI/export compatibility without recompilation.
- **Serialized state / wire golden fixtures:** Keep committed golden payloads (JSON, Protobuf, MessagePack, SQL rows) written by version `N-1` and assert version `N` decodes them without loss.
- **Stack delegation:** Load the matching stack pack for language-specific concurrency, race, and ABI checkers if installed (`stack-typescript`'s `references/testing-and-perf.md`, `stack-go`'s `references/testing-and-perf.md`, `stack-rust`'s `references/testing-and-perf.md`, `stack-c-cpp`'s `references/testing-and-perf.md`, `stack-c-cpp`'s `references/unsafe-ffi-formal.md`). *Standalone fallback:* inspect the repo's schema diff, semver, or export checks.
