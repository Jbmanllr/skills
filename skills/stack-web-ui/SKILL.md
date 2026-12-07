---
name: stack-web-ui
description: "Web UI specialist for React 19, CSS layout, WCAG 2.2 accessibility, axe-core plus manual keyboard/AT audits, Vitest Browser Mode, Playwright, and bundle byte budgets. Use when working on browser frontends or UI."
license: MIT
compatibility: "Targets modern browser web applications (React 19+, Vue/Svelte/Angular/vanilla HTML+CSS); V0/V1 browser, a11y, and bundle tools are optional and invoked when configured."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  version: "0.1.0"
---

# Web UI, Accessibility, and Browser Engineering Pack

Clean-room MIT browser frontend engineering, React 19 invariants, CSS layout resilience, WCAG 2.2 accessibility, real-browser testing, and deterministic bundle byte gates.

## 1. Detect Context and Precedence

Resolve frontend knowledge strictly through this 4-level ladder before writing UI code, tests, or review findings:

1. **Level 1 — Base-Ref Repo Policy (Highest Precedence):** Read `AGENTS.md` (or repo policy docs) for `release_status` (`pre-release` vs `released`; default `released` when unstated), configured frontend scripts, browser targets, and CI gates from the base branch.
2. **Level 2 — Project-Local and Package-Embedded 1st-Party Skills:** Inspect local `.agents/skills/`, installed package docs (`node_modules/next/dist/docs/`, `node_modules/solid-js`), and locally installed 1st-party framework skill repos (`shadcn/ui`, `vuejs-ai/skills`, `angular/skills`) in read-only mode, using capability-neutral browser inspection or live DevTools debugging tools when available. Defer framework routing, caching, server/client boundaries, and design-system migrations to Level 2 skills; read local installed files only and never run unpinned remote download-and-execute scripts.
3. **Level 3 — Single Slot of This Pack:** Combine Level 2 framework API guidance with **exactly one** reference slot below for clean OSI `V0` checks, React 19/CSS invariants, anti-FP review calibration, real-browser testing, or WCAG/rendering audits.
4. **Level 4 — Manifest Fallback:** Confirm React/framework version, bundler, Vitest/Playwright/Storybook config, and `size-limit` budgets from `package.json` and repo configs before invoking commands.

## 2. Single-Slot Routing Table

Load **only one** reference slot per task or fresh-context worker to avoid context dilution:

| Current Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- |
| Running clean OSI React/JSX/a11y linters, `size-limit` bytes, Vitest Browser Mode, Playwright, Storybook 11, Argos, or `memlab` (`evidence-review` Pass 0 / `harness-gating` / `software-design` / `untangle-evolve`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| Designing React 19 Server Functions authz, `useActionState`/`useOptimistic`, `Activity`/`ViewTransition`, semantic HTML, or CSS layout (`system-architect` / `software-design` / `untangle-evolve`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| Reviewing UI, React, CSS, or accessibility diffs with anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| Authoring real-browser component/E2E tests, held-promise async tests, Docker VRT, CLS, or bundle perf checks (`spec-tdd` / `harness-gating` / `proof-pruning` / `ops-readiness`) | [references/testing-and-perf.md](references/testing-and-perf.md) |
| Auditing or designing WCAG 2.2 AA / EAA / ADA Title II compliance, keyboard/focus restoration, RTL/CJK/200–400% zoom, or INP/LoAF (`evidence-review` / `spec-tdd` / `system-architect` / `ops-readiness`) | [references/a11y-rendering.md](references/a11y-rendering.md) |

## 3. Minimal Quick-Check Gate and Handoffs

- **Clean OSI toolchain only:** Use `eslint-plugin-react-hooks`, React Compiler diagnostics, and `oxlint` `jsx-a11y` (or `eslint-plugin-jsx-a11y`). Never use `millionco/react-doctor` (non-OSI Modified-MIT restriction on AI training and large-scale commercial use, plus unpinned remote prompt scripts).
- **Real-browser and WCAG ceilings:** Never rely on `happy-dom`/`jsdom` for CSS layout, `<dialog>`/Popover top-layer, observers, or DOMPurify sanitization; never treat `0` `axe-core` errors (`30-41%` distinct-barrier ceiling) as WCAG 2.2 AA compliance without keyboard/focus journeys and human assistive-technology verification.
- **Optional non-visual browser smoke pilot (`Lightpanda 1.0.7`):** Treat Lightpanda strictly as a measured optional pilot (subject to open experimental constraints in `lightpanda-io/browser#3076`) with pinned Playwright/Chromium as the mandatory full baseline; delegate eligible `*.smoke.spec.ts` routing, external-binary AGPL-3.0 guards, and the 10 Chromium-mandatory exclusions to `harness-gating`'s `references/real-browser-harnesses.md` if installed, otherwise run all smoke and E2E specs on pinned Playwright/Chromium.
- **Execution isolation:** If your host supports parallel subagents, run static/bundle checks, UI defect review, and WCAG/rendering audits in **fresh context windows** loading one reference slot each; otherwise execute each slice sequentially with a clean context reset between slots.
- **Cross-skill handoffs:**
  - For TypeScript compiler strictness, ESM/CJS exports, `knip`, or `StrykerJS`, load `stack-typescript`'s `references/v0-toolchain.md` and its `references/testing-and-perf.md` if installed; otherwise run the repository's configured TypeScript typecheck, lint, and unit-test scripts directly.
  - For generic browser harness isolation, Lightpanda smoke eligibility, or cross-platform visual/a11y journey contracts, load `harness-gating`'s `references/real-browser-harnesses.md` or `spec-tdd`'s `references/a11y-visual-journeys.md` if installed; otherwise enforce fixed viewport/locale/timezone, real-browser execution, and keyboard/focus assertions directly.
  - For live post-build unscripted exploratory QA and runtime manual a11y/telemetry probes, load `exploratory-qa`'s `references/telemetry-a11y-security-probes.md` if installed; otherwise run structured manual browser walkthroughs capturing console, network, and keyboard/focus evidence.

**Done when:** configured React/JSX/a11y `V0` checks and brotli byte budgets pass, layout/security/async UI behaviors are verified in a real browser with held-promise success and error paths, interactive states pass `axe-core` plus scripted keyboard/focus journeys, and assistive-technology gaps are surfaced explicitly.
