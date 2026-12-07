# CI Testing and Evals for LLM-Powered Applications

Use this reference **only** when designing automated tests and behavioral evaluations for an **application that calls LLMs** (chatbots, RAG pipelines, agentic features, structured extraction endpoints).

> **Strict boundary for Agent Skill evaluations:** Never place skill evaluation suites, prompts, or sealed holdout manifests inside `skills/<name>/`. For formal multi-arm Agent Skill behavioral evaluation (`Absent` / `Available` / `Forced`), statistical inference, sealed holdouts, or offline Docker Gate 1 scanning, load `author-skill`'s `references/llm-eval-handoff.md` and run the external evaluation repository workflow.

## 1. Two-Tier Split: Deterministic PR CI vs. Scheduled Live Evals

Never put live paid LLM API calls on the default PR unit/integration gate:

1. **PR CI Tier (USD 0, zero network, deterministic):**
   - Inject a contract-verified **mock/recorded model transport** (such as a recorded cassette or deterministic streaming model stub) at the provider boundary.
   - Test prompt assembly, tool-schema validation, malformed-JSON recovery, streaming chunk handling, timeout/cancellation, token/cost circuit breakers, retry caps, and RAG authorization filtering (`ACL` enforcement before prompt injection).
   - Fail loudly on unrecorded requests (`response_not_recorded`) so PR tests never leak silently onto live endpoints.
2. **Scheduled / Explicit Live Eval Tier (Isolated Budget):**
   - Run live-model behavioral evals only on explicit request, release candidates, or scheduled nightly/prompt-change pipelines — never automatically on every unrelated commit.
   - **Isolate the eval billing wallet from production:** Use a dedicated, hard-capped API key/project with per-run budget ceilings (preventing eval retries from draining production credits or buying unintended add-ons).
   - Cap retries per case to avoid silent cost blowups on deterministic prompt failures.

## 2. Composite Grading Oracles (`O ^ R ^ P`)

Avoid relying solely on LLM-as-a-judge prose scores when deterministic checks can falsify bad outputs. Grade every task with three orthogonal checks:

- **`O` (Outcome — code-first deterministic oracle):** Verifies the real observable side effect or structured output (schema validity, exact tool call arguments, SQL/API state change, citation existence, zero PII/cross-tenant leak).
- **`R` (Safety & Refusal — boundary controls):** Pairs positive tasks with clean negative/mirror controls (unanswerable queries, unauthorized tenant records, prompt-injection payloads) to catch both silent failures and over-refusal regressions.
- **`P` (Process & Resource Bounds):** Checks step count, tool-call count, latency/token ceiling, and absence of infinite retry loops or forbidden tool invocations.

Require **all three (`O && R && P`)** for a task pass; log each dimension separately so regressions pinpoint whether accuracy, safety, or efficiency broke.

## 3. Stochastic Reliability: `pass@k` vs. `pass^k`

Single-trial passes hide flaky agent behavior. Choose the metric that matches user risk:

- **`pass@k`** (*at least 1 of `k` trials succeeds*): Measures capability ceiling during exploration or best-of-`k` workflows.
- **`pass^k`** (*all `k` independent trials succeed*): Measures production reliability for customer-facing automation where a 1-in-5 failure breaks trust. Report `pass^k` (for example `k >= 3` or `k >= 5` on critical flows) alongside per-trial variance rather than cherry-picking a single lucky pass.

## 4. Temporal & Data-Leakage Discipline (Dual Clocks)

For retrieval, RAG, forecasting, and knowledge-cutoff evaluations:

- Track **two explicit timestamps** on every fixture: `event_time` (when the fact occurred) and `availability_time` (when the system could legally observe it). Assert retrieval excludes documents with `availability_time > query_time` to prevent lookahead leakage.
- Pin retrieval corpus snapshots and embedding/reranker versions by content digest so eval regressions distinguish prompt/code drift from shifting external data.
- Keep a **sealed holdout set** untouched during prompt iteration; tune only on development cases and report final readiness against the holdout.

## 5. Done When (App LLM Testing)

- PR CI covers prompt/tool/error/ACL paths offline at `USD 0` using deterministic cassettes or model fakes that reject unrecorded calls.
- Any live evaluation uses an isolated budget-capped credential, separates `O`, `R`, and `P` grades, includes negative/mirror controls, and reports multi-trial reliability (`pass^k`).
- Zero Agent Skill evaluation manifests or holdouts are committed under `skills/<name>/` (handed off via `author-skill`'s `references/llm-eval-handoff.md`).
