# Telemetry, Manual A11y, Surface Probes, and Durable State

Use this reference during Phase 3 to run passive L1–L4 telemetry on every transition, gate active probes by verified execution-boundary tier, adapt evidence across non-web surfaces, probe manual WCAG 2.2 AA blind spots, and verify durable owner state and authorization boundaries.

## 1. 4-Layer Telemetry (Passive Baseline vs. Tier-Gated Active Probes)

Implicit runtime oracles (crashes, uncaught exceptions, `4xx`/`5xx`, hangs, overflow) provide low-cost baseline detection (Barr et al., TSE '15), while remaining blind to silent semantic, logic, layout, accessibility, and authorization faults. Keep **production (Tier c) strictly passive observation only**; run active stress, repeat, or fault-injection probes **only** on the explicitly permitted tier:

### L1 — Runtime and Client Stability
- **[Passive — All tiers]:** Inspect console errors, uncaught exceptions, unhandled promise rejections, and SSR/client hydration mismatches or warnings that break interactive bindings on every navigation and action.
- **[Passive — All tiers]:** Measure main-thread responsiveness using feature-detected **Long Animation Frames (`long-animation-frame` > `50 ms` correlated with user interaction)** and **Event Timing / INP interaction stalls (`> 200 ms`)**, falling back to `new PerformanceObserver(cb).observe({ type: 'longtask', buffered: true })` (`> 50 ms`) only where LoAF is unavailable. *(An idle `> 50 ms` LoAF alone does not prove degraded INP; correlate with interaction timing.)*
- **[Active, non-destructive — Authorized non-prod (read-only controls) / Verified isolated (mutating controls); NEVER on prod]:** Probe **pre-hydration first-click drops** by activating primary controls immediately after initial load.
- **[Active — Verified isolated, or authorized non-destructive UI-only toggles on staging (tagged `repeat_probe: k/N`); NEVER non-idempotent writes on staging/prod]:** Repeat key interactions `3-5x` to expose transient accumulation defects (notification toast bleed, duplicate modals, leaked event listeners).

### L2 — Network and Async State
- **[Passive — All tiers]:** Log every unhandled HTTP `4xx`/`5xx`, CORS rejection, CSP violation, or request exceeding `3 s` — **exempting intentional long-lived streams** (SSE, WebSocket, large uploads/downloads), where you check TTFB, progress stalls, and unexpected disconnects instead.
- **[Passive — All tiers]:** Flag **duplicate identical `GET`/GraphQL requests** fired on the same view or transition (refetch waterfall), **over-fetching / unnecessary data transfer** (unpaginated huge JSON responses, oversized unoptimized media, unused/private fields in SSR or API payloads), and gray failures (HTTP `200` with dropped or truncated payload).
- **[Active, mutating — Verified isolated only]:** Inspect rapid double-clicks on `POST`/`PATCH` mutations for duplicate non-idempotent writes, and inject a server `500` or offline drop during an optimistic edit to verify the UI rolls back or reconciles honestly instead of showing false success.

*Performance-scope boundary:* raw FPS, fine component re-renders, slow heap leaks, and SQL index plans belong to deterministic **`V0` static/CI checks** or **`V1` advisory benchmarks, heap-diff, and query-plan gates** (`stack-web-ui` / `stack-postgres-data` / `harness-gating`), not live exploratory QA.

### L3 — Layout, Visual, and Multi-Surface Fidelity
- **[Passive — All tiers]:** Inspect desktop (`1280+ px`), narrow mobile (`320 CSS px` / `375 px`), `200%` text resize / `400%` zoom, and light/dark themes.
- **[Passive — All tiers]:** Flag horizontal overflow (`document.documentElement.scrollWidth > document.documentElement.clientWidth`), plus perform a **visual clipping check** (because `overflow: hidden` or CSS clipping can pass width comparisons while still hiding primary buttons or text), overlapping labels, `z-index` occlusion, broken images/fonts, raw i18n keys, and placeholder copy.
- **[Passive — All tiers]:** Use **Blink Testing** (rapid before/after and cross-viewport visual comparison) to expose alignment and rhythm regressions.
- **Full-rendering engine rule (Web):** Run visual, layout, reflow, hover/toast, and accessibility QA on **a full-rendering browser engine matching target users (Chromium, WebKit, or Gecko — real paint and compositor; never synthetic DOMs or no-paint headless engines such as Lightpanda)**.

### L4 — Manual Accessibility and Authz
- Execute pointer-free keyboard traversal, open hidden dynamic surfaces, verify focus restoration and outermost-modal `document.body` cleanup, and run Durable Owner Triple and role/IDOR checks (Sections 2 and 3; active authz mutation/IDOR probes remain gated to verified isolated env).

### Multi-Surface L1–L4 Evidence Matrix

For non-web targets, select the matching row below rather than failing web-only DOM or browser-engine gates:

| Surface | L1 Runtime / Stability | L2 Network / Async | L3 Layout / Presentation / I/O | L4 Accessibility / Authz / State |
| --- | --- | --- | --- | --- |
| **Web** | Console errors, hydration, `LoAF > 50 ms` / `INP > 200 ms` | `4xx`/`5xx`, `> 3 s` (exempt streams), refetches, over-fetch | Target-matched full browser (`scrollWidth <= clientWidth` + clip), Blink | Keyboard, WCAG 2.2 AA, outermost-modal unlock, Durable Owner Triple |
| **Mobile** | OS crash/ANR logs; **process eviction & ambiguous-send honesty** across background/kill/network loss | Offline/retry reconciliation, duplicate writes, timeout recovery | Dynamic Type scaling, RTL mirroring, safe-area/notch clipping | Native VoiceOver/TalkBack focus order, **touch-AT slider/gesture alternatives**, Durable Owner Triple |
| **Desktop** | App & embedded WebView logs, main-thread hangs, leak spikes | Local IPC/network errors, stalled syncs, retry idempotency | Window resize, HiDPI scaling, tray/multi-monitor, light/dark | OS accessibility tree/keyboard nav, modal focus, Durable Owner Triple |
| **CLI / API** | Exit codes, panics, **unattended fast-fail** when non-interactive (no hangs waiting on stdin) | Status/header/schema contracts, idempotent retries, `HTTP 202` durable completion | **Mixed-stream pipe handling** (clean `stdout`/`stderr` separation) & **`tcsetattr` terminal-state readback** after abort | Authn/authz/tenant boundaries, file/secret permissions, Durable Owner Triple |

## 2. Manual WCAG 2.2 AA Probes (Beyond Automated Scanners)

In Deque's 2021 WCAG 2.0/2.1 AA strict-rule audit sample (`> 2,000` audits), automated rules detected `57.38%` of raw issue volume (`16/50` criteria) — a sample-scoped volume metric, **not** a WCAG 2.2 ceiling or universal rule percentage. Do **not** claim literal `0%` automated coverage globally (automated WCAG scanners do flag rules such as positive `tabindex`; see `stack-web-ui`'s `references/a11y-rendering.md` if installed), while recognizing that logical focus order (`SC 2.4.3`), visible focus across dynamic states (`SC 2.4.7`), and meaningful sequence (`SC 1.3.2`) remain largely manual. **`0` automated violations never proves WCAG 2.2 AA compliance**; never skip manual verification on dynamic states even for partially automated criteria.

