# Pack A Independent Oracles, Risk Seams, and Real Doubles

Use this reference when establishing implementation-blind test oracles (derived from specs while hiding candidate/buggy code), choosing test boundaries, replacing mock-heavy suites with real doubles, or verifying that assertions actually catch defects.

## 1. Pack A Implementation-Blind Oracle Protocol

Viewing buggy or candidate implementation code before writing assertions anchors the author to the implementation's mistakes:
- **Zhao, Zhou & Cohen (2026, PACMSE/ISSTA, Java Defects4J):** Exposing buggy code generates **`8.4x`** more misguided/bug-confirming tests (relative to fixed code) and lowers fault detection by **`-33.8%` rate / `-44.2%` count** compared to spec-only baselines.
- **Konstantinou, Tambon & Papadakis (2026 preprint, Python):** Exposing buggy code lowers fault detection by **`-13.2%` / `-15.1%`**, with **`>50%`** fault-detection drop in weaker-model code-first agentic loops.

Separate oracle derivation from implementation inspection:

1. **Fresh-Context Subagent Path (Preferred):** Spawn a read-only oracle worker in a **fresh context window** containing ONLY:
   - The requirement, issue description, domain glossary, and public type/wire/SQL schema contracts.
   - Zero candidate implementation diffs and zero candidate test files.
   - Require it to output a concrete table of `{ input, boundary_class, expected_output_or_error, spec_clause }` cases (worked out independently by hand or from normative rules).
2. **Clean-Reset Sequential Fallback (Single-Agent):** When subagents are unavailable, derive and commit (or write to disk) the specification boundary table and failing test file in a clean session *before* opening or drafting the candidate implementation. Do not edit expected outputs to match a surprising runtime result until you verify the specification itself.
3. **Dual-Implementation Portability Check:** A healthy black-box oracle kills the buggy implementation while accepting structurally different valid implementations (for example, both an integer-math implementation and a `BigInt` implementation of half-up basis-point rounding).

## 2. Anti-Tautology and TOGA Attribution

- **Never derive `expected` from the SUT:** Calling `const expected = sut(args)` or copying the production arithmetic expression into the test makes the test pass by construction on buggy code. Use known-good literals, independent worked examples, or inverse/metamorphic laws.
- **TOGA Prefix-vs-Assertion Check:** In benchmark replications, `38/57` bug detections fired from uncaught exceptions during execution rather than from the written assertion. An uncaught crash inside the SUT call itself can remain a valid implicit crash reproducer, whereas an incidental setup crash masks whether the assertion ever exercised the contract. For critical regression tests, verify:
  1. Running the test against the unfixed code fails on the **explicit assertion** (or intended typed SUT error/crash), not an incidental crash earlier in fixture setup.
  2. During **prefix ablation** (weakening or removing the explicit assertion to prove it catches the bug), first **hoist any inline SUT call out of the assertion expression** (`const actual = sut(args); expect(actual).toBe(expected)`) so deleting the assertion still executes the SUT, and always run the **fixed-build control cell** alongside the buggy build: confirm **bare prefix passes on BOTH buggy and fixed**, **full test fails on buggy**, and **full test passes on fixed** (separating genuine assertion detection from broken fixtures, false alarms, or intended-exception contracts).
- **Exact failure contracts:** Assert exact HTTP status codes (`401`, `403`, `422`), exact domain error codes, and exact response payload shapes. Replace weak negative checks (`not.toBe(200)`) and wildcards (`expect.anything()`, `toBeDefined()`, `toBeTruthy()`) because they pass on `500` crashes and corrupted payloads.

## 3. Risk-Shaped Layers (SMURF, Not Fixed Ratios)

Reject dogmatic pyramid/trophy/diamond percentages. Choose the cheapest layer that genuinely observes the defect class, balancing five dimensions (**SMURF**):

- **Speed:** Feedback fast enough to run on every vertical slice.
- **Maintainability:** Survives internal refactors without churn.
- **Utilization:** Bounded CPU, memory, and connection footprint.
- **Reliability:** Deterministic across runs, schedules, and machines.
- **Fidelity:** Exercises the real failure surface (SQL planner, real serialization, real browser layout, real OS boundary).

