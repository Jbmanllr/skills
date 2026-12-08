# Specifications and Domain Modeling

Load this reference in Author Mode when scoping product requirements, defining quality-attribute targets, aligning domain terminology, or drawing bounded-context boundaries (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — QAW 6-Part Scenarios, Indicative Assumptions (`K`), and Spec-vs-Design Separation
Replace vague non-functional adjectives ("fast", "reliable", "scalable", "secure") with concrete **6-part QAW scenarios** linked to a **named stakeholder, user task, or controlling objective, priority, and threshold source** (allow an explicitly owned unresolved target rather than inventing thresholds; refine priority scenarios first and use simpler acceptance statements for routine qualities):
1. **Source:** Actor or subsystem generating the event (untrusted client, tenant webhook burst, replica failover, scheduled job).
2. **Stimulus:** Exact condition arriving at the system (payload size, RPS spike, downstream timeout, invalid token).
3. **Artifact:** Specific boundary, service, module, or store affected.
4. **Environment:** Operating mode (normal load, degraded dependency, `N` / `N-1` rolling deploy, cold cache).
5. **Response:** Required observable system behavior (reject with typed status, shed non-critical work, preserve idempotency).
6. **Response Measure:** Quantified threshold backed by its source (p99 latency bound, zero cross-tenant reads, RPO/RTO window, max query count) or named owner for an open target.

- **Zave–Jackson indicative domain assumptions (`K`) & dormant activation conditions:** Alongside optative requirements (`S` — what the system shall do), explicitly record load-bearing **indicative world/environment assumptions (`K`)** whose violation breaks correctness (e.g., clock bounds, network delivery, sensor/upstream invariants) and **dormant policy/data activation conditions** (e.g., blank-field or flag-activation rules that lie inert until data triggers them).
- **Keep living specs behavioral (`what`), separate from change-scoped design (`how`):** Do not embed concrete class names, internal file paths, or table layouts inside living behavioral specs so specs do not immediately rot across refactors.

### Invariant 2 — Ubiquitous Language and `GLOSSARY.md` Discipline
- Check the repository's existing `GLOSSARY.md`, domain docs, and live type definitions before coining or renaming concepts; yield to established local domain conventions.
- Assign one unambiguous meaning to each term *within* a bounded context. When the same word (e.g., `Account`, `Order`, `Workspace`, `Invoice`) means different things across contexts, explicitly record the context-qualified definition and forbid sharing one mutable model across both meanings.
- Keep `GLOSSARY.md` concise and behavior-anchoring: capture domain invariants, state-machine names, and rejected/out-of-scope aliases rather than obvious dictionary prose.

### Invariant 3 — Bounded-Context SSOT, Tactical Aggregates, and DDD Distillation
- **Single Source of Truth applies strictly within a Bounded Context** — never globally across unrelated contexts.
- By default, each bounded context owns its private persistence schema, write invariants, and domain model; cross-context collaboration happens through explicit translated contracts (Anti-Corruption Layer, published API/event schema, or read-only projection) rather than cross-context SQL joins into another context's internal tables.
- A **Shared Kernel** (small mutually agreed type or schema subset) is permitted only when explicitly named in an ADR with bounded scope, joint ownership, and joint integration-test/change control.
- **Tactical aggregate sizing & DDD Distillation:** Size each tactical aggregate around **one true transactional invariant** and reference other aggregates **by identity only** (preventing megamodel optimistic-lock contention). Apply **DDD Distillation**: invest full aggregate/ACL modeling in **Core** domains and keep **Generic / CRUD** subdomains simple without unnecessary DDD boilerplate.
- Record each context's **System of Record** ownership table (entity/aggregate, owning context, exposed read/event contract, and permitted consumers) before designing L3 interfaces.

### Invariant 4 — Upfront Cross-Cutting Requirements (a11y, i18n/Money, and ML Dual-Clock)
Declare specialized cross-cutting requirements in the spec *before* implementation so they are not bolted on late:
- **Accessibility & UX (`WCAG 2.2 AA` target unless another standard applies):** Specify target interactive states, keyboard navigation and focus-return paths, non-visual announcements for actual status messages, **SC 1.4.4 text resize to `200%`**, and **SC 1.4.10 reflow at `320 CSS px` width (vertical) or `256 CSS px` height (horizontal)** honoring WCAG essential 2D exceptions. Treat `prefers-reduced-motion` / interaction-triggered animation (`SC 2.3.3`) as an explicit additional target (`AAA` for interaction animation, distinct from **Level A/AA** motion controls such as `SC 2.2.2 Pause, Stop, Hide` and `SC 2.5.4 Motion Actuation`). If `stack-web-ui` is installed, pair interactive UI specs with its `references/a11y-rendering.md` in a UI slice; otherwise specify keyboard, focus, resize, and reflow acceptance checks directly. Route assistive-tech screen-reader and representative real-user usability sign-off to `H1`.
- **i18n, Unicode, Time & Money:** Specify product-facing character limits in **Unicode grapheme clusters** (`UAX #29`), **paired with separate UTF-8 byte, protocol, and storage limits** (e.g., SMTP 64-octet local-part or payload caps). Specify BiDi/RTL layout expectations where RTL locales are supported. Separate **UTC instants** (completed events), **floating local civil dates/times**, and **zoned recurrences** (storing civil local time + **IANA timezone** + DST gap/fold rule). For **payments & money**, separate internal ledger accounting denomination and rounding policy (preserving sub-unit prices/rates and remainder allocation until settlement rounding; ISO 4217 covers exponents `{0, 2, 3, 4}` plus `N.A.`) from **each payment provider + operation's wire unit scale, permitted increments, and minimums** (e.g., `ISK` wire scale differs by `100x` across providers; `HUF` charge vs payout rules differ) — verify one documented currency exception at the provider adapter when applicable.
- **ML / AI Dual-Clock (`event_time` vs `serving_availability_time`) & Retrieval Requirements:** Whenever a feature consumes ML features, embeddings, or RAG pipelines, specify separately: (1) the **bitemporal dual-clock point-in-time join** requiring **`event_time <= t` AND `serving_availability_time <= t`** (explicitly accounting for cache, batch materializer, and CDC relay lag beyond raw DB ingestion time to prevent target/future leakage), and (2) **online inference latency and fallback budgets**, plus strict per-tenant isolation, revocation freshness, and evaluation criteria (keeping formal behavioral LLM eval suites outside skill folders).

### Invariant 5 — Explicit Scope, Non-Goals, and Typed Evidence Ledger
Every spec separates four artifacts cleanly:
- **Acceptance criteria:** Observable, test-derivable behaviors consumable by `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed; otherwise write observable input/output/invariant tables directly before implementation begins.
- **Explicit non-goals:** Concrete capabilities excluded from this milestone to prevent scope creep.
- **Grounded facts & authoritative decisions:** Separate (a) **current observed behavior** backed by pinned `file:line` citations, (b) **authoritative requirements / owner decisions** backed by controlling specs/SLAs/ADRs, and (c) **dated measurements** — distinct from **proposed target behavior**.
- **Open questions & `H1` decisions:** Unresolved product intent, legal/regulatory scope, or priority tradeoffs routed explicitly to named human owners.

**Done when:** Priority quality requirements have stakeholder-linked 6-part QAW scenarios, indicative assumptions (`K`) and dormant activations are recorded, living specs stay behavioral (`what`), bounded-context ownership, tactical aggregate sizing/Distillation, and `GLOSSARY.md` terms are unambiguous, applicable a11y/i18n/payment-rail/ML dual-clock requirements are specified upfront, and facts, decisions, proposals, and `H1` questions are cleanly separated.
