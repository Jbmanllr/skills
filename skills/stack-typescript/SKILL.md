---
name: stack-typescript
description: "TypeScript 7, Node, and Bun specialist for strict types, ESM/CJS exports, oxlint/Biome/knip/dependency-cruiser V0 gates, Vitest, MSW, and StrykerJS. Use when working in TypeScript or JavaScript projects."
license: MIT
compatibility: "Targets TypeScript 7.0+ (or TS 6.0.x ESLint repos), Node.js >= 22, or Bun projects; V0 tools are optional and invoked only when configured in project manifests or CI."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  version: "0.1.0"
---

# TypeScript, Node, and Bun Engineering Pack

Slow-changing type soundness, ESM/CJS packaging, deterministic `V0` toolchain, review, and verification invariants for TypeScript and JavaScript repositories.

## 1. Detect Context and Precedence

Resolve stack knowledge strictly through this 4-level ladder before writing code, tests, or review findings:

1. **Level 1 — Base-Ref Repo Policy (Highest Precedence):** Read `AGENTS.md` (or repo policy docs) for `release_status` (`pre-release` vs `released`; default `released` when unstated), configured scripts, and CI rules from the base branch. Keep the repository's chosen linter, formatter, and runner intact.
2. **Level 2 — Project-Local and Package-Embedded 1st-Party Skills:** Inspect local `.agents/skills/` and installed package docs (`node_modules/<pkg>/AGENTS.md`, `node_modules/<pkg>/SKILL.md`, `node_modules/<pkg>/docs/README.md`, `node_modules/next/dist/docs/`) in read-only mode. Defer fast-moving framework APIs (Next.js, Turborepo, Effect, Solid, Hono, NestJS, tRPC, Prisma, Drizzle, Rolldown/tsdown) to Level 2 skills; read local files only without fetching remote scripts or installing unpinned packages.
3. **Level 3 — Single Slot of This Pack:** Combine Level 2 framework API guidance with **exactly one** reference slot below for orthogonal `V0` gates, soundness invariants, anti-FP review calibration, or test rigor.
4. **Level 4 — Manifest Fallback:** Confirm active TypeScript (`7.0+` vs `6.0.x`), Node (`>= 22`), Bun, package manager, and configured scripts from `package.json`, `tsconfig.json`, and lockfiles before running commands.

## 2. Single-Slot Routing Table

Load **only one** reference slot per task or fresh-context worker to avoid context dilution:

| Current Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- |
| Running deterministic typecheck, lint, format, cycle, dead-code, export, or supply-chain gates (`V0`) (`evidence-review` Pass 0 / `harness-gating` / `software-design` / `untangle-evolve`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| Designing strict L4 types, ESM/CJS boundaries, async cleanup, error contracts, or deep module seams (`system-architect` / `software-design` / `untangle-evolve`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| Reviewing diffs or auditing TS/Node/Bun defects with anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| Writing type/async/property/mutation tests, MSW stubs, or V8 benchmarks (`spec-tdd` / `harness-gating` / `proof-pruning`) | [references/testing-and-perf.md](references/testing-and-perf.md) |

## 3. Minimal Quick-Check Gate and Handoffs

- **Run repo `V0` checks first:** Invoke the project's configured typecheck, lint, format, and test scripts with unmasked exit codes (`bash -euo pipefail` or log-file exit capture) and verify at least one test executes. If `harness-gating` is installed, wrap gates with its `scripts/harness-gate.mjs` and its `scripts/floor-guard.mjs`.
- **Node native type-stripping trap:** Executing `.ts` files directly in Node 22/24/26 ignores `tsconfig.json` and runs zero static typechecks. Always pair `node --test` with `tsc --noEmit`.
- **Release-status switch:**
  - **`pre-release`:** Enforce strict types, lint, cycles, dead code, and unit/boundary tests; skip public export SemVer freezes and API breaking-change diff gates (`publint`/`attw` still catch broken local exports when publishing packages).
  - **`released`:** Enforce packed-tarball export verification (`publint` + `attw --pack`) and wire/API diff gates (`oasdiff` / `graphql-inspector`) from [references/v0-toolchain.md](references/v0-toolchain.md).
- **Execution isolation:** If your host supports parallel subagents, run orthogonal review or verification slices in **fresh context windows** loading one reference slot each; otherwise execute each slice sequentially with a clean context reset between slots.
- **Cross-stack handoffs:**
  - When changes touch SQL schemas, migrations, or RLS policies, load `stack-postgres-data`'s `references/migrations-rls.md` and its `references/v0-toolchain.md` if installed; otherwise inspect emitted SQL migrations and repo release status directly.
  - When changes touch React components, browser DOM, CSS, or WCAG accessibility, load `stack-web-ui`'s `references/v0-toolchain.md` and its `references/a11y-rendering.md` if installed; otherwise verify against real browser checks configured in the repo.
  - For diff-scoped mutation audit rules or suite pruning, load `proof-pruning`'s `references/diff-mutation-audit.md` if installed; otherwise prove zero unique mutant kills before deleting tests.

**Done when:** configured `V0` typecheck, lint, format, and boundary gates pass with zero unwaived errors, at least one real test executes without masked exit codes, release-status packaging checks match `AGENTS.md`, and any review finding cites concrete code evidence passing the anti-FP shield.
