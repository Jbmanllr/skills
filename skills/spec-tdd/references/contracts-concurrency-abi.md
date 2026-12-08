# API Contracts, Webhooks, Concurrency, and ABI Oracles

Use this reference when designing tests for HTTP/RPC/event boundaries, webhook ingestion, concurrent state transitions, or published library/wire ABI compatibility.

## 1. API and Consumer-Driven Contract Tests (CDCT)

Contract mocks alone do not prove durability or authorization — pair wire schemas with real provider verification:

- **Verify wire shape, value ranges, and real persistence:** Consumer-driven contract shape matchers alone miss domain semantics (in empirical contract-testing analyses, `11/12` production contract escapes were value-range, nullability, or state-invariant violations despite matching JSON types). Pair wire schemas with concrete boundary values and run provider verification against a real disposable store and real middleware chain (not stubbed controllers), confirming that a `201`/`200` response corresponds to durable persisted state.
- **Separate RFC 9110 effect idempotence, `Idempotency-Key` replay, and `ETag`/`If-Match` concurrency:**
  - **RFC 9110 §9.2.2 effect idempotence (`PUT`, `DELETE`):** Replaying the request produces the **identical intended durable domain effect** without duplicating side effects (ignoring incidental observability such as request/access logs or timestamped attempt counters); differing response codes across calls (for example, `204` on first `DELETE` and `404` or `410` on repeat) are valid under RFC 9110 — assert the exact contracted status and durable domain state rather than forcing identical responses.
  - **`Idempotency-Key` (`draft-ietf-httpapi-idempotency-key-header` for `POST`):** Replay the exact request twice (and after a simulated post-commit timeout) within the retention window and assert stored-outcome replay with zero duplicate charges/emails/rows; when adopted by the service contract (`SHOULD` under the IETF draft), assert **`422`** when the same key is reused with a **mutated payload**, **`409`** when a **concurrent in-flight** request arrives with the same key, and explicit **post-expiry reconciliation** once the key leaves the retention window.
  - **Optimistic concurrency (strong `ETag` on `If-Match`):** Enforce **strong ETag comparison** on `If-Match` (rejecting weak `W/"..."` ETags per RFC 9110 §13.1.1), assert **`412 Precondition Failed`** when `If-Match` carries a stale ETag, and assert **`428 Precondition Required`** when an endpoint requiring conditional updates omits `If-Match`.
- **GraphQL (Sept 2025 §7.1) and partial-error transport traps:** For protocols that return HTTP `200` with body-level errors, separate three distinct fixtures:
  1. **Success fixture:** Assert transport status AND that the `"errors"` key is **absent** (per GraphQL Sept 2025 §7.1 — never accept `"errors": []` as valid success).
  2. **Request-error fixture (pre-execution syntax/validation failure):** Assert the **`"data"` key MUST be absent**, `"errors"` is **non-empty** with structured error codes, and optional `"extensions"` conform to schema.
  3. **Execution-error fixture (resolver/field failure, total or partial):** Assert **`"data": null` or the exact expected partial `"data"` shape** alongside **non-empty `"errors"`** (never treating null or partial data as clean success).
- **Schema backward compatibility (Liskov–Wing variance):** On `released` services, enforce directional subtyping variance:
  - **Requests are contravariant:** Widening accepted inputs or adding optional request fields is backward-compatible; **narrowing** request fields, ranges, or enums (or adding required fields) breaks existing callers and MUST fail the contract test.
  - **Responses are covariant:** Removing/renaming response fields, loosening invariants, OR **widening response enums/unions with unknown variants** breaks exhaustive old consumers and MUST fail the contract test unless consumers explicitly tolerate unknown variants; keep additive response fields optional for tolerant readers.

## 2. Webhook, Callback, and Outbound-Fetch Security Oracles

Test inbound webhooks and outbound callbacks across four mandatory cases:

