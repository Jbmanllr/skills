# Telemetry L1-L4, Manual A11y, Surface Probes, and Durable State

Use during Phase 3 to run passive Telemetry L1-L4 per transition, gate interactive/active probes by tier/auth, adapt across non-web surfaces, probe manual WCAG 2.2 AA blind spots, and verify durable owner state and authz boundaries.

## 1. Telemetry L1-L4 (Passive Observation vs. Active/Interactive Probes)

Implicit runtime oracles catch crashes, `4xx`/`5xx`, hangs, and overflow cheaply (Barr et al., `TSE '15`) while missing semantic, layout, a11y, and authz faults.

- **Passive vs. interactive/active eligibility:**
  - **Passive observation (Tier `(c)` prod default):** Read-only telemetry on authorized public/non-PII views (console, network, layout/reflow/`CLS`, static DOM).
  - **Interactive / active probes:** Opening overlays/modals, clicking behind exited backdrops, triggering validation errors, probing protected URLs, pre-hydration clicks, repeat toggles, and fault/IDOR probes. On Tier `(c)` prod, interactive read-only or authz/protected-URL probes need **explicit operator authorization**; mutating/fault/IDOR probes stay `Verified isolated only`.
- **Per-check disposition (anti-deadlock):** Every Telemetry L1-L4 and owner check MUST finish with **`passed | failed | ineligible | unverified`** so a confirmed defect (e.g., keyboard trap) or ineligible probe logs cleanly without deadlocking Phase 3.

### Telemetry L1 - Runtime and Client Stability
- **[Passive - All tiers]:** Capture console errors, uncaught exceptions, unhandled promise rejections, and SSR/client hydration mismatches breaking bindings.
- **[Passive - All tiers, cross-engine]:** Feature-detect via **`PerformanceObserver.supportedEntryTypes`**:
  - **Primary (cross-engine):** **`PerformanceEventTiming`** (`type: 'event'`, `interactionId !== 0`, **`> 200 ms`**) — explicitly labeled a **lab interaction stall**, **NOT** a 75th-percentile field INP verdict.
  - **Chromium-only:** **`long-animation-frame` (`>= 50 ms` inclusive, correlated with interaction)**, falling back to Chromium-only **`longtask`** (`> 50 ms`) if absent. On **Firefox/Gecko and Safari/WebKit**, log **`UNVERIFIED_ENGINE_API`** instead of `0`. *(Idle `>= 50 ms` LoAF alone does not prove degraded interaction.)*
- **[Active - Non-prod / Isolated]:** Probe **pre-hydration first-click drops** on load (read-only on non-prod; mutating on verified isolated). Repeat non-destructive UI toggles (`open/close`, `toggle`) `3-5x` (`repeat_probe: k/N`) on staging/isolated; restrict repeat submits `3-5x` to `Verified isolated only`.

### Telemetry L2 - Network and Async State
- **[Passive - All tiers]:** Flag unhandled `4xx`/`5xx`, CORS/CSP failures, requests `> 3 s` (exempt intentional SSE/WebSocket/large transfers — check TTFB, stalls, disconnects), duplicate `GET`/GraphQL refetches, over-fetching (unpaginated JSON, huge media, private SSR/API fields), and gray failures — incl. **GraphQL HTTP `200` with non-empty `errors[]`** and truncated/dropped payloads.
- **[Active, mutating - Verified isolated only]:** Inspect double-click `POST`/`PATCH` for duplicate requests (requiring correlated authoritative readback before claiming duplicate durable writes) and inject `500`/offline drops during optimistic edits to confirm rollback.

*Performance boundary:* FPS, micro-re-renders, slow heap leaks, and SQL plans belong to **`V0`** (deterministic static/PR-gating CI checks) or **`V1`** (advisory/nightly benchmarks, heap-diff, query-plan gates) in `stack-web-ui`/`stack-postgres-data`/`harness-gating`.

