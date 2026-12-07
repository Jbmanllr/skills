# Charters, Tours, and Exploratory Heuristics

Use this reference during Phase 1 and Phase 2 to structure bounded SBTM charters, select risk-matched tours and probe lenses, and anchor defect claims to explicit oracles.

## 1. Session-Based Test Management (SBTM)

Run every live walkthrough as a time- or turn-boxed discovery session (Jon & James Bach); empirical studies show structured exploratory testing matches scripted testing on effectiveness with higher efficiency, fewer false positives, and strong UI/usability yield, with no significant severity-distribution difference (Itkonen et al., `ESEM '07`; `EMSE '14`):

- **Turn-boxed mission:** Cap each charter at `20-30` meaningful actions aimed at one risk cluster; split larger flows into separate charters.
- **Charter vs. Opportunity (`80/20`):** Keep `>= 80%` of actions on-charter. Cap off-charter detours at `<= 20%` and capture deeper surprises as follow-up charters in the debrief.
- **TBS effort split (retrospective):** Report rough shares retrospectively across **T**est Design & Execution, **B**ug Investigation & Reporting, and **S**ession Setup:
  - High setup share (`> 30%`) is a diagnostic signal of auth/seed friction, **not** an automatic `BLOCKED` status on a completed short charter; reserve `BLOCKED` for actual unresolved obstacles that prevent executing the charter.
  - Investigation climbing without a clean replay signals a stall -> trigger the Loop-Breaker or log `OBSERVED_ONCE_NON_IDEMPOTENT` (if backed by durable/network proof) / `UNREPRODUCED_ANOMALY` and advance.
- **PROOF debrief:** Close with split **Coverage** (`COMPLETE | PARTIAL | BLOCKED`) + **Verdict** (`CLEAN PASS | DEFECTS_FOUND | ANOMALIES_OPEN`), **P**ast (coverage & retrospective TBS), **R**esults (confirmed/`OBSERVED_ONCE_NON_IDEMPOTENT` defects + passed probes + `UNREPRODUCED_ANOMALY` table), **O**bstacles (unresolved blocks/unverified bounds), **O**utlook (untested risks/next charters), and **F**eelings/Confidence (residual risk).

## 2. Hendrickson Charter Grammar and Lenses

Draft `1-3` risk-ranked charters before action `1` (*Explore It!*):

```text
Explore <target area, route, or capability>
With <tour, persona, boundary data, or fault condition>
To discover <specific risk or failure class>
```

You may inspect `git diff` or release notes in Phase 1 only to prioritize risk; verify every defect strictly at runtime. Combine five high-yield lenses inside each charter:

1. **Zero / One / Many and Boundaries:**
   - Probe `0` (empty state), `1` (singular labels, pagination edges), and `many` (virtualization, wrap, overflow).
   - Inject leading/trailing whitespace, `maxLength + 1`, negatives/zero/decimals, ambiguous DST timestamps (fall-back repeated hour and spring-forward nonexistent local time) / leap dates, CJK/RTL text, `<bdi>` inline bidi isolation (mixed RTL/LTR display names beside punctuation or currency), and the multi-codepoint grapheme vector `"A\u{1F600}e\u0301B"` (`4` user-perceived graphemes vs. UTF-16 `.length === 6`) to expose caret, counter, and truncation corruption.
   - Test boundary form recovery (`0-100 -> 105 -> 101 -> valid`) across wide and narrow viewports; flag *losing the referent* when output overwrites the input that produced it.
2. **CRUD x Dependencies:**
   - Delete a parent with active children, edit an archived/locked entity, recreate a deleted unique key, and hard-reload after every mutation.
   - Trigger destructive/bulk flows and abort before confirmation; on disposable targets, verify recurring-series and bulk edit previews match actual affected scope, confirm deletion, and verify Undo restores individual item/occurrence exceptions faithfully rather than flattening them.
3. **State Transitions:**
   - Open mid-wizard URLs directly, hit Back after checkout/confirmation, resubmit locked records, and act after session/token expiry.
4. **Interruptions and Races:**
   - Trigger Back/Forward mid-wizard, Refresh mid-submit, double-click submit, cancel upload mid-flight, drop network mid-save, edit the same record in two tabs, and run rapid `A -> B -> A` filter/tab/fetch switches so an earlier slow `B` response cannot overwrite settled `A` UI state.
   - On authorized non-prod targets, click primary interactive controls immediately on page load to catch pre-hydration first-click drops.
