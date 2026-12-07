# Web UI Review Footguns

Falsifiable React 19, CSS layout, accessibility, browser-test, and bundle defect classes for PR review and codebase audits, paired with an anti-false-positive shield. File a finding only when live UI code or tests trigger the hazard without an active guard.

## 1. Top 12 Falsifiable Web UI Defect Classes

1. **Client-Trusted `'use server'` Server Functions:** Protecting a mutation solely by hiding/disabling a React button, or accepting client-supplied `userId`, `tenantId`, `role`, or `price` inside a `'use server'` function without server-side session authz and schema validation. *Verify:* trace every `'use server'` entrypoint for independent authn, resource authz, and negative-auth test proof.
2. **Untested Optimistic Rollback (`useOptimistic` / `useActionState`):** Implementing optimistic UI updates whose tests only mock resolved promises, leaving phantom optimistic records, stuck pending states, or swallowed errors when the server action rejects. *Verify:* check rejection handling and held-promise failure tests.
3. **`happy-dom` / `jsdom` Geometry or Sanitization Blindness:** Asserting `getBoundingClientRect`, sticky/overflow layout, `<dialog>`/Popover top-layer stacking, `IntersectionObserver`/`ResizeObserver`, `:has()`, `ViewTransition`, focus order, or DOMPurify HTML sanitization inside `happy-dom` or `jsdom` instead of a real browser. *Verify:* check test runner environment config (`Vitest Browser Mode` / `Playwright`).
4. **Derived-State `useEffect` Cascades and Missing Cleanups:** Mirroring props or computable state into `useState` via `useEffect`, omitting cleanup functions for event listeners/observers/WebSockets (breaking StrictMode and `<Activity mode="hidden">`), or passing unstable object/function literals into effect dependencies causing fetch loops. *Verify:* trace effect triggers and teardown paths.
5. **Broken Keyboard Access and Modal Focus/Inert Traps:** Binding `onClick` to `<div>`/`<span>` without semantic `<button>` or keyboard activation, trapping Tab focus, failing to restore focus to the triggering control on modal/popover close, or leaving `document.body` `inert`/scroll-locked after closing nested dialogs (Radix `#1241` failure class). *Verify:* inspect dialog/popover lifecycle and keyboard journey tests.
6. **Automated `axe-core` False Confidence (`30-41%` Ceiling):** Claiming WCAG 2.2 AA compliance from `0` `axe-core` errors alone, or running `axe-core` only on the initial closed page without opening modals, drawers, validation errors, and dark-mode themes after animations settle. *Verify:* check interactive-state scans, keyboard journeys, and human AT review status.
7. **Layout Shift (`CLS`), Zoom Clipping, and RTL Breakage:** Images/embeds missing `width`/`height`/`aspect-ratio`, late-loading banners shifting clickable buttons, fixed `px` heights clipping text at `200-400%` zoom, or physical `left`/`right` CSS breaking `dir="rtl"` views. *Verify:* inspect CSS rules, media markup, and CLS/zoom checks.
8. **Flaky or Gamed Browser Gates:** Using `waitForTimeout` sleeps, shipping `retries > 0` without `failOnFlakyTests: true`, omitting `forbidOnly: true`, gating PRs on `@size-limit/time` or single-run LHCI LCP scores, or masking visual regressions with wide `maxDiffPixelRatio` thresholds instead of pinned Linux Docker baselines. *Verify:* inspect Playwright, Vitest, LHCI, and `size-limit` configs.
9. **Blacklisted or Retired Frontend Tooling:** Adding `millionco/react-doctor` (Modified-MIT AI-eval ban + unpinned remote prompt scripts), archived `storybookjs/test-runner`, unpublished `@playwright/experimental-ct-*`, or sunset `lost-pixel`. *Verify:* inspect `package.json`, CI workflows, and docs.
10. **Client Bundle Leakage and Unshaken Barrels:** Importing server-only modules, entire icon/utility barrels, or heavy chart/locale bundles into initial client chunks without code-splitting, blowing brotli byte budgets or leaking server code. *Verify:* check `size-limit` brotli output and client import graphs.
11. **Detached-DOM SPA Memory Leaks:** Retaining references to unmounted DOM nodes, unremoved `window`/`document` listeners, or open `ResizeObserver`/`MutationObserver` instances across client-side route transitions. *Verify:* trace teardown hooks and `memlab` 3-snapshot retainers.
12. **Worst-Case Content and Unicode Grapheme Breakage:** Flex/grid items missing `min-w-0` / `overflow-wrap: anywhere` overflowing on long unbroken URLs/CJK strings, or truncating user names/labels via UTF-16 `.slice()`/`.length` instead of `Intl.Segmenter` (corrupting emoji or combining accents). *Verify:* inspect string truncation helpers and container CSS.

## 2. High-Signal Audit Triggers

- **Any diff touching modals, forms, navigation, focus, themes, or ARIA:** Spawn a fresh review slice loading [a11y-rendering.md](a11y-rendering.md).
- **Any diff touching TypeScript configs, shared packages, or Node build scripts:** Load `stack-typescript`'s `references/review-footguns.md` if installed.

## 3. Valid Patterns — Do NOT Flag

Do **not** file findings against these intentional, sound frontend patterns:

- **`useEffect` synchronizing with a genuine external system:** Effects bridging WebSockets, `ResizeObserver`, third-party imperative canvas/map widgets, or DOM focus management are valid when paired with a proper cleanup function.
- **`StrictMode` double-invocation in development:** React intentionally double-invokes renders and effects in dev to expose impurity; never flag dev double-runs or assert exact dev render counts.
- **Native `<dialog>`, Popover API, or `<button>` without redundant ARIA:** Omitting `role="button"`, `role="dialog"`, or `tabIndex={0}` on native semantic elements is preferred over redundant manual ARIA attributes.
- **Last-resort `data-testid` on non-semantic surfaces:** Using `data-testid` strictly for canvas, WebGL, or complex chart primitives that cannot be addressed via `getByRole` or `getByLabelText`.
- **Tracked temporary `"use no memo"` directive:** Using `"use no memo"` on a single component to bisect a verified React Compiler regression when accompanied by a linked tracking issue.
