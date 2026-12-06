# Volume 15 Charter — Human-Centered Engineering, Visualization, Client Systems & DX

- **Target Directory:** `15-hci-visualization-client-systems-and-dx/`
- **Domain Mission:** Ground user-facing, client-side, visual, collaborative, and developer-facing engineering in cognitive ergonomics, empirical usability evaluation, visual perception, accessibility law & mechanics, Unicode/i18n, web/mobile runtimes, and Human-Agent Interaction.

## Core Questions
1. What do cognitive ergonomics, working-memory limits, perceptual visual hierarchy, and empirical usability testing prove about interface comprehension and error prevention?
2. Which semantic HTML, ARIA, focus, Unicode, and browser critical-path invariants make web and mobile clients accessible, internationalized, and responsive?
3. How do client state paradigms, collaborative CSCW semantics, and design systems prevent sync conflicts and UI fragility?
4. What makes CLIs, diagnostics, and Human-Agent Interaction (HAX) surfaces predictable, reversible, and resistant to approval fatigue?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
1. **HCI, Cognitive Ergonomics & Empirical Usability Evaluation:** Norman's conceptual models, affordances, signifiers & Gulfs; Fitts, Hick-Hyman, **working memory (`Miller` 7±2 myth vs `Cowan` ~4)** & Sweller Cognitive Load Theory, slips vs mistakes & Poka-Yoke UI; `ISO 9241-210` (existence/scope), contextual inquiry, heuristic evaluation & empirical usability testing.
2. **Visual UI Craft, Typography & Data/Information Visualization:** Typographic hierarchy, optical sizing, responsive layout geometry, form UX/validation, perceptual color spaces (`OKLCH`, color vision deficiency); Data & Information Visualization (Cleveland–McGill perceptual hierarchy, Munzner framework, Grammar of Graphics, visual integrity vs chartjunk).
3. **Accessibility, Inclusive Engineering & Legal Gates:** `WCAG 2.2`, WAI-ARIA authoring practices, semantic HTML, focus management & roving tabindex, accessibility trees, contrast science (WCAG 2.x vs APCA), reduced motion, cognitive accessibility; automated vs assistive-tech testing gaps; legal enforcement (`EAA`/EN 301 549, `ADA Title II`, VPAT/ACR release gates).
4. **Internationalization (i18n), Localization (l10n) & Unicode:** Unicode architecture (UTF-8/16/32, normalization NFC/NFD/NFKC, grapheme clusters, BiDi/RTL & homoglyphs), CLDR, ICU messages & pluralization, collation, calendars, IANA tzdb/DST & monetary formatting.
5. **Browser Internals & Web Performance Engineering:** Multi-process architecture, critical rendering path (DOM/CSSOM, style, layout/reflow, paint, compositing), JS event loop & main-thread scheduling, Core Web Vitals (LCP, INP, CLS), browser preload/priority hints, rendering models (CSR, SSR, SSG, streaming, islands, resumability, RSC).
6. **Frontend Architecture, Design Systems & CSCW Collaborative UI:** Reactivity & state paradigms (signals, unidirectional flow, statecharts), optimistic UI & client sync engines, CSCW collaborative semantics (OT vs CRDT rich-text/canvas UX, presence, collaborative undo), design tokens, headless accessible primitives & interruptible spring motion physics.
7. **Mobile & Cross-Platform Client Engineering:** iOS/Android process & background lifecycles, battery/thermal/memory throttling budgets, flaky-network offline-first sync, native vs cross-platform rendering/bridge architectures, mobile crash/ANR/hang telemetry & staged store rollouts.
8. **Developer Experience (DX), CLI Ergonomics & Human-Agent Interaction (HAX):** Cognitive Dimensions of Notations, CLI/TUI engineering (`clig.dev`, POSIX conventions, exit codes, stdout/stderr, machine-readable JSON, non-interactive ergonomics), actionable compiler/linter diagnostics; HAX & dynamic autonomy UX (streaming/generative UI, combating approval fatigue, reversibility, provenance & trust calibration).

## Open Frontier & Creative Mandate
Audit design folklore against empirical HCI & browser evidence (automated a11y scan blind spots, Miller 7±2 vs Cowan ~4, main-thread hydration cliffs, human-agent approval fatigue). Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- Analytical debiasing protocols → **Vol 00**
- API wire/SDK versioning contracts → **Vol 06**
- Cognitive troubleshooting in debugging → **Vol 07**
- CRDT mathematical conflict semantics & HTTP/CDN/ISR caching architecture → **Vol 08**
- Browser security (SOP/CORS/CSP/XSS/AuthN) → **Vol 12**
- On-device ML runtimes & LLM agent harnesses → **Vol 13 / Vol 14**
- 3D rendering engines, shaders & XR pipelines → **Vol 16**

## Authoritative Ecosystems (Non-Exhaustive Leads)
ACM CHI / UIST / CSCW / TOCHI · IEEE VIS · W3C WCAG 2.2 / WAI-ARIA · WHATWG Living Standards · Unicode Consortium · `web.dev` · `clig.dev` · Munzner / Cleveland–McGill / Norman canonical works.
