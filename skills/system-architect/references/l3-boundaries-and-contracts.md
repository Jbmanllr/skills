# `L3` Software Architecture, Contracts, and ADRs

Load this reference in Author Mode when structuring modules or services, specifying API/event/DDL/native-ABI contracts, drafting MADR ADRs, wiring verification confirmation, or checking licensing and IP provenance (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Modular Monolith Default and Inward Dependency Direction
- Default to a **modular monolith** aligned to bounded contexts with strict module boundaries and public facades. Extract an independent deployable service only when concrete drivers justify distributed failure modes and deployment overhead (independent scaling/hardware profile, hard security/compliance isolation, distinct lifecycle/runtime, or cross-team release contention).
- Enforce **inward dependency direction**: domain policies and core business rules depend on nothing external; application use cases orchestrate domain cores via narrow port interfaces; infrastructure adapters (HTTP handlers, SQL repositories, message brokers, SDK clients) live at the outer edge and depend inward.
- Ban circular dependencies between domain modules and prohibit callers from importing another module's private internal types, persistence models, or helper subpaths.

### Invariant 2 — API, Event, DDL, and Native ABI Compatibility Contracts
Read owner-set `release_status` from repo `AGENTS.md` (default `released` when unstated) before designing contract changes:
- **`pre-release`:** Replace unpromised internal module interfaces, APIs, events, and **confirmed disposable** schemas in place and update every caller directly with zero legacy shims. **Still preserve every explicit product compatibility promise and non-disposable persisted dataset** (owner confirmation required before destructive reset).
- **`released` (and any explicitly promised contract):** Design for compatible evolution across the declared consumer and deployment horizon (`N`/`N-1` rolling fleet, queued jobs, or longer-lived external/mobile/SDK clients). Separately document **owner-promised guarantees** and use these local review prompts to inspect observable behavior (per Hyrum's Law, consumers may rely on *any* observable behavior — including dimensions beyond this checklist, such as file permissions or timing):
  - **Wire & encoding semantics:** field names, requiredness, scalar/enum types, nullability, and actual deployed parser strictness (e.g., strict ProtoJSON or closed JSON Schemas rejecting unknown fields).
  - **Error & status contract:** HTTP/RPC/CLI exit codes, typed error discriminants, and retryability semantics.
  - **Ordering, defaults & cursors:** sort order, pagination/cursor stability, and default values.
  - **Execution & operational surface:** idempotency behavior, rate-limit headers, latency/streaming semantics, CLI flags, and promised telemetry/metric names.
  - **Persisted & async state:** storage formats, emitted events, webhook delivery shapes, and forward/rollback compatibility across active readers and writers.
  - **Native FFI & binary ABI (when exporting or linking C/Rust/C++ libraries):** target triple, exported symbol/struct layout, passing enum tags as validated primitive integers (handling unknown/out-of-domain values), allocator/ownership symmetry, error and panic/unwind boundary convention, **asynchronous callback unregistration and quiescence** before destroying context memory, and precompiled `N-1` consumer compatibility.
- For multi-deploy `released` transitions (Expand -> Backfill/Reconcile -> Switch -> Drain -> Contract), hand off to `untangle-evolve`'s `references/release-switch-and-expand-contract.md` if installed; otherwise specify separate deploy phases, concurrent-writer protection, post-drain reconciliation, and rollback safety explicitly. For Postgres DDL lock and RLS design, load `stack-postgres-data`'s `references/migrations-rls.md` in a focused DB slice if installed; otherwise inspect engine-specific online DDL lock behavior directly.

### Invariant 3 — Lightweight MADR ADRs, Decision State, and Door Reversibility
- Yield to the repository's existing ADR directory and template. When none exists, record significant decisions in concise **MADR** format with explicit **Decision State** metadata (`artifact_revision`, `approval_status`: `DRAFT` | `PENDING_H1_APPROVAL` | `APPROVED_LOCAL_TWO_WAY` | `APPROVED` | `REVISIONS_REQUIRED` | `BLOCKED_UNGROUNDED`, `release_status`, and named owner for any open `H1` items) so downstream `software-design` never implements an unapproved or stale revision:
  - **Context & Decision Drivers** (linked to QAW scenario IDs and `release_status`),
  - **Considered Options** (at least 2 concrete alternatives, including "do nothing / keep modular monolith"),
  - **Decision Outcome & Consequences** (explicit positive tradeoffs and accepted downsides),
  - **Confirmation** (exact verification mechanism matched to the rule's nature),
  - **Revisit Trigger** (measurable threshold of scale, cost, team size, or failure rate that reopens the decision).
- Classify each decision as a **two-way door** (cheaply reversible locally; may proceed under local authority once grounded with an empty `H1` list) or a **one-way door** (public wire/ABI contract, data-model lock-in, cryptographic root, multi-service split, or external vendor lock-in; requires explicit `H1` owner approval).

### Invariant 4 — Matched Verification Confirmation (CI Fitness + Operational Checks)
- Never rely on prose alone to protect `L3` boundaries over time. In each ADR's `Confirmation` section, match the verification method to what can actually prove the claim:
  - **Mechanically checkable rules -> deterministic `V0` CI checks:** import-boundary/acyclicity checks, OpenAPI/Protobuf/GraphQL/binary-ABI compatibility diffs (plus precompiled `N-1` consumer checks), online DDL lock-safety analyzers, and dead-code/public-export hygiene.
  - **Operational or organizational claims (e.g., RTO/RPO, saturation headroom, team operability) -> review, operational measurement, or drill:** name the concrete acceptance metric, responsible owner, and evidence deadline rather than pretending a static linter confirms runtime behavior.
- Delegate exact tool selection, configuration flags, and exit-code rules to the active stack pack's `references/v0-toolchain.md` (and `untangle-evolve`'s `references/fitness-ratchet-and-adr.md` for long-term ratchet governance) in a dedicated verification slice when installed; otherwise inspect existing repository CI workflows directly.

### Invariant 5 — Licensing, Commercial Terms, IP Provenance, and Exit Cost
Before adopting a new third-party library, hosted service, vendored asset, or model artifact, inspect the terms that actually govern the relationship (consumption vs redistribution vs hosted service):
- **Software libraries & vendored assets:** Verify the actual license grant from package manifests, upstream repositories, and license files using normalized `SPDX` expressions (preserving `AND`/`OR`/`WITH` operators and valid `LicenseRef-*`). Distinguish missing metadata (`NOASSERTION`) from explicit absent permission (`NONE`), preserve required third-party notices, and route strong copyleft, source-available terms, or ambiguous grants to `H1` legal/owner review.
- **Hosted services, APIs, & model artifacts:** Inspect commercial service agreements, data-processing/retention rights, and model-specific usage/evaluation clauses (do not reject a lawfully contracted commercial service merely for lacking an open-source SPDX identifier).
- **IP provenance & exit cost:** Record clean-room vs third-party provenance and isolate external dependencies behind an internal adapter seam so exit cost stays a deliberate `H1` choice rather than leaking across domain code.

**Done when:** Module/service boundaries point inward, contracts specify all applicable compatibility dimensions (including native FFI/ABI when relevant) for the repo's `release_status` and promises, ADRs carry revision/approval status, matched Confirmation checks, and revisit triggers, and new dependencies/services clear licensing and IP provenance checks.
