# Calibrated CI Fitness Ratchets, Non-Functional Gates, and ADRs

Keep untangled boundaries from regressing back into structural debt by encoding stabilized invariants as calibrated diff-time CI fitness checks, script-generated maps, and concise ADRs.

## 1. Non-Functional Parity Gates (`non_functional_gates_passed`)

Before setting `step5_sha_locked_review.non_functional_gates_passed: true`, confirm the structural refactor did not quietly degrade security, performance, or accessibility:

- **Authorization & tenant isolation:** Re-run negative BOLA / cross-tenant isolation tests whenever handlers, middleware, queries, or repository helpers moved (load `spec-tdd`'s `references/security-rls-authz.md` or, in a separate database slice, `stack-postgres-data`'s `references/migrations-rls.md` if installed).
- **Counted-work & N+1 budgets:** Confirm moved queries, parsers, or config reads did not introduce per-item N+1 queries or repeated work on shared paths (load `harness-gating`'s `references/counted-work-and-load.md` if installed; *fallback:* assert deterministic query/call counts in an integration test).
- **Skip & coverage ratchets:** Verify zero unapproved test skips, zero dropped test IDs, and zero widened lint suppressions via `harness-gating`'s `scripts/floor-guard.mjs` and its `references/flakiness-and-ratchets.md` if installed.
- **UI accessibility & rendering:** When untangling shared UI components, confirm semantic landmarks, focus order, keyboard flows, and automated a11y checks stayed green (load `stack-web-ui`'s `references/a11y-rendering.md` in its own slice if installed).

## 2. Calibrated CI Fitness Ratchet (Operational `< 10%` eFP Target)

Promote a stabilized architectural rule from prose checklists into diff-time static CI checks **when the invariant is mechanically detectable and recurring regression risk justifies rule maintenance cost** (skip synthetic rules for one-off local moves):
- **Rule-behavior Red-Green crossing proof (`step6_ci_fitness_ratchet.red_green_crossing_proved`):** Before landing a new fitness rule, verify its detection logic on a seeded pair:
  1. Seed one realistic violation and confirm the CI rule fails **red**.
  2. Remove the seeded violation and confirm the clean tree passes **green**.
  *(Note: a two-example Red-Green crossing tests rule firing/clean behavior only — it does **not** measure production false-positive rate.)*
- **Calibrated effective false-positive target (`< 10%` eFP operational target; `0%` on compile gates, informed by Google's Tricorder static-analysis practice):** Run candidate rules in advisory mode over a stated sampling window and record the **denominator** (total reviewed alerts, actionable vs dismissed counts, and dismissal reasons) from independently adjudicated developer reports. Mark insufficient sample explicitly before promoting a rule from advisory to blocking, and drop or narrow noisy rules.
- **Unused-suppression hygiene (`unused_suppressions: 0`):** Pair every new fitness or lint rule with an unused-suppression detector so inline disables cannot rot into dead noise or silently mask future regressions.
- **Stack-specific static fitness & boundary tools (strictly 1 slot per worker; DRY delegation):** Choose **one** matching stack-pack slot for the current phase; if a second slot is needed (e.g., migrations or a11y), spawn a separate worker slice returning its receipt to the coordinator *(fallback: configure the repository's native linter/typecheck scripts)*:
  - `stack-typescript`: load its `references/v0-toolchain.md` for static lint discovery, or its `references/design-and-idioms.md` (separate slice) for boundary idioms.
  - `stack-postgres-data`: load its `references/v0-toolchain.md` for toolchain checks, or its `references/migrations-rls.md` (separate slice) for DDL/RLS gates.
  - `stack-web-ui`: load its `references/v0-toolchain.md` for toolchain checks, or its `references/a11y-rendering.md` (separate slice) for UI a11y gates.
  - `stack-python`: load its `references/v0-toolchain.md`.
  - `stack-go`: load its `references/v0-toolchain.md`.
  - `stack-rust`: load its `references/v0-toolchain.md`.
  - `stack-c-cpp`: load its `references/v0-toolchain.md`.

## 3. Script-Generated Architecture Maps & Candidate-Lock Ordering

Hand-written architecture diagrams and directory inventories drift quickly after refactors and can mislead future agents into overriding live code.
- Prefer **script-generated** dependency graphs, module boundary maps, and ownership tables rebuilt deterministically from source manifests and verified in CI (e.g., `docs:check` parity checks).
- When a refactor retires or relocates a module referenced in repository documentation or `GLOSSARY.md`, update or delete the stale reference in the same PR batch so docs stay synchronized with live code.
- **Candidate-SHA parity for same-PR Phase 5 edits:** Land same-PR CI rules, generated maps, updated docs, and ADRs **before** Verify #2 and fresh Phase 4 review — or re-run Verify #2, Phase 4 Pass 3 review, and `scripts/untangle-transition-gate.mjs` against the post-Phase-5 `candidate_sha` so no receipt is left stale on an earlier commit. Record longer advisory burn-in calibration as a tracked follow-up when it spans beyond the PR batch budget.

## 4. Minimal Boundary ADRs & `system-architect` Escalation

Write a short Architecture Decision Record only when untangling establishes a **durable boundary, ownership rule, or compatibility policy** that future changes must obey — skip ADRs for routine local cleanups:
- Keep each ADR concise: **Context** (observed structural hotspot), **Decision** (chosen bounded-context owner & contract), **Consequences** (tradeoffs & rejected alternative from Design It Twice), and **Enforcement** (exact CI fitness rule ID).
- When a refactor proposes introducing a new bounded context, splitting a shared datastore, or altering cross-team contracts, escalate via `route_queue[]` (`cross_team_boundary`) and load `system-architect`'s `references/specs-and-domain-modeling.md` (or, for boundary/contract design in a separate slice, `system-architect`'s `references/l3-boundaries-and-contracts.md`) if installed.

**Done when:** Non-functional parity gates passed, every mechanically worthwhile stabilized boundary invariant has a Red-Green-proved rule calibrated through advisory burn-in with recorded FP denominator and `unused_suppressions: 0`, generated maps/docs match live code, any durable cross-context boundary change is captured in a concise ADR, and Verify #2 + Phase 4 receipts match the final post-Phase-5 candidate SHA.
