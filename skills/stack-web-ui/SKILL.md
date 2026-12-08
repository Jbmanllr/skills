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

Clean-room OSI browser frontend engineering, React 19 invariants, CSS layout resilience, WCAG 2.2 accessibility, real-browser testing, and deterministic bundle byte gates.

## 1. Detect Context and Precedence

Resolve frontend knowledge strictly through this 4-level ladder before writing UI code, tests, or review findings:

1. **Level 1 — Base-Ref Repo Policy (Highest Precedence):** Read `AGENTS.md` (or repo policy docs) from the trusted base branch tip (`origin/<base>`) for `release_status` (`pre-release` vs `released`; default `released` when unstated), configured frontend scripts, supported browser matrix (Chromium, Firefox, WebKit), explicit compatibility promises, and CI gates, recording both the policy source SHA/path (`origin/<base>` tip vs `merge-base`) and the candidate SHA/tree OID.
2. **Level 2 — Project-Local and Package-Embedded Docs:** Inspect local `.agents/skills/`, installed 1st-party package docs (`node_modules/next/dist/docs/`, `node_modules/solid-js`), and official framework docs/skills (`shadcn/ui`, `angular/skills`, official Vue/Nuxt/SvelteKit docs) in read-only mode, using capability-neutral browser inspection or live browser developer tools when available. Treat community skill repos (such as `vuejs-ai/skills`, explicitly community-maintained rather than 1st-party) as optional guidance strictly subordinate to locked package versions and official framework documentation. Read local installed files only; never run unpinned remote download-and-execute scripts.
3. **Level 3 — Single Slot of This Pack:** Combine Level 2 framework guidance with **exactly one** reference slot below for clean OSI `V0` checks, React 19/CSS invariants, anti-FP review calibration, real-browser testing, or WCAG/rendering audits.
4. **Level 4 — Manifest Fallback:** Confirm framework version, bundler, supported browser projects, Vitest/Playwright/Storybook config, and `size-limit` budgets from `package.json` and repo configs before invoking commands.

## 2. Single-Slot Routing Table

Load **only one** reference slot per task or fresh-context worker to avoid context dilution:

| Current Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- |
| Running clean OSI React/JSX/a11y linters, `size-limit` bytes, Vitest Browser Mode, Playwright, Storybook 11, Argos, or `memlab` (`evidence-review` Pass 0 / `harness-gating` / `software-design` / `untangle-evolve`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| Designing React 19 Server Functions authz, `useActionState`/`useOptimistic` + stale-request guards, `Activity`/`ViewTransition`, semantic HTML/top-layer, or CSS layout (`system-architect` / `software-design` / `untangle-evolve`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| Reviewing UI, React, CSS, or accessibility diffs with anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| Authoring real-browser component/E2E tests, held-promise/overlap async tests, pinned VRT, session-window CLS, or bundle perf checks (`spec-tdd` / `harness-gating` / `proof-pruning` / `ops-readiness`) | [references/testing-and-perf.md](references/testing-and-perf.md) |
| Auditing or designing WCAG 2.2 AA engineering targets vs legal scope (EAA / ADA Title II), keyboard/focus/overlay contracts, RTL/bidi/CJK/zoom, or LoAF vs INP (`evidence-review` / `spec-tdd` / `system-architect` / `ops-readiness`) | [references/a11y-rendering.md](references/a11y-rendering.md) |

## 3. Minimal Quick-Check Gate and Handoffs

- **Clean OSI toolchain & active-rule proof:** Use `eslint-plugin-react-hooks`, React Compiler diagnostics (when adopted), and explicitly enabled JSX/a11y lint rules (`oxlint` with React + `jsx-a11y` plugins enabled, or `eslint-plugin-jsx-a11y`), proving rule activation against a seeded failing JSX/a11y control before counting green lint as coverage. Exclude `millionco/react-doctor` by OSI-only policy (non-OSI license restricting ML training/evaluation and paid/hosted/managed third-party offerings; packaged agent playbooks fetch mutable remote Markdown).
- **Real-browser, server sanitizer, and WCAG scope:** Run CSS layout, `<dialog>`/Popover top-layer, observer, and focus tests in real target browsers (not `happy-dom`/`jsdom`), while verifying **server-side** HTML sanitization (e.g., DOMPurify) in its actual deployed server DOM (preferring updated `jsdom` over `happy-dom`). Never treat `0` `axe-core` violations as WCAG compliance: pair multi-state automated scans (`violations` + `incomplete` triage) with scripted keyboard/focus journeys, complete-process scope mapping, and human assistive-technology audits.
- **Optional Lightpanda smoke pilot:** Only in repos opting into the Lightpanda non-visual smoke pilot, keep pinned Playwright/Chromium (plus affected supported WebKit/Firefox projects) as the mandatory baseline and delegate pilot eligibility, AGPL-3.0 external-binary guards, and exclusions to `harness-gating`'s `references/real-browser-harnesses.md` if installed; otherwise run all smoke and E2E specs on the repo's configured Playwright browsers.
- **Execution isolation:** If your host supports parallel subagents, run static/bundle checks, UI defect review, and WCAG/rendering audits in **fresh context windows** loading one reference slot each; otherwise finish the active checklist sequentially, record a concise evidence receipt (noting any remaining independent-review limit), and consult only the next single slot.
- **Cross-skill handoffs (select 1 slot per question; open a separate slice if multiple apply and return receipts to the coordinator without bouncing back):**
  - **TypeScript / Node / Bun:** Load `stack-typescript`'s `references/v0-toolchain.md` for `tsc`/ESM-CJS exports/`knip`/supply-chain checks, or load `stack-typescript`'s `references/design-and-idioms.md` for strict TS/async design, or load `stack-typescript`'s `references/testing-and-perf.md` for Vitest/MSW/StrykerJS rigor; otherwise run the repository's configured TypeScript typecheck, lint, and unit-test scripts directly.
  - **Browser harness vs cross-platform a11y:** Load `harness-gating`'s `references/real-browser-harnesses.md` for browser harness isolation, Lightpanda pilot rules, or pinned VRT parity, or load `spec-tdd`'s `references/a11y-visual-journeys.md` for cross-platform `@J0001` journey oracles; otherwise enforce fixed viewport/locale/timezone, target-browser execution, and keyboard/focus assertions directly.
  - **Live exploratory QA:** Load `exploratory-qa`'s `references/telemetry-a11y-security-probes.md` if installed for live post-build unscripted probing; otherwise run structured manual browser walkthroughs capturing console, network, and keyboard/focus evidence.

**Done when:** change-relevant configured `V0` gates (active-rule JSX/a11y lint, brotli byte budgets, target-browser journeys, and held-promise/overlap tests when async UI state changed) pass with unmasked exit codes, released component semantics and focus contracts are preserved, and any inapplicable gates, unverified assistive-technology checks, or conformance-scope gaps are returned explicitly to the coordinator.