5. **Follow-the-Data and Leaks:**
   - Trace one labeled synthetic record (`qa-<runId>-<tag>`) across create -> list -> detail -> search/filter -> export -> reload, verifying `HTTP 202` accepted/queued jobs reach terminal durable completion (not merely queued UI banners), formatting, timezone, encoding, and private/cross-tenant isolation.
   - Inspect network requests *before* clicking Submit to catch pre-submit early transmission of typed PII or form fields to third-party analytics, pixels, or SDKs.

## 3. Editorial Selection: 9 High-Signal Whittaker Tours

An editorial selection of `9` short, session-bounded tours from James Whittaker's tours (omitting endurance tours that conflict with the `20-30` action cap). Pick `1-2` tours per charter matched to target risk and out-of-band verified execution-boundary tier (fail-closed default: Tier (c) read-only):

| Tour | Target Defect Class | Concrete Agent Probe and Stop Rule | Tier |
| --- | --- | --- | --- |
| **Money** | Revenue, billing, auth, primary value journey | Walk marquee checkout/billing flow end-to-end on verified isolated env; halt and repro on `P0/P1`. (On staging, read-only pricing UI inspection ONLY — zero checkout/billing mutations.) | Verified isolated only |
| **Landmark** | Dead routes, 404s, SSR/hydration crashes, nav | Visit top-level landmarks once with passive L1–L4 telemetry attached. | All tiers (read-only on prod) |
| **Garbage Collector** | Neglected empty/error views, settings, footers | Take shortest path through low-traffic read-only screens, secondary views, error pages; never mutate settings on prod. | All tiers (read-only on prod) |
| **Bad Neighborhood** | Recent diffs, complex state machines, clusters | Seed charter from `git diff`/PR hotspots; probe adjacent controls heavily. | Verified isolated / Staging* |
| **Saboteur** | Fault tolerance, malformed input, failed APIs | Inject invalid payloads, network/API errors, Back/Reload mid-submit, retries. | Verified isolated only |
| **Obsessive-Compulsive** | Non-idempotent submits, duplicates, UI leaks | Repeat open/close, toggle, or submit `3-5x` (tagged `repeat_probe: k/N`); check duplicate POSTs and toast bleed. | Verified isolated / Staging* |
| **Anti-Social** | Authz/IDOR, role escalation, multi-tab race | Replay privileged URLs/IDs logged-out or under lower role; race two tabs. | Verified isolated only |
| **Supermodel** | Overflow, clipping, `z-index`, contrast, themes | Scan desktop + `320 px`/`375 px` + `200%` zoom + light/dark themes for visual breaks. | All tiers (read-only on prod) |
| **FedEx** | Data corruption, timezone/encoding/format drift | Trace one labeled record through create -> list -> detail -> edit -> export -> reload. | Verified isolated / Staging* |

*\*Out-of-band verification required (repo/runtime env config or explicit operator attestation; never rendered UI badges). Verified isolated env requires confirmed (i) origin/DB isolation, (ii) 100% synthetic principals, and (iii) neutralized external sinks. Shared staging permits ONLY labeled `qa-<runId>-*` creates when external sinks are neutralized AND delete capability is verified before creation (log IDs immediately to scratch and verify deletion at close; zero checkout/billing, bulk deletes, email, or webhooks). Any unverified condition fails closed to Tier (c) read-only.*

## 4. Rapid Software Testing Models and Oracles

### Product Coverage (`SFDIPOT`)

Balance coverage across seven product dimensions rather than fixating on happy-path buttons:

- **S**tructure (assets, bundles, navigation layout)
- **F**unction (core workflows, error recovery, boundaries)
- **D**ata (persistence, transforms, formatting, exports)
- **I**nterfaces (UI controls, APIs, CLI flags, webhooks)
- **P**latform (browser, viewport, OS, network latency)
- **O**perations (roles, personas, permissions, tenant scopes)
- **T**ime (ordering, concurrency, expiry, timezones, DST)

### Defect Oracles (`FEW HICCUPPS`)

Cite `>= 1` violated oracle (Bach & Bolton) per `QA-NNN` finding so every defect rests on a verifiable expectation:

