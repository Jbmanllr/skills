# `L3` Software Architecture, Contracts, and ADRs

Load this reference in Author Mode when structuring modules or services, specifying API/event/DDL contracts, drafting MADR ADRs, wiring CI fitness confirmation, or checking FOSS/IP provenance (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Modular Monolith Default and Inward Dependency Direction
- Default to a **modular monolith** aligned to bounded contexts with strict module boundaries and public facades. Extract an independent deployable service only when concrete drivers justify distributed failure modes and deployment overhead (independent scaling/hardware profile, hard security/compliance isolation, distinct lifecycle/runtime, or cross-team release contention).
- Enforce **inward dependency direction**: domain policies and core business rules depend on nothing external; application use cases orchestrate domain cores via narrow port interfaces; infrastructure adapters (HTTP handlers, SQL repositories, message brokers, SDK clients) live at the outer edge and depend inward.
- Ban circular dependencies between domain modules and prohibit callers from importing another module's private internal types, persistence models, or helper subpaths.

### Invariant 2 — API, Event, and DDL Contracts + Hyrum 5-Plane Analysis
Read `release_status` from repo `AGENTS.md` (default `released` when unstated) before designing contract changes:
- **`pre-release`:** Replace internal module interfaces, APIs, events, and disposable schemas in place and update every caller directly; add zero legacy compatibility shims or aliases unless external compatibility is explicitly promised.
- **`released`:** Design public APIs, CLI flags, events, webhooks, SDK ABIs, and database schemas for additive evolution and tolerant readers across all **5 observable Hyrum planes**:
  1. **Wire shape:** field names, requiredness, scalar/enum types, and nullability.
  2. **Error & status contract:** HTTP/RPC codes, typed error discriminants, and retryability flags.
  3. **Ordering & defaults:** sort order, cursor/pagination token stability, and default values.
  4. **Execution semantics:** idempotency behavior, rate-limit headers, and latency/streaming expectations.
  5. **Observable side effects:** persisted formats, emitted events, webhook delivery shapes, and `N-1` rollback compatibility.
- For multi-deploy `released` transitions (Expand, Backfill/Verify, Contract), hand off to `untangle-evolve`'s `references/release-switch-and-expand-contract.md` (and `stack-postgres-data`'s `references/migrations-rls.md` for Postgres DDL lock and RLS design) if installed.

### Invariant 3 — Lightweight MADR ADRs and Door Reversibility
- Yield to the repository's existing ADR directory and template (Scenario B). When none exists, record significant decisions in concise **MADR** format:
  - **Context & Decision Drivers** (linked to QAW scenarios and `release_status`),
  - **Considered Options** (at least 2 concrete alternatives, including "do nothing / keep modular monolith"),
  - **Decision Outcome & Consequences** (explicit positive tradeoffs and accepted downsides),
  - **Confirmation** (exact automated check or review gate proving adherence),
  - **Revisit Trigger** (measurable threshold of scale, cost, team size, or failure rate that reopens the decision).
- Classify each decision as a **two-way door** (cheaply reversible locally; proceed after grounding) or a **one-way door** (public wire contract, data-model lock-in, cryptographic root, multi-service split, or external vendor lock-in; requires explicit `H1` owner approval).

### Invariant 4 — Executable CI Fitness Confirmation
- Never rely on prose alone to protect `L3` boundaries over time. Every architectural rule in an ADR must name a concrete deterministic verification mechanism in its `Confirmation` section:
  - Import-boundary and acyclicity check (the repository's module-boundary or import-graph linter),
  - Schema/API/ABI compatibility gate (OpenAPI/Protobuf/GraphQL/binary-ABI diff checker in `released` repos),
  - Online DDL lock-safety check (migration lock analyzer in `released` repos),
  - Dead-code and public-export hygiene check.
- Delegate exact tool selection, configuration flags, and exit-code rules to the active stack pack's `references/design-and-idioms.md` (or `untangle-evolve`'s `references/fitness-ratchet-and-adr.md` for long-term ratchet governance) when installed; otherwise inspect existing repository CI workflows directly.

### Invariant 5 — FOSS Licensing, IP Provenance, and Exit Cost
Before selecting a new third-party library, hosted service, vendored asset, or model artifact:
- Verify the upstream **SPDX license** exists and is compatible with the repository's distribution and evaluation policy; reject unlicensed repositories (`NONE`), incompatible strong copyleft for proprietary/permissive targets, or custom clauses banning AI evaluation or commercial use.
- Record **IP provenance** (clean-room authorship vs licensed third-party dependency with preserved notices) and **exit/portability cost** behind an internal adapter seam so vendor lock-in stays a deliberate `H1` choice rather than an accidental leak across domain code.

**Done when:** Module/service boundaries point inward, contracts specify all applicable Hyrum 5-plane guarantees for the repo's `release_status`, one-way-door ADRs include CI `Confirmation` checks and revisit triggers, and new dependencies clear SPDX/IP provenance checks.
