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
- Check the repository's existing `GLOSSARY.md`, domain docs, and live type definitions before coining or renaming concepts; yield to established local domain conventions (Scenario B).
- Assign one unambiguous meaning to each term *within* a bounded context. When the same word (e.g., `Account`, `Order`, `Workspace`, `Invoice`) means different things across contexts, explicitly record the context-qualified definition and forbid sharing one mutable model across both meanings.
- Keep `GLOSSARY.md` concise and behavior-anchoring: capture domain invariants, state-machine names, and rejected/out-of-scope aliases rather than obvious dictionary prose.

### Invariant 3 — Bounded-Context SSOT Law
- **Single Source of Truth applies strictly within a Bounded Context** — never globally across unrelated contexts.
- Each bounded context owns its private persistence schema, write invariants, and domain model. Cross-context collaboration happens exclusively through explicit translated contracts (Anti-Corruption Layer, published API/event schema, or read-only projection) rather than shared ORM entities or cross-context SQL joins into another context's internal tables.
- Record each context's **System of Record** ownership table (entity/aggregate, owning context, exposed read/event contract, and permitted consumers) before designing L3 interfaces.

### Invariant 4 — Upfront Cross-Cutting Requirements (a11y, i18n, and ML Two-Clock)
Declare specialized cross-cutting requirements in the spec *before* implementation so they are not bolted on late:
- **Accessibility & UX (`WCAG 2.2 AA`):** Specify target interactive states, keyboard navigation and focus-return paths, non-visual announcements, zoom (`200%–400%`), and reduced-motion behavior. If `stack-web-ui` is installed, pair interactive UI specs with its `references/a11y-rendering.md`; route assistive-tech screen-reader and real-user usability sign-off to `H1`.
- **i18n, Unicode, Time & Money:** Specify user-facing text bounds in **Unicode grapheme clusters** (never raw byte or UTF-16 lengths), BiDi/RTL layout expectations, explicit **IANA timezone** handling across DST transitions, and **currency minor-unit rules** (e.g., zero-decimal vs two-decimal currencies, explicit rounding policy).
- **ML / AI Two-Clock & Retrieval Requirements:** Whenever a feature consumes ML features, embeddings, or RAG pipelines, specify **two separate clocks** — offline training/index freshness (event-time vs ingestion-time, point-in-time joins preventing target/future leakage) and online inference latency/fallback budgets — plus strict per-tenant isolation and evaluation criteria (for formal behavioral LLM evals outside repo skills, keep eval suites out of skill folders).

### Invariant 5 — Explicit Scope, Non-Goals, and Settled-vs-Open Ledger
Every spec separates four artifacts cleanly:
- **Acceptance criteria:** Observable, test-derivable behaviors consumable directly by `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` before implementation begins.
- **Explicit non-goals:** Concrete capabilities excluded from this milestone to prevent scope creep and `SkillBloat`.
- **Settled facts:** Existing behaviors backed by verbatim `file:line` citations or owner decisions (never unverified assumptions).
- **Open questions & `H1` decisions:** Unresolved product intent, legal/regulatory scope, or priority tradeoffs routed explicitly to human owners.

**Done when:** Every quality requirement has all 6 QAW fields, bounded-context ownership and `GLOSSARY.md` terms are unambiguous, applicable a11y/i18n/ML two-clock requirements are specified upfront, and settled facts are separated from open `H1` questions.
