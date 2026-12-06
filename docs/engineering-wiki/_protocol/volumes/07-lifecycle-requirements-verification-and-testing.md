# Volume 07 Charter — Software Lifecycle, Requirements, Verification & Testing

- **Target Directory:** `07-lifecycle-requirements-verification-and-testing/`
- **Domain Mission:** Establish rigorous methods for specifying requirements and quality attributes, verifying behavioral correctness across unit/property/fuzz/simulation layers, diagnosing faults and flakiness, and governing code review and delivery processes.

## Core Questions
1. How do executable requirements and quality-attribute specifications eliminate ambiguity without ossifying iterative discovery?
2. Which behavioral testing strategies (example-based, property-based, fuzzing, metamorphic, mutation, deterministic simulation) catch which defect classes at lowest cost?
3. What do replicated empirical studies actually prove about TDD, code review size, flakiness, and software estimation/forecasting?
4. How do scientific debugging, record-and-replay, and cognitive troubleshooting models accelerate root-cause isolation under pressure?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
*(Note: Paywalled ISO standards are cited for existence/scope; ground technical claims in open empirical literature and public specs.)*
1. **Requirements Engineering, Quality Models & Spec-Driven Development:** `ISO/IEC/IEEE 29148:2018`, `ISO/IEC 25010:2023` (9 characteristics incl. Safety) & `ISO 25019:2023`; elicitation, ambiguity detection, JTBD vs stories vs executable acceptance contracts, spec-driven workflows for human+agent teams.
2. **Behavioral Testing Theory & Test Architecture:** `ISO/IEC/IEEE 29119`, Dijkstra's verification bound, test portfolio models (pyramid, trophy, honeycomb), systematic test design (equivalence, boundary, decision-table, state-transition, combinatorial t-wise), Meszaros test doubles, classicist vs mockist trade-offs & testability seams.
3. **TDD, BDD & Contract Verification:** Red-Green-Refactor, London vs Chicago schools, ATDD/BDD, consumer-driven contract testing; primary empirical audit of TDD replications and context boundaries.
4. **Property-Based, Fuzz, Metamorphic & Mutation Testing:** Generators, shrinking & stateful model-based PBT (QuickCheck, Hypothesis, proptest); coverage-guided, grammar & differential fuzzing; metamorphic testing (solving the oracle problem); mutation testing & equivalent-mutant economics.
5. **Deterministic Simulation Testing (DST) & Verification Oracles:** Seeded deterministic simulation of clocks, networks & disk faults (FoundationDB, TigerBeetle, Antithesis, Turmoil), invariant oracles, and AI-generated test oracle weakness.
6. **Debugging, Fault Localization, Flakiness & Troubleshooting Models:** Scientific debugging (Zeller), delta debugging, automated bisection, deterministic record-and-replay (`rr`), statistical fault localization, ODC defect taxonomies, cognitive troubleshooting models & fixation traps, test flakiness elimination & CI test-gating economics.
7. **Code Review, Lifecycle Processes & Empirical Forecasting:** `ISO/IEC/IEEE 12207`; Fagan inspections to modern PR review empirical curves, AI-era PR review triage & evidence-carrying PRs; SDLC paradigms (Waterfall, Spiral, Agile/XP/Kanban, Shape Up); empirical forecasting (Monte Carlo throughput, reference-class forecasting, story-point failure modes).

## Open Frontier & Creative Mandate
Audit testing & process folklore rigorously (code coverage vs defect yield, TDD replication disputes, AI test-oracle illusions, DST vs brittle E2E suites). Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- Empirical SE research methodology → **Vol 00**
- Static analysis theory, model checking & theorem proving → **Vol 04**
- Architecture evaluation (ATAM) & SCM/VCS/build tooling → **Vol 06**
- Load/stress/soak performance qualification (at any stage), live chaos, CI/CD & feature flags → **Vol 09**
- Security vulnerability triage (DAST/EPSS/KEV) → **Vol 12**
- Foundation-model/agent stochastic evaluations (`ISO 29119-11`) → **Vol 14**
- Working-memory cognitive ergonomics → **Vol 15**
- Org metrics (`DORA`/`SPACE`) & engineering economics → **Vol 17**

## Authoritative Ecosystems (Non-Exhaustive Leads)
IEEE SWEBOK v4 · ICSE / FSE / ISSTA / ASE / TSE / TOSEM / EMSE · Zeller (*The Fuzzing Book* / *The Debugging Book* open online) · FoundationDB / TigerBeetle DST primary papers.