1. **Signature verification (raw bytes first):** Authenticate the signature over the **unmodified raw request bytes BEFORE duplicate-ID lookup** (preventing unauthenticated event-ID probing or dedup-table poisoning). Assert valid HMAC/asymmetric signatures pass and 1-byte raw-body mutation, missing signature header, or wrong secret rejects with exact `401`/`403`. Verify **constant-time comparison statically** (auditing the verifier call site for constant-time equality such as `timingSafeEqual`) rather than inferring timing safety from a `401`/`403` response alone.
2. **Replay and timestamp window:** Replaying an authenticated, already-processed event ID is idempotent (no duplicate effect); stale timestamps outside the tolerance window are rejected.
3. **Out-of-order and partial delivery:** Delivering `updated` or `cancelled` before `created` preserves state-machine invariants instead of regressing terminal states.
4. **SSRF, DNS-rebinding, and redirect defense (outbound hooks):** Reject loopback (`127.0.0.0/8`, `::1`), unspecified addresses (`0.0.0.0/8`, `::`), all IPv4-mapped IPv6 addresses (`::ffff:0:0/96`), CGNAT (`100.64.0.0/10`), link-local, metadata (`169.254.169.254`), private RFC 1918/ULA ranges, and **all `3xx` redirects** (`301`, `302`, `303`, `307`, `308`) targeting disallowed addresses. Guard against **DNS-rebinding TOCTOU** with pinned-IP dial enforcement (validating the resolved IP at connect time and dialing that exact IP without re-resolving DNS) while **preserving the original hostname for TLS SNI and certificate hostname verification** on the pinned-IP connection.

## 3. Concurrency and Interleaving Oracles

Wall-clock sleeps hide race conditions and create flaky tests. Test concurrent invariants deterministically:

- **Controlled interleavings:** Use deterministic schedulers, barrier synchronization, or simulated async task interleaving to force two actors through the exact critical section (double-spend, check-then-act race, duplicate job claim, lock inversion, cancellation mid-await).
- **Commit-before-timeout & crash recovery:** Inject a failure or cancellation *after* the database commit or external charge succeeds and *before* the caller receives the acknowledgment; verify retry converges cleanly without duplicate state.
- **Snapshot Isolation (SI) write-skew:** Two concurrent transactions that read overlapping invariants and write disjoint rows both commit cleanly under SI / `REPEATABLE READ`, violating cross-row conservation (e.g., on-call minimums or shared quota ceilings). Test concurrent interleavings under `SERIALIZABLE` or explicit row/predicate locking (`SELECT ... FOR UPDATE`) to assert conflict/rejection.
- **Deadlock and lock-order tests:** Acquire competing resources in reverse order across concurrent transactions under a bounded `lock_timeout` and verify deterministic conflict handling or consistent lock ordering.
- **Race/leak detectors:** Run native race detectors and goroutine/task leak checks on executed paths, keeping in mind that dynamic race detectors only observe paths actually executed by the test suite.

## 4. Binary, Package, and Wire ABI Oracles

Recompiling callers hides binary-incompatible changes (for example, widening or changing field types, enum discriminants, default exports, or ESM/CJS dual-package exports):

- **Layout ≠ calling-convention ABI:** Matching struct `sizeof`/`offsetof` does NOT guarantee calling-convention ABI compatibility (register vs. stack passing, aggregate/SIMD alignment, C++ name mangling/vtable layout, or `extern "C"` boundary rules). Verify ABI with real pre-compiled consumers and ABI checkers rather than layout assertions alone.
- **Pre-compiled consumer probe:** On `released` libraries, test a frozen consumer artifact compiled against the previous minor version against the new build to verify ABI/export compatibility without recompilation.
- **Serialized state / wire golden fixtures:** Keep committed golden payloads (JSON, Protobuf, MessagePack, SQL rows) written by version `N-1` and assert version `N` decodes them without loss.
- **Peer & stack delegation (`<= 1` stack pack per slice):** For loopback wire fakes, offline replay, and 4-seam DST/`BUGGIFY` harnesses load `harness-gating`'s `references/replay-dst-harnesses.md`; for language- or DB-specific concurrency, race, and ABI/FFI tools load the matching pack (at most one stack pack per slice; split cross-stack work into separate fresh slices) if installed: `stack-typescript`'s `references/testing-and-perf.md`, `stack-python`'s `references/testing-and-perf.md`, `stack-postgres-data`'s `references/testing-and-perf.md`, `stack-go`'s `references/testing-and-perf.md`, `stack-rust`'s `references/testing-and-perf.md` or its `references/unsafe-ffi-formal.md`, or `stack-c-cpp`'s `references/testing-and-perf.md` or its `references/unsafe-ffi-formal.md`. *Standalone fallback:* inspect the repo's schema diff, semver, or export checks.
