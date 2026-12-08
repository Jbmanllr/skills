# Web UI Design and Idioms

Slow-changing React 19 architectural invariants, browser security boundaries, overlapping/uncertain async state safety, design-system contracts, semantic HTML/CSS layout discipline, and Level 2 framework deferral boundaries.

## 1. React 19 Core Invariants and Design-System Contracts

- **Server Functions (`'use server'`) — Principal/Effect Matrix:** Every `'use server'` function is a public network endpoint receiving untrusted input. First derive the action's intended caller and protected-effect matrix:
  - **Intentionally public actions** (e.g., anonymous sign-up, login): validate all inputs against a strict runtime schema, enforce abuse/rate-limit bounds, and explicitly verify what the anonymous caller is permitted to do vs denied beyond stated authority.
  - **Protected operations:** enforce authentication, resource-level authorization, and runtime input validation on **every reachable execution path** — inline or via a mandatory centralized Data Access Layer (DAL). Hiding, disabling, or unmounting a button in JSX enforces zero access control.
- **Derive state during render; reserve `useEffect` for external systems:** Compute filtered lists, totals, and formatted values during render (letting React Compiler handle memoization when adopted). Prefer React 19.2 **`useEffectEvent`** and `key`-based state resets over `useEffect` dependency workarounds or lint suppressions. Reach for `useEffect` only to synchronize with an external system (WebSocket, `ResizeObserver`, imperative widget, DOM focus), requiring symmetric cleanup for persistent resources while never inventing teardowns for one-way widget updates that allocate no handle.
- **Async actions, optimistic rollback, unknown outcomes, and overlapping requests (`useActionState`, `useOptimistic`, `use()`):**
  - Model pending, success, error, and **unknown-outcome** states explicitly.
  - **Split definitive refusal from uncertain network outcome:** On a definitive server rejection, roll back `useOptimistic` state cleanly and surface an accessible error. On a timeout, disconnect, or lost acknowledgement where the server may already have committed the write, **do NOT discard the user's draft or offer a blind duplicate write** — keep the item in a `"checking"` / pending-reconciliation state and reconcile against authoritative server state!
  - **Overlapping async requests & stale-response protection:** For cancellable selection, search, filter, or dialog requests (`A -> B -> A`), track an active attempt token/sequence or cancel superseded requests via `AbortController`, guarding **every** settlement path (late success, late error, pending cleanup) and invalidating on unmount/dismissal. Note `useActionState` runs dispatches on one queue sequentially (and a thrown error cancels queued actions); preserve independent concurrent optimistic writes where multiple edits are valid.
  - Create or cache promises passed to `use()` outside unstable render paths so re-renders never trigger infinite suspense loops.
- **`Activity` (`19.2+`), `ViewTransition` (`19.3+`), and interrupted exit animations:**
  - `<Activity mode="hidden">` preserves state while unmounting/pausing effects — verify subscriptions, media, and timers tear down cleanly and resume when `"visible"`.
  - Guard exit transitions against rapid reopen so stale exit callbacks never unmount or defocus a reopened dialog; catch Web Animations `cancel()` `AbortError` rejections on `.finished`; listen to `matchMedia('(prefers-reduced-motion: reduce)')` `change` mid-playback, keeping `<ViewTransition>` interruptible.
- **React Compiler purity (when adopted):** Keep render functions pure (no mutating props, state, caches, or refs during render). Bisect regressions with narrow `"use no memo"` directives tied to a tracking issue.
- **Design-system public contracts (`pre-release` vs `released`):** Separate controlled vs uncontrolled component lifetimes cleanly, honor parent close-veto callbacks (do not self-close when a controlling parent declines), preserve `asChild` prop/handler composition and ref forwarding, and enforce DTCG 2025.10 token alias acyclicity and meaning parity (`$deprecated` token aliases only under `released` while meaning and type agree; replace props, tokens, and CSS hooks in place under `pre-release` unless explicitly promised).

## 2. Browser Security Boundaries (`12-04`)

- **URL scheme allowlisting:** Validate user- or data-supplied URLs passed to `href`, `src`, or `window.open` against an explicit scheme allowlist (`http:`, `https:`, `mailto:`); reject `javascript:` and `data:` sinks.
- **RSC flight payloads & Server Function closures:** Shape every Server Component prop and Server Function return explicitly so private DB columns, tokens, or secrets never cross the server→client serialization boundary or get captured in Server Function closures. Configure `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` across multi-instance deployments, audit `allowedOrigins` (avoid wildcards), and verify absent-`Origin` CSRF protection.
- **`"CORS error != write failed"`:** A browser CORS error hides the response, **not** the request — simple cross-origin form POSTs mutate server state without preflight! Enforce server-side CSRF/Origin verification and assert server state remained unchanged.
- **Session storage:** Store session credentials in `HttpOnly`, `Secure`, `SameSite`, `__Host-`-prefixed cookies rather than `localStorage` or `sessionStorage` bearer tokens (which any XSS reads).
- **Framing, Trusted Types & HTML sanitization:** Prevent clickjacking with CSP `frame-ancestors`, enable Trusted Types (`require-trusted-types-for 'script'`) where supported, and prefer native `Element.setHTML()` (never `setHTMLUnsafe()`) or avoid raw HTML sinks (`dangerouslySetInnerHTML`) altogether. When untrusted rich HTML is required, sanitize in the **actual deployed runtime** (pinned server `jsdom` for server-side DOMPurify + browser output check) backed by strict CSP, guarding against post-sanitization mXSS. Keep server-only modules and heavy utilities out of client import graphs.

