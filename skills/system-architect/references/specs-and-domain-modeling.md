# Specifications and Domain Modeling (`Ly1–Ly2`)

Load this reference in Author Mode when scoping product requirements, defining quality-attribute targets, aligning domain terminology, or drawing bounded-context boundaries (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — QAW 6-Part Testable Quality-Attribute Scenarios
Replace vague non-functional adjectives ("fast", "reliable", "scalable", "secure") with concrete **6-part QAW scenarios** so downstream architects and test authors can falsify them:
1. **Source:** Actor or subsystem generating the event (untrusted client, tenant webhook burst, replica failover, scheduled job).
2. **Stimulus:** Exact condition arriving at the system (payload size, RPS spike, downstream timeout, invalid token).
3. **Artifact:** Specific boundary, service, module, or store affected.
4. **Environment:** Operating mode (normal load, degraded dependency, `N` / `N-1` rolling deploy, cold cache).
5. **Response:** Required observable system behavior (reject with typed status, shed non-critical work, preserve idempotency).
6. **Response Measure:** Quantified threshold (p99 latency bound, zero cross-tenant reads, RPO/RTO window, max memory/query count).

### Invariant 2 — Ubiquitous Language and `GLOSSARY.md` Discipline
- Check the repository's existing `GLOSSARY.md`, domain docs, and live type definitions before coining or renaming concepts; yield to established local domain conventions.
- Assign one unambiguous meaning to each term *within* a bounded context. When the same word (e.g., `Account`, `Order`, `Workspace`, `Invoice`) means different things across contexts, explicitly record the context-qualified definition and forbid sharing one mutable model across both meanings.
- Keep `GLOSSARY.md` concise and behavior-anchoring: capture domain invariants, state-machine names, and rejected/out-of-scope aliases rather than obvious dictionary prose.

### Invariant 3 — Bounded-Context SSOT Law (and Explicit Shared-Kernel Exception)
- **Single Source of Truth applies strictly within a Bounded Context** — never globally across unrelated contexts.
- By default, each bounded context owns its private persistence schema, write invariants, and domain model; cross-context collaboration happens through explicit translated contracts (Anti-Corruption Layer, published API/event schema, or read-only projection) rather than cross-context SQL joins into another context's internal tables.
- A **Shared Kernel** (small mutually agreed type or schema subset) is permitted only when explicitly named in an ADR with bounded scope, joint ownership, and joint integration-test/change control.
- Record each context's **System of Record** ownership table (entity/aggregate, owning context, exposed read/event contract, and permitted consumers) before designing L3 interfaces.

### Invariant 4 — Upfront Cross-Cutting Requirements (a11y, i18n, and ML Two-Clock)
Declare specialized cross-cutting requirements in the spec *before* implementation so they are not bolted on late:
- **Accessibility & UX (`WCAG 2.2 AA` target unless another standard applies):** Specify target interactive states, keyboard navigation and focus-return paths, non-visual announcements for actual status messages, **SC 1.4.4 text resize to `200%`**, and **SC 1.4.10 reflow at `320 CSS px` width (vertical) or `256 CSS px` height (horizontal)** honoring WCAG essential 2D exceptions. Treat `prefers-reduced-motion` / interaction-triggered animation (`SC 2.3.3`) as an explicit additional target (`AAA` for interaction animation, distinct from AA motion criteria). If `stack-web-ui` is installed, pair interactive UI specs with its `references/a11y-rendering.md` in a UI slice; otherwise specify keyboard, focus, resize, and reflow acceptance checks directly. Route assistive-tech screen-reader and representative real-user usability sign-off to `H1`.
- **i18n, Unicode, Time & Money:** Specify product-facing character limits in **Unicode grapheme clusters** (`UAX #29`), **paired with separate UTF-8 byte, protocol, and storage limits** (e.g., SMTP 64-octet local-part or payload caps) since a single grapheme can span many code points and bytes. Specify BiDi/RTL layout expectations where RTL locales are supported. Separate **UTC instants** (completed events), **floating local civil dates/times**, and **zoned recurrences** (storing civil local time + **IANA timezone** + DST gap/fold rule). Specify settlement amounts using the currency's ISO minor-unit exponent (0, 2, 3, or 4 decimals) and explicit rounding stage (preserving sub-unit prices/rates before settlement rounding).
- **ML / AI Two-Clock & Retrieval Requirements:** Whenever a feature consumes ML features, embeddings, or RAG pipelines, specify **two separate clocks** — offline training/index freshness (event-time vs ingestion-time, point-in-time joins preventing target/future leakage) and online inference latency/fallback budgets — plus strict per-tenant isolation, revocation freshness, and evaluation criteria (for formal behavioral LLM evals outside repo skills, keep eval suites out of skill folders).

### Invariant 5 — Explicit Scope, Non-Goals, and Typed Evidence Ledger
Every spec separates four artifacts cleanly:
- **Acceptance criteria:** Observable, test-derivable behaviors consumable by `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` if installed; otherwise write observable input/output/invariant tables directly before implementation begins.
- **Explicit non-goals:** Concrete capabilities excluded from this milestone to prevent scope creep.
- **Grounded facts & authoritative decisions:** Separate (a) **current observed behavior** backed by pinned `file:line` citations, (b) **authoritative requirements / owner decisions** backed by controlling specs/SLAs/ADRs, and (c) **dated measurements** — distinct from **proposed target behavior**.
- **Open questions & `H1` decisions:** Unresolved product intent, legal/regulatory scope, or priority tradeoffs routed explicitly to named human owners.

**Done when:** Every quality requirement has all 6 QAW fields, bounded-context ownership and `GLOSSARY.md` terms are unambiguous, applicable a11y/i18n/ML two-clock requirements are specified accurately upfront, and current facts, authoritative decisions, target proposals, and open `H1` questions are cleanly separated.