### Telemetry L3 - Layout, Visual, and Multi-Surface Fidelity
- **[Passive - All tiers, SC `1.4.10` Reflow]:** Inspect desktop (`1280+ px`), narrow mobile (`320`/`375 px`), `200%` text resize (`1.4.4`), `400%` reflow (`1.4.10`), light/dark themes, and **Blink Testing**. Assert **`scrollWidth <= clientWidth`** at `320 CSS px` width (vertical-scrolling views) AND **`scrollHeight <= clientHeight`** at `256 CSS px` height (horizontal-scrolling views — vertical overflow forbidden) across **BOTH `document.documentElement` AND primary inner SPA scroll containers**, plus **visual clipping** (`overflow: hidden` passes scroll checks while hiding controls/text), overlap, `z-index` occlusion, broken media/fonts, raw i18n keys, and placeholder copy.
- **[Passive - All tiers, feature-detected `CLS`]:** Observe **`layout-shift`** via `PerformanceObserver.supportedEntryTypes`, flagging **`CLS > 0.1` session-window bursts** (excluding `hadRecentInput`); log **`UNVERIFIED_ENGINE_API`** on Gecko/WebKit where unsupported instead of `0`.
- **Full-rendering engine rule (Web):** Use a **target-matched full-rendering browser engine (Chromium, WebKit, or Gecko — real paint/compositor; never synthetic DOMs or no-paint headless engines)**.

### Telemetry L4 - Manual Accessibility and Authz
Run pointer-free keyboard traversal, dynamic overlay/focus probes, WCAG 2.2 AA checks, Durable Owner Triple, and tier-authorized authz/post-logout checks (Sections 2-3).

### Multi-Surface Telemetry L1-L4 Evidence Matrix

Apply the matching row for non-web targets instead of failing web-only DOM gates:

| Surface | Telemetry L1 (Runtime) | Telemetry L2 (Network/Async) | Telemetry L3 (Layout/I/O) | Telemetry L4 (A11y/Authz/State) |
| --- | --- | --- | --- | --- |
| **Web** | Telemetry L1 above (Event Timing `> 200 ms`, Chromium `LoAF >= 50 ms`) | Telemetry L2 above (`4xx`/`5xx`, GraphQL `200 errors[]`, `> 3 s`, refetches) | Telemetry L3 above (real browser, `320`/`256 px` reflow+clip, `CLS > 0.1`, Blink) | Keyboard, WCAG 2.2 AA, live-click modal unlock, `bfcache`, Owner Triple |
| **Mobile** | OS crash/ANR; process eviction & ambiguous-send honesty across kill/offline | Offline/retry reconciliation, duplicate writes, timeout recovery | Dynamic Type scaling, RTL mirroring, safe-area/notch clipping | VoiceOver/TalkBack focus order, touch-AT slider/gesture alternatives, Owner Triple |
| **Desktop** | App/WebView logs, main-thread hangs, leak spikes | Local IPC/network errors, stalled syncs, retry idempotency | Window resize, HiDPI scaling, tray/multi-monitor, light/dark | OS a11y tree/keyboard nav, modal focus, Owner Triple |
| **CLI / API** | Exit codes, panics, unattended fast-fail when non-interactive | Status/header/schema contracts, idempotent retries, `HTTP 202` durable completion | Clean `stdout`/`stderr` separation; **interactive/TUI CLIs only: `tcgetattr` before & after abort on retained PTY (API-only: `N/A`)** | Authn/authz/tenant boundaries, file/secret permissions, Owner Triple |

## 2. Manual WCAG 2.2 AA Live Probes (Beyond Automated Scanners)