## 3. Semantic HTML, Top-Layer, and CSS Layout Invariants

- **Native semantics and exact top-layer contracts:** Prefer native `<button type="button|submit">`, `<a href>`, `<label htmlFor>`, `<fieldset>`/`<legend>`, `<dialog>`, and Popover (`popover`) over clickable `<div>`/`<span>` wrappers and `z-index` portal battles:
  - `dialog.showModal()` supplies modal top-layer presentation, inert background, native `dialog` role, and Escape dismissal by default (unless `closedby="none"` is configured; body scroll-locking is a separate app policy).
  - `dialog.show()` opens a **non-modal** dialog (background remains interactive; do not trap `Tab`).
  - `popover="auto" | "manual"` grants top-layer rendering (and light-dismiss for `"auto"`) but **neither modality nor an implicit ARIA widget role** — supply explicit semantics (`menu`, `listbox`, etc.) when needed. For `role="tooltip"`, keep keyboard focus on the trigger AND permit pointer travel onto the tooltip itself without dismissing (`SC 1.4.13`).
- **Logical CSS properties and inline bidi isolation:** Use `margin-inline`, `padding-inline-start`, `inset-inline-end`, `border-inline-start`, and `text-align: start` so `dir="rtl"` mirrors cleanly. Wrap user-supplied mixed-direction inline text next to punctuation or currency in `<bdi>` (preferring explicit `dir` when known over `dir="auto"`, which fails when an RTL string begins with a Latin prefix).
- **Zero-CLS media and resilient containers:**
  - Declare explicit `width`/`height` or CSS `aspect-ratio` on images, videos, and embeds; reserve skeleton dimensions for late-loaded banners/alerts; never put `loading="lazy"` on the LCP hero image.
  - Ensure flex/grid children can shrink via native CSS **`min-inline-size: 0`** (Tailwind `min-w-0` where Tailwind is used) paired with `overflow-wrap: anywhere` for long unbroken URLs, tokens, or localized strings.
  - Avoid fixed `px` heights on text containers so real `200%` text resize (`1.4.4`), `1.4.12` text-spacing overrides, and `320`/`256 CSS px` reflow (`1.4.10`) render without clipping.
- **User preference resilience:** Honor `@media (prefers-reduced-motion: reduce)` for non-essential motion (AAA `SC 2.3.3` product target, distinct from AA/A `SC 2.2.2` Pause, Stop, Hide) and verify `@media (forced-colors: active)` visibility.

## 4. Level 2 Framework Deferral Boundary

Keep fast-moving framework routing, caching, and design-system APIs out of this pack. Inspect locked package versions, official framework docs, project-local `.agents/skills/`, and installed `node_modules/` first:

| Ecosystem / Vendor | Level 2 Local Source to Inspect First | What This Pack Still Owns |
| :--- | :--- | :--- |
| **Next.js (`16.5+`)** | `node_modules/next/dist/docs/` or project `.agents/skills/` (`vercel/next.js`) | `'use server'` authz, browser security, real-browser testing, WCAG 2.2, `size-limit` |
| **SolidJS (`2.0`)** | `node_modules/solid-js` embedded skills (`solidjs/solid`) | CSS layout, WCAG/a11y, Playwright/Vitest Browser Mode, byte budgets |
| **shadcn/ui** | Project `.agents/skills/` (`shadcn-ui/ui`, run CLI neutrally) | Focus return, nested dialog inertness/locks, `axe-core` + keyboard journeys |
| **Vue / Nuxt / Angular / SvelteKit** | Official framework docs & 1st-party skills (`angular/skills`); treat `vuejs-ai/skills` strictly as optional **community** notes subordinate to locked versions | Browser rendering, CSS logical/bidi layout, WCAG 2.2, VRT, byte/CLS gates |
| **TypeScript / Node build** | Open a separate fresh slice for `stack-typescript`'s `references/design-and-idioms.md` (TS strict/async) or its `references/v0-toolchain.md` (`tsc`/exports/`knip`) and return a concise receipt to the coordinator (never bounce between sibling packs in one worker); else enforce strict TS types, runtime boundary parsing, and `AbortSignal` cleanup directly | Browser runtime, React 19, CSS, WCAG, and frontend perf |
