# Web UI V0/V1 Toolchain

Clean OSI-licensed static React/JSX/a11y checks, real-browser component and E2E runners, visual regression tools, and deterministic frontend byte/memory gates (exact SPDX identifiers listed per tool). Invoke only tools configured in the repository or explicitly chosen for the project.

## 1. Clean OSI Static React, JSX, and A11y Guards (Zero `react-doctor`)

| Tool & License | Role | Critical Traps and Safeguards |
| :--- | :--- | :--- |
| **`eslint-plugin-react-hooks` + React Compiler** (`MIT`) | Rules of Hooks, stale closures, impure render mutation, and React Compiler memoization diagnostics (when React Compiler is adopted). | Enforce as blocking errors in CI; never suppress Compiler purity errors globally — bisect regressions with tracked `"use no memo"` tickets only. |
| **`oxlint` (`react` + `jsx-a11y` plugins)** (`MIT`, `v1.97+`) | Native Rust JSX accessibility and React correctness checks. | **Default-off plugin trap:** Stock `oxlint --deny-warnings` exits `0` on `<img />` missing `alt` because `react` and `jsx-a11y` plugins are **off by default**! Enable plugins explicitly in config (or `--react-plugin --jsx-a11y-plugin`), inspect effective config, and prove enforcement with a **seeded failing JSX/a11y lint control** before counting green runs as coverage. Static AST rules remain blind to CSS contrast, runtime ARIA, and layout. |
| **`eslint-plugin-jsx-a11y`** (`MIT`, `v6.10+`) | ESLint JSX accessibility rules when already running ESLint flat config. | Configure the `components` mapping for custom design-system wrappers (`Button`, `Input`, `Link`) or custom elements silently escape static checks, and verify activation with a **seeded failing JSX/a11y control** (e.g., missing `alt` or `<div onClick>`). |
| **`eslint-plugin-testing-library` + `eslint-plugin-jest-dom`** (`MIT`) | Testing Library async query discipline and semantic DOM matchers in ESLint. | Enforce `findBy*`/role queries, ban redundant manual `act()` wrappers around RTL calls, and prefer explicit DOM matchers (`toBeVisible`, `toHaveAccessibleName`) over raw DOM node checks. |

### Hard Exclusion: `millionco/react-doctor`

Do **not** invoke or vendor `millionco/react-doctor`. Under repository OSI-only policy, its `react-doctor@0.9.23` Modified-MIT license restricts ML training/evaluation and reselling or offering a paid, hosted, or managed third-party service deriving substantially from the software (unrelated to internal organization size), and its packaged agent playbooks fetch mutable remote Markdown (separate from the local CLI scan). Replace it with `eslint-plugin-react-hooks`, React Compiler diagnostics where adopted, and explicitly enabled `oxlint` or `eslint-plugin-jsx-a11y` (`MIT`).

## 2. Real-Browser Component, Story, and E2E Runners

- **`Vitest 5.1+` Browser Mode (`@vitest/browser-playwright`, `MIT`, stable since 4.0):** Replaces synthetic `happy-dom` and `jsdom` for browser components relying on CSS layout, `<dialog>`/Popover top-layer, observers, focus order, or client-side HTML sanitization. **Avoid `happy-dom` for sanitization and browser layout:** keep vendor-rated **HIGH** VM/execution-isolation CVEs on affected older versions (`CVE-2025-61927` CVSS `7.2` HIGH `< 20.0.0`; `CVE-2026-33943` CVSS `8.8` HIGH `>= 15.10.0 < 20.8.8`) distinct from DOM/sanitizer fidelity evidence — for **server-side** DOMPurify sanitization, test against the actual deployed updated `jsdom` version (which DOMPurify officially supports on Node servers).
- **`@storybook/addon-vitest` (`Storybook v11+`, `MIT`):** Runs Storybook `play` interactions and `@storybook/addon-a11y` directly inside Vitest Browser Mode **for Vite-based Storybook builders** (for Webpack Storybook 10/11 projects, use an appropriate Playwright fallback rather than forcing an incompatible addon). `storybookjs/test-runner` is archived; gate migration on installed Storybook major and builder without filing churn findings against working pinned legacy setups.
- **`Playwright 1.65+` (`Apache-2.0`):** Cross-browser E2E (Chromium, Firefox, WebKit), `routeWebSocket`, `toHaveScreenshot()`, CLS `PerformanceObserver`, and `@axe-core/playwright`. New `@playwright/experimental-ct-*` package releases stopped (historical versions such as `1.62.1` remain fetchable); modern component mounting via `mount('story-id')` requires a project-owned story gallery (`baseURL`, story lookup, `window.mount`/`window.unmount`), not a bare app dev server. Gate migration on installed versions and a working gallery (or Vitest Browser Mode).