Deque's 2021 WCAG 2.0/2.1 AA strict-rule sample (`> 2,000` audits) detected `57.38%` of raw issue volume (`16/50` criteria) — a volume metric, **not** a WCAG 2.2 ceiling (`0` scanner findings never proves compliance; scanners miss unopened states per `WebAIM Million Feb '26`, `56.1M` errors). Keep live manual probe triggers here and consult `stack-web-ui`'s `references/a11y-rendering.md` / `spec-tdd`'s `references/a11y-visual-journeys.md` for full normative WCAG exception clauses. *(Opening overlays, clicking backdrops, and triggering validation errors are interactive probes — authorized non-prod or explicit prod operator auth.)*

1. **Dynamic-state sweep & keyboard walk:** Open modals, drawers, popovers, comboboxes, validation errors, and empty states; traverse using only `Tab`, `Shift+Tab`, `Enter`, `Space`, `Esc`, and arrows. Verify intermediate `aria-pressed`/`aria-expanded` transitions and `aria-describedby`/`aria-invalid` error binding without focus theft. Log traps as `failed` (`QA-NNN`) and advance.
2. **Overlay focus split & `Radix #1241` outermost-modal live-click unlock:**
   - **Modal dialogs:** Focus enters and traps; closing a **nested inner modal** preserves the outer modal's lock and returns focus inside the outer modal. Closing the **outermost** modal (`Esc`, close button, backdrop) restores focus (or moves to surviving neighbor/heading on trigger deletion — never `document.body`) AND passes a **live click behind the transparent/exited backdrop** plus `getComputedStyle(document.body).pointerEvents !== 'none'`, no stale `inert`, `aria-hidden="true"`, or stuck scroll-lock.
   - **Non-modal dialogs, popovers, & menus:** Do **not** trap `Tab`; dismiss cleanly (`Esc`, outside click, focus-out).
   - **Tooltips (`role="tooltip"`):** Focus stays on trigger; pointer can move from trigger onto tooltip without dismissal.
3. **WCAG 2.2 AA live triggers & preferences:**
   - **`2.4.11` Focus Not Obscured (AA):** Tab past sticky headers, banners, footers, toasts — fails if focus is completely hidden (apply WCAG Notes 1-2 for user-movable panels/user-opened overlays; full clauses in `stack-web-ui`).
   - **`1.4.4` Resize Text (`200%`) & `1.4.10` Reflow:** Test `200%` text resize separately from `1.4.10` reflow per Telemetry L3 (essential 2D exceptions in `spec-tdd`/`stack-web-ui`).
   - **`2.5.8` Target Size & `2.5.7` Dragging Movements:** Flag `< 24x24 CSS px` controls failing spacing/exceptions (5 exceptions in `spec-tdd`/`stack-web-ui`) and long/RTL truncation; verify every author-provided drag/slider/reorder control has a **single-pointer** non-drag alternative (keyboard alone fails `2.5.7`).
   - **`3.3.7` Redundant Entry & `3.3.8` Accessible Auth:** Verify multi-step forms reuse prior entry (`3.3.7`) and login/MFA allows paste/password managers without memory puzzles (`3.3.8`; exceptions in `stack-web-ui`).
   - **`prefers-reduced-motion` & `forced-colors`:** Under `prefers-reduced-motion: reduce`, check non-essential motion reduction (label `SC 2.3.3` strictly **AAA / product objective**, NEVER an AA failure; still enforce `SC 2.2.2` A pause/stop/hide `> 5 s`). Under `forced-colors: active`, verify borders, focus outlines, and `currentColor` icons remain visible.
4. **Assistive-technology boundary:** Real screen-reader ergonomics (VoiceOver, NVDA, JAWS), live-region verbosity, and cognitive clarity remain `UNVERIFIED_RUNTIME` unless tested live; log in `Obstacles`.

## 3. Durable Owner Triple, Authz Probes, and Operational Stop Guards

Toasts, optimistic UI, HTTP `200`s, and console errors do not prove durable server state.

