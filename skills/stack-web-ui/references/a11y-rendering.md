# Web Accessibility (WCAG 2.2 AA) and Browser Rendering

High-risk Slot 5 specialist reference separating WCAG 2.2 AA engineering targets, legally mandated compliance scope, and user testing, alongside overlay/focus stack contracts, zoom/motion/high-contrast rendering, worst-case i18n/bidi/Unicode resilience, and LoAF vs. INP responsiveness.

## 1. Engineering Target, Legal Scope, User Testing, and Scanner Limits

Separate three distinct authorities and never conflate them:

1. **Engineering target (`WCAG 2.2 Level AA`, `ISO/IEC 40500:2025`):** Default technical bar for UI engineering. Note that WCAG 2.2 **removed SC `4.1.1` Parsing** (obsolete), so WCAG 2.2 AA is **not** a literal strict superset of WCAG 2.1 AA even though W3C intends backward compatibility.
2. **Legally or contractually mandated standard (owner & legal authority ONLY):**
   - **US ADA Title II:** The 2024 DOJ final rule established **WCAG 2.1 Level AA** as the technical standard; the April 2026 interim final rule (`91 FR 20902`) extended public-entity deadlines (originally April 2026/2027) to **April 26, 2027** for public entities serving `>= 50,000` (excluding special district governments) and **April 26, 2028** for smaller entities (`< 50,000`) and special district governments. Verify the entity classification and exceptions against current law.
   - **EU Accessibility Act (EAA, Directive 2019/882, applicable `2025-06-28`):** Applies to covered products/services under national transpositions with specific Annex I functional requirements, Article 15 harmonized-standard presumptions, and statutory exemptions — WCAG 2.2 AA alone is **not** a complete legal EAA checklist.
   - **Hard legal-authority rule:** **Internal engineering waivers NEVER override statutory or contractual accessibility obligations.** Any legal exception requires verified legal/owner authority.
3. **User and assistive-technology testing:** Research and usability sessions with people using real AT uncover real barriers, but **no fixed participant quota certifies WCAG conformance**.