- **F**amiliarity — violates a known failure pattern or platform anti-pattern.
- **E**xplainability — behavior cannot be coherently explained from state or domain rules.
- **W**orld — contradicts real-world math, calendars, units, or logic.
- **H**istory — regresses previously working behavior in this product.
- **I**mage — damages trust (broken assets, raw i18n keys, placeholder copy).
- **C**omparable products — breaks strong ecosystem conventions (e.g., `Esc` closes modal).
- **C**laims — contradicts docs, pricing, release notes, or inline UI copy.
- **U**sers' desires — blocks or misleads a realistic persona on a core goal.
- **P**roduct — contradicts another screen, theme, or endpoint in the same app.
- **P**urpose — fails the explicit domain purpose of the feature.
- **S**tatutes / Standards — violates WCAG 2.2 AA, HTTP/RFC semantics, privacy, or authz.

### Blink Testing

Compare paired before/after captures, consecutive viewports (`1280 px` vs. `375 px`), light vs. dark themes, or tabular API/export rows rapidly side by side. Differential comparison exposes alignment shifts, missing columns, clipping, and stale state far faster than single-screen inspection.

## 5. Risk-to-Charter Selection Quick Map

Match the top release risk to a concrete tour-and-lens pairing before action `1`:

- **New checkout, billing, or onboarding release (verified isolated env):** Money Tour + CRUD x Dependencies + Interruptions (Back/Refresh mid-submit). *(On staging: read-only pricing UI inspection only, zero checkout/billing.)*
- **Large UI refactor or responsive redesign:** Supermodel Tour + Zero/One/Many + Blink Testing across `1280 px`, `375 px`, `320 px`, and dark mode.
- **Recent bug-heavy PR or state-machine change:** Bad Neighborhood Tour + State Transitions + Obsessive-Compulsive (`3-5x` tagged repeats, non-destructive on staging).
- **Multi-tenant or permission change (verified isolated env):** Anti-Social Tour + Follow-the-Data (`qa-<runId>-*` record traced end-to-end).
- **Shared staging or production UX/UI readiness pass:** Landmark + Garbage Collector + Supermodel (strictly read-only on production; pair with `ops-readiness` if installed for PRR/ORR, restore/rollback, and SLOs).

## 6. Five Composable Modular Widget Micro-Charters

Compose `1-2` widget micro-charters into a session charter to sweep high-risk interactive surfaces systematically without turning exploratory QA into rigid prose regression scripts:

1. **Dropdown / Overlay / Modal:** Open via pointer and keyboard (`Enter`/`Space`); probe `Esc`, close button, backdrop click, outside scroll, nested trigger focus return, trigger-deletion focus recovery, sticky-bar/`z-index` occlusion, and post-close `document.body` cleanup strictly after closing the **outermost** modal (`getComputedStyle(document.body).pointerEvents !== 'none'`, `inert`, `aria-hidden`, scroll-lock — confirming an outer modal's lock persists while dismissing nested inner modals).
2. **Form & Validation:** Probe empty/zero/`maxLength + 1`/whitespace/CJK/RTL/`"A\u{1F600}e\u0301B"` grapheme caret & truncation/`<bdi>` inline bidi/ambiguous DST timestamps, boundary recovery (`invalid -> near-edge -> valid`), referent retention (validation errors do not clear user input), programmatic error linkage (`aria-invalid`/`aria-describedby`), pre-submit third-party transmission checks, double-submit, and Back/Refresh mid-entry.
3. **Table / Filter / Sort / Pagination:** Exercise `0 / 1 / many` rows across search, combined filters, sort toggles, rapid `A -> B -> A` filter/page switches (stale async settlement), and boundary pages; check URL/reload state persistence, empty-filter reset, row-delete focus and page recalibration, duplicate identical `GET`/GraphQL refetches, and unpaginated payload bloat.
4. **Role & Auth Switch:** On a verified isolated env with synthetic accounts, switch roles/tenants or drop auth, revisit cached/deep URLs, invoke UI-disabled actions directly, and verify zero cross-tenant bleed, stale cached payloads, or stuck `401` loops using the **Durable Owner Triple (`State AND Side-Effects AND Principal`)**.
5. **Optimistic / Async Mutation:** Trigger create/edit/delete alongside rapid repeat clicks, rapid `A -> B -> A` updates, `HTTP 202` queued/async job completion readback, slow/throttled network, server `500` or offline drop (verified isolated env), and hard reload; verify UI rolls back or reconciles honestly against durable owner state without duplicate non-idempotent writes.
