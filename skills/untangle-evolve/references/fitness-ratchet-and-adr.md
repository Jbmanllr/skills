# Calibrated CI Fitness Ratchets, Non-Functional Gates, and ADRs

Keep untangled boundaries from regressing back into structural debt by encoding stabilized invariants as calibrated diff-time CI fitness checks, script-generated maps, and concise ADRs.

## 1. Non-Functional Parity Gates (`non_functional_gates_passed`)

Before setting `step5_sha_locked_review.non_functional_gates_passed: true`, confirm the structural refactor did not quietly degrade security, performance, or accessibility:

- **Authorization & tenant isolation:** Re-run negative BOLA / cross-tenant isolation tests whenever handlers, middleware, queries, or repository helpers moved (load `spec-tdd`'s `references/security-rls-authz.md` or `stack-postgres-data`'s `references/migrations-rls.md` if installed).
- **Counted-work & N+1 budgets:** Confirm moved queries, parsers, or config reads did not introduce per-item N+1 queries or repeated work on shared paths (load `harness-gating`'s `references/counted-work-and-load.md` if installed; *fallback:* assert deterministic query/call counts in an integration test).
- **Skip & coverage ratchets:** Verify zero unapproved test skips, zero dropped test IDs, and zero widened lint suppressions via `harness-gating`'s `scripts/floor-guard.mjs` and its `references/flakiness-and-ratchets.md` if installed.
- **UI accessibility & rendering:** When untangling shared UI components, confirm semantic landmarks, focus order, keyboard flows, and automated a11y checks stayed green (load `stack-web-ui`'s `references/a11y-rendering.md` if installed).

## 2. Calibrated CI Fitness Ratchet (`< 10%` eFP Ceiling)

Move stabilized architectural rules from prose checklists into diff-time static CI checks once a refactor settles across a subsystem:
- **Effective false-positive ceiling (`< 10%` eFP; `0%` on compile gates):** Narrow every rule to concrete, mechanical violations (banned cross-context imports, banned retired legacy helper, cyclic dependency prevention, required boundary entrypoint). Drop or tighten any noisy rule before making it blocking.
- **Mandatory Red-Green crossing proof (`step6_ci_fitness_ratchet.red_green_crossing_proved`):** Before merging a new fitness rule:
  1. Seed one realistic violation and confirm the CI rule fails **red**.
  2. Remove the seeded violation and confirm the clean tree passes **green**.
- **Unused-suppression hygiene (`unused_suppressions: 0`):** Pair every new fitness or lint rule with an unused-suppression detector so inline disables cannot rot into dead noise or silently mask future regressions.
- **Stack-specific static fitness & boundary tools (DRY delegation):** Load at most one matching stack pack for language-native boundary linters, dead-code scanners, and ABI/type gates *(fallback: configure the repository's native linter/typecheck scripts)*:
  - `stack-typescript`: load its `references/v0-toolchain.md` and its `references/design-and-idioms.md`.
  - `stack-postgres-data`: load its `references/v0-toolchain.md` and its `references/migrations-rls.md`.
  - `stack-web-ui`: load its `references/v0-toolchain.md` and its `references/a11y-rendering.md`.
  - `stack-python`: load its `references/v0-toolchain.md`.
  - `stack-go`: load its `references/v0-toolchain.md`.
  - `stack-rust`: load its `references/v0-toolchain.md`.
  - `stack-c-cpp`: load its `references/v0-toolchain.md`.

## 3. Script-Generated Architecture Maps (Zero Stale-Doc Drift)

Hand-written architecture diagrams and directory inventories drift immediately after refactors and mislead future agents into overriding live code.
- Prefer **script-generated** dependency graphs, module boundary maps, and ownership tables rebuilt deterministically from source manifests and verified in CI (e.g., `docs:check` parity checks).
- When a refactor retires or relocates a module referenced in repository documentation or `GLOSSARY.md`, update or delete the stale reference in the same PR batch so docs stay synchronized with live code.

## 4. Minimal Boundary ADRs & `system-architect` Escalation

Write a short Architecture Decision Record only when untangling establishes a **durable boundary, ownership rule, or compatibility policy** that future changes must obey — skip ADRs for routine local cleanups:
- Keep each ADR concise: **Context** (observed structural hotspot), **Decision** (chosen bounded-context owner & contract), **Consequences** (tradeoffs & rejected alternative from Design It Twice), and **Enforcement** (exact CI fitness rule ID).
- When a refactor proposes introducing a new bounded context, splitting a shared datastore, or altering cross-team contracts, escalate via `route_queue[]` (`cross_team_boundary`) and load `system-architect`'s `references/specs-and-domain-modeling.md` and its `references/l3-boundaries-and-contracts.md` if installed.

**Done when:** Non-functional parity gates passed, every stabilized boundary invariant has a Red-Green-proved `< 10%` eFP CI fitness rule with `unused_suppressions: 0`, generated maps/docs match live code, and any durable cross-context boundary change is captured in a concise ADR.
