# Web UI Design and Idioms

Slow-changing React 19 architectural invariants, semantic HTML and CSS layout discipline, and Level 2 framework deferral boundaries.

## 1. React 19 Core Invariants

- **Server Functions (`'use server'`) are public network endpoints:** Treat every argument passed to a `'use server'` function as untrusted client input. Verify authentication, resource-level authorization, and runtime input schemas **inside the Server Function itself** — hiding, disabling, or unmounting a button in JSX enforces zero access control.
- **Derive state during render; reserve `useEffect` for external systems:** Compute filtered lists, totals, and formatted values directly during render (letting React Compiler handle memoization). Reach for `useEffect` only to synchronize with an external system (WebSocket, `ResizeObserver`, imperative canvas/map widget, DOM focus) and always return a symmetric cleanup function.
- **Async actions and optimistic rollback (`useActionState`, `useOptimistic`, `use()`):**
  - Model pending, success, and error states explicitly so interactive forms stay responsive and recoverable.
  - Design every `useOptimistic` transition to roll back cleanly when the underlying async action rejects, surfacing a clear error state without leaving stale phantom entries in the UI.
  - Create or cache promises passed to `use()` outside unstable render paths so re-renders do not trigger infinite suspense loops.
- **`Activity` (`19.2+`) and `ViewTransition` (`19.3+`):**
  - `<Activity mode="hidden">` preserves component state while unmounting/pausing effects — verify subscriptions, media playback, and timers tear down in effect cleanups and resume cleanly when switching back to `"visible"`.
  - Pair `<ViewTransition>` transitions with `prefers-reduced-motion` fallbacks and keep transitions interruptible so rapid navigation never locks input.
- **React Compiler purity:** Keep render functions pure (no mutating props, state, external caches, or ref values during render). If bisecting a compiler regression, add `"use no memo"` only on the narrow offending component with a linked tracking issue.

## 2. Semantic HTML, Top-Layer, and CSS Layout Invariants

- **Native semantics over manual ARIA:** Use native `<button type="button|submit">`, `<a href>`, `<label htmlFor>`, `<fieldset>`/`<legend>`, `<dialog>`, and the Popover API (`popover`) instead of clickable `<div>`/`<span>` wrappers and custom `z-index` portal battles. Native top-layer surfaces inherit Escape dismissal, inert backdrop behavior, and accessible roles automatically.
- **Logical CSS properties for automatic RTL:** Use `margin-inline`, `padding-inline-start`, `inset-inline-end`, `border-inline-start`, and `text-align: start` rather than physical `left`/`right` values so `dir="rtl"` layouts mirror cleanly without parallel override stylesheets.
- **Zero-CLS media and resilient containers:**
  - Declare explicit `width`/`height` or CSS `aspect-ratio` on images, videos, and dynamic embeds; reserve skeleton dimensions for late-loaded banners or alerts so interactive controls do not shift under a user's pointer.
  - Set `min-w-0` on flex/grid children containing text and apply `overflow-wrap: anywhere` where long unbroken URLs, tokens, or localized strings appear.
  - Avoid fixed `px` heights on text containers so `200%` text scaling and `400%` zoom reflow cleanly without clipping.
- **User preference resilience:** Honor `@media (prefers-reduced-motion: reduce)` for all non-essential animations, and test `@media (forced-colors: active)` so focus rings, button borders, and active states remain visible when background fills and box shadows are stripped.
- **Safe HTML and client bundle boundaries:** Avoid raw HTML injection sinks (`dangerouslySetInnerHTML`); when untrusted rich HTML is required, sanitize with a browser-tested sanitizer (e.g., DOMPurify verified in a real browser) backed by strict CSP. Keep server-only secrets, DB clients, and heavy build/node utilities strictly outside client import graphs.

## 3. Level 2 Framework Deferral Boundary

Keep fast-moving framework routing, caching, and design-system APIs out of this pack. Inspect project-local `.agents/skills/` and installed `node_modules/` first:

| Ecosystem / Vendor | Level 2 Local Source to Inspect First | What This Pack Still Owns |
| :--- | :--- | :--- |
| **Next.js (`16.5+`)** | `node_modules/next/dist/docs/` or project `.agents/skills/` (`vercel/next.js`) | `'use server'` authz, real-browser testing, WCAG 2.2, `size-limit` |
| **SolidJS (`2.0`)** | `node_modules/solid-js` embedded skills (`solidjs/solid`) | CSS layout, WCAG/a11y, Playwright/Vitest Browser Mode, byte budgets |
| **shadcn/ui** | Project `.agents/skills/` (`shadcn-ui/ui`, run CLI neutrally) | Focus return, `body` `pointer-events`/`inert` cleanup, `axe-core` + keyboard journeys |
| **Vue / Nuxt / Angular / SvelteKit** | Official 1st-party skills (`vuejs-ai/skills`, `angular/skills`) | Browser rendering, CSS logical layout, WCAG 2.2, VRT, byte/CLS gates |
| **TypeScript / Node build** | `stack-typescript`'s `references/v0-toolchain.md` and its `references/design-and-idioms.md` if installed; otherwise inspect `tsconfig.json` and `package.json` scripts | Browser runtime, React 19, CSS, WCAG, and frontend perf |