- **Dated conformance scope record & complete processes (mandatory for conformance claims):** Before signing off conformance (as distinct from a routine bounded PR review), produce a dated scope record naming: entity, jurisdiction, applicable standard/edition, covered pages/states, **complete end-to-end user processes** (every step of sign-in, checkout, or verification — including embedded/outsourced third-party payment or identity providers!), target browser/AT pairs, documented exceptions, and a criterion-by-criterion disposition (`pass`, `fail`, `inapplicable`, `unevaluated`) across **all** applicable A/AA criteria. Isolated static frames or a partial shortlist never establish conformance.
- **3-way Accessibility DRY split:**
  - `spec-tdd`'s `references/a11y-visual-journeys.md` (if installed) owns cross-platform automated CI oracles (Web + mobile) and `@J0001` journeys.
  - This reference (`stack-web-ui`'s `references/a11y-rendering.md`) owns Web/DOM/CSS/ARIA/Playwright WCAG 2.2 AA rules and rendering stress vectors.
  - `exploratory-qa`'s `references/telemetry-a11y-security-probes.md` (if installed) owns live post-build unscripted discovery before defects graduate into CI specs.
  - *Standalone fallback:* if sibling skills are not installed, combine multi-state automated scans, scripted keyboard journeys, and documented manual AT walkthroughs directly.
- **Calibrated empirical limits of automated scanners:** Do **not** treat a single study percentage as a timeless universal `axe-core` ceiling or claim literal `0%` coverage (rules like `axe-core`'s `tabindex` check do flag positive `tabindex`). In the historical UK Government Digital Service (GDS) audit of **142–143 seeded barriers** on one deliberately inaccessible page across **13 evaluated tools** (10 active tools summarized in the GDS blog), the top tool auto-detected `37%` and flagged `41%` when including manual-inspection prompts (`~29%` were missed by all tools combined). Separately, Deque's `~57.38%` reflects raw issue volume in its own first-time audit sample, not distinct barrier types. **Core epistemic rule:** **`0` `axe-core` violations NEVER proves WCAG compliance** — automated scanners still miss logical tab order, overlay focus management, semantic alt-text accuracy, reflow usability, and screen-reader clarity.

## 2. Three-Layer Accessibility Verification Protocol

### Layer 1 — Rendered-DOM Automated Scan (`V0` via `axe-core`) & Server DOM Parity

- Run `@axe-core/playwright` (or `@storybook/addon-a11y`) targeting `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa` tags (`axe-core` 4.14 documents `wcag22aa` with no separate `wcag22a` tag).
- **Inspect EVERY dynamic UI state:** Because automated scanners inspect only the currently rendered DOM (as in the `WebAIM Million` Feb 2026 baseline of `56.1 M` WAVE errors across `1 M` rendered home pages — which did not open hidden overlays), run scans across:
  1. Default loaded view,
  2. Open modal, drawer, popover, combobox, and accordion states,
  3. Form validation error and empty/loading states,
  4. Both light and dark themes (after CSS transitions settle).
- Triage `incomplete` (`needs-review`) results explicitly (e.g., text over gradients/images) rather than ignoring them.
- **Verify server-rendered / server-sanitized DOM in its actual runtime:** Chromium alone does **not** prove server-side HTML sanitization or SSR DOM parity — verify server-side DOMPurify or SSR HTML pipelines in their deployed server runtime (e.g., pinned server `jsdom` version) alongside browser rendering checks.

### Layer 2 — Scripted Keyboard, Focus, Overlay Contracts, and WCAG 2.2 Journeys (`V0` in Playwright)

Automate deterministic keyboard journeys across complete critical user flows:

- **Full keyboard reachability and zero unintended traps:** Navigate start-to-finish with `Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`, and arrow keys; confirm every interactive control is reachable, activatable, and escapable.
- **Split focus & lock oracles strictly by widget and opening mode (never apply modal rules to non-modal overlays or tooltips!):**
  1. **Modal dialog (`dialog.showModal()` / `role="dialog"` + `aria-modal="true"`):** Verify accessible name/role, focus moves inside and stays **trapped** while open, background is inert, `Escape` and close control dismiss it, and focus returns to the triggering control — honoring two valid WAI-ARIA APG exceptions: (a) when the action deletes its own trigger, focus moves deterministically to a surviving logical neighbor/container heading/empty-state control (never `document.body`), and (b) when the workflow has a more logical destination (e.g., focusing the first newly inserted row/cell), verify that intentional target.
  2. **Nested modal dialog stack (CRITICAL):** When closing an **inner/child** modal while an outer modal remains open, assert focus returns inside the **outer** modal AND **the outer modal's background inert/scroll lock stays intact**! Only after closing the **final (outermost)** modal should underlying page controls become interactive — prove recovery by actually activating an underlying control (using `getComputedStyle(document.body).pointerEvents !== 'none'`, `inert`, `aria-hidden`, and scroll state to diagnose failures like `radix-ui/primitives#1241`).
  3. **Non-modal dialog (`dialog.show()` without `aria-modal`):** Does **NOT** trap `Tab` focus or make the background inert; verify accessible name/role, predictable `Tab` flow between dialog and page, and working dismissal.
  4. **Popover (`popover="auto" | "manual"`) and Menus:** The bare `popover` attribute grants **neither modality nor an ARIA widget role** — verify explicit role/name where required (`menu`, `listbox`), confirm `Tab` is **NOT** trapped, verify light-dismiss (`Escape`/outside click for `"auto"`, explicit close/toggle for `"manual"`), and verify focus return when dismissed from inside.
  5. **Tooltip (`role="tooltip"`, WAI-ARIA APG):** Focus **MUST remain on the triggering control** (never fail a tooltip for not moving focus inside it!); verify `Escape` and blur/pointer-leave dismissal without obscuring the trigger.
- **WCAG 2.2 interaction and authentication checks:**
  - **`2.4.11` Focus Not Obscured (Minimum):** Confirm sticky headers, cookie banners, or floating footers do not completely hide the focused element while tabbing.
  - **`2.5.8` Target Size (Minimum):** Verify targets are `>= 24x24 CSS px` **OR** pass the `24 CSS px` diameter circle spacing test **OR** qualify under an explicit exception (**equivalent** control, **inline** text link in a sentence/block, **user-agent** default control, or **essential** layout) — never falsely reject compliant inline links.
  - **`2.5.7` Dragging Movements:** Verify an operable **single-pointer** (click/tap) alternative independent of keyboard access for every author-provided drag or slider action (arrow keys alone do **not** satisfy `2.5.7`), subject to essential/unmodified UA exceptions.
  - **`3.3.7` Redundant Entry, `3.3.8` Accessible Authentication (Minimum), `3.2.6` Consistent Help:** On multi-step/login flows, avoid forcing reentry of previously supplied data (`3.3.7`), permit paste and password managers or a non-cognitive auth path (`3.3.8`), and place recurring help consistently (`3.2.6`).
  - **Accessible errors and status:** Associate validation errors programmatically (`aria-describedby`, `aria-invalid="true"`) and never rely on color alone.

### Layer 3 — Human and Assistive-Technology WCAG-EM Audit (Mandatory Before Conformance Sign-Off)

Verify **complete user processes** with real screen readers (**VoiceOver**, **NVDA**, **JAWS**, matching target browser/AT pairs for the audience; optionally aided by `guidepup` or W3C `at-driver`): confirm heading hierarchy, clear `aria-live` announcements without chatter, meaningful alt text, and predictable table/form navigation. Remember no fixed participant count certifies conformance. For live post-build unscripted probing, load `exploratory-qa`'s `references/telemetry-a11y-security-probes.md` if installed; otherwise execute structured manual AT/keyboard walkthroughs and mark unverified AT coverage `UNVERIFIED_RUNTIME`.

## 3. Zoom, Preferences, Worst-Case i18n/Bidi, and Responsiveness

- **Real `200%` text resize (`1.4.4`) and `400%` reflow (`1.4.10`):** Test actual browser/user text enlargement to `200%` (not just bumping root `font-size`, which leaves `px`-sized descendants unchanged!) and verify computed text grows with functionality intact. Test reflow separately at `320 CSS px` width (vertical scrolling content) or `256 CSS px` height (horizontal scrolling content), asserting zero unintended overflow/clipping while recording justified WCAG exceptions for two-dimensional content (data tables, maps, diagrams, toolbars).
- **Reduced motion and forced colors:**
  - Under `page.emulateMedia({ reducedMotion: 'reduce' })`, verify non-essential animations and `<ViewTransition>` motion reduce cleanly.
  - Under `page.emulateMedia({ forcedColors: 'active' })`, verify borders, focus rings (`outline` with transparent fallback), and SVG icons (`currentColor`) stay visible when system high-contrast overrides backgrounds.
- **Worst-case content, i18n, and bidi vectors:** Verify containers against all six stress inputs:
  1. Long unbroken strings/URLs/emails (`min-w-0` + `overflow-wrap: anywhere`),
  2. CJK text and dense multi-word German/Finnish translations,
  3. Right-to-left layout (`dir="rtl"` verifying logical CSS properties and directional icon mirroring),
  4. Mixed-direction inline isolation (user-supplied RTL/LTR display name adjacent to punctuation or a currency amount wrapped in `<bdi>` or `dir="auto"` verifying adjacent visual order),
  5. Boundary cardinalities (`0` empty state, `1` item, large collections with virtualization/pagination),
  6. Multi-codepoint Unicode grapheme vector `"A\u{1F600}e\u0301B"` (`4` user-perceived graphemes via `Intl.Segmenter`, NOT UTF-16 `.length` which reports `6` and corrupts truncation/character counters).
- **Main-thread responsiveness — LoAF vs. INP:** Explicitly distinguish **Long Animation Frames (`LoAF`, `> 50 ms` frame duration)** from **Interaction to Next Paint (`INP`, full end-to-end interaction latency: input delay + processing duration + presentation delay, good `<= 200 ms` at field p75 by device class)**. A `> 50 ms` LoAF during idle background work does not by itself prove degraded INP. Use feature-detected `long-animation-frame` entries for script attribution correlated with actual user interaction timings; break blocking interaction handlers into yielded chunks, server queries, or `Web Worker` computation so UI controls stay responsive.
