# Accessibility (WCAG 2.2 AA), Visual Baselines, and User Journeys

Use this reference when designing UI tests covering WCAG 2.2 AA accessibility, keyboard and assistive-technology semantics, RTL/dynamic text scaling, visual regression snapshots, or critical end-to-end user journeys.

## 1. Beyond Automated Accessibility Scanners

Automated accessibility rule engines catch roughly `30%–57%` of distinct WCAG barriers — a clean automated scan NEVER certifies WCAG 2.2 AA compliance on its own. Pair automated checks with explicit behavioral oracles:

1. **Keyboard-only traversal and focus management:**
   - Every interactive control is reachable and activatable via `Tab`, `Shift+Tab`, `Enter`, `Space`, and `Escape` (no mouse-only click handlers on non-interactive elements).
   - Opening a dialog, drawer, or popover moves focus inside and traps focus while open; pressing `Escape` or dismissing returns focus to the triggering element.
   - Verify visible focus indicator presence and non-obscured focus (WCAG 2.2 Focus Not Obscured: sticky headers/footers must not hide the focused control).
2. **Accessible names, roles, and live announcements:**
   - Assert accessible role and computed accessible name (rather than brittle CSS selectors or internal test IDs alone) for forms, validation errors, icon-only buttons, and status toasts.
   - Verify form errors bind programmatically to their inputs (`aria-describedby` / `aria-invalid`) and announce via polite/assertive live regions without stealing focus unexpectedly.
3. **Target size and contrast across themes:**
   - Run automated WCAG contrast and structure checks across **both light and dark themes** and on interactive overlays (modals, dropdowns, error banners), not just static initial page loads — waiting for layout animations and async data to settle first.
   - Check WCAG 2.2 minimum target size (`24x24` CSS px) on compact icon controls and mobile touch targets.
4. **Irreducible human assistive-tech check (`H1`):** Screen-reader ergonomics (VoiceOver, NVDA, JAWS), reading order nuance, and cognitive clarity remain `UNVERIFIED_RUNTIME` until tested with real assistive technology; record that boundary explicitly instead of claiming full conformance from headless runs.

## 2. Dynamic Text Scaling, Viewport Overflow, and RTL / Locale Oracles

Layout bugs hide at default `1440px` English viewports and break real users under localization or accessibility scaling:

- **No horizontal overflow at mobile & zoomed viewports:** Assert `scrollWidth <= clientWidth` across narrow viewports (`320px`/`375px`), desktop (`1024x768`), and `200%` text zoom / Dynamic Type large categories.
- **RTL mirroring and locale isolation:** Run an explicit right-to-left (`dir="rtl"`, Arabic/Hebrew) test plan without leaking default `en`/`US` locale overrides into the RTL runner configuration. Verify logical spacing, directional icons, and bidirectional number/currency formatting.
- **Deterministic locale and timezone:** Pin browser viewport, locale, timezone (`UTC`), and reduced-motion preference in test setup so assertions never drift across developer laptops and CI runners.

## 3. Visual Regression Baseline Hygiene

Visual snapshots catch CSS regressions that DOM queries miss, but undisciplined screenshots create constant churn:

- **Render baselines in a pinned environment:** Generate and compare PNG baselines inside the same container/OS font stack used in CI to eliminate subpixel font-antialiasing diffs across macOS and Linux.
- **Stabilize before capture:** Wait for fonts, images, and settled layout state (`prefers-reduced-motion: reduce`), and mask strictly volatile regions (live timestamps, random IDs) rather than raising global pixel-diff tolerances until real regressions slip through.
- **Scope snapshots tightly:** Snapshot stable component states and critical full-page breakpoints rather than hundreds of redundant intermediate frames.

## 4. Critical User Journeys (`@J0001` Tagging)

Tag each end-to-end journey guarding a core user capability with a stable identifier (for example `@J0001`–`@J0099`) so test selection, coverage audits, and failure triage map directly to user-visible flows:

- Each journey crosses the **real rendered boundary** (real routing, auth session, persistence, and error recovery), testing non-sitemap/authenticated routes alongside public pages.
- One journey asserts the end-to-end outcome and visible state transitions; keep exhaustive edge-case permutations in faster unit/integration specs.

## 5. Stack Delegation and Fallback

- For framework rendering, real-browser component testing, and accessibility tooling specifics, load `stack-web-ui`'s `references/a11y-rendering.md` and `harness-gating`'s `references/real-browser-harnesses.md` if installed.
- *Standalone fallback:* run UI tests in a real browser engine (avoiding synthetic DOM shims for layout, focus, or sanitization checks) and pair automated WCAG scans with explicit keyboard-focus and RTL assertions.
