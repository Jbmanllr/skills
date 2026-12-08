---
name: spec-tdd
description: "Write implementation-blind unit, integration, and regression tests from specs via vertical TDD, real doubles, and weak-assertion checks. Use for bug repros, PBT/contracts, RLS authz, WCAG a11y, or app LLM/RAG evals."
license: MIT
compatibility: Language-agnostic; optional weak-assert-scan script requires Node.js >= 22.20.0
metadata:
  internal: "true"
  layer: "generalist"
  suite: "software-testing"
  version: "0.1.0"
---

# Implementation-Blind TDD and Independent Oracles

Write tests that falsify buggy code rather than mirror it. Derive expected outcomes from specs, test at public seams, and observe each `RED` failure before `GREEN`. *(Skip strict RED-first TDD for throwaway exploratory UI/API spikes or unharnessed legacy seams needing characterization first.)*

## Core Invariants

1. **Pack A Implementation-Blind Oracles:** Seeing buggy code increases misguided tests (`8.4x` vs. fixed in Java Defects4J) and cuts fault detection (`-13.2%` to `-44.2%` in Java/Python; `>50%` weaker-model agentic drop). Derive inputs and exact outputs strictly from specs, schemas, and caller contracts in a **fresh context window** (zero candidate code loaded). *Sequential fallback:* write and lock oracle cases in a clean session before opening or editing prod code.
2. **Vertical TDD Slices:** Loop `one public seam -> RED -> minimal GREEN -> pure REFACTOR (no mixed feature edits) -> repeat`. Avoid bulk horizontal test drafting; keep slow repo-wide gates outside the inner loop.
3. **Real-Boundary Doubles:** Follow `real implementation -> contract-verified fake -> boundary stub -> spy -> interaction mock (last resort)`. Keep real DBs, migrations, and the real runtime when SQL, constraints, or layout/sanitization matter.
4. **TOGA Attribution:** Confirm each regression fails on its explicit assertion, not a setup crash. Assert exact outputs and HTTP/error codes (`403`, `422`), never weak negatives (`not.toBe(200)`) or wildcards (`expect.anything()`, `toBeDefined()`, `toBeTruthy()`).
5. **Untrusted-PR Firewall & `release_status`:** Read `AGENTS.md`, `GLOSSARY.md`, ADRs, and test config from trusted `origin/<base>` on untrusted PRs; never run untrusted scripts with local credentials (use isolated CI receipts or a secret-free sandbox). Honor owner-set `release_status` (default `released`): replace unpromised shapes in place under `pre-release`; preserve published contracts under `released`.

## Workflow

### Step 1 — Settle Spec & Choose Public Seams

1. Only `APPROVED` or `APPROVED_LOCAL_TWO_WAY` (`open_h1_owners: []`) clears upstream ADR sign-off. If two valid readings diverge, log both worked examples, leave the disputed row open for owner/`system-architect`, and proceed only on settled clauses.
2. Pick the smallest public boundary (route, service, CLI, domain module, UI journey), avoiding internals. Confirm seams when user is present (else pick and state the highest-leverage seam). Weigh SMURF over fixed ratios; see [references/pack-a-oracles-and-doubles.md](references/pack-a-oracles-and-doubles.md).

### Step 2 — Author Implementation-Blind RED Tests

1. Encode boundaries (`.5` rounding, zero/empty/max, denied roles, error shapes) from specs or hand calculations — never by calling the SUT or copying its formula.
2. For unknown bugs, load `diagnosing-bugs` if installed, then convert its 1-minimal reproducer into a Pack A `RED` test via [references/scientific-debugging.md](references/scientific-debugging.md) (standalone if absent).
3. Run the focused test via the canonical repo wrapper and record the observed `RED` failure and scenario ID.

### Step 3 — Minimal GREEN, Pure REFACTOR & Oracle Check

1. Write the minimal change to pass the `RED` scenario and rerun; do cleanup in a separate **pure REFACTOR** pass.
2. Run the 4-language scanner (`JS/TS, Python, Go, Rust`; `<skill-dir>` is this skill's directory), fix blocking errors, verify `unmeasured-pbt-precondition`, and manually audit `unsupportedFiles` (e.g., C/C++, Java, Swift):
   ```bash
   node <skill-dir>/scripts/weak-assert-scan.mjs --files <test-paths...> --format json
   ```
   *Manual fallback (no Node >= 22.20 / unsupported lang):* audit for zero-assertion blocks, weak negative HTTP checks, wildcards, empty catches, tautologies, and unmeasured PBT filters.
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

- **GREEN L4 design & fresh review:** Load `software-design`'s `references/deep-modules-and-types.md` (GREEN `L4`) or `evidence-review`'s `references/risk-routing-t0-t4.md` (read-only diff review) if installed; *fallback:* keep modules boundary-parsed and mark diffs `PENDING_INDEPENDENT_REVIEW`.
- **Exploratory QA graduation:** Consume `{id, replay, trigger, preconditions, steps, observed_failure, expected_oracle, paired_valid_control, normative_basis, observer_and_window, effect_status, target_revision, cheapest_layer}` from `exploratory-qa`'s `references/agentic-protocol-and-graduation.md` if installed (*fallback:* require minimal repro spec); for `replay: skipped-non-idempotent`, build `RED` against an isolated local double/sandbox (never replaying destructive actions on live/shared targets).
- **Harnesses & CI gates:** Load `harness-gating`'s `references/db-isolation-teardown.md`, its `references/counted-work-and-load.md`, or its `references/tiered-ci-and-economics.md` if installed (*fallback:* keep exit codes unmasked, use real services, avoid fixed sleeps).
- **Pruning / mutation / prod seams:** Load `proof-pruning`'s `references/diff-mutation-audit.md` or its `scripts/seam-scan.mjs` (prod `NODE_ENV === 'test'` scans) if installed (*fallback:* keep tests unless a surviving test proves the contract).
- **Skill behavioral evals:** Keep `evals/` and holdouts out of `skills/<name>/`; load `author-skill`'s `references/llm-eval-handoff.md` if installed (else external eval repo).
- **Stack packs (`<= 1` per slice; split cross-stack work into separate fresh slices):** Load the matching pack's `references/testing-and-perf.md` (`stack-typescript`, `stack-postgres-data` + `migrations-rls.md`, `stack-web-ui` + `a11y-rendering.md`, `stack-python`, `stack-go`, `stack-rust`, or `stack-c-cpp`) if installed (*fallback:* inspect manifests and sibling tests).

## Done When

- Every settled behavior has an observed spec-derived `RED` failure carrying the **exact RED scenario ID into the passing `GREEN` run** (disputed spec rows left open; exempt documented exploratory spikes or legacy characterization tests).
- `node <skill-dir>/scripts/weak-assert-scan.mjs --files <touched-tests> --format json` exits `0` and any `unsupportedFiles` (e.g., C/C++) are audited manually (or full manual audit without Node >= 22.20).
- Touched tests cross public seams with real doubles where feasible, pass with `>= 1` executed non-skipped test, and use zero prod `NODE_ENV === 'test'` branches (scan prod source via `proof-pruning`'s `scripts/seam-scan.mjs` if installed).
