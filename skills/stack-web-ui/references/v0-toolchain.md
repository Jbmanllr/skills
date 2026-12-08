# Web UI V0/V1 Toolchain

Clean OSI-licensed deterministic static/byte/browser gates (`V0`, distinct from environment-/runtime-sensitive `V1` lab/field performance measurements), exact SPDX identifiers, runnable exit-code recipes, and untrusted-PR execution guards. Invoke only tools configured in the repository or explicitly chosen for the project.

## 0. Untrusted-PR Execution Boundary & Runnable `V0` Receipt

- **NEVER execute untrusted PR configs, plugins, builds, or browsers locally on a secret-bearing host:** Invoking `eslint`, `vitest`, `playwright`, `next build`, `size-limit`, Storybook, `lhci`, or `memlab` loads attacker-controlled JS (`*.config.ts`, Vite/webpack plugins, `webServer` hooks) and install hooks. Consume isolated CI receipts bound to candidate SHA or run inside a disposable, secret-free sandbox; when unavailable, inspect statically and mark runtime checks **`UNVERIFIED_RUNTIME`**.
- **PM-native install suppression (inside isolated sandboxes):** Never rely on `NPM_CONFIG_IGNORE_SCRIPTS=true` alone across non-npm PMs — `npm` (`NPM_CONFIG_IGNORE_SCRIPTS=true`, noting explicit `npm run`/`npm test` still execute scripts), `pnpm 11+/12` (`PNPM_CONFIG_IGNORE_SCRIPTS=true pnpm install --ignore-scripts --ignore-pnpmfile --frozen-lockfile`), Yarn Berry (`YARN_ENABLE_SCRIPTS=false`, auditing `.yarn/plugins/` and workspace `postinstall` scripts), and Bun (explicit `bun install --ignore-scripts --frozen-lockfile` + `bunfig.toml`).
- **Runnable `V0` command & exit-code receipt template (trusted checkout or isolated sandbox only — invoke under `bash -euo pipefail`, NOT POSIX `sh`/`dash`, and use local-only `npx --no-install` or PM-native exec such as `pnpm exec` / `./node_modules/.bin/` so absent tools fail closed without remote fetches):**
  ```bash
  bash -euo pipefail -c '
    # Populate arrays from actual changed files / affected specs; run only configured repo gates:
    changed_files=("src/components/Dialog.tsx")
    component_specs=("src/components/Dialog.browser.test.tsx")
    # Escape regex metacharacters ([ ] ( ) $ +) for Playwright path filters (e.g. app/users/[id]/page.spec.ts):
    e2e_regex_filters=("app/users/\\[id\\]/page\\.spec\\.ts")

    npx --no-install oxlint --react-plugin --jsx-a11y-plugin -D react/rules-of-hooks --deny-warnings "${changed_files[@]}"
    npx --no-install vitest run --browser.headless --passWithNoTests=false --reporter=json --outputFile=vitest-report.json "${component_specs[@]}"
    npx --no-install playwright test --forbid-only --fail-on-flaky-tests --reporter=json "${e2e_regex_filters[@]}" > playwright-report.json
    npx --no-install size-limit
  '
  ```
  Verify unmasked exit codes via `bash -euo pipefail` (or `harness-gating`'s `scripts/harness-gate.mjs` if installed) AND assert **`executed > 0` non-skipped** tests covering the changed UI surface directly from the structured JSON/JUnit reporter output (an all-`test.skip` suite still exits `0` under `--passWithNoTests=false`!). Calibrate `--deny-warnings` to Level 1 base policy. Use forward slashes and regex-escape `[id]`/`(group)`/`$param` route paths when filtering Playwright specs (or use `--grep`/project filters).

## 1. Clean OSI Static React, JSX, and A11y Guards (Zero `react-doctor`)

| Tool & License | Role | Critical Traps and Safeguards |
| :--- | :--- | :--- |
| **`eslint-plugin-react-hooks` + React Compiler** (`MIT`) | Rules of Hooks, stale closures, impure render mutation, and Compiler memoization diagnostics (when adopted). | Enforce as blocking errors in CI; never suppress Compiler purity errors globally — bisect regressions with tracked `"use no memo"` tickets only. |
| **`oxlint` (`react` + `jsx-a11y` plugins)** (`MIT`, `v1.97+`) | Native Rust JSX accessibility and React correctness checks. | **Three critical traps:** (1) `react` and `jsx-a11y` are **off by default** (stock `oxlint --deny-warnings` exits `0` on `<img />` missing `alt`). (2) Even with `--react-plugin`, **`react/rules-of-hooks` sits in Oxlint's `pedantic` category (OFF by default!)** — enable explicitly via `-D react/rules-of-hooks` (or config `"react/rules-of-hooks": "error"`) when Oxlint guards Hooks, and prove activation with BOTH a seeded missing-`alt` control AND a seeded conditional-Hook control. (3) Setting `"plugins"` in `.oxlintrc.json` / `oxlint.config.ts` **overwrites the entire default plugin set** (`eslint`, `typescript`, `unicorn`, `oxc`), silently wiping core JS/TS lints unless you include them (`["eslint", "typescript", "unicorn", "oxc", "react", "jsx-a11y"]`), whereas CLI `--react-plugin --jsx-a11y-plugin` appends to defaults. Static AST rules remain blind to CSS contrast, runtime ARIA, and layout. |
| **`eslint-plugin-jsx-a11y`** (`MIT`, `v6.10+`) | ESLint JSX accessibility rules when already running ESLint flat config. | Configure the `components` mapping for custom design-system wrappers (`Button`, `Input`, `Link`) or custom elements silently escape static checks; verify with a seeded failing control. |
| **`eslint-plugin-testing-library` + `eslint-plugin-jest-dom`** (`MIT`) | Testing Library async query discipline and semantic DOM matchers. | Enforce `findBy*`/role queries, ban redundant manual `act()` wrappers around RTL calls, and prefer explicit DOM matchers (`toBeVisible`, `toHaveAccessibleName`). |

### Hard Exclusion: `millionco/react-doctor`

Do **not** invoke or vendor `millionco/react-doctor`. Under repository OSI-only policy, its `0.9.23` Modified-MIT license restricts ML training/evaluation and paid/hosted/managed third-party offerings, and its packaged playbooks fetch mutable remote Markdown. Replace it with `eslint-plugin-react-hooks`, React Compiler diagnostics where adopted, and explicitly enabled `oxlint` or `eslint-plugin-jsx-a11y` (`MIT`).

## 2. Real-Browser Component, Story, and E2E Runners

- **`Vitest 5.1+` Browser Mode (`@vitest/browser-playwright`, `MIT`, stable since 4.0):** Replaces synthetic `happy-dom` and `jsdom` for browser components relying on CSS layout, `<dialog>`/Popover top-layer, observers, focus order, or client-side HTML sanitization. **Authoritative `happy-dom` advisory & fidelity note:** Keep VM/execution-isolation advisories distinct from DOM/sanitizer fidelity evidence — check the pinned version per advisory when isolation matters (e.g., `CVE-2025-61927`: CNA CVSS 4.0 `7.2 HIGH` vs maintainer advisory `GHSA-37j7-fg3j-429f` CVSS 4.0 `9.4 CRITICAL` on `< 20.0.0`; `CVE-2026-33943` `8.8 HIGH` on `>= 15.10.0 < 20.8.8`; and follow-up incomplete-fix advisory `GHSA-834v-8h66-3h79` / `CVE-2026-115895` affecting `>=17.0.0 <21.0.4`, verified Dec 2026). For **server-side** DOMPurify sanitization, test against the actual deployed updated `jsdom` version (officially supported by DOMPurify on Node servers).
- **`@storybook/addon-vitest` (`Storybook v11+`, `MIT`):** Runs Storybook `play` interactions and `@storybook/addon-a11y` inside Vitest Browser Mode via the `storybookTest()` Vite plugin (using portable stories under the hood) **for Vite-based Storybook builders** (Webpack Storybook uses a Playwright fallback). `storybookjs/test-runner` is archived; gate migration on installed Storybook major and builder without filing churn findings against working pinned legacy setups.
- **`Playwright 1.65+` (`Apache-2.0`):** Cross-browser E2E (Chromium, Firefox, WebKit), `routeWebSocket`, `toHaveScreenshot()`, CLS `PerformanceObserver`, and `@axe-core/playwright`. New `@playwright/experimental-ct-*` updates stopped after `1.62`; modern component mounting via `mount('story-id')` requires a project-owned story gallery (`baseURL`, story lookup, `window.mount`/`window.unmount`).

## 3. Visual Regression (VRT) and Rendered Accessibility

- **`Argos` (`@argos-ci/playwright 8.0+`, `@argos-ci/cli 7.2+`, `@argos-ci/storybook 7.1+`, `MIT` SDK + SaaS) or containerized `Playwright toHaveScreenshot()`:** Pin capture OS, browser revision, fonts, and viewport inside one container/environment (or maintain separate baselines) — Argos does not eliminate mixed-OS font drift. `lost-pixel` is archived; do not adopt it. (`Chromatic` `MIT` CLI + commercial SaaS remains active for Storybook-native teams.)
- **`axe-core` / `@axe-core/playwright` (`v4.14+`, `MPL-2.0`):** Runs rendered-DOM WCAG 2.1/2.2 A/AA checks with near-zero false positives on `violations` while separating manual items into `incomplete`. **Trap:** `axe-core` scans only the **currently rendered DOM state** — open every modal, drawer, tooltip, validation error, and theme after CSS transitions settle, and open a **separate fresh slice** returning receipts to the coordinator for keyboard/focus journeys and human WCAG-EM audits ([a11y-rendering.md](a11y-rendering.md)).
- **`Pa11y` / `pa11y-ci` (`LGPL-3.0-only`):** Useful for batch URL audits with pre-scan `actions`; choose `@axe-core/playwright` when integrating with an existing Playwright journey harness yields stronger evidence or lower maintenance.

## 4. Bundle Byte Budgets and Runtime Performance (`V0` vs `V1`)

- **`size-limit` (`14.3+`, `MIT`) — `V0` Blocking on Brotli Bytes ONLY:**
  - Gate PR CI strictly on compressed **brotli bytes**, pinning Node, lockfile, bundler entrypoints, and explicit build feature-flag env vars (so `.env.local` cannot skew budgets).
  - **CRITICAL PRESET TRAP:** **NEVER use `@size-limit/preset-app` or `@size-limit/preset-big-lib` in `V0`** — both presets silently bundle the banned `@size-limit/time` headless-Chrome plugin (unless explicitly setting `disablePlugins: ["@size-limit/time"]`)! Use explicit `@size-limit/file` for built files, pair `@size-limit/esbuild` / `@size-limit/webpack` / `@size-limit/rolldown` explicitly **with** `@size-limit/file` when bundling, or use `@size-limit/preset-small-lib` (`rolldown` + `file`) for libraries. Verify numeric brotli output and confirm an over-budget local control fails non-zero.
  - **REJECT `@size-limit/time` as a blocking `V0` gate:** headless-Chrome execution time suffers shared-CI variance.
  - Diagnose budget overruns with `webpack-bundle-analyzer` or `rollup-plugin-visualizer` (`MIT`).
- **`Lighthouse CI` (`@lhci/cli` `v0.16+`, `Apache-2.0`) — Strict `V0` vs `V1` Split:**
  - Safe for `V0` gating: resource byte limits, DOM/a11y assertions, and missing image `width`/`height`/`aspect-ratio`.
  - Strictly **`V1` advisory ONLY:** throttled lab navigation LCP, TBT, and performance scores (default navigation runs execute **no user interactions**, so interactive lab latency requires a scripted timespan). Never hard-block PRs on single-run LHCI LCP; track real user Web Vitals (`INP`, `LCP`, `CLS`) at **field p75 by device class** via CrUX/RUM.
- **`Meta memlab` (`v2.0.7+`, `MIT`, `V1`):** Runs 3-snapshot (`baseline -> target -> revert`) Chromium heap diffs to catch detached DOM trees and retained SPA closures across route transitions (inspect retainer paths before filing a leak).
