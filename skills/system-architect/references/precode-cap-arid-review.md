# Pre-Code Architecture Evaluation (`ARID`, Grounding Audit, `CAP I–IV`, Pre-Mortem)

Load this reference **strictly in Fresh-Context Evaluation Mode** to stress-test a candidate RFC, spec, or ADR before writing production code (`<= 5` core invariants).

> **Hard Isolation Rule:** Never evaluate or approve an RFC/ADR in the same context window that authored it. Spawn a **fresh context window** (loading zero authoring CoT). *Clean-reset sequential fallback:* without subagents, save the candidate artifact and a public-contract-only excerpt to disk, start a clean session reset, and run Step 1 (`ARID`) before opening internals. If neither subagents nor clean reset exist, return the authored draft plus a review packet marked `PENDING_INDEPENDENT_EVALUATION` rather than self-approving.

## Five Falsifiable Invariants

### Invariant 1 — Blind `ARID` Public-Contract Exercise (Run FIRST, Internals Hidden)
Run this local adaptation of SEI ARID **before** inspecting implementation notes or live internal code so private knowledge cannot contaminate usability proof:
1. Read **only** the proposed public contract (signatures, schemas, error types, protocol/CLI/ABI usage contract) plus concrete caller tasks — with internal design notes and repo internals hidden.
2. **When callable interfaces change:** Write realistic caller stubs sized to the actual distinct consumer tasks (covering applicable scenarios such as primary happy path, expected domain-error branching, idempotent retry/duplicate delivery, pagination/streaming, cancellation/timeout, and boundary/multi-tenant inputs — never padding with artificial stubs for unused surfaces).
3. **When no callable interface changes** (e.g., pure deployment-topology, storage-engine, or failover ADR): Record **`ARID: N/A (no callable interface)`** with a one-line rationale and run a matching operational walkthrough (such as zone loss, failover, or rollback trace) instead.
4. Record every place where a caller must know internal details, write boilerplate glue, guess retryability, or lose type safety as a concrete **`ARID_INTERFACE_REVISION`**. Persist the stubs and revisions before disclosing internals for Invariants 2–4.

### Invariant 2 — Typed RFC Grounding Audit (Zero Ungrounded Descriptive Claims)
After saving `ARID` outputs, inspect the full candidate artifact and live repository state, classifying every claim by kind so intentional target changes are never misclassified as contradictions:
1. **Current observation (descriptive):** Verify referenced file paths, module boundaries, routes, tables/columns, lock modes, dependency versions, and CI commands against the pinned live tree. Demote unverified descriptive claims to **Open Questions** blocking one-way-door commitment; record live mismatches as **`BLOCKING_GROUNDING_DEFECT`** quoting the verbatim `file:line` anchor.
2. **Authoritative requirement or owner decision (normative):** Verify against its controlling artifact (signed spec, ADR, SLA, or regulatory policy). When live code violates a controlling contract, record the conflict with **both** sources and escalate rather than treating buggy code as intended spec.
3. **Measured claim:** Verify against a dated test, benchmark, or telemetry receipt (recording units and conditions).
4. **Proposed target behavior:** Evaluate via `CAP` and Pre-Mortem rather than flagging it for differing from current code.
5. **Calibrate against over-refusal:** When primary evidence confirms a claim, mark it `GROUNDED` and move on; **`0` blocking defects is a valid evaluation outcome**.

### Invariant 3 — Lightweight `CAP I–IV` Mini-ATAM Evaluation (Local Adaptation)
Evaluate the architecture against QAW scenarios using this local adaptation of SEI ATAM:
- **CAP I — Scenarios & Drivers:** Verify priority quality-attribute scenarios contain all 6 QAW parts, match the repo's `release_status` (`pre-release` vs `released`) and explicit compatibility promises, and reflect real load/failure profiles.
- **CAP II — Sensitivity & Tradeoff Points:** Name the exact decisions where a small change flips a quality attribute (**sensitivity points**, e.g., lease TTL vs GC pause, connection-pool limit, cache key/revocation epoch) or improves one attribute at another's expense (**tradeoff points**, e.g., synchronous consistency vs tail latency, multi-service split vs operational overhead).
- **CAP III — Risks vs. Non-Risks:** Classify unmitigated defects (missing write-time invariant enforcement, missing fencing tokens, dual writes without outbox/reconciliation, unbounded queues, missing confirmation check) as explicit **Risks**. Flag a missing `N-1` rollback path ONLY when mixed-version deployment, explicit compatibility promises, or supported downgrade policy require it — accept verified `pre-release` in-place replacement of confirmed disposable internal state as a **Non-Risk**. Explicitly record sound, justified choices as **Non-Risks** to prevent churn.
- **CAP IV — Minimal Remediation:** Attach the smallest architectural adjustment and matched confirmation check (deterministic CI or operational drill/review with owner) needed to close each blocking risk.

