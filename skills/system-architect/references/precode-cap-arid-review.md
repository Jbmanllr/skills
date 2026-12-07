# Pre-Code Architecture Evaluation (`CAP I–IV`, Grounding Audit, `ARID`, Pre-Mortem)

Load this reference **strictly in Fresh-Context Evaluation Mode** to stress-test a candidate RFC, spec, or ADR before writing production code (`<= 5` core invariants).

> **Hard Isolation Rule:** Never evaluate or approve an RFC/ADR in the same context window that authored it. Spawn a **fresh context window** (loading only the candidate artifact, this reference, and live repository files — zero authoring CoT). *Clean-reset sequential fallback:* without subagents, start a clean session reset before loading the artifact and executing these checks.

## Five Falsifiable Invariants

### Invariant 1 — Lightweight `CAP I–IV` Mini-ATAM Evaluation
Evaluate the architecture incrementally against the spec's QAW scenarios without heavyweight multi-week review bureaucracy:
- **CAP I — Scenarios & Drivers:** Verify the highest-priority quality-attribute scenarios are concrete (all 6 QAW parts), match the repo's `release_status` (`pre-release` vs `released`), and reflect real system load/failure profiles.
- **CAP II — Sensitivity & Tradeoff Points:** Name the exact architectural decisions where a small change flips a quality attribute (**sensitivity points**, e.g., lease TTL vs GC pause, connection-pool limit, cache key tuple) or improves one attribute at another's expense (**tradeoff points**, e.g., synchronous consistency vs tail latency, multi-service split vs operational overhead).
- **CAP III — Risks vs. Non-Risks:** Classify unmitigated defects (missing fencing tokens, dual writes, unbounded queues, missing `N-1` rollback path, missing CI fitness check) as explicit **Risks**, and explicitly record sound, justified choices as **Non-Risks** so reviewers do not churn settled sound design.
- **CAP IV — Minimal Remediation:** Attach the smallest architectural adjustment and deterministic CI confirmation check needed to close each blocking risk.

### Invariant 2 — RFC Grounding Audit (Zero Ungrounded "Settled" Claims)
Verify every "settled" claim in the RFC/ADR against live repository state (never trust persuasive prose or stale docs):
1. Check every referenced file path, module boundary, API route, database table/column, lock mode, dependency version, and CI command against live source and manifests.
2. **Demote ungrounded claims:** Any claim presented as settled without a verified `file:line` anchor or executed measurement is immediately demoted to an **Open Question** that blocks one-way-door commitment.
3. **Flag contradictions:** Any claim contradicted by live code is recorded as a **`BLOCKING_GROUNDING_DEFECT`** quoting the verbatim contradicting `file:line` anchor.
4. **Calibrate against over-refusal:** When live code confirms the RFC's claim, mark it `GROUNDED` and move on; **`0` blocking defects is a valid evaluation outcome**.

### Invariant 3 — `ARID` Blind-Consumer Proof (`5–8` Caller Stubs)
Test proposed `L3` public APIs, module boundaries, or event contracts for real-world usability *before* implementation:
1. Read **only** the proposed public signatures, schemas, error types, and usage contract — deliberately hiding proposed internal implementation notes.
2. Write **`5–8` realistic caller stubs** spanning:
   - Primary happy path,
   - Expected domain-error handling (typed discriminant branching),
   - Idempotent retry / duplicate delivery,
   - Pagination, batching, or streaming consumption,
   - Caller cancellation / timeout handling,
   - Edge-case boundary inputs (empty, max-size, multi-tenant scope, or invalid state).
3. Record every place where a caller must know internal details, write boilerplate glue, guess error retryability, or lose type safety as a concrete **`ARID_INTERFACE_REVISION`**.

### Invariant 4 — Math-Filtered Pre-Mortem
Use prospective hindsight strictly to widen failure-mode discovery (never as an uncalibrated probability claim):
1. Assume the architecture shipped and caused a major incident, migration outage, or cost blowout six months later; list concrete failure explanations across topology, state, contracts, security, and operations.
2. **Apply an engineering math/constraint filter:** Keep **only** scenarios backed by explicit arithmetic or hard system constraints (e.g., `arrival_rate * retry_factor > pool_capacity`, lock acquisition duration vs active query concurrency, unbounded fan-out multiplier x unit cost, single-region quorum loss, or missing `N-1` backward reader).
3. Discard generic or unquantified speculation ("what if traffic grows a lot?") so the author receives only high-signal, falsifiable design risks.

### Invariant 5 — Verdict Contract and Irreducible `H1` Sign-Off
Emit a concise, evidence-first evaluation report without editing production source files:
1. **Verdict:**
   - `READY_FOR_H1_APPROVAL` — zero blocking grounding defects, zero unmitigated `CAP` risks, and `ARID` stubs clean; ready for human owner sign-off.
   - `REVISIONS_REQUIRED` — concrete `CAP`, `ARID`, or math-filtered Pre-Mortem gaps with minimal remediations listed.
   - `BLOCKED_UNGROUNDED` — settled claims contradicted by live code or missing critical `file:line` grounding.
2. **Grounding Ledger:** Confirmed anchors, demoted open questions, and verbatim contradicting `file:line` quotes.
3. **`ARID` Stub Log:** The `5–8` caller scenarios tested and any required interface revisions.
4. **`H1` Human Authority Checklist:** Explicitly enumerate decisions only the owner can approve — `CBAM` business-utility weights, risk-appetite tradeoffs, `GDPR` Art. 35 DPIA triggers, and one-way-door ADR commitment.

**Done when:** Run in a fresh context or clean-reset session; `CAP I–IV`, Grounding Audit, `ARID` `5–8` blind caller stubs, and math-filtered Pre-Mortem are complete; and a clear verdict plus `H1` decision checklist is delivered with zero production files modified.
