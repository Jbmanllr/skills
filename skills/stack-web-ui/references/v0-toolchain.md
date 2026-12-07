# Web UI V0/V1 Toolchain

Clean OSI-permissive static React/JSX/a11y checks, real-browser component and E2E runners, visual regression tools, and deterministic frontend byte/memory gates. Invoke only tools configured in the repository or explicitly chosen for the project.

## 1. Clean OSI Static React, JSX, and A11y Guards (Zero `react-doctor`)

| Tool & License | Role | Critical Traps and Safeguards |
| :--- | :--- | :--- |
| **`eslint-plugin-react-hooks` + React Compiler** (`MIT`) | Rules of Hooks, stale closures, impure render mutation, and React Compiler memoization diagnostics. | Enforce as blocking errors in CI; never suppress Compiler purity errors globally — bisect regressions with tracked `"use no memo"` tickets only. |
| **`oxlint` (`jsx-a11y` + React rules)** (`MIT`, `v1.97+`) | Native Rust JSX accessibility and React correctness checks (`oxlint --deny-warnings`). | Static JSX AST rules catch missing `alt`, `<div onClick>`, and invalid ARIA props in milliseconds, but remain blind to CSS contrast, runtime ARIA, and layout. |
| **`eslint-plugin-jsx-a11y`** (`MIT`, `v6.10+`) | ESLint JSX accessibility rules when already running ESLint flat config. | Configure the `components` mapping for custom design-system wrappers (`Button`, `Input`, `Link`) or custom elements silently escape static checks. |
| **`eslint-plugin-testing-library` + `eslint-plugin-jest-dom`** (`MIT`) | Testing Library async query discipline and semantic DOM matchers in ESLint. | Enforce `findBy*`/role queries, ban redundant manual `act()` wrappers around RTL calls, and prefer explicit DOM matchers (`toBeVisible`, `toHaveAccessibleName`) over raw DOM node checks. |

### Hard Exclusion: `millionco/react-doctor`

Do **not** invoke or vendor `millionco/react-doctor`. Its license is a non-OSI `Modified-MIT` variant restricting AI training and large-scale commercial use, and its default workflow relies on unpinned remote download-and-execute prompt fetches. Replace it entirely with `eslint-plugin-react-hooks`, React Compiler diagnostics, and `oxlint` (`MIT`).

## 2. Real-Browser Component, Story, and E2E Runners (2026 Retirements)

- **`Vitest 5.1+` Browser Mode (`@vitest/browser-playwright`, `MIT`, stable since 4.0):** Replaces synthetic `happy-dom` and `jsdom` for components relying on real CSS layout, `<dialog>`/Popover top-layer, observers, or HTML sanitization. **Retire `happy-dom`:** `happy-dom` hid real DOMPurify inline-event sanitization bugs and suffered critical RCE vulnerabilities (`CVE-2025-61927`, `CVE-2026-33943`).
- **`@storybook/addon-vitest` (`Storybook v11+`, `MIT`):** Runs Storybook `play` interactions and `@storybook/addon-a11y` directly inside Vitest Browser Mode. **Retire `storybookjs/test-runner` (ARCHIVED `2026-11-18`):** official support ended in Storybook 11; migrate to `@storybook/addon-vitest` + `composeStories`.
- **`Playwright 1.65+` (`Apache-2.0`):** Cross-browser E2E (Chromium, Firefox, WebKit), `routeWebSocket`, `toHaveScreenshot()`, CLS `PerformanceObserver`, and `@axe-core/playwright`. **2026 breaking change:** `@playwright/experimental-ct-*` packages were removed and unpublished — migrate component tests to `mount('story-id')` against your own dev server (or Vitest Browser Mode).

## 3. Visual Regression (VRT) and Rendered Accessibility

- **`Argos` (`v8.0+`, `MIT` OSS + SaaS) or pinned Linux Docker `Playwright toHaveScreenshot()`:** Eliminates macOS-vs-Linux font and subpixel rendering drift. **Retire `lost-pixel` (ARCHIVED `2026-04-22`, sunset):** do not adopt or configure `lost-pixel`. (`Chromatic` `MIT` CLI + commercial SaaS remains active for Storybook-native teams.)
- **`axe-core` / `@axe-core/playwright` (`v4.14+`, `MPL-2.0`):** Runs rendered-DOM WCAG 2.1/2.2 A/AA checks with near-zero false positives on `violations` while separating manual items into `incomplete`. **Trap:** `axe-core` scans only the **currently rendered DOM state** — open every modal, drawer, tooltip, validation error, and dark-mode theme after CSS transitions settle, and pair with scripted keyboard/focus + manual WCAG-EM AT audits (see [a11y-rendering.md](a11y-rendering.md)).
- **`Pa11y` / `pa11y-ci` (`LGPL-3.0`):** Batch static/SSR URL checks only; weaker on authenticated or stateful SPA journeys than running `@axe-core/playwright` inside Playwright E2E flows.

## 4. Bundle Byte Budgets and Runtime Performance (`V0` vs `V1`)

- **`size-limit` (`14.3+`, `MIT`) — `V0` Blocking on Brotli Bytes ONLY:**
  - Gate PR CI strictly on compressed **brotli bytes** (`@size-limit/file`, `@size-limit/esbuild`, `@size-limit/webpack`) with pinned Node, lockfile, bundler entrypoints, and explicit build feature-flag env vars (preventing developer `.env.local` toggles from skewing local vs CI budgets).
  - **REJECT `@size-limit/time` as a blocking `V0` gate:** its headless-Chrome execution-time plugin suffers severe shared-CI variance.
  - Diagnose budget overruns with `webpack-bundle-analyzer` or `rollup-plugin-visualizer` (`MIT`).
- **`Lighthouse CI` (`@lhci/cli` `v0.16+`, `Apache-2.0`) — Strict `V0` vs `V1` Split:**
  - Safe for `V0` gating: resource byte limits, DOM/a11y assertions, and missing image `width`/`height`/`aspect-ratio`.
  - Strictly **`V1` advisory ONLY:** throttled lab LCP, TBT, and performance scores (`2.2-3.1 s` LCP standard deviation on CI runners even with `numberOfRuns=5`). Never hard-block PRs on single-run LHCI LCP; track real user metrics via CrUX/RUM.
- **`Meta memlab` (`v2.0.7+`, `MIT`, `V1`):** Runs 3-snapshot (`baseline -> target -> revert`) Chromium heap diffs to catch detached DOM trees and retained SPA closures across route transitions.
