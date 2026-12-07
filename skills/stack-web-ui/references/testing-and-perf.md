# Web UI Testing and Performance

Real-browser component and E2E testing, Vitest Browser Mode production guards, held-promise React 19 async tests, pinned Docker visual regression, and deterministic bundle/CLS/memory gates. For generic harness gating and oracle design, load `harness-gating`'s `references/real-browser-harnesses.md` or `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed.

## 1. Real-Browser Mandate (Retiring `happy-dom` and `jsdom` for UI)

Run component tests in a real browser engine (`Vitest Browser Mode` with `@vitest/browser-playwright`, or `Playwright`) whenever behavior depends on CSS layout, `getBoundingClientRect`, native `<dialog>`/Popover top-layer, `IntersectionObserver`/`ResizeObserver`, focus order, `ViewTransition`, `:has()`, Shadow DOM, or DOMPurify HTML sanitization. Synthetic DOMs (`happy-dom` / `jsdom`) produce false-green results on all of these and `happy-dom` has a history of sanitization blind spots and RCE CVEs (`CVE-2025-61927`, `CVE-2026-33943`).

## 2. Five Proven Vitest Browser Mode Production Guards

Apply all five guards when configuring `Vitest 5.1+` Browser Mode so suites stay fast and flake-free:

1. **Prevent mid-test Vite reload flakes:** Configure `optimizeDeps: { include: [...], noDiscovery: true }` and enforce a static import-walker test verifying every browser-test dependency is pre-included so Vite never triggers an on-the-fly re-optimization page reload mid-spec.
2. **Pin desktop viewport, locale, and timezone:** Explicitly set viewport to `1024x768` (default browser-mode viewport is mobile `414x896`), locale to `en-US`, and timezone to `UTC` (testing responsive mobile breakpoints intentionally in dedicated cases).
3. **Use realistic poll windows instead of sleeps:** Set `expect.poll` timeout to `>= 5 s` for real browser layout/async settling rather than arbitrary `setTimeout` waits.
4. **Reset persistent overlays across `--repeats`:** Explicitly clear persistent toasts, portal containers, `localStorage`, and caches in `afterEach` so `--repeats` flake checks never fail on leftover UI state.
5. **Pin Chromium and detect async leaks:** Pin the exact Chromium browser revision across local worktrees and CI, and enable `detectAsyncLeaks` to catch unclosed handles causing teardown hangs.

## 3. React 19 Async Actions, Optimistic Rollback, and Server Function Authz

- **Held-promise boundary testing (`useActionState`, `useOptimistic`, `use()`):**
  1. Inject a deferred/held promise at the network or action boundary (`MSW` / controlled promise seam).
  2. Trigger the user interaction and assert the **pending indicator and optimistic UI** while the promise remains unsettled.
  3. Run a **success path** resolving the promise and asserting committed server state.
  4. Run a **rejection path** rejecting the promise and asserting that optimistic UI **rolls back cleanly**, the pending state clears, and an accessible error message renders (success-only mocks completely miss leaked optimistic entries).
- **Server Function (`'use server'`) authz verification:** Invoke the `'use server'` endpoint directly as an unauthenticated and an unauthorized cross-tenant principal; assert both an explicit authz rejection **and** that persisted backend state remains completely unchanged.

## 4. Playwright (`v1.65+`), Storybook 11, and Visual Regression (VRT)

- **Component & story execution:**
  - Use **`@storybook/addon-vitest`** (`composeStories` inside Vitest Browser Mode) — never archived `storybookjs/test-runner`.
  - In Playwright, mount stories via **`mount('story-id')`** against your own dev server — never removed/unpublished `@playwright/experimental-ct-*`.
- **Playwright anti-flake and anti-false-green rules:**
  - Ban `page.waitForTimeout(...)`; wait on web-first locator assertions (`expect(locator).toBeVisible()`) and settled network/animation state.
  - Set `forbidOnly: true` and `retries: 0` (or `failOnFlakyTests: true` in CI) so flaky specs cannot silently pass via retry masking.
  - Isolate worker ports (`basePort + 1000 * workerIndex`) and per-worker `storageState` auth fixtures; cap worker count against single-process API backends.
  - Disable trace capture on dedicated `axe-core` sweep specs to avoid multi-gigabyte trace overhead; audit CI runner minutes before adding extra shards (over-sharding can increase total billed minutes).
- **Zero-drift Visual Regression (VRT):** Use **`Argos`** (`MIT`) or `Playwright toHaveScreenshot()` inside a **pinned Linux Docker container** (eliminating macOS-vs-Linux font drift; replacing sunset `lost-pixel`). Freeze CSS animations (`animations: 'disabled'`) and mask clocks/avatars instead of loosening `maxDiffPixelRatio`.

## 5. Deterministic Frontend Performance and Memory Gates

- **`V0` Blocking — Brotli Bundle Bytes (`size-limit`):** Gate PRs strictly on compressed brotli bytes (`size-limit` with `@size-limit/file` / `/esbuild` / `/webpack`). **Never block PRs on `@size-limit/time`.**
- **`V0` Blocking — Cumulative Layout Shift (`CLS`):** Attach a Playwright `PerformanceObserver` for `layout-shift` entries (`!entry.hadRecentInput`) on key journeys and assert `CLS <= 0.1` alongside explicit media `width`/`height`/`aspect-ratio`.
- **`V1` Advisory — Lighthouse CI & `memlab`:** Keep LHCI throttled LCP/TBT/INP strictly advisory (`2.2-3.1 s` CI variance); run `Meta memlab` 3-snapshot (`baseline -> target -> revert`) checks on scheduled/release pipelines to catch detached DOM leaks.
