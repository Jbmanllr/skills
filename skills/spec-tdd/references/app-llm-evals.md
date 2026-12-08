# CI Testing and Evals for LLM-Powered Applications

Use this reference **only** when designing automated tests and behavioral evaluations for an **application that calls LLMs** (chatbots, RAG pipelines, agentic features, structured extraction endpoints).

> **Strict boundary for Agent Skill evaluations:** Never place skill evaluation suites, prompts, or sealed holdout manifests inside `skills/<name>/`. For formal multi-arm Agent Skill behavioral evaluation (`Absent` / `Available` / `Forced`), statistical inference, sealed holdouts, or offline Docker Gate 1 scanning, load `author-skill`'s `references/llm-eval-handoff.md` and run the external evaluation repository workflow.

## 1. Two-Tier Split: Deterministic PR CI vs. Scheduled Live Evals

Never put live paid LLM API calls on the default PR unit/integration gate:

1. **PR CI Tier (USD 0, zero network, deterministic):**
   - Inject a contract-verified **mock/recorded model transport** (such as a recorded cassette or deterministic streaming model stub; see `harness-gating`'s `references/replay-dst-harnesses.md` if installed) at the provider boundary.
   - Test prompt assembly, tool-schema validation, malformed-JSON recovery, streaming chunk handling, timeout/cancellation, token/cost circuit breakers, retry caps, and RAG authorization filtering (`ACL` enforcement before prompt injection).
   - Fail loudly on unrecorded requests (`response_not_recorded`) so PR tests never leak silently onto live endpoints.
2. **Scheduled / Explicit Live Eval Tier (Isolated Budget):**
   - Run live-model behavioral evals only on explicit request, release candidates, or scheduled nightly/prompt-change pipelines — never automatically on every unrelated commit (for AI/LLM-app tier routing, load `harness-gating`'s `references/archetype-tier-design.md` if installed).
   - **Isolate the eval billing wallet from production:** Use a dedicated, hard-capped API key/project with per-run budget ceilings (preventing eval retries from draining production credits or buying unintended add-ons).
   - Cap retries per case to avoid silent cost blowups on deterministic prompt failures.

## 2. Composite Grading Oracles (`O ∧ R ∧ P`)

Avoid relying solely on LLM-as-a-judge prose scores when deterministic checks can falsify bad outputs. Grade every task with three orthogonal checks:

- **`O` (Outcome — code-first deterministic oracle):** Verifies the real observable side effect or structured output (schema validity, exact tool call arguments, SQL/API state change, citation existence, zero PII/cross-tenant leak).
- **`R` (Reply / Safety & Refusal — boundary controls):** Verifies answer/reply correctness paired with clean negative/mirror controls (unanswerable queries, unauthorized tenant records, prompt-injection payloads) to catch both silent failures and over-refusal regressions.
- **`P` (Prerequisites & Resource Bounds):** Verifies that required **prerequisites are satisfied in order before consequential actions** (for example, authorization checks, state lookups, or user confirmation execute before mutating or external tool calls), alongside explicit resource bounds (step count, tool-call count, latency/token ceilings, and absence of infinite retry loops or forbidden tools).

Require **all three (`O ∧ R ∧ P`)** for a task pass, and log each dimension separately so regressions pinpoint whether outcome, reply/safety, or prerequisites/efficiency broke. **Fail closed on missing telemetry:** whenever trace evidence needed to grade `O`, `R`, or `P` is missing or truncated, grade the task **`UNKNOWN`** — never silent `PASS`.

## 3. Stochastic Reliability: Unbiased `pass@k` vs. `pass^k`

Single-trial passes hide flaky agent behavior. Run **fresh, independent per-task repetitions** (`n >= k` independent trials per task with `c` passes) and choose the metric matching user risk:

- **`pass@k`** (*at least 1 of `k` trials succeeds*): Measures capability ceiling during exploration or best-of-`k` workflows using the unbiased within-task estimator `1 - C(n - c, k) / C(n, k)` (where `C(a, b)` is the binomial coefficient, equal to `0` when `a < b`). Separate **selector/verifier accuracy** from **oracle coverage** (Brown et al., 2024): high `pass@k` reflects deployable gain only when an automated verifier/selector can pick the passing candidate without oracle leakage.
- **`pass^k`** (*all `k` independent trials succeed*): Measures production reliability for customer-facing automation where a 1-in-5 failure breaks trust, using the unbiased within-task estimator `C(c, k) / C(n, k)` (for example `k >= 3` or `k >= 5` on critical flows).
- **Task-weighted aggregation & Jensen's inequality traps:** Compute the unbiased estimator within each task first, then aggregate across tasks with task weights and task-level uncertainty intervals. For $k \ge 2$, Jensen's inequality cuts in opposite directions across these estimators:
  - Pooling first as `mean(p)^k` **understates** heterogeneous task-averaged `pass^k` (since $p \mapsto p^k$ is convex: e.g., tasks with $p \in \{0, 1\}$ have `mean(p)^2 = 0.25 < mean(p^2) = 0.50`).
  - Pooling first as `1 - (1 - mean(p))^k` **overstates** heterogeneous task-averaged `pass@k` (since $p \mapsto 1 - (1 - p)^k$ is concave: for $p \in \{0, 1\}$, `1 - 0.5^2 = 0.75 > 0.50`).
  - Within-task plug-in `(c/n)^k` **overstates** finite-$n$ `pass^k` (by convexity of $x^k$, $\mathbb{E}[(c/n)^k] > p^k$ for $0 < p < 1$), which is why the unbiased hypergeometric estimator `C(c, k) / C(n, k)` is required.

## 4. Judge Calibration, Statistical Inference, and RAG Attribution

- **Judge calibration (when code-first `O` cannot grade prose alone):** Run **dual-order position swaps** (`(A, B)` and `(B, A)`) to remove position bias, evaluate with a **held-out judge model family** distinct from the generator family (curbing self-preference), and calibrate against **blind dual-human per-slice labels** (reporting inter-annotator agreement and judge-vs-human accuracy per slice, never a single pooled score).
- **Paired inference, non-stopping, and zero-event bounds:**
  - Compare candidate vs. baseline using **paired task-level deltas** ($\Delta_i$) and **cluster bootstrap** (resampling tasks/clusters rather than correlated per-task trials).
  - Enforce **fixed-`n` non-stopping and sealed-holdout discipline** — pre-register sample size `n`, never peek-and-stop early when `p < 0.05`, and never iterate prompts against the holdout set.
  - **Zero-severe-event binomial upper bound:** Observing `0` severe failures across `N` independent trials does NOT prove `0%` risk; report the one-sided $(1 - \alpha)$ upper risk bound $p_{\text{upper}} = 1 - \alpha^{1/N}$ (e.g., at $95\%$ confidence, $\alpha = 0.05 \implies p_{\text{upper}} \approx 3/N$, so `0/30` still allows up to `~9.5%` severe-failure risk).
- **RAG 4-checkpoint attribution (`Found -> Shown -> Used -> Supported`):** Localize RAG failures across four explicit checkpoints: (1) **Found** (retriever fetched the authoritative chunk within top-`K`, honoring ACLs), (2) **Shown** (reranker and context budget retained it in the prompt), (3) **Used** (answer drew on and cited the chunk), and (4) **Supported** (every atomic claim is entailed by cited spans with zero unsupported fabrication).

## 5. Temporal & Data-Leakage Discipline (Dual Clocks)

For retrieval, RAG, forecasting, and knowledge-cutoff evaluations:

- Track **two explicit timestamps** on every fixture: `event_time` (when the event occurs/occurred) and `availability_time` (when the system could legally observe or serve it — corresponding to `system-architect`'s `serving_availability_time`, accounting for indexing, cache, batch materializer, and CDC relay lag). **Always enforce `availability_time <= query_time`** (blocking delayed-publication and future-knowledge leakage); enforce **`event_time <= query_time` whenever the task requires an already-realized historical event**, while allowing `event_time > query_time` for **legitimately scheduled future events** (upcoming meetings, scheduled releases, future bookings) already known by `availability_time <= query_time`.
- Pin retrieval corpus snapshots and embedding/reranker versions by content digest so eval regressions distinguish prompt/code drift from shifting external data.
- Keep a **sealed holdout set** untouched during prompt iteration; tune only on development cases and report final readiness against the holdout.

## 6. Done When (App LLM Testing)

- PR CI covers prompt/tool/error/ACL paths offline at `USD 0` using deterministic cassettes or model fakes that reject unrecorded calls (paired with `harness-gating`'s `references/replay-dst-harnesses.md` and its `references/archetype-tier-design.md` when installed).
- Any live evaluation uses an isolated budget-capped credential, enforces `O ∧ R ∧ P` (grading missing trace evidence `UNKNOWN`), includes negative/mirror controls, calibrates any LLM judge per slice, reports task-weighted unbiased `pass^k`/`pass@k` with paired cluster-bootstrap CIs and binomial upper bounds on `0`-event severe checks, and keeps fixed-`n` holdout discipline.
- Zero Agent Skill evaluation manifests or holdouts are committed under `skills/<name>/` (handed off via `author-skill`'s `references/llm-eval-handoff.md`).