### Invariant 4 — Dimensionally Checked Math-Filtered Pre-Mortem
Use prospective hindsight strictly to widen failure-mode discovery (never as an uncalibrated probability estimate):
1. Assume the architecture shipped and caused a major incident, data corruption, migration outage, or cost blowout six months later; enumerate concrete failure mechanisms across topology, state, contracts, security, and operations.
2. **Apply an engineering math & dimensional-analysis filter:** Keep scenarios backed by **unit-consistent arithmetic** or hard system constraints:
   - **Little's Law concurrency check (units explicit):** Convert offered arrival rate and resource holding time into concurrent demand before comparing against pool slots: `effective_arrival_rate [attempts/s] * mean_hold_time [s] > available_slots [slots]` (where `effective_arrival_rate = base_rate * retry_multiplier`), OR compare `effective_arrival_rate [attempts/s]` against measured sustainable throughput `[completions/s]` — always stating the resource, units, burst/tail assumptions, and headroom.
   - Other quantitative/structural checks: lock-wait duration vs query concurrency, worst-case fan-out multiplier x unit cost, single-region quorum loss, crash window between commit and dispatch/ack, or broken `N-1` consumer.
3. When quantitative rates are not yet measured, retain concrete **causal failure witnesses** paired with an observable falsification test/probe rather than inventing numbers; discard vague speculation ("what if traffic grows a lot?").

### Invariant 5 — Verdict, Downstream Handoff Header, and Irreducible `H1` Sign-Off
Emit a concise, evidence-first evaluation report without editing production source files:
1. **Handoff Header (consumed by `software-design`):** Record `artifact_revision`, `release_status`, `evaluated_repo_sha`, `verdict`, `approval_status` (`PENDING_H1_APPROVAL` | `APPROVED_LOCAL_TWO_WAY` | `REVISIONS_REQUIRED` | `BLOCKED_UNGROUNDED`), `target_scenario_ids`, and `open_h1_owners`.
2. **Verdict (mutually exclusive):**
   - **`READY_FOR_H1_APPROVAL`** (`approval_status: PENDING_H1_APPROVAL`) — zero blocking grounding defects, zero unmitigated `CAP` risks, `ARID` clean (or justified `N/A`), and one or more listed `H1` owner approvals remain.
   - **`READY_LOCAL_TWO_WAY`** (`approval_status: APPROVED_LOCAL_TWO_WAY`) — same clean criteria on a reversible two-way-door design with an **empty `H1` list**; team may proceed under local authority.
   - **`REVISIONS_REQUIRED`** — concrete `CAP`, `ARID`, or Pre-Mortem gaps with minimal remediations listed.
   - **`BLOCKED_UNGROUNDED`** — descriptive claims contradicted by live code, controlling-contract conflicts, or missing critical grounding evidence.
3. **Typed Grounding Ledger:** Confirmed anchors, demoted open questions, controlling-contract conflicts, and verbatim contradicting `file:line` quotes.
4. **`ARID` Log:** Public-only caller scenarios tested (or justified `N/A` + operational walkthrough) and required interface revisions.
5. **`H1` Human Authority Checklist:** Explicitly enumerate decisions only named human owners can approve (`CBAM` utility weights, risk-appetite tradeoffs, `GDPR` Art. 35 DPIA controller/DPO determinations, and one-way-door ADR commitments) — or explicitly state `None (two-way door)`.

**Done when:** Run in a fresh context or clean-reset session with blind `ARID` executed before reading internals; typed Grounding Audit, `CAP I–IV`, and unit-checked Pre-Mortem are complete; and the Handoff Header, mutually exclusive verdict, and `H1` checklist are emitted with zero production files modified.