1. **`WebAIM Million (Feb '26)` unopened-state trap:** Automated error counts (`56.1M` errors across `1M` pages) fall spuriously whenever modals, drawers, dropdowns, comboboxes, validation errors, and empty states remain unopened. Explicitly open every dynamic overlay and trigger validation errors before inspecting accessibility state.
2. **Pointer-free keyboard walkthrough:** Complete the charter using only `Tab`, `Shift+Tab`, `Enter`, `Space`, `Esc`, and arrow keys; confirm every interactive control is reachable, activatable, visibly focused, and escapable without a pointer.
3. **`Radix #1241` outermost-modal `body` unlock check:**
   - **Nested inner modal:** Dismissing an inner/child modal while an outer modal remains open **MUST preserve** the outer modal's background inert/scroll lock and return focus inside the outer modal.
   - **Outermost modal:** Strictly after closing the **outermost** modal, drawer, popover, or menu (`Esc`, close button, and backdrop click), actively click, scroll, and tab into underlying page controls, and verify **`getComputedStyle(document.body).pointerEvents !== 'none'`** (`radix-ui/primitives#1241` leaves residual CSS `pointer-events: none` on `<body>`, not just HTML `inert`) alongside confirming `document.body` is not left `inert`, `aria-hidden="true"`, or scroll-locked.
4. **Trigger-deletion focus return:** When a dialog or inline menu deletes or hides its own trigger button (such as deleting a table row or archiving a card), verify keyboard focus moves predictably to an adjacent item, container heading, or safe control instead of collapsing to `document.body`.
5. **WCAG 2.2 visual-interaction & state probes:**
   - **SC `2.4.11` Focus Not Obscured (Minimum, AA):** Tab past sticky headers, cookie banners, floating footers, and toast stacks — AA fails when the focused element is **entirely hidden** by author-created content (partial occlusion is AAA `SC 2.4.12`).
   - **SC `1.4.4` Resize Text (`200%`) vs. SC `1.4.10` Reflow:** Test **`1.4.4`** separately at `200%` text resize (confirming computed text scales and functionality stays intact), and test **`1.4.10`** at `320 CSS px` width (vertical scrolling content) or `256 CSS px` height (horizontal scrolling content) checking `document.documentElement.scrollWidth <= document.documentElement.clientWidth` plus visual clipping, while recording valid **essential two-dimensional exceptions** (data tables, maps, diagrams, toolbars).
   - **SC `2.5.8` Target Size (Minimum) & truncation:** Flag compact interactive controls smaller than `24x24 CSS px` unless they pass the `24 CSS px` diameter spacing circle OR qualify under an explicit WCAG exception (**inline** text links, **user-agent** default controls, **equivalent** oversized control on the same page, or **essential** layout); also flag long or RTL strings truncated without accessible expansion.
   - **Intermediate toggle/disclosure states & programmatic error binding:** Verify toggle and disclosure controls accurately update **`aria-pressed` / `aria-expanded`** across intermediate (pending/loading) and settled states, and verify form validation errors link programmatically (`aria-describedby` / `aria-invalid`) without stealing focus unexpectedly.
