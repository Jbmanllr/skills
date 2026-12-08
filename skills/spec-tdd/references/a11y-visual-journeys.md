# Cross-Platform Accessibility (WCAG 2.2 AA), Visual Baselines, and User Journeys

Use this reference when designing automated CI accessibility, visual baseline, and `@J0001` user-journey oracles across Web, iOS, and Android.

## 1. Three-Way Accessibility Boundary (DRY)

- **`spec-tdd` (this reference):** Owns cross-platform (Web + iOS/Android) automated CI oracles, keyboard/focus/assistive-tech contracts, dynamic scaling/RTL/locale invariants, visual baseline hygiene, and `@J0001` critical user journeys.
- **`stack-web-ui`:** Owns Web/CSS/ARIA/Playwright WCAG 2.2 AA rules, browser rendering checks, and web accessibility scanner wiring via `stack-web-ui`'s `references/a11y-rendering.md` (if installed).
- **`exploratory-qa`:** Owns live post-build unscripted accessibility discovery (unopened overlay states, manual focus-return walkthroughs, reflow probes) via `exploratory-qa`'s `references/telemetry-a11y-security-probes.md` (if installed) before graduating defects into CI specs here.

## 2. Cross-Platform Automated CI Oracles Beyond Scanners

Automated accessibility rule engines detect roughly `20%–32%` of distinct WCAG 2.1 A/AA criteria (Deque's `57.38%` figure is raw issue volume, not distinct WCAG 2.2 criteria) — `0` automated scanner findings NEVER certifies WCAG 2.2 AA compliance alone. Pair rule scans with behavioral CI oracles across Web and native mobile:

1. **Keyboard / switch traversal and focus contract:**
   - Every interactive control is reachable and activatable via keyboard (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`) or platform switch control — no pointer-only handlers on non-interactive elements.
   - **Modal dialogs/sheets** move focus inside and trap focus while open; **nonmodal popovers/menus** do not trap focus and dismiss cleanly on `Escape`, outside click, or focus-out. On dismissal of any overlay, restore focus to the triggering control (or to the surviving neighbor when the action deletes the trigger, or into a **newly added row/item** when an insertion workflow intentionally moves focus to the created entry). Assert `document.body` is not left with residual CSS `pointer-events: none` (`Radix #1241`), `inert`, `aria-hidden="true"`, or stuck scroll-lock when closing the **outermost** modal (for nested inner modals, the outer modal's lock MUST persist until the outermost modal closes), **AND perform a live click/activation on a real control outside the dismissed overlay** to catch lingering transparent (`opacity: 0`) exit backdrops silently intercepting pointer events.
   - Verify visible focus indicators against **WCAG 2.2 AA `SC 2.4.11` Focus Not Obscured (Minimum)** — the focused component is **not *completely* obscured** by sticky headers, footers, or floating bars — distinguishing it from **AAA `SC 2.4.12` Focus Not Obscured (Enhanced)**, which requires **zero partial occlusion**.
2. **Accessible roles, names, intermediate states, and programmatic errors:**
   - Assert semantic role, computed accessible name/label (web ARIA or native iOS/Android accessibility labels, traits, and hints), and **intermediate toggle states** (`aria-pressed`, `aria-expanded`, `aria-checked`, `aria-selected`) across interactions rather than brittle internal selectors or test IDs alone.
   - Bind form validation errors programmatically to their inputs and announce dynamic status updates cleanly without stealing focus unexpectedly.
3. **Interactive states, themes, and WCAG 2.2 SC 2.5.8 target sizes:**
   - Run contrast and structure checks across **both light and dark themes** and across interactive states (open overlays, validation errors, empty/loading views) after animations and async data settle — never only on static initial loads.
   - Enforce WCAG 2.2 SC 2.5.8 minimum target sizes (`>= 24x24` CSS px on web; platform touch minimums on iOS/Android) on compact controls, honoring only the five normative SC 2.5.8 exceptions: **Spacing** (undersized targets positioned so 24px-diameter circles centered on each do not intersect another target or circle), **Inline** (within a sentence/text block), **Equivalent** (compliant alternative control on the same page), **User Agent Control** (unmodified browser defaults), and **Essential** (presentation is legally or functionally essential).
4. **Irreducible human assistive-tech check:** Real screen-reader ergonomics (VoiceOver, TalkBack, NVDA, JAWS), reading-order nuance, and cognitive clarity remain `UNVERIFIED_RUNTIME` until verified with real assistive technology; record that boundary explicitly instead of claiming full conformance from headless runs.

## 3. Dynamic Text Scaling, Viewport Overflow, and RTL / Locale Oracles

Layout defects hide at default desktop English viewports and break under localization or accessibility scaling:

- **No horizontal overflow, visual clipping, or lost operability under scaling (WCAG 2.2 SC 1.4.10 Reflow):** Assert zero unintended 2D scrolling (`scrollWidth <= clientWidth` on vertically scrolling web views at `320 CSS px` width, and `scrollHeight <= clientHeight` on horizontally scrolling views at `256 CSS px` height) **AND** carry the **affected control's visual clipping and operability** into both web and native regressions (`scrollWidth <= clientWidth` alone misses `overflow: hidden`/`clip` truncation — assert affected controls and labels keep non-zero unclipped bounding boxes within their visible container and remain focusable/clickable) across narrow mobile viewports (`320px`/`375px`), desktop (`1024x768`), `200%` text zoom / `400%` reflow, and iOS Dynamic Type / Android large font scales. Apply the SC 1.4.10 **essential-2D-layout exemption** strictly to content requiring two-dimensional layout for usage or meaning (data tables, maps, diagrams, toolbars, games).
- **RTL mirroring, `<bdi>` isolation, and locale hygiene:** Run an explicit right-to-left (`dir="rtl"`, Arabic/Hebrew) plan without leaking default `en`/`US` locale overrides into the RTL runner. Wrap embedded LTR tokens (IDs, emails, phone numbers, numbers/currencies) in explicit **`<bdi>`** (or Unicode bidi isolation), verify logical spacing, and apply **selective RTL icon mirroring** (mirror directional arrows, chevrons, back/forward, and reading-order flows; do **NOT** mirror universal/non-directional icons such as checkmarks, clocks, media playback controls, or brand logos).
- **Deterministic locale and timezone:** Pin viewport, locale, timezone (`UTC`), and reduced-motion preferences in test setup so assertions never drift across laptops and CI runners.

## 4. Visual Regression Baseline Hygiene

Visual snapshots catch rendering regressions that semantic queries miss, but undisciplined captures create churn:

- **Render baselines in a pinned environment:** Generate and compare PNG baselines inside the same container/OS font and simulator runtime used in CI to eliminate subpixel antialiasing diffs across hosts.
- **Stabilize before capture:** Wait for fonts, images, and settled layout state (`prefers-reduced-motion: reduce`), and mask strictly volatile regions (live timestamps, random IDs) rather than loosening global pixel-diff tolerances.
- **Scope snapshots tightly:** Snapshot stable component states and critical breakpoints rather than hundreds of redundant intermediate frames.

## 5. Critical User Journeys (`@J0001` Tagging) and Modular Composable Helpers

Tag each end-to-end journey guarding a core user capability with a stable identifier (`@J0001`–`@J0099`) so selection, coverage audits, and failure triage map directly to user-visible flows:

- **Compose journeys from small domain flow helpers:** Assemble `@J0001`–`@J0099` specs from focused, reusable domain helpers (for example: authenticated session setup, overlay/filter interaction, critical checkout submission) instead of copy-pasting monolithic E2E scripts — one selector or workflow fix updates every journey cleanly.
- **Cross the real rendered boundary:** Exercise real routing, auth session, persistence, and error recovery, testing authenticated/non-sitemap routes alongside public screens.
- **Assert end-to-end outcomes, not permutations:** Verify visible state transitions and durable outcomes per journey; keep exhaustive edge-case permutations in faster unit/integration specs.

## 6. Delegation and Standalone Fallback

- **Stack & harness delegation (`<= 1` stack pack per slice):** Open at most one stack pack per slice (splitting cross-stack work into separate fresh slices) — for Web/CSS/ARIA/Playwright WCAG 2.2 AA rules and rendering specifics load `stack-web-ui`'s `references/a11y-rendering.md`, or its `references/testing-and-perf.md` for real-browser component/E2E testing; for real-browser harnesses load `harness-gating`'s `references/real-browser-harnesses.md`, and for live post-build unscripted probes load `exploratory-qa`'s `references/telemetry-a11y-security-probes.md` if installed.
- *Standalone fallback:* execute UI tests in a real browser engine or native simulator (avoiding synthetic DOM shims for layout, focus, or client-side sanitization), pair automated accessibility rule scans with explicit keyboard/focus and scaling/RTL assertions, and record real screen-reader verification as `UNVERIFIED_RUNTIME`.
