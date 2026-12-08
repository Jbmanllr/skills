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

Slow-changing type soundness, ESM/CJS packaging, deterministic `V0` checks (distinct from environment-/runtime-sensitive `V1` measurements), review calibration, and verification invariants for TS/JS repos.

## 1. Detect Context and Precedence

Resolve guidance through this 4-level ladder before writing code, tests, or findings:

1. **Level 1 — Trusted Base Policy (Highest):** On PRs, read `AGENTS.md`, policy docs, and CI workflows strictly from the trusted `origin/<base>` tip (never `merge-base` for policy) for `release_status` (`pre-release` vs `released`; default `released`), promised compatibility, scripts, and CI rules; record policy SHA/path and candidate SHA/tree OID. On trusted local branches without a remote, cite the explicit local base ref/policy path; on untrusted PRs lacking `origin/<base>`, mark policy unverified. Keep the repo's chosen linter, formatter, and runner intact.
2. **Level 2 — Installed 1st-Party Docs:** Inspect `.agents/skills/` and installed `node_modules/` docs (`AGENTS.md`, `SKILL.md`, `node_modules/next/dist/docs/`) read-only. Verified package docs establish vendor API behavior at locked versions; Level 1 policy controls release contracts and project choices. Defer fast-moving framework APIs to Level 2.
3. **Level 3 — Single Slot of This Pack:** Pair Level 2 docs with **one** reference slot below per slice.
4. **Level 4 — Manifest Fallback:** Confirm TS/Node/Bun versions, PM, export conditions, and scripts from `package.json`, `tsconfig.json`, and lockfiles.

## 2. Single-Slot Routing Table

Load **only one** reference slot per task or fresh-context worker:

| Current Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- |
| Deterministic `V0` typecheck, lint, format, cycle, dead-code, export, cache, or supply-chain gates (`evidence-review` Pass 0 / `system-architect` / `software-design` / `untangle-evolve` / `proof-pruning`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| Strict L4 types, boundary parsing, ESM/CJS exports, `AbortSignal`/disposal, DB-client contract, or deep seams (`system-architect` / `software-design` / `untangle-evolve`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| Diff review or TS/Node/Bun defect audit with anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| Type/async/property/mutation tests, MSW 3 stubs, or `V1` V8 benchmarks (`spec-tdd` / `harness-gating` / `proof-pruning`) | [references/testing-and-perf.md](references/testing-and-perf.md) |

## 3. Minimal Quick-Check Gate and Handoffs

- **Untrusted-PR execution safety:** Never fetch remote scripts or run untrusted PR installs, hooks, or candidate scripts locally on a secret-bearing host (`NPM_CONFIG_IGNORE_SCRIPTS=true` does not block `npm run`/`test` and is ignored by `pnpm 11+`, Yarn Berry, and Bun; use PM-native controls in isolated sandboxes per [references/v0-toolchain.md](references/v0-toolchain.md)). Consume isolated CI receipts or run in a disposable secret-free sandbox; without isolation, inspect statically and mark execution checks **`UNVERIFIED_RUNTIME`**.
- **Change-relevant `V0` checks & direct `.ts` execution:** Confirm effective `tsconfig` covers changed files with semantic checking active (reject `noCheck: true`; handle composite refs per [references/v0-toolchain.md](references/v0-toolchain.md)). Plain `node`/`bun` execute `.ts` without typechecking — pair with `tsc` (or configured whole-project `bun check` on Bun `>= 1.4.3` matching policy) and runtime smoke imports. Run lint/format/tests with unmasked exit codes (`harness-gating`'s `scripts/harness-gate.mjs` and its `scripts/floor-guard.mjs` if installed; else `bash -euo pipefail`), confirming targeted tests executed non-skipped; log inapplicable gates with reason.
- **Release-status switch (honor promised compatibility under either status):**
  - **`pre-release`:** Enforce applicable types, lint, cycles, dead code, and boundary tests; replace internal interfaces in place and skip SemVer export freezes (still validate packed tarballs before publish).
  - **`released`:** Derive promised consumer modes (`import`, `require`, `nodenext`, `bun`) from policy and prior artifacts (never demand CJS on pure ESM), pack once with the release PM, and verify via `publint --strict`, profile-matched `attw`, prior-release diff, N-1 consumer check, and digest-bound provenance ([references/v0-toolchain.md](references/v0-toolchain.md)).
- **Execution isolation:** Run orthogonal slices in **fresh context windows** (1 slot each); else execute sequentially carrying a concise evidence receipt.
- **Cross-stack handoffs (open a separate fresh slice and return a concise receipt to the coordinator — never bounce between sibling packs in one worker):**
  - **PostgreSQL / DB-client contract:** Route SQL/migration/RLS to `stack-postgres-data`'s `references/migrations-rls.md` or its `references/v0-toolchain.md` in a separate slice (else inspect emitted SQL directly). When honoring a `stack-postgres-data` delegated client receipt here, verify `pg`/`postgres.js` TLS (`verify-full`), pool caps, acquire & query/statement timeouts, PgBouncer transaction-pooling compatibility, and cleanup safety, returning a receipt bound to the same deployment ([references/design-and-idioms.md](references/design-and-idioms.md)).
  - **React / Browser UI:** Route UI/a11y/browser work to `stack-web-ui`'s `references/a11y-rendering.md`, its `references/testing-and-perf.md`, or its `references/v0-toolchain.md` in a separate slice (else inspect browser/a11y checks directly).
  - **Test pruning:** Load `proof-pruning`'s `references/diff-mutation-audit.md` if installed (else require a named keeper proving the contract under failure before deleting tests).

**Done when:** applicable `V0` checks pass with zero unwaived errors, targeted tests execute non-skipped with unmasked exit codes, `release_status` checks match trusted base policy, findings clear the anti-FP shield, and unexecuted runtime checks return as `UNVERIFIED_RUNTIME`.