6. **Assistive-technology boundary:** Real screen-reader ergonomics (VoiceOver, NVDA, JAWS), live-region verbosity, and cognitive clarity remain `UNVERIFIED_RUNTIME` unless tested live with assistive technology; record this gap under Obstacles in the PROOF debrief.

## 3. Durable Owner Triple (`State AND Side-Effects AND Principal`) and Authz Probes

Success toasts, optimistic cache updates, HTTP `200` responses, and browser console errors do not prove durable server state.

- **Durable Owner Triple (`State AND Side-Effects AND Principal`) with Authoritative Observers:** After every exploratory mutation or authorization probe, verify each claimed property through an **authoritative observer** (never a UI-only assumption):
  - **State (Authoritative observer: clean API readback or direct DB query):** Confirm the intended state change persisted (or the rejected mutation left durable state untouched). *Warning:* a UI reload alone can rehydrate optimistic `localStorage`, IndexedDB, or service-worker cache and does not prove server durability.
  - **Side-Effects (Authoritative observer: external sink, mailpit/sandbox, outbox, webhook log, or audit log):** Confirm zero forbidden side effects occurred (no duplicate rows, unintended emails, webhook fan-out, or leaked attributes). *Warning:* UI reload alone cannot prove external notifications were not delivered — if no sink/outbox observer was checked, record Side-Effects as **`unknown`** rather than claiming zero side effects.
  - **Principal (Authoritative observer: independent session/token & tenant-scoped readback):** Confirm only the authorized actor and tenant performed and can observe the state.
- **`"CORS != write failed"` (`Folklore/Debunked`):** Failed CORS preflights (`OPTIONS`) can prevent dispatch of non-simple requests, whereas **simple/CORS-safelisted requests** (such as HTML form posts or `text/plain` requests) and **post-preflight response CORS failures** still execute server-side before browsers block reading the response. Never assume a CORS console error stopped a server mutation; inspect durable server state via an authoritative observer.
- **Authz / IDOR / Direct-Action Probes (strictly honoring Out-of-Band Execution-Boundary Guard):**
  - *Logged-out direct URL (passive read-only):* Open protected routes and resource URLs unauthenticated; confirm `401`/redirect with zero leaked SSR HTML or JSON payload.
  - *Cross-user / cross-tenant IDOR (verified isolated env):* Replay a valid resource ID from synthetic User A inside synthetic User B's session; confirm `403`/`404` and unchanged durable owner state.
  - *UI-disabled privileged controls (verified isolated env):* Invoke the underlying endpoint or server action directly when a button is disabled or hidden in the UI; verify server-side enforcement does not rely on client guards.
  - *Tenant isolation cue:* Escalate any cross-tenant aggregate or empty-context row leak for non-superuser RLS testing.

## 4. Cross-Skill DRY Boundaries and Report-Only Fallbacks

Keep live unscripted runtime probing here and automated CI specifications in their canonical owners so rules never duplicate across skills:

| Concern | `exploratory-qa` (Live Manual Probes) | Canonical Automated Owner |
| --- | --- | --- |
| **WCAG 2.2 AA & Layout** | Unopened modals/errors, outermost-modal `Radix #1241` unlock, trigger-deletion focus, `320 px` reflow + clipping, Blink Testing | `spec-tdd` CI journeys & `stack-web-ui` web rendering/scanner wiring |
| **Security, RLS & Authz** | Live direct-URL/IDOR probes, UI-disabled action checks, Durable Owner Triple & CORS state readback | `spec-tdd` 7-probe non-superuser RLS, authz matrix & negative TLS specs |

- **Automated WCAG 2.2 AA CI specs, visual baselines, and `@J0001` journeys:** Load `spec-tdd`'s `references/a11y-visual-journeys.md` if installed; otherwise **emit a report-only graduation spec** in the QA report specifying the exact target-matched real-browser assertions (keyboard traversal, focus return, `320 px` reflow + clipping, RTL) without editing repository files.
- **Automated non-superuser 7-probe RLS, BOLA/BFLA authz matrices, and negative TLS specs:** Load `spec-tdd`'s `references/security-rls-authz.md` if installed; otherwise **emit a report-only graduation spec** in the QA report specifying exact `401`/`403`/`404` status codes and unchanged durable owner state without editing repository files.
- **Web rendering patterns, automated WCAG scanner wiring, and `INP`/`LoAF` responsiveness:** Load `stack-web-ui`'s `references/a11y-rendering.md` if installed; otherwise run automated WCAG scans across open dynamic states and light/dark themes alongside real-browser keyboard, `LoAF`/`INP`, and reflow checks.
