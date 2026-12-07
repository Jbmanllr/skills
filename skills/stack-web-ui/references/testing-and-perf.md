# Web UI Testing and Performance

Real-browser component and E2E testing, Vitest Browser Mode production guards, held-promise React 19 async tests, pinned Docker visual regression, and deterministic bundle/CLS/memory gates. For generic harness gating, port/slot isolation, Lightpanda smoke routing, and oracle design, load `harness-gating`'s `references/real-browser-harnesses.md` or `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed; otherwise enforce deterministic viewport/locale setup, real-browser runs, and fail-closed assertions directly.

## 1. Real-Browser Mandate (Retiring `happy-dom` and `jsdom` for UI)

Run component tests in a real browser engine (`Vitest Browser Mode` with `@vitest/browser-playwright`, or `Playwright`) whenever behavior depends on CSS layout, `getBoundingClientRect`, native `<dialog>`/Popover top-layer, `IntersectionObserver`/`ResizeObserver`, focus order, `ViewTransition`, `:has()`, Shadow DOM, or DOMPurify HTML sanitization. Synthetic DOMs (`happy-dom` / `jsdom`) produce false-green results on all of these and `happy-dom` has a history of sanitization blind spots and RCE CVEs (`CVE-2025-61927`, `CVE-2026-33943`). Where a restricted environment genuinely lacks headless Chromium for isolated HTML-sanitization unit checks, fall back to `jsdom@31+` rather than `happy-dom` (`jsdom@31+` catches `happy-dom@21` DOMPurify misses), while keeping layout, top-layer, and focus checks in a real browser.

## 2. Five Proven Vitest Browser Mode Production Guards

