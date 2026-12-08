---
name: spec-tdd
description: "Write implementation-blind unit, integration, and regression tests from specs via vertical TDD and real doubles. Use for bug/debugging repros, property/contract oracles, RLS authz, WCAG a11y, or app LLM evals."
license: MIT
compatibility: Language-agnostic; optional weak-assert-scan script requires Node.js >= 22.0.0
metadata:
  internal: "true"
  layer: "generalist"
  version: "0.1.0"
---

# Implementation-Blind TDD and Independent Oracles

Write tests that falsify buggy code rather than mirror it. Derive expected outcomes from specs, test at public seams, and observe each `RED` failure before `GREEN`. *(Skip strict RED-first TDD for throwaway exploratory UI/API spikes or unharnessed legacy seams needing characterization first.)*

## Core Invariants

1. **Pack A Implementation-Blind Oracles:** Seeing buggy code before authoring assertions increases bug-confirming tests up to `8.4x` vs. fixed code in LLM studies and cuts fault detection `13%–44%` vs. spec-only (`>50%` loss in code-first agentic loops). Derive boundary inputs and exact expected outputs strictly from specs, schemas, and caller contracts in a **fresh context window** (zero candidate code loaded). *Sequential fallback:* write and lock oracle cases in a clean session before opening or editing production code.
2. **Vertical TDD Slices:** Loop `one public seam -> RED -> minimal GREEN -> pure REFACTOR (never mixing feature edits) -> repeat`. Avoid bulk horizontal test drafting and keep slow repo-wide gates outside the inner loop.
3. **Real-Boundary Doubles:** Follow `real implementation -> contract-verified fake -> boundary stub -> interaction mock (last resort)`. Keep real databases, migrations, and the real execution runtime when behavior depends on SQL, constraints, or layout/sanitization.
4. **TOGA Attribution:** Confirm each regression fails on its explicit assertion, not an incidental setup crash. Assert exact outputs and HTTP/error codes (`403`, `422`), never weak negatives (`not.toBe(200)`) or wildcards (`expect.anything()`, `toBeDefined()`, `toBeTruthy()`).
5. **Untrusted-PR Firewall & `release_status`:** Read `AGENTS.md`, `GLOSSARY.md`, ADRs, and test config from trusted `origin/<base>` on untrusted PRs; never run untrusted PR scripts with local credentials (use isolated CI receipts or a secret-free sandbox). Honor owner-set `release_status` (default `released`): replace unpromised shapes in place under `pre-release`; preserve published contracts under `released`.

## Workflow

### Step 1 — Settle Spec & Choose Public Seams

1. Check spec/ADR `approval_status`. If two valid readings predict different outputs, record both worked examples, leave the disputed row open for the spec owner or `system-architect`, and proceed only on settled clauses.
2. Pick the smallest public boundary (route, service, CLI, domain module, or UI journey) without touching internals. Confirm proposed seams when the user is present (else choose the highest-leverage seam and state it). Weigh SMURF dimensions over fixed ratios; see [references/pack-a-oracles-and-doubles.md](references/pack-a-oracles-and-doubles.md).

### Step 2 — Author Implementation-Blind RED Tests

1. Encode boundaries (`.5` rounding, zero/empty/max, denied roles, error shapes) from independent specs or hand calculations — never by calling the SUT or copying its formula.
2. For unknown bugs, load `diagnosing-bugs` if installed, then convert its 1-minimal reproducer into a Pack A `RED` test via [references/scientific-debugging.md](references/scientific-debugging.md) (standalone if absent).
3. Run the focused test via the canonical repo wrapper and record the observed `RED` failure.

### Step 3 — Minimal GREEN, Pure REFACTOR & Oracle Check

1. Write the minimal change to pass the `RED` test and rerun; do any structural cleanup in a separate **pure REFACTOR** pass (never mixing feature edits).
2. Run the bundled scanner (`<skill-dir>` is the directory containing this `SKILL.md`), fix every blocking error, verify advisories (`unmeasured-pbt-precondition`), and audit `unsupportedFiles`:
   ```bash
   node <skill-dir>/scripts/weak-assert-scan.mjs --files <test-paths...> --format json
   ```
   *Manual fallback (no Node >= 22):* audit touched tests for zero-assertion blocks, weak negative HTTP checks, wildcards, empty catches, tautologies, and unmeasured PBT filters.
