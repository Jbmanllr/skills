---
name: spec-tdd
description: "Write implementation-blind unit, integration, and regression tests from specs via vertical TDD slices, risk seams, and real doubles. Use for feature/bug-fix oracles, property or contract specs, RLS authz, or WCAG a11y."
license: MIT
compatibility: Language-agnostic; optional weak-assert-scan script requires Node.js >= 22.0.0
metadata:
  internal: "true"
  layer: "generalist"
  version: "0.1.0"
---

# Implementation-Blind TDD and Independent Oracles

Write tests that falsify buggy code rather than mirror it. Derive expected outcomes from independent specs, test at real public seams, and confirm each red failure before turning code green.

## Core Invariants

1. **Pack A Implementation-Blind Oracles:** Seeing candidate or buggy code before writing assertions halves fault recall and multiplies bug-confirming tests. Derive boundary inputs and exact expected outputs strictly from specs, schemas, and caller contracts while hiding candidate/buggy implementation in a **fresh context window** (zero candidate code loaded). *Clean-reset sequential fallback:* without subagents, write and lock the oracle cases in a fresh session before opening or writing production code.
2. **Vertical TDD Slices:** Loop `one public seam -> one failing (RED) test -> minimal GREEN code -> repeat`. Skip horizontal bulk test drafting and keep slow repo-wide gates outside the inner loop.
3. **Real-Boundary Doubles Over Mocks:** Follow `real implementation -> contract-verified fake -> boundary stub -> interaction mock (last resort)`. Keep real databases, migrations, and browsers when behavior depends on SQL semantics, constraints, or layout/sanitization.
4. **TOGA Prefix-vs-Assertion Attribution:** Confirm each regression fails on its explicit assertion rather than an uncaught setup crash. Assert exact outputs and HTTP/error codes (`403`, `422`), never weak negatives (`not.toBe(200)`) or wildcards (`expect.anything()`).
5. **Repo Policy First:** Read the repo's `AGENTS.md`, `GLOSSARY.md`, ADRs, and test config first; invoke the canonical test wrapper.

## Workflow

### Step 1 — Choose Risk-Shaped Public Seams

Pick the smallest public boundary (route, service entry, CLI, domain module, or UI journey) that observes behavior without touching internals. Confirm proposed seams with the user when present (else choose the highest-leverage seam and state it explicitly). Weigh speed, maintainability, utilization, reliability, and fidelity (SMURF) instead of fixed pyramid ratios; see [references/pack-a-oracles-and-doubles.md](references/pack-a-oracles-and-doubles.md).

### Step 2 — Author Implementation-Blind RED Tests

1. Encode boundary cases (`.5` rounding edges, zero/empty/max inputs, denied roles, error shapes) from independent specs or hand calculations — never by calling the SUT or copying its formula.
2. For unknown bugs, load `diagnosing-bugs` first when installed for deep root-cause diagnosis, then convert its 1-minimal reproducer into a permanent Pack A `RED` test via [references/scientific-debugging.md](references/scientific-debugging.md) (use that reference standalone if `diagnosing-bugs` is absent).
3. Run the focused test and record the observed `RED` assertion failure.

### Step 3 — Minimal GREEN and Oracle Check

1. Write the minimal change to pass the single `RED` test and rerun the focused suite.
2. Scan touched tests with the bundled checker, fix every blocking finding, verify any advisory heuristic (such as `unmeasured-pbt-precondition` runtime discard rate), and manually audit any `unsupportedFiles`:
   ```bash
   node scripts/weak-assert-scan.mjs --files <test-paths...> --format json
   ```
3. On high-stakes boundaries (billing, authz, rounding, state transitions), perturb the production branch briefly to confirm the oracle turns red, then restore cleanly.

## Specialized References

Load one reference at a time when its branch applies:

| Branch / Trigger | Reference |
| --- | --- |
| Pack A protocol, SMURF seams, doubles ladder, TOGA, feature/side-effect matrix | [references/pack-a-oracles-and-doubles.md](references/pack-a-oracles-and-doubles.md) |
| Property-based tests, `t-way` tables, metamorphic oracles, fuzzing | [references/pbt-fuzz-metamorphic.md](references/pbt-fuzz-metamorphic.md) |
| API contracts, RFC 9110 idempotence, webhooks, concurrency, ABI | [references/contracts-concurrency-abi.md](references/contracts-concurrency-abi.md) |
| Non-superuser RLS, authz matrices, negative TLS, auditable fixtures | [references/security-rls-authz.md](references/security-rls-authz.md) |
| WCAG 2.2 AA beyond scans, keyboard/AT, RTL/zoom, `@J0001` journeys | [references/a11y-visual-journeys.md](references/a11y-visual-journeys.md) |
| App LLM CI (cassettes, `pass^k`, `O ^ R ^ P`, isolated budget) | [references/app-llm-evals.md](references/app-llm-evals.md) |
| Unknown bugs, Duhem-Quine falsification, Delta Debugging to RED | [references/scientific-debugging.md](references/scientific-debugging.md) |
| Weak-assertion scanner (JS/TS, Python, Go, Rust) | [scripts/weak-assert-scan.mjs](scripts/weak-assert-scan.mjs) |

## Handoffs and Fallbacks

- **Exploratory QA `P0/P1` graduation:** Consume `{trigger, preconditions, minimal_steps, deterministic_oracle, cheapest_layer}` handoffs from `exploratory-qa`'s `references/agentic-protocol-and-graduation.md` if installed into Pack A `RED` specs. *Fallback:* require a minimal repro spec before authoring a regression test.
- **Harnesses, isolation, CI gates, flakiness:** Load `harness-gating`'s `references/db-isolation-teardown.md` or `harness-gating`'s `references/tiered-ci-and-economics.md` if installed. *Fallback:* follow repo test configs, keep exit codes unmasked, use real services, avoid fixed sleeps.
- **Pruning suites, prod seams, or diff mutation:** Load `proof-pruning`'s `references/diff-mutation-audit.md` if installed. *Fallback:* prove `0` unique mutant kills before deleting any existing test.
- **Skill behavioral evals:** Keep `evals/` and holdouts out of `skills/<name>/`; load `author-skill`'s `references/llm-eval-handoff.md` if installed (else hand off to the external eval repo).
- **Stack idioms:** Load `stack-typescript`'s `references/testing-and-perf.md`, `stack-postgres-data`'s `references/testing-and-perf.md` and its `references/migrations-rls.md`, `stack-web-ui`'s `references/a11y-rendering.md`, `stack-python`'s `references/testing-and-perf.md`, `stack-go`'s `references/testing-and-perf.md`, `stack-rust`'s `references/testing-and-perf.md`, or `stack-c-cpp`'s `references/testing-and-perf.md` if installed. *Fallback (including Apple/Swift and edge/desktop/mobile/CLI stacks):* inspect repository build/manifest configs, sibling boundary tests, and any optional per-repo stack packs when installed.

## Done When

- Every new or fixed behavior has an observed spec-derived `RED` log before `GREEN` code.
- `node scripts/weak-assert-scan.mjs --files <touched-tests> --format json` exits `0` (with any `unsupportedFiles` manually checked).
- Touched tests cross public seams with real doubles where feasible and pass with `>= 1` executed test.
- Zero tests depend on production `NODE_ENV === 'test'` branches or private helpers.
