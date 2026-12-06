# Volume 06 Charter — Software Architecture, Modular Design & Construction

- **Target Directory:** `06-software-architecture-design-and-construction/`
- **Domain Mission:** Establish evidence-backed principles for structuring, evolving, building, versioning, deprecating, and documenting software systems so humans and coding agents can navigate and modify them safely over time.

## Core Questions
1. Which modularity, abstraction, and invariant-encoding practices measurably reduce change risk and cognitive friction for humans and coding agents?
2. How do macro architectural styles and evaluation methods trade evolvability, team autonomy, latency, and operational complexity?
3. How do teams evolve public APIs, SDKs, legacy monoliths, and dependency graphs without breaking downstream consumers?
4. What makes configuration management, build systems, and architecture documentation durable rather than drifting sediment?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
1. **Modularity, Abstraction & Agent-Ready Codebases:** Parnas information hiding, Ousterhout deep vs shallow modules, coupling (connascence) & cohesion, SOLID & empirical critiques, functional core / imperative shell, parse-don't-validate, illegal states unrepresentable, and bounded, mechanically-verified codebases for coding agents.
2. **Software Architecture Styles, Evaluation & Standards:** `ISO/IEC/IEEE 42010:2022 / 42020 / 42030` (existence/scope; ground evaluation methods in open primary sources), ATAM quality-attribute evaluation & fitness functions; macro styles (modular monolith, microservices empirical costs, hexagonal/clean, EDA/CQRS, microkernel, cell-based, serverless/edge).
3. **Domain Modeling, DDD, MDE & Product Lines:** Strategic & tactical DDD (bounded contexts, ubiquitous language, aggregates/invariants, Event Storming — and over-engineering limits), Model-Driven Engineering (MDE), Software Product Line Engineering (`ISO/IEC/IEEE 26550` variability models).
4. **API, Contract, SDK Evolution & Deprecation Governance:** HTTP contract semantics (`RFC 9110`), REST/GraphQL/gRPC/AsyncAPI contracts, backward/forward compatibility, SemVer & Hyrum's Law, API idempotency contracts, pagination, structured errors (`RFC 9457`); library/SDK publishing (ESM/CJS/ABI); deprecation & EOL governance (`RFC 9745`, `RFC 8594`, brownouts).
5. **Software Construction & Error-Handling Engineering:** Code clarity, naming & semantic density, Design by Contract/assertions, error models (exceptions vs `Result`/`Option`, wrapping, panics), RAII/resource safety, defensive vs fail-fast boundaries.
6. **Software Evolution, Refactoring, Legacy Modernization & Debt:** Lehman's laws, `ISO 14764` maintenance taxonomy, refactoring (Fowler), legacy seams & characterization tests (Feathers), Strangler Fig, Branch by Abstraction, Tap-Compare/dual-run reconciliation, business-rule archaeology, structural technical debt taxonomies.
7. **SCM, VCS/Git Workflows, Builds & Dependency Engineering:** Software Configuration Management (`ISO 10007`, baselines, change control), Git DAG/branching/stacked-PR/bisect workflows, build system theory (*Build Systems à la Carte*: Make, Bazel, Nix), hermetic/incremental caching, monorepo vs polyrepo, package/PubGrub resolution, AST linting & large-scale codemods.
8. **Architecture Documentation, ADRs & Technical Communication:** ADRs, RFCs/design docs, C4 model, Diátaxis, executable/contract-derived documentation, dual human+agent docs, combating documentation drift.

## Open Frontier & Creative Mandate
Audit fashionable architectural dogma against primary evidence (monolith reversals, DRY vs wrong-abstraction costs, agent-navigable boundaries, perpetual two-system limbo). Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- Compilers, incremental parsers & LSP/DAP protocol internals → **Vol 04**
- Binary wire/serialization mechanics → **Vol 05**
- Requirements, behavioral testing, debugging & code review → **Vol 07**
- Distributed caching, CRDTs & queue/webhook delivery mechanics → **Vol 08**
- CI/CD pipelines, progressive delivery, feature flags & config push → **Vol 09**
- Online OLTP database schema migrations (`DDL`/backfills) → **Vol 11**
- Working-memory psychology, CLI/TUI usability, diagnostic UX & client sync → **Vol 15**
- Conway's Law, Team Topologies & financial debt valuation → **Vol 17**

## Authoritative Ecosystems (Non-Exhaustive Leads)
IEEE SWEBOK v4 · IETF RFC 9110/9457/9745/8594 · ICSE / FSE / ICSA / TSE / IEEE Software · *SWE at Google* · *Build Systems à la Carte* (JFP).