3. On high-stakes boundaries (billing, authz, rounding, state machines), perturb the prod branch briefly to verify the oracle turns red, then restore cleanly.

## Specialized References

Load one reference per active branch:

| Branch / Trigger | Reference |
| --- | --- |
| Pack A protocol, SMURF seams, doubles ladder, TOGA, side-effect matrix | [references/pack-a-oracles-and-doubles.md](references/pack-a-oracles-and-doubles.md) |
| Property-based tests, `t-way` tables, metamorphic oracles, fuzzing | [references/pbt-fuzz-metamorphic.md](references/pbt-fuzz-metamorphic.md) |
| API contracts, RFC 9110 vs `Idempotency-Key`, webhooks, concurrency, ABI | [references/contracts-concurrency-abi.md](references/contracts-concurrency-abi.md) |
| Non-superuser RLS, authz matrices, negative TLS, auditable fixtures | [references/security-rls-authz.md](references/security-rls-authz.md) |
| WCAG 2.2 AA beyond scans, keyboard/AT, RTL/zoom, `@J0001` journeys | [references/a11y-visual-journeys.md](references/a11y-visual-journeys.md) |
| App LLM CI (cassettes, `pass^k`, `O ∧ R ∧ P`, isolated budget) | [references/app-llm-evals.md](references/app-llm-evals.md) |
| Unknown bugs, Duhem-Quine falsification, Delta Debugging to RED | [references/scientific-debugging.md](references/scientific-debugging.md) |
| Weak-assertion scanner (JS/TS, Python, Go, Rust) | [scripts/weak-assert-scan.mjs](scripts/weak-assert-scan.mjs) |

## Handoffs and Fallbacks

- **GREEN L4 design & fresh review:** Load `software-design`'s `references/deep-modules-and-types.md` (GREEN `L4`) or `evidence-review`'s `references/risk-routing-t0-t4.md` (read-only diff review); *fallback:* keep modules boundary-parsed and mark diffs `PENDING_INDEPENDENT_REVIEW`.
- **Exploratory QA graduation:** Consume `{trigger, preconditions, minimal_steps, deterministic_oracle, cheapest_layer}` from `exploratory-qa`'s `references/agentic-protocol-and-graduation.md` if installed (*fallback:* require a minimal repro spec first).
- **Harnesses & CI gates:** Load `harness-gating`'s `references/db-isolation-teardown.md` or its `references/tiered-ci-and-economics.md` if installed (*fallback:* keep exit codes unmasked, use real services, avoid fixed sleeps).
- **Pruning / mutation:** Load `proof-pruning`'s `references/diff-mutation-audit.md` if installed (*fallback:* keep tests unless a surviving test proves the same contract under failure).
- **Skill behavioral evals:** Keep `evals/` and holdouts out of `skills/<name>/`; load `author-skill`'s `references/llm-eval-handoff.md` if installed (else external eval repo).
- **Stack packs:** Load `stack-typescript`'s `references/testing-and-perf.md`, `stack-postgres-data`'s `references/testing-and-perf.md` and its `references/migrations-rls.md`, `stack-web-ui`'s `references/testing-and-perf.md` and its `references/a11y-rendering.md`, `stack-python`'s `references/testing-and-perf.md`, `stack-go`'s `references/testing-and-perf.md`, `stack-rust`'s `references/testing-and-perf.md`, or `stack-c-cpp`'s `references/testing-and-perf.md` if installed (*fallback:* inspect repo manifests and sibling tests).

## Done When

- Every settled behavior has an observed spec-derived `RED` failure before `GREEN` (disputed spec rows left open for the owner).
- `node <skill-dir>/scripts/weak-assert-scan.mjs --files <touched-tests> --format json` exits `0` (or manual audit without Node; check `unsupportedFiles`).
- Touched tests cross public seams with real doubles where feasible, pass with `>= 1` executed non-skipped test, and use zero prod `NODE_ENV === 'test'` branches.