Apply all five guards when configuring `Vitest 5.1+` Browser Mode so suites stay fast and flake-free (delegate generic port-offset, `--heavy-slot` worktree serialization, and containerized VRT host parity to `harness-gating`'s `references/real-browser-harnesses.md` if installed; otherwise allocate non-overlapping ports and serialize heavy browser suites directly):

1. **Prevent mid-test Vite reload flakes:** Configure `optimizeDeps: { include: [...], noDiscovery: true }` and enforce a static import-walker test verifying every browser-test dependency is pre-included so Vite never triggers an on-the-fly re-optimization page reload mid-spec.
2. **Pin desktop viewport, locale, and timezone:** Explicitly set viewport to `1024x768` (default browser-mode viewport is mobile `414x896`), locale to `en-US`, and timezone to `UTC` (testing responsive mobile breakpoints intentionally in dedicated cases; note WebKit and Firefox diverge from Chromium on `:focus-visible` heuristics).
3. **Use realistic poll windows instead of sleeps:** Set `expect.poll` timeout to `>= 5 s` for real browser layout/async settling rather than arbitrary `setTimeout` waits.
4. **Reset persistent overlays and verify readback across `--repeats`:** Explicitly clear persistent toasts, portal containers, `localStorage`, and caches in `afterEach` (`browserStateReset`), followed by a post-reset readback assertion so `--repeats` flake checks never fail on stale UI state.
5. **Pin Chromium and detect async leaks:** Pin the exact Chromium browser revision across local worktrees and CI, and enable `detectAsyncLeaks` to catch unclosed handles causing teardown hangs.

## 3. React 19 Testing, Pre-Hydration, and Server Function Authz

- **React 19 test APIs and RTL hygiene:** `react-dom/test-utils` was removed — always `import { act } from 'react'`, and avoid deprecated `react-test-renderer`. Drive interactions with per-test `userEvent.setup()`, omit manual `act()` wrappers around Testing Library `render`/`userEvent`/`waitFor` calls (enforced by `eslint-plugin-testing-library` + `eslint-plugin-jest-dom`), and create fresh state containers per test (`new QueryClient({ defaultOptions: { queries: { retry: false } } })`, Redux `setupStore()`, Zustand `getInitialState()` reset).
- **Held-promise boundary testing (`useActionState`, `useOptimistic`, `use()`):**
  1. Inject a deferred/held promise at the network or action boundary (`MSW` / controlled promise seam).
  2. Trigger the user interaction and assert the **pending indicator and optimistic UI** while the promise remains unsettled.
  3. Run a **success path** resolving the promise and asserting committed server state.
  4. Run a **rejection path** rejecting the promise and asserting that optimistic UI **rolls back cleanly**, the pending state clears, and an accessible error message renders (success-only mocks completely miss leaked optimistic entries).
- **Next.js `16.5+` async RSC, `NEXT_REDIRECT`, and pre-hydration first-click:** Verify async Server Components and SSR hydration in Playwright against production builds (`next build && next start`), verify `redirect()` / `notFound()` throws (`NEXT_REDIRECT` / `NEXT_NOT_FOUND`) are not caught by generic `try/catch` wrappers, and test clicking primary interactive controls right after initial SSR paint to catch pre-hydration first-click drops.
- **Server Function (`'use server'`) authz verification:** Invoke the `'use server'` endpoint directly as an unauthenticated and an unauthorized cross-tenant principal; assert both an explicit authz rejection **and** that persisted backend state remains completely unchanged.

## 4. Playwright (`v1.65+`), Lightpanda Smoke Pointer, Storybook 11, and VRT

- **Fast non-visual smoke tier (`Lightpanda 1.0.7`):** Delegate eligible non-visual DOM/auth/CRUD `*.smoke.spec.ts` routing, the external-binary AGPL-3.0 guard, and the 11 Chromium-only exclusions to `harness-gating`'s `references/real-browser-harnesses.md` if installed; otherwise execute all smoke and E2E suites on pinned Playwright/Chromium.
- **Component & story execution:**
  - Use **`@storybook/addon-vitest`** (`composeStories` inside Vitest Browser Mode) — never archived `storybookjs/test-runner`.
  - In Playwright, mount stories via **`mount('story-id')`** against your own dev server — never removed/unpublished `@playwright/experimental-ct-*`.
- **Playwright anti-flake and anti-false-green rules:**
  - Ban `page.waitForTimeout(...)`; wait on web-first locator assertions (`expect(locator).toBeVisible()`) and settled network/animation state.
  - Set `forbidOnly: true` and `retries: 0` (or `failOnFlakyTests: true` in CI) so flaky specs cannot silently pass via retry masking; attach automatic `pageerror` and `weberror` listeners in base fixtures and verify local/CI browser binary revision parity.
  - Cap Playwright at **`workers: 2`** when backed by a single-process Node API server, isolate per-worker `storageState` and Owner/tenant request headers, and anchor `testIgnore` regexes to the repo root (unanchored leading-dot directory globs silently drop specs when running inside hidden worktree directories).
  - Reset the pointer to a neutral resting corner between tests so leftover hovers do not pause toast auto-dismiss timers or trigger stray tooltips, and confirm `browserStateReset` with explicit readback.
  - **`--last-failed` and `--only-changed` traps:** `--last-failed` silently runs the **full** suite when `.last-run.json` is empty or missing (pass `--last-failed-file` when sharing `outputDir`), and `--only-changed` traces JS/TS imports only (blind to backend, SQL, CSS, and env changes) — delegate Stage 1 resume and incremental scoping to `harness-gating`'s `references/adaptive-execution-and-resume.md` if installed; otherwise check for a non-empty last-run file before `--last-failed` and run full E2E on non-JS changes.
  - Disable trace capture on dedicated `axe-core` sweep specs to avoid multi-gigabyte trace overhead; audit CI runner minutes before adding extra shards (over-sharding can increase total billed minutes).
- **Zero-drift Visual Regression (VRT):** Use **`Argos`** (`MIT`) or containerized `Playwright toHaveScreenshot()` (replacing sunset `lost-pixel`; see `harness-gating`'s `references/real-browser-harnesses.md` if installed for pinned Linux container host parity; otherwise generate and compare baselines inside one pinned Linux container image). Freeze CSS animations (`animations: 'disabled'`) and mask clocks/avatars instead of loosening `maxDiffPixelRatio`.

## 5. Deterministic Frontend Performance and Memory Gates

- **`V0` Blocking — Brotli Bundle Bytes (`size-limit`):** Gate PRs strictly on compressed brotli bytes (`size-limit` with `@size-limit/file` / `/esbuild` / `/webpack`), pinning build feature-flag env vars inside the `size-limit` script so `.env.local` flags cannot skew budgets. **Never block PRs on `@size-limit/time`.**
- **`V0` Blocking — Cumulative Layout Shift (`CLS`):** Attach a Playwright `PerformanceObserver` for `layout-shift` entries (`!entry.hadRecentInput`) on key journeys and assert `CLS <= 0.1` alongside explicit media `width`/`height`/`aspect-ratio`.
- **`V1` Advisory — Lighthouse CI & `memlab`:** Keep LHCI throttled LCP/TBT/INP strictly advisory (`2.2-3.1 s` CI variance); run `Meta memlab` 3-snapshot (`baseline -> target -> revert`) checks on scheduled/release pipelines to catch detached DOM leaks.
