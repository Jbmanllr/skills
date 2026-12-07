# Web Accessibility (WCAG 2.2 AA) and Browser Rendering

High-risk Slot 5 specialist reference covering WCAG 2.2 AA / EAA / ADA Title II verification beyond automated scanners, keyboard and modal focus restoration, zoom/motion/high-contrast rendering, worst-case i18n/RTL/Unicode resilience, and INP/LoAF responsiveness.

## 1. Automated Accessibility Ceiling (`30-41%`) and Legal Baselines

- **Compliance baselines:** Target **WCAG 2.2 Level AA** (`ISO/IEC 40500:2025`), which aligns with the European Accessibility Act (active `2025-06-28`) and strictly supersets the **WCAG 2.1 Level AA** technical standard legally mandated by the US ADA Title II IFR (`91 FR 20902`, public-entity deadlines `2027-04-26` / `2028-04-26`).
- **3-way Accessibility DRY split:**
  - `spec-tdd`'s `references/a11y-visual-journeys.md` (if installed) owns cross-platform automated CI oracles (Web + mobile) and `@J0001` journeys.
  - This reference (`stack-web-ui`'s `references/a11y-rendering.md`) owns Web/DOM/CSS/ARIA/Playwright WCAG 2.2 AA rules and rendering stress vectors.
  - `exploratory-qa`'s `references/telemetry-a11y-security-probes.md` (if installed) owns live post-build unscripted discovery before defects graduate into CI specs.
  - *Standalone fallback:* if sibling skills are not installed, combine automated DOM scans, scripted keyboard journeys, and documented manual AT walkthroughs directly.
- **Hard empirical ceiling on automated scanners:** In the UK Government Digital Service (GDS) audit of real accessibility barriers, top automated tools detected only **`30-41%` of distinct barrier types** (`29%` were missed by all tools combined). While `axe-core` catches roughly `~57%` of raw issue volume (contrast, missing labels, invalid ARIA syntax), it provides **`0%` coverage** of keyboard traps, logical tab order, modal focus return, semantic alt-text accuracy, `200-400%` zoom reflow, and screen-reader clarity.
- **Mandatory epistemic rule:** **`0` `axe-core` violations NEVER proves WCAG 2.2 AA compliance.** Always pair automated DOM scans with scripted keyboard/focus journeys and explicitly flag assistive-technology verification as requiring human WCAG-EM review (`UNVERIFIED_RUNTIME` in automated review passes).

## 2. Three-Layer Accessibility Verification Protocol

### Layer 1 — Rendered-DOM Automated Scan (`V0` via `axe-core`)

- Run `@axe-core/playwright` (or `@storybook/addon-a11y`) targeting `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa` tags.
- **Inspect EVERY dynamic UI state (`WebAIM Million` unopened-state trap):** In the `WebAIM Million (Feb '26, 56.1 M errors / 1 M pages)` dataset, scanning only the default closed DOM systematically depresses violation counts by missing unopened overlays and validation states. Because `axe-core` inspects only the currently rendered DOM, run scans across:
  1. Default loaded view,
  2. Open modal, drawer, popover, combobox, and accordion states,
  3. Form validation error and empty/loading states,
  4. Both light and dark themes (waiting for CSS transitions to settle before scanning).
- Triage `incomplete` (`needs-review`) results explicitly (e.g., text over background images/gradients) rather than silently ignoring them.

### Layer 2 — Scripted Keyboard, Focus, and WCAG 2.2 Journeys (`V0` in Playwright)

Automate deterministic keyboard journeys across critical user flows:

- **Full keyboard reachability and zero traps:** Navigate start-to-finish with `Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`, and arrow keys; confirm every interactive control is reachable, activatable, and escapable.
- **Modal dialog focus containment vs. nonmodal popovers:**
  - *Modal dialogs (`<dialog>` / `aria-modal="true"`):* Open via keyboard, assert focus moves inside and **remains trapped** within the dialog while open, close via `Escape` and close button, and assert **focus returns to the exact triggering element**. When a modal/confirmation action deletes its own trigger (e.g., removing a row or list item), assert focus moves deterministically to a surviving logical neighbor (or container heading/empty-state control) rather than dropping onto `document.body`.
  - *Nonmodal popovers (`popover="auto"` / menus / tooltips):* Do **NOT** trap `Tab` focus; verify predictable focus order into and out of the popover, light-dismiss (`Escape` / outside interaction), and predictable focus restoration when dismissed from inside.
- **Post-close `<body>` cleanup (`radix-ui/primitives#1241` class):** After dismissing any modal, drawer, or nested dialog/menu, explicitly assert **`getComputedStyle(document.body).pointerEvents !== 'none'`** in addition to verifying `document.body` is **NOT** left `inert`, `aria-hidden="true"`, or scroll-locked (`radix-ui/primitives#1241` leaves CSS `pointer-events: none` on `<body>`, rendering the underlying page unclickable).
- **WCAG 2.2 visual-interaction checks:**
  - **`2.4.11` Focus Not Obscured:** Confirm sticky headers, cookie banners, or floating footers do not completely hide the currently focused element when tabbing.
  - **`2.5.8` Target Size (Minimum):** Verify interactive touch/pointer targets meet `>= 24x24 CSS px` (or adequate spacing exemptions).
  - **`2.5.7` Dragging Movements:** Provide single-pointer click/keyboard alternatives for every drag-and-drop or slider action.
  - **Accessible errors and status:** Associate validation errors programmatically (`aria-describedby`, `aria-invalid="true"`) and never communicate error/status by color alone.

### Layer 3 — Human and Assistive-Technology WCAG-EM Audit (Mandatory Before Compliance Sign-Off)

Verify critical journeys with real screen readers (**VoiceOver**, **NVDA**, **JAWS**, optionally supplemented by `guidepup` or W3C `at-driver`): confirm logical heading hierarchy, clear `aria-live` polite/assertive announcements without chatter, meaningful alt text, and predictable table/form navigation. For live post-build unscripted probing and runtime manual a11y/telemetry capture, load `exploratory-qa`'s `references/telemetry-a11y-security-probes.md` if installed; otherwise execute structured manual screen-reader/keyboard walkthroughs and log unverified AT coverage explicitly.

## 3. Zoom, Preferences, Worst-Case i18n, and Responsiveness

- **`200%` text scaling and `400%` reflow (`1.4.4` / `1.4.10`):** Test key screens at `320 CSS px` width (equivalent to `1280 px` at `400%` zoom) and `200%` root font size; assert zero unintended horizontal overflow, zero overlapping labels, and zero clipped primary buttons.
- **Reduced motion and forced colors:**
  - Under `page.emulateMedia({ reducedMotion: 'reduce' })`, verify non-essential animations and `<ViewTransition>` motion reduce cleanly.
  - Under `page.emulateMedia({ forcedColors: 'active' })`, verify borders, focus rings (`outline` with transparent fallback), and SVG icons (`currentColor`) stay visible when system high-contrast overrides backgrounds.
- **Worst-case content and i18n vectors:** Verify containers against all five stress inputs:
  1. Long unbroken strings/URLs/emails (`min-w-0` + `overflow-wrap: anywhere`),
  2. CJK text and dense multi-word German/Finnish translations,
  3. Right-to-left layout (`dir="rtl"` verifying logical CSS properties and directional icon mirroring),
  4. Boundary cardinalities (`0` empty state, `1` item, `1000` items with virtualization/pagination),
  5. Multi-codepoint Unicode grapheme vector `"A\u{1F600}e\u0301B"` (`4` user-perceived graphemes via `Intl.Segmenter`, NOT UTF-16 `.length` which reports `6` and corrupts truncation/character counters).
- **Main-thread responsiveness (`INP` / `LoAF`):** Flag synchronous click/input/filter handlers causing Long Animation Frames (`> 50 ms` blocking input-to-next-paint). Break heavy client work into yielded chunks, server-side queries, or `Web Worker` computation so UI controls stay responsive.