Rule of thumb: push pure domain rules and state machines to fast unit seams; keep persistence, authz, migrations, HTTP/RPC serialization, and UI layout at real integration or browser seams where cooperative fakes hide bugs. Remember **Google's Size × Scope orthogonal axes**: **test size** (hermeticity and resource footprint: Small/Medium/Large) is independent of **test scope** (code surface exercised: narrow unit vs. broad integration/E2E) — a broad-scope test over an in-process real engine with contract fakes stays Small and fast, whereas a narrow-scope test that hits external networks is Large and flaky.

## 4. Doubles Hierarchy and Real-Owner Effects

Apply doubles strictly in descending order of fidelity:

1. **Real implementation (default):** Real pure modules, real disposable database engine, real HTTP router/serializer, real browser engine for browser DOM/CSS/layout/client-side sanitization, and the **actual deployed server execution runtime** for server-side HTML sanitizers (for example, pinned updated `jsdom` for server-side DOMPurify rather than `happy-dom`, paired with real-browser verification whenever consumer rendering is part of the contract).
2. **Contract-verified fake:** In-memory or local wire fake for an expensive external boundary (payment gateway, LLM provider, object store), backed by contract tests proving the fake matches the real service's error codes, pagination, and edge cases.
3. **Boundary stub:** Canned deterministic response at an explicit injected port (`Clock`, `IdGenerator`, `HttpTransport`, `Mailer`) passed via dependency injection rather than global monkey-patching.
4. **Meszaros Test Spy:** Passive recording collaborator at an external boundary that captures emitted messages, emails, or webhooks so assertions verify final recorded payloads and counts after execution without prescribing internal call choreography.
5. **Interaction mock (last resort):** Only when the external side effect itself is the contract (for example, proving an outbound webhook was sent once with an idempotency key) and no higher-fidelity fake or spy exists.

### Guardrails Against Mock Theater

- **Assert durable owner state, not call counts (and never mock pure queries):** Verify persisted records, emitted wire payloads, or observable outputs through the public interface rather than asserting internal collaborator call order. **Never mock pure queries / read-only lookups** or assert `toHaveBeenCalled()` on reads — supply fixture data at a real store or boundary fake and assert the observable output or durable write.
- **Preserve real side-effect boundaries:** Cooperative mocks hide blocking main-thread I/O, uncaught migration failures, post-commit deadline errors, and missing auth wrappers on server actions. Never mock the module or middleware whose contract you claim to verify.
- **Stack-specific authoring gotchas:** Delegate language- and runtime-specific test-authoring rules (async UI flushing, server sanitizer runtime vs. browser mode, disposable Postgres pooling, mock autospec enforcement, child-goroutine fatal traps, strict test macros, native ABI/sanitizers) to the matching stack pack when installed (`stack-typescript`'s `references/testing-and-perf.md`, `stack-web-ui`'s `references/testing-and-perf.md`, `stack-postgres-data`'s `references/testing-and-perf.md`, `stack-python`'s `references/testing-and-perf.md`, `stack-go`'s `references/testing-and-perf.md`, `stack-rust`'s `references/testing-and-perf.md`, `stack-c-cpp`'s `references/testing-and-perf.md`), or inspect the repo's existing boundary tests when absent.

## 5. Feature and Side-Effect Inventory Matrix

Check every feature slice against all applicable states and observable boundaries before locking Pack A oracles:

| Dimension | Observable Cases to Cover (Skip Only When N/A by Spec) |
| --- | --- |
| **Core states** | `happy`, `empty`, `loading`, `error` |
| **Transitions & races** | `retry` (idempotency), `cancel` (abort/rollback), `refresh` (reload durability), `concurrent edit` (conflict/versioning) |
| **Authz / role matrix** | Unauthenticated (`401`), unauthorized role/BFLA (`403`), cross-tenant/non-owner BOLA (`403`/`404`), allowed principal (`2xx`) |
| **Sync side effects** | Durable DB writes/constraints, exact HTTP/CLI output, validation error shape, cache invalidation |
| **Async side effects** | Emitted emails, outbound webhooks (idempotency key), background jobs/outbox rows, audit-log entries |