- **Durable Owner Triple (`State AND Side-Effects AND Principal`) with correlated authoritative observers:**
  - **State (clean API/DB readback):** Confirm durable persistence or unchanged state (UI reload can rehydrate `localStorage`/IndexedDB/SW cache).
  - **Side-Effects (sink/mailpit/outbox/webhook/audit log):** **Correlated readback rule:** two browser requests alone prove a duplicate request, **NOT** a duplicate charge or duplicate row — require correlated authoritative owner/sink readback before graduating a durable-effect claim; if unchecked, record `effect_status: unknown`.
  - **Principal (independent session/tenant readback):** Confirm only the authorized actor/tenant acted and observes state.
  - **`"CORS != write failed"`:** Failed preflights can block non-simple dispatch, whereas simple/CORS-safelisted requests and post-preflight response failures still execute server-side before browsers hide the response; verify via authoritative observer.
- **Pre-dispatch authority & operational stop guards (`SKILL.md` Invariant 1):**
  - Pre-dispatch, bind probes to authorized actions, synthetic principals/sanitized fixtures (cloned real customer data is NOT safe), observers, and allowlist.
  - **`429` / WAF / CAPTCHA / lockout guard:** Halt active/auth probes immediately on `429`, WAF block, CAPTCHA, or lockout; **cap failed auth probes `<= 2`** per principal/run.
  - **Ban state-changing & metered `GET`s on Tiers `(b)/(c)`:** Never visit `/unsubscribe`, `/verify?token=...`, magic-link/confirmation URLs, metered exports, or paid/LLM/AI `GET`s.
  - **Accidental-PII halt & purge:** If a prod/staging endpoint unexpectedly returns customer PII, **halt immediately**, purge unredacted payloads/captures without saving customer data, log sanitized metadata only (route template, status, field presence) as `P0`, and alert the operator.
- **Tier-gated authz & session probes:**
  - *Logged-out direct URL (active authz probe — **explicit operator authorization required on Tier `(c)` prod**; permitted on authorized non-prod):* Open protected routes unauthenticated; confirm `401`/redirect with zero leaked SSR HTML/JSON (run accidental-PII halt & purge if customer data appears).
  - *Post-logout `Back` / `bfcache` & client-storage check (authorized non-prod / synthetic account):* After logout, hit **Back** (catch `bfcache`/cached authenticated DOM leaks) and check `localStorage`, `sessionStorage`, IndexedDB, and non-HttpOnly cookies for residual tokens or user state.
  - *Cross-user/tenant IDOR & UI-disabled controls (`Verified isolated only`):* Replay synthetic User A resource ID under synthetic User B (`403`/`404` + unchanged durable state); invoke UI-disabled server actions directly; escalate tenant leaks for non-superuser RLS matrix testing.

## 4. Cross-Skill DRY Boundaries and Report-Only Fallbacks

Keep live unscripted probing here and hand off graduation specs to a **separate downstream `spec-tdd` editing session** (never editing repo files inside this QA session):

| Concern | `exploratory-qa` (Live Manual Probes) | Canonical Automated Owner |
| --- | --- | --- |
| **WCAG 2.2 AA & Layout** | Unopened states, modal/popover/tooltip focus, `Radix #1241` live-click unlock, `320`/`256 px` reflow+clip, Blink | `spec-tdd`'s `references/a11y-visual-journeys.md` & `stack-web-ui`'s `references/a11y-rendering.md` |
| **Security, RLS & Authz** | Direct-URL/IDOR/post-logout `bfcache`, UI-disabled action probes, Durable Owner Triple & CORS readback | `spec-tdd`'s `references/security-rls-authz.md` (non-superuser RLS matrix, authz matrix & negative TLS) |

- **Report-only fallbacks:** When `spec-tdd` is absent, keep complete graduation specs (target-matched browser assertions or exact `401`/`403`/`404` + durable-state oracles) in `<scratch>/report.md` with zero repo edits. When `stack-web-ui` is absent, pair open-state/theme scans with real-browser keyboard, Event Timing/LoAF, `CLS`, and reflow checks.
