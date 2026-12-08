# Web UI Design and Idioms

Slow-changing React 19 architectural invariants, overlapping-request state safety, semantic HTML and CSS layout discipline, and Level 2 framework deferral boundaries.

## 1. React 19 Core Invariants

- **Server Functions (`'use server'`) are public network endpoints:** Treat every argument passed to a `'use server'` function as untrusted client input. Enforce authentication, resource-level authorization, and runtime input schema validation on **every reachable execution path** — either directly inside the Server Function or by delegating to a mandatory centralized Data Access Layer (DAL) that verifies the active principal and resource before any protected operation. Hiding, disabling, or unmounting a button in JSX enforces zero access control.
- **Derive state during render; reserve `useEffect` for external systems:** Compute filtered lists, totals, and formatted values directly during render (letting React Compiler handle memoization when adopted). Reach for `useEffect` only to synchronize with an external system (WebSocket, `ResizeObserver`, imperative canvas/map widget, DOM focus). Require symmetric cleanup for persistent subscriptions, event listeners, timers, observers, outstanding async requests, or DOM mutations that must be undone — do **not** invent artificial teardowns for valid one-way external widget sync (e.g., setting a map zoom level) that allocates no persistent resource.
- **Async actions, optimistic rollback, and overlapping/stale requests (`useActionState`, `useOptimistic`, `use()`):**
  - Model pending, success, and error states explicitly so interactive forms stay responsive and recoverable.
  - Design every `useOptimistic` transition to roll back cleanly when the underlying async action rejects, surfacing a clear error state without leaving phantom entries in the UI.
  - **Overlapping async requests & stale-response protection:** For cancellable selection, search, filter, or dialog requests (e.g., user selects `A -> B -> A`), track an active attempt token/sequence or cancel superseded requests via `AbortController`, guard **every** settlement path (late success, late error, and pending-state cleanup) so an older response cannot overwrite the latest selection or clear the active pending indicator, and invalidate on unmount/dismissal. Preserve independent concurrent optimistic writes when multiple distinct edits are intentionally valid.
  - Create or cache promises passed to `use()` outside unstable render paths so re-renders do not trigger infinite suspense loops.
- **`Activity` (`19.2+`) and `ViewTransition` (`19.3+`):**
  - `<Activity mode="hidden">` preserves component state while unmounting/pausing effects — verify subscriptions, media playback, and timers tear down in effect cleanups and resume cleanly when switching back to `"visible"`.
  - Pair `<ViewTransition>` transitions with `prefers-reduced-motion` fallbacks and keep transitions interruptible so rapid navigation never locks input.
- **React Compiler purity (when adopted):** Keep render functions pure (no mutating props, state, external caches, or ref values during render). If bisecting a compiler regression, add `"use no memo"` only on the narrow offending component with a linked tracking issue.

## 2. Semantic HTML, Top-Layer, and CSS Layout Invariants

- **Native semantics and exact top-layer contracts:** Use native `<button type="button|submit">`, `<a href>`, `<label htmlFor>`, `<fieldset>`/`<legend>`, `<dialog>`, and Popover (`popover`) instead of clickable `<div>`/`<span>` wrappers and brittle `z-index` portal battles — while honoring exact platform semantics:
  - `dialog.showModal()` provides modal top-layer presentation, inert background, Escape dismissal, and native `dialog` role.
  - `dialog.show()` opens a **non-modal** dialog (background remains interactive; do not trap `Tab` focus).
  - The `popover="auto" | "manual"` attribute provides top-layer rendering (and light-dismiss for `"auto"`) but grants **neither modality nor an implicit ARIA widget role** — supply explicit semantics (`menu`, `listbox`, etc.) when building structured widgets, and for `role="tooltip"` keep keyboard focus on the trigger!
- **Logical CSS properties and inline bidi isolation:** Use `margin-inline`, `padding-inline-start`, `inset-inline-end`, `border-inline-start`, and `text-align: start` rather than physical `left`/`right` values so `dir="rtl"` layouts mirror cleanly. Wrap user-supplied mixed-direction (LTR/RTL) inline text (display names, identifiers) next to punctuation or currency amounts in `<bdi>` or `dir="auto"` so adjacent visual ordering stays intact.
- **Zero-CLS media and resilient containers:**
  - Declare explicit `width`/`height` or CSS `aspect-ratio` on images, videos, and dynamic embeds; reserve skeleton dimensions for late-loaded banners or alerts so interactive controls do not shift under a user's pointer.
  - Set `min-w-0` on flex/grid children containing text and apply `overflow-wrap: anywhere` where long unbroken URLs, tokens, or localized strings appear.
  - Avoid fixed `px` heights on text containers so real `200%` text enlargement and `400%` zoom reflow cleanly without clipping.
- **User preference resilience:** Honor `@media (prefers-reduced-motion: reduce)` for non-essential animations, and test `@media (forced-colors: active)` so focus rings, button borders, and active states remain visible when system high-contrast strips fills and shadows.
- **Safe HTML and client bundle boundaries:** Avoid raw HTML injection sinks (`dangerouslySetInnerHTML`); when untrusted rich HTML is required, sanitize with a sanitizer verified in its **actual deployed runtime** (pinned server `jsdom` for server-side DOMPurify, plus real-browser verification where clients sanitize or render HTML) backed by strict CSP. Keep server-only secrets, DB clients, and heavy build/node utilities strictly outside client import graphs.

## 3. Level 2 Framework Deferral Boundary

Keep fast-moving framework routing, caching, and design-system APIs out of this pack. Inspect locked package versions, official framework docs, project-local `.agents/skills/`, and installed `node_modules/` first:

| Ecosystem / Vendor | Level 2 Local Source to Inspect First | What This Pack Still Owns |
| :--- | :--- | :--- |
| **Next.js (`16.5+`)** | `node_modules/next/dist/docs/` or project `.agents/skills/` (`vercel/next.js`) | `'use server'` authz, real-browser testing, WCAG 2.2, `size-limit` |
| **SolidJS (`2.0`)** | `node_modules/solid-js` embedded skills (`solidjs/solid`) | CSS layout, WCAG/a11y, Playwright/Vitest Browser Mode, byte budgets |
| **shadcn/ui** | Project `.agents/skills/` (`shadcn-ui/ui`, run CLI neutrally) | Focus return, nested dialog lock state, `axe-core` + keyboard journeys |
| **Vue / Nuxt / Angular / SvelteKit** | Official framework docs & 1st-party skills (`angular/skills`); treat `vuejs-ai/skills` strictly as optional **community** guidance subordinate to locked versions and official Vue docs | Browser rendering, CSS logical/bidi layout, WCAG 2.2, VRT, byte/CLS gates |
| **TypeScript / Node build** | Select 1 slot per question: `stack-typescript`'s `references/design-and-idioms.md` (TS strict/async design) or `stack-typescript`'s `references/v0-toolchain.md` (`tsc`/exports/`knip`); otherwise inspect `tsconfig.json` and `package.json` scripts | Browser runtime, React 19, CSS, WCAG, and frontend perf |
