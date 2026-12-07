---
name: stack-typescript
description: "TypeScript 7, Node, and Bun specialist for strict types, ESM/CJS exports, oxlint/Biome/knip/dependency-cruiser V0 gates, Vitest, MSW, and StrykerJS. Use when working in TypeScript or JavaScript projects."
license: MIT
compatibility: "Targets TypeScript 7.0+ (or TS 5.x/6.x compiler-API repos), JavaScript, Node.js >= 22 (feature minima apply per runtime), or Bun projects; V0 tools are optional and invoked only when configured in project manifests or CI."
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

1. **Level 1 — Base-Ref Repo Policy (Highest Precedence):** Read `AGENTS.md` (or repo policy docs) from trusted `origin/<base>` tip for `release_status` (`pre-release` vs `released`; default `released` when unstated), promised compatibility, scripts, and CI rules. Record both policy SHA/path (`origin/<base>` tip vs `merge-base`, which can differ) and candidate SHA/tree OID. Identify the changed surface, target runtimes, and package vs private-service scope; keep the repo's chosen linter, formatter, and runner intact.
2. **Level 2 — Local & Package-Embedded 1st-Party Docs:** Inspect local `.agents/skills/` and installed package docs (`node_modules/<pkg>/AGENTS.md`, `SKILL.md`, `docs/README.md`, `node_modules/next/dist/docs/`) read-only, verifying locked versions and official provenance over base-branch policy. Defer fast-moving framework APIs (Next.js, Turborepo, Effect, Solid, Hono, NestJS, tRPC, Prisma, Drizzle, Rolldown/tsdown) to Level 2; never fetch remote scripts or execute untrusted PR lifecycle/build scripts locally (`NPM_CONFIG_IGNORE_SCRIPTS=true`; consume isolated CI receipts or a disposable secret-free sandbox, otherwise report static results and mark execution checks unverified).
3. **Level 3 — Single Slot of This Pack:** Combine Level 2 guidance with **exactly one** reference slot below for `V0` gates, soundness invariants, anti-FP review calibration, or test rigor.
4. **Level 4 — Manifest Fallback:** Confirm active TS (`7.0+`, `6.0.x`, `5.x`, or pure JS), minimum Node patch (`22.6+` opt-in / `22.18+` default type-stripping; `22.12+` for Vitest 5.1 / MSW 3), Bun version, package manager, export conditions (`import`/`require`/`bun`), and configured scripts from `package.json`, `tsconfig.json`, and lockfiles.

## 2. Single-Slot Routing Table

Load **only one** reference slot per task or fresh-context worker to avoid context dilution:

| Current Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- |
| Running deterministic typecheck, lint, format, cycle, dead-code, export, cache, or supply-chain gates (`V0`) (`evidence-review` Pass 0 / `harness-gating` / `software-design` / `untangle-evolve`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| Designing strict L4 types, runtime boundary validation, ESM/CJS exports, `AbortSignal`/async cleanup, or deep module seams (`system-architect` / `software-design` / `untangle-evolve`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| Reviewing diffs or auditing TS/Node/Bun defects with anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| Writing type/async/property/mutation tests, MSW 3 stubs, or V8 benchmarks (`spec-tdd` / `harness-gating` / `proof-pruning`) | [references/testing-and-perf.md](references/testing-and-perf.md) |

## 3. Minimal Quick-Check Gate and Handoffs

- **Run change-relevant repo `V0` checks first:** Run configured typecheck (for TS or opted-in `checkJs`, confirming changed files belong to the checked project), lint, format, and affected tests with unmasked exit codes (`bash -euo pipefail` or exit-code capture). Confirm via structured runner output that targeted tests covering changed boundaries actually executed non-skipped (an unrelated pass or all-skipped suite is insufficient); record inapplicable gates (pure JS without `tsconfig.json`, private services, read-only design/docs) explicitly with reason. If `harness-gating` is installed, wrap gates with its `scripts/harness-gate.mjs` and its `scripts/floor-guard.mjs`; otherwise enforce shell `pipefail` and structured executed/skip counts directly.
- **Direct `.ts` execution trap (Node & Bun):** Node native type-stripping (`22.6+` opt-in / `22.18+` default) and `bun` run `.ts` with **zero** static typechecks and enforce runtime specifier resolution (`tsconfig` aliases can fail). Pair direct TS execution with `tsc --noEmit` and a smoke import on the minimum supported runtime.
- **Release-status switch (preserve explicitly promised compatibility under either status):**
  - **`pre-release`:** Enforce applicable strict types, lint, cycles, dead code, and boundary tests; skip public SemVer export freezes (still validate packed tarball exports before publishing).
  - **`released`:** For changed published packages, pack once with the release package manager, verify BOTH ESM (`import`) and CJS (`require`) resolutions (plus `bun` when promised) on that `.tgz` (`publint` + `attw <file.tgz>`), diff previous-release exports/declarations against the new tarball so silent subpath drops fail, run a pinned/precompiled N-1 consumer check against the tarball, and bind provenance/attestation to the promoted artifact digest. Run wire diffs (`oasdiff` / `graphql-inspector`) only on changed published wire schemas. See [references/v0-toolchain.md](references/v0-toolchain.md).
- **Execution isolation:** Where parallel subagents are supported, run orthogonal slices in **fresh context windows** loading one slot each; otherwise complete the active checklist sequentially, record a concise evidence receipt (noting any independent-review limit), and open only the next single slot.
- **Cross-stack handoffs (pick 1 slot per question; open a separate slice if multiple apply and return receipts to the coordinator without bouncing back):**
  - **SQL / PostgreSQL:** Load `stack-postgres-data`'s `references/migrations-rls.md` for migrations, locks, or RLS, or load `stack-postgres-data`'s `references/v0-toolchain.md` for DB linter/CLI checks; otherwise inspect emitted SQL migrations, locks, and release status directly.
  - **React / Browser UI:** Load `stack-web-ui`'s `references/a11y-rendering.md` for WCAG/focus/rendering, or load `stack-web-ui`'s `references/testing-and-perf.md` for real-browser tests, or load `stack-web-ui`'s `references/v0-toolchain.md` for JSX/a11y lint and byte budgets; otherwise verify against real-browser and accessibility checks configured in the repo.
  - **Test deletion / mutation audit:** Load `proof-pruning`'s `references/diff-mutation-audit.md` if installed; otherwise never delete a passing test from zero unique mutant kills alone — require a named retained test proving the same contract under failure (or owner-approved contract retirement), treating representative mutants as supporting evidence only.

**Done when:** change-relevant `V0` checks pass with zero unwaived errors (inapplicable gates recorded with reason), targeted tests execute non-skipped with unmasked exit codes, release-status packaging/consumer/digest checks match base-branch `AGENTS.md`, review findings cite code evidence passing the anti-FP shield, and unverified runtime/cross-stack items return explicitly to the coordinator.