## 3. Visual Regression (VRT) and Rendered Accessibility

- **`Argos` (`v8.0+`, `MIT` OSS SDK + SaaS) or containerized `Playwright toHaveScreenshot()`:** Pin the capture OS, browser revision, fonts, and viewport inside one container/environment (or maintain separate baselines) — Argos is a comparison service/SDK and uploading screenshots captured on mixed developer OSes still drifts! `lost-pixel` is archived; do not adopt it. (`Chromatic` `MIT` CLI + commercial SaaS remains active for Storybook-native teams.)
- **`axe-core` / `@axe-core/playwright` (`v4.14+`, `MPL-2.0`):** Runs rendered-DOM WCAG 2.1/2.2 A/AA checks with near-zero false positives on `violations` while separating manual items into `incomplete`. **Trap:** `axe-core` scans only the **currently rendered DOM state** — open every modal, drawer, tooltip, validation error, and theme after CSS transitions settle, and pair with a separate accessibility pass for keyboard/focus journeys and human WCAG-EM audits (pointer: [a11y-rendering.md](a11y-rendering.md)).
- **`Pa11y` / `pa11y-ci` (`LGPL-3.0-only`):** Convenient for batch URL audits and supports pre-scan `actions` (login, filling inputs, clicking, waiting) for stateful flows; choose `@axe-core/playwright` when integrating with an existing Playwright journey harness yields stronger evidence or lower maintenance.

## 4. Bundle Byte Budgets and Runtime Performance (`V0` vs `V1`)

- **`size-limit` (`14.3+`, `MIT`) — `V0` Blocking on Brotli Bytes ONLY:**
  - Gate PR CI strictly on compressed **brotli bytes**, pinning Node, lockfile, bundler entrypoints, and explicit build feature-flag env vars (so `.env.local` cannot skew budgets). **Plugin pairing:** use `@size-limit/file` for already-built files; when bundling, combine `@size-limit/esbuild` or `@size-limit/webpack` **with** `@size-limit/file` (neither bundler plugin includes `/file` on its own!) or use a preset that bundles it. Verify numeric brotli output and confirm a deliberately exceeded local budget fails non-zero.
  - **REJECT `@size-limit/time` as a blocking `V0` gate:** its headless-Chrome execution-time plugin suffers shared-CI variance.
  - Diagnose budget overruns with `webpack-bundle-analyzer` or `rollup-plugin-visualizer` (`MIT`).
- **`Lighthouse CI` (`@lhci/cli` `v0.16+`, `Apache-2.0`) — Strict `V0` vs `V1` Split:**
  - Safe for `V0` gating: resource byte limits, DOM/a11y assertions, and missing image `width`/`height`/`aspect-ratio`.
  - Strictly **`V1` advisory ONLY:** throttled lab navigation LCP, TBT, and performance scores (measure CI variance directly on the named fixture; note default navigation runs execute **no user interactions**, so they measure LCP/TBT rather than INP — lab interaction latency requires a scripted interactive timespan). Never hard-block PRs on single-run LHCI LCP; track real user Web Vitals (`INP`, `LCP`, `CLS`) at **field p75 by device class** via CrUX/RUM.
- **`Meta memlab` (`v2.0.7+`, `MIT`, `V1`):** Runs 3-snapshot (`baseline -> target -> revert`) Chromium heap diffs to catch detached DOM trees and retained SPA closures across route transitions (inspect retainer paths before filing a leak).
