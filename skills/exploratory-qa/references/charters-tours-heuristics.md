# Charters, Tours, and Exploratory Heuristics

Use during Phases 1-2 to structure bounded SBTM charters, select risk-matched web-adapted tours/lenses, and anchor defect claims to explicit oracles.

## 1. Session-Based Test Management (SBTM)

Run every walkthrough as a turn-boxed session (Jon & James Bach). Empirical studies (Itkonen et al., `ESEM '07`; `EMSE '14`, `n = 51` total-effort study) show structured exploratory testing matches scripted testing on effectiveness with higher efficiency, fewer false positives, strong UI/usability yield, and no significant severity-distribution difference:

- **Turn-boxed mission:** Cap each charter at `20-30` meaningful actions on one risk cluster; split larger flows into separate charters.
- **Charter vs. Opportunity (`80/20` local agentic guardrail):** Keep `>= 80%` on-charter and `<= 20%` on detours, logging deeper surprises as follow-up charters. *(Local agentic drift guardrail — **not** Jon & James Bach's original SBTM rule, which tracks Charter vs. Opportunity empirically.)*
- **Retrospective `T/B/S %` (ledger-anchored):** Derive shares from **logged ledger action shares** across **T**est Execution, **B**ug Investigation/Reporting, and **S**ession Setup. Setup `> 30%` signals auth/seed friction, **not** automatic `BLOCKED`; climbing investigation without replay signals a stall -> trip Loop-Breaker or classify and advance.
- **PROOF debrief:** Close with split Coverage, disjoint Verdict (`DEFECTS_FOUND | INCONCLUSIVE | ANOMALIES_OPEN | CLEAN PASS`), ledger-anchored `T/B/S %`, `QA-NNN`/`UNREPRODUCED_ANOMALY`, non-defect **`SPEC_AMBIGUITY` (SBTM `Issues`)** routed to product owner/`system-architect`, `Obstacles` (incl. staging orphans), `Outlook`, and `Feelings/Confidence` ([agentic-protocol-and-graduation.md](agentic-protocol-and-graduation.md) Section 5).

## 2. Hendrickson Charter Grammar and Five Lenses

Apply `SKILL.md` Invariant 1 pre-dispatch bindings (actions, synthetic principals & **synthetic/sanitized fixtures** — never cloned real customer data — observers, allowlist) and draft `1-3` risk-ranked charters (*Explore It!*):

```text
Explore <target area, route, or capability>
With <tour, persona, boundary data, or fault condition>
To discover <specific risk or failure class>
```

- **Anti-anchoring & disconfirming probe:** Restrict Phase 1 `git diff` / PR reads strictly to **changed file paths and route names only** (never implementation logic); verify every defect at runtime. When the user states a hypothesis, **pre-declare a disconfirming probe** in the charter to actively test the falsifying case.
- **Governing rule:** First-action authorization (`SKILL.md` Invariant 1) and non-idempotent replay rules (`SKILL.md` Invariant 4) govern **every** lens and tour imperative below — never repeat non-idempotent mutations on reload, Back, or retry.

Combine five high-yield lenses per charter:

1. **Zero / One / Many & Boundaries:** Probe `0` (empty), `1` (singular/pagination edges), `many` (virtualization/overflow); inject whitespace, `maxLength + 1`, negatives/zero/decimals, ambiguous DST timestamps (fall-back repeat; spring-forward gap)/leap dates, CJK/RTL, `<bdi>` inline bidi (mixed RTL/LTR beside punctuation/currency), and `"A\u{1F600}e\u0301B"` (`4` graphemes vs. UTF-16 `.length === 6`; Tier `(b)` staging uses inert escaped-text canaries only — never active `<script>`/`onerror` XSS). Test boundary recovery (`0-100 -> 105 -> 101 -> valid`) across viewports and flag *losing the referent* (output overwriting input).
2. **CRUD x Dependencies:** Delete parent with active children, edit archived/locked entities, recreate deleted unique keys, and follow mutations or ambiguous outcomes with an **independently authorized readback** (clean API/authoritative readback or safe read-only reload on non-POST views, repeating only safe in-scope operations — never blind reload-resubmitting a mutation). Abort destructive/bulk flows before confirm; on verified isolated targets, check recurring/bulk preview vs. actual scope and faithful per-item Undo.
3. **State Transitions:** Open mid-wizard URLs directly, Back after confirmation (without resubmitting writes), act on locked records, act after session/token expiry.
4. **Interruptions & Races:** Back/Forward mid-wizard, cancel upload mid-flight, rapid `A -> B -> A` filter/tab switches (slow `B` cannot overwrite settled `A`). Strictly **verified isolated**: refresh mid-submit, double-click submit, drop network mid-save, two-tab edit race. Authorized non-prod: click primary controls immediately on load for pre-hydration first-click drops.
5. **Follow-the-Data & Leaks:** Trace `qa-<runId>-<tag>` across create -> list -> detail -> search/filter -> export -> authoritative readback (`HTTP 202` terminal durable completion, timezone/encoding, tenant isolation); inspect pre-submit requests for early PII leakage to third-party analytics/SDKs.

## 3. Editorial Selection: 9 Web-Adapted Whittaker Tours

Editorial selection of `9` session-bounded, **web-adapted** interpretations of James Whittaker's tours (omitting endurance tours beyond `20-30` actions; adapting `Money` to marquee revenue/value journeys, `Garbage Collector` to blend low-traffic/`Back Alley` views, `Saboteur` & `Anti-Social` [classic *Antisocial*] to bounded web fault/authz probes, and `Landmark` to top-level route sweeps). First-action authorization and non-idempotent replay rules (`SKILL.md` Invariants 1 & 4) govern every row; ban state-changing/metered `GET`s on Tiers `(b)/(c)`:

| Tour | Target Defect Class | Concrete Agent Probe and Stop Rule | Tier |
| --- | --- | --- | --- |
| **Money** | Revenue, billing, auth, primary value | Walk marquee checkout/billing end-to-end; halt/repro on `P0/P1`. (Staging: read-only pricing UI only.) | Verified isolated only |
| **Landmark** | Dead routes, 404s, hydration, nav | Visit top-level public/authorized routes once with passive Telemetry L1-L4 attached. | All tiers (passive on prod) |
| **Garbage Collector** | Neglected/`Back Alley` views, settings, footers | Shortest path through low-traffic read-only views and error pages; never mutate settings on prod/staging. | All tiers (passive on prod) |
| **Bad Neighborhood** | Recent diffs, complex state, clusters | Seed from `git diff` file/route names only; probe adjacent controls within tier limits. | Verified isolated / Staging* |
| **Saboteur** | Fault tolerance, malformed input, errors | Inject invalid payloads, network/API errors, Refresh mid-submit, retries. | Verified isolated only |
| **Obsessive-Compulsive** | Non-idempotent submits, duplicates, UI leaks | **Staging\* (UI-only toggles):** repeat non-destructive `open/close` or `toggle` `3-5x` (`repeat_probe: k/N`) for toast/listener leaks. **Verified isolated only:** repeat submit `3-5x` / double-click `POST` for duplicate writes. | Staging\* (UI toggles) / Verified isolated (submits) |
| **Anti-Social** | Authz/IDOR, privilege escalation, race | Replay privileged URLs/IDs logged-out or under lower synthetic role; race two tabs. (Prod authz needs explicit operator auth.) | Verified isolated only |
| **Supermodel** | Overflow, clipping, `z-index`, contrast, themes | Scan desktop + `320`/`375 px` + `200%` text/`400%` reflow + light/dark themes. | All tiers (passive on prod) |
| **FedEx** | Data corruption, timezone/encoding drift | Trace one labeled record through create -> list -> detail -> edit -> export -> authoritative readback. | Verified isolated / Staging* |

*\*`Staging*`: out-of-band verified neutralized sinks (incl. billed LLM/AI), static delete check, and single `qa-<runId>-canary` create -> delete -> `404` proof before further labeled creates (`SKILL.md` Invariant 1); delete-bug orphans log residual IDs in `Obstacles` and block `CLEAN PASS`.*

## 4. Rapid Software Testing Models and Oracles

- **Product Coverage (`SFDIPOT`):** Balance **S**tructure (assets, layout), **F**unction (workflows, recovery, boundaries), **D**ata (persistence, transforms, exports), **I**nterfaces (UI, APIs, CLI, webhooks), **P**latform (browser engine, viewport, OS, latency), **O**perations (roles, permissions, tenants), **T**ime (ordering, concurrency, expiry, timezones, DST).
- **Defect Oracles (`FEW HICCUPPS`, Bach & Bolton):** Cite `>= 1` oracle per `QA-NNN`:
  - **F**amiliarity — **matches** a known failure pattern or platform anti-pattern.
  - **E**xplainability — cannot be coherently explained from state or domain rules.
  - **W**orld — contradicts real-world math, calendars, units, or logic.
  - **H**istory — regresses previously working behavior (escalates to `P0/P1` under `release_status: released`).
  - **I**mage — damages trust (broken assets, raw i18n keys, placeholder copy).
  - **C**omparable products — breaks ecosystem conventions (`Esc` closes modal).
  - **C**laims — contradicts docs, pricing, release notes, or inline copy.
  - **U**sers' desires — blocks or misleads a realistic persona on a core goal.
  - **P**roduct — contradicts another screen, theme, or endpoint in the same app.
  - **P**urpose — fails the explicit domain purpose of the feature.
  - **S**tatutes / Standards — violates WCAG 2.2 AA, HTTP/RFC semantics, privacy, or authz.
- **Blink Testing:** Compare paired before/after captures, viewports (`1280` vs. `375 px`), light/dark themes, or tabular rows rapidly side by side to expose alignment shifts, clipping, and stale state.

## 5. Risk-to-Charter Quick Map

- **Checkout/billing/onboarding (verified isolated):** Money + CRUD x Dependencies + Interruptions. *(Staging: read-only pricing UI only.)*
- **UI refactor / responsive redesign:** Supermodel + Zero/One/Many + Blink Testing (`1280`/`375`/`320 px`, dark mode).
- **Bug-heavy PR / state-machine change:** Bad Neighborhood (`git diff` file/route names only) + State Transitions + Obsessive-Compulsive (UI-only toggles on staging; repeat submits on verified isolated only).
- **Multi-tenant / permission change (verified isolated):** Anti-Social + Follow-the-Data (`qa-<runId>-*`).
- **Staging or prod UX/UI walkthrough pass:** Landmark + Garbage Collector + Supermodel (passive on prod; pair `ops-readiness` if installed for PRR/ORR, rollback, SLOs).

## 6. Five Composable Widget Micro-Charters

Compose `1-2` micro-charters per session (respecting interactive probe tier rules):

1. **Dropdown / Overlay / Modal:** Open via pointer and keyboard (`Enter`/`Space`); run modal vs. non-modal popover/menu vs. tooltip focus rules, nested inner-modal lock preservation, trigger-deletion focus recovery, `z-index` occlusion, and outermost-modal live-click unlock ([telemetry-a11y-security-probes.md](telemetry-a11y-security-probes.md) Section 2).
2. **Form & Validation:** Apply Lens 1 boundary/i18n/grapheme/DST vectors, boundary recovery, referent retention, `aria-invalid`/`aria-describedby` binding, pre-submit third-party leak check, and (verified isolated) double-submit & Refresh mid-entry.
3. **Table / Filter / Sort / Pagination:** Sweep `0 / 1 / many` rows across search, combined filters, sort toggles, rapid `A -> B -> A` switches, and boundary pages; check URL/reload state, empty-filter reset, row-delete focus/page recalibration, duplicate refetches, and payload bloat.
4. **Role & Auth Switch:** On verified isolated env with synthetic principals/fixtures, run role/tenant switches, post-logout `Back`/`bfcache` + client-storage checks, direct deep URLs, UI-disabled action probes, and Durable Owner Triple checks ([telemetry-a11y-security-probes.md](telemetry-a11y-security-probes.md) Section 3).
5. **Optimistic / Async Mutation:** Combine create/edit/delete with rapid `A -> B -> A` updates, `HTTP 202` durable completion readback, and (verified isolated only) repeat submits, server `500`, or offline drop; follow ambiguous outcomes with independently authorized readback (never blind mutation replay).
