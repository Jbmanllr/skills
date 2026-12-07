# Passive Telemetry, Manual A11y, and Durable State Probes

Use this reference during Phase 3 to execute 4-layer passive telemetry on every transition, probe the manual WCAG 2.2 AA blind spot beyond automated scanners, and verify durable owner state and authorization boundaries.

## 1. 4-Layer Passive Telemetry (Every Route and Transition)

Implicit runtime oracles (crashes, console errors, `4xx`/`5xx`, hangs, overflow) catch roughly two-thirds of real faults at zero authoring cost (Barr et al., TSE '15), but remain blind to silent semantic, layout, accessibility, and authorization bugs. Check all four layers on every visited route and interaction:

### L1 — Runtime and Client Stability
- Inspect console errors, uncaught exceptions, and unhandled promise rejections on every navigation and action.
- Flag SSR/client hydration mismatches and console warnings that break interactive bindings.
- Probe **pre-hydration first-click drops** by clicking primary controls immediately after initial page load.
- Flag **`longtask > 200 ms`** (`PerformanceObserver('longtask')` / perceptible main-thread freeze during navigation or interaction) as a responsiveness symptom.
- Repeat key interactions `3-5x` to expose transient accumulation defects (such as notification toast bleed, duplicate modals, or leaked event listeners).

### L2 — Network and Async State
- Log every unhandled HTTP `4xx`/`5xx`, CORS rejection, CSP violation, or request exceeding `3 s`.
- Inspect single and rapid double-clicks for duplicate non-idempotent `POST`/`PATCH` mutations.
- Flag **duplicate identical `GET`/GraphQL requests** fired on the same view or transition (refetch waterfall).
- Flag **over-fetching and unnecessary data transfer**: unpaginated huge JSON responses, oversized unoptimized media, or over-exposed unused/private fields in SSR or API payloads.
- Force a server `500` or offline drop during an optimistic edit (verified isolated env only) to confirm the UI reconciles or rolls back instead of displaying false success.
- Watch for gray failures where an endpoint returns HTTP `200` while dropping or truncating the payload.

*Performance-scope boundary:* raw FPS, fine component re-renders, slow heap leaks, and SQL index plans belong to deterministic `V0`/`V1` checks (`stack-web-ui` / `stack-postgres-data` / `harness-gating`), not live browser QA.

### L3 — Layout, Visual, and Multi-Surface Fidelity
- Inspect desktop (`1280+ px`), narrow mobile (`320 CSS px` / `375 px`), `200%`/`400%` zoom, and light/dark themes.
- Flag horizontal overflow (`scrollWidth > innerWidth`), clipped primary buttons, overlapping labels, `z-index` occlusion, broken images/fonts, raw i18n keys, and placeholder copy.
- Use **Blink Testing** (rapid before/after and cross-viewport visual comparison) to catch rhythm and alignment regressions.
- **Full-rendering engine rule:** Run visual, layout, reflow, hover/toast, and accessibility QA on full Chromium (real paint and compositor) — never a no-paint headless DOM engine such as Lightpanda.
- **Non-web surface telemetry:**
  - *Mobile:* OS system logs, native VoiceOver/TalkBack focus order, Dynamic Type scaling, RTL mirroring, and atomic draft+operation recovery across background/kill interrupts.
  - *Desktop:* application/WebView logs, window resize/tray flows, and OS accessibility controls.
  - *API / CLI:* exit codes, non-TTY `stdout`/`stderr` separation, terminal state restoration after abort, status/header/schema contracts, and idempotent retries.

### L4 — Manual Accessibility and Authz
- Execute pointer-free keyboard traversal, open hidden dynamic surfaces, verify focus restoration and `document.body` `pointer-events: none` / `inert` / scroll-lock cleanup, and run durable owner and role/IDOR checks detailed in Sections 2 and 3.

## 2. Manual WCAG 2.2 AA Probes (Beyond Automated Scanners)

Across `> 2,000` audits (Deque), automated scanners caught `57.38%` of historical WCAG 2.0/2.1 AA issue volume (`16/50` criteria) — that figure is **not** a WCAG 2.2 coverage ceiling, and automated rules provide `0%` coverage on SC `2.4.3` Focus Order, SC `2.4.7` Focus Visible, and SC `1.3.2` Meaningful Sequence. Clean automated scan output never proves WCAG 2.2 AA compliance; never skip manual verification on dynamic states even for partially automated criteria.

1. **`WebAIM Million (Feb '26)` unopened-state trap:** Automated error counts (`56.1M` errors across `1M` pages) fall spuriously whenever modals, drawers, dropdowns, comboboxes, validation errors, and empty states remain unopened. Explicitly open every dynamic overlay and trigger validation errors before inspecting accessibility state.
2. **Pointer-free keyboard walkthrough:** Complete the charter using only `Tab`, `Shift+Tab`, `Enter`, `Space`, `Esc`, and arrow keys; confirm every interactive control is reachable, activatable, visibly focused, and escapable without a pointer.
3. **`Radix #1241` `body` `pointer-events: none`, `inert`, and scroll-lock check:** After dismissing any modal, drawer, popover, or menu (`Esc`, close button, and backdrop click), actively click, scroll, and tab into underlying page controls. Explicitly verify **`getComputedStyle(document.body).pointerEvents !== 'none'`** (`radix-ui/primitives#1241` leaves residual CSS `pointer-events: none` on `<body>`, not just HTML `inert`) in addition to checking `document.body` is not left `inert`, `aria-hidden="true"`, or scroll-locked.
4. **Trigger-deletion focus return:** When a dialog or inline menu deletes or hides its own trigger button (such as deleting a table row or archiving a card), verify keyboard focus moves predictably to an adjacent item, container heading, or safe control instead of collapsing to `document.body`.
5. **WCAG 2.2 visual-interaction probes:**
   - **SC `2.4.11` Focus Not Obscured:** Tab past sticky headers, cookie banners, floating footers, and toast stacks to confirm the focused element stays visible.
   - **SC `1.4.4` / `1.4.10` Reflow (`320 CSS px` / `400%` zoom):** Verify `scrollWidth <= innerWidth` at `320 px` (`1280 px @ 400%`) and `200%` text scaling, and confirm identical values and units remain readable across zoom and theme changes.
   - **SC `2.5.8` Target Size and truncation:** Flag compact icon buttons smaller than `24x24 CSS px` without spacing exemptions, and long or RTL strings truncated without a tooltip or accessible expansion.
   - **Programmatic error binding:** Verify form validation errors link to their inputs (`aria-describedby` / `aria-invalid`) and announce without stealing focus unexpectedly.
6. **Assistive-technology boundary:** Real screen-reader ergonomics (VoiceOver, NVDA, JAWS), live-region verbosity, and cognitive clarity remain `UNVERIFIED_RUNTIME` unless tested live with assistive technology; record this gap under Obstacles in the PROOF debrief.

## 3. Durable Owner Verification (`O ^ R ^ P`) and Authz / IDOR Probes

Success toasts, optimistic cache updates, HTTP `200` responses, and browser console errors do not prove durable server state.

- **`O ^ R ^ P` Durable State Rule:** After every exploratory mutation or authorization probe, verify all three properties against the durable owner (hard page reload, clean API readback, or database query):
  - **O (Outcome):** The intended state change persisted (or the rejected mutation left durable state untouched).
  - **R (Restriction):** Zero forbidden side effects occurred (no duplicate rows, unintended emails, or leaked attributes).
  - **P (Principal):** Only the authorized actor and tenant performed and can observe the state.
- **`"CORS != write failed"` (`Folklore/Debunked`):** Browsers hide responses *after* dispatching HTTP requests when CORS checks fail. Never assume a CORS console error stopped a write; inspect durable server state to verify whether the mutation executed.
- **Authz / IDOR / Direct-Action Probes (strictly honoring Verified Execution-Boundary Safety Guard):**
  - *Logged-out direct URL:* Open protected routes and resource URLs unauthenticated; confirm `401`/redirect with zero leaked SSR HTML or JSON payload.
  - *Cross-user / cross-tenant IDOR (verified isolated env):* Replay a valid resource ID from synthetic User A inside synthetic User B's session; confirm `403`/`404` and unchanged owner state.
  - *UI-disabled privileged controls (verified isolated env):* Invoke the underlying endpoint or server action directly when a button is disabled or hidden in the UI; verify server-side enforcement does not rely on client guards.
  - *Tenant isolation cue:* Escalate any cross-tenant aggregate or empty-context row leak for non-superuser RLS testing.

## 4. Cross-Skill DRY Boundaries and Standalone Fallbacks

Keep live unscripted runtime probing here and automated CI specifications in their canonical owners so rules never duplicate across skills:

| Concern | `exploratory-qa` (Live Manual Probes) | Canonical Automated Owner |
| --- | --- | --- |
| **WCAG 2.2 AA & Layout** | Unopened modals/errors, `Radix #1241` `body` `pointer-events: none`/`inert`/scroll-lock, trigger-deletion focus, `320 px` reflow, Blink Testing | `spec-tdd` CI journeys & `stack-web-ui` web rendering/scanner wiring |
| **Security, RLS & Authz** | Live direct-URL/IDOR probes, UI-disabled action checks, `O ^ R ^ P` & `"CORS != write failed"` readback | `spec-tdd` 7-probe non-superuser RLS, authz matrix & negative TLS specs |

- **Automated WCAG 2.2 AA CI specs, visual baselines, and `@J0001` journeys:** Load `spec-tdd`'s `references/a11y-visual-journeys.md` if installed; otherwise codify confirmed keyboard, focus-return, `320 px` reflow, and RTL findings directly as deterministic real-browser assertions in the repo's test runner.
- **Automated non-superuser 7-probe RLS, BOLA/BFLA authz matrices, and negative TLS specs:** Load `spec-tdd`'s `references/security-rls-authz.md` if installed; otherwise add integration tests asserting exact `401`/`403`/`404` status codes and unchanged durable owner state.
- **Web rendering patterns, automated WCAG scanner wiring, and `INP`/`LoAF` responsiveness:** Load `stack-web-ui`'s `references/a11y-rendering.md` if installed; otherwise run automated WCAG scans across open dynamic states and light/dark themes alongside real-browser keyboard and reflow checks.
